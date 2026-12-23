import { describe, expect, it } from 'vitest'
import {
  APP_LINE,
  APP_STATIONS,
  ORDER_LINE,
  ORDER_STATIONS,
  addSpend,
  allowedEvents,
  appPhase,
  currentOrder,
  foldLine,
  initialPosition,
  limitReached,
  lineStep,
  needsYou,
  orderSpecProblems,
  packetText,
  parseLimitUsd,
  usdText,
  type AppPacket,
  type AppStation,
  type FactoryScenario,
  type LineDef,
  type LineEvent,
  type LinePosition,
  type LineStatus,
  type OrderPacket,
  type OrderStation
} from '../src/shared/factory'

const STATUSES: LineStatus[] = ['queued', 'running', 'waiting', 'paused', 'blocked', 'stopped', 'done']

function at<S extends string>(station: S, status: LineStatus, extra: Partial<LinePosition<S>> = {}): LinePosition<S> {
  return { station, status, tries: {}, ...extra }
}

function step<S extends string>(line: LineDef<S>, pos: LinePosition<S>, event: LineEvent<S>): LinePosition<S> {
  const r = lineStep(line, pos, event)
  if (!r.ok) throw new Error(r.refusal.message)
  return r.position
}

const ok = (n: number): FactoryScenario => ({ id: `S${n}`, kind: 'new', text: `Scenario ${n}` })

describe('lines', () => {
  it('has the station orders, who and failure targets of the plan', () => {
    expect(ORDER_STATIONS).toEqual(['spec', 'approve', 'tests', 'build', 'verify', 'review', 'pull-request'])
    expect(APP_STATIONS).toEqual(['shape', 'approve', 'setup'])
    expect(ORDER_LINE).toMatchObject({ name: 'default', version: 1 })
    expect(APP_LINE).toMatchObject({ name: 'app', version: 1 })
    expect(ORDER_LINE.who).toEqual({
      spec: 'agent',
      approve: 'person',
      tests: 'agent',
      build: 'agent',
      verify: 'foreman',
      review: 'agent',
      'pull-request': 'foreman'
    })
    expect(ORDER_LINE.failTo).toEqual({ verify: 'build', review: 'build' })
    expect(ORDER_LINE.sendBackTo).toEqual({ approve: 'spec' })
    expect(APP_LINE.who).toEqual({ shape: 'agent', approve: 'person', setup: 'foreman' })
    expect(APP_LINE.failTo).toEqual({})
    expect(APP_LINE.sendBackTo).toEqual({ approve: 'shape' })
  })

  it('starts queued at the first station', () => {
    expect(initialPosition(ORDER_LINE)).toEqual({ station: 'spec', status: 'queued', tries: {} })
  })
})

// Every kind, with a valid payload for the position it is tried at.
function eventsFor<S extends string>(line: LineDef<S>, station: S, pos: LinePosition<S>): LineEvent<S>[] {
  return [
    { kind: 'start' },
    { kind: 'station-start', station },
    { kind: 'recovered', station },
    { kind: 'pass', station, packet: 'p1' },
    { kind: 'fail', station, reason: 'no' },
    { kind: 'approve', station, packet: pos.packetHash ?? 'p1' },
    { kind: 'send-back', station, note: 'redo' },
    { kind: 'limit', reason: 'limit' },
    { kind: 'stop' }
  ]
}

describe('lineStep exhaustive table', () => {
  for (const [label, line] of [
    ['order line', ORDER_LINE as LineDef<string>],
    ['app line', APP_LINE as LineDef<string>]
  ] as const) {
    it(`accepts exactly allowedEvents on the ${label}`, () => {
      for (const station of line.stations) {
        for (const status of STATUSES) {
          const pos = at(station, status, line.who[station] === 'person' && status === 'waiting' ? { packetHash: 'p1' } : {})
          const allowed = allowedEvents(line, pos)
          for (const event of eventsFor(line, station, pos)) {
            const r = lineStep(line, pos, event)
            expect(r.ok, `${station}/${status}/${event.kind}`).toBe(allowed.includes(event.kind))
            if (!r.ok) expect(r.refusal.message).not.toBe('')
          }
          // An event for another station is always refused.
          const other = line.stations.find((s) => s !== station)!
          for (const event of eventsFor(line, other, pos)) {
            if (!('station' in event)) continue
            const r = lineStep(line, pos, event)
            expect(r.ok).toBe(false)
            if (!r.ok) expect(r.refusal.message).not.toBe('')
          }
        }
      }
    })
  }
})

