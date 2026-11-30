// Repository settings → Integrations → MCP servers (docs/hosted-mcp.md §5): every hosted server added in Connections,
// each with a switch (absent is off: adding a server never reaches a repository by itself), its status, what agents get
// here, and the person's own server for the same service, switched off here unless they let it run too. The level and
// each tool's setting live on the server's page, so a repository can only turn a server off, never give it more.
import { useEffect, useState } from 'react'
import { mcpAgentTools, type HostedMcpServerView, type RepoHostedMcpView } from '../../../../../shared/integrations'
import type { Repo } from '../../../../../shared/types'
import { useT } from '../../../i18n'
import { api, attempt, openSettingsPage } from '../../../store'
import { LinkButton, Status, Switch, type StatusTone } from '../../../ui'
import { flashSaved, rowDomId, Section } from '../controls'
import { mcpAccessLabel, mcpStatus, useMcpServers } from './mcp'
import { McpMark } from './ServiceMark'

const FROM: Record<RepoHostedMcpView['ownServers'][number]['from'], string> = { claude: 'Claude Code', codex: 'Codex' }

export function RepoMcpServers({ repo }: { repo: Repo }) {
  const t = useT()
  const servers = useMcpServers()
  const [views, setViews] = useState<RepoHostedMcpView[]>([])
  // Re-read when a server or this repository's choices change.
  const stamp = JSON.stringify([servers.map((s) => [s.id, s.rev, s.name, s.url]), repo.integrations?.mcp, repo.integrations?.allowOwnHosted])
  useEffect(() => {
    if (!servers.length) return setViews([])
    let live = true
    api.repoMcpServers(repo.id).then(
      (v) => live && setViews(v ?? []),
      () => live && setViews([])
    )
    return () => {
      live = false
    }
    // The stamp stands for the servers and this repository's choices.
  }, [repo.id, stamp, servers.length])
  const toConnections = () => openSettingsPage({ section: 'integrations', scrollTo: 'integrations-mcp' })
  return (
    <Section title={t('integrations.mcp.title')} plain>
      <div id={rowDomId('repo-mcp')} className="int-repo-services">
        {servers.map((s) => (
          <ServerRow key={s.id} repo={repo} server={s} view={views.find((v) => v.serverId === s.id)} />
        ))}
        {!servers.length && <p className="set-help">{t('integrations.mcp.repo.none')}</p>}
        <div>
          <LinkButton onClick={toConnections}>{t('integrations.mcp.repo.addInConnections')}</LinkButton>
        </div>
      </div>
    </Section>
  )
}

function ServerRow({ repo, server, view }: { repo: Repo; server: HostedMcpServerView; view?: RepoHostedMcpView }) {
  const t = useT()
  // The snapshot's repository says whether it's on before the per-repository view arrives.
  const on = view?.on ?? Boolean(repo.integrations?.mcp?.includes(server.id))
  const set = async (options: { on?: boolean; allowOwn?: boolean }) => {
    if ((await attempt(async () => (await api.setRepoMcpServer(repo.id, server.id, options), true))) !== undefined) flashSaved()
  }
  const base = mcpStatus(server, t)
  const status: { tone: StatusTone; label: string } = !on
    ? { tone: 'off', label: t('integrations.mcp.repo.off') }
    : server.problem || !server.signedIn
      ? base
      : server.access === 'off'
        ? { tone: 'off', label: t('integrations.mcp.repo.paused') }
        : { tone: 'ok', label: t('integrations.repo.ready') }
  const given = mcpAgentTools(server).length
  const own = view?.ownServers ?? []
  const names = own.map((o) => `${o.name} (${FROM[o.from]})`).join(', ')
  return (
    <div className="int-svc-row">
      <div className="int-svc-head">
        <McpMark name={server.name} />
        <span className="int-mcp-svc-name">{server.name}</span>
        <Switch checked={on} onChange={(next) => void set({ on: next })} label={t('integrations.mcp.repo.switch', { name: server.name })} />
        <span className="int-mcp-switch-text">{on ? t('integrations.mcp.repo.onHere') : t('integrations.mcp.repo.offHere')}</span>
        <span className="grow" />
        <Status tone={status.tone} label={status.label} />
      </div>
      <div className="int-svc-detail int-mcp-detail">
        {on ? (
          <span>
            {[
              server.account,
              t('integrations.mcp.repo.level', { level: mcpAccessLabel(server.access, t) }),
              t('integrations.mcp.repo.given', { count: server.tools.length, given })
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        ) : (
          <span>{t('integrations.mcp.repo.offHelp', { name: server.name })}</span>
        )}
      </div>
      {on && own.length > 0 && (
        <div className="int-svc-detail int-mcp-detail">
          <span>
            {view?.ownAllowed ? t('integrations.mcp.repo.ownAllowed', { names, name: server.name }) : t('integrations.mcp.repo.ownOff', { names, name: server.name })}{' '}
            <LinkButton size="inherit" underline onClick={() => void set({ allowOwn: !view?.ownAllowed })}>
              {view?.ownAllowed ? t('integrations.mcp.repo.ownStop') : t('integrations.mcp.repo.letRun')}
            </LinkButton>
          </span>
        </div>
      )}
    </div>
  )
}
