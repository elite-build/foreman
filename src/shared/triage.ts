// Sorts workspaces by what they need from the user: the sidebar's groups, the
// Home page's queue and the ⌘1–9 order all come from here.
import { AGENTS } from './agents'
import { isFailure } from './checks'
import { baseMovedLabel, openBaseConflicts } from './baseWatch'
import { openCiFailure, unseenReviewCount } from './prWatch'
import { stoppedIn } from './stopSafely'
import { runningStep } from './setupSteps'
import { isBlocker, openReports } from './agentReports'
import { latestReview } from './autoReview'
import { isGitlabWorkspace } from './scm'
import { createT, type PlainKey, type TFunction } from './i18n'
import { DEFAULT_DONE_DAYS } from './board'
import { matchesView, resolveFilter, type ViewId } from './views'
import { laterDue, putAway } from './later'
import { labelsOf, type Label } from './labels'
import { currentLoopBounds, runForWorkspace, type FlowRun } from './flows'
import { needsPerson } from './employeeWork'
import type { AppSnapshot, ApprovalRequest, PullRequestInfo, Session, Workspace, WorkspaceStatus } from './types'

// English unless a caller passes its own `t` (the renderer passes the UI language's; `foreman status` stays English).
const enT = createT('en')

/** Each status's label, as a key: `t(STATUS_LABEL[status])`. */
export const STATUS_LABEL: Record<WorkspaceStatus, PlainKey> = {
  backlog: 'home.board.status.backlog',
  'in-progress': 'home.board.status.in-progress',
  'in-review': 'home.board.status.in-review',
  done: 'home.board.status.done',
  canceled: 'home.board.status.canceled'
}

export type Bucket = 'attention' | 'working' | 'idle' | 'finished'
export type Tone = 'amber' | 'green' | 'red' | 'blue' | 'accent'
// A view (views.ts): the tabs are the views Settings → Appearance → Sidebar & Home turns on.
export type SidebarFilter = ViewId

/** Each group's heading, as a key: `t(BUCKET_LABEL[bucket])`. */
export const BUCKET_LABEL: Record<Bucket, PlainKey> = {
  attention: 'triage.bucket.attention',
  working: 'triage.bucket.working',
  idle: 'triage.bucket.idle',
  finished: 'triage.bucket.finished'
}

export interface RowAction {
  // #2 open-review: the Code review dialog, filled in with what the agent asked to check. resolve-archive: the Archive
  // dialog on the step that failed (Retry this step, Keep workspace).
  kind: 'fix-ci' | 'send-reviews' | 'resolve-base' | 'open-review' | 'resolve-archive'
  label: string
}

export interface Triage {
  ws: Workspace
  bucket: Bucket
  // A short status, coloured by tone ("Approve Bash", "Ready for review").
  label?: string
  tone?: Tone
  // Usually the chat it concerns.
  detail?: string
  // When it entered this state, as near as we know.
  since: string
  // The chat to open for it.
  sessionId?: string
  spinning?: boolean
  // Further facts for the row, shown apart: "Codex · 4m", "Tab 2 completed".
  facts?: string[]
  action?: RowAction
  // Other reasons beyond the one named by the label.
  extra?: number
  // #2: Home's line for an agent's report, in place of the detail ("Tab 2 says it's stuck: …"); the words are the agent's.
  summary?: string
  // #2: the label is what an agent said, not what Foreman knows ("agent says").
  says?: boolean
  // #2: the report a review request row is about (for Dismiss and Open…).
  reportId?: string
  reportText?: string
  // #11 (via #3): a tab waiting out a usage limit with one resume armed ("Resumes at 14:30 · usage limit").
  limitResume?: { sessionId: string; resetAt: string }
  // #17: the auto review this row is about (Home words it, and offers Dismiss or Review again…).
  autoReviewId?: string
  // Save for later: its day has come (Home offers Dismiss and Later again; opening it takes it out of Later).
  laterBack?: boolean
  // The label names the employee whose run the workspace is ("Ada asks"), so the row doesn't name it again.
  namesEmployee?: boolean
}

export interface TriageInput {
  snapshot: AppSnapshot
  approvals: ApprovalRequest[]
  unread: Record<string, true>
  unreadSessions: Record<string, true>
  // For elapsed times; defaults to the current time.
  now?: number
  // Pull request number per workspace, overriding what the workspace itself remembers.
  prs?: Record<string, number>
  // The language for labels and facts; English when absent (main, the CLI, tests).
  t?: TFunction
}

export interface SidebarView {
  repo: string | null
  filter: SidebarFilter
  query: string
  showFinished: boolean
  // Groups folded under their heading (remembered): buckets, compareFoldKey for a comparison's and repoFoldKey for a
  // repository's; see foldedBuckets for when they apply.
  folded?: string[]
  // How the sidebar's Work list groups its workspaces: by repository (the default), by state (needs you, working…) or by label.
  groupBy?: SidebarGroupBy
  // Only the workspaces with this label (its id), in Work; ignored when that label no longer exists. Only the sidebar's list reads it.
  label?: string | null
}

export type SidebarGroupBy = 'repository' | 'state' | 'label'

function approvalLabel(approval: ApprovalRequest, t: TFunction): string {
  if (approval.kind === 'plan') return t('triage.approval.plan')
  if (approval.kind === 'question') return t('triage.approval.question')
  if (approval.kind === 'gate') return t('triage.flow.gate', { step: approval.step })
  if (approval.kind === 'pick') return t('triage.flow.pick', { step: approval.step })
  return t('triage.approval.tool', { tool: approval.toolName })
}

