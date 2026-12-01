'use strict'

var util = require('util')
var os = require('os')
var EventEmitter = require('events').EventEmitter
var debug = require('debug')(require('../package').name)
var ipp = require('ipp-encoder')
var utils = require('./utils')
var bind = require('./bind')

var C = ipp.CONSTANTS

module.exports = Printer

function Printer (opts) {
  if (!(this instanceof Printer)) return new Printer(opts)
  if (!opts) opts = { name: 'Node JS' }
  else if (typeof opts === 'string') opts = { name: opts }
  if (!('zeroconf' in opts)) opts.zeroconf = true
  if (!('fallback' in opts)) opts.fallback = true

  EventEmitter.call(this)

  this._jobId = 0
  this._zeroconf = opts.zeroconf

  this.started = Date.now()
  this.jobs = []
  this.name = opts.name
  this.port = opts.port
  this.uri = opts.uri
  this.state = C.STOPPED
  this.server = opts.server
  this.fallback = opts.fallback
  // Для AirPrint: модель и стабильный UUID в printer-attributes.
  this.makeModel = opts.makeModel || this.name
  this.uuid = opts.uuid || null

  bind(this)
}

util.inherits(Printer, EventEmitter)

Printer.prototype.start = function () {
  this.state = C.PRINTER_IDLE
  debug('printer "%s" changed state to idle', this.name)
}

Printer.prototype.stop = function () {
  this.state = C.PRINTER_STOPPED
  debug('printer "%s" changed state to stopped', this.name)
}

Printer.prototype.add = function (job) {
  this.jobs.push(job)
  // Держим только последние 20 заданий: иначе _req с телом запроса
  // остаются в памяти навсегда. Убираем только завершённые, активное
  // задание должно оставаться доступным для Cancel/Get-Job.
  while (this.jobs.length > 20) {
    var idx = -1
    for (var i = 0; i < this.jobs.length; i++) {
      var j = this.jobs[i]
      if (j.completedAt || j.state === C.JOB_CANCELED || j.state === C.JOB_ABORTED) {
        idx = i
        break
      }
    }
    if (idx === -1) idx = 0 // нет завершённых — выкидываем самое старое
    var old = this.jobs.splice(idx, 1)[0]
    if (old) old._req = null
  }
  this.emit('job', job)
}

