import * as syslog from 'haraka-plugin-syslog'

const hooks: Array<(...args: any[]) => unknown> = [
  syslog.register,
  syslog.init_syslog,
  syslog.load_syslog_ini,
  syslog.syslog,
]

const facility: string = syslog.get_facility.call({ cfg: { general: {} } })

// @ts-expect-error a log entry is an object
syslog.syslog(() => {}, {}, 'INFO')

export { hooks, facility }
