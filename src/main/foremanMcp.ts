import { randomUUID } from 'node:crypto'
import type net from 'node:net'
import { PassThrough } from 'node:stream'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { FLOW_DECIDE_TOOL, FOREMAN_TOOLS, READ_CHAT_HISTORY_TOOL, READ_PAST_TURN_TOOL, SEARCH_PAST_CHATS_TOOL, type ForemanToolName } from '../shared/foremanTools'
import type { ReadHistoryArgs, ReadHistoryResult } from '../shared/chatHandOff'
import type { Session } from '../shared/types'
import type { TurnCap } from '../shared/agentAccess'
import type { McpLaunch } from './agents/types'
import type { ReadPastTurnArgs, SearchPastChatsArgs } from './pastChats'
import type { ForemanActions } from './foremanActions'
import { DELEGATION_TOOLS, delegationToolNames } from '../shared/foremanDelegation'
import type { ForemanDelegation } from './foremanDelegation'
import type { ForemanCli } from './foremanCli'
import { FOREMAN_CLI_TOOL } from '../shared/foremanCli'
import { EMPLOYEE_TOOL_NAMES, EMPLOYEE_TOOLS } from '../shared/employeeTools'
import type { EmployeeTools } from './employeeTools'
import { BROWSER_TOOLS, BROWSER_TOOL_NAMES, type BrowserToolName } from '../shared/browserLink'
import { READ_CUT_RESULT_TOOL } from '../shared/cutResults'
import { CutResults } from './cutResults'

// `cap`: the turn's own (docs/agent-access.md §4), which its start_task and send_task pass on.
interface Grant { id: string; sessionId: string; workspaceId: string; readOnly: boolean; cap?: TurnCap }
interface Deps {
  actions: ForemanActions
  session(id: string): Session | undefined
  launch(): { command: string; args: string[]; env: Record<string, string> } | null
  socket(): string | null
  // Settings → Advanced → Experimental → Flows: off, the flow delegation tools aren't offered at all.
  flowsOn?(): boolean
  // `read_chat_history`: the turns of a session's own chat. Not offered where this isn't given.
  chatHistory?(sessionId: string, args: ReadHistoryArgs): Promise<ReadHistoryResult>
  // Settings → Advanced → Experimental → Past chat search (src/main/pastChats.ts): off, neither tool is offered; read as each turn's
  // server is made, so a change reaches the next turn.
  pastChats?: {
    on(): boolean
    search(sessionId: string, args: SearchPastChatsArgs): Promise<string>
    read(sessionId: string, args: ReadPastTurnArgs): Promise<string>
  }
  // Foreman for Chrome: the browser tools (browser_*), offered when enabled() and to interactive turns only (core.ts runs them).
  browser?: {
    enabled(): boolean
    call(workspaceId: string, tool: BrowserToolName, args: Record<string, unknown>): Promise<{ text?: string; png?: string }>
  }
}

/** Local capabilities, never the CLI's optional/cooperative caller identity. */
export class ForemanMcp {
  delegation?: ForemanDelegation
  cli?: ForemanCli
  // An AI employee's run gets these in place of every other tool here (docs/ai-employees.md §6).
  employeeTools?: EmployeeTools
  private grants = new Map<string, Grant>()
  private connections = new Map<net.Socket, string>()
  // A result too long for the agent's context is cut, and kept for read_cut_result (shared/cutResults.ts).
  private cut = new CutResults()

  constructor(private deps: Deps) {}

  /** A stdio `foreman-app` server for the turn: the bridge process, which reaches the app over the CLI socket with a turn grant. */
  forTurn(session: Session, cloud: boolean): Record<string, McpLaunch> {
    this.endSession(session.id)
    const launch = this.deps.launch()
    const socket = this.deps.socket()
    if (cloud || !launch || !socket) return {}
    const grant = this.grant(session)
    return { 'foreman-app': { command: launch.command, args: [...launch.args, 'mcp-bridge', 'app'], env: { ...launch.env, FOREMAN_BRIDGE_SOCKET: socket, FOREMAN_BRIDGE_GRANT: grant.id } } }
  }

  /**
   * The same `foreman-app` server answered in this process, for a turn whose agent runs in the app (Claude's SDK
   * takes it as an in-process server): no bridge process, the same tools, names and grant. Ending the turn
   * revokes the grant, so its tools refuse from then on, as a bridge's would; the agent's SDK owns the server.
   */
  inProcessForTurn(session: Session): Record<string, McpServer> {
    this.endSession(session.id)
    return { 'foreman-app': this.server(this.grant(session).id) }
  }

  private grant(session: Session): Grant {
    const grant: Grant = { id: randomUUID(), sessionId: session.id, workspaceId: session.workspaceId, readOnly: Boolean(session.readOnly || session.planMode), ...(session.turnCap ? { cap: session.turnCap } : {}) }
    this.grants.set(grant.id, grant)
    return grant
  }

