// Notion: signing in with OAuth (dynamic registration, PKCE, a loopback callback), keeping the token fresh, and agents'
// tools through the bridge. A local server stands in for mcp.notion.com: its OAuth endpoints and its MCP endpoint.
import { createHash } from 'node:crypto'
import http from 'node:http'
import type net from 'node:net'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { afterEach, describe, expect, it } from 'vitest'
import { runBridge } from '../src/cli/bridge'
import { socketPath } from '../src/cli/protocol'
import { startCliServer, type CliHost } from '../src/main/cliServer'
import { IntegrationBridge, sdkUpstream, type BridgeActionBroker } from '../src/main/integrationBridge'
import { Integrations, secretKey } from '../src/main/integrations'
import { notionIdentityFrom, NotionError, parseNotionCredential, refreshNotion, startNotionSignIn, type NotionCredential } from '../src/main/notion'
import { SecretStore, type Encryptor } from '../src/main/secrets'
import { Store } from '../src/main/store'
import { isNotionReadOnlyTool, ownServerService } from '../src/shared/integrations'
import type { Repo } from '../src/shared/types'
import { tempDir } from './helpers'

const plain: Encryptor = { available: () => true, encrypt: (s) => Buffer.from(s), decrypt: (b) => b.toString() }
const page = { signedIn: 'Signed in.', failed: 'Not signed in.' }

// ---- a stand-in for mcp.notion.com ----

interface FakeNotion {
  url: string
  mcp: string
  // The workspace a new sign-in is for.
  workspace: { id: string; name: string }
  access: Set<string>
  refreshes: string[]
  registered: Record<string, unknown>[]
  revoked: string[]
  calls: string[]
  authorize(url: string): string
  // Ends every access token (as if they ran out), so the next call has to refresh.
  expireAccess(): void
  close(): Promise<void>
}

async function fakeNotion(): Promise<FakeNotion> {
  let n = 0
  const access = new Set<string>()
  const refresh = new Map<string, string>()
  const codes = new Map<string, { challenge: string; redirect: string }>()
  const fake = {
    workspace: { id: 'ws-acme', name: 'Acme' },
    access,
    refreshes: [] as string[],
    registered: [] as Record<string, unknown>[],
    revoked: [] as string[],
    calls: [] as string[]
  }
  const issue = () => {
    const token = { access_token: `at-${++n}`, refresh_token: `rt-${n}`, token_type: 'Bearer', expires_in: 3600 }
    access.add(token.access_token)
    refresh.set(token.refresh_token, fake.workspace.id)
    return token
  }
  const form = async (req: http.IncomingMessage) => {
    let body = ''
    for await (const chunk of req) body += chunk
    return { body, params: new URLSearchParams(body) }
  }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', base)
    const json = (status: number, value: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    if (url.pathname === '/.well-known/oauth-protected-resource/mcp') return json(200, { resource: `${base}/mcp`, authorization_servers: [base] })
    if (url.pathname === '/.well-known/oauth-authorization-server')
      return json(200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        revocation_endpoint: `${base}/revoke`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none']
      })
    if (url.pathname === '/register') {
      const { body } = await form(req)
      const meta = JSON.parse(body) as Record<string, unknown>
      fake.registered.push(meta)
      return json(201, { ...meta, client_id: `client-${fake.registered.length}` })
    }
    if (url.pathname === '/token') {
      const { params } = await form(req)
      if (params.get('grant_type') === 'authorization_code') {
        const code = codes.get(params.get('code') ?? '')
        const verifier = params.get('code_verifier') ?? ''
        if (!code || createHash('sha256').update(verifier).digest('base64url') !== code.challenge || params.get('redirect_uri') !== code.redirect) return json(400, { error: 'invalid_grant' })
        codes.delete(params.get('code')!)
        return json(200, issue())
      }
      const old = params.get('refresh_token') ?? ''
      fake.refreshes.push(old)
      // Rotated: a refresh token works once.
      if (!refresh.delete(old)) return json(400, { error: 'invalid_grant', error_description: 'refresh token reused' })
      return json(200, issue())
    }
    if (url.pathname === '/revoke') {
      const { params } = await form(req)
      fake.revoked.push(params.get('token') ?? '')
      return res.writeHead(200).end()
    }
    if (url.pathname === '/mcp') {
      const token = String(req.headers.authorization ?? '').replace(/^Bearer /, '')
      if (!access.has(token)) return res.writeHead(401).end()
      const mcp = new Server({ name: 'fake-notion', version: '1' }, { capabilities: { tools: {} } })
      mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [
          { name: 'notion-search', description: 'Search', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
          { name: 'notion-fetch', description: 'Fetch a page', inputSchema: { type: 'object' } },
          { name: 'notion-get-self', description: 'Who this is', inputSchema: { type: 'object' } },
          { name: 'notion-create-pages', description: 'Create pages', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } },
          // Its name sounds like a read, but Notion says it changes things.
          { name: 'notion-get-and-archive', description: 'Archive', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } }
        ]
      }))
      mcp.setRequestHandler(CallToolRequestSchema, async (request) => {
        fake.calls.push(request.params.name)
        if (request.params.name === 'notion-get-self')
          return { content: [{ type: 'text', text: JSON.stringify({ user: { object: 'user', id: 'u-1', name: 'Yatin', type: 'person', person: { email: 'y@acme.test' } }, workspace: { object: 'workspace', id: fake.workspace.id, name: fake.workspace.name } }) }] }
        return { content: [{ type: 'text', text: `${request.params.name} ${JSON.stringify(request.params.arguments)}` }] }
      })
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      res.on('close', () => void transport.close())
      await mcp.connect(transport)
      let body = ''
      for await (const chunk of req) body += chunk
      return transport.handleRequest(req, res, body ? JSON.parse(body) : undefined)
    }
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
  return Object.assign(fake, {
    url: base,
    mcp: `${base}/mcp`,
    // What Notion's consent page does when the person allows it: back to the redirect with a code bound to the challenge.
    authorize(href: string) {
      const u = new URL(href)
      expect(u.origin + u.pathname).toBe(`${base}/authorize`)
      expect(u.searchParams.get('code_challenge_method')).toBe('S256')
      expect(u.searchParams.get('resource')).toBe(`${base}/mcp`)
      const code = `code-${++n}`
      const redirect = u.searchParams.get('redirect_uri')!
      codes.set(code, { challenge: u.searchParams.get('code_challenge')!, redirect })
      return `${redirect}?code=${code}&state=${encodeURIComponent(u.searchParams.get('state')!)}`
    },
    expireAccess: () => access.clear(),
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections()
        server.close(() => r())
      })
  })
}

