# Hosted MCP servers

Any hosted MCP server (Notion, Sentry, Atlassian…) added once in **Settings → Integrations → Connections**, signed in to once, and given to every agent of the repositories that turn it on. It is the bridge Linear already goes through (`src/main/integrationBridge.ts`), opened up to any server. Mocks: `foreman/mocks/mcp-hub/` (outside the repository).

## Where to look

1. Why, and what stays the same: §1.
2. The data and its rules: §2 (types in `src/shared/integrations.ts`, "hosted MCP servers").
3. Signing in: §3. A call's path and what Foreman decides: §4.
4. The settings screens: §5. What isn't in this: §6.

## 1. Why, and what stays the same

Before this, a service's MCP server reached agents in one of three ways: Foreman's own bridges (GitHub, Linear, Slack, Langfuse), a local stdio server a repository proposes in `.foreman/settings.toml` (approved per computer), or each agent's own configuration. A hosted server such as Notion's needs a browser sign-in, so each agent (and each account folder of it) signed in separately, agents without remote-MCP support got nothing, and nothing decided per call what an agent may do.

Unchanged: the repository-proposed stdio servers, the agents' own servers (except as §4.4 says), Foreman's existing bridges, the CLI socket and its grants.

## 2. The data

- `IntegrationsState.mcpServers: HostedMcpServer[]` in `state.json`. A server has a name, a slug (the agent sees `foreman-<slug>`), an https address (plain http only on this computer or its own network), how it signs in (`oauth`, `token`, `none`), an access level, per-tool overrides, and the tools as last listed (name, description, `readOnly` from the server's own `readOnlyHint`, tokens, a digest).
- The credential is in the vault (`SecretStore.appSecret`) under `mcp:<id>`: the key, or the OAuth tokens and the registered client. Never in `state.json`, the snapshot, a log or an agent's command line.
- `RepoIntegrations.mcp: string[]`: the servers a repository turned on. **Absent is off**: adding a server never reaches a repository by itself. "Use in repositories…" ticks them.
- `rev` bumps when the credential changes (signed in again, key replaced). A turn's grant holds the rev it started with, so an old bridge process never acts with a newer sign-in. Access and tool settings are read live on every call: what the person set last is what happens.

**Access levels** (`McpAccess`): `off` (nothing), `read` (tools marked read-only), `ask` (reads go through, every other tool asks first; the default, and the suggested one), `write` (every tool). A tool's own setting (`allow`, `ask`, `off`) overrides the level. `mcpToolSetting()` is the one rule.

**New and changed tools.** Foreman lists a server's tools when it is added, on **Check for new tools**, and whenever a turn lists them. A tool not seen before (after the first listing) goes into `newTools` and is **off** until the person sets it, whatever the level: a server can't hand agents something nobody has looked at. A tool whose description or schema changed goes into `changedTools`; it keeps its setting, and the page flags it, because the description is what the agent reads. `acknowledge` clears both lists.

## 3. Signing in

- **Probe** (`probeMcpServer`): connect with no credential. It answers: `none`. A 401 with OAuth protected-resource metadata: `oauth`. A 401 without: `token`. Nothing is saved.
- **Browser sign-in** (`signInMcpServer`, window-only): OAuth 2.1 with PKCE through the MCP SDK's client `auth()`. Foreman listens on `127.0.0.1` on a free port for the redirect (`/callback`), registers a client dynamically for that redirect on each sign-in, opens the authorization URL with `host.openExternal`, checks `state`, exchanges the code and keeps the tokens. It gives up after 10 minutes or on `cancelMcpSignIn`; the listener closes either way. Refresh happens in the SDK's transport with the saved refresh token. A refresh the server refuses sets `problem` ("sign-in ended"); the next call finds it and the turn's notes say so.
- **Key** (`token`): sent as `Authorization: Bearer`. Checked by listing tools before it is saved.
- **Remove**: forgets the credential, asks the server to revoke the token where its metadata names a revocation endpoint (best effort), and removes the server from every repository.

## 4. A call's path

### 4.1 A turn

`IntegrationBridge.forTurn` adds, for each server turned on in the repository and not off, a stdio server `foreman-<slug>`: Foreman's CLI in bridge mode (`foreman mcp-bridge mcp-<id>`) with a fresh grant over the owner-only socket, exactly like `foreman-linear`. This works on Windows too (the `foreman-app` server proves the same path there). One note line per server tells the agent what it is and that it acts as the person's account. A server with a `problem` gets no tools and a note saying why.

### 4.2 tools/list and tools/call

- `tools/list` returns the server's tools whose setting isn't `off` (the upstream list, refreshed into the stored tools first, so new ones start off).
- `tools/call`: `off` is refused. `allow` is forwarded. `ask` raises a tool approval in the chat (`Sessions.requestBridgeApproval`, the same card as any agent's tool approval, whichever agent called: `reason` says which server, `alternate: 'always-allow'` sets the tool to `allow`). The call is forwarded only after Yes. An unattended run (a schedule, a flow step, an unattended employee run) has nobody to ask, so the request is denied and the run stops, as for any approval there. An attended employee run waits in Needs you like its other approvals.
- Every call is recorded in the bridge's activity (`service: 'mcp'`, the server's name, and what the person answered), never its arguments.

### 4.3 Errors

The service refusing the credential sets the server's `problem` for every repository. A server that doesn't answer fails that call only.

### 4.4 The person's own server for the same service

While Foreman's server is on in a repository, the person's own Claude Code and Codex servers that reach the same server (`sameHostedServer`: the same host in its address or arguments, or the same name) are switched off for that repository's turns, as the person's own Linear server is today, so an agent can't reach a second account. `RepoIntegrations.allowOwnHosted` lets them run too.

## 5. Settings

- **Connections** gains an **MCP servers** section after Langfuse. Empty: what it is for, **Add MCP server** and quick picks (`MCP_QUICK_PICKS`). Then a card per server: its status, address, the level, tool count and how many repositories use it; **Tools…**, **Use in repositories…**, and a menu (Sign in again, Check for new tools, Rename, Remove…).
- **Add MCP server** is one dialog in three steps: the address (probed as typed; a quick pick fills it), sign in (browser, or a key, or nothing to do), then what agents may do and which repositories get it. It says what the tool descriptions cost per turn.
- **A server's page** (Tools…): the level, every tool with reads/changes, its token cost and Allow / Ask / Off, new and changed tools flagged, the repositories that use it, and its recent activity.
- **Repository settings → Integrations** lists the servers below the services, each with a switch, the level and tool count, and the person's own same-service server note with **Let it run too**.

## 6. Not in this

- Local stdio servers: they stay in `.foreman/settings.toml`.
- Resources, prompts, sampling, and a server asking the person questions mid-call (elicitation): only tools are forwarded.
- A workspace's own switch per hosted server, and "on in new workspaces": a repository turns a server on or off.
- Cloud workspaces: the bridge needs the app's socket, which a sandbox doesn't have; they get no hosted servers.
- A CLI command for hosted servers.
- Agents give up on a slow MCP call after their own time-out. Foreman's question waits for the person; when an agent has already given up, the answer applies to nothing and the agent says the call failed. How long each agent waits is not yet measured.