/** Everything a reason looks at for one workspace. */
export interface ReasonContext {
  ws: Workspace
  // Its chats, oldest first (open ones and closed ones).
  sessions: Session[]
  input: TriageInput
  title(sessionId: string | undefined): string | undefined
}

export interface ReasonHit {
  label: string
  tone: Tone
  detail?: string
  sessionId?: string
  // A button the row offers for this reason, besides opening the workspace.
  action?: RowAction
  facts?: string[]
  summary?: string
  says?: boolean
  reportId?: string
  reportText?: string
  autoReviewId?: string
  namesEmployee?: boolean
}

export interface Reason {
  id: string
  // A hit when this reason applies to the workspace.
  find(ctx: ReasonContext): ReasonHit | null
}

const none = (): null => null

/**
 * Why a workspace needs the user, most urgent first: the first hit names the
 * row and the rest only count as extras. Later batches fill in the placeholders
 * (and may add reasons) without touching triageOne.
 * #2: an agent's own needs-input / stuck comes right after live approvals (both are
 * direct asks of the user, and it outlives the turn); a review request comes last,
 * because it only asks for a look and nothing is blocked on it.
 */
export const REASONS: Reason[] = [
  {
    // An archive stopped before deleting anything. First: the user meant this workspace to go, and it's waiting on them.
    id: 'archive-stopped',
    find: ({ ws, input }) => {
      if (!ws.archiveStopped) return null
      const t = input.t ?? enT
      return {
        label: t('triage.archiveStopped'),
        tone: 'red',
        detail: t(ws.archiveStopped.step === 'checkpoint' ? 'triage.archiveStopped.checkpoint' : 'triage.archiveStopped.script'),
        action: { kind: 'resolve-archive', label: t('triage.action.resolveArchive') }
      }
    }
  },
  {
    id: 'approvals',
    find: ({ sessions, input, title }) => {
      const waiting = input.approvals.filter((a) => sessions.some((s) => s.id === a.sessionId))
      if (!waiting.length) return null
      const t = input.t ?? enT
      const label = waiting.length > 1 ? t('triage.approval.many', { count: waiting.length }) : approvalLabel(waiting[0], t)
      return { label, tone: 'amber', detail: title(waiting[0].sessionId), sessionId: waiting[0].sessionId }
    }
  },
  {
    // A flow run stopped for the human (an unattended turn asked for something) or failed, until something else happens
    // in the workspace. A run waiting at a gate is the approvals row above ("Waiting for you · step").
    id: 'flow-run',
    find: ({ ws, sessions, input }) => {
      const run = settledRun(input.snapshot.flowRuns, ws.id, sessions)
      if (!run || (run.state !== 'needs-you' && run.state !== 'failed')) return null
      const t = input.t ?? enT
      const sessionId = run.steps.filter((s) => s.sessionId).at(-1)?.sessionId
      return { label: t(run.state === 'needs-you' ? 'triage.flow.needsYou' : 'triage.flow.failed'), tone: run.state === 'needs-you' ? 'amber' : 'red', detail: run.reason, sessionId }
    }
  },
  {
    // docs/ai-employees.md §6.6: an AI employee's run stopped for a person (an approval it asked for was denied, or Foreman
    // closed while it ran): its task waits until someone retries or cancels it. Shown on the workspace of its latest run.
    id: 'employee-task',
    find: ({ ws, input }) => {
      const by = ws.startedBy?.via === 'employee' ? ws.startedBy : undefined
      if (!by) return null
      const task = input.snapshot.employeeWork?.[by.orgId]?.tasks.find((x) => x.id === by.taskId && needsPerson(x))
      if (!task) return null
      const latest = input.snapshot.workspaces
        .filter((w) => w.startedBy?.via === 'employee' && w.startedBy.taskId === by.taskId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
      if (latest && latest.id !== ws.id) return null
      const t = input.t ?? enT
      // A question (ask_person) is said as the employee's: "Ada asks · Which day does 2.4 launch?".
      const question = task.question?.question.split(/\r?\n/).map((l) => l.trim()).find(Boolean)
      const name = input.snapshot.employees?.[by.orgId]?.employees.find((e) => e.id === by.employeeId)?.name
      if (question && name) return { label: t('triage.employee.asks', { name }), tone: 'amber', detail: question, namesEmployee: true }
      return { label: t('triage.employee.needsYou'), tone: 'amber', detail: question ?? task.reason }
    }
  },
  {
    // #2: an agent ran `foreman report needs-input` or `stuck`. It stays after the turn ends, until the user replies in that tab or dismisses it.
    id: 'agent-report',
    find: ({ sessions, input, ws }) => {
      const open = sessions.filter((s) => !s.closedAt)
      const report = openReports(ws.agentReports)
        .filter((r) => isBlocker(r.kind) && (!r.sessionId || open.some((s) => s.id === r.sessionId)))
        .sort((a, b) => a.at.localeCompare(b.at))[0]
      if (!report) return null
      const t = input.t ?? enT
      const session = open.find((s) => s.id === report.sessionId)
      const tab = session ? t('attention.event.tab', { n: open.indexOf(session) + 1 }) : undefined
      const quote = report.text ? t('triage.quote', { text: report.text }) : ''
      const stuck = report.kind === 'stuck'
      const facts: string[] = []
      if (stuck && session) facts.push(AGENTS[session.agent].label)
      else if (session?.lastTurn && report.turnId && session.turnId !== report.turnId && session.lastTurn.turnId === report.turnId) facts.push(t('triage.report.turnEnded', { age: elapsed(session.lastTurn.endedAt, input.now ?? Date.now(), t) }))
      if (!tab) facts.push(t('triage.report.noTab'))
      return {
        label: stuck ? t('triage.report.stuck') : t('triage.report.needsInput'),
        tone: stuck ? 'red' : 'amber',
        detail: tab ? t('triage.report.saysTab', { tab }) : t('triage.report.saysWorkspace'),
        summary: tab ? (stuck ? (quote ? t('triage.report.stuckQuote', { tab, quote }) : t('triage.report.stuckSummary', { tab })) : quote ? t('triage.report.tabQuote', { tab, quote }) : tab) : quote || undefined,
        facts,
        says: true,
        sessionId: session?.id
      }
    }
  },
  {
    id: 'sensitive',
    find: ({ ws, sessions, input }) => {
      const t = input.t ?? enT
      const alerts = (ws.alerts ?? []).filter((a) => sessions.some((s) => s.id === a.sessionId))
      if (!alerts.length) return null
      const changed = alerts.filter((a) => !a.unavailable)
      const files = [...new Set(changed.flatMap((a) => a.files))]
      const sessionId = alerts[alerts.length - 1].sessionId
      if (!changed.length) return { label: t('triage.sensitive.unavailable'), tone: 'amber', sessionId }
      return { label: t('triage.sensitive.changed'), tone: 'red', detail: files.length > 2 ? `${files.slice(0, 2).join(', ')} +${files.length - 2}` : files.join(', '), sessionId }
    }
  },
  {
    id: 'checks-failed',
    find: ({ ws, input }) => {
      // A failure recorded against files that have since changed isn't news; the checks row says "stale".
      if (!ws.checks || ws.checks.running || ws.checks.stale) return null
      const failed = ws.checks.results.filter(isFailure)
      if (!failed.length) return null
      return { label: (input.t ?? enT)('triage.checksFailed'), tone: 'red', detail: failed.map((r) => r.name).join(', ') }
    }
  },
  {
    id: 'ci-failed',
    find: ({ ws, input }) => {
      const failure = openCiFailure(ws.prWatch?.ci)
      if (!failure) return null
      const t = input.t ?? enT
      return { label: t('attention.event.ciFailed'), tone: 'red', detail: failure.checks.length > 2 ? `${failure.checks.slice(0, 2).join(', ')} +${failure.checks.length - 2}` : failure.checks.join(', '), action: { kind: 'fix-ci', label: t('triage.action.fixCi') } }
    }
  },
  {
    id: 'review-comments',
    find: ({ ws, input }) => {
      const n = unseenReviewCount(ws.prWatch?.reviews)
      if (!n) return null
      const t = input.t ?? enT
      return { label: t('triage.reviewComments', { count: n }), tone: 'amber', action: { kind: 'send-reviews', label: t('triage.action.sendReviews') } }
    }
  },
  {
    id: 'base-moved',
    find: ({ ws, input }) => {
      const open = openBaseConflicts(ws.baseWatch)
      if (!open) return null
      const t = input.t ?? enT
      const files = open.conflicts.length > 2 ? `${open.conflicts.slice(0, 2).join(', ')} +${open.conflicts.length - 2}` : open.conflicts.join(', ')
      return {
        label: baseMovedLabel(open.conflicts.length, t),
        tone: 'amber',
        detail: `${files}${open.untested ? ` · ${t('triage.baseMoved.untested')}` : ''}`,
        action: { kind: 'resolve-base', label: t('triage.action.resolveBase') }
      }
    }
  },
  {
    id: 'turn-outcome',
    find: ({ ws, sessions, input }) => {
      // #1: turns a quit or crash stopped are one line on Home ("Review and retry…"), not an alert per tab.
      const reviewed = new Set(stoppedIn(input.snapshot.stopRecord, ws.id).map((t) => t.turnId))
      // #11: a usage-limit failure with a resume armed for it has been dealt with; the row says when it resumes instead.
      const failed = sessions.find(
        (s) => !s.closedAt && s.status === 'idle' && !s.lastTurn?.restartedBy && (s.lastTurn?.outcome === 'error' || s.lastTurn?.outcome === 'interrupted' || s.lastTurn?.outcome === 'limit') && !reviewed.has(s.lastTurn.turnId ?? '') && !armedResume(s)
      )
      if (!failed) return null
      const t = input.t ?? enT
      return {
        label: failed.lastTurn?.outcome === 'interrupted' ? t('attention.event.turn.interrupted') : t('attention.event.turn.error'),
        tone: 'red',
        detail: failed.title,
        sessionId: failed.id
      }
    }
  },
  {
    id: 'held-message',
    find: ({ ws, input }) => {
      if (ws.state !== 'setup-failed' || !ws.heldMessage) return null
      return { label: (input.t ?? enT)('triage.heldMessage'), tone: 'red', sessionId: ws.heldMessage.sessionId }
    }
  },
  {
    // #2: `foreman review`. Only this row: nothing pops up and no reviewer starts until the user opens it and presses Start.
    id: 'review-request',
    find: ({ sessions, ws, input }) => {
      const open = sessions.filter((s) => !s.closedAt)
      const request = openReports(ws.agentReports).filter((r) => r.kind === 'review' && (!r.sessionId || open.some((s) => s.id === r.sessionId)))[0]
      if (!request) return null
      const t = input.t ?? enT
      const session = open.find((s) => s.id === request.sessionId)
      const tab = session ? t('attention.event.tab', { n: open.indexOf(session) + 1 }) : undefined
      return {
        label: t('triage.reviewRequest.label'),
        tone: 'accent',
        detail: tab,
        summary: request.text ? t('triage.reviewRequest.summaryQuote', { quote: t('triage.quote', { text: request.text }) }) : t('triage.reviewRequest.summary'),
        facts: tab ? [tab] : [t('triage.report.noTab')],
        sessionId: session?.id ?? open[0]?.id,
        action: { kind: 'open-review', label: t('triage.action.openReview') },
        reportId: request.id,
        reportText: request.text
      }
    }
  },
  {
    // #17: an auto review's opinion (or why it stopped), until dismissed or replaced by the next one. A Home reason,
    // nothing more: Open goes to the read-only reviewer tab, and nothing reaches the worker from here.
    id: 'auto-review',
    find: ({ ws, sessions, input }) => {
      const review = latestReview(ws)
      if (!review || review.dismissed || review.state === 'running') return null
      const t = input.t ?? enT
      const reviewer = sessions.find((s) => s.id === review.reviewerSessionId && !s.closedAt)
      if (review.state === 'ready') {
        if (!reviewer) return null
        const count = review.findings ? t('triage.autoReview.findings', { count: review.findings.length }) : t('triage.autoReview.findingsUnknown')
        return { label: t('triage.autoReview.ready'), tone: 'accent', detail: review.stale ? t('triage.autoReview.stale') : count, sessionId: reviewer.id, autoReviewId: review.id }
      }
      return { label: t('triage.autoReview.stopped'), tone: 'amber', detail: review.reason, sessionId: reviewer?.id, autoReviewId: review.id }
    }
  }
]

/**
 * The workspace's latest flow run once it ended, while nothing has happened in the workspace since: no turn that isn't
 * one of the run's own has ended after it, and none is running.
 */
function settledRun(runs: readonly FlowRun[] | undefined, workspaceId: string, sessions: Session[]): FlowRun | undefined {
  const run = runForWorkspace(runs, workspaceId)
  if (!run?.endedAt || run.state === 'completed' || run.state === 'starting' || run.state === 'running' || run.state === 'waiting') return undefined
  const own = new Set(run.steps.map((s) => s.turnId).filter(Boolean))
  const since = sessions.some((s) => (s.turnId && !own.has(s.turnId)) || (s.lastTurn?.turnId && !own.has(s.lastTurn.turnId) && s.lastTurn.endedAt > run.endedAt!))
  return since ? undefined : run
}

/** "Flow: Fix until green · fix · 2/4": the run, its step, and the iteration of the loop spanning it (with its bound). */
export function flowRunLabel(run: FlowRun, t: TFunction = enT): string {
  const step = run.current?.step ?? ''
  const loop = currentLoopBounds(run)[0]
  if (loop?.maxIterations) return t('triage.flow.runningLoop', { name: run.flow.name, step, iteration: loop.iteration, max: loop.maxIterations })
  return t('triage.flow.running', { name: run.flow.name, step })
}

/** #11: the tab has a usage-limit resume armed that hasn't been missed. */
const armedResume = (s: Session): boolean => Boolean(s.limitResume && !s.limitResume.missed)

/** "4m", "1h 5m": whole minutes, at least one. */
export function elapsed(fromIso: string, now: number, t: TFunction = enT): string {
  const minutes = Math.max(1, Math.floor((now - new Date(fromIso).getTime()) / 60_000))
  return minutes < 60 ? t('triage.elapsed.minutes', { minutes }) : t('triage.elapsed.hours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
}

/** What is running in a workspace: "Codex · 4m", or "2 tabs running · longest 9m". */
export function runningFact(running: Session[], now: number, t: TFunction = enT): string | undefined {
  const timed = running.filter((s) => s.turnStartedAt)
  if (!running.length) return undefined
  if (running.length === 1) {
    const [only] = running
    return only.turnStartedAt ? `${AGENTS[only.agent].label} · ${elapsed(only.turnStartedAt, now, t)}` : AGENTS[only.agent].label
  }
  const oldest = timed.map((s) => s.turnStartedAt!).sort()[0]
  const tabs = t('triage.running.tabs', { count: running.length })
  return oldest ? `${tabs} · ${t('triage.running.longest', { age: elapsed(oldest, now, t) })}` : tabs
}

/** Separate facts about a chat's last turn: "Tab 2 completed", "this turn +120 −8", "PR #42" ("MR !42" on GitLab, G2). */
export function finishedFacts(tab: number, last: NonNullable<Session['lastTurn']>, pr?: number, prState?: PullRequestInfo['state'], gitlab = false, t: TFunction = enT): string[] {
  const facts = [t(last.outcome === 'limit' ? 'triage.finished.limit' : `triage.finished.${last.outcome}`, { n: tab })]
  if (last.additions !== undefined && last.deletions !== undefined) facts.push(t('triage.finished.delta', { additions: last.additions, deletions: last.deletions }))
  if (pr !== undefined) {
    const ref = gitlab ? t('attention.pr.ref.gitlab', { number: pr }) : t('attention.pr.ref.github', { number: pr })
    facts.push(prState === 'MERGED' ? t('attention.event.prMerged', { ref }) : prState === 'CLOSED' ? t('triage.finished.prClosed', { ref }) : ref)
  }
  return facts
}

function triageOne(ws: Workspace, sessions: Session[], input: TriageInput): Triage {
  const last = sessions.map((s) => s.lastActivityAt ?? '').sort().at(-1) || ws.createdAt
  const title = (id: string | undefined) => sessions.find((s) => s.id === id)?.title
  const now = input.now ?? Date.now()
  const t = input.t ?? enT
  const tabNumber = (id: string) => sessions.filter((s) => !s.closedAt).findIndex((s) => s.id === id) + 1
  const factsFor = (sessionId: string | undefined): string[] | undefined => {
    const session = sessions.find((s) => s.id === sessionId)
    if (!session?.lastTurn || !tabNumber(session.id)) return undefined
    const number = input.prs?.[ws.id] ?? ws.prInfo?.number ?? ws.pullRequest?.number
    const gitlab = number !== undefined && isGitlabWorkspace(ws, input.snapshot.repos?.find((r) => r.id === ws.repoId), input.snapshot.settings?.gitlabHosts ?? [])
    return finishedFacts(tabNumber(session.id), session.lastTurn, number, ws.prInfo?.number === number ? ws.prInfo?.state : undefined, gitlab, t)
  }
  switch (ws.state) {
    case 'creating':
      return { ws, bucket: 'working', label: t('triage.creating'), since: ws.createdAt, spinning: true }
    case 'setting-up': {
      // O19: which step, when setup has several ("Seed DB, step 2 of 3").
      const step = runningStep(ws.setupRun)
      const detail = step && step.total > 1 ? t('triage.setupStep', { name: step.name, index: step.index + 1, total: step.total }) : undefined
      return { ws, bucket: 'working', label: t('triage.settingUp'), detail, since: ws.createdAt, spinning: true }
    }
    case 'history':
      return { ws, bucket: 'idle', label: t('triage.history'), detail: ws.provenance ? t('triage.importedFrom', { machine: ws.provenance.sourceMachine }) : undefined, since: ws.provenance?.importedAt ?? ws.createdAt }
    case 'error':
      return { ws, bucket: 'attention', tone: 'red', label: t('triage.failedToCreate'), detail: ws.error, since: ws.createdAt }
  }
  const ctx: ReasonContext = { ws, sessions, input, title }
  const hits = REASONS.flatMap((r) => r.find(ctx) ?? [])
  if (hits.length) {
    const [first, ...extra] = hits
    return { ws, bucket: 'attention', ...first, since: last, extra: extra.length || undefined }
  }
  // A flow run at work (a turn or a check run): with the working ones, saying the flow, its step and the iteration.
  const flowRun = runForWorkspace(input.snapshot.flowRuns, ws.id)
  if (flowRun && (flowRun.state === 'running' || flowRun.state === 'starting')) {
    const at = flowRun.steps.at(-1)
    return { ws, bucket: 'working', tone: 'blue', label: flowRunLabel(flowRun, t), detail: title(at?.sessionId), since: at?.startedAt ?? flowRun.startedAt, sessionId: at?.sessionId, spinning: true }
  }
  if (flowRun?.state === 'waiting') return { ws, bucket: 'attention', tone: 'amber', label: t(flowRun.steps.at(-1)?.kind === 'pick' ? 'triage.flow.pick' : 'triage.flow.gate', { step: flowRun.current?.step ?? '' }), since: flowRun.steps.at(-1)?.startedAt ?? last, sessionId: flowRun.steps.at(-1)?.sessionId }
  const running = sessions.filter((s) => s.status === 'running')
  if (running.length) {
    // #17: only an auto reviewer at work reads "Reviewing · auto review · read-only".
    const reviewing = running.every((s) => s.autoReview) ? running[0].autoReview : undefined
    if (reviewing) {
      return { ws, bucket: 'working', tone: 'blue', label: t('triage.reviewing'), detail: t('triage.reviewing.detail'), since: last, sessionId: running[0].id, spinning: true, facts: [runningFact(running, now, t)].filter((f): f is string => Boolean(f)), autoReviewId: reviewing.reviewId }
    }
    const label = running.length > 1 ? t('triage.agentsWorking', { count: running.length }) : t('triage.working')
    const facts = [runningFact(running, now, t)].filter((f): f is string => Boolean(f))
    return { ws, bucket: 'working', tone: 'blue', label, detail: title(running[0].id), since: last, sessionId: running[0].id, spinning: true, facts }
  }
  // A turn waiting for an agent slot ("Maximum agents running at once"): on its way, so with the working ones, but not spinning.
  const queued = sessions.find((s) => !s.closedAt && s.waitingForSlot)
  if (queued) return { ws, bucket: 'working', label: t('triage.queued'), detail: title(queued.id), since: queued.waitingForSlot!, sessionId: queued.id }
  if (ws.state === 'setup-failed') return { ws, bucket: 'attention', tone: 'red', label: t('triage.setupFailed'), since: last }
  if (input.unread[ws.id]) {
    const sessionId = sessions.find((s) => input.unreadSessions[s.id])?.id
    return { ws, bucket: 'attention', tone: 'green', label: t('triage.readyForReview'), detail: title(sessionId), since: last, sessionId, facts: factsFor(sessionId) }
  }
  // Save for later: back on its day, and waiting on you until it's opened, dismissed or put away again.
  if (laterDue(ws, now)) return { ws, bucket: 'attention', tone: 'blue', label: t('triage.later.back'), since: ws.later!.until!, laterBack: true }
  // #1: "Stopped when Foreman quit · 2 tabs" until they're retried or dismissed from Home's review.
  const stopped = stoppedIn(input.snapshot.stopRecord, ws.id)
  if (stopped.length) {
    const label = stopped.every((s) => s.cause === 'quit') ? t('triage.stopped.quit') : t('triage.stopped.closed')
    return { ws, bucket: 'idle', label, since: last, sessionId: stopped[0].sessionId, facts: [t('triage.tabs', { count: stopped.length })] }
  }
  // #11, docs/agents.md 7.2: "Waiting · resumes at 14:30" while one resume is armed: the chat needs nothing from you until
  // then, so it is never in Needs you and has no bucket of its own (a missed one is on Home's Scheduled card).
  const armed = sessions.find((s) => !s.closedAt && armedResume(s))
  if (armed?.limitResume) {
    const at = new Date(armed.limitResume.resetAt)
    const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
    return { ws, bucket: 'idle', label: t('attention.limit.waiting', { time }), detail: t('attention.limit.usageLimit'), since: last, sessionId: armed.id, limitResume: { sessionId: armed.id, resetAt: armed.limitResume.resetAt } }
  }
  // A flow run that was stopped (by you, a bound, or Foreman closing): idle, with why, until something else happens here.
  const ended = settledRun(input.snapshot.flowRuns, ws.id, sessions)
  if (ended && ended.state !== 'needs-you' && ended.state !== 'failed') return { ws, bucket: 'idle', label: t('triage.flow.stopped'), detail: ended.reason, since: ended.endedAt!, sessionId: ended.steps.filter((s) => s.sessionId).at(-1)?.sessionId }
  if (ws.status === 'done' || ws.status === 'canceled') {
    const latest = sessions.filter((s) => s.lastTurn).sort((a, b) => (b.lastTurn!.endedAt).localeCompare(a.lastTurn!.endedAt))[0]
    return { ws, bucket: 'finished', label: t(STATUS_LABEL[ws.status]), since: last, facts: factsFor(latest?.id) }
  }
  const label = ws.status && ws.status !== 'in-progress' ? t(STATUS_LABEL[ws.status]) : undefined
  return { ws, bucket: 'idle', label, since: last }
}

/** Every live workspace (of one repo, or all), triaged. */
export function triageAll(input: TriageInput, repoId: string | null): Triage[] {
  const sessions = new Map<string, Session[]>()
  for (const s of input.snapshot.sessions) sessions.set(s.workspaceId, [...(sessions.get(s.workspaceId) ?? []), s])
  return input.snapshot.workspaces
    .filter((w) => w.state !== 'archived' && (!repoId || w.repoId === repoId))
    .map((w) => triageOne(w, sessions.get(w.id) ?? [], input))
}

/**
 * The workspaces projects started in a channel work in (docs/ai-employees.md §15): each project's shared workspace, and
 * any other its open tasks' runs made. They belong to the channel, so the workspace lists leave them out (listsWorkspace).
 * A workspace handed to the program manager ("Hand to Priya…") was the person's own, so it isn't one.
 */
export function projectWorkspaceIds(snapshot: Pick<AppSnapshot, 'workspaces' | 'projects' | 'employeeWork'>): Set<string> {
  const ids = new Set<string>()
  for (const project of Object.values(snapshot.projects ?? {}).flat()) {
    if (project.workspaceId && project.workspaceId !== project.fromWorkspaceId) ids.add(project.workspaceId)
  }
  const tasks = new Set(Object.values(snapshot.employeeWork ?? {}).flatMap((w) => w.tasks.filter((t) => t.project).map((t) => t.id)))
  for (const w of snapshot.workspaces) if (w.startedBy?.via === 'employee' && tasks.has(w.startedBy.taskId)) ids.add(w.id)
  return ids
}

/**
 * Whether a workspace list shows a row: a project's workspace only while one of its chats waits on an approval, which only
 * that chat can give, or while a chat the person started there (no employee run's: Session.employeeRun) is running or
 * waiting for a slot, finished unread, or failed: that is their own work, whichever chat the row's words are about (an
 * employee's run there is always its first chat). The rest is its channel's: "Ready for review" after each run, and what
 * the project waits on (her questions, a part to accept, a task that couldn't finish), which the channel lists as its waits.
 */
export function listsWorkspace(
  t: Triage,
  projectIds: ReadonlySet<string>,
  input: Pick<TriageInput, 'approvals' | 'unreadSessions'> & { snapshot: Pick<AppSnapshot, 'sessions'> }
): boolean {
  if (!projectIds.has(t.ws.id)) return true
  if (t.bucket === 'attention' && t.sessionId && input.approvals.some((a) => a.sessionId === t.sessionId)) return true
  if (t.bucket !== 'working' && t.bucket !== 'attention') return false
  return input.snapshot.sessions.some(
    (s) =>
      s.workspaceId === t.ws.id &&
      !s.employeeRun &&
      !s.closedAt &&
      (s.status === 'running' || Boolean(s.waitingForSlot) || Boolean(input.unreadSessions[s.id]) || s.lastTurn?.outcome === 'error' || s.lastTurn?.outcome === 'interrupted')
  )
}

/** Waiting longest first, so nothing sits forgotten at the bottom. */
export function oldestFirst(items: Triage[]): Triage[] {
  return items.slice().sort((a, b) => a.since.localeCompare(b.since))
}

function sortBucket(items: Triage[], bucket: Bucket): Triage[] {
  if (bucket === 'attention') return oldestFirst(items)
  // Pinned first; otherwise creation order, so rows don't jump around.
  return items.slice().sort((a, b) => Number(Boolean(b.ws.pinned)) - Number(Boolean(a.ws.pinned)))
}

const BUCKETS: Bucket[] = ['attention', 'working', 'idle', 'finished']

/** A repo filter that still points at a repository. */
export function liveRepo(snapshot: AppSnapshot, repoId: string | null): string | null {
  return repoId && snapshot.repos.some((r) => r.id === repoId) ? repoId : null
}

/**
 * Workspaces started together by Compare, or made by one flow run (its workspace steps), as triaged rows (two or more
 * still live). A flow run's group names the flow in `flow`; a comparison's, the prompt.
 */
export interface CompareSection {
  id: string
  prompt: string
  // A flow run's workspaces: the flow's name.
  flow?: string
  items: Triage[]
}

// `flowsOn`: a flow run's workspaces are grouped only while Flows are on; off, nothing of flows shows, so they are plain rows.
function compareSections(items: Triage[], flowRuns: readonly FlowRun[] | undefined, flowsOn: boolean): CompareSection[] {
  const byId = new Map<string, CompareSection>()
  for (const t of items) {
    const runId = flowsOn ? t.ws.flowRun?.runId : undefined
    const id = t.ws.compareId ?? (runId ? `flow:${runId}` : undefined)
    if (!id) continue
    const flow = !t.ws.compareId && runId ? (flowRuns?.find((r) => r.id === runId)?.flow.name ?? '') : undefined
    const section = byId.get(id) ?? { id, prompt: t.ws.compare?.prompt ?? '', ...(flow !== undefined ? { flow } : {}), items: [] }
    section.items.push(t)
    byId.set(id, section)
  }
  return [...byId.values()].filter((c) => c.items.length > 1)
}

/**
 * What a workspace is for, as its row says it: an employee's run, its task's title; otherwise the title of its first chat
 * that has one (written from the first message, or as the person renamed it). Absent until a chat has a title; the row
 * then shows the workspace's name, which is its branch's.
 */
export function workspacePurpose(ws: Workspace, sessions: readonly Pick<Session, 'id' | 'workspaceId' | 'title'>[]): { text: string; sessionId?: string } | undefined {
  if (ws.startedBy?.via === 'employee' && ws.startedBy.title.trim()) return { text: ws.startedBy.title.trim() }
  const chat = sessions.find((s) => s.workspaceId === ws.id && s.title?.trim())
  return chat ? { text: chat.title!.trim(), sessionId: chat.id } : undefined
}

/** Find's match: the workspace's purpose, name or branch. `query` is lower case. */
export function matchesWorkspace(ws: Workspace, sessions: readonly Pick<Session, 'id' | 'workspaceId' | 'title'>[], query: string): boolean {
  return [workspacePurpose(ws, sessions)?.text, ws.name, ws.branch].some((v) => v?.toLowerCase().includes(query))
}

/** The sidebar's groups, in display order. Finished workspaces are only counted unless shown. Compare members sit in their own group. */
export function sidebarGroups(
  input: TriageInput,
  view: SidebarView
): { groups: { bucket: Bucket; items: Triage[] }[]; compares: CompareSection[]; hiddenFinished: number } {
  const query = view.query.trim().toLowerCase()
  const projectIds = projectWorkspaceIds(input.snapshot)
  let items = triageAll(input, liveRepo(input.snapshot, view.repo)).filter((t) => listsWorkspace(t, projectIds, input))
  if (query) items = items.filter((t) => matchesWorkspace(t.ws, input.snapshot.sessions, query))
  const settings = input.snapshot.settings as Partial<AppSnapshot['settings']> | undefined
  const filter = resolveFilter(view.filter, settings?.views)
  const opts = { now: input.now ?? Date.now(), doneDays: settings?.homeDoneDays || DEFAULT_DONE_DAYS }
  // Put away for later: only the Later view and a search show it until its day.
  if (filter !== 'later' && !query) items = items.filter((t) => !putAway(t, opts.now))
  if (filter !== 'all') items = items.filter((t) => matchesView(filter, t, opts))
  const labelId = liveLabel(input, view)
  if (labelId) items = items.filter((t) => t.ws.labels?.includes(labelId))
  const compares = compareSections(items, input.snapshot.flowRuns, Boolean(settings?.flows))
  const grouped = new Set(compares.flatMap((c) => c.items.map((t) => t.ws.id)))
  const plain = items.filter((t) => !grouped.has(t.ws.id))
  // Any view but All shows what it holds, finished or not.
  const showFinished = view.showFinished || filter !== 'all' || Boolean(query) || Boolean(labelId)
  const groups = BUCKETS.filter((bucket) => showFinished || bucket !== 'finished')
    .map((bucket) => ({ bucket, items: sortBucket(plain.filter((t) => t.bucket === bucket), bucket) }))
    .filter((g) => g.items.length > 0)
  const hiddenFinished = showFinished ? 0 : plain.filter((t) => t.bucket === 'finished').length
  return { groups, compares, hiddenFinished }
}

/**
 * The sidebar's Work list grouped by repository: every repository of the space, in the order the repositories are kept,
 * with its workspaces by state (what needs you first, waiting longest first; then what runs; then the rest, pinned first).
 * A repository with nothing open keeps its heading, so it stays in sight (and its ⋯ in reach) without starting
 * something; a search or a view (Later…) lists only the repositories with something it found. The same narrowing as
 * sidebarGroups (a search, Later, a project's workspaces); comparisons and flow runs are plain rows in their repository here.
 */
export function repoGroups(input: TriageInput, view: SidebarView): { groups: { repo: AppSnapshot['repos'][number]; items: Triage[] }[]; hiddenFinished: number } {
  const { sorted, narrowed, hiddenFinished, repoId } = workList(input, view)
  const groups = input.snapshot.repos
    .filter((repo) => !repoId || repo.id === repoId)
    .map((repo) => ({ repo, items: sorted.filter((t) => t.ws.repoId === repo.id) }))
    .filter((g) => !narrowed || g.items.length > 0)
  return { groups, hiddenFinished }
}

/** The label a view filters by, when it is still one of the labels. */
function liveLabel(input: TriageInput, view: SidebarView): string | null {
  return view.label && (input.snapshot.labels ?? []).some((l) => l.id === view.label) ? view.label : null
}

/** What Work lists before it is grouped: the search, the view, the label, what is put away or finished; by state. */
function workList(input: TriageInput, view: SidebarView): { sorted: Triage[]; narrowed: boolean; hiddenFinished: number; repoId: string | null } {
  const query = view.query.trim().toLowerCase()
  const projectIds = projectWorkspaceIds(input.snapshot)
  const repoId = liveRepo(input.snapshot, view.repo)
  let items = triageAll(input, repoId).filter((t) => listsWorkspace(t, projectIds, input))
  if (query) items = items.filter((t) => matchesWorkspace(t.ws, input.snapshot.sessions, query))
  const settings = input.snapshot.settings as Partial<AppSnapshot['settings']> | undefined
  const filter = resolveFilter(view.filter, settings?.views)
  const opts = { now: input.now ?? Date.now(), doneDays: settings?.homeDoneDays || DEFAULT_DONE_DAYS }
  if (filter !== 'later' && !query) items = items.filter((t) => !putAway(t, opts.now))
  if (filter !== 'all') items = items.filter((t) => matchesView(filter, t, opts))
  const labelId = liveLabel(input, view)
  if (labelId) items = items.filter((t) => t.ws.labels?.includes(labelId))
  const narrowed = filter !== 'all' || Boolean(query) || Boolean(labelId)
  const showFinished = view.showFinished || narrowed
  const hiddenFinished = showFinished ? 0 : items.filter((t) => t.bucket === 'finished').length
  if (!showFinished) items = items.filter((t) => t.bucket !== 'finished')
  // By state first (BUCKETS' order), so grouping keeps that order inside each group.
  const sorted = BUCKETS.flatMap((bucket) => sortBucket(items.filter((t) => t.bucket === bucket), bucket))
  return { sorted, narrowed, hiddenFinished, repoId }
}

/**
 * Work grouped by label: a group per label in the order the person keeps them, then what has none. A workspace with two
 * labels is in both groups. A label with nothing in it has no group, and neither has "no label" when every workspace has
 * one. The same narrowing as repoGroups.
 */
export function labelGroups(input: TriageInput, view: SidebarView): { groups: { label: Label | null; items: Triage[] }[]; hiddenFinished: number } {
  const { sorted, hiddenFinished } = workList(input, view)
  const labels = input.snapshot.labels ?? []
  const groups = [
    ...labels.map((label) => ({ label: label as Label | null, items: sorted.filter((t) => t.ws.labels?.includes(label.id)) })),
    { label: null, items: sorted.filter((t) => labelsOf(t.ws.labels, labels).length === 0) }
  ].filter((g) => g.items.length > 0)
  return { groups, hiddenFinished }
}

/** The key a label's group folds under in `SidebarView.folded`; `null` is the group of workspaces with no label. */
export const labelFoldKey = (id: string | null): string => `label:${id ?? 'none'}`

/** The key a repository's group folds under in `SidebarView.folded`. */
export const repoFoldKey = (id: string): string => `repo:${id}`

/** The key a comparison's (or a flow run's) group folds under in `SidebarView.folded`, beside the buckets. */
export const compareFoldKey = (id: string): string => `compare:${id}`

/**
 * `folded` without the keys of comparisons and flow runs that have no live workspace left, so the remembered folds don't
 * grow with every comparison folded and then archived. Bucket keys are kept.
 */
export function liveFoldKeys(folded: readonly string[], workspaces: readonly Workspace[]): string[] {
  const live = new Set<string>()
  for (const w of workspaces) {
    if (w.state === 'archived' || w.state === 'history') continue
    if (w.compareId) live.add(compareFoldKey(w.compareId))
    if (w.flowRun?.runId) live.add(compareFoldKey(`flow:${w.flowRun.runId}`))
  }
  return folded.filter((key) => !key.startsWith('compare:') || live.has(key))
}

/**
 * The groups folded in the list (buckets, compareFoldKey for a comparison's group, repoFoldKey for a repository's). Only All with no search folds: a
 * filter or a search lists exactly what was asked for.
 */
export function foldedBuckets(view: SidebarView, settings?: Partial<AppSnapshot['settings']>): Set<string> {
  if (!view.folded?.length || view.query.trim() || view.label || resolveFilter(view.filter, settings?.views) !== 'all') return new Set()
  return new Set(view.folded)
}

/**
 * Workspaces in the order the sidebar shows them (for ⌘1–9 and ⌥⌘↑/↓): attention, compare groups, then the rest. A folded
 * group's rows aren't shown, so they aren't numbered either.
 */
export function sidebarOrder(input: TriageInput, view: SidebarView): Workspace[] {
  const folded = foldedBuckets(view, input.snapshot.settings as Partial<AppSnapshot['settings']> | undefined)
  if (view.groupBy === 'repository') return repoGroups(input, view).groups.filter((g) => !folded.has(repoFoldKey(g.repo.id))).flatMap((g) => g.items.map((t) => t.ws))
  // By label a workspace can be in two groups; it is numbered where it first appears.
  if (view.groupBy === 'label') return [...new Map(labelGroups(input, view).groups.filter((g) => !folded.has(labelFoldKey(g.label?.id ?? null))).flatMap((g) => g.items.map((t) => [t.ws.id, t.ws] as const))).values()]
  const { groups: all, compares: allCompares } = sidebarGroups(input, view)
  const groups = all.filter((g) => !folded.has(g.bucket))
  const compares = allCompares.filter((c) => !folded.has(compareFoldKey(c.id)))
  const first = groups.filter((g) => g.bucket === 'attention')
  const rest = groups.filter((g) => g.bucket !== 'attention')
  return [...first.flatMap((g) => g.items), ...compares.flatMap((c) => c.items), ...rest.flatMap((g) => g.items)].map((t) => t.ws)
}
