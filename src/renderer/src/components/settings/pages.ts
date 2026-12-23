// Settings you can browse: the menu lists the categories (settingsRegistry CATEGORIES), and each is one scrolling page
// that draws the settings pages it holds, top to bottom, under headings that stick. An agent's own page opens from the
// agent list on Agents & models, not from the menu. This file is that map: the pages each category draws, the headings
// on them (search lists them, links scroll to them), where a link lands (`pageNode`), the links written for the earlier
// menu of one short page per heading included, and the link that opens a page again (`linkTo`).
import { AGENT_CATALOG, catalogAgent, isAgentEnabled, type AgentPrefs, type FullAgentId } from '../../../../shared/agentCatalog'
import { AGENT_ORDER, AGENTS } from '../../../../shared/agents'
import { takesInstances } from '../../../../shared/agentInstances'
import type { PlainKey, TFunction } from '../../../../shared/i18n'
import type { AgentsSubpage, PersonalSection, SettingsPage } from '../../store'
import { CATEGORIES, PAGE_LABELS, SETTINGS, type SettingsCategory } from './registry'
// The agents whose tool approvals Foreman sets: the page that draws them says which.
import { TOOL_APPROVALS } from './AccountPage'

export type PageSection = PersonalSection | 'agents'

/** A headed part of a page: `key` is the `part` its Section or Part carries in the page's component. */
interface PartDef {
  key: string
  label: PlainKey
  // Only on Windows.
  windows?: boolean
}

/** Each page's headed parts, in page order. A page with none (Browser, Environment, Experimental, Spaces) is one block. */
export const PAGE_PARTS: Partial<Record<PersonalSection, PartDef[]>> = {
  general: [
    { key: 'language', label: 'settings.general.section.language' },
    { key: 'chat', label: 'settings.general.section.chat' },
    { key: 'assistant', label: 'assistant.title' },
    { key: 'notifications', label: 'settings.general.section.notifications' },
    { key: 'system', label: 'settings.general.section.system' },
    { key: 'updates', label: 'settings.general.section.updates' },
    { key: 'open-in', label: 'settings.openIn.section' }
  ],
  appearance: [
    { key: 'interface', label: 'settings.appearance.section.interface' },
    { key: 'home', label: 'settings.home.title' },
    { key: 'layout', label: 'settings.appearance.section.layout' },
    { key: 'code', label: 'settings.appearance.section.code' },
    { key: 'terminal', label: 'settings.appearance.section.terminalText' }
  ],
  accessibility: [
    { key: 'vision', label: 'settings.accessibility.section.vision' },
    { key: 'screen-reader', label: 'settings.accessibility.section.screenReader' },
    { key: 'announcements', label: 'settings.accessibility.section.announcements' },
    { key: 'voice', label: 'settings.accessibility.section.voice' },
    { key: 'stt', label: 'settings.accessibility.section.stt' }
  ],
  models: [
    { key: 'loadout', label: 'settings.row.loadout' },
    { key: 'defaults', label: 'settings.pages.newChats' },
    { key: 'switching', label: 'modelsPage.switching.section' }
  ],
  account: [{ key: 'privacy', label: 'settings.account.privacyMode' }],
  cloud: [
    { key: 'setup', label: 'settings.pages.cloudSetup' },
    { key: 'claude', label: 'cloud.claude.title' },
    { key: 'codex', label: 'cloud.codex.title' },
    { key: 'house', label: 'cloud.house.title' }
  ],
  integrations: [
    { key: 'connections', label: 'integrations.connections.title' },
    { key: 'rules', label: 'integrations.rules.title' },
    { key: 'people', label: 'integrations.people.title' }
  ],
  git: [
    { key: 'accounts', label: 'gitlab.accounts.title' },
    { key: 'github', label: 'settings.pages.github' },
    { key: 'branches', label: 'settings.git.section.branches' },
    { key: 'pull-requests', label: 'settings.git.section.pullRequests' },
    { key: 'archiving', label: 'settings.git.section.archiving' }
  ],
  data: [
    { key: 'storage', label: 'settings.advanced.section.storage' },
    { key: 'backups', label: 'settings.data.backups' },
    { key: 'git-backup', label: 'settings.gitBackup.title' },
    { key: 'langfuse', label: 'settings.langfuse.title' }
  ],
  usage: [
    { key: 'limits', label: 'limits.section.title' },
    { key: 'cost', label: 'settings.usage.section.cost' }
  ],
  advanced: [
    { key: 'terminal', label: 'settings.general.section.terminal' },
    { key: 'keep-running', label: 'settings.advanced.section.keepRunning' },
    { key: 'cli', label: 'settings.advanced.section.commandLine' }
  ],
  devices: [
    { key: 'computers', label: 'settings.pages.computers' },
    { key: 'remote', label: 'settings.remote.title' },
    { key: 'agents', label: 'settings.data.agentAccess.section' }
  ]
}

