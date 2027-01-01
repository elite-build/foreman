// Scheduled templates (R-5). A timer, not a daemon: runs happen only while Foreman runs, which needn't mean a window is open
// (headless, or the background service from login: service.ts, `foreman service install`).
// The rules, in the order they matter:
//  - a run is recorded (and flushed to disk) before anything launches, and the next planned time moves on in the same write;
//  - a run that is late is missed and skipped, never replayed;
//  - one run at a time per schedule, and a global cap;
//  - the run is unattended: any approval or question stops it for the human, and unanswered approvals deny;
//  - a duration limit cancels it (time spent waiting for an agent slot doesn't count); two failures in a row pause the schedule;
//  - the schedule is tied to a fingerprint (template text and revision, repo setup, checks, repo MCP config) and pauses when it changes;
//  - after a crash, runs that were in flight are marked uncertain and are never retried;
//  - an outside agent may only propose a schedule (docs/agent-access.md §7): it is saved paused, with nothing approved,
//    and nothing runs, re-pauses or resumes it until the user approves it.
// A schedule may start a flow instead of a template (docs/loops-and-graphs.md): its fingerprint then covers the flow, its
// templates and personas too, the occurrence follows the flow run to its end, and the flow's loop bounds stand in for the
// duration limit.
// Other things that fire on a clock ride this one as `sources` (AI employees' triggers, main/employeeTriggers.ts): each
// is looked at on every tick after the schedules, with the same missed-run grace, and not while Foreman quits.
import { createHash, randomUUID } from 'node:crypto'
import { canRunUnattended } from '../shared/agentCatalog'
import { scheduleFingerprintOfFlow, type FlowFingerprint, type FlowRun } from '../shared/flows'
import { GLOBAL_ACTIVE_CAP, MISSED_GRACE_MS, dueAction, isProposedSchedule, nextRuns, specOf, specProblem } from '../shared/schedule'
import type { AfterRun, Occurrence, Schedule, ScheduleFingerprint, ScheduleRequest, TurnOutcome } from '../shared/types'

/** A fingerprint part: the SHA-256 of the value as JSON (flows.ts makes a flow run's parts the same way). */
export const sha = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')

export interface FingerprintInputs {
  templateBody: string
  templateRev?: string
  setupScript: string
  checks: { name: string; command: string }[]
  // One fingerprint per repo-proposed MCP server.
  mcp: string[]
  // A flow schedule: the flow run's approval as it stands now, which covers its templates, setup, checks (with its script
  // steps' commands), MCP servers, the flow document and its personas. The template fields are then unused.
  flow?: FlowFingerprint
}

export function fingerprintOf(i: FingerprintInputs): ScheduleFingerprint {
  if (i.flow) return scheduleFingerprintOfFlow(i.flow)
  return {
    template: sha({ body: i.templateBody, rev: i.templateRev ?? null }),
    setup: sha(i.setupScript),
    checks: sha(i.checks.map((c) => [c.name, c.command])),
    mcp: sha([...i.mcp].sort())
  }
}

const PART_TEXT: Record<keyof ScheduleFingerprint, string> = {
  flow: 'the flow',
  template: 'the template',
  setup: 'the repo’s setup script',
  checks: 'the repo’s checks',
  mcp: 'the repo’s MCP servers',
  personas: 'its personas'
}

/** The run approval a flow schedule was approved on, as FlowService.begin compares it with what would run now. */
export function flowFingerprintFrom(approved: ScheduleFingerprint): FlowFingerprint {
  return { flow: approved.flow ?? '', templates: approved.template, setup: approved.setup, checks: approved.checks, mcp: approved.mcp, personas: approved.personas ?? '' }
}

/** Which parts differ, in words ("the template and the repo’s checks"). Empty when nothing changed. */
export function changedParts(approved: ScheduleFingerprint, now: ScheduleFingerprint): string[] {
  return (Object.keys(PART_TEXT) as (keyof ScheduleFingerprint)[]).filter((k) => approved[k] !== now[k]).map((k) => PART_TEXT[k])
}

