// Connections → MCP servers (docs/hosted-mcp.md §5): what a hosted server is for and the quick picks while there are
// none, then a card per server like a connection's: its status, address, tools, level and the repositories using it.
// Unlike a service there's no default: each server is its own thing, which a repository turns on or off.
import { KeyRound, LogIn, MoreHorizontal, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { MCP_QUICK_PICKS, type HostedMcpServerView } from '../../../../../shared/integrations'
import { useT } from '../../../i18n'
import { Button, ChipButton, MenuButton, MenuItem, MenuSeparator, Spinner, Status, Tag } from '../../../ui'
import { rowDomId } from '../controls'
import { AddMcpServerDialog } from './AddMcpServerDialog'
import { checkMcpTools, mcpAccessLabel, mcpHost, McpProblem, mcpStatus, useMcpServers, type McpFix } from './mcp'
import { McpDialogs, type McpDialog } from './McpDialogs'
import { McpMark, McpServersMark } from './ServiceMark'

/** `returnTo`: the server whose page was just left, whose Tools… takes focus back (then `onReturned`). */
export function McpServersSection({ onOpen, returnTo, onReturned }: { onOpen: (serverId: string) => void; returnTo?: string | null; onReturned?: () => void }) {
  const t = useT()
  const servers = useMcpServers()
  // A quick pick opens the dialog with its address and name filled in.
  const [adding, setAdding] = useState<{ url: string; name: string } | null>(null)
  return (
    <section id={rowDomId('integrations-mcp')} className="int-service">
      <h2 className="int-service-head">
        <McpServersMark /> {t('integrations.mcp.title')}
        <span className="int-service-hint">{t('integrations.mcp.hint')}</span>
      </h2>
      {servers.map((s) => (
        <McpServerCard key={s.id} server={s} onOpen={() => onOpen(s.id)} focusTools={s.id === returnTo} onFocused={onReturned} />
      ))}
      {!servers.length && <p className="int-empty">{t('integrations.mcp.empty')}</p>}
      <div className="int-row wrap">
        <Button icon={<Plus size={13} />} onClick={() => setAdding({ url: '', name: '' })}>
          {t('integrations.mcp.addButton')}
        </Button>
        {!servers.length && (
          <>
            <span className="set-help">{t('integrations.mcp.or')}</span>
            <span className="int-mcp-picks">
              {MCP_QUICK_PICKS.map((pick) => (
                <ChipButton key={pick.url} aria-label={t('integrations.mcp.quickPick', { name: pick.name })} onClick={() => setAdding(pick)}>
                  <McpMark name={pick.name} size={16} /> {pick.name}
                </ChipButton>
              ))}
            </span>
          </>
        )}
      </div>
      {adding && <AddMcpServerDialog initialUrl={adding.url} initialName={adding.name} onClose={() => setAdding(null)} />}
    </section>
  )
}

/** One server: whether it's signed in and as whom, how many tools, what agents may do, how many repositories use it. */
function McpServerCard({ server, onOpen, focusTools, onFocused }: { server: HostedMcpServerView; onOpen: () => void; focusTools?: boolean; onFocused?: () => void }) {
  const t = useT()
  const tools = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!focusTools) return
    tools.current?.focus()
    onFocused?.()
  }, [focusTools, onFocused])
  const [dialog, setDialog] = useState<McpDialog>(null)
  const [checking, setChecking] = useState(false)
  const status = mcpStatus(server, t)
  const who = [mcpHost(server.url), server.account ? t('integrations.mcp.as', { account: server.account }) : ''].filter(Boolean).join(' · ')
  const fresh = server.newTools?.length ?? 0
  const check = async () => {
    setChecking(true)
    await checkMcpTools(server, t)
    setChecking(false)
  }
  const fix = (f: McpFix) => (f === 'check' ? void check() : setDialog(f))
  return (
    <div className={`int-card ${server.problem ? 'bad' : ''}`}>
      <McpMark name={server.name} size={28} />
      <div className="int-card-main">
        <div className="int-card-name">
          <span className="int-card-title">{server.name}</span>
          <Status tone={status.tone} label={status.label} />
        </div>
        <div className="int-card-who">{who}</div>
        <div className="int-card-meta">
          <Tag tone="outline">{t('integrations.mcp.toolCount', { count: server.tools.length })}</Tag>
          <Tag tone="outline">{mcpAccessLabel(server.access, t)}</Tag>
          <Tag tone="outline">{t('integrations.card.usedBy', { count: server.usedBy })}</Tag>
          {fresh > 0 && <Tag tone="info">{t('integrations.mcp.newTools', { count: fresh })}</Tag>}
        </div>
        {server.problem && (
          <div className="int-mcp-card-problem">
            <McpProblem server={server} onFix={fix} />
          </div>
        )}
      </div>
      <div className="int-card-actions">
        <Button ref={tools} size="sm" onClick={onOpen}>
          {t('integrations.mcp.toolsButton')}
        </Button>
        <Button size="sm" onClick={() => setDialog('repos')}>
          {t('integrations.card.useIn')}
        </Button>
        <MenuButton look="icon" label={t('integrations.mcp.more', { name: server.name })} trigger={<MoreHorizontal size={14} />} menuClassName="int-card-menu">
          {server.auth === 'oauth' && (
            <MenuItem icon={<LogIn size={14} />} onSelect={() => setDialog('signin')}>
              {t('integrations.mcp.signInAgain')}
            </MenuItem>
          )}
          {server.auth === 'token' && (
            <MenuItem icon={<KeyRound size={14} />} onSelect={() => setDialog('key')}>
              {t('integrations.mcp.replaceKey')}
            </MenuItem>
          )}
          <MenuItem icon={<RefreshCw size={14} />} onSelect={() => void check()}>
            {t('integrations.mcp.checkTools')}
          </MenuItem>
          <MenuItem icon={<Pencil size={14} />} onSelect={() => setDialog('rename')}>
            {t('integrations.card.rename')}
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon={<Trash2 size={14} />} variant="danger" onSelect={() => setDialog('remove')}>
            {t('integrations.card.remove')}
          </MenuItem>
        </MenuButton>
        {checking && <Spinner size={13} label={t('integrations.mcp.checking')} />}
      </div>
      <McpDialogs server={server} dialog={dialog} onClose={() => setDialog(null)} />
    </div>
  )
}
