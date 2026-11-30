// Hosted MCP servers (docs/hosted-mcp.md), the service: probing an address, adding a server with a key, without sign-in
// or with a browser sign-in (the loopback listener for real, the server faked), new and changed tools, settings,
// removal and each repository's choice. No network: the MCP client is tests/fakeHostedMcp.ts.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { HostedMcp, KEY_REFUSED, SIGNED_OUT, storedTool, suggestedMcpName, vaultKey, type HostedMcpDeps } from '../src/main/hostedMcp'
import { Integrations } from '../src/main/integrations'
import { SecretStore, type Encryptor } from '../src/main/secrets'
import { Store } from '../src/main/store'
import { mcpToolSetting } from '../src/shared/integrations'
import type { Repo } from '../src/shared/types'
import { fakeClient, fakeServer, tool, type FakeServer } from './fakeHostedMcp'
import { tempDir } from './helpers'

const plain: Encryptor = { available: () => true, encrypt: (s) => Buffer.from(s), decrypt: (b) => b.toString() }

const NOTION = 'https://mcp.notion.com/mcp'
const ACME = 'https://mcp.acme.dev/mcp'
const OPEN = 'https://tools.example.org/mcp'

async function rig(servers: Record<string, FakeServer>, over: Partial<HostedMcpDeps> = {}) {
  const dir = await tempDir('foreman-hosted-')
  const store = new Store(dir)
  await store.load()
  const secrets = new SecretStore(path.join(dir, 'secrets.bin'), plain)
  for (const id of ['r1', 'r2']) {
    const root = await tempDir(`foreman-hosted-${id}-`)
    store.state.repos.push({ id, name: id, rootPath: root, defaultBranch: 'main', remote: 'origin', hasOrigin: true, local: {}, createdAt: 'x' } as Repo)
  }
  const repo = (id: string) => {
    const r = store.state.repos.find((x) => x.id === id)
    if (!r) throw new Error('no repo')
    return r
  }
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
    home: dir
  })
  const client = fakeClient(servers)
  const opened: string[] = []
  let changes = 0
  const hosted = new HostedMcp({
    store,
    secrets,
    repo,
    changed: () => changes++,
    openExternal: async (url) => void opened.push(url),
    ownConfigured: (cwd) => integrations.ownConfigured(cwd),
    client,
    ...over
  })
  return { dir, store, secrets, hosted, client, opened, changes: () => changes }
}

describe('probing an address', () => {
  it('says how a server signs in, and suggests a name, without saving anything', async () => {
    const { hosted, store, client } = await rig({
      [OPEN]: fakeServer({ name: 'tools-server', title: 'Example Tools' }),
      [NOTION]: fakeServer({ oauth: true }),
      [ACME]: fakeServer({ key: 'acme-key-123456' })
    })
    expect(await hosted.probe('tools.example.org/mcp')).toEqual({ ok: true, url: OPEN, auth: 'none', serverName: 'Example Tools', suggestedName: 'Example Tools' })
    // A quick pick's host gives its name.
    expect(await hosted.probe(NOTION)).toEqual({ ok: true, url: NOTION, auth: 'oauth', suggestedName: 'Notion' })
    // Refused without OAuth metadata: a key.
    expect(await hosted.probe(ACME)).toEqual({ ok: true, url: ACME, auth: 'token', suggestedName: 'Acme' })
    expect(client.connects.every((c) => c.auth === 'none')).toBe(true)
    expect(store.state.integrations?.mcpServers ?? []).toEqual([])
  })

  it('refuses an address it can’t use, and says when nothing answers', async () => {
    const { hosted } = await rig({})
    expect(await hosted.probe('  ')).toEqual({ ok: false, error: 'empty' })
    expect(await hosted.probe('http://mcp.example.com/mcp')).toEqual({ ok: false, error: 'insecure' })
    expect(await hosted.probe('https://me:pw@mcp.example.com')).toEqual({ ok: false, error: 'credentials' })
    expect(await hosted.probe('ftp://mcp.example.com')).toEqual({ ok: false, error: 'invalid' })
    const down = await hosted.probe('https://nobody.example.com/mcp')
    expect(down.ok).toBe(false)
    expect(!down.ok && down.error).toMatch(/^unreachable: /)
  })

  it('suggests a name from a quick pick, the server, or the host', () => {
    expect(suggestedMcpName('https://mcp.sentry.dev/mcp', 'sentry-mcp')).toBe('Sentry')
    expect(suggestedMcpName('https://mcp.acme.dev/mcp', 'Acme Docs')).toBe('Acme Docs')
    expect(suggestedMcpName('https://api.widgets.io/mcp')).toBe('Widgets')
    expect(suggestedMcpName('http://127.0.0.1:3000/mcp')).toBe('127.0.0.1')
  })
})

