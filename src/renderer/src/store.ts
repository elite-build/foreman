import type { BrowserState } from '../../shared/browser'
import type { BrowserLinkInfo } from '../../shared/browserLink'
import type { Attachment } from '../../shared/types'
import type { FactoryOverview } from '../../shared/factoryView'
// Renderer state: the main process pushes snapshots and events, components
// read slices through useStore.
import { useMemo, useSyncExternalStore } from 'react'
import type { AdoptWorktreeOptions, AgentKind, AppSnapshot, ApprovalRequest, ArchiveProgressStep, Bridge, ChatHit, ChatItem, CheckConsentItem, NoteHit, CreateWorkspaceOptions, HandOffKind, MainEvent, PromptTemplate, Session, SessionPatch } from '../../shared/types'
import { AGENT_ORDER, setModelCatalog, type Loadout, type ModelCatalog } from '../../shared/agents'
import type { PromptKind } from '../../shared/promptBrief'
import type { PromptQuestion } from '../../shared/promptWriter'
import { pickerAgents } from '../../shared/agentPicker'
import { guardLeave } from './unsaved'
import { waitingOnLimit } from '../../shared/limits'
import { AGENT_CATALOG, staticCapabilitiesView, type AgentPrefs } from '../../shared/agentCatalog'
import { capabilitiesFor, type AgentCapabilities } from '../../shared/agentCapabilities'
import { chatToMarkdown } from '../../shared/transcript'
import { applyStatePatch, StatePatchMismatch } from '../../shared/statePatch'
import { chooseStartLoadout } from '../../shared/startModel'
import { hasNote } from '../../shared/note'
import { chooseSnippetTarget, makeSnippet, type SnippetSource, type TerminalSnippet } from '../../shared/terminalSnippet'
import { narratedNotice } from './agentStatus'
import { playCompletionSound } from './sound'
import { PtyEventRouter } from './ptyEvents'
import { archivedTabs, hitRoute } from './archivedView'
import { liveFoldKeys, type Bucket, type SidebarFilter, type SidebarGroupBy, type SidebarView } from './triage'
import { DEFAULT_TILE_COUNT, tileCountOf, type TileCount } from './tiles'
import { editorViewOf, pickEditorView, type EditorView } from './editorLayout'
import { listFolds } from './narrowLayout'
import type { AttentionEvent } from '../../shared/attention'
import type { ComputersView } from '../../shared/remote'
import type { AgentAccessInfo } from '../../shared/agentAccess'
import { routeLink, workspaceLink, type LinkRoute } from '../../shared/deepLink'
import { createT, resolveLocale, type Locale } from '../../shared/i18n'
import { timeAgo as formatAgo, timeWaited as formatWaited } from '../../shared/i18n/time'
import type { PersonalSection, RepoSection } from '../../shared/settingsRegistry'
import { settingEntry, type AssistantState } from '../../shared/assistant'
import { tourSteps } from '../../shared/tour'
import type { OnboardingMilestone } from '../../shared/onboarding'
import { isNotGitRepoError, type GitIdentity } from '../../shared/types'
import { shareUnchanged } from '../../shared/reconcile'
import { appendToItems } from '../../shared/chatAppend'
import { currentSpace, holdsWorkspaces, newWorkspaceTarget, spaceOf, spacesOn } from '../../shared/organizations'
import type { HomeChannel, HomeScope, LanesBy } from '../../shared/homeLanes'
import { normalizeQuickTiles, type QuickTile } from '../../shared/quickTiles'
import { lastSettingsPage } from './settingsMemory'
import { bridge, clientKind, followLanguage, socketBridge } from './bridge'
import type { SocketStatus } from './socketBridge'

// 'new': the list of everything to make (the sidebar's New ▾, Ctrl+Shift+N; NewList in Overlays.tsx).
export type Overlay = 'palette' | 'quick-open' | 'search' | 'shortcuts' | 'archived' | 'open-in' | 'ask' | 'new'

export type { PersonalSection, RepoSection }

/**
 * Which settings page is open (null = settings closed). `scrollTo` names a
 * row id (see settings/registry.ts) to scroll to and highlight.
 */
export type AgentsSubpage = 'catalog' | 'signin' | 'keys'

/** The merged header's archive button: archive and keep the branch, or archive and delete it. */
export type ArchiveChoice = 'archive' | 'delete-branch'

/** What takes a workspace's middle in place of the chat, which moves into the side panel (O3). */
export type WorkspaceFocus = 'terminal' | 'flow'

const workspaceFocusOf = (raw: unknown): Record<string, WorkspaceFocus> =>
  raw && typeof raw === 'object' ? Object.fromEntries(Object.entries(raw).filter((e): e is [string, WorkspaceFocus] => e[1] === 'terminal' || e[1] === 'flow')) : {}

/** An archive running in the background, for the sidebar row and the header: the step main last started, or stopped on a failure. */

/** The sidebar's modes (Sidebar.tsx). Work shows All or a picked repository; Team and Channels are an organization's. */
export type SidebarMode = 'work' | 'team' | 'channels' | 'factory'

export interface SpacePick {
  mode: SidebarMode
  repo: string | null
}

function spaceKey(space: string | null): string {
  return space ?? '__personal__'
}

function loadSpacePicks(): Record<string, SpacePick> {
  const raw = loadPref<unknown>('spacePicks', {})
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, SpacePick> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue
    const rec = v as Record<string, unknown>
    const mode: SidebarMode = rec.mode === 'team' || rec.mode === 'channels' || rec.mode === 'factory' ? rec.mode : 'work'
    const repo = typeof rec.repo === 'string' ? rec.repo : null
    out[k] = { mode, repo }
  }
  return out
}

const spacePicks: Record<string, SpacePick> = loadSpacePicks()

function rememberSpacePick(space: string | null, pick: SpacePick): void {
  spacePicks[spaceKey(space)] = pick
  savePref('spacePicks', spacePicks)
}

export interface ArchiveRun {
  stopped: boolean
  step: ArchiveProgressStep | null
}

const archiveChoiceOf = (value: unknown): ArchiveChoice | null => (value === 'archive' || value === 'delete-branch' ? value : null)

export type SettingsPage = (
  | { section: PersonalSection }
  // #22: `agent` is a catalog id (any level), or one of the Agents pages: 'catalog', 'signin', 'keys'.
  | { section: 'agents'; agent?: AgentKind | AgentsSubpage | string }
  | { section: 'repo'; repoId: string; tab?: RepoSection }
  // `part`: which part of the page to open (settings/pages.ts); without it, the part `scrollTo` sits in, else the first.
) & { scrollTo?: string; part?: string }

// The window's preload bridge, or the socket bridge in a browser (bridge.ts); components import both from here.
export { bridge, clientKind }
export const api = bridge.invoke

/** In a browser: how its connection to the computer is (the banner says when it isn't live). Null in the desktop window. */
export type ClientState = { kind: 'browser'; status: SocketStatus; name: string }

/** Where the employees views are: an organization's Team page, its New employee page, or one employee (optionally editing). */
export type EmployeesRoute =
  | { orgId: string; page: 'team' }
  | { orgId: string; page: 'new' }
  | { orgId: string; page: 'employee'; id: string; edit?: boolean }
  // The organization's channel (docs/ai-employees.md §15): `@Priya …` starts a project there; `mention` (when it was
  // asked) opens it with the program manager's name in the box (the sidebar's + and New channel).
  | { orgId: string; page: 'channel'; mention?: number }
  // Every channel of the organization, archived ones too: rename, archive and delete them, one or several at once.
  | { orgId: string; page: 'channels' }
  // A project's channel: its plan, its parts as they run, what it waits for you on.
  | { orgId: string; page: 'project'; id: string }

interface State {
  browserTabs: Record<string, { url: string; request: number; active: boolean; split: boolean; state?: BrowserState }>
  browserAddressRequest: { workspaceId: string; nonce: number } | null
  // Foreman for Chrome: the browsers Foreman knows (api.browserLinks, then the browser-links event).
  browserLinks: BrowserLinkInfo[]
  snapshot: AppSnapshot | null
  chats: Record<string, ChatItem[]>
  // M3: why a chat's saved messages couldn't be read, by session, until Retry reads them.
  chatErrors: Record<string, string>
  approvals: ApprovalRequest[]
  setupLogs: Record<string, string>
  selectedWorkspaceId: string | null
  // The chat tab shown in each workspace.
  activeSession: Record<string, string>
  chatRequest: { workspaceId: string; nonce: number } | null
  // A message to scroll to once its chat is on screen (from search).
  chatJump: { sessionId: string; itemId: string; nonce: number } | null
  // Workspaces and chats whose agent finished while the user was looking elsewhere.
  unread: Record<string, true>
  unreadSessions: Record<string, true>
  // What the sidebar lists: one repository (null = all), a filter and a search.
  sidebarView: SidebarView
  // The space the sidebar shows (docs/ai-employees.md §3): an organization's id, or null for Personal. Read through
  // currentSpace, since the organization may be gone; it matters only while spaces apply (spacesOn).
  space: string | null
  // The Create an organization dialog.
  createOrganizationOpen: boolean
  leftPanelOpen: boolean
  // A narrow window folds the workspace list to its rail (narrowLayout.ts); ⌘B shows the list beside it until folded again.
  // Held until quit: the next launch in a narrow window starts folded.
  narrowList: boolean
  // The workspace on screen is too narrow for its side panel beside the chat, so the panel opens as a sheet (set by that
  // workspace from its width); and whether the sheet is open. ⌘⌥B opens and closes the sheet then.
  panelSheet: boolean
  panelSheetOpen: boolean
  // The mode the sidebar's rail has picked (its panel shows that one): Work (All or a single repository), and in an
  // organization its Team and Channels. Remembered; a mode the space shown hasn't falls back to Work (Sidebar.tsx).
  sidebarMode: SidebarMode
  // Whether the sidebar rail shows names (212px) instead of tiles (70px). Remembered across all spaces.
  railNames: boolean
  // Home shows every space ('all', the default) or the one the sidebar shows ('space'); held until quit.
  homeScope: 'all' | 'space'
  // The channel Home is narrowed to ('org' is the organization's own); null: none. Held until quit.
  homeChannel: HomeChannel | null
  // Home's lanes by repository or by channel, and whether it shows only what needs the person. Remembered.
  homeLanesBy: LanesBy
  homeOnlyMine: boolean
  // Home's Get started row is opened to its full list.
  checklistOpen: boolean
  rightPanelOpen: boolean
  // The Tiles layout: the workspaces on screen in tile order, how many tiles there are, and the one opened full size.
  tiles: string[]
  tileCount: TileCount
  tileZoom: string | null
  // Settings › Quick and the gear's popover: the tiles, in order (shared/quickTiles.ts).
  quickTiles: QuickTile[]
  // The Editor layout: what the activity bar shows in the sidebar.
  editorView: EditorView
  // The Run / Setup / Terminal panel, wherever the layout puts it.
  bottomPanelOpen: boolean
  // By workspace, the terminal or the Flow tab's run in the middle, the chat in the side panel (O3). It stays, across
  // restarts too, until put back (⌘⇧J for the terminal, ⌘⇧K for the Flow, or their buttons).
  workspaceFocus: Record<string, WorkspaceFocus>
  // OpenCode is only offered once it is installed.
  opencodeInstalled: boolean
  // Each agent judged by being installed (OpenCode, Antigravity), by id: its own check, never OpenCode's.
  installedAgents: Record<string, boolean>
  backgroundArchives: string[]
  // The archives in backgroundArchives, by workspace, as they go.
  archiveRuns: Record<string, ArchiveRun>
  archiveTarget: string | null
  // The archive dialog opens with "Delete branch" already chosen (the merged header's menu).
  archiveDeleteBranch: boolean
  // What the archive dialog last did where it offered the choice; the merged header's button runs it next time.
  // Null until the first such archive.
  archiveChoice: ArchiveChoice | null
  // The chat whose MCP status dialog is open.
  mcpStatusSession: string | null
  // The Second opinion / Continue dialog, open for this chat.
  // #2: `prefill` is what an agent asked to have checked (`foreman review`), from Home's row; `reportId` is that request.
  // #17 readOnly: Access → Read-only starts ticked (an auto review's "Review again…").
  // `model`: the model the dialog starts on in place of the preview's (a paused chat's "Continue with Codex…").
  handOffDialog: { sourceId: string; kind: HandOffKind; prefill?: string; reportId?: string; readOnly?: boolean; model?: Loadout } | null
  // Export… for one workspace, or Import….
  portDialog: { kind: 'export'; workspaceId: string } | { kind: 'import' } | null
  // "Run a new check command?": commands waiting for the user's approval.
  checksConsent: { workspaceId: string; items: CheckConsentItem[] } | null
  // "Fix in chat…" for this workspace's failing checks.
  fixChecksFor: string | null
  // "Fix CI in…" for this workspace's failing pull-request checks.
  fixCiFor: string | null
  resolveBaseFor: string | null
  // Compare models: "Also try with…" / "Compare…" for this workspace, and "Archive others" for a comparison.
  compareDialog: { workspaceId: string; sessionId?: string; prompt?: string } | null
  compareArchive: { compareId: string; keepWorkspaceId: string } | null
  // Template menu → Schedule…: a new schedule for a template, or Review… of an existing one.
  scheduleDialog: { templateId: string } | { scheduleId: string } | null
  // Hand off to another Mac: the dialog for a workspace (and the hand-off once started), and Reconcile for an unresolved one.
  handOffToDialog: { workspaceId: string; transferId?: string } | null
  // "Hand to Priya…" (docs/ai-employees.md §15): the workspace that becomes a project.
  handToPmDialog: string | null
  reconcileDialog: string | null
  pairDialog: 'show' | 'enter' | null
  // Other computers (shared/remote.ts): the computer chip's view, from this computer's main (whichever one the window shows).
  computers: ComputersView | null
  client: ClientState | null
  // "This repo proposes N MCP servers" for this workspace.
  mcpConsent: string | null
  // Show the Git panel's checks tab for this workspace.
  checksPanelRequest: { workspaceId: string; nonce: number } | null
  // The start-to-end diff of a sensitive-files alert.
  alertDiff: { workspaceId: string; alertId: string } | null
  // Text for a chat's composer to pick up ("Tell agent…"), or a terminal selection to add as a draft block.
  // `edited` (#16): the text is a message being edited and resent, from the chat titled `from`.
  composerFill: { sessionId: string; text: string; templateId?: string; attachments?: Attachment[]; snippet?: TerminalSnippet; edited?: EditedFrom; nonce: number } | null
  settingsPage: SettingsPage | null
  // The Automations page (templates and schedules), with the template ("t:<id>") or schedule ("s:<id>") it shows.
  // `selected`: "t:<template>", "s:<schedule>", "f:<flow id>", "f:new" with `flowDraft` (a flow not saved yet), or
  // "r:<flow id>" with `flowRun` (the Run a flow page, set up for a repository and base branch).
  automations: { selected: string | null; scrollTo?: 'commands'; flowDraft?: FlowDraftOpen; flowRun?: FlowRunOpen; renameFlow?: boolean } | null
  // Phone pill → Network setup…: same-Wi-Fi address and private (Tailscale) access.
  phoneSetupOpen: boolean
  // Help → Report a problem… / ⌘K (O20).
  reportProblemOpen: boolean
  // G4 O20: the error toast it was opened from ("Report…"), which fills in What happened.
  reportProblemAbout: string | null
  overlay: Overlay | null
  // A request for a workspace to show a file (from quick open or search).
  fileRequest: { workspaceId: string; path: string; line?: number; nonce: number } | null
  toast: Toast | null
  // The New workspace dialog, open for this repository.
  newWorkspaceRepo: string | null
  // Text the New workspace dialog starts with ("Start workspace with this answer"), and the template it came from.
  newWorkspacePrompt: string | null
  newWorkspaceTemplate: string | null
  // What New workspace held when it was closed without starting (Escape, Cancel), per repository, for the next time it
  // opens there. Memory only: it outlives closing the dialog, not quitting the app.
  newWorkspaceDrafts: Record<string, NewWorkspaceDraft>
  // Add repository dialogs: Add to Foreman (the rail's +), clone from GitHub / a URL, or start a new one.
  addRepoDialog: 'add' | 'clone' | 'quick-start' | null
  // A folder that isn't a Git repository, with the offer to make it one (MakeRepoDialog).
  makeRepoDir: string | null
  // Workspace id → nonce, bumped when setup finished and the run script should start.
  autoRun: Record<string, number>
  // #3: Home → Recent's history, newest first, and when it was last marked seen.
  attentionHistory: { events: AttentionEvent[]; seenAt?: string }
  // The assistant view covers the workspace area like Settings and Automations.
  assistantOpen: boolean
  // An organization's Memory view (docs/ai-employees.md §10), by its id; it covers the workspace area the same way.
  memoryView: string | null
  // An organization's Team page, New employee page or an employee's page (docs/ai-employees.md §10); covers it the same way.
  employeesView: EmployeesRoute | null
  // The employees pages opened before this one since the view opened (most recent last): the header's Back goes to the
  // last, and is named after it ("Back to Channels"). Empty when the view was opened from outside it.
  employeesBack: EmployeesRoute[]
  // The software factory's page (docs/research/software-factory-impl-2.md §5.2), with the app and work order picked in its list; covers the workspace area the same way.
  factoryView: FactoryRoute | null
  // What the factory has, read only; null while Flows is off or before the first answer.
  factory: FactoryOverview | null
  // The thread shown (null: a new conversation).
  assistantThreadId: string | null
  // Whether it can run, and its threads (null until first asked).
  assistant: AssistantState | null
  assistantItems: Record<string, ChatItem[]>
  // A reply finished while the view was closed.
  assistantUnread: boolean
  // The Ask Foreman overlay's own assistant thread: created by its first question, kept for the rest of the run.
  askThreadId: string | null
  // The welcome tour: this run's step ids (optional ones left out when absent) and the one showing.
  tour: { steps: string[]; index: number } | null
  // Settings was opened from the assistant: it shows "Back to Assistant".
  assistantReturn: boolean
  // The window isn't minimized or hidden (main's window-visibility). While it is, components don't re-render: see flushStore.
  windowVisible: boolean
}

