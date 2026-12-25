import { stable } from './flows'

export type Who = 'agent' | 'person' | 'foreman'
export type LineStatus = 'queued' | 'running' | 'waiting' | 'paused' | 'blocked' | 'stopped' | 'done'
export const LINE_ENDED: readonly LineStatus[] = ['stopped', 'done']
export const MAX_TRIES = 3

export interface LineDef<S extends string> {
  name: string
  version: number
  stations: readonly S[]
  who: Readonly<Record<S, Who>>
  // Where a failed station goes back to (absent: itself). Its tries are counted under the target.
  failTo: Readonly<Partial<Record<S, S>>>
  // Where a person's send-back goes (only person stations; absent: send-back is refused).
  sendBackTo: Readonly<Partial<Record<S, S>>>
  // The stations a finished line may be reopened at (`reopen`); empty: a done line stays done.
  reopenTo: readonly S[]
}

export const ORDER_STATIONS = ['spec', 'approve', 'tests', 'build', 'verify', 'review', 'pull-request'] as const
export type OrderStation = (typeof ORDER_STATIONS)[number]
export const APP_STATIONS = ['shape', 'approve', 'setup'] as const
export type NewAppStation = (typeof APP_STATIONS)[number]
// An adopted repository's app line (docs/research/software-factory-adopt.md, D41).
export const REPO_APP_STATIONS = ['copy', 'profile', 'confirm', 'baseline', 'request', 'shape', 'approve'] as const
export type RepoAppStation = (typeof REPO_APP_STATIONS)[number]
export type AppStation = NewAppStation | RepoAppStation

export const ORDER_LINE: LineDef<OrderStation> = {
  name: 'default',
  version: 1,
  stations: ORDER_STATIONS,
  who: {
    spec: 'agent',
    approve: 'person',
    tests: 'agent',
    build: 'agent',
    verify: 'foreman',
    review: 'agent',
    'pull-request': 'foreman'
  },
  failTo: { verify: 'build', review: 'build' },
  sendBackTo: { approve: 'spec' },
  reopenTo: ['build', 'spec']
}

export const APP_LINE: LineDef<AppStation> = {
  name: 'app',
  version: 1,
  stations: APP_STATIONS,
  // Each app line says who runs its own stations only; `AppStation` covers both lines'.
  who: { shape: 'agent', approve: 'person', setup: 'foreman' } as Record<AppStation, Who>,
  failTo: {},
  sendBackTo: { approve: 'shape' },
  reopenTo: []
}

// D41: a finished line reopens at `request` (another request) or `baseline` (main or its lockfile moved).
export const REPO_LINE: LineDef<AppStation> = {
  name: 'repo',
  version: 1,
  stations: REPO_APP_STATIONS,
  who: { copy: 'foreman', profile: 'foreman', confirm: 'person', baseline: 'foreman', request: 'person', shape: 'agent', approve: 'person' } as Record<AppStation, Who>,
  failTo: {},
  sendBackTo: { approve: 'shape' },
  reopenTo: ['request', 'baseline']
}

// D42: a rebase onto a moved main sends a candidate back through Verify, so `verify` can be reopened too.
export const REPO_ORDER_LINE: LineDef<OrderStation> = { ...ORDER_LINE, name: 'repo-order', reopenTo: ['build', 'spec', 'verify'] }

/**
 * The line an app or one of its work orders follows. `app.line` records the work-order line's name, so an adopted app is
 * the one whose work orders follow `REPO_ORDER_LINE`.
 */
export function lineOf(app: { line: { name: string } }, on: 'app' | 'order'): LineDef<string> {
  const repo = app.line.name === REPO_ORDER_LINE.name
  if (on === 'order') return repo ? REPO_ORDER_LINE : ORDER_LINE
  return repo ? REPO_LINE : APP_LINE
}

export interface LinePosition<S extends string> {
  station: S
  status: LineStatus
  tries: Partial<Record<S, number>>
  // Set when it waits at a person station: the hash of the packet shown. Cleared when it leaves.
  packetHash?: string
  // Why it is blocked, paused or stopped.
  reason?: string
}

export type LineEvent<S extends string> =
  | { kind: 'start' }
  | { kind: 'station-start'; station: S }
  | { kind: 'recovered'; station: S }
  | { kind: 'pass'; station: S; packet?: string }
  | { kind: 'fail'; station: S; reason: string }
  | { kind: 'approve'; station: S; packet: string }
  | { kind: 'send-back'; station: S; note: string }
  | { kind: 'limit'; reason: string }
  | { kind: 'stop'; reason?: string }
  // Line v2 (docs/research/software-factory-impl-2.md §2.1)
  | { kind: 'repacket'; station: S; packet: string }
  | { kind: 'hold'; station: S; reason: string }
  | { kind: 'pause'; reason: string }
  | { kind: 'resume' }
  | { kind: 'reopen'; to: S; note: string }
  // An adopted repository's Refresh: the order's commits moved onto a newer base, and its line goes back to `to`.
  | { kind: 'rebase'; to: S; note: string }

