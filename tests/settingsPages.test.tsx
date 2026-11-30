// @vitest-environment jsdom
// Settings you can browse: the menu lists the categories, each one scrolling page under headings; every link written
// for the earlier menu (one short page per heading) lands on the page that now holds its row or heading; a found row
// gets focus; the window's title names the page; Settings reopens on the page used last; and a narrow window folds the
// menu into a Menu button.
import './domShims'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createT } from '../src/shared/i18n'
import { CATEGORIES, SETTINGS } from '../src/shared/settingsRegistry'
import { settingFlashParts } from '../src/renderer/src/components/settings/flashParts'
import { allNodes, CATEGORY_PAGES, PAGE_PARTS, pageNode, pageOf, settingsTree } from '../src/renderer/src/components/settings/pages'
import { SettingsView } from '../src/renderer/src/components/settings/SettingsView'
import { lastSettingsPage, rememberSettingsPage } from '../src/renderer/src/settingsMemory'
import { openSettingsPage, type SettingsPage } from '../src/renderer/src/store'
import { fakeApi, fakeState, resetFake } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)

const t = createT('en')
const tree = (platform = 'win32') => settingsTree({ t, platform, agentPrefs: {} })
/** Where a link lands: the page, and the heading on it (the page itself when it names none). */
const lands = (page: SettingsPage, platform?: string) => {
  const pages = tree(platform)
  const node = pageNode(pages, page)
  return node && [pageOf(pages, node).id, node.id]
}

