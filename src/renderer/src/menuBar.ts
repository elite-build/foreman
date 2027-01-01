// The menu bar's page side (shared/menuBar.ts, main/menuBar.ts; docs/decisions.md, 2026-11-30).
//
// A clicked menu item arrives as a `menu-command` event, and runs as its key would: a dispatched registry entry through
// the same matching the keydown takes (so ⌘W closes the browser tab when one shows, as the key does), and a key a
// component handles itself (⌘F, ⌘S) as that key, pressed on whatever has focus. A command with no key runs from the
// table below. After anything changes, main hears which commands apply, so the menus grey the rest.
import { useEffect } from 'react'
import { MENU_ACTIONS, menuCommandIds, type MenuActionId, type MenuCommandId, type MenuState } from '../../shared/menuBar'
import { snapshotInSpace } from '../../shared/organizations'
import { chordsOf, expandChord, isShortcutId, platformOf, resolveChord, SHORTCUT_KEYS, type Platform, type ShortcutId } from '../../shared/shortcutKeys'
import { wsPath } from '../../shared/workspacePath'
import { matchShortcut, SHORTCUTS, type ChordEvent, type ShortcutActions, type ShortcutContext } from './shortcuts'
import { workView } from './sidebarModes'
import {
  activeSessionId,
  addRepository,
  api,
  applyLinkRoute,
  attempt,
  bridge,
  clientKind,
  getState,
  openAddRepoDialog,
  openArchiveDialog,
  openAutomations,
  openExportDialog,
  openHandOffDialog,
  openImportDialog,
  runChecks,
  startTour,
  subscribeLive
} from './store'
import { sidebarOrder } from './triage'

type State = ReturnType<typeof getState>

/** What a registry entry sees: the selected workspace (unless archived), its open chat, the sidebar's order. App.tsx's keydowns use it too. */
export function shortcutContext(event: ChordEvent, actions: ShortcutActions, state: State = getState()): ShortcutContext | undefined {
  const { snapshot } = state
  if (!snapshot) return undefined
  const ws = snapshot.workspaces.find((w) => w.id === state.selectedWorkspaceId && w.state !== 'archived')
  const sessionId = ws ? activeSessionId(state, ws.id) : undefined
  return {
    event,
    state,
    snapshot,
    platform: platformOf(snapshot.platform),
    ws,
    session: snapshot.sessions.find((s) => s.id === sessionId),
    // The sidebar's own order: the space it shows (docs/ai-employees.md §3), as Work lists it (its rows' Ctrl+1–9),
    // whichever mode is picked.
    order: () => sidebarOrder({ ...state, snapshot: snapshotInSpace(snapshot, state.space) }, workView(state.sidebarView)),
    actions
  }
}

/** A chord as the keydown it stands for (a digit range as its first digit). */
export function chordEvent(chord: string, platform: Platform, target: EventTarget | null = null): ChordEvent {
  const r = resolveChord(chord, platform)
  return { code: r.codes[0] ?? '', ctrlKey: r.ctrl, metaKey: r.meta, altKey: r.alt, shiftKey: r.shift, target }
}

/** The key a KeyboardEvent carries for a code, near enough for listeners that read `key` (Escape, letters). */
function keyOf(code: string, shift: boolean): string {
  const letter = /^Key([A-Z])$/.exec(code)?.[1]
  if (letter) return shift ? letter : letter.toLowerCase()
  return /^Digit(\d)$/.exec(code)?.[1] ?? code
}

const notHistory = (c: ShortcutContext) => Boolean(c.ws && c.ws.state !== 'history')
const onDisk = (c: ShortcutContext) => notHistory(c) && !c.ws!.cloud
// Git commands need a repository: a folder added without git (Repo.plain) has none.
const hasGit = (c: ShortcutContext) => notHistory(c) && !c.snapshot.repos.find((r) => r.id === c.ws!.repoId)?.plain
// The pull request this workspace checked out, or the one last seen for its branch (one Foreman opened).
const hasPr = (c: ShortcutContext) => hasGit(c) && Boolean(c.ws!.pullRequest || c.ws!.prInfo)

