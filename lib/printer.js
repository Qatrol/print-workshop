'use strict';

const fs = require('node:fs');
const net = require('node:net');

/**
 * Отправить сырой поток (PCL5) на RAW-релей принтера по TCP.
 * Успех = поток отправлен и соединение закрыто без ошибок.
 * @param {Buffer} buffer
 * @param {string} host
 * @param {number} port
 * @param {number} [timeoutMs]
 * @returns {Promise<void>}
 */
function sendRaw(buffer, host, port, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const sock = net.connect({ host, port });
    const fail = (err) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      reject(err);
    };
    sock.setTimeout(timeoutMs);
    sock.on('timeout', () => fail(new Error('Таймаут связи с принтером — релей не отвечает')));
    sock.on('error', (err) => fail(new Error(`Принтер недоступен (${host}:${port}): ${err.code || err.message}`)));
    sock.on('connect', () => {
      sock.end(buffer);
    });
    sock.on('close', () => {
      if (settled) return;
      settled = true;
      resolve();
    });
  });
}

/**
 * Отправить файл потоком (без чтения всего PCL в память).
 * @param {string} filePath
 * @param {string} host
 * @param {number} port
 * @param {number} [timeoutMs]
 * @returns {Promise<void>}
 */
function sendRawFile(filePath, host, port, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const sock = net.connect({ host, port });
    const src = fs.createReadStream(filePath);
    const fail = (err) => {
      if (settled) return;
      settled = true;
      src.destroy();
      sock.destroy();
      reject(err);
    };
    sock.setTimeout(timeoutMs);
    sock.on('timeout', () => fail(new Error('Таймаут отправки на принтер')));
    sock.on('error', (err) => fail(new Error(`Принтер недоступен (${host}:${port}): ${err.code || err.message}`)));
    src.on('error', (err) => fail(new Error(`Не удалось прочитать поток: ${err.message}`)));
    sock.on('connect', () => {
      src.pipe(sock);
    });
    sock.on('close', () => {
      if (settled) return;
      settled = true;
      resolve();
    });
  });
}

/**
 * Быстрая проверка доступности релея.
 * @param {string} host
 * @param {number} port
 * @param {number} [timeoutMs]
 * @returns {Promise<boolean>}
 */
function checkReachable(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.on('timeout', () => done(false));
    sock.on('error', () => done(false));
    sock.on('connect', () => done(true));
  });
}

module.exports = { sendRaw, sendRawFile, checkReachable };