export type LineRefusal = { code: 'not-allowed' | 'packet-changed'; message: string }
export type LineStepResult<S extends string> = { ok: true; position: LinePosition<S> } | { ok: false; refusal: LineRefusal }

export function initialPosition<S extends string>(line: LineDef<S>): LinePosition<S> {
  return { station: line.stations[0], status: 'queued', tries: {} }
}

function refuse<S extends string>(code: LineRefusal['code'], message: string): LineStepResult<S> {
  return { ok: false, refusal: { code, message } }
}

function enter<S extends string>(line: LineDef<S>, at: LinePosition<S>, station: S, tries = at.tries): LinePosition<S> {
  return { station, status: line.who[station] === 'person' ? 'waiting' : 'running', tries }
}

// The station after `at`, entered; or done when there is none. Null when it would enter a person station without a packet.
function advance<S extends string>(line: LineDef<S>, at: LinePosition<S>, packet?: string): LinePosition<S> | null {
  const next = line.stations[line.stations.indexOf(at.station) + 1]
  if (next === undefined) return { station: at.station, status: 'done', tries: at.tries }
  const entered = enter(line, at, next)
  if (line.who[next] !== 'person') return entered
  return packet ? { ...entered, packetHash: packet } : null
}

function notAllowed<S extends string>(at: LinePosition<S>, event: LineEvent<S>): LineStepResult<S> {
  const what = at.status === 'done' || at.status === 'stopped' ? `is ${at.status}` : `is ${at.status} at ${at.station}`
  return refuse('not-allowed', `A work order that ${what} can't ${event.kind.replace('-', ' ')}.`)
}

/** The event kinds a position accepts. Answers on kind, status and station only; payloads are checked by `lineStep`. */
export function allowedEvents<S extends string>(line: LineDef<S>, at: LinePosition<S>): LineEvent<S>['kind'][] {
  const kinds: LineEvent<S>['kind'][] = []
  const person = line.who[at.station] === 'person'
  if (at.status === 'queued') kinds.push('start')
  if (at.status === 'running' && !person) kinds.push('station-start')
  if (at.status === 'running') kinds.push('recovered')
  if (at.status === 'running' && !person) kinds.push('pass', 'fail')
  if (at.status === 'waiting' && person) kinds.push('approve')
  if (at.status === 'waiting' && person && line.sendBackTo[at.station] !== undefined) kinds.push('send-back')
  if (at.status === 'waiting' && person) kinds.push('repacket')
  if (at.status === 'running' && !person) kinds.push('hold')
  if (at.status === 'running' || at.status === 'waiting') kinds.push('limit', 'pause')
  if (at.status === 'paused' || at.status === 'blocked' || at.status === 'stopped') kinds.push('resume')
  if (at.status === 'done' && line.reopenTo.length > 0) kinds.push('reopen')
  // Only the line a moved base can send back to Verify (D42), and never while a station or a person has it.
  if (line.reopenTo.includes('verify' as S) && (at.status === 'done' || at.status === 'blocked' || at.status === 'paused')) kinds.push('rebase')
  if (!LINE_ENDED.includes(at.status)) kinds.push('stop')
  return kinds
}