describe('the pages (pages.ts)', () => {
  it('the menu lists the categories, one level, each a page of its own with a name no other has', () => {
    const menu = tree()
    expect(menu.map((n) => n.label)).toEqual([
      'Quick',
      'General',
      'Appearance',
      'Accessibility',
      'Agents & models',
      'Remote workspaces',
      'Git',
      'Connections',
      'Data & usage',
      'Advanced',
      'Spaces'
    ])
    expect(menu.every((n) => n.page === n.id)).toBe(true)
    // The headings on the categories' pages (the agents' own pages aside) are named once each: no second Terminal,
    // Storage, Agents or Sign-in.
    const headings = allNodes(menu).filter((n) => n.page !== n.id && !n.page.startsWith('agents/'))
    const labels = headings.map((n) => n.label)
    expect(labels.filter((label, i) => labels.indexOf(label) !== i)).toEqual([])
    for (const name of ['Terminal', 'Storage', 'Agents', 'Sign-in']) expect(labels.filter((label) => label === name), name).toHaveLength(1)
    expect(labels).toContain('Terminal text')
    expect(labels).toContain('Keep running')
  })

  it('each category draws the pages CATEGORIES gives it, each page in one category', () => {
    for (const category of CATEGORIES) expect(new Set(CATEGORY_PAGES[category.id].map((m) => m.section)), category.id).toEqual(new Set(category.pages))
    const sections = CATEGORIES.flatMap((c) => c.pages)
    expect(new Set(sections).size).toBe(sections.length)
  })

  it("an agent's page is not in the menu: it opens from the agent list, under Agents & models", () => {
    const menu = tree()
    expect(menu.some((n) => n.id.startsWith('agents/'))).toBe(false)
    const claude = allNodes(menu).find((n) => n.id === 'agents/claude')!
    expect(claude.page).toBe('agents/claude')
    expect(claude.category).toBe('agents')
    // One page in headed parts; tool approvals moved in from Account & privacy.
    expect(claude.children!.map((n) => n.label)).toEqual(['Sign-in', 'Accounts', 'Models', 'Tool approvals', 'Capabilities', 'Repo MCP servers'])
    expect(allNodes(menu).find((n) => n.id === 'agents/codex')!.children!.map((n) => n.label)).toContain('Tool approvals')
    expect(allNodes(menu).find((n) => n.id === 'agents/cursor')!.children!.map((n) => n.label)).not.toContain('Tool approvals')
  })

  it('every link written before lands on the page and heading that hold it now', () => {
    const links: [SettingsPage, string, string][] = [
      // The menu's own links, and Settings' first page.
      [{ section: 'quick' }, 'quick', 'quick'],
      [{ section: 'general' }, 'general', 'general'],
      [{ section: 'models' }, 'agents', 'agents'],
      [{ section: 'accessibility' }, 'accessibility', 'accessibility'],
      [{ section: 'cloud' }, 'cloud', 'cloud'],
      [{ section: 'integrations' }, 'connections', 'connections'],
      [{ section: 'spaces' }, 'spaces', 'spaces'],
      // Pages that are now drawn on another category's page.
      [{ section: 'browser' }, 'connections', 'connections/browser'],
      [{ section: 'devices' }, 'connections', 'connections/devices/computers'],
      [{ section: 'devices', part: 'computers' }, 'connections', 'connections/devices/computers'],
      [{ section: 'environment' }, 'advanced', 'advanced/environment'],
      [{ section: 'experimental' }, 'advanced', 'advanced/experimental'],
      [{ section: 'usage' }, 'data', 'data/usage/limits'],
      [{ section: 'usage', scrollTo: 'usage-report' }, 'data', 'data/usage/cost'],
      // The Agents pages: the list, sign-in and keys on Agents & models; an agent's own page.
      [{ section: 'agents' }, 'agents', 'agents/agents:catalog'],
      [{ section: 'agents', agent: 'catalog' }, 'agents', 'agents/agents:catalog'],
      [{ section: 'agents', agent: 'signin' }, 'agents', 'agents/agents:signin'],
      [{ section: 'agents', agent: 'keys' }, 'agents', 'agents/agents:keys'],
      [{ section: 'agents', agent: 'claude' }, 'agents/claude', 'agents/claude'],
      [{ section: 'agents', agent: 'claude', part: 'signin' }, 'agents/claude', 'agents/claude/signin'],
      [{ section: 'agents', agent: 'claude', part: 'accounts' }, 'agents/claude', 'agents/claude/accounts'],
      [{ section: 'agents', agent: 'claude', scrollTo: 'models-claude' }, 'agents/claude', 'agents/claude/models'],
      [{ section: 'agents', agent: 'claude', scrollTo: 'chrome-mode' }, 'agents/claude', 'agents/claude/signin'],
      [{ section: 'agents', agent: 'claude', scrollTo: 'agent-claude' }, 'agents/claude', 'agents/claude/signin'],
      // Links to rows, from around the app (the flash-* screens and Quick's tiles among them).
      [{ section: 'general', scrollTo: 'keep-awake' }, 'general', 'general/general/system'],
      [{ section: 'general', scrollTo: 'check-for-updates' }, 'general', 'general/general/updates'],
      [{ section: 'general', scrollTo: 'editor-command' }, 'general', 'general/general/open-in'],
      [{ section: 'general', scrollTo: 'open-in-apps' }, 'general', 'general/general/open-in'],
      [{ section: 'general', scrollTo: 'notifications' }, 'general', 'general/general/notifications'],
      [{ section: 'models', scrollTo: 'loadout' }, 'agents', 'agents/models/loadout'],
      [{ section: 'models', part: 'loadout', scrollTo: 'loadout' }, 'agents', 'agents/models/loadout'],
      [{ section: 'models', scrollTo: 'claude-output-style' }, 'agents', 'agents/models/defaults'],
      [{ section: 'appearance', scrollTo: 'sidebar-side' }, 'appearance', 'appearance/appearance/layout'],
      [{ section: 'accessibility', scrollTo: 'stt-provider' }, 'accessibility', 'accessibility/accessibility/stt'],
      [{ section: 'git', scrollTo: 'gitlab-accounts' }, 'git', 'git/git/accounts'],
      [{ section: 'advanced', scrollTo: 'keep-agents-running' }, 'advanced', 'advanced/advanced/keep-running'],
      [{ section: 'advanced', scrollTo: 'script-shell' }, 'advanced', 'advanced/advanced/terminal'],
      [{ section: 'cloud', scrollTo: 'cloud-workspaces' }, 'cloud', 'cloud/cloud/setup'],
      [{ section: 'data', part: 'langfuse' }, 'data', 'data/data/langfuse'],
      [{ section: 'data', scrollTo: 'git-backup-destination' }, 'data', 'data/data/git-backup'],
      [{ section: 'integrations', part: 'connections' }, 'connections', 'connections/integrations/connections'],
      [{ section: 'integrations', scrollTo: 'slack-rules' }, 'connections', 'connections/integrations/rules'],
      // Device rows moved from Data to Devices, and Devices to Connections; their old links follow them.
      [{ section: 'data', scrollTo: 'remote-control' }, 'connections', 'connections/devices/computers'],
      [{ section: 'data', scrollTo: 'agent-access' }, 'connections', 'connections/devices/agents'],
      // Account & privacy went: GitHub to Git, privacy mode to Agents & models, tool approvals to each agent.
      [{ section: 'account' }, 'git', 'git/git/github'],
      [{ section: 'account', scrollTo: 'github' }, 'git', 'git/git/github'],
      [{ section: 'account', scrollTo: 'privacy-mode' }, 'agents', 'agents/account/privacy'],
      [{ section: 'account', scrollTo: 'claude-tool-approvals' }, 'agents/claude', 'agents/claude/approvals'],
      [{ section: 'account', scrollTo: 'codex-tool-approvals' }, 'agents/codex', 'agents/codex/approvals'],
      // General's Windows terminal page joined Advanced's terminal; Advanced's storage joined Data's.
      [{ section: 'general', part: 'terminal' }, 'advanced', 'advanced/advanced/terminal'],
      [{ section: 'general', scrollTo: 'terminal-shell' }, 'advanced', 'advanced/advanced/terminal'],
      [{ section: 'general', scrollTo: 'new-terminal-menu' }, 'advanced', 'advanced/advanced/terminal'],
      [{ section: 'advanced', part: 'storage' }, 'data', 'data/data/storage'],
      [{ section: 'advanced', scrollTo: 'workspaces-folder' }, 'data', 'data/data/storage']
    ]
    for (const [link, page, heading] of links) expect(lands(link), JSON.stringify(link)).toEqual([page, heading])
    // The terminal is Advanced's on a Mac too.
    expect(lands({ section: 'general', part: 'terminal' }, 'darwin')).toEqual(['advanced', 'advanced/advanced/terminal'])
  })

  it('every setting in the registry lands under the heading of its part', () => {
    const pages = tree()
    for (const row of SETTINGS) {
      if (row.page.section === 'repo') continue
      const node = pageNode(pages, { ...(row.page as SettingsPage), scrollTo: row.id })
      expect(node, row.id).toBeTruthy()
      expect(node!.ref.section, row.id).toBe(row.page.section)
      if (row.part) expect(node!.ref.part, row.id).toBe(row.part)
      const parts = PAGE_PARTS[row.page.section as keyof typeof PAGE_PARTS]
      if (parts && row.page.section !== 'agents') expect(parts.map((p) => p.key), row.id).toContain(row.part)
    }
    // General's "Scripts run with" only pointed at Advanced's Script shell, and went.
    expect(SETTINGS.some((r) => r.id === 'scripts-run-with')).toBe(false)
  })
})

