// The built-in demo computer: the whole app with made-up work, on the phone alone. It is what App Review and a first look
// use before any computer is paired, and what the web build shows for screenshots. Calls answer from memory.
import type { View } from '@shared/api'
import type {
  Api, AppSnapshot, ApprovalRequest, ArchivePreview, ChatItem, CheckResult, ChecksStatus, DiffComment, DiffSelection, GitActionKind, GitStatus, MainEvent, PrCheck, QueuedMessage, Repo,
  Session, SessionPatch, Workspace, WorkspaceDiff, WorkspacePatch
} from '@shared/types'
import type { Computer, ComputerLink, Scope, Status } from '../api/connection'

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()

const repos = [
  { id: 'r-web', name: 'acme-web', rootPath: '~/code/acme-web', defaultBranch: 'main', remote: 'origin', hasOrigin: true },
  { id: 'r-api', name: 'billing-api', rootPath: '~/code/billing-api', defaultBranch: 'main', remote: 'origin', hasOrigin: true, spaceId: 'org-billing' }
] as unknown as Repo[]

const workspace = (id: string, repoId: string, name: string, minutesAgo: number, extra: Partial<Workspace> = {}): Workspace =>
  ({ id, repoId, name, branch: name, baseBranch: 'main', portBase: 50000, state: 'ready', status: 'in-progress', statusAt: at(minutesAgo), ...extra }) as unknown as Workspace

// The repository's own checks, as .foreman/settings.toml would set them.
const CHECKS: { name: string; command: string }[] = [
  { name: 'typecheck', command: 'npm run typecheck' },
  { name: 'lint', command: 'npm run lint' },
  { name: 'test', command: 'npm test -- --run' },
  { name: 'build', command: 'npm run build' }
]
const result = (name: string, status: CheckResult['status'], seconds: number, minutesAgo: number): CheckResult =>
  ({ name, command: CHECKS.find((c) => c.name === name)?.command ?? name, status, durationMs: seconds * 1000, startedAt: at(minutesAgo), exitCode: status === 'failed' ? 1 : 0, logPath: '' }) as CheckResult

const workspaces: Workspace[] = [
  workspace('w-login', 'r-web', 'fix-login-redirect', 2, { diffStat: { files: 3, additions: 48, deletions: 12 } as Workspace['diffStat'] }),
  workspace('w-invoice', 'r-api', 'invoice-export', 9, { pinned: true, labels: ['lb-important'] }),
  workspace('w-a11y', 'r-web', 'checkout-a11y', 6, { diffStat: { files: 7, additions: 118, deletions: 41 } as Workspace['diffStat'] }),
  workspace('w-search', 'r-web', 'search-rewrite', 21, {
    diffStat: { files: 12, additions: 310, deletions: 140 } as Workspace['diffStat'],
    checks: { running: false, results: [result('typecheck', 'passed', 38, 22), result('lint', 'passed', 9, 22), result('test', 'passed', 72, 22), result('build', 'passed', 52, 22)] }
  }),
  workspace('w-tokens', 'r-web', 'dark-mode-tokens', 1500, {
    labels: ['lb-someday'],
    checks: { running: false, results: [result('typecheck', 'failed', 41, 1500), result('lint', 'passed', 8, 1500), result('test', 'passed', 70, 1500), result('build', 'passed', 49, 1500)] }
  }),
  workspace('w-hooks', 'r-api', 'webhook-retries', 4300, { status: 'done' })
]

const session = (id: string, workspaceId: string, title: string, agent: string, model: string, extra: Partial<Session> = {}): Session =>
  ({ id, workspaceId, title, agent, model, status: 'idle', fastMode: false, planMode: false, queue: [], ...extra }) as unknown as Session

