// Hosted MCP servers (docs/hosted-mcp.md): any server the person adds once in Settings → Integrations, signed in to once,
// and given to every agent of the repositories that turn it on, through the integration bridge (main/integrationBridge.ts).
// This service owns the list (state.json, `integrations.mcpServers`, never a credential), the credential (the vault,
// `mcp:<id>`: a key, or an OAuth sign-in), probing an address, signing in, listing tools (new ones start off, changed
// ones are flagged) and each repository's choice. The bridge reads the access level and tool settings live on every call.
import { createHash, randomUUID } from 'node:crypto'
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import {
  emptyIntegrations,
  MCP_ACCESS,
  MCP_QUICK_PICKS,
  MCP_TOOL_SETTINGS,
  mcpSlug,
  normalizeMcpUrl,
  sameHostedServer,
  toolTokens,
  type HostedMcpPatch,
  type HostedMcpResult,
  type HostedMcpServer,
  type HostedMcpServerView,
  type HostedMcpTool,
  type McpAuthKind,
  type McpProbeResult,
  type NewHostedMcpServer,
  type RepoHostedMcpView,
  type RepoIntegrations
} from '../shared/integrations'
import type { Repo } from '../shared/types'
import type { UpstreamTool } from './integrationBridge'
import type { OwnConfiguredServer } from './integrations'
import { browserSignIn, SignInError, storedProvider, type McpCredential } from './mcpOAuth'
import type { SecretStore } from './secrets'
import type { Store } from './store'

/** How a connection presents itself: nothing, a key as a bearer token, or the SDK's OAuth provider. */
export type McpAuth = { kind: 'none' } | { kind: 'token'; token: string } | { kind: 'oauth'; provider: OAuthClientProvider }

/** An open MCP session with a hosted server. */
export interface McpSession {
  serverInfo?: { name?: string; title?: string }
  listTools(): Promise<UpstreamTool[]>
  callTool(name: string, args: Record<string, unknown> | undefined): Promise<Record<string, unknown>>
  close(): Promise<void>
}

/** The network half, injected so tests never reach a real server. */
export interface McpClient {
  // Throws McpAuthError when the server refuses (or asks for) a credential.
  connect(url: string, auth: McpAuth): Promise<McpSession>
  // Whether the address publishes OAuth metadata: a protected resource's, or its authorization server's.
  oauthMetadata(url: string): Promise<boolean>
  // The SDK's auth(): without a code it registers and redirects; with one it exchanges it.
  authorize(provider: OAuthClientProvider, url: string, code?: string): Promise<'AUTHORIZED' | 'REDIRECT'>
}

/** The server refused the credential it was given, or wants one. */
export class McpAuthError extends Error {
  readonly auth = true
}

export function isMcpAuthError(err: unknown): boolean {
  return err instanceof McpAuthError || (typeof err === 'object' && err !== null && (err as { auth?: unknown }).auth === true)
}

