// Home's lane model (src/shared/homeLanes.ts): which lane each thing that needs the person is in, grouped by repository or
// by channel (channels stand for teams), narrowed by a scope. Every item is in exactly one lane in each grouping, and the
// lanes add up to the numbers the rail and the Space row say (needsYouCounts).
import { describe, expect, it } from 'vitest'
import {
  byNeed,
  byNeedNamed,
  channelLaneKey,
  channelMembers,
  hasChannels,
  itemChannel,
  repoFacts,
  repoLaneKey,
  repoNeedCounts,
  resolveScope,
  scopeItems,
  scopeLanes,
  scopeListed,
  spaceLanes,
  taskProjects,
  workspaceChannel,
  type HomeLane,
  type LanesBy,
  type LanesInput
} from '../src/shared/homeLanes'
import { needsYouCounts, needsYouItems } from '../src/shared/needsYou'
import { listsWorkspace, projectWorkspaceIds, triageAll, type TriageInput } from '../src/shared/triage'
import type { EmployeeTask } from '../src/shared/employeeWork'
import type { EmployeeAction } from '../src/shared/employeeActions'
import type { EmployeeSummary } from '../src/shared/employees'
import type { Project } from '../src/shared/projects'
import type { AppSnapshot, Session, Workspace } from '../src/shared/types'