/** The commands with no key: when each applies and what it does (as the palette's rows do, Overlays.tsx). */
const ACTIONS: Record<MenuActionId, { applies: (c: ShortcutContext) => boolean; run: (c: ShortcutContext) => void }> = {
  'repo.add': { applies: () => true, run: () => void addRepository() },
  'repo.clone': { applies: () => true, run: () => openAddRepoDialog('clone') },
  // A .foreman file is picked on the computer: the window's alone.
  'workspace.import': { applies: (c) => clientKind === 'window' && c.snapshot.repos.length > 0, run: () => openImportDialog() },
  'workspace.export': { applies: (c) => clientKind === 'window' && Boolean(c.ws) && !c.ws!.cloud, run: (c) => openExportDialog(c.ws!.id) },
  'workspace.archive': { applies: (c) => Boolean(c.ws), run: (c) => openArchiveDialog(c.ws!.id) },
  'git.create-draft-pr': { applies: (c) => hasGit(c) && !hasPr(c), run: (c) => c.actions.runGit(c.ws!.id, 'create-draft-pr') },
  'checks.run': {
    applies: (c) => notHistory(c) && Boolean(c.snapshot.repoSettings[c.ws!.repoId]?.values.checks.length) && !c.ws!.checks?.running,
    run: (c) => void runChecks(c.ws!.id)
  },
  'git.resolve-conflicts': { applies: hasGit, run: (c) => c.actions.runGit(c.ws!.id, 'resolve-conflicts') },
  'workspace.openEditor': { applies: onDisk, run: (c) => void attempt(() => api.openInEditor(wsPath(c.ws!))) },
  'workspace.reveal': { applies: onDisk, run: (c) => void attempt(() => api.openPath(wsPath(c.ws!))) },
  'chat.secondOpinion': { applies: (c) => notHistory(c) && Boolean(c.session), run: (c) => openHandOffDialog({ sourceId: c.session!.id, kind: 'second-opinion' }) },
  'go.home': { applies: () => true, run: () => applyLinkRoute({ kind: 'home' }) },
  'go.automations': { applies: () => true, run: () => openAutomations() },
  'help.tour': { applies: () => true, run: () => startTour() }
}

/**
 * Keys a component handles itself (the registry documents them): when the menu offers them. The key itself does nothing
 * where these are false, so neither does the item.
 */
const HANDLED: Partial<Record<ShortcutId, (c: ShortcutContext) => boolean>> = {
  // The chat's find bar, or the terminal's when one has focus.
  'chat.find': (c) => Boolean(c.ws),
  'chat.findNext': (c) => Boolean(c.ws && c.session),
  'changes.uncommitted': notHistory,
  // The file viewer's: an item a click on which, with no file open, does nothing, as the key does.
  'file.edit': (c) => Boolean(c.ws),
  'file.save': (c) => Boolean(c.ws)
}

/** Narrower than the key's own `when`, where the menu can tell the command would only fail or do nothing. */
const ALSO: Partial<Record<ShortcutId, (c: ShortcutContext) => boolean>> = {
  'workspace.prevNext': (c) => c.order().length > 1,
  'workspace.nextAttention': (c) => c.snapshot.sessions.some((s) => !s.closedAt && s.id !== c.session?.id && (c.state.unreadSessions[s.id] || c.state.approvals.some((a) => a.sessionId === s.id))),
  'git.create-pr': (c) => hasGit(c) && !hasPr(c),
  'git.open-pr': hasPr,
  'git.merge': hasPr,
  'git.commit-and-push': hasGit,
  'git.pull': hasGit,
  'git.fix-errors': hasGit,
  'git.review': hasGit
}

function applies(id: MenuCommandId, c: ShortcutContext): boolean {
  if (!isShortcutId(id)) return ACTIONS[id].applies(c)
  const entry = SHORTCUTS.find((e) => e.id === id)
  if (!entry) return false
  if (!entry.run) return HANDLED[id]?.(c) ?? false
  return (!entry.when || entry.when(c)) && (ALSO[id]?.(c) ?? true)
}

