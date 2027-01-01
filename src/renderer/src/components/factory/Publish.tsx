// Publishing, inside the Pull request page (mock 18 A): turn it on for the app (creating the repository when asked), read
// the dry run, push exactly that plan after a confirmation, and follow the draft pull request. Foreman never merges. The
// plan the confirmation shows is taken when it opens, so one that changed underneath is refused, never pushed unread.
import { ExternalLink } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { FactoryPublishView } from '../../../../shared/factoryActions'
import { publishCommand, publishDryRunCommand, shellWord, type FactoryOrderView } from '../../../../shared/factoryView'
import { useT } from '../../i18n'
import { api, attempt, useStore } from '../../store'
import { Button, Callout, Card, Disclosure, Field, RadioList, Select, Spinner, Tag, TextInput } from '../../ui'
import { act, Confirm, ElsewhereNote, Refused, useCanAct } from './act'
import { CopyCommand } from './CopyCommand'
import { DiscardDialog } from './DiscardDialog'
import { SendBackDialog } from './SendBackDialog'
import '../../styles/factory.css'

type Plan = NonNullable<FactoryPublishView['plan']>
type Refusal = { kind: 'plan' | 'running' | 'pushed' | 'other'; message: string; was: string; now?: string }

export function PublishPanel({ appId, appName, order }: { appId: string; appName: string; order: FactoryOrderView }) {
  const t = useT()
  const canAct = useCanAct()
  const factory = useStore((s) => s.factory)
  const [view, setView] = useState<FactoryPublishView | null>(null)
  // Why the dry run couldn't be read (main's words), instead of a spinner that never ends.
  const [failed, setFailed] = useState<string | null>(null)
  const [again, setAgain] = useState(0)
  const reload = useCallback(() => setAgain((n) => n + 1), [])
  useEffect(() => {
    if (!canAct) return
    let live = true
    api
      .factoryPublishView({ appId, orderId: order.id })
      .then((v) => {
        if (!live) return
        setView(v ?? null)
        setFailed(null)
      })
      .catch((err: unknown) => {
        if (live) setFailed(err instanceof Error ? err.message : String(err))
      })
    return () => {
      live = false
    }
  }, [canAct, appId, order.id, factory, again])

  if (!canAct)
    return (
      <div className="factory-pr-decide">
        <ElsewhereNote />
        <CopyCommand command={publishDryRunCommand(order.ref)} forRef={t('factory.pr.copy.dryRun', { ref: order.ref })} />
      </div>
    )
  if (!view)
    return failed ? (
      <Callout tone="warn" role="alert">
        {failed}
      </Callout>
    ) : (
      <Spinner label={t('factory.publish.loading')} />
    )
  // What was pushed, until the line verifies another commit (sent back and built again): then its plan, to push the update.
  const current = Boolean(view.published?.url) && (!view.plan || view.plan.commit === view.published?.head)
  return (
    <div className="factory-pr-decide">
      {current && view.published ? (
        <Published appId={appId} order={order} published={view.published} />
      ) : !view.publishing.on ? (
        <TurnOn appId={appId} appName={appName} view={view} reload={reload} />
      ) : (
        <PlanView appId={appId} appName={appName} order={order} view={view} reload={reload} />
      )}
    </div>
  )
}

/** gh publishes only as its active account: said, with the switch, when it is another one. */
function AccountCheck({ view, account, reload }: { view: FactoryPublishView; account: string; reload: () => void }) {
  const t = useT()
  const [asking, setAsking] = useState(false)
  const active = view.accounts.find((a) => a.active)?.login
  if (!account || active?.toLowerCase() === account.toLowerCase()) return null
  const known = view.accounts.some((a) => a.login === account)
  return (
    <>
      <Callout tone="warn" actions={known ? <Button size="sm" onClick={() => setAsking(true)}>{t('factory.publish.switch', { account })}</Button> : undefined}>
        {t('factory.publish.otherAccount', { active: active ?? t('factory.none'), account })}
      </Callout>
      {asking && (
        <Confirm
          title={t('factory.publish.switchTitle', { account })}
          confirmLabel={t('factory.publish.switch', { account })}
          command={`gh auth switch --user ${account}`}
          onClose={() => setAsking(false)}
          onConfirm={async () => {
            await act({ kind: 'gh-switch', account })
            setAsking(false)
            reload()
          }}
        >
          <p>{t('factory.publish.switchBody', { account })}</p>
        </Confirm>
      )}
    </>
  )
}

