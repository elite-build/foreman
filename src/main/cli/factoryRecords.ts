// `foreman factory …`, the records group's methods (docs/research/software-factory-impl-2.md §4.9, §6): the records, the
// scorecard, the target profiles and the line. All are reads; nothing here writes an event or a row. Shared helpers
// (findTarget, appRefOf, wrap) come from './factory'.
import { APP_LINE, ORDER_LINE, REPO_LINE, REPO_ORDER_LINE, type LineDef } from '../../shared/factory'
import { BUILT_IN_PROFILES } from '../../shared/factoryProfiles'
import {
  appRecords,
  appScorecard,
  compareBaseline,
  parseBaseline,
  sumScorecards,
  tokenTotal,
  type AppScorecard,
  type OrderRecord,
  type Scorecard
} from '../../shared/factoryRecords'
import type { FactoryLineShowResult, FactoryRecordsResult, FactoryScorecardResult, FactoryTargetShowResult, FactoryTargetsResult } from '../../shared/cli/factoryRecords'
import type { FactoryService } from '../factory'
import { FACTORY_OFF, appRefOf, findTarget } from './factory'
import type { CliHost } from './host'
import { CliCodedError } from './host'
import { columns, invalid, paramsObject, textList, textParam, type MethodDef } from './kit'
import { durationText, notFound, refused, tokensText } from './refs'

/** The factory, when it is on: the same refusals as the core methods give. */
async function factoryOn(host: CliHost): Promise<FactoryService> {
  if (!host.state().settings.flows) throw refused(FACTORY_OFF, '`foreman settings set experimental.flows on` does the same.')
  if (!host.factory) throw new CliCodedError('not-supported', 'This Foreman has no software factory.')
  await host.factory.start()
  return host.factory
}

const short = (sha: string | undefined): string => (sha ? sha.slice(0, 7) : '–')
const minutesText = (ms: number): string => (ms > 0 ? durationText(ms) : '–')
const usd = (cents: number): string => `$${(cents / 100).toFixed(2)}`
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

function recordLines(ref: string, r: OrderRecord): string[] {
  const lines = [`${ref}/${r.seq} · ${r.title} · ${r.outcome}${r.pullRequest ? (r.pullRequest.url ? ` · ${r.pullRequest.url}` : r.pullRequest.dryRun ? ' · dry run' : '') : ''}`]
  const c = r.commits
  lines.push(`  Commits: packet ${short(c.packet)} · baseline ${short(c.baseline)} · candidates ${c.candidates.length ? c.candidates.map(short).join(', ') : '–'} · verified ${short(c.verified)} · reviewed ${short(c.reviewed)} · published ${short(c.published)}`)
  const rows = r.stations.map((s) => [
    s.station,
    s.who === 'person' ? 'you' : s.who === 'foreman' ? 'Foreman' : (s.model ?? '–'),
    s.who === 'person' ? '–' : tokensText(tokenTotal(s.tokens)),
    s.who === 'person' ? '–' : String(s.turns),
    s.who === 'person' ? (s.waitedMs ? `${durationText(s.waitedMs)} waiting` : '–') : minutesText(s.ms),
    s.who === 'person' ? '–' : String(s.runs),
    s.fails ? String(s.fails) : ''
  ])
  if (rows.length) lines.push(...columns([['  STATION', 'WHO · MODEL', 'TOKENS', 'TURNS', 'TIME', 'TRIES', 'FAILED'], ...rows.map((row) => ['  ' + row[0], ...row.slice(1)])]))
  lines.push(
    `  Total: ${tokensText(tokenTotal(r.totals.tokens))} tokens · ${plural(r.totals.turns, 'model call')} · ${usd(r.totals.cents)} · ${minutesText(r.totals.runMs)} running · ${minutesText(r.wallMs)} start to end${r.afterApprovalMs !== undefined ? ` (${durationText(r.afterApprovalMs)} after you approved)` : ''}`
  )
  const k = r.counts
  lines.push(`  You were needed ${k.needed} ${k.needed === 1 ? 'time' : 'times'}: ${plural(k.approvals, 'approval')}, ${plural(k.answers, 'answer round')}, ${plural(k.sendBacks, 'send-back')}, ${plural(k.resumes, 'resume')}, ${plural(k.budgetRaises, 'budget raise')}, ${plural(k.halts, 'halt')}`)
  for (const i of r.interventions) lines.push(`    ${i.at.slice(0, 16).replace('T', ' ')}  ${i.kind}${i.station ? ` at ${i.station}` : ''}${i.afterMs !== undefined ? ` after ${durationText(i.afterMs)}` : ''}${i.detail ? `: ${i.detail}` : ''}`)
  for (const p of r.usageLimitPauses) lines.push(`    ${p.at.slice(0, 16).replace('T', ' ')}  usage limit${p.resetsAt ? `, resets ${p.resetsAt.slice(0, 16).replace('T', ' ')}` : ''}${p.waitedMs !== undefined ? `, waited ${durationText(p.waitedMs)}` : ''}${p.open ? ' (still paused)' : ''}`)
  const s = r.scenarios
  lines.push(`  Scenarios: ${s.recorded ? `${s.passed} passed, ${s.partly} partly verified (not counted as passed), ${s.failed} failed` : 'none recorded'}`)
  if (r.notVerified.length) lines.push(`  Not verified: ${r.notVerified.join('; ')}`)
  const v = r.review
  lines.push(`  Review: ${v.reviewMinutes !== undefined ? `${v.reviewMinutes} min` : 'minutes not said'} · ${v.acceptedWithoutEdits === undefined ? 'edits not said' : v.acceptedWithoutEdits ? 'accepted without edits' : 'edited'}`)
  if (r.reopenWhen) lines.push(`  Reopen when: ${r.reopenWhen}`)
  return lines
}

