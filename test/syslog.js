import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import dns from 'node:dns'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'

import * as constants from '@haraka/constants'
import { makePlugin as makeFixturePlugin } from '@haraka/test-fixtures'

import {
  NetworkTransport,
  createTransport,
  loadNative,
} from '../lib/transport.js'

const posix = loadNative()
const native = { skip: posix ? false : 'the native addon is not built' }

const makePlugin = (general, network = {}) => {
  const plugin = makeFixturePlugin('haraka-plugin-syslog', { register: false })
  if (general) plugin.config.get = () => ({ general, network })
  return plugin
}

const mkLog = (level, data = 'a test message') => ({ level, data })

let plugins = []
afterEach(() => {
  for (const p of plugins) p.transport?.close()
  plugins = []
  mock.restoreAll()
})

const registered = (general, network) => {
  const plugin = makePlugin(general, network)
  plugin.register()
  plugins.push(plugin)
  return plugin
}

describe('native transport', native, () => {
  // what reaches syslog(3) isn't readable from a test, so record it at the addon
  const calls = { open: [], log: [], ops: [] }
  const L = posix

  beforeEach(() => {
    calls.open.length = 0
    calls.log.length = 0
    calls.ops.length = 0
    mock.method(posix, 'openlog', (...a) => {
      calls.open.push(a)
      calls.ops.push(['openlog', ...a])
    })
    mock.method(posix, 'syslog', (...a) => calls.log.push(a))
    mock.method(posix, 'closelog', () => calls.ops.push(['closelog']))
  })

  it('registers the syslog function on the log hook', () => {
    const plugin = registered({ name: 'haraka', facility: 'MAIL' })
    assert.ok(plugin.hooks.log.includes('syslog'))
  })

  it('openlog() gets name, option bitmask, and facility', () => {
    registered({ name: 'mailer', facility: 'MAIL', pid: true, odelay: true })
    assert.deepEqual(calls.open.at(-1), [
      'mailer',
      L.option.LOG_PID | L.option.LOG_ODELAY,
      L.facility.LOG_MAIL,
    ])
  })

  it('only enabled options are OR-ed into the bitmask', () => {
    registered({ name: 'haraka', facility: 'USER', cons: true })
    const [, options, facility] = calls.open.at(-1)
    assert.equal(options, L.option.LOG_CONS)
    assert.equal(facility, L.facility.LOG_USER)
  })

  it('lower-case facility is upper-cased', () => {
    registered({ name: 'haraka', facility: 'local0' })
    assert.equal(calls.open.at(-1)[2], L.facility.LOG_LOCAL0)
  })

  it('accepts cron', () => {
    registered({ name: 'haraka', facility: 'cron' })
    assert.equal(calls.open.at(-1)[2], L.facility.LOG_CRON)
  })

  for (const facility of ['BOGUS', 'PID', 16]) {
    it(`facility ${facility} falls back to LOG_MAIL`, () => {
      registered({ name: 'haraka', facility })
      assert.equal(calls.open.at(-1)[2], L.facility.LOG_MAIL)
    })
  }

  it('missing name defaults to "haraka"', () => {
    registered({ facility: 'MAIL' })
    assert.equal(calls.open.at(-1)[0], 'haraka')
  })

  it('the shipped config/syslog.ini drives openlog()', () => {
    const plugin = makePlugin()
    plugin.register()
    plugins.push(plugin)
    assert.deepEqual(calls.open.at(-1), [
      'haraka',
      L.option.LOG_PID | L.option.LOG_ODELAY,
      L.facility.LOG_MAIL,
    ])
  })

  it('re-init closes the old transport and opens with the new cfg', () => {
    const plugin = registered({ name: 'haraka', facility: 'MAIL', pid: true })
    plugin.cfg = {
      general: { name: 'relay', facility: 'LOCAL7', cons: true },
      network: {},
    }
    plugin.init_syslog()
    assert.deepEqual(calls.ops, [
      ['openlog', 'haraka', L.option.LOG_PID, L.facility.LOG_MAIL],
      ['closelog'],
      ['openlog', 'relay', L.option.LOG_CONS, L.facility.LOG_LOCAL7],
    ])
  })

  it('a reload of an unrelated setting keeps the open log', () => {
    const plugin = registered({ name: 'haraka', facility: 'MAIL' })
    plugin.cfg.general.always_ok = true
    plugin.init_syslog()
    assert.deepEqual(calls.ops, [['openlog', 'haraka', 0, L.facility.LOG_MAIL]])
  })

  it('register() opens the log once', () => {
    registered({ name: 'haraka', facility: 'MAIL' })
    assert.equal(calls.open.length, 1)
  })
})