describe('lineStep', () => {
  it('passing into approve needs the packet, and then waits with its hash', () => {
    const pos = at<OrderStation>('spec', 'running')
    const r = lineStep(ORDER_LINE, pos, { kind: 'pass', station: 'spec' })
    expect(r.ok).toBe(false)
    expect(lineStep(ORDER_LINE, pos, { kind: 'pass', station: 'spec', packet: '' }).ok).toBe(false)
    expect(step(ORDER_LINE, pos, { kind: 'pass', station: 'spec', packet: 'h' })).toEqual({
      station: 'approve',
      status: 'waiting',
      tries: {},
      packetHash: 'h'
    })
  })

  it('refuses an approve with the wrong packet and leaves the position alone, and moves on with the right one', () => {
    const pos = at<OrderStation>('approve', 'waiting', { packetHash: 'h' })
    const wrong = lineStep(ORDER_LINE, pos, { kind: 'approve', station: 'approve', packet: 'x' })
    expect(wrong).toMatchObject({ ok: false, refusal: { code: 'packet-changed' } })
    expect(pos).toEqual({ station: 'approve', status: 'waiting', tries: {}, packetHash: 'h' })
    const next = step(ORDER_LINE, pos, { kind: 'approve', station: 'approve', packet: 'h' })
    expect(next).toEqual({ station: 'tests', status: 'running', tries: {} })
    expect('packetHash' in next).toBe(false)
  })

  it('approves nothing at a person station that waits without a hash', () => {
    const pos = at<OrderStation>('approve', 'waiting')
    const missing = { kind: 'approve', station: 'approve' } as unknown as LineEvent<OrderStation>
    expect(lineStep(ORDER_LINE, pos, missing)).toMatchObject({ ok: false, refusal: { code: 'packet-changed' } })
    expect(lineStep(ORDER_LINE, pos, { kind: 'approve', station: 'approve', packet: '' }).ok).toBe(false)
  })

  it('blocks at the third failure of verify, counting under build, and keeps tries through a pass', () => {
    let pos = at<OrderStation>('verify', 'running')
    pos = step(ORDER_LINE, pos, { kind: 'fail', station: 'verify', reason: 'a' })
    expect(pos).toEqual({ station: 'build', status: 'running', tries: { build: 1 } })
    pos = step(ORDER_LINE, pos, { kind: 'pass', station: 'build' })
    expect(pos).toEqual({ station: 'verify', status: 'running', tries: { build: 1 } })
    pos = step(ORDER_LINE, pos, { kind: 'fail', station: 'verify', reason: 'b' })
    expect(pos).toEqual({ station: 'build', status: 'running', tries: { build: 2 } })
    pos = step(ORDER_LINE, step(ORDER_LINE, pos, { kind: 'pass', station: 'build' }), { kind: 'fail', station: 'verify', reason: 'c' })
    expect(pos).toEqual({ station: 'verify', status: 'blocked', tries: { build: 3 }, reason: 'c' })
    expect(allowedEvents(ORDER_LINE, pos)).toEqual(['stop'])
  })

  it('records station-start and recovered without moving', () => {
    const pos = at<OrderStation>('build', 'running', { tries: { build: 1 } })
    expect(step(ORDER_LINE, pos, { kind: 'station-start', station: 'build' })).toEqual(pos)
    expect(step(ORDER_LINE, pos, { kind: 'recovered', station: 'build' })).toEqual(pos)
  })

  it('counts a failure at tests under tests only', () => {
    const pos = step(ORDER_LINE, at<OrderStation>('tests', 'running'), { kind: 'fail', station: 'tests', reason: 'x' })
    expect(pos).toEqual({ station: 'tests', status: 'running', tries: { tests: 1 } })
  })

  it('sends a person station back, keeping the tries, and refuses it elsewhere', () => {
    const pos = at<OrderStation>('approve', 'waiting', { packetHash: 'h', tries: { build: 2 } })
    expect(step(ORDER_LINE, pos, { kind: 'send-back', station: 'approve', note: 'n' })).toEqual({
      station: 'spec',
      status: 'running',
      tries: { build: 2 }
    })
    expect(lineStep(ORDER_LINE, at<OrderStation>('build', 'running'), { kind: 'send-back', station: 'build', note: 'n' }).ok).toBe(false)
    expect(step(APP_LINE, at<AppStation>('approve', 'waiting', { packetHash: 'h' }), { kind: 'send-back', station: 'approve', note: 'n' }).station).toBe(
      'shape'
    )
  })

  it('pauses on limit; paused and blocked take only stop; stop is refused when ended', () => {
    const paused = step(ORDER_LINE, at<OrderStation>('build', 'running'), { kind: 'limit', reason: 'money' })
    expect(paused).toMatchObject({ status: 'paused', reason: 'money' })
    for (const status of ['paused', 'blocked'] as const) {
      expect(allowedEvents(ORDER_LINE, at<OrderStation>('build', status))).toEqual(['stop'])
    }
    expect(step(ORDER_LINE, paused, { kind: 'stop' })).toMatchObject({ status: 'stopped', reason: 'Stopped by you.' })
    expect(step(ORDER_LINE, paused, { kind: 'stop', reason: 'why' }).reason).toBe('why')
    for (const status of ['stopped', 'done'] as const) {
      expect(lineStep(ORDER_LINE, at<OrderStation>('build', status), { kind: 'stop' }).ok).toBe(false)
    }
  })

  it('says why in words', () => {
    const r = lineStep(ORDER_LINE, at<OrderStation>('approve', 'waiting', { packetHash: 'h' }), { kind: 'pass', station: 'approve' })
    expect(r).toMatchObject({ ok: false, refusal: { message: "A work order that is waiting at approve can't pass." } })
  })

  const happy = (): LineEvent<OrderStation>[] => [
    { kind: 'start' },
    { kind: 'pass', station: 'spec', packet: 'h' },
    { kind: 'approve', station: 'approve', packet: 'h' },
    { kind: 'pass', station: 'tests' },
    { kind: 'pass', station: 'build' },
    { kind: 'pass', station: 'verify' },
    { kind: 'pass', station: 'review' },
    { kind: 'pass', station: 'pull-request' }
  ]

  it('folds a happy path to done and throws on an invalid sequence, naming the index', () => {
    expect(foldLine(ORDER_LINE, happy())).toMatchObject({ status: 'done' })
    const bad = happy()
    bad.splice(2, 1)
    expect(() => foldLine(ORDER_LINE, bad)).toThrow(/Event 2 /)
  })

  it('finishes an app line', () => {
    const events: LineEvent<AppStation>[] = [
      { kind: 'start' },
      { kind: 'pass', station: 'shape', packet: 'h' },
      { kind: 'approve', station: 'approve', packet: 'h' },
      { kind: 'pass', station: 'setup' }
    ]
    expect(foldLine(APP_LINE, events).status).toBe('done')
  })
})