export const sdkMcpClient: McpClient = {
  async connect(url, auth) {
    const [{ Client }, { StreamableHTTPClientTransport, StreamableHTTPError }, { UnauthorizedError }] = await Promise.all([
      import('@modelcontextprotocol/sdk/client/index.js'),
      import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
      import('@modelcontextprotocol/sdk/client/auth.js')
    ])
    const refused = (err: unknown) =>
      err instanceof UnauthorizedError || (err instanceof StreamableHTTPError && (err.code === 401 || err.code === 403)) ? new McpAuthError(err.message) : err
    const client = new Client({ name: 'foreman', version: '1' })
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      ...(auth.kind === 'oauth' ? { authProvider: auth.provider } : {}),
      requestInit: { ...(auth.kind === 'token' ? { headers: { Authorization: `Bearer ${auth.token}` } } : {}), redirect: 'error' }
    })
    try {
      await client.connect(transport)
    } catch (err) {
      await client.close().catch(() => undefined)
      throw refused(err)
    }
    const info = client.getServerVersion()
    return {
      serverInfo: info ? { name: info.name, ...(info.title ? { title: info.title } : {}) } : undefined,
      listTools: async () => {
        try {
          const tools: UpstreamTool[] = []
          let cursor: string | undefined
          do {
            const page = await client.listTools(cursor ? { cursor } : undefined)
            tools.push(...(page.tools as UpstreamTool[]))
            cursor = page.nextCursor
          } while (cursor && tools.length < 2000)
          return tools
        } catch (err) {
          throw refused(err)
        }
      },
      callTool: async (name, args) => {
        try {
          // A slow tool (a search, an export) gets longer than the SDK's minute; agents give up on their own time.
          return (await client.callTool({ name, arguments: args }, undefined, { timeout: 10 * 60_000, resetTimeoutOnProgress: true })) as Record<string, unknown>
        } catch (err) {
          throw refused(err)
        }
      },
      close: () => client.close()
    }
  },
  async oauthMetadata(url) {
    const { discoverOAuthServerInfo } = await import('@modelcontextprotocol/sdk/client/auth.js')
    try {
      const info = await discoverOAuthServerInfo(url)
      return Boolean(info.resourceMetadata || info.authorizationServerMetadata)
    } catch {
      return false
    }
  },
  async authorize(provider, url, code) {
    const { auth } = await import('@modelcontextprotocol/sdk/client/auth.js')
    return auth(provider, { serverUrl: url, ...(code !== undefined ? { authorizationCode: code } : {}) })
  }
}

export interface HostedMcpDeps {
  store: Store
  secrets: SecretStore
  // Throws for an unknown repository.
  repo: (id: string) => Repo
  changed: () => void
  openExternal: (url: string) => Promise<void>
  // The person's own Claude Code and Codex servers (Integrations.ownConfigured), for §4.4.
  ownConfigured: (cwd?: string) => OwnConfiguredServer[]
  client?: McpClient
  // Revoking a token on removal.
  fetch?: typeof fetch
  now?: () => number
  signInTimeoutMs?: number
}

export const vaultKey = (id: string) => `mcp:${id}`

// Set on the server for every repository; the bridge's notes and refusals show it.
export const SIGNED_OUT = 'The sign-in ended. Sign in again in Settings → Integrations.'
export const KEY_REFUSED = 'The server refused the key. Replace it in Settings → Integrations.'

const PROBE_MS = 15_000
const LIST_MS = 30_000

/** A name for an address: a quick pick's, else what the server calls itself, else the host's own word, capitalised. */
export function suggestedMcpName(url: string, serverName?: string): string {
  let host = ''
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return serverName?.trim() || 'MCP server'
  }
  const pick = MCP_QUICK_PICKS.find((p) => new URL(p.url).hostname === host)
  if (pick) return pick.name
  if (serverName?.trim()) return serverName.trim()
  if (/^[\d.]+$/.test(host) || host.includes(':')) return host
  const word = host.split('.').find((label) => !['mcp', 'api', 'www', 'app'].includes(label)) ?? host
  return word.charAt(0).toUpperCase() + word.slice(1)
}

/** JSON with keys in order, so a server that reorders a schema's keys hasn't changed it. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

/** A listed tool as Foreman keeps it: no arguments or results, ever. */
export function storedTool(t: UpstreamTool): HostedMcpTool {
  const title = t.title ?? (typeof t.annotations?.title === 'string' ? t.annotations.title : undefined)
  return {
    name: t.name,
    ...(title ? { title } : {}),
    ...(t.description ? { description: t.description } : {}),
    readOnly: t.annotations?.readOnlyHint === true,
    tokens: toolTokens([t]),
    digest: createHash('sha256').update(`${t.description ?? ''}\n${stable(t.inputSchema ?? {})}`).digest('hex').slice(0, 16)
  }
}

