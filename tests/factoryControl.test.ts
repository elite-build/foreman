// The factory's controls on the service (src/main/factory.ts, C1): answers and the approve question check, the kill
// switch, pause and resume, budgets, send-back and reopen, new work orders, discard and review notes. Real database, stub
// or scripted stations.
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ForemanDb } from '../src/main/db'
import { FactoryService, STUB_STATIONS, type FactoryHost, type StationContext, type StationResult, type StationRunners } from '../src/main/factory'
import { HALTED_SETTING } from '../src/main/factoryStations/kit'
import { LINE_KINDS, foldLine, ORDER_LINE, APP_LINE, type FactoryApp, type FactoryOrder, type FactoryQuestion, type LineEvent, type OrderSpec } from '../src/shared/factory'
import { tempDir, waitFor } from './helpers'

const opened: ForemanDb[] = []
const services: FactoryService[] = []
afterEach(() => {
  for (const s of services.splice(0)) s.close()
  for (const db of opened.splice(0)) db.close()
  vi.restoreAllMocks()
})

const spec = (title: string): OrderSpec => ({ title, scenarios: [{ id: 'S1', kind: 'new', text: `${title}: it works.` }] })
const QUESTIONS: FactoryQuestion[] = [
  { id: 'Q1', text: 'Who signs in?', recommended: 'Anyone with an email' },
  { id: 'Q2', text: 'Which database?', recommended: 'SQLite' }
]
const FILES = { spec: 'a'.repeat(64), features: 'b'.repeat(64), target: 'c'.repeat(64), changes: 'd'.repeat(64) }

// Shape asks the two questions (and gives the orders); every other station is the stub.
function asking(...titles: string[]): StationRunners {
  return {
    app: {
      ...STUB_STATIONS.app,
      shape: async () => ({ outcome: 'pass', target: 'web', orders: titles.map(spec), app: { shape: { files: FILES, questions: QUESTIONS, planCoverage: [] } } })
    },
    order: { ...STUB_STATIONS.order }
  }
}
const stubs = (over: Partial<StationRunners['order']> = {}, app: Partial<StationRunners['app']> = {}): StationRunners => ({
  app: { ...STUB_STATIONS.app, ...app },
  order: { ...STUB_STATIONS.order, ...over }
})
// A station that stays until the line aborts it, then gives its result (which the line drops).
const staysUntilAborted =
  (starts: { n: number }): ((ctx: StationContext) => Promise<StationResult>) =>
  (ctx) =>
    new Promise((resolve) => {
      starts.n++
      ctx.signal.addEventListener('abort', () => resolve({ outcome: 'pass' }))
    })

async function rig(over: { stations?: StationRunners; host?: Partial<FactoryHost>; base?: string } = {}) {
  const base = over.base ?? (await tempDir('foreman-factory-control-'))
  const db = new ForemanDb(path.join(base, 'foreman.db'))
  opened.push(db)
  const svc = new FactoryService({ db: () => db, enabled: () => true, ...(over.stations ? { stations: over.stations } : {}), ...over.host })
  services.push(svc)
  const plan = path.join(base, 'plan.md')
  await writeFile(plan, '# Acme\n\nA tiny app.\n')
  return { base, db, svc, plan }
}
type Rig = Awaited<ReturnType<typeof rig>>

const start = (r: Rig, name = 'acme', over: { turnLimit?: number; limitCents?: number } = {}) => r.svc.create({ folder: path.join(r.base, name), plan: r.plan, ...over })
const orderOf = (r: Rig, app: FactoryApp, seq: number): FactoryOrder => r.svc.orders(app.id).find((o) => o.seq === seq) as FactoryOrder
const appOf = (r: Rig, app: FactoryApp): FactoryApp => r.svc.app(app.id) as FactoryApp
const atApprove = (p: { status: string; station: string } | undefined) => expect(p).toMatchObject({ status: 'waiting', station: 'approve' })
const kinds = (r: Rig, app: FactoryApp, order?: FactoryOrder) => r.svc.events(app.id, order ? order.id : undefined).map((e) => e.kind)

async function waitApp(r: Rig, app: FactoryApp) {
  await waitFor(() => atApprove(appOf(r, app).position))
}
async function approveApp(r: Rig, app: FactoryApp) {
  await waitApp(r, app)
  await r.svc.approve({ appId: app.id }, r.svc.appPacket(app.id).hash)
}
async function approveOrder(r: Rig, app: FactoryApp, seq: number) {
  await waitFor(() => atApprove(orderOf(r, app, seq)?.position))
  const order = orderOf(r, app, seq)
  await r.svc.approve({ appId: app.id, orderId: order.id }, r.svc.orderPacket(order.id).hash)
}
const doneApp = (r: Rig, app: FactoryApp) => waitFor(() => expect(appOf(r, app).position.status).toBe('done'))

