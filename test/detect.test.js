'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detect, extOf } = require('../lib/detect');

test('PDF определяется по %PDF- даже с мусором впереди', () => {
  assert.equal(detect('scan.bin', Buffer.from('junk%PDF-1.7 ...')), 'pdf');
});

test('картинки определяются по magic bytes', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(detect('photo.dat', png), 'image');
  assert.equal(detect('x', Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image');
  assert.equal(detect('x', Buffer.from('GIF89a')), 'image');
  assert.equal(detect('x', Buffer.from('BM############')), 'image');
  assert.equal(detect('x', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')])), 'image');
  assert.equal(detect('x', Buffer.from('II*\0############')), 'image');
});

test('офисные документы определяются по расширению', () => {
  assert.equal(detect('отчёт.docx', Buffer.from('PK\x03\x04')), 'office');
  assert.equal(detect('data.CSV', Buffer.from('a,b')), 'office');
  assert.equal(detect('table.xlsx', Buffer.from('PK\x03\x04')), 'office');
});

test('PostScript не принимается', () => {
  assert.equal(detect('file.ps', Buffer.from('%!PS-Adobe-3.0')), 'unknown');
});

test('неизвестный тип отклоняется', () => {
  assert.equal(detect('file.exe', Buffer.from('MZ\x90\x00')), 'unknown');
});

test('расширение приводится к нижнему регистру', () => {
  assert.equal(extOf('Скан.PDF'), 'pdf');
  assert.equal(extOf('без-расширения'), '');
});