const NOW = Date.parse('2026-11-14T12:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

const repo = (id: string, spaceId?: string) => ({ id, name: id, rootPath: `/code/${id}`, defaultBranch: 'main', ...(spaceId ? { spaceId } : {}) })
const ws = (id: string, repoId: string, patch: Partial<Workspace> = {}): Workspace =>
  ({ id, repoId, name: id, branch: id, baseBranch: 'main', path: `/w/${id}`, portBase: 1, state: 'ready', createdAt: ago(200), ...patch }) as Workspace
const session = (id: string, workspaceId: string, patch: Partial<Session> = {}): Session =>
  ({ id, workspaceId, title: id, agent: 'claude', model: 'm', fastMode: false, planMode: false, status: 'idle', queue: [], createdAt: ago(190), ...patch }) as Session
const failed = (id: string, workspaceId: string, min: number) => session(id, workspaceId, { lastTurn: { outcome: 'error', endedAt: ago(min) }, lastActivityAt: ago(min) })
const by = (orgId: string, employeeId: string, taskId: string) => ({ via: 'employee' as const, orgId, employeeId, runId: `run-${taskId}`, taskId, title: taskId })
const person = (id: string, name: string, patch: Partial<EmployeeSummary> = {}): EmployeeSummary => ({ id, path: `bots/${id}.toml`, name, role: '', colour: 'pink', responsibilities: [], problems: [], state: 'active', changed: false, ...patch })
const task = (patch: Partial<EmployeeTask> & Pick<EmployeeTask, 'id' | 'employeeId'>): EmployeeTask =>
  ({ orgId: 'acme', requestId: `req-${patch.id}`, rootId: patch.id, parentId: null, title: patch.id, body: '', from: 'person', targetRepoId: 'site', state: 'waiting', waitingOn: 'person', createdAt: ago(100), updatedAt: ago(100), ...patch }) as EmployeeTask
const ask = (id: string, employeeId: string, min: number, patch: Partial<EmployeeTask> = {}) =>
  task({ id, employeeId, question: { id: `q-${id}`, question: `Question of ${id}?`, options: [], runId: `run-${id}`, askedAt: ago(min) }, ...patch })
const held = (id: string, taskId: string, min: number): EmployeeAction =>
  ({ id, orgId: 'acme', employeeId: 'max', taskId, runId: `run-${taskId}`, repoId: 'site', kind: 'push', payload: { kind: 'push', workspaceId: 'x', branch: 'b', base: 'main', head: 'h', ahead: 1, commits: [], connection: 'gh' }, policy: 'held', state: 'held', key: id, createdAt: ago(min), updatedAt: ago(min) }) as EmployeeAction
const step = (taskId: string, employeeId: string, state: 'running' | 'done' = 'done') => ({ kind: 'part' as const, partId: 'a', round: 1, taskId, employeeId, state, startedAt: ago(500) })
const project = (id: string, patch: Partial<Project> = {}): Project =>
  ({ id, orgId: 'acme', slug: id, title: id, requirement: '', repoId: 'site', pmId: 'priya', phase: 'working', plans: [], parts: {}, replans: 0, steps: [], waits: [], createdAt: ago(900), updatedAt: ago(5), ...patch }) as unknown as Project

/**
 * Personal (atlas: osaka failed, lisbon idle), Acme with channels (site; #sso with a plan wait, a question, a failed run,
 * a live step; #old closed but holding a held push; the organization's channel; a question asked nowhere; a memory
 * proposal) and Lumen with no memory repository, so no channels (one question).
 */
function fixture(extra: Partial<AppSnapshot> = {}): AppSnapshot {
  const sso = project('sso', {
    workspaceId: 'ws-sso',
    steps: [step('t-part', 'ada'), step('t-run', 'max'), step('t-live', 'ada', 'running')],
    waits: [{ id: 'w1', kind: 'plan', since: ago(300) }]
  })
  const old = project('old', { phase: 'closed', steps: [step('t-old', 'max')] })
  return {
    repos: [repo('atlas'), repo('acme-memory', 'acme'), repo('site', 'acme'), repo('docs', 'acme'), repo('lumen-web', 'lumen')],
    organizations: [
      { id: 'acme', name: 'Acme', memoryRepoId: 'acme-memory', createdAt: ago(5000) },
      { id: 'lumen', name: 'Lumen', createdAt: ago(5000) }
    ],
    workspaces: [
      ws('osaka', 'atlas'),
      ws('lisbon', 'atlas'),
      ws('kyoto', 'site', { startedBy: by('acme', 'max', 't-run') }),
      ws('work1', 'site'),
      ws('work2', 'site', { startedBy: by('acme', 'ada', 't-org') }),
      ws('idle1', 'docs', { startedBy: by('acme', 'ada', 't-idle') })
    ],
    sessions: [
      failed('s-osaka', 'osaka', 180),
      session('s-lisbon', 'lisbon', { lastActivityAt: ago(12) }),
      failed('s-kyoto', 'kyoto', 60),
      session('s-work1', 'work1', { status: 'running' }),
      session('s-work2', 'work2', { status: 'running' }),
      session('s-idle1', 'idle1', { lastActivityAt: ago(20) })
    ],
    employees: {
      acme: { head: 'h', employees: [person('ada', 'Ada'), person('max', 'Max'), person('priya', 'Priya'), person('lin', 'Lin', { state: 'retired' })] },
      lumen: { head: 'h', employees: [person('kai', 'Kai')] }
    },
    projects: { acme: [sso, old] },
    employeeWork: {
      acme: {
        tasks: [
          ask('t-part', 'ada', 80),
          ask('t-hand', 'max', 70, { rootId: 't-rootorg', parentId: 't-rootorg' }),
          ask('t-q2', 'ada', 50, { targetRepoId: null })
        ],
        runs: [{ id: 'r-live', taskId: 't-live', state: 'running', createdAt: ago(9), startedAt: ago(8) }],
        last: { max: task({ id: 't-rootorg', employeeId: 'max', state: 'done', channel: 'org' } as never), ada: task({ id: 't-org', employeeId: 'ada', state: 'done', channel: 'org' } as never) },
        proposals: [{ id: 'p1', orgId: 'acme', path: 'memory/org/PROJECT.md', kind: 'append', text: '- shipped', employeeId: 'ada', runId: 'r', taskId: 't-org', createdAt: ago(40) }],
        actions: [held('a-old', 't-old', 90)],
        revision: 1
      },
      lumen: { tasks: [ask('t-l1', 'kai', 30, { orgId: 'lumen', targetRepoId: 'lumen-web' })], runs: [], last: {}, proposals: [], actions: [], revision: 1 }
    },
    ...extra
  } as unknown as AppSnapshot
}

const inputOf = (snapshot: AppSnapshot): TriageInput => ({ snapshot, approvals: [], unread: {}, unreadSessions: {}, now: NOW })

function lanesInput(snapshot: AppSnapshot): LanesInput & { counts: ReturnType<typeof needsYouCounts> } {
  const input = inputOf(snapshot)
  const triaged = triageAll(input, null)
  const items = needsYouItems(input, triaged)
  const ids = projectWorkspaceIds(snapshot)
  return { snapshot, items, listed: triaged.filter((t) => listsWorkspace(t, ids, input)), counts: needsYouCounts(items) }
}

const ids = (lane: HomeLane | undefined) => lane?.mine.map((i) => i.id) ?? []
const find = (lanes: HomeLane[], key: string) => lanes.find((l) => l.key === key)

describe('repository lanes', () => {
  const input = lanesInput(fixture())
  const lanes = spaceLanes(input, 'acme', 'repo')

  it('has a lane for every code repository of the space, even an empty one, and never the memory repository', () => {
    expect(lanes.map((l) => l.key).filter((k) => k.startsWith('repo:')).sort()).toEqual(['repo:docs', 'repo:site'])
    expect(find(lanes, 'repo:docs')?.mine).toEqual([])
    expect(find(lanes, 'repo:site')?.scope).toEqual({ kind: 'repo', space: 'acme', repoId: 'site' })
  })

  it('puts a memory proposal and a task with no repository in No repository, which exists only when it holds something', () => {
    expect(ids(find(lanes, 'no-repo:acme')).sort()).toEqual(['proposal:p1', 'task:t-q2'])
    expect(find(spaceLanes(input, null, 'repo'), 'no-repo:')).toBeUndefined()
    expect(find(lanes, 'no-repo:acme')?.scope).toBeUndefined()
    const proposal = input.items.find((i) => i.kind === 'proposal')!
    expect(repoLaneKey(proposal, input.snapshot)).toBe('no-repo:acme')
  })

  it('puts a project’s live steps on its repository’s lane and running workspaces on theirs', () => {
    expect(find(lanes, 'repo:site')?.live.map((l) => l.step.taskId)).toEqual(['t-live'])
    expect(find(lanes, 'repo:site')?.running.map((t) => t.ws.id).sort()).toEqual(['work1', 'work2'])
    expect(find(lanes, 'repo:docs')?.quiet.map((t) => t.ws.id)).toEqual(['idle1'])
  })
})

describe('which channel an item is in', () => {
  const input = lanesInput(fixture())
  const item = (id: string) => input.items.find((i) => i.id === id)!
  const channel = (id: string) => itemChannel(item(id), input.snapshot)

  it('a project’s own wait is its channel’s', () => {
    expect(channel('project:sso:w1')).toEqual({ orgId: 'acme', channel: 'sso' })
  })

  it('a question of a task of a project’s step is its channel’s', () => {
    expect(channel('task:t-part')).toEqual({ orgId: 'acme', channel: 'sso' })
  })

  it('a held action whose task is closed is still its project’s, by the project’s steps, even once the project is closed', () => {
    expect(channel('action:a-old')).toEqual({ orgId: 'acme', channel: 'old' })
  })

  it('an employee run’s workspace is its task’s project’s', () => {
    expect(channel('ws:kyoto')).toEqual({ orgId: 'acme', channel: 'sso' })
  })

  it('a proposal is its task’s: a task asked in the organization’s channel is the organization’s', () => {
    expect(channel('proposal:p1')).toEqual({ orgId: 'acme', channel: 'org' })
  })

  it('a hand-off is its chain root’s channel (one hop)', () => {
    expect(channel('task:t-hand')).toEqual({ orgId: 'acme', channel: 'org' })
  })

  it('a task asked nowhere is in none; a plain agent’s workspace too', () => {
    expect(channel('task:t-q2')).toBeNull()
    expect(channel('ws:osaka')).toBeNull()
  })

  it('a project’s workspace is its channel’s, and an idle run’s follows its task', () => {
    const snapshot = fixture()
    expect(workspaceChannel(ws('ws-sso', 'site'), snapshot)).toEqual({ orgId: 'acme', channel: 'sso' })
    expect(workspaceChannel(snapshot.workspaces.find((w) => w.id === 'work2')!, snapshot)).toEqual({ orgId: 'acme', channel: 'org' })
    expect(workspaceChannel(snapshot.workspaces.find((w) => w.id === 'work1')!, snapshot)).toBeNull()
  })

  it('taskProjects holds every task of a listed project, closed ones too', () => {
    const map = taskProjects(input.snapshot)
    expect([...map.keys()].sort()).toEqual(['t-live', 't-old', 't-part', 't-run'])
  })
})

describe('channel lanes', () => {
  const input = lanesInput(fixture())
  const lanes = spaceLanes(input, 'acme', 'channel')

  it('has the organization’s channel and every open project, then Outside channels and Agents where they hold something', () => {
    expect(lanes.map((l) => l.key).sort()).toEqual(['agents:acme', 'channel:acme:old', 'channel:acme:org', 'channel:acme:sso', 'no-channel:acme'])
    expect(find(lanes, 'channel:acme:org')?.name).toBe('#acme')
    expect(find(lanes, 'channel:acme:sso')?.name).toBe('#sso')
    expect(find(lanes, 'channel:acme:sso')?.scope).toEqual({ kind: 'channel', space: 'acme', channel: 'sso' })
  })

  it('sorts items into their channels, employees’ asks outside any into Outside channels, and agents into Agents', () => {
    expect(ids(find(lanes, 'channel:acme:sso')).sort()).toEqual(['project:sso:w1', 'task:t-part', 'ws:kyoto'])
    expect(ids(find(lanes, 'channel:acme:org')).sort()).toEqual(['proposal:p1', 'task:t-hand'])
    expect(ids(find(lanes, 'channel:acme:old'))).toEqual(['action:a-old'])
    expect(ids(find(lanes, 'no-channel:acme'))).toEqual(['task:t-q2'])
    expect(find(lanes, 'agents:acme')?.running.map((t) => t.ws.id)).toEqual(['work1'])
    expect(find(lanes, 'channel:acme:org')?.running.map((t) => t.ws.id)).toEqual(['work2'])
    expect(find(lanes, 'channel:acme:sso')?.live.map((l) => l.step.taskId)).toEqual(['t-live'])
  })

  it('lists a closed project only while it holds an item or a live run', () => {
    const calm = lanesInput(fixture({ employeeWork: { acme: { ...fixture().employeeWork!.acme, actions: [] }, lumen: fixture().employeeWork!.lumen } }))
    expect(find(spaceLanes(calm, 'acme', 'channel'), 'channel:acme:old')).toBeUndefined()
  })

  it('has one Agents lane for Personal and for an organization with no channels, holding everything', () => {
    expect(spaceLanes(input, null, 'channel').map((l) => l.key)).toEqual(['agents:'])
    const lumen = spaceLanes(input, 'lumen', 'channel')
    expect(lumen.map((l) => l.key)).toEqual(['agents:lumen'])
    expect(ids(lumen[0])).toEqual(['task:t-l1'])
    expect(channelLaneKey(input.items.find((i) => i.id === 'task:t-l1')!, input.snapshot)).toBe('agents:lumen')
  })

  it('knows when a space has channels: a memory repository and a roster', () => {
    const snapshot = input.snapshot
    expect([hasChannels(snapshot, 'acme'), hasChannels(snapshot, 'lumen'), hasChannels(snapshot, null)]).toEqual([true, false, false])
    expect(hasChannels({ ...snapshot, employees: {} }, 'acme')).toBe(false)
  })
})

describe('every item is in exactly one lane', () => {
  const input = lanesInput(fixture())
  for (const by of ['repo', 'channel'] as LanesBy[]) {
    it(`by ${by}: each id once, and the lanes add up to the counts of each space and of all`, () => {
      for (const space of [null, 'acme', 'lumen']) {
        const lanes = spaceLanes(input, space, by)
        expect(lanes.reduce((n, l) => n + l.mine.length, 0)).toBe(input.counts.bySpace.get(space) ?? 0)
      }
      const all = scopeLanes(input, { kind: 'all' }, by).flatMap((l) => ids(l))
      expect(all).toHaveLength(input.items.length)
      expect(new Set(all).size).toBe(input.items.length)
      expect(all.slice().sort()).toEqual(input.items.map((i) => i.id).sort())
    })
  }
})

describe('ordering and scope', () => {
  const input = lanesInput(fixture())

  it('counts what waits in each repository the way its lane does, employees’ items included (the rail’s badge)', () => {
    const counts = repoNeedCounts(input.items, input.snapshot)
    const byLane = new Map(scopeLanes(input, { kind: 'all' }, 'repo').filter((l) => l.kind === 'repo').map((l) => [l.repoId!, l.mine.length]))
    for (const [repoId, n] of byLane) expect(counts.get(repoId) ?? 0).toBe(n)
    // Items with no code repository are in No repository, and not in any repository's count.
    expect([...counts.values()].reduce((a, b) => a + b, 0)).toBe([...byLane.values()].reduce((a, b) => a + b, 0))
  })

  it('breaks ties between lanes by the name the view shows, not the key', () => {
    const lane = (key: string) => ({ ...spaceLanes(input, 'acme', 'repo')[0], key, mine: [], running: [], live: [] }) as HomeLane
    const names: Record<string, string> = { 'a:z': 'Agents', 'b:a': 'Zebra' }
    expect([lane('b:a'), lane('a:z')].sort(byNeedNamed((l) => names[l.key])).map((l) => l.key)).toEqual(['a:z', 'b:a'])
  })

  it('orders lanes by what waits, then the oldest, then what runs, then the name', () => {
    const order = scopeLanes(input, { kind: 'all' }, 'repo').map((l) => l.key)
    expect(order.slice(0, 3)).toEqual(['repo:site', 'repo:atlas', 'no-repo:acme'].sort((a, b) => order.indexOf(a) - order.indexOf(b)))
    const mine = (n: number, since = ago(10)) => ({ ...spaceLanes(input, 'acme', 'repo')[0], mine: Array.from({ length: n }, () => ({ since }) as never), running: [], live: [] })
    expect(byNeed(mine(2), mine(1))).toBeLessThan(0)
    expect(byNeed(mine(1, ago(50)), mine(1, ago(5)))).toBeLessThan(0)
    const calm = scopeLanes(input, { kind: 'all' }, 'repo').filter((l) => !l.mine.length)
    expect(calm.map((l) => l.running.length + l.live.length)).toEqual(calm.map((l) => l.running.length + l.live.length).sort((a, b) => b - a))
  })

  it('narrows items and workspaces by the same lane keys, for each kind of scope', () => {
    expect(scopeItems(input, { kind: 'all' })).toHaveLength(input.items.length)
    expect(scopeItems(input, { kind: 'space', space: 'acme' }).every((i) => i.space === 'acme')).toBe(true)
    expect(scopeItems(input, { kind: 'repo', space: 'acme', repoId: 'site' }).map((i) => i.id).sort()).toEqual(ids(find(spaceLanes(input, 'acme', 'repo'), 'repo:site')).sort())
    expect(scopeItems(input, { kind: 'channel', space: 'acme', channel: 'sso' }).map((i) => i.id).sort()).toEqual(['project:sso:w1', 'task:t-part', 'ws:kyoto'])
    expect(scopeListed(input, { kind: 'repo', space: 'acme', repoId: 'site' }).map((t) => t.ws.id).sort()).toEqual(['kyoto', 'work1', 'work2'])
    expect(scopeListed(input, { kind: 'channel', space: 'acme', channel: 'org' }).map((t) => t.ws.id)).toEqual(['work2'])
    expect(scopeListed(input, { kind: 'space', space: null }).map((t) => t.ws.id).sort()).toEqual(['lisbon', 'osaka'])
  })

  it('shows a repository’s or a channel’s own lane for that scope', () => {
    expect(scopeLanes(input, { kind: 'repo', space: 'acme', repoId: 'site' }, 'channel').map((l) => l.key)).toEqual(['repo:site'])
    expect(scopeLanes(input, { kind: 'channel', space: 'acme', channel: 'sso' }, 'repo').map((l) => l.key)).toEqual(['channel:acme:sso'])
  })
})

describe('the scope Home resolves', () => {
  const snapshot = fixture()
  const view = { repo: null, homeChannel: null, homeScope: 'all' as const, space: null }

  it('is everything by default, and anything but “space” means everything', () => {
    expect(resolveScope(snapshot, view)).toEqual({ kind: 'all' })
    expect(resolveScope(snapshot, { repo: null, homeChannel: undefined, homeScope: undefined, space: undefined })).toEqual({ kind: 'all' })
  })

  it('is the space once the person narrowed to it, while spaces are on', () => {
    expect(resolveScope(snapshot, { ...view, homeScope: 'space', space: 'acme' })).toEqual({ kind: 'space', space: 'acme' })
    expect(resolveScope(snapshot, { ...view, homeScope: 'space', space: 'gone' })).toEqual({ kind: 'space', space: null })
    expect(resolveScope({ ...snapshot, organizations: [] }, { ...view, homeScope: 'space' })).toEqual({ kind: 'all' })
  })

  it('prefers a channel over the space, and a repository over both', () => {
    const narrowed = { ...view, homeScope: 'space' as const, space: 'acme' }
    expect(resolveScope(snapshot, { ...narrowed, homeChannel: { orgId: 'acme', channel: 'sso' } })).toEqual({ kind: 'channel', space: 'acme', channel: 'sso' })
    expect(resolveScope(snapshot, { ...narrowed, homeChannel: { orgId: 'acme', channel: 'org' } })).toEqual({ kind: 'channel', space: 'acme', channel: 'org' })
    expect(resolveScope(snapshot, { ...narrowed, repo: 'site', homeChannel: { orgId: 'acme', channel: 'sso' } })).toEqual({ kind: 'repo', space: 'acme', repoId: 'site' })
    expect(resolveScope(snapshot, { ...view, repo: 'atlas' })).toEqual({ kind: 'repo', space: null, repoId: 'atlas' })
  })

  it('falls back from a stale channel or repository', () => {
    const narrowed = { ...view, homeScope: 'space' as const, space: 'acme' }
    expect(resolveScope(snapshot, { ...narrowed, homeChannel: { orgId: 'acme', channel: 'deleted' } })).toEqual({ kind: 'space', space: 'acme' })
    expect(resolveScope(snapshot, { ...narrowed, homeChannel: { orgId: 'lumen', channel: 'org' } })).toEqual({ kind: 'space', space: 'acme' })
    expect(resolveScope(snapshot, { ...view, repo: 'gone' })).toEqual({ kind: 'all' })
  })
})

describe('what a lane says about its repository or channel', () => {
  it('lists a channel’s people: the program manager, its steps’ employees and plan owners, never a retired one', () => {
    const snapshot = fixture()
    snapshot.projects!.acme[0] = project('sso', {
      steps: [step('a', 'ada'), step('b', 'lin')],
      plans: [{ version: 1, summary: '', size: 'small', parts: [{ id: 'p', title: 'P', owner: 'new:qa', brief: '', reads: [], writes: 'p.md', dependsOn: [], gate: false }], proposed: [], proposedIds: { qa: 'max' }, taskId: 'x', at: ago(1) } as never]
    })
    expect(channelMembers(snapshot, 'acme', 'sso')).toEqual(['priya', 'ada', 'max'])
    expect(channelMembers(snapshot, 'acme', 'org')).toEqual(['ada', 'max', 'priya'])
    expect(channelMembers(snapshot, 'acme', 'gone')).toEqual([])
  })

  it('counts a repository’s open pull requests (not merged ones) and its working and idle workspaces', () => {
    const snapshot = fixture()
    snapshot.workspaces = snapshot.workspaces.map((w) => (w.id === 'work1' ? { ...w, prInfo: { number: 7, state: 'OPEN' } } : w.id === 'kyoto' ? { ...w, prInfo: { number: 6, state: 'MERGED' } } : w)) as Workspace[]
    const input = lanesInput(snapshot)
    const facts = repoFacts(input.listed, 'site')
    expect(facts.prs.map((w) => w.id)).toEqual(['work1'])
    expect(facts).toMatchObject({ total: 3, working: 2, idle: 0 })
    expect(repoFacts(input.listed, 'atlas')).toMatchObject({ prs: [], total: 2, working: 0, idle: 1 })
  })
})
