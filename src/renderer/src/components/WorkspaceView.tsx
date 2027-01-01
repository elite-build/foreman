import { TransferBanner } from './HandOffDialogs'
import { EmployeeRunBanner } from './employees/EmployeeRunBanner'
import { workspacePurpose } from '../../../shared/triage'
import { WorkspaceStateItems } from './Sidebar'
import { BrowserMenuItems } from './BrowserMenu'
import { Archive, ArrowRightLeft, ChevronDown, Globe, Cloud, Code2, Copy, Folder, GitBranch, LayoutGrid, Minimize2, PanelBottom, PanelLeft, PanelRight, Pencil, Plus, RefreshCw, Rocket, RotateCcw, Upload, Users, X } from 'lucide-react'
import { compareBlockFor } from '../../../shared/compare'
import { Fragment, memo, useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { compactModelLabel, modelTooltip } from '../../../shared/handOff'
import { forkTabTitle } from '../../../shared/fork'
import { usageLines } from '../../../shared/usage'
import { clockTime } from '../../../shared/usageLimit'
import type { PlainKey } from '../../../shared/i18n'
import type { DiffFile, DiffScope, Session, Workspace, WorkspaceDiff, WorkspaceUsage } from '../../../shared/types'
import {
  api,
  attempt,
  closeChat,
  closeBrowserTab,
  selectBrowserTab,
  loadSetupLog,
  newChat,
  openArchiveDialog,
  copyTranscript,
  copyWorkspaceLink,
  openExportDialog,
  clientKind,
  forkChat,
  openHandOffTo,
  openHandToPm,
  openCompareDialog,
  openHandOffDialog,
  openMcpConsent,
  openPanelSheet,
  openSessions,
  reopenChat,
  selectSession,
  setPanelSheet,
  setWorkspaceFocus,
  showToast,
  modKey,
  showEditorSidebar,
  toggleBottomPanel,
  toggleLeftPanel,
  toggleRightPanel,
  useStore,
  zoomTile,
  type WorkspaceFocus
} from '../store'
import { guardLeave } from '../unsaved'
import { useHeldStore } from '../heldStore'
import { useActiveSessionId, useStoreMemo } from '../storeMemo'
import { WorkspaceBrowser } from './WorkspaceBrowser'
import { BottomPanel } from './BottomPanel'
import { ChatView } from './ChatView'
import { ChangesList, FileDiffView } from './Changes'
import { CommitFileView, CommitsView, type CommitFile } from './CommitsView'
import { DiffSourceMenu } from './DiffSourceMenu'
import { branchTitle } from '../../../shared/branchTitle'
import { useDiffSource } from './diffSourcePref'
import { useWorkspaceDiff } from './workspaceDiff'
import { toggleUncommitted } from '../../../shared/diffSource'
import { AgentIcon } from './composer/AgentPicker'
import { agentTabValue, showTerminalAgentTab, TerminalAgentBodies, TerminalAgentTabs, useAgentTabs } from './agents/TerminalAgents'
import { NoteBar } from './NoteBar'
import { AutoReviewBar, AutoReviewTabMark } from './AutoReview'
import { SetupHint } from './SetupHint'
import { formatDuration } from './turnResult'
import { ChecksView, GitHeaderActions, MergedProgress, MergedStatus, PrStatus, useGitStatus } from './GitPanel'
import { FileViewer } from './FileViewer'
import { FilesTree } from './FilesTree'
import { ResizeHandle, usePanelSize, useWindowHeight, useWindowWidth, type PanelSize } from './resize'
import { wsPath } from '../../../shared/workspacePath'
import { archivedTabs, workspaceSurfaces, type WorkspaceSurfaces } from '../archivedView'
import { ArchivedPanel } from './ArchivedView'
import { useT, type RendererT } from '../i18n'
import { formatChord } from '../shortcuts'
import { Button, Callout, ContextMenu, IconButton, MenuButton, MenuGroup, MenuItem, MenuSeparator, Sheet, SplitButton, Spinner, Status, Tab, TabList, TabPanel, Tabs, Tag, TextInput, type TagTone } from '../ui'
import { AppIcon, DefaultAppMenu, OpenInMenuItems, openDefault, useDefaultLabel } from './OpenIn'
import { useHandToPm } from './employees/HandToPm'
import { refreshOpenInApps } from '../openIn'
import { runningStep } from '../../../shared/setupSteps'
import { CloudBanner, CloudPill, useCloudStatusPoll, useWakeOnOpen } from './cloud/CloudBits'
import { editorViewsFor, shownEditorView, type WorkspacePanelView } from '../editorLayout'
import { FlowRunPanel, useWorkspaceFlowRun } from './FlowRunPanel'
import { LineagePanel, useLineageOn } from './LineagePanel'
import { PANEL_SHEET_BELOW, sidebarShows } from '../narrowLayout'
import { hasNote } from '../../../shared/note'
import './editor/editor.css'

/** The fork shortcut as shown in menus. */
export function forkShortcut(platform: string | undefined): string {
  return formatChord('mod+alt+Enter', platform)
}

const STATE_LABEL: Partial<Record<Workspace['state'], PlainKey>> = {
  creating: 'workspaceView.state.creating',
  'setting-up': 'workspaceView.state.settingUp',
  'setup-failed': 'workspaceView.state.setupFailed',
  error: 'workspaceView.state.error',
  history: 'workspaceView.state.history'
}

/** How a workspace state reads as a tag: the shape says it as well as the colour. */
const STATE_TONE: Partial<Record<Workspace['state'], TagTone>> = {
  creating: 'info',
  'setting-up': 'info',
  'setup-failed': 'error',
  error: 'error'
}

/** O19: "Setup · Seed DB" while one of several setup steps runs. */
function setupPill(ws: Workspace, t: RendererT): string | undefined {
  const step = ws.state === 'setting-up' ? runningStep(ws.setupRun) : undefined
  return step && step.total > 1 ? t('setupTab.pill', { step: step.name }) : undefined
}

/** G2 (O5): how many commits the branch has since its merge base, for the Commits tab's badge. Null until read or when it can't be. */
function useCommitCount(workspaceId: string, enabled: boolean, reloadKey: string) {
  const [count, setCount] = useState<{ count: number; more: boolean } | null>(null)
  useEffect(() => {
    if (!enabled) return
    let live = true
    api.branchCommitCount(workspaceId).then(
      (c) => live && setCount(c),
      () => live && setCount(null)
    )
    return () => {
      live = false
    }
  }, [workspaceId, enabled, reloadKey])
  return count
}

function HistoryBanner({ ws }: { ws: Workspace }) {
  const t = useT()
  const title = <strong key="title">{t('workspaceView.history.title')}</strong>
  return (
    <Callout
      banner
      role="status"
      actions={
        <Button size="sm" title={ws.carried ? t('workspaceView.history.activateCarriedTitle') : t('workspaceView.history.activateTitle', { branch: ws.branch })} onClick={() => void attempt(() => api.activateWorkspace(ws.id))}>
          {t('workspaceView.history.activate')}
        </Button>
      }
    >
      {ws.provenance ? t.rich('workspaceView.history.leadImported', { title, machine: ws.provenance.sourceMachine }) : t.rich('workspaceView.history.lead', { title })}
      {ws.carried ? ` ${ws.carried.omitted ? t('workspaceView.history.carriedOmitted', { branch: ws.carried.branch, count: ws.carried.omitted }) : t('workspaceView.history.carried', { branch: ws.carried.branch })}` : ''}
      {ws.variablesToSet?.length ? ` ${t('workspaceView.history.variables', { count: ws.variablesToSet.length, names: ws.variablesToSet.join(', ') })}` : ''}
    </Callout>
  )
}

/** Looks for apps again each time the Open menu opens (it is mounted only while open), so one installed a moment ago shows up. */
function RefreshOpenInApps() {
  useEffect(() => void refreshOpenInApps(true), [])
  return null
}

function OpenMenu({ ws }: { ws: Workspace }) {
  // G4 #14: right-click on Open picks the default app.
  const [defaultMenu, setDefaultMenu] = useState<{ x: number; y: number } | null>(null)
  const t = useT()
  const [menuOpen, setMenuOpen] = useState(false)
  // #14: the default app's icon and name; with none (or one that's gone) the button shows the menu.
  const fallback = useDefaultLabel()

  return (
    <>
      <SplitButton
        menuOpen={menuOpen}
        onMenuOpenChange={setMenuOpen}
        size="sm"
        label={
          <>
            {fallback.id ? <AppIcon id={fallback.id} /> : <Code2 size={13} />} <span className="btn-label">{t('openIn.button')}</span>
          </>
        }
        menuLabel={t('openIn.moreOptions')}
        aria-label={t('openIn.button')}
        // With no default app to run, the button shows the menu instead.
        onClick={() => !openDefault({ folder: wsPath(ws) }) && setMenuOpen(true)}
        onContextMenu={(e) => {
          e.preventDefault()
          setDefaultMenu({ x: e.clientX, y: e.clientY })
        }}
        title={fallback.id ? `${t('openIn.buttonTitle', { app: fallback.name })} · ${t('openIn.setDefault.hint')}` : t('openIn.setDefault.hint')}
      >
        <RefreshOpenInApps />
        {/* Apps only: Copy path and Archive are the workspace's, in the menu its name opens (docs/decisions.md, 2026-11-27: a workspace's actions live there). */}
        <OpenInMenuItems heading={t('openIn.menu.title', { name: ws.name })} target={{ folder: wsPath(ws) }} onDone={() => undefined} shortcut />
      </SplitButton>
      {defaultMenu && <DefaultAppMenu {...defaultMenu} dismiss={() => setDefaultMenu(null)} />}
    </>
  )
}

export function ChatTab({
  session,
  renaming,
  showModel,
  fixed,
  onRenameDone,
  onClose,
  onContextMenu
}: {
  session: Session
  // Several chats are open, so say which model each one is.
  showModel: boolean
  renaming: boolean
  // Archived and read-only (#13): no rename or close.
  fixed?: boolean
  onRenameDone: () => void
  onClose: () => void
  onContextMenu: (x: number, y: number) => void
}) {
  const t = useT()
  const unread = useStore((s) => Boolean(s.unreadSessions[session.id]))
  const waiting = useStore((s) => s.approvals.some((a) => a.sessionId === session.id))
  // Docs/agents.md 7.2: a chat paused at a usage limit says so (and when it resets, when it's known), in the tab's name and tooltip.
  const pausedWord =
    session.lastTurn?.outcome === 'limit' && session.status === 'idle'
      ? session.lastTurn.resetAt
        ? t('usageLimit.paused.title', { time: clockTime(Date.parse(session.lastTurn.resetAt), t.locale) })
        : t('usageLimit.paused.titleUnknown')
      : null
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(session.title ?? '')
  const [usage, setUsage] = useState<WorkspaceUsage | null>(null)
  // Looked up when the pointer arrives, so the tooltip has figures by the time it shows.
  const loadUsage = () => void api.workspaceUsage(session.workspaceId).then(setUsage, () => undefined)
  const tip = [
    session.title || t('workspaceView.tab.newChat'),
    pausedWord,
    showModel && modelTooltip(session.agent, session.model, session.effort, session.fastMode, t),
    usage?.tabs[session.id]?.turns ? t('workspaceView.tab.usageChat', { usage: usageLines(usage.tabs[session.id], formatDuration, t) }) : null,
    usage?.total.turns ? t(usage.total.partial ? 'workspaceView.tab.usageWorkspacePartial' : 'workspaceView.tab.usageWorkspace', { usage: usageLines(usage.total, formatDuration, t) }) : null
  ]
    .filter(Boolean)
    .join('\n')

  useEffect(() => {
    if (!renaming) return
    setTitle(session.title ?? '')
    setEditing(true)
  }, [renaming, session.title])

  const save = () => {
    setEditing(false)
    onRenameDone()
    if (title.trim() !== (session.title ?? '')) void attempt(() => api.updateSession(session.id, { title }))
  }
  const shownTitle = session.title ? (session.forkedFrom ? forkTabTitle(session.title) : session.title) : t('workspaceView.tab.newChat')

  return (
    <Tab
      value={session.id}
      title={tip}
      menuLabel={shownTitle}
      menuDetail={showModel ? compactModelLabel(session.agent, session.model) : undefined}
      onMouseEnter={loadUsage}
      onDoubleClick={() => {
        if (fixed) return
        setTitle(session.title ?? '')
        setEditing(true)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        onContextMenu(e.clientX, e.clientY)
      }}
      editor={
        editing ? (
          <TextInput
            autoFocus
            compact
            className="tab-rename"
            aria-label={t('common.rename')}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save()
              if (e.key === 'Escape') {
                setEditing(false)
                onRenameDone()
              }
            }}
          />
        ) : undefined
      }
      actions={
        !fixed && (
          <IconButton className="tab-close" label={t('workspaceView.tab.close')} onClick={onClose}>
            <X size={11} />
          </IconButton>
        )
      }
    >
      {session.status === 'running' ? (
        <span className="faint"><Spinner size={12} label={t('workspaceView.tab.running')} /></span>
      ) : waiting ? (
        <Status compact tone="warn" label={t('workspaceView.tab.waiting')} />
      ) : session.waitingForSlot ? (
        // Its turn waits for an agent slot (Settings → Advanced): a hollow mark and the word, not a colour.
        <Status compact tone="off" label={t('workspaceView.tab.queued')} />
      ) : pausedWord ? (
        <Status compact tone="info" label={pausedWord} />
      ) : unread ? (
        <Status compact tone="info" label={t('workspaceView.tab.unread')} />
      ) : (
        <AgentIcon agent={session.agent} size={12} />
      )}
      {/* #16: forks are marked with an icon, so the mark survives a long title cut at the tab's width. */}
      {session.forkedFrom && <GitBranch size={11} className="faint tab-fork" aria-label={t('workspaceView.tab.fork')} />}
      {/* #17: a read-only auto reviewer. */}
      <AutoReviewTabMark session={session} />
      <span className="chat-tab-title">{shownTitle}</span>
      {showModel && <span className="tab-model">{compactModelLabel(session.agent, session.model)}</span>}
    </Tab>
  )
}