function hint(value: string): string {
  return value.length >= 12 ? value.slice(-4) : ''
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** `promise`, or a time-out error after `ms`; what arrives late goes to `late` (a session to close). */
function within<T>(promise: Promise<T>, ms: number, late?: (value: T) => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  let timedOut = false
  const out = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      reject(new Error('timed out'))
    }, ms)
  })
  promise.then((value) => timedOut && late?.(value), () => undefined)
  return Promise.race([promise, out]).finally(() => clearTimeout(timer))
}

function sameList(a: string[] | undefined, b: string[]): boolean {
  const x = a ?? []
  return x.length === b.length && x.every((v, i) => v === b[i])
}

const AUTH_KINDS: McpAuthKind[] = ['oauth', 'token', 'none']

export class HostedMcp {
  private signIns = new Map<string, AbortController>()
  // The bridge's session per server, for the sign-in (rev) it was opened with.
  private sessions = new Map<string, { rev: number; session: Promise<McpSession> }>()

  constructor(private deps: HostedMcpDeps) {}

  private get client(): McpClient {
    return this.deps.client ?? sdkMcpClient
  }

  private now(): string {
    return new Date(this.deps.now?.() ?? Date.now()).toISOString()
  }

  servers(): HostedMcpServer[] {
    const s = this.deps.store.state
    s.integrations ??= emptyIntegrations()
    s.integrations.mcpServers ??= []
    return s.integrations.mcpServers
  }

  server(id: string): HostedMcpServer | undefined {
    return this.servers().find((s) => s.id === id)
  }

  private save(): void {
    this.deps.store.save()
    this.deps.changed()
  }

  // ---- the credential ----

  private credential(id: string): McpCredential {
    const raw = this.deps.secrets.appSecret(vaultKey(id))
    if (!raw) return {}
    try {
      return JSON.parse(raw) as McpCredential
    } catch {
      return {}
    }
  }

  private setCredential(id: string, credential: McpCredential | null): void {
    this.deps.secrets.setAppSecret(vaultKey(id), credential ? JSON.stringify(credential) : null)
  }

  /** Whether Foreman holds a credential for it (always, for a server without sign-in). */
  signedIn(server: HostedMcpServer): boolean {
    if (server.auth === 'none') return true
    const c = this.credential(server.id)
    return server.auth === 'token' ? Boolean(c.token) : Boolean(c.tokens?.access_token)
  }

  /** How to connect as the server is signed in now. An OAuth sign-in refreshed by the SDK is saved back to the same rev only. */
  private authFor(server: HostedMcpServer): McpAuth {
    if (server.auth === 'none') return { kind: 'none' }
    if (server.auth === 'token') return { kind: 'token', token: this.credential(server.id).token ?? '' }
    const { id, rev } = server
    const current = () => this.server(id)?.rev === rev
    return {
      kind: 'oauth',
      provider: storedProvider({
        read: () => this.credential(id),
        write: (c) => {
          if (current()) this.setCredential(id, c)
        },
        signedOut: () => {
          if (current()) this.signedOut(id)
        }
      })
    }
  }

  /** The server would only take a new sign-in: forget the tokens (the client stays) and say so. */
  private signedOut(id: string): void {
    const { tokens: _, ...rest } = this.credential(id)
    this.setCredential(id, rest)
    this.markProblem(id, SIGNED_OUT)
  }

  /** The service refused the credential while in use: the server needs attention, for every repository. */
  markProblem(id: string, problem: string): void {
    const s = this.server(id)
    if (!s || s.problem === problem) return
    s.problem = problem
    this.save()
  }

  /** A call or listing found the credential refused (rev: the sign-in it used). */
  refused(id: string, rev: number): void {
    const s = this.server(id)
    if (!s || s.rev !== rev) return
    if (s.auth === 'oauth') this.signedOut(id)
    else this.markProblem(id, KEY_REFUSED)
  }

  // ---- views ----

  view(): HostedMcpServerView[] {
    const repos = this.deps.store.state.repos
    return this.servers().map((s) => ({ ...s, usedBy: repos.filter((r) => r.integrations?.mcp?.includes(s.id)).length, signedIn: this.signedIn(s) }))
  }

