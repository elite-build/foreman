// Notion's hosted MCP (mcp.notion.com) takes only OAuth: no API key or integration secret works there. Signing in
// registers Foreman as a public client (dynamic client registration), opens the browser at Notion's consent page with
// PKCE, and takes the code back on a one-off loopback address. The tokens go to the vault as one credential; main
// refreshes the access token (about eight hours) with the refresh token, which Notion rotates on every use and revokes
// the whole grant for when an old one is replayed, so refreshes for a connection are never run twice at once
// (main/integrations.ts). Tokens go only to mcp.notion.com, never redirected, and never reach an agent.
import { randomBytes } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { NOTION_MCP_URL, type ConnectionIdentity } from '../shared/integrations'

type Fetch = typeof fetch

/** What the vault keeps for a Notion connection (as JSON under `integration:<id>`). */
export interface NotionCredential {
  v: 1
  clientId: string
  clientSecret?: string
  accessToken: string
  refreshToken?: string
  // When the access token stops working (ms since the epoch); absent: Notion didn't say.
  expiresAt?: number
  // The authorization server that issued them (refreshes and revocation go there).
  authServer: string
}

export class NotionError extends Error {
  constructor(
    message: string,
    // Notion refused the grant: the connection needs signing in again (offline doesn't count).
    readonly auth = false
  ) {
    super(message)
  }
}

const SIGNED_OUT = 'Notion signed this connection out (the access was removed, or it went unused for too long). Sign in to Notion again in Settings → Connections → Integrations.'

/** A stored credential, or undefined when there's none or it isn't one (a damaged vault entry). */
export function parseNotionCredential(raw: string | undefined): NotionCredential | undefined {
  if (!raw) return undefined
  try {
    const c = JSON.parse(raw) as Partial<NotionCredential>
    if (c?.v !== 1 || typeof c.clientId !== 'string' || typeof c.accessToken !== 'string' || typeof c.authServer !== 'string') return undefined
    return c as NotionCredential
  } catch {
    return undefined
  }
}

/** Whether the access token is past (or within a minute of) its end, so a call would be refused. */
export function notionNeedsRefresh(c: NotionCredential, now = Date.now()): boolean {
  return c.expiresAt !== undefined && c.expiresAt - 60_000 <= now
}

function credentialFrom(tokens: { access_token: string; refresh_token?: string; expires_in?: number }, client: { client_id: string; client_secret?: string }, authServer: string, now: number, previous?: NotionCredential): NotionCredential {
  return {
    v: 1,
    clientId: client.client_id,
    ...(client.client_secret ? { clientSecret: client.client_secret } : {}),
    accessToken: tokens.access_token,
    // A refresh that doesn't send a new refresh token keeps the old one.
    ...(tokens.refresh_token || previous?.refreshToken ? { refreshToken: tokens.refresh_token ?? previous?.refreshToken } : {}),
    ...(typeof tokens.expires_in === 'number' ? { expiresAt: now + tokens.expires_in * 1000 } : {}),
    authServer
  }
}

/** Whether an OAuth error from the token endpoint says the grant or client is gone (not a network problem). */
function refusedGrant(err: unknown): boolean {
  const code = (err as { errorCode?: unknown }).errorCode
  return code === 'invalid_grant' || code === 'invalid_client' || code === 'unauthorized_client'
}

/** Where a token may be sent: https, or plain http to this computer only. */
function secureEndpoint(url: string): boolean {
  const u = new URL(url)
  return u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))
}

/** Don't follow a redirect with a token in the body (the SDK's own requests follow redirects). */
function noRedirects(doFetch: Fetch): Fetch {
  return (input, init) => doFetch(input, { ...init, redirect: 'error' })
}

export interface NotionSignIn {
  done: Promise<NotionCredential>
  cancel(): void
}

export interface SignInOptions {
  open: (url: string) => Promise<void>
  fetch?: Fetch
  // How long to wait for the person to finish in the browser.
  timeoutMs?: number
  now?: () => number
  // The page the browser shows afterwards (main's words, translated).
  page: { signedIn: string; failed: string }
  mcpUrl?: string
}

