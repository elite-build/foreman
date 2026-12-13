// The built-in demo computer: the whole app with made-up work, on the phone alone. It is what App Review and a first look
// use before any computer is paired, and what the web build shows for screenshots. Calls answer from memory.
import type { View } from '@shared/api'
import type { Api, AppSnapshot, ApprovalRequest, ChatItem, MainEvent, QueuedMessage, Repo, Session, Workspace, WorkspaceDiff } from '@shared/types'
import type { Computer, ComputerLink, Scope, Status } from '../api/connection'

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()

const repos = [
  { id: 'r-web', name: 'acme-web', rootPath: '~/code/acme-web', defaultBranch: 'main', remote: 'origin', hasOrigin: true },
  { id: 'r-api', name: 'billing-api', rootPath: '~/code/billing-api', defaultBranch: 'main', remote: 'origin', hasOrigin: true, spaceId: 'org-billing' }
] as unknown as Repo[]

const workspace = (id: string, repoId: string, name: string, minutesAgo: number, extra: Partial<Workspace> = {}): Workspace =>
  ({ id, repoId, name, branch: name, baseBranch: 'main', portBase: 50000, state: 'ready', status: 'in-progress', statusAt: at(minutesAgo), ...extra }) as unknown as Workspace

const workspaces: Workspace[] = [
  workspace('w-login', 'r-web', 'fix-login-redirect', 2, { diffStat: { files: 3, additions: 48, deletions: 12 } as Workspace['diffStat'] }),
  workspace('w-invoice', 'r-api', 'invoice-export', 9),
  workspace('w-a11y', 'r-web', 'checkout-a11y', 6, { diffStat: { files: 7, additions: 118, deletions: 41 } as Workspace['diffStat'] }),
  workspace('w-search', 'r-web', 'search-rewrite', 21, { diffStat: { files: 12, additions: 310, deletions: 140 } as Workspace['diffStat'] }),
  workspace('w-tokens', 'r-web', 'dark-mode-tokens', 1500),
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
  session('s-search', 'w-search', 'Rewrite search on the new index', 'codex', 'gpt-6', { lastTurn: { outcome: 'completed', endedAt: at(21) } }),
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
  ] as ChatItem[]
}

const diffs: Record<string, WorkspaceDiff> = {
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

export class DemoLink implements ComputerLink {
  static readonly ID = 'demo'
  readonly computer: Computer = { id: DemoLink.ID, name: 'Demo computer', baseUrl: 'https://demo.invalid', credential: '', pairedAt: at(0), demo: true }
  status: Status = 'live'
  snapshot: AppSnapshot = {
    repos,
    workspaces,
    sessions,
    comments: [],
    organizations: [{ id: 'org-billing', name: 'Billing team' }],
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
