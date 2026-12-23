// The software factory (docs/research/software-factory-impl.md §3.4): apps and their work orders move along fixed lines
// of stations. In this version every station is a stub and nothing leaves this computer. The rules of a line live in
// shared/factory.ts (`lineStep`); this file stores the result and runs the stations. Every change to a position goes
// through `apply`, which appends the event and writes the row in one transaction.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  APP_LINE,
  DEFAULT_APP_LIMIT_CENTS,
  MAX_LIMIT_CENTS,
  ORDER_LINE,
  appPhase,
  currentOrder,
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
  type FactoryApp,
  type FactoryEvent,
  type FactoryOrder,
  type LineEvent,
  type OrderPacket,
  type OrderSpec,
  type OrderStation
} from '../shared/factory'
import { BUILT_IN_PROFILES, TARGET_CHOICES, WEB_PROFILE, profileFingerprintText } from '../shared/factoryProfiles'
import type { ForemanDb } from './db'
import type { EgressRun } from './factoryEgress'
import type { LedgerLine } from './factoryProxy/proxy'

export interface StationContext {
  app: FactoryApp
  order?: FactoryOrder
  signal: AbortSignal
}
export type StationResult =
  // `orders` and `target` are for Shape only.
  | { outcome: 'pass'; spentCents?: number; note?: string; orders?: OrderSpec[]; target?: string; commit?: string; evidence?: StationEvidence }
  | { outcome: 'fail'; reason: string; spentCents?: number }
/** What Verify and Review record in their pass event for F5's publish plan: read back by main/factoryPublish.ts. */
export interface StationEvidence {
  // Verify: one per scenario, against the commit.
  results?: { id: string; outcome: 'passed' | 'partly' | 'failed'; commit: string; detail?: string }[]
  howToTry?: string
  notVerified?: string[]
  // Review: what is still open.
  findings?: { severity: string; text: string }[]
}

const isText = (v: unknown): v is string => typeof v === 'string'
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const OUTCOMES: readonly string[] = ['passed', 'partly', 'failed']

/**
 * Only the fields of the station's own evidence, each checked, as fresh values: Verify's results, how to try it and what
 * it did not check; Review's findings. Anything else a runner returns is dropped, so no key can stand in for the event's
 * `station`, `packet` or `commit` (the publish plan selects pass events by `station`).
 */
function evidenceOf(station: string, raw: unknown): StationEvidence | undefined {
  if (!isRecord(raw)) return undefined
  const out: StationEvidence = {}
  if (station === 'verify') {
    if (Array.isArray(raw.results)) {
      out.results = raw.results
        .filter(isRecord)
        .filter((r) => isText(r.id) && isText(r.commit) && isText(r.outcome) && OUTCOMES.includes(r.outcome))
        .map((r) => ({ id: r.id as string, outcome: r.outcome as 'passed' | 'partly' | 'failed', commit: r.commit as string, ...(isText(r.detail) ? { detail: r.detail } : {}) }))
    }
    if (isText(raw.howToTry)) out.howToTry = raw.howToTry
    if (Array.isArray(raw.notVerified)) out.notVerified = raw.notVerified.filter(isText)
  } else if (station === 'review') {
    if (Array.isArray(raw.findings)) {
      out.findings = raw.findings.filter(isRecord).filter((f) => isText(f.severity) && isText(f.text)).map((f) => ({ severity: f.severity as string, text: f.text as string }))
    }
  }
  return Object.keys(out).length ? out : undefined
}
export type StationRunner = (ctx: StationContext) => Promise<StationResult>
export interface StationRunners {
  app: Record<'shape' | 'setup', StationRunner>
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
  sandboxReady?: () => Promise<string | null>
  // Settles the egress proxies a crashed or closed Foreman left behind, and removes the doctor's leftovers. Awaited by
  // start() before recovery; an error is logged.
  sweep?: () => Promise<void>
  // True in the dev demo (npm run dev demo): the line stays where the seed left it, and no station runs.
  frozen?: () => boolean
}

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
}