describe('answers and the approve question check', () => {
  it('refuses to approve while a question has no answer, and says what to run', async () => {
    const r = await rig({ stations: asking('One') })
    const app = await start(r)
    await waitApp(r, app)
    const err = await r.svc.approve({ appId: app.id }, r.svc.appPacket(app.id).hash).catch((e: unknown) => e as Error)
    expect(err).toMatchObject({ code: 'refused', message: 'Answer Shape’s questions first: `foreman factory answer acme --accept-recommended`', hint: expect.stringContaining('Q1, Q2') })
    atApprove(appOf(r, app).position)
    // Still the hash that decides, once they are answered.
    await r.svc.answer(app.id, { acceptRecommended: true })
    await expect(r.svc.approve({ appId: app.id }, r.svc.appPacket(app.id).hash)).resolves.toBeUndefined()
  })

  it('records the answers, re-packets the waiting approval and leaves the old hash approving nothing', async () => {
    const r = await rig({ stations: asking('One') })
    const app = await start(r)
    await waitApp(r, app)
    const before = r.svc.appPacket(app.id).hash
    expect(appOf(r, app).position.packetHash).toBe(before)
    const done = await r.svc.answer(app.id, { acceptRecommended: true, answers: { Q2: 'Postgres' } })
    expect(done).toMatchObject({ answered: ['Q1', 'Q2'], open: [] })
    const after = appOf(r, app)
    expect(after.answers).toMatchObject({ Q1: { text: 'Anyone with an email', recommended: true }, Q2: { text: 'Postgres', recommended: false } })
    expect(after.answers?.Q1.at).toMatch(/^\d{4}-/)
    expect(r.svc.appPacket(app.id).packet).toMatchObject({ answers: { Q1: { text: 'Anyone with an email', recommended: true }, Q2: { text: 'Postgres', recommended: false } }, files: FILES })
    expect(after.position.packetHash).toBe(done.hash)
    expect(done.hash).toBe(r.svc.appPacket(app.id).hash)
    expect(done.hash).not.toBe(before)
    const events = r.svc.events(app.id)
    expect(events.map((e) => e.kind).slice(-2)).toEqual(['answers', 'repacket'])
    expect(events.at(-2)?.data).toEqual({ answers: { Q1: { text: 'Anyone with an email', recommended: true }, Q2: { text: 'Postgres', recommended: false } } })
    // The old hash no longer approves, and the record folds to where the row is.
    await expect(r.svc.approve({ appId: app.id }, before)).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('has changed') })
    const line = r.svc.events(app.id, null).filter((e) => LINE_KINDS.has(e.kind)).map((e) => ({ kind: e.kind, ...e.data }) as LineEvent<string>)
    expect(foldLine(APP_LINE, line as never)).toEqual(appOf(r, app).position)
  })

  it('answers some questions and leaves the rest open; a later answer replaces an earlier one', async () => {
    const r = await rig({ stations: asking('One') })
    const app = await start(r)
    await waitApp(r, app)
    const first = await r.svc.answer(app.id, { answers: { Q1: '  Nobody  ' } })
    expect(first).toMatchObject({ answered: ['Q1'], open: ['Q2'] })
    expect(appOf(r, app).answers?.Q1.text).toBe('Nobody')
    await expect(r.svc.approve({ appId: app.id }, r.svc.appPacket(app.id).hash)).rejects.toMatchObject({ code: 'refused' })
    // Accepting the recommendations keeps what you said.
    const second = await r.svc.answer(app.id, { acceptRecommended: true })
    expect(second).toMatchObject({ answered: ['Q2'], open: [] })
    expect(appOf(r, app).answers?.Q1.text).toBe('Nobody')
    await r.svc.answer(app.id, { answers: { Q1: 'Anyone with an email' } })
    expect(appOf(r, app).answers?.Q1).toMatchObject({ text: 'Anyone with an email', recommended: true })
  })

  it('refuses an unknown question, an empty answer and no answer at all, and saves nothing', async () => {
    const r = await rig({ stations: asking('One') })
    const app = await start(r)
    await waitApp(r, app)
    const count = r.svc.events(app.id).length
    await expect(r.svc.answer(app.id, { acceptRecommended: true, answers: { Q1: 'x', Q9: 'y' } })).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('Q9'), hint: expect.stringContaining('Q1, Q2') })
    await expect(r.svc.answer(app.id, { answers: { Q1: '   ' } })).rejects.toMatchObject({ code: 'invalid' })
    await expect(r.svc.answer(app.id, {})).rejects.toMatchObject({ code: 'invalid' })
    expect(r.svc.events(app.id).length).toBe(count)
    expect(appOf(r, app).answers).toBeUndefined()
  })

  it('refuses when the app does not wait at its approval, and an app that asked nothing approves as before', async () => {
    const r = await rig({ stations: stubs({}, { shape: () => new Promise<never>(() => undefined) }) })
    const app = await start(r)
    await waitFor(() => expect(appOf(r, app).position.status).toBe('running'))
    await expect(r.svc.answer(app.id, { acceptRecommended: true })).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('isn’t waiting for your approval') })
    const plain = await rig()
    const other = await start(plain)
    await approveApp(plain, other)
    await doneApp(plain, other)
  })
})