const sessions: Session[] = [
  session('s-login', 'w-login', 'Send people back after login', 'claude', 'opus', { status: 'running', turnStartedAt: at(12) }),
  session('s-invoice', 'w-invoice', 'Export invoices', 'codex', 'gpt-6', { status: 'running', turnStartedAt: at(9) }),
  session('s-a11y', 'w-a11y', 'Make checkout work with a screen reader', 'claude', 'opus', {
    status: 'running',
    turnStartedAt: at(6),
    queue: [{ id: 'q-coupon', text: 'Also check the coupon field has a label' } as unknown as QueuedMessage]
  }),
  session('s-search-review', 'w-search', 'Review', 'claude', 'opus', { lastTurn: { outcome: 'completed', endedAt: at(40) } }),
  session('s-search', 'w-search', 'Rewrite search on the new index', 'codex', 'gpt-6', { effort: 'high', lastTurn: { outcome: 'completed', endedAt: at(21) } }),
  session('s-tokens', 'w-tokens', 'Dark mode tokens', 'claude', 'opus', { lastTurn: { outcome: 'completed', endedAt: at(1500) } }),
  session('s-hooks', 'w-hooks', 'Retry failed webhooks', 'claude', 'sonnet', { lastTurn: { outcome: 'completed', endedAt: at(4300) } })
]

const approvals: ApprovalRequest[] = [
  { id: 'a-migrate', sessionId: 's-login', kind: 'tool', toolName: 'Bash', input: { command: 'npm run db:migrate', description: 'Add the return_to column to sessions' }, reason: 'Applies 0042_return_path.sql to your local database.', alternate: 'always-allow', alwaysScope: 'npm run db:migrate' },
  { id: 'a-format', sessionId: 's-invoice', kind: 'question', questions: [{ question: 'Which format should the export use?', header: 'Format', options: [{ label: 'CSV', description: 'csv-stringify · small, opens anywhere' }, { label: 'XLSX', description: 'exceljs · keeps number formats, 1 MB larger' }] }] }
]

const tool = (id: string, turnId: string, name: string, input: Record<string, unknown>, status: 'done' | 'running' = 'done'): ChatItem =>
  ({ kind: 'tool', id, turnId, name, input, status }) as ChatItem

const chats: Record<string, ChatItem[]> = {
  's-login': [
    { kind: 'user', id: 'u1', turnId: 't1', text: 'After login, send people back to the page they came from, not the dashboard.', at: at(14) },
    tool('x1', 't1', 'Read', { file_path: 'src/auth/redirect.ts' }),
    tool('x2', 't1', 'Edit', { file_path: 'src/auth/session.ts' }),
    tool('x3', 't1', 'Write', { file_path: 'migrations/0042_return_path.sql' }),
    { kind: 'assistant', id: 'm1', turnId: 't1', text: "The return path needs its own column on sessions, so I've added a migration. I'd like to run it against your local database." }
  ] as ChatItem[],
  's-invoice': [
    { kind: 'user', id: 'u1', turnId: 't1', text: "Add an export of this month's invoices to the billing page.", at: at(11) },
    tool('x1', 't1', 'Read', { file_path: 'src/invoices/model.ts' }),
    tool('x2', 't1', 'Read', { file_path: 'src/pages/billing.tsx' }),
    tool('x3', 't1', 'Grep', { pattern: 'formatCurrency' }),
    tool('x4', 't1', 'Read', { file_path: 'package.json' }),
    tool('x5', 't1', 'Read', { file_path: 'src/invoices/list.ts' })
  ] as ChatItem[],
  's-a11y': [
    { kind: 'user', id: 'u1', turnId: 't1', text: 'Make the checkout form work with a keyboard and a screen reader.', at: at(7) },
    { kind: 'assistant', id: 'm1', turnId: 't1', text: "I'll start with the payment fields, then the focus order, then how errors are announced." },
    tool('x1', 't1', 'Edit', { file_path: 'src/checkout/CardFields.tsx' }),
    tool('x2', 't1', 'Edit', { file_path: 'src/checkout/PaymentForm.tsx' }),
    tool('x3', 't1', 'Edit', { file_path: 'src/checkout/FormErrors.tsx' }),
    { kind: 'assistant', id: 'm2', turnId: 't1', text: 'Running the test suite: 212 of 340 passed, none failed.' },
    tool('x4', 't1', 'Bash', { command: 'npm test', description: 'Running the test suite' }, 'running')
  ] as ChatItem[],
  's-search': [
    { kind: 'user', id: 'u1', turnId: 't1', text: 'Rewrite search on the new index.', at: at(60) },
    tool('x1', 't1', 'Read', { file_path: 'src/search/index.ts' }),
    tool('x2', 't1', 'Edit', { file_path: 'src/search/query.ts' }),
    { kind: 'assistant', id: 'm1', turnId: 't1', text: '## Search is on the new index\n\nQueries now go through `src/search/query.ts`. **12 files changed**, and all 14 checks pass.\n\n- Ranking reads the new `score` column\n- Old index code is *removed*\n- [x] Benchmarks: 3× faster on large repos\n\n| Query | Before | After |\n|---|---:|---:|\n| `auth` | 420 ms | 130 ms |\n| `todo` | 380 ms | 110 ms |' },
    { kind: 'turn-end', id: 'e1', turnId: 't1', outcome: 'completed', durationMs: 1_980_000 }
  ] as ChatItem[],
  's-search-review': [
    { kind: 'user', id: 'u1', turnId: 't1', text: 'Review the diff against main for anything that slows search down.', at: at(45) },
    { kind: 'assistant', id: 'm1', turnId: 't1', text: 'Nothing slower: the three query paths are 3× faster on large repositories. One nit: `score` is read twice in `rank.ts`.' },
    { kind: 'turn-end', id: 'e1', turnId: 't1', outcome: 'completed', durationMs: 240_000 }
  ] as ChatItem[],
  's-tokens': [
    { kind: 'user', id: 'u1', turnId: 't1', text: 'Move the colours onto the new dark-mode tokens.', at: at(1520) },
    { kind: 'assistant', id: 'm1', turnId: 't1', text: 'Done for the buttons and cards. The typecheck fails on one old token name I still have to replace.' },
    { kind: 'turn-end', id: 'e1', turnId: 't1', outcome: 'completed', durationMs: 900_000 }
  ] as ChatItem[]
}