describe('syslog hook', () => {
  const logged = []

  // registers on udp, which needs no addon, then records what gets logged
  const faked = (general) => {
    const plugin = registered({ ...general, transport: 'udp' }, { port: 9 })
    plugin.transport.close()
    plugin.transport = {
      log: (...a) => logged.push(a),
      close: () => {},
    }
    return plugin
  }

  beforeEach(() => {
    logged.length = 0
  })

  it('registers the syslog function on the log hook', () => {
    const plugin = faked({ name: 'haraka', facility: 'MAIL' })
    assert.ok(plugin.hooks.log.includes('syslog'))
  })

  const levelMap = {
    INFO: 'INFO',
    NOTICE: 'NOTICE',
    WARN: 'WARNING',
    ERROR: 'ERR',
    CRIT: 'CRIT',
    ALERT: 'ALERT',
    EMERG: 'EMERG',
    DATA: 'DEBUG',
    PROTOCOL: 'DEBUG',
    DEBUG: 'DEBUG',
    SOMETHINGELSE: 'DEBUG',
  }

  for (const [level, constant] of Object.entries(levelMap)) {
    it(`maps log level ${level} -> ${constant}`, () => {
      const plugin = faked({ name: 'haraka', facility: 'MAIL' })
      let action = 'unset'
      plugin.syslog((a) => (action = a), {}, mkLog(level, 'payload'))
      assert.deepEqual(logged.at(-1), [constant, 'payload'])
      assert.equal(action, undefined)
    })
  }

  it('a missing level logs at LOG_DEBUG', () => {
    const plugin = faked({ name: 'haraka', facility: 'MAIL' })
    plugin.syslog(() => {}, {}, { data: 'no level' })
    assert.deepEqual(logged.at(-1), ['DEBUG', 'no level'])
  })

  it('lower-case level is upper-cased before mapping', () => {
    const plugin = faked({ name: 'haraka', facility: 'MAIL' })
    plugin.syslog(() => {}, {}, mkLog('warn', 'lc'))
    assert.deepEqual(logged.at(-1), ['WARNING', 'lc'])
  })

  it('strips control characters from log.data (syslog injection)', () => {
    const plugin = faked({ name: 'haraka', facility: 'MAIL' })
    plugin.syslog(
      () => {},
      {},
      mkLog('INFO', 'safe\nattacker\rline\x00\x07end'),
    )
    assert.deepEqual(logged.at(-1), ['INFO', 'safe attacker line  end'])
  })

  it('preserves TAB in log.data', () => {
    const plugin = faked({ name: 'haraka', facility: 'MAIL' })
    plugin.syslog(() => {}, {}, mkLog('INFO', 'col1\tcol2'))
    assert.deepEqual(logged.at(-1), ['INFO', 'col1\tcol2'])
  })

  it('tolerates non-string log.data without throwing', () => {
    const plugin = faked({ name: 'haraka', facility: 'MAIL' })
    plugin.syslog(() => {}, {}, { level: 'INFO', data: null })
    assert.deepEqual(logged.at(-1), ['INFO', ''])
  })

  it('calls next(OK) when always_ok is true', () => {
    const plugin = faked({
      name: 'haraka',
      facility: 'MAIL',
      always_ok: true,
    })
    let action
    plugin.syslog((a) => (action = a), {}, mkLog('INFO'))
    assert.equal(action, constants.OK)
  })
})

