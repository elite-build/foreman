// The native menu bar's template (docs/decisions.md, 2026-11-30): every app command from shared/menuBar.ts with its
// key from shared/shortcutKeys.ts, around Electron's roles. Pure (Electron's types only), so tests build it without
// Electron; index.ts hands the template to Menu.buildFromTemplate and builds it again when the language or the window's
// menu state changes.
//
// The renderer owns every app key. An item shows its accelerator but doesn't register it (`registerAccelerator: false`,
// Windows and Linux), so the key reaches the page and its dispatcher runs it once; on macOS, where an accelerator is
// always live, a key the page left unhandled reaches the menu, and a click that came from a key is ignored. Nothing
// runs twice. Close (⌘W / Ctrl+W) and Run (⌘R / Ctrl+R) are app keys like any other: no role or reload takes them.
import type { MenuItemConstructorOptions } from 'electron'
import type { Locale, PlainKey, TFunction } from '../shared/i18n'
import { MENU_BAR, SETTINGS_ITEM, type MenuCommandId, type MenuItemSpec, type MenuState } from '../shared/menuBar'
import { chordsOf, expandChord, isShortcutId, resolveChord, SHORTCUT_KEYS, type Platform } from '../shared/shortcutKeys'
import type { MainEvent } from '../shared/types'

export interface MenuDeps {
  platform: Platform
  /** The language main's text is in: English titles are title case on macOS. */
  locale: Locale
  t: TFunction
  /** The window's last word on what applies; null until it has said (everything enabled). */
  state: MenuState | null
  /** Shows the window and sends it the event. */
  send(event: MainEvent): void
  reload(): void
}

// ---- Accelerators ----

const ACCELERATOR_KEYS: Record<string, string> = {
  Comma: ',', Period: '.', Slash: '/', BracketLeft: '[', BracketRight: ']', Equal: '=', Minus: '-', Backslash: '\\', Semicolon: ';', Quote: "'", Backquote: '`',
  Enter: 'Enter', Backspace: 'Backspace', Escape: 'Escape', Tab: 'Tab', Space: 'Space', PageUp: 'PageUp', PageDown: 'PageDown',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right'
}

/** A chord as an Electron accelerator for the platform ('mod+alt+KeyL' → 'Cmd+Alt+L' / 'Ctrl+Alt+L'); undefined for a digit range. */
export function acceleratorOf(chord: string, platform: Platform): string | undefined {
  const r = resolveChord(chord, platform)
  if (r.codes.length !== 1) return undefined
  const code = r.codes[0]
  const key = /^Key([A-Z])$/.exec(code)?.[1] ?? /^Digit(\d)$/.exec(code)?.[1] ?? (/^F\d{1,2}$/.test(code) ? code : ACCELERATOR_KEYS[code])
  if (!key) return undefined
  const mods = platform === 'mac' ? [r.meta && 'Cmd', r.ctrl && 'Ctrl', r.alt && 'Alt', r.shift && 'Shift'] : [r.ctrl && 'Ctrl', r.alt && 'Alt', r.shift && 'Shift', r.meta && 'Super']
  return [...mods.filter((m): m is string => Boolean(m)), key].join('+')
}

// ---- Labels ----

// Apple's title style: every word capitalized but articles, conjunctions and prepositions of three letters or fewer.
const MINOR_WORDS = new Set(['a', 'an', 'the', 'and', 'but', 'or', 'nor', 'for', 'so', 'yet', 'as', 'at', 'by', 'in', 'of', 'on', 'to', 'up', 'via'])

/** 'Open in an app…' → 'Open in an App…'. English only: other languages keep their own capitalization. */
export function titleCase(label: string): string {
  const words = label.split(' ')
  return words
    .map((word, i) => {
      const bare = word.replace(/[^\p{L}]/gu, '').toLowerCase()
      if (i > 0 && i < words.length - 1 && MINOR_WORDS.has(bare)) return word
      return word.charAt(0).toUpperCase() + word.slice(1)
    })
    .join(' ')
}

const accessKeyChar = (c: string) => /^[\p{Script=Latin}\d]$/u.test(c)

/**
 * Windows access keys for one menu's labels: each gets the first letter not yet taken, a word's first letter before
 * any other, marked with '&'; a literal '&' is doubled. A label with no free Latin letter or digit (Japanese, say) has none.
 */
export function withAccessKeys(labels: readonly string[]): string[] {
  const used = new Set<string>()
  return labels.map((label) => {
    const chars = [...label]
    const letters = chars.map((c, i) => i).filter((i) => accessKeyChar(chars[i]))
    const initials = letters.filter((i) => i === 0 || /\s/.test(chars[i - 1]))
    const pick = [...initials, ...letters].find((i) => !used.has(chars[i].toLowerCase()))
    if (pick !== undefined) used.add(chars[pick].toLowerCase())
    return chars.map((c, i) => (i === pick ? '&' : '') + (c === '&' ? '&&' : c)).join('')
  })
}

// ---- The template ----

type Item = MenuItemConstructorOptions

