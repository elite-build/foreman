import { useEffect, useState } from 'react'
import { ArchiveDialog } from './components/ArchiveDialog'
import { StopSafely } from './components/StopSafely'
import { WhatsNew } from './components/WhatsNew'
import { McpStatusDialog } from './components/McpStatusDialog'
import { AlertDiffDialog } from './components/SensitiveAlert'
import { ChecksConsentDialog, FixChecksDialog, FixCiDialog, ResolveBaseDialog } from './components/ChecksDialogs'
import { ExportDialog, ImportDialog } from './components/PortDialogs'
import { McpConsentDialog } from './components/McpConsent'
import { CompareArchiveDialog, CompareDialog } from './components/CompareDialogs'
import { ScheduleDialog } from './components/ScheduleDialogs'
import { HandOffToDialog, PairDialog, ReconcileDialog } from './components/HandOffDialogs'
import { HandToPmDialog } from './components/employees/HandToPm'
import { SecondOpinionDialog } from './components/SecondOpinionDialog'
import { NewWorkspaceDialog } from './components/NewWorkspaceDialog'
import { usePanelSize, useWindowWidth } from './components/resize'
import { SettingsView } from './components/settings/SettingsView'
import { AutomationsView } from './components/automations/AutomationsView'
import { AssistantView } from './components/assistant/AssistantView'
import { FactoryView } from './components/factory/FactoryView'
import { PhoneSetupDialog } from './components/phone/PhoneSetupDialog'
import { LeaveDialog } from './components/LeaveDialog'
import { RemoteBanner } from './components/computers/RemoteBanner'
import { BrowserBanner } from './components/computers/BrowserBanner'
import { ControlRequestDialog } from './components/computers/ControlRequestDialog'
import { ReportProblemDialog } from './components/ReportProblemDialog'
import { DropFolder } from './components/DropFolder'
import { Sidebar } from './components/Sidebar'
import { Home } from './components/Home'
import { WorkspaceView } from './components/WorkspaceView'
import { TilesView } from './components/tiles/TilesView'
import { EditorViews } from './components/editor/EditorViews'
import { StatusBar } from './components/editor/StatusBar'
import { editorViewsFor, RAIL_NAMES_EXTRA, RAIL_NAMES_MIN_WINDOW, RAIL_NAMES_WIDTH, RAIL_WIDTH, shownEditorView } from './editorLayout'
import { CHAT_MIN_WIDTH, SIDE_PANEL_MIN_WIDTH, SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH, sidebarShows } from './narrowLayout'
import { workspaceSurfaces } from './archivedView'
import './components/workspace.css'
import { AddToForemanDialog, CloneRepoDialog, MakeRepoDialog, QuickStartDialog } from './components/AddRepository'
import { CreateOrganizationDialog } from './components/spaces/CreateOrganizationDialog'
import { MemoryView } from './components/spaces/MemoryView'
import { EmployeesView } from './components/employees/EmployeesView'
import { newWorkspaceTarget } from '../../shared/organizations'
import { Overlays } from './components/Overlays'
import { Announcer, ToastHost } from './components/Announcer'
import { TextContextMenu } from './components/TextContextMenu'
import { Tour } from './components/Tour'
import { tourStartsOnLaunch } from '../../shared/tour'
import { sendSetupSelectionToChat } from './components/SetupLog'
import { equipLoadout } from './components/composer/AgentPicker'
import { runGitAction } from './components/GitPanel'
import { dispatchShortcut, type ShortcutActions } from './shortcuts'
import { shortcutContext, useMenuBar } from './menuBar'
import { t } from './i18n'
import {
  addRepository,
  api,
  openReportProblem,
  attempt,
  clientKind,
  closeChat,
  closeBrowserTab,
  focusBrowserAddress,
  forkChat,
  getState,
  modKey,
  newChat,
  openNewWorkspace,
  openOverlay,
  openSettings,
  openSettingsPage,
  recordMilestone,
  reopenChat,
  startTour,
  selectSession,
  selectWorkspace,
  sendUiCommand,
  showToast,
  toggleBottomPanel,
  toggleLeftPanel,
  toggleRailNames,
  toggleRightPanel,
  toggleTerminalFullscreen,
  toggleWorkspaceFocus,
  toggleAssistant,
  toggleZen,
  refreshFactory,
  useStore
} from './store'

