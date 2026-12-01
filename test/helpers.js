'use strict';

// Общие помощники тестов: изолированные каталоги состояния и ожидание.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * Выделить временные каталоги под data/tmp/logs и прописать их в env.
 * Вызывать до require('../lib/config'), иначе конфиг возьмёт рабочие папки.
 * @param {string} tag
 * @returns {string} базовый каталог
 */
function tempState(tag) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `printweb-${tag}-`));
  process.env.PRINTWEB_DATA_DIR = path.join(base, 'data');
  process.env.PRINTWEB_TMP_DIR = path.join(base, 'tmp');
  process.env.PRINTWEB_LOG_DIR = path.join(base, 'logs');
  return base;
}

/**
 * Ждать, пока fn вернёт истинное значение.
 * @param {() => unknown} fn
 * @param {{timeout?: number, interval?: number}} [opts]
 */
async function waitFor(fn, { timeout = 5000, interval = 25 } = {}) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await fn();
    if (result) return result;
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`waitFor: условие не наступило за ${timeout} мс`);
}

/** Удалить временный каталог теста. */
function cleanup(base) {
  try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* занято — оставит ОС */ }
}

module.exports = { tempState, waitFor, cleanup };
