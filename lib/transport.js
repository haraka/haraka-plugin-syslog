import dgram from 'node:dgram'
import dns from 'node:dns'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

// RFC 5424 §6.2.1 facility and severity codes
export const FACILITIES = {
  KERN: 0,
  USER: 1,
  MAIL: 2,
  DAEMON: 3,
  AUTH: 4,
  SYSLOG: 5,
  LPR: 6,
  NEWS: 7,
  UUCP: 8,
  CRON: 9,
  AUTHPRIV: 10,
  FTP: 11,
  LOCAL0: 16,
  LOCAL1: 17,
  LOCAL2: 18,
  LOCAL3: 19,
  LOCAL4: 20,
  LOCAL5: 21,
  LOCAL6: 22,
  LOCAL7: 23,
}

export const SEVERITIES = {
  EMERG: 0,
  ALERT: 1,
  CRIT: 2,
  ERR: 3,
  WARNING: 4,
  NOTICE: 5,
  INFO: 6,
  DEBUG: 7,
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')

// RFC 5426 §3.2 asks receivers for 2048 octets; macOS sends at most 9216
const MAX_UDP_DATAGRAM = 8192
const MAX_PENDING_LINES = 1000
const MAX_TCP_BUFFERED = 1024 * 1024
const MAX_RETRY_MS = 30000

/**
 * @typedef {keyof typeof FACILITIES} Facility
 * @typedef {keyof typeof SEVERITIES} Severity
 *
 * @typedef {object} TransportOptions
 * @property {string} ident the APP-NAME / tag
 * @property {Facility} facility
 * @property {boolean} [pid] include the process id
 * @property {('cons' | 'ndelay' | 'nowait' | 'odelay')[]} [options] openlog(3) options, local only
 * @property {string} [host] udp and tcp only (default 127.0.0.1)
 * @property {number} [port] udp and tcp only (default 514)
 * @property {'rfc5424' | 'rfc3164'} [format] udp and tcp only (default rfc5424)
 *
 * @typedef {object} Transport
 * @property {(severity: Severity, message: string) => void} log
 * @property {() => void} close
 */

/** @type {any} */
let binding

/**
 * Load the compiled openlog(3)/syslog(3) addon.
 * @returns {any} null when it isn't built for this platform
 */
export function loadNative() {
  if (binding !== undefined) return binding
  try {
    const require = createRequire(import.meta.url)
    binding = require('node-gyp-build')(path.join(import.meta.dirname, '..'))
  } catch {
    binding = null
  }
  return binding
}

/** Logs through the platform's syslog(3). */
export class NativeTransport {
  /** @param {TransportOptions} opts */
  constructor(opts) {
    this.posix = loadNative()
    if (!this.posix) {
      throw new Error(
        'the native syslog addon is not built: set transport=udp or tcp',
      )
    }
    let option = opts.pid ? this.posix.option.LOG_PID : 0
    for (const opt of opts.options ?? []) {
      option |= this.posix.option[`LOG_${opt.toUpperCase()}`] ?? 0
    }
    this.posix.openlog(
      opts.ident,
      option,
      this.posix.facility[`LOG_${opts.facility}`] ??
        this.posix.facility.LOG_MAIL,
    )
  }

  /**
   * @param {Severity} severity
   * @param {string} message
   */
  log(severity, message) {
    this.posix.syslog(this.posix.level[`LOG_${severity}`], message)
  }

  close() {
    this.posix.closelog()
  }
}

/**
 * @param {string} str
 * @param {number} max
 */
function printable(str, max) {
  return str.replace(/[^\x21-\x7e]/g, '_').slice(0, max) || '-'
}

/**
 * Cut buf to at most max bytes without splitting a UTF-8 character.
 * @param {Buffer} buf
 * @param {number} max
 */
function truncate(buf, max) {
  if (buf.length <= max) return buf
  let end = max
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--
  return buf.subarray(0, end)
}

/**
 * Sends to a syslog server over UDP (RFC 5426) or TCP (RFC 6587).
 */
export class NetworkTransport {
  /**
   * @param {'udp' | 'tcp'} protocol
   * @param {TransportOptions} opts
   */
  constructor(protocol, opts) {
    this.protocol = protocol
    this.host = (opts.host || '127.0.0.1').replace(/^\[(.*)\]$/, '$1')
    this.port = Number(opts.port ?? 514)
    if (!Number.isInteger(this.port) || this.port < 1 || this.port > 65535) {
      throw new RangeError(`port=${opts.port} is not a port from 1 to 65535`)
    }
    this.format = opts.format === 'rfc3164' ? 'rfc3164' : 'rfc5424'
    this.facility = FACILITIES[opts.facility] ?? FACILITIES.MAIL
    this.app_name = printable(opts.ident, 48)
    this.hostname = printable(os.hostname(), 255)
    this.procid = opts.pid ? String(process.pid) : undefined
    this.closed = false
    this.connected = false
    /** @type {Buffer[]} */
    this.queue = []
    this.min_retry_ms = 1000
    this.retry_ms = this.min_retry_ms
    /** @type {dgram.Socket | net.Socket | undefined} */
    this.socket = undefined

    if (protocol === 'udp') {
      this.#openUdp()
    } else {
      this.#connect()
    }
  }

  #retry(/** @type {() => void} */ fn) {
    if (this.closed) return
    this.timer = setTimeout(fn, this.retry_ms)
    this.timer.unref()
    this.retry_ms = Math.min(this.retry_ms * 2, MAX_RETRY_MS)
  }

  #flush() {
    this.connected = true
    this.retry_ms = this.min_retry_ms
    for (const buf of this.queue.splice(0)) this.#send(buf)
  }

  // resolved once: a hostname given to send() is looked up on every datagram
  #openUdp() {
    dns.lookup(this.host, (err, address, family) => {
      if (this.closed) return
      if (err) return this.#retry(() => this.#openUdp())
      this.address = address
      const socket = dgram.createSocket(family === 6 ? 'udp6' : 'udp4')
      // a send error must not crash Haraka, and logging it would loop
      socket.on('error', () => {})
      socket.unref()
      this.socket = socket
      this.#flush()
    })
  }

  #connect() {
    const socket = net.connect({ host: this.host, port: this.port })
    this.socket = socket
    this.connected = false
    socket.unref()
    // notice a peer that vanished without a FIN or RST
    socket.setKeepAlive(true, 60000)
    socket.on('connect', () => this.#flush())
    socket.on('error', () => {})
    socket.on('close', () => {
      this.connected = false
      this.#retry(() => this.#connect())
    })
  }

  /** @param {Buffer} buf */
  #send(buf) {
    if (this.protocol === 'udp') {
      const socket = /** @type {dgram.Socket} */ (this.socket)
      socket.send(buf, this.port, this.address)
      return
    }
    const socket = /** @type {net.Socket} */ (this.socket)
    // a server that stops reading must not grow Haraka's memory
    if (socket.writableLength > MAX_TCP_BUFFERED) return
    socket.write(buf)
  }

  /**
   * @param {Severity} severity
   * @param {string} message
   * @param {Date} [now]
   * @returns {string}
   */
  format_message(severity, message, now = new Date()) {
    const pri = this.facility * 8 + (SEVERITIES[severity] ?? SEVERITIES.DEBUG)
    if (this.format === 'rfc3164') {
      const day = String(now.getDate()).padStart(2, ' ')
      const time = now.toTimeString().slice(0, 8)
      const tag = this.procid
        ? `${this.app_name.slice(0, 32)}[${this.procid}]`
        : this.app_name.slice(0, 32)
      return `<${pri}>${MONTHS[now.getMonth()]} ${day} ${time} ${this.hostname} ${tag}: ${message}`
    }
    return `<${pri}>1 ${now.toISOString()} ${this.hostname} ${this.app_name} ${this.procid ?? '-'} - - ${message}`
  }

  /**
   * @param {Severity} severity
   * @param {string} message
   */
  log(severity, message) {
    if (this.closed) return
    let buf = Buffer.from(this.format_message(severity, message))
    if (this.protocol === 'udp') {
      buf = truncate(buf, MAX_UDP_DATAGRAM)
    } else {
      // RFC 6587 §3.4.1 octet counting
      buf = Buffer.concat([Buffer.from(`${buf.length} `), buf])
    }
    if (this.connected) {
      this.#send(buf)
    } else if (this.queue.length < MAX_PENDING_LINES) {
      this.queue.push(buf)
    }
  }

  close() {
    this.closed = true
    clearTimeout(this.timer)
    if (this.socket instanceof net.Socket) {
      this.socket.end()
    } else {
      this.socket?.close()
    }
  }
}

/**
 * @param {'local' | 'udp' | 'tcp'} transport
 * @param {TransportOptions} opts
 * @returns {Transport}
 */
export function createTransport(transport, opts) {
  if (transport === 'udp' || transport === 'tcp') {
    return new NetworkTransport(transport, opts)
  }
  return new NativeTransport(opts)
}
