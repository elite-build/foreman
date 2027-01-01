// `foreman factory …` (docs/research/software-factory-impl.md §3.6): the software factory from the command line, behind
// Settings → Advanced → Experimental → Flows. An app is named by its id (or the start of it), its name or its folder; a
// work order as <app>/<n>. Approving needs the exact packet `show --packet` printed, so it is admin: never from an agent turn.
import path from 'node:path'
import { lineOf, APP_LINE, DEFAULT_APP_TURNS, DEFAULT_ORDER_TURNS, MAX_LIMIT_CENTS, ORDER_LINE, appPhase, currentOrder, needsYou, usdText, type AppStation, type LinePosition } from '../../shared/factory'
import type { FactoryApp, FactoryEvent, FactoryOrder } from '../../shared/factory'
import type {
  FactoryAppRow,
  FactoryApproveResult,
  FactoryDoctorResult,
  FactoryEventRow,
  FactoryKeyResult,
  FactoryNewResult,
  FactoryOrderRow,
  FactoryPublishResult,
  FactoryShowResult,
  FactoryStatusResult,
  FactoryStopResult,
  FactoryWaitOutcome,
  FactoryWaitResult
} from '../../shared/cli/factory'
import { PUBLISH_NEEDS_PLAN } from '../../shared/cli/factory'
import type { DoctorItem } from '../../cli/protocol'
import { FACTORY_RUNNERS, type FactoryRunner } from '../../shared/factoryRunner'
import { FactoryError, holdAsk, type FactoryHold, type FactoryService } from '../factory'
import { factoryKeyProblem } from '../factoryEgress'
import { HardenedGit, publishDryRun } from '../factoryPublish'
import { adoptedPublishInputs } from '../factoryRepoPublish'
import { createAppGit } from '../factoryStations/appGit'
import { githubEnvAsync } from '../github'
import { checkedRunner } from './factoryRunnerCheck'
import type { CliHost } from './host'
import { CliCodedError } from './host'
import { columns, flagParam, invalid, numberParam, paramsObject, textParam, type MethodDef } from './kit'
import type { CliContext } from './methods'
import { findByRef, notFound, refused, utcText } from './refs'

export const FACTORY_OFF = 'The factory is off; turn it on in Settings → Advanced → Experimental → Flows.'

// How often a wait looks again when no change woke it.
const POLL_MS = 500

/** Refused from a capped turn: a factory app is the user's to start, as a flow run is. */
export const CAPPED_FACTORY_REFUSAL =
  'A factory app can’t be started from this turn: it was started through an outside agent’s access, and starting an app is the user’s to approve. Ask the user to start it.'

/** Every factory method refuses while the switch is off, and where this Foreman has no factory. */
export async function factoryOn(host: CliHost): Promise<FactoryService> {
  if (!host.state().settings.flows) throw refused(FACTORY_OFF, '`foreman settings set experimental.flows on` does the same.')
  if (!host.factory) throw new CliCodedError('not-supported', 'This Foreman has no software factory.')
  await host.factory.start()
  return host.factory
}

/** The service's refusals, said as the command's codes. */
export async function wrap<T>(fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof FactoryError) throw new CliCodedError(err.code, err.message, err.hint)
    throw err
  }
}

const short = (id: string) => id.slice(0, 8)
const dollars = (cents: number) => cents / 100
const centsOf = (usd: number) => Math.round(usd * 100)

const appSpec = {
  id: (a: FactoryApp) => a.id,
  names: (a: FactoryApp) => [a.name, a.folder],
  describe: (a: FactoryApp) => `${a.name} (${a.folder}, id ${short(a.id)})`
}

export function findApp(apps: FactoryApp[], query: string): FactoryApp {
  return findByRef(apps, query, 'factory app', appSpec)
}

