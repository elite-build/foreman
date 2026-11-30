// Hosted MCP servers (docs/hosted-mcp.md): the words, statuses and problem note that the Connections section, the Add
// dialog, a server's page and a repository's Integrations tab share.
import { KeyRound, LogIn, RefreshCw } from 'lucide-react'
import type { BridgeActivity, HostedMcpServerView, McpAccess } from '../../../../../shared/integrations'
import { useT } from '../../../i18n'
import { api, attempt, showToast, useStore } from '../../../store'
import { Button, Callout, type StatusTone } from '../../../ui'

type T = ReturnType<typeof useT>

const NONE: HostedMcpServerView[] = []

/** The servers the snapshot carries (none from a main process that predates them). */
export function useMcpServers(): HostedMcpServerView[] {
  return useStore((s) => s.snapshot!.integrations.mcpServers) ?? NONE
}

/** "Read, and ask before changes": a level in the words Settings uses. */
export function mcpAccessLabel(access: McpAccess, t: T): string {
  return t(`integrations.mcp.access.${access}`)
}

/** The address without its scheme and path, as the card shows it ("mcp.notion.com"). */
export function mcpHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** Signed in, sign-in ended, or not signed in, in a word and a tone. */
export function mcpStatus(server: HostedMcpServerView, t: T): { tone: StatusTone; label: string } {
  if (server.problem) return { tone: 'error', label: server.auth === 'oauth' ? t('integrations.mcp.status.ended') : t('integrations.mcp.status.problem') }
  if (!server.signedIn) return { tone: 'off', label: t('integrations.mcp.status.signedOut') }
  return { tone: 'ok', label: server.auth === 'none' ? t('integrations.mcp.status.connected') : t('integrations.mcp.status.signedIn') }
}

/**
 * Why an address or a key can't be used, from normalizeMcpUrl or main's answer: a code, or `code: detail` (the detail is
 * the system's own words, shown after the sentence). Words that aren't a known code are shown as they came.
 */
export function mcpAddressError(error: string, t: T): string {
  const cut = error.indexOf(': ')
  const code = cut > 0 ? error.slice(0, cut) : error
  const detail = cut > 0 ? error.slice(cut + 2) : ''
  const withDetail = (text: string) => (detail ? `${text} ${detail}` : text)
  switch (code) {
    case 'invalid':
      return t('integrations.mcp.error.invalid')
    case 'credentials':
      return t('integrations.mcp.error.credentials')
    case 'insecure':
      return t('integrations.mcp.error.insecure')
    case 'unreachable':
      return withDetail(t('integrations.mcp.error.unreachable'))
    case 'not-mcp':
      return t('integrations.mcp.error.notMcp')
    case 'timeout':
      return t('integrations.mcp.error.timeout')
    case 'refused':
      return t('integrations.mcp.error.refused')
    case 'no-key':
      return t('integrations.mcp.error.noKey')
    case 'failed':
      return t('integrations.mcp.error.other', { error: detail || error })
    default:
      return t('integrations.mcp.error.other', { error })
  }
}

/** An agent's call through Foreman, in a word: it went through, the person allowed it or said no, or it was refused. */
export function activityStatus(a: BridgeActivity, t: T): { tone: StatusTone; label: string } {
  if (a.answered === 'allowed') return { tone: a.ok ? 'ok' : 'error', label: t('integrations.mcp.activity.allowed') }
  if (a.answered === 'refused') return { tone: 'error', label: t('integrations.mcp.activity.refused') }
  return a.ok ? { tone: 'ok', label: t('integrations.repo.ok') } : { tone: 'error', label: t('integrations.repo.refused') }
}

/** Check for new tools: lists the server's tools again and says what it found. */
export async function checkMcpTools(server: HostedMcpServerView, t: T): Promise<void> {
  const r = await attempt(() => api.refreshMcpTools(server.id))
  if (!r) return
  if (!r.ok) return showToast(t('integrations.mcp.check.failed', { name: server.name, error: r.error }), 'error')
  const added = r.server.newTools?.length ?? 0
  showToast(added ? t('integrations.mcp.check.added', { name: server.name, count: added }) : t('integrations.mcp.check.none', { name: server.name }))
}

/** What the person can do about a server's problem: sign in again, replace the key, or check again. */
export type McpFix = 'signin' | 'key' | 'check'

export function mcpFix(server: HostedMcpServerView): McpFix {
  return server.auth === 'oauth' ? 'signin' : server.auth === 'token' ? 'key' : 'check'
}

/** A server whose sign-in ended, whose key was refused or that can't be reached: what agents lose, and the one fix. */
export function McpProblem({ server, onFix }: { server: HostedMcpServerView; onFix: (fix: McpFix) => void }) {
  const t = useT()
  if (!server.problem) return null
  const fix = mcpFix(server)
  const title = fix === 'signin' ? t('integrations.mcp.problem.ended', { name: server.name }) : fix === 'key' ? t('integrations.mcp.problem.key', { name: server.name }) : t('integrations.mcp.problem.other', { name: server.name })
  return (
    <Callout
      tone="error"
      title={title}
      actions={
        fix === 'signin' ? (
          <Button size="sm" variant="primary" icon={<LogIn size={13} />} onClick={() => onFix('signin')}>
            {t('integrations.mcp.signInAgain')}
          </Button>
        ) : fix === 'key' ? (
          <Button size="sm" variant="primary" icon={<KeyRound size={13} />} onClick={() => onFix('key')}>
            {t('integrations.mcp.replaceKey')}
          </Button>
        ) : (
          <Button size="sm" icon={<RefreshCw size={13} />} onClick={() => onFix('check')}>
            {t('integrations.mcp.checkAgain')}
          </Button>
        )
      }
    >
      {t('integrations.mcp.problem.loses', { name: server.name, count: server.usedBy })} <span className="int-mcp-problem">{server.problem}</span>
    </Callout>
  )
}
