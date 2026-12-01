// @vitest-environment jsdom
// Settings rows that behave the same everywhere: Blocked sites saves on leaving like every text row and resets with
// Undo, Forget… asks first, Theme is segmented on Appearance as on Quick, menus are native selects, and each Quick
// switch is named by its tile's title.
import './domShims'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_BLOCKED_SITES } from '../src/shared/browserLink'
import { DEFAULT_QUICK_TILES } from '../src/shared/quickTiles'
import { AppearancePage } from '../src/renderer/src/components/settings/AppearancePage'
import { BrowserPage } from '../src/renderer/src/components/settings/BrowserSection'
import { GeneralPage } from '../src/renderer/src/components/settings/GeneralPage'
import { QuickPage } from '../src/renderer/src/components/settings/QuickTiles'
import { showToast } from '../src/renderer/src/store'
import { fakeApi, fakeState, resetFake } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)

const settings = fakeState.snapshot.settings

beforeEach(() => {
  resetFake()
  fakeApi.updateSettings = vi.fn(async () => ({}))
  vi.mocked(showToast).mockClear()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Settings › Connections › Browser', () => {
  beforeEach(() => {
    Object.assign(settings, { browserControl: true, browserBlocked: undefined, browserDefault: 'work' })
    fakeState.browserLinks = []
  })
  afterEach(() => {
    delete settings.browserControl
    delete settings.browserBlocked
    delete settings.browserDefault
    delete fakeState.browserLinks
  })

  it('Blocked sites has no Save button and saves when you leave the field, dropping blank lines and spaces', async () => {
    const user = userEvent.setup()
    render(<BrowserPage />)
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    const box = screen.getByRole('textbox', { name: 'Blocked sites' })
    expect(box.getAttribute('aria-describedby')).toBeTruthy()
    await user.type(box, '{Enter}{Enter}  mail.acme.com  ')
    expect(fakeApi.updateSettings).not.toHaveBeenCalled()
    await user.tab()
    await waitFor(() => expect(fakeApi.updateSettings).toHaveBeenCalledTimes(1))
    expect(fakeApi.updateSettings.mock.calls[0][0]).toEqual({ browserBlocked: [...DEFAULT_BLOCKED_SITES, 'mail.acme.com'] })
  })

  it('leaving the field with only blank lines added saves nothing and shows the saved list again', async () => {
    const user = userEvent.setup()
    render(<BrowserPage />)
    const box = screen.getByRole('textbox', { name: 'Blocked sites' }) as HTMLTextAreaElement
    await user.type(box, '{Enter}{Enter}')
    await user.tab()
    expect(fakeApi.updateSettings).not.toHaveBeenCalled()
    expect(box.value).toBe(DEFAULT_BLOCKED_SITES.join('\n'))
  })

  it('offers Reset only once the list differs from the defaults', () => {
    render(<BrowserPage />)
    expect(screen.queryByRole('button', { name: 'Setting actions' })).toBeNull()
  })

  it('⋯ › Reset puts the defaults back, and the toast’s Undo restores the old list', async () => {
    const user = userEvent.setup()
    settings.browserBlocked = ['mail.acme.com', 'vault.acme.com']
    render(<BrowserPage />)
    await user.click(screen.getByRole('button', { name: 'Setting actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Reset' }))
    await waitFor(() => expect(showToast).toHaveBeenCalledTimes(1))
    expect(fakeApi.updateSettings.mock.calls[0][0]).toEqual({ browserBlocked: [...DEFAULT_BLOCKED_SITES] })
    const [text, kind, options] = vi.mocked(showToast).mock.calls[0]
    expect(text).toBe('Blocked sites reset to the defaults.')
    expect(kind).toBe('info')
    expect(options?.action?.label).toBe('Undo')
    options!.action!.run()
    await waitFor(() => expect(fakeApi.updateSettings).toHaveBeenCalledTimes(2))
    expect(fakeApi.updateSettings.mock.calls[1][0]).toEqual({ browserBlocked: ['mail.acme.com', 'vault.acme.com'] })
  })

  it('Forget… is a quiet link that asks first, and forgets only when confirmed', async () => {
    const user = userEvent.setup()
    fakeState.browserLinks = [{ id: 'work', kind: 'chrome', name: 'Chrome · Work', allowed: true, connected: false }]
    fakeApi.forgetBrowser = vi.fn(async () => undefined)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<BrowserPage />)
    // The default browser shows its tag, not a Make default button.
    expect(screen.getByText('Default')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Make default' })).toBeNull()
    const forget = screen.getByRole('button', { name: 'Forget…' })
    expect(forget.className).toContain('ui-link-btn')
    expect(forget.className).not.toContain('danger')
    await user.click(forget)
    expect(confirm).toHaveBeenCalledWith('Forget Chrome · Work? Agents can’t use it until it connects again and you allow it.')
    expect(fakeApi.forgetBrowser).not.toHaveBeenCalled()
    confirm.mockReturnValue(true)
    await user.click(forget)
    await waitFor(() => expect(fakeApi.forgetBrowser).toHaveBeenCalledWith('work'))
  })
})

