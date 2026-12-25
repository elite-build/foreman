// Dev-only screenshot hook. Installed only when main loads the page with
// ?screens, which it does only under FOREMAN_SCREENSHOTS=1 (main/screenshots.ts). Main asks for one screen per page
// load; the hook gets there with the store's own actions, waits for the page to settle and answers, then main captures.
// The dev demo uses the same screens to open on one (`npm run dev demo <scenario>`, openScreen below), with nothing pinned.
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { chooseHomeLayout } from './components/HomeBoard'
import { defaultModel } from '../../shared/agents'
import { FLOW_STARTERS } from '../../shared/flowStarters'
import type { WindowLayout } from '../../shared/types'
import {
  api,
  getState,
  openAddRepoDialog,
  openAssistant,
  openAutomations,
  openCreateOrganization,
  openEmployees,
  openFactory,
  openFlowDraft,
  openHandOffDialog,
  openMemory,
  openNewWorkspace,
  openOverlay,
  openPhoneSetup,
  openSettingsPage,
  requestOpenFile,
  selectSession,
  selectWorkspace,
  setHomeLanesBy,
  setHomeScope,
  setSidebarMode,
  setSpace,
  setWorkspaceFocus,
  showBottomPanel,
  showChecksPanel,
  showEditorSidebar,
  showRepoHome,
  toggleLeftPanel,
  toggleRightPanel
} from './store'
import { rowDomId } from './components/settings/controls'
import { readWalk, type WalkReading } from './walk'

interface Fixture {
  repoId: string
  workspaceId: string
  chatId: string
  queueChatId: string
  pausedWorkspaceId: string
  pausedChatId: string
  flowWorkspaceId: string
  flowChatId: string
  // Acme, its employees and a run's workspace (main/screensOrganization.ts).
  organization: { orgId: string; employeeId: string; askingEmployeeId: string; draftEmployeeId: string; employeeWorkspaceId: string; employeeChatId: string }
  // A scenario with the `channels` part: the project standing at each stage after the play (main/demoEmployees.ts).
  channels?: Record<string, { id: string; orgId: string }>
  now: number
}

declare global {
  interface Window {
    __foremanScreens?: {
      show: (screen: string, fixture: Fixture) => Promise<{ skipped?: string; pages?: number }>
      // A screen taller than the window (the component galleries) is taken a page at a time.
      page?: (index: number) => Promise<void>
      // The keyboard walk (main/keyboardWalk.ts): what has focus and what the live region says, after main pressed a key.
      probe: (watch?: string[]) => WalkReading
    }
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
// A covered window may not paint; a frame waits 100 ms at most.
const frame = () => new Promise<void>((resolve) => (requestAnimationFrame(() => resolve()), setTimeout(resolve, 100)))

async function waitFor<T>(find: () => T | null | undefined | false, timeoutMs = 8000): Promise<T | null> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const found = find()
    if (found) return found
    if (Date.now() > end) return null
    await sleep(50)
  }
}

const element = (selector: string) => () => document.querySelector<HTMLElement>(selector)

/** Fonts loaded, then no DOM change for `quietMs` (at most `maxMs`), then two frames painted. */
async function settle(quietMs = 400, maxMs = 5000): Promise<void> {
  await document.fonts.ready
  await new Promise<void>((resolve) => {
    let timer = setTimeout(done, quietMs)
    const cap = setTimeout(done, maxMs)
    const observer = new MutationObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(done, quietMs)
    })
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
    function done() {
      observer.disconnect()
      clearTimeout(timer)
      clearTimeout(cap)
      resolve()
    }
  })
  await frame()
  await frame()
}

/** Both side panels open, the rail narrow and the terminal panel closed, unless a screen asks for it. */
function baseLayout(): void {
  const s = getState()
  if (!s.leftPanelOpen) toggleLeftPanel()
  if (s.sidebarMode !== 'work') setSidebarMode('work')
  // The list of things to make (New's ▾) is an overlay: it stays open across screens unless closed.
  if (s.overlay) openOverlay(null)
  if (!s.rightPanelOpen) toggleRightPanel()
  showBottomPanel(false)
  // The space shown is kept across restarts: each screen starts in Personal, and the organization's screens move to Acme.
  if (s.space !== null) setSpace(null, { home: false })
  // A terminal or Flow run left in a workspace's middle is kept across restarts, so each screen starts without one.
  for (const id of Object.keys(s.workspaceFocus)) setWorkspaceFocus(id, null)
  chooseHomeLayout('list')
  // Setting a space shows Home narrowed to it: each screen starts on Everything.
  setHomeScope({ kind: 'all' })
  setHomeLanesBy('repo')
}

/** The window layout a screen is taken in: Three panes, unless the screen asks for Tiles. It's a setting, so it outlives the page. */
async function windowLayout(layout: WindowLayout): Promise<void> {
  if (getState().snapshot?.settings.windowLayout === layout) return
  await api.updateSettings({ windowLayout: layout })
  await waitFor(() => getState().snapshot?.settings.windowLayout === layout)
}

function openWorkspace(f: Fixture, sessionId = f.chatId): void {
  selectWorkspace(f.workspaceId)
  selectSession(f.workspaceId, sessionId)
}

/** The chat paused at a usage limit (main/screenshots.ts seedPausedChat). */
function openPaused(f: Fixture): void {
  selectWorkspace(f.pausedWorkspaceId)
  selectSession(f.pausedWorkspaceId, f.pausedChatId)
}

// The screens taken with Settings → Advanced → Experimental → Flows on; every other screen turns it off, so they look as they did.
const FLOW_SCREENS: readonly string[] = ['automations-flows', 'automations-flow-runs', 'automations-flow-run', 'automations-flow-run-models', 'automations-flow-studio', 'automations-flow-studio-step', 'automations-flow-new', 'automations-flow-rename', 'new-workspace-flow', 'workspace-flow', 'workspace-flow-full', 'workspace-lineage', 'factory-floor', 'factory-new-app', 'factory-shape', 'factory-app-approve', 'factory-runner', 'factory-setup', 'factory-usage-limit', 'factory-order-approve', 'factory-order-paused', 'factory-pull-request', 'factory-line', 'factory-records', 'factory-setup-page', 'factory-setup-check', 'factory-approve-confirm', 'factory-publish-confirm', 'factory-card-menu', 'factory-halt', 'factory-new-adopt', 'factory-profile', 'factory-baseline']

/** Flows on or off. A setting, so it outlives the page, like the window layout. */
async function flowsSetting(on: boolean): Promise<void> {
  if (Boolean(getState().snapshot?.settings.flows) === on) return
  await api.updateSettings({ flows: on })
  await waitFor(() => Boolean(getState().snapshot?.settings.flows) === on)
}

