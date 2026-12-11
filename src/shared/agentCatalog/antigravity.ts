// Antigravity: its catalog entry and its capability record (docs/agents.md, 2.1, 2.2). Foreman drives it through
// `agy acp` (main/agents/antigravity), the ACP server built into Antigravity's CLI since 1.5.0.
// Each record reproduces what the adapter does TODAY: an ability is claimed only where the adapter implements it.
import type { AgentCapabilities } from '../agentCapabilities'
import { capsOf, type CatalogAgent } from './catalog'
import { acpRecord } from './helpers'

export const ANTIGRAVITY_RECORD: AgentCapabilities = acpRecord({ restoreFiles: true, cost: false, keptRunning: true })

export const ANTIGRAVITY_AGENT: CatalogAgent = {
  id: 'antigravity',
  name: 'Antigravity',
  monogram: 'Ag',
  level: 'full',
  binaries: ['agy'],
  versionArgs: ['--version'],
  auth: {
    login: { args: ['login'], hint: 'agentCatalog.hint.browser' },
    apiKey: { envVar: 'GEMINI_API_KEY', alsoStrip: ['GOOGLE_API_KEY'], keyUrl: 'https://aistudio.google.com/apikey' },
    confirmed: true
  },
  // `agy update` is documented in `agy --help`. Fixtures are currently simulated; tested stays empty until recorded.
  versions: { tested: [], update: { args: ['update'] } },
  capabilities: capsOf(ANTIGRAVITY_RECORD),
  docsUrl: 'https://github.com/google-antigravity/antigravity-cli',
  defaultEnabled: true,
  readiness: 'installed',
  scratch: ['.agents/']
}