export function buildMenuTemplate(deps: MenuDeps): Item[] {
  const { platform, t, state } = deps
  const mac = platform === 'mac'
  const label = (text: string) => (mac && deps.locale === 'en' ? titleCase(text) : text)
  const enabled = (id: MenuCommandId) => !state || state.enabled.includes(id)
  const separator: Item = { type: 'separator' }
  const role = (r: NonNullable<Item['role']>, key: PlainKey): Item => ({ role: r, label: label(t(key)) })

  // A command: its key shown, not registered (the page runs it), and a click sends it to the page.
  // An item's id is its command's, and the chord too where one command has several items (Find next and previous, ⌘1–9).
  const command = (id: MenuCommandId, text: string, chord: string | undefined, extra: Partial<Item> = {}, several = false): Item => {
    const accelerator = chord ? acceleratorOf(chord, platform) : undefined
    const event: MainEvent = id === 'help.tour' ? { type: 'tour' } : { type: 'menu-command', id, ...(chord ? { chord } : {}) }
    return {
      id: several && chord ? `${id}:${chord}` : id,
      label: text,
      enabled: enabled(id),
      ...(accelerator ? { accelerator, registerAccelerator: false } : {}),
      ...extra,
      click: (_item, _window, keyEvent) => {
        // macOS: a key the page didn't handle came through to the menu. The page owns it; doing it here would be a second path.
        if (keyEvent?.triggeredByAccelerator) return
        deps.send(event)
      }
    }
  }
  const chordFor = (id: MenuCommandId, index = 0): string | undefined => (isShortcutId(id) ? chordsOf(SHORTCUT_KEYS[id][platform])[index] : undefined)

  const items = (specs: readonly MenuItemSpec[]): Item[] =>
    specs.flatMap((spec): Item[] => {
      if ('separator' in spec) return [separator]
      if ('list' in spec && spec.list === 'workspaces') {
        const chords = expandChord(chordFor('workspace.switch') ?? '')
        const list = (state?.workspaces ?? []).slice(0, chords.length)
        if (!list.length) return []
        // User content: neither translated nor title-cased.
        return [separator, ...list.map((w, i) => command('workspace.switch', w.name, chords[i], { type: 'radio', checked: w.id === state?.selectedWorkspaceId }, true))]
      }
      if ('list' in spec) {
        const chords = expandChord(chordFor('loadout.use') ?? '')
        return [{ label: label(t(spec.label)), enabled: enabled('loadout.use'), submenu: chords.map((chord, i) => command('loadout.use', t('menu.chat.loadoutN', { n: i + 1 }), chord, {}, true)) }]
      }
      if (spec.only && spec.only !== platform) return []
      const check: Partial<Item> = spec.check ? { type: 'checkbox', checked: Boolean(state?.checked.includes(spec.id)) } : {}
      return [command(spec.id, label(t(spec.label)), chordFor(spec.id, spec.chord), check, spec.chord !== undefined)]
    })

  const settings = command(SETTINGS_ITEM.id, label(t(SETTINGS_ITEM.label)), chordFor(SETTINGS_ITEM.id))
  const menu = (title: string, submenu: Item[], extra: Partial<Item> = {}): Item => ({ label: title, submenu, ...extra })

  const template: Item[] = [
    ...(mac
      ? [
          menu('Foreman', [
            role('about', 'menu.role.about'),
            separator,
            settings,
            separator,
            role('services', 'menu.role.services'),
            separator,
            role('hide', 'menu.role.hide'),
            role('hideOthers', 'menu.role.hideOthers'),
            role('unhide', 'menu.role.unhide'),
            separator,
            role('quit', 'menu.role.quit')
          ])
        ]
      : []),
    menu(label(t('menu.file')), [...items(MENU_BAR.file), ...(mac ? [] : [separator, settings, separator, role('quit', 'menu.role.exit')])]),
    menu(label(t('menu.edit')), [
      role('undo', 'menu.role.undo'),
      role('redo', 'menu.role.redo'),
      separator,
      role('cut', 'menu.role.cut'),
      role('copy', 'menu.role.copy'),
      role('paste', 'menu.role.paste'),
      ...(mac ? [role('pasteAndMatchStyle', 'menu.role.pasteAndMatchStyle')] : []),
      role('delete', 'menu.role.delete'),
      role('selectAll', 'menu.role.selectAll'),
      separator,
      ...items(MENU_BAR.edit)
    ]),
    menu(label(t('menu.view')), [
      ...items(MENU_BAR.view),
      separator,
      role('resetZoom', 'menu.role.resetZoom'),
      role('zoomIn', 'menu.role.zoomIn'),
      role('zoomOut', 'menu.role.zoomOut'),
      separator,
      role('togglefullscreen', 'menu.role.togglefullscreen'),
      separator,
      // No accelerator on Reload: Cmd/Ctrl+R is the app's Run.
      menu(label(t('menu.view.developer')), [{ label: label(t('menu.reload')), click: () => deps.reload() }, role('toggleDevTools', 'menu.role.toggleDevTools')])
    ]),
    menu(label(t('menu.go')), items(MENU_BAR.go)),
    menu(label(t('menu.workspace')), items(MENU_BAR.workspace)),
    menu(label(t('menu.chat')), items(MENU_BAR.chat)),
    menu(label(t('menu.window')), [role('minimize', 'menu.role.minimize'), role('zoom', 'menu.role.zoom'), ...(mac ? [separator, role('front', 'menu.role.front')] : [])]),
    menu(label(t('menu.help')), items(MENU_BAR.help), { role: 'help' })
  ]
  return mac ? template : accessKeys(template)
}

/** Windows: access keys on the menu bar's titles and on every menu's items, workspaces' names aside (escaped only). */
function accessKeys(items: Item[]): Item[] {
  const labelled = items.filter((i) => i.type !== 'separator' && i.label !== undefined && i.type !== 'radio')
  const keyed = withAccessKeys(labelled.map((i) => i.label!))
  return items.map((item) => {
    const index = labelled.indexOf(item)
    const out: Item = { ...item }
    if (index >= 0) out.label = keyed[index]
    else if (item.label !== undefined) out.label = item.label.replace(/&/g, '&&')
    if (Array.isArray(item.submenu)) out.submenu = accessKeys(item.submenu)
    return out
  })
}
