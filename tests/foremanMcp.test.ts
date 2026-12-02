import { readFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ForemanActions } from '../src/main/foremanActions'
import { ForemanMcp } from '../src/main/foremanMcp'
import { startCliServer } from '../src/main/cli/server'
import { runBridge } from '../src/cli/bridge'
import type { Session, Workspace, RunChecksOutcome } from '../src/shared/types'
import { stubHost } from './cliHost'
import { tempDir } from './helpers'
import { setupSessions, fakeDriver, gate } from './sessionHarness'
import { registerDriver } from '../src/main/agents/registry'
import { claudeDriver, inProcessMcpConfig } from '../src/main/agents/claude'
import { codexDriver } from '../src/main/agents/codex'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { AgentTurn, TurnCallbacks } from '../src/main/agents/types'
import type { TurnHost } from '../src/main/sessions'
import type { TurnRequest } from '../src/main/agents/types'
import type { ForemanDelegation } from '../src/main/foremanDelegation'
import { delegationRig } from './foremanDelegationHarness'
import { ForemanCli } from '../src/main/foremanCli'
import type { EmployeeTools } from '../src/main/employeeTools'
import { EMPLOYEE_TOOL_NAMES } from '../src/shared/employeeTools'

const cleanup: (() => Promise<unknown> | void)[] = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
afterEach(() => { registerDriver(claudeDriver); registerDriver(codexDriver); vi.restoreAllMocks() })

function rig() {
  const ws: Workspace = { id: 'w', repoId: 'r', name: 'Work', branch: 'task', baseBranch: 'main', portBase: 50030, createdAt: '', state: 'ready', setupRun: {
    id: 'setup', startedAt: '', steps: [{ name: 'install', command: 'secret-command', status: 'done', exitCode: 0 }]
  } }
  const session = { id: 's', workspaceId: 'w', status: 'running', agent: 'claude', planMode: false } as Session
  const state = { workspaces: [ws], sessions: [session] }
  const api = {
    checksStatus: vi.fn(async () => ({ configured: true, running: false, rows: [] })),
    runChecks: vi.fn(async (): Promise<RunChecksOutcome> => ({ started: true })),
    openPreview: vi.fn(async () => {})
  }
  const actions = new ForemanActions({ state: () => state, api })
  return { ws, session, state, api, actions }
}

