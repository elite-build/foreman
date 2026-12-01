// The integration bridge. Each turn of an agent that takes stdio
// MCP servers gets `foreman-linear` (and `foreman-notion`, `foreman-slack`, `foreman-langfuse`), whose command is Foreman's own CLI in bridge mode. The CLI
// holds no credential: it shows this table's grant id over the app's owner-only socket, and the
// app answers MCP requests, forwarding allowed tool calls to Linear's or Notion's hosted MCP with the real
// key (Notion's: an OAuth access token main keeps fresh). So the key never reaches an agent, an MCP server process or argv; the grant id does
// (agents put MCP config on their command line), which is why it's scoped, checked on every call
// against the repository's connection as it is now, and dropped when the session closes.
// Hosted MCP servers (docs/hosted-mcp.md) go through the same bridge as `foreman-<slug>` (`mcp-bridge mcp-<id>`): their
// credential stays in the app too, and Foreman decides each call by the server's access level and tool settings, asking
// the person in the chat where they say so.
import { randomUUID } from 'node:crypto'
import type net from 'node:net'
import type { McpLaunch } from './agents/types'
import {
  AGENT_TOOL_SERVICES,
  bridgeServerName,
  hostedBridgeService,
  mcpToolSetting,
  sameHostedServer,
  changedIdentities,
  INTEGRATION_SERVICES,
  isNotionReadOnlyTool,
  isReadOnlyTool,
  LINEAR_MCP_READONLY_URL,
  LINEAR_MCP_URL,
  NOTION_MCP_URL,
  snapshotOf,
  slackEscape,
  toolsOn,
  toolTokens,
  ownServerService,
  SERVICE_LABELS,
  toolAllowed,
  type AgentAccess,
  type BridgeActivity,
  type Connection,
  type HostedMcpServer,
  type IntegrationService,
  type IdentityChange,
  type IntegrationSnapshot,
  type OwnMcpServer,
  type ToolCost,
  type WorkspaceIntegrations
} from '../shared/integrations'
import type { ApprovalResponse } from '../shared/types'
import { isMcpAuthError, type HostedMcp } from './hostedMcp'
import type { AgentHomes, Integrations } from './integrations'
import { LANGFUSE_TOOLS, langfuseCall, LangfuseError } from './langfuse'
import { isAuthError, slackPost } from './slack'

export interface UpstreamTool {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
  annotations?: Record<string, unknown>
  title?: string
}

export interface Upstream {
  listTools(): Promise<UpstreamTool[]>
  callTool(name: string, args: Record<string, unknown> | undefined): Promise<Record<string, unknown>>
  close(): Promise<void>
}

/**
 * A bearer token, or a source of one asked on every request: called with nothing for the current token, or with a
 * token the server just refused to get a fresh one (Notion's access tokens run out every few hours).
 */
export type TokenSource = string | ((stale?: string) => Promise<string>)

/** Opens an MCP session to a hosted server with a bearer token. */
export type UpstreamFactory = (url: string, token: TokenSource) => Promise<Upstream>

/** A fetch that sends the source's current token, and on a 401 asks it once for a fresh one and tries again. */
export function bearerFetch(token: (stale?: string) => Promise<string>, doFetch: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const send = async (value: string) => {
      const headers = new Headers(init?.headers)
      headers.set('Authorization', `Bearer ${value}`)
      return doFetch(input, { ...init, headers, redirect: 'error' })
    }
    const first = await token()
    const res = await send(first)
    if (res.status !== 401) return res
    const fresh = await token(first)
    return fresh === first ? res : send(fresh)
  }
}

export const sdkUpstream: UpstreamFactory = async (url, token) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
  const client = new Client({ name: 'foreman', version: '1' })
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(url),
      typeof token === 'string' ? { requestInit: { headers: { Authorization: `Bearer ${token}` }, redirect: 'error' } } : { requestInit: { redirect: 'error' }, fetch: bearerFetch(token) }
    )
  )
  return {
    listTools: async () => (await client.listTools()).tools as UpstreamTool[],
    callTool: async (name, args) => (await client.callTool({ name, arguments: args })) as Record<string, unknown>,
    close: () => client.close()
  }
}

interface Grant {
  id: string
  sessionId: string
  workspaceId: string
  repoId: string
  service: IntegrationService
  // What the latest turn started with: a call uses this connection or none (never another account).
  connectionId: string
  rev: number
  access: AgentAccess
  // A probe-only grant (idle MCP status) may list tools and nothing else.
  probe?: boolean
}

/** A hosted server's turn: the server, and the sign-in (rev) it started with. Its settings are read live on every call. */
interface HostedGrant {
  id: string
  sessionId: string
  workspaceId: string
  repoId: string
  serverId: string
  rev: number
  probe?: boolean
}

/** The question a hosted server's `ask` tool puts to the person: the chat's tool approval card. */
export interface HostedApproval {
  kind: 'tool'
  toolName: string
  input: Record<string, unknown>
  reason: string
  alternate: 'always-allow'
  alwaysScope: string
}

/** A user's own server switched off for a turn (agents' ownMcpToDisable reads `name` and `from`). */
export type BlockedServer = Pick<OwnMcpServer, 'name' | 'from'> & { service?: OwnMcpServer['service'] }

/**
 * docs/ai-employees.md §9: an AI employee's run's Slack posts and Linear changes are brokered (main/employeeActions.ts):
 * recorded, then sent, held for a person or refused as its definition says, instead of acted on here. Reads aren't.
 */
