'use strict';

const { tempState, cleanup } = require('./helpers');
const base = tempState('server');

const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../lib/config');
const { start } = require('../server');

let server;
let port;

function request(opts = {}) {
  const { method = 'GET', path: reqPath = '/', headers = {}, body } = opts;
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

before(async () => {
  // Порт 1 закрыт — checkReachable отвечает false быстро, без сети.
  config.writeSettings({ printerHost: '127.0.0.1', printerPort: 1 });
  // Только loopback: тесты не должны открывать API в локальную сеть.
  server = await start(0, { airprint: false, host: '127.0.0.1' });
  port = server.address().port;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  cleanup(base);
});

test('health отвечает и ставит защитные заголовки', async () => {
  const res = await request({ path: '/api/health' });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true });
  assert.match(res.headers['content-security-policy'], /default-src 'self'/);
  assert.equal(res.headers['x-frame-options'], 'DENY');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['cache-control'], 'no-store');
});

test('status отдаёт фактический порт и очередь', async () => {
  const res = await request({ path: '/api/status' });
  assert.equal(res.status, 200);
  const data = JSON.parse(res.body);
  assert.equal(data.port, port);
  assert.equal(typeof data.queue.pending, 'number');
});

test('чужой Host получает 421', async () => {
  const res = await request({ path: '/api/health', headers: { Host: 'evil.example.com' } });
  assert.equal(res.status, 421);
});

test('POST с чужого Origin отклоняется', async () => {
  const res = await request({
    method: 'PUT',
    path: '/api/settings',
    headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example.com' },
    body: JSON.stringify({ paper: 'A5' }),
  });
  assert.equal(res.status, 403);
});

test('Sec-Fetch-Site cross-site отклоняется', async () => {
  const res = await request({
    method: 'PUT',
    path: '/api/settings',
    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
    body: JSON.stringify({ paper: 'A5' }),
  });
  assert.equal(res.status, 403);
});

test('свой Origin принимается, настройки сохраняются', async () => {
  const res = await request({
    method: 'PUT',
    path: '/api/settings',
    headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
    body: JSON.stringify({ paper: 'A5' }),
  });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).settings.paper, 'A5');
});

test('невалидные настройки — 400', async () => {
  const res = await request({
    method: 'PUT',
    path: '/api/settings',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ printerHost: 'a b<script>' }),
  });
  assert.equal(res.status, 400);
});

test('печать без файлов — 400', async () => {
  const res = await request({ method: 'POST', path: '/api/print' });
  assert.equal(res.status, 400);
  assert.match(JSON.parse(res.body).error, /Файлы не получены/);
});

test('повтор несуществующего задания — 404', async () => {
  const res = await request({ method: 'POST', path: '/api/jobs/nope/retry' });
  assert.equal(res.status, 404);
});

test('неизвестный API — 404 JSON', async () => {
  const res = await request({ path: '/api/nope' });
  assert.equal(res.status, 404);
  assert.ok(JSON.parse(res.body).error);
});

test('главная страница отдаётся', async () => {
  const res = await request({ path: '/' });
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/html/);
});

test('занятый порт: start отклоняет, данные живого сервиса не тронуты', async () => {
  // Express 5 вызывает колбэк app.listen и при ошибке bind — init на чужой
  // рабочей папке пометил бы задания ошибкой и снёс work. Проверяем, что нет.
  fs.mkdirSync(path.join(config.DATA_DIR, 'work'), { recursive: true });
  const marker = path.join(config.DATA_DIR, 'work', 'marker.tmp');
  fs.writeFileSync(marker, 'жив');
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const busyPort = blocker.address().port;
  try {
    await assert.rejects(
      start(busyPort, { airprint: false, host: '127.0.0.1' }),
      /занять порт|EADDRINUSE/,
    );
    assert.ok(fs.existsSync(marker), 'jobs.init не должен запускаться при неудачном bind');
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
    fs.rmSync(marker, { force: true });
  }
});
