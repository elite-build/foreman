// The demo's factory part (src/main/demoFactory.ts): apps and work orders in every state, seeded through the service's
// own events, frozen in the demo, and answered by a recorded doctor without Docker.
import { parseRepoProfile, unprotectedGuards } from '../src/shared/factoryRepoProfile'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { claimDemoFolder, demoDataDir, seedDemo } from '../src/main/demo'
import { demoFactoryRoot } from '../src/main/demoFactory'
import { FACTORY_METHODS } from '../src/main/cli/factory'
import type { CliContext } from '../src/main/cli/methods'
import { FactoryEgress } from '../src/main/factoryEgress'
import { FactoryService, STUB_STATIONS, type StationRunners } from '../src/main/factory'
import { appGitDir } from '../src/main/factoryStations/appGit'
import { FactorySandbox } from '../src/main/factorySandbox'
import type { DockerCli } from '../src/main/cloud/dockerProvider'
import { git } from '../src/main/git'
import { seedScreens } from '../src/main/screenshots'
import { defaultSettings, Store } from '../src/main/store'
import type { FactoryDoctorResult, FactoryPublishResult, FactoryStatusResult } from '../src/shared/cli/factory'
import { LINE_KINDS, ORDER_LINE, foldLine, lineOf, type FactoryApp, type FactoryOrder, type LineEvent } from '../src/shared/factory'
import { scenarioFromEnv } from '../src/shared/scenarios'
import type { FactoryPublishing } from '../src/main/factoryPublishing'
import { stubHost } from './cliHost'
import { tempDir } from './helpers'

// screenshots.ts reads nativeTheme only while it captures; seeding needs none of Electron.
vi.mock('electron', () => ({ nativeTheme: {} }))

const ctx = { request: { method: 'x' }, caller: undefined, signal: undefined, progress: () => undefined } as unknown as CliContext

/** Seeds a demo with the factory part alone, as `npm run dev demo factory` does (which turns Flows on itself). */
async function seeded(root: string, overrides: { flows?: boolean } = { flows: true }) {
  claimDemoFolder(root, true)
  await seedDemo(root, (r, dataDir) => seedScreens(r, dataDir, { ...overrides, terminalShell: 'auto' }, { parts: ['factory'] }), ['factory'])
  const store = new Store(demoDataDir(root))
  await store.load()
  // What the demo's core has: a service that never runs a station.
  const stations: StationRunners = {
    app: { shape: vi.fn(STUB_STATIONS.app.shape), setup: vi.fn(STUB_STATIONS.app.setup) },
    order: { ...STUB_STATIONS.order, spec: vi.fn(STUB_STATIONS.order.spec), tests: vi.fn(STUB_STATIONS.order.tests), build: vi.fn(STUB_STATIONS.order.build) }
  }
  const service = new FactoryService({ db: () => store.db, enabled: () => store.state.settings.flows, stations, frozen: () => true })
  return { store, service, stations }
}

const position = (p: { station: string; status: string; tries: object; packetHash?: string; reason?: string }) => ({ station: p.station, status: p.status, tries: p.tries, packetHash: p.packetHash, reason: p.reason })
const order = (service: FactoryService, app: FactoryApp, seq: number): FactoryOrder => service.orders(app.id).find((o) => o.seq === seq) as FactoryOrder

/** Everything a person could see, with the ids, commits, hashes and times a seed makes afresh taken out. */
function snapshot(service: FactoryService): string {
  const text = JSON.stringify(
    service.apps().map((a) => ({
      app: { ...a, folder: path.basename(a.folder) },
      orders: service.orders(a.id),
      events: service.events(a.id).map((e) => [e.kind, e.data])
    }))
  )
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'ID')
    .replace(/[0-9a-f]{40,64}/g, 'HASH')
    .replace(/"(createdAt|updatedAt|at|resetsAt)":"[^"]+"/g, '"$1":"T"')
    .replace(/resets at \d\d:\d\d UTC/g, 'resets at TIME')
    .replace(/"(path|plan)":\{?"?path"?:?"[^"]*"/g, '"path":"P"')
}