// Small UI preferences survive restarts; storage can be unavailable.
function loadPref<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`switchyard:${key}`)
    return raw === null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}

function savePref(key: string, value: unknown): void {
  try {
    localStorage.setItem(`switchyard:${key}`, JSON.stringify(value))
  } catch {
    // Not persisted; fine.
  }
}

let state: State = {
  browserTabs: {},
  browserAddressRequest: null,
  browserLinks: [],
  snapshot: null,
  chats: {},
  chatErrors: {},
  approvals: [],
  setupLogs: {},
  selectedWorkspaceId: null,
  activeSession: loadPref('activeSession', {}),
  chatRequest: null,
  chatJump: null,
  unread: {},
  unreadSessions: {},
  sidebarView: { repo: loadPref('sidebarRepo', null), filter: loadPref('sidebarFilter', 'all'), query: '', showFinished: loadPref('showFinished', false), folded: loadPref('sidebarFolded', []), groupBy: loadPref<SidebarGroupBy>('sidebarGroupBy', 'repository'), label: loadPref<string | null>('sidebarLabel', null) },
  space: loadPref<string | null>('space', null),
  createOrganizationOpen: false,
  leftPanelOpen: loadPref('leftPanelOpen', true),
  narrowList: false,
  panelSheet: false,
  panelSheetOpen: false,
  sidebarMode: loadPref<SidebarMode>('sidebarMode', 'work'),
  railNames: loadPref<boolean>('railNames', false),
  homeScope: 'all',
  homeChannel: null,
  homeLanesBy: loadPref<LanesBy>('homeLanesBy', 'repo'),
  homeOnlyMine: loadPref<boolean>('homeOnlyMine', false),
  checklistOpen: loadPref('checklistOpen', false),
  tiles: loadPref<string[]>('tiles', []),
  quickTiles: normalizeQuickTiles(loadPref<unknown>('quickTiles', null)),
  tileCount: tileCountOf(loadPref('tileCount', DEFAULT_TILE_COUNT)),
  tileZoom: null,
  editorView: editorViewOf(loadPref('editorView', 'workspaces')),
  rightPanelOpen: loadPref('rightPanelOpen', true),
  bottomPanelOpen: loadPref('bottomPanelOpen', true),
  workspaceFocus: workspaceFocusOf(loadPref<unknown>('workspaceFocus', {})),
  opencodeInstalled: false,
  installedAgents: {},
  backgroundArchives: [],
  archiveRuns: {},
  archiveTarget: null,
  archiveDeleteBranch: false,
  archiveChoice: archiveChoiceOf(loadPref<unknown>('archiveChoice', null)),
  mcpStatusSession: null,
  handOffDialog: null,
  portDialog: null,
  checksConsent: null,
  fixChecksFor: null,
  fixCiFor: null,
  resolveBaseFor: null,
  compareDialog: null,
  scheduleDialog: null,
  handOffToDialog: null,
  handToPmDialog: null,
  reconcileDialog: null,
  pairDialog: null,
  computers: null,
  client: socketBridge ? { kind: 'browser', status: socketBridge.status(), name: '' } : null,
  compareArchive: null,
  mcpConsent: null,
  checksPanelRequest: null,
  alertDiff: null,
  composerFill: null,
  settingsPage: null,
  automations: null,
  phoneSetupOpen: false,
  reportProblemOpen: false,
  reportProblemAbout: null,
  overlay: null,
  fileRequest: null,
  toast: null,
  newWorkspaceRepo: null,
  newWorkspacePrompt: null,
  newWorkspaceTemplate: null,
  newWorkspaceDrafts: {},
  addRepoDialog: null,
  makeRepoDir: null,
  autoRun: {},
  attentionHistory: { events: [] },
  assistantOpen: false,
  memoryView: null,
  employeesView: null,
  employeesBack: [],
  factoryView: null,
  factory: null,
  assistantThreadId: null,
  assistant: null,
  assistantItems: {},
  assistantUnread: false,
  askThreadId: null,
  assistantReturn: false,
  tour: null,
  windowVisible: true
}
// The socket bridge's own words (a call only the window can make) follow the language setting too.
followLanguage(() => state.snapshot?.settings.language)
const listeners = new Set<() => void>()
// Hear every change at once, whether or not components are told (a batch waiting for its frame, a hidden window).
const liveListeners = new Set<() => void>()

// What components render from: `state` as of the last notification. getState() reads `state` itself, which
// events from main update at once; components hear about those changes at most once a frame.
let published = state
// Above zero while an event from main is handled: its changes notify on the next frame, not straight away.
let batching = 0
let pendingFrame: number | null = null
let pendingTimer: ReturnType<typeof setTimeout> | null = null
// A hidden window (or jsdom) may not run animation frames, so a timer flushes too.
const FLUSH_FALLBACK_MS = 100

function setState(patch: Partial<State>): void {
  const before = state
  state = { ...state, ...patch }
  if (before.unread !== state.unread || before.unreadSessions !== state.unreadSessions) updateDockBadge()
  for (const listener of liveListeners) listener()
  // Ten agents streaming send hundreds of events a second; anything the user did shows at once.
  if (batching > 0) scheduleFlush()
  else flushStore()
}

function scheduleFlush(): void {
  if (pendingTimer !== null || held()) return
  pendingTimer = setTimeout(flushStore, FLUSH_FALLBACK_MS)
  if (typeof requestAnimationFrame === 'function') pendingFrame = requestAnimationFrame(flushStore)
}

/**
 * A minimized or hidden window draws nothing anyone sees, so components hear nothing while it is: what changes (streaming
 * chats, every state) waits, and they catch up in one render when it is shown again. Nothing moves or is hidden meanwhile,
 * so focus, scroll positions and terminals stay as they were. Components hear that it went hidden, then nothing more.
 */
const held = () => !state.windowVisible && !published.windowVisible

/** Tell components about every change so far. Events from main wait for the next frame; tests can call this instead. */
export function flushStore(): void {
  if (pendingTimer !== null) clearTimeout(pendingTimer)
  if (pendingFrame !== null) cancelAnimationFrame(pendingFrame)
  pendingTimer = pendingFrame = null
  if (published === state || held()) return
  published = state
  for (const listener of listeners) listener()
}

/** Main's window-visibility (or the window gaining focus, which it can't while unseen). */
function setWindowVisible(visible: boolean): void {
  if (state.windowVisible === visible) return
  // Endless animations (spinners, the streaming cursor) pause on this: ui/css/spinner.css, styles/chat.css.
  document.documentElement.toggleAttribute('data-window-hidden', !visible)
  setState({ windowVisible: visible })
  flushStore()
}

/** Whether the window can be seen; components re-render when it changes (to pause their clocks, for instance). */
export function useWindowVisible(): boolean {
  return useStore((s) => s.windowVisible)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Called on every change to the state, straight away, even while components hear nothing (a minimized window): for what
 * must happen as things change rather than when they are drawn, such as the sound and voice for an agent that finished.
 * Read the state with getState(). Keep the listener cheap; streaming chats change the state hundreds of times a second.
 */
export function subscribeLive(listener: () => void): () => void {
  liveListeners.add(listener)
  return () => liveListeners.delete(listener)
}

/** Selectors must return existing references (state slices), not new objects. */
export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => selector(published))
}

export const getState = () => state

/**
 * What an agent can do (docs/agents.md, 2.1): its record from the snapshot with what the account declared folded in, or
 * undefined for an agent with no chats. Before the first snapshot arrives it is the static record.
 */
export function useCapabilities(agent: string, instance?: string): AgentCapabilities | undefined {
  const view = useStore((s) => s.snapshot?.agentCapabilities)
  return useMemo(() => capabilitiesFor(view ?? staticCapabilitiesView(), agent, instance), [view, agent, instance])
}

function catalogModels(snapshot: AppSnapshot): ModelCatalog {
  // #22: Chat agents appear once they've been asked for their models.
  const agents = [...new Set([...AGENT_ORDER, ...(Object.keys(snapshot.catalog.agents) as AgentKind[])])]
  return Object.fromEntries(agents.map((a) => [a, snapshot.catalog.agents[a]?.models ?? []]))
}

/** #3: main counts what Home counts for the tray and the dock badge, so it hears what is unread here. */
function updateDockBadge(): void {
  bridge.send.setUnread(Object.keys(state.unread), Object.keys(state.unreadSessions))
}

// ---- terminal data goes straight to the terminal that owns it ----

const ptyEvents = new PtyEventRouter()
export const listenPty = ptyEvents.listen.bind(ptyEvents)

// ---- chat tabs ----

export function openSessions(snapshot: AppSnapshot, workspaceId: string): Session[] {
  return snapshot.sessions.filter((s) => s.workspaceId === workspaceId && !s.closedAt)
}

/** The chat tab to show for a workspace: the remembered one if still open, else the first. */
export function activeSessionId(s: State, workspaceId: string): string | undefined {
  if (!s.snapshot) return undefined
  const remembered = s.activeSession[workspaceId]
  // An archived workspace read-only (#13) can show a closed tab a search result pointed at, without reopening it.
  const archived = s.snapshot.workspaces.some((w) => w.id === workspaceId && w.state === 'archived')
  const open = archived ? archivedTabs(s.snapshot.sessions, workspaceId, remembered) : openSessions(s.snapshot, workspaceId)
  return open.find((x) => x.id === remembered)?.id ?? open[0]?.id
}

