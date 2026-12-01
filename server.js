'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');

const config = require('./lib/config');
const log = require('./lib/log');
const jobs = require('./lib/jobs');
const { detect } = require('./lib/detect');
const { checkReachable } = require('./lib/printer');
const airprint = require('./lib/airprint');

log.init();
log.info(`Запуск PrintWeb, Node ${process.version}`);

const app = express();
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Frame-Options', 'DENY');
  res.set(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; " +
    "connect-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  );
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// Защита от DNS rebinding: Host обязан быть локальным именем самого сервиса.
// Порт берём у сокета: в тестах сервер слушает случайный порт, захардкоженный
// 8090 в allowlist там не совпал бы с Host.
app.use((req, res, next) => {
  const host = String(req.headers.host || '').toLowerCase();
  const port = req.socket.localPort;
  const names = [
    'localhost',
    '127.0.0.1',
    '[::1]',
    os.hostname().toLowerCase(),
    `${os.hostname().toLowerCase()}.local`,
    ...lanAddresses().map((a) => a.address),
  ];
  const allowed = new Set(names.map((n) => `${n}:${port}`));
  if (port === 80) {
    // Браузер не приписывает :80 к Host на дефолтном порту.
    for (const n of names) allowed.add(n);
  }
  if (!allowed.has(host)) {
    return res.status(421).json({ error: 'Неверный Host' });
  }
  next();
});

// Защита от запросов с чужих сайтов: браузерный Origin должен совпадать с хостом.
app.use((req, res, next) => {
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) {
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      return res.status(403).json({ error: 'Запрос с чужого сайта отклонён' });
    }
    const origin = req.headers.origin;
    if (origin) {
      let originHost = null;
      try { originHost = new URL(origin).host; } catch { /* кривой Origin */ }
      if (originHost !== req.headers.host) {
        return res.status(403).json({ error: 'Запрос с чужого сайта отклонён' });
      }
    }
  }
  next();
});

app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.use(express.json({ limit: '100kb' }));
app.use(express.static(config.PUBLIC_DIR, { maxAge: 0 }));

const upload = multer({
  dest: path.join(config.TMP_DIR, 'uploads'),
  limits: {
    fileSize: 60 * 1024 * 1024,
    files: 100,
    fields: 10,
    fieldSize: 8 * 1024,
    parts: 120,
  },
});

/** @returns {{name: string, address: string}[]} */
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const addr of list || []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.')) continue;
      // 192.168.137.0/24 — адаптер общего доступа Windows (ICS) / мобильный хотспот,
      // это не адрес, по которому до сервиса дотянутся другие устройства.
      if (addr.address.startsWith('192.168.137.')) continue;
      out.push({ name, address: addr.address });
    }
  }
  out.sort((a, b) => Number(!a.address.startsWith('192.168.')) - Number(!b.address.startsWith('192.168.')));
  return out;
}

/**
 * Предпочитаем адрес, по которому пришёл сам запрос — он точно достижим у клиента.
 * @param {import('express').Request} req
 */
function pickPrimary(req) {
  const addresses = lanAddresses();
  const local = req && req.socket ? req.socket.localAddress : null;
  const match = local ? addresses.find((a) => a.address === local) : null;
  return { addresses, primary: match || addresses[0] || null };
}

function fixFileName(name) {
  if (!name) return 'file';
  if (/[^\u0000-ÿ]/.test(name)) return name; // уже юникод
  // Multipart отдаёт байты имени как latin1-строку. Браузеры шлют UTF-8,
  // некоторые клиенты (curl в Windows) — CP1251. Пробуем по порядку.
  const bytes = Buffer.from(name, 'latin1');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('windows-1251').decode(bytes);
    } catch {
      return name;
    }
  }
}