describe('adding a server', () => {
  it('checks a key by listing tools first, and saves nothing when it’s refused', async () => {
    const { hosted, store, secrets } = await rig({ [ACME]: fakeServer({ key: 'acme-key-123456', tools: [tool('search', { readOnly: true }), tool('create_page')] }) })
    expect(await hosted.add({ url: ACME, name: 'Acme', auth: 'token', token: 'wrong' })).toEqual({ ok: false, error: 'refused' })
    expect(await hosted.add({ url: ACME, name: 'Acme', auth: 'token' })).toEqual({ ok: false, error: 'no-key' })
    expect(hosted.servers()).toEqual([])

    const added = await hosted.add({ url: ACME, name: ' Acme ', auth: 'token', token: ' acme-key-123456 ' })
    if (!added.ok) throw new Error(added.error)
    const server = added.server
    expect(server).toMatchObject({ name: 'Acme', slug: 'acme', url: ACME, auth: 'token', rev: 1, access: 'ask', overrides: {}, hint: '3456', signedIn: true, usedBy: 0 })
    expect(server.tools.map((t) => [t.name, t.readOnly])).toEqual([['search', true], ['create_page', false]])
    expect(server.newTools).toBeUndefined()
    expect(server.toolsCheckedAt).toBeDefined()
    // The key is in the vault, never in state.json or the view.
    expect(JSON.parse(secrets.appSecret(vaultKey(server.id))!)).toEqual({ token: 'acme-key-123456' })
    expect(JSON.stringify(server)).not.toContain('acme-key-123456')
    store.flush()
    const written = await readFile(path.join(store.dir, 'state.json'), 'utf8')
    expect(written).toContain(server.id)
    expect(written).not.toContain('acme-key-123456')
    // Not on in any repository by itself.
    expect(store.state.repos.every((r) => !r.integrations?.mcp)).toBe(true)
  })

  it('lists a server without sign-in, saves an OAuth one signed out, and keeps slugs unique', async () => {
    const { hosted, client } = await rig({ [OPEN]: fakeServer({ tools: [tool('lookup')] }), [NOTION]: fakeServer({ oauth: true }) })
    const open = await hosted.add({ url: OPEN, name: 'Tools', auth: 'none', access: 'write' })
    expect(open.ok && open.server).toMatchObject({ slug: 'tools', access: 'write', signedIn: true, tools: [expect.objectContaining({ name: 'lookup' })] })
    const before = client.connects.length
    const notion = await hosted.add({ url: NOTION, name: 'Tools', auth: 'oauth' })
    expect(notion.ok && notion.server).toMatchObject({ slug: 'tools-2', auth: 'oauth', signedIn: false, tools: [] })
    // Nothing to connect with until the person signs in.
    expect(client.connects.length).toBe(before)
    // Foreman's own bridge names are never a hosted server's.
    const linear = await hosted.add({ url: OPEN, name: 'Linear', auth: 'none' })
    expect(linear.ok && linear.server.slug).toBe('linear-2')
  })

  it('fails without saving when the server doesn’t answer', async () => {
    const { hosted } = await rig({ [OPEN]: fakeServer({ down: true }) })
    const added = await hosted.add({ url: OPEN, name: 'Tools', auth: 'none' })
    expect(added.ok).toBe(false)
    expect(!added.ok && added.error).toMatch(/^unreachable: /)
    expect(hosted.servers()).toEqual([])
  })
})

