import { OK } from '@haraka/constants'
import * as utils from '@haraka/utils'

import { FACILITIES, createTransport, loadNative } from './lib/transport.js'

/**
 * @typedef {import('./lib/transport.js').Severity} Severity
 * @typedef {import('./lib/transport.js').Transport} Transport
 */

const OPTIONS = /** @type {const} */ (['cons', 'ndelay', 'nowait', 'odelay'])
const TRANSPORTS = ['local', 'udp', 'tcp']

/** @type {Record<string, Severity>} */
const SEVERITY = {
  INFO: 'INFO',
  NOTICE: 'NOTICE',
  WARN: 'WARNING',
  ERROR: 'ERR',
  CRIT: 'CRIT',
  ALERT: 'ALERT',
  EMERG: 'EMERG',
}

export function register() {
  this.load_syslog_ini()
  this.init_syslog()
  this.register_hook('log', 'syslog')
}

export function init_syslog() {
  const general = this.cfg.general
  const transport = this.get_transport()
  const opts = {
    ident: String(general.name || 'haraka'),
    facility: this.get_facility(transport),
    pid: general.pid,
    options: OPTIONS.filter((opt) => general[opt]),
    host: this.cfg.network.host,
    port: this.cfg.network.port,
    format: this.cfg.network.format,
  }
  // a reload of an unrelated setting must not drop a network transport's queue
  const settings = JSON.stringify([transport, opts])
  if (this.transport && settings === this.transport_settings) return

  this.transport?.close()
  this.transport = undefined
  this.transport_settings = settings
  try {
    this.transport = createTransport(transport, opts)
  } catch (err) {
    this.logerror(err.message)
  }
}

/** @returns {'local' | 'udp' | 'tcp'} */
export function get_transport() {
  const transport = String(this.cfg.general.transport ?? '')
    .trim()
    .toLowerCase()
  if (!transport) return 'local'
  if (TRANSPORTS.includes(transport)) return transport
  this.logerror(`transport=${transport} is not local, udp or tcp, using local`)
  return 'local'
}

/**
 * @param {'local' | 'udp' | 'tcp'} [transport]
 * @returns {import('./lib/transport.js').Facility} MAIL when unset or unknown
 */
export function get_facility(transport = 'local') {
  const facility = String(this.cfg.general.facility ?? '')
    .trim()
    .toUpperCase()
  if (!facility) return 'MAIL'
  if (transport === 'local') {
    // the platform's syslog.h decides; without the addon, NativeTransport reports it
    const posix = loadNative()
    if (!posix || Object.hasOwn(posix.facility, `LOG_${facility}`)) {
      return facility
    }
  } else if (Object.hasOwn(FACILITIES, facility)) {
    return facility
  }
  this.logerror(`facility=${facility} is not a syslog facility, using MAIL`)
  return 'MAIL'
}

export function load_syslog_ini() {
  this.cfg = this.config.get(
    'syslog.ini',
    {
      booleans: [
        '+general.pid',
        '+general.odelay',
        '-general.cons',
        '-general.ndelay',
        '-general.nowait',
        '-general.always_ok',
      ],
    },
    () => {
      this.load_syslog_ini()
      // skip on the initial call from register()
      if (this.hooks?.log) this.init_syslog()
    },
  )

  if (!this.cfg.general) this.cfg.general = {}
  if (!this.cfg.network) this.cfg.network = {}
}

/**
 * @param {(code?: number) => void} next
 * @param {unknown} logger
 * @param {{ level?: string, data?: unknown }} log
 */
export function syslog(next, logger, log) {
  const data = utils.sanitize(log.data, { replacement: ' ', keepTab: true })
  const level = String(log.level ?? '').toUpperCase()
  this.transport?.log(SEVERITY[level] ?? 'DEBUG', data)

  if (this.cfg.general.always_ok) return next(OK)
  next()
}