let fakes: FakeNotion[] = []
afterEach(async () => {
  await Promise.all(fakes.map((f) => f.close()))
  fakes = []
})

async function notion(): Promise<FakeNotion> {
  const f = await fakeNotion()
  fakes.push(f)
  return f
}

// ---- signing in ----

describe('signing in to Notion', () => {
  it('registers, opens the browser with PKCE, takes the code on a loopback address and keeps the tokens', async () => {
    const fake = await notion()
    let opened = ''
    const signIn = startNotionSignIn({
      page,
      mcpUrl: fake.mcp,
      open: async (url) => {
        opened = url
        const back = await fetch(fake.authorize(url))
        expect(await back.text()).toContain('Signed in.')
      }
    })
    const credential = await signIn.done
    expect(credential).toMatchObject({ v: 1, clientId: 'client-1', accessToken: 'at-2', refreshToken: 'rt-2', authServer: fake.url })
    expect(credential.expiresAt).toBeGreaterThan(Date.now())
    const redirect = new URL(opened).searchParams.get('redirect_uri')!
    expect(redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    expect(fake.registered[0]).toMatchObject({ client_name: 'Foreman', redirect_uris: [redirect], token_endpoint_auth_method: 'none' })
    // The listener is gone once it's done.
    await expect(fetch(redirect)).rejects.toThrow()
  })

  it('ignores a callback with another state, and says so when the person declines', async () => {
    const fake = await notion()
    const signIn = startNotionSignIn({
      page,
      mcpUrl: fake.mcp,
      open: async (url) => {
        const redirect = new URL(url).searchParams.get('redirect_uri')!
        const stranger = await fetch(`${redirect}?code=x&state=forged`)
        expect(stranger.status).toBe(400)
        await fetch(`${redirect}?error=access_denied&state=${encodeURIComponent(new URL(url).searchParams.get('state')!)}`)
      }
    })
    await expect(signIn.done).rejects.toThrow(/declined/)
  })

  it('stops waiting when cancelled', async () => {
    const fake = await notion()
    let redirect = ''
    const signIn = startNotionSignIn({ page, mcpUrl: fake.mcp, open: async (url) => void (redirect = new URL(url).searchParams.get('redirect_uri')!) })
    for (let i = 0; i < 200 && !redirect; i++) await new Promise((r) => setTimeout(r, 10))
    signIn.cancel()
    await expect(signIn.done).rejects.toThrow(/cancelled/)
    await expect(fetch(redirect)).rejects.toThrow()
  })

  it('refreshes with the rotated refresh token, and treats a refused grant as signed out', async () => {
    const fake = await notion()
    const signIn = startNotionSignIn({ page, mcpUrl: fake.mcp, open: async (url) => void (await fetch(fake.authorize(url))) })
    const first = await signIn.done
    const next = await refreshNotion({ ...first, expiresAt: 0 }, { mcpUrl: fake.mcp })
    expect(next).toMatchObject({ clientId: first.clientId, accessToken: 'at-3', refreshToken: 'rt-3' })
    expect(fake.refreshes).toEqual(['rt-2'])
    // The old one again is a replay: Notion refuses it, and that's a sign-in problem, not a network one.
    const replay = await refreshNotion(first, { mcpUrl: fake.mcp }).catch((e: unknown) => e)
    expect(replay).toBeInstanceOf(NotionError)
    expect((replay as NotionError).auth).toBe(true)
  })
})

describe('Notion helpers', () => {
  it('reads who a sign-in is from notion-get-self, leaving out what it doesn’t say', () => {
    expect(notionIdentityFrom(JSON.stringify({ user: { object: 'user', id: 'u', name: 'Yatin', type: 'person', person: { email: 'y@a.test' } }, workspace: { object: 'workspace', id: 'w', name: 'Acme' } }))).toMatchObject({
      user: 'Yatin',
      userId: 'u',
      email: 'y@a.test',
      org: 'Acme',
      orgId: 'w'
    })
    // The REST API's bot user, for older answers.
    expect(notionIdentityFrom(JSON.stringify({ object: 'user', id: 'b', type: 'bot', bot: { workspace_name: 'Lab', workspace_id: 'w2' } }))).toMatchObject({ org: 'Lab', orgId: 'w2' })
    const plainText = notionIdentityFrom('You are signed in.')
    expect(plainText.user).toBe('Notion')
    expect(plainText.orgId).toBeUndefined()
  })

  it('counts a tool as read only when Notion marks it so, or its name reads and Notion doesn’t say otherwise', () => {
    expect(isNotionReadOnlyTool({ name: 'notion-search' })).toBe(true)
    expect(isNotionReadOnlyTool({ name: 'notion-fetch' })).toBe(true)
    expect(isNotionReadOnlyTool({ name: 'notion-get-comments' })).toBe(true)
    expect(isNotionReadOnlyTool({ name: 'notion-create-pages' })).toBe(false)
    expect(isNotionReadOnlyTool({ name: 'notion-update-page' })).toBe(false)
    expect(isNotionReadOnlyTool({ name: 'notion-get-users', annotations: { readOnlyHint: false } })).toBe(false)
    expect(isNotionReadOnlyTool({ name: 'notion-new-reader', annotations: { readOnlyHint: true } })).toBe(true)
  })

  it('knows the user’s own Notion servers', () => {
    expect(ownServerService('notion', { url: 'https://mcp.notion.com/mcp' })).toBe('notion')
    expect(ownServerService('docs', { command: 'npx', args: ['-y', '@notionhq/notion-mcp-server'] })).toBe('notion')
  })
})

// ---- connections ----

async function rig(fake: FakeNotion, opts: { browser?: (url: string) => Promise<void> } = {}) {
  const dir = await tempDir('foreman-notion-')
  const store = new Store(dir)
  await store.load()
  const secrets = new SecretStore(path.join(dir, 'secrets.bin'), plain)
  store.state.repos.push({ id: 'r', name: 'web', rootPath: dir, defaultBranch: 'main', remote: 'origin', hasOrigin: true, local: {}, createdAt: 'x' } as Repo)
  const repo = (id: string) => {
    const r = store.state.repos.find((x) => x.id === id)
    if (!r) throw new Error('no repo')
    return r
  }
  const opened: string[] = []
  const integrations = new Integrations({
    store,
    secrets,
    repo,
    repoGithubToken: () => undefined,
    remoteUrl: async () => null,
    githubAccounts: async () => [],
    accountToken: () => '',
    activeLogin: async () => undefined,
    changed: () => undefined,
    home: dir,
    openExternal:
      opts.browser ??
      (async (url) => {
        opened.push(url)
        await fetch(fake.authorize(url))
      }),
    notionSignIn: (o) => startNotionSignIn({ ...o, mcpUrl: fake.mcp }),
    upstream: (url, token) => sdkUpstream(`${fake.url}${new URL(url).pathname}`, token)
  })
  return { dir, store, secrets, integrations, opened }
}

describe('Notion connections', () => {
  it('signs in, says who it is, keeps the tokens in the vault, and reads only by default', async () => {
    const fake = await notion()
    const { integrations, secrets, opened } = await rig(fake)
    const added = await integrations.addConnection({ service: 'notion', auth: { kind: 'oauth' } })
    if (!added.ok) throw new Error(added.error)
    expect(opened).toHaveLength(1)
    expect(added.connection).toMatchObject({ service: 'notion', name: 'Acme Notion', auth: { kind: 'oauth' }, agentAccess: 'read', isDefault: true, identity: { user: 'Yatin', org: 'Acme', orgId: 'ws-acme' } })
    expect(added.connection.hint).toBeUndefined()
    // The tokens are in the vault, never on the connection the renderer sees.
    expect(JSON.stringify(added.connection)).not.toContain('at-')
    expect(parseNotionCredential(secrets.appSecret(secretKey(added.connection.id)))).toMatchObject({ refreshToken: 'rt-2' })
    expect(integrations.resolve('r', 'notion')).toMatchObject({ state: 'ready' })
  })

  it('asks before adding the same workspace twice, and "Add anyway" doesn’t sign in again', async () => {
    const fake = await notion()
    const { integrations, opened } = await rig(fake)
    await integrations.addConnection({ service: 'notion', auth: { kind: 'oauth' } })
    const again = await integrations.addConnection({ service: 'notion', auth: { kind: 'oauth' } })
    expect(again).toMatchObject({ ok: false, error: 'duplicate', duplicateOf: 'Acme Notion', identity: { org: 'Acme' } })
    const anyway = await integrations.addConnection({ service: 'notion', auth: { kind: 'oauth' }, allowDuplicate: true })
    expect(anyway.ok).toBe(true)
    expect(opened).toHaveLength(2)
  })

  it('ends the grant of a duplicate sign-in nobody added', async () => {
    const fake = await notion()
    const { integrations } = await rig(fake)
    await integrations.addConnection({ service: 'notion', auth: { kind: 'oauth' } })
    expect(await integrations.addConnection({ service: 'notion', auth: { kind: 'oauth' } })).toMatchObject({ error: 'duplicate' })
    // The person closes the dialog instead of adding it anyway.
    integrations.cancelSignIn()
    for (let i = 0; i < 100 && !fake.revoked.length; i++) await new Promise((r) => setTimeout(r, 10))
    expect(fake.revoked).toEqual(['rt-4'])
  })

  it('refreshes a token that ran out once, however many ask at the same time', async () => {
    const fake = await notion()
    const { integrations, secrets } = await rig(fake)
    const added = await integrations.addConnection({ service: 'notion', auth: { kind: 'oauth' } })
    if (!added.ok) throw new Error(added.error)
    const id = added.connection.id
    const stored = parseNotionCredential(secrets.appSecret(secretKey(id)))!
    expect(await integrations.accessToken(id)).toBe(stored.accessToken)
    secrets.setAppSecret(secretKey(id), JSON.stringify({ ...stored, expiresAt: Date.now() - 1 } satisfies NotionCredential))
    const tokens = await Promise.all([integrations.accessToken(id), integrations.accessToken(id), integrations.accessToken(id)])
    expect(new Set(tokens)).toEqual(new Set(['at-3']))
    expect(fake.refreshes).toEqual(['rt-2'])
    expect(parseNotionCredential(secrets.appSecret(secretKey(id)))).toMatchObject({ accessToken: 'at-3', refreshToken: 'rt-3' })
    // A token Notion refused is refreshed even before its time.
    expect(await integrations.accessToken(id, 'at-3')).toBe('at-4')
  })

  it('marks the connection when Notion ends the grant, and signs in again for the same workspace only', async () => {
    const fake = await notion()
    const { integrations, secrets } = await rig(fake)
    const added = await integrations.addConnection({ service: 'notion', auth: { kind: 'oauth' } })
    if (!added.ok) throw new Error(added.error)
    const id = added.connection.id
    const stored = parseNotionCredential(secrets.appSecret(secretKey(id)))!
    secrets.setAppSecret(secretKey(id), JSON.stringify({ ...stored, refreshToken: 'rt-gone', expiresAt: 0 }))
    await expect(integrations.accessToken(id)).rejects.toThrow(/Sign in to Notion again/)
    expect(integrations.connection(id)?.problem).toMatch(/signed this connection out/)
    expect(integrations.resolve('r', 'notion')).toMatchObject({ state: 'broken', reason: 'problem' })

    fake.workspace = { id: 'ws-other', name: 'Other' }
    const wrong = await integrations.updateConnection(id, { signIn: true })
    expect(wrong).toMatchObject({ ok: false, error: expect.stringMatching(/That sign-in is for Other, not Acme/) })
    fake.workspace = { id: 'ws-acme', name: 'Acme' }
    const rev = integrations.connection(id)!.rev
    const fixed = await integrations.updateConnection(id, { signIn: true })
    expect(fixed.ok).toBe(true)
    expect(integrations.connection(id)?.problem).toBeUndefined()
    expect(integrations.connection(id)!.rev).toBe(rev + 1)
    expect(integrations.resolve('r', 'notion')).toMatchObject({ state: 'ready' })
  })

  it('checks a connection again with a fresh token', async () => {
    const fake = await notion()
    const { integrations } = await rig(fake)
    const added = await integrations.addConnection({ service: 'notion', auth: { kind: 'oauth' } })
    if (!added.ok) throw new Error(added.error)
    fake.expireAccess()
    const checked = await integrations.checkConnection(added.connection.id)
    expect(checked.problem).toBeUndefined()
    expect(fake.refreshes).toEqual(['rt-2'])
  })

  it('is broken, not another account, when its sign-in is missing from the vault', async () => {
    const fake = await notion()
    const { integrations, secrets } = await rig(fake)
    const added = await integrations.addConnection({ service: 'notion', auth: { kind: 'oauth' } })
    if (!added.ok) throw new Error(added.error)
    secrets.setAppSecret(secretKey(added.connection.id), null)
    expect(integrations.resolve('r', 'notion')).toMatchObject({ state: 'broken', reason: 'problem', connection: { problem: expect.stringMatching(/sign-in is missing/) } })
  })

  it('ends the grant at Notion when the connection is removed', async () => {
    const fake = await notion()
    const { integrations } = await rig(fake)
    const added = await integrations.addConnection({ service: 'notion', auth: { kind: 'oauth' } })
    if (!added.ok) throw new Error(added.error)
    integrations.removeConnection(added.connection.id)
    for (let i = 0; i < 100 && !fake.revoked.length; i++) await new Promise((r) => setTimeout(r, 10))
    expect(fake.revoked).toEqual(['rt-2'])
  })

  it('gives up when the person cancels the sign-in', async () => {
    const fake = await notion()
    let integrations!: Integrations
    const r = await rig(fake, { browser: async () => void setTimeout(() => integrations.cancelSignIn(), 20) })
    integrations = r.integrations
    const added = await integrations.addConnection({ service: 'notion', auth: { kind: 'oauth' } })
    expect(added).toMatchObject({ ok: false, error: expect.stringMatching(/cancelled/) })
    expect(integrations.state().connections).toHaveLength(0)
  })
})

// ---- agents' tools ----

describe('Notion tools for agents', () => {
  let cli: net.Server | null = null
  let bridges: IntegrationBridge[] = []
  afterEach(async () => {
    await Promise.all(bridges.map((b) => b.close()))
    bridges = []
    await new Promise<void>((r) => (cli ? cli.close(() => r()) : r()))
    cli = null
  })

  async function setup(actions?: BridgeActionBroker) {
    const fake = await notion()
    const r = await rig(fake)
    const added = await r.integrations.addConnection({ service: 'notion', auth: { kind: 'oauth' } })
    if (!added.ok) throw new Error(added.error)
    const socket = socketPath(r.dir)
    const bridge = new IntegrationBridge({
      integrations: r.integrations,
      platform: 'darwin',
      launch: () => ({ command: '/Applications/Foreman.app/Contents/MacOS/Foreman', args: ['/app.asar/out/main/cli.js'], env: { ELECTRON_RUN_AS_NODE: '1' } }),
      socket: () => socket,
      ...(actions ? { actions: () => actions } : {}),
      upstream: (url, token) => sdkUpstream(`${fake.url}${new URL(url).pathname}`, token)
    })
    bridges.push(bridge)
    cli = await startCliServer(socket, { bridge: (conn, params, rest) => bridge.attach(conn, params, rest) } as CliHost)
    return { ...r, fake, bridge, connection: added.connection }
  }

  function agent(env: Record<string, string>) {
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
    const done = runBridge('notion', env, { stdin, stdout })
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
  const text = (r: { result?: Record<string, unknown> }) => String((r.result!.content as { text: string }[])[0].text)

  it('gives agents a foreman-notion server with no token, and only the tools that read', async () => {
    const { bridge, fake } = await setup()
    const turn = bridge.forTurn(turnInput)
    const server = turn.servers['foreman-notion']
    expect(server.args).toEqual(['/app.asar/out/main/cli.js', 'mcp-bridge', 'notion'])
    expect(JSON.stringify(turn.servers)).not.toMatch(/at-\d|rt-\d/)
    expect(turn.notes.join(' ')).toMatch(/Notion: use the foreman-notion MCP server.s tools\. They act as “Acme Notion” \(Acme\), read only/)

    const a = agent(server.env)
    await a.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude', version: '1' } })
    const list = await a.call('tools/list')
    expect((list.result!.tools as { name: string }[]).map((t) => t.name)).toEqual(['notion-search', 'notion-fetch', 'notion-get-self'])
    expect(text(await a.call('tools/call', { name: 'notion-search', arguments: { query: 'roadmap' } }))).toBe('notion-search {"query":"roadmap"}')
    const write = await a.call('tools/call', { name: 'notion-create-pages', arguments: {} })
    expect(write.result).toMatchObject({ isError: true })
    expect(text(write)).toMatch(/may only read/)
    expect(text(await a.call('tools/call', { name: 'notion-get-and-archive', arguments: {} }))).toMatch(/may only read/)
    await a.close()
    expect(fake.calls.filter((c) => c !== 'notion-get-self')).toEqual(['notion-search'])
  })

  it('writes with write access, and keeps working after the access token runs out', async () => {
    const { bridge, integrations, connection, fake } = await setup()
    await integrations.updateConnection(connection.id, { agentAccess: 'write' })
    const a = agent(bridge.forTurn(turnInput).servers['foreman-notion'].env)
    await a.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } })
    expect(text(await a.call('tools/call', { name: 'notion-create-pages', arguments: { title: 'Plan' } }))).toBe('notion-create-pages {"title":"Plan"}')
    // Notion stops taking the token mid-turn: Foreman refreshes it and the call goes through.
    fake.expireAccess()
    expect(text(await a.call('tools/call', { name: 'notion-fetch', arguments: { id: 'p1' } }))).toBe('notion-fetch {"id":"p1"}')
    expect(fake.refreshes).toEqual(['rt-2'])
    await a.close()
  })

  it('lets an AI employee’s run read Notion but not change it, whatever the connection allows', async () => {
    const broker: BridgeActionBroker = { brokers: () => true, bridgeCall: async () => ({ text: 'held' }) }
    const { bridge, integrations, connection } = await setup(broker)
    await integrations.updateConnection(connection.id, { agentAccess: 'write' })
    const a = agent(bridge.forTurn(turnInput).servers['foreman-notion'].env)
    await a.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } })
    const list = await a.call('tools/list')
    expect((list.result!.tools as { name: string }[]).map((t) => t.name)).toEqual(['notion-search', 'notion-fetch', 'notion-get-self'])
    expect(text(await a.call('tools/call', { name: 'notion-search', arguments: {} }))).toBe('notion-search {}')
    const write = await a.call('tools/call', { name: 'notion-create-pages', arguments: {} })
    expect(text(write)).toMatch(/AI employees may only read Notion/)
    await a.close()
  })

  it('switches off the user’s own Notion server where Foreman provides Notion', async () => {
    const { bridge, dir } = await setup()
    const { writeFile } = await import('node:fs/promises')
    await writeFile(path.join(dir, '.claude.json'), JSON.stringify({ mcpServers: { notion: { type: 'http', url: 'https://mcp.notion.com/mcp' } } }))
    const turn = bridge.forTurn(turnInput)
    expect(turn.blocked).toEqual(expect.arrayContaining([{ name: 'notion', from: 'claude', service: 'notion' }, { name: 'claude_ai_Notion', from: 'claude.ai', service: 'notion' }]))
  })
})
