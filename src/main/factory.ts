// The software factory (docs/research/software-factory-impl.md §3.4): apps and their work orders move along fixed lines
// of stations. The stations themselves are in factoryStations/; their agents run in the sealed box, and nothing is sent out except by the owner's own `factory publish --plan`. The rules of a line live in
// shared/factory.ts (`lineStep`); this file stores the result and runs the stations. Every change to a position goes
// through `apply`, which appends the event and writes the row in one transaction.
import type { Rebased } from './factoryRefresh'
import type { RepoProfile } from '../shared/factoryRepoProfile'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  APP_LINE,
  lineOf,
  DEFAULT_APP_LIMIT_CENTS,
  DEFAULT_APP_TURNS,
  DEFAULT_ORDER_TURNS,
  MAX_LIMIT_CENTS,
  MAX_SCENARIO_TEXT,
  MAX_TITLE,
  MAX_TURNS,
  ORDER_LINE,
  REPO_LINE,
  baselineSetting,
  quarantineSetting,
  REPO_ORDER_LINE,
  type RepoSource,
  appPhase,
  currentOrder,
  evidenceProblems,
  initialPosition,
  limitReached,
  lineStep,
  orderSpecProblems,
  packetText,
  usdText,
  LINE_ENDED,
  LINE_KINDS,
  type AppPacket,
  type AppStation,
  type BudgetMode,
  type Evidence,
  type FactoryApp,
  type FactoryEvent,
  type FactoryQuestion,
  type FactoryOrder,
  type LineEvent,
  type OrderPacket,
  type OrderSpec,
  type OrderStation,
  type PausedFor
} from '../shared/factory'
import { redId, type BaselineReport, type Quarantined } from '../shared/factoryBaseline'
import { REPO_GUARDS_ARTIFACT, REPO_PROFILE_PATH, type DetectedGuards, parseRepoProfile } from '../shared/factoryRepoProfile'
import { profileFingerprint, repoProfileOf } from './factoryStations/profile'
import { RESUME_BUFFER_MS } from '../shared/usageLimit'
import { DEFAULT_RUNNER_SETTING, isFactoryRunner, runnerOfSettings, runnerResidual, runnerSetting, runnersIn, type FactoryRunner } from '../shared/factoryRunner'
import { BUILT_IN_PROFILES, TARGET_CHOICES, WEB_PROFILE, profileFingerprintText } from '../shared/factoryProfiles'
import type { ForemanDb } from './db'
import type { EgressBudget, EgressRun } from './factoryEgress'
import type { LedgerLine } from './factoryProxy/proxy'

export interface StationContext {
  app: FactoryApp
  order?: FactoryOrder
  signal: AbortSignal
  // 1 for the first run of the station, then one more for each try the line has counted for it (a failure under
  // `failTo`'s target counts there); a send-back or a reopen starts the count over with the line's own `tries`.
  attempt: number
  // True when Foreman stopped while this station ran last: it starts again and no try was counted.
  recovered: boolean
  // The last reason the line came back here: a fail reason, a send-back note or a reopen note.
  feedback?: string
}
export type StationResult =
  // `orders` and `target` are for Shape's month-1 stub; `app`, `order` and `spec` are written only by the stations
  // STATION_WRITES names, and are dropped from any other.
  | {
      outcome: 'pass'
      // Month 1's way of charging a stub; real model use is counted only by the proxy's meter (D11).
      spentCents?: number
      note?: string
      evidence?: Evidence
      commit?: string
      orders?: OrderSpec[]
      target?: string
      app?: Pick<FactoryApp, 'shape' | 'setup'>
      order?: Pick<FactoryOrder, 'files' | 'dependencies' | 'packetCommit' | 'baseline' | 'candidateCommit' | 'publish'>
      spec?: OrderSpec
      artifacts?: { name: string; text: string }[]
    }
  | { outcome: 'fail'; reason: string; spentCents?: number; evidence?: Evidence }
  // Not a failure: no try is counted. The line is blocked until a person reopens it (`reopenWhen` says when to).
  // `artifacts` are kept on the app line (a changed profile of an adopted repository waits there to be confirmed).
  | { outcome: 'hold'; reason: string; reopenWhen: string; evidence?: Evidence; artifacts?: { name: string; text: string }[] }
  // D21: the plan's usage limit is reached. The line pauses, no try is counted, and it resumes by itself after `resetsAt`.
  | { outcome: 'usage-limit'; resetsAt?: string }
/** The old name of `Evidence` (shared/factory.ts), kept for the demo's seed and older tests. */
export type StationEvidence = Evidence

/** The keys a station's pass may write onto its app or work order (`StationResult.app` and `.order`); any other is dropped. */
export const STATION_WRITES: { app: Readonly<Record<string, readonly string[]>>; order: Readonly<Record<string, readonly string[]>> } = {
  app: { shape: ['shape'], setup: ['setup'] },
  order: { spec: ['files', 'dependencies', 'packetCommit'], tests: ['baseline'], build: ['candidateCommit'], 'pull-request': ['publish'], rebase: ['packetCommit', 'baseline', 'candidateCommit'] }
}
// The stations that need the sealed sandbox (on the app line too), and those that call the model (D16, §2.4).
export const BOX_STATIONS: readonly string[] = ['shape', 'setup', 'baseline', 'spec', 'tests', 'build', 'verify', 'review']
export const MODEL_STATIONS: readonly string[] = ['shape', 'spec', 'tests', 'build', 'review']
export const MODEL_NOT_READY = 'Save the factory’s Claude token: `claude setup-token`, then `foreman factory key set --stdin`'
// What a blocking fail says would let the line move again, when the station gave no reason of its own.
const DEFAULT_REOPEN_WHEN = 'A new candidate after a send-back note.'
// The `factory_settings` key of the kill switch: `HALTED_SETTING` in factoryStations/kit.ts, which reads it for the stations.
// Not imported from there: the kit pulls in the sandbox and the agent runner, and this file is theirs to import.
const HALTED_KEY = 'halted'
// The artifact an adopted repository's request is kept as.
export const REQUEST_ARTIFACT = 'request.md'
// The longest note, reason or condition a person gives a control, in characters.
const MAX_NOTE = 4000
const MAX_REVIEW_MINUTES = 10_080

/** Why a line is held back before a station starts, and what holds it. */
export interface FactoryHold {
  gate: 'halted' | 'sandbox' | 'model'
  reason: string
}
/** What a person must do about a hold, in one sentence. */
export function holdAsk(h: FactoryHold): string {
  if (h.gate === 'sandbox') return `Run \`foreman factory doctor\`: ${h.reason}.`
  if (h.gate === 'halted') return `The factory is halted${h.reason ? `: ${h.reason}` : ''}. Run \`foreman factory unhalt\` to let it go on.`
  return h.reason
}

const timeOf = (iso: string): string => `${iso.slice(11, 16)} UTC`
/** Why a line is paused for the plan's usage limit. */
export function usageLimitReason(resetsAt?: string): string {
  return resetsAt
    ? `The Claude plan’s usage limit was reached; it resumes after the limit resets at ${timeOf(resetsAt)}.`
    : 'The Claude plan’s usage limit was reached, and when it resets isn’t known.'
}
const validIso = (v: unknown): string | undefined => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : undefined)