/** "a, b and c". */
export const joinWords = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0] ?? '')

/** The words a refused approval starts with: what the user was shown is not what would be approved now. */
export const SHOWN_CHANGED = 'What you approved has changed; run it again'

/**
 * A caller that was shown a fingerprint (the CLI's preview, a dialog) sends it back with the approval. When it is no longer
 * what the schedule would run, nothing is approved and the error says which parts changed. Without `shown` there is nothing to compare.
 */
export function assertFingerprintShown(shown: ScheduleFingerprint | undefined, now: ScheduleFingerprint): void {
  if (shown === undefined) return
  refuseChangedParts(shown, now, PART_TEXT)
}

/**
 * The one refusal for an approval whose shown fingerprint isn't what would be approved now (a schedule's here, a flow
 * run's in flows.ts): each part that differs, in `words`, after SHOWN_CHANGED. Something shown that isn't an object
 * differs in every part.
 */
export function refuseChangedParts<K extends string>(shown: unknown, now: Partial<Record<K, string>>, words: Record<K, string>): void {
  const seen = (typeof shown === 'object' && shown !== null ? shown : {}) as Partial<Record<K, unknown>>
  const changed = (Object.keys(words) as K[]).filter((k) => seen[k] !== now[k]).map((k) => words[k])
  if (changed.length) throw new Error(`${SHOWN_CHANGED}. Changed: ${joinWords(changed)}.`)
}

export type ScheduleInput = ScheduleRequest

/**
 * What is wrong with a schedule request, or null. Claude only: other agents can't pause for approvals. A flow's steps say
 * their own agents (the caller refuses a flow whose turns aren't on Claude), so a flow schedule needs no model.
 */
export function scheduleProblem(input: ScheduleInput, now = Date.now()): string | null {
  const spec = specProblem(input)
  if (spec) return spec
  if (input.recurrence === 'once' && !nextRuns(input, now, 1).length) return 'Choose a future date and time for a one-time run.'
  const flow = input.flow
  if (Boolean(flow) === Boolean(input.templateId)) return 'A schedule runs a template or a flow: choose one.'
  if (flow && (typeof flow.flowId !== 'string' || !flow.flowId || typeof flow.inputs !== 'object' || flow.inputs === null || Object.values(flow.inputs).some((v) => typeof v !== 'string')))
    return 'Choose the flow to schedule, with a value for each of its inputs.'
  if (!canRunUnattended(input.agent) || (!flow && !input.model.trim())) return 'Scheduled runs are Claude only: other agents can’t pause for approvals.'
  if (!Number.isFinite(input.maxMinutes) || input.maxMinutes < 5 || input.maxMinutes > 480) return 'Pick a maximum duration between 5 minutes and 8 hours.'
  if (!input.baseBranch.trim()) return 'Pick a base branch.'
  if (input.afterRun !== undefined && !AFTER_RUN.includes(input.afterRun)) return 'Pick what happens to the workspace after a run.'
  return null
}

const AFTER_RUN: readonly AfterRun[] = ['keep', 'archive', 'delete-unchanged']

/** What a schedule runs, as stored: the template, or the flow with its inputs. */
function targetFields(input: ScheduleInput): Pick<Schedule, 'templateId' | 'templateName' | 'flow'> {
  if (input.flow) return { flow: { flowId: input.flow.flowId, flowSource: input.flow.flowSource, flowName: input.flow.flowName, inputs: { ...input.flow.inputs } } }
  return { templateId: input.templateId, templateName: input.templateName }
}

/**
 * What a schedule says happens after a completed run, as stored: absent is keep, and the branch choice only goes with
 * archiving. A flow schedule has none: the flow's `[after]` is the one policy for its runs.
 */
function afterRunFields(input: ScheduleInput): Pick<Schedule, 'afterRun' | 'afterRunDeleteBranch'> {
  const afterRun = !input.flow && input.afterRun && input.afterRun !== 'keep' ? input.afterRun : undefined
  return { afterRun, afterRunDeleteBranch: afterRun && input.afterRunDeleteBranch ? true : undefined }
}

