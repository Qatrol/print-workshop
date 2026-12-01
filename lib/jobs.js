'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('./config');
const log = require('./log');
const { convertToPcl } = require('./convert');
const { sendRawFile } = require('./printer');

const MAX_HISTORY = 300;
const PCL_TTL_DAYS = 7;
const MAX_QUEUE = 200;

/** @type {Array<object>} */
let history = [];
/** @type {string[]} */
let queue = [];
let draining = false;
let busyId = null;

function newId() {
  return Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function persistent(job) {
  const { srcPath, workDir, ...rest } = job;
  return rest;
}

let saveTimer = null;

function doSaveHistory() {
  try {
    const tmp = config.HISTORY_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(history.map(persistent), null, 2));
    fs.renameSync(tmp, config.HISTORY_FILE);
  } catch (e) {
    log.error('Не удалось сохранить историю: ' + e.message);
  }
}

/** Батчинг: серия быстрых изменений пишется одним файлом. */
function saveHistory() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    doSaveHistory();
  }, 150);
}

function removePcl(job) {
  if (!job.pclFile) return;
  try { fs.rmSync(job.pclFile, { force: true }); } catch { /* уже нет */ }
  job.pclFile = null;
}

function cleanupWorkDir(job) {
  if (!job.workDir) return;
  try { fs.rmSync(job.workDir, { recursive: true, force: true }); } catch { /* занят — дочистит Windows */ }
}

function cleanupOldPcl() {
  const cutoff = Date.now() - PCL_TTL_DAYS * 86400000;
  try {
    for (const f of fs.readdirSync(config.JOBS_DIR)) {
      const p = path.join(config.JOBS_DIR, f);
      try {
        if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { force: true });
      } catch { /* пропускаем */ }
    }
  } catch { /* папки нет — создаст config */ }
  let changed = false;
  for (const job of history) {
    if (job.pclFile && !fs.existsSync(job.pclFile)) {
      job.pclFile = null;
      changed = true;
    }
  }
  if (changed) saveHistory();
}

const STATUSES = new Set(['queued', 'converting', 'printing', 'done', 'error']);

/** Приведение записи истории к ожидаемой схеме: битые поля не должны ронять UI. */
function normalizeJob(raw) {
  if (!raw || typeof raw !== 'object' || !raw.id || !raw.fileName) return null;
  const o = raw.options && typeof raw.options === 'object' ? raw.options : {};
  return {
    id: String(raw.id),
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: raw.updatedAt || raw.createdAt || new Date().toISOString(),
    fileName: String(raw.fileName).slice(0, 200),
    size: Number(raw.size) || 0,
    kind: ['pdf', 'image', 'office'].includes(raw.kind) ? raw.kind : 'unknown',
    options: {
      copies: Math.min(9, Math.max(1, Number(o.copies) || 1)),
      paper: ['A4', 'A5', 'Letter'].includes(o.paper) ? o.paper : 'A4',
      orientation: ['auto', 'portrait', 'landscape'].includes(o.orientation) ? o.orientation : 'auto',
      dpi: [300, 600].includes(Number(o.dpi)) ? Number(o.dpi) : 300,
      dryRun: Boolean(o.dryRun),
    },
    status: STATUSES.has(raw.status) ? raw.status : 'error',
    message: String(raw.message || ''),
    pages: raw.pages == null ? null : Number(raw.pages) || null,
    pclFile: typeof raw.pclFile === 'string' ? raw.pclFile : null,
  };
}

function init() {
  try {
    const raw = JSON.parse(fs.readFileSync(config.HISTORY_FILE, 'utf8'));
    history = Array.isArray(raw)
      ? raw.map(normalizeJob).filter(Boolean).slice(0, MAX_HISTORY)
      : [];
  } catch {
    history = [];
  }
  // Задания, прерванные перезапуском, помечаем ошибкой — исходники уже удалены.
  for (const job of history) {
    if (job.status === 'queued' || job.status === 'converting' || job.status === 'printing') {
      job.status = 'error';
      job.message = 'Прервано перезапуском сервера';
      job.updatedAt = new Date().toISOString();
    }
  }
  saveHistory();

  // Всё, что осталось в work после рестарта, уже не нужно: статусы помечены ошибкой.
  try {
    const workBase = path.join(config.DATA_DIR, 'work');
    for (const f of fs.readdirSync(workBase)) {
      try { fs.rmSync(path.join(workBase, f), { recursive: true, force: true }); } catch { /* занято */ }
    }
  } catch { /* папки ещё нет */ }
  try { fs.rmSync(path.join(config.TMP_DIR, 'uploads'), { recursive: true, force: true }); } catch { /* ок */ }
  fs.mkdirSync(path.join(config.TMP_DIR, 'uploads'), { recursive: true });

  cleanupOldPcl();
  setInterval(cleanupOldPcl, 3600000).unref();
}

function trim() {
  while (history.length > MAX_HISTORY) {
    // Не выкидываем задания, которые сейчас печатаются или ждут в очереди.
    let idx = -1;
    for (let i = history.length - 1; i >= 0; i--) {
      const j = history[i];
      if (j.id !== busyId && !queue.includes(j.id)) {
        idx = i;
        break;
      }
    }
    if (idx === -1) break;
    const [dropped] = history.splice(idx, 1);
    removePcl(dropped);
    cleanupWorkDir(dropped);
  }
}

/**
 * Завести задание печати.
 * @param {{tempPath: string, fileName: string, size: number, kind: string, options: object}} p
 * @returns {object} публичное представление задания
 */
