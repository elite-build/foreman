// The integration bridge end to end: an agent's `foreman mcp-bridge linear` (src/cli/bridge.ts)
// pipes MCP JSON-RPC over the app's real CLI socket server to the bridge, which checks the grant
// and forwards allowed calls to a hosted MCP server, here a real MCP server over Streamable HTTP
// standing in for Linear's. The key never appears in what agents are given.
import http from 'node:http'
import type net from 'node:net'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runBridge } from '../src/cli/bridge'
import { socketPath } from '../src/cli/protocol'
import { startCliServer, type CliHost } from '../src/main/cliServer'
import { Environment } from '../src/main/environment'
import { claudeDriver } from '../src/main/agents/claude'
import { codexDriver } from '../src/main/agents/codex'
import { opencodeDriver } from '../src/main/agents/opencode'
import { HostedMcp, KEY_REFUSED } from '../src/main/hostedMcp'
import { IntegrationBridge, sdkUpstream, type BridgeActionBroker, type BridgeDeps, type HostedApproval } from '../src/main/integrationBridge'
import { Integrations, secretKey } from '../src/main/integrations'
import { SecretStore, type Encryptor } from '../src/main/secrets'
import { Store } from '../src/main/store'
import type { Repo } from '../src/shared/types'
import { fakeClient, fakeServer, tool, type FakeServer } from './fakeHostedMcp'
import { tempDir } from './helpers'

const plain: Encryptor = { available: () => true, encrypt: (s) => Buffer.from(s), decrypt: (b) => b.toString() }

// ---- a stand-in for Linear's hosted MCP server ----

interface Upstream {
  url: string
  auth: string[]
  calls: string[]
  close(): Promise<void>
}