function page(title: string): string {
  const text = title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<!doctype html><meta charset="utf-8"><title>Foreman</title><body style="font-family:system-ui,sans-serif;margin:3rem;line-height:1.5"><p>${text}</p></body>`
}

/**
 * Signs in to Notion in the browser. `done` settles with the new credential, or rejects when the person declines, it
 * times out (five minutes by default) or `cancel` is called; the loopback listener is closed either way.
 */
export function startNotionSignIn(options: SignInOptions): NotionSignIn {
  const doFetch = noRedirects(options.fetch ?? fetch)
  const mcpUrl = options.mcpUrl ?? NOTION_MCP_URL
  const now = options.now ?? Date.now
  const state = randomBytes(24).toString('base64url')
  const server = http.createServer()
  let settle: { resolve: (v: { code: string }) => void; reject: (e: Error) => void } | undefined
  const callback = new Promise<{ code: string }>((resolve, reject) => (settle = { resolve, reject }))
  // Nothing may wait on it yet (a failure before the browser opens): don't let it go unhandled.
  callback.catch(() => undefined)
  let finished = false
  server.on('request', (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method !== 'GET' || url.pathname !== '/callback') {
      res.writeHead(404).end()
      return
    }
    // Another page's request, or a stale tab: only this sign-in's state counts.
    if (url.searchParams.get('state') !== state) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(page(options.page.failed))
      return
    }
    const code = url.searchParams.get('code')
    const error = url.searchParams.get('error')
    res.writeHead(code ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(page(code ? options.page.signedIn : options.page.failed))
    if (code) settle?.resolve({ code })
    else settle?.reject(new NotionError(error === 'access_denied' ? 'Notion sign-in was declined.' : `Notion sign-in failed${error ? ` (${error})` : ''}.`))
  })
  let timer: NodeJS.Timeout | undefined
  const stop = () => {
    finished = true
    clearTimeout(timer)
    server.close()
    server.closeAllConnections?.()
  }
  const run = async (): Promise<NotionCredential> => {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    timer = setTimeout(() => settle?.reject(new NotionError('Notion sign-in timed out. Try again, and finish signing in in the browser.')), options.timeoutMs ?? 5 * 60_000)
    const redirectUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`
    const sdk = await import('@modelcontextprotocol/sdk/client/auth.js')
    let info: Awaited<ReturnType<typeof sdk.discoverOAuthServerInfo>>
    try {
      info = await sdk.discoverOAuthServerInfo(mcpUrl, { fetchFn: doFetch })
    } catch (err) {
      throw new NotionError(`Couldn’t reach Notion: ${err instanceof Error ? err.message : String(err)}`)
    }
    const metadata = info.authorizationServerMetadata
    if (!metadata) throw new NotionError('Notion didn’t say how to sign in. Try again later.')
    const resource = info.resourceMetadata?.resource ?? mcpUrl
    const client = await sdk.registerClient(info.authorizationServerUrl, {
      metadata,
      clientMetadata: { client_name: 'Foreman', redirect_uris: [redirectUrl], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
      fetchFn: doFetch
    })
    const { authorizationUrl, codeVerifier } = await sdk.startAuthorization(info.authorizationServerUrl, { metadata, clientInformation: client, redirectUrl, state, resource })
    if (finished) throw new NotionError('Notion sign-in was cancelled.')
    await options.open(authorizationUrl.href)
    const { code } = await callback
    const tokens = await sdk.exchangeAuthorization(info.authorizationServerUrl, { metadata, clientInformation: client, authorizationCode: code, codeVerifier, redirectUri: redirectUrl, resource, fetchFn: doFetch })
    return credentialFrom(tokens, client, info.authorizationServerUrl, now())
  }
  const done = run().finally(stop)
  return {
    done,
    cancel: () => {
      settle?.reject(new NotionError('Notion sign-in was cancelled.'))
      stop()
    }
  }
}

