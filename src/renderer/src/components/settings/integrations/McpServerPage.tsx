// A hosted MCP server's page (Tools… on its card; docs/hosted-mcp.md §5): who it's signed in as, the level that sets
// every tool, each tool with what it does, whether it reads or changes, its token cost and Allow / Ask / Off, the new and
// changed tools flagged until looked at, the repositories that use it, and its recent agent activity. Settings here apply
// to every repository; a repository can only turn the server off.
import { ArrowLeft, Eye, KeyRound, LogIn, Pencil, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { mcpAgentTools, mcpToolSetting, type BridgeActivity, type HostedMcpPatch, type HostedMcpServerView, type HostedMcpTool, type McpAccess, type McpToolSetting } from '../../../../../shared/integrations'
import { formatClock, formatCompact, formatNumber, timeAgo } from '../../../../../shared/i18n/time'
import { useT } from '../../../i18n'
import { api, attempt, showToast, useStore } from '../../../store'
import { Button, Callout, LinkButton, Segmented, Status, Tag } from '../../../ui'
import { flashSaved, Section } from '../controls'
import { activityStatus, checkMcpTools, mcpAccessLabel, McpProblem, mcpStatus, useMcpServers, type McpFix } from './mcp'
import { McpDialogs, type McpDialog } from './McpDialogs'
import { McpMark } from './ServiceMark'

const LEVELS: McpAccess[] = ['off', 'read', 'ask', 'write']
const SETTINGS: McpToolSetting[] = ['allow', 'ask', 'off']

export function McpServerPage({ serverId, onBack }: { serverId: string; onBack: () => void }) {
  const server = useMcpServers().find((s) => s.id === serverId)
  // Removed (here or from its card's dialog): back to Connections.
  useEffect(() => {
    if (!server) onBack()
  }, [server, onBack])
  return server ? <ServerView server={server} onBack={onBack} /> : null
}

function ServerView({ server, onBack }: { server: HostedMcpServerView; onBack: () => void }) {
  const t = useT()
  const [dialog, setDialog] = useState<McpDialog>(null)
  const [checking, setChecking] = useState(false)
  // Tools… was where focus was, and it's gone: the page's heading takes it.
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])
  const status = mcpStatus(server, t)
  const fresh = server.newTools ?? []
  const changed = server.changedTools ?? []
  const apart = server.tools.filter((tool) => server.overrides[tool.name]).length
  const asSet = mcpAgentTools(server).reduce((n, tool) => n + tool.tokens, 0)
  const all = server.tools.reduce((n, tool) => n + tool.tokens, 0)
  // New tools first, then the ones that describe themselves differently, then the rest in the server's order.
  const rank = (tool: HostedMcpTool) => (fresh.includes(tool.name) ? 0 : changed.includes(tool.name) ? 1 : 2)
  const tools = [...server.tools].sort((a, b) => rank(a) - rank(b))

  const update = async (patch: HostedMcpPatch): Promise<boolean> => {
    const r = await attempt(() => api.updateMcpServer(server.id, patch))
    if (!r) return false
    if (r.ok) flashSaved()
    else showToast(t('integrations.mcp.page.saveFailed', { name: server.name, error: r.error }), 'error')
    return r.ok
  }
  // The new tools nobody has set yet. Acknowledging keeps them as they are now (off); following the level then takes
  // those overrides away again, so they move with the level like every other tool.
  const unset = fresh.filter((name) => !server.overrides[name])
  const useLevelForNew = async () => {
    if ((await update({ acknowledge: true })) && unset.length) await update({ overrides: Object.fromEntries(unset.map((name) => [name, null])) })
  }
  const keepNewOff = () => void update({ overrides: Object.fromEntries(unset.map((name) => [name, 'off' as const])), acknowledge: true })
  const check = async () => {
    setChecking(true)
    await checkMcpTools(server, t)
    setChecking(false)
  }
  const fix = (f: McpFix) => (f === 'check' ? void check() : setDialog(f))
  // A tool set to what the level gives it follows the level again; a new one keeps the choice, so it stops being off.
  const setTool = (tool: HostedMcpTool, setting: McpToolSetting) => {
    const level = mcpToolSetting({ access: server.access, overrides: {} }, tool)
    void update({ overrides: { [tool.name]: setting === level && !fresh.includes(tool.name) ? null : setting } })
  }
  const followLevel = () => void update({ overrides: Object.fromEntries(Object.keys(server.overrides).map((name) => [name, null])) })

  const who = [server.account ? t('integrations.mcp.as', { account: server.account }) : '', server.signedInAt ? t('integrations.mcp.page.signedInAt', { when: timeAgo(server.signedInAt, t.locale) }) : '']
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="int-mcp-page">
      <div>
        <LinkButton onClick={onBack}>
          <ArrowLeft size={13} aria-hidden /> {t('integrations.mcp.page.back')}
        </LinkButton>
      </div>
      <div className="int-mcp-head">
        <McpMark name={server.name} size={36} />
        <div className="int-mcp-head-main">
          <div className="int-row wrap">
            <h2 ref={heading} tabIndex={-1} className="int-mcp-title">
              {server.name}
            </h2>
            <Status tone={status.tone} label={status.label} />
          </div>
          <span className="set-help int-mcp-where">
            <span className="mono">{server.url}</span>
            {who && ` · ${who}`}
          </span>
        </div>
        <div className="int-card-actions">
          {server.auth === 'oauth' && (
            <Button size="sm" icon={<LogIn size={13} />} onClick={() => setDialog('signin')}>
              {t('integrations.mcp.signInAgain')}
            </Button>
          )}
          {server.auth === 'token' && (
            <Button size="sm" icon={<KeyRound size={13} />} onClick={() => setDialog('key')}>
              {t('integrations.mcp.replaceKey')}
            </Button>
          )}
          <Button size="sm" icon={<RefreshCw size={13} />} disabled={checking} onClick={() => void check()}>
            {checking ? t('integrations.mcp.checking') : t('integrations.mcp.checkTools')}
          </Button>
        </div>
      </div>

      <McpProblem server={server} onFix={fix} />
      {(fresh.length > 0 || changed.length > 0) && (
        <Callout
          tone="info"
          title={fresh.length ? t('integrations.mcp.page.added', { name: server.name, count: fresh.length }) : t('integrations.mcp.page.changedTitle', { name: server.name, count: changed.length })}
          actions={
            fresh.length ? (
              <>
                <Button size="sm" onClick={() => void useLevelForNew()}>
                  {t('integrations.mcp.page.useLevel')}
                </Button>
                <Button size="sm" onClick={keepNewOff}>
                  {t('integrations.mcp.page.keepOff')}
                </Button>
              </>
            ) : (
              <Button size="sm" onClick={() => void update({ acknowledge: true })}>
                {t('integrations.mcp.page.seen')}
              </Button>
            )
          }
        >
          {[fresh.length ? t('integrations.mcp.page.addedHelp') : '', changed.length ? t('integrations.mcp.page.changedHelp', { count: changed.length }) : ''].filter(Boolean).join(' ')}
        </Callout>
      )}

      <Section title={t('integrations.access.label')} plain>
        <div className="int-row wrap">
          <Segmented<McpAccess>
            label={t('integrations.access.label')}
            value={server.access}
            onChange={(access) => void update({ access })}
            options={LEVELS.map((level) => ({ value: level, label: mcpAccessLabel(level, t) }))}
          />
          {apart > 0 && <span className="set-help">{t('integrations.mcp.page.apart', { count: apart })}</span>}
        </div>
      </Section>

      <Section title={t('integrations.mcp.page.tools')} plain>
        <div className="int-row wrap int-mcp-tools-summary">
          <span className="set-help grow">
            {server.tools.length
              ? t('integrations.mcp.page.cost', { count: server.tools.length, asSet: formatCompact(asSet, t.locale), all: formatCompact(all, t.locale) })
              : t('integrations.mcp.page.noTools')}
          </span>
          <LinkButton disabled={!apart} onClick={followLevel}>
            {t('integrations.mcp.page.followLevel')}
          </LinkButton>
        </div>
        {tools.length > 0 && (
          <div className="int-log int-mcp-tools">
            <div className="int-mcp-tool int-mcp-tool-head" aria-hidden>
              <span>{t('integrations.mcp.page.colTool')}</span>
              <span>{t('integrations.mcp.page.colDoes')}</span>
              <span>{t('integrations.mcp.page.colAgents')}</span>
            </div>
            {tools.map((tool) => (
              <ToolRow key={tool.name} tool={tool} server={server} isNew={fresh.includes(tool.name)} isChanged={changed.includes(tool.name)} onChange={(v) => setTool(tool, v)} />
            ))}
          </div>
        )}
      </Section>

      <UsedIn server={server} onChange={() => setDialog('repos')} />
      <Activity server={server} />
      <McpDialogs server={server} dialog={dialog} onClose={() => setDialog(null)} />
    </div>
  )
}

