// The native menu bar (docs/decisions.md, 2026-11-30): every app command in a menu with its key from the shortcut
// table, Settings… where each platform looks for it, greyed rather than hidden, and no key that runs twice.
import type { MenuItemConstructorOptions } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { createT } from '../src/shared/i18n'
import { acceleratorOf, buildMenuTemplate, titleCase, withAccessKeys, type MenuDeps } from '../src/main/menuBar'
import { MENU_ACTIONS, MENU_BAR, menuCommandIds, menuStateOf, type MenuState } from '../src/shared/menuBar'
import { chordsOf, SHORTCUT_KEYS } from '../src/shared/shortcutKeys'
import { isBare, SHORTCUTS } from '../src/renderer/src/shortcuts'
import { API_METHODS, SIGNAL_METHODS, type MainEvent } from '../src/shared/types'
import { eventReach, METHOD_SCOPES, SIGNAL_SCOPES } from '../src/shared/api'
import { hostForwards, LOCAL_SIGNALS, localWhileViewing } from '../src/shared/remote'

type Item = MenuItemConstructorOptions

function build(platform: 'mac' | 'win', state: MenuState | null = null, locale: 'en' | 'de' = 'en') {
  const sent: MainEvent[] = []
  const deps: MenuDeps = { platform, locale, t: createT(locale), state, send: (e) => void sent.push(e), reload: vi.fn() }
  return { template: buildMenuTemplate(deps), sent, deps }
}

const items = (menu: Item | undefined): Item[] => (Array.isArray(menu?.submenu) ? menu.submenu : [])
const all = (template: Item[]): Item[] => template.flatMap((i) => [i, ...all(items(i))])
const byId = (template: Item[], id: string) => all(template).find((i) => i.id === id)
const strip = (label: string | undefined) => label?.replace(/&(?!&)/g, '').replace(/&&/g, '&')
const top = (template: Item[], title: string) => template.find((m) => strip(m.label) === title)
const click = (item: Item | undefined, triggeredByAccelerator = false) =>
  (item?.click as unknown as (m: unknown, w: unknown, e: { triggeredByAccelerator: boolean }) => void)({}, undefined, { triggeredByAccelerator })

const state = (patch: Partial<MenuState> = {}): MenuState => ({ enabled: [], checked: [], workspaces: [], selectedWorkspaceId: null, ...patch })