/** A fresh access token for a credential; throws NotionError (auth) when Notion has ended the grant. */
export async function refreshNotion(c: NotionCredential, options: { fetch?: Fetch; now?: () => number; mcpUrl?: string } = {}): Promise<NotionCredential> {
  if (!c.refreshToken) throw new NotionError(SIGNED_OUT, true)
  const doFetch = noRedirects(options.fetch ?? fetch)
  const sdk = await import('@modelcontextprotocol/sdk/client/auth.js')
  try {
    const metadata = await sdk.discoverAuthorizationServerMetadata(c.authServer, { fetchFn: doFetch })
    const tokens = await sdk.refreshAuthorization(c.authServer, {
      metadata,
      clientInformation: { client_id: c.clientId, ...(c.clientSecret ? { client_secret: c.clientSecret } : {}) },
      refreshToken: c.refreshToken,
      resource: options.mcpUrl ?? NOTION_MCP_URL,
      fetchFn: doFetch
    })
    return credentialFrom(tokens, { client_id: c.clientId, client_secret: c.clientSecret }, c.authServer, (options.now ?? Date.now)(), c)
  } catch (err) {
    if (refusedGrant(err)) throw new NotionError(SIGNED_OUT, true)
    throw new NotionError(`Couldn’t refresh Notion’s sign-in: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/** Ends a grant at Notion (a removed connection). Best effort: a failure leaves it to expire. */
export async function revokeNotion(c: NotionCredential, doFetch: Fetch = fetch): Promise<void> {
  const token = c.refreshToken ?? c.accessToken
  try {
    const sdk = await import('@modelcontextprotocol/sdk/client/auth.js')
    const metadata = await sdk.discoverAuthorizationServerMetadata(c.authServer, { fetchFn: noRedirects(doFetch) })
    const endpoint = (metadata as { revocation_endpoint?: string } | undefined)?.revocation_endpoint
    if (!endpoint || !secureEndpoint(endpoint)) return
    const body = new URLSearchParams({ token, token_type_hint: c.refreshToken ? 'refresh_token' : 'access_token', client_id: c.clientId })
    if (c.clientSecret) body.set('client_secret', c.clientSecret)
    await doFetch(endpoint, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(15_000) })
  } catch {
    // Offline, or Notion didn't answer: the grant ends on its own.
  }
}

/**
 * Who a credential is, from `notion-get-self`'s answer: the person and their workspace, with ids. Notion answers with
 * text (usually JSON); anything not found is left out rather than guessed.
 */
export function notionIdentityFrom(text: string, now = new Date()): ConnectionIdentity {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    json = undefined
  }
  const objects: Record<string, unknown>[] = []
  const walk = (v: unknown, depth: number) => {
    if (!v || typeof v !== 'object' || depth > 4) return
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1))
    objects.push(v as Record<string, unknown>)
    for (const x of Object.values(v)) walk(x, depth + 1)
  }
  walk(json, 0)
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
  const pick = (keys: string[], where: (o: Record<string, unknown>) => boolean = () => true) => {
    for (const o of objects) if (where(o)) for (const k of keys) if (str(o[k])) return str(o[k])
    return undefined
  }
  const isPerson = (o: Record<string, unknown>) => o.type === 'person' || o.object === 'user' || 'email' in o || 'person' in o
  const workspaceName = pick(['workspace_name', 'workspaceName']) ?? pick(['name'], (o) => o.object === 'workspace' || o.type === 'workspace')
  const workspaceId = pick(['workspace_id', 'workspaceId']) ?? pick(['id'], (o) => o.object === 'workspace' || o.type === 'workspace')
  const user = pick(['name'], isPerson) ?? pick(['email'])
  const userId = pick(['id'], isPerson)
  const email = pick(['email'])
  return {
    user: user ?? workspaceName ?? 'Notion',
    ...(userId ? { userId } : {}),
    ...(email ? { email } : {}),
    ...(workspaceName ? { org: workspaceName } : {}),
    ...(workspaceId ? { orgId: workspaceId } : {}),
    url: 'https://www.notion.so',
    checkedAt: now.toISOString()
  }
}
