// The station registry and kit the software factory's wave-1 slices build against (src/main/factoryStations/,
// docs/research/software-factory-impl-2.md §2.4–2.5): the stubs behave as month 1, the kit's seams answer, the migration's
// tables work and the pinned models are priced.
import { stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { ForemanDb, SCHEMA_VERSION } from '../src/main/db'
import { FactoryService, STATION_WRITES, STUB_STATIONS, type StationContext, type StationRunners } from '../src/main/factory'
import { PRICES } from '../src/main/factoryProxy/proxy'
import { makeStations } from '../src/main/factoryStations'
import { FACTORY_MODELS, HALTED_SETTING, createStationKit, publishingSetting, type StationKit } from '../src/main/factoryStations/kit'
import { ORDER_LINE, type FactoryApp, type FactoryOrder, type OrderStation } from '../src/shared/factory'
import { WEB_PROFILE } from '../src/shared/factoryProfiles'
import { tempDir, waitFor } from './helpers'

const opened: ForemanDb[] = []
afterEach(() => {
  for (const db of opened.splice(0)) {
    try {
      db.close()
    } catch {
      // closed by the test
    }
  }
})

async function kitRig() {
  const dir = await tempDir('foreman-factory-stations-')
  const db = new ForemanDb(path.join(dir, 'foreman.db'))
  opened.push(db)
  const kit = createStationKit({ db: () => db, cli: {} as never, sandbox: {} as never, egress: {} as never, secrets: {} as never, dataDir: dir, demo: () => false })
  return { dir, db, kit }
}

const app = (over: Partial<FactoryApp> = {}): FactoryApp =>
  ({ id: 'a1b2c3d4-0000-0000-0000-000000000000', name: 'acme', folder: '/x', target: 'web', profile: null, line: { name: 'default', version: 1 }, limitCents: 2500, spentCents: 0, ...over }) as FactoryApp
const ctxOf = (over: Partial<StationContext> = {}): StationContext => ({ app: app(), signal: new AbortController().signal, attempt: 1, recovered: false, ...over })

describe('makeStations', () => {
  it('gives every station of both lines a runner, and nothing else', async () => {
    const { kit } = await kitRig()
    const stations = makeStations(kit)
    expect(Object.keys(stations.app).sort()).toEqual(['setup', 'shape'])
    expect(Object.keys(stations.order).sort()).toEqual(['build', 'pull-request', 'review', 'spec', 'tests', 'verify'])
    // They are exactly the order's stations that are not a person's.
    expect(ORDER_LINE.stations.filter((s) => ORDER_LINE.who[s] !== 'person').sort()).toEqual(Object.keys(stations.order).sort())
  })

  it('behaves as month 1’s stubs until a slice replaces a station', async () => {
    const { kit } = await kitRig()
    const stations = makeStations(kit)
    const order = { seq: 1 } as FactoryOrder
    expect(await stations.app.shape(ctxOf())).toEqual(await STUB_STATIONS.app.shape(ctxOf()))
    expect(await stations.app.shape(ctxOf())).toMatchObject({ outcome: 'pass', target: 'web', orders: [{ title: 'First work order (stub)' }] })
    expect(await stations.app.setup(ctxOf())).toEqual({ outcome: 'pass' })
    for (const station of ['spec', 'tests', 'build', 'verify', 'review'] as const) {
      expect(await stations.order[station](ctxOf({ order })), station).toEqual({ outcome: 'pass' })
    }
    expect(await stations.order['pull-request'](ctxOf({ order }))).toEqual({ outcome: 'pass', note: 'Not published: nothing leaves this computer in this version.' })
  })

  it('drives a whole line to the same record as the default stubs do', async () => {
    const run = async (stations?: (kit: StationKit) => StationRunners) => {
      const dir = await tempDir('foreman-factory-line-')
      const db = new ForemanDb(path.join(dir, 'foreman.db'))
      opened.push(db)
      const kit = createStationKit({ db: () => db, cli: {} as never, sandbox: {} as never, egress: {} as never, secrets: {} as never, dataDir: dir, demo: () => false })
      const svc = new FactoryService({ db: () => db, enabled: () => true, ...(stations ? { stations: stations(kit) } : {}) })
      const plan = path.join(dir, 'plan.md')
      await import('node:fs/promises').then((fs) => fs.writeFile(plan, '# Acme\n'))
      const created = await svc.create({ folder: path.join(dir, 'acme'), plan })
      await waitFor(() => expect(svc.app(created.id)?.position.status).toBe('waiting'))
      await svc.approve({ appId: created.id }, svc.appPacket(created.id).hash)
      await waitFor(() => expect(svc.orders(created.id)[0]?.position).toMatchObject({ status: 'waiting', station: 'approve' }))
      const order = svc.orders(created.id)[0]
      await svc.approve({ appId: created.id, orderId: order.id }, svc.orderPacket(order.id).hash)
      await waitFor(() => expect(svc.orders(created.id)[0].position.status).toBe('done'))
      const shape = (events: ReturnType<FactoryService['events']>) => events.map((e) => [e.orderId === null ? 'app' : 'order', e.kind, e.data.station])
      return { app: shape(svc.events(created.id, null)), order: shape(svc.events(created.id, order.id)), appHash: svc.appPacket(created.id).hash.length, phase: svc.app(created.id)?.position }
    }
    const plain = await run()
    const wired = await run(makeStations)
    expect(wired).toEqual(plain)
    expect(wired.order.map((e) => e[1])).toContain('pass')
  })
})

describe('the writes each station may make', () => {
  it('is one table: Shape its shape and Setup its setup; Spec’s files, Tests’ baseline, Build’s candidate, Pull request’s publish', () => {
    expect(STATION_WRITES).toEqual({
      app: { shape: ['shape'], setup: ['setup'] },
      order: { spec: ['files', 'dependencies', 'packetCommit'], tests: ['baseline'], build: ['candidateCommit'], 'pull-request': ['publish'] }
    })
    const stations: readonly string[] = ORDER_LINE.stations
    for (const station of Object.keys(STATION_WRITES.order)) expect(stations).toContain(station as OrderStation)
  })
})

describe('the pinned models', () => {
  it('are one per model station, and every one is priced (so API mode can meter it)', () => {
    expect(FACTORY_MODELS).toEqual({ shape: 'claude-opus-5-5', spec: 'claude-sonnet-5-5', tests: 'claude-sonnet-5-5', build: 'claude-sonnet-5-5', review: 'claude-opus-5-5' })
    for (const model of Object.values(FACTORY_MODELS)) expect(Object.keys(PRICES), model).toContain(model)
  })
})

describe('the migration', () => {
  it('adds the factory’s blobs and settings, and nothing in them is read by an agent', async () => {
    const { db } = await kitRig()
    const tables = (db.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'factory_%' ORDER BY name").all() as { name: string }[]).map((t) => t.name)
    expect(tables).toEqual(['factory_apps', 'factory_blobs', 'factory_events', 'factory_orders', 'factory_settings'])
    expect((db.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION)
    const cols = (t: string) => (db.db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name)
    expect(cols('factory_blobs')).toEqual(['sha256', 'text', 'bytes', 'created_at'])
    expect(cols('factory_settings')).toEqual(['key', 'json', 'updated_at'])
  })

  it('upgrades a database from before it: the tables appear, and what was there stays', async () => {
    const dir = await tempDir('foreman-factory-upgrade-')
    const file = path.join(dir, 'foreman.db')
    const fresh = new ForemanDb(file)
    fresh.putFactoryBlob('kept')
    fresh.appendFactoryEvent({ appId: 'a1', orderId: null, kind: 'app-created', data: { folder: '/x' }, at: '2026-12-23T00:00:00.000Z' })
    fresh.db.exec('DROP TABLE factory_settings; DROP TABLE factory_blobs;')
    fresh.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`)
    fresh.close()
    const upgraded = new ForemanDb(file)
    opened.push(upgraded)
    expect((upgraded.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION)
    // The month-1 records stay, and stay append-only.
    expect(upgraded.factoryEvents('a1').map((e) => [e.kind, e.data])).toEqual([['app-created', { folder: '/x' }]])
    expect(() => upgraded.db.exec("UPDATE factory_events SET kind = 'x'")).toThrow(/append-only/)
    expect(() => upgraded.db.exec('DELETE FROM factory_events')).toThrow(/append-only/)
    expect(upgraded.factoryBlob(createHash('sha256').update('kept').digest('hex'))).toBeUndefined()
    upgraded.putFactoryBlob('again')
    expect(upgraded.factoryBlob(createHash('sha256').update('again').digest('hex'))).toBe('again')
    upgraded.putFactorySetting('k', { a: 1 })
    expect(upgraded.factorySetting('k')).toEqual({ a: 1 })
  })

  it('keeps blobs by the sha256 of their UTF-8 text, once, with their size in bytes', async () => {
    const { db } = await kitRig()
    const text = 'héllo — 世界'
    const sha = db.putFactoryBlob(text)
    expect(sha).toBe(createHash('sha256').update(text, 'utf8').digest('hex'))
    expect(db.putFactoryBlob(text)).toBe(sha)
    expect(db.factoryBlob(sha)).toBe(text)
    expect(db.factoryBlob('0'.repeat(64))).toBeUndefined()
    expect(db.db.prepare('SELECT COUNT(*) AS n, bytes FROM factory_blobs').get()).toEqual({ n: 1, bytes: Buffer.byteLength(text, 'utf8') })
    expect(db.putFactoryBlob('')).toBe(createHash('sha256').update('').digest('hex'))
    expect(db.factoryBlob(db.putFactoryBlob(''))).toBe('')
  })

  it('keeps settings by key, replacing the value, and reads a missing one as undefined', async () => {
    const { db } = await kitRig()
    expect(db.factorySetting('halted')).toBeUndefined()
    db.putFactorySetting('halted', { reason: 'a' })
    db.putFactorySetting('halted', { reason: 'b' })
    expect(db.factorySetting('halted')).toEqual({ reason: 'b' })
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM factory_settings').get()).toEqual({ n: 1 })
  })
})

describe('createStationKit', () => {
  it('keeps blobs, reads the plan and answers the clock', async () => {
    const { kit, db } = await kitRig()
    const sha = kit.blobs.put('a spec')
    expect(kit.blobs.get(sha)).toBe('a spec')
    expect(kit.blobs.get('f'.repeat(64))).toBeUndefined()
    expect(kit.planText('nope')).toBe('')
    expect(Math.abs(kit.now() - Date.now())).toBeLessThan(5000)
    expect(db.factoryBlob(sha)).toBe('a spec')
  })

  it('says whether the factory is halted, and why, from its settings', async () => {
    const { kit, db } = await kitRig()
    expect(kit.halted()).toBeNull()
    db.putFactorySetting(HALTED_SETTING, { reason: 'Maintenance.' })
    expect(kit.halted()).toBe('Maintenance.')
    db.putFactorySetting(HALTED_SETTING, {})
    expect(kit.halted()).toBe('')
    // The db has no delete: `unhalt` stores null, which is not halted (and must not throw).
    db.putFactorySetting(HALTED_SETTING, null)
    expect(kit.halted()).toBeNull()
  })

  it('reads an app’s publishing opt-in from its settings: not armed until it is', async () => {
    const { kit, db } = await kitRig()
    expect(kit.publishing('a1')).toEqual({ armed: false })
    db.putFactorySetting(publishingSetting('a1'), { repo: 'acme/widgets', account: 'octo', armed: true })
    expect(kit.publishing('a1')).toEqual({ repo: 'acme/widgets', account: 'octo', armed: true })
    db.putFactorySetting(publishingSetting('a1'), { repo: 'acme/widgets', account: 'octo' })
    expect(kit.publishing('a1')).toEqual({ repo: 'acme/widgets', account: 'octo', armed: false })
    expect(kit.publishing('other')).toEqual({ armed: false })
  })

  it('gives the app’s profile, the web one for an app with none pinned', async () => {
    const { kit } = await kitRig()
    expect(kit.profile(app())).toBe(WEB_PROFILE)
    expect(kit.profile(app({ target: 'auto' }))).toBe(WEB_PROFILE)
    expect(kit.profile(app({ profile: { name: 'web', version: 1, fingerprint: 'x' } }))).toBe(WEB_PROFILE)
  })

  it('makes scratch folders under Foreman’s own folder, never an app’s, and removes them', async () => {
    const { kit, dir } = await kitRig()
    const a = await kit.scratch('a1b2c3d4-xyz', 'verify')
    const b = await kit.scratch('a1b2c3d4-xyz', 'verify')
    expect(a.dir).not.toBe(b.dir)
    expect(path.dirname(a.dir)).toBe(path.join(dir, 'factory-scratch'))
    expect(path.basename(a.dir)).toMatch(/^a1b2c3d4-verify-/)
    expect((await stat(a.dir)).isDirectory()).toBe(true)
    await a.dispose()
    await expect(stat(a.dir)).rejects.toMatchObject({ code: 'ENOENT' })
    await a.dispose()
    expect((await stat(b.dir)).isDirectory()).toBe(true)
    await b.dispose()
    // A label that is a path can't climb out of it.
    const odd = await kit.scratch('../../x', '../..')
    expect(path.dirname(odd.dir)).toBe(path.join(dir, 'factory-scratch'))
    await odd.dispose()
  })

  // Only the seams' presence: box, agent, git, starters and the publisher are replaced whole by their own slices (A1, A2,
  // A3, K1, P2), each tested in its own file, so asserting the stubs' behaviour here would fail the moment one lands.
  it('has every seam a station slice builds against', async () => {
    const { kit } = await kitRig()
    expect(typeof kit.box.run).toBe('function')
    expect(typeof kit.agent.run).toBe('function')
    expect(typeof kit.git).toBe('function')
    expect(typeof kit.starter).toBe('function')
    expect(typeof kit.publisher.publish).toBe('function')
  })
})