// The screens taken with Settings → Connections → Browser on and one allowed browser (not connected: the fixture has no extension);
// every other screen turns it off, so they look as they did.
const BROWSER_SCREENS: readonly string[] = ['settings-browser', 'workspace-browser-menu']
const FIXTURE_BROWSER = { id: 'fixture-chrome', name: 'Chrome · Work', kind: 'chrome' as const }

/** Settings → Connections → Browser on or off. Saving the browsers sends the window the new list (core.ts updateSettings). */
async function browserSetting(on: boolean): Promise<void> {
  if (Boolean(getState().snapshot?.settings.browserControl) === on) return
  await api.updateSettings(on ? { browserControl: true, browsers: [FIXTURE_BROWSER], browserDefault: FIXTURE_BROWSER.id } : { browserControl: false })
  await waitFor(() => Boolean(getState().snapshot?.settings.browserControl) === on)
  if (on) await waitFor(() => getState().browserLinks.length > 0)
}

/** The flow run's workspace with one of its side panel's tabs open; done when that tab's diagram has drawn. */
async function flowTab(f: Fixture, tab: 'flow' | 'lineage'): Promise<string | null> {
  selectWorkspace(f.flowWorkspaceId)
  selectSession(f.flowWorkspaceId, f.flowChatId)
  const button = await waitFor(element(`.side-panel [role="tab"][data-tab-value="${tab}"]`))
  if (!button) return null
  button.click()
  // The graph is drawn once the tab has read the run (the Flow tab) or the history (Lineage).
  return '.side-panel .flow-run .ui-graph .ui-graph__node'
}

/**
 * The software factory's screens (docs/research/software-factory-impl-2.md §5.2), with Flows on and the demo's factory data
 * (main/demoFactory.ts, the `factory` part): the page open on an app, a tab picked and a section brought into view.
 * Null in a run that seeded no factory.
 */
async function factoryAt(app: string, tab: string, shows: string, order?: number): Promise<string | null> {
  const found = await waitFor(() => getState().factory?.apps.find((a) => a.app.name === app))
  if (!found) return null
  const route = order === undefined ? { appId: found.app.id } : { appId: found.app.id, orderId: found.orders.find((o) => o.seq === order)?.id }
  openFactory(route)
  if (order === undefined) {
    const button = await waitFor(() => Array.from(document.querySelectorAll<HTMLElement>('.factory-view [role="tab"]')).find((t) => t.textContent === tab))
    if (!button) return null
    button.click()
  }
  if (!(await waitFor(element(shows)))) return null
  document.querySelector<HTMLElement>(shows)?.scrollIntoView({ block: 'start' })
  return shows
}

/** Presses what `button` names once it can be pressed, and waits for what opens. */
async function factoryAsk(button: string, opens: string): Promise<string | null> {
  const found = await waitFor(() => document.querySelector<HTMLButtonElement>(`${button}:not(:disabled)`))
  if (!found) return null
  // The scroll that brought the page here is reported a frame later, and a menu closes on a scroll.
  await new Promise((done) => setTimeout(done, 100))
  found.click()
  return (await waitFor(element(opens))) ? opens : null
}

/** The dialog that starts an app, opened from the floor. */
async function factoryStart(app: string): Promise<string | null> {
  if (!(await factoryAt(app, 'Floor', '.factory-board'))) return null
  const button = await waitFor(() => Array.from(document.querySelectorAll<HTMLButtonElement>('.factory-floor-head button')).find((b) => b.textContent === 'New app'))
  if (!button) return null
  button.click()
  return (await waitFor(element('.ui-dialog'))) ? '.ui-dialog' : null
}

/** The Start dialog with Existing repository chosen and a repository typed. */
async function factoryAdoptStart(app: string): Promise<string | null> {
  if (!(await factoryStart(app))) return null
  const choice = await waitFor(() => document.querySelector<HTMLInputElement>('.ui-dialog input[type="radio"][value="repo"]'))
  if (!choice) return null
  choice.click()
  const repo = await waitFor(() => document.querySelector<HTMLInputElement>('.ui-dialog input[placeholder="owner/name"]'))
  if (!repo) return null
  typeInto(repo, 'example/prompt-kit')
  return '.ui-dialog'
}

/** The setup page, with the box checked so its results show. */
async function factorySetupPage(app: string, shows: string): Promise<string | null> {
  const found = await waitFor(() => getState().factory?.apps.find((a) => a.app.name === app))
  if (!found) return null
  openFactory({ appId: found.app.id, setup: true })
  const check = await waitFor(() => Array.from(document.querySelectorAll<HTMLButtonElement>('.factory-setup button:not(:disabled)')).find((b) => b.textContent === 'Check now' || b.textContent === 'Check again'))
  if (!check) return null
  check.click()
  if (!(await waitFor(element('.factory-checks')))) return null
  document.querySelector<HTMLElement>(shows)?.scrollIntoView({ block: shows === '.factory-checks' ? 'center' : 'start' })
  return shows
}

/**
 * A project's channel at one stage of the demo's stories (`npm run screens -- --scenario channels`): questions to answer,
 * a plan to approve, a part's check, a part that didn't finish, a paused project, one held at a usage limit, the final
 * check. Done when `shows` is on the page; null in a run that played no channels.
 */
async function channelAt(f: Fixture, stage: string, shows: string): Promise<string | null> {
  const at = f.channels?.[stage]
  if (!at) return null
  setSpace(at.orgId)
  openEmployees({ orgId: at.orgId, page: 'project', id: at.id })
  return (await waitFor(element(`.channel-page ${shows}`))) ? '.channel-page' : null
}

/** Acme's Home with the lanes grouped by channel. */
function homeChannels(f: Fixture): string {
  setHomeScope({ kind: 'space', space: f.organization.orgId })
  setHomeLanesBy('channel')
  return '.home .home-lane, .home .home-lanes'
}

/** Acme's New employee page, once its jobs are drawn. */
async function newEmployee(f: Fixture): Promise<boolean> {
  setSpace(f.organization.orgId)
  openEmployees({ orgId: f.organization.orgId, page: 'new' })
  return Boolean(await waitFor(element('.new-employee .space-chips button')))
}

