// The factory's records and scorecard (src/shared/factoryRecords.ts): one work order's events fold into its record, the
// records add up, a partly verified result is never a pass, and the baseline file is checked.
import { describe, expect, it } from 'vitest'
import type { FactoryApp, FactoryEvent, FactoryOrder } from '../src/shared/factory'
import {
  NO_TOKENS,
  appRecords,
  appScorecard,
  compareBaseline,
  orderRecord,
  parseBaseline,
  scenarioTally,
  scorecardOf,
  sumScorecards,
  tokenTotal
} from '../src/shared/factoryRecords'

const T0 = Date.parse('2026-12-01T09:00:00.000Z')
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString()
const sha = (c: string): string => c.repeat(40)

function orderOf(over: Partial<FactoryOrder> = {}): FactoryOrder {
  return {
    id: 'o1',
    appId: 'a1',
    seq: 1,
    spec: { title: 'Export a report', scenarios: [{ id: 'S1', kind: 'new', text: 'It exports.' }] } as FactoryOrder['spec'],
    position: { station: 'pull-request', status: 'done', tries: {} },
    spentCents: 0,
    createdAt: at(0),
    updatedAt: at(0),
    ...over
  }
}

class Log {
  seq = 0
  events: FactoryEvent[] = []
  constructor(private orderId: string | null = 'o1') {}
  add(minutes: number, kind: FactoryEvent['kind'], data: Record<string, unknown> = {}, orderId: string | null = this.orderId): this {
    this.events.push({ seq: ++this.seq, appId: 'a1', orderId, kind, data, at: at(minutes) })
    return this
  }
  spend(minutes: number, model: string, tokens: Partial<typeof NO_TOKENS> = { input: 100, output: 50 }, micros = 0): this {
    return this.add(minutes, 'spend', { run: 'r', n: this.seq, model, micros, usage: NO_TOKENS, tokens: { ...NO_TOKENS, ...tokens }, complete: true })
  }
}

/** A whole line: Spec (2 calls), the approval after 26 minutes, Build twice (Verify fails once), Review, Pull request. */
function fullLine(): Log {
  const log = new Log()
  log.add(0, 'station-start', { station: 'spec' })
  log.spend(2, 'claude-opus-5-5', { input: 1000, output: 500 }).spend(3, 'claude-opus-5-5', { input: 1000, output: 500 })
  log.add(20, 'pass', { station: 'spec', packet: 'abc123abc123' })
  log.add(46, 'approve', { station: 'approve', packet: 'abc123abc123', via: 'cli' })
  log.add(46, 'station-start', { station: 'tests' }).spend(50, 'claude-sonnet-5-5', { output: 700 }).add(60, 'pass', { station: 'tests' })
  log.add(60, 'station-start', { station: 'build' }).spend(70, 'claude-sonnet-5-5', { output: 2000 }).add(100, 'pass', { station: 'build', commit: sha('b') })
  log.add(100, 'station-start', { station: 'verify' }).add(110, 'fail', { station: 'verify', reason: 'S1 failed', reopenWhen: 'A new candidate after a send-back note.' })
  log.add(110, 'station-start', { station: 'build' }).spend(120, 'claude-sonnet-5-5', { output: 3000 }).add(140, 'pass', { station: 'build', commit: sha('c') })
  log.add(140, 'station-start', { station: 'verify' })
  log.add(150, 'pass', { station: 'verify', commit: sha('c'), results: [{ id: 'S1', outcome: 'passed', commit: sha('c'), variations: { total: 2, passed: 2 } }], notVerified: ['The window on macOS'] })
  log.add(150, 'station-start', { station: 'review' }).spend(160, 'claude-opus-5-5', { input: 5000 }).add(170, 'pass', { station: 'review', commit: sha('c') })
  log.add(170, 'station-start', { station: 'pull-request' }).add(174, 'pass', { station: 'pull-request', spentCents: 3 })
  return log
}

