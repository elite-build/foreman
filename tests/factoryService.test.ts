// The software factory's service (src/main/factory.ts) on a real database: create's rules, the lines driven by stub
// stations, approvals by packet hash, stop, spend, tries, crash recovery and the append-only record.
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ForemanDb, SCHEMA_VERSION } from '../src/main/db'
import { BOX_STATIONS, FactoryService, MODEL_STATIONS, STUB_STATIONS, holdAsk, sha256Hex, type FactoryHost, type StationContext, type StationResult, type StationRunners } from '../src/main/factory'
import {
  APP_LINE,
  ORDER_LINE,
  appPhase,
  currentOrder,
  LINE_KINDS,
  foldLine,
  needsYou,
  type AppStation,
  type FactoryApp,
  type FactoryEvent,
  type LinePosition,
  type LineEvent,
  type OrderSpec
} from '../src/shared/factory'
import type { LedgerLine } from '../src/main/factoryProxy/proxy'
import { tempDir, waitFor } from './helpers'

const opened: ForemanDb[] = []
afterEach(() => {
  for (const db of opened.splice(0)) {
    try {
      db.close()
    } catch {
      // closed by the test (a simulated kill)
    }
  }
  vi.restoreAllMocks()
})

const PLAN = '# Acme\n\nA tiny app that says hello.\n'

const spec = (title: string): OrderSpec => ({ title, scenarios: [{ id: 'S1', kind: 'new', text: `${title}: it works.` }] })

function stations(over: { app?: Partial<StationRunners['app']>; order?: Partial<StationRunners['order']> } = {}): StationRunners {
  return { app: { ...STUB_STATIONS.app, ...over.app }, order: { ...STUB_STATIONS.order, ...over.order } }
}
// Shape giving several orders.
const shapeOf = (...titles: string[]): Partial<StationRunners['app']> => ({
  shape: async () => ({ outcome: 'pass', target: 'web', orders: titles.map(spec) })
})
const hangs = () => new Promise<never>(() => undefined)

// `sandboxReady` here gates the work orders only (the older tests' question): it answers "ready" until the app line is done.
// `host` is the raw FactoryHost, for the gates on the app line too.
async function rig(over: { file?: string; base?: string; stations?: StationRunners; enabled?: () => boolean; sandboxReady?: () => Promise<string | null>; sweep?: () => Promise<void>; now?: () => number; host?: Partial<FactoryHost> } = {}) {
  const base = over.base ?? (await tempDir('foreman-factory-'))
  const file = over.file ?? path.join(base, 'foreman.db')
  const db = new ForemanDb(file)
  opened.push(db)
  const appDone = () => db.factoryApps().some((a) => a.position.status === 'done')
  const ordersOnly = over.sandboxReady
  const svc = new FactoryService({
    db: () => db,
    enabled: over.enabled ?? (() => true),
    ...(over.stations ? { stations: over.stations } : {}),
    ...(ordersOnly ? { sandboxReady: async () => (appDone() ? ordersOnly() : null) } : {}),
    ...(over.sweep ? { sweep: over.sweep } : {}),
    ...(over.now ? { now: over.now } : {}),
    ...over.host
  })
  const plan = path.join(base, 'plan.md')
  try {
    await stat(plan)
  } catch {
    await writeFile(plan, PLAN)
  }
  return { base, file, db, svc, plan }
}
type Rig = Awaited<ReturnType<typeof rig>>

const start = (r: Rig, over: { name?: string; limitCents?: number; target?: string } = {}) =>
  r.svc.create({ folder: path.join(r.base, over.name ?? 'acme'), plan: r.plan, ...(over.limitCents ? { limitCents: over.limitCents } : {}), ...(over.target ? { target: over.target } : {}) })

const orderPos = (r: Rig, appId: string, seq: number) => r.svc.orders(appId).find((o) => o.seq === seq)?.position
const atApprove = (position: { status: string; station: string } | undefined) => expect(position).toMatchObject({ status: 'waiting', station: 'approve' })

async function approveApp(r: Rig, appId: string) {
  await waitFor(() => atApprove(r.svc.app(appId)?.position))
  await r.svc.approve({ appId }, r.svc.appPacket(appId).hash)
}
async function approveOrder(r: Rig, appId: string, seq: number) {
  await waitFor(() => atApprove(orderPos(r, appId, seq)))
  const order = r.svc.orders(appId).find((o) => o.seq === seq)!
  await r.svc.approve({ appId, orderId: order.id }, r.svc.orderPacket(order.id).hash.slice(0, 12))
}
const kinds = (events: FactoryEvent[]) => events.map((e) => e.kind)
const lineEvents = (events: FactoryEvent[]): LineEvent<string>[] =>
  events.filter((e) => LINE_KINDS.has(e.kind)).map((e) => ({ kind: e.kind, ...e.data }) as LineEvent<string>)
const eventCount = (r: Rig, appId: string) => r.svc.events(appId).length

describe('FactoryService.create', () => {
  it('starts from a missing folder whose parent exists, creating it', async () => {
    const r = await rig()
    const app = await start(r)
    expect((await stat(app.folder)).isDirectory()).toBe(true)
    expect(app.name).toBe('acme')
    expect(app.position.station).toBe('shape')
  })

  it('starts from an empty folder, one holding only the plan, and one holding only .DS_Store', async () => {
    const r = await rig()
    await mkdir(path.join(r.base, 'empty'))
    expect((await start(r, { name: 'empty' })).folder).toBe(path.join(r.base, 'empty'))
    const withPlan = path.join(r.base, 'withplan')
    await mkdir(withPlan)
    await writeFile(path.join(withPlan, 'plan.md'), PLAN)
    await expect(r.svc.create({ folder: withPlan, plan: path.join(withPlan, 'plan.md') })).resolves.toMatchObject({ name: 'withplan' })
    const junk = path.join(r.base, 'junk')
    await mkdir(junk)
    await writeFile(path.join(junk, '.DS_Store'), 'x')
    await expect(start(r, { name: 'junk' })).resolves.toMatchObject({ name: 'junk' })
  })

  it.runIf(process.platform === 'win32')('compares the plan inside the folder without case on Windows', async () => {
    const r = await rig()
    const folder = path.join(r.base, 'cased')
    await mkdir(folder)
    await writeFile(path.join(folder, 'Plan.md'), PLAN)
    await expect(r.svc.create({ folder, plan: path.join(folder, 'plan.md').toUpperCase().replace(r.base.toUpperCase(), r.base) })).resolves.toBeTruthy()
  })

  it('refuses a folder that holds anything else, names it, and writes nothing', async () => {
    const r = await rig()
    const folder = path.join(r.base, 'busy')
    await mkdir(folder)
    for (const name of ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt']) await writeFile(path.join(folder, name), 'x')
    const error = await r.svc.create({ folder, plan: r.plan }).catch((e: unknown) => e as Error & { code: string })
    expect(error).toMatchObject({ code: 'refused', message: expect.stringContaining('a.txt, b.txt, c.txt (and 2 more)') })
    expect((error as Error).message).toContain('Nothing was written')
    expect((await readdir(folder)).sort()).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt'])
    expect(r.db.factoryApps()).toEqual([])
  })

  it('refuses what it can’t use, with the right kind of error', async () => {
    const r = await rig()
    const folder = (n: string) => path.join(r.base, n)
    const big = path.join(r.base, 'big.md')
    await writeFile(big, Buffer.alloc(1024 * 1024 + 1, 97))
    const empty = path.join(r.base, 'empty.md')
    await writeFile(empty, '')
    const binary = path.join(r.base, 'binary.md')
    await writeFile(binary, Buffer.from([104, 105, 0, 106]))
    const aFile = path.join(r.base, 'afile')
    await writeFile(aFile, 'x')
    const cases: [string, Parameters<FactoryService['create']>[0], 'invalid' | 'refused', string][] = [
      ['missing parent', { folder: path.join(r.base, 'no', 'such', 'acme'), plan: r.plan }, 'invalid', 'parent'],
      ['a file as the folder', { folder: aFile, plan: r.plan }, 'invalid', 'not a folder'],
      ['missing plan', { folder: folder('x1'), plan: path.join(r.base, 'nope.md') }, 'invalid', 'No plan at'],
      ['plan is a folder', { folder: folder('x1'), plan: r.base }, 'invalid', 'not a file'],
      ['empty plan', { folder: folder('x2'), plan: empty }, 'invalid', 'The plan is empty.'],
      ['big plan', { folder: folder('x3'), plan: big }, 'invalid', '1 MiB'],
      ['binary plan', { folder: folder('x4'), plan: binary }, 'invalid', 'isn’t text'],
      ['relative folder', { folder: 'acme', plan: r.plan }, 'invalid', 'absolute'],
      ['relative plan', { folder: folder('x5'), plan: 'plan.md' }, 'invalid', 'absolute'],
      ['comma', { folder: folder('a,b'), plan: r.plan }, 'invalid', 'comma'],
      ['target', { folder: folder('x6'), plan: r.plan, target: 'ios' }, 'invalid', 'web, electron, api, auto'],
      ['line', { folder: folder('x7'), plan: r.plan, line: 'fast' }, 'invalid', 'default'],
      ['limit 0', { folder: folder('x8'), plan: r.plan, limitCents: 0 }, 'invalid', 'limit'],
      ['limit over the max', { folder: folder('x9'), plan: r.plan, limitCents: 1_000_001 }, 'invalid', 'limit']
    ]
    for (const [name, input, code, text] of cases) {
      await expect(r.svc.create(input), name).rejects.toMatchObject({ code, message: expect.stringContaining(text) })
    }
    expect(r.db.factoryApps()).toEqual([])
  })

  it('refuses the same folder twice, naming the app', async () => {
    const r = await rig()
    const app = await start(r)
    await expect(start(r)).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining(`already the factory app acme (${app.id.slice(0, 8)})`) })
    expect(r.db.factoryApps()).toHaveLength(1)
  })

  it('answers when the switch is off', async () => {
    const r = await rig({ enabled: () => false })
    await expect(start(r)).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('The factory is off') })
  })

  it('tells listeners an app changed, after it has committed', async () => {
    const r = await rig()
    const heard: string[] = []
    r.svc.onChange((id) => heard.push(id))
    const app = await start(r)
    await r.svc.idle(app.id)
    expect(heard).toContain(app.id)
  })
})