describe('the kill switch', () => {
  it('stops the running station, holds every line at its gate, records it on each live app and keeps it stored', async () => {
    const starts = { n: 0 }
    const r = await rig({ stations: stubs({ spec: staysUntilAborted(starts) }) })
    const app = await start(r)
    const idle = await start(r, 'idle')
    await approveApp(r, app)
    await waitFor(() => expect(starts.n).toBe(1))
    const done = await r.svc.halt('Checking the bill')
    expect(done).toMatchObject({ reason: 'Checking the bill', aborted: 1 })
    expect(r.db.factorySetting(HALTED_SETTING)).toMatchObject({ reason: 'Checking the bill' })
    expect(r.svc.halted()).toBe('Checking the bill')
    await waitFor(() => expect(r.svc.holdOfOrder(orderOf(r, app, 1).id)).toEqual({ gate: 'halted', reason: 'Checking the bill' }))
    expect(kinds(r, app)).toContain('halted')
    expect(kinds(r, idle)).toContain('halted')
    expect(r.svc.events(app.id).filter((e) => e.kind === 'halted')[0].data).toEqual({ reason: 'Checking the bill' })
    // The order is where it was: running at spec, its station started and not finished.
    expect(orderOf(r, app, 1).position).toMatchObject({ station: 'spec', status: 'running' })
    // A new app is held at admission too.
    const late = await start(r, 'late')
    await waitFor(() => expect(r.svc.holdOfApp(late.id)).toMatchObject({ gate: 'halted' }))
  })

  it('goes on after unhalt, running the station again as recovered, and records it', async () => {
    const seen: boolean[] = []
    const starts = { n: 0 }
    const r = await rig({
      stations: stubs({
        spec: (ctx) => {
          seen.push(ctx.recovered)
          return seen.length === 1 ? staysUntilAborted(starts)(ctx) : Promise.resolve({ outcome: 'pass' })
        }
      })
    })
    const app = await start(r)
    await approveApp(r, app)
    await waitFor(() => expect(starts.n).toBe(1))
    await r.svc.halt('x')
    await waitFor(() => expect(r.svc.holdOfOrder(orderOf(r, app, 1).id)).toBeDefined())
    expect(await r.svc.unhalt()).toBe(true)
    expect(r.db.factorySetting(HALTED_SETTING)).toBeNull()
    expect(r.svc.halted()).toBeNull()
    await waitFor(() => atApprove(orderOf(r, app, 1).position))
    expect(seen).toEqual([false, true])
    expect(kinds(r, app)).toContain('unhalted')
  })

  it('halts and unhalts again without trouble, and says when it was not halted', async () => {
    const r = await rig()
    expect(await r.svc.unhalt()).toBe(false)
    await r.svc.halt()
    expect(r.svc.halted()).toBe('')
    await r.svc.halt('second reason')
    expect(r.svc.halted()).toBe('second reason')
    expect(await r.svc.unhalt()).toBe(true)
    expect(await r.svc.unhalt()).toBe(false)
  })

  it('uses the same settings key the station kit reads', () => {
    expect(HALTED_SETTING).toBe('halted')
  })

  it('is still in force after a restart', async () => {
    const r = await rig()
    await r.svc.halt('overnight')
    const again = new FactoryService({ db: () => r.db, enabled: () => true })
    services.push(again)
    expect(again.halted()).toBe('overnight')
  })
})