/** What a person types for the app: its name, unless another app has it too (then the start of its id). */
export function appRefOf(app: FactoryApp, apps: FactoryApp[]): string {
  const same = apps.filter((a) => a.name.toLowerCase() === app.name.toLowerCase()).length > 1
  return same ? short(app.id) : app.name
}

interface Target {
  app: FactoryApp
  order?: FactoryOrder
}

/** An app, or `<app>/<n>`: the whole word is tried as an app first, so a folder path ending in /2 still names its app. */
export function findTarget(factory: FactoryService, word: string): Target {
  const apps = factory.apps()
  try {
    return { app: findApp(apps, word) }
  } catch (err) {
    const split = /^(.+)\/(\d+)$/.exec(word.trim())
    if (!(err instanceof CliCodedError) || err.code !== 'not-found' || !split) throw err
    const app = findApp(apps, split[1])
    const seq = Number(split[2])
    const order = factory.orders(app.id).find((o) => o.seq === seq)
    if (!order) throw notFound(`No work order ${seq} in ${app.name}.`, `\`foreman factory status ${appRefOf(app, apps)}\` lists its work orders.`)
    return { app, order }
  }
}

// An app line that is done, for asking what an order alone needs from a person.
const APP_DONE: LinePosition<AppStation> = { station: 'setup', status: 'done', tries: {} }

/** What holds a line back: the factory's, as `holdOfOrder` and `holdOfApp` give them. */
export type FactoryHolds = Pick<FactoryService, 'holdOfApp' | 'holdOfOrder'> & Partial<Pick<FactoryService, 'runnerOf'>>

/** A work order's row. `hold` is what keeps it queued, or stopped at a station-start (a gate: the doctor, the key, a halt). */
export function orderRow(order: FactoryOrder, appRef: string, hold?: FactoryHold): FactoryOrderRow {
  const { position } = order
  const needs = hold && (position.status === 'queued' || position.status === 'running') ? holdAsk(hold) : needsYou(appRef, APP_DONE, order)
  return {
    id: order.id,
    seq: order.seq,
    ref: `${appRef}/${order.seq}`,
    title: order.spec.title,
    station: position.station,
    status: position.status,
    tries: position.tries,
    spentUsd: dollars(order.spentCents),
    ...(order.turnLimit !== undefined ? { turnLimit: order.turnLimit, turnsUsed: order.turnsUsed ?? 0 } : {}),
    scenarios: { new: order.spec.scenarios.filter((s) => s.kind === 'new').length, keep: order.spec.scenarios.filter((s) => s.kind === 'keep').length },
    ...(position.packetHash ? { packetHash: position.packetHash } : {}),
    ...(position.reason ? { reason: position.reason } : {}),
    ...(needs ? { needsYou: needs } : {})
  }
}

/** An app's row. A held app line (a gate at Shape or Setup) or a held current work order says what to do about it. */
export function appRow(app: FactoryApp, orders: FactoryOrder[], appRef: string, holds: FactoryHolds): FactoryAppRow {
  const current = currentOrder(orders)
  // While the app line is going it is the app's hold; once it is done, the current work order's.
  const going = (status: string): boolean => status === 'queued' || status === 'running'
  const hold =
    app.position.status !== 'done' ? (going(app.position.status) ? holds.holdOfApp(app.id) : undefined) : current && going(current.position.status) ? holds.holdOfOrder(current.id) : undefined
  const needs = hold ? holdAsk(hold) : needsYou(appRef, app.position, current, app.pausedFor)
  const runner = holds.runnerOf?.(app.id)
  return {
    id: app.id,
    ...(runner === 'wsl' || runner === 'host' ? { runner } : {}),
    name: app.name,
    folder: app.folder,
    phase: appPhase(app.position, orders),
    station: app.position.station,
    status: app.position.status,
    target: app.target,
    profile: app.profile ? { name: app.profile.name, version: app.profile.version } : null,
    limitUsd: dollars(app.limitCents),
    spentUsd: dollars(app.spentCents),
    ...(app.turnLimit !== undefined ? { turnLimit: app.turnLimit, turnsUsed: app.turnsUsed ?? 0 } : {}),
    plan: { path: app.plan.path, sha256: app.plan.sha256 },
    orders: { total: orders.length, done: orders.filter((o) => o.position.status === 'done').length },
    ...(current ? { current: `${appRef}/${current.seq}` } : {}),
    ...(needs ? { needsYou: needs } : {}),
    createdAt: app.createdAt,
    updatedAt: app.updatedAt
  }
}

