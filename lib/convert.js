'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { PDFDocument } = require('pdf-lib');
const sharp = require('sharp');
const { run } = require('./run');
const { gsPath } = require('./gs');
const { DATA_DIR } = require('./config');

const PAPER_PT = {
  A4: [595.28, 841.89],
  A5: [419.53, 595.28],
  Letter: [612, 792],
};

// Поля на листе: запас под неустранимые поля HP P2015 (~4.2 мм с краёв).
const MARGIN_PT = 24;

const TEXT_EXT = new Set(['txt', 'md', 'csv']);
const MAX_PAGES = 500;
const MAX_PCL_BYTES = 150 * 1024 * 1024;
const MAX_LO_PDF_BYTES = 200 * 1024 * 1024;
const MAX_INPUT_PIXELS = 50_000_000; // ~A4 при 600 dpi с запасом

/**
 * @param {'auto'|'portrait'|'landscape'} orientation
 * @param {number} w
 * @param {number} h
 * @returns {'portrait'|'landscape'}
 */
function effectiveOrientation(orientation, w, h) {
  if (orientation === 'landscape') return 'landscape';
  if (orientation === 'portrait') return 'portrait';
  return w > h * 1.05 ? 'landscape' : 'portrait';
}

/**
 * Растровое изображение → PDF под выбранный лист.
 * Многостраничный TIFF (сканы МФУ) печатается постранично, GIF — первый кадр.
 * @param {string} src
 * @param {string} dst
 * @param {{paper: 'A4'|'A5'|'Letter', orientation: 'auto'|'portrait'|'landscape'}} opts
 * @returns {Promise<number>} число страниц
 */