// Each screen: get there, and name what shows it has rendered.
const SCREENS: Record<string, (f: Fixture) => Promise<string | null> | string | null> = {
  home: () => (showRepoHome(null), '.home .home-lane, .home .home-lanes'),
  'home-board': () => {
    showRepoHome(null)
    chooseHomeLayout('board')
    return '.home .board'
  },
  // Home narrowed to Acme, to one repository, to Acme's lanes grouped by channel, and to one channel (#single-sign-on).
  'home-space': (f) => (setHomeScope({ kind: 'space', space: f.organization.orgId }), '.home .home-lane, .home .home-lanes'),
  'home-repo': (f) => (setHomeScope({ kind: 'repo', space: null, repoId: f.repoId }), '.home .home-single'),
  'home-channels': (f) => homeChannels(f),
  'home-channel': (f) => (setHomeScope({ kind: 'channel', space: f.organization.orgId, channel: 'proj-sso' }), '.home .home-single'),
  // The same lanes after the demo's stories played (the `channels` part): its channels hold asks.
  'home-channels-played': (f) => homeChannels(f),
  // The sidebar on Work: Needs you at the top, then repositories grouped, with what waits in other spaces under it.
  'sidebar-inbox': () => {
    showRepoHome(null)
    setSidebarMode('work')
    return '.sidebar-work .ws-row'
  },
  'workspace-chat': (f) => (openWorkspace(f), '.chat .user-msg'),
  // The composer's context trigger ("15K left"), pressed: what fills the chat's context window.
  'context-usage': async (f) => {
    openWorkspace(f)
    const ring = await waitFor(element('.composer-toolbar .context-trigger'))
    if (!ring) return null
    ring.click()
    return '.context-pop'
  },
  'composer-queue': (f) => (openWorkspace(f, f.queueChatId), '.composer .queued, .queued'),
  // docs/agents.md 7.2: the paused chat's card, and Continue opened from it on Codex (the button the card offers).
  'chat-paused': (f) => (openPaused(f), '.chat .resume-source'),
  'handoff-continue': async (f) => {
    openPaused(f)
    if (!(await waitFor(element('.chat .resume-source')))) return null
    openHandOffDialog({ sourceId: f.pausedChatId, kind: 'continue', model: { agent: 'codex', model: defaultModel('codex'), fast: false } })
    return '.dlg .dlg-stack'
  },
  // The composer's microphone pressed with the speech model not downloaded (the fixture never has it): the setup panel
  // beside it. The button at rest is on `workspace-chat`.
  'composer-dictate-setup': async (f) => {
    openWorkspace(f)
    // Not disabled, and asking for a panel: the model's state has arrived and it is missing.
    const mic = await waitFor(element('.composer-send .ui-popover .ui-icon-btn[aria-haspopup]:not(:disabled)'))
    if (!mic) return null
    mic.click()
    return '.dictate-pop'
  },
  // The terminal panel with no run script and nothing open: the Run tab's launcher.
  'run-launcher': (f) => (openWorkspace(f), showBottomPanel(true), '.bottom-panel .run-launch'),
  terminal: async (f) => {
    openWorkspace(f)
    showBottomPanel(true)
    // No terminal is open until one is asked for: + opens one in the default shell.
    const plus = await waitFor(element('.bottom-head .new-menu > .ui-btn'))
    if (!plus) return null
    plus.click()
    const screen = await waitFor(element('.terminal .xterm-screen'))
    // The shell's prompt.
    if (screen) await sleep(1500)
    return '.terminal .xterm-screen'
  },
  // The arrow beside +, open: the shells found (Windows), the default marked, then the saved commands.
  'terminal-new-menu': async (f) => {
    const shown = await SCREENS.terminal(f)
    if (!shown) return null
    const arrow = await waitFor(element('.bottom-head .new-menu .ui-split__menu > .ui-btn'))
    if (!arrow) return null
    arrow.click()
    const item = await waitFor(element('.ui-menu [role="menuitem"]'))
    // The shells are looked up as it opens.
    if (item) await sleep(800)
    return '.ui-menu'
  },
  // The terminal in the workspace's middle (⌘⇧J), the chat in the side panel's Chat tab (O3).
  'terminal-full': async (f) => {
    const shown = await SCREENS.terminal(f)
    if (!shown) return null
    setWorkspaceFocus(f.workspaceId, 'terminal')
    return '.focus-slot .terminal .xterm-screen'
  },
  'file-diff': async (f) => {
    openWorkspace(f)
    const row = await waitFor(() => [...document.querySelectorAll<HTMLElement>('.panel-changes .change-row')].find((r) => r.title === 'src/login.ts'))
    if (!row) return null
    row.click()
    return '.file-diff'
  },
  // The file viewer on a file the agent changed: colours, the branch's change bars, and the caret's change below.
  'file-view': async (f) => {
    openWorkspace(f)
    requestOpenFile(f.workspaceId, 'src/login.ts')
    const editor = await waitFor(element('.file-code .ui-code-editor__gutter-row[data-change]'))
    if (!editor) return null
    return '.file-viewer'
  },
  // Next change: the caret on the agent's change, its old and new lines below with Revert.
  'file-view-peek': async (f) => {
    const shown = await SCREENS['file-view'](f)
    if (!shown) return null
    const next = await waitFor(() => [...document.querySelectorAll<HTMLElement>('.file-diff-head .ui-icon-btn, .file-diff-head button')].find((b) => b.getAttribute('aria-label') === 'Next change'))
    if (!next) return null
    next.click()
    return (await waitFor(element('.file-peek'))) ? '.file-viewer' : null
  },
  // Lines selected in the viewer: the bar that sends them to a chat (Explain, Change this, Ask, Comment).
  'file-view-select': async (f) => {
    const shown = await SCREENS['file-view'](f)
    if (!shown) return null
    const area = await waitFor(element('.file-code textarea'))
    if (!(area instanceof HTMLTextAreaElement)) return null
    const start = area.value.indexOf('export async function')
    area.focus()
    area.setSelectionRange(start, area.value.indexOf('\n}', start) + 2)
    document.dispatchEvent(new Event('selectionchange'))
    area.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }))
    return (await waitFor(element('.file-strip .sel-bar'))) ? '.file-viewer' : null
  },
  'git-panel': (f) => {
    openWorkspace(f)
    showChecksPanel(f.workspaceId)
    return '.side-panel .checks'
  },
  tiles: async (f) => {
    await windowLayout('tiles')
    openWorkspace(f)
    return '.tiles-grid .tile .chat'
  },
  // The Editor layout with a file open from Changes: the diff in the middle, the chat beside it.
  editor: async (f) => {
    await windowLayout('editor')
    showEditorSidebar('changes')
    openWorkspace(f)
    const row = await waitFor(() => [...document.querySelectorAll<HTMLElement>('.workspace.editor-arrangement .panel-changes .change-row')].find((r) => r.title === 'src/login.ts'))
    if (!row) return null
    row.click()
    return '.workspace.editor-arrangement .file-diff'
  },
  'new-workspace': (f) => {
    showRepoHome(null)
    openNewWorkspace(f.repoId)
    return '.nw-modal'
  },
  'new-workspace-branch': async (f) => {
    showRepoHome(null)
    openNewWorkspace(f.repoId)
    const existing = await waitFor(() => document.querySelector<HTMLInputElement>('.nw-branch input[value="existing"]'))
    if (!existing) return null
    existing.click()
    return '.nw-branch-shelf'
  },
  // New workspace with Auto chosen in the Model select: the line under it says what Auto does (docs/router.md, section 20).
  'new-workspace-auto': async (f) => {
    showRepoHome(null)
    openNewWorkspace(f.repoId)
    const select = await waitFor(() => [...document.querySelectorAll<HTMLSelectElement>('.nw-modal select')].find((s) => [...s.options].some((o) => o.value === 'auto')))
    if (!select) return null
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, 'auto')
    select.dispatchEvent(new Event('change', { bubbles: true }))
    // The dialog's left column scrolls: bring the select and the line under its label into view.
    select.scrollIntoView({ block: 'nearest' })
    return '.nw-modal'
  },
  // Write a full prompt's questions (main answers writePrompt with three for the run): the message folded to a line,
  // the questions in their own scrolling box, Write prompt and Skip questions under it.
  'new-workspace-questions': async (f) => {
    showRepoHome(null)
    openNewWorkspace(f.repoId)
    const message = await waitFor(() => document.querySelector<HTMLTextAreaElement>('.nw-composer textarea'))
    if (!message) return null
    typeInto(message, 'Fix the login window. It logs me out randomly.')
    const write = await waitFor(() => document.querySelector<HTMLButtonElement>('.nw-write > button:not(:disabled)'))
    if (!write) return null
    write.click()
    return '.nw-write-question'
  },
  // Write a full prompt's split button with its arrow open: the two kinds, each with what it does and how long it takes.
  'new-workspace-write-kinds': async (f) => {
    showRepoHome(null)
    openNewWorkspace(f.repoId)
    const message = await waitFor(() => document.querySelector<HTMLTextAreaElement>('.nw-composer textarea'))
    if (!message) return null
    typeInto(message, 'Fix the login window. It logs me out randomly.')
    const arrow = await waitFor(() => document.querySelector<HTMLButtonElement>('.nw-write .ui-split__menu button:not(:disabled)'))
    if (!arrow) return null
    arrow.click()
    return '[role="menuitemradio"]'
  },
  // Flows on: New workspace's Flow tab, the repository's runnable flows listed and the first one chosen.
  'new-workspace-flow': async (f) => {
    showRepoHome(null)
    openNewWorkspace(f.repoId)
    const flow = await waitFor(() => [...document.querySelectorAll<HTMLElement>('.nw-start-with [role="radio"]')].find((r) => r.textContent === 'Flow'))
    if (!flow) return null
    flow.click()
    return '.nw-flow .flow-picker'
  },
  // Clone GitHub repo, with the fixture's repos listed (main answers githubRepos for the run).
  'clone-repo': () => {
    showRepoHome(null)
    openAddRepoDialog('clone')
    return '.add-repo-combo .ui-option'
  },
  // Add to Foreman, the rail's +: a repository (and the space it joins) beside an organization.
  'add-dialog': () => {
    showRepoHome(null)
    openAddRepoDialog('add')
    return '.add-dialog'
  },
  // The folder-plus beside New workspace, in Personal and Work: the menu of the ways to add a repository.
  'add-menu': async () => {
    setSpace(null, { home: false })
    setSidebarMode('work')
    const trigger = await waitFor(element('.sidebar-add-repo'))
    if (!trigger) return null
    trigger.click()
    await waitFor(element('.ui-menu [role="menuitem"]'))
    return '.ui-menu'
  },
  // The rail's space switcher opened: every space, what it is and what waits in it, then Add and Manage spaces.
  'space-menu': async () => {
    setSidebarMode('work')
    const trigger = await waitFor(element('.rail-switch'))
    if (!trigger) return null
    // A portal menu closes when anything scrolls; let the rail and the list settle first.
    await new Promise((done) => setTimeout(done, 400))
    trigger.click()
    await waitFor(element('.ui-menu [role="menuitemradio"]'))
    return '.ui-menu'
  },
  // Settings › Quick: what Settings opens on.
  'settings-quick': () => (openSettingsPage({ section: 'quick' }), '.settings-view .qt-grid'),
  // Choosing tiles: move and remove on each, Add a tile, and the line where the gear's popover stops.
  'settings-quick-choose': async () => {
    openSettingsPage({ section: 'quick' })
    const choose = await waitFor(element('.settings-view .qt-bar button'))
    if (!choose) return null
    choose.click()
    return '.settings-view .qt-cut'
  },
  // The rail's gear: the first Quick tiles in a popover over Home.
  'quick-popover': async () => {
    openSettingsPage(null)
    showRepoHome(null)
    const gear = await waitFor(element('[data-tour="settings"]'))
    if (!gear) return null
    gear.click()
    return '.qt-pop .qt-grid'
  },
  'settings-general': () => (openSettingsPage({ section: 'general' }), '.settings-view'),
  'settings-agents': () => (openSettingsPage({ section: 'agents' }), '.settings-view'),
  // #130: Claude Code's Accounts page.
  'settings-agent-accounts': () => claudeAccounts(),
  // The Work account's dialog: its details, then its sign-in.
  'agent-account-dialog': async () => {
    if (!(await claudeAccounts())) return null
    // An account that isn't signed in carries Sign in, which opens its dialog at the sign-in.
    const fix = await waitFor(element('.ag-account-fix'))
    if (!fix) return null
    fix.click()
    return '.ag-dialog .ag-account-signin'
  },
  // The composer's picker on a Claude chat: the Account row under effort and fast.
  'picker-account': async (f) => {
    openWorkspace(f)
    return (await openPicker()) ? '.picker-controls .ui-select' : null
  },
  // The composer's model picker: agents on the left, the chat's agent's models on the right.
  picker: async (f) => {
    openWorkspace(f)
    return (await openPicker()) ? '.picker-panel' : null
  },
  // Another agent picked in a chat with history: Continue here / Open a new chat opens under its model.
  'picker-switch': async (f) => {
    openWorkspace(f)
    if (!(await openPicker())) return null
    const agent = await waitFor(() => Array.from(document.querySelectorAll<HTMLButtonElement>('.picker-col-agents button')).find((b) => b.textContent?.includes('Codex')))
    if (!agent) return null
    agent.click()
    // The models column shows Codex's models only after the click has rendered.
    const model = await waitFor(() => document.querySelector<HTMLButtonElement>('.picker-col-models[aria-label="Models of Codex"] .ui-action-row button'))
    if (!model) return null
    model.click()
    return (await waitFor(element('.picker-col-models .switch-choice'))) ? '.picker-panel' : null
  },
  // The Codex tab, scrolled to its sign-in.
  'settings-agents-codex': async () => {
    openSettingsPage({ section: 'agents', agent: 'codex' })
    const row = await waitFor(() => document.getElementById(rowDomId('agent-codex')))
    if (!row) return null
    row.scrollIntoView({ block: 'start' })
    return '.settings-view'
  },
  // Claude Code's compaction rows (Compact long chats, Compact idle chats), at the top so the host's sign-in above stays out.
  'settings-agents-compact': async () => {
    openSettingsPage({ section: 'agents', agent: 'claude' })
    const row = await waitFor(() => document.getElementById(rowDomId('compact-window')))
    if (!row) return null
    row.scrollIntoView({ block: 'start' })
    return '.settings-view'
  },
  'settings-appearance': () => (openSettingsPage({ section: 'appearance' }), '.settings-view'),
  'settings-accessibility': () => (openSettingsPage({ section: 'accessibility' }), '.settings-view'),
  'settings-cloud': () => (openSettingsPage({ section: 'cloud' }), '.settings-view'),
  'settings-experimental': () => (openSettingsPage({ section: 'experimental' }), '.settings-view'),
  'settings-repo': (f) => (openSettingsPage({ section: 'repo', repoId: f.repoId }), '.settings-view'),
  'settings-integrations': () => (openSettingsPage({ section: 'integrations' }), '.settings-view'),
  // Connections, scrolled to the MCP servers section (the fixture's Notion and Sentry).
  'settings-mcp': async () => {
    openSettingsPage({ section: 'integrations' })
    const section = await waitFor(() => document.getElementById(rowDomId('integrations-mcp')))
    if (!section) return null
    // Centred: at the top, the category's sticky heading would cover the section's own.
    section.scrollIntoView({ block: 'center' })
    return '.settings-view'
  },
  // Notion's page: Tools… on its card.
  'settings-mcp-server': async () => {
    openSettingsPage({ section: 'integrations' })
    const section = await waitFor(() => document.getElementById(rowDomId('integrations-mcp')))
    const tools = section ? [...section.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith('Tools')) : undefined
    if (!tools) return null
    tools.click()
    return (await waitFor(element('.int-mcp-page'))) ? '.settings-view' : null
  },
  // atlas's Integrations tab, scrolled to its MCP servers (Notion on, Sentry off).
  'settings-repo-integrations': async (f) => {
    openSettingsPage({ section: 'repo', repoId: f.repoId, tab: 'integrations' })
    const switches = await waitFor(() => document.querySelector('.settings-view [role="switch"]'))
    if (!switches) return null
    switches.scrollIntoView({ block: 'center' })
    return '.settings-view'
  },
  // Devices → Computers: hand-offs, control from other computers, pairing.
  'settings-devices': async () => {
    openSettingsPage({ section: 'devices', part: 'computers' })
    const row = await waitFor(() => document.getElementById(rowDomId('accept-hand-offs')))
    if (!row) return null
    row.scrollIntoView({ block: 'start' })
    return '.settings-view'
  },
  'settings-langfuse': async () => {
    openSettingsPage({ section: 'data', part: 'langfuse' })
    // The section draws once its status has come back.
    return (await waitFor(() => document.getElementById(rowDomId('langfuse-export')))) ? '.settings-view' : null
  },
  // Settings → Connections → Browser: on, the install steps, one allowed browser (not open) as the default, the blocked sites.
  'settings-browser': async () => {
    openSettingsPage({ section: 'browser' })
    return (await waitFor(() => document.getElementById(rowDomId('browser-control')))) ? '.settings-view' : null
  },
  // The workspace's name menu, open: the browser agents use (the allowed browser, the default; No browser; Browser
  // settings) with the workspace's other actions.
  'workspace-browser-menu': async (f) => {
    openWorkspace(f)
    const trigger = await waitFor(element('.center-header .header-name-trigger'))
    if (!trigger) return null
    trigger.click()
    await waitFor(element('.ui-menu [role="menuitemradio"]'))
    return '.ui-menu'
  },
  automations: () => (openAutomations(), '.automations-view'),
  // A built-in template open as its own page.
  'automations-template': () => (openAutomations('t:default-fix-bug'), '.automations-view .auto-page'),
  // Flows on: "I want to…", and the flows that do the job of the flow run last, each drawn, then their latest runs.
  'automations-flows': async () => {
    openAutomations()
    if (!(await waitFor(() => document.querySelectorAll('.automations-view .flow-job-card').length >= 2))) return null
    return '.automations-view .flow-job-picture .ui-graph__node'
  },
  // The same section switched to every flow's runs, as a table.
  'automations-flow-runs': async () => {
    openAutomations()
    const runs = await waitFor(() => [...document.querySelectorAll<HTMLElement>('.automations-view [role="radio"]')].find((r) => r.textContent === 'Runs') ?? null)
    if (!runs) return null
    runs.click()
    return '.automations-view .flow-runs-table tbody tr'
  },
  // Run a flow on a built-in flow: the bar, the tabs and the graph with each step's model.
  'automations-flow-run': () => (openAutomations('r:built-in:research-then-implement'), '.frp .ui-graph__node'),
  // The same on its Models tab: the tiers, and a model and effort per person.
  'automations-flow-run-models': async () => {
    openAutomations('r:built-in:research-then-implement')
    const tab = await waitFor(() => [...document.querySelectorAll<HTMLElement>('.frp [role="tab"]')].find((t) => t.textContent?.startsWith('Models')) ?? null)
    if (!tab) return null
    tab.click()
    return '.frp-people'
  },
  // A built-in flow opened as its own page: the graph, and the Assistant under it.
  'automations-flow-studio': () => (openAutomations('f:built-in:research-then-implement'), '.flow-studio .ui-graph__node'),
  // The same with a step selected: the inspector beside the graph, and its block in the TOML tab.
  'automations-flow-studio-step': async () => {
    openAutomations('f:built-in:research-then-implement')
    const step = await waitFor(() => [...document.querySelectorAll<HTMLButtonElement>('.flow-studio .ui-graph__node')].find((n) => n.querySelector('.ui-graph__title')?.textContent === 'checks') ?? null)
    if (!step) return null
    step.click()
    const toml = await waitFor(() => [...document.querySelectorAll<HTMLElement>('.flow-studio [role="tab"]')].find((tab) => tab.textContent?.includes('TOML')) ?? null)
    toml?.click()
    return '.flow-studio-inspector'
  },
  // New flow: what it is called and where it starts (blank, described, or a copy of a flow).
  'automations-flow-new': async () => {
    openAutomations()
    const button = await waitFor(() => [...document.querySelectorAll<HTMLButtonElement>('.automations-view button')].find((b) => b.textContent?.includes('New flow')) ?? null)
    if (!button) return null
    button.click()
    const name = await waitFor(() => document.querySelector<HTMLInputElement>('.new-flow-form input'))
    if (!name) return null
    typeInto(name, 'Plan, build, check')
    return '.new-flow-form'
  },
  // A personal draft with a step being renamed in the inspector: the other places in the flow that follow it.
  'automations-flow-rename': async () => {
    openFlowDraft({ toml: FLOW_STARTERS.find((s) => s.id === 'research-then-implement')!.toml })
    const step = await waitFor(() => [...document.querySelectorAll<HTMLButtonElement>('.flow-studio .ui-graph__node')].find((n) => n.querySelector('.ui-graph__title')?.textContent === 'fix') ?? null)
    if (!step) return null
    step.click()
    const name = await waitFor(() => document.querySelector<HTMLInputElement>('.flow-studio-step-name input'))
    if (!name) return null
    typeInto(name, 'repair')
    return '.flow-studio-rename-places'
  },
  // A completed run's Flow tab (Run lens), and the same workspace's Lineage tab (Run lens).
  'workspace-flow': (f) => flowTab(f, 'flow'),
  'workspace-lineage': (f) => flowTab(f, 'lineage'),
  // The same run in the workspace's middle (its full screen), the chat in the side panel's Chat tab (O3).
  'workspace-flow-full': (f) => {
    selectWorkspace(f.flowWorkspaceId)
    selectSession(f.flowWorkspaceId, f.flowChatId)
    setWorkspaceFocus(f.flowWorkspaceId, 'flow')
    return '.focus-view .flow-run .ui-graph .ui-graph__node'
  },
  // AI employees (docs/ai-employees.md §10), in the fixture's organization: the Team page with Max's push and Ada's
  // proposal waiting in Needs you, Max's page, Lin's approval plan, New employee, the Memory view and Max's run's workspace.
  team: async (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'team' })
    // Done once the held push is drawn, the last part to arrive.
    return (await waitFor(() => document.querySelector('.team-page')?.textContent?.includes('max/launch-2.4'))) ? '.team-page' : null
  },
  // Every channel of the organization on one page, its archived one too (docs/ai-employees.md §15).
  channels: async (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'channels' })
    return (await waitFor(() => document.querySelector('.channels-list')?.textContent?.includes('#onboarding-emails'))) ? '.channels-page' : null
  },
  // The sidebar on Channels, its New making a project, and New's ▾ open: the list of everything to make, the project first.
  'new-list': async (f) => {
    setSpace(f.organization.orgId)
    setSidebarMode('channels')
    openEmployees({ orgId: f.organization.orgId, page: 'channels' })
    openOverlay('new')
    return '.overlay [role="option"]'
  },
  // A project under way: the program manager's questions and your answers, then the plan drawn as a workflow.
  project: async (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'project', id: 'proj-sso' })
    return (await waitFor(() => Boolean(document.querySelector('.channel-page .channel-workflow .ui-graph__node')))) ? '.channel-page' : null
  },
  // A project waiting on the program manager's questions (docs/ai-employees.md §15): each option with what it means, her
  // recommended pick marked with why, nothing picked for you, and "Use Ada's picks for the rest" in the card's foot.
  'project-questions': async (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'project', id: 'proj-dark' })
    if (!(await waitFor(() => Boolean(document.querySelector('.channel-page .channel-questions input'))))) return null
    document.querySelector('.channel-page .channel-questions')?.scrollIntoView({ block: 'start' })
    return '.channel-page'
  },
  // An employee's ask_person waiting on its page: the options with what they mean and the one it recommends.
  'employee-ask': async (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'employee', id: f.organization.askingEmployeeId })
    return (await waitFor(() => Boolean(document.querySelector('.employee-page .employee-question input')))) ? '.employee-page' : null
  },
  // What an employee learned from the person's corrections, on its Overview: last night's lines with Undo, older ones with
  // Forget, the last tidy-up with Undo last night, and the organization's switch (docs/ai-employees.md §4).
  'employee-learned': async (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'employee', id: f.organization.askingEmployeeId })
    if (!(await waitFor(() => Boolean(document.querySelector('.employee-page .employee-learned-line'))))) return null
    document.querySelector('.employee-page .employee-learned')?.scrollIntoView({ block: 'start' })
    return '.employee-page'
  },
  // The plan's "Following what you've told me before": the lines of her memory it applies, each with Not this time.
  'project-followed': async (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'project', id: 'proj-sso' })
    if (!(await waitFor(() => Boolean(document.querySelector('.channel-page .channel-plan .employee-learned-line'))))) return null
    document.querySelector('.channel-page .channel-plan .employee-learned-line')?.closest('.channel-plan-list')?.scrollIntoView({ block: 'center' })
    return '.channel-page'
  },
  // The profile page: Ada's morning check post, a line per finding (shared/morningCheck.ts).
  'project-morning': async (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'project', id: 'proj-profile' })
    if (!(await waitFor(() => Boolean(document.querySelector('.channel-page .channel-morning'))))) return null
    document.querySelector('.channel-page .channel-morning')?.scrollIntoView({ block: 'center' })
    return '.channel-page'
  },
  // Ada's Triggers tab: the built-in morning check, read-only, with its time, days and last result.
  'employee-morning-check': async (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'employee', id: f.organization.askingEmployeeId })
    const tab = await waitFor(() => [...document.querySelectorAll<HTMLElement>('.employee-page [role="tab"]')].find((t) => t.textContent?.startsWith('Triggers')) ?? null)
    if (!tab) return null
    tab.click()
    if (!(await waitFor(() => Boolean(document.querySelector('.employee-page .employee-morning'))))) return null
    document.querySelector('.employee-page .employee-morning')?.scrollIntoView({ block: 'center' })
    return '.employee-page'
  },
  // Ada's Skills tab: each skill with what it's for, who wrote it and the runs that used it (EmployeeSkills.tsx).
  'employee-skills': async (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'employee', id: f.organization.askingEmployeeId })
    const tab = await waitFor(() => [...document.querySelectorAll<HTMLElement>('.employee-page [role="tab"]')].find((t) => t.textContent?.startsWith('Skills')) ?? null)
    if (!tab) return null
    tab.click()
    if (!(await waitFor(() => Boolean(document.querySelector('.employee-page .employee-skill'))))) return null
    document.querySelector('.employee-page .employee-skills')?.scrollIntoView({ block: 'start' })
    return '.employee-page'
  },
  // Max's proposed skill in Needs you on his page: the SKILL.md, why, and Keep, Edit… or Decline (MemoryProposals.tsx).
  'skill-proposal': async (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'employee', id: f.organization.employeeId })
    const card = await waitFor(() => [...document.querySelectorAll<HTMLElement>('.employee-page .employee-proposal')].find((c) => c.textContent?.includes('launch-post')) ?? null)
    if (!card) return null
    card.scrollIntoView({ block: 'center' })
    return '.employee-page'
  },
  // CSV export: Max follows the pull request he opened (shared/prFollow.ts), scrolled to its last posts.
  'project-pr-following': async (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'project', id: 'proj-export' })
    if (!(await waitFor(() => Boolean(/PR .214\b/.test(document.querySelector('.channel-page')?.textContent ?? ''))))) return null
    return '.channel-page'
  },
  // The same project scrolled to its plan: the workflow, the order, and what she understood.
  'project-plan': async (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'project', id: 'proj-sso' })
    if (!(await waitFor(() => Boolean(document.querySelector('.channel-page .channel-workflow .ui-graph__node'))))) return null
    document.querySelector('.channel-page .channel-plan[aria-label="Plan v1"]')?.scrollIntoView({ block: 'start' })
    return '.channel-page'
  },
  // The same project with the parts beside the channel drawn as a map (components/employees/PlanMap.tsx).
  'project-parts': async (f) => {
    localStorage.setItem('foreman.projects.partsView', 'map')
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'project', id: 'proj-sso' })
    return (await waitFor(() => Boolean(document.querySelector('.channel-side .plan-map .ui-graph__node')))) ? '.channel-page' : null
  },
  employee: (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'employee', id: f.organization.employeeId })
    return '.employee-page .employee-name'
  },
  'employee-approve': async (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'employee', id: f.organization.draftEmployeeId })
    // A draft's page is its plan (docs/ai-employees.md §5.3): what it may do once approved, Approve <name> in its header.
    return (await waitFor(() => document.querySelector('.employee-page .employee-review'))) ? '.employee-page' : null
  },
  'new-employee': (f) => {
    setSpace(f.organization.orgId)
    openEmployees({ orgId: f.organization.orgId, page: 'new' })
    return '.new-employee'
  },
  // A job picked: who you get, what they do and what adding them approves.
  'new-employee-picked': async (f) => {
    if (!(await newEmployee(f))) return null
    document.querySelector<HTMLElement>('.new-employee .space-chips button')?.click()
    return '.new-employee .new-employee-facts'
  },
  // Compare jobs: every job side by side, in place of the chips.
  'new-employee-compare': async (f) => {
    if (!(await newEmployee(f))) return null
    document.querySelector<HTMLElement>('.new-employee .new-employee-pick-head button')?.click()
    return '.new-employee .space-compare'
  },
  // Write your own, with a description typed: Generate and Use my words are there to press.
  'new-employee-write': async (f) => {
    if (!(await newEmployee(f))) return null
    document.querySelectorAll<HTMLElement>('.new-employee-ways [role="radio"]')[1]?.click()
    const describe = await waitFor(() => Array.from(document.querySelectorAll<HTMLTextAreaElement>('.new-employee textarea')).find((area) => area.offsetParent !== null))
    if (!describe) return null
    typeInto(describe, 'Answers billing questions from the support inbox, and hands refunds over to a person.')
    return '.new-employee .new-employee-actions'
  },
  // The software factory, with Flows on (the `factory` part): the floor, a new app, Shape's output, the app approval, Setup,
  // the usage limit, a work order at approval 1 / paused / at approval 2, the line and crew, and the records.
  'factory-floor': () => factoryAt('acme-reports', 'Floor', '.factory-board'),
  'factory-new-app': () => factoryStart('acme-reports'),
  'factory-shape': () => factoryAt('shelf-api', 'App', '#factory-shape'),
  'factory-app-approve': () => factoryAt('tiny-habits', 'App', '#factory-app-packet'),
  // Tiny Habits runs on the host (demoFactory.ts): its work orders' cards on the floor say so.
  'factory-runner': () => factoryAt('tiny-habits', 'Floor', '.factory-board'),
  'factory-setup': () => factoryAt('ledger-desk', 'App', '#factory-setup'),
  'factory-usage-limit': () => factoryAt('ledger-desk', 'Floor', '#factory-limit'),
  'factory-order-approve': () => factoryAt('acme-reports', '', '#factory-packet', 2),
  'factory-order-paused': () => factoryAt('ledger-desk', '', '.factory-strip', 2),
  'factory-pull-request': () => factoryAt('acme-reports', '', '#factory-pr', 1),
  'factory-line': () => factoryAt('acme-reports', 'Line and crew', '#factory-line'),
  'factory-records': () => factoryAt('acme-reports', 'Records', '.factory-table'),
  // What the screen asks before it acts, and the setup page with the demo's recorded doctor run.
  'factory-setup-page': () => factorySetupPage('acme-reports', '.factory-setup'),
  'factory-setup-check': () => factorySetupPage('acme-reports', '.factory-checks'),
  'factory-approve-confirm': async () => ((await factoryAt('acme-reports', '', '#factory-packet', 2)) ? factoryAsk('.factory-bar .ui-btn--primary', '.ui-dialog') : null),
  'factory-publish-confirm': async () => ((await factoryAt('acme-reports', '', '#factory-pr', 1)) ? factoryAsk('.factory-pr-decide .ui-btn--primary', '.ui-dialog') : null),
  'factory-card-menu': async () => ((await factoryAt('acme-reports', 'Floor', '.factory-board')) ? factoryAsk('.factory-card-head [aria-haspopup="menu"]', '.ui-menu') : null),
  'factory-new-adopt': () => factoryAdoptStart('acme-reports'),
  // Once main has checked the profile's text: the warning about the guards it leaves open.
  'factory-profile': async () => {
    if (!(await factoryAt('prompt-kit', 'App', '[aria-labelledby="factory-profile"] .ui-callout--warn'))) return null
    document.querySelector<HTMLElement>('[aria-labelledby="factory-profile"]')?.scrollIntoView({ block: 'end' })
    return '#factory-profile'
  },
  'factory-baseline': () => factoryAt('field-notes', 'App', '#factory-baseline'),
  'factory-halt': async () => ((await factoryAt('acme-reports', 'Floor', '.factory-board')) ? factoryAsk('.factory-head-end .ui-btn--sm:not(.ui-btn--ghost)', '.ui-dialog') : null),
  // The demo's channels, each played to where it rests (main/demoEmployees.ts): only with the `channels` part.
  'channel-questions': (f) => channelAt(f, 'questions', '.channel-waiting'),
  'channel-plan': (f) => channelAt(f, 'plan', '.channel-waiting'),
  'channel-check': (f) => channelAt(f, 'check', '.channel-waiting'),
  'channel-stuck': (f) => channelAt(f, 'stuck', '.channel-waiting'),
  'channel-paused': (f) => channelAt(f, 'paused', '.ui-callout'),
  'channel-limit': (f) => channelAt(f, 'limit', '.channel-side'),
  'channel-final': (f) => channelAt(f, 'final', '.channel-waiting'),
  // The sidebar on Channels beside the page of them, so each channel's wait shows in both.
  'channels-sidebar': async (f) => {
    setSpace(f.organization.orgId)
    setSidebarMode('channels')
    openEmployees({ orgId: f.organization.orgId, page: 'channels' })
    return (await waitFor(element('.channels-list'))) ? '.channels-page' : null
  },
  memory: (f) => {
    setSpace(f.organization.orgId)
    openMemory(f.organization.orgId)
    // The file tree's first entry, not the header: the header is there while the tree still says Loading….
    return '.memory-view .files-tree .file-node'
  },
  'employee-workspace': (f) => {
    setSpace(f.organization.orgId, { home: false })
    selectWorkspace(f.organization.employeeWorkspaceId)
    selectSession(f.organization.employeeWorkspaceId, f.organization.employeeChatId)
    return '.employee-run-banner'
  },
  // New organization from Personal's Home, a name typed: one line says what its memory repository will be.
  'new-organization': async () => {
    showRepoHome(null)
    openCreateOrganization(true)
    const name = await waitFor(() => document.querySelector<HTMLInputElement>('.space-dialog-body input[type="text"]'))
    if (!name) return null
    typeInto(name, 'Northwind')
    return '.space-dialog-body'
  },
  // The same, its repositories kept in a folder of their own: the folder field, and the memory line naming it.
  'new-organization-folder': async () => {
    showRepoHome(null)
    openCreateOrganization(true)
    const name = await waitFor(() => document.querySelector<HTMLInputElement>('.space-dialog-body input[type="text"]'))
    if (!name) return null
    typeInto(name, 'Northwind')
    document.querySelector<HTMLInputElement>('.space-together input[type="checkbox"]')?.click()
    return '.space-together-extra'
  },
  assistant: () => (openAssistant(), '.assistant-view'),
  'phone-pairing': () => {
    showRepoHome(null)
    openPhoneSetup(true)
    return '.phone-setup-modal'
  },
  // A settings row reached from the navigation, with its flash held (ui/flash.ts `hold`).
  'flash-loadout': () => showFlash({ section: 'models' }, 'loadout'),
  'flash-claude-models': () => showFlash({ section: 'agents', agent: 'claude' }, 'models-claude'),
  'flash-claude-agent': () => showFlash({ section: 'agents', agent: 'claude' }, 'agent-claude'),
  'flash-chrome-mode': () => showFlash({ section: 'agents', agent: 'claude' }, 'chrome-mode'),
  'flash-output-style': () => showFlash({ section: 'models' }, 'claude-output-style'),
  'gallery-2a': () => showGallery('2a'),
  'gallery-2b': () => showGallery('2b'),
  'gallery-2c': () => showGallery('2c'),
  'gallery-2d': () => showGallery('2d')
}

