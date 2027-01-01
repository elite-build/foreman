// The factory's records and scorecard (docs/research/software-factory-impl-2.md §4.9). Pure: a work order's events fold into
// one record (commits, each station's model, turns, tokens and time, every time a person was needed, the review
// metrics), and an app's records add up into a scorecard. Nothing here reads a file, a clock or the database: the caller
// gives the rows, and `now` when an open interval should be counted up to it.
//
// Counting rule (lesson 5, D32): a scenario that is only partly verified is never counted as passed, in any total. An
// order is "verified" only when it has results and every one of them passed.
import { z } from 'zod'
import { ORDER_LINE } from './factory'
import type { FactoryApp, FactoryEvent, FactoryOrder } from './factory'

export interface TokenCounts {
  input: number
  output: number
  write5m: number
  write1h: number
  read: number
}
export const NO_TOKENS: TokenCounts = { input: 0, output: 0, write5m: 0, write1h: 0, read: 0 }

export function addTokens(a: TokenCounts, b: TokenCounts): TokenCounts {
  return { input: a.input + b.input, output: a.output + b.output, write5m: a.write5m + b.write5m, write1h: a.write1h + b.write1h, read: a.read + b.read }
}
export const tokenTotal = (t: TokenCounts): number => t.input + t.output + t.write5m + t.write1h + t.read

export interface StationRecord {
  station: string
  who: 'agent' | 'person' | 'foreman'
  // The model that made most of the station's calls, when it made any.
  model?: string
  // Station starts, and how many of them ended in a fail.
  runs: number
  fails: number
  holds: number
  // Model calls (one per committed call) and their tokens.
  turns: number
  tokens: TokenCounts
  micros: number
  // Whole cents the station cost: the metered spend rounded up, plus what a stub charged.
  cents: number
  // Time the station spent running, and (at a person station) time the packet waited for the person.
  ms: number
  waitedMs: number
}

export type InterventionKind = 'answers' | 'approve' | 'send-back' | 'resume' | 'pause' | 'budget-raised' | 'halted' | 'unhalted' | 'reopen' | 'discarded' | 'review-note'

export interface Intervention {
  at: string
  kind: InterventionKind
  station?: string
  // The note, reason or amount the event carried, when it carried one.
  detail?: string
  // How long a person took: an approval or send-back, from the packet being ready.
  afterMs?: number
}
export interface UsageLimitPause {
  at: string
  resetsAt?: string
  // From the pause to the resume; absent while it is still paused and no `now` was given.
  waitedMs?: number
  open: boolean
}

export interface RecordCommits {
  // P: the commit the packet was made on.
  packet?: string
  // B: the baseline the tests were written against.
  baseline?: string
  candidates: string[]
  verified?: string
  reviewed?: string
  published?: string
}

export type OrderOutcome = 'queued' | 'running' | 'waiting' | 'blocked' | 'paused' | 'stopped' | 'discarded' | 'dry-run' | 'published' | 'merged' | 'done'

export interface ScenarioTally {
  passed: number
  partly: number
  failed: number
  // True when Verify recorded results; without them nothing is counted as passed.
  recorded: boolean
}