/** One app's rows as they are now. */
function rowsOf(factory: FactoryService, appId: string): { orders: FactoryOrder[]; row: FactoryAppRow; orderRows: FactoryOrderRow[] } {
  const apps = factory.apps()
  const app = apps.find((a) => a.id === appId)
  if (!app) throw notFound('That factory app is gone.')
  const orders = factory.orders(appId)
  const ref = appRefOf(app, apps)
  return { orders, row: appRow(app, orders, ref, factory), orderRows: orders.map((o) => orderRow(o, ref, factory.holdOfOrder(o.id))) }
}

const triesText = (tries: FactoryOrderRow['tries']): string => String(Object.values(tries).reduce<number>((sum, n) => sum + (n ?? 0), 0))

function appHeader(row: FactoryAppRow): string {
  const turns = row.turnLimit !== undefined ? ` · ${row.turnsUsed ?? 0} of ${row.turnLimit} model calls` : ''
  return `${row.name} (${short(row.id)}) · ${row.phase} · ${usdText(centsOf(row.spentUsd))} of ${usdText(centsOf(row.limitUsd))}${turns} · plan sha256 ${row.plan.sha256.slice(0, 12)}`
}

function ordersTable(rows: FactoryOrderRow[]): string[] {
  return columns([['ORDER', 'TITLE', 'STATION', 'STATUS', 'TRIES', 'SPENT'], ...rows.map((o) => [o.ref, o.title, o.station, o.status, triesText(o.tries), usdText(centsOf(o.spentUsd))])])
}

function scenarioLines(order: FactoryOrder): string[] {
  return order.spec.scenarios.map((s) => `  ${s.id} [${s.kind}] ${s.text}`)
}

// ---- methods ----

const newApp: MethodDef = {
  tier: 'act',
  async handle(host, params, ctx: CliContext): Promise<FactoryNewResult> {
    const factory = await factoryOn(host)
    if (ctx.cap) throw refused(CAPPED_FACTORY_REFUSAL)
    const p = paramsObject(params)
    const folder = textParam(p, 'folder')
    const plan = textParam(p, 'plan')
    const target = textParam(p, 'target', { optional: true })
    const line = textParam(p, 'line', { optional: true })
    const limitUsd = numberParam(p, 'limitUsd')
    const turns = numberParam(p, 'turns')
    // The runner for this app is the window's alone to set here: `factory new` is open to agents, and setting a runner is not.
    let runner: FactoryRunner | undefined
    const given = ctx.window ? textParam(p, 'runner', { optional: true }) : undefined
    const accept = ctx.window ? flagParam(p, 'acceptNoSandbox') : false
    if (given !== undefined) {
      if (!host.factoryRunners) throw new CliCodedError('not-supported', 'This Foreman has no runners to choose between.')
      runner = await checkedRunner(host.factoryRunners, given, accept)
    }
    const app = await wrap(() =>
      factory.create({
        folder,
        plan,
        ...(target !== undefined ? { target } : {}),
        ...(limitUsd !== undefined ? { limitCents: centsOf(limitUsd) } : {}),
        ...(turns !== undefined ? { turnLimit: turns } : {}),
        ...(line !== undefined ? { line } : {}),
        ...(runner ? { runner, acceptNoSandbox: accept } : {})
      })
    )
    const { row } = rowsOf(factory, app.id)
    return {
      id: app.id,
      app: row,
      text: `Started ${row.name} (${short(app.id)}) in ${app.folder} from ${path.basename(app.plan.path)} (sha256 ${app.plan.sha256.slice(0, 12)}). Follow it with: foreman factory wait ${short(app.id)}`
    }
  }
}