describe('native addon build', () => {
  // a missing addon skips the native tests, so CI must not miss one quietly
  const skip = !process.env.CI || process.platform === 'win32'
  it('is built on CI where syslog(3) exists', { skip }, () => {
    assert.ok(posix)
  })

  // node 24 runs on glibc 2.28 (RHEL 8); the prebuilds must load there too
  it('needs no glibc newer than 2.28', native, () => {
    const require = createRequire(import.meta.url)
    const file = require('node-gyp-build').resolve(
      path.join(import.meta.dirname, '..'),
    )
    const binary = fs.readFileSync(file).toString('latin1')
    const minors = [...binary.matchAll(/GLIBC_2\.(\d+)/g)].map((m) => +m[1])
    assert.ok(
      Math.max(0, ...minors) <= 28,
      `${file} needs GLIBC_2.${Math.max(...minors)}`,
    )
  })
})

describe('native addon', native, () => {
  it('exports the syslog(3) constants', () => {
    assert.equal(posix.level.LOG_EMERG, 0)
    assert.equal(posix.level.LOG_DEBUG, 7)
    assert.equal(typeof posix.facility.LOG_MAIL, 'number')
    assert.equal(typeof posix.option.LOG_PID, 'number')
  })

  it('rejects bad arguments', () => {
    assert.throws(() => posix.syslog('x', 'y'), TypeError)
    assert.throws(() => posix.openlog('x'), TypeError)
  })
})

describe('get_transport', () => {
  const plugin = makePlugin({})

  for (const [value, want] of [
    [undefined, 'local'],
    ['UDP', 'udp'],
    [' tcp ', 'tcp'],
    ['syslog', 'local'],
  ]) {
    it(`${value} → ${want}`, () => {
      plugin.cfg = { general: { transport: value }, network: {} }
      assert.equal(plugin.get_transport(), want)
    })
  }
})

describe('get_facility', () => {
  const plugin = makePlugin({})

  it('network transports accept the RFC 5424 facilities', () => {
    plugin.cfg = { general: { facility: 'authpriv' }, network: {} }
    assert.equal(plugin.get_facility('udp'), 'AUTHPRIV')
  })

  it('network transports reject a name outside RFC 5424', () => {
    plugin.cfg = { general: { facility: 'launchd' }, network: {} }
    assert.equal(plugin.get_facility('tcp'), 'MAIL')
  })

  it('the local transport asks the addon', native, () => {
    plugin.cfg = { general: { facility: 'cron' }, network: {} }
    assert.equal(plugin.get_facility('local'), 'CRON')
    plugin.cfg = { general: { facility: 'bogus' }, network: {} }
    assert.equal(plugin.get_facility('local'), 'MAIL')
  })
})

describe('init_syslog', () => {
  it('a numeric name still logs', () => {
    const plugin = registered(
      { name: 25, facility: 'MAIL', transport: 'udp' },
      { port: 9 },
    )
    assert.equal(plugin.transport.app_name, '25')
  })

  for (const port of [0, 70000, 1.5, 'syslog']) {
    it(`port=${port} logs an error and leaves logging off`, () => {
      const plugin = makePlugin(
        { name: 'haraka', facility: 'MAIL', transport: 'udp' },
        { port },
      )
      const errors = []
      plugin.logerror = (msg) => errors.push(msg)
      plugin.register()
      plugins.push(plugin)
      assert.equal(plugin.transport, undefined)
      assert.match(errors[0], /not a port from 1 to 65535/)
      plugin.syslog(() => {}, {}, mkLog('INFO'))
    })
  }
})

describe('load_syslog_ini', () => {
  it('always leaves cfg.general and cfg.network defined', () => {
    const plugin = makeFixturePlugin('haraka-plugin-syslog', {
      register: false,
    })
    plugin.config.get = () => ({})
    plugin.load_syslog_ini()
    assert.deepEqual(plugin.cfg.general, {})
    assert.deepEqual(plugin.cfg.network, {})
  })

  it('reads the shipped defaults', () => {
    const plugin = makeFixturePlugin('haraka-plugin-syslog', {
      register: false,
    })
    plugin.load_syslog_ini()
    assert.equal(plugin.cfg.general.name, 'haraka')
    assert.equal(plugin.cfg.general.facility, 'MAIL')
    assert.equal(plugin.cfg.general.transport, 'local')
    assert.equal(plugin.cfg.general.pid, true)
    assert.equal(plugin.cfg.general.always_ok, false)
    assert.equal(plugin.cfg.network.host, '127.0.0.1')
    assert.equal(plugin.cfg.network.port, 514)
  })
})

