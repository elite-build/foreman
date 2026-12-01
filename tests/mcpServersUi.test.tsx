// @vitest-environment jsdom
// Hosted MCP servers in Settings (docs/hosted-mcp.md §5): the Connections section and its cards, the three-step Add
// dialog, a server's page, a repository's switches, and the activity rows that name a server.
import './domShims'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AddMcpServerDialog } from '../src/renderer/src/components/settings/integrations/AddMcpServerDialog'
import { IntegrationsPage } from '../src/renderer/src/components/settings/integrations/IntegrationsPage'
import { McpServerPage } from '../src/renderer/src/components/settings/integrations/McpServerPage'
import { McpServersSection } from '../src/renderer/src/components/settings/integrations/McpServers'
import { RepoIntegrationsTab } from '../src/renderer/src/components/settings/integrations/RepoIntegrationsTab'
import { RepoMcpServers } from '../src/renderer/src/components/settings/integrations/RepoMcpServers'
import { fakeApi, fakeState, resetFake } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)

const TOOLS = [
  { name: 'notion-search', description: 'Search pages and databases', readOnly: true, tokens: 610, digest: 'a' },
  { name: 'notion-update-page', description: 'Change a page', readOnly: false, tokens: 480, digest: 'b' }
]

const server = (extra: Record<string, unknown> = {}) => ({
  id: 's1',
  name: 'Notion',
  slug: 'notion',
  url: 'https://mcp.notion.com/mcp',
  auth: 'oauth',
  rev: 1,
  access: 'ask',
  overrides: {},
  tools: TOOLS,
  createdAt: '2026-11-01T00:00:00.000Z',
  usedBy: 0,
  signedIn: true,
  ...extra
})

const repo = (id: string, name: string, mcp?: string[]) => ({ id, name, path: `/r/${name}`, integrations: mcp ? { mcp } : undefined })

beforeEach(() => {
  resetFake()
  fakeState.snapshot.integrations = { connections: [], rules: [], people: [], suggestions: {}, mcpServers: [] }
  fakeState.snapshot.repos = []
  fakeState.snapshot.workspaces = []
  fakeState.snapshot.settings.cloud = {}
  fakeState.settingsPage = null
})
afterEach(cleanup)