describe('tools', () => {
  it('marks tools that appear after the first listing as new and off, flags changed ones, and clears both on acknowledge', async () => {
    const server = fakeServer({ tools: [tool('search', { readOnly: true }), tool('edit')] })
    const { hosted } = await rig({ [OPEN]: server })
    const added = await hosted.add({ url: OPEN, name: 'Tools', auth: 'none', access: 'write' })
    if (!added.ok) throw new Error(added.error)
    const id = added.server.id

    server.tools = [tool('search', { readOnly: true }), tool('edit', { description: 'Edits everything now' }), tool('delete_all')]
    const refreshed = await hosted.refreshTools(id)
    if (!refreshed.ok) throw new Error(refreshed.error)
    expect(refreshed.server.newTools).toEqual(['delete_all'])
    expect(refreshed.server.changedTools).toEqual(['edit'])
    const s = hosted.server(id)!
    // New: off whatever the level. Changed: keeps its setting.
    expect(mcpToolSetting(s, s.tools.find((t) => t.name === 'delete_all')!)).toBe('off')
    expect(mcpToolSetting(s, s.tools.find((t) => t.name === 'edit')!)).toBe('allow')

    // Set before acknowledging: kept. Not set: stays off after.
    server.tools.push(tool('archive'))
    await hosted.refreshTools(id)
    expect(hosted.server(id)!.newTools).toEqual(['delete_all', 'archive'])
    await hosted.update(id, { overrides: { archive: 'ask' } })
    const ack = await hosted.update(id, { acknowledge: true })
    if (!ack.ok) throw new Error(ack.error)
    expect(ack.server.newTools).toBeUndefined()
    expect(ack.server.changedTools).toBeUndefined()
    expect(ack.server.overrides).toEqual({ archive: 'ask', delete_all: 'off' })

    // A tool that went away leaves the flags.
    server.tools = server.tools.filter((t) => t.name !== 'archive')
    server.tools.push(tool('fresh'))
    await hosted.refreshTools(id)
    server.tools = server.tools.filter((t) => t.name !== 'fresh')
    await hosted.refreshTools(id)
    expect(hosted.server(id)!.newTools).toBeUndefined()
  })

  it('keeps no arguments, takes read-only from the server’s own hint, and doesn’t see a reordered schema as changed', () => {
    const a = storedTool({ name: 'q', description: 'Query', inputSchema: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'number' } } }, annotations: { readOnlyHint: true } })
    const b = storedTool({ name: 'q', description: 'Query', inputSchema: { properties: { b: { type: 'number' }, a: { type: 'string' } }, type: 'object' } })
    expect(a.readOnly).toBe(true)
    expect(b.readOnly).toBe(false)
    expect(a.digest).toBe(b.digest)
    expect(a.tokens).toBeGreaterThan(0)
    expect(storedTool({ name: 'q', description: 'Query everything', inputSchema: {} }).digest).not.toBe(a.digest)
    expect(storedTool({ name: 'w', inputSchema: {}, annotations: { readOnlyHint: 'yes' } }).readOnly).toBe(false)
  })
})