export function lineStep<S extends string>(line: LineDef<S>, at: LinePosition<S>, event: LineEvent<S>): LineStepResult<S> {
  // Rule 0: an event for another station than the one it is at is refused.
  if ('station' in event && event.station !== at.station) {
    return refuse('not-allowed', `A work order at ${at.station} can't take an event for ${event.station}.`)
  }
  if (!allowedEvents(line, at).includes(event.kind)) return notAllowed(at, event)

  switch (event.kind) {
    case 'start':
      return { ok: true, position: enter(line, at, line.stations[0]) }
    case 'station-start':
    case 'recovered':
      return { ok: true, position: at }
    case 'pass': {
      const position = advance(line, at, event.packet)
      if (!position) return refuse('not-allowed', "A person station needs the packet's hash.")
      return { ok: true, position }
    }
    case 'fail': {
      const target = line.failTo[at.station] ?? at.station
      const k = (at.tries[target] ?? 0) + 1
      const tries = { ...at.tries, [target]: k }
      if (k >= MAX_TRIES) return { ok: true, position: { station: at.station, status: 'blocked', tries, reason: event.reason } }
      return { ok: true, position: enter(line, at, target, tries) }
    }
    case 'approve': {
      // A position waiting without a hash approves nothing, so an approve can never match an absent hash.
      if (!at.packetHash || event.packet !== at.packetHash) {
        return refuse('packet-changed', `What you approved is not what is waiting at ${at.station} now. Read it again before approving.`)
      }
      const position = advance(line, at)
      if (!position) return notAllowed(at, event)
      return { ok: true, position }
    }
    case 'send-back': {
      const target = line.sendBackTo[at.station]
      if (target === undefined) return notAllowed(at, event)
      return { ok: true, position: enter(line, at, target) }
    }
    case 'limit':
    case 'pause':
      return { ok: true, position: { ...at, status: 'paused', reason: event.reason } }
    case 'repacket':
      return { ok: true, position: { ...at, packetHash: event.packet } }
    case 'hold':
      // A hold is not a failure: no try is counted.
      return { ok: true, position: { station: at.station, status: 'blocked', tries: at.tries, reason: event.reason } }
    case 'resume': {
      // A blocked line starts its tries over (the history stays in the events); a person station waits for a packet again.
      const target = line.failTo[at.station] ?? at.station
      const tries = at.status === 'blocked' ? { ...at.tries, [target]: 0 } : at.tries
      return { ok: true, position: enter(line, at, at.station, tries) }
    }
    case 'reopen':
      if (!line.reopenTo.includes(event.to)) return refuse('not-allowed', `A work order can't be reopened at ${event.to}.`)
      return { ok: true, position: enter(line, at, event.to) }
    case 'rebase':
      // No try is counted: the base moving is not the builder's failure.
      return { ok: true, position: enter(line, at, event.to) }
    case 'stop':
      return { ok: true, position: { ...at, status: 'stopped', reason: event.reason ?? 'Stopped by you.' } }
  }
}

/** Fold events from the start. Throws naming the index and the refusal on the first event refused. */
export function foldLine<S extends string>(line: LineDef<S>, events: readonly LineEvent<S>[]): LinePosition<S> {
  let at = initialPosition(line)
  events.forEach((event, i) => {
    const result = lineStep(line, at, event)
    if (!result.ok) throw new Error(`Event ${i} (${event.kind}) was refused: ${result.refusal.message}`)
    at = result.position
  })
  return at
}

export type ScenarioKind = 'new' | 'keep'
export interface FactoryScenario {
  id: string
  kind: ScenarioKind
  text: string
}
export interface OrderSpec {
  title: string
  scenarios: FactoryScenario[]
  // An adopted repository's orders only (D53, D55), each left out when absent: the paths it may change, the pull request's
  // summary and Why, its release note lines, and the work orders that must merge first.
  paths?: string[]
  summary?: string
  why?: string
  releaseNote?: string[]
  dependsOn?: number[]
}
export const MAX_SCENARIOS = 30
export const MAX_TITLE = 120
export const MAX_SCENARIO_TEXT = 2000

/** Problems in plain words; empty when valid. */
export function orderSpecProblems(spec: OrderSpec): string[] {
  const problems: string[] = []
  const title = spec.title.trim()
  if (!title) problems.push('The work order needs a title.')
  else if (title.length > MAX_TITLE) problems.push(`The title is over ${MAX_TITLE} characters.`)
  if (spec.scenarios.length === 0) problems.push('The work order needs at least one scenario.')
  if (spec.scenarios.length > MAX_SCENARIOS) problems.push(`The work order has more than ${MAX_SCENARIOS} scenarios.`)
  const seen = new Set<string>()
  for (const s of spec.scenarios) {
    if (!/^S\d{1,3}$/.test(s.id)) problems.push(`Scenario id "${s.id}" must look like S1 (S and one to three digits).`)
    else if (seen.has(s.id)) problems.push(`Scenario id ${s.id} is used twice.`)
    seen.add(s.id)
    if (!s.text.trim()) problems.push(`Scenario ${s.id} has no text.`)
    else if (s.text.length > MAX_SCENARIO_TEXT) problems.push(`Scenario ${s.id} is over ${MAX_SCENARIO_TEXT} characters.`)
    if (s.kind !== 'new' && s.kind !== 'keep') problems.push(`Scenario ${s.id} must be "new" or "keep".`)
  }
  if (spec.scenarios.length > 0 && !spec.scenarios.some((s) => s.kind === 'new')) {
    problems.push('The work order needs at least one "new" scenario; there is nothing to build.')
  }
  return problems
}

