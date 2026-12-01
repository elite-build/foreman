// Add an MCP server (docs/hosted-mcp.md §5), one dialog in three steps: the address, probed as it's typed so Foreman
// knows how the server signs in; signing in once, in the person's own browser (a key or no sign-in is checked when it's
// saved, so that step is already done); then what agents may do and which repositories get it, with what its tool
// descriptions cost. The server is saved at Continue; leaving before Add removes it again, so nothing is left behind.
import { useEffect, useRef, useState } from 'react'
import { mcpAgentTools, mcpSlug, normalizeMcpUrl, type HostedMcpResult, type HostedMcpServerView, type McpAccess, type McpAuthKind, type McpProbeResult } from '../../../../../shared/integrations'
import { formatCompact } from '../../../../../shared/i18n/time'
import { useT } from '../../../i18n'
import { api, attempt, showToast } from '../../../store'
import { Button, Callout, Dialog, Field, RadioCards, Segmented, Spinner, Stepper, Tag, TextInput, type StepperStep } from '../../../ui'
import { flashSaved } from '../controls'
import { SecretInput } from './AddConnectionDialog'
import { mcpAddressError, useMcpServers } from './mcp'
import { McpRepoChecklist, McpSignInWait, toggled, useMcpSignIn } from './McpDialogs'
import { McpMark, McpServersMark } from './ServiceMark'

type Step = 'address' | 'signin' | 'access'
const STEPS: Step[] = ['address', 'signin', 'access']

/** How long typing pauses before the address is probed. */
const PROBE_DELAY_MS = 350

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** Swallows a failed clean-up call: there is nothing more to do about it. */
const quietly = (call: () => Promise<unknown>) => void Promise.resolve()
  .then(call)
  .catch(() => undefined)

