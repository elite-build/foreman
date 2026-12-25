// An adopted repository on the App tab: what was copied, its factory profile to confirm by editing the TOML (mock 21 B),
// its Baseline (mock 22 A) and the request that starts Shape. Each action is the CLI's own method, with the command beside
// it; away from the factory's computer it only reads.
import { useEffect, useState } from 'react'
import type { FactoryProfileCheck } from '../../../../shared/factoryActions'
import { baselineCommand, profileCommand, quarantineCommand, requestCommand, type FactoryAppView, type FactoryBaselineView, type FactoryRepoView } from '../../../../shared/factoryView'
import { formatBytes } from '../../../../shared/handOff'
import type { PlainKey } from '../../../../shared/i18n'
import type { TestOutcome } from '../../../../shared/factory'
import { useT } from '../../i18n'
import { api } from '../../store'
import { Button, Callout, Checkbox, CodeEditor, Disclosure, Field, Spinner, Status, type StatusTone, Tag, TextArea, TextInput } from '../../ui'
import { act, Confirm, ElsewhereNote, useCanAct } from './act'
import { CopyCommand } from './CopyCommand'
import '../../styles/factory.css'

const CHECK: Record<TestOutcome, { tone: StatusTone; word: PlainKey }> = {
  passed: { tone: 'ok', word: 'factory.pr.check.passed' },
  failed: { tone: 'error', word: 'factory.pr.check.failed' },
  skipped: { tone: 'warn', word: 'factory.pr.check.skipped' },
  neutral: { tone: 'warn', word: 'factory.pr.check.neutral' }
}

