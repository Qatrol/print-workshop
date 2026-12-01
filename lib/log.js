'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { LOG_DIR } = require('./config');

const LOG_FILE = path.join(LOG_DIR, 'server.log');
const OLD_FILE = path.join(LOG_DIR, 'server.old.log');
const MAX_BYTES = 5 * 1024 * 1024;
const CHECK_INTERVAL_MS = 60 * 1000;

let stream = null;
let lastCheck = 0;

function openStream() {
  stream = fs.createWriteStream(LOG_FILE, { flags: 'a' });
  stream.on('error', (err) => {
    // Диск/антивирус отказал — уходим в stderr и больше не считаем, что пишем в файл.
    try { process.stderr.write(`log write failed: ${err.message}\n`); } catch { /* некуда */ }
    stream = null;
  });
}

function rotateIfNeeded() {
  const now = Date.now();
  if (now - lastCheck < CHECK_INTERVAL_MS) return;
  lastCheck = now;
  let wasClosed = false;
  try {
    if (!stream || fs.statSync(LOG_FILE).size <= MAX_BYTES) return;
    stream.end();
    wasClosed = true;
    try { fs.rmSync(OLD_FILE, { force: true }); } catch { /* нет старого */ }
    fs.renameSync(LOG_FILE, OLD_FILE);
  } catch { /* rename не удался (файл занят) */ }
  // Поток закрыт в любом случае — иначе логи пропадут до рестарта.
  if (wasClosed) openStream();
}

function init() {
  try {
    if (fs.statSync(LOG_FILE).size > MAX_BYTES) {
      try { fs.rmSync(OLD_FILE, { force: true }); } catch { /* нет старого */ }
      fs.renameSync(LOG_FILE, OLD_FILE);
    }
  } catch {
    /* файла ещё нет — нормально */
  }
  openStream();
}

function line(level, msg) {
  // Переводы строк в имени файла/ошибке не должны подделывать строки лога.
  const safe = String(msg).replace(/[\r\n\u0000-\u001f]+/g, ' ');
  const text = `[${new Date().toISOString()}] ${level} ${safe}\n`;
  if (stream) stream.write(text);
  if (process.env.PRINTWEB_DEBUG) process.stdout.write(text);
  rotateIfNeeded();
}

/** Синхронная запись для фатальных ошибок: буферизованный поток мог не успеть. */
function fatalSync(msg) {
  const safe = String(msg).replace(/[\r\n\u0000-\u001f]+/g, ' ');
  const text = `[${new Date().toISOString()}] FATAL ${safe}\n`;
  try { fs.appendFileSync(LOG_FILE, text); } catch { /* диск недоступен */ }
  try { process.stderr.write(text); } catch { /* некуда */ }
}

module.exports = {
  init,
  fatalSync,
  info: (msg) => line('INFO', msg),
  warn: (msg) => line('WARN', msg),
  error: (msg) => line('ERROR', msg),
};
