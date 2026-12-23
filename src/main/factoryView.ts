// The window's read-only view of the factory (docs/research/software-factory-impl-2.md §5.2): the CLI's own rows
// (cli/factory.ts), projected for the renderer. Empty while Flows is off. It never reads a withheld variation's text:
// the only thing it takes from the baseline is how many there are.
import {
  EMPTY_FACTORY_DETAIL,
  EMPTY_FACTORY_OVERVIEW,
  countNeedsYou,
  nextCommand,
  publishCommand,
  publishDryRunCommand,
  type FactoryAppView,
  type FactoryDetail,
  type FactoryLineView,
  type FactoryOrderView,
  type FactoryOverview,
  type FactoryPullRequestView
} from '../shared/factoryView'
import { MAX_TRIES, ORDER_LINE, ORDER_STATIONS, type FactoryApp, type FactoryEvent, type FactoryOrder, type TestOutcome } from '../shared/factory'
import { FACTORY_FROZEN } from '../shared/factoryPaths'
import { BUILT_IN_PROFILES } from '../shared/factoryProfiles'
import { appRecords, appScorecard, orderRecord } from '../shared/factoryRecords'
import { appRefOf, appRow, orderRow } from './cli/factory'
import { BOX_STATIONS, type FactoryService } from './factory'
import { FACTORY_MODELS } from './factoryStations/kit'
import { STATION_LIMITS, type AgentStation } from './factoryStations/prompts'

type Source = Pick<FactoryService, 'apps' | 'orders' | 'events' | 'holdOfApp' | 'holdOfOrder' | 'orderPacket'>

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const AGENT_ACCESS: Record<AgentStation, 'write' | 'read' | 'shell'> = { shape: 'write', spec: 'write', tests: 'write', build: 'shell', review: 'read' }

/** The line's stations as the table of the line and its crew shows them: the pinned models and limits, never a prompt. */
export function factoryLine(app: Pick<FactoryApp, 'line'>): FactoryLineView {
  return {
    name: app.line.name,
    version: app.line.version,
    stations: ORDER_STATIONS.map((station) => {
      const who = ORDER_LINE.who[station]
      const agent = who === 'agent' ? (station as AgentStation) : undefined
      return {
        station,
        who,
        ...(agent ? { model: FACTORY_MODELS[agent], access: AGENT_ACCESS[agent], turns: STATION_LIMITS[agent].turns, minutes: STATION_LIMITS[agent].minutes } : {}),
        ...(who !== 'person' ? { tries: MAX_TRIES } : {}),
        sealed: BOX_STATIONS.includes(station)
      }
    }),
    frozen: [...FACTORY_FROZEN]
  }
}

/** The last pass event of a station for the order: what that station recorded. */
function lastPass(events: FactoryEvent[], orderId: string, station: string): Record<string, unknown> | undefined {
  return events.filter((e) => e.orderId === orderId && e.kind === 'pass' && e.data.station === station).pop()?.data
}

const OUTCOMES: readonly string[] = ['passed', 'failed', 'skipped', 'neutral']
const SEVERITIES: readonly string[] = ['high', 'medium', 'low', 'info']
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : [])

/** What approval 2 reads, from the stations' own pass events. Undefined until Verify has recorded something. */
function pullRequestView(app: FactoryApp, order: FactoryOrder, ref: string, events: FactoryEvent[]): FactoryPullRequestView | undefined {
  const verify = lastPass(events, order.id, 'verify')
  if (!verify) return undefined
  const review = lastPass(events, order.id, 'review')
  const ci = lastPass(events, order.id, 'pull-request')
  const scenarioText = new Map(order.spec.scenarios.map((s) => [s.id, s.text]))
  const results = list(verify.results).flatMap((r) => {
    if (!text(r.id) || !(r.outcome === 'passed' || r.outcome === 'partly' || r.outcome === 'failed')) return []
    const v = isObj(r.variations) ? r.variations : {}
    const size = isObj(r.size) && text(r.size.asked) && text(r.size.tested) ? { asked: r.size.asked, tested: r.size.tested } : undefined
    const said = scenarioText.get(r.id)
    return [
      {
        id: r.id,
        ...(said ? { text: said } : {}),
        outcome: r.outcome as 'passed' | 'partly' | 'failed',
        variations: { passed: typeof v.passed === 'number' ? v.passed : 0, total: typeof v.total === 'number' ? v.total : 0 },
        ...(size ? { size } : {}),
        ...(text(r.detail) ? { detail: r.detail } : {})
      }
    ]
  })
  const checks = list(verify.checks).flatMap((c) => (text(c.name) && typeof c.outcome === 'string' && OUTCOMES.includes(c.outcome) ? [{ name: c.name, outcome: c.outcome as TestOutcome }] : []))
  const findings = list(review?.findings).flatMap((f) =>
    typeof f.severity === 'string' && SEVERITIES.includes(f.severity) && text(f.text)
      ? [{ severity: f.severity as 'high' | 'medium' | 'low' | 'info', text: f.text, ...(text(f.file) ? { file: f.file } : {}), ...(typeof f.line === 'number' ? { line: f.line } : {}) }]
      : []
  )
  const recorded = (Array.isArray(verify.notVerified) ? verify.notVerified : []).filter(text)
  // Verify copies the target's list into its evidence; an older record without it falls back to the target's own.
  const notVerified = recorded.length ? recorded : (BUILT_IN_PROFILES.find((p) => p.name === app.profile?.name)?.notVerified ?? [])
  const receipt = isObj(ci?.ciReceipt) ? ci.ciReceipt : undefined
  const planHash = order.publish?.planHash
  return {
    ...(text(verify.howToTry) ? { howToTry: verify.howToTry } : {}),
    ...(app.profile ? { target: app.profile.name } : {}),
    results,
    checks,
    findings,
    notVerified,
    ...(order.verifiedCommit ? { verified: order.verifiedCommit } : {}),
    ...(order.reviewedCommit ? { reviewed: order.reviewedCommit } : {}),
    ...(order.publish ? { pullRequest: { ...(order.publish.url ? { url: order.publish.url } : {}), dryRun: order.publish.dryRun } } : {}),
    ...(text(receipt?.note) ? { ciNote: receipt.note } : {}),
    commands: { dryRun: publishDryRunCommand(ref), ...(planHash ? { publish: publishCommand(ref, planHash) } : {}) }
  }
}