const unrefTimer = (run: () => void, ms: number): (() => void) => {
  const t = setTimeout(run, ms)
  t.unref?.()
  return () => clearTimeout(t)
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The evidence as a fresh copy when it is valid, else its problems (shared/factory.ts `evidenceProblems`). */
function evidenceOf(station: string, raw: unknown): { evidence?: Evidence; problems: string[] } {
  const problems = evidenceProblems(station, raw)
  if (problems.length || raw === undefined) return { problems }
  const evidence = JSON.parse(JSON.stringify(raw)) as Evidence
  return { problems, ...(Object.keys(evidence).length ? { evidence } : {}) }
}
/** An adopted order's extra fields, those that are present: a new app's packet hashes exactly as before (D29). */
function orderExtras<K extends 'paths' | 'summary' | 'why' | 'releaseNote' | 'dependsOn'>(spec: OrderSpec, keys: readonly K[]): Pick<OrderSpec, K> {
  return Object.fromEntries(keys.filter((k) => spec[k] !== undefined).map((k) => [k, spec[k]])) as Pick<OrderSpec, K>
}

export type StationRunner = (ctx: StationContext) => Promise<StationResult>
export interface StationRunners {
  // An adopted repository's own stations are registered by the slice that adds each.
  app: Record<'shape' | 'setup', StationRunner> & Partial<Record<AppStation, StationRunner>>
  order: Record<Exclude<OrderStation, 'approve'>, StationRunner>
}

const pass: StationRunner = async () => ({ outcome: 'pass' })

/** Stations that run no agent and write nothing to disk; every one passes. */
export const STUB_STATIONS: StationRunners = {
  app: {
    shape: async () => ({
      outcome: 'pass',
      target: 'web',
      orders: [
        {
          title: 'First work order (stub)',
          scenarios: [{ id: 'S1', kind: 'new', text: 'A stub scenario: this version runs no agents, and every station passes it.' }]
        }
      ]
    }),
    setup: pass
  },
  order: {
    spec: pass,
    tests: pass,
    build: pass,
    verify: pass,
    review: pass,
    'pull-request': async () => ({ outcome: 'pass', note: 'Not published: nothing leaves this computer in this version.' })
  }
}

export interface FactoryHost {
  db(): ForemanDb
  enabled(): boolean
  now?(): number
  // Default STUB_STATIONS; tests inject.
  stations?: StationRunners
  // null when the sandbox's doctor has passed on this daemon in this process; otherwise why work orders may not start.
  // Absent (tests, F2): orders start as before.
  sandboxReady?: (appId: string) => Promise<string | null>
  // Which runner an app's stations run in (decision 2026-12-24), asked at each station-start. `pin` holds the answer until the station ends
  // (`unpin`), so a change of the setting takes effect at the next station. Absent (tests): docker.
  runners?: { pin(appId: string): FactoryRunner; unpin(appId: string): void }
  // Settles the egress proxies a crashed or closed Foreman left behind, and removes the doctor's leftovers. Awaited by
  // start() before recovery; an error is logged.
  sweep?: () => Promise<void>
  // Moves an app made before the git directory left the app folder (its `.git` in the folder) into Foreman's data folder. Awaited by
  // start() after the sweep and before any line runs, so no station of any app is running; an error is logged, and the next station
  // then refuses the folder's `.git` in plain words.
  migrate?: (apps: FactoryApp[]) => Promise<void>
  // True in the dev demo (npm run dev demo): the line stays where the seed left it, and no station runs.
  frozen?: () => boolean
  // The kill switch: why the factory is halted, or null. Gates every admission and every station-start (D34).
  halted?: () => string | null
  // null when the factory holds a model credential; otherwise what to do about it. Gates the MODEL_STATIONS.
  modelReady?: (appId: string) => Promise<string | null> | string | null
  // Starts a timer and returns what cancels it. Default: setTimeout, which doesn't keep the process alive. Tests inject.
  timer?: (run: () => void, ms: number) => () => void
  // What the stored model credential makes the budget: model calls ('subscription') or dollars ('api', the default).
  budgetMode?: () => BudgetMode
}

/** Who pressed it, as the record says: the command line, or the Factory screen. */
export type FactoryVia = 'cli' | 'window'

export const sha256Hex = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex')

export class FactoryError extends Error {
  constructor(
    readonly code: 'invalid' | 'refused' | 'not-found',
    message: string,
    readonly hint?: string
  ) {
    super(message)
  }
}

export const FACTORY_OFF_MESSAGE = 'The factory is off; turn it on in Settings → Advanced → Experimental → Flows.'

const MAX_PLAN_BYTES = 1024 * 1024
const JUNK_FILES = ['.DS_Store', 'Thumbs.db', 'desktop.ini']
const WIN = process.platform === 'win32'
const caseKey = (p: string): string => (WIN ? p.toLowerCase() : p)

/** One app per folder: the key the unique index holds. */
export const folderKey = (folder: string): string => caseKey(folder)

interface Plan {
  appId: string
  orderId?: string
  station: string
  controller: AbortController
  recovered: boolean
  attempt: number
  feedback?: string
  // The runner this station started on, when it isn't docker.
  runner?: FactoryRunner
}

const hex = /^[0-9a-f]{12,64}$/
const resumable = (status: string): boolean => status === 'paused' || status === 'blocked' || status === 'stopped'
const going = (status: string): boolean => status === 'running' || status === 'waiting'
/** The questions Shape asked that have no answer yet. */
const openQuestions = (app: FactoryApp): FactoryQuestion[] => (app.shape?.questions ?? []).filter((q) => !app.answers?.[q.id])

/** The plan's bytes and text, read only; throws in plain words when it isn't a readable text file. */
export async function readPlan(planPath: string): Promise<{ bytes: Buffer; text: string }> {
  const invalid = (m: string) => new FactoryError('invalid', m)
  let planStat
  try {
    planStat = await stat(planPath)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw invalid(`No plan at ${planPath}.`)
    throw invalid(`Can’t read the plan at ${planPath}: ${(err as Error).message}`)
  }
  if (!planStat.isFile()) throw invalid(`The plan at ${planPath} is not a file.`)
  if (planStat.size === 0) throw invalid('The plan is empty.')
  if (planStat.size > MAX_PLAN_BYTES) throw invalid('The plan is over 1 MiB.')
  const bytes = await readFile(planPath)
  if (bytes.length === 0) throw invalid('The plan is empty.')
  if (bytes.length > MAX_PLAN_BYTES) throw invalid('The plan is over 1 MiB.')
  if (bytes.includes(0)) throw invalid('The plan isn’t text.')
  return { bytes, text: bytes.toString('utf8') }
}

/** The entries of a folder that stop an app being started in it: all but the system's own files and the plan itself. */
export async function folderExtras(folder: string, planPath?: string): Promise<string[]> {
  const holdsPlan = planPath !== undefined && caseKey(path.dirname(planPath)) === caseKey(folder)
  const junk = JUNK_FILES.map(caseKey)
  return (await readdir(folder)).filter((name) => !junk.includes(caseKey(name)) && !(holdsPlan && caseKey(name) === caseKey(path.basename(planPath!)))).sort()
}

/** Whether the folder exists; throws unless it is missing (with its parent there) or empty. */
export async function checkFolder(folder: string, planPath?: string): Promise<boolean> {
  const invalid = (m: string) => new FactoryError('invalid', m)
  let folderStat
  try {
    folderStat = await stat(folder)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw invalid(`Can’t read ${folder}: ${(err as Error).message}`)
    const parent = path.dirname(folder)
    const parentStat = await stat(parent).catch(() => undefined)
    if (!parentStat?.isDirectory()) throw invalid(`The folder’s parent ${parent} doesn’t exist.`)
    return false
  }
  if (!folderStat.isDirectory()) throw invalid(`${folder} exists and is not a folder.`)
  const extra = await folderExtras(folder, planPath)
  if (extra.length) {
    const shown = extra.slice(0, 3).join(', ')
    const more = extra.length > 3 ? ` (and ${extra.length - 3} more)` : ''
    throw new FactoryError('refused', `${folder} isn’t empty: it holds ${shown}${more}. The factory starts from an empty folder, or one that holds only the plan. Nothing was written.`)
  }
  return true
}

export class FactoryService {
  private queue: Promise<unknown> = Promise.resolve()
  private started = false
  private readonly active = new Map<string, AbortController>()
  private readonly pumps = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  private readonly listeners = new Set<(appId: string) => void>()
  private readonly stations: StationRunners
  private txDepth = 0
  private readonly pending = new Set<string>()
  // Why the sandbox is not ready (the doctor hasn't passed), as the last look found it.
  private held: string | null = null
  // The lines held at an admission or a station-start by a gate, by work order id or `app:<id>`.
  private readonly holds = new Map<string, FactoryHold>()
  // The timers that resume a line paused for the plan's usage limit, by `<appId>:<orderId>`.
  private readonly timers = new Map<string, () => void>()

  constructor(private readonly host: FactoryHost) {
    this.stations = host.stations ?? STUB_STATIONS
  }

  private get db(): ForemanDb {
    return this.host.db()
  }

  private iso(): string {
    return new Date(this.host.now?.() ?? Date.now()).toISOString()
  }

  /** One change at a time, in order, whoever asks. Station runners run outside it, so a stop is never stuck behind one. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /** A transaction whose changes are announced once it has committed (and not at all when it rolls back). */
  private tx<T>(fn: () => T): T {
    const outer = this.txDepth === 0
    this.txDepth++
    let out: T
    try {
      out = this.db.transaction(fn)
    } catch (err) {
      if (outer) this.pending.clear()
      throw err
    } finally {
      this.txDepth--
    }
    if (outer) {
      const ids = [...this.pending]
      this.pending.clear()
      for (const id of ids) for (const l of this.listeners) l(id)
    }
    return out
  }

  onChange(listener: (appId: string) => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  private requireOn(): void {
    if (!this.host.enabled()) throw new FactoryError('refused', FACTORY_OFF_MESSAGE)
  }

  /** Idempotent. Does nothing while the switch is off; otherwise puts every app that isn't over back to work, once. */
  async start(): Promise<void> {
    if (this.started || !this.host.enabled()) return
    this.started = true
    // Outside the queue: settling a proxy records its spend, which takes the queue.
    await this.host.sweep?.().catch((err: unknown) => console.error('Factory:', err))
    await this.host.migrate?.(this.db.factoryApps()).catch((err: unknown) => console.error('Factory:', err))
    await this.serial(async () => this.recover())
  }

  private recover(): void {
    for (const app of this.db.factoryApps()) {
      const orders = this.db.factoryOrders(app.id)
      const phase = appPhase(app.position, orders)
      if (phase !== 'done' && phase !== 'stopped') this.schedule(app.id)
      // A line paused for the usage limit resumes at its reset time, also after a restart (D21).
      if (app.position.status === 'paused' && app.pausedFor?.resetsAt) this.arm(app.id, undefined, app.pausedFor.resetsAt)
      for (const o of orders) if (o.position.status === 'paused' && o.pausedFor?.resetsAt) this.arm(app.id, o.id, o.pausedFor.resetsAt)
    }
  }

  /** Stops every timer (a closing Foreman, tests). A paused line is re-armed from its row by the next start(). */
  close(): void {
    for (const cancel of this.timers.values()) cancel()
    this.timers.clear()
  }

  /** Whether a station of this app is running now (it holds the app folder, and the next one may be writing it). */
  stationRunning(appId: string): boolean {
    return this.active.has(appId)
  }

  apps(): FactoryApp[] {
    return this.db.factoryApps()
  }

  app(id: string): FactoryApp | undefined {
    return this.db.factoryApp(id)
  }

  orders(appId: string): FactoryOrder[] {
    return this.db.factoryOrders(appId)
  }

  events(appId: string, orderId?: string | null): FactoryEvent[] {
    return this.db.factoryEvents(appId, orderId === undefined ? {} : { orderId })
  }

  // ---- packets ----

  /** An adopted repository waits at more than one person station; each shows its own packet. */
  private repoPacketText(app: FactoryApp): { text: string; hash: string } | undefined {
    if (!app.source) return undefined
    if (app.position.station === 'request') {
      // Nothing is waiting to be read: the request is what the owner types next. Each wait has its own hash.
      const text = `Say what to build: foreman factory request ${app.name} --file <file>\n`
      return { text, hash: sha256Hex(`${app.id}\n${text}`) }
    }
    if (app.position.station !== 'confirm') return undefined
    const draft = this.profileDraft(app.id)
    const parsed = draft === undefined ? undefined : parseRepoProfile(draft)
    return { text: draft ?? '', hash: parsed?.profile ? profileFingerprint(parsed.profile) : sha256Hex(draft ?? '') }
  }

  /** The profile proposed last for an adopted repository (the Profile station's, or the owner's own edit of it). */
  profileDraft(appId: string): string | undefined {
    const last = this.db.factoryEvents(appId, { orderId: null }).filter((e) => e.kind === 'artifact' && e.data.name === REPO_PROFILE_PATH).at(-1)
    return typeof last?.data.sha256 === 'string' ? this.db.factoryBlob(last.data.sha256) : undefined
  }

  /** What the Profile station detected as the repository's own guards, to compare a profile with; see `unprotectedGuards`. */
  guardsOf(appId: string): DetectedGuards | undefined {
    const last = this.db.factoryEvents(appId, { orderId: null }).filter((e) => e.kind === 'artifact' && e.data.name === REPO_GUARDS_ARTIFACT).at(-1)
    const text = typeof last?.data.sha256 === 'string' ? this.db.factoryBlob(last.data.sha256) : undefined
    return text === undefined ? undefined : (JSON.parse(text) as DetectedGuards)
  }

  private appPacketOf(app: FactoryApp, orders: FactoryOrder[]): { packet: AppPacket; text: string; hash: string } {
    const packet: AppPacket = {
      kind: 'app',
      plan: { sha256: app.plan.sha256 },
      target: app.target,
      profile: app.profile ? { name: app.profile.name, version: app.profile.version } : null,
      line: app.line,
      limitCents: app.limitCents,
      // Left out when absent, so a month-1 packet hashes as before (D29).
      ...(app.turnLimit !== undefined ? { turnLimit: app.turnLimit } : {}),
      ...(app.shape ? { files: app.shape.files } : {}),
      ...(app.answers ? { answers: Object.fromEntries(Object.entries(app.answers).map(([id, a]) => [id, { text: a.text, recommended: a.recommended }])) } : {}),
      ...(app.shape?.estimate ? { estimate: app.shape.estimate } : {}),
      orders: orders.map((o) => ({ seq: o.seq, title: o.spec.title, scenarios: o.spec.scenarios, ...orderExtras(o.spec, ['paths', 'releaseNote', 'dependsOn']) }))
    }
    const repo = this.repoPacketText(app)
    if (repo) return { packet, ...repo }
    const text = packetText(packet)
    return { packet, text, hash: sha256Hex(text) }
  }

  private orderPacketOf(app: FactoryApp, order: FactoryOrder): { packet: OrderPacket; text: string; hash: string } {
    const packet: OrderPacket = {
      kind: 'order',
      appId: app.id,
      seq: order.seq,
      title: order.spec.title,
      scenarios: order.spec.scenarios,
      profile: app.profile ? { name: app.profile.name, version: app.profile.version } : null,
      line: app.line,
      ...(order.turnLimit !== undefined ? { turnLimit: order.turnLimit } : {}),
      ...(order.files ? { files: order.files } : {}),
      ...(order.dependencies ? { dependencies: order.dependencies } : {}),
      // An adopted order's approval doesn't hold P: a rebase moves P and keeps the approval (§4.1); the evidence records it.
      ...(order.packetCommit && !app.source ? { packetCommit: order.packetCommit } : {}),
      ...orderExtras(order.spec, ['paths', 'summary', 'why', 'releaseNote'])
    }
    const text = packetText(packet)
    return { packet, text, hash: sha256Hex(text) }
  }

  appPacket(appId: string): { packet: AppPacket; text: string; hash: string } {
    return this.appPacketOf(this.mustApp(appId), this.db.factoryOrders(appId))
  }

  orderPacket(orderId: string): { packet: OrderPacket; text: string; hash: string } {
    for (const app of this.db.factoryApps()) {
      const order = this.db.factoryOrders(app.id).find((o) => o.id === orderId)
      if (order) return this.orderPacketOf(app, order)
    }
    throw new FactoryError('not-found', 'No such work order.')
  }

  private mustApp(appId: string): FactoryApp {
    const app = this.db.factoryApp(appId)
    if (!app) throw new FactoryError('not-found', 'No such factory app.')
    return app
  }

  private mustOrder(appId: string, orderId: string): FactoryOrder {
    const order = this.db.factoryOrders(appId).find((o) => o.id === orderId)
    if (!order) throw new FactoryError('not-found', 'No such work order.')
    return order
  }

  // ---- the one place a position changes ----

  /**
   * Run `event` through the line's rules, then in one transaction append it and write the row with the position the
   * rules gave. A refusal throws and changes nothing. The app's phase column is recomputed.
   */
  private apply(
    appId: string,
    orderId: string | undefined,
    event: LineEvent<string>,
    options: { spentCents?: number; data?: Record<string, unknown>; patch?: Partial<FactoryOrder> & Partial<FactoryApp>; blocked?: { data?: Record<string, unknown>; patch?: Partial<FactoryOrder> } } = {}
  ): void {
    const app = this.mustApp(appId)
    const orders = this.db.factoryOrders(appId)
    const order = orderId === undefined ? undefined : orders.find((o) => o.id === orderId)
    if (orderId !== undefined && !order) throw new FactoryError('not-found', 'No such work order.')
    const stepped = order
      ? lineStep<string>(lineOf(app, 'order'), order.position, event)
      : lineStep<string>(lineOf(app, 'app'), app.position, event)
    if (!stepped.ok) throw new FactoryError('refused', stepped.refusal.message)
    const at = this.iso()
    const spent = options.spentCents ?? 0
    const { kind, ...rest } = event
    // What a line that ends up blocked also records (the reopening condition).
    const blocked = stepped.position.status === 'blocked' ? options.blocked : undefined
    this.tx(() => {
      this.db.appendFactoryEvent({ appId, orderId: orderId ?? null, kind, data: { ...rest, ...(spent ? { spentCents: spent } : {}), ...options.data, ...blocked?.data }, at })
      let nextApp: FactoryApp = { ...app, spentCents: app.spentCents + spent, updatedAt: at }
      let nextOrders = orders
      if (order) {
        const nextOrder: FactoryOrder = { ...order, ...options.patch, ...blocked?.patch, position: stepped.position as FactoryOrder['position'], spentCents: order.spentCents + spent, updatedAt: at }
        this.db.putFactoryOrder(nextOrder)
        nextOrders = orders.map((o) => (o.id === order.id ? nextOrder : o))
      } else {
        nextApp = { ...nextApp, ...(options.patch as Partial<FactoryApp>), position: stepped.position as FactoryApp['position'] }
      }
      this.db.putFactoryApp(nextApp, '', appPhase(nextApp.position, nextOrders))
      this.pending.add(appId)
    })
  }

  // ---- adopt ----

  /**
   * Records an adopted repository's app and starts its line. `factoryAdopt.ts` does the reading (the fetch and the checks) before
   * it calls this, so nothing is recorded for a repository that was refused.
   */
  async addAdopted(input: { id: string; name: string; folder: string; source: RepoSource; limitCents?: number; turnLimit?: number; runner?: FactoryRunner }): Promise<FactoryApp> {
    return this.serial(async () => {
      this.requireOn()
      const limitCents = input.limitCents ?? DEFAULT_APP_LIMIT_CENTS
      if (!Number.isInteger(limitCents) || limitCents < 1 || limitCents > MAX_LIMIT_CENTS) throw new FactoryError('invalid', `The limit must be between ${usdText(1)} and ${usdText(MAX_LIMIT_CENTS)}.`)
      if (input.turnLimit !== undefined && (!Number.isInteger(input.turnLimit) || input.turnLimit < 1 || input.turnLimit > MAX_TURNS)) {
        throw new FactoryError('invalid', `The turn limit must be between 1 and ${MAX_TURNS}.`)
      }
      const turnLimit = input.turnLimit ?? (this.mode() === 'subscription' ? DEFAULT_APP_TURNS : undefined)
      const at = this.iso()
      const planText = `# ${input.name}\n\nAdopted from ${input.source.url} (${input.source.base}).\n`
      const app: FactoryApp = {
        id: input.id,
        name: input.name,
        folder: input.folder,
        // An adopted app has no plan file: the source stands in for it.
        plan: { path: input.source.url, sha256: sha256Hex(planText), bytes: Buffer.byteLength(planText, 'utf8') },
        target: 'web',
        profile: null,
        line: { name: REPO_ORDER_LINE.name, version: REPO_ORDER_LINE.version },
        source: input.source,
        limitCents,
        spentCents: 0,
        ...(turnLimit !== undefined ? { turnLimit, turnsUsed: 0 } : {}),
        position: initialPosition(REPO_LINE) as FactoryApp['position'],
        createdAt: at,
        updatedAt: at
      }
      this.tx(() => {
        this.db.putFactoryApp(app, folderKey(input.folder), appPhase(app.position, []), planText)
        this.db.appendFactoryEvent({ appId: app.id, orderId: null, kind: 'app-created', data: { folder: app.folder, source: app.source, limitCents, ...(turnLimit !== undefined ? { turnLimit } : {}) }, at })
        // Set before the first station starts, as `create` does.
        if (input.runner) {
          const from = this.runnerOf(app.id)
          this.db.putFactorySetting(runnerSetting(app.id), input.runner)
          if (from !== input.runner) this.db.appendFactoryEvent({ appId: app.id, orderId: null, kind: 'runner-set', data: { runner: input.runner, from, scope: 'app' }, at })
        }
      })
      this.pending.add(app.id)
      this.schedule(app.id)
      return app
    })
  }

  /**
   * The owner's own text for an adopted repository's profile. It is validated and becomes what waits to be confirmed, under its
   * own hash. Before the line has passed `confirm` it replaces the proposal; afterwards it is the next one to confirm.
   */
  async setProfileDraft(appId: string, text: string): Promise<{ hash: string }> {
    return this.serial(async () => {
      this.requireOn()
      const app = this.mustApp(appId)
      if (!app.source) throw new FactoryError('refused', `${app.name} isn’t an adopted repository.`)
      const parsed = parseRepoProfile(text)
      if (!parsed.profile) throw new FactoryError('invalid', `That profile can’t be used: ${parsed.problems.join('; ')}`)
      const hash = profileFingerprint(parsed.profile)
      this.tx(() => {
        this.recordArtifacts(appId, undefined, [{ name: REPO_PROFILE_PATH, text }])
        const at = this.mustApp(appId).position
        if (at.status === 'waiting' && at.station === 'confirm') this.apply(appId, undefined, { kind: 'repacket', station: 'confirm', packet: hash })
        else this.pending.add(appId)
      })
      return { hash }
    })
  }

  /**
   * The owner confirms the proposed profile by its hash (D44). It is pinned on the app: every later station reads that, never a
   * file in the checkout. At `confirm` the line goes on to Baseline; a finished app line only takes the new pin.
   */
  async confirmProfile(appId: string, hashPrefix: string, via: FactoryVia = 'cli'): Promise<{ fingerprint: string }> {
    return this.serial(async () => {
      this.requireOn()
      if (!hex.test(hashPrefix)) throw new FactoryError('invalid', 'The hash must be 12 to 64 lowercase hex characters, as `foreman factory profile` prints it.')
      const app = this.mustApp(appId)
      if (!app.source) throw new FactoryError('refused', `${app.name} isn’t an adopted repository.`)
      const waiting = app.position.status === 'waiting' && app.position.station === 'confirm'
      if (!waiting && app.position.status !== 'done') throw new FactoryError('refused', `Nothing of ${app.name} waits for its profile: it is ${app.position.status} at ${app.position.station}.`)
      const text = this.profileDraft(appId)
      const parsed = text === undefined ? undefined : parseRepoProfile(text)
      if (text === undefined || !parsed?.profile) throw new FactoryError('refused', `${app.name} has no profile to confirm.`)
      const fingerprint = profileFingerprint(parsed.profile)
      if (!fingerprint.startsWith(hashPrefix) || (waiting && app.position.packetHash !== fingerprint)) {
        throw new FactoryError('refused', `The profile has changed: its hash is now ${fingerprint.slice(0, 12)}. Read it again with \`foreman factory profile ${app.name}\`.`)
      }
      const source: RepoSource = { ...app.source, profile: { blob: this.db.putFactoryBlob(text), fingerprint } }
      if (waiting) this.apply(appId, undefined, { kind: 'approve', station: 'confirm', packet: fingerprint }, { patch: { source }, data: { via } })
      else {
        const at = this.iso()
        this.tx(() => {
          this.db.appendFactoryEvent({ appId, orderId: null, kind: 'approve', data: { station: 'confirm', packet: fingerprint, via }, at })
          this.db.putFactoryApp({ ...app, source, updatedAt: at }, '', appPhase(app.position, this.db.factoryOrders(appId)))
          this.pending.add(appId)
        })
      }
      this.schedule(appId)
      return { fingerprint }
    })
  }

  private liveOrders(appId: string): FactoryOrder[] {
    return this.db.factoryOrders(appId).filter((o) => !o.discarded && !LINE_ENDED.includes(o.position.status))
  }

  /**
   * Runs an adopted repository's Baseline again. A held Baseline runs as it stands; a line that waits at `request`, or is done
   * with no work order going, is reopened there.
   */
  async rerunBaseline(appId: string, via: FactoryVia = 'cli'): Promise<void> {
    return this.serial(async () => {
      this.requireOn()
      const app = this.mustApp(appId)
      if (!app.source) throw new FactoryError('refused', `${app.name} isn’t an adopted repository.`)
      const { station, status } = app.position
      const held = station === 'baseline' && (status === 'blocked' || status === 'paused')
      if (!held && !(station === 'request' && status === 'waiting') && !(status === 'done' && !this.liveOrders(appId).length)) {
        throw new FactoryError('refused', `Baseline of ${app.name} can’t run now: the app line is ${status} at ${station}${status === 'done' ? ', and a work order is still going' : ''}.`)
      }
      this.db.putFactorySetting(baselineSetting(appId), null)
      if (held) this.resumeNow(appId, undefined, via)
      else this.apply(appId, undefined, { kind: 'reopen', to: 'baseline', note: 'Run Baseline again.' }, { data: { via } })
      this.schedule(appId)
    })
  }

  /** Sets red tests of the last Baseline aside (§2.3): recorded here, never in the repository, and listed on every pull request. */
  async quarantine(appId: string, tests: string[], reopenWhen: string, via: FactoryVia = 'cli'): Promise<{ aside: string[] }> {
    return this.serial(async () => {
      this.requireOn()
      const app = this.mustApp(appId)
      const when = reopenWhen.trim()
      if (!app.source) throw new FactoryError('refused', `${app.name} isn’t an adopted repository.`)
      if (!when || when.length > MAX_NOTE) throw new FactoryError('invalid', 'Say when the tests should be looked at again: --reopen-when <text>.')
      const report = this.db.factorySetting<BaselineReport | null>(baselineSetting(appId))
      if (!report) throw new FactoryError('refused', `${app.name} has no Baseline to set tests aside from.`)
      const names = [...new Set(tests.map((t) => t.trim()).filter(Boolean))]
      if (!names.length) throw new FactoryError('invalid', 'Name the test files, or `file > test name`, as Baseline listed them.')
      const unknown = names.filter((n) => !report.red.some((t) => t.file === n || redId(t) === n))
      if (unknown.length) throw new FactoryError('invalid', `Baseline didn’t find these red on main: ${unknown.join('; ')}.`)
      const at = this.iso()
      const before = (this.db.factorySetting<Quarantined[]>(quarantineSetting(appId)) ?? []).filter((q) => !names.includes(q.test))
      this.tx(() => {
        this.db.putFactorySetting(quarantineSetting(appId), [...before, ...names.map((test) => ({ test, reopenWhen: when, at }))])
        this.db.appendFactoryEvent({ appId, orderId: null, kind: 'quarantined', data: { tests: names, reopenWhen: when, via }, at })
        this.pending.add(appId)
      })
      if (app.position.station === 'baseline' && app.position.status === 'blocked') {
        this.resumeNow(appId, undefined, via)
        this.schedule(appId)
      }
      return { aside: names }
    })
  }

  /** What Baseline last found for an adopted repository, and the tests set aside. */
  baselineOf(appId: string): { report?: BaselineReport; quarantine: Quarantined[] } {
    const report = this.db.factorySetting<BaselineReport | null>(baselineSetting(appId))
    return { ...(report ? { report } : {}), quarantine: this.db.factorySetting<Quarantined[]>(quarantineSetting(appId)) ?? [] }
  }

  /**
   * Records a Refresh (factoryRefresh.ts did the git): the new pins, the verdicts on the old commit dropped, and the line back
   * at `to`. It is Foreman's own event, and with Spec, Tests and Build the only writer of these keys.
   */
  async rebaseOrder(target: { appId: string; orderId: string }, rebased: Rebased, moveRef: () => Promise<void>): Promise<void> {
    return this.serial(async () => {
      this.requireOn()
      const app = this.mustApp(target.appId)
      const order = this.mustOrder(app.id, target.orderId)
      if (this.stationRunning(app.id)) throw new FactoryError('refused', `A station is running for ${app.name}; refresh when it finishes.`)
      if (order.discarded) throw new FactoryError('refused', `Work order ${order.seq} was discarded or taken over.`)
      if (order.packetCommit !== rebased.from.packetCommit || order.candidateCommit !== rebased.from.candidateCommit) {
        throw new FactoryError('refused', `Work order ${order.seq} moved on while it was being rebased. Run the refresh again.`)
      }
      const event = { kind: 'rebase' as const, to: rebased.to, note: rebased.note }
      // Asked before the ref moves, so a refused step leaves the order's head and its records as they were.
      const stepped = lineStep<string>(lineOf(app, 'order'), order.position, event)
      if (!stepped.ok) throw new FactoryError('refused', `Work order ${order.seq} can’t be refreshed now: ${stepped.refusal.message}`)
      const writes = this.writesOf('order', 'rebase', rebased.order)
      const patch = { ...writes, ...(rebased.to === 'tests' ? { baseline: undefined } : {}), ...(rebased.to === 'verify' ? {} : { candidateCommit: undefined }), verifiedCommit: undefined, reviewedCommit: undefined, publish: undefined }
      // The approval is kept only while what was approved is the same: the packet before and after the rebase (§4.1).
      if (this.orderPacketOf(app, { ...order, ...patch }).hash !== this.orderPacketOf(app, order).hash) {
        throw new FactoryError('refused', `Refreshing work order ${order.seq} would change what you approved, so it wasn’t recorded. Send it back to Spec.`)
      }
      // The order's head moves before anything can be scheduled from it: Build starts from it.
      await moveRef()
      this.tx(() => {
        this.apply(app.id, order.id, event, { data: { from: order.packetCommit, packetCommit: rebased.order.packetCommit }, patch })
        this.db.putFactorySetting(`checkout:${app.id}`, null)
        // The withheld variations' names follow the tests to their new commit.
        const marker = this.db.factorySetting<{ commit: string } | null>(`tests:${order.id}`)
        if (marker && marker.commit === order.baseline?.commit && rebased.order.baseline) this.db.putFactorySetting(`tests:${order.id}`, { ...marker, commit: rebased.order.baseline.commit })
        this.db.putFactorySetting(`rangeDiff:${order.id}`, rebased.rangeDiff ? { head: rebased.head, text: rebased.rangeDiff } : null)
      })
      this.schedule(app.id)
    })
  }

  /** What publishing an adopted repository's order reads besides its records: the confirmed profile and the tests set aside. */
  repoFacts(app: FactoryApp): { profile: RepoProfile; fingerprint: string; quarantine: Quarantined[] } {
    const profile = repoProfileOf(app, (sha) => this.db.factoryBlob(sha))
    return { profile, fingerprint: profileFingerprint(profile), quarantine: this.baselineOf(app.id).quarantine }
  }

  /**
   * The owner's request for an adopted repository (D41): its text is what `request` approves. A line that is done with no work
   * order going is reopened there first; Shape's orders are appended after the earlier ones.
   */
  async submitRequest(appId: string, request: string, via: FactoryVia = 'cli'): Promise<void> {
    return this.serial(async () => {
      this.requireOn()
      const app = this.mustApp(appId)
      const text = request.trim()
      if (!app.source) throw new FactoryError('refused', `${app.name} isn’t an adopted repository: add a work order with \`foreman factory order add\`.`)
      if (!text) throw new FactoryError('invalid', 'The request is empty.')
      if (Buffer.byteLength(text, 'utf8') > MAX_PLAN_BYTES) throw new FactoryError('invalid', 'The request is over 1 MiB.')
      const { station, status } = app.position
      const waiting = station === 'request' && status === 'waiting'
      if (!waiting && !(status === 'done' && !this.liveOrders(appId).length)) {
        throw new FactoryError('refused', status === 'done' ? `${app.name} still has a work order going: finish or discard it first, or add one with \`foreman factory order add\`.` : `${app.name} isn’t waiting for a request: it is ${status} at ${station}.`)
      }
      if (!waiting) this.apply(appId, undefined, { kind: 'reopen', to: 'request', note: 'A new request.' }, { data: { via } })
      const packet = this.mustApp(appId).position.packetHash ?? this.appPacketOf(this.mustApp(appId), this.db.factoryOrders(appId)).hash
      this.tx(() => {
        this.recordArtifacts(appId, undefined, [{ name: REQUEST_ARTIFACT, text: `${text}\n` }])
        if (!this.mustApp(appId).position.packetHash) this.apply(appId, undefined, { kind: 'repacket', station: 'request', packet })
        this.apply(appId, undefined, { kind: 'approve', station: 'request', packet }, { data: { via } })
      })
      this.schedule(appId)
    })
  }

  // ---- create ----

  // `runner` sets the app's own runner before its first station starts. Only the window passes one (cli/factory.ts), and the
  // caller has made `foreman factory runner`'s checks; `host` still needs `acceptNoSandbox` here.
  async create(input: { folder: string; plan: string; target?: string; limitCents?: number; turnLimit?: number; line?: string; runner?: FactoryRunner; acceptNoSandbox?: boolean }): Promise<FactoryApp> {
    return this.serial(async () => {
      this.requireOn()
      const invalid = (m: string) => new FactoryError('invalid', m)
      const refused = (m: string) => new FactoryError('refused', m)
      // (a) paths
      if (!path.isAbsolute(input.folder)) throw invalid('The folder must be an absolute path.')
      if (!path.isAbsolute(input.plan)) throw invalid('The plan must be an absolute path.')
      if (/[,\r\n]/.test(input.folder)) throw invalid('The folder’s path can’t contain a comma or a line break.')
      const folder = path.resolve(input.folder)
      const planPath = path.resolve(input.plan)
      // (b) options
      if (input.runner === 'host' && !input.acceptNoSandbox) throw invalid('The host runner isn’t sealed, and you haven’t accepted that.')
      if (input.line !== undefined && input.line !== 'default') throw invalid(`There is no line “${input.line}”; the only line is “default”.`)
      const target = input.target ?? 'web'
      if (!(TARGET_CHOICES as readonly string[]).includes(target)) throw invalid(`The target must be one of ${TARGET_CHOICES.join(', ')}.`)
      const limitCents = input.limitCents ?? DEFAULT_APP_LIMIT_CENTS
      if (!Number.isInteger(limitCents) || limitCents < 1 || limitCents > MAX_LIMIT_CENTS) {
        throw invalid(`The limit must be between ${usdText(1)} and ${usdText(MAX_LIMIT_CENTS)}.`)
      }
      // Subscription mode counts model calls: the app gets a turn limit, the default unless one is given.
      if (input.turnLimit !== undefined && (!Number.isInteger(input.turnLimit) || input.turnLimit < 1 || input.turnLimit > MAX_TURNS)) {
        throw invalid(`The turn limit must be between 1 and ${MAX_TURNS}.`)
      }
      const turnLimit = input.turnLimit ?? (this.mode() === 'subscription' ? DEFAULT_APP_TURNS : undefined)
      // (c) the plan, opened read-only
      const { bytes, text: planText } = await readPlan(planPath)
      // (d) the folder
      const exists = await checkFolder(folder, planPath)
      // (e) one app per folder
      const key = folderKey(folder)
      const taken = this.db.factoryAppByFolder(key)
      if (taken) throw refused(`${folder} is already the factory app ${taken.name} (${taken.id.slice(0, 8)}).`)
      if (!exists) await mkdir(folder)
      // (f) the app and its first event, then Start
      const at = this.iso()
      const app: FactoryApp = {
        id: randomUUID(),
        name: path.basename(folder),
        folder,
        plan: { path: planPath, sha256: sha256Hex(bytes), bytes: bytes.length },
        target,
        profile: null,
        line: { name: ORDER_LINE.name, version: ORDER_LINE.version },
        limitCents,
        spentCents: 0,
        ...(turnLimit !== undefined ? { turnLimit, turnsUsed: 0 } : {}),
        position: initialPosition(APP_LINE),
        createdAt: at,
        updatedAt: at
      }
      this.tx(() => {
        this.db.putFactoryApp(app, key, appPhase(app.position, []), planText)
        this.db.appendFactoryEvent({ appId: app.id, orderId: null, kind: 'app-created', data: { folder, plan: app.plan, target, limitCents, ...(turnLimit !== undefined ? { turnLimit } : {}) }, at })
        if (input.runner) {
          // Before the first station starts, so Shape never runs anywhere else.
          const from = this.runnerOf(app.id)
          this.db.putFactorySetting(runnerSetting(app.id), input.runner)
          if (from !== input.runner) this.db.appendFactoryEvent({ appId: app.id, orderId: null, kind: 'runner-set', data: { runner: input.runner, from, scope: 'app' }, at })
        }
        this.pending.add(app.id)
        this.apply(app.id, undefined, { kind: 'start' })
      })
      this.schedule(app.id)
      return this.mustApp(app.id)
    })
  }

  // ---- approve and stop ----

  async approve(target: { appId: string; orderId?: string }, packetPrefix: string, via: FactoryVia = 'cli'): Promise<void> {
    await this.serial(async () => {
      this.requireOn()
      if (!hex.test(packetPrefix)) throw new FactoryError('invalid', 'The packet hash must be 12 to 64 lowercase hex characters, as `foreman factory show <target> --packet` prints it.')
      const app = this.mustApp(target.appId)
      const order = target.orderId === undefined ? undefined : this.mustOrder(app.id, target.orderId)
      const ref = order ? `${app.name}/${order.seq}` : app.name
      const position = order ? order.position : app.position
      if (position.status !== 'waiting' || position.station !== 'approve') {
        throw new FactoryError('refused', `Nothing of ${ref} waits for approval: it is ${position.status} at ${position.station}.`)
      }
      // D28: Shape's questions are answered at the approval, and the app isn't approved while one is open.
      const open = order ? [] : openQuestions(app)
      if (open.length) throw new FactoryError('refused', `Answer Shape’s questions first: \`foreman factory answer ${app.name} --accept-recommended\``, `Still open: ${open.map((q) => q.id).join(', ')}. \`foreman factory show ${app.name} --packet\` lists them.`)
      const now = order ? this.orderPacketOf(app, order) : this.appPacketOf(app, this.db.factoryOrders(app.id))
      const changed = () => new FactoryError('refused', `What you approved has changed: the packet is now ${now.hash.slice(0, 12)}. Run \`foreman factory show ${ref} --packet\` again.`)
      if (!position.packetHash || now.hash !== position.packetHash) throw changed()
      if (!now.hash.startsWith(packetPrefix)) throw changed()
      this.apply(app.id, order?.id, { kind: 'approve', station: 'approve', packet: position.packetHash }, { data: { via }, ...(order ? { patch: { approvedPacket: position.packetHash } } : {}) })
      this.schedule(app.id)
    })
  }

  async stop(target: { appId: string; orderId?: string }): Promise<void> {
    await this.serial(async () => {
      this.requireOn()
      const app = this.mustApp(target.appId)
      const orders = this.db.factoryOrders(app.id)
      if (target.orderId !== undefined) {
        const order = this.mustOrder(app.id, target.orderId)
        if (LINE_ENDED.includes(order.position.status)) throw new FactoryError('refused', `${app.name}/${order.seq} has ended: it is ${order.position.status}.`)
        if (currentOrder(orders)?.id === order.id) this.active.get(app.id)?.abort()
        this.apply(app.id, order.id, { kind: 'stop' })
        this.holds.delete(order.id)
        return
      }
      const phase = appPhase(app.position, orders)
      if (phase === 'done' || phase === 'stopped') throw new FactoryError('refused', `${app.name} has ended: it is ${phase}.`)
      this.active.get(app.id)?.abort()
      this.tx(() => {
        if (!LINE_ENDED.includes(app.position.status)) this.apply(app.id, undefined, { kind: 'stop' })
        for (const o of orders) if (!LINE_ENDED.includes(o.position.status)) this.apply(app.id, o.id, { kind: 'stop' })
      })
      for (const o of orders) this.holds.delete(o.id)
      this.holds.delete(`app:${app.id}`)
    })
  }

  // ---- controls (C1): answers, the kill switch, pause and resume, budgets, send-back, orders ----

  /** Why the factory is halted and since when, or null. */
  haltedInfo(): { reason: string; at?: string } | null {
    const reason = this.halted()
    if (reason === null) return null
    const at = this.db.factorySetting<{ at?: unknown } | null>(HALTED_KEY)?.at
    return { reason, ...(typeof at === 'string' ? { at } : {}) }
  }

  /** Why the factory is halted, or null: the host's say, else the stored kill switch. */
  halted(): string | null {
    const hosts = this.host.halted?.() ?? null
    if (hosts !== null) return hosts
    const stored = this.db.factorySetting<{ reason?: string } | null>(HALTED_KEY)
    // `null` is the cleared switch (the settings table has no delete); any stored object, even `{}`, is halted.
    return stored === undefined || stored === null ? null : (stored.reason ?? '')
  }

  private liveApps(): FactoryApp[] {
    return this.db.factoryApps().filter((a) => {
      const phase = appPhase(a.position, this.db.factoryOrders(a.id))
      return phase !== 'done' && phase !== 'stopped'
    })
  }

  /**
   * Answers to Shape's questions (D28), while the app waits at its approval. `acceptRecommended` answers every question that
   * has no answer with Shape's recommendation; `answers` (question id to text) is yours and wins over it. One transaction
   * writes the answers, records them and gives the waiting approval its new packet, so the hash `show --packet` printed
   * before no longer approves anything.
   */
  async answer(appId: string, input: { acceptRecommended?: boolean; answers?: Record<string, string> }): Promise<{ answered: string[]; open: string[]; hash: string }> {
    return this.serial(async () => {
      this.requireOn()
      const app = this.mustApp(appId)
      if (app.position.status !== 'waiting' || app.position.station !== 'approve') {
        throw new FactoryError('refused', `${app.name} isn’t waiting for your approval (it is ${app.position.status} at ${app.position.station}), so there is nothing to answer.`)
      }
      const questions = app.shape?.questions ?? []
      const given = input.answers ?? {}
      const unknown = Object.keys(given).filter((id) => !questions.some((q) => q.id === id))
      if (unknown.length) {
        throw new FactoryError('invalid', `Shape asked no question ${unknown.join(', ')}.`, questions.length ? `Its questions: ${questions.map((q) => q.id).join(', ')}.` : 'It asked none.')
      }
      if (!input.acceptRecommended && Object.keys(given).length === 0) throw new FactoryError('invalid', 'Give an answer: accept the recommended ones, or name a question and its answer.')
      for (const [id, text] of Object.entries(given)) {
        if (typeof text !== 'string' || !text.trim()) throw new FactoryError('invalid', `The answer to ${id} is empty.`)
        if (text.length > MAX_SCENARIO_TEXT) throw new FactoryError('invalid', `The answer to ${id} is over ${MAX_SCENARIO_TEXT} characters.`)
      }
      const at = this.iso()
      const changed: Record<string, { text: string; recommended: boolean }> = {}
      for (const q of questions) {
        const text = given[q.id]?.trim()
        if (text !== undefined) changed[q.id] = { text, recommended: text === q.recommended }
        else if (input.acceptRecommended && !app.answers?.[q.id]) changed[q.id] = { text: q.recommended, recommended: true }
      }
      const answers: NonNullable<FactoryApp['answers']> = { ...(app.answers ?? {}), ...Object.fromEntries(Object.entries(changed).map(([id, a]) => [id, { ...a, at }])) }
      const hash = this.appPacketOf({ ...app, answers }, this.db.factoryOrders(app.id)).hash
      this.tx(() => {
        this.db.appendFactoryEvent({ appId: app.id, orderId: null, kind: 'answers', data: { answers: changed }, at })
        this.apply(app.id, undefined, { kind: 'repacket', station: 'approve', packet: hash }, { patch: { answers } })
      })
      return { answered: Object.keys(changed), open: openQuestions({ ...app, answers }).map((q) => q.id), hash }
    })
  }

  /**
   * The kill switch (D34, §4.8): stored, so it outlives a restart, and read by every admission and station-start. Every
   * running station is aborted; its line stays where it was and runs the station again (as recovered) after `unhalt`.
   * Every live app records it, which disarms publishing. Halting twice is fine: the reason is replaced.
   */
  async halt(reason = ''): Promise<{ reason: string; aborted: number; apps: number }> {
    return this.serial(async () => {
      this.requireOn()
      const text = reason.trim().slice(0, MAX_NOTE)
      const at = this.iso()
      const live = this.liveApps()
      this.tx(() => {
        this.db.putFactorySetting(HALTED_KEY, { reason: text, at })
        for (const app of live) {
          this.db.appendFactoryEvent({ appId: app.id, orderId: null, kind: 'halted', data: { reason: text }, at })
          this.pending.add(app.id)
        }
      })
      let aborted = 0
      for (const controller of this.active.values()) {
        controller.abort()
        aborted++
      }
      return { reason: text, aborted, apps: live.length }
    })
  }

  /** Lets the factory go on. Branches and records were kept; what waited at a gate looks again. False when it wasn't halted. */
  async unhalt(): Promise<boolean> {
    const was = await this.serial(async () => {
      this.requireOn()
      if (this.db.factorySetting(HALTED_KEY) == null) return false
      const at = this.iso()
      const live = this.liveApps()
      this.tx(() => {
        this.db.putFactorySetting(HALTED_KEY, null)
        for (const app of live) {
          this.db.appendFactoryEvent({ appId: app.id, orderId: null, kind: 'unhalted', data: {}, at })
          this.pending.add(app.id)
        }
      })
      return true
    })
    // Outside the queue: looking again schedules each line, which takes it.
    this.recheck()
    return was
  }

  /**
   * Pauses an order, or an app: its line while that is going, else its current work order. A running station is aborted and
   * runs again after `resume` (spend until then is still recorded).
   */
  async pause(target: { appId: string; orderId?: string }, via: FactoryVia = 'cli'): Promise<{ orderId?: string }> {
    return this.serial(async () => {
      this.requireOn()
      const app = this.mustApp(target.appId)
      const orders = this.db.factoryOrders(app.id)
      const current = currentOrder(orders)
      let order: FactoryOrder | undefined
      if (target.orderId !== undefined) order = this.mustOrder(app.id, target.orderId)
      else if (!going(app.position.status)) {
        if (app.position.status !== 'done' || !current || !going(current.position.status)) throw new FactoryError('refused', `Nothing of ${app.name} is going to pause: it is ${appPhase(app.position, orders)}.`)
        order = current
      }
      const position = order ? order.position : app.position
      if (position.status === 'running' && (order === undefined || current?.id === order.id)) this.active.get(app.id)?.abort()
      this.apply(app.id, order?.id, { kind: 'pause', reason: 'Paused by you.' }, { data: { via } })
      return { ...(order ? { orderId: order.id } : {}) }
    })
  }

  /**
   * Resumes what is paused, blocked or stopped (D37). An order: itself; a discarded one is taken back. An app: its line when
   * that is resumable, and its current work order; when every unfinished work order was stopped (a whole-app stop), all of
   * them. A blocked line starts its tries over. A line paused for the plan's usage limit stops waiting for the reset.
   */
  async resume(target: { appId: string; orderId?: string }, via: FactoryVia = 'cli'): Promise<{ orderIds: string[]; line: boolean }> {
    return this.serial(async () => {
      this.requireOn()
      const app = this.mustApp(target.appId)
      const orders = this.db.factoryOrders(app.id)
      let line = false
      const picked: FactoryOrder[] = []
      if (target.orderId !== undefined) picked.push(this.mustOrder(app.id, target.orderId))
      else {
        line = resumable(app.position.status)
        const live = orders.filter((o) => !o.discarded && o.position.status !== 'done')
        const current = currentOrder(orders)
        if (live.length > 0 && live.every((o) => o.position.status === 'stopped')) picked.push(...live)
        else if (current && resumable(current.position.status)) picked.push(current)
        if (!line && picked.length === 0) throw new FactoryError('refused', `Nothing of ${app.name} is paused, blocked or stopped: it is ${appPhase(app.position, orders)}.`)
      }
      this.tx(() => {
        if (line) {
          this.cancelTimer(app.id, undefined)
          this.resumeNow(app.id, undefined, via)
        }
        for (const o of picked) {
          this.cancelTimer(app.id, o.id)
          this.resumeNow(app.id, o.id, via, { reopenWhen: undefined, ...(o.discarded ? { discarded: undefined } : {}) }, o.discarded ? { undiscarded: true } : {})
        }
      })
      this.schedule(app.id)
      return { orderIds: picked.map((o) => o.id), line }
    })
  }

  private cancelTimer(appId: string, orderId: string | undefined): void {
    const key = `${appId}:${orderId ?? ''}`
    this.timers.get(key)?.()
    this.timers.delete(key)
  }

  /**
   * Raises a budget (never lowers it): an app's or a work order's model calls, or an app's dollars (API mode). It does not
   * resume a line that paused at the old limit; `resume` does. A packet waiting for approval carries the budget, so it is
   * given its new hash and has to be read again.
   */
  async budget(target: { appId: string; orderId?: string }, input: { turns?: number; cents?: number }): Promise<{ unit: 'turns' | 'cents'; from: number; to: number }> {
    return this.serial(async () => {
      this.requireOn()
      const app = this.mustApp(target.appId)
      if ((input.turns === undefined) === (input.cents === undefined)) throw new FactoryError('invalid', 'Give a number of model calls (--turns) or dollars (--usd), not both.')
      const order = target.orderId === undefined ? undefined : this.mustOrder(app.id, target.orderId)
      const at = this.iso()
      let unit: 'turns' | 'cents'
      let from: number
      let to: number
      if (input.turns !== undefined) {
        unit = 'turns'
        to = input.turns
        from = order ? (order.turnLimit ?? DEFAULT_ORDER_TURNS) : (app.turnLimit ?? DEFAULT_APP_TURNS)
        if (!Number.isInteger(to) || to < 1 || to > MAX_TURNS) throw new FactoryError('invalid', `The turn limit must be a whole number between 1 and ${MAX_TURNS}.`)
      } else {
        unit = 'cents'
        to = input.cents as number
        if (order) throw new FactoryError('invalid', 'A work order has no dollar limit of its own: raise the app’s.')
        from = app.limitCents
        if (!Number.isInteger(to) || to < 1 || to > MAX_LIMIT_CENTS) throw new FactoryError('invalid', `The limit must be between ${usdText(1)} and ${usdText(MAX_LIMIT_CENTS)}.`)
      }
      if (to <= from) {
        const now = unit === 'turns' ? `${from} model calls` : usdText(from)
        throw new FactoryError('invalid', `The limit is already ${now}; a budget only goes up.`)
      }
      const orders = this.db.factoryOrders(app.id)
      this.tx(() => {
        this.db.appendFactoryEvent({ appId: app.id, orderId: order?.id ?? null, kind: 'budget-raised', data: { unit, from, to }, at })
        if (order) {
          const next: FactoryOrder = { ...order, turnLimit: to, turnsUsed: order.turnsUsed ?? 0, updatedAt: at }
          this.db.putFactoryOrder(next)
        } else {
          const next: FactoryApp = { ...app, ...(unit === 'turns' ? { turnLimit: to, turnsUsed: app.turnsUsed ?? 0 } : { limitCents: to }), updatedAt: at }
          this.db.putFactoryApp(next, '', appPhase(next.position, orders))
        }
        this.pending.add(app.id)
        // A packet waiting for approval carries the budget.
        const position = order ? order.position : app.position
        const station = position.station
        if (position.status === 'waiting' && station === 'approve') {
          const fresh = this.mustApp(app.id)
          const hash = order ? this.orderPacketOf(fresh, this.mustOrder(app.id, order.id)).hash : this.appPacketOf(fresh, orders).hash
          this.apply(app.id, order?.id, { kind: 'repacket', station, packet: hash })
        }
      })
      return { unit, from, to }
    })
  }

  /**
   * A person's send-back with a note. An app waiting at its approval goes back to Shape, a work order waiting at its approval
   * back to Spec; a finished work order is reopened at Build. The note is what the station reads as its feedback.
   */
  async sendBack(target: { appId: string; orderId?: string }, note: string, via: FactoryVia = 'cli'): Promise<{ to: string; reopened: boolean }> {
    return this.serial(async () => {
      this.requireOn()
      const text = note.trim()
      if (!text) throw new FactoryError('invalid', 'Give a note: what should change.')
      if (text.length > MAX_NOTE) throw new FactoryError('invalid', `The note is over ${MAX_NOTE} characters.`)
      const app = this.mustApp(target.appId)
      const order = target.orderId === undefined ? undefined : this.mustOrder(app.id, target.orderId)
      const ref = order ? `${app.name}/${order.seq}` : app.name
      const position = order ? order.position : app.position
      const back = lineOf(app, order ? 'order' : 'app').sendBackTo[position.station]
      if (position.status === 'waiting' && back !== undefined) {
        const to = back
        this.apply(app.id, order?.id, { kind: 'send-back', station: position.station, note: text }, { data: { via } })
        this.schedule(app.id)
        return { to, reopened: false }
      }
      if (order && position.status === 'done') {
        // Whatever another work order is running now stops: the reopened one is the lowest and goes first.
        const current = currentOrder(this.db.factoryOrders(app.id))
        // An adopted app's orders share one checkout: the other order's station ends first (D43a).
        if (current && current.id !== order.id && !app.source) this.active.get(app.id)?.abort()
        this.apply(app.id, order.id, { kind: 'reopen', to: 'build', note: text }, { data: { via } })
        this.schedule(app.id)
        return { to: 'build', reopened: true }
      }
      throw new FactoryError('refused', order ? `${ref} neither waits for approval nor is done (it is ${position.status} at ${position.station}), so there is nothing to send back.` : `${ref} doesn’t wait for approval (it is ${position.status} at ${position.station}), so there is nothing to send back.`)
    })
  }

  /**
   * Adds a work order to an app whose line is done. The requirement becomes its provisional spec (one new scenario); the
   * Spec station writes the real one, and you approve that.
   */
  async addOrder(appId: string, requirement: string): Promise<FactoryOrder> {
    return this.serial(async () => {
      this.requireOn()
      const app = this.mustApp(appId)
      const text = requirement.trim()
      if (!text) throw new FactoryError('invalid', 'Give the requirement: what the new work order should build.')
      if (text.length > MAX_SCENARIO_TEXT) throw new FactoryError('invalid', `The requirement is over ${MAX_SCENARIO_TEXT} characters.`)
      const orders = this.db.factoryOrders(app.id)
      if (app.position.status !== 'done') throw new FactoryError('refused', `${app.name} can take new work orders once Shape, your approval and Setup are done: it is ${appPhase(app.position, orders)}.`)
      const oneLine = text.split(/\r?\n/)[0].replace(/\s+/g, ' ').trim()
      const title = oneLine.length > MAX_TITLE ? `${oneLine.slice(0, MAX_TITLE - 1)}…` : oneLine
      const at = this.iso()
      const seq = orders.reduce((top, o) => Math.max(top, o.seq), 0) + 1
      const turns = app.turnLimit !== undefined || this.mode() === 'subscription' ? { turnLimit: DEFAULT_ORDER_TURNS, turnsUsed: 0 } : {}
      const order: FactoryOrder = {
        id: randomUUID(),
        appId: app.id,
        seq,
        spec: { title, scenarios: [{ id: 'S1', kind: 'new', text }] },
        position: initialPosition(lineOf(app, 'order')) as FactoryOrder['position'],
        spentCents: 0,
        ...turns,
        createdAt: at,
        updatedAt: at
      }
      this.tx(() => {
        this.db.putFactoryOrder(order)
        this.db.appendFactoryEvent({ appId: app.id, orderId: null, kind: 'orders-created', data: { seqs: [seq], added: true, requirement: text }, at })
        this.db.putFactoryApp({ ...app, updatedAt: at }, '', appPhase(app.position, [...orders, order]))
        this.pending.add(app.id)
      })
      this.schedule(app.id)
      return order
    })
  }

  /**
   * Takes a work order off the line (D37): it no longer holds the others back, and `reopenWhen` records when it could be worth
   * bringing back (lesson 8). A running station is aborted. `resume` takes it back.
   */
  async discard(target: { appId: string; orderId: string }, reopenWhen: string): Promise<void> {
    await this.serial(async () => {
      this.requireOn()
      const text = reopenWhen.trim()
      if (!text) throw new FactoryError('invalid', 'Say when it could be worth reopening: --reopen-when <text>.')
      if (text.length > MAX_NOTE) throw new FactoryError('invalid', `The condition is over ${MAX_NOTE} characters.`)
      const app = this.mustApp(target.appId)
      const order = this.mustOrder(app.id, target.orderId)
      const ref = `${app.name}/${order.seq}`
      if (order.discarded) throw new FactoryError('refused', `${ref} was already discarded.`)
      if (order.position.status === 'done') throw new FactoryError('refused', `${ref} is done; there is nothing to discard.`)
      const orders = this.db.factoryOrders(app.id)
      if (order.position.status === 'running' && currentOrder(orders)?.id === order.id) this.active.get(app.id)?.abort()
      const at = this.iso()
      this.tx(() => {
        this.db.appendFactoryEvent({ appId: app.id, orderId: order.id, kind: 'discarded', data: { reopenWhen: text }, at })
        if (LINE_ENDED.includes(order.position.status)) {
          // A usage-limit pause ends with the order: nothing re-arms or reports a reset for a discarded one.
          const next: FactoryOrder = { ...order, discarded: true, reopenWhen: text, pausedFor: undefined, updatedAt: at }
          this.db.putFactoryOrder(next)
          this.db.putFactoryApp({ ...app, updatedAt: at }, '', appPhase(app.position, orders.map((o) => (o.id === order.id ? next : o))))
          this.pending.add(app.id)
        } else {
          this.apply(app.id, order.id, { kind: 'stop', reason: 'Discarded by you.' }, { patch: { discarded: true, reopenWhen: text, pausedFor: undefined } })
        }
      })
      this.cancelTimer(app.id, order.id)
      this.holds.delete(order.id)
      this.schedule(app.id)
    })
  }

  /**
   * What GitHub said about a published order's pull request (`factory ci-receipt`). A merge recorded here is what an order
   * that depends on this one waits for. Recorded only when it differs from the last one.
   */
  async recordCiReceipt(target: { appId: string; orderId: string }, receipt: { head: string; mergeSha?: string; runs: { id: number; job: string; conclusion: string }[] }): Promise<void> {
    return this.serial(async () => {
      this.requireOn()
      const app = this.mustApp(target.appId)
      const order = this.mustOrder(app.id, target.orderId)
      const data = { head: receipt.head, ...(receipt.mergeSha ? { mergeSha: receipt.mergeSha } : {}), runs: receipt.runs }
      const last = this.db.factoryEvents(app.id, { orderId: order.id }).filter((e) => e.kind === 'ci-receipt').at(-1)
      if (last && JSON.stringify(last.data) === JSON.stringify(data)) return
      this.tx(() => {
        this.db.appendFactoryEvent({ appId: app.id, orderId: order.id, kind: 'ci-receipt', data, at: this.iso() })
        this.pending.add(app.id)
      })
    })
  }

  /** "Continue by hand": the order is marked taken over, so the factory never pushes its branch again (§4.6). */
  async takeOver(target: { appId: string; orderId: string }): Promise<void> {
    return this.serial(async () => {
      this.requireOn()
      const app = this.mustApp(target.appId)
      const order = this.mustOrder(app.id, target.orderId)
      if (order.discarded) throw new FactoryError('refused', `${app.name}/${order.seq} was already discarded or taken over.`)
      if (this.stationRunning(app.id)) throw new FactoryError('refused', `A station is running for ${app.name}; take over when it finishes.`)
      const at = this.iso()
      const next: FactoryOrder = { ...order, discarded: true, reopenWhen: 'Taken over by hand.', pausedFor: undefined, updatedAt: at }
      const orders = this.db.factoryOrders(app.id).map((o) => (o.id === order.id ? next : o))
      this.tx(() => {
        this.db.appendFactoryEvent({ appId: app.id, orderId: order.id, kind: 'discarded', data: { reopenWhen: next.reopenWhen }, at })
        this.db.putFactoryOrder(next)
        this.db.putFactoryApp({ ...app, updatedAt: at }, '', appPhase(app.position, orders))
        this.pending.add(app.id)
      })
      this.cancelTimer(app.id, order.id)
      this.schedule(app.id)
    })
  }

  /** How long you spent on a work order's pull request, and whether you changed it (lesson 9). It moves nothing. */
  async reviewNote(target: { appId: string; orderId: string }, input: { minutes: number; edited: boolean }): Promise<FactoryOrder> {
    return this.serial(async () => {
      this.requireOn()
      const { minutes, edited } = input
      if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_REVIEW_MINUTES) throw new FactoryError('invalid', `The minutes must be a whole number from 0 to ${MAX_REVIEW_MINUTES}.`)
      const app = this.mustApp(target.appId)
      const order = this.mustOrder(app.id, target.orderId)
      const at = this.iso()
      const next: FactoryOrder = { ...order, review: { minutes, acceptedWithoutEdits: !edited }, updatedAt: at }
      this.tx(() => {
        this.db.appendFactoryEvent({ appId: app.id, orderId: order.id, kind: 'review-note', data: { minutes, edited }, at })
        this.db.putFactoryOrder(next)
        this.pending.add(app.id)
      })
      return next
    })
  }

  /** The owner's own `factory publish --plan` pushed this work order's plan: its record says so, and it no longer waits to be published. */
  async recordPublished(target: { appId: string; orderId: string }, input: { planHash: string; url: string; head: string }): Promise<FactoryOrder> {
    return this.serial(async () => {
      this.requireOn()
      const app = this.mustApp(target.appId)
      const order = this.mustOrder(app.id, target.orderId)
      const at = this.iso()
      const next: FactoryOrder = { ...order, publish: { planHash: input.planHash, url: input.url, head: input.head, dryRun: false }, updatedAt: at }
      this.tx(() => {
        this.db.appendFactoryEvent({ appId: app.id, orderId: order.id, kind: 'published', data: { url: input.url, head: input.head, planHash: input.planHash }, at })
        this.db.putFactoryOrder(next)
        this.pending.add(app.id)
      })
      return next
    })
  }

  // ---- spend: only what the egress proxy's meter counted ----

  /** Micro-dollars the factory metered since the start of this UTC month, over every app. */
  spentThisMonthMicros(): number {
    const now = new Date(this.host.now?.() ?? Date.now())
    const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
    return this.db.factoryEventsOfKind('spend', since).reduce((sum, e) => sum + (typeof e.data.micros === 'number' ? e.data.micros : 0), 0)
  }

  /** What is left of an app's limit, in micro-dollars (the whole cents spent so far are rounded up, so this is the cautious side). */
  appLeftMicros(appId: string): number {
    const app = this.db.factoryApp(appId)
    return app ? Math.max(0, (app.limitCents - app.spentCents) * 10_000) : 0
  }

  /** Subscription mode's twin of `appLeftMicros`: the model calls left to an app (a month-1 app has the default limit). */
  appLeftTurns(appId: string): number {
    const app = this.db.factoryApp(appId)
    return app ? Math.max(0, (app.turnLimit ?? DEFAULT_APP_TURNS) - (app.turnsUsed ?? 0)) : 0
  }

  orderLeftTurns(appId: string, orderId: string): number {
    const order = this.db.factoryOrders(appId).find((o) => o.id === orderId)
    return order ? Math.max(0, (order.turnLimit ?? DEFAULT_ORDER_TURNS) - (order.turnsUsed ?? 0)) : 0
  }

  /**
   * What the egress proxy may be given for a run (D20). Subscription mode: turns, the least of the work order's and the
   * app's, and no monthly term (a key with no cap still gets a budget). API mode: micro-dollars, the app's limit, and the
   * month's cap less this month's spend (no key, or no cap: a month of 0).
   */
  egressBudget(run: EgressRun, key: { mode: BudgetMode; monthlyCapCents?: number } | null): EgressBudget {
    if (key?.mode === 'subscription') {
      const app = this.appLeftTurns(run.appId)
      return { turns: run.orderId === null ? app : Math.min(app, this.orderLeftTurns(run.appId, run.orderId)) }
    }
    const cap = key?.monthlyCapCents
    return { micros: this.appLeftMicros(run.appId), month: cap === undefined ? 0 : Math.max(0, cap * 10_000 - this.spentThisMonthMicros()) }
  }

  private mode(): BudgetMode {
    return this.host.budgetMode?.() ?? 'api'
  }

  private nowMs(): number {
    return this.host.now?.() ?? Date.now()
  }

  /** Whether a row's model calls are counted: always in subscription mode, and wherever a turn limit was set. */
  private counts(row: { turnLimit?: number }): boolean {
    return this.mode() === 'subscription' || row.turnLimit !== undefined
  }

  /** Why the line may not go on spending, or null. The app's budget covers its work orders' use; a work order has its own turns. */
  private budgetReason(app: FactoryApp, order?: FactoryOrder): string | null {
    if (this.mode() === 'subscription') {
      const a = { turnLimit: app.turnLimit ?? DEFAULT_APP_TURNS, turnsUsed: app.turnsUsed ?? 0 }
      if (limitReached(a, 'subscription')) return `The app’s limit of ${a.turnLimit} model calls was reached (${a.turnsUsed} used).`
      if (order) {
        const o = { turnLimit: order.turnLimit ?? DEFAULT_ORDER_TURNS, turnsUsed: order.turnsUsed ?? 0 }
        if (limitReached(o, 'subscription')) return `The work order’s limit of ${o.turnLimit} model calls was reached (${o.turnsUsed} used).`
      }
      return null
    }
    return limitReached(app) ? `The spending limit of ${usdText(app.limitCents)} was reached (${usdText(app.spentCents)} spent).` : null
  }

  /**
   * Records what a proxy's ledger says (commits, a limit, the plan's usage limit, the proxy's end), under the queue. A
   * commit is recorded once per (run, n) whenever it arrives, and whatever state the line is in: a stopped or crashed
   * station still pays; each counts one turn, and its tokens are kept. When a limit is reached, the running or waiting
   * line is paused and its station aborted; the plan's usage limit pauses it with the reset time (D21). It moves nothing
   * through `lineStep` except that pause.
   */
  recordSpend(run: EgressRun, lines: LedgerLine[]): Promise<void> {
    return this.serial(async () => this.recordSpendNow(run, lines))
  }

  private recordSpendNow(run: EgressRun, lines: LedgerLine[]): void {
    const first = this.db.factoryApp(run.appId)
    if (!first) return
    const seen = new Set<string>()
    for (const e of this.db.factoryEvents(first.id)) {
      if (e.kind === 'spend') seen.add(`${String(e.data.run)}:${String(e.data.n)}`)
      else if (e.kind === 'proxy-ended') seen.add(`ended:${String(e.data.run)}`)
    }
    const cents = (micros: number): number => Math.ceil(micros / 10_000)
    let limit = false
    let usageLimit: { resetsAt?: string } | undefined
    const at = this.iso()
    this.tx(() => {
      let app = first
      let order = run.orderId === null ? undefined : this.db.factoryOrders(first.id).find((o) => o.id === run.orderId)
      for (const line of lines) {
        if (line.t === 'limit') limit = true
        else if (line.t === 'usage-limit') usageLimit = { resetsAt: validIso(line.resetsAt) }
        else if (line.t === 'ended') {
          if (seen.has(`ended:${line.run}`)) continue
          seen.add(`ended:${line.run}`)
          this.db.appendFactoryEvent({ appId: app.id, orderId: order?.id ?? null, kind: 'proxy-ended', data: { run: line.run, refused: line.refused, top: line.top }, at })
        } else if (line.t === 'commit') {
          const key = `${line.run}:${line.n}`
          if (seen.has(key)) continue
          seen.add(key)
          const micros = Math.max(0, Math.floor(line.micros))
          this.db.appendFactoryEvent({
            appId: app.id,
            orderId: order?.id ?? null,
            kind: 'spend',
            data: { run: line.run, n: line.n, model: line.model, micros, usage: line.usage, ...(line.tokens ? { tokens: line.tokens } : {}), complete: line.complete },
            at
          })
          const before = app.meteredMicros ?? 0
          app = {
            ...app,
            meteredMicros: before + micros,
            spentCents: app.spentCents + cents(before + micros) - cents(before),
            ...(this.counts(app) ? { turnsUsed: (app.turnsUsed ?? 0) + 1 } : {}),
            updatedAt: at
          }
          if (order) {
            const o = order.meteredMicros ?? 0
            order = {
              ...order,
              meteredMicros: o + micros,
              spentCents: order.spentCents + cents(o + micros) - cents(o),
              ...(this.counts(order) ? { turnsUsed: (order.turnsUsed ?? 0) + 1 } : {}),
              updatedAt: at
            }
          }
        }
      }
      const orders = this.db.factoryOrders(app.id).map((o) => (order && o.id === order.id ? order : o))
      this.db.putFactoryApp(app, '', appPhase(app.position, orders))
      if (order) this.db.putFactoryOrder(order)
      this.pending.add(app.id)
    })
    // The limits: the plan's, the proxy said so, or the rows now say so. Only a line that is going is paused.
    const app = this.mustApp(run.appId)
    const target = run.orderId === null ? undefined : this.db.factoryOrders(app.id).find((o) => o.id === run.orderId)
    const position = target ? target.position : app.position
    if (position.status !== 'running' && position.status !== 'waiting') return
    if (usageLimit) {
      this.active.get(app.id)?.abort()
      this.pauseForUsageLimit(app.id, target?.id, usageLimit.resetsAt)
      return
    }
    const reason = this.budgetReason(app, target)
    if (limit || reason) {
      this.active.get(app.id)?.abort()
      const used =
        this.mode() === 'subscription'
          ? `${target?.turnsUsed ?? app.turnsUsed ?? 0} of ${target?.turnLimit ?? app.turnLimit ?? 0} model calls used`
          : `${usdText(app.spentCents)} of ${usdText(app.limitCents)} spent`
      this.apply(app.id, target?.id, { kind: 'limit', reason: reason ?? `The run used up the budget its proxy was given (${used}).` })
    }
  }

  // ---- the plan's usage limit (D21): a pause that ends by itself ----

  /** Pauses the line (an order, or the app line) with no try counted, and arms its resume at the reset time when it is known. */
  private pauseForUsageLimit(appId: string, orderId: string | undefined, resetsAt?: string): void {
    // A reset that has already passed is not believed: resuming at once would meet the same limit again, in a loop that
    // starts a station each time. It is treated as unknown, so a person resumes it.
    const given = validIso(resetsAt)
    const reset = given && Date.parse(given) > this.nowMs() ? given : undefined
    const pausedFor: PausedFor = { usageLimit: true, ...(reset ? { resetsAt: reset } : {}) }
    this.apply(appId, orderId, { kind: 'pause', reason: usageLimitReason(reset) }, { patch: { pausedFor }, data: { usageLimit: true, ...(reset ? { resetsAt: reset } : {}) } })
    if (reset) this.arm(appId, orderId, reset)
  }

  /** One timer per paused line; it fires at the reset plus the buffer chats use (`RESUME_BUFFER_MS`). */
  private arm(appId: string, orderId: string | undefined, resetsAt: string): void {
    // The demo's line is frozen, as in schedule(): a seeded pause stays what the screenshot shows.
    if (this.host.frozen?.()) return
    const key = `${appId}:${orderId ?? ''}`
    this.timers.get(key)?.()
    // setTimeout can't wait longer than this; the timer looks again when it fires early.
    const delay = Math.min(Math.max(0, Date.parse(resetsAt) + RESUME_BUFFER_MS - this.nowMs()), 2_147_483_647)
    const fire = () => {
      this.timers.delete(key)
      void this.resumeAfterLimit(appId, orderId).catch((err: unknown) => console.error('Factory:', err))
    }
    this.timers.set(key, (this.host.timer ?? unrefTimer)(fire, delay))
  }

  private resumeAfterLimit(appId: string, orderId: string | undefined): Promise<void> {
    return this.serial(async () => {
      if (!this.host.enabled()) {
        // The switch is off: the next start() (every factory command calls it) re-arms this line from its row, as the pump does.
        this.started = false
        return
      }
      const app = this.db.factoryApp(appId)
      if (!app) return
      const order = orderId === undefined ? undefined : this.db.factoryOrders(appId).find((o) => o.id === orderId)
      const resetsAt = (order ?? app).pausedFor?.resetsAt
      if ((order ? order.position : app.position).status !== 'paused' || !resetsAt) return
      if (this.nowMs() < Date.parse(resetsAt) + RESUME_BUFFER_MS) return this.arm(appId, orderId, resetsAt)
      this.resumeNow(appId, orderId, 'usage-limit')
      this.schedule(appId)
    })
  }

  /**
   * `resume` the line, which re-enters its station; a person station is given its packet again straight away. `patch` is
   * what else the row changes with it (a discarded order is taken back), `data` what the event also records.
   */
  private resumeNow(appId: string, orderId: string | undefined, via: string, patch: Pick<Partial<FactoryOrder>, 'reopenWhen' | 'discarded'> = {}, data: Record<string, unknown> = {}): void {
    this.tx(() => {
      this.apply(appId, orderId, { kind: 'resume' }, { data: { via, ...data }, patch: { pausedFor: undefined, ...patch } })
      const order = orderId === undefined ? undefined : this.db.factoryOrders(appId).find((o) => o.id === orderId)
      const position = order ? order.position : this.mustApp(appId).position
      const app = this.mustApp(appId)
      const line = lineOf(app, order ? 'order' : 'app')
      if (position.status === 'waiting' && line.who[position.station] === 'person') {
        const hash = order ? this.orderPacketOf(app, order).hash : this.appPacketOf(app, this.db.factoryOrders(appId)).hash
        this.apply(appId, orderId, { kind: 'repacket', station: position.station, packet: hash })
      }
    })
  }

  // ---- the pump: one app's line, a station at a time ----

  private schedule(appId: string): void {
    // The demo's line is frozen: the seeded states are what a screenshot shows, so nothing is run to move them.
    if (this.host.frozen?.()) return
    if (this.pumps.has(appId)) {
      this.again.add(appId)
      return
    }
    const run = this.pump(appId)
      .catch((err: unknown) => console.error('Factory:', err))
      .finally(() => {
        this.pumps.delete(appId)
        if (this.again.delete(appId)) this.schedule(appId)
      })
    this.pumps.set(appId, run)
  }

  /** Why the sandbox isn't ready (until `foreman factory doctor` passes), or null. As of the last time a station was about to start. */
  sandboxHold(): string | null {
    return this.held
  }

  /** The runner an app's work is set to (its own setting, else the factory's default, else docker). */
  runnerOf(appId: string): FactoryRunner {
    return runnerOfSettings((k) => this.db.factorySetting(k), appId)
  }

  /** True when the app has a runner setting of its own (not just the factory's default). */
  hasOwnRunner(appId: string): boolean {
    return isFactoryRunner(this.db.factorySetting(runnerSetting(appId)))
  }

  /** The factory-wide default runner. */
  defaultRunner(): FactoryRunner {
    return runnerOfSettings((k) => this.db.factorySetting(k), undefined)
  }

  /**
   * Sets an app's runner, or the factory's default when `appId` is null (then every app without a setting of its own is changed).
   * Each change is a `runner-set` event on the app. A station already running keeps its runner until it ends.
   */
  async setRunner(appId: string | null, runner: FactoryRunner): Promise<{ changed: string[] }> {
    const out = await this.serial(async () => {
      this.requireOn()
      const at = this.iso()
      const changed: string[] = []
      this.tx(() => {
        const apps = appId === null ? this.liveApps() : [this.mustApp(appId)]
        const before = new Map(apps.map((a) => [a.id, this.runnerOf(a.id)]))
        this.db.putFactorySetting(appId === null ? DEFAULT_RUNNER_SETTING : runnerSetting(appId), runner)
        for (const a of apps) {
          const from = before.get(a.id)
          if (from === runner) continue
          changed.push(a.id)
          this.db.appendFactoryEvent({ appId: a.id, orderId: null, kind: 'runner-set', data: { runner, from, scope: appId === null ? 'default' : 'app' }, at })
          this.pending.add(a.id)
        }
      })
      return { changed }
    })
    // Outside the queue, like unhalt: held work looks at its gate again, now for the new runner.
    this.recheck()
    return out
  }

  /** What holds a work order back at its admission or a station-start, or undefined. */
  holdOfOrder(orderId: string): FactoryHold | undefined {
    return this.holds.get(orderId)
  }

  /** What holds the app line back, or undefined. */
  holdOfApp(appId: string): FactoryHold | undefined {
    return this.holds.get(`app:${appId}`)
  }

  /** True when this order is running but waits at a station-start for a gate (`holdOfOrder` says which). */
  heldOrder(orderId: string): boolean {
    return this.holds.has(orderId)
  }

  /** A gate has changed (the doctor ran, a key was saved, the factory was unhalted): look again at every app that isn't over. */
  recheck(): void {
    this.held = null
    this.holds.clear()
    for (const app of this.db.factoryApps()) {
      const phase = appPhase(app.position, this.db.factoryOrders(app.id))
      if (phase !== 'done' && phase !== 'stopped') this.schedule(app.id)
    }
  }

  /** Resolves when nothing runs for the app and no change is waiting its turn (tests). */
  async idle(appId: string): Promise<void> {
    for (;;) {
      await this.queue
      const run = this.pumps.get(appId)
      if (!run) return
      await run
    }
  }

  private async pump(appId: string): Promise<void> {
    for (;;) {
      if (!this.host.enabled()) {
        // The switch went off mid-line: the next start() (every factory command calls it) puts the app back to work.
        this.started = false
        return
      }
      const plan = await this.serial(() => this.prepare(appId))
      if (plan === 'end') return
      if (plan === 'again') continue
      const result = await this.runStation(plan)
      await this.serial(async () => this.finish(plan, result))
    }
  }

  /** The first gate that holds `station` back, or null. Halted first, then the sandbox, then the model credential. */
  private async gate(station: string, appId: string): Promise<FactoryHold | null> {
    const why = (what: string) => (err: unknown) => `${what} couldn’t be consulted: ${err instanceof Error ? err.message : String(err)}`
    // A hook that throws (even synchronously) holds the line instead of ending its pump; an unreadable switch holds it too.
    const consult = <T>(hook: () => Promise<T> | T): Promise<T> => Promise.resolve().then(hook)
    const host = this.host
    const halted = await consult(() => this.halted()).catch(why('the kill switch'))
    if (halted !== null) return { gate: 'halted', reason: halted }
    if (BOX_STATIONS.includes(station) && host.sandboxReady) {
      const hold = await consult(() => host.sandboxReady?.(appId) ?? null).catch(why('the doctor'))
      this.held = hold
      if (hold !== null) return { gate: 'sandbox', reason: hold }
    }
    if (MODEL_STATIONS.includes(station) && host.modelReady) {
      const hold = await consult(() => host.modelReady?.(appId) ?? null).catch(why('the model credential'))
      if (hold !== null) return { gate: 'model', reason: hold }
    }
    return null
  }

  /** The last reason the line came back to `station`: a fail's reason, or a send-back's or a reopen's note. */
  private feedbackFor(appId: string, orderId: string | undefined, station: string): string | undefined {
    const events = this.db.factoryEvents(appId, { orderId: orderId ?? null })
    // Build hears its own fails and Verify's, not Tests' (noise in its prompt); other stations hear every fail.
    const hears = (from: unknown): boolean => station !== 'build' || from === 'build' || from === 'verify'
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]
      if (e.kind === 'pass' && e.data.station === station) return undefined
      if (e.kind === 'fail' && !hears(e.data.station)) continue
      const text = e.kind === 'fail' ? e.data.reason : e.kind === 'send-back' || e.kind === 'reopen' || e.kind === 'rebase' ? e.data.note : undefined
      if (typeof text === 'string' && text) return text
    }
    return undefined
  }

  /** Decides the next step under the queue: a change with no runner ('again'), a station to run, or the end of the loop. */
  private async prepare(appId: string): Promise<Plan | 'again' | 'end'> {
    const app = this.db.factoryApp(appId)
    if (!app) return 'end'
    const orders = this.db.factoryOrders(appId)
    const order = app.position.status === 'done' ? currentOrder(orders) : undefined
    if (app.position.status === 'done' && !order) return 'end'
    const position = order ? order.position : app.position
    const key = order ? order.id : `app:${appId}`
    const line = lineOf(app, order ? 'order' : 'app')
    if (position.status === 'queued') {
      // A precondition of the service, not a rule of the line: a line is admitted only once nothing holds it back. It stays
      // queued until then.
      const hold = await this.gate(line.stations[0], appId)
      if (hold) {
        this.holds.set(key, hold)
        return 'end'
      }
      this.holds.delete(key)
      this.apply(appId, order?.id, { kind: 'start' })
      return 'again'
    }
    if (position.status !== 'running') return 'end'
    // Before the station: spend. The app's budget covers its orders' use too.
    const over = this.budgetReason(app, order)
    if (over) {
      this.apply(appId, order?.id, { kind: 'limit', reason: over })
      return 'end'
    }
    const station = position.station
    // The same gates at every station, not only the first: the sandbox, the credential or the switch may have changed since.
    const hold = await this.gate(station, appId)
    if (hold) {
      this.holds.set(key, hold)
      return 'end'
    }
    this.holds.delete(key)
    // A station-start with nothing after it: Foreman stopped while it ran. It starts again; no try is counted.
    const last = this.db.factoryEvents(appId, { orderId: order?.id ?? null }).filter((e) => LINE_KINDS.has(e.kind)).at(-1)
    const recovered = last?.kind === 'station-start'
    const feedback = this.feedbackFor(appId, order?.id, station)
    if (recovered) this.apply(appId, order?.id, { kind: 'recovered', station })
    // The runner is read once, here, and held until the station ends: a change meanwhile applies to the next station. The station-start
    // says where it runs, so work done outside the box is on record even if the station is stopped or Foreman ends before it does.
    const runner = BOX_STATIONS.includes(station) ? this.host.runners?.pin(appId) : undefined
    this.apply(appId, order?.id, { kind: 'station-start', station }, runner && runner !== 'docker' ? { data: { runner } } : {})
    const controller = new AbortController()
    this.active.set(appId, controller)
    const target = line.failTo[station] ?? station
    const attempt = ((position.tries as Record<string, number | undefined>)[target] ?? 0) + 1
    return { appId, orderId: order?.id, station, controller, recovered, attempt, ...(feedback ? { feedback } : {}), ...(runner && runner !== 'docker' ? { runner } : {}) }
  }

  private async runStation(plan: Plan): Promise<StationResult> {
    const app = this.db.factoryApp(plan.appId)
    if (!app) return { outcome: 'fail', reason: 'The app is gone.' }
    const order = plan.orderId === undefined ? undefined : this.db.factoryOrders(app.id).find((o) => o.id === plan.orderId)
    const runner = order
      ? this.stations.order[plan.station as Exclude<OrderStation, 'approve'>]
      : this.stations.app[plan.station as AppStation]
    if (!runner) return { outcome: 'fail', reason: `This version of Foreman has no ${plan.station} station.` }
    try {
      return await runner({ app, order, signal: plan.controller.signal, attempt: plan.attempt, recovered: plan.recovered, ...(plan.feedback ? { feedback: plan.feedback } : {}) })
    } catch (err) {
      return { outcome: 'fail', reason: `The station failed: ${err instanceof Error ? err.message : String(err)}` }
    }
  }

  /** The result of a station, under the queue. Dropped when the line was stopped meanwhile. */
  private finish(plan: Plan, result: StationResult): void {
    this.host.runners?.unpin(plan.appId)
    if (this.active.get(plan.appId) === plan.controller) this.active.delete(plan.appId)
    const app = this.db.factoryApp(plan.appId)
    if (!app) return
    const orders = this.db.factoryOrders(plan.appId)
    const order = plan.orderId === undefined ? undefined : orders.find((o) => o.id === plan.orderId)
    const position = order ? order.position : app.position
    if (plan.controller.signal.aborted || position.status !== 'running' || position.station !== plan.station) return
    const station = plan.station
    // D21: the plan's usage limit. A pause, not a failure: no try is counted.
    if (result.outcome === 'usage-limit') return this.pauseForUsageLimit(plan.appId, plan.orderId, result.resetsAt)
    const raw = result.outcome === 'pass' || result.outcome === 'fail' ? result.spentCents : undefined
    const spentCents = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0
    // What a fail or a hold keeps of a blocked line: when it could move again (lesson 8).
    const reopen = (reopenWhen: string) => ({ data: { reopenWhen }, patch: { reopenWhen } })
    // Evidence is checked whatever its type says; a fail or a hold keeps its reason and drops evidence it can't use.
    const checked = evidenceOf(station, result.evidence)
    // A station that ran outside the sealed box says so in its own events, and Verify's evidence says so for the whole order.
    const ran = plan.runner ? { runner: plan.runner } : {}
    const fail = (reason: string, evidence?: Evidence) =>
      this.apply(plan.appId, plan.orderId, { kind: 'fail', station, reason }, { spentCents, ...(evidence || ran ? { data: { ...evidence, ...ran } } : {}), blocked: reopen(DEFAULT_REOPEN_WHEN) })
    if (result.outcome === 'fail') {
      return fail(checked.problems.length ? `${result.reason} (Its evidence was dropped: ${checked.problems.join(' ')})` : result.reason, checked.evidence)
    }
    if (result.outcome === 'hold') {
      const reopenWhen = typeof result.reopenWhen === 'string' && result.reopenWhen.trim() ? result.reopenWhen : DEFAULT_REOPEN_WHEN
      const reason = checked.problems.length ? `${result.reason} (Its evidence was dropped: ${checked.problems.join(' ')})` : result.reason
      const data = { ...(checked.evidence ?? {}), ...ran, reopenWhen }
      this.recordArtifacts(plan.appId, undefined, result.artifacts)
      return this.apply(plan.appId, plan.orderId, { kind: 'hold', station, reason }, { data, patch: { reopenWhen } })
    }
    if (checked.problems.length) return fail(`The ${station} station gave evidence that can’t be used. ${checked.problems.join(' ')}`)
    const shaping = !order && station === 'shape'
    // An adopted app is shaped again for each request, and its orders are appended.
    if (shaping && (orders.length === 0 || app.source)) {
      const specs = result.orders ?? []
      const problems = specs.length === 0 ? ['Shape gave no work orders.'] : specs.flatMap((s, i) => orderSpecProblems(s).map((p) => `Work order ${i + 1}: ${p}`))
      if (problems.length) return fail(`The Shape station gave work orders that can’t be used. ${problems.join(' ')}`)
    }
    // Only Spec writes a spec, and it must be one a person can approve.
    const spec = order && station === 'spec' ? result.spec : undefined
    if (spec) {
      const problems = orderSpecProblems(spec)
      if (problems.length) return fail(`The Spec station gave a spec that can’t be used. ${problems.join(' ')}`)
    }
    // Verify's and Review's commit: kept only as a full commit id, on the order and in the pass event.
    const commit = order && (station === 'verify' || station === 'review') && /^[0-9a-f]{40}$/.test(result.commit ?? '') ? result.commit : undefined
    const evidence = order && station === 'verify' ? this.withRunnerResidual(plan, checked.evidence) : checked.evidence
    // Each key the station may write (STATION_WRITES); a key from another station is dropped.
    const writes = this.writesOf(order ? 'order' : 'app', station, order ? result.order : result.app)
    // A pass into a person station: what the station wrote comes first, then the packet is built from the rows just
    // written, so the hash it is approved by is the hash of what is shown.
    this.tx(() => {
      if (shaping) this.shapeWrites(app, orders, result)
      if (order) {
        const now = this.db.factoryOrders(plan.appId).find((o) => o.id === order.id) as FactoryOrder
        this.db.putFactoryOrder({ ...now, ...writes, ...(spec ? { spec } : {}) })
      } else if (Object.keys(writes).length) {
        const now = this.mustApp(plan.appId)
        this.db.putFactoryApp({ ...now, ...writes }, '', appPhase(now.position, this.db.factoryOrders(plan.appId)))
      }
      this.recordArtifacts(plan.appId, plan.orderId, result.artifacts)
      const packet = this.packetForNext(plan.appId, plan.orderId, station)
      this.apply(plan.appId, plan.orderId, { kind: 'pass', station, ...(packet ? { packet } : {}) }, {
          spentCents,
          ...(result.note || commit || evidence || plan.runner ? { data: { ...evidence, ...ran, ...(result.note ? { note: result.note } : {}), ...(commit ? { commit } : {}) } } : {}),
          // A pass without a commit clears an older one: a stale commit must never stand for the new run's evidence.
          ...(order && (station === 'verify' || station === 'review') ? { patch: station === 'verify' ? { verifiedCommit: commit } : { reviewedCommit: commit } } : {})
        })
    })
  }

  /** Verify's evidence with the runner residual first in `notVerified`: every runner this order's and its app line's stations used (the events say which), not today's setting. */
  private withRunnerResidual(plan: Plan, evidence: Evidence | undefined): Evidence | undefined {
    const used = new Set<FactoryRunner>([...(plan.runner ? [plan.runner] : []), ...runnersIn(this.db.factoryEvents(plan.appId), plan.orderId)])
    const lines = runnerResidual(used)
    if (!lines.length) return evidence
    return { ...evidence, notVerified: [...lines, ...(evidence?.notVerified ?? []).filter((n) => !lines.includes(n))] }
  }

  /** The station's own keys of what it asked to write onto its app or order; any other key is dropped. */
  private writesOf(on: 'app' | 'order', station: string, raw: object | undefined): Record<string, unknown> {
    if (!raw) return {}
    const allowed = STATION_WRITES[on][station] ?? []
    return Object.fromEntries(Object.entries(raw).filter(([k, v]) => allowed.includes(k) && v !== undefined))
  }

  /** Each artifact's text into the blob table, and an `artifact` event with its name, hash and size. */
  private recordArtifacts(appId: string, orderId: string | undefined, artifacts: { name: string; text: string }[] | undefined): void {
    const at = this.iso()
    for (const a of artifacts ?? []) {
      if (!isRecord(a) || typeof a.name !== 'string' || !a.name.trim() || typeof a.text !== 'string') continue
      const sha256 = this.db.putFactoryBlob(a.text)
      this.db.appendFactoryEvent({ appId, orderId: orderId ?? null, kind: 'artifact', data: { name: a.name, sha256, bytes: Buffer.byteLength(a.text, 'utf8') }, at })
    }
  }

  /** The Shape stub's side effects: its orders (only while the app has none), then the target and its pinned profile. */
  private shapeWrites(app: FactoryApp, existing: FactoryOrder[], result: Extract<StationResult, { outcome: 'pass' }>): void {
    const at = this.iso()
    if (existing.length === 0 || app.source) {
      const seqs: number[] = []
      const first = existing.reduce((top, o) => Math.max(top, o.seq), 0)
      for (const given of result.orders ?? []) {
        const seq = first + seqs.length + 1
        // `Depends on: WO-2` counts Shape's own orders; the appended ones have later numbers.
        const spec = given.dependsOn ? { ...given, dependsOn: given.dependsOn.map((n) => first + n) } : given
        seqs.push(seq)
        // A work order gets its own turn limit wherever the app counts turns (D20).
        const turns = app.turnLimit !== undefined || this.mode() === 'subscription' ? { turnLimit: DEFAULT_ORDER_TURNS, turnsUsed: 0 } : {}
        this.db.putFactoryOrder({ id: randomUUID(), appId: app.id, seq, spec, position: initialPosition(lineOf(app, 'order')) as FactoryOrder['position'], spentCents: 0, ...turns, createdAt: at, updatedAt: at })
      }
      this.db.appendFactoryEvent({ appId: app.id, orderId: null, kind: 'orders-created', data: { seqs }, at })
    }
    // An adopted repository has its own profile (its factory.toml), so no starter profile is pinned on it.
    if (app.source) return
    const chosen = app.target === 'auto' ? result.target ?? 'web' : app.target
    const profile = BUILT_IN_PROFILES.find((p) => p.name === chosen) ?? (chosen === 'web' ? WEB_PROFILE : undefined)
    const target = app.target === 'auto' ? (profile ? profile.name : 'web') : app.target
    const pinned = app.profile ?? (profile ? { name: profile.name, version: profile.version, fingerprint: sha256Hex(profileFingerprintText(profile)) } : null)
    const next: FactoryApp = { ...app, target, profile: pinned, updatedAt: at }
    this.db.putFactoryApp(next, '', appPhase(next.position, this.db.factoryOrders(app.id)))
  }

  /** The hash of the packet the next station shows, when that station is a person's; read from the rows as they are now. */
  private packetForNext(appId: string, orderId: string | undefined, station: string): string | undefined {
    const app = this.mustApp(appId)
    const orders = this.db.factoryOrders(appId)
    const line = lineOf(app, orderId === undefined ? 'app' : 'order')
    const next = line.stations[line.stations.indexOf(station) + 1]
    if (next === undefined || line.who[next] !== 'person') return undefined
    if (orderId === undefined) return this.appPacketOf({ ...app, position: { ...app.position, station: next as FactoryApp['position']['station'] } }, orders).hash
    return this.orderPacketOf(app, orders.find((o) => o.id === orderId) as FactoryOrder).hash
  }
}
