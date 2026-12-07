import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'

const require = createRequire(import.meta.url)

describe('package entry', () => {
  it('import() exposes the plugin', async () => {
    const plugin = await import('haraka-plugin-syslog')
    assert.equal(typeof plugin.register, 'function')
    assert.equal(typeof plugin.syslog, 'function')
  })

  it('require() returns the same module, as plugin loaders do', async () => {
    const plugin = require('haraka-plugin-syslog')
    const esm = await import('haraka-plugin-syslog')
    assert.equal(plugin.syslog, esm.syslog)
  })

  it('rejects deep imports', async () => {
    await assert.rejects(import('haraka-plugin-syslog/config/syslog.ini'), {
      code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
    })
  })
})
