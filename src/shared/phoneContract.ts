// What the native phone app (mobile/) relies on: the methods it calls and the fields it reads. Apps already on people's
// phones were built against these, and the desktop releases on its own schedule (src/shared/protocol.ts), so a change
// here breaks phones that haven't updated. Each line fails `npm run typecheck` when its method or field is renamed,
// removed or changes type. Then either keep the old shape too (add the new name beside the old) or bump API_PROTOCOL
// and keep serving the old protocol until phones have updated.
//
// Objects may gain fields and lists of values (states, kinds) may grow: an older app ignores a field it doesn't read and
// shows a value it doesn't know plainly. Only what is listed below is pinned, never a whole object.
// When the app starts using another method or field, add it here in the same change.
import type { Loadout } from './agents'
import type { FlowGateShow, FlowPickChoice } from './flows'
import type { Organization } from './organizations'
import type { AgentCapabilities, AgentCapabilitiesView, Ability } from './agentCapabilities'
import type { EffortLevel, ModelInfo } from './agents'
import type { Label, LabelIcon } from './labels'
import type {
  Api, AppSnapshot, ApprovalRequest, ApprovalResponse, ArchiveOptions, ArchiveOutcome, ArchivePreview, Attachment, ChatItem, CheckConsentItem, CheckResult, CheckRow, ChecksStatus,
  CheckStatus, CreateWorkspaceOptions, DiffComment, DiffFile, DiffHunk, DiffLine, DiffScope, DiffSelection, DiffStat, GitActionKind, GitStatus, MainEvent, PrCheck, PullRequestInfo,
  Question, QueuedMessage, Repo, RunChecksOutcome, SendDisposition, SendOptions, SendReceipt, Session, SessionPatch, Workspace, WorkspaceChecks, WorkspaceDiff, WorkspacePatch
} from './types'

type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
/** Every value the app knows is still one of the type's (more may be added). */
type Keeps<Union, Known> = [Known] extends [Union] ? true : false
type Pin<T extends true> = T

// ---- calls ----
export type PhoneCalls = Pin<Same<Pick<Api, 'getSnapshot' | 'pendingApprovals' | 'getChat' | 'getDiff' | 'respondApproval' | 'sendMessage' | 'cancel' | 'steerQueued' | 'removeQueued' | 'createWorkspace' | 'attachData' | 'stageAttachment'>, {
  getSnapshot(): Promise<AppSnapshot>
  pendingApprovals(): Promise<ApprovalRequest[]>
  getChat(sessionId: string, live?: boolean): Promise<ChatItem[]>
  getDiff(workspaceId: string, scope: DiffScope, commits?: string[]): Promise<WorkspaceDiff>
  respondApproval(id: string, response: ApprovalResponse, via?: 'window' | 'phone'): Promise<void>
  sendMessage(sessionId: string, text: string, options?: SendOptions): Promise<SendDisposition>
  cancel(sessionId: string): Promise<void>
  steerQueued(sessionId: string, messageId: string): Promise<void>
  removeQueued(sessionId: string, messageId: string): Promise<void>
  createWorkspace(repoId: string, options?: CreateWorkspaceOptions): Promise<Workspace>
  // A screenshot added in the composer, saved into the workspace before the message that carries it.
  attachData(workspaceId: string, name: string, base64: string): Promise<Attachment>
  // A screenshot added in New chat, before its workspace exists; the path goes in CreateWorkspaceOptions.attachments.
  stageAttachment(name: string, base64: string): Promise<string>
}>>
export type PhoneCallOptions = [
  Pin<Same<CreateWorkspaceOptions['prompt'], string | undefined>>,
  Pin<Same<SendOptions['mode'], 'queue' | 'steer' | 'interrupt' | undefined>>,
  // The app passes back what attachData returned, as it came.
  Pin<Same<SendOptions['attachments'], Attachment[] | undefined>>,
  Pin<Same<CreateWorkspaceOptions['attachments'], string[] | undefined>>,
  Pin<Keeps<DiffScope, 'all'>>,
  Pin<Keeps<SendDisposition, 'started' | 'steered' | 'queued'>>,
  // New chat: the computer's default models, and the one picked for the first chat (passed on as the computer sent it).
  Pin<Same<CreateWorkspaceOptions['loadout'], Loadout | undefined>>,
  Pin<Same<AppSnapshot['settings']['loadouts'], Loadout[]>>,
  Pin<Same<Pick<Loadout, 'model' | 'fast'>, { model: string; fast: boolean }>>,
  Pin<Same<Loadout['agent'] extends string ? true : false, true>>
]