export interface BridgeActionBroker {
  // Whether a chat's calls are brokered: it is an employee's run (an ended one is refused there, never let through here).
  brokers(sessionId: string): boolean
  bridgeCall(call: { sessionId: string; repoId: string; service: 'slack' | 'linear'; connectionId: string; connectionName: string; tool: string; args: Record<string, unknown>; channelName?: string }): Promise<{ text: string; isError?: boolean }>
}

export interface BridgeDeps {
  integrations: Integrations
  // The employee action broker, once Foreman has made it.
  actions?: () => BridgeActionBroker | undefined
  platform?: NodeJS.Platform
  // How to start `foreman mcp-bridge`: an absolute executable, never `foreman` on PATH.
  launch: () => { command: string; args: string[]; env: Record<string, string> } | null
  socket: () => string | null
  upstream?: UpstreamFactory
  now?: () => number
  fetch?: typeof fetch
  // Hosted MCP servers (main/hostedMcp.ts), and how a tool set to ask asks: Sessions.requestBridgeApproval.
  hosted?: HostedMcp
  approve?: (sessionId: string, request: HostedApproval, signal: AbortSignal) => Promise<Extract<ApprovalResponse, { kind: 'tool' }>>
}

export interface TurnIntegrations {
  servers: Record<string, McpLaunch>
  // The user's own servers for services Foreman resolves here (and for hosted servers on here), switched off for this turn.
  blocked: BlockedServer[]
  snapshot: IntegrationSnapshot[]
  // Services whose identity changed since this tab's last turn, for the receipt.
  changed: IdentityChange[]
  // Lines for the agent's instructions: what it can use, and what is off and why.
  notes: string[]
  // docs/hosted-mcp.md §4.2: the `foreman-<slug>` servers of hosted MCP servers in `servers`. Foreman decides each of their
  // calls (allowed, asked or off), so an agent shouldn't ask about them as well.
  hosted: string[]
}

const LABEL = SERVICE_LABELS
const ACTIVITY_LIMIT = 300

export class IntegrationBridge {
  private grants = new Map<string, Grant>()
  private hostedGrants = new Map<string, HostedGrant>()
  // Questions a hosted server's tools are waiting on, per grant: withdrawn when the grant ends.
  private asking = new Map<string, Set<AbortController>>()
  private sessionGrants = new Map<string, string>()
  private upstreams = new Map<string, Promise<Upstream>>()
  private toolCache = new Map<string, UpstreamTool[]>()
  private log: BridgeActivity[] = []

  constructor(private deps: BridgeDeps) {}

  /** A repo-proposed server for a managed service must not reintroduce another account. */
  filterRepoServers(repoId: string, servers: Record<string, McpLaunch>): Record<string, McpLaunch> {
    const choices = this.deps.integrations.repoChoices(repoId)
    const allowOwn = choices?.allowOwnMcp ?? []
    const hosted = (this.deps.hosted?.onIn(repoId) ?? []).filter((s) => !choices?.allowOwnHosted?.includes(s.id))
    return Object.fromEntries(Object.entries(servers).filter(([name, config]) => {
      // A hosted server Foreman gives this repository's agents: the same server proposed again could be another account.
      if (hosted.some((s) => sameHostedServer(s, name, config))) return false
      const service = ownServerService(name, config)
      if (!service || allowOwn.includes(service)) return true
      const r = this.deps.integrations.resolve(repoId, service)
      return r.state !== 'ready' && r.state !== 'broken'
    }))
  }

  private get upstreamFactory(): UpstreamFactory {
    return this.deps.upstream ?? sdkUpstream
  }

  /**
   * What a turn gets: bridge servers for services that resolve to a working connection agents may
   * use, the user's own same-service servers to switch off, and the identity snapshot.
   * `agent` decides only whether MCP is passed at all (supportsMcp) and how own servers are named.
   */
  // #130: `homes` are the config folders of the turn's account (CLAUDE_CONFIG_DIR, CODEX_HOME), whose own servers count.
  forTurn(input: { sessionId: string; workspaceId: string; repoId: string; cwd: string; supportsMcp: boolean; last?: IntegrationSnapshot[]; choices?: WorkspaceIntegrations; homes?: AgentHomes }, probe = false): TurnIntegrations {
    if (!probe) this.endSession(input.sessionId)
    const { integrations } = this.deps
    const servers: Record<string, McpLaunch> = {}
    const blocked: BlockedServer[] = []
    const notes: string[] = []
    const snapshot: IntegrationSnapshot[] = []
    // Switched off in this workspace: no server and no tools, one line saying so.
    const offHere: string[] = []
    const repoChoices = integrations.repoChoices(input.repoId)
    const allowOwn = repoChoices?.allowOwnMcp ?? []
    const own = integrations.ownServers(input.cwd, input.homes)
    const launch = this.deps.launch()
    const socket = this.deps.socket()
    for (const service of INTEGRATION_SERVICES) {
      const r = integrations.resolve(input.repoId, service)
      const captured = snapshotOf(service, r)
      if (service === 'github' && r.state === 'ready') {
        captured.identity = integrations.githubKey(input.repoId)
        if (r.connection.auth.kind === 'gh-active' && captured.identity && !captured.identity.startsWith('blocked:')) captured.name = `${r.connection.name} · ${captured.identity}`
      }
      snapshot.push(captured)
      // Foreman provides this service here (or deliberately can't): the user's own servers for it would be another account.
      const governs = r.state === 'ready' || r.state === 'broken'
      if (governs && !allowOwn.includes(service)) blocked.push(...own.filter((s) => s.service === service))
      if (r.state === 'broken') {
        notes.push(`${integrations.brokenText(input.repoId, service)} Don’t use any other ${LABEL[service]} account or server for this repository.`)
        continue
      }
      if (r.state !== 'ready' || !AGENT_TOOL_SERVICES.includes(service)) continue
      const c = r.connection
      if (c.agentAccess === 'off') continue
      if (!toolsOn({ integrations: repoChoices }, c, service, input.choices)) {
        captured.off = true
        offHere.push(LABEL[service])
        continue
      }
      if (!input.supportsMcp || !launch || !socket || (this.deps.platform ?? process.platform) === 'win32') {
        notes.push(`${LABEL[service]} tools aren’t available to this agent.`)
        continue
      }
      const grant = this.grantFor(input, service, c, probe)
      const name = bridgeServerName(service)
      servers[name] = { command: launch.command, args: [...launch.args, 'mcp-bridge', service], env: { ...launch.env, FOREMAN_BRIDGE_SOCKET: socket, FOREMAN_BRIDGE_GRANT: grant.id } }
      notes.push(
        `${LABEL[service]}: use the ${name} MCP server's tools. They act as “${c.name}”${c.identity?.org ? ` (${c.identity.org})` : ''}${c.agentAccess === 'read' ? ', read only' : ''}. Don’t use any other ${LABEL[service]} account or server for this repository.`
      )
    }
    const hosted: string[] = []
    this.hostedForTurn(input, probe, { servers, blocked, notes, hosted, launch, socket, allowOwn: repoChoices?.allowOwnHosted ?? [] })
    if (offHere.length) {
      const names = offHere.join(', ')
      notes.push(`${names}: switched off in this workspace, so no tools. The user can switch ${offHere.length > 1 ? 'them' : 'it'} on for later messages. Don’t use any other ${names} account or server for this repository.`)
    }
    return { servers, blocked, snapshot, changed: changedIdentities(input.last, snapshot), notes, hosted }
  }

