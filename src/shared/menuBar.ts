// The menu bar's app commands (docs/decisions.md, 2026-11-30: every command is in the native menu bar).
//
// One table, read on both sides. Main builds the native menus from it (main/menuBar.ts), with each command's key from
// shared/shortcutKeys.ts beside it. The renderer runs a clicked command and says which ones apply right now
// (renderer/src/menuBar.ts). A command with a key is a shortcut registry id, and a click does what that key does; one
// without a key is a MENU_ACTIONS id. The Edit, View and Window roles (undo, zoom, minimize…) are main's alone.
import type { PlainKey } from './i18n'
import { isShortcutId, type Platform, type ShortcutId } from './shortcutKeys'

/** Commands with no key, which only a menu item (and the palette) reaches. */
export const MENU_ACTIONS = [
  'repo.add',
  'repo.clone',
  'workspace.import',
  'workspace.export',
  'workspace.archive',
  'git.create-draft-pr',
  'checks.run',
  'git.resolve-conflicts',
  'workspace.openEditor',
  'workspace.reveal',
  'chat.secondOpinion',
  'go.home',
  'go.automations',
  'help.tour'
] as const

export type MenuActionId = (typeof MENU_ACTIONS)[number]
export type MenuCommandId = ShortcutId | MenuActionId

export function isMenuCommandId(id: string): id is MenuCommandId {
  return isShortcutId(id) || (MENU_ACTIONS as readonly string[]).includes(id)
}

export type MenuItemSpec =
  | {
      id: MenuCommandId
      label: PlainKey
      /** Which of the entry's chords (' / ' alternatives) this item shows and presses; the first by default. */
      chord?: number
      /** A checkbox item: ticked while the renderer lists it in MenuState.checked. */
      check?: boolean
      only?: Platform
    }
  | { separator: true }
  /** Go: the sidebar's first nine workspaces, each with its ⌘1–9 (workspace.switch). */
  | { list: 'workspaces' }
  /** Chat › Loadout: one item per chord of loadout.use. */
  | { list: 'loadouts'; label: PlainKey }

export type MenuName = 'file' | 'edit' | 'view' | 'go' | 'workspace' | 'chat' | 'help'

const sep = { separator: true } as const

