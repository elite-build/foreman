// Every keyboard binding's chords, by registry id, and the chord syntax they're written in.
//
// Two readers: the renderer's shortcut registry (renderer/src/shortcuts.ts), which dispatches and documents them, and
// the menu bar (shared/menuBar.ts, main/menuBar.ts), which shows each one beside its command. A binding is changed here
// and nowhere else; tests/menuBar.test.ts checks that each registry entry uses its own row.
//
// Chords are strings like 'mod+alt+PageUp' or 'mod+shift+Enter': modifiers (`mod`, `ctrl`, `alt`, `shift`, `meta`)
// joined with '+', then a KeyboardEvent.code ('KeyK', 'Slash', 'Digit1', 'Enter'). A single printable character
// ('n', ']', '.') is accepted as shorthand for its code. `mod` is Cmd on macOS and Ctrl elsewhere; `ctrl` is the literal
// Control key on both. A key may be a digit range ('Digit1-9'). Several chords for one action are separated by ' / '.

export type Platform = 'mac' | 'win'
/** Accepts what `snapshot.platform` holds ('darwin', 'win32', 'linux') as well as 'mac' and 'win'. */
export function platformOf(platform: string | undefined): Platform {
  return platform === 'darwin' || platform === 'mac' ? 'mac' : 'win'
}

export interface ShortcutKeys {
  mac: string
  win: string
}

const k = (mac: string, win: string = mac): ShortcutKeys => ({ mac, win })

/** By registry id, in the registry's order. Empty for a gesture (the help sheet shows words instead). */
export const SHORTCUT_KEYS = {
  // ---- General ----
  'palette.toggle': k('mod+KeyK'),
  'settings.toggle': k('mod+Comma'),
  'theme.toggle': k('mod+alt+KeyT'),
  'panel.left': k('mod+KeyB'),
  'rail.names': k('mod+shift+Backslash'),
  'panel.right': k('mod+alt+KeyB'),
  'panel.bottom': k('mod+alt+KeyJ'),
  'zen.toggle': k('mod+Period'),
  // ⌘O on macOS; Ctrl+Shift+O elsewhere, because Ctrl+O is the tool-call toggle (same rule as isOpenInKey).
  'openIn.toggle': k('mod+KeyO', 'ctrl+shift+KeyO'),
  'assistant.toggle': k('mod+shift+KeyA'),
  // Ctrl+Alt+Space on Windows is not a screen reader's key.
  'assistant.ask': k('mod+alt+KeyK', 'ctrl+alt+Space'),
  'stt.pushToTalk': k('mod+alt+KeyV'),
  'shortcuts.help': k('mod+alt+Slash'),
  'report.problem': k('mod+alt+KeyR'),
  // ---- Workspaces ----
  'workspace.new': k('mod+KeyN'),
  'new.list': k('mod+shift+KeyN'),
  'workspace.switch': k('mod+Digit1-9'),
  // Was mod+alt+ArrowUp / ArrowDown, which NVDA and JAWS use for table navigation on Windows.
  'workspace.prevNext': k('mod+alt+PageUp / mod+alt+PageDown'),
  'workspace.nextAttention': k('mod+alt+KeyL'),
  'workspace.run': k('mod+KeyR'),
  'workspace.preview': k('mod+shift+KeyB'),
  // ---- Chat ----
  'chat.find': k('mod+KeyF'),
  'chat.findNext': k('mod+KeyG / mod+shift+KeyG'),
  'chat.new': k('mod+KeyT'),
  'browser.closeTab': k('mod+KeyW'),
  'chat.close': k('mod+KeyW'),
  'chat.reopen': k('mod+shift+KeyT'),
  'composer.focus': k('mod+KeyL'),
  'picker.toggle': k('mod+Slash'),
  'effort.cycle': k('mod+shift+Slash'),
  'fast.toggle': k('mod+shift+KeyE'),
  'plan.toggle': k('shift+Tab'),
  'loadout.use': k('mod+ctrl+Digit1-5', 'mod+shift+Digit1-5'),
  'attach.files': k('mod+KeyU'),
  'templates.toggle': k('mod+KeyJ'),
  'agent.stop': k('Escape'),
  'agent.cancel': k('mod+shift+Backspace'),
  'plan.approve': k('mod+shift+Enter'),
  'chat.fork': k('mod+alt+Enter'),
  // Ctrl, not ⌘, on macOS too.
  'chat.toolCalls': k('ctrl+KeyO'),
  // Ctrl+Alt+brackets and period: not NVDA's Ctrl+Alt+N or the Ctrl+Alt+Arrow table keys.
  'chat.latestReply': k('mod+alt+]'),
  'chat.previousTurn': k('mod+alt+['),
  'chat.needsMe': k('mod+alt+.'),
  // ---- Terminal ----
  'terminal.find': k('mod+KeyF'),
  'terminal.findNext': k('Enter / shift+Enter'),
  'terminal.zoom': k('mod+Equal / mod+Minus'),
  'terminal.zoomReset': k('mod+Digit0'),
  // ⌘⇧M is Merge PR, so the fullscreen key is ⌘⇧J.
  'terminal.fullscreen': k('mod+shift+KeyJ'),
  // ⌘⇧K, next to the terminal's ⌘⇧J.
  'flow.fullscreen': k('mod+shift+KeyK'),
  'terminal.rename': k(''),
  // ---- Files ----
  'file.quickOpen': k('mod+KeyP'),
  'search.open': k('mod+shift+KeyF'),
  'changes.uncommitted': k('mod+alt+KeyU'),
  'file.edit': k('mod+KeyE'),
  'file.save': k('mod+KeyS'),
  // ---- Git: ⌘⇧ + a key runs a git action ----
  'git.create-pr': k('mod+shift+KeyP'),
  'git.commit-and-push': k('mod+shift+KeyY'),
  'git.pull': k('mod+shift+KeyL'),
  'git.merge': k('mod+shift+KeyM'),
  'git.fix-errors': k('mod+shift+KeyX'),
  'git.review': k('mod+shift+KeyR'),
  'git.open-pr': k('mod+shift+KeyG'),
  // ---- Decisions ----
  'approval.focus': k('F6'),
  'approval.yes': k('Enter'),
  'approval.always': k('mod+Enter'),
  'approval.no': k('Escape'),
  'approval.answer': k('Digit1-9 / Digit0'),
  'diff.rowNext': k('ArrowDown / ArrowUp'),
  'diff.selectExtend': k('shift+ArrowDown / shift+ArrowUp'),
  'diff.half': k('ArrowLeft / ArrowRight'),
  'diff.comment': k('Enter'),
  'diff.selectClear': k('Escape')
} as const satisfies Record<string, ShortcutKeys>