function isViewing(sessionId: string, workspaceId: string, browserTabs = state.browserTabs): boolean {
  return (
    document.hasFocus() &&
    state.selectedWorkspaceId === workspaceId &&
    activeSessionId(state, workspaceId) === sessionId &&
    !state.settingsPage &&
    (!browserTabs[workspaceId]?.active || browserTabs[workspaceId]?.split)
  )
}

export function selectSession(workspaceId: string, sessionId: string): void {
  selectBrowserTab(workspaceId, false)
  const activeSession = { ...state.activeSession, [workspaceId]: sessionId }
  const unreadSessions = { ...state.unreadSessions }
  delete unreadSessions[sessionId]
  savePref('activeSession', activeSession)
  setState({ activeSession, unreadSessions, chatRequest: { workspaceId, nonce: Date.now() } })
}

/** Fork a chat into a new tab (after one of its answers, or its latest) and switch to it. */
export async function forkChat(workspaceId: string, sessionId: string, turnId?: string): Promise<Session | undefined> {
  const fork = await attempt(() => api.forkSession(sessionId, turnId))
  if (fork) selectSession(workspaceId, fork.id)
  return fork
}

/** #16: where an edited message came from, for the composer's "Edited from your message in …" bar. */
export interface EditedFrom {
  // The source chat's title, if it has one.
  from?: string
  original: string
}

/**
 * #16 Edit and resend: fork from just before this message (the chat's first message opens a new chat)
 * and put its text in the new tab's composer. Nothing is sent, and the original chat stays as it is.
 */
export async function editAndResend(workspaceId: string, sessionId: string, message: { turnId: string; text: string }): Promise<Session | undefined> {
  const fork = await attempt(() => api.forkSession(sessionId, message.turnId, { before: true }))
  if (!fork) return undefined
  const from = state.snapshot?.sessions.find((s) => s.id === sessionId)?.title
  selectSession(workspaceId, fork.id)
  setState({ composerFill: { sessionId: fork.id, text: message.text, edited: { from, original: message.text }, nonce: ++composerFillCounter } })
  return fork
}

export async function newChat(workspaceId: string, patch?: SessionPatch): Promise<Session | undefined> {
  // A workspace with a note offers it to the new tab (the checkbox above the composer turns it off).
  const note = state.snapshot?.workspaces.find((w) => w.id === workspaceId)?.note
  const withNote = hasNote(note) ? { includeNote: true, ...patch } : patch
  const session = await attempt(() => api.createSession(workspaceId, withNote))
  if (session) selectSession(workspaceId, session.id)
  return session
}

export async function closeChat(workspaceId: string, sessionId: string): Promise<void> {
  const session = state.snapshot?.sessions.find((s) => s.id === sessionId)
  if (session?.status === 'running' && !window.confirm(tNow()('app.closeRunningChat'))) return
  const open = state.snapshot ? openSessions(state.snapshot, workspaceId) : []
  const index = open.findIndex((s) => s.id === sessionId)
  const neighbour = open[index + 1] ?? open[index - 1]
  await attempt(() => api.closeSession(sessionId))
  if (neighbour) selectSession(workspaceId, neighbour.id)
}

export async function reopenChat(workspaceId: string, sessionId?: string): Promise<void> {
  const session = await attempt(() => api.reopenSession(workspaceId, sessionId))
  if (session) selectSession(workspaceId, session.id)
}

let jumpCounter = 0

/**
 * Open the tab a search hit came from and scroll to the message. A closed tab in a live workspace is
 * reopened first; an archived workspace's chat opens read-only (#13), with nothing restored or reopened.
 */
export async function openChatHit(hit: ChatHit): Promise<void> {
  const route = hitRoute(hit)
  if (route === 'reopen') {
    if (!(await attempt(() => api.reopenSession(hit.workspaceId, hit.sessionId)))) return
  }
  setState({ chatJump: { sessionId: hit.sessionId, itemId: hit.itemId, nonce: ++jumpCounter } })
  if (route === 'read-only') return openArchivedChats(hit.workspaceId, hit.sessionId)
  setState({ overlay: null, settingsPage: null })
  selectWorkspace(hit.workspaceId)
  selectSession(hit.workspaceId, hit.sessionId)
}

/** Open the workspace a note result belongs to (read-only when archived, #13). */
export async function openNoteHit(hit: NoteHit): Promise<void> {
  if (hitRoute(hit) === 'read-only') return openArchivedChats(hit.workspaceId)
  setState({ overlay: null, settingsPage: null })
  selectWorkspace(hit.workspaceId)
}

// #13
/**
 * Read an archived workspace's chats without restoring it. Only the renderer changes: nothing is
 * asked of main, so no worktree, setup, agent, git, terminal or watcher work starts.
 */
export function openArchivedChats(workspaceId: string, sessionId?: string): void {
  setState({ overlay: null, settingsPage: null })
  selectWorkspace(workspaceId)
  if (sessionId) selectSession(workspaceId, sessionId)
}

/** Restore an archived workspace (the existing restore: worktree, setup) and show it, now live. False if it failed. */
export async function restoreArchived(workspaceId: string): Promise<boolean> {
  const ok = await attempt(async () => (await api.unarchiveWorkspace(workspaceId), true))
  if (!ok) return false
  setState({ overlay: null })
  selectWorkspace(workspaceId)
  return true
}

/**
 * Open one turn of a chat (the Lineage tab's outline): its tab, scrolled to the turn's message. A closed tab in a live
 * workspace is reopened first.
 */
export async function openTurn(workspaceId: string, sessionId: string, turnId: string): Promise<void> {
  const session = state.snapshot?.sessions.find((s) => s.id === sessionId)
  if (session?.closedAt && !(await attempt(() => api.reopenSession(workspaceId, sessionId)))) return
  setState({ chatJump: { sessionId, itemId: `user:${turnId}`, nonce: ++jumpCounter } })
  selectWorkspace(workspaceId)
  selectSession(workspaceId, sessionId)
}

export function clearChatJump(nonce: number): void {
  if (state.chatJump?.nonce === nonce) setState({ chatJump: null })
}

// ---- events from the main process ----

function upsert(items: ChatItem[], item: ChatItem): ChatItem[] {
  // A streaming item is nearly always the last one, so look from the end.
  let index = items.length - 1
  while (index >= 0 && items[index].id !== item.id) index--
  if (index === -1) return [...items, item]
  const next = items.slice()
  next[index] = item
  return next
}

/** Mark chats (and their workspaces) whose agent just went idle while not on screen. */
function trackUnread(previous: AppSnapshot | null, next: AppSnapshot, browserTabs = state.browserTabs): Pick<State, 'unread' | 'unreadSessions'> {
  let { unread, unreadSessions } = state
  if (!previous) return { unread, unreadSessions }
  for (const session of next.sessions) {
    const before = previous.sessions.find((s) => s.id === session.id)
    if (before?.status !== 'running' || session.status !== 'idle') continue
    // A tab paused at a usage limit with its resume armed isn't "ready for review": it is waiting for the clock.
    if (waitingOnLimit(session)) continue
    if (isViewing(session.id, session.workspaceId, browserTabs)) continue
    unreadSessions = { ...unreadSessions, [session.id]: true }
    if (state.selectedWorkspaceId !== session.workspaceId || !document.hasFocus()) {
      unread = { ...unread, [session.workspaceId]: true }
    }
  }
  return { unread, unreadSessions }
}

/** A notification was clicked: bring Foreman forward. Main raises the window (restoring it when minimized); in a browser, the tab's own focus() is all there is. */
function raiseWindow(): void {
  window.focus()
  bridge.send.showWindow()
}

function notify(event: Extract<MainEvent, { type: 'notify' }>): void {
  const settings = state.snapshot?.settings
  if (!settings) return
  // O13b: main's text is in the user's language; `kind` says what it is.
  const finished = event.kind === 'finished'
  // With sound cues on, the status-event site plays the cue for a finished turn or a request, so this sound is not added to it.
  // A project's (docs/ai-employees.md §15): seen when its channel is on screen.
  const viewing = event.project
    ? document.hasFocus() && state.employeesView?.page === 'project' && state.employeesView.id === event.project.id && !state.settingsPage
    : isViewing(event.sessionId, event.workspaceId)
  if (finished || !viewing) playCompletionSound(settings, event)
  if (!settings.notifications || viewing) return
  if (event.kind === 'stopped') return
  try {
    // E2: the narrator's sentence for a finished turn or a request that needs the user (the workspace's name as the title).
    const text = narratedNotice(tNow(), event, state.snapshot?.sessions ?? [], state.snapshot?.workspaces ?? [], state.approvals)
    const notification = new Notification(text.title, { body: text.body, silent: true })
    notification.onclick = () => {
      raiseWindow()
      if (event.project) return openChannel(event.project)
      // G4 O17: a keep-awake cutoff opens its setting.
      if (event.action === 'keep-awake') return openSettingsPage({ section: 'general', scrollTo: 'keep-awake' })
      // A sign-in from an agent on this computer is waiting: Settings → Connections → Agents on this computer.
      if (event.action === 'agent-access') return openSettingsPage({ section: 'data', scrollTo: 'agent-access' })
      openSettingsPage(null)
      selectWorkspace(event.workspaceId)
      if (event.sessionId) selectSession(event.workspaceId, event.sessionId)
      if (event.action === 'fix-ci') openFixCi(event.workspaceId)
    }
  } catch {
    // Notifications unavailable; the sidebar still shows the state.
  }
}

// `foreman run --open` workspace that arrived before the first snapshot.
let revealOnLoad: string | null = null
// #3: a foreman:// link or tray entry that arrived before the first snapshot.
let navigateOnLoad: Extract<MainEvent, { type: 'open-link' | 'navigate' }> | null = null

/** Outside React, in the language Settings picked (store.ts can't use i18n.ts, which reads the store). */
function localeNow(): Locale {
  const languages = typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language]
  return resolveLocale(state.snapshot?.settings.language, languages)
}
function tNow() {
  return createT(localeNow())
}

/**
 * #3: go where a foreman:// link's route says. Only the renderer moves: nothing is asked of main, so a link
 * never sends, approves, runs or restores anything. Archived opens read-only (#13); missing goes Home and says so.
 */
export function applyLinkRoute(route: LinkRoute): void {
  setState({ overlay: null, settingsPage: null, automations: null, assistantOpen: false, memoryView: null, employeesView: null, factoryView: null })
  if (route.kind === 'home') selectWorkspace(null)
  else if (route.kind === 'archived') openArchivedChats(route.workspaceId, route.sessionId)
  else {
    selectWorkspace(route.workspaceId)
    if (route.sessionId) selectSession(route.workspaceId, route.sessionId)
  }
  if (route.notice) showToast(tNow()(`attention.link.notice.${route.notice}`))
}

/** #3: a foreman:// link, routed against what is here now. */
export function openLink(url: string): void {
  if (!state.snapshot) return
  applyLinkRoute(routeLink(url, state.snapshot))
}

/** #3: a tray entry: this workspace (and tab), or Home. */
/** A project's channel, from a notification, the tray or the phone's link (docs/ai-employees.md §15); Home when it is gone. */
function openChannel(project: { orgId: string; id: string }): void {
  if (!state.snapshot?.projects?.[project.orgId]?.some((p) => p.id === project.id)) return applyLinkRoute({ kind: 'home' })
  openEmployees({ orgId: project.orgId, page: 'project', id: project.id })
}

function navigateTo(workspaceId?: string, sessionId?: string): void {
  const ws = workspaceId ? state.snapshot?.workspaces.find((w) => w.id === workspaceId) : undefined
  if (!ws) return applyLinkRoute({ kind: 'home' })
  applyLinkRoute(ws.state === 'archived' ? { kind: 'archived', workspaceId: ws.id, sessionId } : { kind: 'workspace', workspaceId: ws.id, sessionId })
}

/** #3 Copy link: foreman://workspace/<repo>/<workspace>?tab=N for a workspace and, when given, one of its tabs. */
export function copyWorkspaceLink(workspaceId: string, sessionId?: string): void {
  const snapshot = state.snapshot
  const ws = snapshot?.workspaces.find((w) => w.id === workspaceId)
  const repo = ws && snapshot?.repos.find((r) => r.id === ws.repoId)
  if (!snapshot || !ws || !repo) return
  const open = openSessions(snapshot, workspaceId)
  const tabId = sessionId ?? activeSessionId(state, workspaceId)
  const index = open.findIndex((s) => s.id === tabId)
  const url = workspaceLink(repo.name, ws.name, index >= 0 ? index + 1 : undefined)
  void navigator.clipboard.writeText(url).then(
    () => showToast(tNow()('attention.link.copied', { url })),
    (err: unknown) => showError(err)
  )
}

/** #3: Home → Recent's "Mark all seen". Nothing else changes: no reason clears. */
export async function markAttentionSeen(): Promise<void> {
  await attempt(() => api.markAttentionSeen())
}

/** Browser tabs of workspaces still live; the same object when none went away, so nothing re-renders for it. */
function liveBrowserTabs(snapshot: AppSnapshot): State['browserTabs'] {
  const live = Object.entries(state.browserTabs).filter(([id]) => snapshot.workspaces.some((w) => w.id === id && w.state !== 'archived' && w.state !== 'history'))
  return live.length === Object.keys(state.browserTabs).length ? state.browserTabs : Object.fromEntries(live)
}

/** An event from main: its changes apply now and reach components on the next frame, with the others that arrive by then. */
// The number of the state the window holds (main/windowState.ts): a patch applies only to the one it names. null: the
// window took the state another way (getSnapshot, a browser's socket) and applies no patch until the next whole one.
let stateSeq: number | null = null
let fetchingState = false

/** A new snapshot in the store. Unchanged workspaces, sessions, settings… keep their objects, so only what changed re-renders. */
function takeSnapshot(next: AppSnapshot): void {
  const snapshot = shareUnchanged(state.snapshot, next)
  if (snapshot === state.snapshot) return
  const browserTabs = liveBrowserTabs(snapshot)
  if (snapshot.catalog !== state.snapshot?.catalog) setModelCatalog(catalogModels(snapshot))
  setState({ browserTabs, snapshot, ...trackUnread(state.snapshot, snapshot, browserTabs) })
}