describe('pause and resume', () => {
  it('pauses a running order, stops its station and runs it again on resume', async () => {
    const starts = { n: 0 }
    let release = false
    const r = await rig({ stations: stubs({ build: (ctx) => (release ? Promise.resolve({ outcome: 'pass' }) : staysUntilAborted(starts)(ctx)) }) })
    const app = await start(r)
    await approveApp(r, app)
    await approveOrder(r, app, 1)
    await waitFor(() => expect(starts.n).toBe(1))
    const order = orderOf(r, app, 1)
    await r.svc.pause({ appId: app.id, orderId: order.id })
    expect(orderOf(r, app, 1).position).toMatchObject({ status: 'paused', station: 'build', reason: 'Paused by you.' })
    await r.svc.idle(app.id)
    expect(orderOf(r, app, 1).position.status).toBe('paused')
    release = true
    await r.svc.resume({ appId: app.id, orderId: order.id })
    await waitFor(() => expect(orderOf(r, app, 1).position.status).toBe('done'))
    expect(kinds(r, app, order)).toEqual(expect.arrayContaining(['pause', 'resume']))
  })

  it('pauses an app by its current work order once the app line is done, and an app line that is going by itself', async () => {
    const starts = { n: 0 }
    const r = await rig({ stations: stubs({ spec: staysUntilAborted(starts) }) })
    const app = await start(r)
    await approveApp(r, app)
    await waitFor(() => expect(starts.n).toBe(1))
    const paused = await r.svc.pause({ appId: app.id })
    expect(paused.orderId).toBe(orderOf(r, app, 1).id)
    expect(orderOf(r, app, 1).position.status).toBe('paused')
    expect(appOf(r, app).position.status).toBe('done')
    await expect(r.svc.pause({ appId: app.id })).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('Nothing of acme is going to pause') })

    const hung = await rig({ stations: stubs({}, { shape: () => new Promise<never>(() => undefined) }) })
    const second = await start(hung)
    await waitFor(() => expect(appOf(hung, second).position.status).toBe('running'))
    expect(await hung.svc.pause({ appId: second.id })).toEqual({})
    expect(appOf(hung, second).position).toMatchObject({ status: 'paused', station: 'shape' })
    const resumed = await hung.svc.resume({ appId: second.id })
    expect(resumed).toMatchObject({ line: true, orderIds: [] })
    expect(appOf(hung, second).position.status).toBe('running')
  })

  it('pauses a line waiting for you, and gives the packet back on resume', async () => {
    const r = await rig({ stations: asking('One') })
    const app = await start(r)
    await waitApp(r, app)
    await r.svc.answer(app.id, { acceptRecommended: true })
    await r.svc.pause({ appId: app.id })
    expect(appOf(r, app).position.status).toBe('paused')
    await r.svc.resume({ appId: app.id })
    atApprove(appOf(r, app).position)
    expect(appOf(r, app).position.packetHash).toBe(r.svc.appPacket(app.id).hash)
    await r.svc.approve({ appId: app.id }, r.svc.appPacket(app.id).hash)
  })

  it('resumes a blocked order with its tries back at zero, and keeps the history', async () => {
    let fails = true
    const r = await rig({ stations: stubs({ build: async () => (fails ? { outcome: 'fail', reason: 'red' } : { outcome: 'pass' }) }) })
    const app = await start(r)
    await approveApp(r, app)
    await approveOrder(r, app, 1)
    await waitFor(() => expect(orderOf(r, app, 1).position.status).toBe('blocked'))
    expect(orderOf(r, app, 1).position.tries.build).toBe(3)
    expect(orderOf(r, app, 1).reopenWhen).toBeDefined()
    fails = false
    const order = orderOf(r, app, 1)
    await r.svc.resume({ appId: app.id, orderId: order.id })
    await waitFor(() => expect(orderOf(r, app, 1).position.status).toBe('done'))
    expect(kinds(r, app, order).filter((k) => k === 'fail')).toHaveLength(3)
    expect(orderOf(r, app, 1).reopenWhen).toBeUndefined()
  })

  it('resumes an app by its stopped line and every stopped work order, and refuses when nothing is resumable', async () => {
    const r = await rig({ stations: asking('One', 'Two') })
    const app = await start(r)
    await waitApp(r, app)
    await r.svc.answer(app.id, { acceptRecommended: true })
    await r.svc.approve({ appId: app.id }, r.svc.appPacket(app.id).hash)
    await doneApp(r, app)
    await waitFor(() => atApprove(orderOf(r, app, 1)?.position))
    await expect(r.svc.resume({ appId: app.id })).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('Nothing of acme is paused, blocked or stopped') })
    await r.svc.stop({ appId: app.id })
    expect(orderOf(r, app, 1).position.status).toBe('stopped')
    expect(orderOf(r, app, 2).position.status).toBe('stopped')
    const done = await r.svc.resume({ appId: app.id })
    expect(done.orderIds).toHaveLength(2)
    expect(orderOf(r, app, 1).position.status).toBe('waiting')
    expect(orderOf(r, app, 1).position.packetHash).toBe(r.svc.orderPacket(orderOf(r, app, 1).id).hash)
    // A running line can't be resumed, with the line's own words.
    await expect(r.svc.resume({ appId: app.id, orderId: orderOf(r, app, 2).id })).rejects.toMatchObject({ code: 'refused' })
  })

  it('stops waiting for the plan’s usage limit reset when you resume by hand', async () => {
    const timers: { run: () => void; cancelled: boolean }[] = []
    const now = Date.parse('2030-01-01T12:00:00Z')
    let limited = true
    const r = await rig({
      stations: stubs({ spec: async () => (limited ? { outcome: 'usage-limit', resetsAt: '2030-01-01T14:00:00Z' } : { outcome: 'pass' }) }),
      host: { now: () => now, timer: (run) => { const t = { run, cancelled: false }; timers.push(t); return () => void (t.cancelled = true) } }
    })
    const app = await start(r)
    await approveApp(r, app)
    await waitFor(() => expect(orderOf(r, app, 1).position.status).toBe('paused'))
    expect(orderOf(r, app, 1).pausedFor).toMatchObject({ usageLimit: true })
    limited = false
    await r.svc.resume({ appId: app.id, orderId: orderOf(r, app, 1).id })
    expect(timers.some((t) => t.cancelled)).toBe(true)
    expect(orderOf(r, app, 1).pausedFor).toBeUndefined()
    await waitFor(() => atApprove(orderOf(r, app, 1).position))
  })
})