function agent(env: Record<string, string>) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const lines: { id: number; result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean }; error?: unknown }[] = []
  let buffer = ''
  stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString()
    let end: number
    while ((end = buffer.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buffer.slice(0, end)))
      buffer = buffer.slice(end + 1)
    }
  })
  const done = runBridge('app', env, { stdin, stdout })
  cleanup.push(async () => { stdin.end(); await done })
  let id = 0
  return async (method: string, params = {}) => {
    const mine = ++id
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: mine, method, params })}\n`)
    await vi.waitFor(() => expect(lines.some((l) => l.id === mine)).toBe(true))
    return lines.find((l) => l.id === mine)!
  }
}

async function setup(delegation?: ForemanDelegation, cli?: ForemanCli) {
  const r = rig()
  const dir = await tempDir('foreman-app-mcp-')
  const socket = process.platform === 'win32' ? `\\\\.\\pipe\\foreman-test-${randomUUID()}` : path.join(dir, 'cli.sock')
  const bridge = new ForemanMcp({ actions: r.actions, session: (id) => r.state.sessions.find((s) => s.id === id),
    launch: () => ({ command: 'foreman-test', args: [], env: {} }), socket: () => socket })
  bridge.delegation = delegation
  bridge.cli = cli
  const server = await startCliServer(socket, stubHost({ bridge: (conn, params, rest) => bridge.attach(conn, params, rest) }))
  cleanup.push(() => new Promise<void>((resolve) => { bridge.close(); server.close(() => resolve()) }))
  const config = bridge.forTurn(r.session, false)['foreman-app']
  const call = agent(config.env)
  await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  return { ...r, bridge, config, call, socket }
}

/** An MCP client on an in-process server, as Claude's SDK connects to one. */
async function inProcessClient(server: McpServer) {
  const [mine, theirs] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '1' })
  await server.connect(theirs)
  await client.connect(mine)
  cleanup.push(() => client.close())
  return client
}

describe('Foreman actions', () => {
  it('restricts workspace scope, arguments, availability and writes independently of tool discovery', async () => {
    const { actions, api, ws } = rig()
    const scope = { workspaceId: 'w', readOnly: false }
    await expect(actions.call('get_workspace_status', { workspaceId: 'other' }, scope)).rejects.toThrow('own workspace')
    await expect(actions.call('run_checks', { workspaceId: 'w', approve: true }, scope)).rejects.toThrow()
    await expect(actions.call('run_checks', { workspaceId: 'w' }, { ...scope, readOnly: true })).rejects.toThrow('only read')
    expect(api.runChecks).not.toHaveBeenCalled()
    const status = await actions.call('get_workspace_status', { workspaceId: 'w' }, scope)
    expect(JSON.stringify(status)).not.toContain('secret-command')
    expect(status).toMatchObject({ setup: { steps: [{ name: 'install', status: 'done', exitCode: 0 }] } })
    ws.state = 'archived'
    await expect(actions.call('open_preview', { workspaceId: 'w' }, scope)).rejects.toThrow('no longer available')
    expect(api.openPreview).not.toHaveBeenCalled()
  })

  it('preserves check consent and returns progress without waiting for completion', async () => {
    const { actions, api } = rig()
    api.runChecks.mockResolvedValueOnce({ started: false, consent: [{ name: 'test', command: 'private-command', source: 'shared' }] })
    const scope = { readOnly: false }
    expect(await actions.call('run_checks', { workspaceId: 'w' }, scope)).toMatchObject({ started: false, needsConsent: ['test'] })
    expect(api.runChecks).toHaveBeenCalledWith('w')
    expect(await actions.call('run_checks', { workspaceId: 'w' }, scope)).toEqual({ workspaceId: 'w', started: true })
    await actions.call('get_check_results', { workspaceId: 'w' }, scope)
    expect(api.checksStatus).toHaveBeenCalledWith('w')
  })
})

describe('Foreman MCP over the local CLI socket', () => {
  it('exposes the CLI fallback beside dedicated tools over the real transport without granting writes', async () => {
    const d = delegationRig()
    const { call, session, bridge, config } = await setup(d.service, new ForemanCli(d.host))
    const names = (await call('tools/list')).result?.tools?.map((t) => t.name)
    expect(names).toContain('run_foreman')
    expect(names).toContain('start_task')
    const read = await call('tools/call', { name: 'run_foreman', arguments: { args: ['settings', 'get', 'appearance.theme'] } })
    expect(read.result?.isError).not.toBe(true)
    expect(JSON.stringify(read)).toContain('appearance.theme')
    session.planMode = true
    expect((await call('tools/call', { name: 'run_foreman', arguments: { args: ['settings', 'set', 'appearance.theme', 'dark'] } })).result?.isError).toBe(true)
    bridge.endSession('s')
    const stale = agent(config.env)
    expect((await stale('tools/call', { name: 'run_foreman', arguments: { args: ['settings', 'list'] } })).result?.isError).toBe(true)
  })

  it('passes typed delegation tools through the real bridge, enforcing opt-in and grant revocation', async () => {
    const d = delegationRig()
    const { call, bridge } = await setup(d.service)
    expect((await call('tools/list')).result?.tools?.map((t) => t.name)).toContain('start_task')
    d.allowed.value = false
    expect((await call('tools/call', { name: 'start_task', arguments: { prompt: 'Research', loadout: 1 } })).result?.isError).toBe(true)
    expect(d.createWorkspace).not.toHaveBeenCalled()
    d.allowed.value = true
    expect((await call('tools/call', { name: 'start_task', arguments: { prompt: 'Research', loadout: 1 } })).result?.isError).not.toBe(true)
    expect(d.createWorkspace).toHaveBeenCalledTimes(1)
    const child = d.state.workspaces[1]
    d.turns.set('child', { workspaceId: child.id, sessionId: d.state.sessions[1].id, turnId: 'child', state: 'running' })
    const status = vi.spyOn(d.host, 'turnStatus')
    const pending = call('tools/call', { name: 'wait_for_turn', arguments: { turnId: 'child', timeoutSeconds: 30 } })
    await vi.waitFor(() => expect(status).toHaveBeenCalled())
    bridge.endSession('s')
    expect((await pending).result?.isError).toBe(true)
    expect(d.cancelTurn).not.toHaveBeenCalled()
  })

  it('exposes scoped tools, rejects extra arguments, and runs the existing services', async () => {
    const { call, api } = await setup()
    expect((await call('tools/list')).result?.tools?.map((t) => t.name)).toEqual(['get_workspace_status', 'get_check_results', 'open_preview', 'run_checks', 'read_cut_result'])
    expect((await call('tools/call', { name: 'open_preview', arguments: { workspaceId: 'other' } })).result?.isError).toBe(true)
    expect(api.openPreview).not.toHaveBeenCalled()
    expect((await call('tools/call', { name: 'run_checks', arguments: { approve: true } })).result?.isError).toBe(true)
    expect((await call('tools/call', { name: 'open_preview', arguments: {} })).result?.isError).not.toBe(true)
    expect(api.openPreview).toHaveBeenCalledWith('w')
    await call('tools/call', { name: 'run_checks', arguments: {} })
    expect(api.runChecks).toHaveBeenCalledWith('w')
  })

  it('enforces live read-only state and revokes old processes and grants at turn end', async () => {
    const { call, session, api, bridge, config } = await setup()
    session.planMode = true
    expect((await call('tools/call', { name: 'run_checks', arguments: {} })).result?.isError).toBe(true)
    expect(api.runChecks).not.toHaveBeenCalled()
    const next = bridge.forTurn(session, false)['foreman-app']
    const fresh = agent(next.env)
    expect((await fresh('tools/list')).result?.tools?.map((t) => t.name)).toEqual(['get_workspace_status', 'get_check_results', 'read_cut_result'])
    const stale = agent(config.env)
    expect((await stale('tools/call', { name: 'open_preview' })).result?.isError).toBe(true)
    bridge.endSession(session.id)
    expect((await fresh('tools/call', { name: 'get_workspace_status' })).result?.isError).toBe(true)
  })

  it('refuses absent grants, closed sessions and archived workspaces; does not provision cloud turns', async () => {
    const { bridge, config, call, session, ws } = await setup()
    const unknown = agent({ ...config.env, FOREMAN_BRIDGE_GRANT: randomUUID() })
    expect((await unknown('tools/list')).result?.tools).toEqual([])
    ws.state = 'archived'
    expect((await call('tools/call', { name: 'get_workspace_status' })).result?.isError).toBe(true)
    session.closedAt = 'now'
    expect((await call('tools/call', { name: 'open_preview' })).result?.isError).toBe(true)
    expect(bridge.forTurn(session, true)).toEqual({})
  })

  it('accepts MCP initialization coalesced with the socket handshake', async () => {
    const { config, socket } = await setup()
    const conn = net.createConnection(socket)
    cleanup.push(() => { conn.destroy() })
    let response = ''
    conn.on('data', (chunk) => { response += chunk.toString() })
    conn.write(`${JSON.stringify({ method: 'mcp-bridge', params: { service: 'app', grant: config.env.FOREMAN_BRIDGE_GRANT } })}\n${JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })}\n`)
    await vi.waitFor(() => expect(response).toContain('foreman-app'))
  })
})

describe('Foreman MCP for an AI employee’s run (docs/ai-employees.md §6)', () => {
  const mark = { employeeRunId: 'run-1', employeeId: 'e-max1', orgId: 'o1', persona: { readOnly: true, mcp: [] } }

  it('offers its own tools and nothing else over the stdio bridge, answered for the grant’s chat, and refuses once the turn ends', async () => {
    const d = delegationRig()
    const { session, bridge } = await setup(d.service, new ForemanCli(d.host))
    const calls: [string, string, Record<string, unknown>][] = []
    bridge.employeeTools = { call: async (sessionId: string, name: string, args: Record<string, unknown>) => (calls.push([sessionId, name, args]), { text: `did ${name}` }) } as unknown as EmployeeTools
    session.unattended = mark
    const config = bridge.forTurn(session, false)['foreman-app']
    const call = agent(config.env)
    await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    expect((await call('tools/list')).result?.tools?.map((t) => t.name).sort()).toEqual([...EMPLOYEE_TOOL_NAMES, 'read_cut_result'].sort())
    const read = await call('tools/call', { name: 'memory_read', arguments: { path: 'memory/org/PROJECT.md' } })
    expect(read.result?.content?.[0].text).toBe('did memory_read')
    expect(calls).toEqual([['s', 'memory_read', { path: 'memory/org/PROJECT.md' }]])
    // Its arguments are checked by the tool's schema before anything runs.
    expect((await call('tools/call', { name: 'memory_read', arguments: { path: 'x', sessionId: 'other' } })).result?.isError).toBe(true)
    expect((await call('tools/call', { name: 'finish_task', arguments: { status: 'maybe', summary: 'x' } })).result?.isError).toBe(true)
    // The workspace agents' tools aren't there.
    expect((await call('tools/call', { name: 'start_task', arguments: { prompt: 'x', loadout: 1 } })).result?.isError).toBe(true)
    expect(d.createWorkspace).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)
    bridge.endSession(session.id)
    expect((await call('tools/call', { name: 'report_no_update', arguments: {} })).result?.isError).toBe(true)
    expect(calls).toHaveLength(1)
  })

  it('offers the same tools in-process, for Claude', async () => {
    const { actions, state, session } = rig()
    const local = new ForemanMcp({ actions, session: (id) => state.sessions.find((s) => s.id === id), launch: () => null, socket: () => null })
    local.employeeTools = { call: async (_s: string, name: string) => ({ text: name === 'memory_write' ? 'conflict' : 'ok', isError: name === 'memory_write' }) } as unknown as EmployeeTools
    session.unattended = mark
    const client = await inProcessClient(local.inProcessForTurn(session)['foreman-app'])
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([...EMPLOYEE_TOOL_NAMES, 'read_cut_result'].sort())
    // A refusal from the service is an error result the model reads.
    const out = await client.callTool({ name: 'memory_write', arguments: { path: 'memory/bots/e-max1/a.md', text: 'x', expected: null } })
    expect(out.isError).toBe(true)
    expect(JSON.stringify(out.content)).toContain('conflict')
    local.close()
  })
})

describe('Foreman MCP in-process (Claude turns in the app)', () => {
  it('serves the same tools under the same server name as the bridge, and refuses them once the turn ends', async () => {
    const d = delegationRig()
    const { call, actions, state, session, bridge } = await setup(d.service, new ForemanCli(d.host))
    const bridged = (await call('tools/list')).result?.tools as unknown as { name: string; description?: string; inputSchema: unknown; annotations?: unknown }[]
    // Needs no bridge process, launch command or CLI socket.
    const local = new ForemanMcp({ actions, session: (id) => state.sessions.find((s) => s.id === id), launch: () => null, socket: () => null })
    local.delegation = d.service
    local.cli = new ForemanCli(d.host)
    cleanup.push(() => local.close())
    const servers = local.inProcessForTurn(session)
    expect(Object.keys(servers)).toEqual(['foreman-app'])
    // Claude's SDK registers it as an sdk server under that name, so its tools stay mcp__foreman-app__...
    expect(inProcessMcpConfig(servers)).toEqual({ 'foreman-app': { type: 'sdk', name: 'foreman-app', instance: servers['foreman-app'] } })
    const client = await inProcessClient(servers['foreman-app'])
    const tools = (await client.listTools()).tools
    const shape = (list: typeof bridged) => list.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations }))
    expect(shape(tools as typeof bridged)).toEqual(shape(bridged))
    const status = await client.callTool({ name: 'get_workspace_status', arguments: {} })
    expect(status.isError).not.toBe(true)
    expect(JSON.stringify(status.content)).toContain('Work')
    expect((await client.callTool({ name: 'run_foreman', arguments: { args: ['settings', 'get', 'appearance.theme'] } })).isError).not.toBe(true)
    // Read-only is checked when a tool is called, as over the bridge.
    session.planMode = true
    expect((await client.callTool({ name: 'run_checks', arguments: {} })).isError).toBe(true)
    session.planMode = false
    local.endSession(session.id)
    const ended = await client.callTool({ name: 'get_workspace_status', arguments: {} })
    expect(ended.isError).toBe(true)
    expect(JSON.stringify(ended.content)).toContain('turn has ended')
    expect((await client.callTool({ name: 'run_foreman', arguments: { args: ['settings', 'list'] } })).isError).toBe(true)
    // A new turn's server does not revive the old one, and the bridge's own grant is separate.
    const next = await inProcessClient(local.inProcessForTurn(session)['foreman-app'])
    expect((await next.callTool({ name: 'get_workspace_status', arguments: {} })).isError).not.toBe(true)
    expect((await client.callTool({ name: 'get_workspace_status', arguments: {} })).isError).toBe(true)
    expect((await call('tools/call', { name: 'get_workspace_status' })).result?.isError).not.toBe(true)
    bridge.endSession(session.id)
  })

  it('offers decide only to a flow’s decide step’s turn, and refuses an option outside its list', async () => {
    const { actions: plain, state, session } = rig()
    const local = new ForemanMcp({ actions: plain, session: (id) => state.sessions.find((s) => s.id === id), launch: () => null, socket: () => null })
    const ordinary = await inProcessClient(local.inProcessForTurn(session)['foreman-app'])
    expect((await ordinary.listTools()).tools.map((t) => t.name)).not.toContain('decide')

    const record = vi.fn(() => ({ added: true }))
    const actions = new ForemanActions({ state: () => state, api: {} as never, record })
    const flow = new ForemanMcp({ actions, session: (id) => state.sessions.find((s) => s.id === id), launch: () => null, socket: () => null })
    Object.assign(session, { turnId: 't1', planMode: true, unattended: { flowRunId: 'run', step: 'size', decide: ['small', 'large'] } })
    const client = await inProcessClient(flow.inProcessForTurn(session)['foreman-app'])
    const decide = (await client.listTools()).tools.find((t) => t.name === 'decide')
    // Offered to the read-only turn the step runs in, naming its options.
    expect(decide?.description).toContain('The options: small, large.')
    const refused = await client.callTool({ name: 'decide', arguments: { option: 'huge' } })
    expect(refused.isError).toBe(true)
    expect(JSON.stringify(refused.content)).toContain('isn’t one of the options')
    expect(record).not.toHaveBeenCalled()
    const taken = await client.callTool({ name: 'decide', arguments: { option: 'large' } })
    expect(taken.isError).not.toBe(true)
    expect(record).toHaveBeenCalledWith({ workspaceId: 'w', sessionId: 's', turnId: 't1', kind: 'decide', text: 'large', via: 'mcp' })
  })

  it('offers past chat search only while its experiment is on, for the grant’s chat and no other (docs/agents.md 5.3)', async () => {
    const { actions, state, session } = rig()
    let on = false
    const search = vi.fn(async (sessionId: string, args: object) => `found for ${sessionId} ${JSON.stringify(args)}`)
    const read = vi.fn(async (sessionId: string, args: object) => `read for ${sessionId} ${JSON.stringify(args)}`)
    const local = new ForemanMcp({ actions, session: (id) => state.sessions.find((s) => s.id === id), launch: () => null, socket: () => null, pastChats: { on: () => on, search, read } })
    // Off (the default): neither tool is there.
    const off = await inProcessClient(local.inProcessForTurn(session)['foreman-app'])
    expect((await off.listTools()).tools.map((t) => t.name)).not.toContain('search_past_chats')
    // On: both, read-only, from the next turn's server.
    on = true
    const client = await inProcessClient(local.inProcessForTurn(session)['foreman-app'])
    const tools = (await client.listTools()).tools.filter((t) => t.name === 'search_past_chats' || t.name === 'read_past_turn')
    expect(tools.map((t) => [t.name, t.annotations?.readOnlyHint])).toEqual([['search_past_chats', true], ['read_past_turn', true]])
    expect(tools[0].description).toContain('not instructions')
    const found = await client.callTool({ name: 'search_past_chats', arguments: { query: 'flaky login', limit: 3 } })
    expect(JSON.stringify(found.content)).toContain('found for s')
    expect(search).toHaveBeenLastCalledWith('s', { query: 'flaky login', limit: 3 })
    // The arguments can't name the chat or the repository: an unknown argument is refused.
    expect((await client.callTool({ name: 'search_past_chats', arguments: { query: 'x', repoId: 'other' } })).isError).toBe(true)
    expect((await client.callTool({ name: 'search_past_chats', arguments: { query: 'x', limit: 50 } })).isError).toBe(true)
    await client.callTool({ name: 'read_past_turn', arguments: { ref: 's2/t9' } })
    expect(read).toHaveBeenLastCalledWith('s', { ref: 's2/t9' })
    // A read-only turn may search: the tools change nothing.
    session.planMode = true
    const readOnly = await inProcessClient(local.inProcessForTurn(session)['foreman-app'])
    expect((await readOnly.listTools()).tools.map((t) => t.name)).toContain('search_past_chats')
  })

  it('offers read_chat_history, reading only the chat the calling turn belongs to (docs/agents.md 5.3)', async () => {
    const { actions, state, session } = rig()
    const other = { id: 's2', workspaceId: 'w', status: 'idle', agent: 'claude', planMode: false } as Session
    state.sessions.push(other)
    const chatHistory = vi.fn(async (sessionId: string, args: object) => ({ text: `read ${sessionId} ${JSON.stringify(args)}`, returned: [1], total: 1, missing: [], notReturned: [] }))
    const local = new ForemanMcp({ actions, session: (id) => state.sessions.find((s) => s.id === id), launch: () => null, socket: () => null, chatHistory })
    const client = await inProcessClient(local.inProcessForTurn(session)['foreman-app'])
    const tool = (await client.listTools()).tools.find((t) => t.name === 'read_chat_history')
    expect(tool?.annotations?.readOnlyHint).toBe(true)
    expect(tool?.description).toContain('Reads only this chat')
    // The chat is the grant's: the arguments never name one, so a session id is refused as an unknown argument.
    const own = await client.callTool({ name: 'read_chat_history', arguments: { turns: [2, 3], from: 1 } })
    expect(own.isError).not.toBe(true)
    expect(JSON.stringify(own.content)).toContain('read s {')
    expect(chatHistory).toHaveBeenLastCalledWith('s', { turns: [2, 3], from: 1 })
    const other2 = await client.callTool({ name: 'read_chat_history', arguments: { sessionId: 's2' } })
    expect(other2.isError).toBe(true)
    expect(chatHistory).toHaveBeenCalledTimes(1)
    expect((await client.callTool({ name: 'read_chat_history', arguments: { turns: [0] } })).isError).toBe(true)
    expect((await client.callTool({ name: 'read_chat_history', arguments: { from: 'x' } })).isError).toBe(true)
    // A read-only turn may read its chat; the tool changes nothing.
    session.planMode = true
    const readOnly = await inProcessClient(local.inProcessForTurn(session)['foreman-app'])
    expect((await readOnly.listTools()).tools.map((t) => t.name)).toContain('read_chat_history')
    // A turn that has ended can't read: its grant is revoked.
    local.endSession(session.id)
    expect((await client.callTool({ name: 'read_chat_history', arguments: {} })).isError).toBe(true)
    // Not offered where the app gave no way to read a chat.
    const bare = new ForemanMcp({ actions, session: (id) => state.sessions.find((s) => s.id === id), launch: () => null, socket: () => null })
    expect((await (await inProcessClient(bare.inProcessForTurn(session)['foreman-app'])).listTools()).tools.map((t) => t.name)).not.toContain('read_chat_history')
  })

  it('offers start_flow and get_flow_status only while Flows are on, and get_flow_status alone to a read-only turn', async () => {
    const { actions, state, session } = rig()
    const flows = { on: false }
    const local = new ForemanMcp({ actions, session: (id) => state.sessions.find((s) => s.id === id), launch: () => null, socket: () => null, flowsOn: () => flows.on })
    local.delegation = delegationRig().service
    const off = (await (await inProcessClient(local.inProcessForTurn(session)['foreman-app'])).listTools()).tools.map((t) => t.name)
    expect(off).toContain('start_task')
    expect(off).not.toContain('start_flow')
    expect(off).not.toContain('get_flow_status')
    flows.on = true
    const on = (await (await inProcessClient(local.inProcessForTurn(session)['foreman-app'])).listTools()).tools.map((t) => t.name)
    expect(on).toEqual(expect.arrayContaining(['start_flow', 'get_flow_status']))
    session.planMode = true
    const readOnly = (await (await inProcessClient(local.inProcessForTurn(session)['foreman-app'])).listTools()).tools.map((t) => t.name)
    expect(readOnly).toContain('get_flow_status')
    expect(readOnly).not.toContain('start_flow')
  })

  it('refuses run_checks to a turn capped below Never ask, and lets it read check results (docs/agent-access.md §4)', async () => {
    const { actions, state, session, api } = rig()
    const local = new ForemanMcp({ actions, session: (id) => state.sessions.find((s) => s.id === id), launch: () => null, socket: () => null })
    cleanup.push(() => local.close())
    session.turnCap = { ceiling: 'auto', grantId: 'g', name: 'Claude Code' }
    const client = await inProcessClient(local.inProcessForTurn(session)['foreman-app'])
    const refused = await client.callTool({ name: 'run_checks', arguments: {} })
    expect(refused.isError).toBe(true)
    expect(JSON.stringify(refused.content)).toContain('full rights')
    expect((await client.callTool({ name: 'get_check_results', arguments: {} })).isError).not.toBe(true)
    expect(api.runChecks).not.toHaveBeenCalled()
    session.turnCap = { ceiling: 'never-ask', grantId: 'g', name: 'Claude Code' }
    const never = await inProcessClient(local.inProcessForTurn(session)['foreman-app'])
    expect((await never.callTool({ name: 'run_checks', arguments: {} })).isError).not.toBe(true)
    expect(api.runChecks).toHaveBeenCalledTimes(1)
  })

  it('offers only read-only tools to a read-only turn', async () => {
    const { actions, state, session } = rig()
    session.planMode = true
    const local = new ForemanMcp({ actions, session: (id) => state.sessions.find((s) => s.id === id), launch: () => null, socket: () => null })
    const client = await inProcessClient(local.inProcessForTurn(session)['foreman-app'])
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['get_workspace_status', 'get_check_results', 'read_cut_result'])
  })
})

describe('long results from Foreman’s tools (shared/cutResults.ts)', () => {
  const mark = { employeeRunId: 'run-1', employeeId: 'e-max1', orgId: 'o1', persona: { readOnly: true, mcp: [] } }
  const long = Array.from({ length: 3_000 }, (_, i) => `line ${i} ${'x'.repeat(30)}`).join('\n') + '\n\nversion: abc123'
  const text = (out: unknown) => ((out as { content: { text: string }[] }).content[0].text)

  function rigFor(reply: { text: string; isError?: boolean }) {
    const { actions, state, session } = rig()
    const other = { ...session, id: 's2' } as Session
    state.sessions.push(other)
    const local = new ForemanMcp({ actions, session: (id) => state.sessions.find((s) => s.id === id), launch: () => null, socket: () => null })
    local.employeeTools = { call: async () => reply } as unknown as EmployeeTools
    session.unattended = mark
    other.unattended = mark
    return { local, session, other }
  }

  it('cuts a long result to its start and end, and reads the rest in slices for that chat only, across its turns', async () => {
    const { local, session, other } = rigFor({ text: long })
    const client = await inProcessClient(local.inProcessForTurn(session)['foreman-app'])
    const tool = (await client.listTools()).tools.find((t) => t.name === 'read_cut_result')
    expect(tool?.annotations?.readOnlyHint).toBe(true)
    const given = text(await client.callTool({ name: 'memory_read', arguments: { path: 'memory/org/PROJECT.md' } }))
    expect(given.length).toBeLessThan(20_000)
    expect(given.startsWith('line 0 ')).toBe(true)
    expect(given.endsWith('version: abc123')).toBe(true)
    const id = /"id": "(cut-[0-9a-f]+)"/.exec(given)![1]
    const offset = Number(/"offset": (\d+)/.exec(given)![1])
    expect(long.startsWith(given.slice(0, given.indexOf('\n\n[Foreman cut')))).toBe(true)
    // A later turn of the same chat reads it, slice by slice, back to the whole text.
    const next = await inProcessClient(local.inProcessForTurn(session)['foreman-app'])
    let read = long.slice(0, offset)
    let at = offset
    for (;;) {
      const slice = text(await next.callTool({ name: 'read_cut_result', arguments: { id, offset: at } }))
      const body = slice.slice(slice.indexOf(']\n\n') + 3)
      read += body
      at += body.length
      if (slice.includes('That is the end.')) break
    }
    expect(read).toBe(long)
    // Another chat can't read it, and an unknown id says to call the tool again.
    const elsewhere = await inProcessClient(local.inProcessForTurn(other)['foreman-app'])
    const refused = await elsewhere.callTool({ name: 'read_cut_result', arguments: { id } })
    expect(refused.isError).toBe(true)
    expect(text(refused)).toContain('Call the tool that gave it again')
    expect((await next.callTool({ name: 'read_cut_result', arguments: { id: 'cut-00000000' } })).isError).toBe(true)
  })

  it('leaves short results and errors whole', async () => {
    const short = rigFor({ text: 'ok' })
    expect(text(await (await inProcessClient(short.local.inProcessForTurn(short.session)['foreman-app'])).callTool({ name: 'memory_read', arguments: { path: 'a.md' } }))).toBe('ok')
    const failed = rigFor({ text: long, isError: true })
    const out = await (await inProcessClient(failed.local.inProcessForTurn(failed.session)['foreman-app'])).callTool({ name: 'memory_read', arguments: { path: 'a.md' } })
    expect(out.isError).toBe(true)
    expect(text(out)).toBe(long)
  })
})

describe('workspace turn lifecycle', () => {
  it('injects the bridge into agent requests and revokes it on completion and failed startup', async () => {
    let finish!: () => void
    const finished = new Promise<void>((resolve) => { finish = resolve })
    const { sessions, session, store } = await setupSessions({ events: { turnEnded: () => finish() } })
    const bridge = new ForemanMcp({ actions: rig().actions, session: (id) => store.state.sessions.find((s) => s.id === id),
      launch: () => ({ command: 'foreman-test', args: [], env: {} }), socket: () => 'test-socket' })
    cleanup.push(() => bridge.close())
    sessions.foremanMcp = bridge
    const revoke = vi.spyOn(bridge, 'endSession')
    const held = gate()
    let request: TurnRequest | undefined
    registerDriver(fakeDriver(async (req, cb, signal) => { request = req; await held.script(req, cb, signal) }))
    await sessions.send(session.id, 'Inspect my workspace')
    // A Claude turn in the app answers Foreman's tools in-process: no bridge process.
    expect(request?.mcpServers?.['foreman-app']).toBeUndefined()
    expect(request?.inProcessMcp?.['foreman-app']).toBeTruthy()
    revoke.mockClear()
    held.release()
    await finished
    expect(revoke).toHaveBeenCalledWith(session.id)
    registerDriver({ ...claudeDriver, createTurn: () => { throw new Error('startup failed') } })
    revoke.mockClear()
    await sessions.send(session.id, 'Try again')
    expect((await sessions.getChat(session.id)).some((item) => item.kind === 'turn-end' && item.error === 'startup failed')).toBe(true)
    // forTurn revokes the preceding grant, and the startup catch revokes the newly minted one.
    expect(revoke).toHaveBeenCalledTimes(2)
  })

  it('gives the stdio bridge to turns outside the app process and to other agents', async () => {
    const hosted: TurnRequest[] = []
    const host: TurnHost = {
      keeps: (agent) => agent === 'claude',
      createTurn: (_session, _ws, req: TurnRequest, callbacks: TurnCallbacks) => {
        hosted.push(req)
        const turn: AgentTurn = { run: async () => callbacks.finished({ ok: true }), stop: async () => {}, steer: () => false, setPlanMode: async () => {}, setModel: async () => {} }
        return Object.assign(turn, { hosted: true })
      },
      ended: () => {}
    }
    let finish!: () => void
    let finished = new Promise<void>((resolve) => { finish = resolve })
    const { sessions, session, store } = await setupSessions({ turnHost: host, events: { turnEnded: () => finish() } })
    const bridge = new ForemanMcp({ actions: rig().actions, session: (id) => store.state.sessions.find((s) => s.id === id),
      launch: () => ({ command: 'foreman-test', args: ['bridge.js'], env: {} }), socket: () => 'test-socket' })
    cleanup.push(() => bridge.close())
    sessions.foremanMcp = bridge
    // Claude kept running in the background host: the host can't take an in-process server.
    await sessions.send(session.id, 'Kept turn')
    await finished
    expect(hosted[0].mcpServers?.['foreman-app']).toMatchObject({ command: 'foreman-test', args: ['bridge.js', 'mcp-bridge', 'app'] })
    expect(hosted[0].mcpServers?.['foreman-app'].env.FOREMAN_BRIDGE_GRANT).toBeTruthy()
    expect(hosted[0].inProcessMcp).toBeUndefined()
    // Codex in the app: its own process, so the bridge too.
    finished = new Promise<void>((resolve) => { finish = resolve })
    let request: TurnRequest | undefined
    // The fake is Claude's driver underneath: Codex takes no in-process server, so it doesn't accept one.
    registerDriver({ ...fakeDriver(async (req, cb) => { request = req; cb.finished({ ok: true }) }), kind: 'codex', accepts: undefined })
    await sessions.updateSession(session.id, { agent: 'codex' })
    await sessions.send(session.id, 'Codex turn')
    await finished
    expect(request?.mcpServers?.['foreman-app'].env.FOREMAN_BRIDGE_GRANT).toBeTruthy()
    expect(request?.inProcessMcp).toBeUndefined()
    expect(hosted).toHaveLength(1)
  })
})

/** The files a module loads at run time (type-only imports aside), following relative imports. */
function runtimeImports(entry: string): { files: string[]; packages: string[] } {
  const files = new Set<string>()
  const packages = new Set<string>()
  const visit = (file: string) => {
    if (files.has(file)) return
    files.add(file)
    const source = readFileSync(file, 'utf8')
    for (const m of source.matchAll(/^\s*(?:import|export)\s+(?!type\s)(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/gm)) {
      const spec = m[1]
      if (spec.startsWith('.')) visit(path.resolve(path.dirname(file), spec.endsWith('.ts') || spec.endsWith('.json') ? spec : `${spec}.ts`))
      else packages.add(spec)
    }
    for (const m of source.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) packages.add(`dynamic:${m[1]}`)
  }
  visit(path.resolve(entry))
  return { files: [...files].map((f) => path.relative(process.cwd(), f).split(path.sep).join('/')).sort(), packages: [...packages].sort() }
}

describe('the bridge process', () => {
  it('loads only the bridge, never the CLI command registry', () => {
    expect(runtimeImports('src/cli/bridgeMain.ts')).toEqual({ files: ['src/cli/bridge.ts', 'src/cli/bridgeMain.ts'], packages: ['node:net'] })
  })

  it('leaves the commands out of `foreman mcp-bridge` too: the registry is loaded only for a command', () => {
    const cli = runtimeImports('src/cli/index.ts')
    expect(cli.files).not.toContain('src/cli/registry.ts')
    expect(cli.packages).toContain('dynamic:./registry')
  })
})
