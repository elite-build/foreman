// The command line and the Factory screen share one set of the factory's parts: a part left out there answers
// "this Foreman can't" at run time, which the types don't catch (every part is optional).
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { Core } from '../src/main/core'
import { SecretStore } from '../src/main/secrets'
import { Store } from '../src/main/store'
import { tempDir } from './helpers'

describe('the factory’s parts of the host', () => {
  it('hold every service outside the demo', async () => {
    const dir = await tempDir('foreman-factory-parts-')
    const store = new Store(dir)
    await store.load()
    vi.spyOn(store, 'save').mockImplementation(() => {})
    const secrets = new SecretStore(path.join(dir, 'secrets.bin'), { available: () => false, encrypt: () => Buffer.from(''), decrypt: () => '' })
    const core = new Core(store, secrets, {
      broadcast() {}, applyTheme() {}, pickDirectory: async () => null, pickFiles: async () => [], pickPath: async () => null,
      openPath: async () => {}, openExternal: async () => {}, setBadge() {}, setZoom() {}, keepAwake() {},
      metrics: () => ({ cpuPercent: 0, memoryMb: 0 }), cliShim: () => ''
    })
    const names = ['factory', 'factoryAdopt', 'factoryGitDir', 'factoryKey', 'factoryPublishing', 'factoryRunners', 'factorySandbox'] as const
    const parts = core.factoryHostParts()
    for (const name of names) expect(parts[name], name).toBeDefined()
    store.db.close()
  })
})