  private viewOf(id: string): HostedMcpResult {
    const server = this.view().find((s) => s.id === id)
    return server ? { ok: true, server } : { ok: false, error: 'not-found' }
  }

  // ---- adding, signing in, changing ----

  /** Connects with no credential and says how the server signs in. Nothing is saved. */
  async probe(raw: string): Promise<McpProbeResult> {
    const n = normalizeMcpUrl(typeof raw === 'string' ? raw : '')
    if ('error' in n) return { ok: false, error: n.error }
    const { url } = n
    try {
      const session = await within(this.client.connect(url, { kind: 'none' }), PROBE_MS, (late) => void late.close().catch(() => undefined))
      const serverName = session.serverInfo?.title || session.serverInfo?.name || undefined
      void session.close().catch(() => undefined)
      return { ok: true, url, auth: 'none', ...(serverName ? { serverName } : {}), suggestedName: suggestedMcpName(url, serverName) }
    } catch (err) {
      if (!isMcpAuthError(err)) return { ok: false, error: `unreachable: ${messageOf(err)}` }
      const oauth = await within(this.client.oauthMetadata(url), PROBE_MS).catch(() => false)
      return { ok: true, url, auth: oauth ? 'oauth' : 'token', suggestedName: suggestedMcpName(url) }
    }
  }

  /** One session, its tools, closed again. */
  private async listOnce(url: string, auth: McpAuth): Promise<{ tools: UpstreamTool[]; serverName?: string } | { error: string; auth?: true }> {
    let session: McpSession | undefined
    try {
      session = await within(this.client.connect(url, auth), LIST_MS, (late) => void late.close().catch(() => undefined))
      const tools = await within(session.listTools(), LIST_MS)
      const serverName = session.serverInfo?.title || session.serverInfo?.name || undefined
      return { tools, ...(serverName ? { serverName } : {}) }
    } catch (err) {
      return isMcpAuthError(err) ? { error: 'refused', auth: true } : { error: `unreachable: ${messageOf(err)}` }
    } finally {
      void session?.close().catch(() => undefined)
    }
  }

  /**
   * Takes a listing into the stored tools. After the first listing a name not seen before is new (off until set), and a
   * tool whose description or schema changed is flagged. Whether anything the person would see changed.
   */
  private applyListing(server: HostedMcpServer, listed: UpstreamTool[], serverName?: string): boolean {
    const tools = listed.filter((t) => typeof t?.name === 'string' && t.name).map(storedTool)
    const before = new Map(server.tools.map((t) => [t.name, t]))
    const names = new Set(tools.map((t) => t.name))
    const first = !server.toolsCheckedAt
    const fresh = first ? [] : tools.filter((t) => !before.has(t.name)).map((t) => t.name)
    const changed = first ? [] : tools.filter((t) => before.has(t.name) && before.get(t.name)!.digest !== t.digest).map((t) => t.name)
    const newTools = [...new Set([...(server.newTools ?? []), ...fresh])].filter((n) => names.has(n))
    const changedTools = [...new Set([...(server.changedTools ?? []), ...changed])].filter((n) => names.has(n))
    const differs =
      JSON.stringify(server.tools) !== JSON.stringify(tools) || !sameList(server.newTools, newTools) || !sameList(server.changedTools, changedTools) || Boolean(serverName && serverName !== server.serverName) || first
    server.tools = tools
    server.toolsCheckedAt = this.now()
    if (newTools.length) server.newTools = newTools
    else delete server.newTools
    if (changedTools.length) server.changedTools = changedTools
    else delete server.changedTools
    if (serverName) server.serverName = serverName
    return differs
  }