const records: MethodDef = {
  tier: 'read',
  async handle(host, params): Promise<FactoryRecordsResult> {
    const factory = await factoryOn(host)
    const { app, order } = findTarget(factory, textParam(paramsObject(params), 'target'))
    const orders = order ? [order] : factory.orders(app.id)
    const ref = appRefOf(app, factory.apps())
    const found = appRecords(orders, factory.events(app.id), { now: new Date().toISOString() })
    const lines = found.flatMap((r, i) => [...(i ? [''] : []), ...recordLines(ref, r)])
    return { app: app.name, records: found, text: lines.join('\n') || `${app.name} has no work orders yet.` }
  }
}

const pct = (n: number, of: number): string => (of ? `${n} of ${of}` : '0')

function cardRows(card: Scorecard): string[][] {
  const i = card.interventions
  return [
    ['Work orders', String(card.orders) + (card.discarded ? ` (${card.discarded} discarded)` : '')],
    ['Reached a pull request', `${pct(card.reachedPr, card.orders)}${card.published ? ` (${card.published} pushed)` : card.reachedPr ? ' (dry run)' : ''}`],
    ['Accepted without edits', `${pct(card.acceptedWithoutEdits, card.reachedPr)}${card.acceptanceUnknown ? ` (${card.acceptanceUnknown} not said)` : ''}`],
    ['Fully verified', pct(card.verified, card.orders)],
    ['Partly verified (never counted as passed)', String(card.partlyVerified)],
    ['Scenarios passed · partly · failed', `${card.scenarios.passed} · ${card.scenarios.partly} · ${card.scenarios.failed}`],
    ['Tries · failed', `${card.tries} · ${card.failedTries}`],
    ['Model calls', String(card.turns)],
    ['Tokens', tokensText(card.tokens)],
    ['Cost', usd(card.cents)],
    ['Time running', minutesText(card.runMs)],
    ['Average to a pull request', card.avgMsToPr !== undefined ? `${durationText(card.avgMsToPr)} · ${tokensText(card.avgTokensPerPr ?? 0)} tokens` : '–'],
    ['You were needed', `${i.needed} (${i.approvals} approvals, ${i.extraAsks} beyond them)`],
    ['Usage-limit pauses', `${card.usageLimit.pauses}${card.usageLimit.waitedMs ? `, waited ${durationText(card.usageLimit.waitedMs)}` : ''}`],
    ['Review minutes', card.review.orders ? `${card.review.minutes} over ${plural(card.review.orders, 'work order')}` : 'not said']
  ]
}

const scorecard: MethodDef = {
  tier: 'read',
  async handle(host, params): Promise<FactoryScorecardResult> {
    const factory = await factoryOn(host)
    const p = paramsObject(params)
    const words = textList(p, 'app')
    if (!words.length) throw invalid('Name at least one app: foreman factory scorecard <app…>')
    // The baseline is read from its file by the command; its shape is checked here, before anything is added up.
    let baseline: ReturnType<typeof parseBaseline> | undefined
    if (p.baseline !== undefined) {
      baseline = parseBaseline(p.baseline)
      if ('problems' in baseline && baseline.problems.length) throw invalid(`The baseline isn't in the expected shape: ${baseline.problems.join('; ')}`)
    }
    const picked = new Map<string, AppScorecard>()
    const now = new Date().toISOString()
    for (const word of words) {
      const { app } = findTarget(factory, word)
      if (!picked.has(app.id)) picked.set(app.id, appScorecard(app, factory.orders(app.id), factory.events(app.id), { now }))
    }
    const cards = [...picked.values()]
    const total = sumScorecards(cards.map((c) => c.card))
    const lines: string[] = []
    for (const c of cards) {
      lines.push(c.name, ...columns(cardRows(c.card).map(([k, v]) => ['  ' + k, v])), '')
    }
    if (cards.length > 1) lines.push('All apps', ...columns(cardRows(total).map(([k, v]) => ['  ' + k, v])), '')
    let comparison: FactoryScorecardResult['baseline']
    if (baseline && 'baseline' in baseline) {
      const plans = compareBaseline(cards, baseline.baseline)
      comparison = { ...(baseline.baseline.name ? { name: baseline.baseline.name } : {}), plans }
      lines.push(`Baseline${baseline.baseline.name ? `: ${baseline.baseline.name}` : ''}`)
      for (const plan of plans) {
        if (!plan.matched) {
          lines.push(`  ${plan.app}: not matched (no app of that name was given)`)
          continue
        }
        lines.push(`  ${plan.app}`, ...columns([['    MEASURE', 'FACTORY', 'BASELINE', 'DIFFERENCE'], ...plan.measures.map((m) => ['    ' + m.measure, String(m.factory), String(m.baseline), `${m.delta > 0 ? '+' : ''}${m.delta}`])]))
      }
    }
    return { apps: cards, total, ...(comparison ? { baseline: comparison } : {}), text: lines.join('\n').trimEnd() }
  }
}

