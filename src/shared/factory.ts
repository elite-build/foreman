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
}

export const ORDER_STATIONS = ['spec', 'approve', 'tests', 'build', 'verify', 'review', 'pull-request'] as const
export type OrderStation = (typeof ORDER_STATIONS)[number]
export const APP_STATIONS = ['shape', 'approve', 'setup'] as const
export type AppStation = (typeof APP_STATIONS)[number]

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
  sendBackTo: { approve: 'spec' }
}

export const APP_LINE: LineDef<AppStation> = {
  name: 'app',
  version: 1,
  stations: APP_STATIONS,
  who: { shape: 'agent', approve: 'person', setup: 'foreman' },
  failTo: {},
  sendBackTo: { approve: 'shape' }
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
  if (at.status === 'running' || at.status === 'waiting') kinds.push('limit')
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
      return { ok: true, position: { ...at, status: 'paused', reason: event.reason } }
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

export const limitReached = (s: Spend): boolean => s.spentCents >= s.limitCents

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
  orders: { seq: number; title: string; scenarios: FactoryScenario[] }[]
}
export interface OrderPacket {
  kind: 'order'
  appId: string
  seq: number
  title: string
  scenarios: FactoryScenario[]
  profile: { name: string; version: number } | null
  line: { name: string; version: number }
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
 */
export function appPhase(
  app: LinePosition<AppStation>,
  orders: readonly { position: LinePosition<OrderStation> }[]
): AppPhase {
  if (app.status === 'stopped' || app.status === 'paused' || app.status === 'blocked') return app.status
  if (app.status !== 'done') return app.station
  if (orders.every((o) => o.position.status === 'done')) return 'done'
  const ended = orders.every((o) => LINE_ENDED.includes(o.position.status))
  if (ended && orders.some((o) => o.position.status === 'stopped')) return 'stopped'
  return 'building'
}

/** The order the line works on: the lowest seq that isn't done. A stopped order stays current. */
export function currentOrder<T extends { seq: number; position: LinePosition<OrderStation> }>(orders: readonly T[]): T | undefined {
  let found: T | undefined
  for (const o of orders) {
    if (o.position.status !== 'done' && (found === undefined || o.seq < found.seq)) found = o
  }
  return found
}

const because = (reason?: string): string => (reason ? ` ${reason.replace(/\s+$/, '')}` : '')

/** What needs a person, in one sentence, or undefined. Checks the app line first, then the current order. */
export function needsYou(
  appRef: string,
  app: LinePosition<AppStation>,
  order?: { seq: number; position: LinePosition<OrderStation> }
): string | undefined {
  // `approve <app>` only approves the app line; an order is approved as <app>/<n>.
  const ask = (ref: string): string =>
    `read it with \`foreman factory show ${ref} --packet\`, then run \`foreman factory approve ${ref} --packet <hash>\`.`
  if (app.status === 'waiting') return `The app is waiting at ${app.station} for you: ${ask(appRef)}`
  if (app.status === 'blocked') return `The app is blocked at ${app.station}.${because(app.reason)}`
  if (app.status === 'paused') return `The app is paused.${because(app.reason)}`
  if (!order) return undefined
  const { seq, position } = order
  if (position.status === 'waiting') {
    return `Work order ${seq} is waiting at ${position.station} for you: ${ask(`${appRef}/${seq}`)}`
  }
  if (position.status === 'blocked') return `Work order ${seq} is blocked at ${position.station}.${because(position.reason)}`
  if (position.status === 'paused') return `Work order ${seq} is paused.${because(position.reason)}`
  if (position.status === 'stopped') return `Work order ${seq} was stopped.${because(position.reason)}`
  return undefined
}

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
  // ORDER_LINE's
  line: { name: string; version: number }
  limitCents: number
  spentCents: number
  // What the egress proxy metered, in micro-dollars (spentCents is this, rounded up to whole cents).
  meteredMicros?: number
  position: LinePosition<AppStation>
  createdAt: string
  updatedAt: string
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
  // The packet approved at this order's Approve (its hash), once approved.
  approvedPacket?: string
  // The 40-hex commit Verify and Review recorded, from their pass events (F5).
  verifiedCommit?: string
  reviewedCommit?: string
  createdAt: string
  updatedAt: string
}
// The kinds that are moves along a line (what `lineStep` is given); the others are records beside it.
export const LINE_KINDS: ReadonlySet<string> = new Set(['start', 'station-start', 'recovered', 'pass', 'fail', 'approve', 'send-back', 'limit', 'stop'])
// `spend` is what the egress proxy's meter counted (it moves nothing); `proxy-ended` says what a proxy refused.
export type FactoryEventKind = LineEvent<string>['kind'] | 'app-created' | 'orders-created' | 'spend' | 'proxy-ended'
export interface FactoryEvent {
  seq: number
  appId: string
  // null for the app line's events
  orderId: string | null
  kind: FactoryEventKind
  data: Record<string, unknown>
  at: string
}