  async add(input: NewHostedMcpServer): Promise<HostedMcpResult> {
    const n = normalizeMcpUrl(typeof input?.url === 'string' ? input.url : '')
    if ('error' in n) return { ok: false, error: n.error }
    if (!AUTH_KINDS.includes(input.auth)) return { ok: false, error: 'invalid' }
    const access = input.access && MCP_ACCESS.includes(input.access) ? input.access : 'ask'
    const token = input.auth === 'token' ? (typeof input.token === 'string' ? input.token.trim() : '') : ''
    if (input.auth === 'token' && !token) return { ok: false, error: 'no-key' }
    // A key is checked, and a server without sign-in listed, before anything is saved.
    let listed: { tools: UpstreamTool[]; serverName?: string } | undefined
    if (input.auth !== 'oauth') {
      const got = await this.listOnce(n.url, input.auth === 'token' ? { kind: 'token', token } : { kind: 'none' })
      if ('error' in got) return { ok: false, error: got.error }
      listed = got
    }
    const name = (typeof input.name === 'string' ? input.name.trim().slice(0, 60) : '') || suggestedMcpName(n.url, listed?.serverName)
    const id = randomUUID()
    const server: HostedMcpServer = { id, name, slug: mcpSlug(name, this.servers().map((s) => s.slug)), url: n.url, auth: input.auth, rev: 1, access, overrides: {}, tools: [], createdAt: this.now() }
    if (listed) this.applyListing(server, listed.tools, listed.serverName)
    if (token) {
      this.setCredential(id, { token })
      server.hint = hint(token)
      server.signedInAt = this.now()
    }
    this.servers().push(server)
    this.save()
    return this.viewOf(id)
  }

  /** Browser sign-in (window-only): resolves when the browser comes back, or the sign-in fails, is cancelled or times out. */
  async signIn(id: string): Promise<HostedMcpResult> {
    const server = this.server(id)
    if (!server) return { ok: false, error: 'not-found' }
    if (server.auth !== 'oauth') return { ok: false, error: 'not-oauth' }
    this.signIns.get(id)?.abort()
    const controller = new AbortController()
    this.signIns.set(id, controller)
    let fresh: McpCredential
    try {
      fresh = await browserSignIn({
        serverUrl: server.url,
        serverName: server.name,
        authorize: (provider, url, code) => this.client.authorize(provider, url, code),
        openExternal: (url) => this.deps.openExternal(url),
        signal: controller.signal,
        ...(this.deps.signInTimeoutMs ? { timeoutMs: this.deps.signInTimeoutMs } : {})
      })
    } catch (err) {
      if (err instanceof SignInError) return { ok: false, error: err.code === 'failed' ? `failed: ${err.message}` : err.code }
      return { ok: false, error: `failed: ${messageOf(err)}` }
    } finally {
      if (this.signIns.get(id) === controller) this.signIns.delete(id)
    }
    const now = this.server(id)
    // Removed while the browser was open: nothing to keep it for.
    if (!now) return { ok: false, error: 'not-found' }
    this.setCredential(id, fresh)
    now.rev++
    delete now.problem
    now.signedInAt = this.now()
    this.closeSession(id)
    const got = await this.listOnce(now.url, this.authFor(now))
    if (!('error' in got)) this.applyListing(now, got.tools, got.serverName)
    this.save()
    return this.viewOf(id)
  }

  cancelSignIn(id: string): void {
    this.signIns.get(id)?.abort()
    this.signIns.delete(id)
  }

