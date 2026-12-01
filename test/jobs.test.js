'use strict';

const { tempState, waitFor, cleanup } = require('./helpers');
const base = tempState('jobs');

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { test } = require('node:test');
const assert = require('node:assert/strict');

// Конвейер подменяем: проверяем очередь и отправку, не Ghostscript.
// Патч ставится до require('../lib/jobs'), он захватывает convertToPcl при загрузке.
const convert = require('../lib/convert');
const RELAY_PAYLOAD = 'FAKE-PCL-STREAM';
convert.convertToPcl = async ({ workDir }) => {
  const pclPath = path.join(workDir, 'fake.pcl');
  fs.writeFileSync(pclPath, Buffer.from(RELAY_PAYLOAD));
  return { pclPath, pages: 1, size: RELAY_PAYLOAD.length };
};

const config = require('../lib/config');
const jobs = require('../lib/jobs');

let relay;

function fakeRelay() {
  let bytes = 0;
  const server = net.createServer((sock) => {
    sock.on('data', (d) => { bytes += d.length; });
    sock.on('end', () => sock.end());
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, bytes: () => bytes });
    });
  });
}

function options(extra = {}) {
  return { copies: 1, paper: 'A4', orientation: 'auto', dpi: 300, dryRun: false, ...extra };
}

const incoming = path.join(base, 'incoming');
fs.mkdirSync(incoming, { recursive: true });
let inputSeq = 0;

function inputFile() {
  inputSeq += 1;
  const file = path.join(incoming, `input-${inputSeq}.pdf`);
  fs.writeFileSync(file, '%PDF-1.4 test');
  return file;
}

function createJob(jobOptions = options()) {
  return jobs.createJob({
    tempPath: inputFile(),
    fileName: 'док.pdf',
    size: 12,
    kind: 'pdf',
    options: jobOptions,
  });
}

async function waitDone(id) {
  const job = await waitFor(() => jobs.listJobs().find(
    (j) => j.id === id && (j.status === 'done' || j.status === 'error'),
  ));
  if (job.status !== 'done') throw new Error('Задание упало: ' + job.message);
  return job;
}

test.before(async () => {
  relay = await fakeRelay();
  config.writeSettings({ printerHost: '127.0.0.1', printerPort: relay.port });
  jobs.init();
});

test.after(async () => {
  await new Promise((resolve) => relay.server.close(resolve));
  cleanup(base);
});

test('задание доходит до релея и получает статус done', async () => {
  const before = relay.bytes();
  const job = createJob();
  await waitDone(job.id);
  await waitFor(() => relay.bytes() - before === RELAY_PAYLOAD.length);
  assert.equal(relay.bytes() - before, RELAY_PAYLOAD.length);
});

test('dryRun конвертирует, но не отправляет', async () => {
  const before = relay.bytes();
  const job = createJob(options({ dryRun: true }));
  const done = await waitDone(job.id);
  assert.match(done.message, /без печати/);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(relay.bytes(), before);
});

test('retry повторяет отправку сохранённого потока', async () => {
  const job = createJob();
  await waitDone(job.id);
  const before = relay.bytes();
  const result = jobs.retryJob(job.id);
  assert.ok(result.job, result.error);
  await waitFor(() => relay.bytes() - before === RELAY_PAYLOAD.length);
  assert.equal(relay.bytes() - before, RELAY_PAYLOAD.length);
});

test('наружу не уходят внутренние пути', () => {
  const [job] = jobs.listJobs(1);
  assert.ok(job);
  assert.equal(job.srcPath, undefined);
  assert.equal(job.pclFile, undefined);
});

test('deleteJob убирает завершённое задание', async () => {
  const job = createJob();
  await waitDone(job.id);
  assert.deepEqual(jobs.deleteJob(job.id), { ok: true });
  assert.equal(jobs.listJobs().some((j) => j.id === job.id), false);
});

test('init помечает задания, прерванные перезапуском, ошибкой', () => {
  const now = new Date().toISOString();
  fs.writeFileSync(config.HISTORY_FILE, JSON.stringify([{
    id: 'stale-1',
    createdAt: now,
    updatedAt: now,
    fileName: 'старое.pdf',
    size: 10,
    kind: 'pdf',
    options: options(),
    status: 'printing',
    message: '',
    pages: null,
    pclFile: null,
  }]));
  jobs.init();
  const [job] = jobs.listJobs(1);
  assert.equal(job.id, 'stale-1');
  assert.equal(job.status, 'error');
  assert.match(job.message, /Прервано/);
});
