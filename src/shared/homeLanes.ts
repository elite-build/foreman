// Home's lanes (docs/ai-employees.md §10): what waits on the person and what runs, grouped into lanes by repository or by
// channel (a channel stands for a team: the organization's own, or one project's), narrowed by a scope (everything, one
// space, one repository, one channel). Pure, so the renderer and the tests read the same rules. Every item is in exactly
// one lane in each grouping, so the lanes' counts add up to what the rail and the Space row say (needsYouCounts).
import { prGlyph } from './attention'
import type { EmployeeTask } from './employeeWork'
import { currentSpace, spaceOf, spacesOn, workspaceRepos, type Organization } from './organizations'
import type { NeedsYouItem } from './needsYou'
import { channelSlug, ownerId, projectLive, projectSlug, type LiveRunInput, type Project, type ProjectLive } from './projects'
import { liveRepo, type Triage } from './triage'
import type { AppSnapshot, Repo, Workspace } from './types'

/** 'org' (the organization's own channel) or a project's id. */
export type ChannelId = string

export type HomeScope =
  | { kind: 'all' }
  | { kind: 'space'; space: string | null }
  | { kind: 'repo'; space: string | null; repoId: string }
  | { kind: 'channel'; space: string; channel: ChannelId }

export type LanesBy = 'repo' | 'channel'
export type LaneKind = 'repo' | 'no-repo' | 'channel' | 'no-channel' | 'agents'

/** The channel Home is narrowed to (held in the store until quit). */
export interface HomeChannel {
  orgId: string
  channel: ChannelId
}

export interface HomeLane {
  // repo:<id> · no-repo:<space|''> · channel:<org>:<org|projectId> · no-channel:<org> · agents:<space|''>
  key: string
  kind: LaneKind
  space: string | null
  // A repository's name, a channel's `#name`; for the other kinds the key (they are named by the view, in its language).
  name: string
  repoId?: string
  orgId?: string
  channel?: ChannelId
  project?: Project
  // What its name narrows to; absent on no-repo, no-channel and agents.
  scope?: HomeScope
  // What waits on the person here, oldest first.
  mine: NeedsYouItem[]
  // Workspaces working now, longest first.
  running: Triage[]
  // Project steps being done now, each with its project.
  live: LaneLive[]
  // Idle workspaces, newest first.
  quiet: Triage[]
}

/** A project step being done now, with the project it belongs to (a repository lane holds several projects'). */
export type LaneLive = ProjectLive & { project: Project }

export interface LanesInput {
  snapshot: AppSnapshot
  // Everything that needs the person, in every space (needsYouOf).
  items: readonly NeedsYouItem[]
  // Every live workspace Home lists, triaged, in every space.
  listed: readonly Triage[]
}

export interface ChannelRef {
  orgId: string
  channel: ChannelId
}

const spaceKey = (space: string | null | undefined): string => space ?? ''
const EMPTY_RUNS: readonly LiveRunInput[] = []

/** An organization's own channel's name: `#acme`. */
export const orgChannelName = (org: Pick<Organization, 'name'>): string => `#${projectSlug(org.name, [])}`

// ---- What the rules read, built once per call ----

interface Ctx {
  snapshot: AppSnapshot
  orgs: readonly Organization[]
  codeRepos: Map<string, Repo>
  taskProjects: Map<string, Project>
  projects: Map<string, Project>
  projectByWorkspace: Map<string, Project>
  tasks: Map<string, EmployeeTask>
}

function context(snapshot: AppSnapshot): Ctx {
  const orgs = snapshot.organizations ?? []
  const projects = new Map<string, Project>()
  const projectByWorkspace = new Map<string, Project>()
  for (const list of Object.values(snapshot.projects ?? {})) {
    for (const p of list) {
      projects.set(p.id, p)
      if (p.workspaceId && p.workspaceId !== p.fromWorkspaceId) projectByWorkspace.set(p.workspaceId, p)
    }
  }
  const tasks = new Map<string, EmployeeTask>()
  for (const work of Object.values(snapshot.employeeWork ?? {})) {
    for (const t of Object.values(work.last ?? {})) tasks.set(t.id, t)
    for (const t of work.tasks) tasks.set(t.id, t)
  }
  return {
    snapshot,
    orgs,
    codeRepos: new Map(workspaceRepos(snapshot.repos, orgs).map((r) => [r.id, r])),
    taskProjects: taskProjects(snapshot),
    projects,
    projectByWorkspace,
    tasks
  }
}