describe('One control per kind of choice', () => {
  it('Theme on Appearance is a segmented control, named and described by its row', async () => {
    const user = userEvent.setup()
    Object.assign(settings, { theme: 'system', zoom: 1, colorVision: 'default', coloredSidebarDiffs: true, monoFont: 'Geist Mono', codeLigatures: true, terminalFont: '', terminalFontSize: 12, windowLayout: 'panes', sidebarSide: 'left', sidePanelSide: 'right', terminalPlacement: 'panel-bottom' })
    render(<AppearancePage />)
    const group = screen.getByRole('radiogroup', { name: 'Theme' })
    expect(group.getAttribute('aria-describedby')).toBeTruthy()
    expect(screen.queryByRole('combobox', { name: 'Theme' })).toBeNull()
    await user.click(screen.getByRole('radio', { name: 'Dark' }))
    await waitFor(() => expect(fakeApi.updateSettings).toHaveBeenCalledWith({ theme: 'dark' }))
  })

  it('Language is a native select named by its row, each language in its own name and language', async () => {
    const user = userEvent.setup()
    settings.language = 'system'
    fakeApi.fullDiskAccess = vi.fn(async () => true)
    render(<GeneralPage />)
    const select = screen.getByRole('combobox', { name: 'Language' }) as HTMLSelectElement
    expect(select.value).toBe('system')
    expect(select.style.width).toBe('220px')
    const ja = Array.from(select.options).find((o) => o.textContent?.startsWith('日本語'))
    expect(ja?.getAttribute('lang')).toBe('ja')
    await user.selectOptions(select, 'ja')
    await waitFor(() => expect(fakeApi.updateSettings).toHaveBeenCalledWith({ language: 'ja' }))
  })
})

describe('Settings › Quick', () => {
  beforeEach(() => {
    Object.assign(settings, { theme: 'light', zoom: 1, language: 'system', notifications: true, defaultPlanMode: false, keepAwake: false, privacyMode: false })
    fakeState.quickTiles = ['theme', 'zoom', 'notifications', 'plan-first', 'keep-awake', 'privacy-mode', 'language']
  })
  afterEach(() => {
    fakeState.quickTiles = [...DEFAULT_QUICK_TILES]
  })

  it('each switch is named by its tile’s title and described by the line beside it', () => {
    render(<QuickPage />)
    for (const [name, description] of [
      ['Plan first', 'New chats start with a plan to approve'],
      ['Keep awake', 'While an agent is working'],
      ['Agent notifications', null],
      ['Privacy mode', null]
    ] as const) {
      const sw = screen.getByRole('switch', { name })
      const describedBy = sw.getAttribute('aria-describedby')
      expect(describedBy).toBeTruthy()
      if (description) expect(document.getElementById(describedBy!)?.textContent).toBe(description)
    }
  })

  it('theme is segmented; zoom and language are menus at Settings’ control width', () => {
    render(<QuickPage />)
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeTruthy()
    expect((screen.getByRole('combobox', { name: 'App zoom' }) as HTMLSelectElement).style.width).toBe('220px')
    expect((screen.getByRole('combobox', { name: 'Language' }) as HTMLSelectElement).style.width).toBe('220px')
  })
})
