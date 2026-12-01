'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./config');

function candidates() {
  const list = [
    process.env.GS_BIN,
    path.join(ROOT, 'tools', 'gs', 'bin', 'gswin64c.exe'),
    path.join(ROOT, 'tools', 'gs', 'gswin64c.exe'),
  ];
  try {
    const base = 'C:/Program Files/gs';
    for (const dir of fs.readdirSync(base)) {
      list.push(path.join(base, dir, 'bin', 'gswin64c.exe'));
    }
  } catch { /* нет системного GS — не страшно */ }
  return list;
}

let cached;
/** @returns {string|null} путь к gswin64c.exe или null */
function gsPath() {
  if (cached === undefined) {
    cached = null;
    for (const p of candidates()) {
      if (p && fs.existsSync(p)) { cached = p; break; }
    }
  }
  return cached;
}

module.exports = { gsPath };