describe('Connections → MCP servers', () => {
  it('with none added, says what it is for, and a quick pick opens Add with its address and name filled in', async () => {
    const user = userEvent.setup()
    fakeApi.probeMcpServer = vi.fn(async () => ({ ok: true, url: 'https://mcp.notion.com/mcp', auth: 'oauth', suggestedName: 'Notion' }))
    render(<McpServersSection onOpen={() => undefined} />)
    expect(screen.getByRole('heading', { name: /MCP servers/ })).toBeTruthy()
    expect(screen.getByText(/every agent in the repositories you choose can use it/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add MCP server' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Add Notion' }))
    const dialog = screen.getByRole('dialog', { name: 'Add an MCP server' })
    expect((within(dialog).getByLabelText('Server address') as HTMLInputElement).value).toBe('https://mcp.notion.com/mcp')
    expect((within(dialog).getByLabelText('Name') as HTMLInputElement).value).toBe('Notion')
    await waitFor(() => expect(fakeApi.probeMcpServer).toHaveBeenCalledWith('https://mcp.notion.com/mcp'))
    expect(await within(dialog).findByText('This is an MCP server that signs in through your browser.')).toBeTruthy()
  })

  it('a card says whether it is signed in, as whom, its tools, its level and how many repositories use it', () => {
    fakeState.snapshot.integrations.mcpServers = [server({ account: 'Acme', usedBy: 3 }), server({ id: 's2', name: 'Sentry', slug: 'sentry', url: 'https://mcp.sentry.dev/mcp', access: 'read', tools: [TOOLS[0]] })]
    render(<McpServersSection onOpen={() => undefined} />)
    expect(screen.getAllByText('Signed in')).toHaveLength(2)
    expect(screen.getByText('mcp.notion.com · as Acme')).toBeTruthy()
    expect(screen.getByText('2 tools')).toBeTruthy()
    expect(screen.getByText('Read, and ask before changes')).toBeTruthy()
    expect(screen.getByText('Used by 3 repositories')).toBeTruthy()
    expect(screen.getByText('1 tool')).toBeTruthy()
    expect(screen.getByText('Not used yet')).toBeTruthy()
    // With servers there, the quick picks give way to the cards.
    expect(screen.queryByRole('button', { name: 'Add Notion' })).toBeNull()
    expect(screen.getByRole('button', { name: 'More for Notion' })).toBeTruthy()
  })

  it('a sign-in that ended shows in the status and in an error with Sign in again', async () => {
    const user = userEvent.setup()
    fakeState.snapshot.integrations.mcpServers = [server({ problem: 'refresh refused', usedBy: 2 })]
    fakeApi.signInMcpServer = vi.fn(() => new Promise(() => undefined))
    render(<McpServersSection onOpen={() => undefined} />)
    expect(screen.getByText('Sign-in ended')).toBeTruthy()
    expect(screen.getByText('Notion ended Foreman’s sign-in.')).toBeTruthy()
    expect(screen.getByText(/Agents in 2 repositories get no Notion tools/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Sign in again' }))
    expect(screen.getByRole('dialog', { name: 'Sign in to Notion' })).toBeTruthy()
    await waitFor(() => expect(fakeApi.signInMcpServer).toHaveBeenCalledWith('s1'))
  })

  it('Tools… opens the server’s page in place of the tabs, and Back returns focus to it', async () => {
    const user = userEvent.setup()
    fakeState.snapshot.integrations.mcpServers = [server()]
    fakeApi.integrationActivity = vi.fn(async () => [])
    render(<IntegrationsPage />)
    await user.click(screen.getByRole('button', { name: 'Tools…' }))
    const heading = screen.getByRole('heading', { level: 2, name: 'Notion' })
    expect(document.activeElement).toBe(heading)
    expect(screen.queryByRole('tablist')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Connections' }))
    expect(screen.getByRole('tablist')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Tools…' })))
  })
})

describe('Add MCP server', () => {
  it('probes the address, saves it, signs in, then sets the level and the repositories, in that order', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    fakeState.snapshot.repos = [repo('r1', 'foreman'), repo('r2', 'website')]
    const saved = server({ signedIn: false, tools: [] })
    const signedIn = server({ account: 'Acme' })
    fakeApi.probeMcpServer = vi.fn(async () => ({ ok: true, url: 'https://mcp.notion.com/mcp', auth: 'oauth', suggestedName: 'Notion' }))
    fakeApi.addMcpServer = vi.fn(async () => ({ ok: true, server: saved }))
    fakeApi.signInMcpServer = vi.fn(async () => ({ ok: true, server: signedIn }))
    fakeApi.updateMcpServer = vi.fn(async () => ({ ok: true, server: signedIn }))
    fakeApi.applyMcpServerToRepos = vi.fn(async () => undefined)
    render(<AddMcpServerDialog onClose={onClose} />)
    const dialog = screen.getByRole('dialog', { name: 'Add an MCP server' })
    const cont = within(dialog).getByRole('button', { name: 'Continue' }) as HTMLButtonElement
    expect(cont.disabled).toBe(true)
    await user.type(within(dialog).getByLabelText('Server address'), 'mcp.notion.com/mcp')
    await waitFor(() => expect((within(dialog).getByLabelText('Name') as HTMLInputElement).value).toBe('Notion'))
    const auth = within(dialog).getByRole('radiogroup', { name: 'Signs in with' })
    expect(within(auth).getByRole('radio', { name: 'Browser sign-in' }).getAttribute('aria-checked')).toBe('true')
    await user.click(cont)
    await waitFor(() => expect(fakeApi.addMcpServer).toHaveBeenCalledWith({ url: 'https://mcp.notion.com/mcp', name: 'Notion', auth: 'oauth' }))
    await waitFor(() => expect(fakeApi.signInMcpServer).toHaveBeenCalledWith('s1'))
    // Step 3: the suggested level is chosen; one repository is ticked.
    expect(await within(dialog).findByText('Notion · signed in as Acme')).toBeTruthy()
    expect((within(dialog).getByRole('radio', { name: /Read, and ask before changes/ }) as HTMLInputElement).checked).toBe(true)
    expect(within(dialog).getByText(/The 1 tool that changes things asks you in the chat first/)).toBeTruthy()
    await user.click(within(dialog).getByRole('checkbox', { name: 'foreman' }))
    await user.click(within(dialog).getByRole('button', { name: 'Add Notion' }))
    await waitFor(() => expect(fakeApi.applyMcpServerToRepos).toHaveBeenCalledWith('s1', ['r1']))
    expect(fakeApi.updateMcpServer).toHaveBeenCalledWith('s1', { access: 'ask' })
    const order = [fakeApi.probeMcpServer, fakeApi.addMcpServer, fakeApi.signInMcpServer, fakeApi.updateMcpServer, fakeApi.applyMcpServerToRepos].map((fn) => fn.mock.invocationCallOrder[0])
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(onClose).toHaveBeenCalled()
    cleanup()
    // Finished: nothing is taken back when the dialog goes.
    expect(fakeApi.removeMcpServer).toBeUndefined()
  })

  it('a key server shows a masked key field and goes straight to Access; leaving there removes what was saved', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    fakeApi.probeMcpServer = vi.fn(async () => ({ ok: true, url: 'https://mcp.acme.dev/mcp', auth: 'token', suggestedName: 'Acme' }))
    fakeApi.addMcpServer = vi.fn(async () => ({ ok: true, server: server({ id: 's9', name: 'Acme', auth: 'token' }) }))
    fakeApi.removeMcpServer = vi.fn(async () => undefined)
    const { unmount } = render(<AddMcpServerDialog onClose={onClose} />)
    await user.type(screen.getByLabelText('Server address'), 'https://mcp.acme.dev/mcp')
    const key = (await screen.findByLabelText('API key or token')) as HTMLInputElement
    expect(key.type).toBe('password')
    await user.type(key, 'secret')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(fakeApi.addMcpServer).toHaveBeenCalledWith({ url: 'https://mcp.acme.dev/mcp', name: 'Acme', auth: 'token', token: 'secret' }))
    expect(fakeApi.signInMcpServer).toBeUndefined()
    expect(await screen.findByRole('button', { name: 'Add Acme' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalled()
    unmount()
    await waitFor(() => expect(fakeApi.removeMcpServer).toHaveBeenCalledWith('s9'))
  })

  it('main’s refusals read as sentences: an address it couldn’t reach comes with the system’s reason', async () => {
    const user = userEvent.setup()
    fakeApi.probeMcpServer = vi.fn(async () => ({ ok: false, error: 'unreachable: getaddrinfo ENOTFOUND mcp.nowhere.dev' }))
    render(<AddMcpServerDialog onClose={() => undefined} />)
    await user.type(screen.getByLabelText('Server address'), 'mcp.nowhere.dev')
    expect((await screen.findByRole('alert')).textContent).toContain('Foreman couldn’t reach this address. getaddrinfo ENOTFOUND mcp.nowhere.dev')
  })

  it('a bad address says why under the field, before anything is probed', async () => {
    const user = userEvent.setup()
    fakeApi.probeMcpServer = vi.fn(async () => ({ ok: false, error: 'unreachable' }))
    render(<AddMcpServerDialog onClose={() => undefined} />)
    const field = screen.getByLabelText('Server address')
    await user.type(field, 'http://example.com/mcp')
    expect((await screen.findByRole('alert')).textContent).toContain('Use an https address')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(fakeApi.probeMcpServer).not.toHaveBeenCalled()
  })
})

describe('a server’s page', () => {
  beforeEach(() => {
    fakeState.snapshot.repos = [repo('r1', 'foreman', ['s1']), repo('r2', 'website')]
    fakeState.snapshot.workspaces = [{ id: 'w1', name: 'lisbon', repoId: 'r1' }]
    fakeApi.updateMcpServer = vi.fn(async () => ({ ok: true, server: server() }))
    fakeApi.integrationActivity = vi.fn(async () => [])
  })

  it('the level and each tool are radio groups; a tool set apart from the level is saved as its own setting', async () => {
    const user = userEvent.setup()
    fakeState.snapshot.integrations.mcpServers = [server()]
    render(<McpServerPage serverId="s1" onBack={() => undefined} />)
    const level = screen.getByRole('radiogroup', { name: 'What agents may do' })
    await user.click(within(level).getByRole('radio', { name: 'Read only' }))
    expect(fakeApi.updateMcpServer).toHaveBeenLastCalledWith('s1', { access: 'read' })
    // At "ask", the change tool asks; Allow sets it apart.
    const update = screen.getByRole('radiogroup', { name: 'What agents may do with notion-update-page' })
    expect(within(update).getByRole('radio', { name: 'Ask' }).getAttribute('aria-checked')).toBe('true')
    await user.click(within(update).getByRole('radio', { name: 'Allow' }))
    expect(fakeApi.updateMcpServer).toHaveBeenLastCalledWith('s1', { overrides: { 'notion-update-page': 'allow' } })
    const search = screen.getByRole('radiogroup', { name: 'What agents may do with notion-search' })
    await user.click(within(search).getByRole('radio', { name: 'Off' }))
    expect(fakeApi.updateMcpServer).toHaveBeenLastCalledWith('s1', { overrides: { 'notion-search': 'off' } })
    expect(screen.getByText('Reads')).toBeTruthy()
    expect(screen.getByText('Changes')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Set all to the level' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('a tool set apart says so, and Set all to the level clears every override', async () => {
    const user = userEvent.setup()
    fakeState.snapshot.integrations.mcpServers = [server({ overrides: { 'notion-update-page': 'off' } })]
    render(<McpServerPage serverId="s1" onBack={() => undefined} />)
    expect(screen.getByText('set apart: Off')).toBeTruthy()
    expect(screen.getByText('1 tool is set apart from this')).toBeTruthy()
    // Back to what the level gives it: it follows the level again.
    const update = screen.getByRole('radiogroup', { name: 'What agents may do with notion-update-page' })
    await user.click(within(update).getByRole('radio', { name: 'Ask' }))
    expect(fakeApi.updateMcpServer).toHaveBeenLastCalledWith('s1', { overrides: { 'notion-update-page': null } })
    await user.click(screen.getByRole('button', { name: 'Set all to the level' }))
    expect(fakeApi.updateMcpServer).toHaveBeenLastCalledWith('s1', { overrides: { 'notion-update-page': null } })
  })

  it('new tools start off and are flagged; Keep them off sets them off and clears the flag', async () => {
    const user = userEvent.setup()
    const added = { name: 'notion-delete-block', description: 'Delete a block', readOnly: false, tokens: 160, digest: 'c' }
    fakeState.snapshot.integrations.mcpServers = [server({ access: 'write', tools: [...TOOLS, added], newTools: ['notion-delete-block'], changedTools: ['notion-update-page'] })]
    render(<McpServerPage serverId="s1" onBack={() => undefined} />)
    expect(screen.getByText('Notion added 1 tool since you last looked.')).toBeTruthy()
    expect(screen.getByText('New')).toBeTruthy()
    expect(screen.getByText('Described differently')).toBeTruthy()
    const row = screen.getByRole('radiogroup', { name: 'What agents may do with notion-delete-block' })
    expect(within(row).getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true')
    await user.click(screen.getByRole('button', { name: 'Keep them off' }))
    expect(fakeApi.updateMcpServer).toHaveBeenLastCalledWith('s1', { overrides: { 'notion-delete-block': 'off' }, acknowledge: true })
    // Acknowledging keeps new tools off (main writes an Off for each); using the level then takes those away again.
    fakeApi.updateMcpServer.mockClear()
    await user.click(screen.getByRole('button', { name: 'Use the level for them' }))
    await waitFor(() => expect(fakeApi.updateMcpServer).toHaveBeenCalledTimes(2))
    expect(fakeApi.updateMcpServer.mock.calls).toEqual([
      ['s1', { acknowledge: true }],
      ['s1', { overrides: { 'notion-delete-block': null } }]
    ])
  })

  it('lists the repositories that use it and only this server’s activity, with what you answered', async () => {
    fakeState.snapshot.integrations.mcpServers = [server()]
    fakeApi.integrationActivity = vi.fn(async () => [
      { at: '2026-11-30T14:33:00.000Z', repoId: 'r1', workspaceId: 'w1', sessionId: 'x', connectionId: 's1', service: 'mcp', server: 'Notion', tool: 'notion-update-page', ok: true, answered: 'allowed' },
      { at: '2026-11-30T14:30:00.000Z', repoId: 'r1', workspaceId: 'w1', sessionId: 'x', connectionId: 's2', service: 'mcp', server: 'Sentry', tool: 'sentry-search', ok: true },
      { at: '2026-11-30T14:20:00.000Z', repoId: 'r1', workspaceId: 'w1', sessionId: 'x', connectionId: 'l1', service: 'linear', tool: 'get_issue', ok: true }
    ])
    render(<McpServerPage serverId="s1" onBack={() => undefined} />)
    expect(screen.getByText('foreman')).toBeTruthy()
    expect(screen.queryByText('website')).toBeNull()
    expect(await screen.findByText('You allowed')).toBeTruthy()
    expect(screen.getByText(/foreman · lisbon ·/)).toBeTruthy()
    expect(screen.queryByText('sentry-search')).toBeNull()
    expect(screen.queryByText('get_issue')).toBeNull()
  })
})

describe('Repository settings → Integrations → MCP servers', () => {
  it('each server has a switch named for it; turning it on asks main for this repository', async () => {
    const user = userEvent.setup()
    const r = repo('r1', 'foreman')
    fakeState.snapshot.repos = [r]
    fakeState.snapshot.integrations.mcpServers = [server()]
    fakeApi.repoMcpServers = vi.fn(async () => [{ serverId: 's1', on: false, ownServers: [], ownAllowed: false }])
    fakeApi.setRepoMcpServer = vi.fn(async () => undefined)
    render(<RepoMcpServers repo={r as any} />)
    expect(screen.getByText('Agents get no Notion tools in this repository.')).toBeTruthy()
    const toggle = screen.getByRole('switch', { name: 'Use Notion in this repository' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    await user.click(toggle)
    expect(fakeApi.setRepoMcpServer).toHaveBeenCalledWith('r1', 's1', { on: true })
  })

  it('on here: the level and tool count, and the person’s own server for it with Let it run too', async () => {
    const user = userEvent.setup()
    const r = repo('r1', 'foreman', ['s1'])
    fakeState.snapshot.repos = [r]
    fakeState.snapshot.integrations.mcpServers = [server({ account: 'Acme' })]
    fakeApi.repoMcpServers = vi.fn(async () => [{ serverId: 's1', on: true, ownServers: [{ name: 'notion', from: 'claude' }], ownAllowed: false }])
    fakeApi.setRepoMcpServer = vi.fn(async () => undefined)
    render(<RepoMcpServers repo={r as any} />)
    expect(screen.getByText('Acme · What agents may do: Read, and ask before changes · 2 of 2 tools')).toBeTruthy()
    expect(await screen.findByText(/Your own server notion \(Claude Code\) is off in this repository/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Let it run too' }))
    expect(fakeApi.setRepoMcpServer).toHaveBeenCalledWith('r1', 's1', { allowOwn: true })
  })

  it('with no servers, points to Connections', async () => {
    const user = userEvent.setup()
    const r = repo('r1', 'foreman')
    render(<RepoMcpServers repo={r as any} />)
    expect(screen.getByText(/No MCP servers yet/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Add one in Connections' }))
    const { storeModule } = await import('./rendererStore')
    expect(storeModule.openSettingsPage).toHaveBeenCalledWith({ section: 'integrations', scrollTo: 'integrations-mcp' })
  })

  it('the activity list names a hosted server’s call by the server, and says what you answered', async () => {
    const r = repo('r1', 'foreman', ['s1'])
    fakeState.snapshot.repos = [r]
    fakeState.snapshot.integrations.mcpServers = [server()]
    const none = (service: string) => ({ service, choice: 'default', resolution: { state: 'none', off: false }, ownServers: [], ownAllowed: false })
    fakeApi.repoIntegrations = vi.fn(async () => [none('github'), none('linear'), none('slack'), none('langfuse')])
    fakeApi.repoMcpServers = vi.fn(async () => [])
    fakeApi.integrationActivity = vi.fn(async () => [
      { at: '2026-11-30T14:33:00.000Z', repoId: 'r1', workspaceId: 'w1', sessionId: 'x', connectionId: 's1', service: 'mcp', server: 'Notion', tool: 'notion-create-pages', ok: true, answered: 'allowed' },
      { at: '2026-11-30T13:05:00.000Z', repoId: 'r1', workspaceId: 'w1', sessionId: 'x', connectionId: 's1', service: 'mcp', server: 'Notion', tool: 'notion-update-page', ok: false, answered: 'refused' },
      { at: '2026-11-30T12:00:00.000Z', repoId: 'r1', workspaceId: 'w1', sessionId: 'x', connectionId: 'l1', service: 'linear', tool: 'get_issue', ok: true }
    ])
    render(<RepoIntegrationsTab repo={r as any} />)
    const log = (await screen.findByText('notion-create-pages')).closest('.int-log') as HTMLElement
    const rows = [...log.querySelectorAll('.int-log-row .grow')].map((el) => el.textContent)
    expect(rows).toEqual(['Notion · notion-create-pages', 'Notion · notion-update-page', 'Linear · get_issue'])
    expect(within(log).getByText('You allowed')).toBeTruthy()
    expect(within(log).getByText('You said no')).toBeTruthy()
    expect(within(log).getByText('OK')).toBeTruthy()
  })
})