/**
 * A patch for another state than the window holds (it missed one): the whole state again. Asking makes main send the
 * whole one next; one that arrives before the answer is newer, and is kept.
 */
function fetchWholeState(): void {
  if (fetchingState) return
  fetchingState = true
  stateSeq = null
  api
    .getSnapshot()
    .then(
      (snapshot) => {
        if (stateSeq === null) takeSnapshot(snapshot)
      },
      (err: unknown) => console.error('Could not fetch the state:', err)
    )
    .finally(() => {
      fetchingState = false
    })
}

function receiveEvent(event: MainEvent): void {
  batching++
  try {
    handleEvent(event)
  } finally {
    batching--
  }
}

function handleEvent(event: MainEvent): void {
  switch (event.type) {
    case 'browser-links':
      setState({ browserLinks: event.links })
      return
    case 'browser-open':
      openBrowserTab(event.workspaceId, event.url)
      return
    case 'browser-state': {
      const tab = state.browserTabs[event.workspaceId]
      if (tab) setState({ browserTabs: { ...state.browserTabs, [event.workspaceId]: { ...tab, state: event.state } } })
      return
    }
    case 'browser-shortcut':
      if (event.action === 'close') closeBrowserTab(event.workspaceId)
      else focusBrowserAddress(event.workspaceId)
      return
    case 'state':
      stateSeq = event.seq ?? null
      takeSnapshot(event.snapshot)
      return
    case 'state-patch': {
      // Before the first state, or while the whole one is being fetched, or made before main heard the window take it
      // (stateSeq null: the next comes whole): nothing to apply it to.
      if (!state.snapshot || fetchingState || stateSeq === null) return
      if (event.base !== stateSeq) return void fetchWholeState()
      let next: AppSnapshot
      try {
        next = applyStatePatch(state.snapshot, event.patch)
      } catch (err) {
        if (!(err instanceof StatePatchMismatch)) console.error('Could not apply a state patch:', err)
        return void fetchWholeState()
      }
      stateSeq = event.seq
      takeSnapshot(next)
      return
    }
    case 'chat-item': {
      const items = state.chats[event.sessionId]
      if (items) setState({ chats: { ...state.chats, [event.sessionId]: upsert(items, event.item) } })
      return
    }
    case 'chat-append': {
      // More text for a streaming preview. One that doesn't continue what is held (missed while the chat loaded)
      // is skipped: the preview comes whole again within seconds, and the finished item replaces it.
      const items = state.chats[event.sessionId]
      const next = items && appendToItems(items, event)
      if (next) setState({ chats: { ...state.chats, [event.sessionId]: next } })
      return
    }
    case 'chat-reset':
      setState({ chats: { ...state.chats, [event.sessionId]: event.items } })
      return
    case 'approval':
      setState({ approvals: [...state.approvals.filter((a) => a.id !== event.request.id), event.request] })
      return
    case 'approval-resolved':
      setState({ approvals: state.approvals.filter((a) => a.id !== event.id) })
      return
    case 'setup-log': {
      const log = state.setupLogs[event.workspaceId]
      if (log !== undefined) setState({ setupLogs: { ...state.setupLogs, [event.workspaceId]: log + event.chunk } })
      return
    }
    case 'pty-data':
      ptyEvents.dispatch(event.ptyId, { data: event.data })
      return
    case 'pty-exit':
      ptyEvents.dispatch(event.ptyId, { code: event.code })
      return
    case 'pty-state':
      ptyEvents.dispatch(event.ptyId, { asleep: event.asleep, ...(event.reason ? { reason: event.reason } : {}) })
      return
    case 'notify':
      notify(event)
      return
    case 'computers':
      setState({ computers: event.view })
      return
    case 'computer-notify':
      computerNotify(event)
      return
    case 'computer-left':
      showToast(tNow()(`computers.left.${event.reason}`, { name: event.name }), event.reason === 'denied' || event.reason === 'off' ? 'info' : 'error', { report: false })
      return
    case 'langfuse-unreachable': {
      const t = tNow()
      showToast(t(event.refused ? 'langfuse.refused' : 'langfuse.unreachable', { host: event.host }), 'error', {
        report: false,
        action: { label: t('langfuse.openSettings'), run: () => openSettingsPage({ section: 'data', part: 'langfuse' }) }
      })
      return
    }
    case 'clone-progress':
      cloneListeners.get(event.cloneId)?.(event.line)
      return
    case 'show-workspace':
      // A window opened for this asks before its first snapshot arrives; initStore picks it up.
      if (!state.snapshot) revealOnLoad = event.workspaceId
      else {
        openSettingsPage(null)
        selectWorkspace(event.workspaceId)
      }
      return
    case 'show-setting':
      if (state.snapshot) showSettingFromAssistant(event.id)
      return
    case 'report-problem':
      openReportProblem(true)
      return
    case 'tour':
      if (state.snapshot) startTour()
      return
    // #3
    case 'open-link':
    case 'navigate':
      if (!state.snapshot) navigateOnLoad = event
      else if (event.type === 'open-link') openLink(event.url)
      else if (event.project) openChannel(event.project)
      else navigateTo(event.workspaceId, event.sessionId)
      return
    case 'attention-history':
      setState({ attentionHistory: { events: event.events, ...(event.seenAt ? { seenAt: event.seenAt } : {}) } })
      return
    case 'auto-run':
      setState({ autoRun: { ...state.autoRun, [event.workspaceId]: (state.autoRun[event.workspaceId] ?? 0) + 1 } })
      return
    case 'assistant-item': {
      const items = state.assistantItems[event.threadId] ?? []
      const turnEnd = event.item.kind === 'turn-end'
      // The Ask overlay shows its own answers, so they never light the assistant's unread dot.
      const unread = turnEnd && event.threadId !== state.askThreadId && !(state.assistantOpen && state.assistantThreadId === event.threadId && document.hasFocus())
      // A finished turn frees its thread here too, whatever order the thread list arrives in.
      const assistant = turnEnd && state.assistant
        ? { ...state.assistant, threads: state.assistant.threads.map((th) => (th.id === event.threadId ? { ...th, running: false } : th)) }
        : state.assistant
      setState({ assistantItems: { ...state.assistantItems, [event.threadId]: upsert(items, event.item) }, assistant, ...(unread ? { assistantUnread: true } : {}) })
      return
    }
    case 'factory-changed':
      void refreshFactory()
      return
    case 'assistant-threads':
      assistantThreadsSeen++
      if (state.assistant) setState({ assistant: { ...state.assistant, threads: event.threads } })
      return
    case 'agent-access':
      for (const listener of agentAccessListeners) listener(event.info)
      return
    case 'connect-hub':
      for (const listener of connectHubListeners) listener()
      return
    // Cloud workspaces: a repository's base build streams its output to whoever shows its log.
    case 'cloud-build-log':
      for (const listener of buildLogListeners) listener(event.repoId, event.buildId, event.chunk)
      return
    case 'window-visibility':
      setWindowVisible(event.visible)
      return
    case 'archive-progress': {
      const run = state.archiveRuns[event.workspaceId]
      if (run && !run.stopped && event.progress.status === 'running')
        setState({ archiveRuns: { ...state.archiveRuns, [event.workspaceId]: { ...run, step: event.progress.step } } })
      return
    }
  }
}

const buildLogListeners = new Set<(repoId: string, buildId: string, chunk: string) => void>()
const agentAccessListeners = new Set<(info: AgentAccessInfo) => void>()
const connectHubListeners = new Set<() => void>()

/** The link to the hub moved (a sign-in started or ended, a device came in, a check-in failed): ask again for what to show. */
export function onConnectHub(listener: () => void): () => void {
  connectHubListeners.add(listener)
  return () => connectHubListeners.delete(listener)
}

/** Agents on this computer: the new state whenever a sign-in starts, ends or is approved or revoked, or the listener moves. */
export function onAgentAccess(listener: (info: AgentAccessInfo) => void): () => void {
  agentAccessListeners.add(listener)
  return () => agentAccessListeners.delete(listener)
}

/** Cloud workspaces: chunks of a repository's cloud computer build as they arrive (the repository's own record keeps the tail). */
export function onCloudBuildLog(listener: (repoId: string, buildId: string, chunk: string) => void): () => void {
  buildLogListeners.add(listener)
  return () => buildLogListeners.delete(listener)
}

/** Something on a computer this window isn't showing needs you: say so, with a way to go there. */
function computerNotify(event: Extract<MainEvent, { type: 'computer-notify' }>): void {
  const t = tNow()
  // A project's (docs/ai-employees.md §15) opens its channel there.
  const go = event.project ? { project: event.project } : { workspaceId: event.workspaceId, sessionId: event.sessionId || undefined }
  const open = event.project || event.workspaceId ? go : undefined
  showToast(t('computers.notify', { computer: event.computerName, title: event.title, body: event.body }), 'info', {
    action: { label: t('computers.openOn', { name: event.computerName }), run: () => api.viewComputer(event.computerId, open) }
  })
  const settings = state.snapshot?.settings
  if (!settings?.notifications) return
  try {
    const notification = new Notification(`${event.computerName} · ${event.title}`, { body: event.body, silent: true })
    notification.onclick = () => {
      raiseWindow()
      void attempt(() => api.viewComputer(event.computerId, open))
    }
  } catch {
    // Notifications unavailable; the toast and the computer chip still say it.
  }
}

/** Show another computer's Foreman in this window (null: this computer's again). The window loads again once it can. */
export function viewComputer(deviceId: string | null): Promise<void> {
  return attempt(() => api.viewComputer(deviceId)).then(() => undefined)
}

/**
 * A browser came back after its connection dropped: the snapshot replaces the one it had, exactly as a `state` event
 * would (unchanged objects kept), the approvals waiting replace its list, and the chats it had loaded are read again,
 * since the items streamed while it was away never reached it. No snapshot: a `state` event newer than it came first.
 */
export function resyncStore(snapshot: AppSnapshot | null, approvals: ApprovalRequest[]): void {
  if (snapshot) receiveEvent({ type: 'state', snapshot })
  setState({ approvals })
  for (const sessionId of Object.keys(state.chats)) {
    void api.getChat(sessionId, true).then(
      (items) => { if (state.chats[sessionId]) setState({ chats: { ...state.chats, [sessionId]: items } }) },
      () => undefined
    )
  }
}

export async function initStore(): Promise<void> {
  bridge.onEvent(receiveEvent)
  if (socketBridge) {
    const sb = socketBridge
    sb.onStatus((status) => setState({ client: { kind: 'browser', status, name: sb.serverName() } }))
    sb.onResync(resyncStore)
  }
  // The computer chip: always this computer's view, whichever computer the window shows. A browser has none.
  if (clientKind === 'window') void api.computers().then((computers) => setState({ computers }), () => undefined)
  // A window that has focus is on screen, whatever main last said.
  window.addEventListener('focus', () => setWindowVisible(true))
  const [fetched, approvals] = await Promise.all([api.getSnapshot(), api.pendingApprovals()])
  // A whole state that came while this was answered is what main's next patch builds on: keep it.
  const snapshot = stateSeq !== null && state.snapshot ? state.snapshot : fetched
  if (snapshot === fetched) stateSeq = null
  setModelCatalog(catalogModels(snapshot))
  const lastSelected = loadPref<string | null>('selectedWorkspaceId', null)
  const active = snapshot.workspaces.filter((w) => w.state !== 'archived')
  const selected = active.find((w) => w.id === revealOnLoad) ?? active.find((w) => w.id === lastSelected) ?? active[0]
  revealOnLoad = null
  setState({ snapshot, approvals, selectedWorkspaceId: selected?.id ?? null })
  // Foreman for Chrome: the browsers known so far; the browser-links event keeps them current.
  void api.browserLinks().then((browserLinks) => setState({ browserLinks }), () => setState({ browserLinks: [] }))
  // #3: the history for Home → Recent, and a link or tray entry that came first.
  void api.attentionHistory().then((attentionHistory) => setState({ attentionHistory }), () => undefined)
  const pending = navigateOnLoad
  navigateOnLoad = null
  if (pending?.type === 'open-link') openLink(pending.url)
  else if (pending?.project) openChannel(pending.project)
  else if (pending) navigateTo(pending.workspaceId, pending.sessionId)
  // docs/ai-employees.md §15: the phone's link to what a project waits on opens the full app at its channel.
  const params = clientKind === 'browser' && !pending ? new URLSearchParams(location.search) : null
  const org = params?.get('org')
  const channel = params?.get('channel')
  if (org && channel) openChannel({ orgId: org, id: channel })
  void refreshOpencode()
}

export async function refreshOpencode(): Promise<void> {
  const ids = AGENT_CATALOG.filter((a) => a.readiness === 'installed').map((a) => a.id)
  const found = await Promise.all(ids.map((id) => api.agentStatus(id as AgentKind).then((s) => Boolean(s?.installed), () => false)))
  const installedAgents = Object.fromEntries(ids.map((id, i) => [id, found[i]]))
  setState({ opencodeInstalled: Boolean(installedAgents.opencode), installedAgents })
}

/** Agents offered in the picker: Claude and Codex always, others once set up. #22: only enabled ones (Settings → Agents & models). */
// Cached so components can select it without re-rendering forever.
let agentsCache: { cursor: boolean; opencode: boolean; installed: Record<string, boolean>; prefs: AgentPrefs | undefined; value: Record<AgentKind, boolean> } | null = null
export function availableAgents(s: State): Record<AgentKind, boolean> {
  const cursor = s.snapshot?.agentKeys.CURSOR_API_KEY !== undefined
  const opencode = s.opencodeInstalled
  const installed = s.installedAgents
  const prefs = s.snapshot?.settings.agentPrefs
  if (agentsCache?.cursor !== cursor || agentsCache.opencode !== opencode || agentsCache.installed !== installed || agentsCache.prefs !== prefs) {
    agentsCache = { cursor, opencode, installed, prefs, value: pickerAgents(prefs, { cursor, opencode, installed }) }
  }
  return agentsCache.value
}