function TabMenu({
  x,
  y,
  onRename,
  onFork,
  forkHint,
  onSecondOpinion,
  onCopyTranscript,
  onCopyLink,
  onClose,
  onCloseOthers,
  onReopen,
  readOnly,
  dismiss
}: {
  x: number
  y: number
  // Archived and read-only (#13): only copying the transcript.
  readOnly?: boolean
  onRename: () => void
  // Only for Claude Code chats with forking turned on.
  onFork?: () => void
  forkHint: string
  onSecondOpinion: () => void
  onCopyTranscript: (toolOutput: boolean) => void
  // #3: foreman://workspace/<repo>/<workspace>?tab=N for this tab.
  onCopyLink: () => void
  onClose: () => void
  onCloseOthers: () => void
  onReopen: () => void
  dismiss: () => void
}) {
  const t = useT()
  const item = (label: string, action: () => void, hint?: string) => (
    <MenuItem onSelect={action} hint={hint}>
      {label}
    </MenuItem>
  )
  return (
    <ContextMenu x={x} y={y} label={t('workspaceView.tabMenu.label')} onClose={dismiss}>
      {readOnly ? (
        <>
          {item(t('chat.answerMenu.copyMessages'), () => onCopyTranscript(false))}
          {item(t('chat.answerMenu.copyTools'), () => onCopyTranscript(true))}
        </>
      ) : (
        <>
          {item(t('common.rename'), onRename)}
          {onFork && item(t('workspaceView.menu.fork'), onFork, forkHint)}
          {item(t('chat.answerMenu.secondOpinion'), onSecondOpinion)}
          {item(t('chat.answerMenu.copyMessages'), () => onCopyTranscript(false))}
          {item(t('chat.answerMenu.copyTools'), () => onCopyTranscript(true))}
          {item(t('attention.link.copy'), onCopyLink)}
          {item(t('workspaceView.tab.close'), onClose)}
          {item(t('workspaceView.menu.closeOthers'), onCloseOthers)}
          <MenuSeparator />
          {item(t('workspaceView.menu.reopen'), onReopen)}
        </>
      )}
    </ContextMenu>
  )
}

// The side panel's tabs (Three panes and Tiles), or the view the Editor layout's activity bar picked.
type PanelTab = WorkspacePanelView | 'flow' | 'lineage' | 'chat'

/**
 * One workspace. Once opened it stays mounted while another is shown (App), so its terminals keep running and its chats
 * keep their place. While hidden it holds what it read from the snapshot, which every `state` event replaces, so a hidden
 * workspace doesn't re-render on each one: memo skips App's renders, and its chats hold their logs (ChatView). The terminal
 * panel is the exception: it reads the workspace live (LiveBottomPanel), so its terminals and scripts follow it while hidden.
 */
