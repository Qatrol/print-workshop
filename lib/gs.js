'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./config');

/** Кандидаты из PATH: gs может прийти из snap, nix или brew. */
function pathCandidates() {
  const name = process.platform === 'win32' ? 'gswin64c.exe' : 'gs';
  const out = [];
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (dir) out.push(path.join(dir, name));
  }
  return out;
}

function candidates() {
  const list = [process.env.GS_BIN];
  if (process.platform === 'win32') {
    list.push(
      path.join(ROOT, 'tools', 'gs', 'bin', 'gswin64c.exe'),
      path.join(ROOT, 'tools', 'gs', 'gswin64c.exe'),
    );
    try {
      const base = 'C:/Program Files/gs';
      for (const dir of fs.readdirSync(base)) {
        list.push(path.join(base, dir, 'bin', 'gswin64c.exe'));
      }
    } catch { /* нет системного GS — не страшно */ }
  } else {
    // Linux/macOS: apt install ghostscript или brew install ghostscript.
    list.push('/usr/bin/gs', '/usr/local/bin/gs', '/opt/homebrew/bin/gs', '/snap/bin/gs');
  }
  return list.concat(pathCandidates());
}

let cached;
/** @returns {string|null} путь к Ghostscript или null */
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