describe('budgets', () => {
  it('raises an app’s turn limit and an order’s, as a record, and never lowers it', async () => {
    const r = await rig()
    const app = await start(r, 'acme', { turnLimit: 100 })
    await approveApp(r, app)
    await waitFor(() => expect(r.svc.orders(app.id)).toHaveLength(1))
    expect(await r.svc.budget({ appId: app.id }, { turns: 200 })).toEqual({ unit: 'turns', from: 100, to: 200 })
    expect(appOf(r, app)).toMatchObject({ turnLimit: 200, turnsUsed: 0 })
    const order = orderOf(r, app, 1)
    expect(await r.svc.budget({ appId: app.id, orderId: order.id }, { turns: 500 })).toEqual({ unit: 'turns', from: 300, to: 500 })
    expect(orderOf(r, app, 1).turnLimit).toBe(500)
    const raised = r.svc.events(app.id).filter((e) => e.kind === 'budget-raised')
    expect(raised.map((e) => [e.orderId, e.data])).toEqual([
      [null, { unit: 'turns', from: 100, to: 200 }],
      [order.id, { unit: 'turns', from: 300, to: 500 }]
    ])
    await expect(r.svc.budget({ appId: app.id }, { turns: 200 })).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('only goes up') })
    await expect(r.svc.budget({ appId: app.id }, { turns: 150 })).rejects.toMatchObject({ code: 'invalid' })
    await expect(r.svc.budget({ appId: app.id }, { turns: 0.5 })).rejects.toMatchObject({ code: 'invalid' })
    await expect(r.svc.budget({ appId: app.id }, {})).rejects.toMatchObject({ code: 'invalid' })
    await expect(r.svc.budget({ appId: app.id }, { turns: 300, cents: 5000 })).rejects.toMatchObject({ code: 'invalid' })
    expect(appOf(r, app).turnLimit).toBe(200)
  })

  it('raises an app’s dollars, refuses them on an order, and re-packets an approval that carries the budget', async () => {
    const r = await rig()
    const app = await start(r, 'acme', { limitCents: 1000 })
    await waitApp(r, app)
    const before = r.svc.appPacket(app.id).hash
    expect(await r.svc.budget({ appId: app.id }, { cents: 4000 })).toEqual({ unit: 'cents', from: 1000, to: 4000 })
    expect(appOf(r, app).limitCents).toBe(4000)
    expect(appOf(r, app).position.packetHash).toBe(r.svc.appPacket(app.id).hash)
    expect(r.svc.appPacket(app.id).hash).not.toBe(before)
    await expect(r.svc.approve({ appId: app.id }, before)).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('has changed') })
    await r.svc.approve({ appId: app.id }, r.svc.appPacket(app.id).hash)
    await waitFor(() => expect(r.svc.orders(app.id)).toHaveLength(1))
    await expect(r.svc.budget({ appId: app.id, orderId: orderOf(r, app, 1).id }, { cents: 9000 })).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('no dollar limit') })
  })

  it('re-packets a work order waiting for approval when its turn limit rises', async () => {
    const r = await rig()
    const app = await start(r, 'acme', { turnLimit: 100 })
    await approveApp(r, app)
    await waitFor(() => atApprove(orderOf(r, app, 1)?.position))
    const order = orderOf(r, app, 1)
    const before = r.svc.orderPacket(order.id).hash
    await r.svc.budget({ appId: app.id, orderId: order.id }, { turns: 900 })
    expect(r.svc.orderPacket(order.id).hash).not.toBe(before)
    expect(orderOf(r, app, 1).position.packetHash).toBe(r.svc.orderPacket(order.id).hash)
    await r.svc.approve({ appId: app.id, orderId: order.id }, r.svc.orderPacket(order.id).hash)
  })

  it('leaves a line that paused at the old limit paused, until it is resumed', async () => {
    const r = await rig({ stations: stubs({ spec: async () => ({ outcome: 'pass' }) }) })
    const app = await start(r, 'acme', { turnLimit: 100 })
    await approveApp(r, app)
    await waitFor(() => atApprove(orderOf(r, app, 1)?.position))
    const order = orderOf(r, app, 1)
    await r.svc.approve({ appId: app.id, orderId: order.id }, r.svc.orderPacket(order.id).hash)
    await doneOrder(r, app, 1)
    await r.svc.budget({ appId: app.id, orderId: order.id }, { turns: 400 })
    expect(orderOf(r, app, 1).position.status).toBe('done')
  })
})
const doneOrder = (r: Rig, app: FactoryApp, seq: number) => waitFor(() => expect(orderOf(r, app, seq).position.status).toBe('done'))