Printer.prototype.attributes = function (filter) {
  if (filter && ~filter.indexOf('all')) filter = null
  if (filter) filter = utils.expandAttrGroups(filter)

  var now = new Date()
  var attrs = [
    { tag: C.URI, name: 'printer-uri-supported', value: this.uri },
    { tag: C.KEYWORD, name: 'uri-security-supported', value: 'none' }, // none, ssl3, tls
    { tag: C.KEYWORD, name: 'uri-authentication-supported', value: 'none' }, // none, requesting-user-name, basic, digest, certificate
    { tag: C.NAME_WITH_LANG, name: 'printer-name', value: { lang: 'en-us', value: this.name } },
    { tag: C.ENUM, name: 'printer-state', value: this.state },
    { tag: C.KEYWORD, name: 'printer-state-reasons', value: 'none' },
    { tag: C.KEYWORD, name: 'ipp-versions-supported', value: ['1.0', '1.1', '2.0'] },
    { tag: C.ENUM, name: 'operations-supported', value: [C.PRINT_JOB, C.VALIDATE_JOB, C.GET_JOBS, C.GET_PRINTER_ATTRIBUTES, C.CANCEL_JOB, C.GET_JOB_ATTRIBUTES] },
    { tag: C.CHARSET, name: 'charset-configured', value: 'utf-8' },
    { tag: C.CHARSET, name: 'charset-supported', value: 'utf-8' },
    { tag: C.NATURAL_LANG, name: 'natural-language-configured', value: 'en-us' },
    { tag: C.NATURAL_LANG, name: 'generated-natural-language-supported', value: 'en-us' },
    { tag: C.MIME_MEDIA_TYPE, name: 'document-format-default', value: 'application/pdf' },
    { tag: C.MIME_MEDIA_TYPE, name: 'document-format-supported', value: ['application/pdf', 'image/jpeg', 'image/png'] },
    { tag: C.BOOLEAN, name: 'printer-is-accepting-jobs', value: true },
    { tag: C.INTEGER, name: 'queued-job-count', value: this.jobs.length },
    { tag: C.KEYWORD, name: 'pdl-override-supported', value: 'not-attempted' }, // attempted, not-attempted
    { tag: C.INTEGER, name: 'printer-up-time', value: utils.time(this, now) },
    { tag: C.DATE_TIME, name: 'printer-current-time', value: now },
    { tag: C.KEYWORD, name: 'compression-supported', value: ['deflate', 'gzip'] } // none, deflate, gzip, compress
  ]

  attrs.push({ tag: C.TEXT_WITHOUT_LANG, name: 'printer-make-and-model', value: this.makeModel })
  if (this.uuid) {
    attrs.push({ tag: C.URI, name: 'printer-uuid', value: 'urn:uuid:' + this.uuid })
  }

  // Без бумажных/качественных атрибутов iOS не собирает задание:
  // делает Validate-Job и молча отменяет печать.
  var printing = this.jobs && this.jobs.some(function (j) { return j.state === C.JOB_PROCESSING })
  attrs.push(
    { tag: C.TEXT_WITHOUT_LANG, name: 'printer-info', value: 'Печатный цех' },
    { tag: C.TEXT_WITHOUT_LANG, name: 'printer-location', value: 'Локальная сеть' },
    { tag: C.TEXT_WITHOUT_LANG, name: 'printer-state-message', value: printing ? 'Печатает' : 'Готов' },
    { tag: C.NAME_WITHOUT_LANG, name: 'marker-names', value: ['Чёрный тонер'] },
    { tag: C.KEYWORD, name: 'marker-types', value: ['toner-cartridge'] },
    { tag: C.KEYWORD, name: 'marker-colors', value: ['#000000'] },
    { tag: C.INTEGER, name: 'marker-levels', value: [-1] },
    { tag: C.INTEGER, name: 'marker-high-levels', value: [100] },
    { tag: C.INTEGER, name: 'marker-low-levels', value: [5] },
    { tag: C.BOOLEAN, name: 'color-supported', value: false },
    { tag: C.KEYWORD, name: 'media-supported', value: ['iso_a4_210x297mm'] },
    { tag: C.KEYWORD, name: 'media-default', value: 'iso_a4_210x297mm' },
    { tag: C.KEYWORD, name: 'media-ready', value: 'iso_a4_210x297mm' },
    { tag: C.KEYWORD, name: 'sides-supported', value: ['one-sided'] },
    { tag: C.KEYWORD, name: 'sides-default', value: 'one-sided' },
    { tag: C.KEYWORD, name: 'print-color-mode-supported', value: ['monochrome'] },
    { tag: C.KEYWORD, name: 'print-color-mode-default', value: 'monochrome' },
    { tag: C.INTEGER, name: 'copies-default', value: 1 },
    { tag: C.MIME_MEDIA_TYPE, name: 'document-format-preferred', value: 'application/pdf' }
  )

  attrs.push(
    { tag: C.TEXT_WITHOUT_LANG, name: 'printer-device-id', value: 'MFG:HP;MDL:LaserJet P2015;CMD:PCL,PDF;' },
    { tag: C.KEYWORD, name: 'printer-kind', value: ['document', 'envelope', 'photo'] },
    { tag: C.URI, name: 'printer-more-info', value: 'http://' + os.hostname().toLowerCase() + '.local:8090/' },
    { tag: C.KEYWORD, name: 'job-creation-attributes-supported', value: ['copies', 'media', 'orientation-requested', 'sides', 'print-color-mode', 'print-quality', 'document-format', 'ipp-attribute-fidelity'] },
    { tag: C.BOOLEAN, name: 'multiple-document-jobs-supported', value: false },
    { tag: C.ENUM, name: 'print-quality-supported', value: [4] },
    { tag: C.ENUM, name: 'print-quality-default', value: 4 },
    { tag: C.ENUM, name: 'orientation-requested-supported', value: [3, 4, 5] },
    { tag: C.ENUM, name: 'orientation-requested-default', value: 3 }
  )

  if (!filter) return attrs

  return attrs.filter(function (attr) {
    return ~filter.indexOf(attr.name)
  })
}

Printer.prototype.getJob = function (id) {
  for (var i = 0, l = this.jobs.length; i < l; i++) {
    if (this.jobs[i].id === id) return this.jobs[i]
  }
}