/** Neither keys nor menu commands run while the New workspace dialog or the tour has the window (App.tsx's dispatcher). */
const blocked = (state: State) => Boolean(state.newWorkspaceRepo || state.tour)

/** What main's menus should grey, tick and list now. */
export function menuState(actions: ShortcutActions, state: State = getState()): MenuState {
  const c = state.snapshot && shortcutContext(chordEvent('', 'win'), actions, state)
  if (!c) return { enabled: [], checked: [], workspaces: [], selectedWorkspaceId: null }
  const checked: string[] = []
  if (state.leftPanelOpen) checked.push('panel.left')
  if (state.railNames) checked.push('rail.names')
  if (state.rightPanelOpen) checked.push('panel.right')
  if (state.bottomPanelOpen) checked.push('panel.bottom')
  if (c.snapshot.settings.expandToolCalls) checked.push('chat.toolCalls')
  return {
    enabled: blocked(state) ? [] : menuCommandIds().filter((id) => applies(id, c)),
    checked,
    workspaces: c
      .order()
      .slice(0, 9)
      .map((w) => ({ id: w.id, name: w.name })),
    selectedWorkspaceId: c.ws?.id ?? null
  }
}

/** A menu item was clicked: run its command as its key would, or from the table for one with no key. */
export function runMenuCommand(id: string, chord: string | undefined, actions: ShortcutActions): void {
  const state = getState()
  if (!state.snapshot || blocked(state)) return
  const platform = platformOf(state.snapshot.platform)
  if ((MENU_ACTIONS as readonly string[]).includes(id)) {
    const c = shortcutContext(chordEvent('', platform), actions, state)
    const action = ACTIONS[id as MenuActionId]
    if (c && action.applies(c)) action.run(c)
    return
  }
  if (!isShortcutId(id)) return
  // Only one of the entry's own chords: anything else isn't this command's key.
  const own = chordsOf(SHORTCUT_KEYS[id][platform]).flatMap(expandChord)
  const key = chord === undefined ? own[0] : own.find((c) => c === chord)
  if (!key) return
  const entry = SHORTCUTS.find((e) => e.id === id)
  if (entry?.run) {
    // No target: a menu command works wherever focus is (a terminal keeps Ctrl+O and F6 from the keys, not from the menu).
    const event = chordEvent(key, platform)
    const ctx = shortcutContext(event, actions, state)
    const match = ctx && matchShortcut(event, platform, { ctx })
    if (ctx && match) match.run(ctx)
    return
  }
  // A component's own key (the find bar, the file viewer, Changes): pressed where focus is, as the keyboard would.
  const event = chordEvent(key, platform)
  const target = document.activeElement ?? document.body
  target.dispatchEvent(
    new KeyboardEvent('keydown', {
      code: event.code,
      key: keyOf(event.code, event.shiftKey),
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      bubbles: true,
      cancelable: true
    })
  )
}

/** App.tsx: runs clicked menu commands, and keeps main's menus in step with the window. The desktop window only. */
export function useMenuBar(actions: ShortcutActions): void {
  useEffect(() => {
    if (clientKind !== 'window') return
    let sent = ''
    let timer: ReturnType<typeof setTimeout> | undefined
    const send = () => {
      timer = undefined
      const next = menuState(actions)
      const json = JSON.stringify(next)
      if (json === sent) return
      sent = json
      bridge.send.setMenuState(next)
    }
    // Many store changes come at once (a snapshot, a run of chat items): the menus hear the result once.
    const schedule = () => {
      timer ??= setTimeout(send, 50)
    }
    const offStore = subscribeLive(schedule)
    const offEvents = bridge.onEvent((event) => {
      if (event.type === 'menu-command') runMenuCommand(event.id, event.chord, actions)
    })
    schedule()
    return () => {
      offStore()
      offEvents()
      if (timer) clearTimeout(timer)
    }
  }, [actions])
}