describe('changing a server', () => {
  it('renames, sets the level and tool settings, and clears a setting with null', async () => {
    const { hosted } = await rig({ [OPEN]: fakeServer({ tools: [tool('search'), tool('edit')] }) })
    const added = await hosted.add({ url: OPEN, name: 'Tools', auth: 'none' })
    if (!added.ok) throw new Error(added.error)
    const id = added.server.id
    const changed = await hosted.update(id, { name: 'Docs', access: 'read', overrides: { edit: 'allow', search: 'off' } })
    expect(changed.ok && changed.server).toMatchObject({ name: 'Docs', slug: 'tools', access: 'read', overrides: { edit: 'allow', search: 'off' }, rev: 1 })
    const cleared = await hosted.update(id, { overrides: { search: null } })
    expect(cleared.ok && cleared.server.overrides).toEqual({ edit: 'allow' })
    expect(await hosted.update(id, { name: '  ' })).toEqual({ ok: false, error: 'no-name' })
    expect(await hosted.update(id, { access: 'everything' as never })).toEqual({ ok: false, error: 'invalid' })
    expect(await hosted.update(id, { token: 'x' })).toEqual({ ok: false, error: 'not-token' })
    expect(await hosted.update('nope', {})).toEqual({ ok: false, error: 'not-found' })
  })

  it('checks a replacement key before saving it, and bumps the rev when it’s taken', async () => {
    const server = fakeServer({ key: 'old-key-0000001', tools: [tool('search')] })
    const { hosted, secrets } = await rig({ [ACME]: server })
    const added = await hosted.add({ url: ACME, name: 'Acme', auth: 'token', token: 'old-key-0000001' })
    if (!added.ok) throw new Error(added.error)
    const id = added.server.id
    hosted.markProblem(id, KEY_REFUSED)
    server.key = 'new-key-0000002'
    expect(await hosted.update(id, { token: 'bad-key-0000003' })).toEqual({ ok: false, error: 'refused' })
    expect(JSON.parse(secrets.appSecret(vaultKey(id))!).token).toBe('old-key-0000001')
    expect(hosted.server(id)!.rev).toBe(1)
    const replaced = await hosted.update(id, { token: 'new-key-0000002' })
    expect(replaced.ok && replaced.server).toMatchObject({ rev: 2, hint: '0002' })
    expect(replaced.ok && replaced.server.problem).toBeUndefined()
    expect(JSON.parse(secrets.appSecret(vaultKey(id))!).token).toBe('new-key-0000002')
  })

  it('says the key was refused when checking for new tools fails on it, and leaves a server that doesn’t answer as it was', async () => {
    const server = fakeServer({ key: 'acme-key-123456', tools: [tool('search')] })
    const { hosted } = await rig({ [ACME]: server })
    const added = await hosted.add({ url: ACME, name: 'Acme', auth: 'token', token: 'acme-key-123456' })
    if (!added.ok) throw new Error(added.error)
    server.down = true
    const down = await hosted.refreshTools(added.server.id)
    expect(!down.ok && down.error).toMatch(/^unreachable: /)
    expect(hosted.server(added.server.id)!.problem).toBeUndefined()
    server.down = false
    server.key = 'rotated-key-000'
    expect(await hosted.refreshTools(added.server.id)).toEqual({ ok: false, error: 'refused' })
    expect(hosted.server(added.server.id)!.problem).toBe(KEY_REFUSED)
  })
})

