// The screenshot fixture's organization (main/screenshots.ts, and so the demo): Acme, with its memory repository and one
// code repository of its own, three AI employees and their work, written as the real services would have left it. Max
// (writer) handed Ada (researcher) part of a launch post and finished it; his push waits in Needs you. Ada asked a
// question that waits for an answer and proposed an organization fact; Max proposed a skill. Lin (triage) is a draft nobody has approved. Its
// repositories sit beside atlas and beacon, which stay in Personal, so every other screen looks as it did. Its projects
// (one under way, two closed, one archived) wait for nothing, so they move no Needs you count: the Channels page.
import { morningTiming, morningTrigger, morningView } from '../shared/morningCheck'
import { nextFire } from '../shared/employeeTriggers'
import path from 'node:path'
import type { ForemanDb } from './db'
import { git, gitOut } from './git'
import { employeeFingerprint, seedMemoryFiles } from './employees'
import { createMemoryRepository } from './organizations'
import type { Store } from './store'
import { DEFAULT_MODEL } from '../shared/agents'
import type { EmployeeAction } from '../shared/employeeActions'
import { defaultEmployee, employeePath, employeePromptFile, employeePromptPath, parseEmployee, serializeEmployee, type EmployeeDefinition, type EmployeeRecord } from '../shared/employees'
import type { EmployeeQuestion, EmployeeRun, EmployeeTask, EmployeeTaskTransition } from '../shared/employeeWork'
import type { Organization } from '../shared/organizations'
import type { Project } from '../shared/projects'
import { skillPath, skillText } from '../shared/skills'
import type { ChatItem, Repo, Session, Workspace } from '../shared/types'

export const ORG_ID = 'org-acme'
export const MEMORY_REPO = 'repo-acme-memory'
const SITE_REPO = 'repo-site'
const MAX = 'e-max1'
const ADA = 'e-ada2'
const LIN = 'e-lin3'
const MAX_WORKSPACE = 'ws-kyoto'
const MAX_TAB = 's-kyoto-run'
const ADA_WORKSPACE = 'ws-lima'
const ADA_TAB = 's-lima-run'

/** What seedScreens lends: where things go, its clock, its git helpers and the store it is filling. */
export interface OrganizationSeed {
  repos: string
  worktrees: string
  store: Store
  minutesAgo: (minutes: number) => string
  commitAll: (dir: string, message: string, minutes: number) => Promise<void>
  makeRepo: (dir: string, files: Record<string, string>) => Promise<void>
  makeWorktree: (repoDir: string, worktree: string, branch: string, committed: Record<string, string>, uncommitted: Record<string, string>) => Promise<void>
  writeFiles: (dir: string, files: Record<string, string>) => Promise<void>
}

/** The organization's ids, for the screens that show it (renderer/src/screens.ts). */
export interface OrganizationFixture {
  orgId: string
  employeeId: string
  // The employee whose question waits for the person (an ask with a recommended option).
  askingEmployeeId: string
  draftEmployeeId: string
  employeeWorkspaceId: string
  employeeChatId: string
}

const SITE_FILES = {
  'README.md': '# Site\n\nacme.dev: the marketing site and the blog.\n',
  'CHANGELOG.md': '# Changelog\n\n## 2.4\n\n- Rate limits on the public API\n- Sign-in returns you to the page you came from\n',
  'blog/2026-11-launch-2.3.md': '# Atlas 2.3\n\nFaster sign-in, and sessions that survive a token refresh.\n'
}

const LAUNCH_POST = `# Atlas 2.4

The public API now has rate limits, and signing in takes you back to the page you came from.

- **Rate limits:** 60 requests a minute per API key; beyond that the API answers 429 with Retry-After.
- **Sign-in:** the page you were on is kept through sign-in, and only pages on acme.dev are followed.
`

// Ada's two skills and the one Max proposes (shared/skills.ts).
const CITE_SOURCES = skillText({
  name: 'cite-sources',
  description: 'Whenever you state a fact about the product: say where it comes from.',
  body: '1. Name the file, the pull request or the person each fact comes from.\n2. When two sources disagree, say both and ask which is right.\n3. Never guess a date: find it, or say you could not.'
})
const RELEASE_DIFF = skillText({
  name: 'release-diff',
  description: 'When asked what changed in a release: list it from the tags, not from memory.',
  body: '1. Find the two release tags.\n2. List the merged pull requests between them, one line each with its number.\n3. Group them by area, customer-facing first.'
})
const LAUNCH_POST_SKILL = skillText({
  name: 'launch-post',
  description: 'When drafting a launch post: lead with what customers can do now.',
  body: '1. Open with one sentence on what customers can do now that they could not before.\n2. Then one bullet per change, its name in bold.\n3. Leave out internal names and pull request numbers.'
})

/** One employee's definition and own prompt as their files say them, read back so its approval fingerprints exactly what they hold. */
function definition(id: string, colour: string, text: Partial<EmployeeDefinition>, patch: (d: EmployeeDefinition) => EmployeeDefinition): { toml: string; prompt: string; definition: EmployeeDefinition } {
  const base = defaultEmployee({ id, colour, repos: ['site'], loadouts: [{ agent: 'claude', model: DEFAULT_MODEL.claude, effort: 'high' }] })
  const made = patch({ ...base, ...text })
  const toml = serializeEmployee(made)
  const prompt = employeePromptFile(made)
  const parsed = parseEmployee(toml, undefined, prompt)
  if (!parsed.definition) throw new Error(`The fixture's ${id} doesn't parse: ${parsed.problems.join(' ')}`)
  return { toml, prompt, definition: parsed.definition }
}

/** The same in every seed, so a demo kept from an earlier launch can be opened on a screen too. */
export const ORGANIZATION_FIXTURE: OrganizationFixture = { orgId: ORG_ID, employeeId: MAX, askingEmployeeId: ADA, draftEmployeeId: LIN, employeeWorkspaceId: MAX_WORKSPACE, employeeChatId: MAX_TAB }