describe('send-back and reopen', () => {
  it('sends an app waiting at its approval back to Shape with the note as its feedback', async () => {
    const feedback: (string | undefined)[] = []
    const r = await rig({
      stations: {
        app: {
          ...STUB_STATIONS.app,
          shape: async (ctx) => {
            feedback.push(ctx.feedback)
            return { outcome: 'pass', target: 'web', orders: [spec('One')], app: { shape: { files: FILES, questions: QUESTIONS, planCoverage: [] } } }
          }
        },
        order: { ...STUB_STATIONS.order }
      }
    })
    const app = await start(r)
    await waitApp(r, app)
    expect(await r.svc.sendBack({ appId: app.id }, '  Add an admin page  ')).toEqual({ to: 'shape', reopened: false })
    await waitFor(() => expect(feedback).toHaveLength(2))
    expect(feedback).toEqual([undefined, 'Add an admin page'])
    await waitApp(r, app)
    expect(r.svc.events(app.id).find((e) => e.kind === 'send-back')?.data).toMatchObject({ station: 'approve', note: 'Add an admin page', via: 'cli' })
  })

  it('sends an order waiting at its approval back to Spec, and reopens a done one at Build', async () => {
    const seen: Record<string, (string | undefined)[]> = { spec: [], build: [] }
    const r = await rig({
      stations: stubs({
        spec: async (ctx) => (seen.spec.push(ctx.feedback), { outcome: 'pass' }),
        build: async (ctx) => (seen.build.push(ctx.feedback), { outcome: 'pass' })
      })
    })
    const app = await start(r)
    await approveApp(r, app)
    await waitFor(() => atApprove(orderOf(r, app, 1)?.position))
    const order = orderOf(r, app, 1)
    expect(await r.svc.sendBack({ appId: app.id, orderId: order.id }, 'Too vague')).toEqual({ to: 'spec', reopened: false })
    await waitFor(() => expect(seen.spec).toEqual([undefined, 'Too vague']))
    await approveOrder(r, app, 1)
    await doneOrder(r, app, 1)
    await doneApp(r, app)
    expect(await r.svc.sendBack({ appId: app.id, orderId: order.id }, 'It forgets the empty state')).toEqual({ to: 'build', reopened: true })
    await waitFor(() => expect(seen.build.at(-1)).toBe('It forgets the empty state'))
    await doneOrder(r, app, 1)
    const events = r.svc.events(app.id, order.id)
    expect(events.find((e) => e.kind === 'reopen')?.data).toMatchObject({ to: 'build', note: 'It forgets the empty state' })
    const line = events.filter((e) => LINE_KINDS.has(e.kind)).map((e) => ({ kind: e.kind, ...e.data }) as LineEvent<string>)
    expect(foldLine(ORDER_LINE, line as never)).toEqual(orderOf(r, app, 1).position)
  })

  it('refuses anything else, an empty note and a note that is too long', async () => {
    const r = await rig({ stations: asking('One') })
    const app = await start(r)
    await waitApp(r, app)
    await expect(r.svc.sendBack({ appId: app.id }, '   ')).rejects.toMatchObject({ code: 'invalid' })
    await expect(r.svc.sendBack({ appId: app.id }, 'x'.repeat(4001))).rejects.toMatchObject({ code: 'invalid' })
    await r.svc.answer(app.id, { acceptRecommended: true })
    await r.svc.approve({ appId: app.id }, r.svc.appPacket(app.id).hash)
    await doneApp(r, app)
    // An app past its approval has nothing to send back.
    await expect(r.svc.sendBack({ appId: app.id }, 'again')).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('doesn’t wait for approval') })
    await waitFor(() => atApprove(orderOf(r, app, 1)?.position))
    // An order that is waiting at approval is fine; one that is running is not (here: after sending it back it runs spec).
    const order = orderOf(r, app, 1)
    await r.svc.approve({ appId: app.id, orderId: order.id }, r.svc.orderPacket(order.id).hash)
    await doneOrder(r, app, 1)
    await r.svc.sendBack({ appId: app.id, orderId: order.id }, 'again')
    await expect(r.svc.sendBack({ appId: app.id, orderId: order.id }, 'again')).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('neither waits for approval nor is done') })
  })
})