describe('NetworkTransport.format_message', () => {
  const when = new Date(2026, 0, 5, 9, 4, 3, 21)
  const host = os.hostname().replace(/[^\x21-\x7e]/g, '_')

  it('RFC 5424', () => {
    const t = new NetworkTransport('udp', {
      ident: 'haraka',
      facility: 'MAIL',
      pid: true,
    })
    t.close()
    assert.equal(
      t.format_message('WARNING', 'hello', when),
      `<20>1 ${when.toISOString()} ${host} haraka ${process.pid} - - hello`,
    )
  })

  it('RFC 5424 without pid, with a spaced ident', () => {
    const t = new NetworkTransport('udp', {
      ident: 'my haraka',
      facility: 'LOCAL7',
    })
    t.close()
    assert.equal(
      t.format_message('EMERG', 'x', when),
      `<184>1 ${when.toISOString()} ${host} my_haraka - - - x`,
    )
  })

  it('RFC 3164', () => {
    const t = new NetworkTransport('udp', {
      ident: 'haraka',
      facility: 'MAIL',
      pid: true,
      format: 'rfc3164',
    })
    t.close()
    assert.equal(
      t.format_message('INFO', 'hello', when),
      `<22>Jan  5 09:04:03 ${host} haraka[${process.pid}]: hello`,
    )
  })

  it('an unknown severity is DEBUG', () => {
    const t = new NetworkTransport('udp', { ident: 'h', facility: 'MAIL' })
    t.close()
    assert.match(t.format_message('NOPE', 'x', when), /^<23>1 /)
  })
})

describe('udp transport', () => {
  let server
  let port
  const received = []

  beforeEach(async () => {
    received.length = 0
    server = dgram.createSocket('udp4')
    server.on('message', (msg) => received.push(msg.toString()))
    await new Promise((resolve) => server.bind(0, '127.0.0.1', resolve))
    port = server.address().port
  })

  afterEach(() => server.close())

  const until = async (fn) => {
    for (let i = 0; i < 100 && !fn(); i++) {
      await new Promise((r) => setTimeout(r, 10))
    }
  }

  it('the plugin sends log lines to the server', async () => {
    const plugin = registered(
      { name: 'haraka', facility: 'MAIL', transport: 'udp' },
      { host: '127.0.0.1', port },
    )
    plugin.syslog(() => {}, {}, mkLog('ERROR', 'over udp'))
    await until(() => received.length)
    assert.match(received[0], /^<19>1 \S+ \S+ haraka - - - over udp$/)
  })

  it('truncates a datagram on a UTF-8 boundary', async () => {
    const t = createTransport('udp', {
      ident: 'h',
      facility: 'MAIL',
      host: '127.0.0.1',
      port,
    })
    t.log('INFO', 'é'.repeat(10000))
    await until(() => received.length)
    t.close()
    assert.ok(Buffer.byteLength(received[0]) <= 8192)
    assert.ok(!received[0].includes('\ufffd'))
  })

  it('resolves a hostname once, not per datagram', async () => {
    let answered = false
    mock.method(dns, 'lookup', (host, cb) => {
      if (host === 'syslog.test' && !answered) {
        answered = true
        return process.nextTick(cb, null, '127.0.0.1', 4)
      }
      process.nextTick(
        cb,
        Object.assign(new Error(host), { code: 'ENOTFOUND' }),
      )
    })
    const t = createTransport('udp', {
      ident: 'h',
      facility: 'MAIL',
      host: 'syslog.test',
      port,
    })
    for (let i = 0; i < 3; i++) t.log('INFO', `line ${i}`)
    await until(() => t.connected)
    t.log('INFO', 'line 3')
    await until(() => received.length === 4)
    t.close()
    assert.equal(received.length, 4)
  })

  it('does not throw when nothing listens', () => {
    const t = createTransport('udp', {
      ident: 'h',
      facility: 'MAIL',
      port: 9,
    })
    t.log('INFO', 'into the void')
    t.close()
    t.log('INFO', 'after close')
  })
})