  async update(id: string, patch: HostedMcpPatch): Promise<HostedMcpResult> {
    const server = this.server(id)
    if (!server) return { ok: false, error: 'not-found' }
    const name = typeof patch.name === 'string' ? patch.name.trim().slice(0, 60) : undefined
    if (patch.name !== undefined && !name) return { ok: false, error: 'no-name' }
    if (patch.access !== undefined && !MCP_ACCESS.includes(patch.access)) return { ok: false, error: 'invalid' }
    let listed: { tools: UpstreamTool[]; serverName?: string } | undefined
    const token = typeof patch.token === 'string' ? patch.token.trim() : undefined
    if (patch.token !== undefined) {
      if (server.auth !== 'token') return { ok: false, error: 'not-token' }
      if (!token) return { ok: false, error: 'no-key' }
      // The replacement is checked first; a refused one changes nothing.
      const got = await this.listOnce(server.url, { kind: 'token', token })
      if ('error' in got) return { ok: false, error: got.error }
      listed = got
      if (!this.server(id)) return { ok: false, error: 'not-found' }
    }
    if (name) server.name = name
    if (patch.access) server.access = patch.access
    for (const [tool, setting] of Object.entries(patch.overrides ?? {})) {
      if (tool === '__proto__') continue
      if (setting === null) delete server.overrides[tool]
      else if (MCP_TOOL_SETTINGS.includes(setting)) server.overrides[tool] = setting
    }
    if (token && listed) {
      this.setCredential(id, { token })
      server.hint = hint(token)
      server.rev++
      delete server.problem
      server.signedInAt = this.now()
      this.closeSession(id)
      this.applyListing(server, listed.tools, listed.serverName)
    }
    if (patch.acknowledge) {
      // New tools keep what they're set to now: off, unless the person set them.
      for (const tool of server.newTools ?? []) if (!Object.prototype.hasOwnProperty.call(server.overrides, tool)) server.overrides[tool] = 'off'
      delete server.newTools
      delete server.changedTools
    }
    this.save()
    return this.viewOf(id)
  }

  /** "Check for new tools": lists them again. */
  async refreshTools(id: string): Promise<HostedMcpResult> {
    const server = this.server(id)
    if (!server) return { ok: false, error: 'not-found' }
    if (!this.signedIn(server)) return { ok: false, error: 'signed-out' }
    const rev = server.rev
    const got = await this.listOnce(server.url, this.authFor(server))
    const now = this.server(id)
    if (!now) return { ok: false, error: 'not-found' }
    if ('error' in got) {
      if (got.auth) this.refused(id, rev)
      return { ok: false, error: got.auth && now.auth === 'oauth' ? 'signed-out' : got.error }
    }
    if (now.rev === rev) {
      this.applyListing(now, got.tools, got.serverName)
      delete now.problem
    }
    this.save()
    return this.viewOf(id)
  }

  /** Forgets the credential (asking the server to revoke it where it says how), and turns the server off everywhere. */
  async remove(id: string): Promise<void> {
    const server = this.server(id)
    if (!server) return
    this.cancelSignIn(id)
    const credential = this.credential(id)
    const state = this.deps.store.state.integrations!
    state.mcpServers = this.servers().filter((s) => s.id !== id)
    for (const repo of this.deps.store.state.repos) {
      const ri = repo.integrations
      if (!ri) continue
      for (const key of ['mcp', 'allowOwnHosted'] as const) {
        const list = ri[key]?.filter((x) => x !== id)
        if (list?.length) ri[key] = list
        else delete ri[key]
      }
    }
    this.setCredential(id, null)
    this.closeSession(id)
    this.save()
    // Best effort, once it's gone here: a server that doesn't answer keeps nothing of Foreman's.
    await within(this.revoke(credential), 5000).catch(() => undefined)
  }

  private async revoke(c: McpCredential): Promise<void> {
    const endpoint = (c.discovery?.authorizationServerMetadata as { revocation_endpoint?: unknown } | undefined)?.revocation_endpoint
    const token = c.tokens?.refresh_token ?? c.tokens?.access_token
    if (typeof endpoint !== 'string' || !/^https:\/\//i.test(endpoint) || !token || !c.client?.client_id) return
    const body = new URLSearchParams({ token, token_type_hint: c.tokens?.refresh_token ? 'refresh_token' : 'access_token', client_id: c.client.client_id })
    if ('client_secret' in c.client && typeof c.client.client_secret === 'string') body.set('client_secret', c.client.client_secret)
    await (this.deps.fetch ?? fetch)(endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, redirect: 'error' })
  }

  // ---- repositories ----

  private repoIntegrations(repoId: string): RepoIntegrations {
    const repo = this.deps.repo(repoId)
    repo.integrations ??= {}
    return repo.integrations
  }

