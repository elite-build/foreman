// A hosted MCP server's dialogs: sign in again, replace the key, rename, remove, and "Use in repositories…" (with the
// repository checklist the Add dialog's last step shares). Modelled on ConnectionDialogs.tsx.
import { ExternalLink } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { HostedMcpResult, HostedMcpServerView } from '../../../../../shared/integrations'
import { useT } from '../../../i18n'
import { api, attempt, showToast, useStore } from '../../../store'
import { Button, Callout, Checkbox, Dialog, Field, Spinner } from '../../../ui'
import { flashSaved } from '../controls'
import { SecretInput } from './AddConnectionDialog'
import { NameDialog, reposByOwner } from './ConnectionDialogs'
import { McpMark } from './ServiceMark'

export type McpDialog = 'signin' | 'key' | 'rename' | 'remove' | 'repos' | null

/** The dialog a card or a server's page has open. */
export function McpDialogs({ server, dialog, onClose }: { server: HostedMcpServerView; dialog: McpDialog; onClose: () => void }) {
  const t = useT()
  if (dialog === 'signin') return <McpSignInDialog server={server} onClose={onClose} />
  if (dialog === 'key') return <McpReplaceKeyDialog server={server} onClose={onClose} />
  if (dialog === 'rename') return <NameDialog title={t('integrations.mcp.rename.title')} initial={server.name} onSave={(name) => api.updateMcpServer(server.id, { name })} onClose={onClose} />
  if (dialog === 'remove') return <McpRemoveDialog server={server} onClose={onClose} />
  if (dialog === 'repos') return <McpUseInReposDialog server={server} onClose={onClose} />
  return null
}

/**
 * A browser sign-in that is waiting: start it, open the page again (the one before is cancelled first), or stop. Only
 * the latest attempt's answer counts, so a cancelled one coming back late changes nothing.
 */
