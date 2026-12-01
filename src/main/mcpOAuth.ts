// A hosted MCP server's OAuth sign-in (docs/hosted-mcp.md §3). The MCP SDK's client `auth()` does the protocol (discovery,
// dynamic client registration, PKCE, the code exchange, refresh); this file gives it somewhere to keep what it learns and
// the browser half: a listener on 127.0.0.1 for the redirect, the person's browser opened on the server's sign-in page.
// The credential lives in the vault under `mcp:<id>` (main/hostedMcp.ts). A sign-in keeps its own until it succeeds, so
// one that is cancelled, refused or never finished leaves the last sign-in as it was.
import { randomBytes } from 'node:crypto'
import http from 'node:http'
import type net from 'node:net'
import type { OAuthClientProvider, OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'

/** What the vault holds for one hosted server: a key, or an OAuth sign-in and the client Foreman registered for it. */
export interface McpCredential {
  token?: string
  tokens?: OAuthTokens
  client?: OAuthClientInformationMixed
  // The loopback address the client was registered with (its port is gone after the sign-in; refresh still names it).
  redirectUrl?: string
  discovery?: OAuthDiscoveryState
}

/** The SDK's `auth()`: without a code it registers and sends the person to sign in; with one it exchanges it. */
export type Authorize = (provider: OAuthClientProvider, serverUrl: string, code?: string) => Promise<'AUTHORIZED' | 'REDIRECT'>

export const SIGN_IN_TIMEOUT_MS = 10 * 60_000

export class SignInError extends Error {
  constructor(
    readonly code: 'cancelled' | 'timed-out' | 'failed',
    detail?: string
  ) {
    super(detail ?? code)
  }
}

function clientMetadata(redirectUrl: string): OAuthClientMetadata {
  return {
    client_name: 'Foreman',
    redirect_uris: [redirectUrl],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    // A desktop app keeps no secret: PKCE stands in for one.
    token_endpoint_auth_method: 'none'
  }
}

/**
 * The provider a call connects with: the saved sign-in, refreshed by the SDK and saved back. It never opens a browser and
 * never registers a client: where the SDK would send the person to sign in, the sign-in has ended (`signedOut`).
 */
export function storedProvider(vault: { read(): McpCredential; write(credential: McpCredential): void; signedOut(): void }): OAuthClientProvider {
  const redirectUrl = vault.read().redirectUrl ?? 'http://127.0.0.1/callback'
  return {
    redirectUrl,
    clientMetadata: clientMetadata(redirectUrl),
    clientInformation: () => vault.read().client,
    saveClientInformation: (client) => {
      // The SDK binds a client it already has to its server here; a call has no business registering another.
      if (!vault.read().client) {
        vault.signedOut()
        throw new Error('The sign-in ended. Sign in again.')
      }
      vault.write({ ...vault.read(), client })
    },
    tokens: () => vault.read().tokens,
    saveTokens: (tokens) => vault.write({ ...vault.read(), tokens }),
    redirectToAuthorization: () => vault.signedOut(),
    saveCodeVerifier: () => undefined,
    codeVerifier: () => {
      throw new Error('Not signing in')
    },
    discoveryState: () => vault.read().discovery,
    saveDiscoveryState: (discovery) => vault.write({ ...vault.read(), discovery }),
    invalidateCredentials: (scope) => {
      if (scope === 'verifier') return
      if (scope === 'discovery') {
        const { discovery: _, ...rest } = vault.read()
        vault.write(rest)
        return
      }
      // The server refused the tokens or the client: the sign-in is over. The client stays, so nothing registers again
      // until the person signs in.
      vault.signedOut()
    }
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function page(res: http.ServerResponse, status: number, title: string, text: string): void {
  if (res.writableEnded) return
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
    '<style>body{font:16px/1.5 system-ui,sans-serif;margin:15vh auto;max-width:32em;padding:0 1em}</style></head>' +
    `<body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></body></html>`
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(body)
}

/**
 * Browser sign-in: listen on 127.0.0.1 (a free port) for `/callback`, register a fresh client for that address, open the
 * authorization page with `openExternal`, check `state`, exchange the code. Gives up after `timeoutMs` (10 minutes) or
 * when `signal` aborts; the listener is closed whatever happens. Resolves with the credential to save.
 */
export async function browserSignIn(input: {
  serverUrl: string
  serverName: string
  authorize: Authorize
  openExternal: (url: string) => Promise<void>
  signal: AbortSignal
  timeoutMs?: number
}): Promise<McpCredential> {
  const state = randomBytes(24).toString('base64url')
  const fresh: McpCredential = {}
  let verifier = ''
  let arrived!: (value: { code: string; res: http.ServerResponse }) => void
  let refused!: (err: Error) => void
  const callback = new Promise<{ code: string; res: http.ServerResponse }>((resolve, reject) => {
    arrived = resolve
    refused = reject
  })
  callback.catch(() => undefined)

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method !== 'GET' || url.pathname !== '/callback') return void res.writeHead(404).end()
    // Another page (or another sign-in) can't finish or end this one.
    if (url.searchParams.get('state') !== state) return page(res, 400, 'Not this sign-in', 'Foreman isn’t waiting for this sign-in. Return to Foreman and sign in again.')
    const error = url.searchParams.get('error')
    if (error) {
      page(res, 400, 'Sign-in didn’t finish', 'You can return to Foreman.')
      return refused(new SignInError('failed', url.searchParams.get('error_description') || error))
    }
    const code = url.searchParams.get('code')
    if (!code) return page(res, 400, 'Sign-in didn’t finish', 'The server sent no code. Return to Foreman and sign in again.')
    arrived({ code, res })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const port = (server.address() as net.AddressInfo).port
  const redirectUrl = `http://127.0.0.1:${port}/callback`
  fresh.redirectUrl = redirectUrl

  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadata: clientMetadata(redirectUrl),
    state: () => state,
    // Nothing from an earlier sign-in: a client registered for this address, and tokens only from this sign-in.
    clientInformation: () => fresh.client,
    saveClientInformation: (client) => {
      fresh.client = client
    },
    tokens: () => fresh.tokens,
    saveTokens: (tokens) => {
      fresh.tokens = tokens
    },
    redirectToAuthorization: async (url) => {
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new SignInError('failed', 'The server’s sign-in page isn’t a web address.')
      await input.openExternal(url.toString())
    },
    saveCodeVerifier: (v) => {
      verifier = v
    },
    codeVerifier: () => verifier,
    discoveryState: () => fresh.discovery,
    saveDiscoveryState: (discovery) => {
      fresh.discovery = discovery
    }
  }

  let timer: NodeJS.Timeout | undefined
  let onAbort: (() => void) | undefined
  const stopped = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SignInError('timed-out')), input.timeoutMs ?? SIGN_IN_TIMEOUT_MS)
    onAbort = () => reject(new SignInError('cancelled'))
    if (input.signal.aborted) onAbort()
    else input.signal.addEventListener('abort', onAbort, { once: true })
  })
  stopped.catch(() => undefined)
  let waiting: http.ServerResponse | undefined
  try {
    const first = await Promise.race([input.authorize(provider, input.serverUrl), stopped])
    if (first !== 'AUTHORIZED') {
      const { code, res } = await Promise.race([callback, stopped])
      waiting = res
      const done = await Promise.race([input.authorize(provider, input.serverUrl, code), stopped])
      if (done !== 'AUTHORIZED') throw new SignInError('failed', 'The server didn’t accept the sign-in.')
    }
    if (!fresh.tokens?.access_token) throw new SignInError('failed', 'The server gave no access token.')
    if (waiting) page(waiting, 200, `Signed in to ${input.serverName}`, 'You can close this tab and return to Foreman.')
    return fresh
  } catch (err) {
    if (waiting) page(waiting, 400, 'Sign-in didn’t finish', 'You can return to Foreman and try again.')
    throw err instanceof SignInError ? err : new SignInError('failed', err instanceof Error ? err.message : String(err))
  } finally {
    clearTimeout(timer)
    if (onAbort) input.signal.removeEventListener('abort', onAbort)
    server.closeAllConnections()
    server.close()
  }
}