const status: MethodDef = {
  tier: 'read',
  async handle(host, params): Promise<FactoryStatusResult> {
    const factory = await factoryOn(host)
    const word = textParam(paramsObject(params), 'app', { optional: true })
    if (word === undefined || !word.trim()) {
      const apps = factory.apps()
      const rows = apps.map((a) => appRow(a, factory.orders(a.id), appRefOf(a, apps), factory))
      if (!rows.length) return { apps: [], text: 'No factory apps yet. `foreman factory new <folder> --plan <file>` starts one.' }
      const lines = columns([
        ['APP', 'NAME', 'PHASE', 'AT', 'SPENT', 'NEEDS YOU'],
        ...rows.map((r) => [short(r.id), r.name, r.phase, utcText(r.updatedAt), usdText(centsOf(r.spentUsd)), r.needsYou ?? ''])
      ])
      return { apps: rows, text: lines.join('\n') }
    }
    const { app } = findTarget(factory, word)
    const { row, orderRows } = rowsOf(factory, app.id)
    const lines = [appHeader(row), '', ...ordersTable(orderRows)]
    if (row.needsYou) lines.push('', `Needs you: ${row.needsYou}`)
    return { app: row, orders: orderRows, text: lines.join('\n') }
  }
}

const show: MethodDef = {
  tier: 'read',
  async handle(host, params): Promise<FactoryShowResult> {
    const factory = await factoryOn(host)
    const p = paramsObject(params)
    const wantPacket = flagParam(p, 'packet')
    const wantRecord = flagParam(p, 'record')
    if (wantPacket && wantRecord) throw invalid('Give --packet or --record, not both.')
    const { app, order } = findTarget(factory, textParam(p, 'target'))
    const rows = rowsOf(factory, app.id)
    const orderOut = order ? rows.orderRows.find((o) => o.id === order.id) : undefined
    const base = { kind: order ? ('order' as const) : ('app' as const), app: rows.row, ...(orderOut ? { order: orderOut } : {}) }
    if (wantPacket) {
      const { packet, text, hash } = order ? factory.orderPacket(order.id) : factory.appPacket(app.id)
      return { ...base, packet: { hash, text, value: packet }, text: `${text}\nPacket: ${hash}` }
    }
    if (wantRecord) {
      const events = factory.events(app.id, order ? order.id : undefined)
      const names = new Map(rows.orders.map((o) => [o.id, `${rows.row.name}/${o.seq}`]))
      const eventRows: FactoryEventRow[] = events.map((e: FactoryEvent) => ({ seq: e.seq, order: e.orderId ? (names.get(e.orderId) ?? e.orderId) : null, kind: e.kind, data: e.data, at: e.at }))
      const lines = eventRows.map((e) => {
        const data = Object.entries(e.data).map(([k, v]) => `  ${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`)
        return `#${e.seq}  ${e.at}  ${e.order ?? '-'}  ${e.kind}${data.join('')}`
      })
      return { ...base, events: eventRows, text: lines.join('\n') || 'No events yet.' }
    }
    if (order && orderOut) {
      const lines = [`${orderOut.ref} · ${orderOut.title} · ${orderOut.station} ${orderOut.status}`, ...scenarioLines(order)]
      if (orderOut.needsYou) lines.push('', `Needs you: ${orderOut.needsYou}`)
      return { ...base, text: lines.join('\n') }
    }
    const lines = [appHeader(rows.row)]
    for (const o of rows.orders) lines.push('', `${rows.row.name}/${o.seq} · ${o.spec.title}`, ...scenarioLines(o))
    if (rows.row.needsYou) lines.push('', `Needs you: ${rows.row.needsYou}`)
    return { ...base, text: lines.join('\n') }
  }
}