/** Whether a space has channels: an organization with a memory repository whose roster is in the snapshot. */
export function hasChannels(snapshot: Pick<AppSnapshot, 'organizations' | 'employees'>, space: string | null | undefined): boolean {
  if (!space) return false
  const org = snapshot.organizations?.find((o) => o.id === space)
  return Boolean(org?.memoryRepoId && snapshot.employees?.[org.id])
}

/**
 * Every task of a listed project, by task id: the tasks its steps made (closed ones too) and the open tasks that carry
 * its mark. What puts an employee's question, held action or proposal in a project's channel.
 */
export function taskProjects(snapshot: Pick<AppSnapshot, 'projects' | 'employeeWork'>): Map<string, Project> {
  const out = new Map<string, Project>()
  const byId = new Map<string, Project>()
  for (const list of Object.values(snapshot.projects ?? {})) {
    for (const p of list) {
      byId.set(p.id, p)
      for (const s of p.steps) out.set(s.taskId, p)
    }
  }
  for (const work of Object.values(snapshot.employeeWork ?? {})) {
    for (const t of work.tasks) {
      const p = t.project ? byId.get(t.project.id) : undefined
      if (p && !out.has(t.id)) out.set(t.id, p)
    }
  }
  return out
}

function validRef(ctx: Ctx, ref: ChannelRef | null): ChannelRef | null {
  if (!ref || !hasChannels(ctx.snapshot, ref.orgId)) return null
  return ref.channel === 'org' || ctx.projects.get(ref.channel)?.orgId === ref.orgId ? ref : null
}

/** The channel of a task: its project's, or the organization's when it was asked there. */
function taskChannel(ctx: Ctx, task: EmployeeTask): ChannelRef | null {
  const p = ctx.taskProjects.get(task.id)
  if (p) return { orgId: p.orgId, channel: p.id }
  return task.channel === 'org' ? { orgId: task.orgId, channel: 'org' } : null
}

/** The rules from a task id on, first match wins; shared by items and workspaces. */
function channelOf(ctx: Ctx, from: { taskId?: string; task?: EmployeeTask; workspaceId?: string }): ChannelRef | null {
  const p = from.taskId ? ctx.taskProjects.get(from.taskId) : undefined
  if (p) return validRef(ctx, { orgId: p.orgId, channel: p.id })
  const byWorkspace = from.workspaceId ? ctx.projectByWorkspace.get(from.workspaceId) : undefined
  if (byWorkspace) return validRef(ctx, { orgId: byWorkspace.orgId, channel: byWorkspace.id })
  const task = from.task ?? (from.taskId ? ctx.tasks.get(from.taskId) : undefined)
  if (!task) return null
  const own = taskChannel(ctx, task)
  if (own) return validRef(ctx, own)
  // A hand-off: the channel its chain's root was asked in (one hop).
  const root = task.rootId !== task.id ? ctx.tasks.get(task.rootId) : undefined
  return root ? validRef(ctx, taskChannel(ctx, root)) : null
}

function itemChannelIn(ctx: Ctx, item: NeedsYouItem): ChannelRef | null {
  if (item.kind === 'project' && item.project) return validRef(ctx, { orgId: item.project.orgId, channel: item.project.id })
  const by = item.triage?.ws.startedBy?.via === 'employee' ? item.triage.ws.startedBy : undefined
  const taskId = item.task?.id ?? item.action?.taskId ?? item.proposal?.taskId ?? by?.taskId
  return channelOf(ctx, { taskId, task: item.task, workspaceId: item.triage?.ws.id })
}