// ---- the snapshot ----
export type PhoneSnapshot = Pin<Same<Pick<AppSnapshot, 'repos' | 'workspaces' | 'sessions'>, { repos: Repo[]; workspaces: Workspace[]; sessions: Session[] }>>
export type PhoneRepo = Pin<Same<Pick<Repo, 'id' | 'name' | 'spaceId'>, { id: string; name: string; spaceId?: string }>>
// The drawer on the conversation list: the spaces (Personal, or an organization a repository's spaceId names) and the
// organization's memory repository, which the drawer leaves out as the sidebar does.
export type PhoneOrganizations = [
  Pin<Same<Pick<AppSnapshot, 'organizations'>, { organizations: Organization[] }>>,
  Pin<Same<Pick<Organization, 'id' | 'name' | 'memoryRepoId'>, { id: string; name: string; memoryRepoId?: string }>>
]
export type PhoneWorkspace = [
  Pin<Same<Pick<Workspace, 'id' | 'repoId' | 'name' | 'branch' | 'statusAt' | 'diffStat'>, { id: string; repoId: string; name: string; branch: string; statusAt?: string; diffStat?: DiffStat }>>,
  Pin<Keeps<Workspace['state'], 'ready' | 'archived' | 'history' | 'error' | 'setup-failed'>>,
  Pin<Keeps<NonNullable<Workspace['status']>, 'done' | 'in-review'>>,
  Pin<Keeps<NonNullable<Workspace['prInfo']>['state'], 'MERGED'>>,
  Pin<Same<DiffStat['files'], number>>
]
export type PhoneSession = [
  Pin<Same<Pick<Session, 'id' | 'workspaceId' | 'title' | 'model' | 'status' | 'queue'>, { id: string; workspaceId: string; title?: string; model: string; status: 'idle' | 'running'; queue: QueuedMessage[] }>>,
  Pin<Same<Session['agent'] extends string ? true : false, true>>,
  Pin<Same<Pick<QueuedMessage, 'id' | 'text'>, { id: string; text: string }>>,
  Pin<Same<NonNullable<Session['lastTurn']>['endedAt'], string>>,
  // How long a turn has run, in the conversation's header.
  Pin<Same<Session['turnStartedAt'], string | undefined>>
]