function waitOutcome(row: FactoryAppRow, until: 'needs-you' | 'done'): FactoryWaitOutcome | undefined {
  if (row.phase === 'done') return 'done'
  if (row.phase === 'stopped') return 'stopped'
  if (until === 'needs-you' && row.needsYou !== undefined) return 'needs-you'
  return undefined
}

const wait: MethodDef = {
  tier: 'read',
  async handle(host, params, ctx: CliContext): Promise<FactoryWaitResult> {
    const factory = await factoryOn(host)
    const p = paramsObject(params)
    const until = textParam(p, 'until', { optional: true }) ?? 'needs-you'
    if (until !== 'needs-you' && until !== 'done') throw invalid('until must be needs-you or done.')
    const timeoutSec = numberParam(p, 'timeoutSec')
    if (timeoutSec !== undefined && !(timeoutSec > 0)) throw invalid('timeoutSec must be above zero.')
    const { app } = findTarget(factory, textParam(p, 'app'))
    const outcome = await new Promise<FactoryWaitOutcome>((resolve) => {
      let finished = false
      const cleanups: (() => void)[] = []
      const finish = (o: FactoryWaitOutcome) => {
        if (finished) return
        finished = true
        for (const c of cleanups) c()
        resolve(o)
      }
      const check = () => {
        if (finished) return
        try {
          const found = waitOutcome(rowsOf(factory, app.id).row, until)
          if (found) finish(found)
        } catch {
          finish('timeout')
        }
      }
      cleanups.push(factory.onChange((id) => id === app.id && check()))
      const timer = setInterval(check, POLL_MS)
      cleanups.push(() => clearInterval(timer))
      if (timeoutSec !== undefined) {
        const t = setTimeout(() => finish('timeout'), timeoutSec * 1000)
        cleanups.push(() => clearTimeout(t))
      }
      const signal = ctx.signal
      if (signal) {
        if (signal.aborted) return finish('timeout')
        const onAbort = () => finish('timeout')
        signal.addEventListener('abort', onAbort)
        cleanups.push(() => signal.removeEventListener('abort', onAbort))
      }
      check()
    })
    const { row } = rowsOf(factory, app.id)
    const text =
      outcome === 'needs-you'
        ? (row.needsYou ?? `${row.name} needs you.`)
        : outcome === 'done'
          ? `${row.name} is done.`
          : outcome === 'stopped'
            ? `${row.name} was stopped.`
            : `Stopped waiting: ${row.name} is ${row.phase}.`
    return { app: row, outcome, text }
  }
}

const approve: MethodDef = {
  tier: 'admin',
  async handle(host, params, ctx): Promise<FactoryApproveResult> {
    const factory = await factoryOn(host)
    const p = paramsObject(params)
    const { app, order } = findTarget(factory, textParam(p, 'target'))
    const prefix = textParam(p, 'packet')
    await wrap(() => factory.approve({ appId: app.id, ...(order ? { orderId: order.id } : {}) }, prefix, ctx.window ? 'window' : 'cli'))
    const rows = rowsOf(factory, app.id)
    const stations = lineOf(app, order ? 'order' : 'app').stations
    // An adopted app's line ends at its approval: what goes on from there is its work orders.
    const next = stations[stations.indexOf('approve') + 1] ?? 'its work orders'
    const ref = order ? `${rows.row.name}/${order.seq}` : rows.row.name
    const orderOut = order ? rows.orderRows.find((o) => o.id === order.id) : undefined
    return { app: rows.row, ...(orderOut ? { order: orderOut } : {}), text: `Approved ${ref}: it goes on to ${next}.` }
  }
}