function Profile({ view, repo }: { view: FactoryAppView; repo: FactoryRepoView }) {
  const t = useT()
  const canAct = useCanAct()
  const { app } = view
  const waiting = app.station === 'confirm' && app.status === 'waiting'
  const [editing, setEditing] = useState(false)
  // Null until edited, so a refetch updates the text shown but never overwrites what is being typed.
  const [typed, setTyped] = useState<string | null>(null)
  const text = typed ?? repo.profile ?? ''
  const pending = repo.pending === true && !waiting
  // A newer text waits to be confirmed: a finished line takes it as it stands.
  const open = canAct && (waiting || editing || (pending && app.status === 'done'))
  const [checked, setChecked] = useState<{ text: string; result: FactoryProfileCheck } | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open || !text) return
    let live = true
    const timer = setTimeout(() => {
      api
        .factoryProfileCheck({ appId: app.id, toml: text })
        .then((result) => {
          if (live && result) setChecked({ text, result })
        })
        .catch(() => undefined)
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [app.id, text, open])

  if (repo.profile === undefined) return null
  // Only what was said about exactly this text.
  const result = checked?.text === text ? checked.result : null
  const hash = result?.hash
  const confirm = async () => {
    if (!hash) return
    setBusy(true)
    setRefused(null)
    const done = await act({ kind: 'profile-confirm', appId: app.id, toml: text, hash }, { quiet: true })
    setBusy(false)
    if (done?.ok) {
      setEditing(false)
      setTyped(null)
    } else if (done) setRefused(done.message)
  }

  return (
    <section className="factory-section" aria-labelledby="factory-profile">
      <div className="factory-order-head">
        <h3 id="factory-profile" className="factory-subheading">
          {t('factory.profile.heading')}
        </h3>
        {repo.confirmed && !waiting && !pending && <Status tone="ok" label={t('factory.profile.confirmed')} />}
        {pending && <Status tone="warn" label={t('factory.profile.pending')} />}
        {/* The hash the line runs on, which a newer text doesn't change until it is confirmed. */}
        {repo.confirmed && !waiting && <Tag mono>{repo.confirmed.slice(0, 12)}</Tag>}
        {canAct && !open && !waiting && app.status === 'done' && (
          <Button size="sm" onClick={() => setEditing(true)}>
            {t('factory.profile.edit')}
          </Button>
        )}
      </div>
      {!open ? (
        <>
          <Disclosure label={t('factory.profile.show')}>
            <CodeEditor readOnly aria-label={t('factory.profile.editor')} value={repo.profile} rows={16} />
          </Disclosure>
          {waiting && <ElsewhereNote />}
        </>
      ) : (
        <>
          <p className="faint small">{t('factory.profile.intro')}</p>
          <CodeEditor aria-label={t('factory.profile.editor')} value={text} onChange={setTyped} rows={18} />
          {!result ? (
            <Spinner label={t('factory.profile.checking')} />
          ) : result.problems.length ? (
            <Callout tone="error" role="alert" title={t('factory.profile.problems')}>
              {/* The schema's own words, `<key>: <message>`, in English like the CLI's output. */}
              <ul className="factory-list mono">
                {result.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </Callout>
          ) : (
            <Status tone="ok" label={t('factory.profile.valid')} />
          )}
          {result && result.unprotected.length > 0 && (
            <Callout tone="warn" title={t('factory.profile.unprotected')}>
              <p>{t('factory.profile.unprotectedHelp')}</p>
              <ul className="factory-list mono">
                {result.unprotected.map((g) => (
                  <li key={g}>{g}</li>
                ))}
              </ul>
            </Callout>
          )}
          {refused && (
            <Callout tone="warn" role="alert">
              {refused}
            </Callout>
          )}
          {hash && (
            <dl className="factory-facts">
              <dt>{t('factory.profile.hash')}</dt>
              <dd className="mono factory-hash">{hash}</dd>
            </dl>
          )}
          <div className="factory-setup-row">
            <Button variant="primary" disabled={!hash || busy} onClick={() => void confirm()}>
              {t('factory.profile.confirm')}
            </Button>
            {(typed !== null || editing) && (
              <Button
                onClick={() => {
                  setTyped(null)
                  setEditing(false)
                }}
              >
                {t('factory.profile.reset')}
              </Button>
            )}
            {hash && <CopyCommand command={profileCommand(app.name, hash, typed !== null && typed !== repo.profile)} forRef={t('factory.profile.copyFor')} />}
          </div>
        </>
      )}
    </section>
  )
}

function SetAside({ app, tests, onClose }: { app: FactoryAppView['app']; tests: string[]; onClose: () => void }) {
  const t = useT()
  const [when, setWhen] = useState('')
  return (
    <Confirm
      title={t('factory.baseline.setAsideTitle')}
      confirmLabel={t('factory.baseline.setAsideConfirm')}
      disabled={!when.trim()}
      command={quarantineCommand(app.name, tests, when)}
      forRef={t('factory.baseline.copyAside')}
      onClose={onClose}
      onConfirm={async () => {
        const done = await act({ kind: 'quarantine', appId: app.id, tests, reopenWhen: when.trim() })
        if (done?.ok) onClose()
      }}
    >
      <p>{t('factory.baseline.redHelp')}</p>
      <ul className="factory-list mono">
        {tests.map((test) => (
          <li key={test}>{test}</li>
        ))}
      </ul>
      <Field label={t('factory.baseline.reopenWhen')}>{(c) => <TextInput {...c} autoFocus value={when} onChange={(e) => setWhen(e.target.value)} />}</Field>
    </Confirm>
  )
}

function Baseline({ view, repo }: { view: FactoryAppView; repo: FactoryRepoView }) {
  const t = useT()
  const canAct = useCanAct()
  const { app } = view
  const running = app.station === 'baseline' && app.status === 'running'
  const report: FactoryBaselineView | undefined = repo.baseline
  const [picked, setPicked] = useState<string[]>([])
  const [asking, setAsking] = useState(false)
  // Only what is still red and not set aside.
  const chosen = picked.filter((id) => report?.red.some((r) => r.id === id && r.reopenWhen === undefined))
  if (!report && !running && app.station !== 'baseline') return null
  const seconds = (ms: number): string => t('factory.setup.seconds', { n: Math.max(1, Math.round(ms / 1000)) })
  return (
    <section className="factory-section" aria-labelledby="factory-baseline">
      <div className="factory-order-head">
        <h3 id="factory-baseline" className="factory-subheading">
          {t('factory.baseline.heading', { base: repo.base })}
        </h3>
        {report && !running && <Status tone={report.green ? 'ok' : 'error'} label={t(report.green ? 'factory.baseline.green' : 'factory.baseline.notGreen')} />}
        {report && !running && <Tag mono>{report.commit.slice(0, 12)}</Tag>}
      </div>
      {running ? (
        <Spinner label={t('factory.baseline.running', { base: repo.base })} />
      ) : !report ? (
        // Held before it could report (a failed install): the recorded reason, in English like the CLI's output.
        <p className="faint">{app.status === 'blocked' && app.needsYou ? app.needsYou : t('factory.baseline.none')}</p>
      ) : (
        <>
          <p className="faint small">{report.environment}</p>
          <table className="factory-table">
            <caption className="sr-only">{t('factory.baseline.checks')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('factory.setup.col.check')}</th>
                <th scope="col">{t('factory.setup.col.result')}</th>
                <th scope="col" className="num">
                  {t('factory.setup.col.time')}
                </th>
              </tr>
            </thead>
            <tbody>
              {report.checks.map((c) => (
                <tr key={c.name}>
                  <th scope="row">
                    <span className="mono">{c.name}</span>
                  </th>
                  <td>
                    <Status tone={CHECK[c.outcome].tone} label={t(CHECK[c.outcome].word)} />
                  </td>
                  <td className="num">{seconds(c.ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {report.red.length > 0 && (
            <>
              <h4 className="factory-subheading">{t('factory.baseline.red')}</h4>
              <p className="faint small">{t('factory.baseline.redHelp')}</p>
              <div className="factory-section">
                {report.red.map((r) => (
                  <div key={r.id}>
                    {r.reopenWhen !== undefined ? (
                      <span className="factory-setup-row">
                        <span className="mono">{r.id}</span>
                        <Tag>{t('factory.baseline.aside')}</Tag>
                        <span className="faint small">{t('factory.baseline.asideUntil', { when: r.reopenWhen })}</span>
                      </span>
                    ) : canAct ? (
                      <Checkbox checked={chosen.includes(r.id)} onChange={(e) => setPicked(e.target.checked ? [...chosen, r.id] : chosen.filter((x) => x !== r.id))}>
                        <span className="mono">{r.id}</span>
                      </Checkbox>
                    ) : (
                      <span className="mono">{r.id}</span>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
          {report.flaky.length > 0 && (
            <>
              <h4 className="factory-subheading">{t('factory.baseline.flaky')}</h4>
              <ul className="factory-list mono">
                {report.flaky.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      {canAct && !running && (
        <div className="factory-setup-row">
          {report?.red.some((r) => r.reopenWhen === undefined) && (
            <Button disabled={!chosen.length} onClick={() => setAsking(true)}>
              {t('factory.baseline.setAside')}
            </Button>
          )}
          {repo.canRunBaseline && <Button onClick={() => void act({ kind: 'baseline', appId: app.id })}>{t('factory.baseline.run')}</Button>}
          {repo.canRunBaseline && <CopyCommand command={baselineCommand(app.name)} forRef={t('factory.baseline.copyRun')} />}
        </div>
      )}
      {asking && <SetAside app={app} tests={chosen} onClose={() => setAsking(false)} />}
    </section>
  )
}

function Request({ view }: { view: FactoryAppView }) {
  const t = useT()
  const [request, setRequest] = useState('')
  const [busy, setBusy] = useState(false)
  const send = async () => {
    setBusy(true)
    const done = await act({ kind: 'request', appId: view.app.id, request: request.trim() })
    setBusy(false)
    if (done?.ok) setRequest('')
  }
  return (
    <section className="factory-section" aria-labelledby="factory-request">
      <h3 id="factory-request" className="factory-subheading">
        {t('factory.request.heading')}
      </h3>
      <Field label={t('factory.request.label')} description={t('factory.request.help')}>
        {(c) => <TextArea {...c} rows={4} value={request} onChange={(e) => setRequest(e.target.value)} />}
      </Field>
      <div className="factory-setup-row">
        <Button variant="primary" disabled={!request.trim() || busy} onClick={() => void send()}>
          {t('factory.request.send')}
        </Button>
        <CopyCommand command={requestCommand(view.app.name)} forRef={t('factory.request.copyFor')} />
      </div>
    </section>
  )
}

export function RepoApp({ view, repo }: { view: FactoryAppView; repo: FactoryRepoView }) {
  const t = useT()
  const canAct = useCanAct()
  return (
    <div className="factory-section">
      <dl className="factory-facts">
        <dt>{t('factory.repo.source')}</dt>
        <dd className="mono factory-hash">{repo.url}</dd>
        <dt>{t('factory.repo.base')}</dt>
        <dd className="mono">{`${repo.base} ${repo.commit.slice(0, 12)}`}</dd>
        <dt>{t('factory.repo.size')}</dt>
        <dd>{t('factory.repo.sizeValue', { count: repo.files, size: formatBytes(repo.bytes) })}</dd>
      </dl>
      <Profile view={view} repo={repo} />
      <Baseline view={view} repo={repo} />
      {canAct && repo.canRequest && <Request view={view} />}
    </div>
  )
}