function ToolRow({ tool, server, isNew, isChanged, onChange }: { tool: HostedMcpTool; server: HostedMcpServerView; isNew: boolean; isChanged: boolean; onChange: (v: McpToolSetting) => void }) {
  const t = useT()
  const own = server.overrides[tool.name]
  const settingLabel = (s: McpToolSetting) => t(`integrations.mcp.setting.${s}`)
  const text = tool.description || tool.title || ''
  return (
    <div className="int-mcp-tool">
      <span className="int-mcp-tool-name">
        <span className="int-row wrap">
          <code className="mono">{tool.name}</code>
          {isNew && <Tag tone="info">{t('integrations.mcp.page.new')}</Tag>}
          {isChanged && <Tag tone="warn">{t('integrations.mcp.page.changed')}</Tag>}
        </span>
        {text && (
          <span className="set-help int-mcp-tool-desc" title={text}>
            {text}
          </span>
        )}
        <span className="set-help">
          {t('integrations.mcp.page.tokens', { count: tool.tokens, tokens: formatNumber(tool.tokens, t.locale) })}
          {own && (
            <>
              {' · '}
              <b className="int-mcp-apart">{t('integrations.mcp.page.setApart', { setting: settingLabel(own) })}</b>
            </>
          )}
        </span>
      </span>
      <span className="int-mcp-tool-kind">
        {tool.readOnly ? <Eye size={13} aria-hidden /> : <Pencil size={13} aria-hidden />}
        {tool.readOnly ? t('integrations.mcp.page.reads') : t('integrations.mcp.page.changes')}
      </span>
      <Segmented<McpToolSetting>
        small
        plain
        className="int-mcp-tool-setting"
        label={t('integrations.mcp.page.toolLabel', { tool: tool.name })}
        value={mcpToolSetting(server, tool)}
        onChange={onChange}
        options={SETTINGS.map((s) => ({ value: s, label: settingLabel(s) }))}
      />
    </div>
  )
}