describe('new work orders', () => {
  it('adds an order from a requirement once the app line is done; it goes to Spec and then waits for you', async () => {
    const r = await rig()
    const app = await start(r)
    await expect(r.svc.addOrder(app.id, 'Export as CSV')).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('once Shape') })
    await approveApp(r, app)
    await waitFor(() => atApprove(orderOf(r, app, 1)?.position))
    await approveOrder(r, app, 1)
    await doneApp(r, app)
    await doneOrder(r, app, 1)
    expect(appOf(r, app).position.status).toBe('done')
    const added = await r.svc.addOrder(app.id, 'Let a signed-in user export their data as CSV\nWith a header row.')
    expect(added).toMatchObject({ seq: 2, spec: { title: 'Let a signed-in user export their data as CSV', scenarios: [{ id: 'S1', kind: 'new' }] } })
    expect(added.spec.scenarios[0].text).toContain('With a header row.')
    await waitFor(() => atApprove(orderOf(r, app, 2).position))
    expect(r.db.factoryApps()[0].position.status).toBe('done')
    expect(r.svc.events(app.id).filter((e) => e.kind === 'orders-created').at(-1)?.data).toMatchObject({ seqs: [2], added: true })
    await approveOrder(r, app, 2)
    await doneOrder(r, app, 2)
  })

  it('numbers after the highest order (discarded ones count), gives a turn limit where the app counts turns, and checks the text', async () => {
    const r = await rig()
    const app = await start(r, 'acme', { turnLimit: 100 })
    await approveApp(r, app)
    await waitFor(() => atApprove(orderOf(r, app, 1)?.position))
    await r.svc.discard({ appId: app.id, orderId: orderOf(r, app, 1).id }, 'Later')
    const added = await r.svc.addOrder(app.id, 'x'.repeat(300))
    expect(added.seq).toBe(2)
    expect(added.spec.title.length).toBe(120)
    expect(added.spec.title.endsWith('…')).toBe(true)
    expect(added).toMatchObject({ turnLimit: 300, turnsUsed: 0 })
    await expect(r.svc.addOrder(app.id, '   ')).rejects.toMatchObject({ code: 'invalid' })
    await expect(r.svc.addOrder(app.id, 'x'.repeat(2001))).rejects.toMatchObject({ code: 'invalid' })
  })
})