/** #130: Settings → Agents & models → Claude Code → Accounts. */
async function claudeAccounts(): Promise<string | null> {
  openSettingsPage({ section: 'agents', agent: 'claude', part: 'accounts' })
  const row = await waitFor(() => document.getElementById(rowDomId('agent-accounts-claude')))
  if (!row) return null
  row.closest('section')?.scrollIntoView({ block: 'start' })
  // Each account's own status check has answered (it runs that account's sign-in check).
  await waitFor(() => document.querySelectorAll('.ag-account-facts .ui-status').length >= 2, 20_000)
  return '.ag-account-actions'
}

/** The composer's model picker, open. */
async function openPicker(): Promise<boolean> {
  const trigger = await waitFor(element('.picker-trigger'))
  if (!trigger) return false
  trigger.click()
  return Boolean(await waitFor(element('.picker-panel .picker-controls')))
}

async function showFlash(page: Parameters<typeof openSettingsPage>[0] & object, rowId: string): Promise<string | null> {

  openSettingsPage({ ...page, scrollTo: rowId })
  const lit = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('[data-ui-flash]')]
    return found.length ? found : null
  })
  if (!lit) return null
  // Hold the flash (ui/flash: `hold` keeps its wash on, with no fade and no timer): it goes after 1.4 s otherwise. A tall
  // target lights its title and description, so every lit element is held.
  for (const el of lit) el.setAttribute('data-ui-flash', 'hold')
  return '[data-ui-flash]'
}