// ---- actions ----

let toastCounter = 0
export function showError(err: unknown): void {
  // Something only the computer's own window can do, asked in a browser: said plainly, as nothing went wrong.
  if ((err as { code?: unknown } | null)?.code === 'unavailable') return showToast((err as Error).message, 'info', { report: false })
  showToast(err instanceof Error ? err.message : String(err), 'error')
}

/** A button on a toast (#21 Undo). Running it dismisses the toast. */
export interface ToastAction {
  label: string
  run: () => void | Promise<void>
}

export interface ToastOptions {
  /** One button, e.g. Undo. */
  action?: ToastAction
  /** Several buttons, shown after `action`. */
  actions?: ToastAction[]
  /** How long it stays. Defaults to 6 s, or 10 s when it has a button. */
  durationMs?: number
  /** G4 O20: error toasts end with a "Report…" link unless this is false. */
  report?: boolean
  /** The announcer already said these words: show the toast, but outside the live regions so they are not read twice. */
  silent?: boolean
  /**
   * Toasts of one group merge: another one while it shows replaces its words with `text(count)` ("Archived 3
   * workspaces") and starts its time again, instead of pushing the first one off the screen.
   */
  group?: { key: string; text: (count: number) => string }
}

/**
 * G4 O20: an error toast gets a "Report…" link (after its own buttons) that opens Report a problem with the error
 * filled in. It keeps the plain toast's 6 s unless it has buttons of its own. Pure, for tests.
 */
export function withReportLink(text: string, kind: 'info' | 'error', options: ToastOptions | undefined, label: string, open: (about: string) => void): ToastOptions | undefined {
  if (kind !== 'error' || options?.report === false) return options
  const own = Boolean(options?.action || options?.actions?.length)
  return { ...options, actions: [...(options?.actions ?? []), { label, run: () => open(text) }], durationMs: options?.durationMs ?? (own ? undefined : 8000) }
}

export interface Toast {
  id: number
  text: string
  kind: 'info' | 'error'
  actions?: ToastAction[]
  // Already said by the announcer: ToastHost renders it outside the live regions.
  silent?: boolean
  // Its time on screen, for the Countdown ring (showToast sets it). `round` goes up when a merge starts the time
  // again; `paused` while the pointer is over it or focus is inside.
  durationMs?: number
  round?: number
  paused?: boolean
  // Its group's key and how many have merged into it.
  group?: string
  count?: number
}

/** Build a toast. Pure, so the action handling can be tested without timers or a DOM. */
export function makeToast(id: number, text: string, kind: 'info' | 'error', options?: ToastOptions): { toast: Toast; durationMs: number } {
  const actions = [...(options?.action ? [options.action] : []), ...(options?.actions ?? [])]
  const toast: Toast = { id, text, kind, ...(actions.length > 0 && { actions }), ...(options?.silent && { silent: true }) }
  return { toast, durationMs: options?.durationMs ?? (actions.length ? 10_000 : 6000) }
}

/**
 * The toast that shows next, given the one on screen: a toast of the same group merges into it (same id, the
 * group's words for the new count, its time started again); anything else replaces it. Pure, for tests.
 */
export function nextToast(current: Toast | null, made: Toast, durationMs: number, group: ToastOptions['group']): Toast {
  if (group && current?.group === group.key) {
    const count = (current.count ?? 1) + 1
    return { ...made, id: current.id, text: group.text(count), durationMs, round: (current.round ?? 0) + 1, paused: current.paused, group: group.key, count }
  }
  return { ...made, durationMs, round: 0, ...(group ? { group: group.key, count: 1 } : {}) }
}

// The one toast's timer. Paused, it keeps the time it had left.
let toastTimer: { id: number; left: number; since: number; handle: ReturnType<typeof setTimeout> | null } | null = null

function runToastTimer(id: number, ms: number, paused: boolean): void {
  if (toastTimer?.handle) clearTimeout(toastTimer.handle)
  const expire = () => {
    toastTimer = null
    if (state.toast?.id === id) setState({ toast: null })
  }
  toastTimer = { id, left: ms, since: Date.now(), handle: paused ? null : setTimeout(expire, ms) }
}

function stopToastTimer(): void {
  if (toastTimer?.handle) clearTimeout(toastTimer.handle)
  toastTimer = null
}

/** A short message at the bottom of the window, optionally with buttons (`{ action: { label: 'Undo', run } }`). It goes on its own. */
export function showToast(text: string, kind: 'info' | 'error' = 'info', options?: ToastOptions): void {
  const { toast: made, durationMs } = makeToast(++toastCounter, text, kind, withReportLink(text, kind, options, tNow()('report.toast.link'), (about) => openReportProblem(true, about)))
  const toast = nextToast(state.toast, made, durationMs, options?.group)
  setState({ toast })
  runToastTimer(toast.id, durationMs, Boolean(toast.paused))
}

/** Hold the toast while the pointer is over it or focus is inside (WCAG 2.2.1): its time stops until resumed. */
export function pauseToast(id: number): void {
  if (state.toast?.id !== id || !toastTimer || toastTimer.id !== id || !toastTimer.handle) return
  clearTimeout(toastTimer.handle)
  toastTimer = { ...toastTimer, left: Math.max(0, toastTimer.left - (Date.now() - toastTimer.since)), handle: null }
  setState({ toast: { ...state.toast, paused: true } })
}

/** Let a held toast go on: it has the time it had left when it was paused. */
export function resumeToast(id: number): void {
  if (state.toast?.id !== id || !toastTimer || toastTimer.id !== id || toastTimer.handle) return
  runToastTimer(id, toastTimer.left, false)
  setState({ toast: { ...state.toast, paused: false } })
}

/** Run one of the current toast's buttons, then dismiss it. A failing action shows as an error toast. */
export function runToastAction(id: number, index: number): void {
  const action = state.toast?.id === id ? state.toast.actions?.[index] : undefined
  if (!action) return
  stopToastTimer()
  setState({ toast: null })
  void attempt(async () => action.run())
}

export function dismissToast(): void {
  stopToastTimer()
  setState({ toast: null })
}

/** Run an action and surface failures as a toast. */
export async function attempt<T>(action: () => Promise<T>): Promise<T | undefined> {
  try {
    return await action()
  } catch (err) {
    showError(err)
    return undefined
  }
}

export function selectWorkspace(id: string | null): void {
  // Mock 1: a page holding unsaved words (unsaved.ts) asks before it is left.
  guardLeave(() => selectWorkspaceNow(id))
}

function selectWorkspaceNow(id: string | null): void {
  const repoId = id ? state.snapshot?.workspaces.find((w) => w.id === id)?.repoId : undefined
  if (repoId) followSpace(repoId)
  const unread = { ...state.unread }
  const unreadSessions = { ...state.unreadSessions }
  if (id) {
    delete unread[id]
    const sessionId = activeSessionId(state, id)
    if (sessionId) delete unreadSessions[sessionId]
  }
  savePref('selectedWorkspaceId', id)
  // Tiles: opening another workspace (or Home) leaves the one opened full size.
  const tileZoom = id === state.tileZoom ? state.tileZoom : null
  setState({ selectedWorkspaceId: id, unread, unreadSessions, settingsPage: null, automations: null, assistantOpen: false, memoryView: null, employeesView: null, factoryView: null, tileZoom })
}

function updateSidebarView(patch: Partial<SidebarView>): void {
  setState({ sidebarView: { ...state.sidebarView, ...patch } })
}

/** Scope the sidebar to one repository (null = all) and show its Home page. */
export function showRepoHome(repoId: string | null): void {
  if (repoId) followSpace(repoId)
  savePref('sidebarRepo', repoId)
  updateSidebarView({ repo: repoId })
  setState({ homeChannel: null })
  selectWorkspace(null)
}

/** Show one space in the sidebar (null: Personal), restoring what was last picked in it (All the first time). */
export function setSpace(space: string | null, options: { home?: boolean } = {}): void {
  guardLeave(() => setSpaceNow(space, options))
}

function setSpaceNow(space: string | null, { home = true }: { home?: boolean } = {}): void {
  const current = state.snapshot ? currentSpace(state.snapshot.organizations, state.space) : state.space
  rememberSpacePick(current, { mode: state.sidebarMode, repo: state.sidebarView.repo })
  const restored = spacePicks[spaceKey(space)] ?? { mode: 'work', repo: null }
  savePref('space', space)
  savePref('sidebarMode', restored.mode)
  savePref('sidebarRepo', restored.repo)
  setState({ space, sidebarMode: restored.mode, sidebarView: { ...state.sidebarView, repo: restored.repo }, homeChannel: null, ...(home ? { homeScope: 'space' as const } : {}) })
  if (home) selectWorkspaceNow(null)
}

/** Pick a repository (or null for All) in the current space's rail, switching to Work mode. */
export function setSidebarRepo(repoId: string | null): void {
  const current = state.snapshot ? currentSpace(state.snapshot.organizations, state.space) : state.space
  rememberSpacePick(current, { mode: 'work', repo: repoId })
  savePref('sidebarMode', 'work')
  savePref('sidebarRepo', repoId)
  setState({ sidebarMode: 'work', sidebarView: { ...state.sidebarView, repo: repoId }, homeScope: 'space', homeChannel: null })
  if (state.leftPanelOpen && !state.narrowList && listFolds(window.innerWidth, state.snapshot?.settings.windowLayout)) setState({ narrowList: true })
}

/** A repository opened from elsewhere (Home, a link, the palette) brings the sidebar to its space, so it is listed. */
function followSpace(repoId: string): void {
  const snapshot = state.snapshot
  if (!snapshot || !spacesOn(snapshot.organizations)) return
  const repo = snapshot.repos.find((r) => r.id === repoId)
  if (!repo) return
  const space = spaceOf(repo, snapshot.organizations)
  if (space === currentSpace(snapshot.organizations, state.space)) return
  savePref('space', space)
  setState({ space })
}

export function openCreateOrganization(open: boolean): void {
  setState({ createOrganizationOpen: open })
}

export function setSidebarFilter(filter: SidebarFilter): void {
  savePref('sidebarFilter', filter)
  updateSidebarView({ filter })
  if (filter === 'needs-you') recordMilestone('needsYou')
}

/**
 * Get started: remember that the person reached this (the first time stands). Fire and forget: it never blocks, and a
 * failure is not worth a toast (the checklist just doesn't tick). Milestones main records itself (a template sent,
 * a schedule, an assistant message, Tiles, MCP) don't come through here.
 */
export function recordMilestone(id: OnboardingMilestone): void {
  if (state.snapshot?.settings.onboarding?.milestones[id]) return
  void Promise.resolve(api.recordOnboardingMilestone(id)).catch(() => undefined)
}

/** "Hide checklist" and its undo (⌘K → Get started checklist). Milestones already reached stay. */
export async function setChecklistHidden(hidden: boolean): Promise<void> {
  const settings = state.snapshot?.settings
  if (!settings) return
  await attempt(() => api.updateSettings({ onboarding: { milestones: settings.onboarding?.milestones ?? {}, checklistHidden: hidden } }))
}

/** ⌘K → Get started checklist: shows the card again and goes Home, where it is. */
export function showGetStarted(): void {
  void setChecklistHidden(false)
  selectWorkspace(null)
  setState({ overlay: null })
}

export function setSidebarQuery(query: string): void {
  updateSidebarView({ query })
}

export function toggleShowFinished(): void {
  savePref('showFinished', !state.sidebarView.showFinished)
  updateSidebarView({ showFinished: !state.sidebarView.showFinished })
}

/**
 * Folds or unfolds one of the sidebar's groups under its heading; kept for next time. `key`: a group's bucket, or
 * `compare:<id>` for a comparison's or a flow run's group (compareFoldKey); those of groups with no live workspace left
 * are dropped as it saves.
 */
export function toggleSidebarGroup(key: Bucket | string): void {
  const folded = state.sidebarView.folded ?? []
  const toggled = folded.includes(key) ? folded.filter((b) => b !== key) : [...folded, key]
  const next = state.snapshot ? liveFoldKeys(toggled, state.snapshot.workspaces) : toggled
  savePref('sidebarFolded', next)
  updateSidebarView({ folded: next })
}

export function toggleRightPanel(): void {
  // A narrow workspace has its side panel as a sheet: the toggle opens and closes that instead.
  if (state.panelSheet) return setState({ panelSheetOpen: !state.panelSheetOpen })
  savePref('rightPanelOpen', !state.rightPanelOpen)
  setState({ rightPanelOpen: !state.rightPanelOpen })
}

export function toggleLeftPanel(): void {
  // A narrow window folds the list to its rail: the toggle shows the list beside the rail, or folds it again, and the rail
  // stays (as in the Editor layout).
  if (state.leftPanelOpen && listFolds(window.innerWidth, state.snapshot?.settings.windowLayout)) return setState({ narrowList: !state.narrowList })
  savePref('leftPanelOpen', !state.leftPanelOpen)
  setState({ leftPanelOpen: !state.leftPanelOpen })
}

/** The workspace on screen says whether its side panel is a sheet (narrowLayout.ts); a panel back beside the chat closes it. */
export function setPanelSheet(sheet: boolean): void {
  if (state.panelSheet !== sheet) setState(sheet ? { panelSheet: true } : { panelSheet: false, panelSheetOpen: false })
}

/** Opens or closes the side panel's sheet in a narrow workspace. */
export function openPanelSheet(open: boolean): void {
  if (state.panelSheetOpen !== open) setState({ panelSheetOpen: open })
}