describe('orderSpecProblems', () => {
  const spec = (scenarios: FactoryScenario[], title = 'Title') => ({ title, scenarios })
  it('accepts a valid spec', () => {
    expect(orderSpecProblems(spec([ok(1), { id: 'S2', kind: 'keep', text: 'x' }]))).toEqual([])
  })
  it('names each problem', () => {
    expect(orderSpecProblems(spec([ok(1), ok(1)])).join(' ')).toMatch(/S1 is used twice/)
    expect(orderSpecProblems(spec([{ ...ok(1), id: 'X1' }])).join(' ')).toMatch(/must look like S1/)
    expect(orderSpecProblems(spec([{ ...ok(1), text: '  ' }])).join(' ')).toMatch(/has no text/)
    expect(orderSpecProblems(spec([{ ...ok(1), kind: 'old' as 'new' }])).join(' ')).toMatch(/"new" or "keep"/)
    expect(orderSpecProblems(spec([{ ...ok(1), kind: 'keep' }])).join(' ')).toMatch(/nothing to build/)
    expect(orderSpecProblems(spec(Array.from({ length: 31 }, (_, i) => ok(i + 1)))).join(' ')).toMatch(/more than 30/)
    expect(orderSpecProblems(spec([ok(1)], '')).join(' ')).toMatch(/needs a title/)
    expect(orderSpecProblems(spec([ok(1)], 'x'.repeat(121))).join(' ')).toMatch(/title is over/)
    expect(orderSpecProblems(spec([])).join(' ')).toMatch(/at least one scenario/)
    expect(orderSpecProblems(spec([{ ...ok(1), text: 'x'.repeat(2001) }])).join(' ')).toMatch(/over 2000/)
  })
})