export const WorkspaceView = memo(function WorkspaceView({ workspaceId, hidden }: { workspaceId: string; hidden: boolean }) {
  // The workspace name heads its view; several views stay mounted, so the id is per instance.
  const headingId = useId()
  const ws = useHeldStore((s) => s.snapshot!.workspaces.find((w) => w.id === workspaceId), hidden)
  const allSessions = useHeldStore((s) => s.snapshot!.sessions, hidden)
  const activeId = useActiveSessionId(workspaceId)
  // #22: a Terminal agent tab shown instead of the chat.
  const agentTab = useAgentTabs(workspaceId).active
  const browser = useStore(s => s.browserTabs[workspaceId])
  const browserActive = Boolean(browser?.active)
  const rightPanelOpen = useStore((s) => s.rightPanelOpen)
  const leftPanelOpen = useStore((s) => s.leftPanelOpen)
  const bottomPanelOpen = useStore((s) => s.bottomPanelOpen)
  // A narrow window (narrowLayout.ts): the list asked for beside its rail, and the side panel's sheet open.
  const narrowList = useStore((s) => s.narrowList)
  const panelSheetOpen = useStore((s) => s.panelSheetOpen)
  const windowLayout = useStore((s) => s.snapshot!.settings.windowLayout)
  const storedFocus = useStore((s) => s.workspaceFocus[workspaceId])
  const sidebarSide = useStore((s) => s.snapshot!.settings.sidebarSide ?? 'left')
  const panelSide = useStore((s) => s.snapshot!.settings.sidePanelSide ?? 'right')
  const placement = useStore((s) => s.snapshot!.settings.terminalPlacement ?? 'panel-bottom')
  // Tiles: this workspace was opened full size from its tile.
  const zoomed = useStore((s) => s.snapshot!.settings.windowLayout === 'tiles' && s.tileZoom === workspaceId)
  // Editor: the side panel shows the view the activity bar picked, beside the bar; the chat moves to the far side.
  const editor = useStore((s) => s.snapshot!.settings.windowLayout === 'editor')
  const editorView = useStore((s) => s.editorView)
  const snapshot = useHeldStore((s) => s.snapshot!, hidden)
  const forkToNewTab = useStore((s) => s.snapshot!.settings.forkToNewTab)
  const [openFile, setOpenFile] = useState<string | null>(null)
  const [viewFile, setViewFile] = useState<{ path: string; line?: number } | null>(null)
  const fileRequest = useStore((s) => (s.fileRequest?.workspaceId === workspaceId ? s.fileRequest : null))
  const chatRequest = useStore((s) => s.chatRequest?.workspaceId === workspaceId ? s.chatRequest : null)
  // O5: the Changes panel's source, kept per workspace; the Commits tab, its pick mode and a commit's file in the center.
  const [source, setSource] = useDiffSource(workspaceId)
  const scope = source.scope
  const workingTree = scope === 'all' || scope === 'uncommitted'
  const [picking, setPicking] = useState(false)
  const [commitFile, setCommitFile] = useState<CommitFile | null>(null)
  // A file with unsaved edits asks before this workspace's own tabs replace it. Only these: the workspace stays mounted
  // while another is shown, so switching workspaces loses nothing.
  const leaveFile = (run: () => void) => guardLeave(run, (scope) => scope === `file:${workspaceId}`)
  const [fileDirty, setFileDirty] = useState(false)
  const [commitsReload, setCommitsReload] = useState(0)
  // 'flow': the Flow tab, shown beside the others only while the workspace belongs to a flow run (not in the Editor layout yet).
  // 'lineage': the Lineage tab, shown while Flows are on (Settings → Advanced → Experimental), not in the Editor layout yet either.
  // 'chat': the chat, first in the panel while the terminal or the Flow tab's run is in the middle (O3).
  const [panelTab, setPanelTab] = useState<PanelTab>('changes')
  const flowRun = useWorkspaceFlowRun(workspaceId)
  const lineageOn = useLineageOn()
  // The Editor layout's activity bar holds the tab instead (one for every workspace); asking for one shows the sidebar.
  const showPanelTab = (tab: WorkspacePanelView) => (editor ? showEditorSidebar(tab) : setPanelTab(tab))
  // #19: the Files tab mounts the first time it's opened; Refresh there re-reads its folders.
  const [filesSeen, setFilesSeen] = useState(false)
  const [filesReload, setFilesReload] = useState(0)
  const checksRequest = useStore((s) => (s.checksPanelRequest?.workspaceId === workspaceId ? s.checksPanelRequest : null))
  useEffect(() => {
    if (!checksRequest) return
    if (editor) showEditorSidebar('checks')
    else setPanelTab('checks')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checksRequest])
  const [menu, setMenu] = useState<{ sessionId: string; x: number; y: number } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  // Chats stay mounted once shown so scroll position and drafts survive tab switches.
  const [mounted, setMounted] = useState<string[]>([])
  const t = useT()
  // History only and archived (#13) have no worktree, but their chats can still be read; archived calls nothing else.
  const surfaces = workspaceSurfaces(ws ?? { state: 'creating' })
  const plain = useHeldStore((s) => Boolean(s.snapshot!.repos.find((r) => r.id === ws?.repoId)?.plain), hidden)
  const shownTab = useStore((s) => s.activeSession[workspaceId])
  const sessions = surfaces.archived ? archivedTabs(allSessions, workspaceId, shownTab) : openSessions(snapshot, workspaceId)
  const editorPanel = editor ? shownEditorView(editorView, editorViewsFor(surfaces)) : null
  // O3: the terminal or the Flow tab's run in the middle, kept until put back. The Flow only while there is a run, and not
  // in the Editor layout (no Flow tab there yet); an archived workspace has neither.
  const focus: WorkspaceFocus | undefined = surfaces.archived ? undefined : storedFocus === 'flow' ? (flowRun && !editor ? 'flow' : undefined) : storedFocus === 'terminal' && surfaces.terminal ? 'terminal' : undefined
  const terminalFocus = focus === 'terminal'
  // The chat moves to the side panel's first tab, out of the middle's way; the Editor layout has it beside the files already.
  const chatAside = editor ? undefined : focus
  const [seenAside, setSeenAside] = useState<WorkspaceFocus | undefined>(undefined)
  if (seenAside !== chatAside) {
    setSeenAside(chatAside)
    // Coming in shows the chat; going back shows the Flow tab again if that's what was in the middle.
    if (chatAside && !seenAside) setPanelTab('chat')
    else if (!chatAside && panelTab === 'chat') setPanelTab(seenAside === 'flow' ? 'flow' : 'changes')
  }
  const activeTab: PanelTab =
    editorPanel && editorPanel !== 'workspaces'
      ? editorPanel
      : (panelTab === 'flow' && (!flowRun || focus === 'flow')) || (panelTab === 'lineage' && !lineageOn) || (panelTab === 'chat' && !chatAside)
        ? chatAside
          ? 'chat'
          : 'changes'
        : panelTab
  if (activeTab === 'files' && !filesSeen) setFilesSeen(true)
  const running = allSessions.some((s) => s.workspaceId === workspaceId && s.status === 'running')
  const hasWorktree = surfaces.worktree
  // A folder outside git (Repo.plain): its files are there, but no diff, git status or commits to ask for.
  const hasGit = hasWorktree && !plain
  const hasChat = surfaces.chats
  const { diff, loading, refresh } = useWorkspaceDiff(workspaceId, running, hasGit && !hidden, scope, scope === 'picked' ? source.picked : undefined)
  // O5: the Files tab is the working tree, so it marks All changes whatever the Changes panel's source.
  const treeDiff = useWorkspaceDiff(workspaceId, running, hasGit && !hidden && filesSeen && !workingTree, 'all')
  const git = useGitStatus(workspaceId, hasGit && !hidden, running)
  // Cloud workspaces: the sandbox's status is asked for again while this one is on screen.
  useCloudStatusPoll(ws, !hidden)
  useWakeOnOpen(ws, !hidden)
  // G2 (O5): the Commits tab's count, read again when a turn ends, on Refresh, or when git's own counts move.
  const commitCount = useCommitCount(workspaceId, hasGit && !hidden, `${running}:${commitsReload}:${git.status?.aheadBase ?? ''}:${git.status?.ahead ?? ''}`)

  // A repo that proposes MCP servers this Mac hasn't seen asks once, when its workspace is on screen. Nothing runs from asking.
  const wsState = ws?.state
  const inCloud = Boolean(ws?.cloud)
  useEffect(() => {
    // Repository MCP servers run on this computer, so a cloud workspace's agents don't get them yet (PLAN §10).
    if (hidden || wsState !== 'ready' || inCloud) return
    let live = true
    void api
      .repoMcp(workspaceId)
      .then((view) => live && view.unseen && openMcpConsent(workspaceId))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [hidden, wsState, workspaceId, inCloud])

  // ⌘⌥U toggles uncommitted-only changes; git shortcuts are handled in App.
  useEffect(() => {
    if (hidden) return
    const onKey = (e: KeyboardEvent) => {
      const mod = navigator.userAgent.includes('Mac') ? e.metaKey : e.ctrlKey
      if (mod && e.altKey && e.code === 'KeyU') {
        e.preventDefault()
        if (editor) showEditorSidebar('changes')
        else setPanelTab('changes')
        setSource((s) => ({ ...s, scope: toggleUncommitted(s.scope) }))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [hidden, setSource, editor])

  // In the Editor layout the chat is beside the files, so a file being open doesn't keep it from mounting.
  if (activeId && (editor || (!openFile && !viewFile)) && !mounted.includes(activeId)) setMounted([...mounted, activeId])

  // Palette and review actions can return to a chat while a file is open (the Editor layout shows both already).
  useEffect(() => {
    if (!chatRequest || editor) return
    leaveFile(() => {
      setOpenFile(null)
      setViewFile(null)
      setCommitFile(null)
    })
  }, [chatRequest])

  useEffect(() => {
    if (!browserActive) return
    leaveFile(() => {
      setOpenFile(null)
      setViewFile(null)
      setCommitFile(null)
    })
    // In the Editor layout a Terminal agent tab is beside the browser, not under it.
    if (!editor) showTerminalAgentTab(workspaceId, null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browserActive, browser?.request, workspaceId])

  // Quick open and search ask the workspace to show a file.
  useEffect(() => {
    // A cloud workspace has no folder here for the file viewer to read.
    if (!fileRequest || surfaces.archived || surfaces.cloud) return
    const show = () => {
      setOpenFile(null)
      setCommitFile(null)
      setViewFile({ path: fileRequest.path, line: fileRequest.line })
      selectBrowserTab(workspaceId, false)
    }
    // Another line of the file already open keeps its edits; another file asks first.
    if (viewFile?.path === fileRequest.path && !openFile) show()
    else leaveFile(show)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileRequest])

  const setupLog = surfaces.setupLog
  useEffect(() => {
    if (setupLog) void loadSetupLog(workspaceId)
  }, [workspaceId, setupLog])

  // The side panel's width is shared by all workspaces; the chat column keeps at least 420px.
  const windowWidth = useWindowWidth()
  const container = useRef<HTMLDivElement>(null)
  const [containerWidth, setContainerWidth] = useState(0)
  const hasView = Boolean(ws)
  useEffect(() => {
    const el = container.current
    if (!el) return
    // Hidden workspaces measure 0; keep the last real width.
    const observer = new ResizeObserver(() => el.offsetWidth > 0 && setContainerWidth(el.offsetWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasView])
  // Editor: the side panel shares the width with the files and the chat, so it starts narrower and keeps its own size.
  const panel = usePanelSize(
    editor ? 'editor-side-panel' : 'side-panel',
    editor ? 300 : 380,
    editor ? 240 : 280,
    editor ? Math.min(560, windowWidth * 0.4, (containerWidth || windowWidth) - 360) : Math.min(760, windowWidth * 0.6, (containerWidth || windowWidth) - 420)
  )
  // Terminal heights: in the side panel the changes list keeps room for a few rows; under the chat the chat keeps 300px.
  const windowHeight = useWindowHeight()
  const panelTerminal = usePanelSize('terminal-height', Math.round(windowHeight * 0.5), 120, windowHeight - 240)
  const chatTerminal = usePanelSize('bottom-height', Math.round(windowHeight * 0.35), 120, windowHeight - 320)
  // Editor: the chat's width, shared by all workspaces; the files between it and the side panel keep at least 360px.
  const chatPanel = usePanelSize('editor-chat', 380, 300, Math.min(760, windowWidth * 0.5, (containerWidth || windowWidth) - 360))
  // A narrow window (narrowLayout.ts): the list folded to its rail and, when the chat and the side panel can't sit side
  // by side, the panel as a sheet over the chat. The Editor layout takes neither.
  const folded = !editor && sidebarShows({ windowWidth, windowLayout, leftPanelOpen, narrowList }) === 'rail'
  const asSheet = !editor && (containerWidth || windowWidth) < PANEL_SHEET_BELOW
  const sheetOpen = asSheet && panelSheetOpen && !hidden
  // The workspace on screen tells the store, so the side panel's shortcut opens the sheet; going off screen closes it.
  useEffect(() => {
    if (hidden) return
    setPanelSheet(asSheet)
    return () => setPanelSheet(false)
  }, [hidden, asSheet])
  // The Note bar's editor, opened from its chip in a narrow window.
  const [noteOpen, setNoteOpen] = useState(false)

  // In the middle, the chat's browser tab would be out of view, so the chat shows its chat instead.
  useEffect(() => {
    if (chatAside) selectBrowserTab(workspaceId, false)
  }, [chatAside, workspaceId])

  // O3: the chat (its tabs, bars and body) renders once into a node of its own too, which moves between the middle and the
  // side panel's Chat tab, so putting the terminal or the Flow in the middle never remounts a chat.
  const [chatHost] = useState(() => {
    const el = document.createElement('div')
    el.className = 'chat-host'
    return el
  })
  const placeChat = useCallback((slot: HTMLDivElement | null) => {
    if (slot && chatHost.parentElement !== slot) slot.appendChild(chatHost)
  }, [chatHost])

  // The terminal panel renders once into a node of its own, which moves to wherever the layout puts it,
  // so changing the layout never restarts its terminals.
  const [terminalHost] = useState(() => {
    const el = document.createElement('div')
    el.className = 'bottom-host'
    return el
  })
  const placeTerminal = useCallback((slot: HTMLDivElement | null) => {
    if (slot && terminalHost.parentElement !== slot) slot.appendChild(terminalHost)
  }, [terminalHost])

  // The side panel's content renders once into a node of its own too, which moves between the side panel and its sheet (a
  // narrow window), so opening the sheet never remounts its terminals, the Files tree or the Flow tab's graph.
  const [panelHost] = useState(() => {
    const el = document.createElement('div')
    el.className = 'panel-host'
    return el
  })
  const asideNode = useRef<HTMLElement | null>(null)
  const placeAside = useCallback((aside: HTMLElement | null) => {
    asideNode.current = aside
    if (aside && !panelHost.isConnected) aside.appendChild(panelHost)
  }, [panelHost])
  // Into the sheet while it is open, and back into the side panel when it closes.
  const placeInSheet = useCallback((slot: HTMLDivElement | null) => {
    if (slot) slot.appendChild(panelHost)
    else asideNode.current?.appendChild(panelHost)
  }, [panelHost])

  if (!ws) return null
  const file: DiffFile | undefined = diff?.files.find((f) => f.path === openFile)
  const liveMounted = mounted.filter((id) => sessions.some((s) => s.id === id))

  // The title says where the branch stands, in nouns; the button beside it keeps the verb. Blank while git loads (the
  // Changes list says it's loading), and without git, how many files changed.
  let panelTitle = ''
  if (!hasGit) panelTitle = diff?.files.length ? t('workspaceView.panel.filesChanged', { count: diff.files.length }) : t('workspaceView.panel.noChanges')
  if (git.status) {
    const title = branchTitle(git.status)
    if (title.kind === 'uncommitted') panelTitle = t('workspaceView.panel.title.uncommitted', { count: title.count })
    else if (title.kind === 'behind') panelTitle = t('workspaceView.panel.title.behind', { count: title.count })
    else if (title.kind === 'unpushed') panelTitle = t('workspaceView.panel.title.unpushed', { count: title.count })
    else if (title.kind === 'noPr') panelTitle = t(git.status.scm?.kind === 'gitlab' ? 'workspaceView.panel.title.noMr' : 'workspaceView.panel.title.noPr')
    else if (title.kind === 'committed') panelTitle = t('workspaceView.panel.title.committed')
    else if (title.kind === 'clean') panelTitle = t('workspaceView.panel.noChanges')
    // The pull request's state, beside its number; "Merge when ready" is the button's, so the title says checks run.
    else panelTitle = git.status.primary.action === 'automerge' ? t('workspaceView.panel.title.checksRunning') : git.status.primary.label
  }
  const statusWords = (
    <span className={`panel-status ${git.status?.primary.tone ?? ''}`}>
      {running ? t('workspaceView.panel.working') : panelTitle}
    </span>
  )
  // The pull request is one click away from the moment it exists, not only once it merged.
  const panelStatus = git.status?.pr ? <PrStatus pr={git.status.pr}>{statusWords}</PrStatus> : statusWords

  // Editor: the side panel sits beside the activity bar (on the sidebar's side) and the chat on the other.
  const panelLeft = editor ? sidebarSide !== 'right' : panelSide === 'left'
  // While something is in the middle the side panel holds the chat, so it shows whatever its toggle says.
  // A narrow workspace has it as a sheet instead.
  const panelShown = editor ? leftPanelOpen && editorPanel !== 'workspaces' : !asSheet && (rightPanelOpen || Boolean(chatAside))
  // Three panes and Tiles: the selected tab of the strip, a file or commit shown in the centre, a Terminal agent tab, or
  // the chat. Editor: the strip is two, the files over the middle and the chats over the chat, each with its own selection.
  const browserShown = browserActive && !openFile && !viewFile && !commitFile && (editor || !agentTab)
  const fileTabValue = browserShown ? 'browser' : openFile ? 'file:diff' : viewFile ? 'file:view' : commitFile ? 'file:commit' : ''
  const chatTabValue = agentTab ? agentTabValue(agentTab) : (activeId ?? '')
  const tabValue = fileTabValue || chatTabValue
  // The chat's bars (note, setup hint, reviewer) stay over the chat; in Three panes the browser covers it.
  const chatOnScreen = editor || !browserShown
  // The Note bar folds into the header's Note button; its editor shows under the tab strip while open.
  const noteInHeader = !editor && hasChat && chatOnScreen && ws.state !== 'history' && !surfaces.archived
  // Editor: the terminal is always under the files; with the side panel a sheet (narrow), it moves under the chat.
  const termPlacement = editor || asSheet ? 'below-chat' : placement
  const belowChat = termPlacement === 'below-chat'
  const terminalShown = terminalFocus || (bottomPanelOpen && (belowChat || panelShown))
  // In the middle (O3) the panel moves into the chat's place; the usual slots step aside.
  const terminalDocked = surfaces.terminal && bottomPanelOpen && !terminalFocus
  const mod = modKey(snapshot.platform)
  const keys = (chord: string) => formatChord(chord, snapshot.platform)
  const terminalSlot = (size: PanelSize, edge: 'top' | 'bottom', where: string) => (
    <div className={`bottom-slot ${where}`} ref={placeTerminal} style={size.isDefault ? undefined : { flex: `0 0 ${size.size}px` }}>
      <ResizeHandle panel={size} edge={edge} label={t('workspaceView.resize.terminal')} />
    </div>
  )
  // Editor: the activity bar shows the sidebar again, so the header doesn't. Folded to its rail (narrow), it shows the list.
  const sidebarToggle = (!leftPanelOpen || folded) && !editor && (
    <IconButton size="bar" label={folded ? t('workspaceView.showList', { key: keys('mod+KeyB') }) : t('workspaceView.showSidebar', { key: `${mod}B` })} onClick={toggleLeftPanel}>
      {sidebarSide === 'right' ? <PanelRight size={15} /> : <PanelLeft size={15} />}
    </IconButton>
  )
  // The side panel's toggle; in the Editor layout the right-hand panel is the chat, so it shows and hides that.
  const panelToggle = editor ? (
    <IconButton size="bar" label={t('editorLayout.chat.toggle', { key: keys('mod+alt+KeyB') })} pressed={rightPanelOpen} onClick={toggleRightPanel}>
      {panelLeft ? <PanelRight size={15} /> : <PanelLeft size={15} />}
    </IconButton>
  ) : (
    <IconButton size="bar" label={t('workspaceView.toggleSidePanel', { key: keys('mod+alt+KeyB') })} pressed={rightPanelOpen} onClick={toggleRightPanel}>
      {panelLeft ? <PanelLeft size={15} /> : <PanelRight size={15} />}
    </IconButton>
  )
  // The toggle sits at the header's end nearest the panel it toggles.
  const toggleAtStart = editor ? !panelLeft : panelLeft
  // Narrow: the side panel is a sheet, opened by a button that names it and says how many files changed.
  const changedCount = diff?.files.length ?? 0
  const sheetButton = (
    <Button
      size="sm"
      icon={panelLeft ? <PanelLeft size={13} /> : <PanelRight size={13} />}
      aria-haspopup="dialog"
      aria-expanded={sheetOpen}
      title={t('workspaceView.panelSheet.title', { key: keys('mod+alt+KeyB') })}
      onClick={() => openPanelSheet(true)}
    >
      {t('workspaceView.panel.changes')} {changedCount ? <span className="faint">{changedCount}</span> : null}
    </Button>
  )
  // Picking a file in the sheet shows it in the middle, so the sheet steps aside.
  const leaveSheet = () => {
    if (sheetOpen) openPanelSheet(false)
  }

  const showSession = (id: string) => {
    // In the Editor layout the file stays open beside the chat.
    if (editor) return selectSession(workspaceId, id)
    leaveFile(() => {
      setOpenFile(null)
      setViewFile(null)
      setCommitFile(null)
      selectSession(workspaceId, id)
    })
  }

  const onTab = (id: string) => {
    if (id === 'browser') {
      leaveFile(() => {
        setOpenFile(null)
        setViewFile(null)
        setCommitFile(null)
        if (!editor) showTerminalAgentTab(workspaceId, null)
        if (browser) selectBrowserTab(workspaceId, true)
        else void attempt(() => api.openPreview(workspaceId))
      })
      return
    }
    // Editor: a chat or Terminal agent tab is picked beside the browser, which stays.
    if (!editor) selectBrowserTab(workspaceId, false)
    if (id.startsWith('agent:')) {
      const show = () => showTerminalAgentTab(workspaceId, id.slice('agent:'.length))
      if (editor) show()
      else
        leaveFile(() => {
          setOpenFile(null)
          setViewFile(null)
          setCommitFile(null)
          show()
        })
      return
    }
    // Terminal agent tabs select themselves; only a chat is ours to show.
    if (!sessions.some((s) => s.id === id)) return
    showTerminalAgentTab(workspaceId, null)
    showSession(id)
  }

  // The tab strip's parts: Three panes and Tiles put them in one strip, the Editor layout in two.
  const chatTabs = sessions.map((s) => (
    <ChatTab
      key={s.id}
      session={s}
      renaming={renaming === s.id}
      showModel={sessions.length > 1}
      fixed={surfaces.archived}
      onRenameDone={() => setRenaming(null)}
      onClose={() => void closeChat(workspaceId, s.id)}
      onContextMenu={(x, y) => setMenu({ sessionId: s.id, x, y })}
    />
  ))
  const browserTab = hasWorktree && browser && (
    <Tab value="browser" actions={browser && <IconButton className="tab-close" label={t('browser.close')} onClick={() => closeBrowserTab(workspaceId)}><X size={11} /></IconButton>}>
      <Globe size={12} /><span className="chat-tab-title">{t('browser.tab')}</span>
    </Tab>
  )
  // #22
  const agentTabs = <TerminalAgentTabs workspaceId={workspaceId} covered={!editor && Boolean(openFile || viewFile || commitFile)} />
  const fileTabs = (
    <>
      {viewFile && !openFile && (
        <Tab
          value="file:view"
          actions={
            <IconButton className="tab-close" label={t('workspaceView.closeFile')} onClick={() => leaveFile(() => setViewFile(null))}>
              <X size={11} />
            </IconButton>
          }
        >
          <span className="mono chat-tab-title">{viewFile.path.split('/').pop()}</span>
          {fileDirty && <Status tone="warn" compact label={t('files.viewer.unsaved')} />}
        </Tab>
      )}
      {commitFile && !openFile && !viewFile && (
        <Tab
          value="file:commit"
          actions={
            <IconButton className="tab-close" label={t('workspaceView.closeFile')} onClick={() => setCommitFile(null)}>
              <X size={11} />
            </IconButton>
          }
        >
          <span className="mono chat-tab-title">{commitFile.path.split('/').pop()}</span>
          <span className="mono faint">{commitFile.commit.sha.slice(0, 7)}</span>
        </Tab>
      )}
      {openFile && (
        <Tab
          value="file:diff"
          actions={
            <IconButton className="tab-close" label={t('workspaceView.closeFile')} onClick={() => setOpenFile(null)}>
              <X size={11} />
            </IconButton>
          }
        >
          <span className="mono chat-tab-title">{openFile.split('/').pop()}</span>
        </Tab>
      )}
    </>
  )
  const chatOverflow = { label: t('workspaceView.tabs.all'), count: (count: number) => t('workspaceView.tabs.notShownCount', { count }), notShown: t('workspaceView.tabs.notShown') }
  const previewButton = hasWorktree && !browser && <IconButton label={t('browser.open')} onClick={() => void attempt(() => api.openPreview(workspaceId))}><Globe size={14} /></IconButton>
  const chatButtons = (
    <>
      {hasWorktree && (
        <IconButton className="new-tab" label={t('workspaceView.newChatTitle', { key: keys('mod+KeyT') })} onClick={() => void newChat(workspaceId)}>
          <Plus size={14} />
        </IconButton>
      )}
      {!surfaces.archived && allSessions.some((s) => s.workspaceId === workspaceId && s.closedAt) && (
        <IconButton label={t('workspaceView.reopenTitle', { key: keys('mod+shift+KeyT') })} onClick={() => void reopenChat(workspaceId)}>
          <RotateCcw size={13} />
        </IconButton>
      )}
    </>
  )
  const chatBars = hasChat && chatOnScreen && (
    <>
      {ws.state !== 'history' && (
        <NoteBar workspace={ws} session={sessions.find((s) => s.id === activeId)} readOnly={surfaces.archived} folded={noteInHeader} open={noteInHeader ? noteOpen : undefined} onOpenChange={noteInHeader ? setNoteOpen : undefined} />
      )}
      {!surfaces.archived && <SetupHint workspace={ws} session={sessions.find((s) => s.id === activeId)} />}
      {/* #17: the reviewer tab's running, stopped or stale bar. */}
      <AutoReviewBar workspace={ws} session={sessions.find((s) => s.id === activeId)} />
    </>
  )
  const chats = hasChat ? (
    liveMounted.map((id) => {
      const session = sessions.find((s) => s.id === id)!
      const visible = editor ? !agentTab && id === activeId : (!browserShown || Boolean(browser?.split)) && !openFile && !viewFile && !commitFile && !agentTab && id === activeId
      return (
        <div key={id} className="fill" style={{ display: visible ? undefined : 'none' }}>
          <ChatView session={session} workspace={ws} active={visible && !hidden} hidden={!visible || hidden} />
        </div>
      )
    })
  ) : (
    <div className="fill">
      <div className="center-empty">
        {ws.state === 'error' ? (
          <p className="error-text">{ws.error}</p>
        ) : (
          <p className="muted">
            <Spinner size={14} /> {t('workspaceView.creating', { name: ws.name })}
          </p>
        )}
      </div>
    </div>
  )
  // #22
  const agentBodies = hasChat && <TerminalAgentBodies workspaceId={workspaceId} covered={!editor && Boolean(browserShown || openFile || viewFile || commitFile)} hidden={hidden} />
  const fileViews = (
    <>
      {browser && hasWorktree && <WorkspaceBrowser workspaceId={workspaceId} visible={browserShown && !hidden && !focus} sessions={sessions} activeId={activeId} />}
      {viewFile && !openFile && surfaces.local && (
        <div className="fill">
          <FileViewer workspaceId={workspaceId} workspacePath={wsPath(ws)} path={viewFile.path} line={viewFile.line} hasGit={hasGit} hidden={hidden} onDirtyChange={setFileDirty} />
        </div>
      )}
      {openFile && (
        <div className="fill">
          {file ? (
            <FileDiffView file={file} workspaceId={workspaceId} expandable={workingTree} readonly={!workingTree} commentsHidden={!workingTree} scope={diff?.scope} mergeBase={diff?.mergeBase} />
          ) : (
            <div className="center-empty muted">{t('workspaceView.fileUnchanged')}</div>
          )}
        </div>
      )}
      {commitFile && !openFile && !viewFile && (
        <div className="fill">
          <CommitFileView
            file={commitFile}
            workspaceId={workspaceId}
            branchFile={scope === 'all' ? (diff?.files.find((f) => f.path === commitFile.path) ?? null) : undefined}
            onOpenInAll={() => {
              setSource((s) => ({ ...s, scope: 'all' }))
              showPanelTab('changes')
              setCommitFile(null)
              setOpenFile(commitFile.path)
            }}
          />
        </div>
      )}
    </>
  )

  // The side panel's views, shown as tabs in Three panes and Tiles, or as the one the activity bar picked.
  // The source menu acts on Changes and refresh on the open view, so they sit on that view's own first row (the Editor
  // layout's head row there), never in the tab strip.
  const sourceMenu = activeTab === 'changes' && hasGit && (
    <DiffSourceMenu
      workspaceId={workspaceId}
      choice={source}
      onChange={(next) => setSource((s) => ({ ...s, scope: next }))}
      onPick={() => {
        showPanelTab('commits')
        setPicking(true)
      }}
    />
  )
  const refreshButton = (
    <IconButton
      label={t('common.refresh')}
      onClick={() => {
        void refresh()
        void git.refresh()
        if (activeTab === 'files') setFilesReload((n) => n + 1)
        if (activeTab === 'files' && !workingTree) void treeDiff.refresh()
        if (activeTab === 'commits') setCommitsReload((n) => n + 1)
      }}
      disabled={loading || !hasWorktree}
    >
      {loading ? <Spinner size={13} /> : <RefreshCw size={13} />}
    </IconButton>
  )
  const panelActions = (
    <>
      {sourceMenu}
      {refreshButton}
    </>
  )
  // Three panes and Tiles: on the first row of the view itself.
  const viewActions = editor ? undefined : panelActions
  const noGit = plain && hasWorktree && (
    <div className="panel-empty">
      <Callout tone="info" title={t('workspaceView.noGit.title')}>
        {t('workspaceView.noGit.body')}
      </Callout>
    </div>
  )
  const changesView = noGit || (diff ? (
    <ChangesList
      workspace={ws}
      diff={diff}
      selected={openFile}
      actions={viewActions}
      onOpen={(path) =>
        leaveFile(() => {
          leaveSheet()
          selectBrowserTab(workspaceId, false)
          setViewFile(null)
          setCommitFile(null)
          setOpenFile(path)
        })
      }
      onBackToAll={() => setSource((s) => ({ ...s, scope: 'all' }))}
    />
  ) : (
    // While git loads, the list's first row says so, the spinner in refresh's place.
    hasGit && viewActions && (
      <div className="changes">
        <div className="view-head">
          <span className="faint small">{t('workspaceView.panel.loading')}</span>
          {viewActions}
        </div>
      </div>
    )
  ))
  const commitsView = noGit || (hasGit && (
    <CommitsView
      workspaceId={workspaceId}
      actions={viewActions}
      reloadKey={`${running}:${commitsReload}`}
      selected={commitFile}
      picking={picking}
      picked={source.picked}
      onOpen={(next) =>
        leaveFile(() => {
          leaveSheet()
          selectBrowserTab(workspaceId, false)
          setOpenFile(null)
          setViewFile(null)
          setCommitFile(next)
        })
      }
      onShowUncommitted={() => {
        setSource((s) => ({ ...s, scope: 'uncommitted' }))
        showPanelTab('changes')
      }}
      onPick={setPicking}
      onShowPicked={(shas) => {
        setSource({ scope: 'picked', picked: shas })
        setPicking(false)
        showPanelTab('changes')
      }}
    />
  ))
  const filesView = surfaces.local && filesSeen && (
    <FilesTree
      workspaceId={workspaceId}
      actions={viewActions}
      diff={workingTree ? diff : treeDiff.diff}
      hasGit={hasGit}
      selected={viewFile?.path ?? openFile}
      reloadKey={filesReload}
      onOpen={(path, changed) => {
        const open = () => {
          leaveSheet()
          selectBrowserTab(workspaceId, false)
          // A deleted file isn't on disk any more; its diff is what there is to see.
          setCommitFile(null)
          if (changed?.status === 'deleted') {
            setViewFile(null)
            setOpenFile(path)
          } else {
            setOpenFile(null)
            setViewFile({ path })
          }
        }
        // The file already open keeps its edits; another one asks first.
        if (viewFile?.path === path && !openFile && changed?.status !== 'deleted') open()
        else leaveFile(open)
      }}
    />
  )
  const checksView = noGit || <ChecksView workspaceId={workspaceId} status={git.status} error={git.error} refresh={() => void git.refresh()} shown={!hidden} />
  const panelViewName: Record<PanelTab, string> = {
    chat: t('workspaceView.panel.chat'),
    changes: t('workspaceView.panel.changes'),
    commits: t('commits.tab'),
    files: t('files.tab'),
    checks: t('workspaceView.panel.checks'),
    flow: t('flowRun.panel.tab'),
    lineage: t('lineage.tab')
  }
  const editorGrid = [panelShown && `${panel.size}px`, 'minmax(360px, 1fr)', rightPanelOpen && `${chatPanel.size}px`].filter(Boolean)
  if (!panelLeft) editorGrid.reverse()

  return (
    <div
      ref={container}
      className={`workspace ${panelShown ? 'with-panel' : ''} ${panelLeft ? 'panel-left' : ''} ${editor ? 'editor-arrangement' : ''}`}
      style={{
        display: hidden ? 'none' : undefined,
        gridTemplateColumns: editor
          ? editorGrid.join(' ')
          : panelShown
            ? panelLeft
              ? `${panel.size}px minmax(420px, 1fr)`
              : `minmax(420px, 1fr) ${panel.size}px`
            : undefined
      }}
    >
      <section className="center" aria-labelledby={headingId}>
        <header className="titlebar drag center-header">
          <div className="header-title">
            {sidebarSide === 'left' && sidebarToggle}
            {toggleAtStart && !chatAside && !asSheet && panelToggle}
            {surfaces.cloud ? <Cloud size={14} className="faint" aria-label={t('cloud.glyph')} /> : <Folder size={14} className="faint" />}
            <span className="header-name" id={headingId} role="heading" aria-level={1}>
              <WorkspaceNameMenu ws={ws} purpose={workspacePurpose(ws, allSessions)?.text} sessionId={activeId} surfaces={surfaces} />
            </span>
            {/* A plain folder (Repo.plain) has no branch. */}
            {ws.branch && (
              <code className="header-branch" title={t('workspaceView.createdFrom', { base: ws.baseBranch })}>
                {ws.branch}
              </code>
            )}
            {running && <span className="faint"><Spinner size={13} /></span>}
            {STATE_LABEL[ws.state] && <Tag tone={STATE_TONE[ws.state] ?? 'neutral'}>{setupPill(ws, t) ?? t(STATE_LABEL[ws.state]!)}</Tag>}
            {surfaces.cloud && <CloudPill ws={ws} />}
            {surfaces.archived && (
              <Tag>
                <Archive size={11} /> {t('archivedView.pill')}
              </Tag>
            )}
          </div>
          <div className="header-actions">
            {zoomed && (
              <IconButton size="bar" label={t('tiles.back')} onClick={() => zoomTile(null)}>
                <LayoutGrid size={15} />
              </IconButton>
            )}
            {/* The note for every chat, folded into this button; it opens the Note bar under the tabs. */}
            {noteInHeader && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Pencil size={12} />}
                aria-expanded={noteOpen}
                aria-label={t('noteBar.label')}
                title={noteOpen ? t('noteBar.collapse') : t('noteBar.expand')}
                onClick={() => setNoteOpen(!noteOpen)}
              >
                <span className="btn-label">{t('noteBar.label')}</span>
                {hasNote(ws.note) && <span className="faint">{t('noteBar.revision', { revision: ws.note!.revision })}</span>}
              </Button>
            )}
            {/* Open in opens the computer's apps: the window's alone, not a browser's, and a cloud workspace has no folder here. */}
            {surfaces.local && clientKind === 'window' && <OpenMenu ws={ws} />}
            {surfaces.terminal && (
              <IconButton size="bar" label={t('workspaceView.toggleTerminal', { key: keys('mod+alt+KeyJ') })} pressed={terminalShown} onClick={toggleBottomPanel}>
                <PanelBottom size={15} />
              </IconButton>
            )}
            {focus === 'flow' && (
              <IconButton size="bar" label={t('flowRun.panel.exitFullScreen', { key: keys('mod+shift+KeyK') })} onClick={() => setWorkspaceFocus(workspaceId, null)}>
                <Minimize2 size={15} />
              </IconButton>
            )}
            {asSheet ? sheetButton : !toggleAtStart && !chatAside && panelToggle}
            {sidebarSide === 'right' && sidebarToggle}
          </div>
        </header>

        {ws.transfer && <TransferBanner workspaceId={ws.id} />}
        {surfaces.cloud && <CloudBanner ws={ws} />}
        {ws.state === 'history' && !ws.transfer && <HistoryBanner ws={ws} />}
        {/* docs/ai-employees.md §10: a workspace an AI employee's run made shows its hat and task. */}
        {ws.startedBy?.via === 'employee' && <EmployeeRunBanner ws={ws} />}
        {editor && terminalFocus ? (
          <div className="focus-slot" ref={placeTerminal} />
        ) : editor ? (
          <>
            {hasWorktree && (
              <Tabs className="chat-tabs" variant="chat" value={fileTabValue} onChange={onTab}>
                <TabList label={t('editorLayout.files.label')} end={previewButton || undefined}>
                  {browserTab}
                  {fileTabs}
                </TabList>
              </Tabs>
            )}
            <div className="center-body">
              {fileViews}
              {!browserShown && !openFile && !viewFile && !commitFile && (
                <div className="fill">
                  <div className="center-empty">
                    <div className="editor-empty">
                      <p className="muted">{t('editorLayout.empty')}</p>
                      {hasWorktree && (
                        <div className="editor-empty-actions">
                          <Button size="sm" onClick={() => showEditorSidebar('changes')}>
                            {t('editorLayout.empty.changes')}
                          </Button>
                          {surfaces.local && (
                            <Button size="sm" onClick={() => showEditorSidebar('files')}>
                              {t('editorLayout.empty.files')}
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </>
        ) : chatAside === 'terminal' ? (
          <div className="focus-slot" ref={placeTerminal} />
        ) : chatAside === 'flow' ? (
          <div className="focus-view">
            <FlowRunPanel workspaceId={workspaceId} focused />
          </div>
        ) : (
          <div className="chat-slot" ref={placeChat} />
        )}
        {belowChat && terminalDocked && terminalSlot(chatTerminal, 'top', 'below-chat')}
      </section>

      {/* Hidden rather than unmounted so its terminals keep running. Its content is in panelHost (below), which sits here
          unless the sheet holds it. */}
      <aside ref={placeAside} className={`side-panel ${panel.size < 380 ? 'compact' : ''}`} aria-label={t('workspaceView.panel.label')} style={{ display: panelShown ? undefined : 'none' }}>
        <ResizeHandle panel={panel} edge={panelLeft ? 'right' : 'left'} label={t('workspaceView.resize.side')} />
      </aside>
      {/* Before the chat's portal, so the panel's Chat tab is in place when the chat lays out (O3). */}
      {createPortal(
        surfaces.archived ? (
          <ArchivedPanel workspace={ws} />
        ) : (
          <>
            <header className="titlebar drag panel-header">
              {!running && git.status?.primary.action === 'archive' && git.status.pr ? <MergedStatus pr={git.status.pr} /> : panelStatus}
              <div className="header-actions">
                {hasGit && <GitHeaderActions workspaceId={workspaceId} status={git.status} refresh={() => void git.refresh()} running={running} />}
              </div>
            </header>
            {!running && git.status?.primary.action === 'archive' && git.status.pr?.state === 'MERGED' && <MergedProgress pr={git.status.pr} />}
            {termPlacement === 'panel-top' && terminalDocked && terminalSlot(panelTerminal, 'bottom', 'panel-top')}
            {editor ? (
              // The activity bar is this view's tab strip, so the view says its own name, with the strip's actions beside it.
              <section className="panel-tabs-root" aria-labelledby={`${headingId}-view`}>
                <div className="editor-view-head">
                  <span className="header-name" id={`${headingId}-view`} role="heading" aria-level={2}>
                    {panelViewName[activeTab]} {activeTab === 'changes' && diff?.files.length ? <span className="faint">{diff.files.length}</span> : null}
                  </span>
                  <span className="spacer" />
                  {panelActions}
                </div>
                <div className="panel-changes">
                  {activeTab === 'changes' && changesView}
                  {activeTab === 'commits' && commitsView}
                  {/* #19: kept mounted once opened, so open folders survive switching views. */}
                  <div hidden={activeTab !== 'files'}>{filesView}</div>
                  {activeTab === 'checks' && checksView}
                </div>
              </section>
            ) : (
              <Tabs className="panel-tabs-root" variant="underline" value={activeTab} onChange={(v) => setPanelTab(v as PanelTab)}>
                {/* Tabs only; when they don't fit (Chat, Flow and Lineage at 380px) the last ones fold into +N. */}
                <TabList label={t('workspaceView.panel.tabs')} overflow={{ label: t('workspaceView.panel.allViews'), count: (count) => t('workspaceView.panel.viewsNotShown', { count }), notShown: t('workspaceView.tabs.notShown') }}>
                  {chatAside && <Tab value="chat">{t('workspaceView.panel.chat')}</Tab>}
                  <Tab value="changes" menuLabel={t('workspaceView.panel.changes')} menuDetail={diff?.files.length ? String(diff.files.length) : undefined}>
                    {t('workspaceView.panel.changes')} {diff?.files.length ? <span className="faint">{diff.files.length}</span> : null}
                  </Tab>
                  {hasWorktree && (
                    <Tab value="commits" menuLabel={t('commits.tab')} menuDetail={commitCount?.count ? `${commitCount.count}${commitCount.more ? '+' : ''}` : undefined}>
                      {t('commits.tab')} {commitCount?.count ? <span className="faint">{commitCount.count}{commitCount.more ? '+' : ''}</span> : null}
                    </Tab>
                  )}
                  {surfaces.local && <Tab value="files">{t('files.tab')}</Tab>}
                  <Tab value="checks" menuLabel={t('workspaceView.panel.checks')}>
                    {t('workspaceView.panel.checks')}
                    {git.status?.pr?.checks.some((c) => c.state === 'failure') && <Status compact tone="error" label={t('workspaceView.panel.checksFailing')} />}
                    {git.status?.pr?.checks.some((c) => c.state === 'pending') && <Status compact tone="warn" label={t('workspaceView.panel.checksPending')} />}
                  </Tab>
                  {flowRun && focus !== 'flow' && <Tab value="flow">{t('flowRun.panel.tab')}</Tab>}
                  {lineageOn && <Tab value="lineage">{t('lineage.tab')}</Tab>}
                </TabList>
                <div className={activeTab === 'chat' ? 'panel-changes panel-changes-chat' : 'panel-changes'}>
                  {chatAside && <TabPanel value="chat" keepMounted className="panel-chat" ref={placeChat} />}
                  <TabPanel value="changes">{changesView}</TabPanel>
                  <TabPanel value="commits">{commitsView}</TabPanel>
                  {/* #19: kept mounted once opened, so open folders survive switching tabs. */}
                  <TabPanel value="files" keepMounted>
                    {filesView}
                  </TabPanel>
                  <TabPanel value="checks">{checksView}</TabPanel>
                  {flowRun && focus !== 'flow' && (
                    <TabPanel value="flow">
                      <FlowRunPanel workspaceId={workspaceId} />
                    </TabPanel>
                  )}
                  {lineageOn && (
                    <TabPanel value="lineage">
                      <LineagePanel workspaceId={workspaceId} />
                    </TabPanel>
                  )}
                </div>
              </Tabs>
            )}
            {termPlacement === 'panel-bottom' && terminalDocked && terminalSlot(panelTerminal, 'top', 'panel-bottom')}
          </>
        ),
        panelHost
      )}
      {/* Narrow: the side panel over the chat. Esc, the close button or picking a file closes it. */}
      {sheetOpen && (
        <Sheet className="panel-sheet" title={t('workspaceView.panel.label')} description={`${ws.name} · ${ws.branch}`} closeLabel={t('common.close')} onClose={() => openPanelSheet(false)}>
          <div className="panel-sheet-slot" ref={placeInSheet} />
        </Sheet>
      )}
      {editor && (
        // Hidden rather than unmounted, like the side panel, so the chats keep their place and drafts.
        <aside className={`editor-chat ${panelLeft ? 'edge-left' : 'edge-right'}`} aria-label={t('editorLayout.chat.label')} style={{ display: rightPanelOpen ? undefined : 'none' }}>
          <ResizeHandle panel={chatPanel} edge={panelLeft ? 'left' : 'right'} label={t('editorLayout.chat.resize')} />
          <header className="titlebar drag panel-header">
            <span className="panel-status">{t('editorLayout.chat.label')}</span>
          </header>
          {hasChat && (
            <Tabs className="chat-tabs" variant="chat" value={chatTabValue} onChange={onTab}>
              <TabList label={t('workspaceView.tabs.label')} overflow={chatOverflow} end={chatButtons}>
                {chatTabs}
                {agentTabs}
              </TabList>
            </Tabs>
          )}
          {chatBars}
          <div className="editor-chat-body">
            {chats}
            {agentBodies}
          </div>
        </aside>
      )}
      {createPortal(<LiveBottomPanel workspaceId={workspaceId} visible={!hidden && terminalShown} />, terminalHost)}
      {/* After the slots, so a chat's layout effects run once its node is in place. */}
      {!editor &&
        createPortal(
          <>
            {hasChat && (
              <Tabs className="chat-tabs" variant="chat" value={tabValue} onChange={onTab}>
                {/* Open browser and New chat stay pinned after the tabs, outside the tablist; chats past the edge fold into +N. */}
                <TabList
                  label={t('workspaceView.tabs.label')}
                  overflow={chatOverflow}
                  end={
                    <>
                      {previewButton}
                      {chatButtons}
                    </>
                  }
                >
                  {chatTabs}
                  {browserTab}
                  {agentTabs}
                  {fileTabs}
                </TabList>
              </Tabs>
            )}
            {chatBars}
            <div className={`center-body${browserShown && browser?.split ? ' browser-split' : ''}`}>
              {chats}
              {agentBodies}
              {fileViews}
            </div>
          </>,
          chatHost
        )}

      {menu && (
        <TabMenu
          x={menu.x}
          y={menu.y}
          dismiss={() => setMenu(null)}
          onRename={() => setRenaming(menu.sessionId)}
          onFork={
            forkToNewTab
              ? () => void forkChat(workspaceId, menu.sessionId).then((fork) => fork && showSession(fork.id))
              : undefined
          }
          forkHint={forkShortcut(snapshot.platform)}
          onSecondOpinion={() => openHandOffDialog({ sourceId: menu.sessionId, kind: 'second-opinion' })}
          onCopyTranscript={(toolOutput) => void copyTranscript(menu.sessionId, toolOutput)}
          onCopyLink={() => copyWorkspaceLink(workspaceId, menu.sessionId)}
          onClose={() => void closeChat(workspaceId, menu.sessionId)}
          onCloseOthers={() => {
            for (const s of sessions) if (s.id !== menu.sessionId && s.status !== 'running') void attempt(() => api.closeSession(s.id))
            selectSession(workspaceId, menu.sessionId)
          }}
          onReopen={() => void reopenChat(workspaceId)}
          readOnly={surfaces.archived}
        />
      )}
    </div>
  )
})

/**
 * The terminal panel, reading its workspace from the store itself rather than from the (possibly hidden, so held) view:
 * terminals, run scripts and the Setup tab react to the workspace's state whether or not it is on screen.
 */
function LiveBottomPanel({ workspaceId, visible }: { workspaceId: string; visible: boolean }) {
  const ws = useStore((s) => s.snapshot!.workspaces.find((w) => w.id === workspaceId))
  if (!ws || !workspaceSurfaces(ws).terminal) return null
  return <BottomPanel workspace={ws} visible={visible} />
}

/**
 * The workspace's name in the header, and the menu it opens: copy the branch or the folder's path, Compare, Hand to
 * Priya, Export, Hand off (once a computer is paired), the browser agents use, and Archive, each saying what it does.
 * The actions that used to be buttons beside the name live here, so the name and branch keep their width.
 */
// `purpose`: what the sidebar calls it; the generated name heads the menu. From the view, so a hidden one holds it too.
function WorkspaceNameMenu({ ws, purpose, sessionId, surfaces }: { ws: Workspace; purpose?: string; sessionId?: string; surfaces: WorkspaceSurfaces }) {
  const t = useT()
  const plain = useStore((s) => Boolean(s.snapshot!.repos.find((r) => r.id === ws.repoId)?.plain))
  const reason = useStoreMemo((s) => [ws, s.snapshot!.sessions, t, plain], ([w, sessions, tr, p]) => compareBlockFor(w, sessions, tr, p))
  const paired = useStore((s) => (s.snapshot!.pairedDevices?.length ?? 0) > 0)
  const browserOn = useStore((s) => Boolean(s.snapshot!.settings.browserControl))
  const pm = useHandToPm(ws.id)
  const branch = ws.branch
  const copy = (text: string) => void attempt(() => navigator.clipboard.writeText(text))
  // Compare, Hand to Priya, hand-off and the browser need a folder on this computer; a cloud workspace has none.
  const toPm = surfaces.local && pm
  // Export writes a file on the computer: the window's alone, not a browser's.
  const exportable = surfaces.exportable && clientKind === 'window'
  // Hand off moves it to another paired computer, so it waits until there is one.
  const handOff = surfaces.local && !ws.transfer && paired
  const groups = [
    // The row's own actions (pin, unread, labels, status, later) here too, not only on a right-click of the row.
    ws.state !== 'archived' && (
      <MenuGroup label={ws.name}>
        <WorkspaceStateItems ws={ws} />
      </MenuGroup>
    ),
    (branch || surfaces.local) && (
      <>
        {branch && (
          <MenuItem icon={<GitBranch size={14} />} description={t('workspaceView.createdFrom', { base: ws.baseBranch })} onSelect={() => copy(branch)}>
            {t('workspaceView.copyBranch')}
          </MenuItem>
        )}
        {surfaces.local && (
          <MenuItem icon={<Copy size={14} />} onSelect={() => copy(wsPath(ws))}>
            {t('openIn.copyPath')}
          </MenuItem>
        )}
      </>
    ),
    surfaces.local && (
      <>
        <MenuItem icon={<Users size={14} />} disabled={Boolean(reason) || !sessionId} reason={reason ?? undefined} description={reason ? undefined : t('workspaceView.compare.title')} onSelect={() => openCompareDialog({ workspaceId: ws.id, sessionId })}>
          {t('workspaceView.compare.label')}
        </MenuItem>
        {toPm && (
          <MenuItem icon={<Rocket size={14} />} description={t('projects.hand.menu', { name: toPm.name })} onSelect={() => openHandToPm(ws.id)}>
            {t('projects.hand.label2', { name: toPm.name })}
          </MenuItem>
        )}
      </>
    ),
    (exportable || handOff) && (
      <>
        {exportable && (
          <MenuItem icon={<Upload size={14} />} description={t('workspaceView.export.title')} onSelect={() => openExportDialog(ws.id)}>
            {t('workspaceView.export.label')}
          </MenuItem>
        )}
        {handOff && (
          <MenuItem icon={<ArrowRightLeft size={14} />} description={t('workspaceView.handOff.title')} onSelect={() => openHandOffTo({ workspaceId: ws.id })}>
            {t('workspaceView.handOff.label')}
          </MenuItem>
        )}
      </>
    ),
    // A sandbox workspace keeps the local items where people look for them, off, saying why (they need a folder here).
    surfaces.cloud && !surfaces.archived && (
      <>
        <MenuItem icon={<Users size={14} />} disabled reason={t('palette.cloud.detail')}>
          {t('workspaceView.compare.label')}
        </MenuItem>
        {clientKind === 'window' && (
          <MenuItem icon={<Upload size={14} />} disabled reason={t('palette.cloud.detail')}>
            {t('workspaceView.export.label')}
          </MenuItem>
        )}
      </>
    ),
    surfaces.local && browserOn && <BrowserMenuItems ws={ws} />,
    !surfaces.archived && (
      <MenuItem variant="danger" icon={<Archive size={14} />} onSelect={() => openArchiveDialog(ws.id)}>
        {t('workspaceView.archive')}
      </MenuItem>
    )
  ].filter(Boolean)
  if (!groups.length) return <span className="header-name-text">{purpose ?? ws.name}</span>
  return (
    <MenuButton
      look="ghost"
      portal
      placement="bottom-start"
      label={purpose ?? ws.name}
      className="header-name-menu"
      triggerClassName="header-name-trigger"
      trigger={
        <>
          <span className="header-name-text">{purpose ?? ws.name}</span>
          <ChevronDown size={13} aria-hidden />
        </>
      }
    >
      {groups.map((group, i) => (
        <Fragment key={i}>
          {i > 0 && <MenuSeparator />}
          {group}
        </Fragment>
      ))}
    </MenuButton>
  )
}