/** One settings page drawn on a category's page (or an agent's page). */
export interface Member {
  section: PageSection
  // An Agents page: 'catalog', 'signin', 'keys', or an agent's own page.
  agent?: string
  // Among others, its title is a heading on the category's page (a page whose sections have none of their own).
  titled?: boolean
}

/** What the settings view marks a member's block with (`data-member`), so a link can scroll to it. */
export const memberKey = (member: { section: PageSection; agent?: string }): string => (member.agent ? `${member.section}:${member.agent}` : member.section)

/** Each category's page: the settings pages it draws, top to bottom, its CATEGORIES pages in another order. */
export const CATEGORY_PAGES: Record<SettingsCategory, Member[]> = {
  quick: [{ section: 'quick' }],
  general: [{ section: 'general' }],
  appearance: [{ section: 'appearance' }],
  accessibility: [{ section: 'accessibility' }],
  agents: [
    { section: 'models', titled: true },
    { section: 'account' },
    { section: 'agents', agent: 'signin', titled: true },
    { section: 'agents', agent: 'keys', titled: true },
    { section: 'agents', agent: 'catalog', titled: true }
  ],
  cloud: [{ section: 'cloud' }],
  git: [{ section: 'git' }],
  connections: [{ section: 'integrations', titled: true }, { section: 'browser', titled: true }, { section: 'devices' }],
  data: [{ section: 'data' }, { section: 'usage' }],
  advanced: [{ section: 'advanced' }, { section: 'environment', titled: true }, { section: 'experimental', titled: true }],
  spaces: [{ section: 'spaces' }]
}

const SUBPAGES: Record<AgentsSubpage, PlainKey> = {
  catalog: 'agentCatalog.page.title',
  signin: 'agentCatalog.signin.title',
  keys: 'agentCatalog.keys.title'
}

const isSubpage = (agent: string | undefined): agent is AgentsSubpage => agent !== undefined && agent in SUBPAGES

/** A Full agent's headed parts, in its page's order. */
const AGENT_PARTS = ['signin', 'accounts', 'models', 'approvals', 'capabilities', 'mcp'] as const
export type AgentPart = (typeof AGENT_PARTS)[number]

const AGENT_PART_LABELS: Record<AgentPart, PlainKey> = {
  signin: 'agentCatalog.signin.title',
  accounts: 'agentAccounts.title',
  models: 'settings.pages.models',
  approvals: 'settings.agent.toolApprovals',
  capabilities: 'agentCaps.title',
  mcp: 'repoMcp.agent.label'
}

/**
 * The parts a Full agent's page has: accounts only where the agent takes them, models where it has no chooser of its
 * own, tool approvals where Foreman sets them.
 */
export function agentParts(agent: FullAgentId): AgentPart[] {
  return AGENT_PARTS.filter((part) =>
    part === 'accounts' ? takesInstances(agent) : part === 'models' ? !catalogAgent(agent)?.settings?.models : part === 'approvals' ? agent in TOOL_APPROVALS : true
  )
}