/** The channel an item belongs to (null: none). First match wins: a project's own wait; its task in a project; its workspace a project's; a task asked in the organization's channel, or whose chain's root was. */
export function itemChannel(item: NeedsYouItem, snapshot: AppSnapshot, tasksOfProjects: Map<string, Project> = taskProjects(snapshot)): ChannelRef | null {
  return itemChannelIn({ ...context(snapshot), taskProjects: tasksOfProjects }, item)
}

function workspaceChannelIn(ctx: Ctx, ws: Workspace): ChannelRef | null {
  const by = ws.startedBy?.via === 'employee' ? ws.startedBy : undefined
  return channelOf(ctx, { taskId: by?.taskId, workspaceId: ws.id })
}

/** The channel a live workspace belongs to (the same rules, from its task on). */
export function workspaceChannel(ws: Workspace, snapshot: AppSnapshot, tasksOfProjects: Map<string, Project> = taskProjects(snapshot)): ChannelRef | null {
  return workspaceChannelIn({ ...context(snapshot), taskProjects: tasksOfProjects }, ws)
}

// ---- Lane keys ----

const repoKey = (id: string) => `repo:${id}`
const noRepoKey = (space: string | null) => `no-repo:${spaceKey(space)}`
const channelKey = (orgId: string, channel: ChannelId) => `channel:${orgId}:${channel}`
const noChannelKey = (orgId: string) => `no-channel:${orgId}`
const agentsKey = (space: string | null) => `agents:${spaceKey(space)}`

function repoLaneKeyIn(ctx: Ctx, repoId: string | undefined, space: string | null): string {
  const repo = repoId ? ctx.codeRepos.get(repoId) : undefined
  return repo && spaceOf(repo, ctx.orgs) === space ? repoKey(repo.id) : noRepoKey(space)
}

/** The repository lane an item is in: its code repository, else No repository (memory proposals, pauses, tasks with no repository). */
export function repoLaneKey(item: NeedsYouItem, snapshot: AppSnapshot): string {
  return repoLaneKeyIn(context(snapshot), item.repoId, item.space)
}

/** How many items wait in each repository's lane (by repository id), the numbers the lanes and the links on Home show; the rail's badges read them. */
export function repoNeedCounts(items: readonly NeedsYouItem[], snapshot: AppSnapshot): Map<string, number> {
  const ctx = context(snapshot)
  const counts = new Map<string, number>()
  for (const item of items) {
    const key = repoLaneKeyIn(ctx, item.repoId, item.space)
    if (key.startsWith('repo:')) counts.set(key.slice(5), (counts.get(key.slice(5)) ?? 0) + 1)
  }
  return counts
}

function channelLaneKeyIn(ctx: Ctx, space: string | null, ref: ChannelRef | null, employee: boolean): string {
  // Personal, and an organization with no channels, have one lane for everything.
  if (!space || !hasChannels(ctx.snapshot, space)) return agentsKey(space)
  if (ref && ref.orgId === space) return channelKey(space, ref.channel)
  return employee ? noChannelKey(space) : agentsKey(space)
}

/** The channel lane an item is in: its channel, else Outside channels (an employee's), else Agents. */
export function channelLaneKey(item: NeedsYouItem, snapshot: AppSnapshot): string {
  const ctx = context(snapshot)
  return channelLaneKeyIn(ctx, item.space, itemChannelIn(ctx, item), Boolean(item.employeeId))
}

function wsSpace(ctx: Ctx, ws: Workspace): string | null {
  const repo = ctx.snapshot.repos.find((r) => r.id === ws.repoId)
  return repo ? spaceOf(repo, ctx.orgs) : null
}

function itemKey(ctx: Ctx, item: NeedsYouItem, by: LanesBy): string {
  return by === 'repo' ? repoLaneKeyIn(ctx, item.repoId, item.space) : channelLaneKeyIn(ctx, item.space, itemChannelIn(ctx, item), Boolean(item.employeeId))
}