async function imageToPdf(src, dst, opts) {
  const meta = await sharp(src, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  const count = meta.format === 'tiff'
    ? Math.min(Math.max(meta.pages || 1, 1), MAX_PAGES)
    : 1;
  const doc = await PDFDocument.create();
  const [pw0, ph0] = PAPER_PT[opts.paper] || PAPER_PT.A4;

  for (let i = 0; i < count; i++) {
    const jpeg = await sharp(src, { page: i, limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 92 })
      .toBuffer();
    const frame = await sharp(jpeg).metadata();
    const img = await doc.embedJpg(jpeg);
    const orient = effectiveOrientation(opts.orientation, frame.width, frame.height);
    const pw = orient === 'landscape' ? ph0 : pw0;
    const ph = orient === 'landscape' ? pw0 : ph0;
    const page = doc.addPage([pw, ph]);
    const scale = Math.min(
      (pw - 2 * MARGIN_PT) / img.width,
      (ph - 2 * MARGIN_PT) / img.height,
    );
    const dw = img.width * scale;
    const dh = img.height * scale;
    page.drawImage(img, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
  }
  await fs.promises.writeFile(dst, await doc.save());
  return count;
}

/**
 * Переверстать PDF на лист выбранного формата: каждая страница вписывается
 * с полями и поворачивается под альбомную, если страница альбомная.
 * @param {string} src
 * @param {string} dst
 * @param {{paper: 'A4'|'A5'|'Letter', orientation: 'auto'|'portrait'|'landscape'}} opts
 * @returns {Promise<number>} число страниц
 */
/** @param {import('pdf-lib').PDFPage} sp */
function pageHasAnnots(sp) {
  try {
    const annots = sp.node.Annots();
    return Boolean(annots && annots.size() > 0);
  } catch {
    return false;
  }
}

/** @param {import('pdf-lib').PDFPage} sp */
function pageHasContents(sp) {
  try {
    return Boolean(sp.node.Contents());
  } catch {
    return false;
  }
}

/** Видимая область страницы: по спецификации печатается CropBox, а не MediaBox. */
function visibleBox(sp) {
  try {
    const b = sp.getCropBox();
    if (b && b.width > 0 && b.height > 0) {
      return { x: b.x, y: b.y, width: b.width, height: b.height };
    }
  } catch { /* битый бокс — падаем на MediaBox */ }
  const s = sp.getSize();
  return { x: 0, y: 0, width: s.width, height: s.height };
}

async function normalizePdf(src, dst, opts) {
  let srcDoc;
  try {
    srcDoc = await PDFDocument.load(fs.readFileSync(src), {
      ignoreEncryption: true,
      updateMetadata: false,
    });
  } catch (e) {
    throw new Error('Не удалось прочитать PDF (повреждён или защищён паролем)');
  }
  if (srcDoc.isEncrypted) {
    throw new Error('PDF защищён паролем — снимите защиту и отправьте заново');
  }
  const srcPages = srcDoc.getPages();
  if (srcPages.length === 0) throw new Error('В PDF нет страниц');
  if (srcPages.length > MAX_PAGES) throw new Error(`Слишком много страниц (максимум ${MAX_PAGES})`);

  // pdf-lib не переносит /Annots: заполненные формы, штампы и подписи потерялись бы.
  // Такие PDF отдаём Ghostscript — он рисует аннотации сам.
  if (srcPages.some(pageHasAnnots)) {
    const err = new Error('PDF содержит аннотации (формы, штампы или подписи)');
    err.code = 'HAS_ANNOTS';
    throw err;
  }

  // pdf-lib теряет /Rotate страницы — тоже отправляем в Ghostscript.
  const hasRotation = srcPages.some((p) => ((p.getRotation().angle % 360) + 360) % 360 !== 0);
  if (hasRotation) {
    const err = new Error('PDF содержит повёрнутые страницы (/Rotate)');
    err.code = 'ROTATED_PDF';
    throw err;
  }

  const out = await PDFDocument.create();
  const [pw0, ph0] = PAPER_PT[opts.paper] || PAPER_PT.A4;

  const items = srcPages.map((sp) => {
    const box = visibleBox(sp);
    const { width: w, height: h } = box;
    if (!w || !h) throw new Error('В PDF страница с нулевым размером');
    const orient = effectiveOrientation(opts.orientation, w, h);
    const pw = orient === 'landscape' ? ph0 : pw0;
    const ph = orient === 'landscape' ? pw0 : ph0;
    const sameSize = Math.abs(w - pw) <= 2 && Math.abs(h - ph) <= 2;
    return {
      sp,
      box,
      w,
      h,
      pw,
      ph,
      scale: sameSize ? 1 : Math.min(pw / w, ph / h),
      hasContents: pageHasContents(sp),
    };
  });

  // Встраиваем одним embedPages: иначе общие шрифты и картинки копируются
  // заново на каждую страницу, и PDF раздувается в разы.
  const toEmbed = items.filter((it) => it.hasContents);
  let embedded = [];
  if (toEmbed.length) {
    const boxes = new Set(
      toEmbed.map((it) => `${it.box.x},${it.box.y},${it.box.width},${it.box.height}`),
    );
    if (boxes.size === 1) {
      const b = toEmbed[0].box;
      embedded = await out.embedPages(
        toEmbed.map((it) => it.sp),
        { left: b.x, bottom: b.y, right: b.x + b.width, top: b.y + b.height },
      );
    } else {
      for (const it of toEmbed) {
        embedded.push(await out.embedPage(it.sp, {
          left: it.box.x,
          bottom: it.box.y,
          right: it.box.x + it.box.width,
          top: it.box.y + it.box.height,
        }));
      }
    }
  }

  let next = 0;
  for (const it of items) {
    const page = out.addPage([it.pw, it.ph]);
    if (!it.hasContents) continue; // страница без потока содержимого (пустая/форма) — оставляем пустой лист
    const ep = embedded[next];
    next += 1;
    const dw = it.w * it.scale;
    const dh = it.h * it.scale;
    page.drawPage(ep, { x: (it.pw - dw) / 2, y: (it.ph - dh) / 2, width: dw, height: dh });
  }
  await fs.promises.writeFile(dst, await out.save());
  return srcPages.length;
}

/** @returns {string|null} путь к soffice */
function findSoffice() {
  const candidates = process.platform === 'win32'
    ? [
      process.env.LO_BIN,
      'C:/Program Files/LibreOffice/program/soffice.exe',
      'C:/Program Files (x86)/LibreOffice/program/soffice.exe',
    ]
    : [
      process.env.LO_BIN,
      '/usr/bin/soffice',
      '/usr/lib/libreoffice/program/soffice',
      '/usr/lib64/libreoffice/program/soffice',
      '/opt/libreoffice/program/soffice',
    ];
  if (process.platform !== 'win32') {
    for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
      if (dir) candidates.push(path.join(dir, 'soffice'));
    }
  }
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * Текстовые файлы из Windows-кодировки перевести в UTF-8, чтобы LibreOffice не выдал кракозябры.
 * @param {Buffer} buf
 * @returns {Buffer}
 */
function toUtf8(buf) {
  // UTF-16LE/BE с BOM — «Unicode» из старого Блокнота.
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return Buffer.from(new TextDecoder('utf-16le').decode(buf.subarray(2)), 'utf8');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return Buffer.from(new TextDecoder('utf-16be').decode(buf.subarray(2)), 'utf8');
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return buf;
  } catch { /* не UTF-8 — пробуем дальше */ }

  // UTF-16LE без BOM: каждый второй байт нулевой.
  let zeros = 0;
  const n = Math.min(buf.length, 200);
  for (let i = 1; i < n; i += 2) if (buf[i] === 0) zeros += 1;
  if (n > 4 && zeros > (n / 2) * 0.8) {
    return Buffer.from(new TextDecoder('utf-16le').decode(buf), 'utf8');
  }

  try {
    return Buffer.from(new TextDecoder('windows-1251').decode(buf), 'utf8');
  } catch {
    return buf;
  }
}

/**
 * Офисный документ/текст → PDF через LibreOffice (скрытый headless, отдельный профиль).
 * @param {string} src
 * @param {string} dst  куда положить итоговый PDF
 * @param {string} workDir
 */
async function officeToPdf(src, dst, workDir) {
  const soffice = findSoffice();
  if (!soffice) throw new Error('LibreOffice не найден — без него офисные документы не печатаются');
  const ext = path.extname(src).toLowerCase() || '.txt';
  const asciiSrc = path.join(workDir, 'input' + ext);
  if (asciiSrc !== src) fs.copyFileSync(src, asciiSrc);
  if (TEXT_EXT.has(ext.slice(1))) {
    // Windows-текст в CP1251 иначе откроется кракозябрами.
    await fs.promises.writeFile(asciiSrc, toUtf8(fs.readFileSync(asciiSrc)));
  }
  // pathToFileURL сам кодирует кириллицу и пробелы в пути профиля.
  const profile = pathToFileURL(path.join(DATA_DIR, 'lo-profile')).href;
  await run(
    soffice,
    ['--headless', '--norestore', '--invisible', `-env:UserInstallation=${profile}`,
      '--convert-to', 'pdf', '--outdir', workDir, asciiSrc],
    { timeout: 180000 },
  );
  const produced = path.join(workDir, 'input.pdf');
  if (!fs.existsSync(produced)) throw new Error('LibreOffice не смог преобразовать файл в PDF');
  if (fs.statSync(produced).size > MAX_LO_PDF_BYTES) {
    throw new Error('Документ слишком тяжёлый: LibreOffice выдал PDF больше 200 МБ');
  }
  fs.copyFileSync(produced, dst);
}

/**
 * Подготовить PDF к печати: переверстать под лист, либо (PDF с /Rotate)
 * отдать оригинал Ghostscript с -dPDFFitPage — он поворот учитывает сам.
 * @param {string} src
 * @param {string} workDir
 * @param {{paper: 'A4'|'A5'|'Letter', orientation: 'auto'|'portrait'|'landscape'}} opts
 * @returns {Promise<{path: string, pages: number|null, fitToMedia: boolean}>}
 */
async function preparePdf(src, workDir, opts) {
  const dst = path.join(workDir, 'page.pdf');
  try {
    const pages = await normalizePdf(src, dst, opts);
    return { path: dst, pages, fitToMedia: false };
  } catch (e) {
    // PDF с /Rotate или аннотациями печатаем оригиналом через Ghostscript.
    if (!e || (e.code !== 'ROTATED_PDF' && e.code !== 'HAS_ANNOTS')) throw e;
    let pages = null;
    try {
      const doc = await PDFDocument.load(fs.readFileSync(src), {
        ignoreEncryption: true,
        updateMetadata: false,
      });
      pages = doc.getPageCount();
    } catch { /* число страниц просто неизвестно */ }
    if (pages && pages > MAX_PAGES) {
      throw new Error(`Слишком много страниц (максимум ${MAX_PAGES})`);
    }
    return { path: src, pages, fitToMedia: true };
  }
}

/**
 * Полный конвейер: исходный файл → PCL5.
 * @param {object} p
 * @param {string} p.src
 * @param {'pdf'|'image'|'office'} p.kind
 * @param {{paper: 'A4'|'A5'|'Letter', orientation: 'auto'|'portrait'|'landscape', dpi: number}} p.opts
 * @param {string} p.workDir
 * @returns {Promise<{pclPath: string, pages: number|null, size: number}>}
 */
async function convertToPcl({ src, kind, opts, workDir }) {
  const gs = gsPath();
  if (!gs) throw new Error('Ghostscript не найден: установите его или укажите путь через GS_BIN');

  const pclPath = path.join(workDir, 'output.pcl');
  let pages = null;
  let printSource = src;
  let fitToMedia = false;

  if (kind === 'image') {
    const pagePdf = path.join(workDir, 'page.pdf');
    pages = await imageToPdf(src, pagePdf, opts);
    printSource = pagePdf;
  } else if (kind === 'office') {
    const loPdf = path.join(workDir, 'lo.pdf');
    await officeToPdf(src, loPdf, workDir);
    const prepared = await preparePdf(loPdf, workDir, opts);
    printSource = prepared.path;
    pages = prepared.pages;
    fitToMedia = prepared.fitToMedia;
  } else if (kind === 'pdf') {
    const prepared = await preparePdf(src, workDir, opts);
    printSource = prepared.path;
    pages = prepared.pages;
    fitToMedia = prepared.fitToMedia;
  } else {
    throw new Error('Неподдерживаемый тип файла');
  }

  const args = [
    '-q', '-dNOPAUSE', '-dBATCH', '-dSAFER',
    '-sDEVICE=ljet4',
    `-r${opts.dpi}`,
    '-dAutoRotatePages=/None',
  ];
  if (fitToMedia) {
    const [pw, ph] = PAPER_PT[opts.paper] || PAPER_PT.A4;
    const landscape = opts.orientation === 'landscape';
    args.push(
      '-dFIXEDMEDIA', '-dPDFFitPage',
      `-dDEVICEWIDTHPOINTS=${landscape ? ph : pw}`,
      `-dDEVICEHEIGHTPOINTS=${landscape ? pw : ph}`,
    );
  }
  args.push(`-sOutputFile=${pclPath}`, printSource);
  await run(gs, args, { timeout: 300000 });

  const size = fs.statSync(pclPath).size;
  if (size < 64) throw new Error('Ghostscript выдал пустой PCL-поток');
  if (size > MAX_PCL_BYTES) {
    fs.rmSync(pclPath, { force: true });
    throw new Error('Готовый поток больше 150 МБ — снизьте разрешение или число страниц');
  }
  return { pclPath, pages, size };
}

module.exports = { convertToPcl, findSoffice, gsPath, imageToPdf, normalizePdf, toUtf8 };