describe('the demo factory part', () => {
  it('is in the full demo and has a scenario of its own, and writes no setting', async () => {
    expect(scenarioFromEnv({}, 'full')).toMatchObject({ parts: expect.arrayContaining(['factory']) })
    expect(scenarioFromEnv({ FOREMAN_SCENARIO: 'factory' })).toMatchObject({ name: 'factory', parts: ['factory'], screens: expect.arrayContaining(['factory-floor']) })
    // A screenshot run seeds with the fixture's own settings: the part must leave Flows off there, or the factory would
    // start (unfrozen, outside the demo) and sweep Docker.
    const { store, service } = await seeded(path.join(await tempDir('foreman-demo-factory-'), 'demo'), {})
    try {
      expect(store.state.settings.flows).toBe(false)
      expect(service.apps()).toHaveLength(7)
    } finally {
      store.close()
    }
  })

  it('shows Acme Reports and Tiny Habits in the states the screenshots need', async () => {
    const root = path.join(await tempDir('foreman-demo-factory-'), 'demo')
    const { store, service, stations } = await seeded(root)
    try {
      const apps = service.apps()
      expect(apps.map((a) => a.name).sort()).toEqual(['acme-reports', 'field-notes', 'foreman', 'ledger-desk', 'prompt-kit', 'shelf-api', 'tiny-habits'])
      const acme = apps.find((a) => a.name === 'acme-reports') as FactoryApp
      const tiny = apps.find((a) => a.name === 'tiny-habits') as FactoryApp
      expect(acme).toMatchObject({ target: 'web', turnLimit: 400, turnsUsed: 400, position: { station: 'setup', status: 'done' } })
      expect(acme.folder.startsWith(demoFactoryRoot({ repos: path.join(root, 'repos') }))).toBe(true)
      expect(acme.profile?.name).toBe('web')

      const states = service.orders(acme.id).map((o) => [o.seq, o.spec.title, o.position.station, o.position.status, o.turnsUsed])
      expect(states).toEqual([
        [1, 'Export a report as CSV', 'pull-request', 'done', 100],
        [2, 'Filter reports by date', 'approve', 'waiting', 5],
        [3, 'Rate-limit the login form', 'build', 'blocked', 185],
        [4, 'Bulk delete with undo', 'review', 'paused', 103],
        [5, 'Dark mode for the print view', 'spec', 'queued', 0]
      ])
      expect(order(service, acme, 2).position.packetHash).toBe(service.orderPacket(order(service, acme, 2).id).hash)
      expect(order(service, acme, 3).position).toMatchObject({ tries: { build: 3 }, reason: expect.stringContaining('3 tries') })
      expect(order(service, acme, 4).position.reason).toBe('The app’s limit of 400 model calls was reached (400 used).')
      expect(order(service, acme, 1).spec.scenarios.map((s) => `${s.id}:${s.kind}`)).toEqual(['S1:new', 'S2:new', 'S3:new', 'S4:new', 'S5:keep'])
      expect(order(service, acme, 1).approvedPacket).toBeTruthy()
      // The app's turns are its work orders' and Shape's (7).
      expect(service.orders(acme.id).reduce((sum, o) => sum + (o.turnsUsed ?? 0), 0) + 7).toBe(acme.turnsUsed)

      expect(tiny).toMatchObject({ target: 'web', turnLimit: 1500, position: { station: 'approve', status: 'waiting' } })
      expect(tiny.position.packetHash).toBe(service.appPacket(tiny.id).hash)
      expect(service.orders(tiny.id)).toHaveLength(4)
      // The owner chose their subscription: no app or work order holds a dollar amount spent, and the other apps stay on docker.
      for (const a of apps) {
        expect(a.spentCents, a.name).toBe(0)
        expect(a.turnLimit, a.name).toBeGreaterThan(0)
        for (const o of service.orders(a.id)) expect(o.spentCents, `${a.name} ${o.seq}`).toBe(0)
        expect(service.runnerOf(a.id), a.name).toBe(['tiny-habits', 'foreman', 'prompt-kit', 'field-notes'].includes(a.name) ? 'host' : 'docker')
      }
      expect(JSON.stringify(service.events(acme.id))).not.toMatch(/spentCents|\$\d/)

      // Ledger Desk: Electron, approved and set up with its checks recorded, work order 2 paused for the usage limit with a reset still to come.
      const ledger = apps.find((a) => a.name === 'ledger-desk') as FactoryApp
      expect(ledger).toMatchObject({ target: 'electron', turnLimit: 1500, position: { station: 'setup', status: 'done' } })
      expect(ledger.profile?.name).toBe('electron')
      expect(ledger.setup?.checks.map((c) => [c.name, c.outcome])).toEqual([['types', 'passed'], ['lint', 'passed'], ['unit', 'passed'], ['build', 'passed'], ['app starts', 'passed']])
      expect(service.orders(ledger.id).map((o) => [o.seq, o.position.station, o.position.status])).toEqual([[1, 'approve', 'waiting'], [2, 'build', 'paused']])
      const paused = order(service, ledger, 2)
      expect(paused.pausedFor?.usageLimit).toBe(true)
      expect(Date.parse(paused.pausedFor?.resetsAt ?? '')).toBeGreaterThan(Date.now())
      expect(paused.turnsUsed).toBe(47)
      // Shelf API: Shape's three questions are open, so the approval can't be given yet.
      const shelf = apps.find((a) => a.name === 'shelf-api') as FactoryApp
      expect(shelf).toMatchObject({ target: 'api', position: { station: 'approve', status: 'waiting' } })
      expect((shelf.shape?.questions ?? []).filter((q) => !shelf.answers?.[q.id])).toHaveLength(3)

      // The two adopted repositories that wait for the owner: a profile with guards open, and a Baseline with a red test.
      const at = (name: string) => apps.find((a) => a.name === name) as FactoryApp
      expect(at('prompt-kit').position).toMatchObject({ station: 'confirm', status: 'waiting' })
      expect(unprotectedGuards(parseRepoProfile(service.profileDraft(at('prompt-kit').id) as string).profile!, service.guardsOf(at('prompt-kit').id)!, service.guardsOf(at('prompt-kit').id)!.files)).toEqual(['src/renderer/src/ui/**', 'src/shared/phoneContract.ts'])
      expect(at('field-notes').position).toMatchObject({ station: 'baseline', status: 'blocked' })
      expect(service.baselineOf(at('field-notes').id).report?.red).toHaveLength(1)

      // Foreman, adopted: one order ready to publish, one waiting, one held because main moved, one queued.
      const own = apps.find((a) => a.name === 'foreman') as FactoryApp
      expect(own).toMatchObject({ source: { kind: 'repo', base: 'main', profile: { fingerprint: expect.any(String) } }, position: { station: 'approve', status: 'done' } })
      expect(service.orders(own.id).map((o) => [o.position.station, o.position.status])).toEqual([['pull-request', 'done'], ['approve', 'waiting'], ['pull-request', 'blocked'], ['spec', 'queued']])

      // The folders: shaped files for all, and a real local repository for Acme.
      for (const app of [acme, tiny, ledger, shelf]) {
        expect(readFileSync(path.join(app.folder, 'plan.md'), 'utf8')).toMatch(/^# /)
        for (const f of ['spec.md', 'features.md', 'target.md', 'changes.md']) expect(existsSync(path.join(app.folder, 'factory', f)), `${app.name} ${f}`).toBe(true)
      }
      expect((await git(appGitDir(store.dir, acme.id), ['log', '--format=%s'])).stdout.trim().split(/\r?\n/)).toEqual(['Bulk delete with undo', 'Export a report as CSV', 'Starter commit from the web profile'])
      expect((await git(appGitDir(store.dir, acme.id), ['remote'])).stdout.trim()).toBe('')
      expect(existsSync(path.join(acme.folder, '.git'))).toBe(false)
      expect(existsSync(path.join(tiny.folder, '.git'))).toBe(false)

      // Starting the service in the demo moves nothing and runs no station.
      await service.start()
      await service.recheck()
      for (const a of apps) await service.idle(a.id)
      expect(service.apps().map((a) => [a.name, a.updatedAt])).toEqual(apps.map((a) => [a.name, a.updatedAt]))
      // Even with work to do: approving Tiny Habits (as `foreman factory approve` does) leaves Setup unrun on a frozen line.
      await service.approve({ appId: tiny.id }, service.appPacket(tiny.id).hash.slice(0, 12))
      await service.idle(tiny.id)
      await service.recheck()
      await service.idle(tiny.id)
      expect(service.app(tiny.id)?.position.station).toBe('setup')
      for (const runner of [stations.app.shape, stations.app.setup, stations.order.spec, stations.order.tests, stations.order.build]) expect(runner).not.toHaveBeenCalled()
    } finally {
      store.close()
    }
  })

  it('folds every position back from the append-only events', async () => {
    const { store, service } = await seeded(path.join(await tempDir('foreman-demo-factory-'), 'demo'))
    try {
      for (const app of service.apps()) {
        const events = (orderId: string | null) => service.events(app.id, orderId).filter((e) => LINE_KINDS.has(e.kind)).map((e) => ({ kind: e.kind, ...e.data }) as unknown as LineEvent<string>)
        expect(position(foldLine(lineOf(app, 'app'), events(null) as LineEvent<'shape'>[])), app.name).toEqual(position(app.position))
        for (const o of service.orders(app.id)) {
          expect(position(foldLine(lineOf(app, 'order'), events(o.id) as LineEvent<(typeof ORDER_LINE.stations)[number]>[])), `${app.name}/${o.seq}`).toEqual(position(o.position))
        }
      }
    } finally {
      store.close()
    }
  })

  it('says what needs you, and plans work order 1’s publish with no blockers', async () => {
    const { store, service } = await seeded(path.join(await tempDir('foreman-demo-factory-'), 'demo'))
    try {
      // The app opted in to publishing to its own repository (`factory publishing on`), as the CLI reads it.
      const factoryPublishing = { record: () => ({ repo: 'acme/reports', account: 'acme-dev' }) } as unknown as FactoryPublishing
      const host = stubHost({ state: () => ({ repos: [], workspaces: [], sessions: [], settings: { ...defaultSettings(), flows: true } }), factory: service, factoryPublishing, factoryGitDir: (id: string) => appGitDir(store.dir, id) })
      const status =(await FACTORY_METHODS['factory-status'].handle(host, {}, ctx)) as FactoryStatusResult
      const rows = status.apps ?? []
const row = (name: string) => rows.find((a) => a.name === name)!
      expect(['tiny-habits', 'acme-reports'].map((name) => [row(name).name, row(name).phase, row(name).turnsUsed, row(name).turnLimit])).toEqual([['tiny-habits', 'approve', 0, 1500], ['acme-reports', 'building', 400, 400]])
      expect(row('tiny-habits').needsYou).toMatch(/waiting at approve for you/)
      expect(row('acme-reports').needsYou).toMatch(/Work order 2 is waiting at approve for you/)
      const published = (await FACTORY_METHODS['factory-publish'].handle(host, { order: 'acme-reports/1', dryRun: true }, ctx)) as FactoryPublishResult
      expect(published.blockers).toEqual([])
      expect(published.plan?.pr.body).toContain('10,000')
      expect(published.plan?.branch).toContain('acme-reports')
      expect(published.hash).toMatch(/^[0-9a-f]{64}$/)
    } finally {
      store.close()
    }
  })

  it('asks Docker nothing in the demo: the doctor answers with a recording, and no proxy starts or sweeps', async () => {
    const cli: DockerCli = { run: vi.fn(async () => { throw new Error('docker was run') }) } as unknown as DockerCli
    const sandbox = new FactorySandbox(cli, { demo: () => true })
    expect(await sandbox.ready()).toMatch(/not run yet/)
    const items = await sandbox.doctor()
    expect(items.length).toBeGreaterThan(20)
    expect(items.every((i) => i.status === 'ok' && i.detail.includes('demo recording'))).toBe(true)
    expect(items[0].detail).toContain('daemon “demo”')
    expect(sandbox.pass()?.daemonId).toBe('demo')
    expect(await sandbox.ready()).toBeNull()

    const egress = new FactoryEgress({ cli, image: () => 'demo', bundle: () => null, modelKey: () => null, budget: () => ({ micros: 0, month: 0 }), record: () => undefined, demo: () => true })
    await egress.sweep()
    await expect(egress.start({ appId: 'a', orderId: null, station: 'build' } as never)).rejects.toThrow(/never starts/)
    expect(cli.run).not.toHaveBeenCalled()

    // `foreman factory doctor`, as the CLI runs it.
    const { store, service } = await seeded(path.join(await tempDir('foreman-demo-factory-'), 'demo'))
    try {
      const host = stubHost({ state: () => ({ repos: [], workspaces: [], sessions: [], settings: { ...defaultSettings(), flows: true } }), factory: service, factorySandbox: sandbox })
      const result = (await FACTORY_METHODS['factory-doctor'].handle(host, {}, ctx)) as FactoryDoctorResult
      expect(result.text).toContain('recording made for the demo')
      expect(result.items.every((i) => i.status === 'ok')).toBe(true)
      expect(cli.run).not.toHaveBeenCalled()
    } finally {
      store.close()
    }
  })

  it('seeds the same again after a reset', async () => {
    const root = path.join(await tempDir('foreman-demo-factory-'), 'demo')
    const one = await seeded(root)
    const before = snapshot(one.service)
    one.store.close()
    const two = await seeded(root)
    try {
      expect(before).toContain('acme-reports')
      expect(snapshot(two.service)).toBe(before)
    } finally {
      two.store.close()
    }
  })
})