describe('tcp transport', () => {
  let server
  let port
  let data
  let sockets

  const listen = async (p = 0) => {
    server = net.createServer((s) => {
      sockets.push(s)
      s.on('data', (d) => (data += d))
    })
    await new Promise((resolve) => server.listen(p, '127.0.0.1', resolve))
    port = server.address().port
  }

  beforeEach(async () => {
    data = ''
    sockets = []
    await listen()
  })

  afterEach(async () => {
    for (const s of sockets) s.destroy()
    await new Promise((resolve) => server.close(resolve))
  })

  const until = async (fn) => {
    for (let i = 0; i < 200 && !fn(); i++) {
      await new Promise((r) => setTimeout(r, 10))
    }
  }

  it('frames each message with its octet count (RFC 6587)', async () => {
    const t = createTransport('tcp', {
      ident: 'haraka',
      facility: 'MAIL',
      host: '127.0.0.1',
      port,
    })
    // logged before the connection is up, so it is queued
    t.log('INFO', 'first')
    await until(() => sockets.length)
    t.log('INFO', 'sécond')
    await until(() => data.includes('sécond'))
    t.close()

    const frames = []
    let rest = Buffer.from(data)
    while (rest.length) {
      const sp = rest.indexOf(' ')
      const len = Number(rest.subarray(0, sp).toString())
      frames.push(rest.subarray(sp + 1, sp + 1 + len).toString())
      rest = rest.subarray(sp + 1 + len)
    }
    assert.equal(frames.length, 2)
    assert.match(frames[0], / - - first$/)
    assert.match(frames[1], / - - sécond$/)
  })

  it('reconnects after the server drops the connection', async () => {
    const t = createTransport('tcp', {
      ident: 'haraka',
      facility: 'MAIL',
      host: '127.0.0.1',
      port,
    })
    t.min_retry_ms = t.retry_ms = 10
    await until(() => t.connected)
    for (const s of sockets) s.destroy()
    await until(() => !t.connected)
    await until(() => t.connected)
    t.log('INFO', 'again')
    await until(() => data.includes('again'))
    t.close()
    assert.match(data, / - - again$/)
  })

  it('drops lines while the server is not reading', async () => {
    const t = createTransport('tcp', {
      ident: 'haraka',
      facility: 'MAIL',
      host: '127.0.0.1',
      port,
    })
    await until(() => t.connected)
    Object.defineProperty(t.socket, 'writableLength', {
      value: 2 * 1024 ** 2,
      configurable: true,
    })
    t.log('INFO', 'dropped')
    delete t.socket.writableLength
    t.log('INFO', 'kept')
    await until(() => data.includes('kept'))
    t.close()
    assert.ok(!data.includes('dropped'))
  })

  it('a reload of an unrelated setting keeps the queued lines', async () => {
    const plugin = registered(
      { name: 'haraka', facility: 'MAIL', transport: 'tcp' },
      { host: '127.0.0.1', port },
    )
    plugin.syslog(() => {}, {}, mkLog('INFO', 'queued before the reload'))
    plugin.cfg.general.always_ok = true
    plugin.init_syslog()
    await until(() => data.includes('queued before the reload'))
    assert.match(data, /queued before the reload/)
  })

  it('connects to a bracketed IPv6 host', async (t) => {
    const v6 = net.createServer((s) => {
      sockets.push(s)
      s.on('data', (d) => (data += d))
    })
    try {
      await new Promise((resolve, reject) => {
        v6.once('error', reject)
        v6.listen(0, '::1', resolve)
      })
    } catch {
      return t.skip('no IPv6 loopback')
    }
    const tr = createTransport('tcp', {
      ident: 'haraka',
      facility: 'MAIL',
      host: '[::1]',
      port: v6.address().port,
    })
    tr.log('INFO', 'over ipv6')
    await until(() => data.includes('over ipv6'))
    tr.close()
    for (const s of sockets) s.destroy()
    await new Promise((resolve) => v6.close(resolve))
    assert.match(data, / - - over ipv6$/)
  })

  it('bounds the queue while disconnected', () => {
    const t = createTransport('tcp', {
      ident: 'haraka',
      facility: 'MAIL',
      host: '127.0.0.1',
      port: 9,
    })
    for (let i = 0; i < 1100; i++) t.log('INFO', `line ${i}`)
    assert.equal(t.queue.length, 1000)
    t.close()
  })
})