const targets: MethodDef = {
  tier: 'read',
  async handle(host): Promise<FactoryTargetsResult> {
    await factoryOn(host)
    const list = BUILT_IN_PROFILES.map((t) => ({ name: t.name, version: t.version, summary: t.summary, runsOn: t.runsOn }))
    return { targets: list, text: columns([['TARGET', 'VERSION', 'RUNS ON', 'WHAT'], ...list.map((t) => [t.name, String(t.version), t.runsOn, t.summary])]).join('\n') }
  }
}

const targetShow: MethodDef = {
  tier: 'read',
  async handle(host, params): Promise<FactoryTargetShowResult> {
    await factoryOn(host)
    const word = textParam(paramsObject(params), 'profile').trim()
    const target = BUILT_IN_PROFILES.find((t) => t.name === word.toLowerCase())
    if (!target) throw notFound(`No target profile named “${word}”.`, `Profiles: ${BUILT_IN_PROFILES.map((t) => t.name).join(', ')}.`)
    const lines = [
      `${target.name} v${target.version}: ${target.summary}`,
      `Runs on: ${target.runsOn}`,
      `Stack: ${target.starter.stack.join(', ') || '–'}`,
      'Checks (cheapest first):',
      ...target.checks.map((c) => `  ${c.name}: ${c.command}`),
      `Real interface: ${target.realInterface ? `${target.realInterface.kind}: ${target.realInterface.command}` : 'none'}`,
      `To try it: ${target.tryIt}`,
      `May reach: ${target.network.allow.join(', ') || 'nothing'}`,
      `Container: ${target.container.cpus} cpus, ${target.container.memoryMb} MB memory, ${target.container.pids} processes, ${target.container.tmpMb} MB temp`,
      `Out of scope: ${target.outOfScope.join('; ') || '–'}`
    ]
    return { target, text: lines.join('\n') }
  }
}

const lineShow: MethodDef = {
  tier: 'read',
  async handle(host): Promise<FactoryLineShowResult> {
    const factory = await factoryOn(host)
    // The adopted repository's lines are shown once there is one.
    const adopted = factory.apps().some((a) => a.source)
    const defs: FactoryLineShowResult['lines'] = [
      { kind: 'app', line: APP_LINE as unknown as LineDef<string> },
      { kind: 'order', line: ORDER_LINE as unknown as LineDef<string> },
      ...(adopted
        ? [
            { kind: 'app' as const, line: REPO_LINE as unknown as LineDef<string> },
            { kind: 'order' as const, line: REPO_ORDER_LINE as unknown as LineDef<string> }
          ]
        : [])
    ]
    const lines: string[] = []
    for (const { kind, line } of defs) {
      lines.push(`${kind === 'app' ? 'App line' : 'Work-order line'}: ${line.name} v${line.version}`)
      lines.push(
        ...columns([
          ['  STATION', 'WHO', 'A FAIL GOES TO', 'SEND-BACK GOES TO'],
          ...line.stations.map((s) => ['  ' + s, line.who[s] ?? '', line.failTo[s] ?? (line.who[s] === 'person' ? '' : s), line.sendBackTo[s] ?? ''])
        ])
      )
      lines.push(`  Reopen a finished line at: ${line.reopenTo.length ? line.reopenTo.join(', ') : 'nowhere'}`, '')
    }
    return { lines: defs, text: lines.join('\n').trimEnd() }
  }
}

export const FACTORY_RECORDS_METHODS: Record<string, MethodDef> = {
  'factory-records': records,
  'factory-scorecard': scorecard,
  'factory-targets': targets,
  'factory-target-show': targetShow,
  'factory-line-show': lineShow
}
