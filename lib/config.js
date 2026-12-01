'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
// Каталоги состояния можно вынести через env: так тесты не трогают рабочие
// данные, а сервис запускается из любой папки без правки кода.
const DATA_DIR = process.env.PRINTWEB_DATA_DIR || path.join(ROOT, 'data');
const TMP_DIR = process.env.PRINTWEB_TMP_DIR || path.join(ROOT, 'tmp');
const LOG_DIR = process.env.PRINTWEB_LOG_DIR || path.join(ROOT, 'logs');
const JOBS_DIR = path.join(DATA_DIR, 'jobs');
const PUBLIC_DIR = path.join(ROOT, 'public');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');

for (const dir of [DATA_DIR, TMP_DIR, LOG_DIR, JOBS_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

function envPort() {
  const raw = process.env.PRINTWEB_PORT;
  if (raw === undefined || raw === '') return null;
  const text = String(raw).trim();
  // Строгая проверка: опечатка в задаче не должна тихо поднимать сервис
  // на другом порту, пока фаервол и скрипты настроены на заявленный.
  if (!/^\d{1,5}$/.test(text) || Number(text) < 1 || Number(text) > 65535) {
    throw new Error(`PRINTWEB_PORT должен быть числом от 1 до 65535, получено: ${raw}`);
  }
  return Number(text);
}

const SERVER_PORT = envPort() || 8090;

const DEFAULT_SETTINGS = Object.freeze({
  printerHost: '192.168.1.102',
  printerPort: 9100,
  paper: 'A4',
  dpi: 300,
});

const PAPERS = new Set(['A4', 'A5', 'Letter']);
const DPIS = new Set([300, 600]);

function sanitize(patch) {
  const out = {};
  if (patch.printerHost !== undefined) {
    const host = String(patch.printerHost).trim();
    if (!/^[a-zA-Z0-9.-]{1,253}$/.test(host)) throw new Error('Некорректный адрес принтера');
    out.printerHost = host;
  }
  if (patch.printerPort !== undefined) {
    const port = Number(patch.printerPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Некорректный порт принтера');
    out.printerPort = port;
  }
  if (patch.paper !== undefined) {
    if (!PAPERS.has(patch.paper)) throw new Error('Некорректный размер бумаги');
    out.paper = patch.paper;
  }
  if (patch.dpi !== undefined) {
    const dpi = Number(patch.dpi);
    if (!DPIS.has(dpi)) throw new Error('Некорректное разрешение (300 или 600)');
    out.dpi = dpi;
  }
  return out;
}

function readSettings() {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
  const out = { ...DEFAULT_SETTINGS };
  if (raw && typeof raw === 'object') {
    // Валидируем по одному полю: одно битое значение не должно сбрасывать остальные.
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      try {
        const sanitized = sanitize({ [key]: raw[key] });
        if (sanitized[key] !== undefined) out[key] = sanitized[key];
      } catch { /* битое поле — оставляем дефолт */ }
    }
  }
  return out;
}

function writeSettings(patch) {
  const next = { ...readSettings(), ...sanitize(patch) };
  const tmp = SETTINGS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, SETTINGS_FILE);
  return next;
}

module.exports = {
  ROOT,
  DATA_DIR,
  TMP_DIR,
  LOG_DIR,
  JOBS_DIR,
  PUBLIC_DIR,
  SETTINGS_FILE,
  HISTORY_FILE,
  SERVER_PORT,
  DEFAULT_SETTINGS,
  readSettings,
  writeSettings,
};