describe('orderRecord', () => {
  const order = orderOf({ packetCommit: sha('a'), baseline: { commit: sha('1'), frozen: [], scripts: 'x', withheld: [] }, verifiedCommit: sha('c'), reviewedCommit: sha('c'), candidateCommit: sha('c') })

  it('folds the commits, each station’s model, calls, tokens, time and tries', () => {
    const r = orderRecord(order, fullLine().events)
    expect(r.commits).toEqual({ packet: sha('a'), baseline: sha('1'), candidates: [sha('b'), sha('c')], verified: sha('c'), reviewed: sha('c') })
    const by = Object.fromEntries(r.stations.map((s) => [s.station, s]))
    expect(r.stations.map((s) => s.station)).toEqual(['spec', 'approve', 'tests', 'build', 'verify', 'review', 'pull-request'])
    expect(by.spec).toMatchObject({ who: 'agent', model: 'claude-opus-5-5', turns: 2, runs: 1, ms: 20 * 60_000 })
    expect(tokenTotal(by.spec.tokens)).toBe(3000)
    expect(by.build).toMatchObject({ model: 'claude-sonnet-5-5', turns: 2, runs: 2, ms: 70 * 60_000 })
    expect(by.verify).toMatchObject({ who: 'foreman', runs: 2, fails: 1, turns: 0, ms: 20 * 60_000 })
    expect(by['pull-request'].cents).toBe(3)
    // The person station: nobody ran it, the packet waited 26 minutes for the person.
    expect(by.approve).toMatchObject({ who: 'person', runs: 0, ms: 0, waitedMs: 26 * 60_000 })
    expect(r.totals).toMatchObject({ turns: 6, fails: 1, runs: 8 })
    expect(tokenTotal(r.totals.tokens)).toBe(3000 + 700 + 2000 + 3000 + 5000)
    expect(r.wallMs).toBe(174 * 60_000)
    expect(r.afterApprovalMs).toBe((174 - 46) * 60_000)
  })

  it('counts every time a person was needed, and says how long they took', () => {
    const log = fullLine()
    log.add(5, 'answers', { answers: 2 }, null)
    log.add(200, 'send-back', { station: 'approve', note: 'Use UTF-8' })
    log.add(201, 'budget-raised', { turns: 100 })
    log.add(202, 'halted', { reason: 'testing' })
    log.add(203, 'unhalted')
    const r = orderRecord(order, log.events)
    // The answers event belongs to the app (no order), so it isn't this order's.
    expect(r.counts).toMatchObject({ answers: 0, approvals: 1, sendBacks: 1, budgetRaises: 1, halts: 1, needed: 4, extraAsks: 3 })
    expect(r.interventions.find((i) => i.kind === 'approve')?.afterMs).toBe(26 * 60_000)
    expect(r.interventions.find((i) => i.kind === 'send-back')).toMatchObject({ station: 'approve', detail: 'Use UTF-8' })
  })

  it('counts a usage-limit pause and how long it waited, and an automatic resume as nobody’s ask', () => {
    const log = new Log()
    log.add(0, 'station-start', { station: 'build' }).spend(1, 'claude-sonnet-5-5')
    log.add(5, 'pause', { reason: 'limit', usageLimit: true, resetsAt: at(65) })
    log.add(66, 'resume', { via: 'usage-limit' })
    log.add(66, 'station-start', { station: 'build' })
    log.add(80, 'pause', { reason: 'limit', usageLimit: true })
    const done = orderRecord(orderOf({ position: { station: 'build', status: 'paused', tries: {} } }), log.events)
    expect(done.usageLimitPauses).toEqual([
      { at: at(5), resetsAt: at(65), waitedMs: 61 * 60_000, open: false },
      { at: at(80), open: true }
    ])
    expect(done.counts).toMatchObject({ resumes: 0, needed: 0 })
    // The first run ended at the pause: 5 minutes; the second at the next: 14.
    expect(done.stations[0]).toMatchObject({ runs: 2, ms: 19 * 60_000 })
    // With a `now`, a pause still open counts up to it.
    const live = orderRecord(orderOf({ position: { station: 'build', status: 'paused', tries: {} } }), log.events, { now: at(100) })
    expect(live.usageLimitPauses[1]).toMatchObject({ waitedMs: 20 * 60_000, open: true })
    // A person's resume is an ask.
    log.add(120, 'resume', { via: 'cli' })
    expect(orderRecord(orderOf(), log.events).counts).toMatchObject({ resumes: 1, needed: 1 })
  })

  it('counts a running station and a waiting packet up to `now`, and not without it', () => {
    const log = new Log().add(0, 'station-start', { station: 'spec' }).add(10, 'pass', { station: 'spec', packet: 'h' }).add(10, 'station-start', { station: 'tests' })
    const open = orderOf({ position: { station: 'tests', status: 'running', tries: {} } })
    expect(orderRecord(open, log.events).stations.find((s) => s.station === 'tests')?.ms).toBe(0)
    const now = orderRecord(open, log.events, { now: at(30) })
    expect(now.stations.find((s) => s.station === 'tests')?.ms).toBe(20 * 60_000)
    const waiting = new Log().add(0, 'station-start', { station: 'spec' }).add(10, 'pass', { station: 'spec', packet: 'h' })
    expect(orderRecord(orderOf({ position: { station: 'approve', status: 'waiting', tries: {}, packetHash: 'h' } }), waiting.events, { now: at(40) }).stations.find((s) => s.station === 'approve')?.waitedMs).toBe(30 * 60_000)
  })

  it('reads only its own order’s events', () => {
    const log = fullLine()
    log.add(5, 'station-start', { station: 'spec' }, 'other')
    expect(orderRecord(order, log.events)).toEqual(orderRecord(order, fullLine().events))
  })

  it('takes the review metrics from the person’s note, then the receipt', () => {
    const base = fullLine()
    const none = orderRecord(order, base.events)
    expect(none.review).toEqual({})
    const note = fullLine().add(300, 'review-note', { minutes: 12, edited: false })
    expect(orderRecord(order, note.events).review).toEqual({ acceptedWithoutEdits: true, reviewMinutes: 12 })
    const edited = fullLine().add(300, 'review-note', { minutes: 40, acceptedWithoutEdits: false })
    expect(orderRecord(order, edited.events).review).toEqual({ acceptedWithoutEdits: false, reviewMinutes: 40 })
    // The row's own field (what the service wrote) wins over an older note.
    expect(orderRecord(orderOf({ review: { minutes: 5, acceptedWithoutEdits: true } }), edited.events).review).toEqual({ acceptedWithoutEdits: true, reviewMinutes: 5 })
    // A receipt shows "no edits" only when the PR merged with the head that was published.
    const merged = (head: string) => fullLine().add(180, 'published', { url: 'https://github.com/o/r/pull/9', head: sha('c') }).add(400, 'ci-receipt', { head, mergeSha: sha('9') })
    expect(orderRecord(order, merged(sha('c')).events)).toMatchObject({ outcome: 'merged', review: { acceptedWithoutEdits: true } })
    expect(orderRecord(order, merged(sha('d')).events)).toMatchObject({ outcome: 'merged', review: { acceptedWithoutEdits: false } })
  })

  it('names the outcome: a dry run is not a pushed pull request, and a discarded order is discarded', () => {
    expect(orderRecord(order, fullLine().events)).toMatchObject({ outcome: 'dry-run', pullRequest: { dryRun: true } })
    const pushed = fullLine().add(180, 'published', { url: 'https://github.com/o/r/pull/9', head: sha('c') })
    expect(orderRecord(order, pushed.events)).toMatchObject({ outcome: 'published', pullRequest: { url: 'https://github.com/o/r/pull/9', dryRun: false }, commits: { published: sha('c') } })
    expect(orderRecord(orderOf({ position: { station: 'build', status: 'blocked', tries: {}, reason: 'x' } }), new Log().events).outcome).toBe('blocked')
    expect(orderRecord(orderOf({ discarded: true, reopenWhen: 'After the CSV work' }), new Log().events)).toMatchObject({ outcome: 'discarded', reopenWhen: 'After the CSV work' })
    expect(orderRecord(orderOf({ position: { station: 'build', status: 'blocked', tries: {} } }), fullLine().events).reopenWhen).toBe('A new candidate after a send-back note.')
  })
})