/** The models each agent offers, as the computer's catalog lists them. */
const catalog = {
  agents: {
    claude: { models: [
      { id: 'opus', agent: 'claude', label: 'Opus', description: 'The strongest Claude model', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high', supportsFast: true, contextWindow: 200_000 },
      { id: 'sonnet', agent: 'claude', label: 'Sonnet', description: 'Fast and capable, for most work', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', supportsFast: false, contextWindow: 200_000 },
      { id: 'haiku', agent: 'claude', label: 'Haiku', description: 'Quickest, for small changes', efforts: [], supportsFast: false, contextWindow: 200_000 }
    ] },
    codex: { models: [
      { id: 'gpt-6', agent: 'codex', label: 'GPT-6', description: 'The strongest Codex model', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium', supportsFast: false, contextWindow: 400_000 },
      { id: 'gpt-6-mini', agent: 'codex', label: 'GPT-6 mini', description: 'Faster and cheaper, for small changes', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', supportsFast: false, contextWindow: 400_000 }
    ] }
  },
  outputStyles: []
}

/** Only what the phone reads of each agent's capability record. */
const native = { level: 'native' }
const agentCapabilities = {
  agents: {
    claude: { declares: [], sessions: { modelSwitch: native }, planning: { planMode: native } },
    codex: { declares: [], sessions: { modelSwitch: native }, planning: { planMode: { level: 'none' } } }
  },
  declared: {}
}

const comments = [
  { id: 'c-demo', workspaceId: 'w-login', file: 'src/auth/redirect.ts', line: 16, body: 'A path like //evil.com passes isSameOrigin. Check it starts with a single /.', author: 'user', state: 'pending', createdAt: at(3) }
] as DiffComment[]

/** Where each workspace is on the way to merged: 0 not committed, 1 committed, 2 CI failed, 3 CI running, 4 ready, 5 merged. */
const shipStage: Record<string, number> = { 'w-search': 0 }
const passing = (n: number): PrCheck[] => Array.from({ length: n }, (_, i) => ({ name: ['typecheck', 'lint', 'unit tests', 'build', 'e2e · search page', 'e2e · login', 'storybook', 'bundle size', 'license check', 'docs', 'a11y', 'api schema', 'migrations', 'smoke'][i] ?? `check ${i + 1}`, state: 'success' }) as PrCheck)

const diffs: Record<string, WorkspaceDiff> = {
  'w-search': {
    baseRef: 'main', scope: 'all', truncated: false,
    files: [
      { path: 'src/search/query.ts', status: 'modified', binary: false, additions: 6, deletions: 3, hunks: [{ header: '@@ -80,9 +80,12 @@ export function runQuery(q: Query) {', lines: [
        { type: 'ctx', text: '  const terms = tokenize(q.text)', oldNo: 80, newNo: 80 },
        { type: 'del', text: '  return legacyIndex.search(terms)', oldNo: 81 },
        { type: 'add', text: '  const hits = index.lookup(terms)', newNo: 81 },
        { type: 'add', text: '  return rank(hits, q.limit ?? 50)', newNo: 82 }
      ] }] },
      { path: 'src/search/rank.ts', status: 'added', binary: false, additions: 9, deletions: 0, hunks: [{ header: '@@ -0,0 +1,9 @@', lines: [
        { type: 'add', text: "import type { Hit } from './index'", newNo: 1 },
        { type: 'add', text: '', newNo: 2 },
        { type: 'add', text: 'export function rank(hits: Hit[], limit: number) {', newNo: 3 },
        { type: 'add', text: '  return hits.sort((a, b) => b.score - a.score).slice(0, limit)', newNo: 4 },
        { type: 'add', text: '}', newNo: 5 }
      ] }] }
    ]
  } as unknown as WorkspaceDiff,
  'w-login': {
    baseRef: 'main', scope: 'all', truncated: false,
    files: [
      { path: 'src/auth/redirect.ts', status: 'modified', binary: false, additions: 18, deletions: 6, hunks: [{ header: '@@ -14,9 +14,12 @@ export function afterLogin(req, res) {', lines: [
        { type: 'del', text: "  return res.redirect('/dashboard')", oldNo: 14 },
        { type: 'add', text: '  const back = req.session.returnTo', newNo: 14 },
        { type: 'add', text: '  delete req.session.returnTo', newNo: 15 },
        { type: 'add', text: '  if (back && isSameOrigin(back)) return res.redirect(back)', newNo: 16 },
        { type: 'add', text: "  return res.redirect('/dashboard')", newNo: 17 }
      ] }, { header: '@@ -31,4 +34,7 @@ export function rememberPage(req) {', lines: [
        { type: 'add', text: "  if (req.method !== 'GET') return", newNo: 34 },
        { type: 'add', text: '  req.session.returnTo = req.originalUrl', newNo: 35 }
      ] }] },
      { path: 'src/auth/session.ts', status: 'modified', binary: false, additions: 22, deletions: 6, hunks: [{ header: '@@ -8,6 +8,9 @@ export interface Session {', lines: [
        { type: 'ctx', text: '  userId: string', oldNo: 8, newNo: 8 },
        { type: 'add', text: '  /** Where to send the person after they log in. */', newNo: 9 },
        { type: 'add', text: '  returnTo?: string', newNo: 10 },
        { type: 'ctx', text: '  createdAt: number', oldNo: 9, newNo: 11 }
      ] }] },
      { path: 'migrations/0042_return_path.sql', status: 'added', binary: false, additions: 8, deletions: 0, hunks: [{ header: '@@ -0,0 +1,8 @@', lines: [
        { type: 'add', text: '-- Where to send people after login', newNo: 1 },
        { type: 'add', text: 'ALTER TABLE sessions', newNo: 2 },
        { type: 'add', text: '  ADD COLUMN return_path TEXT;', newNo: 3 },
        { type: 'add', text: '', newNo: 4 },
        { type: 'add', text: '-- down', newNo: 5 },
        { type: 'add', text: 'ALTER TABLE sessions', newNo: 6 },
        { type: 'add', text: '  DROP COLUMN return_path;', newNo: 7 }
      ] }] }
    ]
  } as unknown as WorkspaceDiff
}

function gitStatusOf(ws: Workspace): GitStatus {
  const stage = shipStage[ws.id]
  const base = { branch: ws.branch, baseRef: 'origin/main', upstream: `origin/${ws.branch}`, hasRemote: true, ahead: 0, behind: 0, aheadBase: 0, behindBase: 0, uncommitted: 0, conflicted: false, onBase: false, ghAvailable: true }
  if (stage === undefined) return { ...base, primary: { action: null, label: 'No changes' } } as GitStatus
  if (stage === 0) return { ...base, uncommitted: ws.diffStat?.files ?? 1, primary: { action: 'commit-and-push', label: 'Commit and push' } } as GitStatus
  if (stage === 1) return { ...base, aheadBase: 3, primary: { action: 'create-pr', label: 'Create PR' } } as GitStatus
  const checks = stage === 2
    ? [...passing(12), { name: 'typecheck', state: 'failure' }, { name: 'e2e · search page', state: 'failure' }] as PrCheck[]
    : stage === 3 ? [...passing(9), ...Array.from({ length: 5 }, (_, i) => ({ name: `job ${i + 1}`, state: 'pending' }) as PrCheck)] : passing(14)
  const pr = { number: 418, url: 'https://github.com/acme/acme-web/pull/418', title: 'Rewrite search on the new index', state: stage === 5 ? 'MERGED' : 'OPEN', isDraft: false, mergeable: 'MERGEABLE', baseRefName: 'main', checks, reviewDecision: stage >= 4 ? 'APPROVED' : undefined }
  const primary: GitStatus['primary'] = stage === 2 ? { action: 'fix-errors', label: 'Checks failed', tone: 'red' }
    : stage === 3 ? { action: null, label: 'Checks running…', tone: 'amber' }
    : stage === 4 ? { action: 'merge', label: 'Ready to merge', tone: 'green' }
    : { action: 'archive', label: 'Merged', tone: 'purple' }
  return { ...base, aheadBase: 3, pr, primary } as GitStatus
}

export class DemoLink implements ComputerLink {
  static readonly ID = 'demo'
  readonly computer: Computer = { id: DemoLink.ID, name: 'Demo computer', baseUrl: 'https://demo.invalid', credential: '', pairedAt: at(0), demo: true }
  status: Status = 'live'
  snapshot: AppSnapshot = {
    repos,
    workspaces,
    sessions,
    comments,
    organizations: [{ id: 'org-billing', name: 'Billing team' }],
    labels: [{ id: 'lb-important', name: 'Important', icon: 'flag' }, { id: 'lb-someday', name: 'Someday', icon: 'sunrise' }],
    catalog,
    agentCapabilities,
    repoSettings: {},
    schedules: [],
    occurrences: [],
    settings: { loadouts: [{ agent: 'claude', model: 'opus', fast: false }, { agent: 'codex', model: 'gpt-6', fast: false }] }
  } as unknown as AppSnapshot
  approvals: ApprovalRequest[] = approvals.slice()
  scopes: Scope[] = ['read', 'operate']
  serverName = 'Demo computer'
  serverVersion = 'demo'
  updatedAt = Date.now()
  private listeners = new Set<() => void>()
  private eventListeners = new Set<(event: MainEvent) => void>()

  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  onEvent(listener: (event: MainEvent) => void) { this.eventListeners.add(listener); return () => { this.eventListeners.delete(listener) } }
  view(_view: View | null) {}
  retry() {}
  close() {}

  private changed() { for (const l of this.listeners) l() }
  private emit(event: MainEvent) { for (const l of this.eventListeners) l(event) }

  /** A new snapshot, as the computer sends one: screens that compare by reference see the change. */
  private patchSession(id: string, patch: Partial<Session>) {
    this.snapshot = { ...this.snapshot, sessions: this.snapshot.sessions.map((s) => (s.id === id ? ({ ...s, ...patch } as Session) : s)) }
    this.changed()
  }

  private patchWorkspace(id: string, patch: Partial<Workspace>) {
    this.snapshot = { ...this.snapshot, workspaces: this.snapshot.workspaces.map((w) => (w.id === id ? ({ ...w, ...patch } as Workspace) : w)) }
    this.changed()
  }

  private workspace(id: string): Workspace {
    const found = this.snapshot.workspaces.find((w) => w.id === id)
    if (!found) throw new Error('That workspace is gone.')
    return found
  }

  /** The chat a workspace's git work and check fixes go to: the one asked for, else its newest. */
  private chatOf(workspaceId: string, sessionId?: string): Session | undefined {
    const own = this.snapshot.sessions.filter((s) => s.workspaceId === workspaceId)
    return own.find((s) => s.id === sessionId) ?? own[own.length - 1]
  }

  /** A short exchange in a chat: what was asked of the agent, and its answer. */
  private say(sessionId: string, asked: string, answered: string) {
    const turn = `t${Date.now()}`
    const items = [
      { kind: 'user', id: `u${Date.now()}`, turnId: turn, text: asked, at: new Date().toISOString() },
      { kind: 'assistant', id: `m${Date.now()}`, turnId: turn, text: answered }
    ] as ChatItem[]
    chats[sessionId] = [...(chats[sessionId] ?? []), ...items]
    for (const item of items) this.emit({ type: 'chat-item', sessionId, item })
  }

  private gitAction(workspaceId: string, action: GitActionKind, sessionId?: string) {
    const ws = this.workspace(workspaceId)
    const chat = this.chatOf(workspaceId, sessionId)
    const stage = shipStage[workspaceId] ?? 0
    const step = (next: number) => { shipStage[workspaceId] = next; this.patchWorkspace(workspaceId, { statusAt: new Date().toISOString() }) }
    switch (action) {
      case 'commit-and-push':
        if (chat) this.say(chat.id, 'Commit and push all changes.', `Committed as 3 commits and pushed to \`origin/${ws.branch}\`.`)
        step(1)
        return { disposition: 'started' }
      case 'create-pr':
      case 'create-draft-pr':
        if (chat) this.say(chat.id, action === 'create-pr' ? 'Create a pull request.' : 'Create a draft pull request.', 'Opened #418, "Rewrite search on the new index", against `main`.')
        step(2)
        this.patchWorkspace(workspaceId, { prInfo: { number: 418, state: 'OPEN', url: 'https://github.com/acme/acme-web/pull/418' } })
        return { disposition: 'started' }
      case 'fix-errors':
        if (chat) this.say(chat.id, "Fix the failing CI checks. I've attached the failure logs.", 'Fixed the type error in `query.ts` and the slow wait in the search page test, and pushed. CI is running again.')
        step(3)
        setTimeout(() => step(4), 4000)
        return { disposition: 'started' }
      case 'rerun-checks':
        step(3)
        setTimeout(() => step(4), 4000)
        return null
      case 'automerge':
        step(4)
        return null
      case 'merge':
        if (stage !== 4) throw new Error('It can’t be merged yet.')
        step(5)
        this.patchWorkspace(workspaceId, { status: 'done', prInfo: { number: 418, state: 'MERGED', url: 'https://github.com/acme/acme-web/pull/418' } })
        return null
      default:
        return null
    }
  }

  private checksStatus(workspaceId: string): ChecksStatus {
    const ws = this.workspace(workspaceId)
    const results = ws.checks?.results ?? []
    return { configured: true, running: Boolean(ws.checks?.running), rows: CHECKS.map((c) => ({ ...c, source: 'shared', result: results.find((r) => r.name === c.name), stale: false })) }
  }

  private approvedChecks = new Set<string>()

  call<K extends keyof Api>(method: K, ...args: Parameters<Api[K]>): Promise<Awaited<ReturnType<Api[K]>>> {
    try {
      return Promise.resolve(this.answer(method, args as unknown[]) as Awaited<ReturnType<Api[K]>>)
    } catch (err) {
      return Promise.reject(err)
    }
  }

  private answer(method: keyof Api, args: unknown[]): unknown {
    switch (method) {
      case 'getSnapshot': return this.snapshot
      case 'pendingApprovals': return this.approvals
      case 'getChat': return chats[args[0] as string] ?? []
      case 'getDiff': return diffs[args[0] as string] ?? { baseRef: 'main', scope: 'all', truncated: false, files: [] }
      case 'respondApproval': {
        this.approvals = this.approvals.filter((a) => a.id !== args[0])
        this.emit({ type: 'approval-resolved', id: args[0] as string })
        this.changed()
        return undefined
      }
      case 'sendMessage': {
        const [sessionId, text, options] = args as [string, string, { mode?: string; attachments?: { name: string; path: string; kind: string }[] } | undefined]
        const current = this.snapshot.sessions.find((s) => s.id === sessionId)
        if (current?.status === 'running' && options?.mode === 'queue') {
          this.patchSession(sessionId, { queue: [...current.queue, { id: `q${Date.now()}`, text } as unknown as QueuedMessage] })
          return 'queued'
        }
        // Your comments waiting on the diff go with this message, as the computer sends them.
        if (current) this.snapshot = { ...this.snapshot, comments: this.snapshot.comments.map((c) => (c.workspaceId === current.workspaceId && c.author === 'user' && c.state === 'pending' ? { ...c, state: 'sent' } : c)) }
        const item: ChatItem = { kind: 'user', id: `u${Date.now()}`, turnId: `t${Date.now()}`, text, attachments: options?.attachments, at: new Date().toISOString(), steered: current?.status === 'running' } as ChatItem
        chats[sessionId] = [...(chats[sessionId] ?? []), item]
        this.emit({ type: 'chat-item', sessionId, item })
        return current?.status === 'running' ? 'steered' : 'started'
      }
      // A screenshot from the composer: kept nowhere, as nothing runs here.
      case 'attachData': {
        const [, name] = args as [string, string]
        return { name, path: `.context/attachments/${name}`, kind: 'image' }
      }
      case 'stageAttachment': return `staging/${args[0] as string}`
      case 'steerQueued':
      case 'removeQueued': {
        const [sessionId, messageId] = args as [string, string]
        const current = this.snapshot.sessions.find((s) => s.id === sessionId)
        if (!current) return undefined
        const message = current.queue.find((m) => m.id === messageId)
        this.patchSession(sessionId, { queue: current.queue.filter((m) => m.id !== messageId) })
        if (method === 'steerQueued' && message) {
          const item: ChatItem = { kind: 'user', id: `u${Date.now()}`, turnId: `t${Date.now()}`, text: message.text, at: new Date().toISOString(), steered: true } as ChatItem
          chats[sessionId] = [...(chats[sessionId] ?? []), item]
          this.emit({ type: 'chat-item', sessionId, item })
        }
        return undefined
      }
      case 'gitStatus': return gitStatusOf(this.workspace(args[0] as string))
      case 'gitAction': return this.gitAction(args[0] as string, args[1] as GitActionKind, args[2] as string | undefined)
      case 'checksStatus': return this.checksStatus(args[0] as string)
      case 'runChecks': {
        const [workspaceId, approve] = args as [string, boolean | undefined]
        if (!approve && !this.approvedChecks.has(workspaceId)) {
          return { started: false, consent: [{ name: 'test', command: 'npm test -- --run', previous: 'npm test', source: 'shared' }] }
        }
        this.approvedChecks.add(workspaceId)
        const ws = this.workspace(workspaceId)
        this.patchWorkspace(workspaceId, { checks: { running: true, results: [] } })
        setTimeout(() => {
          if (!this.snapshot.workspaces.find((w) => w.id === workspaceId)?.checks?.running) return
          this.patchWorkspace(workspaceId, { checks: { running: false, results: CHECKS.map((c, i) => result(c.name, 'passed', [36, 8, 70, 50][i] ?? 30, 0)) } })
        }, 3000)
        void ws
        return { started: true }
      }
      case 'cancelChecks': {
        const ws = this.workspace(args[0] as string)
        this.patchWorkspace(ws.id, { checks: { running: false, results: ws.checks?.results ?? [] } })
        return undefined
      }
      case 'fixChecks': {
        const [workspaceId, sessionId] = args as [string, string | undefined]
        const chat = this.chatOf(workspaceId, sessionId)
        if (chat) this.say(chat.id, "Fix the failing checks. I've attached their logs.", 'The typecheck failed on `--surface-2`, an old token name. Replaced it with `--panel`; the checks pass now.')
        return undefined
      }
      case 'addComment': {
        const [workspaceId, file, line, body, selection] = args as [string, string, number, string, DiffSelection | undefined]
        const comment = { id: `c${Date.now()}`, workspaceId, file, line, body, author: 'user', state: 'pending', createdAt: new Date().toISOString(), ...(selection ? { selection } : {}) } as DiffComment
        this.snapshot = { ...this.snapshot, comments: [...this.snapshot.comments, comment] }
        this.changed()
        return undefined
      }
      case 'deleteComment': {
        this.snapshot = { ...this.snapshot, comments: this.snapshot.comments.filter((c) => c.id !== args[0]) }
        this.changed()
        return undefined
      }
      case 'createSession': {
        const [workspaceId, patch] = args as [string, SessionPatch | undefined]
        const id = `s-new-${Date.now()}`
        const created = session(id, workspaceId, '', patch?.agent ?? 'claude', patch?.model ?? 'opus', { effort: patch?.effort, fastMode: Boolean(patch?.fastMode) })
        chats[id] = []
        this.snapshot = { ...this.snapshot, sessions: [...this.snapshot.sessions, created] }
        this.changed()
        return created
      }
      case 'updateSession': {
        const [sessionId, patch] = args as [string, SessionPatch]
        const before = this.snapshot.sessions.find((s) => s.id === sessionId)
        this.patchSession(sessionId, patch as Partial<Session>)
        if (before && patch.model && patch.model !== before.model) {
          const item = { kind: 'notice', id: `n${Date.now()}`, level: 'info', text: `Switched to ${patch.model} for the next message.` } as ChatItem
          chats[sessionId] = [...(chats[sessionId] ?? []), item]
          this.emit({ type: 'chat-item', sessionId, item })
        }
        return undefined
      }
      case 'updateWorkspace': {
        const [workspaceId, patch] = args as [string, WorkspacePatch]
        const next: Partial<Workspace> = {}
        if (patch.name?.trim()) next.name = patch.name.trim()
        if (patch.pinned !== undefined) next.pinned = patch.pinned
        if (patch.labels !== undefined) next.labels = patch.labels
        this.patchWorkspace(workspaceId, next)
        return undefined
      }
      case 'archivePreview': {
        const ws = this.workspace(args[0] as string)
        const running = this.snapshot.sessions.filter((s) => s.workspaceId === ws.id && s.status === 'running').map((s) => ({ sessionId: s.id, title: s.title, model: s.model }))
        const committed = (shipStage[ws.id] ?? 0) > 0
        return { kind: 'worktree', running, checksRunning: false, folder: `~/.foreman/worktrees/${ws.branch}`, branch: ws.branch, uncommitted: committed ? 0 : ws.diffStat?.files ?? 0, unpushed: null, terminals: 1, hasArchiveScript: false } as ArchivePreview
      }
      case 'archiveWorkspace': {
        this.patchWorkspace(args[0] as string, { state: 'archived' })
        return { ok: true }
      }
      case 'unarchiveWorkspace': {
        this.patchWorkspace(args[0] as string, { state: 'ready' })
        return undefined
      }
      case 'cancel': {
        this.patchSession(args[0] as string, { status: 'idle', lastTurn: { outcome: 'cancelled', endedAt: new Date().toISOString() } as Session['lastTurn'] })
        return undefined
      }
      case 'createWorkspace': {
        const [repoId, options] = args as [string, { prompt?: string; loadout?: { agent: string; model: string } } | undefined]
        const id = `w-new-${Date.now()}`
        const name = (options?.prompt ?? 'new-chat').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28) || 'new-chat'
        const loadout = options?.loadout ?? { agent: 'claude', model: 'opus' }
        const created = workspace(id, repoId, name, 0)
        const sessionId = `s-new-${Date.now()}`
        const first = session(sessionId, id, options?.prompt ?? 'New chat', loadout.agent, loadout.model, { lastTurn: { outcome: 'completed', endedAt: new Date().toISOString() } })
        chats[sessionId] = [
          { kind: 'user', id: 'u1', turnId: 't1', text: options?.prompt ?? '', at: new Date().toISOString() },
          { kind: 'assistant', id: 'm1', turnId: 't1', text: 'This is the demo computer, so nothing runs here. Pair your own computer to start real work.' }
        ] as ChatItem[]
        this.snapshot = { ...this.snapshot, workspaces: [created, ...this.snapshot.workspaces], sessions: [...this.snapshot.sessions, first] }
        this.changed()
        return created
      }
      default: throw new Error('The demo computer does not do that. Pair your own computer to try it.')
    }
  }
}
