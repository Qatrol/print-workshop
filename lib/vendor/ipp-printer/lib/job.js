'use strict'

var util = require('util')
var zlib = require('zlib')
var PassThrough = require('readable-stream').PassThrough
var pump = require('pump')
var C = require('ipp-encoder').CONSTANTS
var utils = require('./utils')

module.exports = Job

function Job (printer, req) {
  PassThrough.call(this)

  var opAttrs = utils.getAttributesForGroup(req._body, C.OPERATION_ATTRIBUTES_TAG)
  var jobAttrs = utils.getAttributesForGroup(req._body, C.JOB_ATTRIBUTES_TAG)

  // По RFC 8011 copies/media/orientation приходят в job-группе, но некоторые
  // клиенты кладут их в operation-группу. Job-группа в приоритете.
  function attr (name) {
    var value = utils.getFirstValueForName(jobAttrs, name)
    if (value === undefined) value = utils.getFirstValueForName(opAttrs, name)
    return value
  }

  this.compression = attr('compression')

  this._printer = printer
  this._req = req

  this.id = ++printer._jobId
  this.state = C.JOB_PENDING
  this.uri = printer.uri + this.id
  this.name = attr('job-name') || ''
  this.userName = attr('requesting-user-name') || ''
  this.copies = Math.min(9, Math.max(1, Number(attr('copies')) || 1))
  this.media = attr('media')
  this.orientationRequested = Number(attr('orientation-requested'))
  this.createdAt = new Date()

  printer.add(this)
}

util.inherits(Job, PassThrough)

Job.prototype.attributes = function (filter) {
  if (filter && ~filter.indexOf('all')) filter = null
  if (filter) filter = utils.expandAttrGroups(filter)

  var attrs = [
    { tag: C.INTEGER, name: 'job-id', value: this.id },
    { tag: C.URI, name: 'job-uri', value: this.uri },
    { tag: C.ENUM, name: 'job-state', value: this.state },
    { tag: C.URI, name: 'job-printer-uri', value: this._printer.uri },
    { tag: C.INTEGER, name: 'job-printer-up-time', value: utils.time(this._printer) },
    { tag: C.NAME_WITHOUT_LANG, name: 'job-name', value: this.name },
    { tag: C.NAME_WITHOUT_LANG, name: 'job-originating-user-name', value: this.userName },
    { tag: C.KEYWORD, name: 'job-state-reasons', value: 'none' },
    { tag: C.INTEGER, name: 'time-at-creation', value: utils.time(this._printer, this.createdAt) },
    { tag: C.DATE_TIME, name: 'date-time-at-creation', value: this.createdAt },
    { tag: C.CHARSET, name: 'attributes-charset', value: 'utf-8' },
    { tag: C.NATURAL_LANG, name: 'attributes-natural-language', value: 'en-us' }
  ]

  if (!filter || ~filter.indexOf('time-at-processing')) {
    if (this.processingAt) {
      attrs.push({ tag: C.INTEGER, name: 'time-at-processing', value: utils.time(this._printer, this.processingAt) })
      attrs.push({ tag: C.DATE_TIME, name: 'date-time-at-processing', value: this.processingAt })
    } else {
      attrs.push({ tag: C.NO_VALUE, name: 'time-at-processing', value: 'no-value' })
      attrs.push({ tag: C.NO_VALUE, name: 'date-time-at-processing', value: 'no-value' })
    }
  }
  if (!filter || ~filter.indexOf('time-at-completed')) {
    if (this.completedAt) {
      attrs.push({ tag: C.INTEGER, name: 'time-at-completed', value: utils.time(this._printer, this.completedAt) })
      attrs.push({ tag: C.DATE_TIME, name: 'date-time-at-completed', value: this.completedAt })
    } else {
      attrs.push({ tag: C.NO_VALUE, name: 'time-at-completed', value: 'no-value' })
      attrs.push({ tag: C.NO_VALUE, name: 'date-time-at-completed', value: 'no-value' })
    }
  }

  if (!filter) return attrs

  return attrs.filter(function (attr) {
    return ~filter.indexOf(attr.name)
  })
}

Job.prototype.process = function () {
  var self = this

  this.processingAt = new Date()
  this.state = C.JOB_PROCESSING

  process.nextTick(function () {
    var decompressor

    var inflateOpts = { maxOutputLength: 80 * 1024 * 1024 }

    switch (self.compression) {
      case 'deflate':
        decompressor = zlib.createInflate(inflateOpts)
        break
      case 'gzip':
        decompressor = zlib.createGunzip(inflateOpts)
        break
      case undefined:
        // all is good :)
        break
      default:
        self.abort(C.CLIENT_ERROR_COMPRESSION_NOT_SUPPORTED)
        return
    }

    if (self._req._body.data.length > 0) (decompressor || self).write(self._req._body.data)
    if (decompressor) pump(self._req, decompressor, self, done)
    else pump(self._req, self, done)

    function done (err) {
      self._req = null
      if (err) {
        // Оборванное задание обязательно должно считаться завершённым,
        // иначе оно навсегда остаётся в printer.jobs и держит буфер.
        self.state = C.JOB_ABORTED
        self.completedAt = new Date()
        return self.emit('error', err)
      }
      self.completedAt = new Date()
      // Отменённое/прерванное задание не должно превращаться в completed.
      if (self.state !== C.JOB_CANCELED && self.state !== C.JOB_ABORTED) {
        self.state = C.JOB_COMPLETED
      }
    }
  })
}

Job.prototype.cancel = function () {
  this.state = C.JOB_CANCELED
  this.emit('cancel')
  try { this.destroy() } catch (e) { /* поток уже закрыт */ }
}

Job.prototype.abort = function (statusCode) {
  this.state = C.JOB_ABORTED
  this.emit('abort', statusCode)
}
