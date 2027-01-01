// First-time setup as a page of the Factory screen (mock 14 A): turn it on, where agents run, the Claude token and the
// check, on one page. It stays until setup has passed once, then opens from Setup in the title bar.
import { useState } from 'react'
import type { FactorySetupStatus } from '../../../../shared/factoryActions'
import { FACTORY_RUNNERS, type FactoryRunner } from '../../../../shared/factoryRunner'
import type { PlainKey } from '../../../../shared/i18n'
import { formatDate, formatClock } from '../../../../shared/i18n/time'
import { useLocale, useT } from '../../i18n'
import { useStore } from '../../store'
import { saveSettings } from '../settings/controls'
import { Button, Card, Field, LinkButton, RadioCards, Spinner, Status, Stepper, Switch, Tag, TextInput, type StepperStatus, type TagTone } from '../../ui'
import { LoginTerminal } from '../settings/LoginTerminal'
import { act, Confirm } from './act'
import { CopyCommand } from './CopyCommand'
import { RunnerConfirm } from './RunnerConfirm'
import '../../styles/factory.css'

const SEAL: Record<FactoryRunner, { tone: TagTone; word: PlainKey; help: PlainKey }> = {
  docker: { tone: 'ok', word: 'factory.setupPage.sealed', help: 'factory.setupPage.docker' },
  wsl: { tone: 'info', word: 'factory.setupPage.partly', help: 'factory.setupPage.wslHelp' },
  host: { tone: 'warn', word: 'factory.setupPage.unsealed', help: 'factory.setupPage.host' }
}

export function FactorySetup({ status, reload, onDone }: { status: FactorySetupStatus; reload: () => void; onDone?: () => void }) {
  const t = useT()
  const flows = useStore((s) => Boolean(s.snapshot?.settings.flows))
  const [runner, setRunner] = useState<FactoryRunner | null>(null)
  const [wsl, setWsl] = useState(false)
  const needsToken = status.defaultRunner !== 'host' || status.check.runners.some((r) => r !== 'host')
  const steps = [
    { id: 'on', done: flows, label: t('factory.setupPage.step.on') },
    { id: 'runner', done: flows, label: t('factory.setupPage.step.runner') },
    { id: 'token', done: !needsToken || Boolean(status.key), label: t('factory.setupPage.step.token') },
    { id: 'check', done: status.check.passed, label: t('factory.setupPage.step.check') }
  ]
  const current = steps.findIndex((s) => !s.done)
  const run = async (action: Parameters<typeof act>[0]) => {
    const result = await act(action)
    reload()
    return result
  }
  return (
    <section className="factory-section factory-setup" aria-labelledby="factory-setup">
      <div className="factory-floor-head">
        <h2 id="factory-setup" className="factory-heading">
          {t('factory.setupPage.heading')}
        </h2>
        <Tag>{t('factory.setupPage.experimental')}</Tag>
        {onDone && (
          <Button size="sm" onClick={onDone}>
            {t('common.done')}
          </Button>
        )}
      </div>
      <p className="faint small">{t('factory.setupPage.intro')}</p>
      <Stepper
        label={t('factory.setupPage.steps')}
        statusText={{ done: t('factory.status.done'), upcoming: t('factory.status.upcoming') }}
        steps={steps.map((s, i) => ({ id: s.id, label: s.label, status: (s.done ? 'done' : i === current ? 'current' : 'upcoming') as StepperStatus }))}
      />

      <Card className="factory-setup-card">
        <div className="factory-floor-head">
          <h3 className="factory-subheading">{t('factory.setupPage.on.heading')}</h3>
          <Switch label={t('factory.setupPage.on.switch')} checked={flows} onChange={(next) => void saveSettings({ flows: next })} />
        </div>
        <p className="faint small">{t('factory.setupPage.on.help')}</p>
      </Card>

      <Card className="factory-setup-card">
        <h3 className="factory-subheading">{t('factory.setupPage.runner.heading')}</h3>
        <RadioCards<FactoryRunner>
          legend={t('factory.setupPage.runner.legend')}
          layout="stack"
          value={status.defaultRunner}
          // Leaving the sealed box asks first; coming back to it doesn't.
          onChange={(next) => (next === 'docker' ? void run({ kind: 'runner', runner: next }) : setRunner(next))}
          options={FACTORY_RUNNERS.map((r) => ({
            value: r,
            label: (
              <>
                {t(`factory.runner.name.${r}`)} <Tag tone={SEAL[r].tone}>{t(SEAL[r].word)}</Tag>
                {r === 'docker' && <Tag>{t('factory.questions.recommended')}</Tag>}
              </>
            ),
            description: t(SEAL[r].help),
            ...(r === 'wsl' && status.wslUnavailable ? { disabled: true, reason: status.wslUnavailable } : {})
          }))}
        />
        {!status.wslUnavailable && (
          <div className="factory-setup-row">
            <Button size="sm" disabled={status.demo || status.wsl.running} onClick={() => setWsl(true)}>
              {t('factory.wsl.setup')}
            </Button>
            {status.wsl.running && <Spinner label={t('factory.wsl.running')} />}
            {status.wsl.running && status.check.line && <span className="mono small faint">{status.check.line}</span>}
          </div>
        )}
        {status.wsl.steps.length > 0 && <Checks items={status.wsl.steps} />}
      </Card>

      <TokenCard status={status} needed={needsToken} run={run} />

      <Card className="factory-setup-card">
        <CheckHead status={status} />
        <p className="faint small">{t('factory.setupPage.check.help')}</p>
        {status.check.error && <p className="small">{status.check.error}</p>}
        {status.check.items.length > 0 && <Checks items={status.check.items} />}
        {status.check.running && (
          <div className="factory-setup-row">
            <Spinner label={t('factory.check.running')} />
            {status.check.line && <span className="mono small faint">{status.check.line}</span>}
          </div>
        )}
        <div className="factory-setup-row">
          <Button variant={onDone ? 'default' : 'primary'} disabled={!flows || status.check.running} onClick={() => void run({ kind: 'check' })}>
            {t(status.check.items.length > 0 ? 'factory.check.again' : 'factory.check.run')}
          </Button>
          <span className="faint small">{t('factory.setupPage.check.restart')}</span>
          <CopyCommand command="foreman factory doctor" forRef={t('factory.setupPage.step.check')} />
        </div>
      </Card>

      {/* Where the steps end, as well as beside the heading: a long page hides the one at the top. */}
      {onDone && (
        <div className="factory-setup-row">
          <Button variant="primary" onClick={onDone}>
            {t('common.done')}
          </Button>
        </div>
      )}

      {runner && (
        <RunnerConfirm
          runner={runner}
          command={`foreman factory runner --default ${runner}${runner === 'host' ? ' --i-accept-no-sandbox' : ''}`}
          onClose={() => setRunner(null)}
          onConfirm={async (acceptNoSandbox) => {
            await run({ kind: 'runner', runner, acceptNoSandbox })
            setRunner(null)
          }}
        />
      )}
      {wsl && (
        <Confirm
          title={t('factory.wsl.confirmTitle')}
          confirmLabel={t('factory.wsl.confirm')}
          command="foreman factory runner wsl-setup"
          onClose={() => setWsl(false)}
          onConfirm={() => {
            setWsl(false)
            void run({ kind: 'wsl-setup' })
          }}
        >
          <p>{t('factory.wsl.confirmBody')}</p>
        </Confirm>
      )}
    </section>
  )
}