const stop: MethodDef = {
  tier: 'act',
  async handle(host, params): Promise<FactoryStopResult> {
    const factory = await factoryOn(host)
    const { app, order } = findTarget(factory, textParam(paramsObject(params), 'target'))
    await wrap(() => factory.stop({ appId: app.id, ...(order ? { orderId: order.id } : {}) }))
    const rows = rowsOf(factory, app.id)
    const ref = order ? `${rows.row.name}/${order.seq}` : rows.row.name
    const orderOut = order ? rows.orderRows.find((o) => o.id === order.id) : undefined
    return { app: rows.row, ...(orderOut ? { order: orderOut } : {}), text: `Stopped ${ref}.` }
  }
}

const doctor: MethodDef = {
  tier: 'act',
  async handle(host, params, ctx): Promise<FactoryDoctorResult> {
    const factory = await factoryOn(host)
    if (!host.factorySandbox) throw new CliCodedError('not-supported', 'This Foreman has no sandbox to check.')
    // The runner each app uses is checked (the factory's default when there are no apps), or the one app's; Docker's checks keep their own names.
    const runners = host.factoryRunners
    const word = textParam(paramsObject(params), 'app', { optional: true })
    const used = new Set<FactoryRunner>(
      !runners ? ['docker'] : word ? [runners.of(findApp(factory.apps(), word).id)] : factory.apps().length ? factory.apps().map((a) => runners.of(a.id)) : [runners.defaultRunner()]
    )
    const items: DoctorItem[] = []
    for (const runner of FACTORY_RUNNERS.filter((r) => used.has(r))) {
      const onOutput = (chunk: string): void => {
        for (const line of chunk.split(/\r?\n/)) if (line.trim()) ctx.progress(line.trimEnd())
      }
      const found = runner === 'docker' || !runners ? await host.factorySandbox.doctor({ onOutput, ...(ctx.onItem ? { onItem: ctx.onItem } : {}) }) : await runners.doctor(runner, { onOutput })
      items.push(...(runner === 'docker' ? found : found.map((i) => ({ ...i, name: i.name.startsWith(runner) ? i.name : `${runner}: ${i.name}` }))))
    }
    const unsealed = [...used].filter((r) => r !== 'docker')
    // Held work orders look again now: they start when it passed, and say why not when it didn't.
    factory.recheck()
    const problems = items.filter((i) => i.status === 'problem')
    const lines = columns(items.map((i) => [i.status, i.name, i.detail]))
    if (problems.length) lines.push('', `${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}; work orders will not start until this passes:`, ...problems.map((p) => `  ${p.name}: ${p.detail}${p.fix ? `. ${p.fix}` : ''}`))
    else if (host.factorySandbox.isDemo) lines.push('', 'This is a recording made for the demo: no Docker was asked, and no work order will start.')
    else if (unsealed.length) lines.push('', `Every check passed. Work orders may start, but on ${unsealed.join(' and ')} they are ${unsealed.includes('host') ? 'not sealed' : 'only partly sealed'}.`)
    else lines.push('', 'The sandbox is sealed: every check passed. Work orders may start.')
    return { items, text: lines.join('\n') }
  }
}

async function adoptedInputs(factory: FactoryService, app: FactoryApp, order: FactoryOrder, gitDir: string) {
  const account = app.source?.account
  const env = account ? await githubEnvAsync(account) : undefined
  return adoptedPublishInputs({ git: createAppGit(app.folder, gitDir), ...factory.repoFacts(app), events: factory.events(app.id), ...(env ? { env } : {}) }, app, order).catch((e) => {
    throw refused(`The base branch couldn’t be checked, so no plan was made: ${e instanceof Error ? e.message : String(e)}`)
  })
}

