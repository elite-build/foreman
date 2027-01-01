import { describe, expect, it } from 'vitest'
import {
  APP_LINE,
  APP_STATIONS,
  ORDER_LINE,
  ORDER_STATIONS,
  addSpend,
  allowedEvents,
  appPhase,
  countsAsPassed,
  currentOrder,
  evidenceProblems,
  foldLine,
  initialPosition,
  limitReached,
  lineStep,
  LINE_KINDS,
  needsYou,
  orderSpecProblems,
  packetText,
  parseLimitUsd,
  parseTurns,
  turnsLeft,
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
    expect(ORDER_LINE.reopenTo).toEqual(['build', 'spec'])
    expect(APP_LINE.reopenTo).toEqual([])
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
    { kind: 'stop' },
    { kind: 'repacket', station, packet: 'p2' },
    { kind: 'hold', station, reason: 'held' },
    { kind: 'pause', reason: 'paused' },
    { kind: 'resume' },
    { kind: 'reopen', to: line.reopenTo[0] ?? station, note: 'again' }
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
    expect(allowedEvents(ORDER_LINE, pos)).toEqual(['resume', 'stop'])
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

  it('pauses on limit; paused and blocked take only resume and stop; stop is refused when ended', () => {
    const paused = step(ORDER_LINE, at<OrderStation>('build', 'running'), { kind: 'limit', reason: 'money' })
    expect(paused).toMatchObject({ status: 'paused', reason: 'money' })
    for (const status of ['paused', 'blocked'] as const) {
      expect(allowedEvents(ORDER_LINE, at<OrderStation>('build', status))).toEqual(['resume', 'stop'])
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

  it('needsYou: a finished order whose plan was not pushed is ready to publish, and the owner runs the push', () => {
    const run = at<AppStation>('setup', 'done')
    const done = order(1, 'done', 'pull-request')
    const hash = 'c'.repeat(64)
    expect(needsYou('x', run, { ...done, publish: { planHash: hash, dryRun: true } })).toBe(
      `Work order 1 is ready to publish: read \`foreman factory publish x/1 --dry-run\`, then run \`foreman factory publish x/1 --plan ${hash}\`.`
    )
    // Pushed, or done with no plan: nothing waits.
    expect(needsYou('x', run, { ...done, publish: { planHash: hash, dryRun: false, url: 'https://github.com/a/b/pull/1' } })).toBeUndefined()
    expect(needsYou('x', run, done)).toBeUndefined()
  })
})

describe('line v2 events', () => {
  it('names every kind a line can take, and the table covers them all', () => {
    const all: LineEvent<OrderStation>['kind'][] = [
      'start', 'station-start', 'recovered', 'pass', 'fail', 'approve', 'send-back', 'limit', 'stop', 'repacket', 'hold', 'pause', 'resume', 'reopen'
    ]
    // `rebase` is Refresh's, on an adopted repository's order line only.
    expect([...LINE_KINDS].sort()).toEqual([...all, 'rebase'].sort())
    const seen = new Set<string>()
    for (const station of ORDER_STATIONS) for (const status of STATUSES) for (const k of allowedEvents(ORDER_LINE, at(station, status))) seen.add(k)
    expect([...seen].sort()).toEqual([...all].sort())
  })

  it('repacket gives a waiting person station a new packet hash, and is refused elsewhere', () => {
    const pos = at<OrderStation>('approve', 'waiting', { packetHash: 'h' })
    const next = step(ORDER_LINE, pos, { kind: 'repacket', station: 'approve', packet: 'h2' })
    expect(next).toEqual({ station: 'approve', status: 'waiting', tries: {}, packetHash: 'h2' })
    // The old hash no longer approves anything.
    expect(lineStep(ORDER_LINE, next, { kind: 'approve', station: 'approve', packet: 'h' })).toMatchObject({ ok: false, refusal: { code: 'packet-changed' } })
    expect(lineStep(ORDER_LINE, at<OrderStation>('build', 'running'), { kind: 'repacket', station: 'build', packet: 'x' }).ok).toBe(false)
    expect(lineStep(ORDER_LINE, at<OrderStation>('approve', 'paused'), { kind: 'repacket', station: 'approve', packet: 'x' }).ok).toBe(false)
  })

  it('hold blocks a running agent or foreman station and counts no try', () => {
    const pos = at<OrderStation>('verify', 'running', { tries: { build: 1 } })
    expect(step(ORDER_LINE, pos, { kind: 'hold', station: 'verify', reason: 'a dependency was added' })).toEqual({
      station: 'verify',
      status: 'blocked',
      tries: { build: 1 },
      reason: 'a dependency was added'
    })
    // Not at a person station, and not unless it is running.
    expect(lineStep(ORDER_LINE, at<OrderStation>('approve', 'waiting', { packetHash: 'h' }), { kind: 'hold', station: 'approve', reason: 'x' }).ok).toBe(false)
    expect(lineStep(ORDER_LINE, at<OrderStation>('verify', 'paused'), { kind: 'hold', station: 'verify', reason: 'x' }).ok).toBe(false)
    expect(lineStep(ORDER_LINE, at<OrderStation>('verify', 'running'), { kind: 'hold', station: 'build', reason: 'x' }).ok).toBe(false)
  })

  it('pause is the limit move under its own name, from running or waiting', () => {
    for (const status of ['running', 'waiting'] as const) {
      const pos = at<OrderStation>('approve', status, status === 'waiting' ? { packetHash: 'h' } : {})
      expect(step(ORDER_LINE, pos, { kind: 'pause', reason: 'p' })).toMatchObject({ status: 'paused', reason: 'p' })
    }
    expect(lineStep(ORDER_LINE, at<OrderStation>('build', 'queued'), { kind: 'pause', reason: 'p' }).ok).toBe(false)
  })

  it('resume re-enters the station; a blocked line starts its tries over, for the station that counts them', () => {
    const blocked = at<OrderStation>('verify', 'blocked', { tries: { build: 3, tests: 1 }, reason: 'c' })
    // verify fails under build: build's tries go to 0, tests' stay.
    expect(step(ORDER_LINE, blocked, { kind: 'resume' })).toEqual({ station: 'verify', status: 'running', tries: { build: 0, tests: 1 } })
    const paused = at<OrderStation>('build', 'paused', { tries: { build: 2 } })
    expect(step(ORDER_LINE, paused, { kind: 'resume' })).toEqual({ station: 'build', status: 'running', tries: { build: 2 } })
    const stopped = at<OrderStation>('build', 'stopped', { tries: { build: 2 }, reason: 'Stopped by you.' })
    expect(step(ORDER_LINE, stopped, { kind: 'resume' })).toEqual({ station: 'build', status: 'running', tries: { build: 2 } })
    // A person station waits again, with no packet until it is re-packeted.
    const person = step(ORDER_LINE, at<OrderStation>('approve', 'paused'), { kind: 'resume' })
    expect(person).toEqual({ station: 'approve', status: 'waiting', tries: {} })
    expect(lineStep(ORDER_LINE, person, { kind: 'approve', station: 'approve', packet: 'x' }).ok).toBe(false)
    for (const status of ['queued', 'running', 'waiting', 'done'] as const) {
      expect(lineStep(ORDER_LINE, at<OrderStation>('build', status), { kind: 'resume' }).ok, status).toBe(false)
    }
  })

  it('reopen sends a done order back to build or spec only, and is never allowed on the app line', () => {
    const done = at<OrderStation>('pull-request', 'done', { tries: { build: 1 } })
    expect(step(ORDER_LINE, done, { kind: 'reopen', to: 'build', note: 'n' })).toEqual({ station: 'build', status: 'running', tries: { build: 1 } })
    expect(step(ORDER_LINE, done, { kind: 'reopen', to: 'spec', note: 'n' })).toMatchObject({ station: 'spec', status: 'running' })
    expect(lineStep(ORDER_LINE, done, { kind: 'reopen', to: 'tests', note: 'n' }).ok).toBe(false)
    expect(lineStep(ORDER_LINE, done, { kind: 'reopen', to: 'approve', note: 'n' }).ok).toBe(false)
    expect(lineStep(ORDER_LINE, at<OrderStation>('build', 'running'), { kind: 'reopen', to: 'build', note: 'n' }).ok).toBe(false)
    expect(allowedEvents(APP_LINE, at<AppStation>('setup', 'done'))).toEqual([])
    // The reopened order goes on to be done again.
    const happy: LineEvent<OrderStation>[] = [
      { kind: 'start' },
      { kind: 'pass', station: 'spec', packet: 'h' },
      { kind: 'approve', station: 'approve', packet: 'h' },
      { kind: 'pass', station: 'tests' },
      { kind: 'pass', station: 'build' },
      { kind: 'pass', station: 'verify' },
      { kind: 'pass', station: 'review' },
      { kind: 'pass', station: 'pull-request' }
    ]
    const again = foldLine(ORDER_LINE, [...happy, { kind: 'reopen', to: 'build', note: 'n' }, { kind: 'pass', station: 'build' }])
    expect(again).toMatchObject({ station: 'verify', status: 'running' })
  })
})

describe('discarded orders (D37)', () => {
  const order = (seq: number, status: LineStatus, discarded = false) => ({ seq, position: at<OrderStation>('build', status), discarded })
  it('are never current, and do not hold the app back', () => {
    expect(currentOrder([order(1, 'blocked', true), order(2, 'queued')])?.seq).toBe(2)
    expect(currentOrder([order(1, 'running', true)])).toBeUndefined()
    const done = at<AppStation>('setup', 'done')
    expect(appPhase(done, [order(1, 'done'), order(2, 'blocked', true)])).toBe('done')
    expect(appPhase(done, [order(1, 'done'), order(2, 'stopped', true)])).toBe('done')
    expect(appPhase(done, [order(1, 'stopped'), order(2, 'running', true)])).toBe('stopped')
    // A stop (not a discard) still holds the line.
    expect(currentOrder([order(1, 'stopped'), order(2, 'queued')])?.seq).toBe(1)
  })
})

describe('needsYou and the usage limit (D21)', () => {
  const run = at<AppStation>('setup', 'done')
  const paused = (pausedFor?: { usageLimit: true; resetsAt?: string }) => ({
    seq: 1,
    position: at<OrderStation>('build', 'paused', { reason: 'The Claude plan’s usage limit was reached.' }),
    ...(pausedFor ? { pausedFor } : {})
  })
  it('says nothing about a pause with a known reset time: it resumes by itself', () => {
    expect(needsYou('x', run, paused({ usageLimit: true, resetsAt: '2026-12-23T14:05:00.000Z' }))).toBeUndefined()
    expect(needsYou('x', at<AppStation>('shape', 'paused'), undefined, { usageLimit: true, resetsAt: '2026-12-23T14:05:00.000Z' })).toBeUndefined()
  })
  it('asks for `factory resume` when the reset time is unknown', () => {
    expect(needsYou('x', run, paused({ usageLimit: true }))).toMatch(/Work order 1 is paused\..*when it resets isn’t known.*`foreman factory resume x\/1`/)
    expect(needsYou('x', at<AppStation>('shape', 'paused'), undefined, { usageLimit: true })).toMatch(/The app is paused\..*`foreman factory resume x`/)
  })
  it('keeps saying a plain pause, with its reason', () => {
    expect(needsYou('x', run, paused())).toBe('Work order 1 is paused. The Claude plan’s usage limit was reached.')
  })
})

describe('the budget in turns (D20)', () => {
  it('reaches the turn limit at equality in subscription mode, and ignores dollars there', () => {
    expect(limitReached({ turnLimit: 300, turnsUsed: 299 }, 'subscription')).toBe(false)
    expect(limitReached({ turnLimit: 300, turnsUsed: 300 }, 'subscription')).toBe(true)
    expect(limitReached({ limitCents: 100, spentCents: 100 }, 'subscription')).toBe(false)
    expect(limitReached({ limitCents: 100, spentCents: 99, turnLimit: 1, turnsUsed: 1 })).toBe(false)
    expect(turnsLeft({ turnLimit: 10, turnsUsed: 4 })).toBe(6)
    expect(turnsLeft({ turnLimit: 10, turnsUsed: 11 })).toBe(0)
    expect(turnsLeft({})).toBeUndefined()
  })
  it('parses a number of turns', () => {
    expect(parseTurns('300')).toEqual({ turns: 300 })
    for (const bad of ['0', '-1', '1.5', 'x', '', '99999999']) expect(parseTurns(bad), bad).toHaveProperty('problem')
  })
  it('keeps a month-1 packet byte for byte, and gives the new fields only when they are set', () => {
    const base: AppPacket = {
      kind: 'app',
      plan: { sha256: 'abc' },
      target: 'web',
      profile: { name: 'web', version: 1 },
      line: { name: 'default', version: 1 },
      limitCents: 2500,
      orders: [{ seq: 1, title: 'One', scenarios: [ok(1)] }]
    }
    expect(packetText(base)).toBe(
      '{"kind":"app","limitCents":2500,"line":{"name":"default","version":1},"orders":[{"scenarios":[{"id":"S1","kind":"new","text":"Scenario 1"}],"seq":1,"title":"One"}],"plan":{"sha256":"abc"},"profile":{"name":"web","version":1},"target":"web"}'
    )
    expect(packetText({ ...base, turnLimit: 1500 })).not.toBe(packetText(base))
  })
})

describe('evidenceProblems', () => {
  const sha = 'a'.repeat(40)
  const result = { id: 'S1', outcome: 'passed', commit: sha, variations: { total: 3, passed: 3 } }
  it('accepts absent and well-formed evidence', () => {
    expect(evidenceProblems('verify', undefined)).toEqual([])
    expect(evidenceProblems('verify', {})).toEqual([])
    expect(
      evidenceProblems('verify', {
        results: [{ ...result, size: { asked: '50,000 rows', tested: '10,000 rows' }, detail: 'ok' }],
        checks: [{ name: 'lint', outcome: 'passed', ms: 12, log: 'x', reruns: { candidate: ['passed'], base: ['failed', 'neutral'] }, verdict: 'pre-existing' }],
        frozen: { ok: true, violations: [] },
        dependencies: { added: [], allowed: ['zod'] },
        howToTry: 'npm start',
        notVerified: ['the installer']
      })
    ).toEqual([])
    expect(evidenceProblems('review', { findings: [{ severity: 'high', file: 'a.ts', line: 3, text: 'x' }] })).toEqual([])
    expect(evidenceProblems('pull-request', { ciReceipt: { head: sha, runs: [{ id: 1, job: 'test', conclusion: 'success' }], note: 'n' } })).toEqual([])
  })
  it('is strict per station: another station’s key, an unknown key and a key that stands for the event are problems', () => {
    expect(evidenceProblems('verify', { findings: [] }).join(' ')).toMatch(/verify station can’t record “findings”/)
    expect(evidenceProblems('review', { howToTry: 'x' }).join(' ')).toMatch(/review station can’t record “howToTry”/)
    expect(evidenceProblems('spec', { checks: [] }).join(' ')).toMatch(/spec station can’t record “checks”/)
    for (const key of ['station', 'packet', 'commit', 'note', 'reason']) expect(evidenceProblems('verify', { [key]: 'x' }).join(' ')).toContain(`“${key}”`)
    expect(evidenceProblems('verify', 'text')).toEqual(['The evidence must be an object.'])
    expect(evidenceProblems('verify', [])).toEqual(['The evidence must be an object.'])
  })
  it('names the shape problems', () => {
    expect(evidenceProblems('verify', { results: [{ ...result, outcome: 'maybe' }] }).join(' ')).toMatch(/results\[0\]\.outcome/)
    expect(evidenceProblems('verify', { results: [{ id: 'S1', outcome: 'passed', commit: sha }] }).join(' ')).toMatch(/results\[0\]\.variations/)
    expect(evidenceProblems('verify', { results: [{ ...result, variations: { total: 1, passed: 2 } }] }).join(' ')).toMatch(/variations/)
    expect(evidenceProblems('verify', { results: [{ ...result, extra: 1 }] }).join(' ')).toMatch(/unknown key "extra"/)
    expect(evidenceProblems('verify', { results: 'junk' }).join(' ')).toMatch(/results must be a list/)
    expect(evidenceProblems('verify', { checks: [{ name: 'x', outcome: 'ok', ms: 1 }] }).join(' ')).toMatch(/checks\[0\]\.outcome/)
    expect(evidenceProblems('verify', { notVerified: ['a', 1] }).join(' ')).toMatch(/notVerified/)
    expect(evidenceProblems('verify', { frozen: { ok: 'yes', violations: [] } }).join(' ')).toMatch(/frozen\.ok/)
    expect(evidenceProblems('review', { findings: [{ severity: 'minor', text: 'x' }] }).join(' ')).toMatch(/findings\[0\]\.severity/)
    expect(evidenceProblems('review', { findings: [{ text: 'no severity' }] }).join(' ')).toMatch(/findings\[0\]\.severity/)
  })
  it('never counts skipped or neutral as passed (lesson 5)', () => {
    expect(countsAsPassed('passed')).toBe(true)
    for (const o of ['failed', 'skipped', 'neutral'] as const) expect(countsAsPassed(o)).toBe(false)
  })
})