function orderView(order: FactoryOrder, ref: string, factory: Source): FactoryOrderView {
  const row = orderRow(order, ref, factory.holdOfOrder(order.id))
  const discarded = Boolean(order.discarded)
  const command = discarded ? undefined : nextCommand(row.ref, row)
  return {
    ...row,
    discarded,
    withheld: order.baseline?.withheld.length ?? 0,
    ...(command ? { command } : {}),
    ...(order.reopenWhen ? { reopenWhen: order.reopenWhen } : {}),
    ...(order.pausedFor ? { pausedFor: order.pausedFor.resetsAt ? { resetsAt: order.pausedFor.resetsAt } : {} } : {})
  }
}

function appView(app: FactoryApp, apps: FactoryApp[], factory: Source): FactoryAppView {
  const orders = factory.orders(app.id)
  const ref = appRefOf(app, apps)
  const row = appRow(app, orders, ref, factory)
  const command = nextCommand(ref, row)
  const questions = app.shape?.questions.map((q) => ({ id: q.id, text: q.text, recommended: q.recommended, ...(app.answers?.[q.id] ? { answer: app.answers[q.id].text } : {}) }))
  return { app: row, orders: orders.map((o) => orderView(o, ref, factory)), ...(questions?.length ? { questions } : {}), ...(command ? { command } : {}) }
}

/** Every app with its work orders, or nothing while the switch is off. */
export function factoryOverview(factory: Source, enabled: boolean): FactoryOverview {
  if (!enabled) return EMPTY_FACTORY_OVERVIEW
  const apps = factory.apps()
  const views = apps.map((a) => appView(a, apps, factory))
  return { enabled: true, apps: views, needsYou: countNeedsYou(views) }
}

/**
 * One app, and one of its work orders with its scenarios when `orderId` names it. Without an order it also carries the
 * line and its crew, every order's record and the app's scorecard.
 */
export function factoryDetail(factory: Source, enabled: boolean, input: { appId: string; orderId?: string }): FactoryDetail {
  if (!enabled) return EMPTY_FACTORY_DETAIL
  const apps = factory.apps()
  const app = apps.find((a) => a.id === input.appId)
  if (!app) return { enabled: true, app: null, detail: null }
  const view = appView(app, apps, factory)
  const events = factory.events(app.id)
  const now = new Date().toISOString()
  if (!input.orderId) {
    const orders = factory.orders(app.id)
    return { enabled: true, app: view, detail: null, line: factoryLine(app), records: appRecords(orders, events, { now }), scorecard: appScorecard(app, orders, events, { now }).card }
  }
  const order = factory.orders(app.id).find((o) => o.id === input.orderId)
  const shown = order ? view.orders.find((o) => o.id === order.id) : undefined
  if (!order || !shown) return { enabled: true, app: view, detail: null }
  // The hash `show --packet` prints, from the same function.
  const { packet, hash } = factory.orderPacket(order.id)
  const approved = order.approvedPacket
  const pr = pullRequestView(app, order, shown.ref, events)
  return {
    enabled: true,
    app: view,
    detail: {
      order: shown,
      scenarios: order.spec.scenarios.map((s) => ({ id: s.id, kind: s.kind, text: s.text })),
      packet: {
        hash,
        files: Object.keys(packet.files ?? {}).sort(),
        dependencies: packet.dependencies ?? [],
        ...(packet.turnLimit !== undefined ? { turnLimit: packet.turnLimit } : {}),
        ...(approved ? { approved } : {})
      },
      ...(pr ? { pullRequest: pr } : {}),
      record: orderRecord(order, events, { now })
    }
  }
}