/**
 * Picks the sidebar's mode (a tab on its rail); kept for next time. A narrow window has folded the list to its rail, so
 * picking a mode there shows the list beside the rail too (as ⌘B does).
 */
export function setSidebarMode(mode: SidebarMode): void {
  const current = state.snapshot ? currentSpace(state.snapshot.organizations, state.space) : state.space
  rememberSpacePick(current, { mode, repo: state.sidebarView.repo })
  savePref('sidebarMode', mode)
  setState({ sidebarMode: mode })
  if (state.leftPanelOpen && !state.narrowList && listFolds(window.innerWidth, state.snapshot?.settings.windowLayout)) setState({ narrowList: true })
}

/** Toggle whether the sidebar rail shows names (212px) or tiles (70px); remembered across all spaces. */
export function toggleRailNames(): void {
  const next = !state.railNames
  savePref('railNames', next)
  setState({ railNames: next })
}

/** The sidebar's Work list by repository, by state or by label; kept for next time. */
export function setSidebarGroupBy(groupBy: SidebarGroupBy): void {
  savePref('sidebarGroupBy', groupBy)
  updateSidebarView({ groupBy })
}

/** Work lists only the workspaces with this label (its id; null: all of them); kept for next time. */
export function setSidebarLabel(label: string | null): void {
  savePref('sidebarLabel', label)
  updateSidebarView({ label })
}

/** Home's scope, from its Space row, its links and its lanes' names: everything (the rail's repository is cleared too), a space, a repository or a channel. */
export function setHomeScope(scope: HomeScope): void {
  const clearRepo = () => {
    savePref('sidebarRepo', null)
    updateSidebarView({ repo: null })
  }
  if (scope.kind === 'all') {
    clearRepo()
    return setState({ homeScope: 'all', homeChannel: null })
  }
  if (scope.kind === 'repo') {
    showRepoHome(scope.repoId)
    return setState({ homeScope: 'space' })
  }
  const shown = state.snapshot ? currentSpace(state.snapshot.organizations, state.space) : state.space
  if (scope.space !== shown) setSpace(scope.space)
  // setSpace brings back the repository last picked there: Home is narrowed to the space, not to it.
  clearRepo()
  setState({ homeScope: 'space', homeChannel: scope.kind === 'channel' ? { orgId: scope.space, channel: scope.channel } : null })
  if (scope.space === shown) selectWorkspace(null)
}

export function setHomeLanesBy(by: LanesBy): void {
  savePref('homeLanesBy', by)
  setState({ homeLanesBy: by })
}

export function setHomeOnlyMine(on: boolean): void {
  savePref('homeOnlyMine', on)
  setState({ homeOnlyMine: on })
}

/** Opens Home's Get started row to its full list, or folds it back; kept for next time. */
export function setChecklistOpen(open: boolean): void {
  savePref('checklistOpen', open)
  setState({ checklistOpen: open })
}


/** Shows or hides the terminal panel. Inside a closed side panel, showing it opens the side panel too. */
export function toggleBottomPanel(): void {
  const open = !state.bottomPanelOpen || (!state.rightPanelOpen && terminalInSidePanel())
  showBottomPanel(open)
}

// The Editor layout keeps the terminal under the files, whatever Terminal placement says.
// So does a narrow workspace whose side panel is a sheet: its terminal moves under the chat.
const terminalInSidePanel = () => state.snapshot?.settings.terminalPlacement !== 'below-chat' && state.snapshot?.settings.windowLayout !== 'editor' && !state.panelSheet

export function showBottomPanel(open = true): void {
  const inSidePanel = terminalInSidePanel()
  savePref('bottomPanelOpen', open)
  // Hiding the panel also puts the shown workspace's terminal back from the middle.
  const shown = state.selectedWorkspaceId
  if (!open && shown && state.workspaceFocus[shown] === 'terminal') setWorkspaceFocus(shown, null)
  if (open && inSidePanel && !state.rightPanelOpen) {
    savePref('rightPanelOpen', true)
    setState({ bottomPanelOpen: open, rightPanelOpen: true })
  } else setState({ bottomPanelOpen: open })
}

/** Puts the workspace's terminal or Flow run in its middle, with the chat in the side panel; null puts it back (O3). */
export function setWorkspaceFocus(workspaceId: string, focus: WorkspaceFocus | null): void {
  const { [workspaceId]: _, ...rest } = state.workspaceFocus
  const next = focus ? { ...rest, [workspaceId]: focus } : rest
  savePref('workspaceFocus', next)
  setState({ workspaceFocus: next })
}

/** One of the two in the middle, or back; the other one goes back when this one comes in. */
export function toggleWorkspaceFocus(workspaceId: string, focus: WorkspaceFocus, on = state.workspaceFocus[workspaceId] !== focus): void {
  if (on) setWorkspaceFocus(workspaceId, focus)
  else if (state.workspaceFocus[workspaceId] === focus) setWorkspaceFocus(workspaceId, null)
}

/** The workspace's terminal panel in its middle, or back in its place (O3). */
export function toggleTerminalFullscreen(workspaceId: string, on?: boolean): void {
  toggleWorkspaceFocus(workspaceId, 'terminal', on)
}

/** Editor layout: the activity bar picked a view. The one already showing hides the sidebar; any other shows it. */
export function pickEditorSidebar(view: EditorView): void {
  const next = pickEditorView(state.editorView, state.leftPanelOpen, view)
  savePref('editorView', next.view)
  savePref('leftPanelOpen', next.open)
  setState({ editorView: next.view, leftPanelOpen: next.open })
}

/** Editor layout: show a view in the sidebar (a Checks request, ⌘⌥U), opening the sidebar if it was hidden. */
export function showEditorSidebar(view: EditorView): void {
  if (state.editorView === view && state.leftPanelOpen) return
  savePref('editorView', view)
  savePref('leftPanelOpen', true)
  setState({ editorView: view, leftPanelOpen: true })
}

/** Tiles: the workspaces on screen, in tile order. */
export function setTiles(tiles: string[]): void {
  savePref('tiles', tiles)
  setState({ tiles })
}

/** Settings › Quick: the tiles and their order, remembered in this window. */
export function setQuickTiles(quickTiles: QuickTile[]): void {
  savePref('quickTiles', quickTiles)
  setState({ quickTiles })
}

export function setTileCount(tileCount: TileCount): void {
  savePref('tileCount', tileCount)
  setState({ tileCount })
}

/** Tiles: open one workspace full size, with its side panel and terminals, or go back to the tiles (null). */
export function zoomTile(workspaceId: string | null): void {
  if (workspaceId) selectWorkspace(workspaceId)
  setState({ tileZoom: workspaceId })
}

/** Zen: hide both side panels, or show both if both are hidden. */
export function toggleZen(): void {
  const show = !state.leftPanelOpen && !state.rightPanelOpen
  savePref('leftPanelOpen', show)
  savePref('rightPanelOpen', show)
  setState({ leftPanelOpen: show, rightPanelOpen: show })
}

export function openOverlay(overlay: Overlay | null): void {
  setState({ overlay })
}

let fileRequestCounter = 0
export function requestOpenFile(workspaceId: string, path: string, line?: number): void {
  setState({ fileRequest: { workspaceId, path, line, nonce: ++fileRequestCounter }, overlay: null, settingsPage: null })
  if (state.selectedWorkspaceId !== workspaceId) selectWorkspace(workspaceId)
}

/** Keep archive controllers alive while their dialogs are dismissed. */
export function backgroundArchive(workspaceId: string): void {
  setState({ backgroundArchives: [...new Set([...state.backgroundArchives, workspaceId])], archiveRuns: { ...state.archiveRuns, [workspaceId]: { stopped: false, step: null } },
    archiveTarget: null })
}

/** The archive stopped on a step that needs you (Retry, Archive anyway or Keep workspace); its controller stays. */
export function stopBackgroundArchive(workspaceId: string): void {
  const run = state.archiveRuns[workspaceId]
  if (run) setState({ archiveRuns: { ...state.archiveRuns, [workspaceId]: { ...run, stopped: true } } })
}

export function finishBackgroundArchive(workspaceId: string): void {
  const { [workspaceId]: _, ...archiveRuns } = state.archiveRuns
  setState({ backgroundArchives: state.backgroundArchives.filter((id) => id !== workspaceId), archiveRuns,
    ...(state.archiveTarget === workspaceId ? { archiveTarget: null } : {}) })
}

export function openArchiveDialog(workspaceId: string | null, options: { deleteBranch?: boolean } = {}): void {
  setState({ archiveTarget: workspaceId, archiveDeleteBranch: Boolean(options.deleteBranch) })
}

/** Remembers whether an archive kept or deleted the branch, for the merged header's button. */
export function rememberArchiveChoice(deleteBranch: boolean): void {
  const archiveChoice: ArchiveChoice = deleteBranch ? 'delete-branch' : 'archive'
  if (archiveChoice === state.archiveChoice) return
  savePref('archiveChoice', archiveChoice)
  setState({ archiveChoice })
}

export function openMcpStatus(sessionId: string | null): void {
  setState({ mcpStatusSession: sessionId })
}

export function openCompareDialog(dialog: State['compareDialog']): void {
  setState({ compareDialog: dialog, overlay: null })
}

export function openScheduleDialog(dialog: State['scheduleDialog']): void {
  setState({ scheduleDialog: dialog })
}

export function openHandToPm(workspaceId: string | null): void {
  setState({ handToPmDialog: workspaceId, overlay: null })
}

export function openHandOffTo(dialog: State['handOffToDialog']): void {
  setState({ handOffToDialog: dialog, overlay: null })
}

export function openReconcile(transferId: string | null): void {
  setState({ reconcileDialog: transferId })
}

export function openPairDialog(kind: State['pairDialog']): void {
  setState({ pairDialog: kind })
}

export function openMcpConsent(workspaceId: string | null): void {
  setState({ mcpConsent: workspaceId })
}

export function openCompareArchive(target: State['compareArchive']): void {
  setState({ compareArchive: target })
}

export function openHandOffDialog(dialog: State['handOffDialog']): void {
  setState({ handOffDialog: dialog, overlay: null })
}

export function openExportDialog(workspaceId: string): void {
  setState({ portDialog: { kind: 'export', workspaceId }, overlay: null })
}

export function openImportDialog(): void {
  setState({ portDialog: { kind: 'import' }, overlay: null })
}

export function closePortDialog(): void {
  setState({ portDialog: null })
}

export function closeChecksConsent(): void {
  setState({ checksConsent: null })
}

export function openAlertDiff(dialog: State['alertDiff']): void {
  setState({ alertDiff: dialog })
}

let composerFillCounter = 0
/** Puts text in a chat's composer and switches to that chat. */
export function fillComposer(workspaceId: string, sessionId: string, text: string, templateId?: string, attachments?: Attachment[]): void {
  selectSession(workspaceId, sessionId)
  setState({ composerFill: { sessionId, text, templateId, attachments, nonce: ++composerFillCounter } })
}

/** The text (and template, or terminal snippet) waiting for this chat's composer, once. */
export function takeComposerFill(sessionId: string): { text: string; templateId?: string; attachments?: Attachment[]; snippet?: TerminalSnippet; edited?: EditedFrom } | null {
  if (state.composerFill?.sessionId !== sessionId) return null
  const { text, templateId, snippet, edited, attachments } = state.composerFill
  setState({ composerFill: null })
  return { text, templateId, snippet, edited, attachments }
}

/**
 * Terminal selection → chat: the selected output goes into the composer of the workspace's active chat
 * (a new chat when none is open) as a labelled draft block. Nothing is sent. False when the selection
 * held nothing but whitespace, so ⌘L can fall back to focusing the composer.
 */
// G4 #10: the chat picked last from a terminal menu's chat list, per workspace (remembered across launches).
const SNIPPET_TARGET_KEY = 'foreman:snippetTarget'

function snippetTargets(): Record<string, string> {
  try {
    const saved = JSON.parse(localStorage.getItem(SNIPPET_TARGET_KEY) ?? '{}') as unknown
    return saved && typeof saved === 'object' ? (saved as Record<string, string>) : {}
  } catch {
    return {}
  }
}

/** Where a terminal selection goes in this workspace now: the chat picked last, else the active one. */
export function snippetTargetId(workspaceId: string): string | undefined {
  const open = state.snapshot ? openSessions(state.snapshot, workspaceId).map((s) => s.id) : []
  return chooseSnippetTarget(open, snippetTargets()[workspaceId], activeSessionId(state, workspaceId))
}

export function sendSelectionToChat(workspaceId: string, raw: string, source: SnippetSource, toSession?: string): boolean {
  const ws = state.snapshot?.workspaces.find((w) => w.id === workspaceId)
  if (!ws) return false
  const snippet = makeSnippet(raw, source, ws.name, Date.now())
  if (!snippet) return false
  const deliver = (sessionId: string) => {
    selectSession(workspaceId, sessionId)
    setState({ composerFill: { sessionId, text: '', snippet, nonce: ++composerFillCounter } })
  }
  // A chat picked from the menu's list is remembered as this workspace's target for next time (⌘L too).
  if (toSession) {
    try {
      localStorage.setItem(SNIPPET_TARGET_KEY, JSON.stringify({ ...snippetTargets(), [workspaceId]: toSession }))
    } catch {
      // Not remembered; it still goes there this time.
    }
  }
  const sessionId = toSession ?? snippetTargetId(workspaceId)
  if (sessionId) deliver(sessionId)
  else void newChat(workspaceId).then((session) => session && deliver(session.id))
  return true
}

/** Copy a chat as Markdown. Tool output can hold secrets, and so can anything an agent printed, so the toast says so. */
export async function copyTranscript(sessionId: string, toolOutput: boolean): Promise<void> {
  await attempt(async () => {
    await navigator.clipboard.writeText(chatToMarkdown(await api.getChat(sessionId), { toolOutput }))
    showToast(tNow()('app.transcriptCopied'))
  })
}