describe('the settings view', () => {
  beforeEach(() => {
    resetFake()
    fakeState.snapshot.repos = []
    fakeState.snapshot.repoSettings = {}
    fakeState.snapshot.platform = 'win32'
    fakeState.snapshot.settings.agentPrefs = {}
    fakeState.snapshot.settings.sound = 'chime'
    vi.mocked(openSettingsPage).mockClear()
    localStorage.clear()
    // Data & usage's Git backup reads its status as it opens.
    fakeApi.gitBackupStatus = vi.fn(async () => ({}))
    // An agent's sign-in shows its config folder under the home folder.
    fakeState.snapshot.homeDir = 'C:/Users/me'
  })
  afterEach(cleanup)

  it('a category is one page: its sections under their headings, with no Previous or Next', () => {
    render(<SettingsView page={{ section: 'general' }} />)
    expect(screen.getByRole('heading', { level: 1, name: 'General' })).toBeTruthy()
    for (const name of ['Language', 'Chat', 'Notifications', 'System']) expect(screen.getByRole('heading', { level: 2, name })).toBeTruthy()
    for (const row of ['language', 'message-send-key', 'notifications', 'keep-awake']) expect(document.getElementById(`setting-${row}`), row).toBeTruthy()
    // Windows' terminal shell is Advanced's now.
    expect(document.getElementById('setting-terminal-shell')).toBeNull()
    expect(screen.queryByRole('navigation', { name: 'Settings pages' })).toBeNull()
    const crumbs = screen.getByRole('navigation', { name: 'Where you are in Settings' })
    expect(crumbs.textContent).toBe('SettingsGeneral')
  })

  it('a category of several pages draws them one after another under its own heading', () => {
    render(<SettingsView page={{ section: 'data' }} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Data & usage' })).toBeTruthy()
    const storage = screen.getByRole('heading', { level: 2, name: 'Storage' }).closest('section')!
    // The workspaces folder moved in from Advanced's storage.
    expect(storage.querySelector('#setting-workspaces-folder')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Cost and turns' })).toBeTruthy()
    expect(document.getElementById('setting-resume-after-limit')).toBeTruthy()
  })

  it('a link to a heading scrolls to it on the page that holds it', async () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
    try {
      render(<SettingsView page={{ section: 'data', part: 'langfuse' }} />)
      await waitFor(() => expect(scrolled).toHaveBeenCalled())
      const target = scrolled.mock.contexts.at(-1) as HTMLElement
      expect(target.getAttribute('data-part')).toBe('langfuse')
      expect(target.closest('[data-member="data"]')).toBeTruthy()
    } finally {
      scrolled.mockRestore()
    }
  })

  it('a link to a row opens its page, lights the row and focuses its control', async () => {
    render(<SettingsView page={{ section: 'general', scrollTo: 'tray-icon' }} />)
    const row = document.getElementById('setting-tray-icon')!
    await waitFor(() => expect(document.querySelector('[data-ui-flash]')).toBeTruthy())
    expect(row.contains(document.querySelector('[data-ui-flash]'))).toBe(true)
    await waitFor(() => expect(document.activeElement).toBe(within(row).getByRole('switch')))
  })

  it('a found block with no single control takes focus itself, and lights its heading when tall', async () => {
    render(<SettingsView page={{ section: 'usage', scrollTo: 'usage-report' }} />)
    const section = document.getElementById('setting-usage-report')!
    expect(settingFlashParts(section)[0]).toBe(within(section).getByRole('heading', { level: 2, name: 'Cost and turns' }))
    await waitFor(() => expect(document.activeElement).toBe(section))
    expect(section.getAttribute('tabindex')).toBe('-1')
  })

  it('picking a search result leaves focus on the setting it found, not on the page (H2)', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<SettingsView page={{ section: 'general' }} />)
    await user.type(screen.getByRole('textbox', { name: 'Search settings' }), 'tray icon')
    await user.keyboard('{ArrowDown}')
    await user.keyboard('{Enter}')
    const target = vi.mocked(openSettingsPage).mock.calls[0][0] as SettingsPage
    expect(target).toMatchObject({ section: 'general', scrollTo: 'tray-icon' })
    // The result list went with the query, and the focus it held.
    expect(document.activeElement).toBe(document.body)
    rerender(<SettingsView page={target} />)
    const row = document.getElementById('setting-tray-icon')!
    await waitFor(() => expect(document.activeElement).toBe(within(row).getByRole('switch')))
  })

  it('Enter in the search box leaves focus there', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<SettingsView page={{ section: 'general' }} />)
    const box = screen.getByRole('textbox', { name: 'Search settings' })
    await user.type(box, 'tray icon{Enter}')
    rerender(<SettingsView page={vi.mocked(openSettingsPage).mock.calls[0][0] as SettingsPage} />)
    await waitFor(() => expect(document.querySelector('[data-ui-flash]')).toBeTruthy())
    expect(document.activeElement).toBe(box)
  })

  it('search fills the page with results grouped by category, counted in the menu; ↓ and Enter open one', async () => {
    const user = userEvent.setup()
    render(<SettingsView page={{ section: 'general' }} />)
    const box = screen.getByRole('textbox', { name: 'Search settings' })
    await user.type(box, 'tray icon')
    const results = screen.getByRole('region', { name: 'Matching settings' })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/match(es)? “tray icon”/)
    const general = within(results).getByRole('region', { name: 'General' })
    const row = within(general).getByRole('button', { name: /Tray icon/ })
    // Where it lives, and its current value.
    expect(row.textContent).toContain('Notifications')
    expect(within(row).getByText(/^(On|Off)$/)).toBeTruthy()
    // The menu counts the matches in each category.
    expect(within(screen.getByRole('tree', { name: 'Settings' })).getByRole('treeitem', { name: /^General/ }).textContent).toMatch(/found/)
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement?.matches('button.set-result-main')).toBe(true)
    await user.keyboard('{Enter}')
    expect(openSettingsPage).toHaveBeenCalledTimes(1)
    expect((box as HTMLInputElement).value).toBe('')
  })

  it('↑ from the first result goes back to the box, and Escape there clears it', async () => {
    const user = userEvent.setup()
    render(<SettingsView page={{ section: 'general' }} />)
    const box = screen.getByRole('textbox', { name: 'Search settings' }) as HTMLInputElement
    await user.type(box, 'theme')
    await user.keyboard('{ArrowDown}')
    await user.keyboard('{ArrowUp}')
    expect(document.activeElement).toBe(box)
    await user.keyboard('{ArrowDown}')
    await user.keyboard('{Escape}')
    expect(document.activeElement).toBe(box)
    expect(box.value).toBe('')
    expect(screen.queryByRole('region', { name: 'Matching settings' })).toBeNull()
  })

  it('search finds a heading on a page, and an agent that is not signed in can be fixed from its result', async () => {
    fakeApi.agentStatus = vi.fn(async (agent: string) => ({ agent, installed: true, ready: false }))
    const user = userEvent.setup()
    render(<SettingsView page={{ section: 'general' }} />)
    const box = screen.getByRole('textbox', { name: 'Search settings' })
    await user.type(box, 'langfuse')
    const data = within(screen.getByRole('region', { name: 'Matching settings' })).getByRole('region', { name: 'Data & usage' })
    expect(within(data).getAllByRole('button').some((b) => b.textContent?.startsWith('Langfuse'))).toBe(true)
    await user.clear(box)
    await user.type(box, 'claude code')
    const results = screen.getByRole('region', { name: 'Matching settings' })
    const fix = await within(results).findAllByRole('button', { name: 'Sign in' })
    await act(async () => fix[0].click())
    expect(openSettingsPage).toHaveBeenCalledWith({ section: 'agents', agent: 'claude', part: 'signin' })
  })

  it("the window's title names the page while Settings is open, and is put back after", () => {
    document.title = 'Foreman'
    const { rerender, unmount } = render(<SettingsView page={{ section: 'general' }} />)
    expect(document.title).toBe('Settings – General – Foreman')
    rerender(<SettingsView page={{ section: 'agents', agent: 'claude', part: 'accounts' }} />)
    expect(document.title).toBe('Settings – Claude Code – Foreman')
    unmount()
    expect(document.title).toBe('Foreman')
  })

  it('remembers the page it shows, without the row a link scrolled to', () => {
    const now = { repoIds: [], agentPrefs: {} }
    expect(lastSettingsPage(now)).toEqual({ section: 'quick' })
    render(<SettingsView page={{ section: 'agents', agent: 'claude', part: 'accounts', scrollTo: 'agent-accounts-claude' }} />)
    expect(lastSettingsPage(now)).toEqual({ section: 'agents', agent: 'claude' })
  })

  it('narrow, the menu folds into a Menu button that opens the same menu, focus on the open page', async () => {
    const original = window.ResizeObserver
    window.ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(el: Element) {
        this.callback([{ target: el, contentRect: { width: 500 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver)
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    try {
      const user = userEvent.setup()
      render(<SettingsView page={{ section: 'data' }} />)
      expect(screen.queryByRole('tree', { name: 'Settings' })).toBeNull()
      const menu = screen.getByRole('button', { name: 'Menu' })
      expect(menu.getAttribute('aria-expanded')).toBe('false')
      await user.click(menu)
      expect(menu.getAttribute('aria-expanded')).toBe('true')
      const pop = screen.getByRole('dialog', { name: 'Settings' })
      const current = within(pop).getByRole('treeitem', { name: /^Data & usage/ })
      await waitFor(() => expect(document.activeElement).toBe(current))
      await user.keyboard('{ArrowUp}{Enter}')
      expect(openSettingsPage).toHaveBeenLastCalledWith({ section: 'integrations' })
      expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull()
    } finally {
      window.ResizeObserver = original
    }
  })
})

describe('the page Settings opens on', () => {
  beforeEach(() => localStorage.clear())

  it('is Quick the first time, and the page used last after', () => {
    const now = { repoIds: ['r1'], agentPrefs: {} }
    expect(lastSettingsPage(now)).toEqual({ section: 'quick' })
    rememberSettingsPage({ section: 'data', part: 'langfuse', scrollTo: 'langfuse-export' })
    expect(lastSettingsPage(now)).toEqual({ section: 'data', part: 'langfuse' })
    rememberSettingsPage({ section: 'repo', repoId: 'r1', tab: 'scripts' })
    expect(lastSettingsPage(now)).toEqual({ section: 'repo', repoId: 'r1', tab: 'scripts' })
  })

  it('is Quick when that page is gone: a removed repository, an agent turned off, or something unreadable', () => {
    rememberSettingsPage({ section: 'repo', repoId: 'gone' })
    expect(lastSettingsPage({ repoIds: ['r1'] })).toEqual({ section: 'quick' })
    rememberSettingsPage({ section: 'agents', agent: 'qwen' })
    expect(lastSettingsPage({ repoIds: [], agentPrefs: {} })).toEqual({ section: 'quick' })
    expect(lastSettingsPage({ repoIds: [], agentPrefs: { qwen: { enabled: true } } as never })).toEqual({ section: 'agents', agent: 'qwen' })
    // A Full agent's page is always there.
    rememberSettingsPage({ section: 'agents', agent: 'codex' })
    expect(lastSettingsPage({ repoIds: [] })).toEqual({ section: 'agents', agent: 'codex' })
    localStorage.setItem('foreman:settingsPage', '{not json')
    expect(lastSettingsPage({ repoIds: [] })).toEqual({ section: 'quick' })
    localStorage.setItem('foreman:settingsPage', JSON.stringify({ section: 'nowhere' }))
    expect(lastSettingsPage({ repoIds: [] })).toEqual({ section: 'quick' })
  })
})