// ---- requests ----
type Request<K extends ApprovalRequest['kind']> = Extract<ApprovalRequest, { kind: K }>
export type PhoneRequests = [
  Pin<Keeps<ApprovalRequest['kind'], 'tool' | 'question' | 'plan' | 'gate' | 'pick'>>,
  Pin<Same<Pick<ApprovalRequest, 'id' | 'sessionId'>, { id: string; sessionId: string }>>,
  Pin<Same<Pick<Request<'tool'>, 'toolName' | 'input' | 'reason' | 'alwaysScope'>, { toolName: string; input: Record<string, unknown>; reason?: string; alwaysScope?: string }>>,
  Pin<Keeps<NonNullable<Request<'tool'>['alternate']>, 'edits-for-session' | 'always-allow'>>,
  Pin<Same<Request<'plan'>['plan'], string>>,
  Pin<Same<Request<'question'>['questions'], Question[]>>,
  Pin<Same<Pick<Question, 'question' | 'header' | 'multiSelect' | 'options'>, { question: string; header?: string; multiSelect?: boolean; options: { label: string; description?: string }[] }>>,
  Pin<Same<Pick<Request<'gate'>, 'flowName' | 'step' | 'ask' | 'show'>, { flowName: string; step: string; ask: string; show: FlowGateShow[] }>>,
  Pin<Same<FlowGateShow['summary'], string>>,
  Pin<Same<Pick<Request<'pick'>, 'ask' | 'choices'>, { ask: string; choices: FlowPickChoice[] }>>,
  Pin<Same<Pick<FlowPickChoice, 'step' | 'workspaceId' | 'summary'>, { step: string; workspaceId: string; summary: string }>>,
  // What the app answers with.
  Pin<Keeps<ApprovalResponse, { kind: 'tool'; allow: boolean } | { kind: 'tool'; allow: boolean; alternate: boolean } | { kind: 'tool'; allow: boolean; message: string }>>,
  Pin<Keeps<ApprovalResponse, { kind: 'plan'; approve: boolean } | { kind: 'plan'; approve: boolean; feedback: string }>>,
  Pin<Keeps<ApprovalResponse, { kind: 'question'; answers: Record<string, string> } | { kind: 'question'; skipped: boolean; answers: Record<string, string> }>>,
  Pin<Keeps<ApprovalResponse, { kind: 'gate'; answer: 'continued' | 'sent-back' | 'stopped' }>>,
  Pin<Keeps<ApprovalResponse, { kind: 'pick'; chosen: string | null }>>
]

// ---- chats ----
type Item<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>
export type PhoneChat = [
  Pin<Keeps<ChatItem['kind'], 'user' | 'assistant' | 'thinking' | 'tool' | 'notice' | 'turn-end'>>,
  Pin<Same<Pick<Item<'user'>, 'id' | 'text' | 'at' | 'steered'>, { id: string; text: string; at: string; steered?: boolean }>>,
  // A message's screenshots and files, counted in its bubble.
  Pin<Same<Item<'user'>['attachments'], Attachment[] | undefined>>,
  Pin<Keeps<Attachment['kind'], 'image'>>,
  Pin<Same<Pick<Item<'assistant'>, 'id' | 'text' | 'streaming' | 'parentToolUseId'>, { id: string; text: string; streaming?: boolean; parentToolUseId?: string }>>,
  Pin<Same<Pick<Item<'thinking'>, 'id' | 'text'>, { id: string; text: string }>>,
  Pin<Same<Pick<Item<'tool'>, 'id' | 'name' | 'input' | 'status'>, { id: string; name: string; input: unknown; status: 'running' | 'done' | 'error' }>>,
  Pin<Same<Pick<Item<'notice'>, 'id' | 'level' | 'text'>, { id: string; level: 'info' | 'error'; text: string }>>,
  Pin<Same<Pick<Item<'turn-end'>, 'id' | 'durationMs' | 'restartedBy'>, { id: string; durationMs?: number; restartedBy?: string }>>,
  Pin<Keeps<Item<'turn-end'>['outcome'], 'completed' | 'error' | 'cancelled' | 'interrupted'>>,
  // The events that keep an open chat current, and the requests list.
  Pin<Same<Pick<Extract<MainEvent, { type: 'chat-item' }>, 'type' | 'sessionId' | 'item'>, { type: 'chat-item'; sessionId: string; item: ChatItem }>>,
  Pin<Same<Pick<Extract<MainEvent, { type: 'chat-append' }>, 'type' | 'sessionId' | 'itemId' | 'from' | 'text'>, { type: 'chat-append'; sessionId: string; itemId: string; from: number; text: string }>>,
  Pin<Same<Pick<Extract<MainEvent, { type: 'chat-reset' }>, 'type' | 'sessionId' | 'items'>, { type: 'chat-reset'; sessionId: string; items: ChatItem[] }>>,
  Pin<Same<Pick<Extract<MainEvent, { type: 'state' }>, 'type' | 'snapshot'>, { type: 'state'; snapshot: AppSnapshot }>>,
  Pin<Same<Pick<Extract<MainEvent, { type: 'approval' }>, 'type' | 'request'>, { type: 'approval'; request: ApprovalRequest }>>,
  Pin<Same<Pick<Extract<MainEvent, { type: 'approval-resolved' }>, 'type' | 'id'>, { type: 'approval-resolved'; id: string }>>
]