/**
 * A new tab for a template: on the template's start model when it has one (nothing else
 * about the chat changes), with the template's text in the composer. Nothing is sent.
 */
export async function newChatWithTemplate(workspaceId: string, template: PromptTemplate): Promise<void> {
  const { loadout } = chooseStartLoadout(undefined, template)
  const session = await newChat(workspaceId, loadout ? { agent: loadout.agent, model: loadout.model, effort: loadout.effort, fastMode: loadout.fast } : undefined)
  if (session) fillComposer(workspaceId, session.id, template.body, template.id)
}

export function openFixChecks(workspaceId: string | null): void {
  setState({ fixChecksFor: workspaceId, overlay: null })
}

/** Ask the workspace view to show its Git panel (Checks tab). */
export function showChecksPanel(workspaceId: string): void {
  // A narrow workspace's side panel is a sheet: it opens on Checks.
  setState({ checksPanelRequest: { workspaceId, nonce: Date.now() }, rightPanelOpen: true, ...(state.panelSheet ? { panelSheetOpen: true } : {}) })
}

/**
 * Home's "Send to chat" for new review comments: the unresolved threads holding a comment that is new since the user
 * last looked go to the active chat. When they are only review summaries there are no threads, so the panel opens instead.
 */
export async function sendUnseenReviews(workspaceId: string): Promise<void> {
  selectWorkspace(workspaceId)
  const ws = state.snapshot?.workspaces.find((w) => w.id === workspaceId)
  const unseen = new Set(ws?.prWatch?.reviews?.unseen.comments ?? [])
  const threads = await attempt(() => api.reviewThreads(workspaceId))
  const ids = (threads ?? []).filter((t) => !t.isResolved && t.comments.some((c) => unseen.has(c.id))).map((t) => t.id)
  if (!ids.length) {
    showChecksPanel(workspaceId)
    return
  }
  const sessionId = await attempt(() => api.sendReviewThreads(workspaceId, ids, activeSessionId(state, workspaceId)))
  if (!sessionId) return
  selectSession(workspaceId, sessionId)
  showToast(tNow()('app.reviewsSent'))
}

export function openResolveBase(workspaceId: string | null): void {
  setState({ resolveBaseFor: workspaceId, overlay: null })
}

export function openFixCi(workspaceId: string | null): void {
  setState({ fixCiFor: workspaceId, overlay: null })
}

/** Run the workspace's checks; commands not approved before ask first (the dialog calls this again with approve). */
export async function runChecks(workspaceId: string, approve = false): Promise<void> {
  const outcome = await attempt(() => api.runChecks(workspaceId, approve))
  if (outcome && !outcome.started) setState({ checksConsent: { workspaceId, items: outcome.consent }, overlay: null })
  else setState({ checksConsent: null })
}

export function openSettingsPage(page: SettingsPage | null): void {
  if (page && !state.settingsPage) guardLeave(() => openSettingsPageNow(page))
  else openSettingsPageNow(page)
}

function openSettingsPageNow(page: SettingsPage | null): void {
  setState(page ? { settingsPage: page, automations: null, assistantOpen: false, memoryView: null, employeesView: null, factoryView: null } : { settingsPage: null, assistantReturn: false })
}

/** The Automations page; `selected` is "t:<template id>" or "s:<schedule id>". `scrollTo` (G4 O9): Edit commands… lands on Commands. */
export function openAutomations(selected: string | null = null, scrollTo?: 'commands'): void {
  guardLeave(() =>
    setState({ automations: scrollTo ? { selected: null, scrollTo } : { selected }, settingsPage: null, overlay: null, assistantOpen: false, memoryView: null, employeesView: null, factoryView: null })
  )
}

export function closeAutomations(): void {
  guardLeave(() => setState({ automations: null }))
}

/** An organization's Memory view (docs/ai-employees.md §10): its memory repository's files, history and search. */
export function openMemory(organizationId: string): void {
  guardLeave(() => setState({ memoryView: organizationId, employeesView: null, factoryView: null, settingsPage: null, automations: null, assistantOpen: false, overlay: null }))
}

export function closeMemory(): void {
  guardLeave(() => setState({ memoryView: null }))
}

/** The factory page: the app and work order picked in the sidebar's list, if any (the page shows all apps either way). */
export interface FactoryRoute {
  appId: string | null
  orderId?: string
  // The setup page, asked for by name.
  setup?: boolean
}

/** Opens the factory page (docs/research/software-factory-impl-2.md §5.2). */
export function openFactory(route: FactoryRoute = { appId: null }): void {
  guardLeave(() => setState({ factoryView: route, memoryView: null, employeesView: null, settingsPage: null, automations: null, assistantOpen: false, overlay: null }))
}

export function closeFactory(): void {
  setState({ factoryView: null })
}

let factoryAsked = false
let factoryAskedAgain = false

/** Asks main for the factory's overview again (nothing while Flows is off); asks coalesce while one is out. */
export async function refreshFactory(): Promise<void> {
  if (!state.snapshot?.settings.flows) {
    if (state.factory) setState({ factory: null })
    return
  }
  if (factoryAsked) {
    factoryAskedAgain = true
    return
  }
  factoryAsked = true
  try {
    const overview = await api.factoryOverview()
    if (state.snapshot?.settings.flows) setState({ factory: overview.enabled ? overview : null })
  } catch {
    // The rail keeps what it had; the next change asks again.
  } finally {
    factoryAsked = false
    if (factoryAskedAgain) {
      factoryAskedAgain = false
      void refreshFactory()
    }
  }
}

/** A page of the employees views without how it was opened (editing, a mention), for Back. */
function employeesPlace(route: EmployeesRoute): EmployeesRoute {
  return route.page === 'employee' ? { orgId: route.orgId, page: 'employee', id: route.id } : route.page === 'channel' ? { orgId: route.orgId, page: 'channel' } : route
}
const samePlace = (a: EmployeesRoute, b: EmployeesRoute) => a.orgId === b.orgId && a.page === b.page && ('id' in a ? a.id : '') === ('id' in b ? b.id : '')

/**
 * An organization's Team page, New employee page or one employee's page (docs/ai-employees.md §10). From another page of
 * the same organization, that page becomes Back's (going to the page Back would, goes back); from outside, Back starts
 * empty.
 */
export function openEmployees(route: EmployeesRoute): void {
  guardLeave(() => openEmployeesNow(route))
}

function openEmployeesNow(route: EmployeesRoute): void {
  const was = state.employeesView
  const last = state.employeesBack.at(-1)
  const employeesBack =
    !was || was.orgId !== route.orgId
      ? []
      : samePlace(was, route)
        ? state.employeesBack
        : last && samePlace(last, route)
          ? state.employeesBack.slice(0, -1)
          : [...state.employeesBack, employeesPlace(was)].slice(-20)
  setState({ employeesView: route, employeesBack, memoryView: null, factoryView: null, settingsPage: null, automations: null, assistantOpen: false, overlay: null })
}

/** The header's Back: the employees page opened before this one. */
export function backEmployees(): void {
  const to = state.employeesBack.at(-1)
  if (to) guardLeave(() => setState({ employeesView: to, employeesBack: state.employeesBack.slice(0, -1) }))
}

export function closeEmployees(): void {
  guardLeave(() => setState({ employeesView: null, employeesBack: [] }))
}

// ---- the assistant ----

// Thread lists pushed by main so far: a slower assistantState reply must not undo a newer one.
let assistantThreadsSeen = 0

/** Whether it can run and its threads; `refresh` checks the agents again. */
export async function loadAssistant(refresh = false): Promise<void> {
  const seen = assistantThreadsSeen
  const assistant = await attempt(() => api.assistantState(refresh))
  if (!assistant) return
  const threads = seen !== assistantThreadsSeen && state.assistant ? state.assistant.threads : assistant.threads
  setState({ assistant: { gate: assistant.gate, threads } })
}

export function openAssistant(): void {
  setState({ assistantOpen: true, assistantUnread: false, assistantReturn: false, settingsPage: null, automations: null, overlay: null, memoryView: null, employeesView: null, factoryView: null })
  void loadAssistant()
  if (state.assistantThreadId) void loadAssistantThread(state.assistantThreadId)
}

/** The element a tour step points at: the first one marked `data-tour="<target>"` that's on screen. */
export function findTourTarget(target: string): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(`[data-tour="${target}"]`)) {
    const rect = el.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) return el
  }
  return null
}

/** Help → Welcome tour, the rail's ? button, ⌘K, Settings → General, and a first launch. */
export function startTour(): void {
  const steps = tourSteps((target) => findTourTarget(target) !== null).map((s) => s.id)
  setState({ tour: { steps, index: 0 }, overlay: null })
}

export function goToTourStep(index: number): void {
  if (!state.tour) return
  setState({ tour: { ...state.tour, index: Math.min(Math.max(index, 0), state.tour.steps.length - 1) } })
}

/** Finished or skipped: it doesn't open by itself again. */
export function endTour(): void {
  setState({ tour: null })
  if (!state.snapshot || state.snapshot.settings.tourSeen) return
  // A browser approved to operate may not change settings: the tour closes quietly there, and doesn't open by itself
  // in a browser anyway (tourStartsOnLaunch). Any other failure says so.
  void api.updateSettings({ tourSeen: true }).catch((err: unknown) => {
    if ((err as { code?: unknown } | null)?.code !== 'refused') showError(err)
  })
}

export function closeAssistant(): void {
  setState({ assistantOpen: false })
}

export function toggleAssistant(): void {
  if (state.assistantOpen) closeAssistant()
  else openAssistant()
}

async function loadAssistantThread(threadId: string): Promise<void> {
  const items = await attempt(() => api.assistantItems(threadId))
  if (items) setState({ assistantItems: { ...state.assistantItems, [threadId]: items } })
}

/** Show a thread (null: start a new conversation). */
export function selectAssistantThread(threadId: string | null): void {
  setState({ assistantThreadId: threadId })
  if (threadId) void loadAssistantThread(threadId)
}

/** Send from the assistant's composer. True when it went. */
export async function sendToAssistant(text: string, useAlternative = false): Promise<boolean> {
  const sent = await attempt(() => api.assistantSend(state.assistantThreadId, text, useAlternative))
  if (!sent) return false
  if (sent.threadId !== state.assistantThreadId) setState({ assistantThreadId: sent.threadId })
  return true
}

// ---- Ask Foreman (accessibility plan, phase F3) ----

/** Open the one-line Ask overlay over whatever is showing. */
export function openAsk(): void {
  setState({ overlay: 'ask' })
}

export function closeAsk(): void {
  if (state.overlay === 'ask') setState({ overlay: null })
}

/** What the model is told about where the user is asking from. */
export interface AskContext {
  workspaceId?: string
  sessionId?: string
}

/** Send a free-text question on the Ask thread (created by the first one). True when it went. */
export async function sendToAsk(text: string, context: AskContext): Promise<boolean> {
  const sent = await attempt(() => api.assistantSend(state.askThreadId, text, false, context))
  if (!sent) return false
  if (sent.threadId !== state.askThreadId) setState({ askThreadId: sent.threadId })
  return true
}

export async function deleteAssistantThread(threadId: string): Promise<void> {
  await attempt(() => api.assistantDeleteThread(threadId))
  const assistantItems = { ...state.assistantItems }
  delete assistantItems[threadId]
  // Deleting the Ask overlay's thread from the assistant view means its next question starts a new one.
  setState({ assistantItems, ...(state.assistantThreadId === threadId ? { assistantThreadId: null } : {}), ...(state.askThreadId === threadId ? { askThreadId: null } : {}) })
}

/** The assistant's "Show in Settings": opens the page at the row, with a way back. */
export function showSettingFromAssistant(id: string): void {
  const entry = settingEntry(id)
  if (!entry || entry.page.section === 'repo') return
  openSettingsPage({ ...entry.page, scrollTo: id } as SettingsPage)
  setState({ assistantReturn: true })
}

export function selectAutomation(selected: string | null): void {
  if (state.automations) guardLeave(() => setState({ automations: { selected } }))
}

/** A flow not saved yet, as the flow studio opens it: its document, and notes on how it was made (a lineage draft's leftovers). */
export interface FlowDraftOpen {
  toml: string
  notes?: string[]
  // Ask the assistant to describe the flow first (New flow).
  describe?: boolean
  // Open with the flow's name selected to type over (a copy, which shouldn't keep its original's name).
  rename?: boolean
  // When it was opened, so opening another draft starts the studio afresh.
  opened?: number
}

/** Open the flow studio on a draft that isn't saved yet: a new flow, a copy of a read-only one, or one drafted from a workspace. */
export function openFlowDraft(draft: FlowDraftOpen): void {
  setState({ automations: { selected: 'f:new', flowDraft: { ...draft, opened: Date.now() } }, settingsPage: null, overlay: null, assistantOpen: false, memoryView: null, employeesView: null, factoryView: null })
}

/** Open a saved personal flow in the flow studio with its name selected to type over (Rename on its card). */
export function openFlowRename(flowId: string): void {
  setState({ automations: { selected: `f:${flowId}`, renameFlow: true }, settingsPage: null, overlay: null, assistantOpen: false, memoryView: null, employeesView: null, factoryView: null })
}

/** Where the Run a flow page starts: the repository and base branch it was opened for (New workspace's, or none). */
export interface FlowRunOpen {
  repoId?: string
  baseBranch?: string
}

/** Open the Run a flow page on a flow (or on none: the page offers the repository's flows). */
export function openFlowRun(flowId: string | null, at: FlowRunOpen = {}): void {
  setState({ automations: { selected: `r:${flowId ?? ''}`, flowRun: at }, settingsPage: null, overlay: null, assistantOpen: false, memoryView: null, employeesView: null, factoryView: null })
}

export function openReportProblem(open: boolean, about?: string): void {
  setState(open ? { reportProblemOpen: true, reportProblemAbout: about ?? null, overlay: null } : { reportProblemOpen: false, reportProblemAbout: null })
}