describe('browser sign-in', () => {
  /** The browser: once the authorization page opens, come back to the loopback address as `answer` says. */
  function browser(answer: (page: URL) => Promise<void>) {
    return { openExternal: async (url: string) => void setTimeout(() => void answer(new URL(url)), 5) }
  }

  it('listens on 127.0.0.1, checks state, saves the tokens and lists the tools, and closes the listener', async () => {
    let wrongState = 0
    let callback = ''
    const notion = fakeServer({ oauth: true, accessToken: 'at-notion', tools: [tool('search', { readOnly: true })] })
    const { hosted, secrets } = await rig({ [NOTION]: notion }, browser(async (page) => {
      callback = page.searchParams.get('redirect_uri')!
      expect(callback).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
      // Another page's (or sign-in's) state is turned away, and doesn't end this one.
      const other = await fetch(`${callback}?code=good-code&state=not-this-one`)
      if (other.status === 400) wrongState++
      const done = await fetch(`${callback}?code=good-code&state=${page.searchParams.get('state')}`)
      expect(await done.text()).toContain('You can close this tab and return to Foreman.')
    }))
    const added = await hosted.add({ url: NOTION, name: 'Notion', auth: 'oauth' })
    if (!added.ok) throw new Error(added.error)
    const signedIn = await hosted.signIn(added.server.id)
    if (!signedIn.ok) throw new Error(signedIn.error)
    expect(wrongState).toBe(1)
    expect(signedIn.server).toMatchObject({ signedIn: true, rev: 2, tools: [expect.objectContaining({ name: 'search' })] })
    expect(signedIn.server.signedInAt).toBeDefined()
    const saved = JSON.parse(secrets.appSecret(vaultKey(added.server.id))!)
    expect(saved).toMatchObject({ tokens: { access_token: 'at-notion', refresh_token: 'rt-1' }, client: { client_id: 'client-1' }, redirectUrl: callback })
    expect(JSON.stringify(signedIn.server)).not.toContain('at-notion')
    // The listener is gone.
    await expect(fetch(callback)).rejects.toThrow()
  })

  it('gives up when cancelled or after its time, keeping the last sign-in', async () => {
    const { hosted, secrets } = await rig({ [NOTION]: fakeServer({ oauth: true }) }, { openExternal: async () => undefined, signInTimeoutMs: 200 })
    const added = await hosted.add({ url: NOTION, name: 'Notion', auth: 'oauth' })
    if (!added.ok) throw new Error(added.error)
    const id = added.server.id
    expect(await hosted.signIn(id)).toEqual({ ok: false, error: 'timed-out' })
    const pending = hosted.signIn(id)
    setTimeout(() => hosted.cancelSignIn(id), 20)
    expect(await pending).toEqual({ ok: false, error: 'cancelled' })
    expect(secrets.appSecret(vaultKey(id))).toBeUndefined()
    expect(hosted.server(id)!.rev).toBe(1)
  })

  it('reports a sign-in the server refused', async () => {
    const { hosted } = await rig({ [NOTION]: fakeServer({ oauth: true }) }, browser(async (page) => {
      await fetch(`${page.searchParams.get('redirect_uri')}?error=access_denied&error_description=Nope&state=${page.searchParams.get('state')}`)
    }))
    const added = await hosted.add({ url: NOTION, name: 'Notion', auth: 'oauth' })
    if (!added.ok) throw new Error(added.error)
    expect(await hosted.signIn(added.server.id)).toEqual({ ok: false, error: 'failed: Nope' })
    expect(await hosted.signIn('nope')).toEqual({ ok: false, error: 'not-found' })
  })

  it('marks a server signed out when its sign-in ends, and forgets the tokens', async () => {
    const notion = fakeServer({ oauth: true, accessToken: 'at-1', tools: [tool('search')] })
    const { hosted, secrets } = await rig({ [NOTION]: notion }, browser(async (page) => {
      await fetch(`${page.searchParams.get('redirect_uri')}?code=good-code&state=${page.searchParams.get('state')}`)
    }))
    const added = await hosted.add({ url: NOTION, name: 'Notion', auth: 'oauth' })
    if (!added.ok) throw new Error(added.error)
    await hosted.signIn(added.server.id)
    // The server no longer takes the token, and there's nothing to refresh it with.
    notion.accessToken = 'at-2'
    expect(await hosted.refreshTools(added.server.id)).toEqual({ ok: false, error: 'signed-out' })
    const s = hosted.server(added.server.id)!
    expect(s.problem).toBe(SIGNED_OUT)
    expect(hosted.signedIn(s)).toBe(false)
    expect(JSON.parse(secrets.appSecret(vaultKey(s.id))!).tokens).toBeUndefined()
  })
})