export function AddMcpServerDialog({ initialUrl = '', initialName = '', onClose }: { initialUrl?: string; initialName?: string; onClose: () => void }) {
  const t = useT()
  const taken = useMcpServers().map((s) => s.slug)
  const [step, setStep] = useState<Step>('address')
  const [url, setUrl] = useState(initialUrl)
  const [name, setName] = useState(initialName)
  // A name typed (or a quick pick's) stays; otherwise the probe names it.
  const nameTouched = useRef(Boolean(initialName))
  const [auth, setAuth] = useState<McpAuthKind>()
  const authTouched = useRef(false)
  const [token, setToken] = useState('')
  const [probe, setProbe] = useState<McpProbeResult | null>(null)
  const [probing, setProbing] = useState(false)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [server, setServer] = useState<HostedMcpServerView | null>(null)
  const saved = useRef<HostedMcpServerView | null>(null)
  const finished = useRef(false)
  const [access, setAccess] = useState<McpAccess>('ask')
  const [ticked, setTicked] = useState<Set<string>>(() => new Set())

  const keep = (s: HostedMcpServerView | null) => {
    saved.current = s
    setServer(s)
  }
  const signIn = useMcpSignIn((s) => {
    keep(s)
    setStep('access')
  })

  const normal = normalizeMcpUrl(url)
  const target = 'url' in normal ? normal.url : ''
  useEffect(() => {
    setProbe(null)
    setProbing(Boolean(target))
    if (!target) return
    let live = true
    const timer = setTimeout(() => {
      api.probeMcpServer(target).then(
        (r) => {
          if (!live) return
          setProbing(false)
          setProbe(r)
          if (!r.ok) return
          if (!nameTouched.current) setName(r.suggestedName)
          if (!authTouched.current) setAuth(r.auth)
        },
        (err) => {
          if (!live) return
          setProbing(false)
          setProbe({ ok: false, error: errorText(err) })
        }
      )
    }, PROBE_DELAY_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [target])

  // Leaving before Add (Cancel, Escape, the close button, Settings closing): stop waiting and remove what was saved.
  useEffect(
    () => () => {
      const s = saved.current
      if (!s || finished.current) return
      quietly(() => api.cancelMcpSignIn(s.id))
      quietly(() => api.removeMcpServer(s.id))
    },
    []
  )

  const discard = async () => {
    const s = saved.current
    keep(null)
    if (!s) return
    await signIn.stop(s.id)
    await Promise.resolve(api.removeMcpServer(s.id)).catch(() => undefined)
  }

  const addressError = 'error' in normal && normal.error !== 'empty' ? mcpAddressError(normal.error, t) : probe && !probe.ok ? mcpAddressError(probe.error, t) : undefined
  const ready = Boolean(target) && Boolean(name.trim()) && auth !== undefined && (auth !== 'token' || Boolean(token.trim()))
  const shownName = name.trim() || (probe?.ok ? probe.suggestedName : '')

  const save = async () => {
    if (!ready || busy || !auth) return
    setBusy(true)
    setError(undefined)
    let r: HostedMcpResult
    try {
      r = await api.addMcpServer({ url: target, name: name.trim(), auth, ...(auth === 'token' ? { token: token.trim() } : {}) })
    } catch (err) {
      r = { ok: false, error: errorText(err) }
    }
    setBusy(false)
    if (!r.ok) return setError(r.error)
    keep(r.server)
    if (auth === 'oauth') {
      setStep('signin')
      void signIn.start(r.server.id)
    } else setStep('access')
  }

  const back = async () => {
    await discard()
    setStep('address')
  }

  const finish = async () => {
    if (!server || busy) return
    setBusy(true)
    setError(undefined)
    const r = await attempt(() => api.updateMcpServer(server.id, { access }))
    if (!r?.ok) {
      setBusy(false)
      if (r) setError(r.error)
      return
    }
    if (ticked.size && !(await attempt(async () => (await api.applyMcpServerToRepos(server.id, [...ticked]), true)))) return setBusy(false)
    finished.current = true
    setBusy(false)
    flashSaved()
    showToast(t('integrations.add.added', { name: r.server.name }))
    onClose()
  }

  const at = STEPS.indexOf(step)
  const steps: StepperStep[] = STEPS.map((id, n) => ({ id, label: t(`integrations.mcp.step.${id}`), status: n < at ? 'done' : n === at ? 'current' : 'upcoming' }))

  const footer =
    step === 'address' ? (
      <>
        <span className="set-help int-encrypted">{t('integrations.mcp.add.nothingSent')}</span>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={!ready || busy} icon={busy ? <Spinner size={12} /> : undefined} onClick={() => void save()}>
          {t('integrations.mcp.add.continue')}
        </Button>
      </>
    ) : step === 'signin' ? (
      <>
        <span className="set-help int-encrypted">{t('integrations.mcp.signIn.timeout')}</span>
        <Button onClick={() => void back()}>{t('integrations.mcp.add.back')}</Button>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
      </>
    ) : (
      <>
        <span className="set-help int-encrypted">{server && <AccessCost server={server} access={access} />}</span>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" disabled={busy} icon={busy ? <Spinner size={12} /> : undefined} onClick={() => void finish()}>
          {t('integrations.mcp.add.finish', { name: server?.name ?? '' })}
        </Button>
      </>
    )

  return (
    <Dialog title={t('integrations.mcp.add.title')} size="lg" closeLabel={t('common.close')} onClose={onClose} headerExtra={<McpServersMark size={22} />} footer={footer}>
      <div className="int-form">
        <Stepper label={t('integrations.mcp.add.progress')} statusText={{ done: t('integrations.mcp.step.isDone'), upcoming: t('integrations.mcp.step.isUpcoming') }} steps={steps} />
        {step === 'address' && (
          <>
            <Field label={t('integrations.mcp.add.address')} description={t('integrations.mcp.add.addressHelp')} error={addressError}>
              {(c) => (
                <TextInput
                  {...c}
                  className="wide"
                  mono
                  autoFocus
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="https://mcp.example.com/mcp"
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value)
                    setError(undefined)
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && void save()}
                />
              )}
            </Field>
            {probing && <Spinner size={13} label={t('integrations.mcp.add.probing')} />}
            {probe?.ok && <ProbeFound auth={probe.auth} name={shownName} />}
            <Field label={t('integrations.add.name')} description={t('integrations.mcp.add.nameHelp', { slug: `foreman-${mcpSlug(name || shownName || 'server', taken)}` })}>
              {(c) => (
                <TextInput
                  {...c}
                  className="wide"
                  value={name}
                  onChange={(e) => {
                    nameTouched.current = true
                    setName(e.target.value)
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && void save()}
                />
              )}
            </Field>
            <div className="field">
              <span className="int-label">{t('integrations.mcp.add.authLabel')}</span>
              <div className="int-row wrap">
                <Segmented<McpAuthKind>
                  label={t('integrations.mcp.add.authLabel')}
                  value={auth}
                  onChange={(v) => {
                    authTouched.current = true
                    setAuth(v)
                    setError(undefined)
                  }}
                  options={[
                    { value: 'oauth', label: t('integrations.mcp.auth.oauth') },
                    { value: 'token', label: t('integrations.mcp.auth.token') },
                    { value: 'none', label: t('integrations.mcp.auth.none') }
                  ]}
                />
                {probe?.ok && <span className="set-help">{t('integrations.mcp.add.authFound')}</span>}
              </div>
            </div>
            {auth === 'token' && (
              <Field label={t('integrations.mcp.add.key')} description={t('integrations.mcp.add.keyHelp')}>
                {(c) => <SecretInput control={c} value={token} onChange={setToken} label={t('integrations.mcp.add.key')} onEnter={() => void save()} />}
              </Field>
            )}
            {error && (
              <Callout tone="error" role="alert">
                {mcpAddressError(error, t)}
              </Callout>
            )}
          </>
        )}
        {step === 'signin' && server && <McpSignInWait name={server.name} waiting={signIn.waiting} error={signIn.error} onOpenAgain={() => void signIn.again(server.id)} />}
        {step === 'access' && server && (
          <AccessStep
            server={server}
            access={access}
            onAccess={setAccess}
            ticked={ticked}
            onToggle={(id) => setTicked((prev) => toggled(prev, id))}
            error={error}
          />
        )}
      </div>
    </Dialog>
  )
}

/** What the probe found, in a sentence. */
function ProbeFound({ auth, name }: { auth: McpAuthKind; name: string }) {
  const t = useT()
  return (
    <Callout tone="info" role="status" title={t(`integrations.mcp.found.${auth}`)}>
      {t(`integrations.mcp.found.${auth}Help`, { name })}
    </Callout>
  )
}

/** "Its tool descriptions add about 4.1K tokens to each turn", for the tools the chosen level gives agents. */
function AccessCost({ server, access }: { server: HostedMcpServerView; access: McpAccess }) {
  const t = useT()
  const tokens = mcpAgentTools({ ...server, access }).reduce((n, tool) => n + tool.tokens, 0)
  return <>{tokens ? t('integrations.mcp.add.cost', { tokens: formatCompact(tokens, t.locale) }) : t('integrations.mcp.add.costNone')}</>
}

/** Step 3: who it's signed in as and what it offers, the level, and which repositories get it. */
function AccessStep({
  server,
  access,
  onAccess,
  ticked,
  onToggle,
  error
}: {
  server: HostedMcpServerView
  access: McpAccess
  onAccess: (access: McpAccess) => void
  ticked: Set<string>
  onToggle: (repoId: string) => void
  error?: string
}) {
  const t = useT()
  const reads = server.tools.filter((tool) => tool.readOnly).length
  const changes = server.tools.length - reads
  const who = server.account
    ? t('integrations.mcp.add.signedInAs', { name: server.name, account: server.account })
    : server.auth === 'none'
      ? t('integrations.mcp.add.connected', { name: server.name })
      : t('integrations.mcp.add.signedIn', { name: server.name })
  return (
    <>
      <div className="int-mcp-who">
        <McpMark name={server.name} size={28} />
        <span className="int-mcp-who-text">
          <b>{who}</b>
          <span className="set-help">{t('integrations.mcp.add.offers', { count: server.tools.length })}</span>
        </span>
      </div>
      <div className="field">
        <RadioCards<McpAccess>
          legend={t('integrations.access.label')}
          layout="stack"
          value={access}
          onChange={onAccess}
          options={[
            { value: 'read', label: t('integrations.mcp.access.read'), description: t('integrations.mcp.level.readHelp', { count: reads }) },
            {
              value: 'ask',
              label: (
                <>
                  {t('integrations.mcp.access.ask')} <Tag>{t('integrations.mcp.level.suggested')}</Tag>
                </>
              ),
              description: t('integrations.mcp.level.askHelp', { count: changes })
            },
            { value: 'write', label: t('integrations.mcp.access.write'), description: t('integrations.mcp.level.writeHelp') }
          ]}
        />
        <span className="set-help">{t('integrations.mcp.level.hint', { name: server.name })}</span>
      </div>
      <div className="field">
        <span className="int-label">{t('integrations.mcp.add.useIn')}</span>
        <McpRepoChecklist ticked={ticked} onToggle={onToggle} />
        <span className="set-help">{t('integrations.mcp.add.useInHelp')}</span>
      </div>
      {error && (
        <Callout tone="error" role="alert">
          {mcpAddressError(error, t)}
        </Callout>
      )}
    </>
  )
}