export interface OrderRecord {
  orderId: string
  seq: number
  title: string
  outcome: OrderOutcome
  // The station it is at (or ended at) and its status.
  at: { station: string; status: string }
  commits: RecordCommits
  stations: StationRecord[]
  totals: { turns: number; tokens: TokenCounts; micros: number; cents: number; runMs: number; runs: number; fails: number }
  // From the first event to the last (or `now`), and from the approval to the pull request.
  wallMs: number
  afterApprovalMs?: number
  interventions: Intervention[]
  counts: {
    answers: number
    approvals: number
    sendBacks: number
    resumes: number
    pauses: number
    budgetRaises: number
    halts: number
    reopens: number
    discards: number
    // What needed a person: all of the above except pauses' automatic resumes. `extraAsks` leaves out the approvals.
    needed: number
    extraAsks: number
  }
  usageLimitPauses: UsageLimitPause[]
  reopenWhen?: string
  scenarios: ScenarioTally
  // Evidence's `notVerified` list from Verify, when it gave one (the D24 list).
  notVerified: string[]
  // The pull request, when the order has reached one. `dryRun` is true until something was pushed.
  pullRequest?: { url?: string; dryRun: boolean }
  review: { acceptedWithoutEdits?: boolean; reviewMinutes?: number }
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const time = (iso: string): number => {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : 0
}
const span = (from: string, to: string): number => Math.max(0, time(to) - time(from))
const FULL_SHA = /^[0-9a-f]{40}$/

function tokensOf(v: unknown): TokenCounts {
  if (!isRecord(v)) return NO_TOKENS
  return { input: num(v.input), output: num(v.output), write5m: num(v.write5m), write1h: num(v.write1h), read: num(v.read) }
}

// REPO_ORDER_LINE has these stations, in this order, with the same `who`, so an adopted app's orders are read the same way.
const whoOf = (station: string): StationRecord['who'] => (ORDER_LINE.who as Record<string, StationRecord['who']>)[station] ?? 'foreman'
const nextStation = (station: string): string | undefined => {
  const i = (ORDER_LINE.stations as readonly string[]).indexOf(station)
  return i >= 0 ? ORDER_LINE.stations[i + 1] : undefined
}

export interface RecordOptions {
  // An ISO time. When given, a station still running, a packet still waiting and a pause still open are counted up to it.
  now?: string
}

/**
 * The scenario results of Verify's last run in `events`, counted. Anything that isn't a passed result is not a pass, and
 * neither is a passed result of a run Verify failed or held (a frozen path changed, say): what it showed doesn't stand. A
 * last run with no results recorded none, whatever an earlier try recorded.
 */
export function scenarioTally(events: FactoryEvent[]): ScenarioTally {
  let results: unknown[] | undefined
  let stood = false
  for (const e of events) {
    if ((e.kind === 'pass' || e.kind === 'fail' || e.kind === 'hold') && e.data.station === 'verify') {
      results = Array.isArray(e.data.results) ? e.data.results : undefined
      stood = e.kind === 'pass'
    }
  }
  const tally: ScenarioTally = { passed: 0, partly: 0, failed: 0, recorded: results !== undefined }
  for (const r of results ?? []) {
    const outcome = isRecord(r) ? r.outcome : undefined
    if (outcome === 'passed' && stood) tally.passed++
    else if (outcome === 'partly') tally.partly++
    else tally.failed++
  }
  return tally
}

/** The commits of an order: the rows' own fields first, then what its events recorded. */
function commitsOf(order: FactoryOrder, events: FactoryEvent[]): RecordCommits {
  const candidates: string[] = []
  const addCandidate = (sha: unknown): void => {
    if (typeof sha === 'string' && FULL_SHA.test(sha) && !candidates.includes(sha)) candidates.push(sha)
  }
  let verified: string | undefined
  let reviewed: string | undefined
  let published: string | undefined
  for (const e of events) {
    const commit = str(e.data.commit)
    if (e.kind === 'pass' && commit && FULL_SHA.test(commit)) {
      if (e.data.station === 'build') addCandidate(commit)
      else if (e.data.station === 'verify') verified = commit
      else if (e.data.station === 'review') reviewed = commit
    }
    if (e.kind === 'published') published = str(e.data.head) ?? published
  }
  addCandidate(order.candidateCommit)
  return {
    ...(order.packetCommit ? { packet: order.packetCommit } : {}),
    ...(order.baseline?.commit ? { baseline: order.baseline.commit } : {}),
    candidates,
    ...((order.verifiedCommit ?? verified) ? { verified: order.verifiedCommit ?? verified } : {}),
    ...((order.reviewedCommit ?? reviewed) ? { reviewed: order.reviewedCommit ?? reviewed } : {}),
    ...((order.publish?.head ?? published) ? { published: order.publish?.head ?? published } : {})
  }
}

/** One work order's record. `events` may hold other orders' events too: only this order's are read. */
export function orderRecord(order: FactoryOrder, events: FactoryEvent[], options: RecordOptions = {}): OrderRecord {
  const mine = events.filter((e) => e.orderId === order.id).sort((a, b) => a.seq - b.seq)
  const byStation = new Map<string, StationRecord & { models: Map<string, number> }>()
  const station = (name: string) => {
    let rec = byStation.get(name)
    if (!rec) {
      rec = { station: name, who: whoOf(name), runs: 0, fails: 0, holds: 0, turns: 0, tokens: NO_TOKENS, micros: 0, cents: 0, ms: 0, waitedMs: 0, models: new Map() }
      byStation.set(name, rec)
    }
    return rec
  }
  const interventions: Intervention[] = []
  const pauses: UsageLimitPause[] = []
  let openPause: UsageLimitPause | undefined
  let running: { station: string; since: string } | undefined
  let waiting: { station: string; since: string } | undefined
  let last: string | undefined
  let firstApproval: string | undefined
  let pullRequestAt: string | undefined
  let pullRequestPassed = false
  let reviewNote: { minutes?: number; acceptedWithoutEdits?: boolean } | undefined
  let receipt: { head?: string; mergeSha?: string } | undefined
  let publishedUrl: string | undefined
  let publishedSeen = false
  let reopenWhen: string | undefined

  const stopRunning = (at: string): void => {
    if (!running) return
    station(running.station).ms += span(running.since, at)
    running = undefined
  }
  const stopWaiting = (at: string): number | undefined => {
    if (!waiting) return undefined
    const ms = span(waiting.since, at)
    station(waiting.station).waitedMs += ms
    waiting = undefined
    return ms
  }

  for (const e of mine) {
    const at = e.at
    const stationName = str(e.data.station)
    switch (e.kind) {
      case 'station-start':
        if (stationName) {
          stopRunning(at)
          station(stationName).runs++
          running = { station: stationName, since: at }
          last = stationName
        }
        break
      case 'spend': {
        const rec = station(running?.station ?? last ?? 'build')
        rec.turns++
        rec.tokens = addTokens(rec.tokens, tokensOf(e.data.tokens ?? e.data.usage))
        rec.micros += num(e.data.micros)
        const model = str(e.data.model)
        if (model) rec.models.set(model, (rec.models.get(model) ?? 0) + 1)
        break
      }
      case 'pass':
      case 'fail':
      case 'hold': {
        const name = stationName ?? running?.station
        stopRunning(at)
        if (name) {
          const rec = station(name)
          rec.cents += num(e.data.spentCents)
          if (e.kind === 'fail') rec.fails++
          if (e.kind === 'hold') rec.holds++
          if (e.kind === 'pass') {
            if (str(e.data.packet)) {
              const next = nextStation(name)
              if (next) waiting = { station: next, since: at }
            }
            if (name === 'pull-request') {
              pullRequestPassed = true
              pullRequestAt = at
            }
          }
        }
        const reopen = str(e.data.reopenWhen)
        if (reopen && e.kind !== 'pass') reopenWhen = reopen
        break
      }
      case 'repacket':
        if (!waiting && stationName) waiting = { station: stationName, since: at }
        break
      case 'approve': {
        const afterMs = stopWaiting(at)
        firstApproval ??= at
        interventions.push({ at, kind: 'approve', ...(stationName ? { station: stationName } : {}), ...(afterMs !== undefined ? { afterMs } : {}) })
        break
      }
      case 'send-back': {
        const afterMs = stopWaiting(at)
        interventions.push({ at, kind: 'send-back', ...(stationName ? { station: stationName } : {}), ...(str(e.data.note) ?? str(e.data.reason) ? { detail: str(e.data.note) ?? str(e.data.reason) } : {}), ...(afterMs !== undefined ? { afterMs } : {}) })
        break
      }
      case 'pause':
        stopRunning(at)
        stopWaiting(at)
        if (e.data.usageLimit === true) {
          openPause = { at, ...(str(e.data.resetsAt) ? { resetsAt: str(e.data.resetsAt) } : {}), open: true }
          pauses.push(openPause)
        } else {
          interventions.push({ at, kind: 'pause', ...(str(e.data.reason) ? { detail: str(e.data.reason) } : {}) })
        }
        break
      case 'resume':
        if (openPause) {
          openPause.waitedMs = span(openPause.at, at)
          openPause.open = false
          openPause = undefined
        }
        // The usage limit's own timer resumes by itself: nobody was needed.
        if (e.data.via !== 'usage-limit') interventions.push({ at, kind: 'resume', ...(str(e.data.via) ? { detail: str(e.data.via) } : {}) })
        break
      case 'limit':
      case 'stop':
        stopRunning(at)
        stopWaiting(at)
        break
      case 'reopen':
        interventions.push({ at, kind: 'reopen', ...(str(e.data.to) ? { station: str(e.data.to) } : {}), ...(str(e.data.note) ? { detail: str(e.data.note) } : {}) })
        break
      case 'answers':
      case 'budget-raised':
      case 'halted':
      case 'unhalted':
      case 'discarded':
        interventions.push({ at, kind: e.kind, ...(str(e.data.reason) ?? str(e.data.reopenWhen) ? { detail: str(e.data.reason) ?? str(e.data.reopenWhen) } : {}) })
        if (e.kind === 'discarded' && str(e.data.reopenWhen)) reopenWhen = str(e.data.reopenWhen)
        break
      case 'review-note': {
        const minutes = num(e.data.minutes)
        const edited = typeof e.data.edited === 'boolean' ? e.data.edited : undefined
        const accepted = typeof e.data.acceptedWithoutEdits === 'boolean' ? e.data.acceptedWithoutEdits : edited === undefined ? undefined : !edited
        reviewNote = { ...(minutes ? { minutes } : {}), ...(accepted !== undefined ? { acceptedWithoutEdits: accepted } : {}) }
        interventions.push({ at, kind: 'review-note', ...(minutes ? { detail: `${minutes} min` } : {}) })
        break
      }
      case 'published':
        publishedSeen = true
        publishedUrl = str(e.data.url) ?? publishedUrl
        break
      case 'ci-receipt':
        receipt = { ...(str(e.data.head) ? { head: str(e.data.head) } : {}), ...(str(e.data.mergeSha) ? { mergeSha: str(e.data.mergeSha) } : {}) }
        break
      default:
        break
    }
  }
  const lastAt = mine.length ? mine[mine.length - 1].at : undefined
  // Time to a pull request ends when it was filed; a note written weeks later doesn't lengthen it.
  const end = pullRequestAt ?? options.now ?? lastAt
  if (options.now) {
    stopRunning(options.now)
    stopWaiting(options.now)
    if (openPause) openPause.waitedMs = span(openPause.at, options.now)
  }

  const commits = commitsOf(order, mine)
  const stations: StationRecord[] = []
  const names = [...(ORDER_LINE.stations as readonly string[]), ...[...byStation.keys()].filter((k) => !(ORDER_LINE.stations as readonly string[]).includes(k))]
  for (const name of names) {
    const rec = byStation.get(name)
    if (!rec) continue
    const { models, ...rest } = rec
    const model = [...models.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0]
    stations.push({ ...rest, cents: rest.cents + Math.ceil(rest.micros / 10_000), ...(model ? { model } : {}) })
  }
  const totals = stations.reduce(
    (t, s) => ({
      turns: t.turns + s.turns,
      tokens: addTokens(t.tokens, s.tokens),
      micros: t.micros + s.micros,
      cents: t.cents + s.cents,
      runMs: t.runMs + s.ms,
      runs: t.runs + (s.who === 'person' ? 0 : s.runs),
      fails: t.fails + s.fails
    }),
    { turns: 0, tokens: NO_TOKENS, micros: 0, cents: 0, runMs: 0, runs: 0, fails: 0 }
  )

  const count = (kind: InterventionKind): number => interventions.filter((i) => i.kind === kind).length
  const approvals = count('approve')
  const needed = interventions.filter((i) => i.kind !== 'unhalted' && i.kind !== 'review-note').length
  const counts = {
    answers: count('answers'),
    approvals,
    sendBacks: count('send-back'),
    resumes: count('resume'),
    pauses: count('pause'),
    budgetRaises: count('budget-raised'),
    halts: count('halted'),
    reopens: count('reopen'),
    discards: count('discarded'),
    needed,
    extraAsks: needed - approvals
  }

  const scenarios = scenarioTally(mine)
  const notVerified = [...mine].reverse().find((e) => e.data.station === 'verify' && Array.isArray(e.data.notVerified))?.data.notVerified
  const reached = pullRequestPassed || order.publish !== undefined || publishedSeen
  const dryRun = order.publish ? order.publish.dryRun : !publishedSeen
  const url = order.publish?.url ?? publishedUrl
  const merged = receipt?.mergeSha !== undefined
  // Lesson 9: the person's own note wins. A receipt says "no edits" only when the PR merged with the published head as
  // its head, and "edited" when it merged with another.
  const fromReceipt = merged && receipt?.head !== undefined && commits.published !== undefined ? receipt.head === commits.published : undefined
  const accepted = order.review?.acceptedWithoutEdits ?? reviewNote?.acceptedWithoutEdits ?? fromReceipt
  const reviewMinutes = order.review?.minutes ?? reviewNote?.minutes

  const status = order.position.status
  const outcome: OrderOutcome = order.discarded
    ? 'discarded'
    : merged
      ? 'merged'
      : reached && !dryRun
        ? 'published'
        : status === 'done'
          ? reached
            ? 'dry-run'
            : 'done'
          : (status as OrderOutcome)

  return {
    orderId: order.id,
    seq: order.seq,
    title: order.spec.title,
    outcome,
    at: { station: order.position.station, status },
    commits,
    stations,
    totals,
    wallMs: mine.length && end ? span(mine[0].at, end) : 0,
    ...(firstApproval && pullRequestAt ? { afterApprovalMs: span(firstApproval, pullRequestAt) } : {}),
    interventions,
    counts,
    usageLimitPauses: pauses,
    ...((order.reopenWhen ?? reopenWhen) ? { reopenWhen: order.reopenWhen ?? reopenWhen } : {}),
    scenarios,
    notVerified: Array.isArray(notVerified) ? notVerified.filter((n): n is string => typeof n === 'string') : [],
    ...(reached ? { pullRequest: { ...(url ? { url } : {}), dryRun } } : {}),
    review: { ...(accepted !== undefined ? { acceptedWithoutEdits: accepted } : {}), ...(reviewMinutes !== undefined ? { reviewMinutes } : {}) }
  }
}

/** Every order of an app, in sequence. */
export function appRecords(orders: FactoryOrder[], events: FactoryEvent[], options: RecordOptions = {}): OrderRecord[] {
  return [...orders].sort((a, b) => a.seq - b.seq).map((o) => orderRecord(o, events, options))
}

// ---- the scorecard ----

export interface Scorecard {
  orders: number
  discarded: number
  // Orders that reached a pull request (a dry run counts: the line ended where it should), and how many were really pushed.
  reachedPr: number
  published: number
  merged: number
  // Of the orders that reached a pull request: accepted as they were, edited, and not yet said.
  acceptedWithoutEdits: number
  edited: number
  acceptanceUnknown: number
  // Verified: results recorded and every scenario passed. A partly verified order is in `partlyVerified`, never here.
  verified: number
  partlyVerified: number
  scenarios: { passed: number; partly: number; failed: number }
  tries: number
  failedTries: number
  turns: number
  tokens: number
  cents: number
  // Time stations spent running, and the average from the first event to the pull request over the orders that got there.
  runMs: number
  avgMsToPr?: number
  avgTokensPerPr?: number
  interventions: { answers: number; approvals: number; sendBacks: number; resumes: number; budgetRaises: number; halts: number; reopens: number; discards: number; needed: number; extraAsks: number }
  usageLimit: { pauses: number; waitedMs: number }
  review: { minutes: number; orders: number; avgMinutes?: number }
}

/** The records added up. */
export function scorecardOf(records: OrderRecord[]): Scorecard {
  const card: Scorecard = {
    orders: records.length,
    discarded: 0,
    reachedPr: 0,
    published: 0,
    merged: 0,
    acceptedWithoutEdits: 0,
    edited: 0,
    acceptanceUnknown: 0,
    verified: 0,
    partlyVerified: 0,
    scenarios: { passed: 0, partly: 0, failed: 0 },
    tries: 0,
    failedTries: 0,
    turns: 0,
    tokens: 0,
    cents: 0,
    runMs: 0,
    interventions: { answers: 0, approvals: 0, sendBacks: 0, resumes: 0, budgetRaises: 0, halts: 0, reopens: 0, discards: 0, needed: 0, extraAsks: 0 },
    usageLimit: { pauses: 0, waitedMs: 0 },
    review: { minutes: 0, orders: 0 }
  }
  let prMs = 0
  let prTokens = 0
  for (const r of records) {
    if (r.outcome === 'discarded') card.discarded++
    if (r.pullRequest) {
      card.reachedPr++
      prMs += r.wallMs
      prTokens += tokenTotal(r.totals.tokens)
      if (!r.pullRequest.dryRun) card.published++
      if (r.review.acceptedWithoutEdits === true) card.acceptedWithoutEdits++
      else if (r.review.acceptedWithoutEdits === false) card.edited++
      else card.acceptanceUnknown++
    }
    if (r.outcome === 'merged') card.merged++
    // Partly is its own bucket: an order with any partly scenario is partly verified, whatever else passed.
    const s = r.scenarios
    if (s.recorded && s.partly > 0 && s.failed === 0) card.partlyVerified++
    else if (s.recorded && s.passed > 0 && s.partly === 0 && s.failed === 0) card.verified++
    card.scenarios.passed += s.passed
    card.scenarios.partly += s.partly
    card.scenarios.failed += s.failed
    card.tries += r.totals.runs
    card.failedTries += r.totals.fails
    card.turns += r.totals.turns
    card.tokens += tokenTotal(r.totals.tokens)
    card.cents += r.totals.cents
    card.runMs += r.totals.runMs
    const c = r.counts
    const i = card.interventions
    i.answers += c.answers
    i.approvals += c.approvals
    i.sendBacks += c.sendBacks
    i.resumes += c.resumes
    i.budgetRaises += c.budgetRaises
    i.halts += c.halts
    i.reopens += c.reopens
    i.discards += c.discards
    i.needed += c.needed
    i.extraAsks += c.extraAsks
    card.usageLimit.pauses += r.usageLimitPauses.length
    card.usageLimit.waitedMs += r.usageLimitPauses.reduce((sum, p) => sum + (p.waitedMs ?? 0), 0)
    if (r.review.reviewMinutes !== undefined) {
      card.review.minutes += r.review.reviewMinutes
      card.review.orders++
    }
  }
  if (card.reachedPr) {
    card.avgMsToPr = Math.round(prMs / card.reachedPr)
    card.avgTokensPerPr = Math.round(prTokens / card.reachedPr)
  }
  if (card.review.orders) card.review.avgMinutes = Math.round((card.review.minutes / card.review.orders) * 10) / 10
  return card
}

export interface AppScorecard {
  appId: string
  name: string
  folder: string
  card: Scorecard
}

/** One app's scorecard from its orders and every event of the app. */
export function appScorecard(app: Pick<FactoryApp, 'id' | 'name' | 'folder'>, orders: FactoryOrder[], events: FactoryEvent[], options: RecordOptions = {}): AppScorecard {
  const card = scorecardOf(appRecords(orders, events, options))
  // Halts are appended to the app line (no order): the app's own record of them.
  const appLevel = events.filter((e) => e.orderId === null && e.kind === 'halted').length
  card.interventions.halts += appLevel
  card.interventions.needed += appLevel
  card.interventions.extraAsks += appLevel
  return { appId: app.id, name: app.name, folder: app.folder, card }
}

/** Several apps' cards added together. */
export function sumScorecards(cards: Scorecard[]): Scorecard {
  const sum = scorecardOf([])
  let prMs = 0
  let prTokens = 0
  for (const c of cards) {
    sum.orders += c.orders
    sum.discarded += c.discarded
    sum.reachedPr += c.reachedPr
    sum.published += c.published
    sum.merged += c.merged
    sum.acceptedWithoutEdits += c.acceptedWithoutEdits
    sum.edited += c.edited
    sum.acceptanceUnknown += c.acceptanceUnknown
    sum.verified += c.verified
    sum.partlyVerified += c.partlyVerified
    sum.scenarios.passed += c.scenarios.passed
    sum.scenarios.partly += c.scenarios.partly
    sum.scenarios.failed += c.scenarios.failed
    sum.tries += c.tries
    sum.failedTries += c.failedTries
    sum.turns += c.turns
    sum.tokens += c.tokens
    sum.cents += c.cents
    sum.runMs += c.runMs
    for (const k of Object.keys(sum.interventions) as (keyof Scorecard['interventions'])[]) sum.interventions[k] += c.interventions[k]
    sum.usageLimit.pauses += c.usageLimit.pauses
    sum.usageLimit.waitedMs += c.usageLimit.waitedMs
    sum.review.minutes += c.review.minutes
    sum.review.orders += c.review.orders
    prMs += (c.avgMsToPr ?? 0) * c.reachedPr
    prTokens += (c.avgTokensPerPr ?? 0) * c.reachedPr
  }
  if (sum.reachedPr) {
    sum.avgMsToPr = Math.round(prMs / sum.reachedPr)
    sum.avgTokensPerPr = Math.round(prTokens / sum.reachedPr)
  }
  if (sum.review.orders) sum.review.avgMinutes = Math.round((sum.review.minutes / sum.review.orders) * 10) / 10
  return sum
}

// ---- the baseline file ----

const count = z.number().int().min(0)
const planBaseline = z
  .object({
    // The app's name or the base name of its folder, as `scorecard` is given it.
    app: z.string().trim().min(1),
    orders: count.optional(),
    reachedPr: count.optional(),
    acceptedWithoutEdits: count.optional(),
    tries: count.optional(),
    turns: count.optional(),
    tokens: count.optional(),
    // Wall-clock minutes by hand, from the plan to a pull request.
    minutes: z.number().min(0).optional(),
    reviewMinutes: z.number().min(0).optional(),
    interventions: count.optional(),
    usd: z.number().min(0).optional(),
    note: z.string().optional()
  })
  .strict()

/** The hand-written baseline `scorecard --baseline <file>` reads: what the same plans took by hand, one entry per app. */
export const factoryBaselineSchema = z
  .object({
    version: z.literal(1),
    name: z.string().trim().min(1).optional(),
    plans: z.array(planBaseline).min(1)
  })
  .strict()
export type FactoryBaseline = z.infer<typeof factoryBaselineSchema>
export type PlanBaseline = z.infer<typeof planBaseline>

export function parseBaseline(raw: unknown): { baseline: FactoryBaseline; problems: [] } | { problems: string[] } {
  const parsed = factoryBaselineSchema.safeParse(raw)
  if (parsed.success) return { baseline: parsed.data, problems: [] }
  return { problems: parsed.error.issues.map((issue) => `${issue.path.length ? issue.path.join('.') : 'baseline'}: ${issue.message}`) }
}

export type BaselineMeasure = Exclude<keyof PlanBaseline, 'app' | 'note'>
export const BASELINE_MEASURES: readonly BaselineMeasure[] = ['orders', 'reachedPr', 'acceptedWithoutEdits', 'tries', 'turns', 'tokens', 'minutes', 'reviewMinutes', 'interventions', 'usd']

export interface MeasureComparison {
  measure: BaselineMeasure
  factory: number
  baseline: number
  // factory - baseline
  delta: number
}
export interface PlanComparison {
  app: string
  // The scorecard it was matched with, or null when no scorecard named it.
  matched: string | null
  measures: MeasureComparison[]
}

/** What each baseline measure is in the scorecard, in the baseline's units. */
export function scorecardMeasures(card: Scorecard): Record<BaselineMeasure, number> {
  return {
    orders: card.orders,
    reachedPr: card.reachedPr,
    acceptedWithoutEdits: card.acceptedWithoutEdits,
    tries: card.tries,
    turns: card.turns,
    tokens: card.tokens,
    minutes: Math.round(card.runMs / 6000) / 10,
    reviewMinutes: card.review.minutes,
    interventions: card.interventions.needed,
    usd: card.cents / 100
  }
}

const sameApp = (card: AppScorecard, word: string): boolean => {
  const w = word.trim().toLowerCase()
  const base = card.folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
  return card.name.toLowerCase() === w || base.toLowerCase() === w
}

/** Each baseline plan beside the scorecard of the app it names. A plan no scorecard names is listed with `matched: null`. */
export function compareBaseline(cards: AppScorecard[], baseline: FactoryBaseline): PlanComparison[] {
  return baseline.plans.map((plan) => {
    const card = cards.find((c) => sameApp(c, plan.app))
    if (!card) return { app: plan.app, matched: null, measures: [] }
    const mine = scorecardMeasures(card.card)
    const measures: MeasureComparison[] = []
    for (const measure of BASELINE_MEASURES) {
      const b = plan[measure]
      if (typeof b !== 'number') continue
      measures.push({ measure, factory: mine[measure], baseline: b, delta: Math.round((mine[measure] - b) * 100) / 100 })
    }
    return { app: plan.app, matched: card.name, measures }
  })
}