/** A place in Settings as links name it: a settings page (an Agents page or agent: `agent`), and maybe a part of it. */
export interface PageRef {
  section: PageSection
  agent?: string
  part?: string
}

export interface SettingsNode {
  // Unique in the tree.
  id: string
  // The menu's (and search's) words.
  label: string
  // The page heading and the window title, for a page.
  title: string
  category: SettingsCategory
  // The id of the page it is (a category's, or an agent's) or is a heading on.
  page: string
  // Where it is, as a link names it (`linkTo`).
  ref: PageRef
  // A page: the settings pages it draws, in order.
  members?: Member[]
  // The headings on a page; and under Agents & models, each agent's page.
  children?: SettingsNode[]
}

export interface TreeContext {
  t: TFunction
  platform: string
  agentPrefs?: AgentPrefs
  // A catalog agent whose page is open, listed even when it isn't turned on.
  openAgent?: string
}

/** The headings a member draws on the page `page`: its parts, under its own title when it has one. */
function memberNodes(page: string, category: SettingsCategory, member: Member, ctx: TreeContext): SettingsNode[] {
  const { t } = ctx
  const key = memberKey(member)
  const parts = member.agent ? [] : (PAGE_PARTS[member.section as PersonalSection] ?? []).filter((p) => !p.windows || ctx.platform === 'win32')
  const partNodes = parts.map((p): SettingsNode => {
    const label = t(p.label)
    return { id: `${page}/${key}/${p.key}`, label, title: label, category, page, ref: { section: member.section, part: p.key } }
  })
  if (!member.titled) return partNodes
  const label = isSubpage(member.agent) ? t(SUBPAGES[member.agent]) : t(PAGE_LABELS[member.section])
  return [{ id: `${page}/${key}`, label, title: label, category, page, ref: { section: member.section, agent: member.agent }, ...(partNodes.length && { children: partNodes }) }]
}

/** Each agent's own page (opened from the agent list): every Full agent, every other one that is turned on, and the one open. */
function agentPages(ctx: TreeContext): SettingsNode[] {
  const { t } = ctx
  const out: SettingsNode[] = []
  for (const agent of AGENT_ORDER as FullAgentId[]) {
    const name = AGENTS[agent].label
    const id = `agents/${agent}`
    out.push({
      id,
      label: name,
      title: name,
      category: 'agents',
      page: id,
      ref: { section: 'agents', agent },
      members: [{ section: 'agents', agent }],
      children: agentParts(agent).map((part) => {
        const label = t(AGENT_PART_LABELS[part])
        return { id: `${id}/${part}`, label, title: label, category: 'agents', page: id, ref: { section: 'agents', agent, part } }
      })
    })
  }
  for (const agent of AGENT_CATALOG) {
    if (agent.level === 'full' || !(isAgentEnabled(agent.id, ctx.agentPrefs) || agent.id === ctx.openAgent)) continue
    const id = `agents/${agent.id}`
    out.push({ id, label: agent.name, title: agent.name, category: 'agents', page: id, ref: { section: 'agents', agent: agent.id }, members: [{ section: 'agents', agent: agent.id }] })
  }
  return out
}

/** The menu: each category's page with the headings on it, in menu order. Agents & models also holds the agents' pages. */
export function settingsTree(ctx: TreeContext): SettingsNode[] {
  return CATEGORIES.map((category) => {
    const label = ctx.t(category.label)
    const members = CATEGORY_PAGES[category.id]
    const children = members.flatMap((member) => memberNodes(category.id, category.id, member, ctx))
    if (category.id === 'agents') children.push(...agentPages(ctx))
    return { id: category.id, label, title: label, category: category.id, page: category.id, ref: { section: category.pages[0] }, members, ...(children.length && { children }) }
  })
}

const flatten = (nodes: SettingsNode[]): SettingsNode[] => nodes.flatMap((n) => [n, ...flatten(n.children ?? [])])

/** Every node in the tree, top to bottom: pages, and the headings on them. */
export const allNodes = flatten

