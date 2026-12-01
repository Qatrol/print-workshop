'use strict';

// AirPrint-мост: iPhone/iPad видят сервис как сетевой принтер (Bonjour + IPP),
// а задания проходят через тот же конвейер PDF → PCL5 → RAW-релей.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Printer = require('./vendor/ipp-printer');
const { Bonjour } = require('bonjour-service');

const config = require('./config');
const log = require('./log');
const jobs = require('./jobs');

const IPP_PORT = 631;
const PRINTER_NAME = 'HP LaserJet P2015';

let printer = null;
let bonjour = null;
let service = null;
let bonjour6 = null;
let service6 = null;

/** @param {Buffer} buf @returns {'pdf'|'image'|null} */
function sniff(buf) {
  if (buf.length >= 5 && buf.toString('latin1', 0, 5) === '%PDF-') return 'pdf';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image';
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image';
  return null;
}

function stableUuid() {
  const hex = crypto.createHash('sha1').update('printweb:' + os.hostname()).digest('hex');
  return [
    hex.slice(0, 8), hex.slice(8, 12), '5' + hex.slice(13, 16),
    ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16) + hex.slice(18, 20),
    hex.slice(20, 32),
  ].join('-');
}

/**
 * IPv4-адрес основной локальной сети: по нему Bonjour и должен вещать,
 * иначе multicast уйдёт в виртуальный адаптер (ICS/Hyper-V) и телефон ничего не увидит.
 * @returns {string|null}
 */
function lanIPv4() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const addr of list || []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.')) continue;
      if (addr.address.startsWith('192.168.137.')) continue;
      return addr.address;
    }
  }
  return null;
}

/**
 * Link-local IPv6 того же адаптера, что и lanIPv4: iPhone ищет принтеры по IPv6
 * (ff02::fb), поэтому нужен отдельный udp6-ответчик с зоной интерфейса.
 * @returns {string|null} адрес вида fe80::1%16
 */
function lanIPv6() {
  const v4 = lanIPv4();
  for (const list of Object.values(os.networkInterfaces())) {
    const addrs = list || [];
    if (!addrs.some((a) => a.family === 'IPv4' && a.address === v4)) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv6' && !addr.internal && addr.address.toLowerCase().startsWith('fe80')) {
        return `${addr.address}%${addr.scopeid}`;
      }
    }
  }
  return null;
}

const MAX_JOB_BYTES = 80 * 1024 * 1024;

