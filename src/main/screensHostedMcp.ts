// The screenshot fixture's hosted MCP servers (docs/hosted-mcp.md): Notion, on in atlas, asking before changes, with one
// tool set apart, one new and one described differently; and Sentry, read only and used nowhere. The fixture can't hold a
// sign-in (its vault isn't the app's), so both are servers without one; the screens show them as they'd look signed in.
import { createHash } from 'node:crypto'
import { emptyIntegrations, toolTokens, type HostedMcpServer, type HostedMcpTool } from '../shared/integrations'
import type { Store } from './store'

export const NOTION_ID = 'mcp-notion0001'
export const SENTRY_ID = 'mcp-sentry0001'

function tool(name: string, description: string, readOnly: boolean): HostedMcpTool {
  const inputSchema = { type: 'object', properties: { query: { type: 'string', description: 'What to look for, or the page to act on.' } } }
  return { name, description, readOnly, tokens: toolTokens([{ name, description, inputSchema }]), digest: createHash('sha256').update(description).digest('hex') }
}

const NOTION_TOOLS: HostedMcpTool[] = [
  tool('notion-search', 'Search pages, databases and connected tools in the workspace, by words in their titles and content.', true),
  tool('notion-fetch', 'Read one page or database by its address or id, with its properties and content.', true),
  tool('notion-get-comments', 'The comments on a page, with who wrote each.', true),
  tool('notion-get-users', 'People in the workspace, with their names and emails.', true),
  tool('notion-get-teams', 'Teamspaces in the workspace.', true),
  tool('notion-query-database', 'Filter and sort a database’s rows by their properties.', true),
  tool('notion-create-pages', 'Create pages, in a page or a database, with their properties and content.', false),
  tool('notion-update-page', 'Change a page’s content, properties or icon.', false),
  tool('notion-create-comment', 'Comment on a page.', false),
  tool('notion-move-pages', 'Move pages to another parent page or database.', false),
  tool('notion-duplicate-page', 'Copy a page with its content.', false),
  tool('notion-create-database', 'Create a database with its properties.', false),
  tool('notion-update-database', 'Change a database’s properties.', false)
]

const SENTRY_TOOLS: HostedMcpTool[] = [
  tool('search_issues', 'Find issues by text, project or status.', true),
  tool('get_issue_details', 'One issue with its latest event and stack trace.', true),
  tool('search_events', 'Find events and count them over time.', true),
  tool('find_projects', 'Projects in the organization.', true),
  tool('update_issue', 'Resolve, ignore or assign an issue.', false)
]

export function seedHostedMcp(store: Store, at: (minutesAgo: number) => string): void {
  const integrations = (store.state.integrations ??= emptyIntegrations())
  const notion: HostedMcpServer = {
    id: NOTION_ID,
    name: 'Notion',
    slug: 'notion',
    url: 'https://mcp.notion.com/mcp',
    auth: 'none',
    rev: 1,
    access: 'ask',
    overrides: { 'notion-create-comment': 'allow', 'notion-move-pages': 'off', 'notion-duplicate-page': 'off' },
    tools: NOTION_TOOLS,
    toolsCheckedAt: at(30),
    newTools: ['notion-query-database'],
    changedTools: ['notion-update-page'],
    serverName: 'Notion MCP',
    signedInAt: at(180),
    createdAt: at(4000)
  }
  const sentry: HostedMcpServer = {
    id: SENTRY_ID,
    name: 'Sentry',
    slug: 'sentry',
    url: 'https://mcp.sentry.dev/mcp',
    auth: 'none',
    rev: 1,
    access: 'read',
    overrides: {},
    tools: SENTRY_TOOLS,
    toolsCheckedAt: at(60),
    serverName: 'Sentry',
    createdAt: at(2000)
  }
  integrations.mcpServers = [notion, sentry]
  const atlas = store.state.repos.find((r) => r.id === 'repo-atlas')
  if (atlas) atlas.integrations = { ...atlas.integrations, mcp: [NOTION_ID] }
}