export interface Spend {
  limitCents: number
  spentCents: number
}
// Money is kept in whole cents.
export const MAX_LIMIT_CENTS = 1_000_000 // $10,000
export const DEFAULT_APP_LIMIT_CENTS = 2_500 // $25

/** '60', '12.5' and '12.50' give cents; anything else gives a problem in words. */
export function parseLimitUsd(input: string): { cents: number } | { problem: string } {
  const t = input.trim().replace(/^\$/, '')
  if (!t) return { problem: 'Enter an amount in dollars, such as 25.' }
  if (t.startsWith('-')) return { problem: 'The limit can\'t be negative.' }
  if (/^\d+\.\d{3,}$/.test(t)) return { problem: 'Use at most two decimals, such as 12.50.' }
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(t)
  if (!m) return { problem: `"${input.trim()}" is not an amount in dollars.` }
  const cents = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'))
  if (cents === 0) return { problem: 'The limit must be more than zero.' }
  if (cents > MAX_LIMIT_CENTS) return { problem: `The limit can't be more than ${usdText(MAX_LIMIT_CENTS)}.` }
  return { cents }
}

export function addSpend(s: Spend, cents: number): Spend {
  if (!Number.isInteger(cents) || cents < 0) throw new Error(`Spend must be a whole number of cents, not negative: ${cents}`)
  return { limitCents: s.limitCents, spentCents: s.spentCents + cents }
}

/** What the model credential is: a Claude subscription (the budget is model calls) or an API key (the budget is dollars). */
export type BudgetMode = 'subscription' | 'api'
export interface TurnSpend {
  turnLimit: number
  turnsUsed: number
}
// Model calls ("turns"), subscription mode (D20): per order and per app.
export const DEFAULT_ORDER_TURNS = 300
export const DEFAULT_APP_TURNS = 1_500
export const MAX_TURNS = 1_000_000

/** '300' gives 300; anything else gives a problem in words. */
export function parseTurns(input: string): { turns: number } | { problem: string } {
  const t = input.trim()
  if (!/^\d+$/.test(t)) return { problem: `"${t}" is not a whole number of model calls, such as 300.` }
  const turns = Number(t)
  if (turns < 1) return { problem: 'The turn limit must be at least 1.' }
  if (turns > MAX_TURNS) return { problem: `The turn limit can't be more than ${MAX_TURNS}.` }
  return { turns }
}

/** Turns left in a budget that has a turn limit; undefined when it has none (month-1 rows). */
export function turnsLeft(s: { turnLimit?: number; turnsUsed?: number }): number | undefined {
  return s.turnLimit === undefined ? undefined : Math.max(0, s.turnLimit - (s.turnsUsed ?? 0))
}

/**
 * True when the budget is used up. API mode counts dollars (month 1's rule); subscription mode counts model calls and
 * never reads cents: a row without a turn limit has no turn budget.
 */
export function limitReached(s: Partial<Spend> & Partial<TurnSpend>, mode: BudgetMode = 'api'): boolean {
  if (mode === 'subscription') return s.turnLimit !== undefined && (s.turnsUsed ?? 0) >= s.turnLimit
  return s.limitCents !== undefined && (s.spentCents ?? 0) >= s.limitCents
}

/** 1234 gives '$12.34'. */
export function usdText(cents: number): string {
  const whole = Math.floor(Math.abs(cents) / 100)
  const rest = String(Math.abs(cents) % 100).padStart(2, '0')
  return `${cents < 0 ? '-' : ''}$${whole}.${rest}`
}

export interface AppPacket {
  kind: 'app'
  plan: { sha256: string }
  // 'web' after Shape resolves 'auto'
  target: string
  profile: { name: string; version: number } | null
  line: { name: string; version: number }
  limitCents: number
  // The fields below are left out when absent, so a month-1 packet hashes exactly as before (D29).
  turnLimit?: number
  files?: Record<string, string>
  answers?: Record<string, { text: string; recommended: boolean }>
  estimate?: { turns?: number; cents?: number }
  orders: { seq: number; title: string; scenarios: FactoryScenario[]; paths?: string[]; releaseNote?: string[]; dependsOn?: number[] }[]
}
export interface OrderPacket {
  kind: 'order'
  appId: string
  seq: number
  title: string
  scenarios: FactoryScenario[]
  profile: { name: string; version: number } | null
  line: { name: string; version: number }
  // Left out when absent (D29).
  turnLimit?: number
  files?: Record<string, string>
  dependencies?: string[]
  packetCommit?: string
  // An adopted repository's order (D55), each left out when absent.
  paths?: string[]
  summary?: string
  why?: string
  releaseNote?: string[]
}