  /**
   * docs/hosted-mcp.md §4.1: a `foreman-<slug>` server per hosted server on in the repository (Windows too: the bridge
   * process is the same as `foreman-app`'s), a note line each, and the person's own servers that reach the same one off.
   */
  private hostedForTurn(
    input: { sessionId: string; workspaceId: string; repoId: string; cwd: string; supportsMcp: boolean; homes?: AgentHomes },
    probe: boolean,
    out: { servers: Record<string, McpLaunch>; blocked: BlockedServer[]; notes: string[]; hosted: string[]; launch: ReturnType<BridgeDeps['launch']>; socket: string | null; allowOwn: string[] }
  ): void {
    const hosted = this.deps.hosted
    const on = hosted?.onIn(input.repoId) ?? []
    if (!hosted || !on.length) return
    const own = this.deps.integrations.ownConfigured(input.cwd, input.homes)
    for (const server of on) {
      if (!out.allowOwn.includes(server.id)) {
        for (const o of own) if (sameHostedServer(server, o.name, o.config) && !out.blocked.some((b) => b.name === o.name && b.from === o.from)) out.blocked.push({ name: o.name, from: o.from })
      }
      if (server.access === 'off') continue
      const name = `foreman-${server.slug}`
      const elsewhere = `Don’t use any other ${server.name} account or server for this repository.`
      if (!hosted.signedIn(server)) {
        out.notes.push(`${server.name}: not signed in, so no tools. The user can sign in in Settings → Integrations. ${elsewhere}`)
        continue
      }
      if (server.problem) {
        out.notes.push(`${server.name}: no tools. ${server.problem} ${elsewhere}`)
        continue
      }
      if (!input.supportsMcp || !out.launch || !out.socket) {
        out.notes.push(`${server.name} tools aren’t available to this agent.`)
        continue
      }
      const grant: HostedGrant = { id: randomUUID(), sessionId: input.sessionId, workspaceId: input.workspaceId, repoId: input.repoId, serverId: server.id, rev: server.rev, ...(probe ? { probe } : {}) }
      this.hostedGrants.set(grant.id, grant)
      out.servers[name] = {
        command: out.launch.command,
        args: [...out.launch.args, 'mcp-bridge', hostedBridgeService(server.id)],
        env: { ...out.launch.env, FOREMAN_BRIDGE_SOCKET: out.socket, FOREMAN_BRIDGE_GRANT: grant.id }
      }
      out.hosted.push(name)
      out.notes.push(
        `${server.name}: use the ${name} MCP server's tools. They act as the user's own ${server.name} account${server.account ? ` (${server.account})` : ''}, and some may wait for the user to allow them. ${elsewhere}`
      )
    }
  }

  /** A fresh capability per turn. Old bridge processes never acquire a later turn's account. */
  private grantFor(input: { sessionId: string; workspaceId: string; repoId: string }, service: IntegrationService, c: Connection, probe = false): Grant {
    const key = `${input.sessionId}:${service}`
    const grant: Grant = { id: randomUUID(), sessionId: input.sessionId, workspaceId: input.workspaceId, repoId: input.repoId, service, connectionId: c.id, rev: c.rev, access: c.agentAccess, probe }
    this.grants.set(grant.id, grant)
    if (!probe) this.sessionGrants.set(key, grant.id)
    return grant
  }