function headBytes(filePath, n = 4096) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(n);
    const read = fs.readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, read);
  } finally {
    fs.closeSync(fd);
  }
}

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isInteger(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function parsePrintOptions(body, settings) {
  return {
    copies: clampInt(body.copies, 1, 9, 1),
    paper: ['A4', 'A5', 'Letter'].includes(body.paper) ? body.paper : settings.paper,
    orientation: ['auto', 'portrait', 'landscape'].includes(body.orientation) ? body.orientation : 'auto',
    dpi: [300, 600].includes(Number(body.dpi)) ? Number(body.dpi) : settings.dpi,
    // Тестовый режим: конвертировать, но не отправлять на принтер.
    dryRun: body.dryRun === '1' || body.dryRun === 'true',
  };
}

let printerCheck = { at: 0, host: null, ok: null };

app.get('/api/health', (req, res) => {
  res.json({ ok: true });
});

app.get('/api/status', async (req, res) => {
  const settings = config.readSettings();
  const now = Date.now();
  if (printerCheck.host !== settings.printerHost || now - printerCheck.at > 30000) {
    printerCheck = {
      at: now,
      host: settings.printerHost,
      ok: await checkReachable(settings.printerHost, settings.printerPort),
    };
  }
  const { addresses, primary } = pickPrimary(req);
  res.json({
    printer: {
      host: settings.printerHost,
      port: settings.printerPort,
      reachable: printerCheck.ok,
    },
    addresses,
    primary,
    port: req.socket.localPort,
    queue: jobs.stats(),
    version: require('./package.json').version,
  });
});

app.get('/api/jobs', (req, res) => {
  res.json({ jobs: jobs.listJobs(clampInt(req.query.limit, 1, 300, 100)) });
});

// Очередь ограничена только от лавины: 100 файлов за один раз проходят целиком.
const MAX_QUEUE = 200;

app.post('/api/print', (req, res, next) => {
  const stats = jobs.stats();
  if (stats.pending + (stats.busy ? 1 : 0) >= MAX_QUEUE) {
    return res.status(429).json({ error: 'Очередь переполнена — дождитесь, пока напечатается текущее' });
  }
  next();
}, upload.array('files', 100), (req, res) => {
  const files = req.files || [];
  if (!files.length) return res.status(400).json({ error: 'Файлы не получены' });
  const settings = config.readSettings();
  const options = parsePrintOptions(req.body, settings);

  const accepted = [];
  const rejected = [];
  for (const f of files) {
    try {
      const head = headBytes(f.path);
      const kind = detect(f.originalname, head);
      if (kind === 'unknown') {
        fs.rmSync(f.path, { force: true });
        rejected.push({ fileName: fixFileName(f.originalname), error: 'Неизвестный тип файла' });
        continue;
      }
      accepted.push(jobs.createJob({
        tempPath: f.path,
        fileName: fixFileName(f.originalname),
        size: f.size,
        kind,
        options,
      }));
    } catch (e) {
      fs.rmSync(f.path, { force: true });
      rejected.push({
        fileName: fixFileName(f.originalname),
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  if (!accepted.length) return res.status(400).json({ error: 'Ни один файл не принят', rejected });
  res.json({ jobs: accepted, rejected });
});

app.post('/api/jobs/:id/retry', (req, res) => {
  const result = jobs.retryJob(req.params.id);
  if (result.error) return res.status(result.code).json({ error: result.error });
  res.json({ job: result.job });
});

app.delete('/api/jobs/:id', (req, res) => {
  const result = jobs.deleteJob(req.params.id);
  if (result.error) return res.status(result.code).json({ error: result.error });
  res.json({ ok: true });
});

app.delete('/api/jobs', (req, res) => {
  res.json(jobs.clearJobs());
});

app.get('/api/settings', (req, res) => {
  res.json({ settings: config.readSettings() });
});

app.put('/api/settings', (req, res) => {
  try {
    const settings = config.writeSettings(req.body || {});
    printerCheck = { at: 0, host: null, ok: null };
    res.json({ settings });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.get('/api/qr.svg', async (req, res) => {
  try {
    const { primary } = pickPrimary(req);
    if (!primary) return res.status(500).json({ error: 'Не найден сетевой адрес' });
    const url = `http://${primary.address}:${req.socket.localPort}/`;
    const svg = await QRCode.toString(url, {
      type: 'svg',
      margin: 1,
      errorCorrectionLevel: 'M',
      width: 260,
      color: { dark: '#22201B', light: '#FAF7EF' },
    });
    res.type('image/svg+xml').send(svg);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Нет такого метода API' });
});

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE'
      ? 'Файл больше 60 МБ'
      : err.code === 'LIMIT_FILE_COUNT'
        ? 'Максимум 100 файлов за раз'
        : err.message;
    return res.status(400).json({ error: msg });
  }
  if (res.headersSent) return next(err);
  log.error(`HTTP ${req.method} ${req.path}: ${err.stack || err.message}`);
  const status = Number(err.status || err.statusCode) || 500;
  const message = status >= 500 ? 'Внутренняя ошибка сервера' : (err.message || 'Ошибка запроса');
  res.status(status).json({ error: message });
});

/**
 * Поднять HTTP-сервер. jobs.init() вызывается только после успешного bind:
 * второй экземпляр при EADDRINUSE не должен трогать историю работающего сервиса.
 * Колбэк в app.listen не передаём: Express 5 вызывает его и при ошибке bind,
 * и тогда init отработал бы на чужой рабочей папке.
 * @param {number} [port]
 * @param {{airprint?: boolean, host?: string}} [opts]
 * @returns {Promise<import('node:http').Server>}
 */
function start(port = config.SERVER_PORT, opts = {}) {
  const withAirprint = opts.airprint !== false;
  const host = opts.host || '0.0.0.0';
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host);
    let settled = false;

    const onError = (err) => {
      if (settled) return;
      settled = true;
      log.error('Сервер не смог занять порт: ' + err.message);
      reject(err);
    };
    server.once('error', onError);
    server.once('listening', () => {
      if (settled) return;
      settled = true;
      server.removeListener('error', onError);
      try {
        jobs.init();
        log.info(`Сервер слушает ${host}:${server.address().port}`);
        if (withAirprint) airprint.start();
      } catch (err) {
        server.close();
        log.error('Ошибка инициализации: ' + (err && err.message ? err.message : String(err)));
        reject(err);
        return;
      }
      // Ошибки после старта: сокет в неопределённом состоянии, выходим —
      // VBS-супервизор поднимет сервис заново.
      server.on('error', (err) => {
        log.fatalSync('Ошибка сервера: ' + err.message);
        process.exit(1);
      });
      resolve(server);
    });
  });
}

if (require.main === module) {
  process.on('uncaughtException', (err) => {
    log.fatalSync('uncaughtException: ' + (err.stack || err.message));
    // Состояние процесса после непойманного исключения неизвестно —
    // выходим, супервизор в VBS поднимет сервер заново.
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    log.error('unhandledRejection: ' + (reason && reason.stack ? reason.stack : String(reason)));
  });
  start().catch(() => process.exit(1));
}

module.exports = { app, start };