const byId = (scenarios: readonly FactoryScenario[]): FactoryScenario[] =>
  [...scenarios].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

/** The canonical text of a packet; main hashes it with sha256. Scenarios (and an app's orders) are put in a fixed order first. */
export function packetText(p: AppPacket | OrderPacket): string {
  if (p.kind === 'order') return stable({ ...p, scenarios: byId(p.scenarios) })
  const orders = [...p.orders].sort((a, b) => a.seq - b.seq).map((o) => ({ ...o, scenarios: byId(o.scenarios) }))
  return stable({ ...p, orders })
}

export type AppPhase = AppStation | 'building' | 'done' | 'paused' | 'blocked' | 'stopped'

/**
 * Stopped, paused and blocked come from the app line; else the app line's station while it isn't done. Once it is done:
 * 'done' when every order is done, 'stopped' when every order has ended and at least one is stopped, else 'building'.
 * A discarded order is out of the count (D37).
 */
export function appPhase(
  app: LinePosition<AppStation>,
  orders: readonly { position: LinePosition<OrderStation>; discarded?: boolean }[]
): AppPhase {
  if (app.status === 'stopped' || app.status === 'paused' || app.status === 'blocked') return app.status
  if (app.status !== 'done') return app.station
  const live = orders.filter((o) => !o.discarded)
  if (live.every((o) => o.position.status === 'done')) return 'done'
  const ended = live.every((o) => LINE_ENDED.includes(o.position.status))
  if (ended && live.some((o) => o.position.status === 'stopped')) return 'stopped'
  return 'building'
}

/** The order the line works on: the lowest seq that isn't done or discarded. A stopped order stays current. */
export function currentOrder<T extends { seq: number; position: LinePosition<OrderStation>; discarded?: boolean }>(orders: readonly T[]): T | undefined {
  let found: T | undefined
  for (const o of orders) {
    if (o.discarded) continue
    if (o.position.status !== 'done' && (found === undefined || o.seq < found.seq)) found = o
  }
  return found
}

const because = (reason?: string): string => (reason ? ` ${reason.replace(/\s+$/, '')}` : '')

/** Why a paused line is paused, when it is the plan's usage limit (D21). */
export interface PausedFor {
  usageLimit: true
  // An ISO time; absent when the limit's reset isn't known.
  resetsAt?: string
}

/**
 * What needs a person, in one sentence, or undefined. Checks the app line first, then the current order. A pause for the
 * plan's usage limit with a known reset time needs nobody: it resumes by itself (D21).
 */
export function needsYou(
  appRef: string,
  app: LinePosition<AppStation>,
  order?: { seq: number; position: LinePosition<OrderStation>; pausedFor?: PausedFor; publish?: { planHash: string; url?: string; dryRun: boolean } },
  appPausedFor?: PausedFor
): string | undefined {
  // `approve <app>` only approves the app line; an order is approved as <app>/<n>.
  const ask = (ref: string): string =>
    `read it with \`foreman factory show ${ref} --packet\`, then run \`foreman factory approve ${ref} --packet <hash>\`.`
  const unknownReset = (ref: string): string => ` The plan’s usage limit was reached and when it resets isn’t known: run \`foreman factory resume ${ref}\` once it has.`
  if (app.status === 'waiting' && app.station === 'confirm') {
    return `The app is waiting for you to confirm its profile: read it with \`foreman factory profile ${appRef}\`, then run \`foreman factory profile ${appRef} --confirm <hash>\`.`
  }
  if (app.status === 'waiting' && app.station === 'request') return `The app is waiting for your request: \`foreman factory request ${appRef} --file <file>\`.`
  if (app.status === 'waiting') return `The app is waiting at ${app.station} for you: ${ask(appRef)}`
  if (app.status === 'blocked') return `The app is blocked at ${app.station}.${because(app.reason)}`
  if (app.status === 'paused') {
    if (appPausedFor?.usageLimit) return appPausedFor.resetsAt ? undefined : `The app is paused.${unknownReset(appRef)}`
    return `The app is paused.${because(app.reason)}`
  }
  if (!order) return undefined
  const { seq, position } = order
  if (position.status === 'waiting') {
    return `Work order ${seq} is waiting at ${position.station} for you: ${ask(`${appRef}/${seq}`)}`
  }
  if (position.status === 'blocked') return `Work order ${seq} is blocked at ${position.station}.${because(position.reason)}`
  if (position.status === 'paused') {
    if (order.pausedFor?.usageLimit) return order.pausedFor.resetsAt ? undefined : `Work order ${seq} is paused.${unknownReset(`${appRef}/${seq}`)}`
    return `Work order ${seq} is paused.${because(position.reason)}`
  }
  if (position.status === 'stopped') return `Work order ${seq} was stopped.${because(position.reason)}`
  // The factory never publishes on its own (the owner's decision): a finished order whose plan was not yet pushed waits for you.
  if (position.status === 'done' && order.publish && order.publish.dryRun && !order.publish.url) {
    const ref = `${appRef}/${seq}`
    return `Work order ${seq} is ready to publish: read \`foreman factory publish ${ref} --dry-run\`, then run \`foreman factory publish ${ref} --plan ${order.publish.planHash}\`.`
  }
  return undefined
}

