// A stand-in for hosted MCP servers (docs/hosted-mcp.md), as main/hostedMcp.ts's McpClient sees them: no network. A
// server takes nothing, a key, or an OAuth sign-in (whose authorization page "opens" by calling the test back).
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { McpAuthError, type McpAuth, type McpClient } from '../src/main/hostedMcp'
import type { UpstreamTool } from '../src/main/integrationBridge'

export interface FakeServer {
  name?: string
  title?: string
  tools: UpstreamTool[]
  // 'token': the key it takes. 'oauth': the access token it takes (and gives on sign-in).
  key?: string
  accessToken?: string
  oauth?: boolean
  // It doesn't answer at all.
  down?: boolean
  // What the OAuth server's metadata says (revocation, for remove).
  revocation?: string
  calls: { tool: string; args: Record<string, unknown> | undefined }[]
}

export function fakeServer(over: Partial<FakeServer> = {}): FakeServer {
  return { tools: [], calls: [], ...over }
}

export function tool(name: string, over: Partial<UpstreamTool> & { readOnly?: boolean } = {}): UpstreamTool {
  const { readOnly, ...rest } = over
  return { name, description: `${name} does a thing`, inputSchema: { type: 'object', properties: { id: { type: 'string' } } }, ...(readOnly ? { annotations: { readOnlyHint: true } } : {}), ...rest }
}

export function fakeClient(servers: Record<string, FakeServer>): McpClient & { connects: { url: string; auth: McpAuth['kind'] }[] } {
  const connects: { url: string; auth: McpAuth['kind'] }[] = []
  const admitted = async (s: FakeServer, auth: McpAuth): Promise<boolean> => {
    if (s.key !== undefined) return auth.kind === 'token' && auth.token === s.key
    if (s.oauth) {
      if (auth.kind !== 'oauth') return false
      const tokens = await auth.provider.tokens()
      // The token the fake's sign-in issues (`authorize` below), unless the test set another.
      if (tokens?.access_token === (s.accessToken ?? 'at-1')) return true
      // As the SDK does: nothing it can refresh, so it would send the person to sign in.
      await auth.provider.redirectToAuthorization(new URL('https://auth.example/authorize'))
      return false
    }
    return true
  }
  return {
    connects,
    async connect(url, auth) {
      connects.push({ url, auth: auth.kind })
      const s = servers[url]
      if (!s || s.down) throw new Error('connect ECONNREFUSED')
      if (!(await admitted(s, auth))) throw new McpAuthError('Unauthorized')
      return {
        serverInfo: s.name ? { name: s.name, ...(s.title ? { title: s.title } : {}) } : undefined,
        listTools: async () => {
          if (!(await admitted(s, auth))) throw new McpAuthError('Unauthorized')
          return s.tools.map((t) => ({ ...t }))
        },
        callTool: async (name, args) => {
          if (s.down) throw new Error('socket hang up')
          if (!(await admitted(s, auth))) throw new McpAuthError('Streamable HTTP error: 401')
          s.calls.push({ tool: name, args })
          return { content: [{ type: 'text', text: `${name} ${JSON.stringify(args ?? {})}` }] }
        },
        close: async () => undefined
      }
    },
    async oauthMetadata(url) {
      return Boolean(servers[url]?.oauth)
    },
    async authorize(provider: OAuthClientProvider, url: string, code?: string) {
      const s = servers[url]
      if (!s?.oauth) throw new Error('No OAuth metadata')
      if (code === undefined) {
        // A fresh registration for this sign-in's loopback address, then the authorization page.
        await provider.saveClientInformation?.({ client_id: 'client-1', redirect_uris: [String(provider.redirectUrl)] })
        await provider.saveCodeVerifier('verifier-1')
        const page = new URL('https://auth.example/authorize')
        page.searchParams.set('state', (await provider.state?.()) ?? '')
        page.searchParams.set('redirect_uri', String(provider.redirectUrl))
        await provider.redirectToAuthorization(page)
        return 'REDIRECT'
      }
      if (code !== 'good-code' || (await provider.codeVerifier()) !== 'verifier-1') throw new Error('invalid_grant')
      await provider.saveTokens({ access_token: s.accessToken ?? 'at-1', token_type: 'bearer', refresh_token: 'rt-1' })
      await provider.saveDiscoveryState?.({
        authorizationServerUrl: 'https://auth.example',
        authorizationServerMetadata: { issuer: 'https://auth.example', authorization_endpoint: 'https://auth.example/authorize', token_endpoint: 'https://auth.example/token', response_types_supported: ['code'], ...(s.revocation ? { revocation_endpoint: s.revocation } : {}) }
      })
      return 'AUTHORIZED'
    }
  }
}