const publish: MethodDef = {
  tier: 'admin',
  async handle(host, params, ctx): Promise<FactoryPublishResult> {
    const factory = await factoryOn(host)
    const p = paramsObject(params)
    const dryRun = flagParam(p, 'dryRun')
    const given = textParam(p, 'plan', { optional: true })
    // A real publish names the plan it was shown, so what is pushed is what was read.
    if (!dryRun && !given) throw refused(PUBLISH_NEEDS_PLAN)
    const { app, order } = findTarget(factory, textParam(p, 'order'))
    if (!order) throw invalid('Name a work order as <app>/<n>, for example acme/1.')
    const base = textParam(p, 'base', { optional: true }) ?? app.source?.base ?? 'main'
    const publishing = host.factoryPublishing
    const record = publishing?.record(app.id)
    if (!dryRun && !publishing) throw new CliCodedError('not-supported', 'This Foreman cannot publish.')
    // A station of this app may be writing the folder, and a publish runs outside the service's queue. It reads only Foreman's own
    // git directory (and mirror) by the plan's exact sha, never the folder, so it could not be harmed; but a person who publishes while
    // a station runs is looking at a line that is about to move, so it waits for the station.
    if (!dryRun && factory.stationRunning(app.id)) throw refused(`A station is running for ${app.name}; publish when it finishes.`)
    // Reads rows and one commit object from the app's git directory (never the app folder), outside the service's queue; nothing is written.
    const gitDir = host.factoryGitDir?.(app.id)
    const adopted = app.source && gitDir ? await adoptedInputs(factory, app, order, gitDir) : undefined
    const run = await publishDryRun(app, order, factory.events(app.id), { ...(record ? { optIn: { repo: record.repo, account: record.account } } : {}), base, ...(adopted ? { adopted } : {}) }, gitDir ? new HardenedGit(app.folder, undefined, gitDir) : undefined)
    const result = { dryRun, ...(ctx.window && run.files ? { files: run.files } : {}), ...(run.plan ? { plan: run.plan } : {}), ...(run.hash ? { hash: run.hash } : {}), blockers: run.blockers, text: run.text }
    if (dryRun || !run.plan || !run.hash || !publishing) return result
    if (given !== run.hash) throw refused('The plan has changed since the one you named.', 'Run the command with --dry-run again and read the new plan.')
    const armed = publishing.armedNow(app.id)
    if (!armed.armed) throw refused(armed.why)
    if (publishing.halted() !== null) throw refused('The factory is halted.')
    try {
      const done = await publishing.publish(run.plan, run.hash)
      // The order stops waiting to be published. A failure to write this does not undo the push, which is on GitHub already.
      await factory.recordPublished({ appId: app.id, orderId: order.id }, { planHash: run.hash, url: done.url, head: done.head }).catch(() => undefined)
      return { ...result, published: done, text: `Published ${run.plan.commit.slice(0, 12)} as ${run.plan.branch} to ${run.plan.repo}, as a draft pull request: ${done.url}
Foreman never merges it: that is yours to do.` }
    } catch (err) {
      throw refused(err instanceof Error ? err.message : String(err))
    }
  }
}

const dollarsOf = (micros: number): number => Math.round(micros / 10_000) / 100
const NO_KEY_STORE = 'This Foreman has no place to keep the factory’s key.'

/** What `key set` and `key status` say about the saved credential. The token or key is never in it, only its last four characters. */
function keyResult(host: CliHost, factory: FactoryService, text: (mode: 'subscription' | 'api', hint: string, capUsd: number, spentUsd: number) => string): FactoryKeyResult {
  const store = host.factoryKey
  if (!store) throw new CliCodedError('not-supported', NO_KEY_STORE)
  const data = store.get()
  const spentThisMonthUsd = dollarsOf(factory.spentThisMonthMicros())
  if (!data) return { saved: false, spentThisMonthUsd, text: 'No credential is saved for the factory. `claude setup-token`, then `foreman factory key set --stdin` saves a Claude subscription token; `foreman factory key set --api --cap <usd>` saves an API key.' }
  const hint = data.key.slice(-4)
  const mode = data.mode ?? 'api'
  if (mode === 'subscription') return { saved: true, mode, hint, spentThisMonthUsd, setAt: data.setAt, text: text(mode, hint, 0, spentThisMonthUsd) }
  const monthlyCapUsd = data.monthlyCapCents / 100
  return { saved: true, mode, hint, monthlyCapUsd, spentThisMonthUsd, setAt: data.setAt, text: text(mode, hint, monthlyCapUsd, spentThisMonthUsd) }
}

