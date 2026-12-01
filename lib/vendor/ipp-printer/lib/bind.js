'use strict'

var util = require('util')
var os = require('os')
var http = require('http')
var ipp = require('ipp-encoder')
var debug = require('debug')(require('../package').name)
var groups = require('./groups')
var operations = require('./operations')

var C = ipp.CONSTANTS

var MAX_IPP_BODY = 80 * 1024 * 1024

// Защита от DNS rebinding: Host обязан быть именем или адресом этой машины.
function hostAllowed (hostHeader) {
  if (!hostHeader) return false
  var host = String(hostHeader).toLowerCase()
  var name = host
  if (host.charAt(0) === '[') {
    var close = host.indexOf(']')
    if (close < 0) return false
    name = host.slice(1, close)
  } else {
    var colon = host.lastIndexOf(':')
    if (colon > -1) name = host.slice(0, colon)
  }
  // IPv6 link-local приходит с зоной (fe80::1%16): сравниваем без неё.
  var zone = name.indexOf('%')
  if (zone > -1) name = name.slice(0, zone)
  if (name === 'localhost') return true
  var hostname = os.hostname().toLowerCase()
  if (name === hostname || name === hostname + '.local') return true
  var ifaces = os.networkInterfaces()
  for (var key in ifaces) {
    var addrs = ifaces[key] || []
    for (var i = 0; i < addrs.length; i++) {
      if (String(addrs[i].address).toLowerCase() === name) return true
    }
  }
  return false
}

module.exports = function (printer) {
  var server = printer.server

  if (server) {
    server.on('request', onrequest)
    if (server.address()) onlistening()
    else server.on('listening', onlistening)
  } else {
    server = printer.server = http.createServer(onrequest)
    server.listen(printer.port, onlistening)
  }

  return printer

  function onrequest (req, res) {
    debug('HTTP request: %s %s', req.method, req.url)

    if (req.method !== 'POST') {
      res.writeHead(405)
      res.end()
      return
    } else if (req.headers['content-type'] !== 'application/ipp') {
      res.writeHead(400)
      res.end()
      return
    }

    if (!hostAllowed(req.headers.host)) {
      res.writeHead(421)
      res.end()
      return
    }

    req.on('data', consumeAttrGroups)
    req.on('end', fail)

    function consumeAttrGroups (chunk) {
      req._body = req._body ? Buffer.concat([req._body, chunk]) : chunk

      if (req._body.length > MAX_IPP_BODY) {
        req.removeListener('data', consumeAttrGroups)
        req.removeListener('end', fail)
        printer.emit('ippreqerr', { bytes: req._body.length })
        req.destroy()
        return
      }

      try {
        req._body = ipp.request.decode(req._body)
      } catch (e) {
        debug('incomplete IPP body - waiting for more data...')
        return
      }

      req.removeListener('data', consumeAttrGroups)
      req.removeListener('end', fail)

      try {
        // Назначаем ответ до emit: иначе исключение в слушателе operation
        // оставит клиента без ответа вообще.
        res.send = send.bind(null, printer, req._body, res)
        printer.emit('operation', req._body)
        router(printer, req, res)
      } catch (e) {
        printer.emit('ipperror', e)
        try { res.send(C.SERVER_ERROR_INTERNAL_ERROR) } catch (e2) { /* соединение уже закрыто */ }
      }
    }

    function fail () {
      var bytes = req._body ? req._body.length : 0
      printer.emit('ippreqerr', { bytes: bytes })
      // decode only the most essential part of the IPP request header to allow
      // best possible response
      var body
      if (bytes >= 8) {
        body = {
          version: { major: req._body.readInt8(0), minor: req._body.readInt8(1) },
          operationId: req._body.readInt16BE(2),
          requestId: req._body.readInt32BE(4)
        }
      }
      send(printer, body, res, C.CLIENT_ERROR_BAD_REQUEST)
    }
  }

  function onlistening () {
    printer.port = server.address().port

    if (!printer.uri) printer.uri = 'ipp://' + os.hostname() + ':' + printer.port + '/'

    debug('printer "%s" is listening on %s', printer.name, printer.uri)
    printer.start()
    // Bonjour-анонс делает print-web сам (с полным набором AirPrint TXT-атрибутов).
  }
}

function router (printer, req, res) {
  var body = req._body

  debug('IPP/%d.%d operation %d (request #%d)',
    body.version.major,
    body.version.minor,
    body.operationId,
    body.requestId,
    util.inspect(body.groups, { depth: null }))

  res.send = send.bind(null, printer, body, res)

  // AirPrint на современном iOS говорит по IPP/2.0 — принимаем и 1.x, и 2.0.
  if (body.version.major !== 1 && body.version.major !== 2) {
    return res.send(C.SERVER_ERROR_VERSION_NOT_SUPPORTED)
  }

  switch (body.operationId) {
    // Printer Operations
    case C.PRINT_JOB: return operations.printJob(printer, req, res)
    case C.VALIDATE_JOB: return operations.validateJob(printer, req, res)
    case C.GET_PRINTER_ATTRIBUTES: return operations.getPrinterAttributes(printer, req, res)
    case C.GET_JOBS: return operations.getJobs(printer, req, res)

    // Job Operations
    case C.CANCEL_JOB: return operations.cancelJob(printer, req, res)
    case C.GET_JOB_ATTRIBUTES: return operations.getJobAttributes(printer, req, res)

    default: res.send(C.SERVER_ERROR_OPERATION_NOT_SUPPORTED)
  }
}

function send (printer, req, res, statusCode, _groups) {
  if (typeof statusCode === 'object') return send(printer, req, res, C.SUCCESSFUL_OK, statusCode)
  if (statusCode === undefined) statusCode = C.SUCCESSFUL_OK

  var obj = {}
  // Отвечаем той же версией IPP, с какой пришёл запрос.
  if (req && req.version) obj.version = { major: req.version.major, minor: req.version.minor }
  else obj.version = { major: 1, minor: 1 }
  obj.statusCode = statusCode
  obj.requestId = req ? req.requestId : 0
  obj.groups = [groups.operationAttributesTag(ipp.STATUS_CODES[statusCode])]
  if (_groups) obj.groups = obj.groups.concat(_groups)

  debug('responding to request #%d', obj.requestId, util.inspect(obj, { depth: null }))

  var buf = ipp.response.encode(obj)

  res.writeHead(200, {
    'Content-Length': buf.length,
    'Content-Type': 'application/ipp'
  })

  res.end(buf)
}