export interface RepoSource {
  kind: 'repo'
  // The GitHub `owner/name`'s URL, or the absolute path of a repository on this computer. Never holds a token.
  url: string
  // The branch orders start from and pull requests target.
  base: string
  // Absent until Copy has run.
  baseCommit?: string
  // The gh account a private repository is read with.
  account?: string
  // Fingerprints of secret-scan findings the owner exempted when adopting, one finding each (never a whole file).
  notSecrets?: string[]
  // The base tree's size at Copy.
  files?: number
  bytes?: number
  // Absent until the owner confirms the profile.
  profile?: { blob: string; fingerprint: string }
}
// `factory_settings` keys of an adopted repository: the last Baseline's report, and the tests the owner set aside.
export const baselineSetting = (appId: string): string => `baseline:${appId}`
export const quarantineSetting = (appId: string): string => `quarantine:${appId}`

export interface FactoryApp {
  // randomUUID
  id: string
  // The folder's base name.
  name: string
  // Absolute, as path.resolve gives it.
  folder: string
  plan: { path: string; sha256: string; bytes: number }
  // 'web' | 'auto' ('auto' becomes 'web' when the Shape stub passes)
  target: string
  profile: { name: string; version: number; fingerprint: string } | null
  // ORDER_LINE's, or REPO_ORDER_LINE's for an adopted repository
  line: { name: string; version: number }
  // Set for an adopted repository (D40): what was copied, from where, and the profile the owner confirmed (D44).
  source?: RepoSource
  limitCents: number
  spentCents: number
  // What the egress proxy metered, in micro-dollars (spentCents is this, rounded up to whole cents).
  meteredMicros?: number
  // Subscription mode's budget, in model calls (D20); absent on a month-1 app. Token counts are always in the events.
  turnLimit?: number
  turnsUsed?: number
  position: LinePosition<AppStation>
  // Set while the app line is paused for the plan's usage limit (D21).
  pausedFor?: PausedFor
  // Shape's four files (by blob sha), its questions, and the person's answers (§2.2).
  shape?: {
    files: Record<'spec' | 'features' | 'target' | 'changes', string>
    questions: FactoryQuestion[]
    estimate?: { turns?: number; cents?: number }
    planCoverage: { heading: string; where: 'spec' | 'changes' | 'missing' }[]
  }
  answers?: Record<string, { text: string; recommended: boolean; at: string }>
  setup?: { commit: string; checks: CheckRun[] }
  createdAt: string
  updatedAt: string
}
/** A question Shape asks before the app is approved, with the answer it recommends (S1 defines how they are read). */
export interface FactoryQuestion {
  id: string
  text: string
  recommended: string
  // Why Shape asks, when it said.
  why?: string
}
export interface FactoryOrder {
  id: string
  appId: string
  // 1, 2, …
  seq: number
  spec: OrderSpec
  position: LinePosition<OrderStation>
  spentCents: number
  meteredMicros?: number
  // Subscription mode's budget for this order, in model calls (D20); absent on a month-1 order.
  turnLimit?: number
  turnsUsed?: number
  // The packet approved at this order's Approve (its hash), once approved.
  approvedPacket?: string
  // The 40-hex commit Verify and Review recorded, from their pass events (F5).
  verifiedCommit?: string
  reviewedCommit?: string
  // What the stations wrote (each key only from its own station: STATION_WRITES in main/factory.ts).
  files?: Record<string, string>
  dependencies?: string[]
  packetCommit?: string
  baseline?: { commit: string; frozen: { path: string; blob: string }[]; scripts: string; withheld: { id: string; scenario: string; blob: string }[] }
  candidateCommit?: string
  publish?: { planHash: string; url?: string; head?: string; dryRun: boolean }
  // A discarded order no longer holds the line (D37); the person says when it could be worth reopening (lesson 8).
  discarded?: boolean
  reopenWhen?: string
  // How long a person spent on the pull request, and whether they changed it (lesson 9).
  review?: { minutes?: number; acceptedWithoutEdits?: boolean }
  // Set while the order is paused for the plan's usage limit (D21).
  pausedFor?: PausedFor
  createdAt: string
  updatedAt: string
}
// The kinds that are moves along a line (what `lineStep` is given); the others are records beside it.
export const LINE_KINDS: ReadonlySet<string> = new Set([
  'rebase',
  'start',
  'station-start',
  'recovered',
  'pass',
  'fail',
  'approve',
  'send-back',
  'limit',
  'stop',
  'repacket',
  'hold',
  'pause',
  'resume',
  'reopen'
])
// `spend` is what the egress proxy's meter counted (it moves nothing); `proxy-ended` says what a proxy refused. The rest
// are records beside the line (§2.2); none of them moves a position.
export type FactoryEventKind =
  | LineEvent<string>['kind']
  | 'app-created'
  | 'orders-created'
  | 'spend'
  | 'proxy-ended'
  | 'answers'
  | 'budget-raised'
  | 'halted'
  | 'unhalted'
  // { runner, from, scope: 'app' | 'default' }: an app's runner setting changed (decision 2026-12-24)
  | 'runner-set'
  | 'discarded'
  | 'review-note'
  // { name, sha256, bytes }
  | 'artifact'
  | 'published'
  | 'ci-receipt'
  // { tests, reopenWhen }: red tests of an adopted repository the owner set aside
  | 'quarantined'