describe('FactoryService lines', () => {
  it('runs the stubs to done, leaves the plan and the folder alone, and keeps a copy of the plan', async () => {
    const r = await rig()
    const before = await stat(r.plan)
    const bytes = await readFile(r.plan)
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(appPhase(r.svc.app(app.id)!.position, r.svc.orders(app.id))).toBe('done'))
    const after = await stat(r.plan)
    expect(await readFile(r.plan)).toEqual(bytes)
    expect(after.mtimeMs).toBe(before.mtimeMs)
    expect(r.svc.app(app.id)!.plan).toMatchObject({ sha256: sha256Hex(bytes), bytes: bytes.length })
    expect(r.db.factoryPlanText(app.id)).toBe(PLAN)
    expect(await readdir(app.folder)).toEqual([])
  })

  it('waits at the app’s approve with a hash of what it shows, then goes through both lines in order', async () => {
    const r = await rig()
    const app = await start(r)
    await waitFor(() => atApprove(r.svc.app(app.id)?.position))
    const waiting = r.svc.app(app.id)!
    const packet = r.svc.appPacket(app.id)
    expect(waiting.position.packetHash).toBe(packet.hash)
    expect(packet.packet).toMatchObject({ target: 'web', orders: [{ seq: 1, title: 'First work order (stub)' }] })
    expect(waiting.target).toBe('web')
    expect(waiting.profile).toMatchObject({ name: 'web', version: 2 })
    expect(needsYou(waiting.name, waiting.position)).toContain('foreman factory approve acme --packet <hash>')

    await r.svc.approve({ appId: app.id }, packet.hash.slice(0, 12))
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('done'))
    await r.svc.idle(app.id)

    const appEvents = r.svc.events(app.id, null)
    expect(kinds(appEvents)).toEqual(['app-created', 'start', 'station-start', 'orders-created', 'pass', 'approve', 'station-start', 'pass'])
    expect(appEvents.filter((e) => e.kind === 'orders-created')).toHaveLength(1)
    expect(foldLine(APP_LINE, lineEvents(appEvents) as never)).toEqual(r.svc.app(app.id)!.position)
    const order = r.svc.orders(app.id)[0]
    const orderEvents = r.svc.events(app.id, order.id)
    expect(kinds(orderEvents)).toEqual(['start', 'station-start', 'pass', 'approve', 'station-start', 'pass', 'station-start', 'pass', 'station-start', 'pass', 'station-start', 'pass', 'station-start', 'pass'])
    expect(foldLine(ORDER_LINE, lineEvents(orderEvents) as never)).toEqual(order.position)
    expect(order.approvedPacket).toBe(r.svc.orderPacket(order.id).hash)
    expect(orderEvents.at(-1)?.data.note).toContain('Not published')
    expect(orderEvents.find((e) => e.kind === 'approve')?.data.via).toBe('cli')
  })

  it('takes a second work order after the first, and `auto` becomes web', async () => {
    const r = await rig({ stations: stations({ app: shapeOf('One', 'Two') }) })
    const app = await start(r, { target: 'auto' })
    await approveApp(r, app.id)
    expect(r.svc.app(app.id)).toMatchObject({ target: 'web', profile: { name: 'web' } })
    expect(r.svc.orders(app.id).map((o) => o.position.status)).toEqual(expect.arrayContaining(['queued']))
    await approveOrder(r, app.id, 1)
    await approveOrder(r, app.id, 2)
    await waitFor(() => expect(appPhase(r.svc.app(app.id)!.position, r.svc.orders(app.id))).toBe('done'))
  })

  it('refuses transitions that aren’t allowed, and records nothing', async () => {
    const r = await rig()
    const app = await start(r)
    await waitFor(() => atApprove(r.svc.app(app.id)?.position))
    const hash = r.svc.appPacket(app.id).hash
    const count = eventCount(r, app.id)
    const position = r.svc.app(app.id)!.position
    // The order isn't waiting for anything yet.
    const order = r.svc.orders(app.id)[0]
    await expect(r.svc.approve({ appId: app.id, orderId: order.id }, hash)).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('Nothing of acme/1 waits for approval') })
    await expect(r.svc.approve({ appId: app.id }, 'f'.repeat(12))).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('has changed') })
    await expect(r.svc.approve({ appId: app.id }, hash.slice(0, 11))).rejects.toMatchObject({ code: 'invalid' })
    await expect(r.svc.approve({ appId: app.id }, hash.slice(0, 12).toUpperCase())).rejects.toMatchObject({ code: 'invalid' })
    expect(eventCount(r, app.id)).toBe(count)
    expect(r.svc.app(app.id)!.position).toEqual(position)

    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(appPhase(r.svc.app(app.id)!.position, r.svc.orders(app.id))).toBe('done'))
    await r.svc.idle(app.id)
    const done = eventCount(r, app.id)
    await expect(r.svc.approve({ appId: app.id }, hash)).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('Nothing of acme waits for approval') })
    await expect(r.svc.stop({ appId: app.id })).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('has ended: it is done') })
    await expect(r.svc.stop({ appId: app.id, orderId: order.id })).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('acme/1 has ended') })
    expect(eventCount(r, app.id)).toBe(done)
  })

  it('refuses an approval when the packet changed under it, and changes nothing', async () => {
    const r = await rig()
    const app = await start(r)
    await approveApp(r, app.id)
    await waitFor(() => atApprove(orderPos(r, app.id, 1)))
    const order = r.svc.orders(app.id)[0]
    const old = r.svc.orderPacket(order.id).hash
    r.db.putFactoryOrder({ ...order, spec: { ...order.spec, title: 'Something else' } })
    const count = eventCount(r, app.id)
    await expect(r.svc.approve({ appId: app.id, orderId: order.id }, old)).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('What you approved has changed') })
    expect(eventCount(r, app.id)).toBe(count)
    expect(r.svc.orders(app.id)[0].position).toEqual(order.position)
  })

  it('says a station of the app is running while it runs, and not before or after', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    let running = false
    const r = await rig({ stations: stations({ app: { shape: async () => ((running = true), await gate, { outcome: 'pass', target: 'web', orders: [spec('One')] }) } }) })
    const app = await start(r)
    expect(r.svc.stationRunning(app.id)).toBe(false)
    await r.svc.start()
    await waitFor(() => expect(running).toBe(true))
    expect(r.svc.stationRunning(app.id)).toBe(true)
    expect(r.svc.stationRunning('another-app')).toBe(false)
    release()
    await waitFor(() => expect(r.svc.stationRunning(app.id)).toBe(false))
  })

  it('moves an old app’s git directory before any line runs, once, and goes on when it fails', async () => {
    const order: string[] = []
    const base = await tempDir('foreman-factory-')
    // The app's first run stops at Shape (a kill), as an older Foreman left it.
    const r = await rig({ base, stations: stations({ app: { shape: hangs } }) })
    const app = await start(r)
    await waitFor(() => expect(r.db.factoryEvents(app.id, { orderId: null }).some((e) => e.kind === 'station-start')).toBe(true))
    r.svc.close()
    const migrated: string[][] = []
    const r2 = await rig({
      base,
      file: r.file,
      stations: stations({ app: { shape: async () => (order.push('shape'), { outcome: 'pass', target: 'web', orders: [spec('One')] }) } }),
      host: { migrate: async (apps) => (migrated.push(apps.map((a) => a.id)), order.push('migrate'), Promise.reject(new Error('could not move'))) }
    })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await r2.svc.start()
    await r2.svc.idle(app.id)
    expect(migrated).toEqual([[app.id]])
    expect(order.slice(0, 2)).toEqual(['migrate', 'shape'])
  })

  it('blocks an order after three failed tries and does not start the next', async () => {
    let verifies = 0
    let builds = 0
    const r = await rig({
      stations: stations({
        app: shapeOf('One', 'Two'),
        order: {
          build: async () => (builds++, { outcome: 'pass' }),
          verify: async () => (verifies++, { outcome: 'fail', reason: 'The types do not check.' })
        }
      })
    })
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('blocked'))
    await r.svc.idle(app.id)
    const [one, two] = r.svc.orders(app.id)
    expect(one.position.tries.build).toBe(3)
    expect(builds).toBe(3)
    expect(verifies).toBe(3)
    expect(two.position).toMatchObject({ status: 'queued', station: 'spec' })
    expect(needsYou('acme', r.svc.app(app.id)!.position, currentOrder(r.svc.orders(app.id)))).toContain('Work order 1 is blocked at verify.')
  })

  it('pauses an order before the next station once the app’s limit is reached', async () => {
    const r = await rig({
      stations: stations({
        order: {
          tests: async () => ({ outcome: 'pass', spentCents: 100 }),
          build: async () => ({ outcome: 'pass', spentCents: 100 })
        }
      })
    })
    const app = await start(r, { limitCents: 150 })
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('paused'))
    await r.svc.idle(app.id)
    const order = r.svc.orders(app.id)[0]
    expect(order.spentCents).toBe(200)
    expect(r.svc.app(app.id)!.spentCents).toBe(200)
    const events = r.svc.events(app.id, order.id)
    expect(events.at(-1)?.kind).toBe('limit')
    expect(events.filter((e) => e.kind === 'station-start').map((e) => e.data.station)).toEqual(['spec', 'tests', 'build'])
    expect(needsYou('acme', r.svc.app(app.id)!.position, order)).toContain('Work order 1 is paused.')
  })

  it('stops a running station and drops its late result', async () => {
    let started = false
    const r = await rig({
      stations: stations({
        order: {
          build: ({ signal }) =>
            new Promise((resolve) => {
              started = true
              signal.addEventListener('abort', () => resolve({ outcome: 'pass' }))
            })
        }
      })
    })
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(started).toBe(true))
    await waitFor(() => expect(kinds(r.svc.events(app.id, r.svc.orders(app.id)[0].id)).at(-1)).toBe('station-start'))
    await r.svc.stop({ appId: app.id })
    await r.svc.idle(app.id)
    const order = r.svc.orders(app.id)[0]
    const events = r.svc.events(app.id, order.id)
    expect(events.at(-1)?.kind).toBe('stop')
    expect(events.filter((e) => e.kind === 'pass' && e.data.station === 'build')).toEqual([])
    expect(order.position.status).toBe('stopped')
    expect(appPhase(r.svc.app(app.id)!.position, r.svc.orders(app.id))).toBe('stopped')
  })

  it('stops every order that hasn’t ended when the app is stopped, but only one when one is', async () => {
    const r = await rig({ stations: stations({ app: shapeOf('One', 'Two') }) })
    const app = await start(r)
    await approveApp(r, app.id)
    await waitFor(() => atApprove(orderPos(r, app.id, 1)))
    await r.svc.stop({ appId: app.id, orderId: r.svc.orders(app.id)[0].id })
    await r.svc.idle(app.id)
    expect(r.svc.orders(app.id).map((o) => o.position.status)).toEqual(['stopped', 'queued'])
    expect(needsYou('acme', r.svc.app(app.id)!.position, currentOrder(r.svc.orders(app.id)))).toContain('Work order 1 was stopped.')
    await r.svc.stop({ appId: app.id })
    expect(r.svc.orders(app.id).map((o) => o.position.status)).toEqual(['stopped', 'stopped'])
    expect(appPhase(r.svc.app(app.id)!.position, r.svc.orders(app.id))).toBe('stopped')
  })

  it('stops an app that is still being shaped', async () => {
    const r = await rig({ stations: stations({ app: { shape: ({ signal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ outcome: 'pass', orders: [spec('x')] }))) } }) })
    const app = await start(r)
    await waitFor(() => expect(kinds(r.svc.events(app.id, null)).at(-1)).toBe('station-start'))
    await r.svc.stop({ appId: app.id })
    await r.svc.idle(app.id)
    expect(r.svc.app(app.id)!.position.status).toBe('stopped')
    expect(r.svc.orders(app.id)).toEqual([])
    expect(kinds(r.svc.events(app.id, null)).at(-1)).toBe('stop')
  })

  it('gives a failing station’s throw as a failure, with its reason', async () => {
    const r = await rig({ stations: stations({ order: { tests: async () => Promise.reject(new Error('no disk')) } }) })
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('blocked'))
    expect(orderPos(r, app.id, 1)?.reason).toBe('The station failed: no disk')
  })
})

