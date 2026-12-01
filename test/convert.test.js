'use strict';

const { tempState, cleanup } = require('./helpers');
const base = tempState('convert');

const fs = require('node:fs');
const path = require('node:path');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { convertToPcl, gsPath, imageToPdf, normalizePdf, toUtf8 } = require('../lib/convert');

after(() => cleanup(base));

async function makePdf(file) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595.28, 841.89]);
  page.drawText('print workshop', { x: 50, y: 700, size: 24, font, color: rgb(0, 0, 0) });
  fs.writeFileSync(file, await doc.save());
}

test('альбомная картинка получает альбомный лист A4', async () => {
  const src = path.join(base, 'img.png');
  const dst = path.join(base, 'img.pdf');
  await sharp({
    create: { width: 60, height: 40, channels: 3, background: { r: 200, g: 30, b: 30 } },
  }).png().toFile(src);
  const pages = await imageToPdf(src, dst, { paper: 'A4', orientation: 'auto' });
  assert.equal(pages, 1);
  const [page] = (await PDFDocument.load(fs.readFileSync(dst))).getPages();
  assert.ok(Math.abs(page.getWidth() - 841.89) < 1);
  assert.ok(Math.abs(page.getHeight() - 595.28) < 1);
});

test('PDF A4 остаётся 1:1, без масштабирования', async () => {
  const src = path.join(base, 'a4.pdf');
  const dst = path.join(base, 'a4-out.pdf');
  await makePdf(src);
  const pages = await normalizePdf(src, dst, { paper: 'A4', orientation: 'auto' });
  assert.equal(pages, 1);
  const [page] = (await PDFDocument.load(fs.readFileSync(dst))).getPages();
  assert.ok(Math.abs(page.getWidth() - 595.28) < 1);
  assert.ok(Math.abs(page.getHeight() - 841.89) < 1);
});

test('PDF превращается в PCL5', { skip: !gsPath() && 'Ghostscript не установлен' }, async () => {
  const src = path.join(base, 'pcl.pdf');
  await makePdf(src);
  const workDir = fs.mkdtempSync(path.join(base, 'work-'));
  const result = await convertToPcl({
    src,
    kind: 'pdf',
    opts: { paper: 'A4', orientation: 'auto', dpi: 300 },
    workDir,
  });
  assert.ok(fs.existsSync(result.pclPath));
  assert.ok(result.size > 64);
  const head = fs.readFileSync(result.pclPath).subarray(0, 2);
  assert.equal(head[0], 0x1b);
  assert.equal(head[1], 0x45);
});

test('CP1251 преобразуется в UTF-8', () => {
  const cp = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]); // «Привет»
  assert.equal(toUtf8(cp).toString('utf8'), 'Привет');
});

test('UTF-16LE с BOM распознаётся', () => {
  const buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('тест', 'utf16le')]);
  assert.equal(toUtf8(buf).toString('utf8'), 'тест');
});