describe('spend', () => {
  it('parses dollars to cents', () => {
    expect(parseLimitUsd('60')).toEqual({ cents: 6000 })
    expect(parseLimitUsd('12.5')).toEqual({ cents: 1250 })
    expect(parseLimitUsd('12.50')).toEqual({ cents: 1250 })
    for (const bad of ['0', '-1', '1.234', 'abc', '1e3', '20000', '']) {
      const r = parseLimitUsd(bad)
      expect(r, bad).toHaveProperty('problem')
    }
    expect(parseLimitUsd('-1')).toMatchObject({ problem: expect.stringMatching(/negative/) })
    expect(parseLimitUsd('1.234')).toMatchObject({ problem: expect.stringMatching(/two decimals/) })
    expect(parseLimitUsd('20000')).toMatchObject({ problem: expect.stringMatching(/more than \$10000\.00/) })
  })
  it('adds spend and rejects bad amounts', () => {
    expect(addSpend({ limitCents: 100, spentCents: 10 }, 5)).toEqual({ limitCents: 100, spentCents: 15 })
    for (const bad of [-1, 1.5, NaN, Infinity]) expect(() => addSpend({ limitCents: 1, spentCents: 0 }, bad)).toThrow()
  })
  it('reaches the limit at equality', () => {
    expect(limitReached({ limitCents: 100, spentCents: 99 })).toBe(false)
    expect(limitReached({ limitCents: 100, spentCents: 100 })).toBe(true)
  })
  it('formats cents', () => {
    expect(usdText(1234)).toBe('$12.34')
    expect(usdText(5)).toBe('$0.05')
  })
})

describe('packetText', () => {
  const base = (): AppPacket => ({
    kind: 'app',
    plan: { sha256: 'abc' },
    target: 'web',
    profile: { name: 'web', version: 1 },
    line: { name: 'default', version: 1 },
    limitCents: 2500,
    orders: [{ seq: 1, title: 'One', scenarios: [ok(1), ok(2)] }]
  })
  it('does not depend on key or scenario order', () => {
    const a = base()
    const b = {
      orders: [{ scenarios: [ok(2), ok(1)].map((s) => ({ text: s.text, kind: s.kind, id: s.id })), title: 'One', seq: 1 }],
      limitCents: 2500,
      line: { version: 1, name: 'default' },
      profile: { version: 1, name: 'web' },
      target: 'web',
      plan: { sha256: 'abc' },
      kind: 'app'
    } as AppPacket
    expect(packetText(b)).toBe(packetText(a))
  })
  it('changes with scenarios, the limit and the plan hash', () => {
    const t = packetText(base())
    const kind = base()
    kind.orders[0].scenarios[0].kind = 'keep'
    const text = base()
    text.orders[0].scenarios[0].text = 'other'
    expect(packetText(kind)).not.toBe(t)
    expect(packetText(text)).not.toBe(t)
    expect(packetText({ ...base(), limitCents: 2501 })).not.toBe(t)
    expect(packetText({ ...base(), plan: { sha256: 'abd' } })).not.toBe(t)
  })
  it('handles order packets', () => {
    const p: OrderPacket = {
      kind: 'order',
      appId: 'a',
      seq: 1,
      title: 't',
      scenarios: [ok(2), ok(1)],
      profile: null,
      line: { name: 'default', version: 1 }
    }
    expect(packetText(p)).toBe(packetText({ ...p, scenarios: [ok(1), ok(2)] }))
  })
})