describe('FactoryService recovery', () => {
  const passes = (events: FactoryEvent[], station: string) => events.filter((e) => e.kind === 'pass' && e.data.station === station).length

  it('starts a station again after a kill without counting a try, and runs on to the next approve', async () => {
    const first = await rig({ stations: stations({ app: shapeOf('One', 'Two'), order: { build: hangs } }) })
    const app = await start(first)
    await approveApp(first, app.id)
    await approveOrder(first, app.id, 1)
    const orderId = first.svc.orders(app.id)[0].id
    await waitFor(() => expect(first.svc.events(app.id, orderId).some((e) => e.kind === 'station-start' && e.data.station === 'build')).toBe(true))
    // The kill: the database closes with the station running.
    first.db.close()

    const second = await rig({ file: first.file, base: first.base })
    await second.svc.start()
    await approveOrder(second, app.id, 2)
    await waitFor(() => expect(orderPos(second, app.id, 2)?.status).toBe('running'))
    await waitFor(() => expect(orderPos(second, app.id, 1)?.status).toBe('done'))
    const events = second.svc.events(app.id, orderId)
    expect(events.filter((e) => e.data.station === 'build').map((e) => e.kind)).toEqual(['station-start', 'recovered', 'station-start', 'pass'])
    for (const station of ['spec', 'tests', 'build', 'verify', 'review', 'pull-request']) expect(passes(events, station), station).toBe(1)
    expect(second.svc.orders(app.id)[0].position.tries).toEqual({})
    expect(foldLine(ORDER_LINE, lineEvents(events) as never)).toEqual(second.svc.orders(app.id)[0].position)
  })

  it('creates the orders once when Shape was cut off', async () => {
    const first = await rig({ stations: stations({ app: { shape: hangs } }) })
    const app = await start(first)
    await waitFor(() => expect(first.svc.events(app.id, null).some((e) => e.kind === 'station-start')).toBe(true))
    first.db.close()

    const second = await rig({ file: first.file, base: first.base })
    await second.svc.start()
    await waitFor(() => atApprove(second.svc.app(app.id)?.position))
    expect(second.svc.orders(app.id)).toHaveLength(1)
    const appEvents = second.svc.events(app.id, null)
    expect(appEvents.filter((e) => e.kind === 'orders-created')).toHaveLength(1)
    expect(appEvents.filter((e) => e.kind === 'recovered')).toHaveLength(1)
    expect(second.svc.app(app.id)!.position.packetHash).toBe(second.svc.appPacket(app.id).hash)
  })

  it('goes on from where it was when the switch comes back on', async () => {
    let on = true
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    const r = await rig({ enabled: () => on, stations: stations({ order: { tests: async () => (await gate, { outcome: 'pass' }) } }) })
    await r.svc.start()
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    const orderId = r.svc.orders(app.id)[0].id
    await waitFor(() => expect(r.svc.events(app.id, orderId).some((e) => e.kind === 'station-start' && e.data.station === 'tests')).toBe(true))
    // Off while Tests runs: its pass is kept, and the line halts before Build.
    on = false
    release()
    await r.svc.idle(app.id)
    expect(orderPos(r, app.id, 1)).toMatchObject({ station: 'build', status: 'running' })
    on = true
    await r.svc.start()
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('done'))
    expect(r.svc.events(app.id, orderId).filter((e) => e.kind === 'recovered')).toEqual([])
  })

  it('does nothing while the switch is off', async () => {
    const first = await rig({ stations: stations({ app: { shape: hangs } }) })
    const app = await start(first)
    await waitFor(() => expect(first.svc.events(app.id, null).some((e) => e.kind === 'station-start')).toBe(true))
    first.db.close()

    const second = await rig({ file: first.file, base: first.base, enabled: () => false })
    const before = second.svc.events(app.id).length
    await second.svc.start()
    await second.svc.idle(app.id)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(second.svc.events(app.id)).toHaveLength(before)
  })
})