describe('scenarios and the scorecard', () => {
  const verify = (outcomes: string[], kind: FactoryEvent['kind'] = 'pass') =>
    new Log().add(0, kind, { station: 'verify', results: outcomes.map((outcome, i) => ({ id: `S${i + 1}`, outcome, commit: sha('c'), variations: { total: 1, passed: 1 } })) }).events

  it('never counts partly, failed or missing results as passed', () => {
    expect(scenarioTally(verify(['passed', 'partly', 'failed', 'bogus']))).toEqual({ passed: 1, partly: 1, failed: 2, recorded: true })
    expect(scenarioTally([])).toEqual({ passed: 0, partly: 0, failed: 0, recorded: false })
    // The last results win: a later run replaces an earlier one.
    const log = new Log().add(0, 'fail', { station: 'verify', results: [{ outcome: 'failed' }] }).add(1, 'pass', { station: 'verify', results: [{ outcome: 'passed' }] })
    expect(scenarioTally(log.events)).toMatchObject({ passed: 1, failed: 0 })
    // A run Verify failed or held: its passed results don't stand, so the order is never verified.
    expect(scenarioTally(verify(['passed', 'passed'], 'fail'))).toEqual({ passed: 0, partly: 0, failed: 2, recorded: true })
    expect(scenarioTally(verify(['passed', 'partly'], 'hold'))).toEqual({ passed: 0, partly: 1, failed: 1, recorded: true })
    expect(scorecardOf([orderRecord(orderOf({ id: 'o1', seq: 1 }), verify(['passed'], 'fail'))]).verified).toBe(0)
    // The last run's results, or none: an earlier try's don't carry over.
    const none = new Log().add(0, 'pass', { station: 'verify', results: [{ outcome: 'passed' }] }).add(1, 'fail', { station: 'verify' })
    expect(scenarioTally(none.events)).toEqual({ passed: 0, partly: 0, failed: 0, recorded: false })
  })

  const orders = [orderOf({ id: 'o1', seq: 1 }), orderOf({ id: 'o2', seq: 2 }), orderOf({ id: 'o3', seq: 3 }), orderOf({ id: 'o4', seq: 4, position: { station: 'build', status: 'blocked', tries: {} } })]
  function events(): FactoryEvent[] {
    const all: FactoryEvent[] = []
    let seq = 0
    const push = (orderId: string, es: FactoryEvent[]) => es.forEach((e) => all.push({ ...e, orderId, seq: ++seq }))
    // o1: fully passed, accepted without edits; o2: partly verified, edited; o3: partly verified, nothing said; o4: blocked
    for (const [id, outcomes] of [['o1', ['passed', 'passed']], ['o2', ['passed', 'partly']], ['o3', ['partly']]] as const) {
      push(id, new Log().add(0, 'station-start', { station: 'verify' }).add(5, 'pass', { station: 'verify', results: outcomes.map((o) => ({ outcome: o })) }).add(10, 'station-start', { station: 'pull-request' }).add(12, 'pass', { station: 'pull-request' }).events)
    }
    push('o1', new Log().add(20, 'review-note', { minutes: 10, edited: false }).events)
    push('o2', new Log().add(20, 'review-note', { minutes: 30, edited: true }).events)
    push('o4', new Log().add(0, 'station-start', { station: 'build' }).spend(1, 'claude-sonnet-5-5', { output: 10 }).add(9, 'fail', { station: 'build', reason: 'x' }).events)
    return all
  }

  it('adds the records up, with partly verified in its own bucket', () => {
    const card = scorecardOf(appRecords(orders, events()))
    expect(card).toMatchObject({
      orders: 4,
      reachedPr: 3,
      acceptedWithoutEdits: 1,
      edited: 1,
      acceptanceUnknown: 1,
      verified: 1,
      partlyVerified: 2,
      scenarios: { passed: 3, partly: 2, failed: 0 },
      turns: 1,
      tokens: 10,
      failedTries: 1,
      review: { minutes: 40, orders: 2, avgMinutes: 20 }
    })
    // Passed + partly + failed account for every scenario; partly is never in the first.
    expect(card.verified + card.partlyVerified).toBeLessThanOrEqual(card.reachedPr)
    expect(card.avgMsToPr).toBe(12 * 60_000)
  })

  it('sums several apps without double counting, and keeps the same rule', () => {
    const app = { id: 'a1', name: 'acme', folder: '/w/acme' } as Pick<FactoryApp, 'id' | 'name' | 'folder'>
    const one = appScorecard(app, orders, events())
    const two = appScorecard({ ...app, id: 'a2', name: 'tiny' }, orders, events())
    const sum = sumScorecards([one.card, two.card])
    expect(sum).toMatchObject({ orders: 8, reachedPr: 6, partlyVerified: 4, verified: 2, scenarios: { passed: 6, partly: 4, failed: 0 }, avgMsToPr: 12 * 60_000 })
    expect(sum.review.avgMinutes).toBe(20)
  })

  it('counts a halt written on the app line', () => {
    const app = { id: 'a1', name: 'acme', folder: '/w/acme' } as Pick<FactoryApp, 'id' | 'name' | 'folder'>
    const all = [...events(), ...new Log(null).add(30, 'halted', { reason: 'stop' }).events]
    expect(appScorecard(app, orders, all).card.interventions).toMatchObject({ halts: 1, needed: 1 })
  })
})

