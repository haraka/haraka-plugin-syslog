import { OK } from '@haraka/constants'
import * as utils from '@haraka/utils'
import posix from 'modern-syslog'

const OPTIONS = ['pid', 'odelay', 'cons', 'ndelay', 'nowait']

const PRIORITIES = {
  INFO: posix.LOG_INFO,
  NOTICE: posix.LOG_NOTICE,
  WARN: posix.LOG_WARNING,
  ERROR: posix.LOG_ERR,
  CRIT: posix.LOG_CRIT,
  ALERT: posix.LOG_ALERT,
  EMERG: posix.LOG_EMERG,
}

export function register() {
  this.load_syslog_ini()
  this.init_syslog()
  this.register_hook('log', 'syslog')
}

export function init_syslog() {
  let options = 0
  for (const opt of OPTIONS) {
    if (this.cfg.general[opt]) options |= posix[`LOG_${opt.toUpperCase()}`]
  }
  const name = this.cfg.general.name || 'haraka'
  posix.init(name, options, posix[`LOG_${this.get_facility()}`])
}

/** @returns {string} a syslog facility name, MAIL when unset or unknown */
export function get_facility() {
  const facility = String(this.cfg.general.facility ?? '')
    .trim()
    .toUpperCase()
  if (!facility) return 'MAIL'
  // posix.facility also maps each code back to its name, so match LOG_ names only
  if (Object.hasOwn(posix.facility, `LOG_${facility}`)) return facility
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
}

/**
 * @param {(code?: number) => void} next
 * @param {unknown} logger
 * @param {{ level?: string, data?: unknown }} log
 */
export function syslog(next, logger, log) {
  const data = utils.sanitize(log.data, { replacement: ' ', keepTab: true })
  const level = String(log.level ?? '').toUpperCase()
  posix.log(PRIORITIES[level] ?? posix.LOG_DEBUG, data)

  if (this.cfg.general.always_ok) return next(OK)
  next()
}
