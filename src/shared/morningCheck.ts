// The program manager's morning check (docs/ai-employees.md §15): a built-in check on her, on by default, at 09:00 on
// weekdays in the person's zone (time and days editable on her Triggers tab). It reads only what Foreman already keeps
// (the project record, its runs, the questions waiting, the pull request as last read) and starts no run: nothing in it
// can write, push or call a tool. Each project's channel with something stuck or waiting gets one short post by her; a
// quiet morning posts nothing. What only the person can decide is already in Needs you, and the post says so.
import type { EmployeeQuestion, EmployeeRun } from './employeeWork'
import type { CronTrigger } from './employeeTriggers'
import type { Project, ProjectWait } from './projects'
import type { PrFacts } from './board'

export const MORNING_TIME = '09:00'
export const MORNING_DAYS: readonly number[] = [1, 2, 3, 4, 5]
// A part running with nothing new for this long is stuck.
export const STUCK_HOURS = 12
// An open pull request with nothing happening in its project for this long is stale.
export const STALE_PR_DAYS = 3
// A wait younger than this isn't news yet.
export const WAIT_NEWS_MS = 60 * 60_000
// A morning missed by more than this (the computer was asleep at 09:00) is skipped, not posted at noon.
export const MORNING_GRACE_MS = 2 * 60 * 60_000
// Posts kept on a project.
export const KEEP_MORNINGS = 5

/** The setting for one organization in state.json; absent means on, at the defaults, in the zone it was first read in. */
export interface MorningCheckSetting {
  off?: true
  time?: string
  days?: number[]
  zone?: string
  // What the next planned time was worked out from, and the time.
  timing?: string
  // The local date (in its zone) of the morning it last posted: one post a day, whatever its time is moved to.
  postedDay?: string
  nextAt?: string
  last?: MorningCheckLast
}

export interface MorningCheckLast {
  at: string
  // How many findings, in how many channels; with `skipped`, why nothing was looked at.
  findings: number
  channels: number
  skipped?: 'missed' | 'paused'
}

/** The setting as the Triggers tab shows it. */
export interface MorningCheckView {
  off: boolean
  time: string
  days: number[]
  zone: string
  nextAt?: string
  last?: MorningCheckLast
}

export type MorningFinding =
  // A running part with nothing new for `hours`, or one that couldn't finish (`failed`: its last run failed). `waiting`:
  // it is in Needs you already.
  | { kind: 'stuck'; partId: string; employeeId: string; hours: number; failed?: true; waiting?: true; workspaceId?: string; sessionId?: string }
  // The project's pull request fails checks or has conflicts; `following`: its publisher is on it (shared/prFollow.ts).
  | { kind: 'ci'; number: number; url?: string; failing: number; checks?: string[]; conflict?: true; following?: { employeeId: string; round: number } }
  // Something waits for the person: a wait of the project, or an employee's question. Always in Needs you too.
  | { kind: 'waiting'; wait: ProjectWait['kind'] | 'question'; since: string; partId?: string; employeeId?: string }
  | { kind: 'stale-pr'; number: number; url?: string; days: number }

