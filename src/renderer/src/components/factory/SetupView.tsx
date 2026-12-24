// Setup (docs/research/software-factory-impl-2.md §5.2, mock 12): what turned the empty folder into a committed starter and
// proved its checks pass on that commit: the first commit, each check's result and time, where the folder is, and what the
// box verifies for this target and what it cannot. For Electron that is the Windows installer and the rest of the target's
// notVerified. Read only (D38): nothing here runs or opens anything.
import { shownPath, type FactoryAppPageView, type FactoryAppView } from '../../../../shared/factoryView'
import type { PlainKey } from '../../../../shared/i18n'
import { useT } from '../../i18n'
import { useStore } from '../../store'
import { Callout, Card, Status, type StatusTone, Tag } from '../../ui'
import { STATUS_TONE, STATUS_WORD, shownStatus } from './words'
import '../../styles/factory.css'

const CHECK: Record<string, { tone: StatusTone; word: PlainKey }> = {
  passed: { tone: 'ok', word: 'factory.pr.check.passed' },
  failed: { tone: 'error', word: 'factory.pr.check.failed' },
  skipped: { tone: 'warn', word: 'factory.pr.check.skipped' },
  neutral: { tone: 'warn', word: 'factory.pr.check.neutral' }
}

export function SetupView({ view, page }: { view: FactoryAppView; page: FactoryAppPageView }) {
  const t = useT()
  const { app } = view
  const { setup } = page
  const home = useStore((s) => s.snapshot?.homeDir)
  const status = shownStatus(app)
  const seconds = (ms: number): string => t('factory.setup.seconds', { n: Math.max(1, Math.round(ms / 1000)) })
  return (
    <section className="factory-section" aria-labelledby="factory-setup">
      <div className="factory-order-head">
        <h2 id="factory-setup" className="factory-heading">
          {t('factory.setup.heading', { app: app.name })}
        </h2>
        {app.station === 'setup' && <Status tone={STATUS_TONE[status]} label={t(STATUS_WORD[status])} />}
        <Tag mono>{page.target}</Tag>
      </div>
      {!setup ? (
        <p className="faint">{t('factory.setup.notYet')}</p>
      ) : (
        <>
          <p className="faint small">{t('factory.setup.intro')}</p>
          <table className="factory-table">
            <caption className="sr-only">{t('factory.setup.caption', { commit: setup.commit.slice(0, 7) })}</caption>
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
              {setup.checks.map((c) => {
                const mark = CHECK[c.outcome] ?? CHECK.neutral
                return (
                  <tr key={c.name}>
                    <th scope="row">
                      <span className="mono">{c.name}</span>
                    </th>
                    <td>
                      <Status tone={mark.tone} label={t(mark.word)} />
                    </td>
                    <td className="num">{seconds(c.ms)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <h3 className="factory-subheading">{t('factory.setup.where')}</h3>
          <dl className="factory-facts">
            <dt>{t('factory.setup.folder')}</dt>
            <dd className="mono factory-hash">{shownPath(page.folder, { home })}</dd>
            <dt>{t('factory.setup.commit')}</dt>
            <dd className="mono">{setup.commit.slice(0, 7)}</dd>
          </dl>
          <p className="faint small">{t('factory.setup.github')}</p>
        </>
      )}
      <div className="factory-setup-verify">
        <Card className="factory-setup-card">
          <h3 className="factory-subheading">{t('factory.verified.heading')}</h3>
          <ul className="factory-list">
            {page.verifies.map((v) => (
              <li key={v}>
                <span className="mono">{v}</span>
              </li>
            ))}
          </ul>
        </Card>
        <Card className="factory-setup-card">
          <h3 className="factory-subheading">{t('factory.notVerified.heading')}</h3>
          {page.notVerified.length === 0 ? (
            <p className="faint small">{t('factory.notVerified.none')}</p>
          ) : (
            <ul className="factory-list">
              {/* The target profile's own words, in English like the CLI's output. */}
              {page.notVerified.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {page.target === 'electron' && <Callout tone="info">{t('factory.setup.electron')}</Callout>}
    </section>
  )
}
