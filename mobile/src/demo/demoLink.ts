// The built-in demo computer: the whole app with made-up work, on the phone alone. It is what App Review and a first look
// use before any computer is paired, and what the web build shows for screenshots. Calls answer from memory.
import type { View } from '@shared/api'
import type { Api, AppSnapshot, ApprovalRequest, ChatItem, MainEvent, Repo, Session, Workspace, WorkspaceDiff } from '@shared/types'
import type { Computer, ComputerLink, Scope, Status } from '../api/connection'

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()

const repos = [
  { id: 'r-web', name: 'acme-web', rootPath: '~/code/acme-web', defaultBranch: 'main', remote: 'origin', hasOrigin: true },
  { id: 'r-api', name: 'billing-api', rootPath: '~/code/billing-api', defaultBranch: 'main', remote: 'origin', hasOrigin: true }
] as unknown as Repo[]

const workspace = (id: string, repoId: string, name: string, minutesAgo: number, extra: Partial<Workspace> = {}): Workspace =>
  ({ id, repoId, name, branch: name, baseBranch: 'main', portBase: 50000, state: 'ready', status: 'in-progress', statusAt: at(minutesAgo), ...extra }) as unknown as Workspace

const workspaces: Workspace[] = [
  workspace('w-login', 'r-web', 'fix-login-redirect', 2, { diffStat: { files: 3, additions: 64, deletions: 12 } as Workspace['diffStat'] }),
  workspace('w-a11y', 'r-web', 'checkout-a11y', 6, { diffStat: { files: 7, additions: 118, deletions: 41 } as Workspace['diffStat'] }),
  workspace('w-invoice', 'r-api', 'invoice-export', 9),
  workspace('w-search', 'r-web', 'search-rewrite', 21),
  workspace('w-tokens', 'r-web', 'dark-mode-tokens', 1500, { status: 'in-review', prInfo: { number: 412, state: 'OPEN' } as Workspace['prInfo'] }),
  workspace('w-hooks', 'r-api', 'webhook-retries', 4300, { status: 'done' })
]

const session = (id: string, workspaceId: string, title: string, agent: string, model: string, status: 'idle' | 'running'): Session =>
  ({ id, workspaceId, title, agent, model, status, fastMode: false, planMode: false, queue: [] }) as unknown as Session

const sessions: Session[] = [
  session('s-login', 'w-login', 'Send people back after login', 'claude', 'opus', 'running'),
  session('s-a11y', 'w-a11y', 'Make checkout work with a screen reader', 'claude', 'opus', 'running'),
  session('s-invoice', 'w-invoice', 'Export invoices', 'codex', 'gpt-6', 'running'),
  session('s-search', 'w-search', 'Rewrite search on the new index', 'codex', 'gpt-6', 'idle'),
  session('s-tokens', 'w-tokens', 'Dark mode tokens', 'claude', 'opus', 'idle'),
  session('s-hooks', 'w-hooks', 'Retry failed webhooks', 'claude', 'sonnet', 'idle')
]

const approvals: ApprovalRequest[] = [
  { id: 'a-migrate', sessionId: 's-login', kind: 'tool', toolName: 'Bash', input: { command: 'npm run db:migrate', description: 'Add the return_to column to sessions' }, reason: 'The return path needs its own column on sessions.', alternate: 'always-allow', alwaysScope: 'npm run db:migrate' },
  { id: 'a-format', sessionId: 's-invoice', kind: 'question', questions: [{ question: 'Which format should the export use?', header: 'Format', options: [{ label: 'CSV', description: 'csv-stringify · small, opens anywhere' }, { label: 'XLSX', description: 'exceljs · keeps number formats, 1 MB larger' }] }] },
  { id: 'a-plan', sessionId: 's-search', kind: 'plan', plan: '1. Add a SearchIndex interface in src/search/index.ts\n2. Move the old search behind it (no behaviour change)\n3. Write the new trigram index, built on startup\n4. Fall back to the old search until the index is built' }
]

const chats: Record<string, ChatItem[]> = {
  's-login': [
    { kind: 'user', id: 'u1', turnId: 't1', text: 'After login, send people back to the page they came from, not the dashboard.', at: at(14) },
    { kind: 'tool', id: 'x1', turnId: 't1', name: 'Read', input: { file_path: 'src/auth/redirect.ts' }, status: 'done' },
    { kind: 'tool', id: 'x2', turnId: 't1', name: 'Edit', input: { file_path: 'src/auth/session.ts' }, status: 'done' },
    { kind: 'assistant', id: 'm1', turnId: 't1', text: "The return path needs its own column on sessions, so I've added a migration. I'd like to run it against your local database." }
  ] as ChatItem[],
  's-a11y': [
    { kind: 'user', id: 'u1', turnId: 't1', text: 'Make the checkout summary work with a screen reader.', at: at(20) },
    { kind: 'tool', id: 'x1', turnId: 't1', name: 'Edit', input: { file_path: 'src/cart/Summary.tsx' }, status: 'done' },
    { kind: 'assistant', id: 'm1', turnId: 't1', text: 'The totals table had no header cells, so screen readers read the prices without labels. Adding th scope="row" and checking the coupon field next…', streaming: true }
  ] as ChatItem[]
}

const diffs: Record<string, WorkspaceDiff> = {
  'w-login': {
    baseRef: 'main', scope: 'all', truncated: false,
    files: [
      { path: 'src/auth/callback.ts', status: 'modified', binary: false, additions: 31, deletions: 9, hunks: [{ header: '@@ handleCallback(req) @@', lines: [
        { type: 'ctx', text: '  const state = parseState(req.query.state)', oldNo: 38, newNo: 38 },
        { type: 'del', text: "  return redirect('/')", oldNo: 39 },
        { type: 'add', text: '  const target = safeReturnTo(state.returnTo)', newNo: 39 },
        { type: 'add', text: "  return redirect(target ?? '/')", newNo: 40 }
      ] }] },
      { path: 'src/auth/returnTo.ts', status: 'added', binary: false, additions: 28, deletions: 0, hunks: [] },
      { path: 'src/pages/login.tsx', status: 'modified', binary: false, additions: 5, deletions: 3, hunks: [] }
    ]
  } as unknown as WorkspaceDiff
}

export class DemoLink implements ComputerLink {
  static readonly ID = 'demo'
  readonly computer: Computer = { id: DemoLink.ID, name: 'Demo computer', baseUrl: 'https://demo.invalid', credential: '', pairedAt: at(0), demo: true }
  status: Status = 'live'
  snapshot: AppSnapshot = { repos, workspaces, sessions, comments: [], organizations: [], schedules: [], occurrences: [] } as unknown as AppSnapshot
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
        const [sessionId, text] = args as [string, string]
        const item: ChatItem = { kind: 'user', id: `u${Date.now()}`, turnId: `t${Date.now()}`, text, at: new Date().toISOString() }
        chats[sessionId] = [...(chats[sessionId] ?? []), item]
        this.emit({ type: 'chat-item', sessionId, item })
        return 'started'
      }
      case 'cancel': return undefined
      default: throw new Error('The demo computer does not do that. Pair your own computer to try it.')
    }
  }
}