function workspaceKey(ctx: Ctx, ws: Workspace, by: LanesBy): string {
  const space = wsSpace(ctx, ws)
  return by === 'repo' ? repoLaneKeyIn(ctx, ws.repoId, space) : channelLaneKeyIn(ctx, space, workspaceChannelIn(ctx, ws), ws.startedBy?.via === 'employee')
}

// ---- Lanes ----

function blank(key: string, kind: LaneKind, space: string | null, name: string, extra: Partial<HomeLane> = {}): HomeLane {
  return { key, kind, space, name, mine: [], running: [], live: [], quiet: [], ...extra }
}

/** A lane from its key (the keys above), or undefined when what it names is gone. */
function laneOf(ctx: Ctx, key: string): HomeLane | undefined {
  const at = key.indexOf(':')
  const kind = key.slice(0, at) as LaneKind
  const rest = key.slice(at + 1)
  if (kind === 'repo') {
    const repo = ctx.codeRepos.get(rest)
    if (!repo) return undefined
    const space = spaceOf(repo, ctx.orgs)
    return blank(key, kind, space, repo.name, { repoId: repo.id, scope: { kind: 'repo', space, repoId: repo.id } })
  }
  if (kind === 'no-repo') return blank(key, kind, rest || null, key)
  if (kind === 'agents') return blank(key, kind, rest || null, key)
  if (kind === 'no-channel') return blank(key, kind, rest, key, { orgId: rest })
  if (kind === 'channel') {
    const cut = rest.indexOf(':')
    const orgId = rest.slice(0, cut)
    const channel = rest.slice(cut + 1)
    const org = ctx.orgs.find((o) => o.id === orgId)
    if (!org) return undefined
    const scope: HomeScope = { kind: 'channel', space: orgId, channel }
    if (channel === 'org') return blank(key, kind, orgId, orgChannelName(org), { orgId, channel, scope })
    const project = ctx.projects.get(channel)
    return project ? blank(key, kind, orgId, `#${channelSlug(project)}`, { orgId, channel, project, scope }) : undefined
  }
  return undefined
}

const byAge = (a: { since: string }, b: { since: string }) => a.since.localeCompare(b.since)

/** The lanes of one space (null: Personal), grouped by repository or by channel; every item and workspace of the space is in one. */
export function spaceLanes(input: LanesInput, space: string | null, by: LanesBy): HomeLane[] {
  const ctx = context(input.snapshot)
  return spaceLanesIn(ctx, input, space, by)
}

function spaceLanesIn(ctx: Ctx, input: LanesInput, space: string | null, by: LanesBy): HomeLane[] {
  const { snapshot } = ctx
  const channels = hasChannels(snapshot, space)
  // Channel mode in a space with no channels is the one Agents lane (channelLaneKeyIn).
  const mode = by
  const lanes = new Map<string, HomeLane>()
  const ensure = (key: string): HomeLane => {
    let lane = lanes.get(key)
    if (!lane) {
      lane = laneOf(ctx, key) ?? blank(key, 'agents', space, key)
      lanes.set(key, lane)
    }
    return lane
  }
  const projects = space ? (snapshot.projects?.[space] ?? []) : []
  const runsOf = (orgId: string): readonly LiveRunInput[] => snapshot.employeeWork?.[orgId]?.runs ?? EMPTY_RUNS
  const live = projects.map((p) => ({ project: p, live: projectLive(p, runsOf(p.orgId)) }))

  if (mode === 'repo') {
    for (const repo of workspaceRepos(snapshot.repos, ctx.orgs)) if (spaceOf(repo, ctx.orgs) === space) ensure(repoKey(repo.id))
  } else if (!channels) {
    ensure(agentsKey(space))
  } else if (space) {
    ensure(channelKey(space, 'org'))
    for (const p of projects) if (p.phase !== 'closed') ensure(channelKey(space, p.id))
  }

  for (const item of input.items) if (item.space === space) ensure(itemKey(ctx, item, mode)).mine.push(item)
  const inSpace = input.listed.filter((t) => wsSpace(ctx, t.ws) === space)
  for (const t of inSpace) if (t.bucket === 'working') ensure(workspaceKey(ctx, t.ws, mode)).running.push(t)
  for (const { project, live: steps } of live) {
    if (!steps.length) continue
    const key = mode === 'repo' ? repoLaneKeyIn(ctx, project.repoId, space) : channelKey(project.orgId, project.id)
    ensure(key).live.push(...steps.map((l) => ({ ...l, project })))
  }
  for (const t of inSpace) {
    if (t.bucket !== 'idle') continue
    const key = workspaceKey(ctx, t.ws, mode)
    // Idle work alone doesn't make a lane, except Agents.
    const lane = lanes.get(key) ?? (key.startsWith('agents:') ? ensure(key) : undefined)
    lane?.quiet.push(t)
  }

  for (const lane of lanes.values()) {
    lane.mine.sort(byAge)
    lane.running.sort(byAge)
    lane.quiet.sort((a, b) => b.since.localeCompare(a.since))
  }
  return [...lanes.values()]
}