const hex = /^[0-9a-f]{12,64}$/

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
  // Why the next work order is held back (the doctor hasn't passed), as the last look found it.
  private held: string | null = null
  // The orders that are running but held at a station-start for the same reason.
  private readonly heldOrders = new Set<string>()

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
    await this.serial(async () => this.recover())
  }

  private recover(): void {
    for (const app of this.db.factoryApps()) {
      const phase = appPhase(app.position, this.db.factoryOrders(app.id))
      if (phase !== 'done' && phase !== 'stopped') this.schedule(app.id)
    }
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

  private appPacketOf(app: FactoryApp, orders: FactoryOrder[]): { packet: AppPacket; text: string; hash: string } {
    const packet: AppPacket = {
      kind: 'app',
      plan: { sha256: app.plan.sha256 },
      target: app.target,
      profile: app.profile ? { name: app.profile.name, version: app.profile.version } : null,
      line: app.line,
      limitCents: app.limitCents,
      orders: orders.map((o) => ({ seq: o.seq, title: o.spec.title, scenarios: o.spec.scenarios }))
    }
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
      line: app.line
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
    options: { spentCents?: number; data?: Record<string, unknown>; patch?: Partial<FactoryOrder> } = {}
  ): void {
    const app = this.mustApp(appId)
    const orders = this.db.factoryOrders(appId)
    const order = orderId === undefined ? undefined : orders.find((o) => o.id === orderId)
    if (orderId !== undefined && !order) throw new FactoryError('not-found', 'No such work order.')
    const stepped = order
      ? lineStep(ORDER_LINE, order.position, event as LineEvent<OrderStation>)
      : lineStep(APP_LINE, app.position, event as LineEvent<AppStation>)
    if (!stepped.ok) throw new FactoryError('refused', stepped.refusal.message)
    const at = this.iso()
    const spent = options.spentCents ?? 0
    const { kind, ...rest } = event
    this.tx(() => {
      this.db.appendFactoryEvent({ appId, orderId: orderId ?? null, kind, data: { ...rest, ...(spent ? { spentCents: spent } : {}), ...options.data }, at })
      let nextApp: FactoryApp = { ...app, spentCents: app.spentCents + spent, updatedAt: at }
      let nextOrders = orders
      if (order) {
        const nextOrder: FactoryOrder = { ...order, ...options.patch, position: stepped.position as FactoryOrder['position'], spentCents: order.spentCents + spent, updatedAt: at }
        this.db.putFactoryOrder(nextOrder)
        nextOrders = orders.map((o) => (o.id === order.id ? nextOrder : o))
      } else {
        nextApp = { ...nextApp, position: stepped.position as FactoryApp['position'] }
      }
      this.db.putFactoryApp(nextApp, '', appPhase(nextApp.position, nextOrders))
      this.pending.add(appId)
    })
  }

  // ---- create ----

  async create(input: { folder: string; plan: string; target?: string; limitCents?: number; line?: string }): Promise<FactoryApp> {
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
      if (input.line !== undefined && input.line !== 'default') throw invalid(`There is no line “${input.line}”; the only line is “default”.`)
      const target = input.target ?? 'web'
      if (!(TARGET_CHOICES as readonly string[]).includes(target)) throw invalid(`The target must be one of ${TARGET_CHOICES.join(', ')}.`)
      const limitCents = input.limitCents ?? DEFAULT_APP_LIMIT_CENTS
      if (!Number.isInteger(limitCents) || limitCents < 1 || limitCents > MAX_LIMIT_CENTS) {
        throw invalid(`The limit must be between ${usdText(1)} and ${usdText(MAX_LIMIT_CENTS)}.`)
      }
      // (c) the plan, opened read-only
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
      const planText = bytes.toString('utf8')
      // (d) the folder
      let exists = true
      let folderStat
      try {
        folderStat = await stat(folder)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw invalid(`Can’t read ${folder}: ${(err as Error).message}`)
        exists = false
      }
      if (!exists) {
        const parent = path.dirname(folder)
        const parentStat = await stat(parent).catch(() => undefined)
        if (!parentStat?.isDirectory()) throw invalid(`The folder’s parent ${parent} doesn’t exist.`)
      } else {
        if (!folderStat?.isDirectory()) throw invalid(`${folder} exists and is not a folder.`)
        const holdsPlan = caseKey(path.dirname(planPath)) === caseKey(folder)
        const junk = JUNK_FILES.map(caseKey)
        const extra = (await readdir(folder))
          .filter((name) => !junk.includes(caseKey(name)) && !(holdsPlan && caseKey(name) === caseKey(path.basename(planPath))))
          .sort()
        if (extra.length) {
          const shown = extra.slice(0, 3).join(', ')
          const more = extra.length > 3 ? ` (and ${extra.length - 3} more)` : ''
          throw refused(`${folder} isn’t empty: it holds ${shown}${more}. The factory starts from an empty folder, or one that holds only the plan. Nothing was written.`)
        }
      }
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
        position: initialPosition(APP_LINE),
        createdAt: at,
        updatedAt: at
      }
      this.tx(() => {
        this.db.putFactoryApp(app, key, appPhase(app.position, []), planText)
        this.db.appendFactoryEvent({ appId: app.id, orderId: null, kind: 'app-created', data: { folder, plan: app.plan, target, limitCents }, at })
        this.pending.add(app.id)
        this.apply(app.id, undefined, { kind: 'start' })
      })
      this.schedule(app.id)
      return this.mustApp(app.id)
    })
  }

  // ---- approve and stop ----

  async approve(target: { appId: string; orderId?: string }, packetPrefix: string): Promise<void> {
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
      const now = order ? this.orderPacketOf(app, order) : this.appPacketOf(app, this.db.factoryOrders(app.id))
      const changed = () => new FactoryError('refused', `What you approved has changed: the packet is now ${now.hash.slice(0, 12)}. Run \`foreman factory show ${ref} --packet\` again.`)
      if (!position.packetHash || now.hash !== position.packetHash) throw changed()
      if (!now.hash.startsWith(packetPrefix)) throw changed()
      this.apply(app.id, order?.id, { kind: 'approve', station: 'approve', packet: position.packetHash }, { data: { via: 'cli' }, ...(order ? { patch: { approvedPacket: position.packetHash } } : {}) })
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
        this.heldOrders.delete(order.id)
        return
      }
      const phase = appPhase(app.position, orders)
      if (phase === 'done' || phase === 'stopped') throw new FactoryError('refused', `${app.name} has ended: it is ${phase}.`)
      this.active.get(app.id)?.abort()
      this.tx(() => {
        if (!LINE_ENDED.includes(app.position.status)) this.apply(app.id, undefined, { kind: 'stop' })
        for (const o of orders) if (!LINE_ENDED.includes(o.position.status)) this.apply(app.id, o.id, { kind: 'stop' })
      })
      for (const o of orders) this.heldOrders.delete(o.id)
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

  /**
   * Records what a proxy's ledger says (commits, a limit, the proxy's end), under the queue. A commit is recorded once
   * per (run, n) whenever it arrives, and whatever state the line is in: a stopped or crashed station still pays. When the
   * limit is reached, the running or waiting line is paused and its station aborted. It moves nothing through `lineStep`
   * except that pause.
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
    const at = this.iso()
    this.tx(() => {
      let app = first
      let order = run.orderId === null ? undefined : this.db.factoryOrders(first.id).find((o) => o.id === run.orderId)
      for (const line of lines) {
        if (line.t === 'limit') limit = true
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
            data: { run: line.run, n: line.n, model: line.model, micros, usage: line.usage, complete: line.complete },
            at
          })
          const before = app.meteredMicros ?? 0
          app = { ...app, meteredMicros: before + micros, spentCents: app.spentCents + cents(before + micros) - cents(before), updatedAt: at }
          if (order) {
            const o = order.meteredMicros ?? 0
            order = { ...order, meteredMicros: o + micros, spentCents: order.spentCents + cents(o + micros) - cents(o), updatedAt: at }
          }
        }
      }
      const orders = this.db.factoryOrders(app.id).map((o) => (order && o.id === order.id ? order : o))
      this.db.putFactoryApp(app, '', appPhase(app.position, orders))
      if (order) this.db.putFactoryOrder(order)
      this.pending.add(app.id)
    })
    // The limit: the proxy said so, or the rows now say so. Only a line that is going is paused.
    const app = this.mustApp(run.appId)
    const target = run.orderId === null ? undefined : this.db.factoryOrders(app.id).find((o) => o.id === run.orderId)
    const position = target ? target.position : app.position
    if ((limit || limitReached(app)) && (position.status === 'running' || position.status === 'waiting')) {
      this.active.get(app.id)?.abort()
      const reason = limitReached(app)
        ? `The spending limit of ${usdText(app.limitCents)} was reached (${usdText(app.spentCents)} spent).`
        : `The run used up the budget its proxy was given (${usdText(app.spentCents)} of ${usdText(app.limitCents)} spent).`
      this.apply(app.id, target?.id, { kind: 'limit', reason })
    }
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

  /** Why work orders are held back until `foreman factory doctor` passes, or null. As of the last time a work order was about to start. */
  sandboxHold(): string | null {
    return this.held
  }

  /** True when this order is running but waits at a station-start for the doctor (`sandboxHold()` says why). */
  heldOrder(orderId: string): boolean {
    return this.heldOrders.has(orderId)
  }

  /** The doctor has run: look again at every app that isn't over, so a held work order starts (or says why it still can't). */
  recheck(): void {
    this.held = null
    this.heldOrders.clear()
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

  /** Decides the next step under the queue: a change with no runner ('again'), a station to run, or the end of the loop. */
  private async prepare(appId: string): Promise<Plan | 'again' | 'end'> {
    const app = this.db.factoryApp(appId)
    if (!app) return 'end'
    const orders = this.db.factoryOrders(appId)
    const order = app.position.status === 'done' ? currentOrder(orders) : undefined
    if (app.position.status === 'done' && !order) return 'end'
    const position = order ? order.position : app.position
    if (position.status === 'queued') {
      // A precondition of the service, not a rule of the line: a work order only starts once the sandbox is proven sealed.
      // The order stays queued; the app line (stubs, no container) is unaffected.
      if (order && this.host.sandboxReady) {
        const hold = await this.host.sandboxReady().catch((err: unknown) => `the doctor couldn’t be consulted: ${err instanceof Error ? err.message : String(err)}`)
        this.held = hold
        if (hold !== null) return 'end'
      }
      this.apply(appId, order?.id, { kind: 'start' })
      return 'again'
    }
    if (position.status !== 'running') return 'end'
    // Before the station: spend. The app's limit covers its orders' spend too.
    if (limitReached(app)) {
      this.apply(appId, order?.id, { kind: 'limit', reason: `The spending limit of ${usdText(app.limitCents)} was reached (${usdText(app.spentCents)} spent).` })
      return 'end'
    }
    const station = position.station
    // The same gate at every station of an order, not only the first: the sandbox may have changed since it started.
    if (order && this.host.sandboxReady) {
      const hold = await this.host.sandboxReady().catch((err: unknown) => `the doctor couldn’t be consulted: ${err instanceof Error ? err.message : String(err)}`)
      this.held = hold
      if (hold !== null) {
        this.heldOrders.add(order.id)
        return 'end'
      }
      this.heldOrders.delete(order.id)
    }
    // A station-start with nothing after it: Foreman stopped while it ran. It starts again; no try is counted.
    const last = this.db.factoryEvents(appId, { orderId: order?.id ?? null }).filter((e) => LINE_KINDS.has(e.kind)).at(-1)
    if (last?.kind === 'station-start') this.apply(appId, order?.id, { kind: 'recovered', station })
    this.apply(appId, order?.id, { kind: 'station-start', station })
    const controller = new AbortController()
    this.active.set(appId, controller)
    return { appId, orderId: order?.id, station, controller }
  }

  private async runStation(plan: Plan): Promise<StationResult> {
    const app = this.db.factoryApp(plan.appId)
    if (!app) return { outcome: 'fail', reason: 'The app is gone.' }
    const order = plan.orderId === undefined ? undefined : this.db.factoryOrders(app.id).find((o) => o.id === plan.orderId)
    const runner = order
      ? this.stations.order[plan.station as Exclude<OrderStation, 'approve'>]
      : this.stations.app[plan.station as 'shape' | 'setup']
    try {
      return await runner({ app, order, signal: plan.controller.signal })
    } catch (err) {
      return { outcome: 'fail', reason: `The station failed: ${err instanceof Error ? err.message : String(err)}` }
    }
  }

  /** The result of a station, under the queue. Dropped when the line was stopped meanwhile. */
  private finish(plan: Plan, result: StationResult): void {
    if (this.active.get(plan.appId) === plan.controller) this.active.delete(plan.appId)
    const app = this.db.factoryApp(plan.appId)
    if (!app) return
    const orders = this.db.factoryOrders(plan.appId)
    const order = plan.orderId === undefined ? undefined : orders.find((o) => o.id === plan.orderId)
    const position = order ? order.position : app.position
    if (plan.controller.signal.aborted || position.status !== 'running' || position.station !== plan.station) return
    const raw = result.spentCents
    const spentCents = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0
    const station = plan.station
    const fail = (reason: string) => this.apply(plan.appId, plan.orderId, { kind: 'fail', station, reason }, { spentCents })
    if (result.outcome === 'fail') return fail(result.reason)
    const shaping = !order && station === 'shape'
    if (shaping && orders.length === 0) {
      const specs = result.orders ?? []
      const problems = specs.length === 0 ? ['Shape gave no work orders.'] : specs.flatMap((s, i) => orderSpecProblems(s).map((p) => `Work order ${i + 1}: ${p}`))
      if (problems.length) return fail(`The Shape station gave work orders that can’t be used. ${problems.join(' ')}`)
    }
    // Verify's and Review's commit: kept only as a full commit id, on the order and in the pass event.
    const commit = order && (station === 'verify' || station === 'review') && /^[0-9a-f]{40}$/.test(result.commit ?? '') ? result.commit : undefined
    const evidence = order ? evidenceOf(station, result.evidence) : undefined
    // A pass into a person station: what the station wrote comes first, then the packet is built from the rows just
    // written, so the hash it is approved by is the hash of what is shown.
    this.tx(() => {
      if (shaping) this.shapeWrites(app, orders, result)
      const packet = this.packetForNext(plan.appId, plan.orderId, station)
      this.apply(plan.appId, plan.orderId, { kind: 'pass', station, ...(packet ? { packet } : {}) }, {
          spentCents,
          ...(result.note || commit || evidence ? { data: { ...evidence, ...(result.note ? { note: result.note } : {}), ...(commit ? { commit } : {}) } } : {}),
          // A pass without a commit clears an older one: a stale commit must never stand for the new run's evidence.
          ...(order && (station === 'verify' || station === 'review') ? { patch: station === 'verify' ? { verifiedCommit: commit } : { reviewedCommit: commit } } : {})
        })
    })
  }

  /** The Shape stub's side effects: its orders (only while the app has none), then the target and its pinned profile. */
  private shapeWrites(app: FactoryApp, existing: FactoryOrder[], result: Extract<StationResult, { outcome: 'pass' }>): void {
    const at = this.iso()
    if (existing.length === 0) {
      const seqs: number[] = []
      for (const spec of result.orders ?? []) {
        const seq = seqs.length + 1
        seqs.push(seq)
        this.db.putFactoryOrder({ id: randomUUID(), appId: app.id, seq, spec, position: initialPosition(ORDER_LINE), spentCents: 0, createdAt: at, updatedAt: at })
      }
      this.db.appendFactoryEvent({ appId: app.id, orderId: null, kind: 'orders-created', data: { seqs }, at })
    }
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
    const line = orderId === undefined ? APP_LINE : ORDER_LINE
    const stations = line.stations as readonly string[]
    const next = stations[stations.indexOf(station) + 1]
    if (next === undefined || (line.who as Record<string, string>)[next] !== 'person') return undefined
    if (orderId === undefined) return this.appPacketOf(app, orders).hash
    return this.orderPacketOf(app, orders.find((o) => o.id === orderId) as FactoryOrder).hash
  }
}