  private scope(id: string) {
    const grant = this.grants.get(id)
    const session = grant && this.deps.session(grant.sessionId)
    if (!grant || !session || session.closedAt || session.workspaceId !== grant.workspaceId) throw new Error('Foreman access for this turn has ended. Start a new turn.')
    return { workspaceId: grant.workspaceId, sessionId: grant.sessionId, readOnly: grant.readOnly || Boolean(session.readOnly || session.planMode), ...(grant.cap ? { cap: grant.cap } : {}) }
  }

  attach(conn: net.Socket, params: { grant: string; service: string }, rest: string): void {
    try {
      if (params.service !== 'app') throw new Error('Unknown Foreman service.')
      this.scope(params.grant)
    } catch (err) {
      conn.end(`${JSON.stringify({ bridgeError: err instanceof Error ? err.message : String(err) })}\n`)
      return
    }
    const server = this.server(params.grant)
    // Reuse the SDK's stdio framing over the existing owner-local CLI socket/Windows pipe.
    const input = new PassThrough()
    const transport = new StdioServerTransport(input, conn, { maxBufferSize: 1024 * 1024 })
    this.connections.set(conn, params.grant)
    if (rest) input.write(rest)
    conn.pipe(input)
    server.server.onerror = () => conn.destroy()
    conn.on('error', () => undefined)
    conn.once('close', () => {
      this.connections.delete(conn)
      input.destroy()
      void server.close().catch(() => undefined)
    })
    void server.connect(transport).catch(() => conn.destroy())
  }