// ---- changes ----
export type PhoneDiff = [
  Pin<Same<Pick<WorkspaceDiff, 'files' | 'truncated'>, { files: DiffFile[]; truncated: boolean }>>,
  Pin<Same<Pick<DiffFile, 'path' | 'additions' | 'deletions' | 'binary' | 'hunks'>, { path: string; additions: number; deletions: number; binary: boolean; hunks: DiffHunk[] }>>,
  Pin<Keeps<DiffFile['status'], 'added' | 'deleted' | 'modified' | 'renamed'>>,
  Pin<Same<Pick<DiffHunk, 'header' | 'lines'>, { header: string; lines: DiffLine[] }>>,
  Pin<Same<Pick<DiffLine, 'text' | 'oldNo' | 'newNo'>, { text: string; oldNo?: number; newNo?: number }>>,
  Pin<Keeps<DiffLine['type'], 'add' | 'del' | 'ctx'>>
]

// ---- what the phone does to a workspace (desktop parity: ship, checks, comments, chats, model, attach, manage) ----
export type PhoneWorkCalls = Pin<Same<Pick<Api, 'gitStatus' | 'gitAction' | 'checksStatus' | 'runChecks' | 'cancelChecks' | 'fixChecks' | 'addComment' | 'deleteComment' | 'createSession' | 'updateSession' | 'updateWorkspace' | 'archivePreview' | 'archiveWorkspace' | 'unarchiveWorkspace'>, {
  // The Ship card: the branch, the pull request and the next step, and taking it (commit and push, PR, merge, fix CI…).
  gitStatus(workspaceId: string): Promise<GitStatus>
  gitAction(workspaceId: string, action: GitActionKind, sessionId?: string): Promise<SendReceipt | null>
  // The Checks screen.
  checksStatus(workspaceId: string): Promise<ChecksStatus>
  runChecks(workspaceId: string, approve?: boolean | string[]): Promise<RunChecksOutcome>
  cancelChecks(workspaceId: string): Promise<void>
  fixChecks(workspaceId: string, sessionId?: string): Promise<void>
  // A comment on a line of Changes, sent with the next message; removing one still waiting.
  addComment(workspaceId: string, file: string, line: number, body: string, selection?: DiffSelection): Promise<void>
  deleteComment(id: string): Promise<void>
  // New chat here, and the chat's model, effort, Fast and Plan mode.
  createSession(workspaceId: string, patch?: SessionPatch): Promise<Session>
  updateSession(sessionId: string, patch: SessionPatch): Promise<void>
  // Rename, pin, labels; archive (with what it does first) and Undo.
  updateWorkspace(id: string, patch: WorkspacePatch): Promise<void>
  archivePreview(id: string): Promise<ArchivePreview>
  archiveWorkspace(id: string, deleteBranch: boolean, options?: ArchiveOptions): Promise<ArchiveOutcome>
  unarchiveWorkspace(id: string): Promise<void>
}>>
export type PhoneWork = [
  // Ship: the step the computer picked, the counts the card shows, and the pull request.
  Pin<Same<Pick<GitStatus, 'branch' | 'baseRef' | 'ahead' | 'behind' | 'aheadBase' | 'uncommitted' | 'primary' | 'pr'>, { branch: string; baseRef: string; ahead: number; behind: number; aheadBase: number; uncommitted: number; primary: { action: GitActionKind | null; label: string; tone?: 'green' | 'red' | 'amber' | 'purple' }; pr?: PullRequestInfo }>>,
  Pin<Same<GitStatus['prProblem'], { kind: 'auth-error' | 'unavailable'; message: string } | undefined>>,
  Pin<Keeps<NonNullable<GitStatus['scm']>['kind'], 'gitlab'>>,
  Pin<Keeps<GitActionKind, 'commit-and-push' | 'create-pr' | 'create-draft-pr' | 'push' | 'pull' | 'merge' | 'automerge' | 'ready-for-review' | 'rerun-checks' | 'fix-errors' | 'resolve-conflicts' | 'archive'>>,
  Pin<Same<Pick<PullRequestInfo, 'number' | 'url' | 'title' | 'state' | 'isDraft' | 'baseRefName' | 'checks' | 'autoMerge' | 'reviewDecision'>, { number: number; url: string; title: string; state: 'OPEN' | 'CLOSED' | 'MERGED'; isDraft: boolean; baseRefName: string; checks: PrCheck[]; autoMerge?: boolean; reviewDecision?: string }>>,
  Pin<Same<Pick<PrCheck, 'name' | 'state'>, { name: string; state: 'pending' | 'success' | 'failure' | 'skipped' | 'neutral' }>>,
  Pin<Same<NonNullable<NonNullable<Workspace['prInfo']>['facts']>['readAt'], string>>,
  Pin<Same<NonNullable<Workspace['cloud']>['status'] extends string ? true : false, true>>,
  Pin<Same<AppSnapshot['repoSettings'][string]['values']['archiveOnMerge'] extends boolean ? true : false, true>>,
  // Checks: the recorded run on the workspace, the rows read on the screen, and consent for new commands.
  Pin<Same<Pick<WorkspaceChecks, 'running' | 'results' | 'stale'>, { running: boolean; results: CheckResult[]; stale?: boolean }>>,
  Pin<Same<NonNullable<Workspace['autoChecks']>['state'], 'waiting' | 'running' | 'needs-approval'>>,
  Pin<Same<Pick<CheckResult, 'name' | 'status' | 'exitCode' | 'durationMs' | 'startedAt'>, { name: string; status: CheckStatus; exitCode?: number; durationMs?: number; startedAt: string }>>,
  Pin<Keeps<CheckStatus, 'running' | 'passed' | 'failed' | 'timeout' | 'cancelled' | 'interrupted' | 'error'>>,
  Pin<Same<Pick<ChecksStatus, 'configured' | 'running' | 'rows'>, { configured: boolean; running: boolean; rows: CheckRow[] }>>,
  Pin<Same<Pick<CheckRow, 'name' | 'command' | 'result' | 'stale'>, { name: string; command: string; result?: CheckResult; stale: boolean }>>,
  Pin<Same<RunChecksOutcome, { started: true } | { started: false; consent: CheckConsentItem[] }>>,
  Pin<Same<Pick<CheckConsentItem, 'name' | 'command' | 'previous' | 'source'>, { name: string; command: string; previous?: string; source: 'local' | 'shared' }>>,
  // Comments: yours still waiting, under their lines; a removed line's comment as a one-line selection on the old side.
  Pin<Same<Pick<AppSnapshot, 'comments'>, { comments: DiffComment[] }>>,
  Pin<Same<Pick<DiffComment, 'id' | 'workspaceId' | 'file' | 'line' | 'body' | 'author' | 'selection'>, { id: string; workspaceId: string; file: string; line: number; body: string; author: 'user' | 'agent'; selection?: DiffSelection }>>,
  Pin<Keeps<DiffComment['state'], 'pending'>>,
  Pin<Same<Pick<DiffSelection, 'action' | 'side' | 'start' | 'end' | 'lines' | 'scope' | 'at'>, { action: 'explain' | 'change' | 'ask' | 'comment'; side: 'old' | 'new'; start: number; end: number; lines: string[]; scope: 'all' | 'uncommitted'; at: string }>>,
  // Chats and the model: what a chat runs with, the models an agent offers, and what the agent can do.
  Pin<Same<Pick<SessionPatch, 'agent' | 'model' | 'effort' | 'fastMode' | 'planMode'>, Partial<Pick<Session, 'agent' | 'model' | 'effort' | 'fastMode' | 'planMode'>>>>,
  Pin<Same<Session['effort'], EffortLevel | undefined>>,
  Pin<Same<Pick<Session, 'fastMode' | 'planMode'>, { fastMode: boolean; planMode: boolean }>>,
  Pin<Same<Pick<ModelInfo, 'id' | 'label' | 'description' | 'aliases' | 'efforts' | 'defaultEffort' | 'supportsFast' | 'hidden'>, { id: string; label: string; description?: string; aliases?: string[]; efforts: EffortLevel[]; defaultEffort?: EffortLevel; supportsFast: boolean; hidden?: boolean }>>,
  Pin<Same<AppSnapshot['catalog']['agents'][keyof AppSnapshot['catalog']['agents']] extends infer E ? E extends { models: ModelInfo[] } | undefined ? true : false : false, true>>,
  Pin<Same<Pick<AppSnapshot, 'agentCapabilities'>, { agentCapabilities: AgentCapabilitiesView }>>,
  Pin<Same<Pick<AgentCapabilities['sessions'], 'modelSwitch'>, { modelSwitch: Ability }>>,
  Pin<Same<Pick<AgentCapabilities['planning'], 'planMode'>, { planMode: Ability }>>,
  // Manage: the name, the pin and the labels a workspace wears, and the computer's labels (decisions.md, 2026-12-07 and its 2026-12-13 note).
  Pin<Same<Pick<WorkspacePatch, 'name' | 'pinned' | 'labels'>, { name?: string; pinned?: boolean; labels?: string[] }>>,
  Pin<Same<Pick<Workspace, 'pinned' | 'labels'>, { pinned?: boolean; labels?: string[] }>>,
  Pin<Same<Pick<AppSnapshot, 'labels'>, { labels: Label[] }>>,
  Pin<Same<Pick<Label, 'id' | 'name' | 'icon'>, { id: string; name: string; icon: LabelIcon }>>,
  Pin<Same<Pick<ArchivePreview, 'kind' | 'running' | 'uncommitted' | 'unpushed' | 'terminals' | 'hasArchiveScript'>['kind'], 'worktree' | 'direct' | 'adopted' | 'history'>>,
  Pin<Same<Pick<ArchivePreview, 'uncommitted' | 'unpushed' | 'terminals' | 'hasArchiveScript'>, { uncommitted: number | null; unpushed: { count: number; against: string } | null; terminals: number; hasArchiveScript: boolean }>>,
  Pin<Same<Pick<Extract<ArchiveOutcome, { ok: false }>, 'step' | 'detail'>, { step: 'checkpoint' | 'script'; detail: string }>>,
  Pin<Same<Pick<ArchiveOptions, 'stopTabs' | 'anyway'>, { stopTabs?: boolean; anyway?: boolean }>>,
  Pin<Same<ArchivePreview['running'] extends unknown[] ? true : false, true>>,
  // The fields of a workspace and a chat the screens above read.
  Pin<Same<Workspace['checks'], WorkspaceChecks | undefined>>,
  Pin<Same<NonNullable<Workspace['prInfo']>['number'], number>>,
  Pin<Same<NonNullable<Workspace['prInfo']>['url'], string | undefined>>,
  Pin<Same<Pick<Session, 'closedAt' | 'instanceId'>, { closedAt?: string; instanceId?: string }>>,
  Pin<Same<Loadout['effort'], EffortLevel | undefined>>
]