export interface ScheduleStore {
  state: { schedules?: Schedule[]; occurrences?: Occurrence[] }
  /** Write everything to disk now (not debounced). */
  flush(): void
}

export interface LaunchHandle {
  /** Called as soon as the run's workspace and chat exist, before its first message can go. */
  created(workspaceId: string, sessionId: string): void
  /** A flow schedule: the run started (written before its first step); the occurrence ends when the run does. */
  flowRun?(runId: string): void
}

export interface ScheduleDeps {
  store: ScheduleStore
  now(): number
  /** The inputs a fingerprint covers, as they stand now; an error when the template is gone. */
  inputs(schedule: Schedule): FingerprintInputs | { error: string }
  /** Create a fresh workspace the way `foreman run` does and wait for its first turn to start. Throws if the run can't start. */
  launch(schedule: Schedule, occurrence: Occurrence, handle: LaunchHandle): Promise<void>
  /** Stop the run's turn (it ends as cancelled); a flow schedule's run is stopped as Stop on the run does. */
  stop(occurrence: Occurrence): Promise<void>
  /**
   * Where the run's turn is for its duration limit: 'waiting' while it waits for an agent slot ("Maximum agents running
   * at once"), when it started once it has (ISO), undefined before either (the workspace is still being made).
   */
  turnStart?(occurrence: Occurrence): 'waiting' | string | undefined
  /** The workspace that carries this occurrence id, if one was created before a crash. */
  workspaceFor?(occurrenceId: string): { workspaceId: string; sessionId?: string } | undefined
  /** A run completed and its schedule archives or deletes the workspace after (`afterRun`); the run's record is already closed. */
  afterRun?(schedule: Schedule, occurrence: Occurrence): void
  changed(): void
  // #1: true while Foreman quits once the running turns finish; nothing new launches (a run due meanwhile is missed, never replayed).
  paused?(): boolean
  // Settles once the inputs can be told (gh's active account is known), so a fingerprint isn't read as changed before then.
  ready?(): Promise<unknown>
  /** The tab's armed usage-limit resume (not a missed one): when it sends. Undefined when none is armed. */
  limitResume?(sessionId: string): { at: number } | undefined
  /** Take the tab's armed usage-limit resume away (the run it was for has ended). */
  cancelLimitResume?(sessionId: string): void
  maxActive?: number
  graceMs?: number
  /**
   * Other things this clock fires (AI employees' triggers, main/employeeTriggers.ts): each is looked at on every tick
   * after the schedules, with the same grace, and not at all while Foreman quits (`paused`).
   */
  sources?: ScheduleSource[]
}

/** Something else the schedule clock drives: it gets the tick's time and the missed-run grace. */
export interface ScheduleSource {
  tick(now: number, graceMs: number): Promise<void>
}

const ACTIVE: Occurrence['state'][] = ['starting', 'running']
const PROPOSED_REFUSAL = 'This schedule was proposed by an outside agent and hasn’t been approved. Review and approve it to let it run, or delete it.'
const FAILING: Occurrence['state'][] = ['failed', 'timed-out', 'needs-you']
// Old runs are history; keep enough to show what happened.
const KEEP_OCCURRENCES = 40
// A look at the fingerprints costs file reads, so do it now and then, not on every tick.
const FINGERPRINT_EVERY_MS = 5 * 60_000
// How a flow run's end closes its occurrence. A stopped run (by you, a loop's bound) ends as stopped.
const RUN_END: Partial<Record<FlowRun['state'], Occurrence['state']>> = { completed: 'completed', failed: 'failed', 'needs-you': 'needs-you', uncertain: 'uncertain', stopped: 'cancelled' }

export class ScheduleService {
  private timer: NodeJS.Timeout | null = null
  private lastFingerprintCheck = 0
  private ticking = false

  constructor(private deps: ScheduleDeps) {}