// Everything a registry entry can do (src/renderer/src/shortcuts.ts), over the store. Exported for its tests.
export const shortcutActions: ShortcutActions = {
  openOverlay,
  recordMilestone,
  toggleToolCalls() {
    const snapshot = getState().snapshot
    if (!snapshot) return
    const expand = !snapshot.settings.expandToolCalls
    void attempt(() => api.updateSettings({ expandToolCalls: expand })).then((saved) => saved && showToast(expand ? t('app.toolCalls.expanded') : t('app.toolCalls.collapsed')))
  },
  toggleTheme() {
    const dark = window.matchMedia('(prefers-color-scheme: dark)').matches
    void attempt(() => api.updateSettings({ theme: dark ? 'light' : 'dark' }))
  },
  toggleLeftPanel,
  toggleRailNames,
  toggleRightPanel,
  toggleBottomPanel,
  toggleZen,
  toggleSettings: () => openSettings(!getState().settingsPage),
  reportProblem: () => openReportProblem(true),
  toggleAssistant,
  toggleTerminalFullscreen,
  toggleFlowFullscreen: (workspaceId) => toggleWorkspaceFocus(workspaceId, 'flow'),
  selectWorkspace,
  selectSession,
  // The repository the sidebar's New workspace button opens on (Sidebar.tsx): in the space shown, never a memory repository.
  newWorkspace() {
    const state = getState()
    const { snapshot } = state
    if (!snapshot) return
    const repoId = newWorkspaceTarget(snapshot, { space: state.space, picked: state.sidebarView.repo, selectedWorkspaceId: state.selectedWorkspaceId })
    if (repoId) openNewWorkspace(repoId)
  },
  newChat: (workspaceId) => void newChat(workspaceId),
  reopenChat: (workspaceId) => void reopenChat(workspaceId),
  closeChat: (workspaceId, sessionId) => void closeChat(workspaceId, sessionId),
  closeBrowserTab,
  forkChat: (workspaceId, sessionId) => void forkChat(workspaceId, sessionId),
  runGit: (workspaceId, action) => void runGitAction(workspaceId, action),
  openPreview: (workspaceId) => void attempt(() => api.openPreview(workspaceId)),
  equipLoadout: (session, hasHistory, index) => void equipLoadout(session, hasHistory, index),
  // Text selected in a Setup log goes to chat (#10); terminals handle their own ⌘L. Otherwise: focus the composer.
  focusComposer(workspaceId) {
    if (!sendSetupSelectionToChat()) sendUiCommand('focus-composer', workspaceId)
  },
  command: sendUiCommand
}

// Dispatches window keydowns from the registry. Two listeners, because the fork chord (⌘⌥↵) is a
// capture-phase entry: it has to run before the composer, which would otherwise send on ⌘↵.
function useShortcuts() {
  useEffect(() => {
    const listener = (capture: boolean) => (e: KeyboardEvent) => {
      // Every dispatched chord includes Ctrl or Cmd; bare keys belong to the control that has focus.
      if (!e.ctrlKey && !e.metaKey) return
      const state = getState()
      // The New workspace dialog handles its own keys, and the tour its own.
      if (state.newWorkspaceRepo || state.tour) return
      const ctx = shortcutContext(e, shortcutActions, state)
      if (ctx) dispatchShortcut(e, ctx, capture)
    }
    const onKey = listener(false)
    const onCapture = listener(true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keydown', onCapture, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keydown', onCapture, true)
    }
  }, [])
}