describe('derivations', () => {
  const order = (seq: number, status: LineStatus, station: OrderStation = 'build', reason?: string) => ({
    seq,
    position: at<OrderStation>(station, status, reason ? { reason } : {})
  })

  it('appPhase', () => {
    const doneApp = at<AppStation>('setup', 'done')
    expect(appPhase(at<AppStation>('shape', 'running'), [])).toBe('shape')
    expect(appPhase(at<AppStation>('approve', 'waiting'), [])).toBe('approve')
    expect(appPhase(at<AppStation>('approve', 'stopped'), [])).toBe('stopped')
    expect(appPhase(at<AppStation>('shape', 'paused'), [])).toBe('paused')
    expect(appPhase(at<AppStation>('shape', 'blocked'), [])).toBe('blocked')
    expect(appPhase(doneApp, [order(1, 'done'), order(2, 'done')])).toBe('done')
    expect(appPhase(doneApp, [order(1, 'done'), order(2, 'stopped')])).toBe('stopped')
    expect(appPhase(doneApp, [order(1, 'stopped'), order(2, 'running')])).toBe('building')
    expect(appPhase(doneApp, [order(1, 'done'), order(2, 'blocked')])).toBe('building')
  })

  it('currentOrder', () => {
    expect(currentOrder([order(2, 'running'), order(1, 'done'), order(3, 'queued')])?.seq).toBe(2)
    expect(currentOrder([order(1, 'done')])).toBeUndefined()
    expect(currentOrder([order(1, 'stopped'), order(2, 'queued')])?.seq).toBe(1)
  })

  it('needsYou', () => {
    const run = at<AppStation>('setup', 'done')
    expect(needsYou('x', at<AppStation>('approve', 'waiting'))).toMatch(/`foreman factory show x --packet`.*`foreman factory approve x --packet <hash>`/)
    expect(needsYou('x', at<AppStation>('shape', 'blocked', { reason: 'Broke.' }))).toBe('The app is blocked at shape. Broke.')
    expect(needsYou('x', at<AppStation>('shape', 'paused', { reason: 'Money.' }))).toBe('The app is paused. Money.')
    // An order is shown and approved by its own reference, not the app's.
    expect(needsYou('x', run, order(1, 'waiting', 'approve'))).toMatch(
      /^Work order 1 is waiting at approve.*`foreman factory show x\/1 --packet`.*`foreman factory approve x\/1 --packet <hash>`/
    )
    expect(needsYou('x', run, order(1, 'blocked', 'verify', 'Failed.'))).toBe('Work order 1 is blocked at verify. Failed.')
    expect(needsYou('x', run, order(1, 'paused', 'build', 'Money.'))).toBe('Work order 1 is paused. Money.')
    expect(needsYou('x', run, order(1, 'stopped', 'build', 'Stopped by you.'))).toBe('Work order 1 was stopped. Stopped by you.')
    expect(needsYou('x', run, order(1, 'running'))).toBeUndefined()
    expect(needsYou('x', run)).toBeUndefined()
    // The app line comes first.
    expect(needsYou('x', at<AppStation>('approve', 'waiting'), order(1, 'blocked'))).toMatch(/^The app is waiting/)
  })
})
