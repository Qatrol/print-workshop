'use strict';

// Определение типа файла по magic bytes, с запасным вариантом по расширению.
// kind: pdf | ps | image | office | unknown

const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'tif', 'tiff', 'avif']);
const OFFICE_EXT = new Set([
  'doc', 'docx', 'odt', 'rtf', 'txt', 'md', 'html', 'htm',
  'xls', 'xlsx', 'ods', 'csv',
  'ppt', 'pptx', 'odp',
]);

function extOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

function sniff(buf) {
  // Спецификация допускает мусор перед %PDF- в первых 1024 байтах.
  if (buf.toString('latin1').includes('%PDF-')) return 'pdf';
  if (buf.length >= 4 && buf.toString('latin1', 0, 4) === '%!PS') return 'ps';
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image';
  if (buf.length >= 6 && buf.toString('latin1', 0, 3) === 'GIF') return 'image';
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'image';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image';
  if (buf.length >= 4 && (buf.toString('latin1', 0, 4) === 'II*\0' || buf.toString('latin1', 0, 4) === 'MM\0*')) return 'image';
  if (buf.length >= 12 && buf.toString('latin1', 4, 8) === 'ftyp' && buf.toString('latin1', 8, 12).startsWith('avi')) return 'image';
  // zip-контейнеры (docx/xlsx/pptx/odt/ods/odp) и OLE (doc/xls/ppt) неотличимы без разбора,
  // их отдаём LibreOffice по расширению.
  return null;
}

function detect(fileName, headBuf) {
  const byMagic = sniff(headBuf);
  if (byMagic === 'pdf') return 'pdf';
  if (byMagic === 'ps') return 'ps';
  if (byMagic === 'image') return 'image';
  const ext = extOf(fileName);
  if (OFFICE_EXT.has(ext)) return 'office';
  return 'unknown';
}

module.exports = { detect, extOf };
