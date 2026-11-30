// Hosted MCP servers' shared rules (src/shared/integrations.ts, "hosted MCP servers"): what each tool does for agents,
// the `foreman-<slug>` names, which addresses are taken, and which of the person's own servers reach the same one.
import { describe, expect, it } from 'vitest'
import { hostedBridgeService, mcpAgentTools, mcpSlug, mcpToolSetting, normalizeMcpUrl, sameHostedServer, type HostedMcpServer, type McpAccess } from '../src/shared/integrations'

const read = { name: 'search', readOnly: true }
const write = { name: 'create_page', readOnly: false }

function server(access: McpAccess, over: Partial<HostedMcpServer> = {}): Pick<HostedMcpServer, 'access' | 'overrides' | 'newTools'> {
  return { access, overrides: {}, ...over }
}

describe('mcpToolSetting', () => {
  it('gives each level what docs/hosted-mcp.md §2 says, for reads and changes', () => {
    const table = (['off', 'read', 'ask', 'write'] as McpAccess[]).map((a) => [a, mcpToolSetting(server(a), read), mcpToolSetting(server(a), write)])
    expect(table).toEqual([
      ['off', 'off', 'off'],
      ['read', 'allow', 'off'],
      ['ask', 'allow', 'ask'],
      ['write', 'allow', 'allow']
    ])
  })

  it('puts a tool’s own setting over the level, and keeps a new tool off until it has one', () => {
    expect(mcpToolSetting(server('off', { overrides: { create_page: 'allow' } }), write)).toBe('allow')
    expect(mcpToolSetting(server('write', { overrides: { search: 'off' } }), read)).toBe('off')
    expect(mcpToolSetting(server('read', { overrides: { create_page: 'ask' } }), write)).toBe('ask')
    expect(mcpToolSetting(server('write', { newTools: ['create_page'] }), write)).toBe('off')
    expect(mcpToolSetting(server('write', { newTools: ['search'] }), read)).toBe('off')
    expect(mcpToolSetting(server('read', { newTools: ['create_page'], overrides: { create_page: 'allow' } }), write)).toBe('allow')
  })

  it('reads only a tool’s own setting, never something every object has', () => {
    expect(mcpToolSetting(server('ask'), { name: 'constructor', readOnly: false })).toBe('ask')
    expect(mcpToolSetting(server('read'), { name: 'toString', readOnly: false })).toBe('off')
  })

  it('gives agents the tools that aren’t off, in the server’s order', () => {
    const tools = [read, write, { name: 'delete_page', readOnly: false }]
    expect(mcpAgentTools({ ...server('ask', { overrides: { delete_page: 'off' } }), tools }).map((t) => t.name)).toEqual(['search', 'create_page'])
    expect(mcpAgentTools({ ...server('read'), tools }).map((t) => t.name)).toEqual(['search'])
  })
})

describe('mcpSlug', () => {
  it('makes a short lower-case name, unique, never one of Foreman’s own', () => {
    expect(mcpSlug('Notion')).toBe('notion')
    expect(mcpSlug('Acme Docs (EU)')).toBe('acme-docs-eu')
    expect(mcpSlug('Café Résumé')).toBe('cafe-resume')
    expect(mcpSlug('!!!')).toBe('server')
    // Cut to 24 characters, never ending in a dash.
    expect(mcpSlug('A very long server name that goes on and on')).toBe('a-very-long-server-name')
    expect(mcpSlug('Notion', ['notion'])).toBe('notion-2')
    expect(mcpSlug('Notion', ['notion', 'notion-2'])).toBe('notion-3')
    for (const own of ['App', 'GitHub', 'Linear', 'Slack', 'Langfuse', 'MCP']) expect(mcpSlug(own)).toBe(`${own.toLowerCase()}-2`)
  })

  it('names the bridge service after the server’s id', () => {
    expect(hostedBridgeService('abc')).toBe('mcp-abc')
  })
})

describe('normalizeMcpUrl', () => {
  it('takes https anywhere and plain http only on this computer or its network', () => {
    expect(normalizeMcpUrl('mcp.notion.com/mcp')).toEqual({ url: 'https://mcp.notion.com/mcp' })
    expect(normalizeMcpUrl(' https://mcp.sentry.dev/mcp#top ')).toEqual({ url: 'https://mcp.sentry.dev/mcp' })
    expect(normalizeMcpUrl('http://localhost:3000/mcp')).toEqual({ url: 'http://localhost:3000/mcp' })
    expect(normalizeMcpUrl('http://192.168.1.20/mcp')).toEqual({ url: 'http://192.168.1.20/mcp' })
    expect(normalizeMcpUrl('http://mcp.example.com/mcp')).toEqual({ error: 'insecure' })
    expect(normalizeMcpUrl('')).toEqual({ error: 'empty' })
    expect(normalizeMcpUrl('ws://mcp.example.com')).toEqual({ error: 'invalid' })
    expect(normalizeMcpUrl('https://user:secret@mcp.example.com')).toEqual({ error: 'credentials' })
    expect(normalizeMcpUrl('https://exa mple.com')).toEqual({ error: 'invalid' })
  })
})

describe('sameHostedServer', () => {
  const notion = { url: 'https://mcp.notion.com/mcp', slug: 'notion', name: 'Notion' }

  it('matches the same host in an address or a command’s arguments, or the same name', () => {
    expect(sameHostedServer(notion, 'work', { url: 'https://mcp.notion.com/mcp' })).toBe(true)
    expect(sameHostedServer(notion, 'proxy', { command: 'npx', args: ['mcp-remote', 'https://MCP.NOTION.COM/sse'] })).toBe(true)
    expect(sameHostedServer(notion, 'Notion', { command: 'node', args: ['notion.js'] })).toBe(true)
    expect(sameHostedServer(notion, 'notion', {})).toBe(true)
  })

  it('leaves other servers alone', () => {
    expect(sameHostedServer(notion, 'docs', { url: 'https://docs.example.com/mcp' })).toBe(false)
    expect(sameHostedServer(notion, 'notion-tools', { command: 'node', args: ['server.js', 42] })).toBe(false)
    expect(sameHostedServer({ ...notion, url: 'not a url' }, 'docs', { url: 'https://mcp.notion.com' })).toBe(false)
  })
})