describe('the menu bar', () => {
  it('has the same menus on both platforms, in title case on macOS and with access keys on Windows', () => {
    expect(build('mac').template.map((m) => m.label)).toEqual(['Foreman', 'File', 'Edit', 'View', 'Go', 'Workspace', 'Chat', 'Window', 'Help'])
    expect(build('win').template.map((m) => m.label)).toEqual(['&File', '&Edit', '&View', '&Go', '&Workspace', '&Chat', 'W&indow', '&Help'])
    const mac = build('mac').template
    expect(items(top(mac, 'File')).map((i) => i.label).filter(Boolean)).toContain('Make Something New…')
    expect(items(top(mac, 'File')).map((i) => i.label)).toContain('Open in an App…')
    // Windows keeps sentence case.
    expect(items(top(build('win').template, 'File')).map((i) => strip(i.label))).toContain('Open in an app…')
  })

  it('puts Settings… in the macOS app menu and at the foot of File, above Exit, on Windows', () => {
    const mac = build('mac').template
    const appMenu = items(mac[0]).find((i) => i.id === 'settings.toggle')
    expect(appMenu).toMatchObject({ label: 'Settings…', accelerator: 'Cmd+,', registerAccelerator: false })
    expect(items(top(mac, 'File')).some((i) => i.id === 'settings.toggle')).toBe(false)
    const file = items(top(build('win').template, 'File'))
    const settings = file.findIndex((i) => i.id === 'settings.toggle')
    expect(file[settings]).toMatchObject({ accelerator: 'Ctrl+,', registerAccelerator: false })
    expect(strip(file[settings].label)).toBe('Settings…')
    expect(file.at(-1)).toMatchObject({ role: 'quit', label: 'E&xit' })
    expect(file.slice(settings + 1).filter((i) => i.type !== 'separator')).toHaveLength(1)
  })

  it.each(['mac', 'win'] as const)('shows each command with its key from the shortcut table, never registered (%s)', (platform) => {
    const { template } = build(platform)
    let commands = 0
    for (const item of all(template)) {
      if (!item.click || !item.id) continue
      commands++
      const [id, chord] = item.id.split(/:(.*)/s)
      const key = chord || (id in SHORTCUT_KEYS ? chordsOf(SHORTCUT_KEYS[id as keyof typeof SHORTCUT_KEYS][platform])[0] : undefined)
      if (key) expect([item.id, item.accelerator, item.registerAccelerator]).toEqual([item.id, acceleratorOf(key, platform), false])
      else expect(item.accelerator, item.id).toBeUndefined()
    }
    expect(commands).toBeGreaterThan(60)
    // A few by eye.
    const mac = platform === 'mac'
    expect(byId(template, 'workspace.nextAttention')?.accelerator).toBe(mac ? 'Cmd+Alt+L' : 'Ctrl+Alt+L')
    expect(byId(template, 'openIn.toggle')?.accelerator).toBe(mac ? 'Cmd+O' : 'Ctrl+Shift+O')
    expect(byId(template, 'chat.toolCalls')?.accelerator).toBe('Ctrl+O')
    expect(byId(template, 'agent.cancel')?.accelerator).toBe(mac ? 'Cmd+Shift+Backspace' : 'Ctrl+Shift+Backspace')
    expect(byId(template, 'approval.focus')?.accelerator).toBe('F6')
    expect(byId(template, 'chat.findNext:mod+shift+KeyG')?.accelerator).toBe(mac ? 'Cmd+Shift+G' : 'Ctrl+Shift+G')
    expect(byId(template, 'workspace.prevNext:mod+alt+PageDown')?.accelerator).toBe(mac ? 'Cmd+Alt+PageDown' : 'Ctrl+Alt+PageDown')
  })

  it('leaves Cmd/Ctrl+W and Cmd/Ctrl+R to the page: no role or reload registers them', () => {
    for (const platform of ['mac', 'win'] as const) {
      const registered = all(build(platform).template).filter((i) => i.accelerator && i.registerAccelerator !== false)
      expect(registered.map((i) => i.accelerator)).toEqual([])
      const reload = all(build(platform).template).find((i) => strip(i.label) === 'Reload')
      expect(reload?.accelerator).toBeUndefined()
      expect(byId(build(platform).template, 'chat.close')?.registerAccelerator).toBe(false)
      expect(byId(build(platform).template, 'workspace.run')?.registerAccelerator).toBe(false)
    }
  })

  it('greys what the window says does not apply, and hides nothing', () => {
    const before = build('mac').template
    expect(all(before).filter((i) => i.click).every((i) => i.enabled !== false)).toBe(true)
    const { template } = build('mac', state({ enabled: ['workspace.new', 'settings.toggle'] }))
    expect(byId(template, 'workspace.new')?.enabled).toBe(true)
    expect(byId(template, 'git.merge')?.enabled).toBe(false)
    expect(byId(template, 'file.save')?.enabled).toBe(false)
    expect(all(template).filter((i) => i.click).length).toBe(all(before).filter((i) => i.click).length)
  })

  it('ticks the panels that show, and lists the first nine workspaces under Go with ⌘1–9', () => {
    const workspaces = Array.from({ length: 11 }, (_, i) => ({ id: `w${i}`, name: i === 1 ? 'Fix & ship' : `ws ${i}` }))
    const { template, sent } = build('win', state({ checked: ['panel.left'], workspaces, selectedWorkspaceId: 'w1' }))
    expect(byId(template, 'panel.left')).toMatchObject({ type: 'checkbox', checked: true })
    expect(byId(template, 'panel.right')).toMatchObject({ type: 'checkbox', checked: false })
    const go = items(top(template, 'Go')).filter((i) => i.id?.startsWith('workspace.switch'))
    expect(go).toHaveLength(9)
    // A workspace's name is the person's: escaped for Windows, never given an access key.
    expect(go[1]).toMatchObject({ type: 'radio', checked: true, label: 'Fix && ship', accelerator: 'Ctrl+2' })
    click(go[1])
    expect(sent).toEqual([{ type: 'menu-command', id: 'workspace.switch', chord: 'mod+Digit2' }])
  })

  it('lists the loadouts under Chat, each with its own key', () => {
    const loadout = items(top(build('mac').template, 'Chat')).find((i) => i.label === 'Loadout')
    expect(items(loadout).map((i) => [i.label, i.accelerator])).toEqual([1, 2, 3, 4, 5].map((n) => [`Loadout ${n}`, `Cmd+Ctrl+${n}`]))
    expect(items(items(top(build('win').template, 'Chat')).find((i) => strip(i.label) === 'Loadout')).map((i) => i.accelerator)).toEqual([1, 2, 3, 4, 5].map((n) => `Ctrl+Shift+${n}`))
  })

  it('sends a click to the page over the event channel, and ignores a key that reached the menu', () => {
    const { template, sent } = build('mac')
    click(byId(template, 'workspace.new'))
    click(byId(template, 'chat.findNext:mod+shift+KeyG'))
    click(byId(template, 'repo.clone'))
    click(byId(template, 'help.tour'))
    expect(sent).toEqual([
      { type: 'menu-command', id: 'workspace.new', chord: 'mod+KeyN' },
      { type: 'menu-command', id: 'chat.findNext', chord: 'mod+shift+KeyG' },
      { type: 'menu-command', id: 'repo.clone' },
      { type: 'tour' }
    ])
    // macOS: the page left ⌘N unhandled and it came through to the menu. The page owns the key: nothing more happens.
    click(byId(template, 'workspace.new'), true)
    expect(sent).toHaveLength(4)
  })

  it('shows the platform’s own reveal command', () => {
    expect(all(build('mac').template).filter((i) => i.id === 'workspace.reveal').map((i) => i.label)).toEqual(['Show in Finder'])
    expect(all(build('win').template).filter((i) => i.id === 'workspace.reveal').map((i) => strip(i.label))).toEqual(['Show in File Explorer'])
  })

  it('keeps another language’s own capitalization on macOS', () => {
    const file = items(build('mac', null, 'de').template[1])
    expect(file.find((i) => i.id === 'workspace.new')?.label).toBe('Neuer Arbeitsbereich')
  })
})