async function fakeLinear(key: string): Promise<Upstream> {
  const auth: string[] = []
  const calls: string[] = []
  const server = http.createServer(async (req, res) => {
    auth.push(String(req.headers.authorization ?? ''))
    if (req.headers.authorization !== `Bearer ${key}`) {
      res.writeHead(401).end()
      return
    }
    const mcp = new Server({ name: 'fake-linear', version: '1' }, { capabilities: { tools: {} } })
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        { name: 'get_issue', description: 'Read an issue', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } },
        { name: 'save_comment', description: 'Comment on an issue', inputSchema: { type: 'object', properties: { id: { type: 'string' }, body: { type: 'string' } } } }
      ]
    }))
    mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
      calls.push(`${req.url} ${request.params.name}`)
      return { content: [{ type: 'text', text: `${request.params.name} ${JSON.stringify(request.params.arguments)}` }] }
    })
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => void transport.close())
    await mcp.connect(transport)
    let body = ''
    for await (const chunk of req) body += chunk
    await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as net.AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}`,
    auth,
    calls,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections()
        server.close(() => r())
      })
  }
}

// ---- the app side ----

async function rig() {
  const dir = await tempDir('foreman-bridge-')
  const store = new Store(dir)
  await store.load()
  const secrets = new SecretStore(path.join(dir, 'secrets.bin'), plain)
  const root = await tempDir('foreman-bridge-repo-')
  store.state.repos.push({ id: 'r', name: 'web', rootPath: root, defaultBranch: 'main', remote: 'origin', hasOrigin: true, local: {}, createdAt: 'x' } as Repo)
  const repo = (id: string) => {
    const r = store.state.repos.find((x) => x.id === id)
    if (!r) throw new Error('no repo')
    return r
  }
  const environment = new Environment(secrets, () => store.state.settings, repo)
  const linearOrg = (key: string) => (key.startsWith('lin_acme') ? { id: 'org-acme', name: 'Acme', urlKey: 'acme' } : { id: 'org-me', name: 'Lab', urlKey: 'lab' })
  const slackPosts: Record<string, unknown>[] = []
  const langfuseAsked: { url: URL; auth: string }[] = []
  const fetchStub = (async (_url: string, init: RequestInit) => {
    if (String(_url).startsWith('https://cloud.langfuse.com/api/public/')) {
      const url = new URL(String(_url))
      langfuseAsked.push({ url, auth: new Headers(init.headers).get('authorization') ?? '' })
      if (url.pathname.endsWith('/projects')) return Response.json({ data: [{ id: 'p-kite', name: 'Kite' }] })
      return Response.json({ data: [{ id: 'o1', traceId: 't1', projectId: 'p-kite', startTime: '2026-10-29T10:00:00Z', level: 'ERROR', statusMessage: 'tool timed out' }] })
    }
    if (String(_url).startsWith('https://slack.com/api/')) {
      if (String(_url).includes('auth.test')) return Response.json({ ok: true, team: 'Acme', team_id: 'T1', user: 'foreman', user_id: 'UBOT' })
      slackPosts.push(JSON.parse(String(init.body)))
      return Response.json({ ok: true, channel: 'C1', ts: '1.2' })
    }
    const key = new Headers(init.headers).get('authorization') ?? ''
    const q = JSON.parse(String(init.body)).query as string
    const body = q.includes('integrations') ? { data: { integrations: { nodes: [] } } } : { data: { viewer: { id: 'u', name: 'Yatin', organization: linearOrg(key) } } }
    return new Response(JSON.stringify(body), { status: 200 })
  }) as unknown as typeof fetch
  const integrations = new Integrations({
    store,
    secrets,
    repo,
    repoGithubToken: (id) => environment.repoGithubToken(id),
    remoteUrl: async () => null,
    githubAccounts: async () => [],
    accountToken: () => '',
    activeLogin: async () => undefined,
    changed: () => undefined,
    fetch: fetchStub,
    home: dir
  })
  return { dir, store, secrets, integrations, slackPosts, langfuseAsked, fetch: fetchStub }
}

describe('the integration bridge', () => {
  let upstream: Upstream
  let cli: net.Server | null = null
  let bridges: IntegrationBridge[] = []
  beforeEach(async () => {
    upstream = await fakeLinear('lin_acme')
  })
  afterEach(async () => {
    await Promise.all(bridges.map((b) => b.close()))
    bridges = []
    await upstream.close()
    await new Promise<void>((r) => (cli ? cli.close(() => r()) : r()))
    cli = null
  })

  async function setup(platform: NodeJS.Platform = 'darwin', actions?: BridgeActionBroker, extra?: (r: Awaited<ReturnType<typeof rig>>) => Partial<BridgeDeps>) {
    const r = await rig()
    const more = extra?.(r) ?? {}
    const added = await r.integrations.addConnection({ service: 'linear', name: 'Acme Linear', auth: { kind: 'token' }, token: 'lin_acme' })
    if (!added.ok) throw new Error(added.error)
    const urls: string[] = []
    const socket = socketPath(r.dir)
    const bridge = new IntegrationBridge({
      integrations: r.integrations,
      // The bridge policy is POSIX-only today; exercise that policy over the host's
      // native socket transport, and cover the Windows refusal separately below.
      platform,
      launch: () => ({ command: '/Applications/Foreman.app/Contents/MacOS/Foreman', args: ['/app.asar/out/main/cli.js'], env: { ELECTRON_RUN_AS_NODE: '1' } }),
      socket: () => socket,
      fetch: r.fetch,
      ...(actions ? { actions: () => actions } : {}),
      // Linear's URLs, served by the stand-in (the path says which endpoint was asked for).
      upstream: (url, token) => {
        urls.push(url)
        return sdkUpstream(`${upstream.url}${new URL(url).pathname}`, token)
      },
      ...more
    })
    bridges.push(bridge)
    const attach: NonNullable<CliHost['bridge']> = (conn, params, rest) => bridge.attach(conn, params, rest)
    cli = await startCliServer(socket, { bridge: attach } as CliHost)
    return { ...r, bridge, connection: added.connection, urls, socket }
  }

  /** Start `foreman mcp-bridge linear` as an agent would, and talk MCP to it. */
  function agent(env: Record<string, string>, service = 'linear') {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const lines: Record<string, unknown>[] = []
    let buffer = ''
    stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString()
      let end: number
      while ((end = buffer.indexOf('\n')) >= 0) {
        lines.push(JSON.parse(buffer.slice(0, end)))
        buffer = buffer.slice(end + 1)
      }
    })
    const done = runBridge(service, env, { stdin, stdout })
    let id = 0
    const call = async (method: string, params: Record<string, unknown> = {}) => {
      const mine = ++id
      stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: mine, method, params })}\n`)
      for (let i = 0; i < 400; i++) {
        const hit = lines.find((l) => l.id === mine)
        if (hit) return hit as { result?: Record<string, unknown>; error?: { message: string } }
        await new Promise((r) => setTimeout(r, 10))
      }
      throw new Error(`no reply to ${method}`)
    }
    return { call, close: () => (stdin.end(), done) }
  }

  const turnInput = { sessionId: 's1', workspaceId: 'w1', repoId: 'r', cwd: '/w', supportsMcp: true }

  it('leaves out an integration switched off in the workspace: no server, one line, and the receipt says so', async () => {
    const { bridge } = await setup()
    const first = bridge.forTurn(turnInput)
    expect(first.servers['foreman-linear']).toBeDefined()
    const off = bridge.forTurn({ ...turnInput, choices: { linear: false }, last: first.snapshot })
    expect(off.servers).toEqual({})
    expect(off.notes).toEqual([expect.stringContaining('Linear: switched off in this workspace')])
    expect(off.snapshot.find((s) => s.service === 'linear')).toMatchObject({ state: 'ready', off: true })
    expect(off.changed).toEqual([{ service: 'linear', was: 'Acme Linear', off: true }])
    const back = bridge.forTurn({ ...turnInput, choices: { linear: true }, last: off.snapshot })
    expect(back.servers['foreman-linear']).toBeDefined()
    expect(back.changed).toEqual([{ service: 'linear', now: 'Acme Linear' }])
  })

  it('starts from the connection’s default, a repository override over it, and the workspace’s switch over both', async () => {
    const { bridge, integrations, connection, store } = await setup()
    const updated = await integrations.updateConnection(connection.id, { startsOff: true })
    // What new workspaces start with grants nothing, so running turns' grants stay good.
    expect(updated.ok && updated.connection.rev).toBe(connection.rev)
    expect(bridge.forTurn(turnInput).servers['foreman-linear']).toBeUndefined()
    integrations.setRepoOptions('r', { starts: { linear: 'on' } })
    expect(bridge.forTurn(turnInput).servers['foreman-linear']).toBeDefined()
    expect(bridge.forTurn({ ...turnInput, choices: { linear: false } }).servers['foreman-linear']).toBeUndefined()
    integrations.setRepoOptions('r', { starts: { linear: 'default' } })
    expect(store.state.repos[0].integrations?.starts).toBeUndefined()
    expect(bridge.forTurn({ ...turnInput, choices: { linear: true } }).servers['foreman-linear']).toBeDefined()
  })

  it('counts the tools a repository’s integrations would give agents', async () => {
    const { bridge, integrations, connection } = await setup()
    // Read only: get_issue, not save_comment.
    const read = await bridge.toolCosts('r')
    expect(read).toEqual([{ service: 'linear', tools: 1, tokens: expect.any(Number) }])
    expect(read[0].tokens).toBeGreaterThan(0)
    await integrations.updateConnection(connection.id, { agentAccess: 'write' })
    expect((await bridge.toolCosts('r'))[0].tools).toBe(2)
    await integrations.updateConnection(connection.id, { agentAccess: 'off' })
    expect(await bridge.toolCosts('r')).toEqual([])
  })

  it('leaves out a service whose tools can’t be listed', async () => {
    const r = await rig()
    const added = await r.integrations.addConnection({ service: 'linear', auth: { kind: 'token' }, token: 'lin_acme' })
    if (!added.ok) throw new Error(added.error)
    const bridge = new IntegrationBridge({ integrations: r.integrations, launch: () => null, socket: () => null, upstream: async () => Promise.reject(new Error('offline')) })
    bridges.push(bridge)
    expect(await bridge.toolCosts('r')).toEqual([])
  })

  it('keeps managed bridge tools unavailable on Windows', async () => {
    const { bridge } = await setup('win32')
    const turn = bridge.forTurn(turnInput)
    expect(turn.servers).toEqual({})
    expect(turn.notes.join(' ')).toContain('tools aren’t available to this agent')
  })

  it('Slack is opt-in and can post only to allowed channels, without leaking its token', async () => {
    const { bridge, integrations, slackPosts } = await setup()
    const added = await integrations.addConnection({ service: 'slack', auth: { kind: 'token' }, token: 'xoxb-private' })
    if (!added.ok) throw new Error(added.error)
    expect(bridge.forTurn(turnInput).servers['foreman-slack']).toBeUndefined()
    await integrations.updateConnection(added.connection.id, { agentAccess: 'write', destinations: [{ id: 'C1', name: 'review' }] })
    const turn = bridge.forTurn(turnInput)
    expect(JSON.stringify(turn.servers)).not.toContain('xoxb-private')
    const s = agent(turn.servers['foreman-slack'].env, 'slack')
    const list = await s.call('tools/list')
    expect((list.result!.tools as { name: string }[]).map((t) => t.name)).toEqual(['slack_post'])
    expect((await s.call('tools/call', { name: 'slack_post', arguments: { channel: 'UOTHER', text: 'hello' } })).result).toMatchObject({ isError: true })
    expect((await s.call('tools/call', { name: 'slack_post', arguments: { channel: 'C1', text: '<!here> hi' } })).result).not.toHaveProperty('isError', true)
    expect(slackPosts).toEqual([expect.objectContaining({ channel: 'C1', text: '&lt;!here&gt; hi' })])
    await s.close()
  })

  it('Langfuse gives agents read-only trace tools that call Langfuse with the key pair the agent never sees', async () => {
    const { bridge, integrations, langfuseAsked } = await setup()
    const added = await integrations.addConnection({ service: 'langfuse', auth: { kind: 'token' }, token: 'sk-lf-secret', langfuse: { publicKey: 'pk-lf-kite' } })
    if (!added.ok) throw new Error(added.error)
    const turn = bridge.forTurn(turnInput)
    const server = turn.servers['foreman-langfuse']
    expect(server.args).toEqual(['/app.asar/out/main/cli.js', 'mcp-bridge', 'langfuse'])
    expect(JSON.stringify(turn.servers)).not.toContain('sk-lf-secret')
    expect(turn.notes.join(' ')).toMatch(/foreman-langfuse MCP server.*“Kite Langfuse” \(Kite\), read only/)
    const a = agent(server.env, 'langfuse')
    const list = await a.call('tools/list')
    expect((list.result!.tools as { name: string }[]).map((t) => t.name)).toEqual(['search_observations', 'get_trace', 'get_observation'])
    const trace = await a.call('tools/call', { name: 'get_trace', arguments: { traceId: 't1' } })
    expect(trace.result).not.toHaveProperty('isError', true)
    expect((trace.result!.content as { text: string }[])[0].text).toContain('tool timed out')
    await a.close()
    const read = langfuseAsked.at(-1)!
    expect(read.url.pathname).toBe('/api/public/v2/observations')
    expect(read.auth).toBe(`Basic ${Buffer.from('pk-lf-kite:sk-lf-secret').toString('base64')}`)
    expect(bridge.activity('r').map((x) => [x.service, x.tool, x.ok])).toEqual([['langfuse', 'get_trace', true]])
    // Off: no server next turn.
    await integrations.updateConnection(added.connection.id, { agentAccess: 'off' })
    expect(bridge.forTurn(turnInput).servers['foreman-langfuse']).toBeUndefined()
  })

  it('gives agents a bridge server that holds no key, and forwards only read tools for a read-only connection', async () => {
    const { bridge } = await setup()
    const turn = bridge.forTurn(turnInput)
    const server = turn.servers['foreman-linear']
    expect(server.command).toBe('/Applications/Foreman.app/Contents/MacOS/Foreman')
    expect(server.args).toEqual(['/app.asar/out/main/cli.js', 'mcp-bridge', 'linear'])
    expect(JSON.stringify(turn.servers)).not.toContain('lin_acme')
    expect(turn.notes.join(' ')).toMatch(/foreman-linear MCP server.*“Acme Linear” \(Acme\), read only/)

    const a = agent(server.env)
    const init = await a.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude', version: '1' } })
    expect(init.result).toMatchObject({ serverInfo: { name: 'foreman-linear' } })
    const list = await a.call('tools/list')
    expect((list.result!.tools as { name: string }[]).map((t) => t.name)).toEqual(['get_issue'])
    const read = await a.call('tools/call', { name: 'get_issue', arguments: { id: 'ENG-1' } })
    expect(read.result).toMatchObject({ content: [{ type: 'text', text: 'get_issue {"id":"ENG-1"}' }] })
    const write = await a.call('tools/call', { name: 'save_comment', arguments: { id: 'ENG-1', body: 'hi' } })
    expect(write.result).toMatchObject({ isError: true })
    expect(String((write.result!.content as { text: string }[])[0].text)).toMatch(/may only read/)
    await a.close()

    // Read-only goes to Linear's read-only endpoint, with the key as a bearer token, and nothing else wrote.
    expect(upstream.calls).toEqual(['/mcp/readonly get_issue'])
    expect(upstream.auth.every((h) => h === 'Bearer lin_acme')).toBe(true)
    expect(bridge.activity('r').map((x) => [x.tool, x.ok])).toEqual([
      ['save_comment', false],
      ['get_issue', true]
    ])
  })

  it('takes write access from the next turn, never in the middle of one', async () => {
    const { bridge, integrations, connection } = await setup()
    const first = bridge.forTurn(turnInput)
    await integrations.updateConnection(connection.id, { agentAccess: 'write' })
    const a = agent(first.servers['foreman-linear'].env)
    await a.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } })
    const during = await a.call('tools/call', { name: 'save_comment', arguments: { id: 'ENG-1' } })
    expect(during.result).toMatchObject({ isError: true })
    // The next turn starts with a fresh capability. The old process cannot acquire it.
    const next = bridge.forTurn(turnInput)
    expect(next.servers['foreman-linear'].env.FOREMAN_BRIDGE_GRANT).not.toBe(first.servers['foreman-linear'].env.FOREMAN_BRIDGE_GRANT)
    expect((await a.call('tools/call', { name: 'save_comment' })).result).toMatchObject({ isError: true })
    await a.close()
    const b = agent(next.servers['foreman-linear'].env)
    await b.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } })
    const after = await b.call('tools/call', { name: 'save_comment', arguments: { id: 'ENG-1' } })
    expect(after.result).toMatchObject({ content: [{ text: expect.stringContaining('save_comment') }] })
    await b.close()
    expect(upstream.calls).toEqual(['/mcp save_comment'])
  })

  it('refuses a call once the repository switched accounts, or the key was revoked', async () => {
    const { bridge, integrations, secrets } = await setup()
    const turn = bridge.forTurn(turnInput)
    const personal = await integrations.addConnection({ service: 'linear', auth: { kind: 'token' }, token: 'lin_mine' })
    if (!personal.ok) throw new Error('setup')
    const a = agent(turn.servers['foreman-linear'].env)
    await a.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } })
    integrations.setRepoChoice('r', 'linear', personal.connection.id)
    const switched = await a.call('tools/call', { name: 'get_issue', arguments: { id: 'ENG-1' } })
    expect(String((switched.result!.content as { text: string }[])[0].text)).toMatch(/changed for this repository/)
    // Back to Acme, then its key is refused by Linear: the connection needs attention and the call says so.
    integrations.setRepoChoice('r', 'linear', 'default')
    secrets.setAppSecret(secretKey(integrations.state().defaults.linear!), 'lin_revoked')
    await integrations.updateConnection(integrations.state().defaults.linear!, { agentAccess: 'read' })
    const refused = await a.call('tools/call', { name: 'get_issue', arguments: { id: 'ENG-1' } })
    expect(refused.result).toMatchObject({ isError: true })
    await a.close()
    expect(upstream.calls).toEqual([])
  })

  it('answers by itself when the grant is unknown or Foreman is closed', async () => {
    const { bridge, socket } = await setup()
    const stale = agent({ FOREMAN_BRIDGE_SOCKET: socket, FOREMAN_BRIDGE_GRANT: 'not-a-grant' })
    await stale.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } })
    const r1 = await stale.call('tools/call', { name: 'get_issue', arguments: {} })
    expect(String((r1.result!.content as { text: string }[])[0].text)).toMatch(/access for this turn has ended/)
    await stale.close()

    const turn = bridge.forTurn(turnInput)
    await new Promise<void>((r) => cli!.close(() => r()))
    cli = null
    const closed = agent(turn.servers['foreman-linear'].env)
    const init = await closed.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } })
    expect(init.result).toMatchObject({ serverInfo: { name: 'foreman-linear' } })
    const r2 = await closed.call('tools/call', { name: 'get_issue', arguments: {} })
    expect(String((r2.result!.content as { text: string }[])[0].text)).toMatch(/unavailable while Foreman is closed/)
    expect((await closed.call('tools/list')).result).toEqual({ tools: [] })
    await closed.close()
  })

  it('ends a tab’s grant when it closes, and gives probes a grant that can only list', async () => {
    const { bridge } = await setup()
    const probe = bridge.probeServers(turnInput)
    const p = agent(probe['foreman-linear'].env)
    await p.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } })
    expect(((await p.call('tools/list')).result!.tools as unknown[]).length).toBe(1)
    expect((await p.call('tools/call', { name: 'get_issue', arguments: {} })).result).toMatchObject({ isError: true })
    await p.close()
    const turn = bridge.forTurn(turnInput)
    bridge.endSession('s1')
    const a = agent(turn.servers['foreman-linear'].env)
    await a.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } })
    expect(String(((await a.call('tools/call', { name: 'get_issue', arguments: {} })).result!.content as { text: string }[])[0].text)).toMatch(/has ended/)
    await a.close()
  })

  it('switches off the user’s own Linear servers where Foreman provides Linear, per agent, unless allowed', async () => {
    const { bridge, integrations, dir } = await setup()
    const { writeFile, mkdir } = await import('node:fs/promises')
    await writeFile(path.join(dir, '.claude.json'), JSON.stringify({ mcpServers: { linear: { url: 'https://mcp.linear.app/mcp' } } }))
    await mkdir(path.join(dir, '.codex'), { recursive: true })
    await writeFile(path.join(dir, '.codex', 'config.toml'), '[mcp_servers.linear-work]\nurl = "https://mcp.linear.app/mcp"\n')
    const prev = process.env.CODEX_HOME
    delete process.env.CODEX_HOME
    try {
      const turn = bridge.forTurn(turnInput)
      expect(claudeDriver.ownMcpToDisable!(turn.blocked).sort()).toEqual(['claude_ai_Linear', 'linear'])
      expect(codexDriver.ownMcpToDisable!(turn.blocked)).toEqual(['linear-work'])
      expect(opencodeDriver.ownMcpToDisable).toBeUndefined()
      integrations.setRepoOptions('r', { allowOwnMcp: ['linear'] })
      expect(bridge.forTurn(turnInput).blocked).toEqual([])
      // Where Foreman doesn't provide Linear, the user's own servers are left alone.
      integrations.setRepoOptions('r', { allowOwnMcp: [] })
      integrations.setRepoChoice('r', 'linear', 'off')
      expect(bridge.forTurn(turnInput).blocked.filter((s) => s.service === 'linear')).toEqual([])
    } finally {
      if (prev !== undefined) process.env.CODEX_HOME = prev
    }
  })

  // docs/ai-employees.md §9: an AI employee's run's Slack posts and Linear changes go to the action broker (recorded,
  // then sent, held or refused there); its reads and every other chat's calls act as they always have.
  describe('an AI employee’s run', () => {
    function broker(employeeSessions: string[]) {
      const calls: Parameters<BridgeActionBroker['bridgeCall']>[0][] = []
      const actions: BridgeActionBroker = {
        brokers: (sessionId) => employeeSessions.includes(sessionId),
        bridgeCall: async (call) => {
          calls.push(call)
          return { text: `Held for the person: ${call.tool}` }
        }
      }
      return { actions, calls }
    }

    it('hands an employee’s Slack post to the broker instead of posting it, and leaves other chats posting as before', async () => {
      const { actions, calls } = broker(['s-employee'])
      const { bridge, integrations, slackPosts } = await setup('darwin', actions)
      const added = await integrations.addConnection({ service: 'slack', name: 'Acme Slack', auth: { kind: 'token' }, token: 'xoxb-private' })
      if (!added.ok) throw new Error(added.error)
      await integrations.updateConnection(added.connection.id, { agentAccess: 'write', destinations: [{ id: 'C1', name: 'launches' }] })
      const employee = bridge.forTurn({ ...turnInput, sessionId: 's-employee' })
      const e = agent(employee.servers['foreman-slack'].env, 'slack')
      const held = await e.call('tools/call', { name: 'slack_post', arguments: { channel: 'C1', text: 'We shipped' } })
      expect(held.result).toMatchObject({ content: [{ type: 'text', text: 'Held for the person: slack_post' }] })
      expect(held.result).not.toHaveProperty('isError')
      expect(slackPosts).toEqual([])
      expect(calls).toEqual([{ sessionId: 's-employee', repoId: 'r', service: 'slack', connectionId: added.connection.id, connectionName: 'Acme Slack', tool: 'slack_post', args: { channel: 'C1', text: 'We shipped' }, channelName: 'launches' }])
      // The bridge's own checks still come first: a channel the connection doesn't allow is refused before the broker.
      expect((await e.call('tools/call', { name: 'slack_post', arguments: { channel: 'UOTHER', text: 'hi' } })).result).toMatchObject({ isError: true })
      expect(calls).toHaveLength(1)
      await e.close()
      // A workspace agent's chat: exactly today's behaviour.
      const other = bridge.forTurn({ ...turnInput, sessionId: 's-person' })
      const o = agent(other.servers['foreman-slack'].env, 'slack')
      const posted = await o.call('tools/call', { name: 'slack_post', arguments: { channel: 'C1', text: 'hi' } })
      expect(posted.result).toMatchObject({ content: [{ text: 'Posted to C1 (1.2).' }] })
      await o.close()
      expect(slackPosts).toEqual([expect.objectContaining({ channel: 'C1', text: 'hi' })])
      expect(calls).toHaveLength(1)
    })

    it('brokers an employee’s Linear changes but lets its reads through', async () => {
      const { actions, calls } = broker(['s-employee'])
      const { bridge, integrations, connection } = await setup('darwin', actions)
      await integrations.updateConnection(connection.id, { agentAccess: 'write' })
      const turn = bridge.forTurn({ ...turnInput, sessionId: 's-employee' })
      const a = agent(turn.servers['foreman-linear'].env)
      await a.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } })
      const read = await a.call('tools/call', { name: 'get_issue', arguments: { id: 'ENG-1' } })
      expect(read.result).toMatchObject({ content: [{ text: 'get_issue {"id":"ENG-1"}' }] })
      const write = await a.call('tools/call', { name: 'save_comment', arguments: { id: 'ENG-1', body: 'Shipped' } })
      expect(write.result).toMatchObject({ content: [{ text: 'Held for the person: save_comment' }] })
      await a.close()
      expect(upstream.calls).toEqual(['/mcp get_issue'])
      expect(calls).toEqual([expect.objectContaining({ service: 'linear', tool: 'save_comment', args: { id: 'ENG-1', body: 'Shipped' }, connectionId: connection.id })])
    })

    it('sends a recorded action only as the connection it was recorded for, never another account', async () => {
      const { bridge, integrations, connection, slackPosts } = await setup()
      const slack = await integrations.addConnection({ service: 'slack', auth: { kind: 'token' }, token: 'xoxb-private' })
      if (!slack.ok) throw new Error(slack.error)
      await integrations.updateConnection(slack.connection.id, { agentAccess: 'write', destinations: [{ id: 'C1', name: 'launches' }] })
      const sent = await bridge.sendAction({ repoId: 'r', service: 'slack', connectionId: slack.connection.id, tool: 'slack_post', args: { channel: 'C1', text: '<!here> shipped' } })
      expect(sent.detail).toBe('Posted to C1 (1.2).')
      expect(slackPosts).toEqual([expect.objectContaining({ channel: 'C1', text: '&lt;!here&gt; shipped' })])
      // A Linear change goes to Linear's write endpoint with the connection's key.
      await integrations.updateConnection(connection.id, { agentAccess: 'write' })
      const changed = await bridge.sendAction({ repoId: 'r', service: 'linear', connectionId: connection.id, tool: 'save_comment', args: { id: 'ENG-1', body: 'Shipped' } })
      expect(changed.detail).toContain('save_comment')
      expect(upstream.calls).toEqual(['/mcp save_comment'])
      // The repository moved to another Linear account: the action recorded for Acme isn't sent with it.
      const personal = await integrations.addConnection({ service: 'linear', auth: { kind: 'token' }, token: 'lin_mine' })
      if (!personal.ok) throw new Error('setup')
      integrations.setRepoChoice('r', 'linear', personal.connection.id)
      await expect(bridge.sendAction({ repoId: 'r', service: 'linear', connectionId: connection.id, tool: 'save_comment', args: { id: 'ENG-1', body: 'Again' } })).rejects.toThrow(/changed for this repository/)
      // Linear switched off here: refused, not sent with anything else.
      integrations.setRepoChoice('r', 'linear', 'off')
      await expect(bridge.sendAction({ repoId: 'r', service: 'linear', connectionId: connection.id, tool: 'save_comment', args: { id: 'ENG-1', body: 'Again' } })).rejects.toThrow(/without|changed|isn’t|off/)
      expect(upstream.calls).toEqual(['/mcp save_comment'])
      // Agents' writing turned off for Slack since: refused.
      await integrations.updateConnection(slack.connection.id, { agentAccess: 'read' })
      await expect(bridge.sendAction({ repoId: 'r', service: 'slack', connectionId: slack.connection.id, tool: 'slack_post', args: { channel: 'C1', text: 'x' } })).rejects.toThrow(/may no longer write/)
      expect(slackPosts).toHaveLength(1)
    })
  })

  it('gives nothing to agents that take no MCP servers, and says so in their instructions', async () => {
    const { bridge } = await setup()
    const turn = bridge.forTurn({ ...turnInput, supportsMcp: false })
    expect(turn.servers).toEqual({})
    expect(turn.notes).toEqual(['Linear tools aren’t available to this agent.'])
  })

  // docs/hosted-mcp.md §4: a hosted MCP server through the same bridge, on Windows too, decided call by call.
  describe('hosted MCP servers', () => {
    const NOTION = 'https://mcp.notion.com/mcp'
    const init = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } }

    async function hostedSetup(opts: { platform?: NodeJS.Platform; approve?: BridgeDeps['approve']; server?: FakeServer } = {}) {
      const notion = opts.server ?? fakeServer({ key: 'notion-key-0001', tools: [tool('search', { readOnly: true }), tool('create_page'), tool('delete_page')] })
      let hosted!: HostedMcp
      const s = await setup(opts.platform ?? 'win32', undefined, (r) => {
        hosted = new HostedMcp({
          store: r.store,
          secrets: r.secrets,
          repo: (id) => {
            const repo = r.store.state.repos.find((x) => x.id === id)
            if (!repo) throw new Error('no repo')
            return repo
          },
          changed: () => undefined,
          openExternal: async () => undefined,
          ownConfigured: (cwd) => r.integrations.ownConfigured(cwd),
          client: fakeClient({ [NOTION]: notion })
        })
        return { hosted, ...(opts.approve ? { approve: opts.approve } : {}) }
      })
      const added = await hosted.add({ url: NOTION, name: 'Notion', auth: 'token', token: 'notion-key-0001' })
      if (!added.ok) throw new Error(added.error)
      hosted.setRepo('r', added.server.id, { on: true })
      return { ...s, hosted, notion, server: added.server, service: `mcp-${added.server.id}` }
    }

    const text = (r: { result?: Record<string, unknown> }) => String((r.result!.content as { text: string }[])[0].text)

    it('gives a hosted server on Windows, where Linear’s isn’t, with a note and no credential', async () => {
      const { bridge, hosted, server } = await hostedSetup()
      const turn = bridge.forTurn(turnInput)
      expect(Object.keys(turn.servers)).toEqual(['foreman-notion'])
      expect(turn.servers['foreman-notion'].args).toEqual(['/app.asar/out/main/cli.js', 'mcp-bridge', `mcp-${server.id}`])
      expect(JSON.stringify(turn.servers)).not.toContain('notion-key-0001')
      expect(turn.notes).toContain('Linear tools aren’t available to this agent.')
      expect(turn.notes.join(' ')).toMatch(/Notion: use the foreman-notion MCP server's tools\. They act as the user's own Notion account/)
      // Off in the repository, or off for agents: no server.
      hosted.setRepo('r', server.id, { on: false })
      expect(bridge.forTurn(turnInput).servers).toEqual({})
      hosted.setRepo('r', server.id, { on: true })
      await hosted.update(server.id, { access: 'off' })
      expect(bridge.forTurn(turnInput).servers).toEqual({})
      // An agent that takes no MCP servers is told so.
      await hosted.update(server.id, { access: 'ask' })
      const none = bridge.forTurn({ ...turnInput, supportsMcp: false })
      expect(none.servers).toEqual({})
      expect(none.notes).toContain('Notion tools aren’t available to this agent.')
    })

    it('lets reads through, asks before changes, refuses what’s off, and remembers “always allow”', async () => {
      const asked: HostedApproval[] = []
      let answer: { allow: boolean; alternate?: boolean; message?: string } = { allow: true }
      const { bridge, hosted, notion, server, service } = await hostedSetup({
        approve: async (sessionId, request) => {
          expect(sessionId).toBe('s1')
          asked.push(request)
          return { kind: 'tool', ...answer }
        }
      })
      await hosted.update(server.id, { overrides: { delete_page: 'off' } })
      const a = agent(bridge.forTurn(turnInput).servers['foreman-notion'].env, service)
      expect((await a.call('initialize', init)).result).toMatchObject({ serverInfo: { name: 'foreman-notion' } })
      expect(((await a.call('tools/list')).result!.tools as { name: string }[]).map((t) => t.name)).toEqual(['search', 'create_page'])

      expect((await a.call('tools/call', { name: 'search', arguments: { id: 'arg-one' } })).result).toMatchObject({ content: [{ text: 'search {"id":"arg-one"}' }] })
      expect(asked).toEqual([])
      expect((await a.call('tools/call', { name: 'create_page', arguments: { id: 'arg-two' } })).result).toMatchObject({ content: [{ text: 'create_page {"id":"arg-two"}' }] })
      expect(asked).toEqual([{ kind: 'tool', toolName: 'create_page', input: { id: 'arg-two' }, reason: 'Notion, through Foreman', alternate: 'always-allow', alwaysScope: 'create_page in Notion' }])

      answer = { allow: false, message: 'Not that one.' }
      const refused = await a.call('tools/call', { name: 'create_page', arguments: { id: 'arg-three' } })
      expect(refused.result).toMatchObject({ isError: true, content: [{ text: 'Not that one.' }] })
      const off = await a.call('tools/call', { name: 'delete_page', arguments: { id: 'arg-four' } })
      expect(off.result).toMatchObject({ isError: true })
      expect(asked).toHaveLength(2)

      answer = { allow: true, alternate: true }
      await a.call('tools/call', { name: 'create_page', arguments: { id: 'arg-five' } })
      expect(hosted.server(server.id)!.overrides.create_page).toBe('allow')
      await a.call('tools/call', { name: 'create_page', arguments: { id: 'arg-six' } })
      expect(asked).toHaveLength(3)
      await a.close()

      expect(notion.calls.map((c) => `${c.tool} ${c.args?.id}`)).toEqual(['search arg-one', 'create_page arg-two', 'create_page arg-five', 'create_page arg-six'])
      // Every call is in the activity, with what the person answered, never its arguments.
      const log = bridge.activity('r')
      expect(log.map((x) => [x.tool, x.ok, x.answered ?? null])).toEqual([
        ['create_page', true, null],
        ['create_page', true, 'allowed'],
        ['delete_page', false, null],
        ['create_page', false, 'refused'],
        ['create_page', true, 'allowed'],
        ['search', true, null]
      ])
      expect(log.every((x) => x.service === 'mcp' && x.connectionId === server.id && x.server === 'Notion')).toBe(true)
      expect(JSON.stringify(log)).not.toContain('arg-')
    })

    it('starts a tool that appears mid-turn off, until the person sets it', async () => {
      const { bridge, hosted, notion, server, service } = await hostedSetup()
      await hosted.update(server.id, { access: 'write' })
      const a = agent(bridge.forTurn(turnInput).servers['foreman-notion'].env, service)
      await a.call('initialize', init)
      notion.tools.push(tool('export_workspace'))
      const names = ((await a.call('tools/list')).result!.tools as { name: string }[]).map((t) => t.name)
      expect(names).toEqual(['search', 'create_page', 'delete_page'])
      expect(hosted.server(server.id)!.newTools).toEqual(['export_workspace'])
      expect((await a.call('tools/call', { name: 'export_workspace', arguments: {} })).result).toMatchObject({ isError: true })
      await hosted.update(server.id, { overrides: { export_workspace: 'allow' } })
      expect((await a.call('tools/call', { name: 'export_workspace', arguments: {} })).result).toMatchObject({ content: [{ text: 'export_workspace {}' }] })
      await a.close()
    })

    it('stops an unattended run’s call where it would ask: the denial goes back to the agent and nothing is sent', async () => {
      // Sessions.requestBridgeApproval answers an unattended run like this (and stops the run).
      const { bridge, notion, service } = await hostedSetup({ approve: async () => ({ kind: 'tool', allow: false, message: 'This is a scheduled run and nobody can approve this. Stop.' }) })
      const a = agent(bridge.forTurn(turnInput).servers['foreman-notion'].env, service)
      await a.call('initialize', init)
      const r = await a.call('tools/call', { name: 'create_page', arguments: { id: 'x' } })
      expect(r.result).toMatchObject({ isError: true })
      expect(text(r)).toMatch(/nobody can approve this/)
      await a.close()
      expect(notion.calls).toEqual([])
      expect(bridge.activity('r')[0]).toMatchObject({ tool: 'create_page', ok: false, answered: 'refused' })
    })

    it('withdraws the question when the tab’s grants end', async () => {
      let seen: AbortSignal | undefined
      const { bridge, notion, service } = await hostedSetup({
        approve: (_s, _r, signal) =>
          new Promise((resolve) => {
            seen = signal
            signal.addEventListener('abort', () => resolve({ kind: 'tool', allow: false, message: 'Cancelled.' }), { once: true })
          })
      })
      const a = agent(bridge.forTurn(turnInput).servers['foreman-notion'].env, service)
      await a.call('initialize', init)
      const pending = a.call('tools/call', { name: 'create_page', arguments: {} })
      for (let i = 0; i < 200 && !seen; i++) await new Promise((r) => setTimeout(r, 10))
      expect(seen?.aborted).toBe(false)
      bridge.endSession('s1')
      expect(seen?.aborted).toBe(true)
      expect((await pending).result).toMatchObject({ isError: true })
      await a.close()
      expect(notion.calls).toEqual([])
    })

    it('refuses a turn’s calls once the key is replaced, and marks a refused key as the server’s problem', async () => {
      const { bridge, hosted, notion, server, service } = await hostedSetup()
      const first = bridge.forTurn(turnInput)
      notion.key = 'notion-key-0002'
      const replaced = await hosted.update(server.id, { token: 'notion-key-0002' })
      expect(replaced.ok && replaced.server.rev).toBe(2)
      const a = agent(first.servers['foreman-notion'].env, service)
      await a.call('initialize', init)
      const stale = await a.call('tools/call', { name: 'search', arguments: {} })
      expect(text(stale)).toMatch(/sign-in changed since this turn started/)
      await a.close()
      expect(notion.calls).toEqual([])

      // The service stops taking the key mid-turn: the call fails and the server needs attention everywhere.
      const next = bridge.forTurn(turnInput)
      const b = agent(next.servers['foreman-notion'].env, service)
      await b.call('initialize', init)
      notion.key = 'revoked'
      const refused = await b.call('tools/call', { name: 'search', arguments: {} })
      expect(refused.result).toMatchObject({ isError: true })
      await b.close()
      expect(hosted.server(server.id)!.problem).toBe(KEY_REFUSED)
      const after = bridge.forTurn(turnInput)
      expect(after.servers).toEqual({})
      expect(after.notes.join(' ')).toContain(KEY_REFUSED)
    })

    it('answers by itself for an unknown grant, naming the server', async () => {
      const { socket, service } = await hostedSetup()
      const stale = agent({ FOREMAN_BRIDGE_SOCKET: socket, FOREMAN_BRIDGE_GRANT: 'not-a-grant' }, service)
      await stale.call('initialize', init)
      expect(text(await stale.call('tools/call', { name: 'search', arguments: {} }))).toMatch(/^Notion: access for this turn has ended/)
      await stale.close()
    })

    it('switches off the person’s own servers for the same service, and a repository’s, unless allowed', async () => {
      const { bridge, hosted, server, dir } = await hostedSetup()
      const { writeFile } = await import('node:fs/promises')
      await writeFile(path.join(dir, '.claude.json'), JSON.stringify({ mcpServers: { 'notion-work': { type: 'http', url: 'https://mcp.notion.com/mcp' }, docs: { url: 'https://docs.example.com/mcp' } } }))
      const prev = process.env.CODEX_HOME
      process.env.CODEX_HOME = path.join(dir, 'no-codex')
      try {
        const turn = bridge.forTurn(turnInput)
        expect(turn.blocked).toContainEqual({ name: 'notion-work', from: 'claude' })
        expect(claudeDriver.ownMcpToDisable!(turn.blocked)).toContain('notion-work')
        expect(claudeDriver.ownMcpToDisable!(turn.blocked)).not.toContain('docs')
        const proposed = { 'notion-proxy': { command: 'npx', args: ['mcp-remote', 'https://mcp.notion.com/mcp'], env: {} }, other: { command: 'node', args: ['server.js'], env: {} } }
        expect(Object.keys(bridge.filterRepoServers('r', proposed))).toEqual(['other'])
        hosted.setRepo('r', server.id, { allowOwn: true })
        expect(bridge.forTurn(turnInput).blocked.map((b) => b.name)).not.toContain('notion-work')
        expect(Object.keys(bridge.filterRepoServers('r', proposed))).toEqual(['notion-proxy', 'other'])
      } finally {
        if (prev === undefined) delete process.env.CODEX_HOME
        else process.env.CODEX_HOME = prev
      }
    })
  })
})
