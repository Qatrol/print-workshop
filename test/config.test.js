'use strict';

const { tempState, cleanup } = require('./helpers');
const base = tempState('config');

const fs = require('node:fs');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../lib/config');

after(() => cleanup(base));

test('без файла настроек возвращаются дефолты', () => {
  const s = config.readSettings();
  assert.deepEqual(s, config.DEFAULT_SETTINGS);
});

test('одно битое поле не сбрасывает остальные', () => {
  fs.writeFileSync(config.SETTINGS_FILE, JSON.stringify({
    printerHost: '10.0.0.5', printerPort: 9100, paper: 'A5', dpi: 12345,
  }));
  const s = config.readSettings();
  assert.equal(s.printerHost, '10.0.0.5');
  assert.equal(s.paper, 'A5');
  assert.equal(s.dpi, 300);
});

test('writeSettings отвергает мусор', () => {
  assert.throws(() => config.writeSettings({ printerHost: 'evil<script>' }), /адрес/);
  assert.throws(() => config.writeSettings({ printerPort: 70000 }), /порт/);
  assert.throws(() => config.writeSettings({ paper: 'B7' }), /бумаг/);
  assert.throws(() => config.writeSettings({ dpi: 1200 }), /разрешени/);
});

test('writeSettings сохраняет валидные значения', () => {
  const s = config.writeSettings({ printerPort: 9101, dpi: 600 });
  assert.equal(s.printerPort, 9101);
  assert.equal(config.readSettings().dpi, 600);
});

test('битый JSON не роняет чтение', () => {
  fs.writeFileSync(config.SETTINGS_FILE, '{не json');
  assert.deepEqual(config.readSettings(), config.DEFAULT_SETTINGS);
});