/** The page a node is, or is a heading on. */
export function pageOf(tree: SettingsNode[], node: SettingsNode): SettingsNode {
  return flatten(tree).find((n) => n.id === node.page) ?? node
}

/** The nodes from the top of the tree down to `id`, both ends included; empty when it isn't there. */
export function pathTo(tree: SettingsNode[], id: string): SettingsNode[] {
  for (const node of tree) {
    if (node.id === id) return [node]
    const below = node.children ? pathTo(node.children, id) : []
    if (below.length) return [node, ...below]
  }
  return []
}

// Rows that aren't searchable settings but are linked to by id (scrollTo), and the part each sits in.
const LINKED_ROWS: Record<string, PageRef> = {
  'editor-command': { section: 'general', part: 'open-in' },
  'open-in-list': { section: 'general', part: 'open-in' },
  'new-terminal-menu': { section: 'advanced', part: 'terminal' },
  'terminal-shell-custom': { section: 'advanced', part: 'terminal' },
  'stt-model': { section: 'accessibility', part: 'stt' },
  'stt-openai-key': { section: 'accessibility', part: 'stt' },
  'usage-limits-title': { section: 'usage', part: 'limits' },
  'replay-traffic': { section: 'experimental' }
}

// Pages and parts that moved, as links written before still name them: where they are now. Account's page went: GitHub
// to Git, privacy mode to Agents & models, tool approvals to each agent's page; General's Windows terminal part and
// Advanced's storage joined Advanced's terminal and Data's storage.
const MOVED: Record<string, PageRef> = {
  account: { section: 'git', part: 'github' },
  'account/github': { section: 'git', part: 'github' },
  'general/terminal': { section: 'advanced', part: 'terminal' },
  'advanced/storage': { section: 'data', part: 'storage' }
}

const moved = (ref: PageRef): PageRef => MOVED[[ref.section, ref.part].filter(Boolean).join('/')] ?? ref

/** The page and part a row lives in, from the registry (or the few linked rows outside it). */
export function rowPage(rowId: string): PageRef | undefined {
  const row = SETTINGS.find((r) => r.id === rowId)
  if (!row) return LINKED_ROWS[rowId]
  if (row.page.section === 'repo') return undefined
  return { section: row.page.section, agent: row.page.section === 'agents' ? row.page.agent : undefined, part: row.part }
}

/**
 * Where a link lands: the heading it names, or the page. A link names a settings page (`section`, an agent) and maybe a
 * part, or a row to scroll to: the part given, else the part that row sits in (wherever the link thought it was), else
 * the page. A category's first page is the top of the category's page; another page drawn there is its first heading.
 * A link to a page that is gone (an agent that isn't listed) lands on Quick.
 */
export function pageNode(tree: SettingsNode[], page: SettingsPage): SettingsNode | undefined {
  if (page.section === 'repo') return undefined
  const all = flatten(tree)
  const at = (ref: PageRef) => all.find((n) => n.ref.section === ref.section && n.ref.agent === ref.agent && n.ref.part === ref.part)
  // An Agents page link without one meant the agent list.
  const agent = page.section === 'agents' ? page.agent || 'catalog' : undefined
  const named = page.part ? at(moved({ section: page.section, agent, part: page.part })) : undefined
  if (named) return named
  const row = page.scrollTo ? rowPage(page.scrollTo) : undefined
  const holding = row && (at(row) ?? at({ section: row.section, agent: row.agent }))
  if (holding) return holding
  const ref = moved({ section: page.section, agent })
  return at(ref) ?? all.find((n) => n.ref.section === ref.section && n.ref.agent === ref.agent && (ref.part === undefined || n.ref.part === ref.part)) ?? tree[0]
}

/** The link that lands on a node, as openSettingsPage takes it. */
export function linkTo(node: SettingsNode): SettingsPage {
  const { section, agent, part } = node.ref
  return { section, ...(agent && { agent }), ...(part && { part }) } as SettingsPage
}
