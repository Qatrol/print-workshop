'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sendRaw, sendRawFile, checkReachable } = require('../lib/printer');

/** Простейший RAW-релей: считает байты и закрывает соединение. */
function fakeRelay() {
  let bytes = 0;
  const server = net.createServer((sock) => {
    sock.on('data', (d) => { bytes += d.length; });
    sock.on('end', () => sock.end());
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, bytes: () => bytes });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

test('sendRaw передаёт буфер целиком', async () => {
  const relay = await fakeRelay();
  try {
    const buf = Buffer.alloc(64 * 1024, 7);
    await sendRaw(buf, '127.0.0.1', relay.port);
    assert.equal(relay.bytes(), buf.length);
  } finally {
    await closeServer(relay.server);
  }
});

test('sendRawFile передаёт файл потоком', async () => {
  const relay = await fakeRelay();
  const file = path.join(os.tmpdir(), `printweb-relay-${process.pid}-${Date.now()}.bin`);
  const buf = Buffer.alloc(256 * 1024, 3);
  fs.writeFileSync(file, buf);
  try {
    await sendRawFile(file, '127.0.0.1', relay.port);
    assert.equal(relay.bytes(), buf.length);
  } finally {
    fs.rmSync(file, { force: true });
    await closeServer(relay.server);
  }
});

test('недоступный релей даёт понятную ошибку', async () => {
  const relay = await fakeRelay();
  const port = relay.port;
  await closeServer(relay.server);
  await assert.rejects(sendRaw(Buffer.from('x'), '127.0.0.1', port), /Принтер недоступен/);
});

test('checkReachable различает открытый и закрытый порт', async () => {
  const relay = await fakeRelay();
  assert.equal(await checkReachable('127.0.0.1', relay.port), true);
  const port = relay.port;
  await closeServer(relay.server);
  assert.equal(await checkReachable('127.0.0.1', port), false);
});