export function openPhoneSetup(open: boolean): void {
  setState({ phoneSetupOpen: open })
}

export function openRepoDialog(repoId: string | null): void {
  openSettingsPage(repoId ? { section: 'repo', repoId } : null)
}

export function openAddRepoDialog(dialog: State['addRepoDialog']): void {
  setState({ addRepoDialog: dialog })
}

// Clone id → listener for that clone's `git clone` output.
const cloneListeners = new Map<string, (line: string) => void>()

export function onCloneProgress(cloneId: string, listener: (line: string) => void): () => void {
  cloneListeners.set(cloneId, listener)
  return () => cloneListeners.delete(cloneId)
}

/** Ids of the repositories registered now: taken before an add, so repoAdded can tell a new repository from one opened again. */
function knownRepoIds(): Set<string> {
  return new Set((state.snapshot?.repos ?? []).map((r) => r.id))
}

/** A new repository (not in `known`) added while an organization is shown joins it; one already registered keeps its space. */
async function joinShownSpace(repoId: string, known: Set<string>): Promise<void> {
  const snapshot = state.snapshot
  const organization = currentSpace(snapshot?.organizations, state.space)
  const repo = snapshot?.repos.find((r) => r.id === repoId)
  if (organization && !known.has(repoId) && (repo?.spaceId ?? null) !== organization) await attempt(() => api.moveRepoToSpace(repoId, organization))
}

/**
 * A repository that was just added: offer its first workspace. A new one added while an organization is shown joins it
 * (the Add menus say "Add a repository to <space>"); one that was already registered keeps its space.
 */
function repoAdded(repoId: string, known: Set<string>): void {
  void joinShownSpace(repoId, known)
  setState({ addRepoDialog: null, makeRepoDir: null })
  openSettingsPage(null)
  openNewWorkspace(repoId)
}

/** Offer to make a folder that isn't a Git repository into one (git init and a first commit). */
export function openMakeRepo(dir: string | null): void {
  setState({ makeRepoDir: dir })
}

/** Make `dir` a Git repository and add it. 'needs-identity' means Git has no name and email: ask, then call again with them. Throws on failure. */
export async function makeRepository(dir: string, identity?: GitIdentity): Promise<'added' | 'needs-identity'> {
  const known = knownRepoIds()
  const result = await api.makeRepo(dir, identity)
  if (!result.ok) return result.reason
  repoAdded(result.repo.id, known)
  return 'added'
}

/** Add a folder outside git as it is (Repo.plain): no branches, diff or checkpoints. Throws on failure. */
export async function addPlainFolder(dir: string): Promise<void> {
  const known = knownRepoIds()
  const repo = await api.addRepo(dir, { plain: true })
  openMakeRepo(null)
  repoAdded(repo.id, known)
}

/** addRepo, except that a folder outside Git opens the offer to make it a repository instead of an error. */
async function addRepoOrOffer(dir: string): Promise<{ id: string } | undefined> {
  try {
    return await api.addRepo(dir)
  } catch (err) {
    if (isNotGitRepoError(err)) openMakeRepo(dir)
    else showError(err)
    return undefined
  }
}

/** Add a folder that was opened before (from Recents). */
export async function openRecentRepo(path: string): Promise<void> {
  const known = knownRepoIds()
  const repo = await addRepoOrOffer(path)
  if (repo) repoAdded(repo.id, known)
}

/**
 * Clone and add; throws on failure so the dialog can show the error. With an organization (one that keeps its
 * repositories in a folder of their own), the new repository joins it; Quick start likewise.
 */
export async function cloneRepository(url: string, parentDir: string, cloneId: string, account?: string, organizationId?: string): Promise<void> {
  const known = knownRepoIds()
  const repo = await api.cloneRepo(url, parentDir, cloneId, account, organizationId)
  repoAdded(repo.id, known)
}

export async function quickStartRepository(parentDir: string, name: string, organizationId?: string, identity?: GitIdentity): Promise<'added' | 'needs-identity'> {
  const known = knownRepoIds()
  const result = await api.quickStartRepoAs(parentDir, name, organizationId, identity)
  if (!result.ok) return result.reason
  repoAdded(result.repo.id, known)
  return 'added'
}

/** A New workspace draft: the first message and what goes with it, the prompt writer's questions with the answers given, and the branch. */
export interface NewWorkspaceDraft {
  prompt: string
  templateId?: string
  startWith: 'message' | 'template' | 'flow' | 'link'
  linkText: string
  files: { path: string; name: string; kind: Attachment['kind']; preview?: string }[]
  asked: { request: string; writer: Pick<Loadout, 'agent' | 'model' | 'instance'>; questions: PromptQuestion[]; kind?: PromptKind; notes?: string } | null
  picks: Record<number, string[]>
  ownWords: Record<number, string>
  branchKind: 'new' | 'existing'
  newName: string
  existing: string
  // When it was kept (ISO), for "Draft kept 4m ago".
  at: string
}

/** Keeps New workspace's draft for a repository, or drops it (null). `from`: the repository it was restored on, when the person moved it to another. */
export function keepNewWorkspaceDraft(repoId: string, draft: NewWorkspaceDraft | null, from?: string): void {
  const next = { ...state.newWorkspaceDrafts }
  if (from) delete next[from]
  if (draft) next[repoId] = draft
  else delete next[repoId]
  setState({ newWorkspaceDrafts: next })
}

export function openNewWorkspace(asked: string | null, prompt?: string, templateId?: string): void {
  // An organization's memory repository never has workspaces (docs/ai-employees.md §4): asked for one, New workspace
  // opens on the repository the sidebar's button would, or not at all.
  const snapshot = state.snapshot
  const repoId =
    asked && snapshot && !holdsWorkspaces(asked, snapshot.organizations)
      ? newWorkspaceTarget(snapshot, { space: state.space, picked: state.sidebarView.repo, selectedWorkspaceId: state.selectedWorkspaceId }) ?? null
      : asked
  setState({ newWorkspaceRepo: repoId, newWorkspacePrompt: repoId ? prompt ?? null : null, newWorkspaceTemplate: repoId && prompt ? templateId ?? null : null })
}

/** Settings on the page used last (Quick the first time), or closed. */
export function openSettings(open: boolean): void {
  openSettingsPage(open ? lastSettingsPage({ repoIds: state.snapshot?.repos.map((r) => r.id) ?? [], agentPrefs: state.snapshot?.settings.agentPrefs }) : null)
}

export function markWorkspaceUnread(workspaceId: string, unreadNow: boolean): void {
  const unread = { ...state.unread }
  if (unreadNow) unread[workspaceId] = true
  else delete unread[workspaceId]
  setState({ unread })
}

export function markAllRead(): void {
  setState({ unread: {}, unreadSessions: {} })
}

/** M3: read a chat whose saved messages couldn't be read again. What arrived live meanwhile is merged in, as on a first load. */
export async function retryChat(sessionId: string): Promise<void> {
  const kept = state.chats[sessionId] ?? []
  const { [sessionId]: _kept, ...chats } = state.chats
  setState({ chats })
  await loadChat(sessionId)
  if (state.chatErrors[sessionId] || !kept.length) return
  setState({ chats: { ...state.chats, [sessionId]: kept.reduce((items, item) => upsert(items, item), state.chats[sessionId] ?? []) } })
}

export async function loadChat(sessionId: string): Promise<void> {
  if (state.chats[sessionId]) return
  // Start collecting live events now so none are lost while the file loads.
  setState({ chats: { ...state.chats, [sessionId]: [] } })
  // With the previews still streaming, so the appends that follow continue them.
  let saved: ChatItem[]
  try {
    saved = await api.getChat(sessionId, true)
  } catch (err) {
    // Not an empty chat: the chat says it couldn't be read, with Retry (the live events kept meanwhile stay).
    setState({ chatErrors: { ...state.chatErrors, [sessionId]: err instanceof Error ? err.message : String(err) } })
    return
  }
  if (state.chatErrors[sessionId]) {
    const { [sessionId]: _gone, ...chatErrors } = state.chatErrors
    setState({ chatErrors })
  }
  const buffered: ChatItem[] = getState().chats[sessionId] ?? []
  // A preview that came while loading is older than the one read with the chat.
  const isPreview = (i: ChatItem) => (i.kind === 'assistant' || i.kind === 'thinking') && i.streaming === true
  const merged = buffered.reduce((items, item) => (isPreview(item) && saved.some((s) => s.id === item.id && isPreview(s)) ? items : upsert(items, item)), saved)
  setState({ chats: { ...state.chats, [sessionId]: merged } })
}

export async function loadSetupLog(workspaceId: string): Promise<void> {
  const log = await api.getSetupLog(workspaceId)
  setState({ setupLogs: { ...state.setupLogs, [workspaceId]: log } })
}

/** Create a workspace and switch to it. Returns false if it failed (an error toast is shown). */
export async function createWorkspace(repoId: string, options?: CreateWorkspaceOptions): Promise<boolean> {
  const ws = await attempt(() => api.createWorkspace(repoId, options))
  if (!ws) return false
  setState({ setupLogs: { ...state.setupLogs, [ws.id]: '' } })
  selectWorkspace(ws.id)
  return true
}

/** Add a worktree that already exists on disk and switch to it. */
export async function adoptWorktree(repoId: string, path: string, options: AdoptWorktreeOptions): Promise<boolean> {
  const ws = await attempt(() => api.adoptWorktree(repoId, path, options))
  if (!ws) return false
  setState({ setupLogs: { ...state.setupLogs, [ws.id]: '' } })
  selectWorkspace(ws.id)
  return true
}

export async function addRepository(): Promise<void> {
  const known = knownRepoIds()
  const dir = await attempt(() => api.pickDirectory())
  if (!dir) return
  const repo = await addRepoOrOffer(dir)
  if (repo) repoAdded(repo.id, known)
}

/** O21: add the folders confirmed after a drop and select the first in the rail; one alone also offers its first workspace. Returns how many were added. */
export async function addDroppedRepositories(paths: string[]): Promise<number> {
  const known = knownRepoIds()
  const added: string[] = []
  for (const dir of paths) {
    const repo = await attempt(() => api.addRepo(dir))
    if (repo) added.push(repo.id)
  }
  if (!added.length) return 0
  // Join the organization shown first: showing the first one follows its space, which would otherwise still be Personal.
  await Promise.all(added.map((id) => joinShownSpace(id, known)))
  showRepoHome(added[0])
  // Already joined above, so it counts as known here.
  if (added.length === 1) repoAdded(added[0], new Set([...known, added[0]]))
  return added.length
}

// ---- helpers ----

/** "just now", "12m ago", "3h ago", "2d ago", in the UI language (shared/i18n/time.ts). */
export function timeAgo(iso: string | undefined): string {
  return formatAgo(iso, localeNow())
}

/** How long since `iso` without "ago": "12h", "4m", or "a moment", in the UI language. */
export function timeWaited(iso: string | undefined): string {
  return formatWaited(iso, localeNow())
}

/** The UI language now, for Intl formatting outside React (components use useT().locale). */
export function uiLocale(): Locale {
  return localeNow()
}

/** Keyboard modifier label for shortcut hints. */
export function modKey(platform: string | undefined): string {
  return platform === 'darwin' ? '⌘' : 'Ctrl+'
}

// Cross-component commands for keyboard shortcuts.
export type UiCommand =
  | 'focus-composer'
  | 'clear-composer'
  | 'run'
  | 'toggle-picker'
  | 'toggle-templates'
  | 'cycle-effort'
  | 'toggle-fast'
  | 'toggle-plan'
  | 'attach'
  | 'cancel'
  | 'show-setup-log'
  // Accessibility (phase A): the jump keys. The chat on screen moves focus to a heading, or to the panel that needs the user.
  | 'chat-latest-reply'
  | 'chat-previous-turn'
  | 'chat-needs-me'
  | 'chat-needs-none'
  // The right-click menu's Find in chat: the chat's find bar opens with `text` (the selected words) as its query.
  | 'find-in-chat'
export function sendUiCommand(command: UiCommand, workspaceId: string, text?: string): void {
  window.dispatchEvent(new CustomEvent('foreman:command', { detail: { command, workspaceId, text } }))
}
export function onUiCommand(handler: (command: UiCommand, workspaceId: string, text?: string) => void): () => void {
  const listener = (event: Event) => {
    const { command, workspaceId, text } = (event as CustomEvent<{ command: UiCommand; workspaceId: string; text?: string }>).detail
    handler(command, workspaceId, text)
  }
  window.addEventListener('foreman:command', listener)
  return () => window.removeEventListener('foreman:command', listener)
}

// Browser tabs are transient UI state; native pages are owned by the desktop window.
let browserRequest = 0
export function openBrowserTab(workspaceId: string, url: string): void {
  const old = state.browserTabs[workspaceId]
  selectWorkspace(workspaceId)
  setState({ browserTabs: { ...state.browserTabs, [workspaceId]: { ...old, url, active: true, split: old?.split ?? false, request: ++browserRequest } } })
}
export function selectBrowserTab(workspaceId: string, active: boolean): void {
  const tab = state.browserTabs[workspaceId]
  if (tab && tab.active !== active) setState({ browserTabs: { ...state.browserTabs, [workspaceId]: { ...tab, active } } })
}
export function splitBrowserTab(workspaceId: string, split: boolean): void {
  const tab = state.browserTabs[workspaceId]
  if (tab) setState({ browserTabs: { ...state.browserTabs, [workspaceId]: { ...tab, split } } })
}
export function closeBrowserTab(workspaceId: string): void {
  const browserTabs = { ...state.browserTabs }
  delete browserTabs[workspaceId]
  setState({ browserTabs })
  void attempt(() => bridge.browser.command(workspaceId, { type: 'close' }))
}

export function focusBrowserAddress(workspaceId: string): void {
  setState({ browserAddressRequest: { workspaceId, nonce: ++browserRequest } })
}
