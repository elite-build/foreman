// Settings opens on the page used last (a category's, an agent's or a repository's), kept in localStorage like the
// panel widths so it outlasts a restart. The first time, or when that page is gone (a removed repository, an agent
// turned off), it opens on Quick (docs/decisions.md, "Settings opens on Quick").
import { isAgentEnabled, type AgentPrefs } from '../../shared/agentCatalog'
import { AGENT_ORDER } from '../../shared/agents'
import { PAGE_LABELS, REPO_TAB_LABELS } from '../../shared/settingsRegistry'
import type { SettingsPage } from './store'

const KEY = 'foreman:settingsPage'
const QUICK: SettingsPage = { section: 'quick' }
const AGENTS_PAGES = new Set<string>([...AGENT_ORDER, 'catalog', 'signin', 'keys'])

/** Remember the page Settings shows (without the row a link scrolled to). */
export function rememberSettingsPage(page: SettingsPage): void {
  try {
    const kept = { ...page }
    delete kept.scrollTo
    localStorage.setItem(KEY, JSON.stringify(kept))
  } catch {
    // Not remembered; Settings opens on Quick.
  }
}

/** What there is now: the repositories and which agents are on. */
export interface SettingsMemoryContext {
  repoIds: string[]
  agentPrefs?: AgentPrefs
}

/** The page to open Settings on: the one used last while it still exists, else Quick. */
export function lastSettingsPage(now: SettingsMemoryContext): SettingsPage {
  let saved: unknown
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? 'null')
  } catch {
    return QUICK
  }
  if (!saved || typeof saved !== 'object') return QUICK
  const page = saved as Record<string, unknown>
  const part = typeof page.part === 'string' ? { part: page.part } : {}
  if (page.section === 'repo') {
    const tab = typeof page.tab === 'string' && page.tab in REPO_TAB_LABELS ? { tab: page.tab as keyof typeof REPO_TAB_LABELS } : {}
    return typeof page.repoId === 'string' && now.repoIds.includes(page.repoId) ? { section: 'repo', repoId: page.repoId, ...tab } : QUICK
  }
  if (page.section === 'agents') {
    if (page.agent === undefined) return { section: 'agents', ...part }
    if (typeof page.agent !== 'string' || !(AGENTS_PAGES.has(page.agent) || isAgentEnabled(page.agent, now.agentPrefs))) return QUICK
    return { section: 'agents', agent: page.agent, ...part }
  }
  if (typeof page.section !== 'string' || !(page.section in PAGE_LABELS)) return QUICK
  return { section: page.section, ...part } as SettingsPage
}