const keySet: MethodDef = {
  tier: 'admin',
  async handle(host, params): Promise<FactoryKeyResult> {
    const factory = await factoryOn(host)
    const store = host.factoryKey
    if (!store) throw new CliCodedError('not-supported', NO_KEY_STORE)
    const p = paramsObject(params)
    const key = textParam(p, 'key').trim()
    const api = flagParam(p, 'api')
    const capUsd = numberParam(p, 'capUsd')
    const problem = factoryKeyProblem(api ? 'api' : 'subscription', key)
    if (problem) throw invalid(problem)
    if (!api) {
      // A subscription is bounded by model calls and by the plan's own limit, not by dollars.
      if (capUsd !== undefined) throw invalid('--cap goes with --api: a subscription has no dollar cap. Its budget is model calls (`foreman factory new --turns <n>`).')
      store.setSubscription(key)
      factory.recheck()
      return keyResult(host, factory, (_mode, hint) => `Saved the factory’s Claude subscription token (…${hint}). Work orders use it through the proxy, which holds it; the container never sees it. Each work order may make ${DEFAULT_ORDER_TURNS} model calls and each app ${DEFAULT_APP_TURNS}, and a run that reaches the plan’s usage limit pauses until it resets.`)
    }
    const cents = capUsd === undefined ? NaN : centsOf(capUsd)
    if (!Number.isInteger(cents) || cents < 1 || cents > MAX_LIMIT_CENTS) throw invalid(`The monthly cap must be between ${usdText(1)} and ${usdText(MAX_LIMIT_CENTS)}.`)
    store.set(key, cents)
    // Work orders that waited for a credential look again now.
    factory.recheck()
    return keyResult(host, factory, (_mode, hint, cap) => `Saved the factory’s API key (…${hint}), with a monthly cap of ${usdText(Math.round(cap * 100))}. Set the same limit on the key in the Anthropic Console: Foreman counts only what goes through its proxy.`)
  }
}

const keyStatus: MethodDef = {
  tier: 'read',
  async handle(host): Promise<FactoryKeyResult> {
    const factory = await factoryOn(host)
    return keyResult(host, factory, (mode, hint, cap, spent) =>
      mode === 'subscription'
        ? `The factory uses a Claude subscription token (…${hint}). Its budget is model calls (${DEFAULT_ORDER_TURNS} per work order and ${DEFAULT_APP_TURNS} per app by default), not dollars.`
        : `The factory’s API key (…${hint}) is saved, with a monthly cap of ${usdText(Math.round(cap * 100))}; ${usdText(Math.round(spent * 100))} spent this month (UTC).`
    )
  }
}

const keyClear: MethodDef = {
  tier: 'admin',
  async handle(host): Promise<FactoryKeyResult> {
    const factory = await factoryOn(host)
    if (!host.factoryKey) throw new CliCodedError('not-supported', NO_KEY_STORE)
    host.factoryKey.clear()
    return { saved: false, spentThisMonthUsd: dollarsOf(factory.spentThisMonthMicros()), text: 'Removed the factory’s saved credential.' }
  }
}

export const FACTORY_METHODS: Record<string, MethodDef> = {
  'factory-new': newApp,
  'factory-status': status,
  'factory-show': show,
  'factory-wait': wait,
  'factory-approve': approve,
  'factory-stop': stop,
  'factory-doctor': doctor,
  'factory-key-set': keySet,
  'factory-key-status': keyStatus,
  'factory-key-clear': keyClear,
  'factory-publish': publish
}