/** The check's state in words, with when it last passed. */
export function CheckHead({ status, compact }: { status: FactorySetupStatus; compact?: boolean }) {
  const t = useT()
  const locale = useLocale()
  const { running, passed, items, at } = status.check
  const failed = items.some((i) => i.status === 'problem')
  return (
    <div className="factory-floor-head">
      {!compact && <h3 className="factory-subheading">{t('factory.setupPage.check.heading')}</h3>}
      {running ? (
        <Status tone="info" busy label={t('factory.check.running')} />
      ) : passed ? (
        <Status tone="ok" label={at ? t('factory.check.checkedAt', { time: formatClock(at, locale) }) : t('factory.check.checked')} />
      ) : failed ? (
        <Status tone="error" label={t('factory.check.failed')} />
      ) : (
        <Status tone="off" label={t('factory.check.not')} />
      )}
    </div>
  )
}

/** One check per row: its name, Passed or Failed in words, and what to do about a failure. */
function Checks({ items }: { items: FactorySetupStatus['check']['items'] }) {
  const t = useT()
  return (
    <ul className="factory-checks">
      {items.map((i) => (
        <li key={i.name}>
          <span className="mono small">{i.name}</span>
          <Status tone={i.status === 'ok' ? 'ok' : i.status === 'problem' ? 'error' : 'info'} label={t(i.status === 'ok' ? 'factory.pr.outcome.passed' : i.status === 'problem' ? 'factory.pr.outcome.failed' : 'factory.check.note')} />
          {/* The doctor's own words, in English like the CLI's output. */}
          <span className="faint small">
            {i.detail}
            {i.status === 'problem' && i.fix ? `. ${i.fix}` : ''}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** The token: pasted once, saved after a confirmation, and never shown again. */
function TokenCard({ status, needed, run }: { status: FactorySetupStatus; needed: boolean; run: (action: Parameters<typeof act>[0]) => Promise<Awaited<ReturnType<typeof act>>> }) {
  const t = useT()
  const locale = useLocale()
  const [editing, setEditing] = useState(false)
  const [api, setApi] = useState(false)
  const [value, setValue] = useState('')
  const [cap, setCap] = useState('50')
  const [asking, setAsking] = useState<'save' | 'clear' | null>(null)
  const key = status.key
  const capUsd = Number(cap)
  const ready = value.trim().length > 0 && (!api || (Number.isFinite(capUsd) && capUsd > 0))
  const close = () => {
    setEditing(false)
    setValue('')
    setAsking(null)
  }
  return (
    <Card className="factory-setup-card">
      <div className="factory-floor-head">
        <h3 className="factory-subheading">{t('factory.setupPage.token.heading')}</h3>
        {key ? (
          <Status tone="ok" label={t(key.mode === 'subscription' ? 'factory.token.setSubscription' : 'factory.token.setApi', { date: formatDate(key.setAt, locale) })} />
        ) : (
          <Status tone={needed ? 'warn' : 'off'} label={t(needed ? 'factory.token.not' : 'factory.token.notNeeded')} />
        )}
      </div>
      <p className="faint small">{t(needed ? 'factory.token.help' : 'factory.token.hostHelp')}</p>
      {key && !editing ? (
        <div className="factory-setup-row">
          <Button size="sm" disabled={!status.flows} onClick={() => setEditing(true)}>
            {t('factory.token.replace')}
          </Button>
          <Button size="sm" disabled={!status.flows} onClick={() => setAsking('clear')}>
            {t('factory.token.remove')}
          </Button>
        </div>
      ) : !needed && !editing ? null : (
        // On this computer the agent uses your own login: no token to paste until a runner that needs one is chosen.
        <>
          {!api && (
            <LoginTerminal
              command="claude-setup-token"
              commandLabel="claude setup-token"
              buttonLabel={t('cloud.claude.token.run')}
              onDone={() => undefined}
            />
          )}
          <Field label={t(api ? 'factory.token.apiField' : 'cloud.claude.token.fieldLabel')} description={t('factory.token.paste')}>
            {(c) => <TextInput {...c} type="password" mono autoComplete="off" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)} />}
          </Field>
          {api && (
            <Field label={t('factory.token.cap')} description={t('factory.token.capHelp')}>
              {(c) => <TextInput {...c} inputMode="numeric" width={140} value={cap} onChange={(e) => setCap(e.target.value)} />}
            </Field>
          )}
          <div className="factory-setup-row">
            <Button size="sm" variant="primary" disabled={!status.flows || status.demo || !ready} onClick={() => setAsking('save')}>
              {t('factory.token.save')}
            </Button>
            {editing && (
              <Button size="sm" onClick={close}>
                {t('common.cancel')}
              </Button>
            )}
            <LinkButton size="sm" onClick={() => (setApi(!api), setValue(''))}>
              {t(api ? 'factory.token.useSubscription' : 'factory.token.useApi')}
            </LinkButton>
            <CopyCommand command={api ? 'foreman factory key set --api --cap 50 --stdin' : 'claude setup-token | foreman factory key set --stdin'} forRef={t('factory.setupPage.step.token')} />
          </div>
        </>
      )}
      {asking === 'save' && (
        <Confirm
          title={t('factory.token.confirmTitle')}
          confirmLabel={t('factory.token.confirm')}
          onClose={() => setAsking(null)}
          onConfirm={async () => {
            const result = await run({ kind: 'key-set', key: value.trim(), ...(api ? { capUsd } : {}) })
            if (result?.ok) close()
            else setAsking(null)
          }}
        >
          <p>{t('factory.token.confirmBody')}</p>
          <ul className="factory-list">
            <li>{t('factory.token.docker')}</li>
            <li>{t('factory.token.wsl')}</li>
            <li>{t(api ? 'factory.token.apiCost' : 'factory.token.subscriptionCost')}</li>
          </ul>
        </Confirm>
      )}
      {asking === 'clear' && (
        <Confirm
          title={t('factory.token.removeTitle')}
          confirmLabel={t('factory.token.remove')}
          danger
          command="foreman factory key clear"
          onClose={() => setAsking(null)}
          onConfirm={async () => {
            await run({ kind: 'key-clear' })
            close()
          }}
        >
          <p>{t('factory.token.removeBody')}</p>
        </Confirm>
      )}
    </Card>
  )
}