/** The app's commands per menu, in order. Main puts the roles and Settings… around them. */
export const MENU_BAR: Record<MenuName, readonly MenuItemSpec[]> = {
  file: [
    { id: 'workspace.new', label: 'menu.file.newWorkspace' },
    { id: 'chat.new', label: 'menu.file.newChat' },
    { id: 'new.list', label: 'menu.file.makeNew' },
    sep,
    { id: 'repo.add', label: 'menu.file.addRepository' },
    { id: 'repo.clone', label: 'menu.file.clone' },
    { id: 'workspace.import', label: 'menu.file.import' },
    sep,
    { id: 'file.quickOpen', label: 'menu.file.openFile' },
    { id: 'openIn.toggle', label: 'menu.file.openIn' },
    { id: 'file.save', label: 'menu.file.save' },
    sep,
    { id: 'chat.close', label: 'menu.file.closeChat' },
    { id: 'chat.reopen', label: 'menu.file.reopenChat' },
    sep,
    { id: 'workspace.export', label: 'menu.file.export' },
    { id: 'workspace.archive', label: 'menu.file.archive' }
  ],
  edit: [
    { id: 'chat.find', label: 'menu.edit.find' },
    { id: 'chat.findNext', chord: 0, label: 'menu.edit.findNext' },
    { id: 'chat.findNext', chord: 1, label: 'menu.edit.findPrevious' },
    { id: 'search.open', label: 'menu.edit.search' },
    sep,
    { id: 'file.edit', label: 'menu.edit.editFile' }
  ],
  view: [
    { id: 'palette.toggle', label: 'menu.view.palette' },
    sep,
    { id: 'panel.left', label: 'menu.view.sidebar', check: true },
    { id: 'rail.names', label: 'menu.view.railNames', check: true },
    { id: 'panel.right', label: 'menu.view.sidePanel', check: true },
    { id: 'panel.bottom', label: 'menu.view.terminalPanel', check: true },
    { id: 'chat.toolCalls', label: 'menu.view.toolCalls', check: true },
    sep,
    { id: 'zen.toggle', label: 'menu.view.zen' },
    { id: 'terminal.fullscreen', label: 'menu.view.terminalFullScreen' },
    { id: 'flow.fullscreen', label: 'menu.view.flowFullScreen' },
    sep,
    { id: 'theme.toggle', label: 'menu.view.theme' }
  ],
  go: [
    { id: 'go.home', label: 'menu.go.home' },
    { id: 'go.automations', label: 'menu.go.automations' },
    { id: 'assistant.toggle', label: 'menu.go.assistant' },
    sep,
    { id: 'workspace.nextAttention', label: 'menu.go.nextNeedsYou' },
    { id: 'chat.needsMe', label: 'menu.go.needsMe' },
    { id: 'approval.focus', label: 'menu.go.decision' },
    sep,
    { id: 'workspace.prevNext', chord: 0, label: 'menu.go.previousWorkspace' },
    { id: 'workspace.prevNext', chord: 1, label: 'menu.go.nextWorkspace' },
    { list: 'workspaces' }
  ],
  workspace: [
    { id: 'workspace.run', label: 'menu.workspace.run' },
    { id: 'workspace.preview', label: 'menu.workspace.preview' },
    { id: 'changes.uncommitted', label: 'menu.workspace.uncommitted' },
    sep,
    { id: 'git.commit-and-push', label: 'menu.workspace.commitAndPush' },
    { id: 'git.pull', label: 'menu.workspace.pull' },
    { id: 'git.create-pr', label: 'menu.workspace.createPr' },
    { id: 'git.create-draft-pr', label: 'menu.workspace.createDraftPr' },
    { id: 'git.open-pr', label: 'menu.workspace.openPr' },
    { id: 'git.merge', label: 'menu.workspace.merge' },
    sep,
    { id: 'git.review', label: 'menu.workspace.review' },
    { id: 'checks.run', label: 'menu.workspace.runChecks' },
    { id: 'git.fix-errors', label: 'menu.workspace.fixChecks' },
    { id: 'git.resolve-conflicts', label: 'menu.workspace.resolveConflicts' },
    sep,
    { id: 'workspace.openEditor', label: 'menu.workspace.openEditor' },
    { id: 'workspace.reveal', label: 'menu.workspace.revealFinder', only: 'mac' },
    { id: 'workspace.reveal', label: 'menu.workspace.revealExplorer', only: 'win' }
  ],
  chat: [
    { id: 'composer.focus', label: 'menu.chat.focus' },
    { id: 'picker.toggle', label: 'menu.chat.picker' },
    { id: 'effort.cycle', label: 'menu.chat.effort' },
    { id: 'fast.toggle', label: 'menu.chat.fast' },
    { list: 'loadouts', label: 'menu.chat.loadout' },
    sep,
    { id: 'attach.files', label: 'menu.chat.attach' },
    { id: 'templates.toggle', label: 'menu.chat.templates' },
    { id: 'assistant.ask', label: 'menu.chat.ask' },
    sep,
    { id: 'agent.cancel', label: 'menu.chat.stop' },
    { id: 'chat.fork', label: 'menu.chat.fork' },
    { id: 'chat.secondOpinion', label: 'menu.chat.secondOpinion' },
    sep,
    { id: 'chat.latestReply', label: 'menu.chat.latestReply' },
    { id: 'chat.previousTurn', label: 'menu.chat.previousTurn' }
  ],
  help: [{ id: 'help.tour', label: 'tour.label' }, { id: 'shortcuts.help', label: 'menu.help.shortcuts' }, sep, { id: 'report.problem', label: 'report.command' }]
}

/** Settings… sits in the macOS app menu and at the foot of File on Windows. */
export const SETTINGS_ITEM = { id: 'settings.toggle', label: 'menu.settings' } as const satisfies MenuItemSpec

/** Every command id the menus name, Settings included. */
export function menuCommandIds(): MenuCommandId[] {
  const ids = new Set<MenuCommandId>([SETTINGS_ITEM.id, 'workspace.switch', 'loadout.use'])
  for (const items of Object.values(MENU_BAR)) for (const item of items) if ('id' in item) ids.add(item.id)
  return [...ids]
}

/**
 * What the window tells main after anything that changes it (renderer/src/menuBar.ts), so the menus grey what doesn't
 * apply. Until a window has said, every command is enabled.
 */
export interface MenuState {
  /** The command ids that would do something now. */
  enabled: string[]
  /** Checkbox items that are on (View's panels, expanded tool calls). */
  checked: string[]
  /** The sidebar's first nine workspaces, in its order, for Go's ⌘1–9. */
  workspaces: { id: string; name: string }[]
  selectedWorkspaceId: string | null
}

/** A state message as received over IPC: only what the shape allows, bounded, or null for anything else. */
export function menuStateOf(raw: unknown): MenuState | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= 80).slice(0, 200) : [])
  const workspaces = Array.isArray(r.workspaces)
    ? r.workspaces
        .filter((w): w is { id: string; name: string } => Boolean(w) && typeof (w as { id?: unknown }).id === 'string' && typeof (w as { name?: unknown }).name === 'string')
        .slice(0, 9)
        .map((w) => ({ id: w.id, name: w.name.slice(0, 120) }))
    : []
  return { enabled: ids(r.enabled), checked: ids(r.checked), workspaces, selectedWorkspaceId: typeof r.selectedWorkspaceId === 'string' ? r.selectedWorkspaceId : null }
}