  /** The tab closed (or its workspace went away): its grants end. */
  endSession(sessionId: string): void {
    for (const [id, grant] of this.grants) if (grant.sessionId === sessionId) this.grants.delete(id)
    for (const [id, grant] of this.hostedGrants) if (grant.sessionId === sessionId) this.endHosted(id)
    for (const service of INTEGRATION_SERVICES) {
      const key = `${sessionId}:${service}`
      const id = this.sessionGrants.get(key)
      if (id) this.grants.delete(id)
      this.sessionGrants.delete(key)
    }
  }

  endProbes(sessionId: string): void {
    for (const [id, grant] of this.grants) if (grant.sessionId === sessionId && grant.probe) this.grants.delete(id)
    for (const [id, grant] of this.hostedGrants) if (grant.sessionId === sessionId && grant.probe) this.endHosted(id)
  }

  /** A hosted grant ends: the questions its calls wait on are withdrawn. */
  private endHosted(id: string): void {
    this.hostedGrants.delete(id)
    for (const c of this.asking.get(id) ?? []) c.abort()
    this.asking.delete(id)
  }

  /** A grant for an idle MCP status probe: it can list tools, nothing more. */
  probeServers(input: { sessionId: string; workspaceId: string; repoId: string; cwd: string; supportsMcp: boolean; choices?: WorkspaceIntegrations }): Record<string, McpLaunch> {
    const turn = this.forTurn(input, true)
    return turn.servers
  }