/** One morning's post in a project's channel. */
export interface MorningPost {
  at: string
  findings: MorningFinding[]
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/

/** state.json's settings as read: anything malformed is dropped (absent is on, at the defaults). */
export function parseMorningChecks(value: unknown): Record<string, MorningCheckSetting> {
  const out: Record<string, MorningCheckSetting> = {}
  if (!value || typeof value !== 'object') return out
  for (const [orgId, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const s: MorningCheckSetting = {}
    if (r.off === true) s.off = true
    if (typeof r.time === 'string' && TIME.test(r.time)) s.time = r.time
    if (Array.isArray(r.days)) {
      const days = r.days.filter((d): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6)
      if (days.length) s.days = days
    }
    if (typeof r.zone === 'string' && r.zone) s.zone = r.zone
    if (typeof r.timing === 'string') s.timing = r.timing
    if (typeof r.postedDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.postedDay)) s.postedDay = r.postedDay
    if (typeof r.nextAt === 'string' && Date.parse(r.nextAt)) s.nextAt = r.nextAt
    const last = r.last as Record<string, unknown> | undefined
    if (last && typeof last.at === 'string' && typeof last.findings === 'number' && typeof last.channels === 'number')
      s.last = { at: last.at, findings: last.findings, channels: last.channels, ...(last.skipped === 'missed' || last.skipped === 'paused' ? { skipped: last.skipped } : {}) }
    out[orgId] = s
  }
  return out
}

/** The setting with its defaults, for one organization. */
export function morningView(setting: MorningCheckSetting | undefined, zone: string): MorningCheckView {
  const days = (setting?.days ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
  return {
    off: setting?.off === true,
    time: setting?.time && TIME.test(setting.time) ? setting.time : MORNING_TIME,
    days: days.length ? [...new Set(days)].sort() : [...MORNING_DAYS],
    zone: setting?.zone || zone,
    ...(setting?.nextAt ? { nextAt: setting.nextAt } : {}),
    ...(setting?.last ? { last: setting.last } : {})
  }
}

/** A change from the Triggers tab, checked: a time HH:MM and at least one day. */
export function morningPatch(patch: { off?: boolean; time?: string; days?: number[] }): { off?: boolean; time?: string; days?: number[] } {
  const out: { off?: boolean; time?: string; days?: number[] } = {}
  if (patch.off !== undefined) out.off = patch.off === true
  if (patch.time !== undefined) {
    if (typeof patch.time !== 'string' || !TIME.test(patch.time)) throw new Error('The time must be HH:MM.')
    out.time = patch.time
  }
  if (patch.days !== undefined) {
    const days = Array.isArray(patch.days) ? [...new Set(patch.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : []
    if (!days.length) throw new Error('Pick at least one day.')
    out.days = days
  }
  return out
}

/** The check as a timed trigger, so the schedule's own next-time rules apply (missed mornings are skipped). */
export function morningTrigger(view: MorningCheckView): CronTrigger {
  const [h, m] = view.time.split(':').map(Number)
  return { kind: 'cron', cron: `${m} ${h} * * ${view.days.join(',')}`, timezone: view.zone, missed: 'skip', overlap: 'skip', enabled: true }
}

/** The date (YYYY-MM-DD) of a moment in a time zone: a morning is one a day, however its time is moved. */
export function localDay(at: number, zone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at))
  } catch {
    return new Date(at).toISOString().slice(0, 10)
  }
}

export const morningTiming = (view: MorningCheckView): string => `${view.time}|${view.days.join(',')}|${view.zone}`

export interface MorningContext {
  now: number
  // The project's runs, in any order.
  runs: readonly EmployeeRun[]
  // Questions of the project's tasks.
  questions: readonly EmployeeQuestion[]
  // The pull request of the project's workspace as last read (Workspace.prInfo).
  pr?: { number: number; state: string; url?: string; facts?: PrFacts }
}

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const ms = (iso: string | undefined) => (iso ? Date.parse(iso) || 0 : 0)

/** What is worth the person's morning in one project; empty when nothing is stuck or waiting. */
export function morningFindings(project: Project, ctx: MorningContext): MorningFinding[] {
  if (project.phase === 'closed' || project.archivedAt) return []
  const out: MorningFinding[] = []
  const { now } = ctx
  const latestRun = (taskId: string | undefined) =>
    ctx.runs.filter((r) => r.taskId === taskId).reduce<EmployeeRun | undefined>((a, r) => (!a || ms(r.createdAt) >= ms(a.createdAt) ? r : a), undefined)
  const asking = new Set(ctx.questions.filter((q) => q.state === 'open').map((q) => q.taskId))
  // Parts: running with nothing new for a long time, or stuck (in Needs you already).
  for (const [partId, status] of Object.entries(project.parts ?? {})) {
    const step = [...project.steps].reverse().find((s) => s.kind === 'part' && s.partId === partId)
    if (!step) continue
    const run = latestRun(step.taskId)
    const where = run?.workspaceId ? { workspaceId: run.workspaceId, ...(run.sessionId ? { sessionId: run.sessionId } : {}) } : {}
    if (status.state === 'stuck' && !status.askedReplan) {
      const since = ms(step.endedAt) || ms(run?.endedAt) || ms(step.startedAt)
      out.push({ kind: 'stuck', partId, employeeId: step.employeeId, hours: Math.floor((now - since) / HOUR), failed: true, waiting: true, ...where })
      continue
    }
    if (status.state !== 'running' || step.state !== 'running' || asking.has(step.taskId)) continue
    const last = Math.max(ms(step.startedAt), ms(run?.updatedAt), ms(run?.endedAt))
    if (now - last < STUCK_HOURS * HOUR) continue
    out.push({ kind: 'stuck', partId, employeeId: step.employeeId, hours: Math.floor((now - last) / HOUR), ...(run?.state === 'failed' ? { failed: true as const } : {}), ...where })
  }
  // The pull request: failing or in conflict, else stale.
  const pr = ctx.pr
  const follow = project.follow
  if (pr && pr.state === 'OPEN' && pr.facts && !pr.facts.unreadable) {
    const failing = pr.facts.checks === 'failing'
    const conflict = pr.facts.mergeable === 'conflicts'
    const following = follow?.state === 'following' && follow.number === pr.number ? follow : undefined
    if (failing || conflict) {
      const checks = following?.log.filter((l) => l.kind === 'round').at(-1)?.checks
      out.push({
        kind: 'ci',
        number: pr.number,
        ...(pr.url ? { url: pr.url } : {}),
        failing: failing ? (pr.facts.checksFailing ?? 1) : 0,
        ...(failing && checks?.length ? { checks } : {}),
        ...(conflict ? { conflict: true as const } : {}),
        ...(following ? { following: { employeeId: following.employeeId, round: following.rounds } } : {})
      })
    } else {
      const activity = Math.max(
        ms(project.createdAt),
        ...project.steps.map((s) => Math.max(ms(s.startedAt), ms(s.endedAt))),
        ...(follow?.log ?? []).map((l) => ms(l.at)),
        ...project.notes.map((n) => ms(n.at)),
        ...project.decisions.map((d) => ms(d.at))
      )
      const days = Math.floor((now - activity) / DAY)
      if (days >= STALE_PR_DAYS) out.push({ kind: 'stale-pr', number: pr.number, ...(pr.url ? { url: pr.url } : {}), days })
    }
  }
  // What waits for the person (stuck parts are said above).
  for (const w of project.waits) {
    if (w.kind === 'stuck' || now - ms(w.since) < WAIT_NEWS_MS) continue
    out.push({ kind: 'waiting', wait: w.kind, since: w.since, ...(w.partId ? { partId: w.partId } : {}) })
  }
  for (const q of ctx.questions) {
    if (q.state !== 'open' || now - ms(q.askedAt) < WAIT_NEWS_MS) continue
    out.push({ kind: 'waiting', wait: 'question', since: q.askedAt, employeeId: q.employeeId })
  }
  return out
}