export interface FactoryEvent {
  seq: number
  appId: string
  // null for the app line's events
  orderId: string | null
  kind: FactoryEventKind
  data: Record<string, unknown>
  at: string
}

// ---- evidence (§2.3): what Verify, Review and the other stations record in their pass events ----

export type TestOutcome = 'passed' | 'failed' | 'skipped' | 'neutral'
export interface ScenarioCheck {
  id: string
  outcome: 'passed' | 'partly' | 'failed'
  commit: string
  variations: { total: number; passed: number }
  size?: { asked: string; tested: string }
  detail?: string
}
export interface CheckRun {
  name: string
  outcome: TestOutcome
  ms: number
  log?: string
  reruns?: { candidate: TestOutcome[]; base: TestOutcome[] }
  verdict?: 'regression' | 'pre-existing' | 'inconclusive'
}
export interface Evidence {
  results?: ScenarioCheck[]
  checks?: CheckRun[]
  frozen?: { ok: boolean; violations: string[] }
  dependencies?: { added: string[]; allowed: string[] }
  howToTry?: string
  // electron: the D24 list, always present
  notVerified?: string[]
  findings?: { severity: 'high' | 'medium' | 'low' | 'info'; file?: string; line?: number; text: string }[]
  ciReceipt?: { head: string; mergeSha?: string; runs: { id: number; job: string; conclusion: string }[]; note?: string }
  // An adopted repository's Baseline: tests red once and green on a rerun, and red tests the owner set aside.
  flaky?: string[]
  quarantined?: string[]
  // An adopted repository's Verify: changes outside the order's Paths, in sensitive paths and to existing tests; the generated
  // files it made again; the tests that import the change; and the commits it searched for secrets.
  scope?: { outside: string[]; sensitive: string[]; changedTests: string[] }
  generated?: string[]
  affected?: { files: number; flaky: string[]; quarantined: string[] }
  secrets?: { commits: number; scanner: string }
}

// `skipped` and `neutral` never count as passed (lesson 5).
export const countsAsPassed = (o: TestOutcome): boolean => o === 'passed'

const EVIDENCE_KEYS: Readonly<Record<string, readonly (keyof Evidence)[]>> = {
  setup: ['checks'],
  baseline: ['checks', 'flaky', 'quarantined'],
  tests: ['checks'],
  build: ['checks'],
  verify: ['results', 'checks', 'frozen', 'dependencies', 'howToTry', 'notVerified', 'scope', 'generated', 'affected', 'secrets'],
  review: ['findings'],
  'pull-request': ['ciReceipt']
}
const SCENARIO_OUTCOMES = ['passed', 'partly', 'failed']
const TEST_OUTCOMES = ['passed', 'failed', 'skipped', 'neutral']
const VERDICTS = ['regression', 'pre-existing', 'inconclusive']
const SEVERITIES = ['high', 'medium', 'low', 'info']