describe('discard', () => {
  it('takes the current order off the line so the next goes on, and records when it could come back', async () => {
    const r = await rig({ stations: asking('One', 'Two') })
    const app = await start(r)
    await waitApp(r, app)
    await r.svc.answer(app.id, { acceptRecommended: true })
    await r.svc.approve({ appId: app.id }, r.svc.appPacket(app.id).hash)
    await waitFor(() => atApprove(orderOf(r, app, 1)?.position))
    const first = orderOf(r, app, 1)
    await r.svc.discard({ appId: app.id, orderId: first.id }, '  When the payments provider is chosen ')
    expect(orderOf(r, app, 1)).toMatchObject({ discarded: true, reopenWhen: 'When the payments provider is chosen', position: { status: 'stopped' } })
    expect(r.svc.events(app.id, first.id).map((e) => e.kind).slice(-2)).toEqual(['discarded', 'stop'])
    await waitFor(() => atApprove(orderOf(r, app, 2).position))
    await approveOrder(r, app, 2)
    await doneOrder(r, app, 2)
    // Only the discarded order is left; it doesn't hold the app.
    await expect(r.svc.discard({ appId: app.id, orderId: first.id }, 'again')).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('already discarded') })
    await expect(r.svc.discard({ appId: app.id, orderId: orderOf(r, app, 2).id }, 'x')).rejects.toMatchObject({ code: 'refused', message: expect.stringContaining('done') })
  })

  it('aborts a running station, needs a condition, and a plain stop still holds the line', async () => {
    const starts = { n: 0 }
    const r = await rig({ stations: { app: { ...STUB_STATIONS.app, shape: async () => ({ outcome: 'pass', target: 'web', orders: [spec('One'), spec('Two')] }) }, order: { ...STUB_STATIONS.order, spec: staysUntilAborted(starts) } } })
    const app = await start(r)
    await approveApp(r, app)
    await waitFor(() => expect(starts.n).toBe(1))
    const first = orderOf(r, app, 1)
    await expect(r.svc.discard({ appId: app.id, orderId: first.id }, '  ')).rejects.toMatchObject({ code: 'invalid' })
    await r.svc.discard({ appId: app.id, orderId: first.id }, 'After the redesign')
    await waitFor(() => expect(starts.n).toBe(2))
    expect(orderOf(r, app, 1).position.status).toBe('stopped')
    expect(orderOf(r, app, 2).position).toMatchObject({ station: 'spec', status: 'running' })
    // A plain stop of the second holds the line: it stays the current order.
    await r.svc.stop({ appId: app.id, orderId: orderOf(r, app, 2).id })
    await r.svc.idle(app.id)
    expect(orderOf(r, app, 2).position.status).toBe('stopped')
    expect(orderOf(r, app, 2).discarded).toBeUndefined()
  })

  it('is taken back by resume', async () => {
    const r = await rig()
    const app = await start(r)
    await approveApp(r, app)
    await waitFor(() => atApprove(orderOf(r, app, 1)?.position))
    const order = orderOf(r, app, 1)
    await r.svc.discard({ appId: app.id, orderId: order.id }, 'Later')
    await r.svc.resume({ appId: app.id, orderId: order.id })
    expect(orderOf(r, app, 1).discarded).toBeUndefined()
    expect(orderOf(r, app, 1).reopenWhen).toBeUndefined()
    await waitFor(() => atApprove(orderOf(r, app, 1).position))
    expect(r.svc.events(app.id, order.id).find((e) => e.kind === 'resume')?.data).toMatchObject({ via: 'cli', undiscarded: true })
  })

  it('ends a usage-limit pause: the reset timer is cancelled and the order keeps no pausedFor', async () => {
    const timers: { run: () => void; cancelled: boolean }[] = []
    const now = Date.parse('2030-01-01T12:00:00Z')
    const r = await rig({
      stations: stubs({ spec: async () => ({ outcome: 'usage-limit', resetsAt: '2030-01-01T14:00:00Z' }) }),
      host: { now: () => now, timer: (run) => { const t = { run, cancelled: false }; timers.push(t); return () => void (t.cancelled = true) } }
    })
    const app = await start(r)
    await approveApp(r, app)
    await waitFor(() => expect(orderOf(r, app, 1).pausedFor).toMatchObject({ usageLimit: true, resetsAt: '2030-01-01T14:00:00.000Z' }))
    await r.svc.discard({ appId: app.id, orderId: orderOf(r, app, 1).id }, 'Later')
    expect(orderOf(r, app, 1)).toMatchObject({ discarded: true, position: { status: 'stopped' } })
    expect(orderOf(r, app, 1).pausedFor).toBeUndefined()
    expect(timers.length > 0 && timers.every((t) => t.cancelled)).toBe(true)
  })
})

describe('review notes', () => {
  it('records minutes and whether it was edited, as an event beside the line', async () => {
    const r = await rig()
    const app = await start(r)
    await approveApp(r, app)
    await waitFor(() => atApprove(orderOf(r, app, 1)?.position))
    const order = orderOf(r, app, 1)
    const before = order.position
    await r.svc.reviewNote({ appId: app.id, orderId: order.id }, { minutes: 12, edited: false })
    expect(orderOf(r, app, 1).review).toEqual({ minutes: 12, acceptedWithoutEdits: true })
    await r.svc.reviewNote({ appId: app.id, orderId: order.id }, { minutes: 45, edited: true })
    expect(orderOf(r, app, 1).review).toEqual({ minutes: 45, acceptedWithoutEdits: false })
    expect(orderOf(r, app, 1).position).toEqual(before)
    expect(r.svc.events(app.id, order.id).filter((e) => e.kind === 'review-note').map((e) => e.data)).toEqual([
      { minutes: 12, edited: false },
      { minutes: 45, edited: true }
    ])
    for (const minutes of [-1, 1.5, 10_081, Number.NaN]) await expect(r.svc.reviewNote({ appId: app.id, orderId: order.id }, { minutes, edited: false }), String(minutes)).rejects.toMatchObject({ code: 'invalid' })
  })
})

describe('when the factory is off', () => {
  it('refuses every control', async () => {
    const base = await tempDir('foreman-factory-control-off-')
    const db = new ForemanDb(path.join(base, 'foreman.db'))
    opened.push(db)
    const svc = new FactoryService({ db: () => db, enabled: () => false })
    const target = { appId: 'a', orderId: 'o' }
    const calls: Promise<unknown>[] = [
      svc.answer('a', { acceptRecommended: true }),
      svc.halt(),
      svc.unhalt(),
      svc.pause(target),
      svc.resume(target),
      svc.budget(target, { turns: 5 }),
      svc.sendBack(target, 'x'),
      svc.addOrder('a', 'x'),
      svc.discard(target, 'x'),
      svc.reviewNote(target, { minutes: 1, edited: false })
    ]
    for (const call of calls) await expect(call).rejects.toMatchObject({ code: 'refused' })
  })
})
