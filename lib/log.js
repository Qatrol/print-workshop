'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { LOG_DIR } = require('./config');

const LOG_FILE = path.join(LOG_DIR, 'server.log');
const MAX_BYTES = 5 * 1024 * 1024;

let stream = null;

function init() {
  try {
    const st = fs.statSync(LOG_FILE);
    if (st.size > MAX_BYTES) fs.renameSync(LOG_FILE, LOG_FILE.replace(/\.log$/, '.old.log'));
  } catch {
    /* файла ещё нет — нормально */
  }
  stream = fs.createWriteStream(LOG_FILE, { flags: 'a' });
  stream.on('error', (err) => {
    // Диск/антивирус отказал — уходим в stderr и больше не считаем, что пишем в файл.
    try { process.stderr.write(`log write failed: ${err.message}\n`); } catch { /* некуда */ }
    stream = null;
  });
}

function line(level, msg) {
  // Переводы строк в имени файла/ошибке не должны подделывать строки лога.
  const safe = String(msg).replace(/[\r\n\u0000-\u001f]+/g, ' ');
  const text = `[${new Date().toISOString()}] ${level} ${safe}\n`;
  if (stream) stream.write(text);
  if (process.env.PRINTWEB_DEBUG) process.stdout.write(text);
}

module.exports = {
  init,
  info: (msg) => line('INFO', msg),
  warn: (msg) => line('WARN', msg),
  error: (msg) => line('ERROR', msg),
};
