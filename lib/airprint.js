'use strict';

// AirPrint-мост: iPhone/iPad видят сервис как сетевой принтер (Bonjour + IPP),
// а задания проходят через тот же конвейер PDF → PCL5 → RAW-релей.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Printer = require('./vendor/ipp-printer');
const { Bonjour } = require('bonjour-service');

const config = require('./config');
const log = require('./log');
const jobs = require('./jobs');

const IPP_PORT = 631;
const PRINTER_NAME = 'HP LaserJet P2015';

let printer = null;
let bonjour = null;
let service = null;

/** @param {Buffer} buf @returns {'pdf'|'image'|null} */
function sniff(buf) {
  if (buf.length >= 5 && buf.toString('latin1', 0, 5) === '%PDF-') return 'pdf';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image';
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image';
  return null;
}

function stableUuid() {
  const hex = crypto.createHash('sha1').update('printweb:' + os.hostname()).digest('hex');
  return [
    hex.slice(0, 8), hex.slice(8, 12), '5' + hex.slice(13, 16),
    ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16) + hex.slice(18, 20),
    hex.slice(20, 32),
  ].join('-');
}

function onJob(job) {
  const chunks = [];
  job.on('data', (d) => chunks.push(d));
  job.on('error', (e) => log.error('airprint: поток задания оборван: ' + e.message));
  job.on('end', () => {
    try {
      const buf = Buffer.concat(chunks);
      if (!buf.length) {
        log.warn(`airprint: пустое задание «${job.name || 'без имени'}»`);
        return;
      }
      const kind = sniff(buf);
      if (!kind) {
        log.warn(`airprint: неподдерживаемый формат (${buf.length} байт) от «${job.name || 'без имени'}»`);
        return;
      }
      const ext = kind === 'pdf' ? '.pdf' : '.jpg';
      const tempPath = path.join(config.TMP_DIR, 'uploads', `airprint-${crypto.randomBytes(8).toString('hex')}${ext}`);
      fs.writeFileSync(tempPath, buf);

      const settings = config.readSettings();
      let name = String(job.name || 'печать с iPhone').replace(/[\\/:*?"<>|\r\n]/g, ' ').trim().slice(0, 120) || 'печать с iPhone';
      // В job-name iOS часто уже есть .pdf — не дублируем расширение.
      if (name.toLowerCase().endsWith(ext)) name = name.slice(0, -ext.length);
      const created = jobs.createJob({
        tempPath,
        fileName: name + ext,
        size: buf.length,
        kind,
        options: { copies: 1, paper: settings.paper, orientation: 'auto', dpi: settings.dpi, dryRun: false },
      });
      log.info(`airprint: задание ${created.id} принято (${kind}, ${buf.length} байт, «${job.name || 'без имени'}»)`);
    } catch (e) {
      log.error('airprint: ' + (e instanceof Error ? e.message : String(e)));
    }
  });
}

function start() {
  if (printer) return printer;
  try {
    printer = new Printer({
      name: PRINTER_NAME,
      makeModel: PRINTER_NAME,
      uuid: stableUuid(),
      port: IPP_PORT,
      zeroconf: false,
    });
    printer.on('job', onJob);
    printer.on('error', (e) => log.error('airprint: ' + (e && e.message)));

    bonjour = new Bonjour();
    service = bonjour.publish({
      name: PRINTER_NAME,
      type: 'ipp',
      port: IPP_PORT,
      txt: {
        txtvers: '1',
        qtotal: '1',
        rp: 'ipp/print',
        ty: PRINTER_NAME,
        note: 'Печатный цех',
        pdl: 'application/pdf,image/jpeg',
        Color: 'F',
        Duplex: 'F',
        Scan: 'F',
        Fax: 'F',
        URF: 'none',
        UUID: stableUuid(),
      },
    });
    service.on('error', (e) => log.error('airprint: bonjour ' + (e && e.message)));
    log.info(`AirPrint: сервис «${PRINTER_NAME}» слушает ${IPP_PORT} и анонсирован в Bonjour`);
    return printer;
  } catch (e) {
    log.error('airprint не запустился: ' + (e instanceof Error ? e.message : String(e)));
    return null;
  }
}

module.exports = { start, IPP_PORT, PRINTER_NAME };