function TurnOn({ appId, appName, view, reload }: { appId: string; appName: string; view: FactoryPublishView; reload: () => void }) {
  const t = useT()
  const [mode, setMode] = useState<'existing' | 'create'>('existing')
  const [repo, setRepo] = useState(view.publishing.repo ?? '')
  const [picked, setPicked] = useState<string | null>(null)
  const account = picked ?? view.publishing.account ?? view.accounts.find((a) => a.active)?.login ?? view.accounts[0]?.login ?? ''
  const [asking, setAsking] = useState<{ repo: string; account: string; create: boolean } | null>(null)
  const name = repo.trim()
  const active = view.accounts.some((a) => a.active && a.login.toLowerCase() === account.toLowerCase())
  const ready = /^[^/\s]+\/[^/\s]+$/.test(name) && account !== '' && (mode === 'existing' || (Boolean(view.firstCommit) && active))
  const command = `foreman factory publishing on ${shellWord(appName)} --repo ${shellWord(name || 'owner/name')} --account ${account || 'login'}`
  return (
    <Card className="factory-setup-card">
      <div className="factory-floor-head">
        <h4 className="factory-subheading">{t('factory.publish.turnOn.heading', { app: appName })}</h4>
        <Tag>{t('factory.publish.off')}</Tag>
        <CopyCommand command={command} forRef={t('factory.publish.turnOn.heading', { app: appName })} />
      </div>
      <p className="faint small">{t('factory.publish.turnOn.intro')}</p>
      {view.publishing.why && view.publishing.repo && <p className="faint small">{view.publishing.why}</p>}
      <RadioList<'existing' | 'create'>
        legend={t('factory.publish.repository')}
        value={mode}
        onChange={setMode}
        options={[
          { value: 'existing', label: t('factory.publish.existing') },
          { value: 'create', label: t('factory.publish.create'), ...(view.firstCommit ? {} : { disabled: true, reason: t('factory.publish.noCommit') }) }
        ]}
      />
      <Field label={t('factory.publish.repo')} description={t('factory.publish.repoHelp')}>
        {(c) => <TextInput {...c} mono value={repo} onChange={(e) => setRepo(e.target.value)} />}
      </Field>
      <Field label={t('factory.publish.account')} description={t('factory.publish.accountHelp')}>
        {(c) => (
          <Select
            {...c}
            value={account}
            options={view.accounts.map((a) => ({ value: a.login, label: a.active ? t('factory.publish.activeAccount', { account: a.login }) : a.login }))}
            onChange={setPicked}
          />
        )}
      </Field>
      {view.accounts.length === 0 && <Callout tone="warn">{t('factory.publish.noAccounts')}</Callout>}
      <AccountCheck view={view} account={account} reload={reload} />
      {mode === 'create' && view.firstCommit && <Callout tone="info">{t('factory.publish.mainNote', { commit: view.firstCommit.slice(0, 7) })}</Callout>}
      <div className="factory-setup-row">
        <Button variant="primary" disabled={!ready} onClick={() => setAsking({ repo: name, account, create: mode === 'create' })}>
          {t('factory.publish.turnOn.button')}
        </Button>
      </div>
      <p className="faint small">{t('factory.publish.workflows')}</p>
      {asking && (
        <Confirm
          title={t('factory.publish.turnOn.title', { app: appName })}
          confirmLabel={t(asking.create ? 'factory.publish.turnOn.createConfirm' : 'factory.publish.turnOn.confirm')}
          command={asking.create ? undefined : command}
          onClose={() => setAsking(null)}
          onConfirm={async () => {
            await act({ kind: 'publishing-on', appId, repo: asking.repo, account: asking.account, ...(asking.create ? { create: true } : {}) })
            setAsking(null)
            reload()
          }}
        >
          <ul className="factory-list">
            {asking.create && (
              <>
                <li>{t('factory.publish.turnOn.creates', { repo: asking.repo, account: asking.account })}</li>
                <li>{t('factory.publish.turnOn.main', { commit: view.firstCommit?.slice(0, 7) ?? '' })}</li>
              </>
            )}
            {!asking.create && <li>{t('factory.publish.turnOn.uses', { repo: asking.repo, account: asking.account })}</li>}
            <li>{t('factory.publish.turnOn.onlyFactory')}</li>
            <li>{t('factory.publish.turnOn.halt')}</li>
          </ul>
          <Callout tone="warn">{t('factory.publish.workflows')}</Callout>
        </Confirm>
      )}
    </Card>
  )
}

