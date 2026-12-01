'use strict';

// Быстрая проверка синтаксиса всех JS-файлов проекта (npm run check).
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const skip = new Set(['node_modules', '.git', 'tools', 'data', 'tmp', 'logs', 'screenshots']);
const files = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (full.endsWith('.js')) files.push(full);
  }
}

walk(root);

let failed = 0;
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (e) {
    failed += 1;
    console.error('FAIL', path.relative(root, file));
    if (e.stderr) console.error(e.stderr.toString());
  }
}

if (failed) {
  console.error(`${failed} file(s) failed`);
  process.exit(1);
}
console.log(`OK: ${files.length} files`);
