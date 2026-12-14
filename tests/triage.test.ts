import { describe, expect, it } from 'vitest'
import { elapsed, finishedFacts, REASONS, runningFact, triageAll, type TriageInput } from '../src/renderer/src/triage'
import { compareFoldKey, foldedBuckets, liveFoldKeys, matchesWorkspace, repoFoldKey, repoGroups, sidebarGroups, sidebarOrder, workspacePurpose, type SidebarView } from '../src/shared/triage'
import { shownMode, sidebarModes, workView } from '../src/renderer/src/sidebarModes'
import { defaultSettings } from '../src/main/store'
import type { FlowRun } from '../src/shared/flows'
import type { AppSnapshot, ApprovalRequest, Session, Workspace } from '../src/shared/types'

const NOW = Date.parse('2026-01-01T12:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

const ws = (patch: Partial<Workspace> = {}): Workspace =>
  ({ id: 'ws', repoId: 'r', name: 'lisbon', branch: 'b', baseBranch: 'main', path: '/x', portBase: 1, state: 'ready', createdAt: ago(100), ...patch }) as Workspace

const session = (id: string, patch: Partial<Session> = {}): Session =>
  ({ id, workspaceId: 'ws', agent: 'codex', model: 'm', fastMode: false, planMode: false, status: 'idle', queue: [], createdAt: ago(90), ...patch }) as Session

function triage(workspace: Workspace, sessions: Session[], extra: Partial<TriageInput> = {}) {
  const snapshot = { workspaces: [workspace], sessions } as unknown as AppSnapshot
  return triageAll({ snapshot, approvals: [], unread: {}, unreadSessions: {}, now: NOW, ...extra }, null)[0]
}

const approval = (sessionId: string): ApprovalRequest => ({ id: 'a', sessionId, kind: 'tool', toolName: 'Bash' }) as unknown as ApprovalRequest

describe('a workspace’s purpose', () => {
  it('is its first titled chat’s title, an employee run’s task, else nothing (the row shows its name)', () => {
    expect(workspacePurpose(ws(), [session('s1'), session('s2', { title: 'Fix login redirect' }), session('s3', { title: 'Later chat' })])).toEqual({ text: 'Fix login redirect', sessionId: 's2' })
    expect(workspacePurpose(ws(), [session('s1', { title: '  ' }), session('other', { workspaceId: 'ws-2', title: 'Elsewhere' })])).toBeUndefined()
    const by = { via: 'employee' as const, orgId: 'o1', employeeId: 'e-1', runId: 'r1', taskId: 't1', title: 'Write the launch post' }
    expect(workspacePurpose(ws({ startedBy: by }), [session('s1', { title: 'A chat' })])).toEqual({ text: 'Write the launch post' })
  })

  it('Find matches its purpose, name or branch', () => {
    const sessions = [session('s1', { title: 'Rate limit the API' })]
    const workspace = ws({ name: 'osaka', branch: 'add-rate-limit' })
    expect(['rate limit', 'osaka', 'add-rate'].map((q) => matchesWorkspace(workspace, sessions, q))).toEqual([true, true, true])
    expect(matchesWorkspace(workspace, sessions, 'login')).toBe(false)
  })
})

describe('triage reasons', () => {
  it('keeps the reason table in the agreed precedence', () => {
    // #2: an agent's needs-input / stuck right after approvals; its review request last.
    // A stopped archive first: the user meant the workspace to go, and it's waiting on them.
    // An AI employee's run stopped for a person beside a flow run's (docs/ai-employees.md §6.6).
    expect(REASONS.map((r) => r.id)).toEqual(['archive-stopped', 'approvals', 'flow-run', 'employee-task', 'agent-report', 'sensitive', 'checks-failed', 'ci-failed', 'review-comments', 'base-moved', 'turn-outcome', 'held-message', 'review-request', 'auto-review'])
  })

  it('an AI employee’s task waiting for a person needs you, with why, on the workspace of its latest run only', () => {
    const by = { via: 'employee' as const, orgId: 'o1', employeeId: 'e-1', runId: 'r2', taskId: 't1', title: 'Draft' }
    const latest = ws({ startedBy: by })
    const older = ws({ id: 'ws-old', createdAt: ago(300), startedBy: { ...by, runId: 'r1' } })
    const task = { id: 't1', orgId: 'o1', employeeId: 'e-1', state: 'waiting', waitingOn: 'person', reason: 'Foreman closed while this ran; retry or cancel.' }
    const snapshot = (state: string) => ({ workspaces: [latest, older], sessions: [], employeeWork: { o1: { tasks: [{ ...task, state }], runs: [], last: {}, revision: 1 } } }) as unknown as AppSnapshot
    const rows = triageAll({ snapshot: snapshot('waiting'), approvals: [], unread: {}, unreadSessions: {}, now: NOW }, null)
    expect(rows.find((r) => r.ws.id === 'ws')).toMatchObject({ bucket: 'attention', label: 'Needs you', tone: 'amber', detail: 'Foreman closed while this ran; retry or cancel.' })
    expect(rows.find((r) => r.ws.id === 'ws-old')?.bucket).not.toBe('attention')
    const running = triageAll({ snapshot: snapshot('running'), approvals: [], unread: {}, unreadSessions: {}, now: NOW }, null)
    expect(running.find((r) => r.ws.id === 'ws')?.label).not.toBe('Needs you')
  })

  it('a stopped archive needs you, says which step failed, and offers its dialog; it ends when the field goes', () => {
    const script = triage(ws({ archiveStopped: { step: 'script', detail: 'exit code 3', at: ago(2) } }), [session('s1')], { approvals: [approval('s1')] })
    expect(script).toMatchObject({ bucket: 'attention', label: 'Archive stopped', tone: 'red', detail: 'Archive script failed', action: { kind: 'resolve-archive', label: 'Resolve…' }, extra: 1 })
    expect(triage(ws({ archiveStopped: { step: 'checkpoint', detail: 'merge', at: ago(2) } }), []).detail).toBe('Couldn’t save the uncommitted changes')
    expect(triage(ws(), []).bucket).toBe('idle')
  })

  it('#2: an approval names the row before an agent’s report; a report beats failed checks; a review request comes last', () => {
    const s1 = session('s1', { title: 'Tab one' })
    const report = (kind: 'stuck' | 'review') => ({ id: kind, kind, text: 'x', at: ago(3), workspaceId: 'w', sessionId: 's1', turnId: 't', via: 'cli' as const })
    const checks = { results: [{ name: 'test', command: 'npm test', status: 'failed' }] } as never
    expect(triage(ws({ agentReports: [report('stuck')] }), [s1], { approvals: [approval('s1')] })).toMatchObject({ label: 'Approve Bash', extra: 1 })
    expect(triage(ws({ agentReports: [report('stuck')], checks }), [s1])).toMatchObject({ label: 'Stuck', tone: 'red', says: true, extra: 1 })
    expect(triage(ws({ agentReports: [report('review')], checks }), [s1])).toMatchObject({ label: 'Checks failed', extra: 1 })
  })

  it('approvals beat a failed turn and a held message, and the rest count as extras', () => {
    const failed = session('s1', { title: 'Tab one', lastTurn: { outcome: 'error', endedAt: ago(5) } })
    const t = triage(ws({ state: 'setup-failed', heldMessage: { sessionId: 's1', text: 'x', at: ago(9) } }), [failed], { approvals: [approval('s1')] })
    expect(t).toMatchObject({ bucket: 'attention', tone: 'amber', label: 'Approve Bash', extra: 2 })
  })

  it('names sensitive files ahead of failed checks, and an unavailable comparison as amber', () => {
    const alert = { id: 'a', sessionId: 's1', turnId: 't', startRef: '', endRef: '', files: ['.env', 'a.sql', 'b.sql'], at: ago(3) }
    expect(triage(ws({ alerts: [alert] }), [session('s1')])).toMatchObject({ bucket: 'attention', label: 'Sensitive files changed', tone: 'red', detail: '.env, a.sql +1' })
    expect(triage(ws({ alerts: [{ ...alert, files: [], unavailable: true }] }), [session('s1')])).toMatchObject({ label: 'Sensitive check unavailable', tone: 'amber' })
  })

  it('a failed or interrupted turn beats a held message', () => {
    const t = triage(ws({ state: 'setup-failed', heldMessage: { sessionId: 's1', text: 'x', at: ago(9) } }), [
      session('s1', { lastTurn: { outcome: 'interrupted', endedAt: ago(5) } })
    ])
    expect(t).toMatchObject({ label: 'Turn interrupted', tone: 'red', extra: 1 })
  })

  it('names failed checks, ahead of a failed turn, unless they are stale or running', () => {
    const result = (name: string, status: 'failed' | 'passed') => ({ name, command: name, status, startedAt: '', logPath: '', fingerprint: { tree: 't', command: 'c', source: 'shared' as const } })
    const sessions = [session('s1', { lastTurn: { outcome: 'error', endedAt: ago(5) } })]
    const checks = { running: false, results: [result('test', 'failed'), result('lint', 'passed')] }
    expect(triage(ws({ checks }), sessions)).toMatchObject({ bucket: 'attention', label: 'Checks failed', detail: 'test', tone: 'red', extra: 1 })
    expect(triage(ws({ checks: { ...checks, stale: true } }), sessions).label).toBe('Turn failed')
    expect(triage(ws({ checks: { ...checks, running: true } }), sessions).label).toBe('Turn failed')
    expect(triage(ws({ checks: { running: false, results: [result('test', 'passed')] } }), []).bucket).toBe('idle')
  })

  it('names a held message on its own', () => {
    const t = triage(ws({ state: 'setup-failed', heldMessage: { sessionId: 's1', text: 'x', at: ago(9) } }), [session('s1')])
    expect(t).toMatchObject({ bucket: 'attention', label: 'Setup failed · message held', sessionId: 's1' })
    expect(t.extra).toBeUndefined()
  })

  it('ignores a failed turn on a closed tab or one that is running again', () => {
    expect(triage(ws(), [session('s1', { closedAt: ago(1), lastTurn: { outcome: 'error', endedAt: ago(5) } })]).bucket).toBe('idle')
    expect(triage(ws(), [session('s1', { status: 'running', turnStartedAt: ago(2) })]).bucket).toBe('working')
  })

  it('a cancelled turn needs nobody', () => {
    expect(triage(ws(), [session('s1', { lastTurn: { outcome: 'cancelled', endedAt: ago(5) } })]).bucket).toBe('idle')
  })

  it('shows running time per agent', () => {
    expect(triage(ws(), [session('s1', { status: 'running', turnStartedAt: ago(4) })]).facts).toEqual(['Codex · 4m'])
    const two = triage(ws(), [session('s1', { status: 'running', turnStartedAt: ago(4) }), session('s2', { status: 'running', turnStartedAt: ago(9) })])
    expect(two.facts).toEqual(['2 tabs running · longest 9m'])
  })

  it('ready-for-review rows carry separate facts', () => {
    const sessions = [session('s1'), session('s2', { title: 'T', lastTurn: { outcome: 'completed', endedAt: ago(1), additions: 120, deletions: 8 } })]
    const t = triage(ws(), sessions, { unread: { ws: true }, unreadSessions: { s2: true }, prs: { ws: 42 } })
    expect(t).toMatchObject({ label: 'Ready for review', sessionId: 's2', facts: ['Tab 2 completed', 'this turn +120 −8', 'PR #42'] })
  })
})

describe('row facts', () => {
  it('formats elapsed time', () => {
    expect(elapsed(ago(0), NOW)).toBe('1m')
    expect(elapsed(ago(65), NOW)).toBe('1h 5m')
  })
  it('leaves out what is unknown', () => {
    expect(finishedFacts(1, { outcome: 'completed', endedAt: '' })).toEqual(['Tab 1 completed'])
    expect(runningFact([], NOW)).toBeUndefined()
  })
})

describe('PR facts on finished rows', () => {
  it('says which PR a finished workspace had, and when it is no longer open', () => {
    const last = { outcome: 'completed' as const, endedAt: ago(5) }
    expect(finishedFacts(1, last, 42)).toContain('PR #42')
    expect(finishedFacts(1, last, 42, 'MERGED')).toContain('PR #42 merged')
    const t = triage(ws({ status: 'done', prInfo: { number: 42, state: 'CLOSED' } }), [session('s1', { lastTurn: last })])
    expect(t.facts).toContain('PR #42 closed')
    expect(triage(ws({ status: 'done', pullRequest: { repo: 'a/b', number: 9 } }), [session('s1', { lastTurn: last })]).facts).toContain('PR #9')
  })
})

describe('triage: flow runs', () => {
  const run = (patch: Partial<FlowRun>): FlowRun => ({
    id: 'run', flow: { id: 'f', name: 'Green', source: 'personal' }, repoId: 'r', baseBranch: 'main', inputs: {},
    fingerprint: { flow: '', templates: '', setup: '', checks: '', mcp: '', personas: '' }, state: 'running', startedAt: ago(30), workspaceId: 'ws',
    steps: [{ name: 'build', kind: 'turn', iteration: 1, state: 'completed', startedAt: ago(30), endedAt: ago(20), sessionId: 's1', turnId: 't1' }],
    loops: {}, ...patch
  })
  const withRuns = (flowRuns: FlowRun[], sessions: Session[], extra: Partial<TriageInput> = {}) =>
    triageAll({ snapshot: { workspaces: [ws()], sessions, flowRuns } as unknown as AppSnapshot, approvals: [], unread: {}, unreadSessions: {}, now: NOW, ...extra }, null)[0]

  it('a running run is working, naming the flow, the step and the loop’s iteration of its bound', () => {
    const fixing = run({
      current: { step: 'fix', iteration: 2 },
      steps: [{ name: 'fix', kind: 'turn', iteration: 2, state: 'running', startedAt: ago(4), sessionId: 's1', turnId: 't2' }],
      loops: { green: { pass: 1, open: true, iterations: 2, startedAt: ago(20), minutesUsed: 7, visited: ['checks', 'fix'] } },
      bounds: { green: { over: ['checks', 'fix'], iterations: 4, minutes: 45 } }
    })
    expect(withRuns([fixing], [session('s1', { status: 'running', turnId: 't2' })])).toMatchObject({ bucket: 'working', label: 'Flow: Green · fix · 2/4', sessionId: 's1', spinning: true })
    expect(withRuns([run({ current: { step: 'checks', iteration: 1 }, steps: [] })], [session('s1')])).toMatchObject({ bucket: 'working', label: 'Flow: Green · checks' })
  })

  it('a run waiting at a gate needs you, naming the step', () => {
    const waiting = run({ state: 'waiting', current: { step: 'ship', iteration: 1 }, steps: [{ name: 'ship', kind: 'gate', iteration: 1, state: 'waiting', startedAt: ago(2), sessionId: 's1' }] })
    const gate = { id: 'g', sessionId: 's1', kind: 'gate', flowRunId: 'run', flowName: 'Green', step: 'ship', ask: 'Ship it?', show: [] } as ApprovalRequest
    expect(withRuns([waiting], [session('s1')], { approvals: [gate] })).toMatchObject({ bucket: 'attention', tone: 'amber', label: 'Waiting for you · ship', sessionId: 's1' })
    expect(withRuns([waiting], [session('s1')])).toMatchObject({ bucket: 'attention', label: 'Waiting for you · ship' })
  })

  it('a run that needs you or failed needs you with its reason, until something else happens in the workspace', () => {
    const s1 = session('s1', { lastTurn: { outcome: 'cancelled', turnId: 't1', endedAt: ago(9) } })
    const needs = run({ state: 'needs-you', endedAt: ago(10), reason: 'Stopped: it asked a question.' })
    expect(withRuns([needs], [s1])).toMatchObject({ bucket: 'attention', tone: 'amber', label: 'Flow needs you', detail: 'Stopped: it asked a question.', sessionId: 's1' })
    expect(withRuns([run({ state: 'failed', endedAt: ago(10), reason: 'The “build” turn ended with an error.' })], [s1])).toMatchObject({ bucket: 'attention', tone: 'red', label: 'Flow failed', detail: 'The “build” turn ended with an error.' })
    // A turn of your own since then: the run's row is done.
    const yours = session('s1', { lastTurn: { outcome: 'completed', turnId: 'mine', endedAt: ago(1) } })
    expect(withRuns([needs], [yours]).label).not.toBe('Flow needs you')
  })

  it('a run waiting at a pick needs you too, naming the step, on Home’s row as in the sidebar', () => {
    const picking = run({ state: 'waiting', current: { step: 'choose', iteration: 1 }, steps: [{ name: 'choose', kind: 'pick', iteration: 1, state: 'waiting', startedAt: ago(1), sessionId: 's1' }] })
    expect(withRuns([picking], [session('s1')])).toMatchObject({ bucket: 'attention', tone: 'amber', label: 'Pick a result · choose', sessionId: 's1' })
  })

  it('groups the workspaces one run made under the flow’s name, as Compare siblings are grouped', () => {
    const made = (id: string) => ws({ id, name: id, flowRun: { runId: 'run' } })
    const snapshot = { workspaces: [made('first'), made('second'), ws({ id: 'mine', name: 'mine' })], sessions: [], flowRuns: [run({ workspaces: ['first', 'second'], workspaceId: 'second' })], settings: { ...defaultSettings(), flows: true } } as unknown as AppSnapshot
    const grouped = sidebarGroups({ snapshot, approvals: [], unread: {}, unreadSessions: {}, now: NOW }, { repo: null, filter: 'all', query: '', showFinished: true })
    expect(grouped.compares).toEqual([expect.objectContaining({ id: 'flow:run', flow: 'Green', items: [expect.objectContaining({ ws: expect.objectContaining({ id: 'first' }) }), expect.objectContaining({ ws: expect.objectContaining({ id: 'second' }) })] })])
    expect(grouped.groups.flatMap((g) => g.items.map((t) => t.ws.id))).toEqual(['mine'])
    // One workspace is no group.
    const alone = { ...snapshot, workspaces: [made('first'), ws({ id: 'mine', name: 'mine' })] } as unknown as AppSnapshot
    expect(sidebarGroups({ snapshot: alone, approvals: [], unread: {}, unreadSessions: {}, now: NOW }, { repo: null, filter: 'all', query: '', showFinished: true }).compares).toEqual([])
  })

  it('leaves a project’s workspaces to its channel unless one waits on an approval; a workspace handed to Priya stays', () => {
    const by = (taskId: string) => ({ startedBy: { via: 'employee', orgId: 'o', employeeId: 'pm', runId: 'run', taskId, title: 'Plan' } }) as Partial<Workspace>
    const workspaces = [
      ws({ id: 'shared', name: 'shared', ...by('plan') }),
      ws({ id: 'part', name: 'part', ...by('part') }),
      ws({ id: 'asked', name: 'asked', ...by('ask') }),
      ws({ id: 'handed', name: 'handed' }),
      ws({ id: 'waiting', name: 'waiting', ...by('part') }),
      ws({ id: 'mine', name: 'mine' })
    ]
    // s2 is a run's chat in the shared workspace (its mark says whose).
    const sessions = [session('s1', { workspaceId: 'waiting' }), session('s2', { workspaceId: 'shared', employeeRun: { orgId: 'o', employeeId: 'pm', runId: 'run', taskId: 'plan', projectId: 'p1', endedAt: new Date(NOW).toISOString() } })]
    const projects = { o: [{ id: 'p1', workspaceId: 'shared' }, { id: 'p2', workspaceId: 'handed', fromWorkspaceId: 'handed' }] }
    const employeeWork = { o: { tasks: [{ id: 'part', project: { id: 'p1', kind: 'part', round: 1 } }, { id: 'ask' }] } }
    const snapshot = { workspaces, sessions, projects, employeeWork, settings: defaultSettings() } as unknown as AppSnapshot
    // The shared workspace's run just finished ("Ready for review"): still the channel's, not a row here.
    const input = { snapshot, approvals: [approval('s1')], unread: { shared: true as const }, unreadSessions: { s2: true as const }, now: NOW }
    expect(triageAll(input, null).find((t) => t.ws.id === 'shared')).toMatchObject({ bucket: 'attention', label: 'Ready for review' })
    const view: SidebarView = { repo: null, filter: 'all', query: '', showFinished: true }
    const shown = sidebarGroups(input, view).groups.flatMap((g) => g.items.map((t) => t.ws.id))
    expect(shown.sort()).toEqual(['asked', 'handed', 'mine', 'waiting'])
    // A search doesn't bring them back either: the channel is where they are.
    expect(sidebarGroups(input, { ...view, query: 'part' }).groups).toEqual([])
    expect(sidebarOrder(input, view).map((w) => w.id)).not.toContain('shared')
  })

  it('lists a project’s workspace while a chat the person started there runs, is ready for review or failed, but not for a run’s chat', () => {
    const workspaces = [ws({ id: 'shared', name: 'shared', startedBy: { via: 'employee', orgId: 'o', employeeId: 'pm', runId: 'run', taskId: 'plan', title: 'Plan' } } as Partial<Workspace>)]
    const projects = { o: [{ id: 'p1', workspaceId: 'shared' }] }
    const ended = new Date(NOW).toISOString()
    const run = session('s-run', { workspaceId: 'shared', employeeRun: { orgId: 'o', employeeId: 'pm', runId: 'run', taskId: 'plan', projectId: 'p1', endedAt: ended } })
    const view: SidebarView = { repo: null, filter: 'all', query: '', showFinished: true }
    const shown = (sessions: Session[], unreadSessions: Record<string, true> = {}) => {
      const snapshot = { workspaces, sessions, projects, employeeWork: {}, settings: defaultSettings() } as unknown as AppSnapshot
      const unread: Record<string, true> = Object.keys(unreadSessions).length ? { shared: true } : {}
      const input = { snapshot, approvals: [], unread, unreadSessions, now: NOW }
      return sidebarGroups(input, view).groups.flatMap((g) => g.items.map((t) => `${t.ws.id}:${t.label}`))
    }
    // The person's own chat there: running, then ready for review, then failed.
    expect(shown([run, session('mine', { workspaceId: 'shared', status: 'running' })])).toEqual(['shared:Working'])
    expect(shown([session('mine', { workspaceId: 'shared' }), run], { mine: true })).toEqual(['shared:Ready for review'])
    // The run's chat comes first and is left unread too, and runs beside yours: the row is still there for yours.
    expect(shown([run, session('mine', { workspaceId: 'shared' })], { 's-run': true, mine: true })).toEqual(['shared:Ready for review'])
    expect(shown([{ ...run, status: 'running' }, session('mine', { workspaceId: 'shared', status: 'running' })])).toHaveLength(1)
    // Read, your chat is done with: the channel's again.
    expect(shown([run, session('mine', { workspaceId: 'shared' })], { 's-run': true })).toEqual([])
    expect(shown([run, session('mine', { workspaceId: 'shared', lastTurn: { outcome: 'error', turnId: 't', endedAt: ended } })])).toHaveLength(1)
    // Only a run's chat: the channel's.
    expect(shown([{ ...run, status: 'running' }])).toEqual([])
    expect(shown([run], { 's-run': true })).toEqual([])
  })

  it('groups nothing by flow run while Flows are off: the run’s workspaces are plain rows, with no nameless “Flow ·” header', () => {
    const made = (id: string) => ws({ id, name: id, flowRun: { runId: 'run' } })
    // Off, the snapshot carries no runs, but each workspace still says which run made it.
    const snapshot = { workspaces: [made('first'), made('second')], sessions: [], flowRuns: [], settings: { ...defaultSettings(), flows: false } } as unknown as AppSnapshot
    const grouped = sidebarGroups({ snapshot, approvals: [], unread: {}, unreadSessions: {}, now: NOW }, { repo: null, filter: 'all', query: '', showFinished: true })
    expect(grouped.compares).toEqual([])
    expect(grouped.groups.flatMap((g) => g.items.map((t) => t.ws.id)).sort()).toEqual(['first', 'second'])
  })

  it('a stopped run is idle, with why', () => {
    expect(withRuns([run({ state: 'stopped', endedAt: ago(5), reason: 'Stopped by you.' })], [session('s1')])).toMatchObject({ bucket: 'idle', label: 'Flow stopped', detail: 'Stopped by you.' })
  })
})

describe('folded sidebar groups', () => {
  const asks = ws({ id: 'asks', name: 'asks' })
  const quiet = ws({ id: 'quiet', name: 'quiet', createdAt: ago(50) })
  const input = {
    snapshot: { workspaces: [asks, quiet], sessions: [session('s1', { workspaceId: 'asks' })], settings: defaultSettings() } as unknown as AppSnapshot,
    approvals: [approval('s1')],
    unread: {},
    unreadSessions: {},
    now: NOW
  }
  const view = (patch: Partial<SidebarView> = {}): SidebarView => ({ repo: null, filter: 'all', query: '', showFinished: false, ...patch })

  it('leaves a folded group’s workspaces out of the ⌘1–9 order, as they aren’t shown', () => {
    expect(sidebarOrder(input, view()).map((w) => w.id)).toEqual(['asks', 'quiet'])
    expect(sidebarOrder(input, view({ folded: ['attention'] })).map((w) => w.id)).toEqual(['quiet'])
    expect(sidebarOrder(input, view({ folded: ['attention', 'idle'] }))).toEqual([])
  })

  it('folds nothing while a filter or a search narrows the list: it shows every row it found', () => {
    expect([...foldedBuckets(view({ folded: ['attention'] }))]).toEqual(['attention'])
    expect(foldedBuckets(view({ folded: ['attention'], filter: 'needs-you' })).size).toBe(0)
    expect(foldedBuckets(view({ folded: ['attention'], query: 'ask' })).size).toBe(0)
    expect(sidebarOrder(input, view({ folded: ['attention'], query: 'as' })).map((w) => w.id)).toEqual(['asks'])
  })

  it('leaves a folded comparison’s workspaces out of the ⌘1–9 order, and shows them again while a search is on', () => {
    const member = (id: string, label: string) => ws({ id, name: `oauth-${id}`, compareId: 'cmp', compare: { prompt: 'Add OAuth', label } })
    const compared = { ...input, snapshot: { ...input.snapshot, workspaces: [asks, quiet, member('a', 'Claude'), member('b', 'Codex')] } as unknown as AppSnapshot }
    expect(sidebarOrder(compared, view()).map((w) => w.id)).toEqual(['asks', 'a', 'b', 'quiet'])
    expect(sidebarOrder(compared, view({ folded: [compareFoldKey('cmp')] })).map((w) => w.id)).toEqual(['asks', 'quiet'])
    expect(sidebarOrder(compared, view({ folded: [compareFoldKey('cmp')], query: 'oauth' })).map((w) => w.id)).toEqual(['a', 'b'])
  })

  it('forgets the fold of a comparison or flow run with no live workspace left, and keeps every bucket’s', () => {
    const workspaces = [ws({ id: 'a', compareId: 'cmp' }), ws({ id: 'f', flowRun: { runId: 'run' } }), ws({ id: 'gone', compareId: 'old', state: 'archived' })]
    const folded = ['attention', compareFoldKey('cmp'), compareFoldKey('flow:run'), compareFoldKey('old'), compareFoldKey('never'), 'idle']
    expect(liveFoldKeys(folded, workspaces)).toEqual(['attention', 'compare:cmp', 'compare:flow:run', 'idle'])
  })
})

describe('the sidebar’s Work list by repository', () => {
  const repo = (id: string) => ({ id, name: id, rootPath: `/code/${id}`, defaultBranch: 'main' })
  // In kite: one that asks (an approval), one that waits longer, one quiet and one finished; beacon has one; empty has none.
  const asks = ws({ id: 'asks', name: 'asks', repoId: 'kite', createdAt: ago(10) })
  const older = ws({ id: 'older', name: 'older', repoId: 'kite', createdAt: ago(60) })
  const quiet = ws({ id: 'quiet', name: 'quiet', repoId: 'kite', createdAt: ago(50) })
  const done = ws({ id: 'done', name: 'done', repoId: 'kite', status: 'done' })
  const other = ws({ id: 'other', name: 'other', repoId: 'beacon' })
  const input = {
    snapshot: { repos: [repo('beacon'), repo('kite'), repo('empty')], workspaces: [quiet, asks, done, older, other], sessions: [session('s1', { workspaceId: 'asks' }), session('s2', { workspaceId: 'older' })], settings: defaultSettings() } as unknown as AppSnapshot,
    approvals: [{ ...approval('s1'), id: 'a1' }, { ...approval('s2'), id: 'a2' }],
    unread: {},
    unreadSessions: {},
    now: NOW
  }
  const view: SidebarView = { repo: null, filter: 'all', query: '', showFinished: false, groupBy: 'repository' }

  it('heads every repository, in the repositories’ order, what needs you first and waiting longest first', () => {
    const { groups, hiddenFinished } = repoGroups(input, view)
    // A repository with nothing open keeps its heading, so it doesn't drop out of sight.
    expect(groups.map((g) => [g.repo.id, g.items.map((t) => t.ws.id)])).toEqual([
      ['beacon', ['other']],
      ['kite', ['older', 'asks', 'quiet']],
      ['empty', []]
    ])
    // Finished work is counted, not listed, until shown.
    expect(hiddenFinished).toBe(1)
    expect(repoGroups(input, { ...view, showFinished: true }).groups[1].items.map((t) => t.ws.id)).toEqual(['older', 'asks', 'quiet', 'done'])
  })

  it('numbers Ctrl+1–9 in that order, leaving out a folded repository', () => {
    expect(sidebarOrder(input, view).map((w) => w.id)).toEqual(['other', 'older', 'asks', 'quiet'])
    expect(sidebarOrder(input, { ...view, folded: [repoFoldKey('beacon')] }).map((w) => w.id)).toEqual(['older', 'asks', 'quiet'])
    // By state, needs you comes first across repositories, as before.
    expect(sidebarOrder(input, { ...view, groupBy: 'state' }).map((w) => w.id).slice(0, 2)).toEqual(['older', 'asks'])
  })

  it('narrows to a search like the state groups do, leaving out repositories with nothing found', () => {
    expect(repoGroups(input, { ...view, query: 'qui' }).groups.map((g) => g.items.map((t) => t.ws.id))).toEqual([['quiet']])
  })

  it('keeps only the repository filtered to', () => {
    expect(repoGroups(input, { ...view, repo: 'empty' }).groups.map((g) => [g.repo.id, g.items.length])).toEqual([['empty', 0]])
  })
})

describe('the sidebar’s modes', () => {
  const org = (memoryRepoId?: string) => ({ organizations: [{ id: 'o1', name: 'Acme', createdAt: ago(1), ...(memoryRepoId ? { memoryRepoId } : {}) }] }) as unknown as AppSnapshot

  it('has Work in Personal, and Team and Channels ahead of Work in an organization with a memory, never Memory', () => {
    expect(sidebarModes(org('mem'), null)).toEqual(['work'])
    expect(sidebarModes(org('mem'), 'o1')).toEqual(['team', 'channels', 'work'])
    expect(sidebarModes(org(), 'o1')).toEqual(['work'])
  })

  it('falls back to Work for a mode the space hasn’t (or legacy Inbox)', () => {
    expect(shownMode('team', ['work'])).toBe('work')
    expect(shownMode('inbox', ['work'])).toBe('work')
    expect(shownMode('channels', ['team', 'channels', 'work'])).toBe('channels')
  })

  it('keeps the picked repository in Work, and all of it unless Later is asked for', () => {
    const saved: SidebarView = { repo: 'kite', filter: 'needs-you', query: '', showFinished: false }
    expect(workView(saved)).toMatchObject({ repo: 'kite', filter: 'all' })
    expect(workView({ ...saved, filter: 'later' }).filter).toBe('later')
  })
})