function onJob(job) {
  const chunks = [];
  let total = 0;
  let overflow = false;
  let cancelled = false;

  job.on('cancel', () => {
    cancelled = true;
    chunks.length = 0;
    try { job.destroy(); } catch { /* уже закрыт */ }
  });
  job.on('data', (d) => {
    if (cancelled) return;
    total += d.length;
    if (total > MAX_JOB_BYTES) {
      if (!overflow) {
        overflow = true;
        log.warn('airprint: задание больше 80 МБ, отклонено');
      }
      chunks.length = 0;
      return;
    }
    chunks.push(d);
  });
  job.on('error', (e) => {
    chunks.length = 0;
    log.error('airprint: поток задания оборван: ' + e.message);
  });
  job.on('end', async () => {
    if (overflow || cancelled) return;
    const buf = Buffer.concat(chunks);
    chunks.length = 0;
    let tempPath = null;
    try {
      if (!buf.length) {
        log.warn(`airprint: пустое задание «${job.name || 'без имени'}»`);
        return;
      }
      const kind = sniff(buf);
      if (!kind) {
        log.warn(`airprint: неподдерживаемый формат (${buf.length} байт) от «${job.name || 'без имени'}»`);
        return;
      }
      const ext = kind === 'pdf' ? '.pdf' : '.jpg';
      tempPath = path.join(config.TMP_DIR, 'uploads', `airprint-${crypto.randomBytes(8).toString('hex')}${ext}`);
      await fs.promises.writeFile(tempPath, buf);

      const settings = config.readSettings();
      let name = String(job.name || 'печать с iPhone').replace(/[\\/:*?"<>|\r\n]/g, ' ').trim().slice(0, 120) || 'печать с iPhone';
      // В job-name iOS часто уже есть .pdf — не дублируем расширение.
      if (name.toLowerCase().endsWith(ext)) name = name.slice(0, -ext.length);
      const copies = Math.min(9, Math.max(1, Number(job.copies) || 1));

      // Параметры задания из iOS: бумага и ориентация.
      const mediaMap = {
        'iso_a4_210x297mm': 'A4',
        'iso_a5_148x210mm': 'A5',
        'na_letter_8.5x11in': 'Letter',
      };
      const paper = mediaMap[String(job.media || '').toLowerCase()] || settings.paper;
      let orientation = 'auto';
      if (job.orientationRequested === 4) orientation = 'landscape';
      else if (job.orientationRequested === 3 || job.orientationRequested === 5) orientation = 'portrait';

      const created = jobs.createJob({
        tempPath,
        fileName: name + ext,
        size: buf.length,
        kind,
        options: { copies, paper, orientation, dpi: settings.dpi, dryRun: false },
      });
      tempPath = null; // файлом теперь владеет createJob
      log.info(`airprint: задание ${created.id} принято (${kind}, ${buf.length} байт, «${job.name || 'без имени'}»)`);
    } catch (e) {
      if (tempPath) {
        try { fs.rmSync(tempPath, { force: true }); } catch { /* уже нет */ }
      }
      log.error('airprint: ' + (e instanceof Error ? e.message : String(e)));
    }
  });
}

function start() {
  if (printer) return printer;
  try {
    printer = new Printer({
      name: PRINTER_NAME,
      makeModel: PRINTER_NAME,
      uuid: stableUuid(),
      port: IPP_PORT,
      zeroconf: false,
      // iOS строит Print-Job по этому URI и резолвит хост: без .local не может.
      uri: `ipp://${os.hostname().toLowerCase()}.local:${IPP_PORT}/ipp/print`,
    });
    printer.on('job', onJob);
    printer.on('operation', (body) => {
      log.info(`airprint: IPP операция ${body.operationId} (v${body.version.major}.${body.version.minor})`);
    });
    printer.on('error', (e) => log.error('airprint: ' + (e && e.message)));
    printer.on('ippreqerr', (info) => {
      log.warn(`airprint: IPP-запрос не разобрался (${info.bytes} байт)`);
    });
    printer.on('ipperror', (e) => {
      log.error('airprint: ошибка обработки IPP: ' + (e instanceof Error ? e.stack : String(e)));
    });
    let lastRequestedLog = 0;
    printer.on('ipprequested', (list) => {
      const now = Date.now();
      if (now - lastRequestedLog < 3000) return;
      lastRequestedLog = now;
      const text = Array.isArray(list) ? list.join(',') : String(list);
      log.info(`airprint: запрошены атрибуты: ${text.slice(0, 400)}`);
    });
    if (printer.server) {
      printer.server.on('error', (e) => {
        log.error(`airprint: сервер IPP: ${e && e.message}`);
      });
      printer.server.on('connection', (sock) => {
        log.info(`airprint: TCP-подключение от ${sock.remoteAddress || '?'}`);
      });
      printer.server.on('request', (req) => {
        log.info(`airprint: HTTP ${req.method} ${req.url} (${req.headers['content-type'] || 'без content-type'}, ${req.headers['content-length'] || '?'} байт)`);
      });
    }

    const cfg = {
      name: PRINTER_NAME,
      type: 'ipp',
      // AirPrint ищет сервис в том числе по подтипу _universal.
      subtypes: ['universal'],
      port: IPP_PORT,
      // SRV-цель должна быть FQDN в зоне .local, иначе iOS не резолвит хост
      // (bonjour-service по умолчанию берёт голое os.hostname()).
      host: `${os.hostname().toLowerCase()}.local`,
      txt: {
        txtvers: '1',
        qtotal: '1',
        rp: 'ipp/print',
        ty: PRINTER_NAME,
        note: 'Печатный цех',
        product: '(HP LaserJet P2015)',
        pdl: 'application/pdf,image/jpeg,image/png',
        Color: 'F',
        Duplex: 'F',
        Scan: 'F',
        Fax: 'F',
        // AirPrint-принтеры обязаны заявлять растровый URF; iOS всё равно шлёт PDF.
        URF: 'W8,SRGB24,CP1,RS300-600',
        kind: 'document,envelope,photo',
        PaperMax: 'legal-A4',
        air: 'username,password',
        usb_MFG: 'HP',
        usb_MDL: 'LaserJet P2015',
        UUID: stableUuid(),
      },
    };

    // У Bonjour-серверов нет своего обработчика 'error': сбой bind mDNS иначе
    // уходит в uncaughtException и роняет весь сервис.
    const watchMdns = (client, label) => {
      const mdns = client && client.server && client.server.mdns;
      if (mdns) mdns.on('error', (e) => log.error(`airprint: mDNS ${label}: ${e && e.message}`));
    };

    // IPv4-ответчик слушает 0.0.0.0: браузеры на Windows тоже держат 5353,
    // и привязка к конкретному адресу оставляла нас без multicast.
    bonjour = new Bonjour(
      {},
      (err) => log.error('airprint: bonjour ' + (err && err.message)),
    );
    watchMdns(bonjour, 'IPv4');
    service = bonjour.publish(cfg);
    service.on('error', (e) => log.error('airprint: bonjour ' + (e && e.message)));

    // iPhone ищет принтеры по IPv6 (ff02::fb) — нужен отдельный udp6-ответчик.
    const iface6 = lanIPv6();
    if (iface6) {
      try {
        bonjour6 = new Bonjour(
          { type: 'udp6', ip: 'ff02::fb', interface: iface6 },
          (err) => log.error('airprint: bonjour6 ' + (err && err.message)),
        );
        watchMdns(bonjour6, 'IPv6');
        service6 = bonjour6.publish(cfg);
        service6.on('error', (e) => log.error('airprint: bonjour6 ' + (e && e.message)));
        log.info(`AirPrint: IPv6-анонс на ${iface6}`);
      } catch (e) {
        log.error('airprint: IPv6-анонс не поднялся: ' + (e instanceof Error ? e.message : String(e)));
      }
    }
    log.info(`AirPrint: сервис «${PRINTER_NAME}» слушает ${IPP_PORT} и анонсирован в Bonjour`);
    return printer;
  } catch (e) {
    log.error('airprint не запустился: ' + (e instanceof Error ? e.message : String(e)));
    return null;
  }
}

module.exports = { start, IPP_PORT, PRINTER_NAME };