/** Most waiting first, then the one waited longest, then the busiest, then by name as `nameOf` says it (a lane's key is not its name for No repository, Outside channels and Agents). */
export function byNeedNamed(nameOf: (lane: HomeLane) => string): (a: HomeLane, b: HomeLane) => number {
  return (a, b) =>
    b.mine.length - a.mine.length ||
    (a.mine[0] && b.mine[0] ? a.mine[0].since.localeCompare(b.mine[0].since) : 0) ||
    b.running.length + b.live.length - (a.running.length + a.live.length) ||
    nameOf(a).localeCompare(nameOf(b))
}

/** Most waiting first, then the one waited longest, then the busiest, then by name. */
export const byNeed = byNeedNamed((lane) => lane.name)

/** A lane's live project steps, grouped by project (each project once, with its steps). */
export function liveGroups(lane: HomeLane): { project: Project; live: LaneLive[] }[] {
  const groups = new Map<string, { project: Project; live: LaneLive[] }>()
  for (const l of lane.live) {
    const group = groups.get(l.project.id) ?? { project: l.project, live: [] }
    group.live.push(l)
    groups.set(l.project.id, group)
  }
  return [...groups.values()]
}

/** Every space of the snapshot: Personal, then each organization. */
function spacesOf(ctx: Ctx): (string | null)[] {
  return spacesOn(ctx.orgs) ? [null, ...ctx.orgs.map((o) => o.id)] : [null]
}

/** The lanes a scope shows, ordered by need: every space's for all, one space's for a space, its own lane for a repository or channel. */
export function scopeLanes(input: LanesInput, scope: HomeScope, by: LanesBy): HomeLane[] {
  const ctx = context(input.snapshot)
  if (scope.kind === 'all') return spacesOf(ctx).flatMap((s) => spaceLanesIn(ctx, input, s, by)).sort(byNeed)
  if (scope.kind === 'space') return spaceLanesIn(ctx, input, scope.space, by).sort(byNeed)
  const mode: LanesBy = scope.kind === 'repo' ? 'repo' : 'channel'
  const key = scope.kind === 'repo' ? repoKey(scope.repoId) : channelKey(scope.space, scope.channel)
  return spaceLanesIn(ctx, input, scope.space, mode).filter((l) => l.key === key)
}

/** What is in a scope, by the same lane keys the lanes use. */
export function scopeItems(input: LanesInput, scope: HomeScope): NeedsYouItem[] {
  if (scope.kind === 'all') return input.items.slice()
  if (scope.kind === 'space') return input.items.filter((i) => i.space === scope.space)
  const ctx = context(input.snapshot)
  if (scope.kind === 'repo') return input.items.filter((i) => itemKey(ctx, i, 'repo') === repoKey(scope.repoId))
  const key = channelKey(scope.space, scope.channel)
  return input.items.filter((i) => i.space === scope.space && itemKey(ctx, i, 'channel') === key)
}