export async function seedOrganization(seed: OrganizationSeed): Promise<OrganizationFixture> {
  const { store, minutesAgo, commitAll } = seed
  const at = minutesAgo
  const db = store.db as ForemanDb

  // ---- its repositories: the memory repository Foreman made, and the site ----
  const memory = await createMemoryRepository(seed.repos, 'acme-memory', 'Acme')
  const site = path.join(seed.repos, 'site')
  await seed.makeRepo(site, SITE_FILES)

  const max = definition(MAX, 'orange', {
    name: 'Max',
    role: 'Writer',
    description: 'Writes the release notes and launch posts for acme.dev.',
    personality: 'Concise and friendly.',
    responsibilities: ['Draft a launch post for every release', 'Keep CHANGELOG.md and the blog in step'],
    ask_me_about: 'Release notes, the blog',
    instructions: 'Write in plain words for customers, not engineers. Push drafts to a branch; never publish.'
  }, (d) => ({
    ...d,
    access: { ...d.access, repos: { site: 'write' }, memory_write: ['org/docs'], delegate_to: [ADA] },
    triggers: [{ kind: 'schedule', id: 'monday-notes', prompt: 'Draft this week’s release notes from what merged.', recurrence: 'weekly', start_date: '2026-11-02', time: '09:00', timezone: 'Europe/London', weekdays: [1], missed: 'skip', overlap: 'skip', enabled: true }]
  }))
  const ada = definition(ADA, 'pink', {
    name: 'Ada',
    role: 'Researcher',
    description: 'Finds out what changed and why, from the code, the changelog and the pull requests.',
    personality: 'Thorough and data-driven.',
    responsibilities: ['Answer questions about what changed in a release', 'Keep memory/org/PROJECT.md current'],
    ask_me_about: 'What changed, and when',
    instructions: 'Say where each fact comes from. Ask when two sources disagree.'
  }, (d) => d)
  const lin = definition(LIN, 'teal', {
    name: 'Lin',
    role: 'Triage',
    description: 'Reads new issues each morning and labels them.',
    personality: 'Direct.',
    responsibilities: ['Label new issues', 'Flag anything that looks like an outage'],
    instructions: 'Label new issues by area. Never close one.'
  }, (d) => d)

  await seed.writeFiles(memory, {
    [employeePath(MAX)]: max.toml,
    [employeePath(ADA)]: ada.toml,
    [employeePath(LIN)]: lin.toml,
    [employeePromptPath(MAX)]: max.prompt,
    [employeePromptPath(ADA)]: ada.prompt,
    [employeePromptPath(LIN)]: lin.prompt,
    ...seedMemoryFiles(max.definition),
    ...seedMemoryFiles(ada.definition),
    ...seedMemoryFiles(lin.definition),
    'memory/org/PROJECT.md': '# Acme\n\nAcme makes Atlas, the customer web app, and Beacon, its status page.\n\n- Releases ship on Tuesdays.\n- The blog lives in the site repository, under blog/.\n',
    'memory/org/instructions.md': '# Instructions\n\nWrite for customers. Never publish or merge: push to a branch and let a person decide.\n'
  })
  await commitAll(memory, 'Add Max, Ada and Lin', 3 * 24 * 60 - 30)
  // Ada's skills (shared/skills.ts, docs/ai-employees.md §5.5): one the person wrote, one she proposed and they kept.
  await seed.writeFiles(memory, { [skillPath(ADA, 'cite-sources')]: CITE_SOURCES })
  await commitAll(memory, `Add ${ADA}’s skill cite-sources`, 2 * 24 * 60)
  await seed.writeFiles(memory, { [skillPath(ADA, 'release-diff')]: RELEASE_DIFF })
  await commitAll(memory, `Keep ${ADA}’s proposal for ${skillPath(ADA, 'release-diff')}\n\nForeman-Proposed-By: ${ADA}\nForeman-Kept-By: person`, 26 * 60)
  const blobOf =async (file: string) => (await gitOut(memory, ['rev-parse', `HEAD:${file}`])).trim()
  const approved = { max: await blobOf(employeePath(MAX)), ada: await blobOf(employeePath(ADA)), maxPrompt: await blobOf(employeePromptPath(MAX)), adaPrompt: await blobOf(employeePromptPath(ADA)) }
  // Each run's memory is committed as its employee, with who made it, in which run, for which task.
  const commitAs = async (employee: string, name: string, runId: string, taskId: string, subject: string, minutes: number) => {
    await git(memory, ['add', '-A'])
    await git(memory, ['-c', `user.name=${name}`, '-c', `user.email=${employee}@employees.foreman`, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', subject, '-m', `Foreman-Employee: ${employee}\nForeman-Run: ${runId}\nForeman-Task: ${taskId}`], {
      env: { GIT_AUTHOR_DATE: at(minutes), GIT_COMMITTER_DATE: at(minutes) }
    })
  }
  // Ada learned from the person's corrections: last night's tidy-up (main/tidyUp.ts) added one line and merged two into
  // one, each with where it came from; What I've learned on her Overview shows them with Undo, older lines with Forget.
  const day = (minutes: number) => at(minutes).slice(0, 10)
  const learnedNew = `- ${day(8 * 60)}: Requirements come first in every plan and wait for your check before anyone writes. · from #team-accounts-sso (send-back, ${day(2 * 24 * 60)}); #billing-page (send-back, ${day(5 * 24 * 60)})`
  const learnedMerged = `- ${day(8 * 60)}: Keep a small project to at most 3 parts; split bigger asks into two projects. · from earlier lines`
  await seed.writeFiles(memory, {
    [`memory/bots/${ADA}/MEMORY.md`]: [
      '# Ada',
      '',
      `- ${day(9 * 24 * 60)}: Say where each fact comes from: a file, a pull request or a person. · from #release-notes (gate note, ${day(9 * 24 * 60)})`,
      `- ${day(6 * 24 * 60)}: You review every pull request yourself; a passing check doesn’t replace your final look. · from #onboarding-email (answer, ${day(6 * 24 * 60)})`,
      learnedMerged,
      learnedNew,
      ''
    ].join('\n')
  })
  await commitAll(memory, `Tidy up ${ADA}’s memory\n\nForeman-Tidy-Up: ${ADA}\nForeman-Employee: ${ADA}`, 8 * 60)
  const tidyCommit = (await gitOut(memory, ['rev-parse', 'HEAD'])).trim()
  const tidyBlob = (await gitOut(memory, ['rev-parse', `HEAD:memory/bots/${ADA}/MEMORY.md`])).trim()
  await seed.writeFiles(memory, {
    'memory/org/docs/changes-2.4.md': '# What changed in Atlas since 2.3\n\n1. Rate limits on the public API (src/rateLimit.ts).\n2. Sign-in returns to the page you came from (src/redirect.ts).\n',
    [`memory/bots/${ADA}/RECAP.md`]: '# Recap\n\nListed what changed in Atlas since 2.3 for Max, in memory/org/docs/changes-2.4.md.\n'
  })
  await commitAs(ADA, 'Ada', 'run-ada-1', 'task-changes', 'Recap: List what changed in Atlas since 2.3', 62)
  await seed.writeFiles(memory, {
    'memory/org/docs/launch-2.4.md': LAUNCH_POST,
    [`memory/bots/${MAX}/RECAP.md`]: '# Recap\n\nDrafted the Atlas 2.4 launch post from Ada’s list of changes; pushed it to max/launch-2.4, waiting for a person to send the push.\n'
  })
  await commitAs(MAX, 'Max', 'run-max-2', 'task-launch', 'Recap: Write the Atlas 2.4 launch post', 40)

  // ---- Max's and Ada's runs' workspaces in the site ----
  const kyoto = path.join(seed.worktrees, 'site', 'kyoto')
  const lima = path.join(seed.worktrees, 'site', 'lima')
  await seed.makeWorktree(site, kyoto, 'max/launch-2.4', { 'blog/2026-11-launch-2.4.md': LAUNCH_POST }, {})
  // Ada's run reads only: her branch is main as it was.
  await git(site, ['worktree', 'add', '-q', '-b', 'ada/launch-date', lima, 'main'])
  const head = (await gitOut(kyoto, ['rev-parse', 'HEAD'])).trim()

  // ---- state.json: the organization, its repositories, approvals ----
  const repo = (id: string, name: string, rootPath: string): Repo => ({ id, name, rootPath, defaultBranch: 'main', remote: 'origin', hasOrigin: false, local: {}, createdAt: at(3 * 24 * 60), spaceId: ORG_ID })
  store.state.repos.push(repo(MEMORY_REPO, 'acme-memory', memory), repo(SITE_REPO, 'site', site))
  const organization: Organization = { id: ORG_ID, name: 'Acme', memoryRepoId: MEMORY_REPO, programManagerId: ADA, leadEmployeeId: ADA, learnsFromCorrections: true, createdAt: at(3 * 24 * 60) }
  store.state.organizations = [organization]
  // Ada's morning check (shared/morningCheck.ts): on, weekdays at 09:00 London, its last one posted in one channel.
  const morning = morningView({ zone: 'Europe/London' }, 'Europe/London')
  store.state.morningChecks = {
    [ORG_ID]: { zone: 'Europe/London', timing: morningTiming(morning), nextAt: new Date(nextFire(morningTrigger(morning), Date.now()) ?? Date.now()).toISOString(), last: { at: at(4 * 60), findings: 3, channels: 1 } }
  }
  store.state.tidyUps = [
    {
      orgId: ORG_ID, employeeId: ADA, at: at(8 * 60), by: 'night', commit: tidyCommit, blob: tidyBlob, added: [learnedMerged, learnedNew], fresh: [learnedNew], merged: 1, replaced: 0, read: 4,
      retired: [
        { text: `- ${day(12 * 24 * 60)}: Keep a small project to at most 3 parts.`, at: at(8 * 60) },
        { text: `- ${day(10 * 24 * 60)}: Small projects stay at 3 parts or fewer.`, at: at(8 * 60) }
      ]
    }
  ]
  const records: EmployeeRecord[] = [
    { orgId: ORG_ID, id: MAX, state: 'active', approvedFingerprint: employeeFingerprint(max.definition), approvedBlob: approved.max, approvedPromptBlob: approved.maxPrompt, approvedAt: at(3 * 24 * 60 - 25) },
    { orgId: ORG_ID, id: ADA, state: 'active', approvedFingerprint: employeeFingerprint(ada.definition), approvedBlob: approved.ada, approvedPromptBlob: approved.adaPrompt, approvedAt: at(3 * 24 * 60 - 25) },
    { orgId: ORG_ID, id: LIN, state: 'draft' }
  ]
  store.state.employees = records

  const by = (employeeId: string, runId: string, taskId: string, title: string) => ({ via: 'employee' as const, orgId: ORG_ID, employeeId, runId, taskId, title })
  const workspace = (id: string, name: string, branch: string, wsPath: string, minutes: number, extra: Partial<Workspace>): Workspace => ({
    id, repoId: SITE_REPO, name, branch, baseBranch: 'main', path: wsPath, portBase: 50050, state: 'ready', createdAt: at(minutes), ...extra
  })
  store.state.workspaces.push(
    workspace(MAX_WORKSPACE, 'kyoto', 'max/launch-2.4', kyoto, 70, { startedBy: by(MAX, 'run-max-2', 'task-launch', 'Write the Atlas 2.4 launch post'), diffStat: { files: 1, additions: 6, deletions: 0 } }),
    workspace(ADA_WORKSPACE, 'lima', 'ada/launch-date', lima, 30, { startedBy: by(ADA, 'run-ada-3', 'task-date', 'Which day does 2.4 launch?') })
  )
  const tab = (id: string, workspaceId: string, title: string, minutes: number, employeeId: string, runId: string, readOnly: boolean): Session => ({
    id, workspaceId, title, agent: 'claude', model: DEFAULT_MODEL.claude, effort: 'high', fastMode: false, planMode: readOnly, status: 'idle', queue: [],
    lastTurn: { outcome: 'completed', turnId: `${id}-t1`, endedAt: at(minutes) },
    unattended: { employeeRunId: runId, employeeId, orgId: ORG_ID, persona: { mcp: [], ...(readOnly ? { readOnly: true } : {}) } },
    createdAt: at(minutes + 8), lastActivityAt: at(minutes)
  })
  store.state.sessions.push(tab(MAX_TAB, MAX_WORKSPACE, 'Write the Atlas 2.4 launch post', 42, MAX, 'run-max-2', false), tab(ADA_TAB, ADA_WORKSPACE, 'Which day does 2.4 launch?', 22, ADA, 'run-ada-3', true))
  for (const item of runChat(MAX_TAB, MAX, 'run-max-2', 'task-launch', at(50), 'Write the Atlas 2.4 launch post, from Ada’s list of changes, and push it to a branch.', [
    { kind: 'tool', id: `${MAX_TAB}-t1:read`, turnId: `${MAX_TAB}-t1`, name: 'mcp__foreman-app__memory_read', input: { path: 'memory/org/docs/changes-2.4.md' }, status: 'done', output: 'Rate limits on the public API; sign-in returns to the page you came from.' },
    { kind: 'tool', id: `${MAX_TAB}-t1:write`, turnId: `${MAX_TAB}-t1`, name: 'Write', input: { file_path: 'blog/2026-11-launch-2.4.md' }, status: 'done', output: 'The file blog/2026-11-launch-2.4.md has been written.' },
    { kind: 'tool', id: `${MAX_TAB}-t1:push`, turnId: `${MAX_TAB}-t1`, name: 'mcp__foreman-app__request_push', input: {}, status: 'done', output: 'Held for a person: a push of max/launch-2.4 (1 commit ahead of main). It goes once they send it.' }
  ], 'Drafted the post in blog/2026-11-launch-2.4.md and asked to push max/launch-2.4. The push waits for you in Needs you.')) await store.appendChat(MAX_TAB, item)
  for (const item of runChat(ADA_TAB, ADA, 'run-ada-3', 'task-date', at(30), 'Find out which day Atlas 2.4 launches, so the post can say it.', [
    { kind: 'tool', id: `${ADA_TAB}-t1:ask`, turnId: `${ADA_TAB}-t1`, name: 'mcp__foreman-app__ask_person', input: { question: 'Which day does Atlas 2.4 launch?' }, status: 'done', output: 'Asked. Your task waits for the answer; the run can end.' }
  ], 'CHANGELOG.md says 2.4 ships this week, and PROJECT.md says releases ship on Tuesdays, but the 2.3 post went out on a Thursday. I asked which day.')) await store.appendChat(ADA_TAB, item)

  // ---- foreman.db: tasks, their logs, runs, the question, the held push and a proposal ----
  const task = (t: Partial<EmployeeTask> & Pick<EmployeeTask, 'id' | 'employeeId' | 'title' | 'body' | 'from' | 'state'>, minutes: number, updated: number): EmployeeTask => ({
    orgId: ORG_ID, requestId: `req-${t.id}`, rootId: t.id, parentId: null, targetRepoId: SITE_REPO, depth: 0, createdAt: at(minutes), updatedAt: at(updated), ...t
  })
  const tasks: EmployeeTask[] = [
    task({ id: 'task-launch', employeeId: MAX, title: 'Write the Atlas 2.4 launch post', body: 'Write the Atlas 2.4 launch post, from what changed, and push it to a branch for me to look at.', from: 'person', cause: 'person', state: 'closed', closureReason: 'done', resultSummary: 'Drafted the Atlas 2.4 launch post and asked to push it to max/launch-2.4.', result: { status: 'done', summary: 'Drafted the Atlas 2.4 launch post and asked to push it to max/launch-2.4.', artifacts: ['memory/org/docs/launch-2.4.md'], runId: 'run-max-2', at: at(41) } }, 90, 41),
    task({ id: 'task-changes', employeeId: ADA, title: 'List what changed in Atlas since 2.3', body: 'List what changed in Atlas since 2.3, customer-facing changes first.', from: 'employee', rootId: 'task-launch', parentId: 'task-launch', depth: 1, cause: 'run:run-max-1', requestedBy: { employeeId: MAX, name: 'Max', taskId: 'task-launch', runId: 'run-max-1' }, contract: { expecting: 'A list in memory/org/docs/changes-2.4.md' }, state: 'closed', closureReason: 'done', resultSummary: 'Two customer-facing changes: API rate limits, and sign-in returning to the page you came from.', result: { status: 'done', summary: 'Two customer-facing changes: API rate limits, and sign-in returning to the page you came from.', artifacts: ['memory/org/docs/changes-2.4.md'], runId: 'run-ada-1', at: at(62) } }, 84, 62),
    task({ id: 'task-date', employeeId: ADA, title: 'Which day does 2.4 launch?', body: 'Find out which day Atlas 2.4 launches, so the post can say it.', from: 'person', cause: 'person', state: 'waiting', waitingOn: 'person', reason: 'Which day does Atlas 2.4 launch?', question: { id: 'q-date', question: 'Which day does Atlas 2.4 launch?', options: ['Tuesday 17 November', 'Thursday 19 November'], items: [{ question: 'Which day does Atlas 2.4 launch?', options: [{ label: 'Tuesday 17 November', detail: 'The usual release day in PROJECT.md.' }, { label: 'Thursday 19 November', detail: 'What 2.3 did; the release branch is cut on Tuesday.' }], recommended: 1, whyRecommended: 'The release checklist in docs says 2.4 follows 2.3’s Thursday.' }], runId: 'run-ada-3', askedAt: at(23) } }, 32, 23),
    task({ id: 'task-monday', employeeId: MAX, title: 'Draft this week’s release notes from what merged.', body: 'Draft this week’s release notes from what merged.', from: 'schedule', cause: 'trigger:monday-notes', trigger: { id: 'monday-notes', plannedAt: at(4 * 24 * 60) }, state: 'closed', closureReason: 'no-follow-on', resultSummary: 'Nothing merged since last Monday’s notes.', result: { status: 'no-update', summary: 'Nothing merged since last Monday’s notes.', runId: 'run-max-0', at: at(4 * 24 * 60 - 6) } }, 4 * 24 * 60, 4 * 24 * 60 - 6)
  ]
  const run = (r: Partial<EmployeeRun> & Pick<EmployeeRun, 'id' | 'taskId' | 'employeeId' | 'attempt' | 'state'>, from: number, to: number): EmployeeRun => ({
    orgId: ORG_ID, started: true, turnIds: [], agent: 'claude', model: DEFAULT_MODEL.claude, effort: 'high', repoId: SITE_REPO, minutes: 30, createdAt: at(from), admittedAt: at(from), startedAt: at(from), endedAt: at(to), updatedAt: at(to), ...r
  })
  const runs: EmployeeRun[] = [
    run({ id: 'run-max-0', taskId: 'task-monday', employeeId: MAX, attempt: 1, state: 'completed', rootId: 'task-monday', causeId: 'trigger:monday-notes', access: 'write', profile: 'no-shell', usage: { costUsd: 0.08, durationMs: 5 * 60_000 } }, 4 * 24 * 60, 4 * 24 * 60 - 6),
    run({ id: 'run-max-1', taskId: 'task-launch', employeeId: MAX, attempt: 1, state: 'completed', parked: true, rootId: 'task-launch', causeId: 'person', access: 'write', profile: 'no-shell', reason: 'Its task waits for the work it handed off, or the time it chose.', usage: { costUsd: 0.12, durationMs: 4 * 60_000 } }, 90, 86),
    run({ id: 'run-ada-1', taskId: 'task-changes', employeeId: ADA, attempt: 1, state: 'completed', rootId: 'task-launch', causeId: 'run:run-max-1', access: 'read', profile: 'no-shell', skills: ['cite-sources', 'release-diff'], skillsUsed: ['cite-sources', 'release-diff'], usage: { costUsd: 0.21, durationMs: 20 * 60_000 } }, 84, 62),
    run({ id: 'run-max-2', taskId: 'task-launch', employeeId: MAX, attempt: 2, state: 'completed', rootId: 'task-launch', causeId: 'results', access: 'write', profile: 'no-shell', workspaceId: MAX_WORKSPACE, sessionId: MAX_TAB, turnIds: [`${MAX_TAB}-t1`], memoryCommit: (await gitOut(memory, ['rev-parse', 'HEAD'])).trim(), usage: { costUsd: 0.34, durationMs: 9 * 60_000 } }, 51, 41),
    run({ id: 'run-ada-3', taskId: 'task-date', employeeId: ADA, attempt: 1, state: 'completed', parked: true, rootId: 'task-date', causeId: 'person', access: 'read', profile: 'no-shell', skills: ['cite-sources', 'release-diff'], skillsUsed: ['cite-sources'], workspaceId: ADA_WORKSPACE, sessionId: ADA_TAB, turnIds: [`${ADA_TAB}-t1`], reason: 'It asked a person; its task waits for the answer.', usage: { costUsd: 0.09, durationMs: 7 * 60_000 } }, 30, 22)
  ]
  const transitions: Omit<EmployeeTaskTransition, 'seq'>[] = [
    { taskId: 'task-monday', runId: null, at: at(4 * 24 * 60), from: null, to: 'open', event: 'saved', detail: 'Fired by its trigger.' },
    { taskId: 'task-monday', runId: 'run-max-0', at: at(4 * 24 * 60), from: 'open', to: 'running', event: 'admitted', detail: 'Attempt 1' },
    { taskId: 'task-monday', runId: 'run-max-0', at: at(4 * 24 * 60 - 6), from: 'running', to: 'closed', event: 'completed' },
    { taskId: 'task-launch', runId: null, at: at(90), from: null, to: 'open', event: 'saved' },
    { taskId: 'task-launch', runId: 'run-max-1', at: at(90), from: 'open', to: 'running', event: 'admitted', detail: 'Attempt 1' },
    { taskId: 'task-launch', runId: 'run-max-1', at: at(86), from: 'running', to: 'waiting', event: 'handed-off', detail: 'Waits for Ada: List what changed in Atlas since 2.3' },
    { taskId: 'task-changes', runId: null, at: at(86), from: null, to: 'open', event: 'saved', detail: 'Handed over by Max.' },
    { taskId: 'task-changes', runId: 'run-ada-1', at: at(84), from: 'open', to: 'running', event: 'admitted', detail: 'Attempt 1' },
    { taskId: 'task-changes', runId: 'run-ada-1', at: at(62), from: 'running', to: 'closed', event: 'completed' },
    { taskId: 'task-launch', runId: 'run-max-2', at: at(51), from: 'waiting', to: 'running', event: 'admitted', detail: 'Attempt 2' },
    { taskId: 'task-launch', runId: 'run-max-2', at: at(41), from: 'running', to: 'closed', event: 'completed' },
    { taskId: 'task-date', runId: null, at: at(32), from: null, to: 'open', event: 'saved' },
    { taskId: 'task-date', runId: 'run-ada-3', at: at(30), from: 'open', to: 'running', event: 'admitted', detail: 'Attempt 1' },
    { taskId: 'task-date', runId: 'run-ada-3', at: at(23), from: 'running', to: 'waiting', event: 'asked', detail: 'Which day does Atlas 2.4 launch?' }
  ]
  const question: EmployeeQuestion = { id: 'q-date', orgId: ORG_ID, taskId: 'task-date', runId: 'run-ada-3', employeeId: ADA, question: 'Which day does Atlas 2.4 launch?', options: ['Tuesday 17 November', 'Thursday 19 November'], items: [{ question: 'Which day does Atlas 2.4 launch?', options: [{ label: 'Tuesday 17 November', detail: 'The usual release day in PROJECT.md.' }, { label: 'Thursday 19 November', detail: 'What 2.3 did; the release branch is cut on Tuesday.' }], recommended: 1, whyRecommended: 'The release checklist in docs says 2.4 follows 2.3’s Thursday.' }], workspaceId: ADA_WORKSPACE, sessionId: ADA_TAB, state: 'open', askedAt: at(23), updatedAt: at(23) }
  const push: EmployeeAction = {
    id: 'act-push', orgId: ORG_ID, employeeId: MAX, taskId: 'task-launch', runId: 'run-max-2', repoId: SITE_REPO, kind: 'push',
    payload: {
      kind: 'push', connection: 'gh’s active account (yatin)', workspaceId: MAX_WORKSPACE, branch: 'max/launch-2.4', base: 'main', head, ahead: 1, commits: [{ sha: head.slice(0, 7), subject: 'Work on max/launch-2.4' }],
      repo: 'site', remote: 'origin', remoteUrl: 'github.com/acme/site', login: 'yatin', diffStat: { files: 1, insertions: 6, deletions: 0 }, files: [{ path: 'blog/2026-11-launch-2.4.md', insertions: 6, deletions: 0 }]
    },
    policy: 'held', state: 'held', key: 'fixture-push-launch', createdAt: at(42), updatedAt: at(42)
  }
  const project = (id: string, slug: string, title: string, created: number, patch: Partial<Project> = {}): Project => ({
    id, orgId: ORG_ID, slug, title, requirement: title, repoId: SITE_REPO, pmId: ADA, phase: 'planning', plans: [], parts: {}, replans: 0,
    steps: [], artifacts: {}, waits: [], decisions: [], notes: [], createdAt: at(created), updatedAt: at(created), ...patch
  })
  const file = (slug: string, name: string, when: number) => [name, { file: name, path: `memory/org/projects/${slug}/${name}`, employeeId: ADA, taskId: 'task-date', version: 1, at: at(when) }] as const
  const DAY = 24 * 60
  // Single sign-on is under way: Ada asked first, the person answered, and the plan she gave from those answers was
  // approved; its requirements are checked and two parts are running (the project screen draws it as a workflow).
  const SSO = 'team-accounts-sso'
  const ssoPlan: Project['plans'][number] = {
    version: 1,
    summary: 'Single sign-on for team accounts with any SAML 2.0 provider, set up by each team’s admin, with passwords kept beside it.',
    size: 'large',
    understood: ['Teams on the Business plan sign in with their company accounts; Okta first.', 'Any SAML 2.0 provider, set up by each team’s admin in Settings.', 'Passwords stay beside single sign-on.'],
    doneWhen: ['A test Okta account signs in end to end.', 'An admin can add, test and turn off their connection without our help.', 'Password sign-in still works for everyone.'],
    outOfScope: ['Requiring single sign-on for a whole team.', 'Syncing people from the provider (SCIM).'],
    assumptions: [],
    followed: ['Requirements come first and wait for your check before anyone writes.', 'Max writes the words in plain language for customers.'],
    parts: [
      { id: 'reqs', title: 'Requirements', owner: ADA, brief: 'Turn the answers into requirements: providers, setup, who can sign in.', reads: [], writes: 'requirements.md', dependsOn: [], gate: true },
      { id: 'copy', title: 'Sign-in page copy', owner: MAX, brief: 'Write the sign-in page’s words for single sign-on.', reads: [], writes: 'sign-in-copy.md', dependsOn: ['reqs'], gate: false },
      { id: 'guide', title: 'Admin setup guide', owner: MAX, brief: 'Write the guide an admin follows to connect their provider.', reads: [], writes: 'setup-guide.md', dependsOn: ['reqs'], gate: false },
      { id: 'review', title: 'Check against requirements', owner: ADA, brief: 'Check the copy and the guide against the requirements.', reads: [], writes: 'review.md', dependsOn: ['copy', 'guide'], gate: false }
    ],
    proposed: [],
    proposedIds: {},
    taskId: 'proj-sso-plan',
    at: at(38),
    status: 'approved'
  }
  const EXPORT = 'csv-export'
  const profilePlan: Project['plans'][number] = {
    version: 1,
    summary: 'A new profile page: Max draws it, you pick, then he builds it behind the old one.',
    size: 'small',
    understood: ['The page shows a person’s name, photo, teams and recent activity.'],
    doneWhen: ['The new page replaces the old one for everyone.'],
    outOfScope: ['Editing teams from the profile.'],
    assumptions: [],
    parts: [
      { id: 'design', title: 'Design the page', owner: MAX, brief: 'Draw three mocks of the profile page.', reads: [], writes: 'design.md', dependsOn: [], gate: true },
      { id: 'build', title: 'Build the page', owner: MAX, brief: 'Build the picked mock and open a pull request.', reads: ['design.md'], writes: 'build.md', dependsOn: [], gate: false, publishes: true }
    ],
    proposed: [],
    proposedIds: {},
    taskId: 'proj-profile-plan',
    at: at(2 * DAY - 30),
    status: 'approved'
  }
  const exportPlan: Project['plans'][number] = {
    version: 1,
    summary: 'Export any report to CSV from its ⋯ menu, with the report’s filters applied.',
    size: 'small',
    understood: ['Anyone who can see a report can export it.'],
    doneWhen: ['A report exports to CSV with its filters applied.'],
    outOfScope: ['Scheduled exports.'],
    assumptions: [],
    parts: [{ id: 'build', title: 'Build the export', owner: MAX, brief: 'Add Export to CSV to the report menu, then open a pull request.', reads: [], writes: 'build.md', dependsOn: [], gate: false, publishes: true }],
    proposed: [],
    proposedIds: {},
    taskId: 'proj-export-plan',
    at: at(290),
    status: 'approved'
  }
  const projects: Project[] = [
    project('proj-sso', SSO, 'Single sign-on for team accounts', 50, {
      phase: 'working',
      updatedAt: at(10),
      asks: [
        {
          round: 1,
          taskId: 'proj-sso-ask',
          understood: ['Teams on the Business plan want to sign in with their company accounts.'],
          questions: [
            { question: 'Which identity providers must work first?', why: 'So I don’t guess Okta only.', options: [{ label: 'Okta only' }, { label: 'Okta and Azure AD' }, { label: 'Any SAML 2.0 provider' }] },
            { question: 'Who sets up a team’s connection?', why: 'It decides whether we build a settings page.', options: [{ label: 'Each team’s admin, in Settings' }, { label: 'Our support team' }] },
            { question: 'Does password sign-in stay?', options: [] }
          ],
          at: at(48),
          answers: ['Any SAML 2.0 provider', 'Each team’s admin, in Settings', 'Yes, beside single sign-on.'],
          answeredAt: at(44)
        }
      ],
      plan: ssoPlan,
      plans: [ssoPlan],
      parts: { reqs: { state: 'done', round: 1 }, copy: { state: 'running', round: 1 }, guide: { state: 'running', round: 1 }, review: { state: 'pending', round: 0 } },
      steps: [
        { kind: 'plan', round: 1, taskId: 'proj-sso-ask', employeeId: ADA, state: 'done', summary: 'Three questions before I plan.', startedAt: at(50), endedAt: at(48) },
        { kind: 'plan', round: 2, taskId: 'proj-sso-plan', employeeId: ADA, state: 'done', summary: 'Four parts; you check the requirements.', startedAt: at(43), endedAt: at(38) },
        { kind: 'part', partId: 'reqs', round: 1, taskId: 'proj-sso-reqs', employeeId: ADA, state: 'done', summary: 'Requirements written.', startedAt: at(36), endedAt: at(20) },
        { kind: 'part', partId: 'copy', round: 1, taskId: 'proj-sso-copy', employeeId: MAX, state: 'running', startedAt: at(12) },
        { kind: 'part', partId: 'guide', round: 1, taskId: 'proj-sso-guide', employeeId: MAX, state: 'running', startedAt: at(12) }
      ],
      artifacts: Object.fromEntries([file(SSO, 'plan.md', 38), file(SSO, 'requirements.md', 20)]),
      decisions: [
        { waitKind: 'plan', decision: 'approve', at: at(37) },
        { waitKind: 'gate', partId: 'reqs', decision: 'approve', at: at(13) }
      ]
    }),
    // Dark mode waits for the person's answers before Ada plans it: each option says what it means, and she marks the one
    // she would pick and why (shared/asks.ts); nothing is picked for the person.
    project('proj-dark', 'settings-dark-mode', 'Add dark mode to Settings', 8, {
      phase: 'planning',
      updatedAt: at(2),
      asks: [
        {
          round: 1,
          taskId: 'proj-dark-ask',
          understood: ['A dark theme for the whole app, reachable from Settings.'],
          questions: [
            {
              question: 'Should dark mode follow the computer’s setting, or be a choice in Settings?',
              why: 'Otherwise I’d guess, and the build part changes with it.',
              options: [{ label: 'Follow the computer', detail: 'No new setting; matches how Atlas already handles fonts.' }, { label: 'A choice in Settings', detail: 'Light, Dark, System. One more row in Settings → Appearance.' }],
              recommended: 0,
              whyRecommended: 'smallest change, nothing to explain.'
            },
            {
              question: 'Do the charts on the billing page need dark colours too?',
              why: 'They use their own palette; changing it adds a part.',
              options: [{ label: 'Yes, in this project', detail: 'Adds “Chart colours” to the build part.' }, { label: 'Later', detail: 'Keeps this project to 3 parts; I’d note it as out of scope.' }],
              recommended: 1,
              whyRecommended: 'keeps the project small.'
            },
            {
              question: 'Which screens must be checked in dark before it ships?',
              options: [{ label: 'Sign-in' }, { label: 'Dashboard' }, { label: 'Settings' }, { label: 'Billing' }],
              multi: true
            },
            { question: 'Anything else I should know?', options: [] }
          ],
          at: at(2)
        }
      ],
      waits: [{ id: 'wait-dark-questions', kind: 'questions', since: at(2) }],
      steps: [{ kind: 'plan', round: 1, taskId: 'proj-dark-ask', employeeId: ADA, state: 'done', summary: 'Four questions before I plan.', startedAt: at(6), endedAt: at(2) }]
    }),
    // CSV export is built: Max opened its pull request and follows it (shared/prFollow.ts): a failed check fixed in
    // round 1 of 3, a review comment answered, and now ready for the person's final check.
    project('proj-export', EXPORT, 'Export reports to CSV', 5 * 60, {
      phase: 'working',
      updatedAt: at(4),
      plan: exportPlan,
      plans: [exportPlan],
      parts: { build: { state: 'done', round: 1 } },
      steps: [
        { kind: 'plan', round: 1, taskId: 'proj-export-plan', employeeId: ADA, state: 'done', summary: 'One part: Max builds it and opens the pull request.', startedAt: at(300), endedAt: at(290) },
        { kind: 'part', partId: 'build', round: 1, taskId: 'proj-export-build', employeeId: MAX, state: 'done', summary: 'Export built; pull request #214 opened.', startedAt: at(280), endedAt: at(70) },
        { kind: 'follow-up', partId: 'build', round: 1, taskId: 'proj-export-fix-1', employeeId: MAX, state: 'done', pr: true, question: 'PR #214: fix round 1', summary: 'Fixed the lint errors and pushed.', startedAt: at(64), endedAt: at(52) },
        { kind: 'follow-up', partId: 'build', round: 2, taskId: 'proj-export-answer-1', employeeId: MAX, state: 'done', pr: true, question: 'PR #214: review from maria', summary: 'Answered: the export follows the report’s filters.', startedAt: at(30), endedAt: at(22) }
      ],
      decisions: [{ waitKind: 'plan', decision: 'approve', at: at(288) }],
      follow: {
        workspaceId: MAX_WORKSPACE, employeeId: MAX, partId: 'build', number: 214, url: 'https://github.com/acme/site/pull/214', state: 'following', rounds: 1,
        head: 'c41f9e2', failedHead: 'a83d0b1', seen: ['c-77'], passedHead: 'c41f9e2', readyHead: 'c41f9e2', answered: 1,
        log: [
          { at: at(70), kind: 'following', head: 'a83d0b1' },
          { at: at(64), kind: 'round', round: 1, checks: ['lint'], head: 'a83d0b1' },
          { at: at(48), kind: 'passed', head: 'b2e6c90' },
          { at: at(30), kind: 'answering', who: 'maria', file: 'src/reports/export.ts', count: 1 },
          { at: at(4), kind: 'ready', approvals: 1, head: 'c41f9e2' }
        ]
      }
    }),
    // The profile page has a part with nothing new since yesterday: Ada's morning check posted in its channel.
    project('proj-profile', 'profile-page', 'Redesign the profile page', 2 * DAY, {
      phase: 'working',
      updatedAt: at(4 * 60),
      plan: profilePlan,
      plans: [profilePlan],
      parts: { design: { state: 'gate', round: 1 }, build: { state: 'running', round: 1 } },
      steps: [
        { kind: 'plan', round: 1, taskId: 'proj-profile-plan', employeeId: ADA, state: 'done', summary: 'Two parts: Max designs, then builds behind the old page.', startedAt: at(2 * DAY - 10), endedAt: at(2 * DAY - 30) },
        { kind: 'part', partId: 'design', round: 1, taskId: 'proj-profile-design', employeeId: MAX, state: 'done', summary: 'Three mocks of the profile page.', startedAt: at(DAY + 300), endedAt: at(DAY + 120) },
        { kind: 'part', partId: 'build', round: 1, taskId: 'proj-profile-build', employeeId: MAX, state: 'running', startedAt: at(19 * 60) }
      ],
      waits: [{ id: 'w-profile-design', kind: 'gate', partId: 'design', since: at(DAY + 120) }],
      decisions: [{ waitKind: 'plan', decision: 'approve', at: at(2 * DAY - 40) }],
      mornings: [
        {
          at: at(4 * 60),
          findings: [
            { kind: 'stuck', partId: 'build', employeeId: MAX, hours: 15, failed: true, workspaceId: MAX_WORKSPACE, sessionId: MAX_TAB },
            { kind: 'ci', number: 212, url: 'https://github.com/acme/site/pull/212', failing: 1, checks: ['lint'], following: { employeeId: MAX, round: 1 } },
            { kind: 'waiting', wait: 'gate', partId: 'design', since: at(DAY + 120) }
          ]
        }
      ]
    }),
    project('proj-metrics', 'weekly-metrics-email', 'A weekly email of the five metrics the team watches', 6 * DAY, {
      phase: 'closed', outcome: 'done', closedAt: at(3 * DAY), updatedAt: at(3 * DAY), artifacts: Object.fromEntries([file('weekly-metrics-email', 'plan.md', 6 * DAY), file('weekly-metrics-email', 'email.md', 4 * DAY), file('weekly-metrics-email', 'test-report.md', 3 * DAY)])
    }),
    project('proj-billing', 'billing-page-refresh', 'Refresh the billing page', 9 * DAY, { phase: 'closed', outcome: 'stopped', closedAt: at(8 * DAY), updatedAt: at(8 * DAY), artifacts: Object.fromEntries([file('billing-page-refresh', 'plan.md', 9 * DAY)]) }),
    project('proj-onboarding', 'onboarding-emails', 'Three onboarding emails for new teams', 40 * DAY, {
      phase: 'closed', outcome: 'done', closedAt: at(35 * DAY), updatedAt: at(30 * DAY), archivedAt: at(30 * DAY), artifacts: Object.fromEntries([file('onboarding-emails', 'plan.md', 40 * DAY), file('onboarding-emails', 'emails.md', 36 * DAY)])
    })
  ]
  db.transaction(() => {
    for (const p of projects) db.putProject(p)
    for (const t of tasks) db.putEmployeeTask(t)
    for (const r of runs) db.putEmployeeRun(r)
    for (const tr of transitions) db.addEmployeeTaskTransition(tr)
    db.putEmployeeQuestion(question)
    db.putEmployeeAction(push)
    db.putEmployeeRoot({ rootId: 'task-launch', orgId: ORG_ID, runsUsed: 3, runsAllowed: 20, descendants: 1, active: 0, state: 'closed', createdAt: at(90), updatedAt: at(41) })
    db.putEmployeeRoot({ rootId: 'task-date', orgId: ORG_ID, runsUsed: 1, runsAllowed: 20, descendants: 0, active: 1, state: 'open', createdAt: at(32), updatedAt: at(23) })
    db.putEmployeeRoot({ rootId: 'task-monday', orgId: ORG_ID, runsUsed: 1, runsAllowed: 20, descendants: 0, active: 0, state: 'closed', createdAt: at(4 * 24 * 60), updatedAt: at(4 * 24 * 60 - 6) })
    // Ada's proposal for the whole organization, with her own reason: a person adds or discards it in Needs you.
    db.putMemoryMutation({
      id: 'mut-proposal', orgId: ORG_ID, runId: 'run-ada-3', state: 'proposed', expectedHead: null, commitId: null, paths: ['memory/org/PROJECT.md'],
      detail: { changes: [{ kind: 'append', path: 'memory/org/PROJECT.md', text: '- 2.3 shipped on a Thursday: check the launch day for each release rather than assuming Tuesday.\n' }], proposal: { employeeId: ADA, taskId: 'task-date', why: '2.3 shipped on a Thursday, though PROJECT.md says Tuesdays.' } },
      createdAt: at(24), updatedAt: at(24)
    })
    // Max's proposed skill, waiting in Needs you with the SKILL.md and why: Keep, Edit… or Decline.
    db.putMemoryMutation({
      id: 'mut-skill', orgId: ORG_ID, runId: 'run-max-2', state: 'proposed', expectedHead: null, commitId: null, paths: [skillPath(MAX, 'launch-post')],
      detail: { changes: [{ kind: 'write', path: skillPath(MAX, 'launch-post'), text: LAUNCH_POST_SKILL, expectedBlob: null }], proposal: { employeeId: MAX, taskId: 'task-launch', why: 'You changed the opening of my last three launch posts the same way: what customers can do now, first.' } },
      createdAt: at(39), updatedAt: at(39)
    })
  })
  return ORGANIZATION_FIXTURE
}

/** A run's one turn: Foreman's message marked as the employee's, what it did, its answer, the end. */
function runChat(sessionId: string, employeeId: string, runId: string, taskId: string, asked: string, ask: string, tools: ChatItem[], reply: string): ChatItem[] {
  const turnId = `${sessionId}-t1`
  return [
    { kind: 'user', id: `${turnId}:user`, turnId, at: asked, text: ask, origin: { kind: 'employee', orgId: ORG_ID, employeeId, runId, taskId } },
    ...tools,
    { kind: 'assistant', id: `${turnId}:a1`, turnId, text: reply },
    { kind: 'result', id: `${turnId}:result`, turnId, ok: true, costUsd: 0.3, durationMs: 8 * 60_000, turns: tools.length + 1 },
    { kind: 'turn-end', id: `turn-end:${turnId}`, turnId, outcome: 'completed', durationMs: 8 * 60_000 }
  ]
}