describe('the factory’s tables', () => {
  it('writes a position and its event together or not at all', async () => {
    const r = await rig()
    const app = await start(r)
    await approveApp(r, app.id)
    await waitFor(() => atApprove(orderPos(r, app.id, 1)))
    const order = r.svc.orders(app.id)[0]
    const hash = r.svc.orderPacket(order.id).hash
    const count = eventCount(r, app.id)
    const heard: string[] = []
    r.svc.onChange((id) => heard.push(id))
    vi.spyOn(r.db, 'putFactoryOrder').mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    await expect(r.svc.approve({ appId: app.id, orderId: order.id }, hash)).rejects.toThrow('disk full')
    expect(eventCount(r, app.id)).toBe(count)
    expect(r.svc.orders(app.id)[0].position).toEqual(order.position)
    expect(heard).toEqual([])
    await r.svc.approve({ appId: app.id, orderId: order.id }, hash)
    expect(eventCount(r, app.id)).toBeGreaterThan(count)
  })

  it('never lets an event be changed or removed', async () => {
    const r = await rig()
    const app = await start(r)
    await r.svc.idle(app.id)
    expect(() => r.db.db.exec('UPDATE factory_events SET kind = \'x\'')).toThrow(/append-only/)
    expect(() => r.db.db.exec('DELETE FROM factory_events')).toThrow(/append-only/)
  })

  it('has its tables and triggers on a new database, and gets them on one from before', async () => {
    const r = await rig()
    const names = (db: ForemanDb, type: string) => (db.db.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name LIKE \'factory_%\' ORDER BY name').all(type) as { name: string }[]).map((n) => n.name)
    expect(names(r.db, 'table')).toEqual(['factory_apps', 'factory_blobs', 'factory_events', 'factory_orders', 'factory_settings'])
    expect(names(r.db, 'trigger')).toEqual(['factory_events_no_delete', 'factory_events_no_update'])
    r.db.db.exec('DROP TRIGGER factory_events_no_update; DROP TRIGGER factory_events_no_delete; DROP TABLE factory_events; DROP TABLE factory_orders; DROP TABLE factory_apps; DROP TABLE factory_settings; DROP TABLE factory_blobs;')
    r.db.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 2}`)
    r.db.close()
    const upgraded = new ForemanDb(r.file)
    opened.push(upgraded)
    expect(names(upgraded, 'table')).toEqual(['factory_apps', 'factory_blobs', 'factory_events', 'factory_orders', 'factory_settings'])
    expect(names(upgraded, 'trigger')).toHaveLength(2)
    expect((upgraded.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION)
  })
})

describe('the sandbox gate', () => {
  // The app line (stubs) runs on; the first work order is queued and must not start.
  async function toQueuedOrder(r: Rig) {
    const app = await start(r)
    await approveApp(r, app.id)
    await waitFor(() => expect(r.svc.sandboxHold()).not.toBeNull())
    await r.svc.idle(app.id)
    return app
  }

  it('leaves a work order queued, with the reason, until the doctor has passed', async () => {
    let hold: string | null = 'the doctor has not run yet on this Docker daemon'
    const r = await rig({ sandboxReady: async () => hold })
    const app = await toQueuedOrder(r)
    expect(app.id).toBeTruthy()
    expect(orderPos(r, app.id, 1)).toMatchObject({ status: 'queued', station: 'spec' })
    expect(r.svc.sandboxHold()).toBe('the doctor has not run yet on this Docker daemon')
    // Nothing was written for the order: no start event, and the app line is done.
    const order = r.svc.orders(app.id)[0]
    expect(r.svc.events(app.id, order.id)).toEqual([])
    expect(r.svc.app(app.id)?.position.status).toBe('done')

    hold = null
    r.svc.recheck()
    await waitFor(() => atApprove(orderPos(r, app.id, 1)))
    expect(kinds(r.svc.events(app.id, order.id))[0]).toBe('start')
    expect(r.svc.sandboxHold()).toBeNull()
  })

  it('stays refused, with the new reasons, when the doctor looked again and failed', async () => {
    let hold: string | null = 'the doctor has not run yet on this Docker daemon'
    const r = await rig({ sandboxReady: async () => hold })
    const app = await toQueuedOrder(r)
    hold = 'the last doctor run found: no-internet: reached tcp:1.1.1.1:443'
    r.svc.recheck()
    await waitFor(() => expect(r.svc.sandboxHold()).toContain('no-internet'))
    await r.svc.idle(app.id)
    expect(orderPos(r, app.id, 1)?.status).toBe('queued')
    expect(r.svc.events(app.id, r.svc.orders(app.id)[0].id)).toEqual([])
  })

  it('treats a doctor that throws as not ready', async () => {
    const r = await rig({
      sandboxReady: async () => {
        throw new Error('docker vanished')
      }
    })
    const app = await toQueuedOrder(r)
    expect(r.svc.sandboxHold()).toContain('docker vanished')
    expect(orderPos(r, app.id, 1)?.status).toBe('queued')
  })

  it('holds the app line too, at its station-start, until the doctor has passed', async () => {
    let hold: string | null = 'not ready'
    const r = await rig({ host: { sandboxReady: async () => hold } })
    const app = await start(r)
    await waitFor(() => expect(r.svc.holdOfApp(app.id)).toEqual({ gate: 'sandbox', reason: 'not ready' }))
    await r.svc.idle(app.id)
    expect(kinds(r.svc.events(app.id, null))).toEqual(['app-created', 'start'])
    expect(r.svc.app(app.id)?.position).toMatchObject({ station: 'shape', status: 'running' })
    hold = null
    r.svc.recheck()
    await waitFor(() => atApprove(r.svc.app(app.id)?.position))
    expect(r.svc.holdOfApp(app.id)).toBeUndefined()
  })

  it('goes through lineStep: the order moves only by recorded events, never a direct write', async () => {
    let hold: string | null = 'x'
    const r = await rig({ sandboxReady: async () => hold })
    const app = await toQueuedOrder(r)
    hold = null
    r.svc.recheck()
    await waitFor(() => atApprove(orderPos(r, app.id, 1)))
    const order = r.svc.orders(app.id)[0]
    expect(foldLine(ORDER_LINE, lineEvents(r.svc.events(app.id, order.id)) as never)).toEqual(order.position)
  })

  it('starts orders as before when no gate is given', async () => {
    const r = await rig()
    const app = await start(r)
    await approveApp(r, app.id)
    await waitFor(() => atApprove(orderPos(r, app.id, 1)))
    expect(r.svc.sandboxHold()).toBeNull()
  })
})

// ---- F4: what the egress proxy metered, and the gate at every station ----

const RUN = 'r-0123456789ab'
const usage = { input: 10, output: 5, write5m: 0, write1h: 0, read: 0 }
const commitLine = (n: number, micros: number, run = RUN): LedgerLine => ({ t: 'commit', run, n, model: 'claude-sonnet-5-5', micros, usage, status: 200, complete: true })
const spendEvents = (r: Rig, appId: string) => r.svc.events(appId).filter((e) => e.kind === 'spend')

describe('spend from the proxy’s meter', () => {
  // An app with its first work order waiting at Approve, then approved and building (build hangs until it is aborted).
  async function building(over: { limitCents?: number; now?: () => number } = {}) {
    const aborted = { value: false }
    const r = await rig({
      ...(over.now ? { now: over.now } : {}),
      stations: stations({
        app: shapeOf('One'),
        order: {
          build: ({ signal }) =>
            new Promise<never>((_, reject) => {
              signal.addEventListener('abort', () => {
                aborted.value = true
                reject(new Error('aborted'))
              })
            })
        }
      })
    })
    const app = await start(r, over.limitCents ? { limitCents: over.limitCents } : {})
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    const order = r.svc.orders(app.id)[0]
    await waitFor(() => expect(r.svc.events(app.id, order.id).some((e) => e.kind === 'station-start' && e.data.station === 'build')).toBe(true))
    return { r, app, order, run: { appId: app.id, orderId: order.id }, aborted }
  }

  it('three commits of 3 000 micro-dollars make one cent, and 9 000 metered, on the order and the app', async () => {
    const { r, app, order, run } = await building()
    for (let n = 1; n <= 3; n++) await r.svc.recordSpend(run, [commitLine(n, 3000)])
    expect(r.svc.app(app.id)).toMatchObject({ spentCents: 1, meteredMicros: 9000 })
    expect(r.svc.orders(app.id)[0]).toMatchObject({ spentCents: 1, meteredMicros: 9000 })
    expect(spendEvents(r, app.id).map((e) => [e.orderId, e.data.n, e.data.micros])).toEqual([[order.id, 1, 3000], [order.id, 2, 3000], [order.id, 3, 3000]])
    // a fourth takes it over the next cent, never back
    await r.svc.recordSpend(run, [commitLine(4, 1500)])
    expect(r.svc.app(app.id)).toMatchObject({ spentCents: 2, meteredMicros: 10_500 })
  })

  it('records a commit once, however many times it is sent, in one batch or two', async () => {
    const { r, app, run } = await building()
    await r.svc.recordSpend(run, [commitLine(1, 5000), commitLine(1, 5000)])
    await r.svc.recordSpend(run, [commitLine(1, 5000), commitLine(2, 2000)])
    expect(spendEvents(r, app.id)).toHaveLength(2)
    expect(r.svc.app(app.id)?.meteredMicros).toBe(7000)
    // the same n of another run is another request
    await r.svc.recordSpend(run, [commitLine(1, 1000, 'r-ffffffffffff')])
    expect(r.svc.app(app.id)?.meteredMicros).toBe(8000)
  })

  it('does not move the line: spend and proxy-ended events leave foldLine as it was', async () => {
    const { r, app, order, run } = await building()
    const before = r.svc.orders(app.id)[0].position
    await r.svc.recordSpend(run, [commitLine(1, 4000), { t: 'ended', run: RUN, refused: 3, top: [{ kind: 'connect', what: 'CONNECT example.com:443', n: 3 }] }])
    expect(r.svc.orders(app.id)[0].position).toEqual(before)
    const events = r.svc.events(app.id, order.id)
    expect(kinds(events)).toContain('spend')
    expect(kinds(events)).toContain('proxy-ended')
    expect(foldLine(ORDER_LINE, lineEvents(events) as never)).toEqual(before)
    // recorded once
    await r.svc.recordSpend(run, [{ t: 'ended', run: RUN, refused: 3, top: [] }])
    expect(kinds(r.svc.events(app.id, order.id)).filter((k) => k === 'proxy-ended')).toHaveLength(1)
  })

  it('counts spend that arrives after the order was stopped, and the app’s next run gets the smaller allowance', async () => {
    const { r, app, order, run } = await building({ limitCents: 100 })
    expect(r.svc.appLeftMicros(app.id)).toBe(1_000_000)
    await r.svc.stop({ appId: app.id, orderId: order.id })
    expect(r.svc.orders(app.id)[0].position.status).toBe('stopped')
    await r.svc.recordSpend(run, [commitLine(1, 600_000)])
    expect(r.svc.orders(app.id)[0].position.status).toBe('stopped')
    expect(r.svc.app(app.id)).toMatchObject({ spentCents: 60, meteredMicros: 600_000 })
    expect(r.svc.appLeftMicros(app.id)).toBe(400_000)
  })

  it('a commit that reaches the limit aborts the station and pauses the order, with no later station-start', async () => {
    const { r, app, order, run, aborted } = await building({ limitCents: 100 })
    await r.svc.recordSpend(run, [commitLine(1, 1_000_000)])
    expect(aborted.value).toBe(true)
    expect(r.svc.orders(app.id)[0].position).toMatchObject({ status: 'paused', station: 'build' })
    expect(r.svc.orders(app.id)[0].position.reason).toMatch(/spending limit of \$1\.00 was reached/)
    await r.svc.idle(app.id)
    const events = r.svc.events(app.id, order.id)
    expect(kinds(events).at(-1)).toBe('limit')
    expect(events.filter((e) => e.kind === 'station-start' && e.data.station === 'build')).toHaveLength(1)
    // and more spend from the cut-off request later is still counted
    await r.svc.recordSpend(run, [commitLine(2, 50_000)])
    expect(r.svc.app(app.id)?.meteredMicros).toBe(1_050_000)
    expect(r.svc.orders(app.id)[0].position.status).toBe('paused')
  })

  it('a limit line from the proxy pauses the order even when the rows are under the limit', async () => {
    const { r, app, run, aborted } = await building({ limitCents: 5000 })
    await r.svc.recordSpend(run, [commitLine(1, 10_000), { t: 'limit', run: RUN, spentMicros: 10_000, budgetMicros: 10_000 }])
    expect(aborted.value).toBe(true)
    expect(r.svc.orders(app.id)[0].position).toMatchObject({ status: 'paused', reason: expect.stringContaining('budget its proxy was given') })
  })

  it('records the spend of the app line against the app alone', async () => {
    const r = await rig()
    const app = await start(r)
    await waitFor(() => atApprove(r.svc.app(app.id)?.position))
    await r.svc.recordSpend({ appId: app.id, orderId: null }, [commitLine(1, 20_000)])
    expect(r.svc.app(app.id)).toMatchObject({ spentCents: 2, meteredMicros: 20_000 })
    expect(spendEvents(r, app.id)[0].orderId).toBeNull()
  })

  it('knows the month’s metered spend, over every app, and starts again on the first (UTC)', async () => {
    let now = Date.UTC(2026, 11, 20)
    const r = await rig({ now: () => now })
    const one = await start(r, { name: 'one' })
    const two = await start(r, { name: 'two' })
    await r.svc.recordSpend({ appId: one.id, orderId: null }, [commitLine(1, 30_000)])
    await r.svc.recordSpend({ appId: two.id, orderId: null }, [commitLine(1, 12_000)])
    expect(r.svc.spentThisMonthMicros()).toBe(42_000)
    now = Date.UTC(2027, 0, 1, 0, 0, 1)
    expect(r.svc.spentThisMonthMicros()).toBe(0)
    await r.svc.recordSpend({ appId: one.id, orderId: null }, [commitLine(2, 5_000)])
    expect(r.svc.spentThisMonthMicros()).toBe(5_000)
  })

  it('ignores a ledger for an app that is gone', async () => {
    const r = await rig()
    await expect(r.svc.recordSpend({ appId: 'gone', orderId: null }, [commitLine(1, 1)])).resolves.toBeUndefined()
  })
})

describe('the gate at every station-start', () => {
  it('holds a running order at a later station when the doctor stops passing, says why, and goes on when it passes', async () => {
    let hold: string | null = null
    // the sandbox stops passing while Spec runs, so the order is held at the station after Approve
    const r = await rig({
      sandboxReady: async () => hold,
      stations: stations({
        app: shapeOf('One'),
        order: {
          spec: async () => {
            hold = 'the Docker daemon is not the one the doctor passed on'
            return { outcome: 'pass' }
          }
        }
      })
    })
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    const order = r.svc.orders(app.id)[0]
    await waitFor(() => expect(r.svc.heldOrder(order.id)).toBe(true))
    await r.svc.idle(app.id)
    expect(orderPos(r, app.id, 1)).toMatchObject({ status: 'running', station: 'tests' })
    expect(r.svc.sandboxHold()).toBe('the Docker daemon is not the one the doctor passed on')
    // no station-start for tests was written
    expect(r.svc.events(app.id, order.id).filter((e) => e.kind === 'station-start' && e.data.station === 'tests')).toEqual([])
    hold = null
    r.svc.recheck()
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('done'))
    expect(r.svc.heldOrder(order.id)).toBe(false)
  })

  it('stops being held when the order is stopped, so it reads as stopped and not as waiting for the doctor', async () => {
    let hold: string | null = null
    const r = await rig({
      sandboxReady: async () => hold,
      stations: stations({
        app: shapeOf('One', 'Two'),
        order: {
          spec: async () => {
            hold = 'the doctor has not run yet on this Docker daemon'
            return { outcome: 'pass' }
          }
        }
      })
    })
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    const order = r.svc.orders(app.id)[0]
    await waitFor(() => expect(r.svc.heldOrder(order.id)).toBe(true))
    await r.svc.stop({ appId: app.id, orderId: order.id })
    expect(r.svc.heldOrder(order.id)).toBe(false)
    expect(orderPos(r, app.id, 1)?.status).toBe('stopped')
    await r.svc.stop({ appId: app.id })
    for (const o of r.svc.orders(app.id)) expect(r.svc.heldOrder(o.id)).toBe(false)
  })

  it('after a restart, a running order whose station was cut off is not started again while the doctor has not passed', async () => {
    const first = await rig({ stations: stations({ app: shapeOf('One'), order: { build: hangs } }) })
    const app = await start(first)
    await approveApp(first, app.id)
    await approveOrder(first, app.id, 1)
    const order = first.svc.orders(app.id)[0]
    await waitFor(() => expect(first.svc.events(app.id, order.id).some((e) => e.kind === 'station-start' && e.data.station === 'build')).toBe(true))
    first.db.close()

    let hold: string | null = 'the doctor has not run yet on this Docker daemon'
    const second = await rig({ file: first.file, base: first.base, sandboxReady: async () => hold })
    await second.svc.start()
    await waitFor(() => expect(second.svc.heldOrder(order.id)).toBe(true))
    await second.svc.idle(app.id)
    const before = second.svc.events(app.id, order.id)
    // still running at build, and neither a recovered nor a station-start was written
    expect(second.svc.orders(app.id)[0].position).toMatchObject({ status: 'running', station: 'build' })
    expect(kinds(before).filter((k) => k === 'recovered')).toEqual([])
    expect(before.filter((e) => e.kind === 'station-start' && e.data.station === 'build')).toHaveLength(1)
    expect(second.svc.sandboxHold()).toContain('has not run')

    hold = null
    second.svc.recheck()
    await waitFor(() => expect(second.svc.orders(app.id)[0].position.status).toBe('done'))
    expect(second.svc.heldOrder(order.id)).toBe(false)
    expect(kinds(second.svc.events(app.id, order.id)).filter((k) => k === 'recovered')).toHaveLength(1)
  })

  it('gates Setup as well as Shape on the app line', async () => {
    let hold: string | null = null
    const r = await rig({ host: { sandboxReady: async () => hold } })
    const app = await start(r)
    await waitFor(() => atApprove(r.svc.app(app.id)?.position))
    hold = 'the sandbox went away'
    await r.svc.approve({ appId: app.id }, r.svc.appPacket(app.id).hash)
    await waitFor(() => expect(r.svc.holdOfApp(app.id)?.gate).toBe('sandbox'))
    await r.svc.idle(app.id)
    expect(r.svc.app(app.id)?.position).toMatchObject({ station: 'setup', status: 'running' })
    expect(r.svc.events(app.id, null).filter((e) => e.kind === 'station-start' && e.data.station === 'setup')).toHaveLength(0)
    hold = null
    r.svc.recheck()
    await waitFor(() => expect(r.svc.app(app.id)?.position.status).toBe('done'))
  })
})

describe('the sweep at start', () => {
  it('runs before recovery, and only while the factory is on', async () => {
    const order: string[] = []
    const first = await rig({ stations: stations({ app: { shape: hangs } }) })
    const app = await start(first)
    await waitFor(() => expect(first.svc.events(app.id, null).some((e) => e.kind === 'station-start')).toBe(true))
    first.db.close()

    const off = await rig({ file: first.file, base: first.base, enabled: () => false, sweep: async () => void order.push('off') })
    await off.svc.start()
    expect(order).toEqual([])

    const second = await rig({
      file: first.file,
      base: first.base,
      sweep: async () => {
        order.push('sweep')
      }
    })
    await second.svc.start()
    await second.svc.start()
    expect(order).toEqual(['sweep'])
    await waitFor(() => expect(second.svc.events(app.id, null).some((e) => e.kind === 'recovered')).toBe(true))
  })

  it('logs a failed sweep and still recovers', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const first = await rig({ stations: stations({ app: { shape: hangs } }) })
    const app = await start(first)
    await waitFor(() => expect(first.svc.events(app.id, null).some((e) => e.kind === 'station-start')).toBe(true))
    first.db.close()
    const second = await rig({ file: first.file, base: first.base, sweep: async () => Promise.reject(new Error('docker is down')) })
    await second.svc.start()
    await waitFor(() => expect(second.svc.events(app.id, null).some((e) => e.kind === 'recovered')).toBe(true))
    expect(log).toHaveBeenCalledWith('Factory:', expect.objectContaining({ message: 'docker is down' }))
  })
})

// ---- G0: the contracts wave 1 builds against (docs/research/software-factory-impl-2.md §2) ----

const APP_PACKET_HASH = '01fae5a0031c6b19bf5b2ca288ce460acce5f5e1e9ca5e8ef8ed2d2b08935328'
const APP_DONE: LinePosition<AppStation> = { station: 'setup', status: 'done', tries: {} }
const aborts = ({ signal }: StationContext) =>
  new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')))
  })
/** A timer the test fires itself: what was asked for, and whether it was cancelled. */
function fakeTimers() {
  const timers: { run: () => void; ms: number; cancelled: boolean }[] = []
  return {
    timers,
    timer: (run: () => void, ms: number) => {
      const t = { run, ms, cancelled: false }
      timers.push(t)
      return () => void (t.cancelled = true)
    }
  }
}

describe('the gates (halted, sandbox, model)', () => {
  it('names the stations each gate covers', () => {
    expect(BOX_STATIONS).toEqual(['shape', 'setup', 'baseline', 'spec', 'tests', 'build', 'verify', 'review'])
    expect(MODEL_STATIONS).toEqual(['shape', 'spec', 'tests', 'build', 'review'])
  })

  it('a halted factory starts no station, on either line, and says why; it goes on when it is let go', async () => {
    let halted: string | null = 'maintenance'
    const r = await rig({ host: { halted: () => halted } })
    const app = await start(r)
    await waitFor(() => expect(r.svc.holdOfApp(app.id)).toEqual({ gate: 'halted', reason: 'maintenance' }))
    await r.svc.idle(app.id)
    expect(kinds(r.svc.events(app.id, null))).toEqual(['app-created', 'start'])
    halted = null
    r.svc.recheck()
    await approveApp(r, app.id)
    await waitFor(() => atApprove(orderPos(r, app.id, 1)))
    // Halted again between two stations of the work order: its next station-start waits.
    halted = 'stop everything'
    await approveOrder(r, app.id, 1)
    const order = r.svc.orders(app.id)[0]
    await waitFor(() => expect(r.svc.holdOfOrder(order.id)).toEqual({ gate: 'halted', reason: 'stop everything' }))
    await r.svc.idle(app.id)
    expect(r.svc.orders(app.id)[0].position).toMatchObject({ station: 'tests', status: 'running' })
    expect(r.svc.events(app.id, order.id).filter((e) => e.kind === 'station-start' && e.data.station === 'tests')).toHaveLength(0)
    halted = null
    r.svc.recheck()
    await waitFor(() => expect(r.svc.orders(app.id)[0].position.status).toBe('done'))
  })

  it('holds the stations that call the model until a credential is saved, and no others', async () => {
    const SAVE = 'Save the factory’s Claude token: `claude setup-token`, then `foreman factory key set --stdin`'
    let ready: string | null = SAVE
    const r = await rig({ host: { modelReady: async () => ready } })
    const app = await start(r)
    // Shape calls the model.
    await waitFor(() => expect(r.svc.holdOfApp(app.id)).toEqual({ gate: 'model', reason: SAVE }))
    await r.svc.idle(app.id)
    expect(kinds(r.svc.events(app.id, null))).toEqual(['app-created', 'start'])
    ready = null
    r.svc.recheck()
    await waitFor(() => atApprove(r.svc.app(app.id)?.position))
    // Setup does not: with the credential gone again it still runs, and the work order waits at its admission (Spec calls the model).
    ready = SAVE
    await r.svc.approve({ appId: app.id }, r.svc.appPacket(app.id).hash)
    await waitFor(() => expect(r.svc.app(app.id)?.position.status).toBe('done'))
    const order = r.svc.orders(app.id)[0]
    await waitFor(() => expect(r.svc.holdOfOrder(order.id)?.gate).toBe('model'))
    await r.svc.idle(app.id)
    expect(r.svc.orders(app.id)[0].position.status).toBe('queued')
    expect(r.svc.events(app.id, order.id)).toEqual([])
    ready = null
    r.svc.recheck()
    await waitFor(() => atApprove(orderPos(r, app.id, 1)))
    // Verify does not call the model either, so only Tests and Build wait for it.
    ready = SAVE
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(r.svc.holdOfOrder(order.id)?.gate).toBe('model'))
    expect(r.svc.orders(app.id)[0].position).toMatchObject({ station: 'tests', status: 'running' })
  })

  it('a gate hook that throws, even at once, holds the line instead of ending its pump', async () => {
    let broken = true
    const r = await rig({
      host: {
        halted: () => {
          if (broken) throw new Error('settings unreadable')
          return null
        },
        modelReady: () => {
          throw new Error('safeStorage is locked')
        }
      }
    })
    const app = await start(r)
    await waitFor(() => expect(r.svc.holdOfApp(app.id)).toEqual({ gate: 'halted', reason: 'the kill switch couldn’t be consulted: settings unreadable' }))
    broken = false
    r.svc.recheck()
    await waitFor(() => expect(r.svc.holdOfApp(app.id)).toEqual({ gate: 'model', reason: 'the model credential couldn’t be consulted: safeStorage is locked' }))
    await r.svc.idle(app.id)
    expect(kinds(r.svc.events(app.id, null))).toEqual(['app-created', 'start'])
  })

  it('states the gate in words a person can act on', () => {
    expect(holdAsk({ gate: 'sandbox', reason: 'the doctor has not run' })).toBe('Run `foreman factory doctor`: the doctor has not run.')
    expect(holdAsk({ gate: 'halted', reason: 'maintenance' })).toBe('The factory is halted: maintenance. Run `foreman factory unhalt` to let it go on.')
    expect(holdAsk({ gate: 'halted', reason: '' })).toBe('The factory is halted. Run `foreman factory unhalt` to let it go on.')
    expect(holdAsk({ gate: 'model', reason: 'Save the factory’s Claude token' })).toBe('Save the factory’s Claude token')
  })
})

describe('hold, and the condition for reopening', () => {
  it('a hold outcome blocks the order with no try counted, and keeps when it could move again', async () => {
    const r = await rig({
      stations: stations({ app: shapeOf('One'), order: { build: async () => ({ outcome: 'hold', reason: 'It needs the Electron 41 image.', reopenWhen: 'The image holds Electron 41.' }) } })
    })
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('blocked'))
    const order = r.svc.orders(app.id)[0]
    expect(order.position).toEqual({ station: 'build', status: 'blocked', tries: {}, reason: 'It needs the Electron 41 image.' })
    expect(order.reopenWhen).toBe('The image holds Electron 41.')
    const events = r.svc.events(app.id, order.id)
    expect(kinds(events)).not.toContain('fail')
    expect(events.at(-1)).toMatchObject({ kind: 'hold', data: { station: 'build', reason: 'It needs the Electron 41 image.', reopenWhen: 'The image holds Electron 41.' } })
    expect(needsYou('acme', APP_DONE, order)).toBe('Work order 1 is blocked at build. It needs the Electron 41 image.')
    expect(foldLine(ORDER_LINE, lineEvents(events) as never)).toEqual(order.position)
  })

  it('a hold with evidence it can’t use says so, stores none of it, and a hold with no condition gets the default one', async () => {
    const r = await rig({
      stations: stations({ app: shapeOf('One'), order: { build: async () => ({ outcome: 'hold', reason: 'Held.', reopenWhen: ' ', evidence: { findings: [] } }) as StationResult } })
    })
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('blocked'))
    const order = r.svc.orders(app.id)[0]
    expect(order.position.reason).toMatch(/^Held\. \(Its evidence was dropped: The build station can’t record “findings” as evidence\.\)$/)
    expect(order.reopenWhen).toBe('A new candidate after a send-back note.')
    const hold = r.svc.events(app.id, order.id).at(-1)
    expect(hold?.kind).toBe('hold')
    expect(hold?.data).not.toHaveProperty('findings')
  })

  it('a fail that blocks the line stores the default condition; one that does not stores none', async () => {
    const r = await rig({ stations: stations({ app: shapeOf('One'), order: { verify: async () => ({ outcome: 'fail', reason: 'red' }) } }) })
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('blocked'))
    const order = r.svc.orders(app.id)[0]
    expect(order.reopenWhen).toBe('A new candidate after a send-back note.')
    const fails = r.svc.events(app.id, order.id).filter((e) => e.kind === 'fail')
    expect(fails).toHaveLength(3)
    expect(fails.map((e) => e.data.reopenWhen)).toEqual([undefined, undefined, 'A new candidate after a send-back note.'])
  })
})

describe('discarded orders', () => {
  it('a discarded order no longer holds the line: the next one runs', async () => {
    const r = await rig({ stations: stations({ app: shapeOf('One', 'Two') }) })
    const app = await start(r)
    await approveApp(r, app.id)
    await waitFor(() => atApprove(orderPos(r, app.id, 1)))
    const first = r.svc.orders(app.id)[0]
    r.db.putFactoryOrder({ ...first, discarded: true, reopenWhen: 'When the plan changes.' })
    expect(currentOrder(r.svc.orders(app.id))?.seq).toBe(2)
    r.svc.recheck()
    await waitFor(() => atApprove(orderPos(r, app.id, 2)))
    expect(orderPos(r, app.id, 1)).toMatchObject({ status: 'waiting' })
    // Finishing the rest finishes the app: the discarded order does not keep it building.
    await approveOrder(r, app.id, 2)
    await waitFor(() => expect(orderPos(r, app.id, 2)?.status).toBe('done'))
    expect(appPhase(r.svc.app(app.id)!.position, r.svc.orders(app.id))).toBe('done')
  })
})

describe('the plan’s usage limit pauses a line and the timer resumes it (D21)', () => {
  const RESET = '2026-12-23T14:05:00.000Z'
  const BUFFER = 60_000

  /** An order at Build that answers its first run with `first`, then passes. */
  async function limited(first: StationResult | (() => StationResult), over: { file?: string; base?: string; now: () => number; timers: ReturnType<typeof fakeTimers> }) {
    const ctxs: StationContext[] = []
    let n = 0
    const r = await rig({
      ...(over.file ? { file: over.file, base: over.base } : {}),
      now: over.now,
      host: { timer: over.timers.timer },
      stations: stations({
        app: shapeOf('One'),
        order: {
          build: async (ctx) => {
            ctxs.push(ctx)
            return n++ === 0 ? (typeof first === 'function' ? first() : first) : { outcome: 'pass' }
          }
        }
      })
    })
    return { r, ctxs }
  }
  const toBuild = async (r: Rig) => {
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    return app
  }

  it('pauses with no try, arms a timer for the reset plus the buffer, and resumes by itself when it fires', async () => {
    let now = Date.parse('2026-12-23T13:00:00.000Z')
    const t = fakeTimers()
    const { r, ctxs } = await limited({ outcome: 'usage-limit', resetsAt: RESET }, { now: () => now, timers: t })
    const app = await toBuild(r)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('paused'))
    const order = r.svc.orders(app.id)[0]
    expect(order.position).toMatchObject({ station: 'build', status: 'paused', tries: {} })
    expect(order.position.reason).toBe('The Claude plan’s usage limit was reached; it resumes after the limit resets at 14:05 UTC.')
    expect(order.pausedFor).toEqual({ usageLimit: true, resetsAt: RESET })
    expect(t.timers.map((x) => x.ms)).toEqual([Date.parse(RESET) + BUFFER - now])
    // It needs nobody, and the pause is its own kind of event.
    expect(needsYou('acme', APP_DONE, order)).toBeUndefined()
    expect(r.svc.events(app.id, order.id).at(-1)).toMatchObject({ kind: 'pause', data: { usageLimit: true, resetsAt: RESET } })

    now = Date.parse(RESET) + BUFFER
    t.timers[0].run()
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('done'))
    const events = r.svc.events(app.id, order.id)
    expect(kinds(events)).not.toContain('fail')
    expect(events.find((e) => e.kind === 'resume')?.data).toMatchObject({ via: 'usage-limit' })
    expect(events.filter((e) => e.kind === 'station-start' && e.data.station === 'build')).toHaveLength(2)
    expect(r.svc.orders(app.id)[0]).toMatchObject({ position: { tries: {} } })
    expect(r.svc.orders(app.id)[0].pausedFor).toBeUndefined()
    // The second run was a fresh first attempt, not a recovery.
    expect(ctxs.map((c) => [c.attempt, c.recovered])).toEqual([[1, false], [1, false]])
    expect(foldLine(ORDER_LINE, lineEvents(events) as never)).toEqual(r.svc.orders(app.id)[0].position)
  })

  it('a timer that fires early looks again instead of resuming', async () => {
    let now = Date.parse('2026-12-23T13:00:00.000Z')
    const t = fakeTimers()
    const { r } = await limited({ outcome: 'usage-limit', resetsAt: RESET }, { now: () => now, timers: t })
    const app = await toBuild(r)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('paused'))
    now = Date.parse(RESET)
    t.timers[0].run()
    await waitFor(() => expect(t.timers).toHaveLength(2))
    expect(t.timers[1].ms).toBe(BUFFER)
    expect(orderPos(r, app.id, 1)?.status).toBe('paused')
  })

  it('an unknown reset time is never retried blindly: it stays paused, arms nothing and asks for `factory resume`', async () => {
    const now = Date.parse('2026-12-23T13:00:00.000Z')
    const t = fakeTimers()
    for (const resetsAt of [undefined, 'soon']) {
      const { r } = await limited({ outcome: 'usage-limit', ...(resetsAt ? { resetsAt } : {}) }, { now: () => now, timers: t })
      const app = await toBuild(r)
      await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('paused'))
      const order = r.svc.orders(app.id)[0]
      expect(order.pausedFor).toEqual({ usageLimit: true })
      expect(order.position.reason).toBe('The Claude plan’s usage limit was reached, and when it resets isn’t known.')
      expect(needsYou('acme', APP_DONE, order)).toMatch(/is paused\. The plan’s usage limit was reached and when it resets isn’t known: run `foreman factory resume acme\/1`/)
      r.svc.recheck()
      await r.svc.idle(app.id)
      expect(orderPos(r, app.id, 1)?.status).toBe('paused')
    }
    expect(t.timers).toEqual([])
  })

  it('re-arms from the stored row after a restart, and the order goes on from there', async () => {
    let now = Date.parse('2026-12-23T13:00:00.000Z')
    const t1 = fakeTimers()
    const first = await limited({ outcome: 'usage-limit', resetsAt: RESET }, { now: () => now, timers: t1 })
    const app = await toBuild(first.r)
    await waitFor(() => expect(orderPos(first.r, app.id, 1)?.status).toBe('paused'))
    first.r.db.close()

    now = Date.parse('2026-12-23T13:30:00.000Z')
    const t2 = fakeTimers()
    const second = await limited({ outcome: 'pass' }, { file: first.r.file, base: first.r.base, now: () => now, timers: t2 })
    await second.r.svc.start()
    expect(t2.timers.map((x) => x.ms)).toEqual([Date.parse(RESET) + BUFFER - now])
    expect(orderPos(second.r, app.id, 1)?.status).toBe('paused')
    now = Date.parse(RESET) + BUFFER
    t2.timers[0].run()
    await waitFor(() => expect(orderPos(second.r, app.id, 1)?.status).toBe('done'))
  })

  it('the app line pauses and resumes the same way', async () => {
    let now = Date.parse('2026-12-23T13:00:00.000Z')
    const t = fakeTimers()
    let n = 0
    const r = await rig({
      now: () => now,
      host: { timer: t.timer },
      stations: stations({ app: { shape: async () => (n++ === 0 ? { outcome: 'usage-limit', resetsAt: RESET } : STUB_STATIONS.app.shape({} as StationContext)) } })
    })
    const app = await start(r)
    await waitFor(() => expect(r.svc.app(app.id)?.position.status).toBe('paused'))
    expect(r.svc.app(app.id)?.pausedFor).toEqual({ usageLimit: true, resetsAt: RESET })
    expect(needsYou('acme', r.svc.app(app.id)!.position, undefined, r.svc.app(app.id)!.pausedFor)).toBeUndefined()
    now = Date.parse(RESET) + BUFFER
    t.timers[0].run()
    await waitFor(() => atApprove(r.svc.app(app.id)?.position))
    expect(r.svc.app(app.id)?.pausedFor).toBeUndefined()
    expect(kinds(r.svc.events(app.id, null))).toContain('resume')
  })

  it('a usage-limit ledger line aborts the station and pauses the line with no try', async () => {
    const t = fakeTimers()
    const now = Date.parse('2026-12-23T13:00:00.000Z')
    const r = await rig({ now: () => now, host: { timer: t.timer }, stations: stations({ app: shapeOf('One'), order: { build: aborts } }) })
    const app = await toBuild(r)
    const order = r.svc.orders(app.id)[0]
    await waitFor(() => expect(r.svc.events(app.id, order.id).some((e) => e.kind === 'station-start' && e.data.station === 'build')).toBe(true))
    await r.svc.recordSpend({ appId: app.id, orderId: order.id }, [{ t: 'usage-limit', run: RUN, resetsAt: RESET }])
    await r.svc.idle(app.id)
    expect(r.svc.orders(app.id)[0].position).toMatchObject({ station: 'build', status: 'paused', tries: {} })
    expect(r.svc.orders(app.id)[0].pausedFor).toEqual({ usageLimit: true, resetsAt: RESET })
    const events = r.svc.events(app.id, order.id)
    expect(events.at(-1)?.kind).toBe('pause')
    expect(kinds(events)).not.toContain('fail')
    expect(kinds(events)).not.toContain('limit')
    expect(t.timers).toHaveLength(1)
  })

  it('does not believe a reset time that has passed: it stays paused and asks, instead of running the station again at once', async () => {
    const now = Date.parse(RESET) + 10 * BUFFER
    const t = fakeTimers()
    let runs = 0
    const r = await rig({
      now: () => now,
      host: { timer: t.timer },
      stations: stations({ app: shapeOf('One'), order: { build: async () => (runs++, { outcome: 'usage-limit', resetsAt: RESET }) } })
    })
    const app = await toBuild(r)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('paused'))
    await r.svc.idle(app.id)
    const order = r.svc.orders(app.id)[0]
    expect(runs).toBe(1)
    expect(r.svc.events(app.id, order.id).filter((e) => e.kind === 'station-start')).toHaveLength(3)
    expect(order.pausedFor).toEqual({ usageLimit: true })
    expect(t.timers).toEqual([])
    expect(needsYou('acme', APP_DONE, order)).toMatch(/run `foreman factory resume acme\/1`/)
  })

  it('a timer that fires while the factory is off leaves the line paused, and the next start re-arms it', async () => {
    let now = Date.parse('2026-12-23T13:00:00.000Z')
    let on = true
    const t = fakeTimers()
    let n = 0
    const r = await rig({
      enabled: () => on,
      now: () => now,
      host: { timer: t.timer },
      stations: stations({ app: shapeOf('One'), order: { build: async () => (n++ === 0 ? { outcome: 'usage-limit', resetsAt: RESET } : { outcome: 'pass' }) } })
    })
    await r.svc.start()
    const app = await toBuild(r)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('paused'))
    on = false
    now = Date.parse(RESET) + BUFFER
    t.timers[0].run()
    await r.svc.idle(app.id)
    expect(orderPos(r, app.id, 1)?.status).toBe('paused')
    on = true
    await r.svc.start()
    expect(t.timers).toHaveLength(2)
    t.timers[1].run()
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('done'))
  })

  it('arms nothing in the frozen demo: a seeded pause stays as it is', async () => {
    const now = Date.parse('2026-12-23T13:00:00.000Z')
    const first = await limited({ outcome: 'usage-limit', resetsAt: RESET }, { now: () => now, timers: fakeTimers() })
    const app = await toBuild(first.r)
    await waitFor(() => expect(orderPos(first.r, app.id, 1)?.status).toBe('paused'))
    first.r.db.close()
    const t = fakeTimers()
    const second = await rig({ file: first.r.file, base: first.r.base, now: () => now, host: { timer: t.timer, frozen: () => true } })
    await second.svc.start()
    expect(t.timers).toEqual([])
    expect(orderPos(second, app.id, 1)?.status).toBe('paused')
  })
})

describe('the budget in turns', () => {
  type Mode = 'subscription' | 'api'
  async function buildingTurns(over: { turnLimit?: number; mode?: Mode } = {}) {
    const mode = { value: over.mode ?? 'subscription' }
    const r = await rig({ host: { budgetMode: () => mode.value }, stations: stations({ app: shapeOf('One'), order: { build: aborts } }) })
    const app = await r.svc.create({ folder: path.join(r.base, 'acme'), plan: r.plan, ...(over.turnLimit ? { turnLimit: over.turnLimit } : {}) })
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    const order = r.svc.orders(app.id)[0]
    await waitFor(() => expect(r.svc.events(app.id, order.id).some((e) => e.kind === 'station-start' && e.data.station === 'build')).toBe(true))
    return { r, app, order, run: { appId: app.id, orderId: order.id }, mode }
  }

  it('gives an app 1 500 turns and each work order 300 in subscription mode, in the packets too, and none in API mode', async () => {
    const sub = await buildingTurns()
    expect(sub.r.svc.app(sub.app.id)).toMatchObject({ turnLimit: 1500, turnsUsed: 0 })
    expect(sub.order).toMatchObject({ turnLimit: 300, turnsUsed: 0 })
    expect(sub.r.svc.appPacket(sub.app.id).packet).toMatchObject({ turnLimit: 1500, limitCents: 2500 })
    expect(sub.r.svc.orderPacket(sub.order.id).packet).toMatchObject({ turnLimit: 300 })

    const api = await buildingTurns({ mode: 'api' })
    expect(api.r.svc.app(api.app.id)?.turnLimit).toBeUndefined()
    expect(api.order.turnLimit).toBeUndefined()
    expect('turnLimit' in api.r.svc.appPacket(api.app.id).packet).toBe(false)
    expect('turnLimit' in api.r.svc.orderPacket(api.order.id).packet).toBe(false)
  })

  it('takes the app’s turn limit from --turns, and refuses one that is not a whole number in range', async () => {
    const r = await rig()
    await expect(r.svc.create({ folder: path.join(r.base, 'a'), plan: r.plan, turnLimit: 50 })).resolves.toMatchObject({ turnLimit: 50, turnsUsed: 0 })
    for (const bad of [0, 1.5, -3, 2_000_000]) {
      await expect(r.svc.create({ folder: path.join(r.base, 'b'), plan: r.plan, turnLimit: bad }), String(bad)).rejects.toMatchObject({ code: 'invalid' })
    }
  })

  it('counts one turn per committed call, once, and keeps the tokens; a reserve counts nothing', async () => {
    const { r, app, run } = await buildingTurns()
    const tokens = { input: 100, output: 20, write5m: 0, write1h: 0, read: 5000 }
    await r.svc.recordSpend(run, [commitLine(1, 0), { t: 'commit', run: RUN, n: 2, model: 'claude-sonnet-5-5', micros: 0, usage, tokens, status: 200, complete: true }, { t: 'reserve', run: RUN, n: 3, model: 'claude-sonnet-5-5', micros: 0 }])
    await r.svc.recordSpend(run, [commitLine(1, 0), commitLine(2, 0)])
    expect(r.svc.app(app.id)?.turnsUsed).toBe(2)
    expect(r.svc.orders(app.id)[0].turnsUsed).toBe(2)
    expect(spendEvents(r, app.id).map((e) => e.data.tokens)).toEqual([undefined, tokens])
    await r.svc.recordSpend(run, [commitLine(3, 0)])
    expect(r.svc.app(app.id)?.turnsUsed).toBe(3)
    expect(r.svc.egressBudget(run, { mode: 'subscription' })).toEqual({ turns: 297 })
  })

  it('does not count turns where nothing asked for them (API mode), but still records the spend', async () => {
    const { r, app, run } = await buildingTurns({ mode: 'api' })
    await r.svc.recordSpend(run, [commitLine(1, 5000)])
    expect(r.svc.app(app.id)).toMatchObject({ meteredMicros: 5000 })
    expect(r.svc.app(app.id)?.turnsUsed).toBeUndefined()
    expect(r.svc.orders(app.id)[0].turnsUsed).toBeUndefined()
  })

  it('pauses the order when its own turns run out while the app still has some', async () => {
    const { r, app, order, run } = await buildingTurns()
    r.db.putFactoryOrder({ ...r.svc.orders(app.id)[0], turnLimit: 2 })
    await r.svc.recordSpend(run, [commitLine(1, 0)])
    expect(r.svc.orders(app.id)[0].position.status).toBe('running')
    await r.svc.recordSpend(run, [commitLine(2, 0)])
    await r.svc.idle(app.id)
    expect(r.svc.orders(app.id)[0].position).toMatchObject({ status: 'paused', station: 'build' })
    expect(r.svc.orders(app.id)[0].position.reason).toBe('The work order’s limit of 2 model calls was reached (2 used).')
    expect(r.svc.app(app.id)?.position.status).toBe('done')
    expect(kinds(r.svc.events(app.id, order.id)).at(-1)).toBe('limit')
  })

  it('pauses at the app’s turn limit, and then asks nothing of the dollar limit', async () => {
    const { r, app, run } = await buildingTurns({ turnLimit: 2 })
    // Dollars are far past their limit, which does not matter in subscription mode.
    await r.svc.recordSpend(run, [commitLine(1, 900_000_000)])
    expect(r.svc.orders(app.id)[0].position.status).toBe('running')
    await r.svc.recordSpend(run, [commitLine(2, 0)])
    await r.svc.idle(app.id)
    expect(r.svc.orders(app.id)[0].position).toMatchObject({ status: 'paused', reason: 'The app’s limit of 2 model calls was reached (2 used).' })
  })

  it('grants a run turns: the least of the order’s and the app’s, with no monthly term, even for a key with no cap', async () => {
    const { r, app, order, run, mode } = await buildingTurns()
    expect(r.svc.egressBudget(run, { mode: 'subscription' })).toEqual({ turns: 300 })
    expect(r.svc.egressBudget(run, { mode: 'subscription', monthlyCapCents: undefined }).turns).toBeGreaterThan(0)
    expect(r.svc.egressBudget({ appId: app.id, orderId: null }, { mode: 'subscription' })).toEqual({ turns: 1500 })
    r.db.putFactoryOrder({ ...r.svc.orders(app.id)[0], turnLimit: 10, turnsUsed: 4 })
    expect(r.svc.egressBudget(run, { mode: 'subscription' })).toEqual({ turns: 6 })
    r.db.putFactoryApp({ ...r.svc.app(app.id)!, turnLimit: 5, turnsUsed: 2 }, '', 'building')
    expect(r.svc.egressBudget(run, { mode: 'subscription' })).toEqual({ turns: 3 })
    expect(r.svc.appLeftTurns(app.id)).toBe(3)
    expect(r.svc.orderLeftTurns(app.id, order.id)).toBe(6)
    // A month-1 app (no limit stored) has the defaults.
    mode.value = 'api'
    const old = await start(r, { name: 'old' })
    expect(r.svc.app(old.id)?.turnLimit).toBeUndefined()
    expect(r.svc.appLeftTurns(old.id)).toBe(1500)
    expect(r.svc.egressBudget({ appId: old.id, orderId: null }, { mode: 'subscription' })).toEqual({ turns: 1500 })
  })

  it('keeps month 1’s budget in API mode: the app’s dollars, and the monthly cap (none: a month of 0)', async () => {
    const { r, app, run } = await buildingTurns({ mode: 'api' })
    await r.svc.recordSpend(run, [commitLine(1, 600_000)])
    const spentMonth = r.svc.spentThisMonthMicros()
    expect(r.svc.egressBudget(run, { mode: 'api', monthlyCapCents: 5000 })).toEqual({ micros: 2500 * 10_000 - 60 * 10_000, month: 5000 * 10_000 - spentMonth })
    expect(r.svc.egressBudget(run, { mode: 'api' })).toEqual({ micros: (2500 - 60) * 10_000, month: 0 })
    expect(r.svc.egressBudget(run, null)).toEqual({ micros: r.svc.appLeftMicros(app.id), month: 0 })
  })
})

describe('what a station may write, and what its evidence may hold', () => {
  const sha = (c: string) => c.repeat(64)
  const commit = 'a'.repeat(40)
  const baseline = { commit, frozen: [{ path: 'tests/a.test.ts', blob: sha('b') }], scripts: sha('c'), withheld: [{ id: 'S1', scenario: 'S1', blob: sha('d') }] }

  it('Spec writes a spec and its files, dependencies and packet commit; the packet shows them and its hash is what is approved', async () => {
    const r = await rig({
      stations: stations({
        app: shapeOf('One'),
        order: {
          spec: async () => ({
            outcome: 'pass',
            spec: spec('A better title'),
            // Only `files`, `dependencies` and `packetCommit` are Spec's; the other keys are another station's and are dropped.
            order: { files: { 'factory/spec.md': sha('a') }, dependencies: ['zod'], packetCommit: commit, baseline, candidateCommit: commit, publish: { planHash: 'x', dryRun: true } }
          })
        }
      })
    })
    const app = await start(r)
    await approveApp(r, app.id)
    await waitFor(() => atApprove(orderPos(r, app.id, 1)))
    const order = r.svc.orders(app.id)[0]
    expect(order.spec.title).toBe('A better title')
    expect(order).toMatchObject({ files: { 'factory/spec.md': sha('a') }, dependencies: ['zod'], packetCommit: commit })
    expect(order.baseline).toBeUndefined()
    expect(order.candidateCommit).toBeUndefined()
    expect(order.publish).toBeUndefined()
    const { packet, hash } = r.svc.orderPacket(order.id)
    expect(packet).toMatchObject({ title: 'A better title', files: { 'factory/spec.md': sha('a') }, dependencies: ['zod'], packetCommit: commit })
    expect(order.position.packetHash).toBe(hash)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('done'))
  })

  it('Tests writes the baseline, Build the candidate commit, Pull request the publish record; nobody else’s keys, and only Spec a spec', async () => {
    const r = await rig({
      stations: stations({
        app: shapeOf('One'),
        order: {
          tests: async () => ({ outcome: 'pass', order: { baseline, files: { x: sha('1') }, publish: { planHash: 'no', dryRun: true } }, spec: spec('Hijacked'), app: { setup: { commit, checks: [] } } }),
          build: async () => ({ outcome: 'pass', order: { candidateCommit: commit, baseline: { ...baseline, commit: 'f'.repeat(40) } } }),
          'pull-request': async () => ({ outcome: 'pass', order: { publish: { planHash: 'p'.repeat(64), dryRun: true }, candidateCommit: 'f'.repeat(40) } })
        }
      })
    })
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('done'))
    const order = r.svc.orders(app.id)[0]
    expect(order.baseline).toEqual(baseline)
    expect(order.candidateCommit).toBe(commit)
    expect(order.publish).toEqual({ planHash: 'p'.repeat(64), dryRun: true })
    expect(order.files).toBeUndefined()
    expect(order.spec.title).toBe('One')
    expect(r.svc.app(app.id)?.setup).toBeUndefined()
  })

  it('Shape writes the app’s shape and Setup its setup, each only its own; Shape’s files and estimate are in the packet', async () => {
    const shape = {
      files: { spec: sha('1'), features: sha('2'), target: sha('3'), changes: sha('4') },
      questions: [{ id: 'Q1', text: 'How long does Undo last?', recommended: 'Ten seconds' }],
      estimate: { turns: 150 },
      planCoverage: [{ heading: 'Undo', where: 'spec' as const }]
    }
    const setup = { commit, checks: [{ name: 'test', outcome: 'passed' as const, ms: 120 }] }
    const r = await rig({
      stations: stations({
        app: {
          shape: async () => ({ outcome: 'pass', target: 'web', orders: [spec('One')], app: { shape, setup: { commit: 'f'.repeat(40), checks: [] } } }),
          setup: async () => ({ outcome: 'pass', app: { setup, shape: { ...shape, questions: [] } } })
        }
      })
    })
    const app = await start(r)
    await waitFor(() => atApprove(r.svc.app(app.id)?.position))
    expect(r.svc.app(app.id)?.shape).toEqual(shape)
    expect(r.svc.app(app.id)?.setup).toBeUndefined()
    const { packet, hash } = r.svc.appPacket(app.id)
    expect(packet).toMatchObject({ files: shape.files, estimate: { turns: 150 } })
    expect(r.svc.app(app.id)?.position.packetHash).toBe(hash)
    // Shape's question is answered at the approval (D28), which gives the waiting packet a new hash.
    await r.svc.answer(app.id, { acceptRecommended: true })
    await r.svc.approve({ appId: app.id }, r.svc.appPacket(app.id).hash)
    await waitFor(() => expect(r.svc.app(app.id)?.position.status).toBe('done'))
    expect(r.svc.app(app.id)?.setup).toEqual(setup)
    expect(r.svc.app(app.id)?.shape).toEqual(shape)
  })

  it('refuses a spec Spec gives that a person could not approve, and keeps the one it had', async () => {
    const r = await rig({ stations: stations({ app: shapeOf('One'), order: { spec: async () => ({ outcome: 'pass', spec: { title: '', scenarios: [] } }) } }) })
    const app = await start(r)
    await approveApp(r, app.id)
    await waitFor(() => expect(r.svc.events(app.id, r.svc.orders(app.id)[0].id).some((e) => e.kind === 'fail')).toBe(true))
    const fail = r.svc.events(app.id, r.svc.orders(app.id)[0].id).find((e) => e.kind === 'fail')
    expect(fail?.data.reason).toMatch(/Spec station gave a spec that can’t be used\. The work order needs a title/)
    expect(r.svc.orders(app.id)[0].spec.title).toBe('One')
  })

  it('stores artifacts as blobs by hash, with an artifact event before the pass, and skips a nameless one', async () => {
    const r = await rig({
      stations: stations({
        app: shapeOf('One'),
        order: { build: async () => ({ outcome: 'pass', artifacts: [{ name: 'build.log', text: 'hello' }, { name: '  ', text: 'no name' }, { name: 'ünï.txt', text: 'çé' }] }) }
      })
    })
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('done'))
    const order = r.svc.orders(app.id)[0]
    const events = r.svc.events(app.id, order.id)
    const artifacts = events.filter((e) => e.kind === 'artifact')
    expect(artifacts.map((e) => e.data)).toEqual([
      { name: 'build.log', sha256: sha256Hex('hello'), bytes: 5 },
      { name: 'ünï.txt', sha256: sha256Hex('çé'), bytes: 4 }
    ])
    expect(r.db.factoryBlob(sha256Hex('hello'))).toBe('hello')
    expect(r.db.factoryBlob(sha256Hex('çé'))).toBe('çé')
    const buildPass = events.findIndex((e) => e.kind === 'pass' && e.data.station === 'build')
    expect(events.findIndex((e) => e.kind === 'artifact')).toBeLessThan(buildPass)
    // An artifact moves nothing.
    expect(foldLine(ORDER_LINE, lineEvents(events) as never)).toEqual(order.position)
  })

  const verifyWith = (evidence: unknown): Partial<StationRunners['order']> => ({ verify: async () => ({ outcome: 'pass', commit, evidence: evidence as never }) })

  it('stores valid evidence as the station’s own fields, flat in its pass event', async () => {
    const evidence = {
      results: [{ id: 'S1', outcome: 'partly', commit, variations: { total: 3, passed: 3 }, size: { asked: '50,000 rows', tested: '10,000 rows' } }],
      checks: [{ name: 'lint', outcome: 'skipped', ms: 5 }],
      frozen: { ok: true, violations: [] },
      dependencies: { added: [], allowed: [] },
      howToTry: 'npm start',
      notVerified: ['Windows installer']
    }
    const r = await rig({ stations: stations({ app: shapeOf('One'), order: verifyWith(evidence) }) })
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('done'))
    const pass = r.svc.events(app.id, r.svc.orders(app.id)[0].id).find((e) => e.kind === 'pass' && e.data.station === 'verify')
    expect(Object.keys(pass!.data).sort()).toEqual(['checks', 'commit', 'dependencies', 'frozen', 'howToTry', 'notVerified', 'results', 'station'])
    expect(pass!.data).toMatchObject(evidence)
  })

  it('fails the station on evidence it may not record, instead of dropping it silently, and stores none of it', async () => {
    const r = await rig({ stations: stations({ app: shapeOf('One'), order: verifyWith({ station: 'review', packet: 'p', howToTry: 'x', findings: [] }) }) })
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('blocked'))
    const events = r.svc.events(app.id, r.svc.orders(app.id)[0].id)
    expect(events.filter((e) => e.kind === 'pass' && e.data.station === 'verify')).toHaveLength(0)
    const reason = String(events.find((e) => e.kind === 'fail')?.data.reason)
    expect(reason).toMatch(/verify station gave evidence that can’t be used/)
    for (const key of ['station', 'packet', 'findings']) expect(reason).toContain(`“${key}”`)
  })

  it('a fail keeps its own reason and drops evidence it can not use', async () => {
    const r = await rig({
      stations: stations({ app: shapeOf('One'), order: { review: async () => ({ outcome: 'fail', reason: 'Broke the cart.', evidence: { findings: [{ severity: 'bad', text: 'x' }] } as never }) } })
    })
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(r.svc.events(app.id, r.svc.orders(app.id)[0].id).some((e) => e.kind === 'fail')).toBe(true))
    const fail = r.svc.events(app.id, r.svc.orders(app.id)[0].id).find((e) => e.kind === 'fail')!
    expect(fail.data.reason).toMatch(/^Broke the cart\. \(Its evidence was dropped: findings\[0\]\.severity is missing or isn’t valid\.\)/)
    expect(fail.data.findings).toBeUndefined()
  })
})

describe('what a station is told', () => {
  it('gives the station its attempt, why the line came back to it, and whether it was cut off', async () => {
    let verifies = 0
    const builds: StationContext[] = []
    const r = await rig({
      stations: stations({
        app: shapeOf('One'),
        order: {
          build: async (ctx) => {
            builds.push(ctx)
            return { outcome: 'pass' }
          },
          verify: async () => (verifies++ === 0 ? { outcome: 'fail', reason: 'The cart test failed.' } : { outcome: 'pass' })
        }
      })
    })
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('done'))
    expect(builds.map((c) => [c.attempt, c.feedback, c.recovered])).toEqual([[1, undefined, false], [2, 'The cart test failed.', false]])
    expect(builds[0].order?.seq).toBe(1)
    expect(builds[0].app.name).toBe('acme')
    expect(builds[0].signal.aborted).toBe(false)
  })

  it('keeps the reasons Tests failed for out of Build, which hears only its own, Verify and a send-back note', async () => {
    let tests = 0
    const builds: StationContext[] = []
    const r = await rig({
      stations: stations({
        app: shapeOf('One'),
        order: {
          tests: async () => (tests++ === 0 ? { outcome: 'fail', reason: 'The tests did not compile.' } : { outcome: 'pass' }),
          build: async (ctx) => (builds.push(ctx), { outcome: 'pass' })
        }
      })
    })
    const app = await start(r)
    await approveApp(r, app.id)
    await approveOrder(r, app.id, 1)
    await waitFor(() => expect(orderPos(r, app.id, 1)?.status).toBe('done'))
    expect(r.svc.events(app.id, r.svc.orders(app.id)[0].id).some((e) => e.kind === 'fail' && e.data.station === 'tests')).toBe(true)
    expect(builds.map((c) => c.feedback)).toEqual([undefined])
  })

  it('says it was recovered when Foreman stopped while the station ran', async () => {
    const first = await rig({ stations: stations({ app: shapeOf('One'), order: { build: hangs } }) })
    const app = await start(first)
    await approveApp(first, app.id)
    await approveOrder(first, app.id, 1)
    const order = first.svc.orders(app.id)[0]
    await waitFor(() => expect(first.svc.events(app.id, order.id).some((e) => e.kind === 'station-start' && e.data.station === 'build')).toBe(true))
    first.db.close()
    const seen: StationContext[] = []
    const second = await rig({ file: first.file, base: first.base, stations: stations({ order: { build: async (ctx) => (seen.push(ctx), { outcome: 'pass' }) } }) })
    await second.svc.start()
    await waitFor(() => expect(second.svc.orders(app.id)[0].position.status).toBe('done'))
    expect(seen.map((c) => [c.recovered, c.attempt])).toEqual([[true, 1]])
  })
})

describe('a month-1 app', () => {
  it('has the packet fields it always had, and nothing else, so its hash does not change', async () => {
    const r = await rig()
    const app = await start(r)
    await waitFor(() => atApprove(r.svc.app(app.id)?.position))
    const appPacket = r.svc.appPacket(app.id)
    expect(Object.keys(appPacket.packet).sort()).toEqual(['kind', 'limitCents', 'line', 'orders', 'plan', 'profile', 'target'])
    expect(appPacket.hash).toBe(sha256Hex(appPacket.text))
    expect(appPacket.hash).toBe(APP_PACKET_HASH)
    await approveApp(r, app.id)
    await waitFor(() => atApprove(orderPos(r, app.id, 1)))
    const order = r.svc.orders(app.id)[0]
    expect(Object.keys(r.svc.orderPacket(order.id).packet).sort()).toEqual(['appId', 'kind', 'line', 'profile', 'scenarios', 'seq', 'title'])
  })

  // The web profile went to version 2 in month 2 (K1), so a new app's packet hashes differently (APP_PACKET_HASH above). An
  // app month 1 stored, pinned to version 1 and waiting with month 1's hash, must keep that exact hash and be approvable by it.
  it('pinned to the web profile v1 keeps month 1’s exact packet hash, and is approved by it', async () => {
    const MONTH_1_HASH = '9e80260e7da6e72ded6d7cfdf50796880b702e11b01076a7057f43797ff7d92c'
    const r = await rig()
    const app = await start(r)
    await waitFor(() => atApprove(r.svc.app(app.id)?.position))
    const now = r.svc.app(app.id)!
    // The row as month 1 wrote it: the v1 pin, and the hash month 1 put on the waiting approval.
    const stored: FactoryApp = { ...now, profile: { name: 'web', version: 1, fingerprint: 'f'.repeat(64) }, position: { ...now.position, packetHash: MONTH_1_HASH } }
    r.db.putFactoryApp(stored, '', appPhase(stored.position, r.svc.orders(app.id)))
    expect(r.svc.appPacket(app.id).packet.profile).toEqual({ name: 'web', version: 1 })
    expect(r.svc.appPacket(app.id).hash).toBe(MONTH_1_HASH)
    await r.svc.approve({ appId: app.id }, MONTH_1_HASH)
    await waitFor(() => expect(r.svc.app(app.id)?.position.status).toBe('done'))
    // The pin stays v1: nothing re-pins a stored app to the profile of the day.
    expect(r.svc.app(app.id)?.profile).toMatchObject({ name: 'web', version: 1 })
  })
})