describe('the baseline file', () => {
  const good = { version: 1, name: 'by hand', plans: [{ app: 'acme', orders: 4, reachedPr: 4, minutes: 600, usd: 40 }, { app: 'missing', orders: 1 }] }

  it('accepts its schema and says each problem otherwise', () => {
    expect(parseBaseline(good)).toMatchObject({ baseline: { name: 'by hand' }, problems: [] })
    const bad = parseBaseline({ version: 2, plans: [{ app: '', orders: -1, surprise: 1 }] })
    expect('baseline' in bad).toBe(false)
    expect(bad.problems.join('\n')).toMatch(/version/)
    expect(bad.problems.join('\n')).toMatch(/plans\.0\.app/)
    expect(bad.problems.join('\n')).toMatch(/plans\.0\.orders/)
    expect(parseBaseline({ version: 1, plans: [] }).problems.length).toBeGreaterThan(0)
    expect(parseBaseline('x').problems.length).toBeGreaterThan(0)
  })

  it('compares each plan with the app of that name or folder, and lists the plans no app matched', () => {
    const app = { id: 'a1', name: 'Acme', folder: '/w/acme-reports' }
    const card = appScorecard(app, [orderOf()], fullLine().events)
    const parsed = parseBaseline(good)
    if (!('baseline' in parsed)) throw new Error('expected a baseline')
    const [acme, missing] = compareBaseline([card], parsed.baseline)
    expect(acme.matched).toBe('Acme')
    expect(acme.measures).toEqual([
      { measure: 'orders', factory: 1, baseline: 4, delta: -3 },
      { measure: 'reachedPr', factory: 1, baseline: 4, delta: -3 },
      { measure: 'minutes', factory: 148, baseline: 600, delta: -452 },
      { measure: 'usd', factory: 0.03, baseline: 40, delta: -39.97 }
    ])
    expect(missing).toEqual({ app: 'missing', matched: null, measures: [] })
    const byFolder = compareBaseline([card], { version: 1, plans: [{ app: 'acme-reports', orders: 1 }] })
    expect(byFolder[0].matched).toBe('Acme')
  })
})