  get schedules(): Schedule[] {
    return (this.deps.store.state.schedules ??= [])
  }

  get occurrences(): Occurrence[] {
    return (this.deps.store.state.occurrences ??= [])
  }

  private persist(): void {
    this.deps.store.flush()
    this.deps.changed()
  }

  private iso(ms: number): string {
    return new Date(ms).toISOString()
  }

  schedule(id: string): Schedule {
    const found = this.schedules.find((s) => s.id === id)
    if (!found) throw new Error('Schedule not found')
    return found
  }

  /** Occurrences still in flight for a schedule. */
  activeFor(scheduleId: string): Occurrence[] {
    return this.occurrences.filter((o) => o.scheduleId === scheduleId && ACTIVE.includes(o.state))
  }

  // ---- lifecycle ----

  /** Reconcile what a crash left, then start ticking. */
  start(intervalMs = 30_000): void {
    this.reconcile()
    if (this.timer) return
    this.timer = setInterval(() => void this.tick().catch(() => undefined), intervalMs)
    void this.tick().catch(() => undefined)
  }

  stopTimer(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /**
   * Foreman was not running when these were in flight, so nobody knows how far they got: they are "uncertain" and
   * are never retried. Their workspace (if it was made) stays for the human to look at.
   */
  reconcile(): void {
    const now = this.deps.now()
    let any = false
    for (const o of this.occurrences) {
      if (!ACTIVE.includes(o.state)) continue
      o.state = 'uncertain'
      o.endedAt = this.iso(now)
      o.reason = 'Foreman closed while this run was in progress, so it is not known how far it got. It was not retried.'
      const found = this.deps.workspaceFor?.(o.id)
      if (found) {
        o.workspaceId ??= found.workspaceId
        o.sessionId ??= found.sessionId
      }
      any = true
    }
    if (any) this.persist()
  }

  // ---- creating and changing schedules ----

  create(input: ScheduleInput, inputs: FingerprintInputs): Schedule {
    const now = this.deps.now()
    const schedule: Schedule = { ...this.fresh(input), state: 'active', approved: fingerprintOf(inputs), approvedAt: this.iso(now) }
    schedule.nextRunAt = this.nextAfter(schedule, now)
    this.schedules.push(schedule)
    this.persist()
    return schedule
  }

  /**
   * An outside agent's proposal (docs/agent-access.md §7), validated as saving is: kept paused with nothing approved, so
   * it runs nothing until the user approves it (approve(), which records the fingerprint). Never resumed by resume().
   */
  propose(input: ScheduleInput, by: { grantId: string; name: string }): Schedule {
    const schedule: Schedule = {
      ...this.fresh(input),
      state: 'paused',
      pausedKind: 'proposed',
      pausedReason: `Proposed by ${by.name} (outside agent). It runs nothing until you review and approve it.`,
      proposedBy: { grantId: by.grantId, name: by.name }
    }
    this.schedules.push(schedule)
    this.persist()
    return schedule
  }

  /** A new schedule from a request that passes scheduleProblem, before it is approved or proposed. */
  private fresh(input: ScheduleInput): Omit<Schedule, 'state'> {
    const problem = scheduleProblem(input, this.deps.now())
    if (problem) throw new Error(problem)
    const now = this.deps.now()
    return {
      id: randomUUID(),
      ...targetFields(input),
      repoId: input.repoId,
      recurrence: input.recurrence,
      startDate: input.startDate,
      timezone: input.timezone,
      time: input.time,
      model: input.model,
      maxMinutes: input.maxMinutes,
      baseBranch: input.baseBranch.trim(),
      weekdays: [...new Set(input.weekdays)].sort((a, b) => a - b),
      dayOfMonth: input.dayOfMonth,
      ...afterRunFields(input),
      consecutiveFailures: 0,
      createdAt: this.iso(now)
    }
  }

  /** Change the cadence, model or limits. Saving is an approval of what the template is now. */
  update(id: string, input: ScheduleInput, inputs: FingerprintInputs): Schedule {
    const problem = scheduleProblem(input, this.deps.now())
    if (problem) throw new Error(problem)
    const s = this.schedule(id)
    delete s.templateId
    delete s.templateName
    delete s.flow
    Object.assign(s, { ...targetFields(input), repoId: input.repoId, recurrence: input.recurrence, startDate: input.startDate, timezone: input.timezone, time: input.time, model: input.model, maxMinutes: input.maxMinutes, baseBranch: input.baseBranch.trim(), weekdays: [...new Set(input.weekdays)].sort((a, b) => a - b), dayOfMonth: input.dayOfMonth })
    const after = afterRunFields(input)
    for (const key of ['afterRun', 'afterRunDeleteBranch'] as const) {
      if (after[key] === undefined) delete s[key]
      else Object.assign(s, { [key]: after[key] })
    }
    return this.approveWith(s, inputs)
  }

  /** "Re-approve": the schedule runs again, with the template and repo as they are now. */
  approve(id: string, inputs: FingerprintInputs): Schedule {
    return this.approveWith(this.schedule(id), inputs)
  }

  private approveWith(s: Schedule, inputs: FingerprintInputs): Schedule {
    if (s.recurrence === 'once' && !this.nextAfter(s, this.deps.now())) throw new Error('Choose a future date and time to reschedule this one-time run.')
    s.approved = fingerprintOf(inputs)
    s.approvedAt = this.iso(this.deps.now())
    s.state = 'active'
    s.consecutiveFailures = 0
    delete s.pausedReason
    delete s.pausedKind
    delete s.proposedBy
    s.nextRunAt = this.nextAfter(s, this.deps.now())
    this.persist()
    return s
  }

  pause(id: string, reason = 'Paused by you.', kind: Schedule['pausedKind'] = 'user'): void {
    const s = this.schedule(id)
    if (s.state === 'finished') throw new Error('This one-time schedule has finished. Edit it to schedule another run.')
    // A proposal stays one: pausing it as yours would let resume() start what nobody approved.
    if (isProposedSchedule(s)) throw new Error(PROPOSED_REFUSAL)
    s.state = 'paused'
    s.pausedReason = reason
    s.pausedKind = kind
    delete s.nextRunAt
    this.persist()
  }

  /** Resume after a user pause (a pause for changes or failures needs approve()). */
  resume(id: string): void {
    const s = this.schedule(id)
    if (s.state === 'finished') throw new Error('This one-time schedule has finished. Edit it to schedule another run.')
    if (isProposedSchedule(s)) throw new Error(PROPOSED_REFUSAL)
    if (s.pausedKind && s.pausedKind !== 'user') throw new Error('Review and approve this schedule to resume it.')
    const next = this.nextAfter(s, this.deps.now())
    if (s.recurrence === 'once' && !next) throw new Error('Choose a future date and time to reschedule this one-time run.')
    s.state = 'active'
    delete s.pausedReason
    delete s.pausedKind
    s.nextRunAt = next
    this.persist()
  }

  remove(id: string): void {
    if (this.activeFor(id).length) throw new Error('Stop the running schedule first.')
    const state = this.deps.store.state
    state.schedules = this.schedules.filter((s) => s.id !== id)
    state.occurrences = this.occurrences.filter((o) => o.scheduleId !== id)
    this.persist()
  }

  private nextAfter(s: Schedule, after: number): string | undefined {
    const next = nextRuns(specOf(s), after, 1)[0]
    return next === undefined ? undefined : this.iso(next)
  }

  // ---- the clock ----

  /** Look at every schedule against the clock. Safe to call as often as you like. */
  async tick(): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      if (this.deps.ready) await this.deps.ready().catch(() => undefined)
      const now = this.deps.now()
      await this.enforceDurations(now)
      if (now - this.lastFingerprintCheck >= FINGERPRINT_EVERY_MS) {
        this.lastFingerprintCheck = now
        for (const s of this.schedules) if (s.state === 'active' && !isProposedSchedule(s)) this.checkFingerprint(s)
      }
      for (const s of this.deps.paused?.() ? [] : [...this.schedules]) {
        if (s.state !== 'active' || !s.nextRunAt || isProposedSchedule(s)) continue
        const planned = Date.parse(s.nextRunAt)
        const action = dueAction(planned, now, this.deps.graceMs ?? MISSED_GRACE_MS)
        if (action === 'wait') continue
        if (action === 'missed') {
          // Foreman wasn't running (or the clock jumped): skip it, move on, never replay.
          this.skip(s, planned, now, 'Missed: Foreman wasn’t running at the planned time.')
          continue
        }
        this.runDue(s, planned, now)
      }
      if (!this.deps.paused?.()) {
        for (const source of this.deps.sources ?? []) {
          await source.tick(now, this.deps.graceMs ?? MISSED_GRACE_MS).catch((err: unknown) => console.error('Schedule source:', err))
        }
      }
    } finally {
      this.ticking = false
    }
  }

  /** Pause the schedule if what was approved isn't what it would run now. Returns true when it paused. */
  private checkFingerprint(s: Schedule): boolean {
    // Nothing was approved (a proposal): it can't run, and it isn't paused again over it.
    if (!s.approved || isProposedSchedule(s)) return true
    const now = this.deps.inputs(s)
    if ('error' in now) {
      this.pause(s.id, `Paused: ${now.error}`, 'changed')
      return true
    }
    const changed = changedParts(s.approved, fingerprintOf(now))
    if (!changed.length) return false
    this.pause(s.id, `Paused: ${joinWords(changed)} changed. Review and re-approve to resume.`, 'changed')
    return true
  }

  private skip(s: Schedule, planned: number, now: number, reason: string): void {
    this.record({ id: randomUUID(), scheduleId: s.id, plannedAt: this.iso(planned), state: 'skipped', reason, endedAt: this.iso(now) })
    this.advance(s, Math.max(now, planned))
    this.persist()
  }

  private advance(s: Schedule, after: number): void {
    s.nextRunAt = this.nextAfter(s, after)
    if (s.recurrence === 'once' && !s.nextRunAt) s.state = 'finished'
  }

  private record(o: Occurrence): void {
    this.occurrences.push(o)
    // Drop the oldest finished ones beyond the cap.
    const finished = this.occurrences.filter((x) => !ACTIVE.includes(x.state))
    for (const old of finished.slice(0, Math.max(0, finished.length - KEEP_OCCURRENCES))) this.occurrences.splice(this.occurrences.indexOf(old), 1)
  }

  /**
   * M13: Run now: one run of an approved schedule at once, outside its times; its next planned time stays. Refused (with
   * why) while it is a proposal, paused for review, changed since approval, already running, or too many runs are going.
   */
  runNow(id: string): void {
    const s = this.schedule(id)
    if (isProposedSchedule(s)) throw new Error(PROPOSED_REFUSAL)
    if (s.state === 'paused' && s.pausedKind && s.pausedKind !== 'user') throw new Error('Review and approve this schedule to run it.')
    if (this.checkFingerprint(s)) throw new Error('What this schedule runs changed since it was approved. Review and approve it to run it.')
    if (this.activeFor(s.id).length) throw new Error('This schedule is running now.')
    const active = this.occurrences.filter((o) => ACTIVE.includes(o.state)).length
    if (active >= (this.deps.maxActive ?? GLOBAL_ACTIVE_CAP)) throw new Error('Too many scheduled runs are going at once. Try again when one ends.')
    const now = this.deps.now()
    this.launchOccurrence(s, now, now, false)
  }

  private runDue(s: Schedule, planned: number, now: number): void {
    // The fingerprint is checked right before every run, whatever the last look said.
    if (this.checkFingerprint(s)) return
    if (this.activeFor(s.id).length) return this.skip(s, planned, now, 'Skipped: the previous run is still going.')
    const active = this.occurrences.filter((o) => ACTIVE.includes(o.state)).length
    if (active >= (this.deps.maxActive ?? GLOBAL_ACTIVE_CAP)) return this.skip(s, planned, now, 'Skipped: too many scheduled runs are going at once.')
    this.launchOccurrence(s, planned, now, true)
  }

  /** Start one run. `advance`: a planned run moves the schedule on to its next time (Run now leaves it). */
  private launchOccurrence(s: Schedule, planned: number, now: number, advance: boolean): void {
    // Written to disk before anything launches; the next planned time moves on in the same write, so a crash can't run it twice.
    const occurrence: Occurrence = { id: randomUUID(), scheduleId: s.id, plannedAt: this.iso(planned), startedAt: this.iso(now), state: 'starting' }
    this.record(occurrence)
    if (advance) this.advance(s, Math.max(now, planned))
    this.persist()
    // In the background: a slow setup must not hold up the clock for the other schedules.
    void this.deps
      .launch(s, occurrence, {
        created: (workspaceId, sessionId) => {
          occurrence.workspaceId = workspaceId
          occurrence.sessionId = sessionId
          if (occurrence.state === 'starting') occurrence.state = 'running'
          this.persist()
          // Stopped while the workspace was still being made.
          if (!ACTIVE.includes(occurrence.state)) void this.deps.stop(occurrence).catch(() => undefined)
        },
        flowRun: (runId) => {
          occurrence.flowRunId = runId
          if (occurrence.state === 'starting') occurrence.state = 'running'
          this.persist()
          // Stopped before the run's id came back.
          if (!ACTIVE.includes(occurrence.state)) void this.deps.stop(occurrence).catch(() => undefined)
        }
      })
      .catch((err: unknown) => this.finish(occurrence, 'failed', err instanceof Error ? err.message : String(err)))
  }

  private async enforceDurations(now: number): Promise<void> {
    for (const o of [...this.occurrences]) {
      if (!ACTIVE.includes(o.state) || !o.startedAt) continue
      const s = this.schedules.find((x) => x.id === o.scheduleId)
      // A flow's run is bounded by its loops, and its gates wait for a person: no duration limit.
      if (o.flowRunId || s?.flow) continue
      // Waiting for a usage limit's resume, which was checked against this budget when the turn stopped: the wait itself isn't
      // timed out, but a resume that is gone (dismissed, missed while Foreman was closed) leaves nothing to wait for.
      if (o.limitUntil) {
        if (o.sessionId && !this.deps.limitResume?.(o.sessionId)) this.finish(o, 'failed', 'The run was waiting for the usage limit to reset, but its resume was cancelled.')
        continue
      }
      const limit = (s?.maxMinutes ?? 30) * 60_000
      // Counted from launch while the workspace is made, and from the turn's start once it has one: a run waiting for an
      // agent slot hasn't started, so it isn't stopped for the wait.
      const turn = this.deps.turnStart?.(o)
      if (turn === 'waiting') continue
      if (now - Date.parse(turn ?? o.startedAt) < limit) continue
      this.finish(o, 'timed-out', `Stopped after the maximum of ${s?.maxMinutes ?? 30} minutes.`)
      await this.deps.stop(o).catch(() => undefined)
    }
  }

  // ---- what happens while a run is going ----

  private byAgentSession(sessionId: string): Occurrence | undefined {
    return this.occurrences.find((o) => o.sessionId === sessionId && ACTIVE.includes(o.state))
  }

  /** The run's first chat finished a turn. */
  turnEnded(sessionId: string, outcome: TurnOutcome): void {
    const o = this.byAgentSession(sessionId)
    if (!o) return
    if (outcome === 'completed') this.finish(o, 'completed')
    else if (outcome === 'cancelled') this.finish(o, 'cancelled', 'Stopped.')
    else if (outcome === 'error' && this.awaitLimit(o)) return
    else this.finish(o, 'failed', outcome === 'interrupted' ? 'The run was interrupted.' : 'The agent ended with an error.')
  }

  /**
   * The run's turn stopped at a usage limit and its tab has the resume armed (docs/agents.md 7.2): the run waits for it and
   * the resume sends the turn again as the run's own (`resumeRun`), only while the reset falls inside the run's time budget.
   * A schedule's budget is its maximum duration (default 30 minutes), counted from the run's start, as the duration limit
   * counts it between turns; a reset later than that fails the run, saying so. False when no resume is armed (the setting
   * asks first, or the reset time is unknown): the run fails as any error does.
   */
  private awaitLimit(o: Occurrence): boolean {
    const armed = o.sessionId ? this.deps.limitResume?.(o.sessionId) : undefined
    if (!armed || !o.sessionId) return false
    const s = this.schedules.find((x) => x.id === o.scheduleId)
    const budgetEnd = Date.parse(o.startedAt ?? this.iso(this.deps.now())) + (s?.maxMinutes ?? 30) * 60_000
    if (armed.at > budgetEnd) {
      this.deps.cancelLimitResume?.(o.sessionId)
      this.finish(o, 'failed', 'The usage limit resets after this run’s time budget.')
      return true
    }
    o.limitUntil = this.iso(armed.at)
    this.persist()
    return true
  }

  /**
   * The tab's armed resume is sending: when a run waits there on a usage limit, the message is the run's own turn (unattended,
   * as the run started it). False when the run has ended (stopped, timed out): nothing resumes it then.
   */
  resumeRun(sessionId: string): boolean {
    const o = this.byAgentSession(sessionId)
    if (!o?.limitUntil) return false
    delete o.limitUntil
    this.persist()
    return true
  }

  /** The run asked for an approval or a question: it stops here and is left for the human. */
  needsHuman(sessionId: string, what: string): void {
    const o = this.byAgentSession(sessionId)
    if (!o) return
    this.finish(o, 'needs-you', `Stopped: ${what}. Nobody can answer a scheduled run, so it was denied and left for you.`)
  }

  /** A flow schedule's run ended: its occurrence ends the same way, with the run's reason and workspace. */
  flowRunEnded(run: Pick<FlowRun, 'id' | 'state' | 'reason' | 'workspaceId'>): void {
    const o = this.occurrences.find((x) => x.flowRunId === run.id && ACTIVE.includes(x.state))
    if (!o) return
    if (run.workspaceId) o.workspaceId ??= run.workspaceId
    const state = RUN_END[run.state]
    if (state) this.finish(o, state, run.reason)
  }

  /** "Stop" on Home. */
  async stopRun(occurrenceId: string): Promise<void> {
    const o = this.occurrences.find((x) => x.id === occurrenceId)
    if (!o || !ACTIVE.includes(o.state)) return
    this.finish(o, 'cancelled', 'Stopped by you.')
    await this.deps.stop(o).catch(() => undefined)
  }

  /** Close an occurrence and apply what it means for its schedule. */
  private finish(o: Occurrence, state: Occurrence['state'], reason?: string): void {
    if (!ACTIVE.includes(o.state)) return
    o.state = state
    o.endedAt = this.iso(this.deps.now())
    if (reason) o.reason = reason
    if (o.limitUntil) {
      delete o.limitUntil
      if (o.sessionId) this.deps.cancelLimitResume?.(o.sessionId)
    }
    const s = this.schedules.find((x) => x.id === o.scheduleId)
    if (s) {
      if (state === 'completed') s.consecutiveFailures = 0
      else if (FAILING.includes(state)) s.consecutiveFailures += 1
      if (s.consecutiveFailures >= 2 && s.state === 'active') {
        s.state = 'paused'
        s.pausedKind = 'failures'
        s.pausedReason = 'Paused after 2 runs in a row that didn’t finish. Review and re-approve to resume.'
        delete s.nextRunAt
      }
    }
    this.persist()
    // A flow schedule's run applies the flow's own `[after]` (FlowService) to every workspace it made; the schedule adds none.
    if (s && !s.flow && state === 'completed' && s.afterRun && o.workspaceId) this.deps.afterRun?.(s, o)
  }
}