describe('the menu table', () => {
  it('names only live commands: a shortcut entry or a keyless action', () => {
    const ids = new Set<string>(SHORTCUTS.map((e) => e.id))
    for (const id of menuCommandIds()) expect(ids.has(id) || (MENU_ACTIONS as readonly string[]).includes(id), id).toBe(true)
    // Every keyless action is in a menu.
    for (const action of MENU_ACTIONS) expect(menuCommandIds()).toContain(action)
  })

  it('gives every app-wide Ctrl/⌘ shortcut a menu item, but those held, or live only inside a control', () => {
    const inMenus = new Set<string>(menuCommandIds())
    const exempt: Record<string, string> = {
      'stt.pushToTalk': 'held down while speaking; a click has no key-up',
      'browser.closeTab': 'the same key as Close chat, which the item presses',
      'terminal.find': 'the same key as Find, which the item presses',
      'terminal.zoom': 'inside a terminal; View has the window’s zoom',
      'terminal.zoomReset': 'inside a terminal',
      'plan.approve': 'inside the message box, with a plan showing',
      'approval.always': 'inside the decision card'
    }
    const missing = SHORTCUTS.filter((e) => chordsOf(e.keys.win).some((c) => !isBare(c, 'win')) && !inMenus.has(e.id) && !exempt[e.id]).map((e) => e.id)
    expect(missing).toEqual([])
  })

  it('reads each menu item’s key from its own entry', () => {
    for (const entry of SHORTCUTS) expect([entry.id, entry.keys]).toEqual([entry.id, SHORTCUT_KEYS[entry.id as keyof typeof SHORTCUT_KEYS]])
    expect(Object.keys(SHORTCUT_KEYS).sort()).toEqual(SHORTCUTS.map((e) => e.id).sort())
    // A chord index past the entry's alternatives would show no key.
    for (const items of Object.values(MENU_BAR))
      for (const item of items) if ('id' in item && item.chord !== undefined) expect(chordsOf(SHORTCUT_KEYS[item.id as keyof typeof SHORTCUT_KEYS].win)[item.chord], item.id).toBeDefined()
  })

  it('takes a state message only in its own shape', () => {
    expect(menuStateOf(null)).toBeNull()
    expect(menuStateOf('x')).toBeNull()
    expect(menuStateOf({ enabled: ['a', 1, 'b'], checked: 'x', workspaces: [{ id: 'w', name: 'n' }, { id: 2 }, null], selectedWorkspaceId: 5 })).toEqual({
      enabled: ['a', 'b'],
      checked: [],
      workspaces: [{ id: 'w', name: 'n' }],
      selectedWorkspaceId: null
    })
    expect(menuStateOf({ workspaces: Array.from({ length: 20 }, (_, i) => ({ id: `${i}`, name: 'x' })) })?.workspaces).toHaveLength(9)
  })
})