  /**
   * An AI employee's run (docs/ai-employees.md §4, §6): its own tools and nothing else (no workspace actions, no
   * delegation, no CLI), each answered for the chat the grant names; the run is the one that chat's mark names now.
   */
  private employeeServer(server: McpServer, grantId: string): McpServer {
    for (const name of EMPLOYEE_TOOL_NAMES) {
      const definition = EMPLOYEE_TOOLS[name]
      server.registerTool(name, {
        description: definition.description,
        inputSchema: definition.schema as z.ZodObject<z.ZodRawShape>,
        annotations: { readOnlyHint: definition.readOnly }
      }, async (args) => {
        try {
          const scope = this.scope(grantId)
          if (!this.employeeTools) throw new Error('Foreman’s employee tools aren’t available.')
          const result = await this.employeeTools.call(scope.sessionId, name, args as Record<string, unknown>)
          return result.isError ? { content: [{ type: 'text' as const, text: result.text }], isError: true } : this.answer(grantId, result.text)
        } catch (err) {
          return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true }
        }
      })
    }
    this.registerReadCut(server, grantId)
    return server
  }

  /**
   * A successful text answer, cut when it is too long for the agent's context (its whole text kept for the calling
   * chat). Tools with their own budget (run_foreman, read_chat_history, the past chat tools) answer without it.
   */
  private answer(grantId: string, text: string) {
    // The grant as it was given: a call that outlived its turn answers as it did before, and the chat keeps the result.
    const sessionId = this.grants.get(grantId)?.sessionId
    return { content: [{ type: 'text' as const, text: sessionId ? this.cut.give(sessionId, text) : text }] }
  }

  /** read_cut_result: reads only what was cut in the calling chat, which the grant names. */
  private registerReadCut(server: McpServer, grantId: string): void {
    server.registerTool(READ_CUT_RESULT_TOOL.name, {
      description: READ_CUT_RESULT_TOOL.description,
      inputSchema: READ_CUT_RESULT_TOOL.schema,
      annotations: { readOnlyHint: true }
    }, async (args) => {
      try {
        const result = this.cut.read(this.scope(grantId).sessionId, args)
        return { content: [{ type: 'text' as const, text: result.text }], ...(result.isError ? { isError: true } : {}) }
      } catch (err) {
        return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true }
      }
    })
  }

  /** The turn's tools, each checking the grant (and the chat's live read-only state) when it is called. */
  private server(grantId: string): McpServer {
    const server = new McpServer({ name: 'foreman-app', version: '1' })
    const employeeMark = this.deps.session(this.grants.get(grantId)?.sessionId ?? '')?.unattended
    if (employeeMark && 'employeeRunId' in employeeMark) return this.employeeServer(server, grantId)
    const readOnly = this.scope(grantId).readOnly
    if (this.cli) server.registerTool(FOREMAN_CLI_TOOL.name, {
      description: FOREMAN_CLI_TOOL.description,
      inputSchema: FOREMAN_CLI_TOOL.schema,
      annotations: { readOnlyHint: true }
    }, async (args, extra) => {
      try {
        const result = await this.cli!.call(args, { ...this.scope(grantId), refresh: () => this.scope(grantId), signal: extra.signal })
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
      } catch (err) {
        return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true }
      }
    })
    if (this.delegation) for (const name of delegationToolNames(Boolean(this.deps.flowsOn?.()))) {
      const definition = DELEGATION_TOOLS[name]
      if (readOnly && !definition.readOnly) continue
      server.registerTool(name, {
        description: definition.description,
        inputSchema: definition.schema as z.ZodObject<z.ZodRawShape>,
        annotations: { readOnlyHint: definition.readOnly }
      }, async (args, extra) => {
        try {
          const result = await this.delegation!.call(name, args, { ...this.scope(grantId), refresh: () => this.scope(grantId), signal: extra.signal })
          return this.answer(grantId, JSON.stringify(result))
        } catch (err) {
          return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true }
        }
      })
    }
    // A flow's decide step only: the turn's mark names its options (Session.unattended), so no other turn is offered it.
    const grant = this.grants.get(grantId)
    const marked = grant && this.deps.session(grant.sessionId)?.unattended
    if (marked && 'decide' in marked && marked.decide?.length) server.registerTool(FLOW_DECIDE_TOOL.name, {
      description: `${FLOW_DECIDE_TOOL.description} The options: ${marked.decide.join(', ')}.`,
      inputSchema: FLOW_DECIDE_TOOL.schema,
      annotations: { readOnlyHint: true }
    }, async (args) => {
      try {
        const scope = this.scope(grantId)
        const result = this.deps.actions.decide(scope.sessionId, args.option)
        return { content: [{ type: 'text' as const, text: result.message }] }
      } catch (err) {
        return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true }
      }
    })
    // The chat the calling turn belongs to, from its grant: the arguments never name a chat.
    if (this.deps.chatHistory) server.registerTool(READ_CHAT_HISTORY_TOOL.name, {
      description: READ_CHAT_HISTORY_TOOL.description,
      inputSchema: READ_CHAT_HISTORY_TOOL.schema,
      annotations: { readOnlyHint: true }
    }, async (args) => {
      try {
        const result = await this.deps.chatHistory!(this.scope(grantId).sessionId, args)
        return { content: [{ type: 'text' as const, text: result.text }] }
      } catch (err) {
        return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true }
      }
    })
    // Earlier chats of the calling chat's repository (the grant's, never one the arguments name): experimental, off by default.
    const pastChats = this.deps.pastChats
    if (pastChats?.on()) {
      const answer = async (call: (sessionId: string) => Promise<string>) => {
        try {
          return { content: [{ type: 'text' as const, text: await call(this.scope(grantId).sessionId) }] }
        } catch (err) {
          return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true }
        }
      }
      server.registerTool(SEARCH_PAST_CHATS_TOOL.name, {
        description: SEARCH_PAST_CHATS_TOOL.description,
        inputSchema: SEARCH_PAST_CHATS_TOOL.schema,
        annotations: { readOnlyHint: true }
      }, (args) => answer((sessionId) => pastChats.search(sessionId, args)))
      server.registerTool(READ_PAST_TURN_TOOL.name, {
        description: READ_PAST_TURN_TOOL.description,
        inputSchema: READ_PAST_TURN_TOOL.schema,
        annotations: { readOnlyHint: true }
      }, (args) => answer((sessionId) => pastChats.read(sessionId, args)))
    }
    for (const name of Object.keys(FOREMAN_TOOLS) as ForemanToolName[]) {
      const definition = FOREMAN_TOOLS[name]
      if (readOnly && !definition.readOnly) continue
      server.registerTool(name, {
        description: definition.description,
        inputSchema: z.object({}).strict(),
        annotations: { readOnlyHint: definition.readOnly }
      }, async () => {
        try {
          const scope = this.scope(grantId)
          const result = await this.deps.actions.call(name, { workspaceId: scope.workspaceId }, scope)
          return this.answer(grantId, JSON.stringify(result))
        } catch (err) {
          return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true }
        }
      })
    }
    // Foreman for Chrome: an interactive turn may drive the user's browser. Automations, flows, auto reviews and AI employees never do.
    const turn = this.deps.session(this.grants.get(grantId)?.sessionId ?? '')
    if (this.deps.browser?.enabled() && turn && !turn.unattended && !turn.employeeRun && !turn.autoReview) {
      for (const name of BROWSER_TOOL_NAMES) {
        const definition = BROWSER_TOOLS[name]
        if (readOnly && !definition.readOnly) continue
        server.registerTool(name, {
          description: definition.description,
          inputSchema: definition.schema as z.ZodObject<z.ZodRawShape>,
          annotations: { readOnlyHint: definition.readOnly }
        }, async (args) => {
          try {
            const scope = this.scope(grantId)
            const result = await this.deps.browser!.call(scope.workspaceId, name, args as Record<string, unknown>)
            if (result.png) return { content: [{ type: 'image' as const, data: result.png, mimeType: 'image/png' }] }
            return this.answer(grantId, result.text ?? '')
          } catch (err) {
            return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true }
          }
        })
      }
    }
    this.registerReadCut(server, grantId)
    return server
  }

  endSession(sessionId: string): void {
    for (const [id, grant] of this.grants) {
      if (grant.sessionId !== sessionId) continue
      this.grants.delete(id)
      for (const [conn, bound] of this.connections) if (bound === id) conn.end()
    }
  }

  close(): void {
    this.grants.clear()
    for (const conn of this.connections.keys()) conn.destroy()
    this.connections.clear()
  }
}