export function useMcpSignIn(onDone: (server: HostedMcpServerView) => void) {
  const run = useRef(0)
  const [state, setState] = useState<{ waiting: boolean; error?: string }>({ waiting: false })
  const start = async (id: string) => {
    const n = ++run.current
    setState({ waiting: true })
    let r: HostedMcpResult
    try {
      r = await api.signInMcpServer(id)
    } catch (err) {
      r = { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
    if (n !== run.current) return
    if (r.ok) {
      setState({ waiting: false })
      onDone(r.server)
    } else setState({ waiting: false, error: r.error })
  }
  const stop = async (id: string) => {
    run.current++
    setState({ waiting: false })
    await Promise.resolve(api.cancelMcpSignIn(id)).catch(() => undefined)
  }
  const again = async (id: string) => {
    await stop(id)
    await start(id)
  }
  return { ...state, start, stop, again }
}

/** Step 2 of adding a server, and Sign in again: the browser is open on the service's own page; this waits for it. */
export function McpSignInWait({ name, waiting, error, onOpenAgain }: { name: string; waiting: boolean; error?: string; onOpenAgain: () => void }) {
  const t = useT()
  return (
    <div className="int-form">
      {waiting && (
        <div className="int-mcp-wait">
          <Spinner size={18} />
          <span className="int-mcp-wait-text">
            <b>{t('integrations.mcp.signIn.finish', { name })}</b>
            <span className="set-help">{t('integrations.mcp.signIn.finishHelp')}</span>
          </span>
        </div>
      )}
      {error && (
        <Callout tone="error" role="alert">
          {t('integrations.mcp.signIn.failed', { name, error: error.replace(/^failed: /, '') })}
        </Callout>
      )}
      <p className="set-help">{t('integrations.mcp.signIn.keeps', { name })}</p>
      <div className="int-row">
        <Button size="sm" icon={<ExternalLink size={13} />} onClick={onOpenAgain}>
          {error ? t('integrations.mcp.signIn.tryAgain') : t('integrations.mcp.signIn.openAgain')}
        </Button>
      </div>
    </div>
  )
}

/** Sign in again: the same browser sign-in, for a server already added. */
function McpSignInDialog({ server, onClose }: { server: HostedMcpServerView; onClose: () => void }) {
  const t = useT()
  const signIn = useMcpSignIn((s) => {
    flashSaved()
    showToast(t('integrations.mcp.signIn.done', { name: s.name }))
    onClose()
  })
  useEffect(() => {
    void signIn.start(server.id)
    // Closing the dialog, however it closes, stops waiting.
    return () => void signIn.stop(server.id)
  }, [server.id])
  return (
    <Dialog
      title={t('integrations.mcp.signIn.title', { name: server.name })}
      size="lg"
      closeLabel={t('common.close')}
      onClose={onClose}
      headerExtra={<McpMark name={server.name} size={22} />}
      footer={
        <>
          <span className="set-help int-encrypted">{t('integrations.mcp.signIn.timeout')}</span>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
        </>
      }
    >
      <McpSignInWait name={server.name} waiting={signIn.waiting} error={signIn.error} onOpenAgain={() => void signIn.again(server.id)} />
    </Dialog>
  )
}

/** A key-signed server's key, replaced: checked by listing tools before it is saved. */
function McpReplaceKeyDialog({ server, onClose }: { server: HostedMcpServerView; onClose: () => void }) {
  const t = useT()
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const save = async () => {
    if (!token.trim() || busy) return
    setBusy(true)
    const r = await attempt(() => api.updateMcpServer(server.id, { token: token.trim() }))
    setBusy(false)
    if (!r) return
    if (!r.ok) return setError(r.error)
    flashSaved()
    showToast(t('integrations.replace.done', { name: server.name }))
    onClose()
  }
  return (
    <Dialog
      title={t('integrations.replace.title', { name: server.name })}
      size="lg"
      closeLabel={t('common.close')}
      onClose={onClose}
      headerExtra={<McpMark name={server.name} size={22} />}
      footer={
        <>
          <span className="set-help int-encrypted">{t('integrations.mcp.add.encrypted')}</span>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={busy || !token.trim()} icon={busy ? <Spinner size={12} /> : undefined} onClick={() => void save()}>
            {t('integrations.add.checkSave')}
          </Button>
        </>
      }
    >
      <div className="int-form">
        <Field label={t('integrations.replace.label')} description={t('integrations.mcp.key.replaceHelp', { name: server.name })} error={error}>
          {(c) => (
            <SecretInput
              control={c}
              value={token}
              onChange={(v) => {
                setToken(v)
                setError(undefined)
              }}
              label={t('integrations.replace.label')}
              onEnter={() => void save()}
            />
          )}
        </Field>
      </div>
    </Dialog>
  )
}

/** Remove: which repositories lose it first. Foreman forgets the sign-in and asks the service to end it where it can. */
function McpRemoveDialog({ server, onClose }: { server: HostedMcpServerView; onClose: () => void }) {
  const t = useT()
  const all = useStore((s) => s.snapshot!.repos)
  const repos = useMemo(() => all.filter((r) => r.integrations?.mcp?.includes(server.id)), [all, server.id])
  const [busy, setBusy] = useState(false)
  const remove = async () => {
    setBusy(true)
    const done = await attempt(async () => (await api.removeMcpServer(server.id), true))
    setBusy(false)
    if (done) {
      flashSaved()
      showToast(t('integrations.remove.done', { name: server.name }))
      onClose()
    }
  }
  return (
    <Dialog
      title={t('integrations.remove.title', { name: server.name })}
      closeLabel={t('common.close')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="danger" disabled={busy} icon={busy ? <Spinner size={12} /> : undefined} onClick={() => void remove()}>
            {t('integrations.mcp.remove.confirm', { name: server.name })}
          </Button>
        </>
      }
    >
      <div className="int-form">
        {repos.length > 0 ? (
          <div>
            <p>{t('integrations.mcp.remove.repos', { count: repos.length, name: server.name })}</p>
            <ul className="int-impact">
              {repos.map((r) => (
                <li key={r.id}>{r.name}</li>
              ))}
            </ul>
          </div>
        ) : (
          <p>{t('integrations.remove.unused')}</p>
        )}
        <p className="set-help">{t('integrations.mcp.remove.forget', { name: server.name })}</p>
      </div>
    </Dialog>
  )
}

/** Every repository, grouped by owner, ticked where the server should be on. */
export function McpRepoChecklist({ serverId, ticked, onToggle }: { serverId?: string; ticked: Set<string>; onToggle: (repoId: string) => void }) {
  const t = useT()
  const repos = useStore((s) => s.snapshot!.repos)
  const groups = useMemo(() => reposByOwner(repos), [repos])
  return (
    <div className="int-repo-list">
      {groups.map(([owner, list]) => (
        <div key={owner || '-'} className="int-repo-group">
          {groups.length > 1 && <div className="int-repo-owner">{owner ? t('integrations.useIn.under', { owner }) : t('integrations.useIn.other')}</div>}
          {list.map((r) => (
            <div key={r.id} className="int-repo-row">
              <Checkbox className="int-repo-name" checked={ticked.has(r.id)} onChange={() => onToggle(r.id)}>
                {r.name}
              </Checkbox>
              {serverId && r.integrations?.mcp?.includes(serverId) && <span className="int-repo-now">{t('integrations.mcp.useIn.onNow')}</span>}
            </div>
          ))}
        </div>
      ))}
      {!repos.length && <p className="muted">{t('integrations.useIn.noRepos')}</p>}
    </div>
  )
}

/** A set with one id added or taken away. */
export function toggled(set: Set<string>, id: string): Set<string> {
  const next = new Set(set)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}

/** Use in repositories…: ticked repositories have the server on, the rest off. */
function McpUseInReposDialog({ server, onClose }: { server: HostedMcpServerView; onClose: () => void }) {
  const t = useT()
  const repos = useStore((s) => s.snapshot!.repos)
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(repos.filter((r) => r.integrations?.mcp?.includes(server.id)).map((r) => r.id)))
  const [busy, setBusy] = useState(false)
  const changes = repos.filter((r) => ticked.has(r.id) !== Boolean(r.integrations?.mcp?.includes(server.id))).length
  const apply = async () => {
    setBusy(true)
    const done = await attempt(async () => (await api.applyMcpServerToRepos(server.id, [...ticked]), true))
    setBusy(false)
    if (done) {
      flashSaved()
      showToast(t('integrations.mcp.useIn.done', { name: server.name, count: ticked.size }))
      onClose()
    }
  }
  return (
    <Dialog
      title={t('integrations.useIn.title', { name: server.name })}
      size="lg"
      closeLabel={t('common.close')}
      onClose={onClose}
      footer={
        <>
          <span className="set-help int-encrypted">{t('integrations.useIn.nextTurn')}</span>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={busy || !changes} icon={busy ? <Spinner size={12} /> : undefined} onClick={() => void apply()}>
            {t('integrations.useIn.apply', { count: changes })}
          </Button>
        </>
      }
    >
      <p className="set-help">{t('integrations.mcp.useIn.help', { name: server.name })}</p>
      <McpRepoChecklist serverId={server.id} ticked={ticked} onToggle={(id) => setTicked((prev) => toggled(prev, id))} />
    </Dialog>
  )
}