/** The repositories that have it on, and Use in repositories… to change them. */
function UsedIn({ server, onChange }: { server: HostedMcpServerView; onChange: () => void }) {
  const t = useT()
  const all = useStore((s) => s.snapshot!.repos)
  const repos = useMemo(() => all.filter((r) => r.integrations?.mcp?.includes(server.id)), [all, server.id])
  return (
    <Section title={t('integrations.mcp.page.usedIn')} plain>
      <div className="int-row wrap">
        {repos.map((r) => (
          <Tag key={r.id} tone="outline">
            {r.name}
          </Tag>
        ))}
        {!repos.length && <span className="set-help">{t('integrations.mcp.page.usedNowhere')}</span>}
        <LinkButton onClick={onChange}>{t('integrations.card.useIn')}</LinkButton>
      </div>
    </Section>
  )
}

/** The bridge's activity for this server across every repository, with what the person answered. Never its arguments. */
function Activity({ server }: { server: HostedMcpServerView }) {
  const t = useT()
  const repos = useStore((s) => s.snapshot!.repos)
  const workspaces = useStore((s) => s.snapshot!.workspaces)
  const [activity, setActivity] = useState<BridgeActivity[] | null>(null)
  useEffect(() => {
    let live = true
    api.integrationActivity().then(
      (list) => live && setActivity((list ?? []).filter((a) => a.service === 'mcp' && a.connectionId === server.id)),
      () => live && setActivity([])
    )
    return () => {
      live = false
    }
  }, [server.id, server.rev, server.toolsCheckedAt])
  return (
    <Section title={t('integrations.repo.activity')} plain>
      {activity && !activity.length && <p className="set-help">{t('integrations.mcp.page.noActivity')}</p>}
      {activity && activity.length > 0 && (
        <div className="int-log">
          {activity.slice(0, 20).map((a, i) => {
            const status = activityStatus(a, t)
            const where = [repos.find((r) => r.id === a.repoId)?.name, workspaces.find((w) => w.id === a.workspaceId)?.name].filter(Boolean).join(' · ')
            return (
              <div key={i} className="int-log-row">
                <span className="int-log-time">{formatClock(a.at, t.locale)}</span>
                <Status className="int-status" tone={status.tone} label={status.label} />
                <span className="grow">
                  {where && <>{where} · </>}
                  <span className="mono">{a.tool}</span>
                  {a.error && <span className="muted"> · {a.error}</span>}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </Section>
  )
}