  /** The servers a repository turned on. */
  onIn(repoId: string): HostedMcpServer[] {
    let on: string[] = []
    try {
      on = this.deps.repo(repoId).integrations?.mcp ?? []
    } catch {
      return []
    }
    return this.servers().filter((s) => on.includes(s.id))
  }

  /** Repository settings → Integrations: each server, on or off here, and the person's own servers that reach it. */
  repoView(repoId: string, cwd?: string): RepoHostedMcpView[] {
    const repo = this.deps.repo(repoId)
    const own = this.deps.ownConfigured(cwd ?? repo.rootPath)
    return this.servers().map((s) => ({
      serverId: s.id,
      on: Boolean(repo.integrations?.mcp?.includes(s.id)),
      ownServers: own.filter((o) => sameHostedServer(s, o.name, o.config)).map(({ name, from }) => ({ name, from })),
      ownAllowed: Boolean(repo.integrations?.allowOwnHosted?.includes(s.id))
    }))
  }

  setRepo(repoId: string, serverId: string, options: { on?: boolean; allowOwn?: boolean }): void {
    if (!this.server(serverId)) throw new Error('That MCP server no longer exists')
    const ri = this.repoIntegrations(repoId)
    const toggle = (key: 'mcp' | 'allowOwnHosted', on: boolean) => {
      const list = (ri[key] ?? []).filter((x) => x !== serverId)
      if (on) list.push(serverId)
      if (list.length) ri[key] = list
      else delete ri[key]
    }
    if (typeof options.on === 'boolean') toggle('mcp', options.on)
    if (typeof options.allowOwn === 'boolean') toggle('allowOwnHosted', options.allowOwn)
    this.save()
  }

  /** "Use in repositories…": on in the ticked ones, off in the rest. */
  applyToRepos(serverId: string, repoIds: string[]): void {
    if (!this.server(serverId)) throw new Error('That MCP server no longer exists')
    const ticked = new Set(repoIds)
    for (const repo of this.deps.store.state.repos) {
      const ri = repo.integrations
      const list = (ri?.mcp ?? []).filter((x) => x !== serverId)
      if (ticked.has(repo.id)) list.push(serverId)
      if (list.length) (repo.integrations ??= {}).mcp = list
      else if (ri) delete ri.mcp
    }
    this.save()
  }

  // ---- for the bridge ----

  /** A session as the server is signed in now, kept per sign-in for the bridge's calls. */
  upstream(server: HostedMcpServer): Promise<McpSession> {
    const hit = this.sessions.get(server.id)
    if (hit && hit.rev === server.rev) return hit.session
    if (hit) void hit.session.then((s) => s.close()).catch(() => undefined)
    const session = this.client.connect(server.url, this.authFor(server))
    session.catch(() => {
      if (this.sessions.get(server.id)?.session === session) this.sessions.delete(server.id)
    })
    this.sessions.set(server.id, { rev: server.rev, session })
    return session
  }

  /** A call failed: the next one opens a new session (the old one may have expired). */
  closeSession(id: string): void {
    const hit = this.sessions.get(id)
    if (!hit) return
    this.sessions.delete(id)
    void hit.session.then((s) => s.close()).catch(() => undefined)
  }

  /** A turn listed the tools: they're stored (new ones off). The server as it is now. */
  noteTools(id: string, rev: number, listed: UpstreamTool[]): HostedMcpServer | undefined {
    const server = this.server(id)
    if (!server || server.rev !== rev) return server
    const changed = this.applyListing(server, listed)
    if (changed) this.save()
    return server
  }

  /** "Always allow" on a tool's question. */
  allowTool(id: string, tool: string): void {
    const server = this.server(id)
    if (!server || tool === '__proto__') return
    server.overrides[tool] = 'allow'
    this.save()
  }

  /** App quit: sessions closed, sign-ins given up. */
  async close(): Promise<void> {
    for (const c of this.signIns.values()) c.abort()
    this.signIns.clear()
    const all = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.all(all.map((h) => h.session.then((s) => s.close()).catch(() => undefined)))
  }
}