describe('removing a server', () => {
  it('forgets the credential, asks the server to revoke it, and turns it off in every repository', async () => {
    const revoked: { url: string; body: string }[] = []
    const notion = fakeServer({ oauth: true, revocation: 'https://auth.example/revoke' })
    const { hosted, secrets, store } = await rig({ [NOTION]: notion }, {
      openExternal: async (url) =>
        void setTimeout(() => {
          const page = new URL(url)
          void fetch(`${page.searchParams.get('redirect_uri')}?code=good-code&state=${page.searchParams.get('state')}`)
        }, 5),
      fetch: (async (url: string, init: RequestInit) => {
        revoked.push({ url: String(url), body: String(init.body) })
        return new Response('', { status: 200 })
      }) as unknown as typeof fetch
    })
    const added = await hosted.add({ url: NOTION, name: 'Notion', auth: 'oauth' })
    if (!added.ok) throw new Error(added.error)
    const id = added.server.id
    await hosted.signIn(id)
    hosted.applyToRepos(id, ['r1', 'r2'])
    hosted.setRepo('r1', id, { allowOwn: true })
    expect(hosted.view()[0].usedBy).toBe(2)
    await hosted.remove(id)
    expect(hosted.servers()).toEqual([])
    expect(secrets.appSecret(vaultKey(id))).toBeUndefined()
    expect(store.state.repos.map((r) => r.integrations ?? {})).toEqual([{}, {}])
    expect(revoked).toEqual([{ url: 'https://auth.example/revoke', body: expect.stringContaining('token=rt-1') }])
    expect(revoked[0].body).toContain('client_id=client-1')
  })
})

describe('repositories', () => {
  it('turns a server on per repository, and finds the person’s own servers that reach the same one', async () => {
    const { hosted, dir, store } = await rig({ [NOTION]: fakeServer({ oauth: true }), [OPEN]: fakeServer() })
    const notion = await hosted.add({ url: NOTION, name: 'Notion', auth: 'oauth' })
    const open = await hosted.add({ url: OPEN, name: 'Tools', auth: 'none' })
    if (!notion.ok || !open.ok) throw new Error('setup')
    await writeFile(path.join(dir, '.claude.json'), JSON.stringify({ mcpServers: { work: { type: 'http', url: 'https://mcp.notion.com/mcp' }, other: { url: 'https://elsewhere.dev/mcp' } } }))
    await mkdir(path.join(dir, '.codex'), { recursive: true })
    await writeFile(path.join(dir, '.codex', 'config.toml'), '[mcp_servers.notion]\ncommand = "npx"\nargs = ["-y", "mcp-remote"]\n\n[mcp_servers.tools-proxy]\ncommand = "npx"\nargs = ["mcp-remote", "https://tools.example.org/mcp"]\n')
    const prev = process.env.CODEX_HOME
    delete process.env.CODEX_HOME
    try {
      expect(hosted.repoView('r1')).toEqual([
        { serverId: notion.server.id, on: false, ownServers: [{ name: 'work', from: 'claude' }, { name: 'notion', from: 'codex' }], ownAllowed: false },
        { serverId: open.server.id, on: false, ownServers: [{ name: 'tools-proxy', from: 'codex' }], ownAllowed: false }
      ])
    } finally {
      if (prev !== undefined) process.env.CODEX_HOME = prev
    }
    hosted.setRepo('r1', notion.server.id, { on: true, allowOwn: true })
    expect(store.state.repos[0].integrations).toEqual({ mcp: [notion.server.id], allowOwnHosted: [notion.server.id] })
    expect(hosted.onIn('r1').map((s) => s.id)).toEqual([notion.server.id])
    hosted.setRepo('r1', notion.server.id, { on: false, allowOwn: false })
    expect(store.state.repos[0].integrations).toEqual({})
    // "Use in repositories…": on where ticked, off where not.
    hosted.setRepo('r2', open.server.id, { on: true })
    hosted.applyToRepos(open.server.id, ['r1'])
    expect(store.state.repos.map((r) => r.integrations?.mcp)).toEqual([[open.server.id], undefined])
    expect(() => hosted.setRepo('r1', 'nope', { on: true })).toThrow()
    expect(hosted.onIn('unknown')).toEqual([])
  })
})