// The design system's component galleries (ui/gallery/), drawn over the app in its theme, one batch per screen.
const GALLERIES = {
  '2a': () => import('./ui/gallery/2a').then((m) => m.Gallery2a),
  '2b': () => import('./ui/gallery/2b').then((m) => m.Gallery2b),
  '2c': () => import('./ui/gallery/2c').then((m) => m.Gallery2c),
  '2d': () => import('./ui/gallery/2d').then((m) => m.Gallery2d)
}

async function showGallery(batch: keyof typeof GALLERIES): Promise<string> {
  const Gallery = await GALLERIES[batch]()
  const host = document.createElement('div')
  host.className = 'screens-gallery'
  host.style.cssText = 'position:fixed;inset:0;z-index:1000;overflow:auto;padding:24px 32px;background:var(--bg);color:var(--text)'
  document.body.append(host)
  createRoot(host).render(createElement(Gallery))
  return '.screens-gallery > *'
}

function galleryPages(): number {
  const host = document.querySelector<HTMLElement>('.screens-gallery')
  return host ? Math.max(1, Math.ceil(host.scrollHeight / host.clientHeight)) : 1
}

/**
 * Before the store loads: the page's clock starts at the time main pinned (?screens=<ms>) and runs on from there, so
 * relative times don't tick over between runs; and no animation or transition, so spinners and fades stop at rest.
 */
