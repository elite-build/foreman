// The software factory's service (src/main/factory.ts) on a real database: create's rules, the lines driven by stub
// stations, approvals by packet hash, stop, spend, tries, crash recovery and the append-only record.
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ForemanDb, SCHEMA_VERSION } from '../src/main/db'
import { FactoryService, STUB_STATIONS, sha256Hex, type StationRunners } from '../src/main/factory'
import {
  APP_LINE,
  ORDER_LINE,
  appPhase,
  currentOrder,
  LINE_KINDS,
  foldLine,
  needsYou,
  type FactoryEvent,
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

async function rig(over: { file?: string; base?: string; stations?: StationRunners; enabled?: () => boolean; sandboxReady?: () => Promise<string | null>; sweep?: () => Promise<void>; now?: () => number } = {}) {
  const base = over.base ?? (await tempDir('foreman-factory-'))
  const file = over.file ?? path.join(base, 'foreman.db')
  const db = new ForemanDb(file)
  opened.push(db)
  const svc = new FactoryService({ db: () => db, enabled: over.enabled ?? (() => true), ...(over.stations ? { stations: over.stations } : {}), ...(over.sandboxReady ? { sandboxReady: over.sandboxReady } : {}), ...(over.sweep ? { sweep: over.sweep } : {}), ...(over.now ? { now: over.now } : {}) })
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
      ['target', { folder: folder('x6'), plan: r.plan, target: 'ios' }, 'invalid', 'web, auto'],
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
    expect(waiting.profile).toMatchObject({ name: 'web', version: 1 })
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
    expect(names(r.db, 'table')).toEqual(['factory_apps', 'factory_events', 'factory_orders'])
    expect(names(r.db, 'trigger')).toEqual(['factory_events_no_delete', 'factory_events_no_update'])
    r.db.db.exec('DROP TRIGGER factory_events_no_update; DROP TRIGGER factory_events_no_delete; DROP TABLE factory_events; DROP TABLE factory_orders; DROP TABLE factory_apps;')
    r.db.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`)
    r.db.close()
    const upgraded = new ForemanDb(r.file)
    opened.push(upgraded)
    expect(names(upgraded, 'table')).toEqual(['factory_apps', 'factory_events', 'factory_orders'])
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

  it('does not hold the app line, which runs no container', async () => {
    const r = await rig({ sandboxReady: async () => 'not ready' })
    const app = await start(r)
    await waitFor(() => atApprove(r.svc.app(app.id)?.position))
    expect(r.svc.app(app.id)?.position.status).toBe('waiting')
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

  it('never holds the app line, which runs no container', async () => {
    const r = await rig({ sandboxReady: async () => 'not ready' })
    const app = await start(r)
    await waitFor(() => atApprove(r.svc.app(app.id)?.position))
    await approveApp(r, app.id)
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