  /**
   * What each of a repository's agent tools costs, listed (and cached) as a turn lists them. A service whose list
   * can't be had in time (offline, a refused key) is left out rather than guessed.
   */
  async toolCosts(repoId: string, timeoutMs = 8000): Promise<ToolCost[]> {
    const costs = await Promise.all(AGENT_TOOL_SERVICES.map(async (service): Promise<ToolCost | null> => {
      const r = this.deps.integrations.resolve(repoId, service)
      if (r.state !== 'ready' || r.connection.agentAccess === 'off') return null
      const token = this.deps.integrations.secret(r.connection.id)
      if (!token) return null
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), timeoutMs)))
      try {
        const tools = await Promise.race([this.tools(r.connection, token, r.connection.agentAccess), late])
        return tools ? { service, tools: tools.length, tokens: toolTokens(tools) } : null
      } catch {
        return null
      } finally {
        clearTimeout(timer)
      }
    }))
    return costs.filter((c): c is ToolCost => c !== null)
  }

  activity(repoId?: string): BridgeActivity[] {
    return (repoId ? this.log.filter((a) => a.repoId === repoId) : this.log).slice(-100).reverse()
  }

  private record(grant: Grant, tool: string, ok: boolean, error?: string): void {
    this.push({ at: new Date(this.deps.now?.() ?? Date.now()).toISOString(), repoId: grant.repoId, workspaceId: grant.workspaceId, sessionId: grant.sessionId, connectionId: grant.connectionId, service: grant.service, tool, ok, ...(error ? { error } : {}) })
  }

  /** A hosted server's call: never its arguments; what the person answered when it asked. */
  private recordHosted(grant: HostedGrant, server: string, tool: string, ok: boolean, error?: string, answered?: BridgeActivity['answered']): void {
    this.push({ at: new Date(this.deps.now?.() ?? Date.now()).toISOString(), repoId: grant.repoId, workspaceId: grant.workspaceId, sessionId: grant.sessionId, connectionId: grant.serverId, service: 'mcp', server, tool, ok, ...(error ? { error } : {}), ...(answered ? { answered } : {}) })
  }

  private push(entry: BridgeActivity): void {
    this.log.push(entry)
    if (this.log.length > ACTIVITY_LIMIT) this.log.splice(0, this.log.length - ACTIVITY_LIMIT)
  }

  /** Is the grant still good, as the repository is now? A reason when it isn't. */
  private check(grant: Grant): { connection: Connection; token: string; access: AgentAccess } | { refused: string } {
    const label = LABEL[grant.service]
    const r = this.deps.integrations.resolve(grant.repoId, grant.service)
    if (!this.grants.has(grant.id) || r.state !== 'ready' || r.connection.id !== grant.connectionId) {
      // Switched to another account, removed or broken: this turn's arguments were meant for the old one.
      return { refused: r.state === 'broken' ? this.deps.integrations.brokenText(grant.repoId, grant.service) : `${label} changed for this repository since this turn started. Start a new turn to use it.` }
    }
    if (r.connection.rev !== grant.rev) return { refused: `${label} access changed since this turn started. Start a new turn to use it.` }
    const token = this.deps.integrations.secret(r.connection.id)
    if (!token) return { refused: r.connection.auth.kind === 'oauth' ? `${label}’s sign-in is missing. Sign in again in Settings → Connections → Integrations.` : `${label}’s key is missing. Replace it in Settings → Connections → Integrations.` }
    // The stricter of what the turn started with and what's allowed now.
    const access: AgentAccess = r.connection.agentAccess === 'off' || grant.access === 'off' ? 'off' : r.connection.agentAccess === 'write' && grant.access === 'write' ? 'write' : 'read'
    if (access === 'off') return { refused: `Agents can’t use ${label} tools for this connection.` }
    return { connection: r.connection, token, access }
  }

  private upstream(connection: Connection, token: string, access: AgentAccess): Promise<Upstream> {
    // Notion has one endpoint for reading and writing (Foreman keeps read-only connections to the reading tools), and its
    // access token is asked of main on every request, so a session outlives the token it started with.
    const notion = connection.service === 'notion'
    const url = notion ? NOTION_MCP_URL : access === 'write' ? LINEAR_MCP_URL : LINEAR_MCP_READONLY_URL
    const key = `${connection.id}:${connection.rev}:${url}`
    let hit = this.upstreams.get(key)
    if (!hit) {
      // A new revision (key replaced, access changed) closes the old session.
      for (const [k, v] of this.upstreams) {
        if (k.startsWith(`${connection.id}:`) && k !== key) {
          this.upstreams.delete(k)
          void v.then((u) => u.close()).catch(() => undefined)
        }
      }
      hit = this.upstreamFactory(url, notion ? (stale) => this.deps.integrations.accessToken(connection.id, stale) : token)
      hit.catch(() => this.upstreams.delete(key))
      this.upstreams.set(key, hit)
    }
    return hit
  }

  private async tools(connection: Connection, token: string, access: AgentAccess): Promise<UpstreamTool[]> {
    if (connection.service === 'slack') return access === 'write' ? [{
      name: 'slack_post', description: `Post as the Foreman bot to an allowed channel: ${(connection.slack?.destinations ?? []).map((d) => `${d.id} (#${d.name})`).join(', ') || 'none configured'}.`,
      inputSchema: { type: 'object', properties: { channel: { type: 'string' }, text: { type: 'string', maxLength: 4000 } }, required: ['channel', 'text'], additionalProperties: false }
    }] : []
    // Foreman's own read-only tools over Langfuse's public API (Langfuse's hosted MCP manages prompts, not traces).
    if (connection.service === 'langfuse') return LANGFUSE_TOOLS
    const key = `${connection.id}:${connection.rev}:${access}`
    const hit = this.toolCache.get(key)
    if (hit) return hit
    const all = await (await this.upstream(connection, token, access)).listTools()
    const tools = connection.service === 'notion' ? all.filter((t) => access === 'write' || (access === 'read' && isNotionReadOnlyTool(t))) : all.filter((t) => toolAllowed(access, t.name))
    this.toolCache.set(key, tools)
    return tools
  }

  /** An agent's bridge connected (cliServer hands it over after the first line). */
  attach(conn: net.Socket, params: { grant: string; service: string }, rest: string): void {
    if (params.service.startsWith('mcp-')) return this.attachHosted(conn, params, rest)
    const grant = this.grants.get(params.grant)
    const send = (msg: unknown) => {
      if (!conn.destroyed) conn.write(`${JSON.stringify(msg)}\n`)
    }
    if (!grant || grant.service !== params.service) {
      const label = LABEL[params.service as IntegrationService] ?? params.service
      send({ bridgeError: `${label} access for this turn has ended (Foreman restarted, or the tab closed). Start a new turn to use it.` })
      conn.end()
      return
    }
    this.lines(conn, rest, (line) => {
      // Looked up per message: an agent process that lives across turns (ACP) gets each turn's grant, and a closed tab's none.
      const current = this.grants.get(params.grant)
      if (!current) {
        send({ bridgeError: `${LABEL[grant.service]} access for this turn has ended (the tab closed). Start a new turn to use it.` })
        conn.end()
        return false
      }
      void this.handle(current, line).then((reply) => reply && send(reply))
      return true
    })
  }

  /** A hosted server's bridge connected. */
  private attachHosted(conn: net.Socket, params: { grant: string; service: string }, rest: string): void {
    const send = (msg: unknown) => {
      if (!conn.destroyed) conn.write(`${JSON.stringify(msg)}\n`)
    }
    const ended = (why: string) => {
      const name = this.deps.hosted?.server(params.service.slice('mcp-'.length))?.name ?? 'This server'
      send({ bridgeError: `${name}: access for this turn has ended (${why}). Start a new turn to use it.` })
      conn.end()
    }
    const grant = this.hostedGrants.get(params.grant)
    if (!grant || hostedBridgeService(grant.serverId) !== params.service) return ended('Foreman restarted, or the tab closed')
    // A question waiting for the person is withdrawn when the agent's bridge goes away.
    const closed = new AbortController()
    conn.on('close', () => closed.abort())
    this.lines(conn, rest, (line) => {
      const current = this.hostedGrants.get(params.grant)
      if (!current) {
        ended('the tab closed')
        return false
      }
      void this.handleHosted(current, line, closed.signal).then((reply) => reply && send(reply))
      return true
    })
  }

  /** Newline-separated messages from a bridge connection, starting with what came with its first line; `each` false stops. */
  private lines(conn: net.Socket, rest: string, each: (line: string) => boolean): void {
    let buffer = rest
    const onLines = () => {
      let end: number
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trim()
        buffer = buffer.slice(end + 1)
        if (!line) continue
        if (!each(line)) return
      }
    }
    conn.setEncoding('utf8')
    conn.on('data', (chunk: string) => {
      buffer += chunk
      if (buffer.length > 4 * 1024 * 1024) return conn.destroy()
      onLines()
    })
    conn.on('error', () => undefined)
    onLines()
  }

  /** One JSON-RPC line from the agent; the reply, or null for a notification. */
  async handle(grant: Grant, line: string): Promise<Record<string, unknown> | null> {
    let msg: { id?: string | number | null; method?: string; params?: Record<string, unknown> }
    try {
      msg = JSON.parse(line)
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) throw new Error('Invalid request')
    } catch {
      return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }
    }
    if (msg.id === undefined || msg.id === null) return null
    const id = msg.id
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id, result })
    const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } })
    const label = LABEL[grant.service]
    switch (msg.method) {
      case 'initialize': {
        const c = this.deps.integrations.connection(grant.connectionId)
        return reply({
          protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: bridgeServerName(grant.service), version: '1' },
          instructions: `${label} tools, through Foreman, as “${c?.name ?? label}”${c?.identity?.org ? ` (${c.identity.org})` : ''}.`
        })
      }
      case 'ping':
        return reply({})
      case 'tools/list': {
        const ok = this.check(grant)
        if ('refused' in ok) return reply({ tools: [] })
        try {
          let tools = await this.tools(ok.connection, ok.token, ok.access)
          // An AI employee's run only reads Notion (its changes aren't recorded or held), so it isn't offered the rest.
          if (grant.service === 'notion' && this.brokerFor(grant)) tools = tools.filter(isNotionReadOnlyTool)
          return reply({ tools: tools.map((t) => ({ name: t.name, ...(t.title ? { title: t.title } : {}), description: t.description, inputSchema: t.inputSchema, ...(t.annotations ? { annotations: t.annotations } : {}) })) })
        } catch (err) {
          return fail(-32603, `${label} didn’t answer: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      case 'tools/call': {
        const name = typeof msg.params?.name === 'string' ? msg.params.name : ''
        const args = (msg.params?.arguments ?? undefined) as Record<string, unknown> | undefined
        const refuse = (text: string) => {
          this.record(grant, name, false, text)
          return reply({ content: [{ type: 'text', text }], isError: true })
        }
        if (grant.probe) return refuse('This is a status check; tools can’t run here.')
        const ok = this.check(grant)
        if ('refused' in ok) return refuse(ok.refused)
        if (grant.service === 'notion') {
          // Notion's tools change over time: a call is allowed only for a tool in the list this access allows.
          let listed: UpstreamTool | undefined
          try {
            listed = (await this.tools(ok.connection, ok.token, ok.access)).find((t) => t.name === name)
          } catch (err) {
            return refuse(`${label} didn’t answer: ${err instanceof Error ? err.message : String(err)}`)
          }
          // An AI employee's Notion changes aren't recorded or held (docs/ai-employees.md §9), so its runs only read.
          const employee = Boolean(this.brokerFor(grant))
          if (!listed && ok.access === 'read') return refuse(`“${name}” isn’t a Notion tool that only reads, and agents may only read with “${ok.connection.name}”. The user can allow writing in Settings → Connections → Integrations.`)
          if (!listed) return refuse(`“${name}” isn’t one of Notion’s tools.`)
          if (employee && !isNotionReadOnlyTool(listed)) return refuse(`AI employees may only read Notion; “${name}” changes it.`)
        } else if (!toolAllowed(ok.access, name)) return refuse(`“${name}” changes ${label}, and agents may only read with “${ok.connection.name}”. The user can allow writing in Settings → Connections → Integrations.`)
        try {
          if (grant.service === 'slack') {
            if (name !== 'slack_post' || ok.access !== 'write') return refuse('Slack posting is not allowed for this connection.')
            const channel = args?.channel
            const text = args?.text
            if (typeof channel !== 'string' || !ok.connection.slack?.destinations.some((d) => d.id === channel)) return refuse('Choose a channel allowed by this Slack connection. Direct messages are not available to agents.')
            if (typeof text !== 'string' || !text.trim() || text.length > 4000) return refuse('A message must contain between 1 and 4000 characters.')
            // An AI employee's post is recorded and sent, held or refused as its definition says (docs/ai-employees.md §9).
            const broker = this.brokerFor(grant)
            if (broker) return reply(await this.brokered(grant, broker, ok.connection, name, { channel, text }, ok.connection.slack?.destinations.find((d) => d.id === channel)?.name))
            const posted = await slackPost(ok.token, channel, slackEscape(text), this.deps.fetch)
            this.record(grant, name, true)
            return reply({ content: [{ type: 'text', text: `Posted to ${posted.channel} (${posted.ts}).` }] })
          }
          if (grant.service === 'langfuse') {
            const info = ok.connection.langfuse
            if (!info) return refuse('This Langfuse connection has no host or public key. Replace its keys in Settings → Connections → Integrations.')
            const result = await langfuseCall({ ...info, secretKey: ok.token }, name, args, this.deps.fetch, this.deps.now?.())
            this.record(grant, name, !result.isError)
            return reply(result)
          }
          // An AI employee's Linear change is brokered the same way; what only reads isn't.
          const broker = grant.service === 'linear' && !isReadOnlyTool(name) ? this.brokerFor(grant) : undefined
          if (broker) return reply(await this.brokered(grant, broker, ok.connection, name, args ?? {}))
          const upstream = await this.upstream(ok.connection, ok.token, ok.access)
          const current = this.check(grant)
          if ('refused' in current) return refuse(current.refused)
          const result = await upstream.callTool(name, args)
          this.record(grant, name, !result.isError)
          return reply(result)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          // The service refused the key: the connection needs attention, for every repository using it.
          if (isAuthError(err) || (err instanceof LangfuseError && err.auth) || /\b401\b|unauthori[sz]ed|invalid.*(token|key)/i.test(message)) this.deps.integrations.markProblem(ok.connection.id, `${label} refused the key (${message})`)
          this.record(grant, name, false, message)
          return reply({ content: [{ type: 'text', text: `${label} error: ${message}` }], isError: true })
        }
      }
      default:
        return fail(-32601, `Method not found: ${msg.method}`)
    }
  }

  /** Is a hosted grant still good, as the server and repository are now? A reason when it isn't. */
  private checkHosted(grant: HostedGrant): { server: HostedMcpServer; hosted: HostedMcp } | { refused: string } {
    const hosted = this.deps.hosted
    const server = hosted?.server(grant.serverId)
    if (!hosted || !server) return { refused: 'This MCP server was removed from Foreman since this turn started.' }
    if (!this.hostedGrants.has(grant.id)) return { refused: `${server.name}: access for this turn has ended. Start a new turn to use it.` }
    if (!this.deps.integrations.repoChoices(grant.repoId)?.mcp?.includes(server.id)) return { refused: `${server.name} was switched off for this repository since this turn started.` }
    // Signed in again (or a new key) since: this turn's calls were meant for the old sign-in.
    if (server.rev !== grant.rev) return { refused: `${server.name}’s sign-in changed since this turn started. Start a new turn to use it.` }
    if (server.access === 'off') return { refused: `Agents can’t use ${server.name} tools. The user can change that in Settings → Integrations.` }
    if (!hosted.signedIn(server)) return { refused: `${server.name} isn’t signed in. The user can sign in in Settings → Integrations.` }
    if (server.problem) return { refused: `${server.name}: ${server.problem}` }
    return { server, hosted }
  }

  /** One JSON-RPC line from an agent's hosted server bridge; the reply, or null for a notification. */
  async handleHosted(grant: HostedGrant, line: string, closed?: AbortSignal): Promise<Record<string, unknown> | null> {
    let msg: { id?: string | number | null; method?: string; params?: Record<string, unknown> }
    try {
      msg = JSON.parse(line)
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) throw new Error('Invalid request')
    } catch {
      return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }
    }
    if (msg.id === undefined || msg.id === null) return null
    const id = msg.id
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id, result })
    const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } })
    const known = this.deps.hosted?.server(grant.serverId)
    const label = known?.name ?? 'This server'
    switch (msg.method) {
      case 'initialize':
        return reply({
          protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: `foreman-${known?.slug ?? 'mcp'}`, version: '1' },
          instructions: `${label} tools, through Foreman, as the user's own ${label} account. Some may wait for the user to allow them.`
        })
      case 'ping':
        return reply({})
      case 'tools/list': {
        const ok = this.checkHosted(grant)
        if ('refused' in ok) return reply({ tools: [] })
        try {
          const listed = await (await ok.hosted.upstream(ok.server)).listTools()
          // Stored first, so a tool nobody has looked at yet starts off.
          const server = ok.hosted.noteTools(ok.server.id, grant.rev, listed) ?? ok.server
          const tools = listed.filter((t) => typeof t?.name === 'string' && mcpToolSetting(server, { name: t.name, readOnly: t.annotations?.readOnlyHint === true }) !== 'off')
          return reply({ tools: tools.map((t) => ({ name: t.name, ...(t.title ? { title: t.title } : {}), description: t.description, inputSchema: t.inputSchema, ...(t.annotations ? { annotations: t.annotations } : {}) })) })
        } catch (err) {
          this.hostedFailed(ok.hosted, grant, err)
          return fail(-32603, `${label} didn’t answer: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      case 'tools/call': {
        const name = typeof msg.params?.name === 'string' ? msg.params.name : ''
        const args = (msg.params?.arguments ?? undefined) as Record<string, unknown> | undefined
        let answered: BridgeActivity['answered']
        const refuse = (text: string) => {
          this.recordHosted(grant, label, name, false, text, answered)
          return reply({ content: [{ type: 'text', text }], isError: true })
        }
        if (grant.probe) return refuse('This is a status check; tools can’t run here.')
        let ok = this.checkHosted(grant)
        if ('refused' in ok) return refuse(ok.refused)
        const tool = ok.server.tools.find((t) => t.name === name)
        if (!tool) return refuse(`“${name}” isn’t one of the ${label} tools Foreman has listed.`)
        const setting = mcpToolSetting(ok.server, tool)
        if (setting === 'off') return refuse(`Agents can’t use “${name}” in ${label}. The user can change that in Settings → Integrations.`)
        if (setting === 'ask') {
          if (!this.deps.approve) return refuse(`“${name}” needs the user’s permission, and there’s nobody to ask here.`)
          const asked = new AbortController()
          const onClose = () => asked.abort()
          if (closed?.aborted) asked.abort()
          closed?.addEventListener('abort', onClose, { once: true })
          const waiting = this.asking.get(grant.id) ?? new Set<AbortController>()
          waiting.add(asked)
          this.asking.set(grant.id, waiting)
          let response: Extract<ApprovalResponse, { kind: 'tool' }>
          try {
            response = await this.deps.approve(
              grant.sessionId,
              { kind: 'tool', toolName: name, input: args ?? {}, reason: `${label}, through Foreman`, alternate: 'always-allow', alwaysScope: `${name} in ${label}` },
              asked.signal
            )
          } catch (err) {
            return refuse(`Couldn’t ask the user about “${name}”: ${err instanceof Error ? err.message : String(err)}`)
          } finally {
            closed?.removeEventListener('abort', onClose)
            waiting.delete(asked)
            if (!waiting.size && this.asking.get(grant.id) === waiting) this.asking.delete(grant.id)
          }
          answered = response.allow ? 'allowed' : 'refused'
          if (!response.allow) return refuse(response.message || `The user didn’t allow “${name}”.`)
          if (response.alternate) ok.hosted.allowTool(ok.server.id, name)
          // The answer may come after the turn, the sign-in or the repository's choice changed.
          ok = this.checkHosted(grant)
          if ('refused' in ok) return refuse(ok.refused)
        }
        try {
          const result = await (await ok.hosted.upstream(ok.server)).callTool(name, args)
          this.recordHosted(grant, label, name, !result.isError, undefined, answered)
          return reply(result)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          this.hostedFailed(ok.hosted, grant, err)
          this.recordHosted(grant, label, name, false, message, answered)
          return reply({ content: [{ type: 'text', text: `${label} error: ${message}` }], isError: true })
        }
      }
      default:
        return fail(-32601, `Method not found: ${msg.method}`)
    }
  }

  /** A hosted call failed: a refused credential needs the person, for every repository; any failure opens a new session next time. */
  private hostedFailed(hosted: HostedMcp, grant: HostedGrant, err: unknown): void {
    hosted.closeSession(grant.serverId)
    if (isMcpAuthError(err)) hosted.refused(grant.serverId, grant.rev)
  }

  /** The broker, when this chat's calls are an AI employee's (§9); undefined for every other chat, which acts as always. */
  private brokerFor(grant: Grant): BridgeActionBroker | undefined {
    const broker = this.deps.actions?.()
    return broker?.brokers(grant.sessionId) ? broker : undefined
  }

  /** A brokered call's answer, logged in the bridge's activity like any call. */
  private async brokered(grant: Grant, broker: BridgeActionBroker, connection: Connection, name: string, args: Record<string, unknown>, channelName?: string): Promise<Record<string, unknown>> {
    const service = grant.service as 'slack' | 'linear'
    const out = await broker.bridgeCall({ sessionId: grant.sessionId, repoId: grant.repoId, service, connectionId: connection.id, connectionName: connection.name, tool: name, args, ...(channelName ? { channelName } : {}) })
    this.record(grant, name, !out.isError, out.isError ? out.text : undefined)
    return { content: [{ type: 'text', text: out.text }], ...(out.isError ? { isError: true } : {}) }
  }

  /**
   * Send an AI employee's recorded Slack post or Linear change (main/employeeActions.ts: allowed by its definition, or
   * a person pressed Send) through the calls a turn's tool makes, as the repository's connection now, which must be the
   * one it was recorded for (never another account), with agents' write access still on. Throws when it isn't sent;
   * `uncertain` on the error when the service may have acted before it failed.
   */
  async sendAction(input: { repoId: string; service: 'slack' | 'linear'; connectionId: string; tool: string; args: Record<string, unknown> }): Promise<{ link?: string; detail?: string }> {
    const label = LABEL[input.service]
    const { integrations } = this.deps
    const r = integrations.resolve(input.repoId, input.service)
    if (r.state !== 'ready' || r.connection.id !== input.connectionId)
      throw new Error(r.state === 'broken' ? integrations.brokenText(input.repoId, input.service) : `${label} changed for this repository since this was recorded, so Foreman didn’t send it with any other account.`)
    const token = integrations.secret(r.connection.id)
    if (!token) throw new Error(`${label}’s key is missing. Replace it in Settings → Connections → Integrations.`)
    if (r.connection.agentAccess !== 'write') throw new Error(`Agents may no longer write with “${r.connection.name}”, so Foreman didn’t send it. The user can allow writing in Settings → Connections → Integrations.`)
    try {
      if (input.service === 'slack') {
        const channel = typeof input.args.channel === 'string' ? input.args.channel : ''
        const text = typeof input.args.text === 'string' ? input.args.text : ''
        if (!r.connection.slack?.destinations.some((d) => d.id === channel)) throw new Error('This channel is no longer allowed by the Slack connection.')
        if (!text.trim() || text.length > 4000) throw new Error('A message must contain between 1 and 4000 characters.')
        const posted = await slackPost(token, channel, slackEscape(text), this.deps.fetch)
        const site = r.connection.identity?.url?.replace(/\/+$/, '')
        return { detail: `Posted to ${posted.channel} (${posted.ts}).`, ...(site && /^https:\/\//.test(site) ? { link: `${site}/archives/${posted.channel}/p${posted.ts.replace('.', '')}` } : {}) }
      }
      if (!toolAllowed('write', input.tool)) throw new Error(`“${input.tool}” isn’t a Linear tool Foreman can call.`)
      const upstream = await this.upstream(r.connection, token, 'write')
      const result = await upstream.callTool(input.tool, input.args)
      const text = ((result.content as { type?: string; text?: string }[] | undefined) ?? []).flatMap((c) => (c.type === 'text' && typeof c.text === 'string' ? [c.text] : [])).join('\n').trim()
      if (result.isError) throw new Error(text || 'Linear refused it.')
      const link = /https:\/\/linear\.app\/[^\s"')]+/.exec(text)?.[0]
      return { ...(text ? { detail: text.length > 400 ? `${text.slice(0, 399)}…` : text } : {}), ...(link ? { link } : {}) }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (isAuthError(err) || /\b401\b|unauthori[sz]ed|invalid.*(token|key)/i.test(message)) integrations.markProblem(r.connection.id, `${label} refused the key (${message})`)
      // A Linear request that timed out or was cut off may have been carried out.
      if (input.service === 'linear' && !(err as { uncertain?: unknown }).uncertain && /time(d)? ?out|aborted|ECONNRESET|socket hang up/i.test(message)) Object.assign(err as object, { uncertain: true })
      throw err
    }
  }

  /** Close upstream sessions (app quit), hosted servers' too. */
  async close(): Promise<void> {
    const all = [...this.upstreams.values()]
    this.upstreams.clear()
    for (const id of [...this.hostedGrants.keys()]) this.endHosted(id)
    await Promise.all([...all.map((u) => u.then((x) => x.close()).catch(() => undefined)), this.deps.hosted?.close()])
  }
}