function pinPage(): void {
  const pinned = Number(new URLSearchParams(location.search).get('screens'))
  if (pinned > 1) {
    const realNow = Date.now.bind(Date)
    const offset = realNow() - pinned
    Date.now = () => realNow() - offset
  }
  const style = document.createElement('style')
  style.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; }'
  document.head.append(style)
}

/**
 * The dev demo opening on a scenario's screen (`npm run dev demo <scenario>`, main/index.ts): the same way there as a
 * screenshot takes, once the store has loaded, with the clock, the layout and the settings left as they are.
 */
export async function openScreen(screen: string, fixture: Fixture): Promise<void> {
  const go = SCREENS[screen]
  if (!go || !(await waitFor(() => getState().snapshot, 15_000))) return
  await go(fixture)
}

export function installScreens(): void {
  pinPage()
  window.__foremanScreens = {
    async show(screen, fixture) {
      const go = SCREENS[screen]
      if (!go) return { skipped: `unknown screen ${screen}` }
      if (!(await waitFor(() => getState().snapshot, 15_000))) return { skipped: 'the store never loaded' }
      baseLayout()
      await windowLayout('panes')
      await flowsSetting(FLOW_SCREENS.includes(screen))
      await browserSetting(BROWSER_SCREENS.includes(screen))
      const selector = await go(fixture)
      if (!selector || !(await waitFor(element(selector)))) return { skipped: `${screen} did not render${selector ? ` (${selector})` : ''}` }
      await settle()
      // No caret or focus ring left by navigation, so runs compare.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      await settle(200, 1000)
      return { pages: galleryPages() }
    },
    async page(index) {
      const host = document.querySelector<HTMLElement>('.screens-gallery')
      if (host) host.scrollTop = index * host.clientHeight
      await settle(200, 1000)
    },
    probe: (watch) => readWalk(watch)
  }
}

/** Types into a React-controlled input as a person would: its value set natively, then the input event React listens for. */
function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