describe('the menu bar over IPC', () => {
  it('is this window’s own: its state signal and its command event never cross to another computer', () => {
    expect(SIGNAL_METHODS).toContain('setMenuState')
    expect(SIGNAL_SCOPES.setMenuState).toBe('window')
    expect(LOCAL_SIGNALS.has('setMenuState')).toBe(true)
    // A signal, not an invokable method: nothing to answer.
    expect((API_METHODS as readonly string[]).includes('setMenuState')).toBe(false)
    expect('setMenuState' in METHOD_SCOPES).toBe(false)
    const event: MainEvent = { type: 'menu-command', id: 'workspace.new', chord: 'mod+KeyN' }
    expect(eventReach('menu-command')).toBe('window')
    expect(hostForwards(event)).toBe(false)
    // Its own menu still reaches the window while that shows another computer.
    expect(localWhileViewing(event)).toBe(true)
  })
})

describe('labels and keys', () => {
  it('title-cases English the way macOS menus do', () => {
    expect(titleCase('Open in an app…')).toBe('Open in an App…')
    expect(titleCase('Search files and chats…')).toBe('Search Files and Chats…')
    expect(titleCase('Decision above the message')).toBe('Decision Above the Message')
    expect(titleCase('What needs me here')).toBe('What Needs Me Here')
    expect(titleCase('Show in Finder')).toBe('Show in Finder')
  })

  it('gives each Windows label a free access key, a word’s first letter first', () => {
    expect(withAccessKeys(['File', 'Edit', 'Workspace', 'Window', 'Help'])).toEqual(['&File', '&Edit', '&Workspace', 'W&indow', '&Help'])
    expect(withAccessKeys(['Run or stop', 'Open preview'])).toEqual(['&Run or stop', '&Open preview'])
    expect(withAccessKeys(['Pull', 'Push'])).toEqual(['&Pull', 'P&ush'])
    expect(withAccessKeys(['Fix & ship'])).toEqual(['&Fix && ship'])
    // No Latin letter or digit: none.
    expect(withAccessKeys(['ファイル'])).toEqual(['ファイル'])
  })

  it('turns chords into accelerators per platform', () => {
    expect(acceleratorOf('mod+KeyK', 'mac')).toBe('Cmd+K')
    expect(acceleratorOf('mod+KeyK', 'win')).toBe('Ctrl+K')
    expect(acceleratorOf('mod+alt+]', 'win')).toBe('Ctrl+Alt+]')
    expect(acceleratorOf('mod+shift+Enter', 'mac')).toBe('Cmd+Shift+Enter')
    expect(acceleratorOf('ctrl+alt+Space', 'win')).toBe('Ctrl+Alt+Space')
    expect(acceleratorOf('mod+Digit1-9', 'mac')).toBeUndefined()
  })
})