function PlanView({ appId, appName, order, view, reload }: { appId: string; appName: string; order: FactoryOrderView; view: FactoryPublishView; reload: () => void }) {
  const t = useT()
  const [asking, setAsking] = useState<Plan | null>(null)
  const [refused, setRefused] = useState<Refusal | null>(null)
  const [turningOff, setTurningOff] = useState(false)
  const [sendingBack, setSendingBack] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const { plan, publishing } = view
  const account = publishing.account ?? ''
  const push = async () => {
    if (!asking) return
    const result = await act({ kind: 'publish', appId, orderId: order.id, planHash: asking.hash }, { quiet: true })
    setAsking(null)
    reload()
    if (!result || result.ok) return
    const kind = result.refusal === 'plan-changed' ? 'plan' : result.refusal === 'station-running' ? 'running' : result.refusal === 'pushed' ? 'pushed' : 'other'
    setRefused({ kind, message: result.message, was: asking.hash, now: result.hash })
  }
  const short = (h: string) => h.slice(0, 12)
  return (
    <>
      <div className="factory-setup-row">
        <span>{t('factory.publish.onTo', { repo: publishing.repo ?? '', account })}</span>
        <Button size="sm" onClick={() => setTurningOff(true)}>
          {t('factory.publish.turnOff')}
        </Button>
      </div>
      <AccountCheck view={view} account={account} reload={reload} />
      {view.stationRunning && <Callout tone="warn">{t('factory.publish.running', { app: appName })}</Callout>}
      {plan ? (
        <>
          <div className="factory-floor-head">
            <h4 className="factory-subheading">{t('factory.publish.will')}</h4>
            <span className="faint small">{t('factory.publish.dry')}</span>
            <CopyCommand command={publishDryRunCommand(order.ref)} forRef={t('factory.pr.copy.dryRun', { ref: order.ref })} />
          </div>
          <dl className="factory-facts">
            <dt>{t('factory.publish.repository')}</dt>
            <dd>{t('factory.publish.repoAs', { repo: plan.repo, account: plan.account })}</dd>
            <dt>{t('factory.publish.branch')}</dt>
            <dd>
              <span className="mono">{plan.branch}</span> {plan.isNew && <Tag>{t('factory.packet.kind.new')}</Tag>}
            </dd>
            <dt>{t('factory.publish.commit')}</dt>
            <dd className="mono factory-hash">{plan.commit}</dd>
            <dt>{t('factory.publish.pr')}</dt>
            <dd>{t('factory.publish.prValue', { title: plan.title, base: plan.base })}</dd>
            <dt>{t('factory.publish.files')}</dt>
            <dd>
              <Disclosure label={t('factory.publish.fileCount', { count: plan.files.length })}>
                <ul className="factory-list mono small">
                  {plan.files.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              </Disclosure>
            </dd>
            <dt>{t('factory.publish.body')}</dt>
            <dd>
              <Disclosure label={t('factory.publish.showBody')}>
                <pre className="mono small factory-prewrap">{plan.body}</pre>
              </Disclosure>
            </dd>
            <dt>{t('factory.publish.planHash')}</dt>
            <dd className="mono factory-hash" data-testid="plan-hash">
              {plan.hash}
            </dd>
          </dl>
        </>
      ) : (
        <Callout tone="warn" title={t('factory.publish.blocked')}>
          <ul className="factory-list">
            {view.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </Callout>
      )}
      <div className="factory-setup-row">
        <Button variant="primary" disabled={!plan || view.stationRunning} onClick={() => plan && setAsking(plan)}>
          {t('factory.publish.push')}
        </Button>
        <Button onClick={() => setSendingBack(true)}>{t('factory.decision.sendBack')}</Button>
        {/* A done work order can't be taken off the line (main refuses it): it is sent back, or left unpublished. */}
        {order.status !== 'done' && <Button onClick={() => setDiscarding(true)}>{t('factory.discard.button')}</Button>}
        {plan && <CopyCommand command={publishCommand(order.ref, plan.hash)} forRef={t('factory.pr.copy.publish', { ref: order.ref })} />}
      </div>
      <p className="faint small">{t('factory.publish.neverMerges')}</p>

      {asking && (
        <Confirm
          title={t('factory.publish.confirmTitle')}
          confirmLabel={t('factory.publish.confirm')}
          command={publishCommand(order.ref, asking.hash)}
          onClose={() => setAsking(null)}
          onConfirm={push}
        >
          <ul className="factory-list">
            <li>{t('factory.publish.confirmPush', { commit: short(asking.commit), repo: asking.repo, branch: asking.branch })}</li>
            <li>{t('factory.publish.confirmPr', { base: asking.base, title: asking.title })}</li>
            <li>{t('factory.publish.confirmAccount', { account: asking.account })}</li>
            <li>{t('factory.publish.confirmExactly', { hash: short(asking.hash) })}</li>
          </ul>
          <p className="faint small">{t('factory.publish.neverMerges')}</p>
        </Confirm>
      )}
      {refused && (
        <Refused
          title={t('factory.publish.confirmTitle')}
          heading={t(refused.kind === 'plan' ? 'factory.publish.changed' : refused.kind === 'pushed' ? 'factory.publish.pushedOnly' : 'factory.publish.nothing')}
          action={refused.kind === 'plan' ? t('factory.publish.showNew') : undefined}
          onAction={() => setRefused(null)}
          onClose={() => setRefused(null)}
        >
          {refused.kind === 'plan' ? t('factory.publish.changedBody', { was: short(refused.was) }) : refused.kind === 'running' ? t('factory.publish.running', { app: appName }) : refused.message}
        </Refused>
      )}
      {turningOff && (
        <Confirm
          title={t('factory.publish.offTitle', { app: appName })}
          confirmLabel={t('factory.publish.offConfirm')}
          command={`foreman factory publishing off ${shellWord(appName)}`}
          onClose={() => setTurningOff(false)}
          onConfirm={async () => {
            await act({ kind: 'publishing-off', appId })
            setTurningOff(false)
            reload()
          }}
        >
          <p>{t('factory.publish.offBody')}</p>
        </Confirm>
      )}
      {sendingBack && <SendBackDialog appId={appId} orderId={order.id} name={order.ref} to={t('factory.station.build')} onClose={() => setSendingBack(false)} />}
      {discarding && <DiscardDialog appId={appId} orderId={order.id} name={order.ref} onClose={() => setDiscarding(false)} />}
    </>
  )
}

function Published({ appId, order, published }: { appId: string; order: FactoryOrderView; published: NonNullable<FactoryPublishView['published']> }) {
  const t = useT()
  const [checks, setChecks] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const url = published.url as string
  return (
    <>
      <Callout tone="info" title={t('factory.publish.opened')}>
        <p className="mono small factory-hash">{url}</p>
        <p>{t('factory.publish.pushed', { commit: published.head.slice(0, 7) })}</p>
        <p>{t('factory.publish.neverMerges')}</p>
      </Callout>
      <div className="factory-setup-row">
        <Button icon={<ExternalLink size={13} />} onClick={() => void attempt(() => api.openExternal(url))}>
          {t('factory.publish.openGithub')}
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void act({ kind: 'ci-receipt', appId, orderId: order.id }).then((r) => {
              setBusy(false)
              if (r?.ok) setChecks(r.text)
            })
          }}
        >
          {t('factory.publish.checks')}
        </Button>
        <CopyCommand command={`foreman factory ci-receipt ${order.ref}`} forRef={order.ref} />
      </div>
      {/* GitHub's checks as the CLI words them, in English like its output. */}
      {checks && <pre className="mono small factory-prewrap">{checks}</pre>}
    </>
  )
}