function createJob({ tempPath, fileName, size, kind, options }) {
  // Единая точка лимита очереди для всех входов: сайт и AirPrint.
  if (queue.length + (busyId ? 1 : 0) >= MAX_QUEUE) {
    const err = new Error('Очередь переполнена — дождитесь, пока напечатается текущее');
    err.code = 'QUEUE_FULL';
    throw err;
  }
  const id = newId();
  const workDir = path.join(config.DATA_DIR, 'work', id);
  fs.mkdirSync(workDir, { recursive: true });
  const ext = (path.extname(fileName).toLowerCase() || '.bin').replace(/[^.a-z0-9]/g, '') || '.bin';
  const srcPath = path.join(workDir, 'input' + ext);
  fs.renameSync(tempPath, srcPath);

  const now = new Date().toISOString();
  const job = {
    id,
    createdAt: now,
    updatedAt: now,
    fileName,
    size,
    kind,
    options,
    status: 'queued',
    message: '',
    pages: null,
    pclFile: null,
    srcPath,
    workDir,
  };
  history.unshift(job);
  trim();
  saveHistory();
  queue.push(id);
  drain().catch((e) => log.error('drain: ' + (e instanceof Error ? e.message : String(e))));
  return toPublic(job);
}

/** Абсолютные пути в ошибках наружу не отдаём. */
function redactPaths(text) {
  return String(text).replace(/[A-Za-z]:\\[^\s"',;)]+/g, '<путь>');
}

/** @param {object} job */
function toPublic(job) {
  return {
    id: job.id,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    fileName: job.fileName,
    size: job.size,
    kind: job.kind,
    options: job.options,
    status: job.status,
    message: job.message ? redactPaths(job.message) : '',
    pages: job.pages,
    canRetry: Boolean(job.pclFile) && job.status !== 'queued' && job.status !== 'converting' && job.status !== 'printing',
  };
}

function update(job, patch) {
  Object.assign(job, patch, { updatedAt: new Date().toISOString() });
  saveHistory();
}

async function processJob(job) {
  const settings = config.readSettings();
  let pclFile = job.pclFile && fs.existsSync(job.pclFile) ? job.pclFile : null;

  if (!pclFile) {
    update(job, { status: 'converting', message: '' });
    if (!job.srcPath || !fs.existsSync(job.srcPath)) {
      throw new Error('Исходный файл потерян — отправьте файл заново');
    }
    const result = await convertToPcl({
      src: job.srcPath,
      kind: job.kind,
      opts: job.options,
      workDir: job.workDir,
    });
    pclFile = path.join(config.JOBS_DIR, job.id + '.pcl');
    try { fs.rmSync(pclFile, { force: true }); } catch { /* ещё нет */ }
    fs.renameSync(result.pclPath, pclFile);
    update(job, { pages: result.pages, pclFile });
  }

  update(job, { status: 'printing', message: '' });
  if (job.options.dryRun) {
    update(job, { status: 'done', message: 'конвертация проверена, без печати' });
    return;
  }
  const copies = Number(job.options.copies) || 1;
  for (let i = 0; i < copies; i++) {
    await sendRawFile(pclFile, settings.printerHost, settings.printerPort);
    if (i < copies - 1) await sleep(250);
  }
  update(job, {
    status: 'done',
    message: copies > 1 ? `отправлено ×${copies}` : 'отправлено на печать',
  });
}

async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (queue.length) {
      const id = queue.shift();
      const job = history.find((j) => j.id === id);
      if (!job) continue;
      busyId = id;
      try {
        await processJob(job);
        log.info(`job ${id} done: ${job.fileName}`);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        log.error(`job ${id} error: ${message}`);
        update(job, { status: 'error', message });
      } finally {
        busyId = null;
        cleanupWorkDir(job);
      }
    }
  } finally {
    draining = false;
  }
}

/** @param {number} [limit] */
function listJobs(limit = 100) {
  return history.slice(0, limit).map(toPublic);
}

/** @param {string} id */
function retryJob(id) {
  const job = history.find((j) => j.id === id);
  if (!job) return { code: 404, error: 'Задание не найдено' };
  if (busyId === id || queue.includes(id)) return { code: 409, error: 'Задание уже в работе' };
  if (!job.pclFile || !fs.existsSync(job.pclFile)) {
    return { code: 409, error: 'Сохранённый поток потерян — отправьте файл заново' };
  }
  if (queue.length + (busyId ? 1 : 0) >= MAX_QUEUE) {
    return { code: 429, error: 'Очередь переполнена — дождитесь, пока напечатается текущее' };
  }
  // Повтор всегда печатает по-настоящему, даже если задание было dry-run.
  update(job, { status: 'queued', message: '', options: { ...job.options, dryRun: false } });
  queue.push(id);
  drain().catch((e) => log.error('drain: ' + (e instanceof Error ? e.message : String(e))));
  return { job: toPublic(job) };
}

/** @param {string} id */
function deleteJob(id) {
  const idx = history.findIndex((j) => j.id === id);
  if (idx === -1) return { code: 404, error: 'Задание не найдено' };
  const job = history[idx];
  if (busyId === id || queue.includes(id)) return { code: 409, error: 'Задание сейчас печатается' };
  history.splice(idx, 1);
  removePcl(job);
  cleanupWorkDir(job);
  saveHistory();
  return { ok: true };
}

function clearJobs() {
  const keep = [];
  for (const job of history) {
    if (busyId === job.id || queue.includes(job.id)) {
      keep.push(job);
      continue;
    }
    removePcl(job);
    cleanupWorkDir(job);
  }
  history = keep;
  saveHistory();
  return { ok: true, kept: keep.length };
}

function stats() {
  return { pending: queue.length, busy: busyId !== null };
}

module.exports = {
  init,
  createJob,
  listJobs,
  retryJob,
  deleteJob,
  clearJobs,
  stats,
};