export function App() {
  const snapshot = useStore((s) => s.snapshot)
  const selectedId = useStore((s) => s.selectedWorkspaceId)
  const archiveTarget = useStore((s) => s.archiveTarget)
  const backgroundArchives = useStore((s) => s.backgroundArchives)
  const mcpStatusSession = useStore((s) => s.mcpStatusSession)
  const handOffDialog = useStore((s) => s.handOffDialog)
  const compareDialog = useStore((s) => s.compareDialog)
  const compareArchive = useStore((s) => s.compareArchive)
  const scheduleDialog = useStore((s) => s.scheduleDialog)
  const handOffToDialog = useStore((s) => s.handOffToDialog)
  const handToPmDialog = useStore((s) => s.handToPmDialog)
  const reconcileDialog = useStore((s) => s.reconcileDialog)
  const pairDialog = useStore((s) => s.pairDialog)
  const mcpConsent = useStore((s) => s.mcpConsent)
  const portDialog = useStore((s) => s.portDialog)
  const checksConsent = useStore((s) => s.checksConsent)
  const fixChecksFor = useStore((s) => s.fixChecksFor)
  const fixCiFor = useStore((s) => s.fixCiFor)
  const resolveBaseFor = useStore((s) => s.resolveBaseFor)
  const alertDiff = useStore((s) => s.alertDiff)
  const settingsPage = useStore((s) => s.settingsPage)
  const automations = useStore((s) => Boolean(s.automations))
  const assistantOpen = useStore((s) => s.assistantOpen && Boolean(s.snapshot?.settings.assistantEnabled))
  // An organization's Memory view, only while AI employees are on and the organization is there.
  const memoryView = useStore((s) => (s.memoryView && s.snapshot?.organizations?.some((o) => o.id === s.memoryView) ? s.memoryView : null))
  // An organization's employees views (docs/ai-employees.md §10), on the same terms.
  const employeesView = useStore((s) => (s.employeesView && s.snapshot?.organizations?.some((o) => o.id === s.employeesView!.orgId) ? s.employeesView : null))
  // The software factory's page, only while Flows is on.
  const factoryView = useStore((s) => Boolean(s.factoryView && s.snapshot?.settings.flows))
  const flowsOn = useStore((s) => Boolean(s.snapshot?.settings.flows))
  const phoneSetupOpen = useStore((s) => s.phoneSetupOpen)
  const reportProblemOpen = useStore((s) => s.reportProblemOpen)
  const leftPanelOpen = useStore((s) => s.leftPanelOpen)
  const railNames = useStore((s) => s.railNames)
  const narrowList = useStore((s) => s.narrowList)
  const rightPanelOpen = useStore((s) => s.rightPanelOpen)
  const newWorkspaceRepo = useStore((s) => s.newWorkspaceRepo)
  const newWorkspacePrompt = useStore((s) => s.newWorkspacePrompt)
  const newWorkspaceTemplate = useStore((s) => s.newWorkspaceTemplate)
  const addRepoDialog = useStore((s) => s.addRepoDialog)
  // AI employees off: the dialog never opens (nothing offers it).
  const createOrganizationOpen = useStore((s) => s.createOrganizationOpen)
  const makeRepoDir = useStore((s) => s.makeRepoDir)
  const sidebarSide = useStore((s) => s.snapshot?.settings.sidebarSide ?? 'left')
  const tiled = useStore((s) => s.snapshot?.settings.windowLayout === 'tiles')
  const editor = useStore((s) => s.snapshot?.settings.windowLayout === 'editor')
  const editorView = useStore((s) => s.editorView)
  const tileZoom = useStore((s) => s.tileZoom)
  const windowWidth = useWindowWidth()
  // Leave the chat column 420px, plus the side panel's narrowest width when it's open. The size includes the rail's tiles.
  // Its own key since the rail of spaces and modes (64 px) came in: a width saved for the 52 px repository rail left the
  // list too narrow.
  const sidebar = usePanelSize('sidebarWithModes', SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH, Math.min(520, windowWidth - CHAT_MIN_WIDTH - (rightPanelOpen ? SIDE_PANEL_MIN_WIDTH : 0)))
  // Workspaces stay mounted once opened so terminals and scroll positions survive switching. A hidden one holds what it
  // read and skips these renders, so it costs nothing per store event (WorkspaceView); its terminals still run.
  const [opened, setOpened] = useState<string[]>([])
  if (selectedId && !opened.includes(selectedId)) setOpened([...opened, selectedId])
  useShortcuts()
  // The menu bar: its clicks run here, and main hears what applies (menuBar.ts).
  useMenuBar(shortcutActions)
  // A first launch opens the welcome tour once (in the window, not a browser); finishing or skipping it sets tourSeen.
  const tourPending = snapshot ? tourStartsOnLaunch(snapshot.settings, clientKind) : false
  useEffect(() => {
    if (tourPending) startTour()
  }, [tourPending])
  // The factory's overview is asked for when Flows turns on or off, and again whenever main says an app changed.
  useEffect(() => {
    void refreshFactory()
  }, [flowsOn])

  if (!snapshot) return null
  // An archived workspace is shown read-only (#13) only while it's the selected one.
  const liveOpened = opened.filter((id) => snapshot.workspaces.some((w) => w.id === id && (w.state !== 'archived' || id === selectedId)))
  const covered = Boolean(settingsPage) || automations || assistantOpen || Boolean(memoryView) || Boolean(employeesView) || factoryView
  const selected = snapshot.workspaces.find((w) => w.id === selectedId)
  // Tiles: a workspace opened full size, or an archived one being read, takes the whole area as in Three panes.
  const fullView = tiled && selected && (selected.state === 'archived' || tileZoom === selected.id) ? selected.id : null
  const showHome = !covered && (tiled ? !selected : !selectedId || !liveOpened.includes(selectedId))
  const sidebarRight = sidebarSide === 'right'
  // Editor: the rail stays as the activity bar; the list shows while Workspaces is the view, or there's no workspace whose
  // side panel could take its place (Home, Settings in front).
  const onScreen = editor && !covered && selected && liveOpened.includes(selected.id) ? selected : undefined
  const editorViews = editorViewsFor(onScreen ? workspaceSurfaces(onScreen) : null)
  const shownView = shownEditorView(editorView, editorViews)
  // A narrow window folds the list to its rail (narrowLayout.ts) until ⌘B asks for it; not in the Editor layout.
  const folded = !editor && sidebarShows({ windowWidth, windowLayout: snapshot.settings.windowLayout, leftPanelOpen, narrowList }) === 'rail'
  const listShown = leftPanelOpen && (!editor || shownView === 'workspaces') && !folded
  const railNamesShown = railNames && windowWidth >= RAIL_NAMES_MIN_WINDOW
  const sidebarWidth = listShown ? sidebar.size + (railNamesShown ? RAIL_NAMES_EXTRA : 0) : railNamesShown ? RAIL_NAMES_WIDTH : RAIL_WIDTH
  // The main area reaches the window's left edge (where macOS draws the traffic lights).
  const mainFirst = editor ? sidebarRight : !leftPanelOpen || sidebarRight

  return (
    <div
      className={`app platform-${snapshot.platform} ${leftPanelOpen || editor ? '' : 'no-sidebar'} ${sidebarRight ? 'sidebar-right' : ''} ${mainFirst ? 'main-first' : ''} ${editor ? 'editor-layout' : ''} ${editor && !listShown ? 'editor-rail' : ''} ${folded ? 'list-folded' : ''}`}
      style={leftPanelOpen || editor ? { gridTemplateColumns: sidebarRight ? `1fr ${sidebarWidth}px` : `${sidebarWidth}px 1fr` } : undefined}
    >
      {editor ? (
        <Sidebar resize={sidebar} side={sidebarSide} list={listShown} railNames={railNamesShown} canShowNames={windowWidth >= RAIL_NAMES_MIN_WINDOW} views={<EditorViews shown={leftPanelOpen ? shownView : null} available={editorViews} />} />
      ) : (
        leftPanelOpen && <Sidebar resize={sidebar} side={sidebarSide} list={!folded} folded={folded} railNames={railNamesShown} canShowNames={windowWidth >= RAIL_NAMES_MIN_WINDOW} />
      )}
      <main className="main">
        <RemoteBanner />
        <BrowserBanner />
        {tiled ? (
          <>
            <TilesView hidden={covered || showHome || Boolean(fullView)} />
            {fullView && <WorkspaceView key={fullView} workspaceId={fullView} hidden={covered} />}
          </>
        ) : (
          liveOpened.map((id) => <WorkspaceView key={id} workspaceId={id} hidden={covered || id !== selectedId} />)
        )}
        {settingsPage && <SettingsView page={settingsPage} />}
        {automations && !settingsPage && <AutomationsView />}
        {assistantOpen && !settingsPage && !automations && <AssistantView />}
        {memoryView && !settingsPage && !automations && !assistantOpen && <MemoryView key={memoryView} organizationId={memoryView} />}
        {employeesView && !settingsPage && !automations && !assistantOpen && !memoryView && <EmployeesView key={`${employeesView.orgId}:${employeesView.page}`} route={employeesView} />}
        {factoryView && !settingsPage && !automations && !assistantOpen && !memoryView && !employeesView && <FactoryView />}
        {showHome && <Home />}
      </main>
      {editor && <StatusBar workspaceId={onScreen?.id ?? null} />}
      {[...new Set([...backgroundArchives, ...(archiveTarget ? [archiveTarget] : [])])].map((id) => (
        <ArchiveDialog key={id} workspaceId={id} hidden={archiveTarget !== id} />
      ))}
      {mcpStatusSession && <McpStatusDialog key={mcpStatusSession} sessionId={mcpStatusSession} />}
      {handOffDialog && <SecondOpinionDialog key={`${handOffDialog.sourceId}:${handOffDialog.kind}`} {...handOffDialog} />}
      {mcpConsent && <McpConsentDialog key={mcpConsent} workspaceId={mcpConsent} />}
      {compareDialog && <CompareDialog key={compareDialog.workspaceId} {...compareDialog} />}
      {scheduleDialog && <ScheduleDialog key={'templateId' in scheduleDialog ? scheduleDialog.templateId : scheduleDialog.scheduleId} {...scheduleDialog} />}
      {handOffToDialog && <HandOffToDialog key={handOffToDialog.workspaceId} {...handOffToDialog} />}
      {handToPmDialog && <HandToPmDialog key={handToPmDialog} workspaceId={handToPmDialog} />}
      {reconcileDialog && <ReconcileDialog key={reconcileDialog} transferId={reconcileDialog} />}
      {pairDialog && <PairDialog key={pairDialog} kind={pairDialog} />}
      {phoneSetupOpen && <PhoneSetupDialog />}
      <ControlRequestDialog />
      {reportProblemOpen && <ReportProblemDialog />}
      {compareArchive && <CompareArchiveDialog key={compareArchive.compareId} {...compareArchive} />}
      {portDialog?.kind === 'export' && <ExportDialog key={portDialog.workspaceId} workspaceId={portDialog.workspaceId} />}
      {portDialog?.kind === 'import' && <ImportDialog />}
      {checksConsent && <ChecksConsentDialog {...checksConsent} />}
      {fixChecksFor && <FixChecksDialog key={fixChecksFor} workspaceId={fixChecksFor} />}
      {fixCiFor && <FixCiDialog key={fixCiFor} workspaceId={fixCiFor} />}
      {resolveBaseFor && <ResolveBaseDialog key={resolveBaseFor} workspaceId={resolveBaseFor} />}
      {alertDiff && <AlertDiffDialog key={alertDiff.alertId} {...alertDiff} />}
      {newWorkspaceRepo && <NewWorkspaceDialog key={newWorkspaceRepo} repoId={newWorkspaceRepo} initialPrompt={newWorkspacePrompt ?? undefined} initialTemplateId={newWorkspaceTemplate ?? undefined} />}
      {addRepoDialog === 'add' && <AddToForemanDialog />}
      {addRepoDialog === 'clone' && <CloneRepoDialog />}
      {addRepoDialog === 'quick-start' && <QuickStartDialog />}
      {makeRepoDir && <MakeRepoDialog key={makeRepoDir} dir={makeRepoDir} />}
      {createOrganizationOpen && <CreateOrganizationDialog />}
      <LeaveDialog />
      <Overlays />
      <Announcer />
      <TextContextMenu />
      <Tour />
      <StopSafely />
      <WhatsNew />
      <DropFolder />
      <ToastHost />
    </div>
  )
}