/** The live workspaces in a scope, by the same lane keys. */
export function scopeListed(input: LanesInput, scope: HomeScope): Triage[] {
  if (scope.kind === 'all') return input.listed.slice()
  const ctx = context(input.snapshot)
  if (scope.kind === 'space') return input.listed.filter((t) => wsSpace(ctx, t.ws) === scope.space)
  if (scope.kind === 'repo') return input.listed.filter((t) => workspaceKey(ctx, t.ws, 'repo') === repoKey(scope.repoId))
  const key = channelKey(scope.space, scope.channel)
  return input.listed.filter((t) => wsSpace(ctx, t.ws) === scope.space && workspaceKey(ctx, t.ws, 'channel') === key)
}

// ---- Scope ----

/** What Home reads of the store to know its scope. */
export interface ScopeView {
  // The sidebar's picked repository (null: All).
  repo: string | null
  homeChannel: HomeChannel | null | undefined
  homeScope: 'all' | 'space' | undefined
  space: string | null | undefined
}

/** The scope Home shows, first match wins: a repository the rail picked; a channel picked; the space; everything. */
export function resolveScope(snapshot: AppSnapshot, view: ScopeView): HomeScope {
  const orgs = snapshot.organizations ?? []
  const repoId = liveRepo(snapshot, view.repo)
  if (repoId) {
    const repo = snapshot.repos.find((r) => r.id === repoId)!
    return { kind: 'repo', space: spaceOf(repo, orgs), repoId }
  }
  const picked = view.homeChannel
  if (picked && hasChannels(snapshot, picked.orgId) && (picked.channel === 'org' || snapshot.projects?.[picked.orgId]?.some((p) => p.id === picked.channel))) {
    return { kind: 'channel', space: picked.orgId, channel: picked.channel }
  }
  if (spacesOn(orgs) && view.homeScope === 'space') return { kind: 'space', space: currentSpace(orgs, view.space) }
  return { kind: 'all' }
}

/** A string that changes when the scope does (for a hook that must not treat narrowing as news). */
export function scopeKey(scope: HomeScope): string {
  if (scope.kind === 'all') return 'all'
  if (scope.kind === 'space') return `space:${spaceKey(scope.space)}`
  if (scope.kind === 'repo') return `repo:${scope.repoId}`
  return `channel:${scope.space}:${scope.channel}`
}

/** Whether two scopes are the same one. */
export function sameScope(a: HomeScope, b: HomeScope): boolean {
  return scopeKey(a) === scopeKey(b)
}

// ---- Facts ----

/** The people of a channel: a project's program manager, its steps' employees and its plan's part owners; the organization's own channel, every employee. Retired ones left out. */
export function channelMembers(snapshot: AppSnapshot, orgId: string, channel: ChannelId): string[] {
  const roster = snapshot.employees?.[orgId]?.employees ?? []
  const retired = new Set(roster.filter((e) => e.state === 'retired').map((e) => e.id))
  if (channel === 'org') return roster.filter((e) => e.state !== 'retired').map((e) => e.id)
  const project = snapshot.projects?.[orgId]?.find((p) => p.id === channel)
  if (!project) return []
  const plan = project.plan ?? project.plans.at(-1)
  const ids = [project.pmId, ...project.steps.map((s) => s.employeeId), ...(plan?.parts.map((p) => ownerId(plan, p.owner)) ?? [])]
  return [...new Set(ids.filter((id): id is string => Boolean(id) && !retired.has(id as string)))]
}

export interface RepoFacts {
  // Workspaces with a pull request that is still going.
  prs: Workspace[]
  total: number
  working: number
  idle: number
}

/** What a repository's lane says about it: its open pull requests and how many workspaces work or sit idle. */
export function repoFacts(listed: readonly Triage[], repoId: string): RepoFacts {
  const own = listed.filter((t) => t.ws.repoId === repoId)
  return {
    prs: own.filter((t) => {
      const glyph = prGlyph(t.ws)
      return glyph !== null && glyph.state !== 'merged'
    }).map((t) => t.ws),
    total: own.length,
    working: own.filter((t) => t.bucket === 'working').length,
    idle: own.filter((t) => t.bucket === 'idle').length
  }
}