type Check = (x: unknown) => boolean
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr: Check = (v) => typeof v === 'string'
const isBool: Check = (v) => typeof v === 'boolean'
const isCount: Check = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0
const strings: Check = (v) => Array.isArray(v) && v.every(isStr)
const oneOf = (options: readonly string[]): Check => (v) => typeof v === 'string' && options.includes(v)
const outcomes: Check = (v) => Array.isArray(v) && v.every(oneOf(TEST_OUTCOMES))
// An object with exactly this many keys, which `check` accepts.
const exact = (keys: number, check: (v: Record<string, unknown>) => boolean): Check => (v) => isRec(v) && Object.keys(v).length === keys && check(v)

/** One object with these keys and no others; problems say where. */
function shape(at: string, v: unknown, required: Record<string, Check>, optional: Record<string, Check>, out: string[]): void {
  if (!isRec(v)) return void out.push(`${at} must be an object.`)
  for (const k of Object.keys(v)) if (!(k in required) && !(k in optional)) out.push(`${at} has an unknown key "${k}".`)
  for (const [k, ok] of Object.entries(required)) if (!ok(v[k])) out.push(`${at}.${k} is missing or isn’t valid.`)
  for (const [k, ok] of Object.entries(optional)) if (v[k] !== undefined && !ok(v[k])) out.push(`${at}.${k} isn’t valid.`)
}
function each(at: string, v: unknown, out: string[], one: (at: string, x: unknown) => void): void {
  if (!Array.isArray(v)) return void out.push(`${at} must be a list.`)
  v.forEach((x, i) => one(`${at}[${i}]`, x))
}

/**
 * Problems in the evidence a station returned, in plain words; empty when it is valid or absent. Strict: a key the
 * station may not record, or one of the wrong shape, is a problem, and nothing is stored (the old `evidenceOf` dropped
 * them silently, so a runner's mistake was never seen). No key can stand in for the event's `station`, `packet` or `commit`.
 */
export function evidenceProblems(station: string, e: unknown): string[] {
  if (e === undefined) return []
  if (!isRec(e)) return ['The evidence must be an object.']
  const out: string[] = []
  const allowed = EVIDENCE_KEYS[station] ?? []
  for (const k of Object.keys(e)) if (!allowed.includes(k as keyof Evidence)) out.push(`The ${station} station can’t record “${k}” as evidence.`)
  const has = (k: keyof Evidence): boolean => allowed.includes(k) && e[k] !== undefined
  if (has('results')) {
    each('results', e.results, out, (at, x) =>
      shape(
        at,
        x,
        { id: isStr, outcome: oneOf(SCENARIO_OUTCOMES), commit: isStr, variations: exact(2, (v) => isCount(v.total) && isCount(v.passed) && (v.passed as number) <= (v.total as number)) },
        { size: exact(2, (v) => isStr(v.asked) && isStr(v.tested)), detail: isStr },
        out
      )
    )
  }
  if (has('checks')) {
    each('checks', e.checks, out, (at, x) =>
      shape(at, x, { name: isStr, outcome: oneOf(TEST_OUTCOMES), ms: isCount }, { log: isStr, reruns: exact(2, (v) => outcomes(v.candidate) && outcomes(v.base)), verdict: oneOf(VERDICTS) }, out)
    )
  }
  if (has('frozen')) shape('frozen', e.frozen, { ok: isBool, violations: strings }, {}, out)
  if (has('dependencies')) shape('dependencies', e.dependencies, { added: strings, allowed: strings }, {}, out)
  if (has('howToTry') && !isStr(e.howToTry)) out.push('howToTry must be text.')
  if (has('notVerified') && !strings(e.notVerified)) out.push('notVerified must be a list of text.')
  if (has('flaky') && !strings(e.flaky)) out.push('flaky must be a list of text.')
  if (has('quarantined') && !strings(e.quarantined)) out.push('quarantined must be a list of text.')
  if (has('scope')) shape('scope', e.scope, { outside: strings, sensitive: strings, changedTests: strings }, {}, out)
  if (has('generated') && !strings(e.generated)) out.push('generated must be a list of text.')
  if (has('affected')) shape('affected', e.affected, { files: isCount, flaky: strings, quarantined: strings }, {}, out)
  if (has('secrets')) shape('secrets', e.secrets, { commits: isCount, scanner: isStr }, {}, out)
  if (has('findings')) each('findings', e.findings, out, (at, x) => shape(at, x, { severity: oneOf(SEVERITIES), text: isStr }, { file: isStr, line: isCount }, out))
  if (has('ciReceipt')) {
    const run: Check = exact(3, (x) => isCount(x.id) && isStr(x.job) && isStr(x.conclusion))
    shape('ciReceipt', e.ciReceipt, { head: isStr, runs: (v) => Array.isArray(v) && v.every(run) }, { mergeSha: isStr, note: isStr }, out)
  }
  return out
}