export type ShortcutId = keyof typeof SHORTCUT_KEYS

export function isShortcutId(id: string): id is ShortcutId {
  return Object.prototype.hasOwnProperty.call(SHORTCUT_KEYS, id)
}

// ---- Chords ----

const CHAR_CODES: Record<string, string> = {
  ']': 'BracketRight',
  '[': 'BracketLeft',
  '.': 'Period',
  ',': 'Comma',
  '/': 'Slash',
  '=': 'Equal',
  '-': 'Minus',
  '\\': 'Backslash',
  ';': 'Semicolon',
  "'": 'Quote',
  '`': 'Backquote'
}

export interface ResolvedChord {
  ctrl: boolean
  meta: boolean
  alt: boolean
  shift: boolean
  /** The key as written ('Digit1-5', 'KeyK'), for display. */
  token: string
  /** Every KeyboardEvent.code it stands for. */
  codes: string[]
}

export function keyCodes(token: string): string[] {
  const range = /^Digit(\d)-(\d)$/.exec(token)
  if (range) return Array.from({ length: Number(range[2]) - Number(range[1]) + 1 }, (_, i) => `Digit${Number(range[1]) + i}`)
  if (/^[a-zA-Z]$/.test(token)) return [`Key${token.toUpperCase()}`]
  if (/^\d$/.test(token)) return [`Digit${token}`]
  return [CHAR_CODES[token] ?? token]
}

/** The alternatives in a `keys` string, e.g. 'mod+KeyG / mod+shift+KeyG'. */
export function chordsOf(keys: string): string[] {
  return keys
    .split(' / ')
    .map((c) => c.trim())
    .filter(Boolean)
}

export function resolveChord(chord: string, platform: Platform): ResolvedChord {
  const parts = chord.split('+').map((p) => p.trim())
  const token = parts.pop() ?? ''
  const mods = new Set(parts.map((p) => p.toLowerCase()))
  const mac = platform === 'mac'
  return {
    ctrl: mods.has('ctrl') || (!mac && mods.has('mod')),
    meta: mods.has('meta') || (mac && mods.has('mod')),
    alt: mods.has('alt'),
    shift: mods.has('shift'),
    token,
    codes: keyCodes(token)
  }
}

/** One chord per key a digit range stands for ('mod+Digit1-3' → 'mod+Digit1', 'mod+Digit2', 'mod+Digit3'); others as they are. */
export function expandChord(chord: string): string[] {
  const parts = chord.split('+')
  const token = parts.pop() ?? ''
  if (!/^Digit\d-\d$/.test(token)) return [chord]
  return keyCodes(token).map((code) => [...parts, code].join('+'))
}
