// Approval 2, the pull request as one document (docs/research/software-factory-impl-2.md §5.2, mock 06 A): how to try it,
// the result of each scenario, the findings, the budget used, what nobody verified, what to read yourself and the record.
// Read only (D38): publishing is a command to copy, never a button that pushes. A scenario that is only partly verified is
// said as partly, and what Verify skipped is listed as not verified, never as passed.
import type { FactoryAppView, FactoryOrderDetail, FactoryScenarioResultView } from '../../../../shared/factoryView'
import type { PlainKey } from '../../../../shared/i18n'
import { formatCompact } from '../../../../shared/i18n/time'
import { tokenTotal } from '../../../../shared/factoryRecords'
import { useLocale, useT } from '../../i18n'
import { Callout, Card, Status, type StatusTone, Tag, type TagTone } from '../../ui'
import { Budget } from './FactoryBoard'
import { durationText } from './FactoryRecords'
import { CopyCommand } from './CopyCommand'
import '../../styles/factory.css'

const OUTCOME: Record<FactoryScenarioResultView['outcome'], { tone: StatusTone; word: PlainKey }> = {
  passed: { tone: 'ok', word: 'factory.pr.outcome.passed' },
  partly: { tone: 'warn', word: 'factory.pr.outcome.partly' },
  failed: { tone: 'error', word: 'factory.pr.outcome.failed' }
}
const CHECK_WORD: Record<string, { tone: StatusTone; word: PlainKey }> = {
  passed: { tone: 'ok', word: 'factory.pr.check.passed' },
  failed: { tone: 'error', word: 'factory.pr.check.failed' },
  skipped: { tone: 'warn', word: 'factory.pr.check.skipped' },
  neutral: { tone: 'warn', word: 'factory.pr.check.neutral' }
}
const SEVERITY: Record<string, { tone: TagTone; word: PlainKey }> = {
  high: { tone: 'error', word: 'factory.pr.severity.high' },
  medium: { tone: 'warn', word: 'factory.pr.severity.medium' },
  low: { tone: 'info', word: 'factory.pr.severity.low' },
  info: { tone: 'neutral', word: 'factory.pr.severity.info' }
}

export function PullRequestDoc({ app, detail }: { app: FactoryAppView; detail: FactoryOrderDetail }) {
  const t = useT()
  const locale = useLocale()
  const { order, pullRequest: pr, record } = detail
  if (!pr) return null
  const ref = order.ref
  const short = (sha?: string): string => (sha ? sha.slice(0, 7) : t('factory.none'))
  // What to read yourself: the places the reviewer pointed at, and any dependency the order brings in.
  const readThese = [
    ...pr.findings.filter((f) => f.file).map((f) => ({ key: `f-${f.file}:${f.line ?? ''}-${f.text}`, text: t('factory.pr.read.finding', { where: f.line ? `${f.file}:${f.line}` : (f.file as string) }) })),
    ...detail.packet.dependencies.map((d) => ({ key: `d-${d}`, text: t('factory.pr.read.dependency', { name: d }) }))
  ]
  return (
    <section className="factory-pr" aria-labelledby="factory-pr">
      <h3 id="factory-pr" className="factory-heading">
        {t('factory.pr.heading', { ref })}
      </h3>
      <p className="faint small">{t('factory.pr.intro')}</p>

      <div className="factory-pr-state">
        {pr.pullRequest ? (
          <>
            <Status tone={pr.pullRequest.dryRun ? 'info' : 'ok'} label={t(pr.pullRequest.dryRun ? 'factory.pr.state.dry' : 'factory.pr.state.open')} />
            {pr.pullRequest.url && <Tag mono>{pr.pullRequest.url}</Tag>}
          </>
        ) : (
          <Status tone="off" label={t('factory.pr.state.none')} />
        )}
        {pr.target && <Tag>{t('factory.pr.target', { target: pr.target })}</Tag>}
        {(pr.verified || pr.reviewed) && <span className="faint small">{t('factory.pr.commits', { verified: short(pr.verified), reviewed: short(pr.reviewed) })}</span>}
      </div>
      {pr.pullRequest?.dryRun && <Callout tone="info">{t('factory.pr.dryNote')}</Callout>}
      {pr.ciNote && (
        <Callout tone="info" title={t('factory.pr.ci')}>
          {pr.ciNote}
        </Callout>
      )}

      <div className="factory-pr-decide">
        <h4 className="factory-subheading">{t('factory.pr.commands.heading')}</h4>
        <p className="faint small">{t('factory.pr.commands.intro')}</p>
        <div className="factory-side-command">
          <code className="mono small factory-command">{pr.commands.dryRun}</code>
          <CopyCommand command={pr.commands.dryRun} forRef={t('factory.pr.copy.dryRun', { ref })} />
        </div>
        {pr.commands.publish ? (
          <div className="factory-side-command">
            <code className="mono small factory-command">{pr.commands.publish}</code>
            <CopyCommand command={pr.commands.publish} forRef={t('factory.pr.copy.publish', { ref })} />
          </div>
        ) : (
          <p className="faint small">{t('factory.pr.commands.needPlan')}</p>
        )}
      </div>

      <h4 className="factory-subheading">{t('factory.pr.try.heading')}</h4>
      {pr.howToTry ? <p className="factory-prewrap">{pr.howToTry}</p> : <p className="faint small">{t('factory.pr.try.none')}</p>}

      <h4 className="factory-subheading">{t('factory.pr.results.heading')}</h4>
      {pr.results.length === 0 ? (
        <p className="faint small">{t('factory.pr.results.none')}</p>
      ) : (
        <ul className="factory-scenarios">
          {pr.results.map((r) => {
            const o = OUTCOME[r.outcome]
            return (
              <Card as="li" key={r.id} className="factory-result" data-outcome={r.outcome}>
                <span className="factory-result-head">
                  <span className="mono">{r.id}</span>
                  <Status tone={o.tone} label={t(o.word)} />
                  <span className="faint small">{t('factory.pr.variations', { passed: r.variations.passed, total: r.variations.total })}</span>
                </span>
                {r.text && <span className="factory-scenario-text">{r.text}</span>}
                {r.size && <span className="faint small">{t('factory.pr.size', { asked: r.size.asked, tested: r.size.tested })}</span>}
                {r.outcome === 'partly' && <span className="faint small">{t('factory.pr.partlyNote')}</span>}
                {/* Foreman's own sentence, in English like the CLI's output. */}
                {r.detail && <span className="faint small">{r.detail}</span>}
              </Card>
            )
          })}
        </ul>
      )}

      {pr.checks.length > 0 && (
        <>
          <h4 className="factory-subheading">{t('factory.pr.checks.heading')}</h4>
          <ul className="factory-names">
            {pr.checks.map((c) => {
              const w = CHECK_WORD[c.outcome]
              return (
                <li key={c.name}>
                  <span className="mono">{c.name}</span> <Status tone={w.tone} label={t(w.word)} />
                </li>
              )
            })}
          </ul>
        </>
      )}

      <h4 className="factory-subheading">{t('factory.pr.findings.heading')}</h4>
      {pr.findings.length === 0 ? (
        <p className="faint small">{t('factory.pr.findings.none')}</p>
      ) : (
        <ul className="factory-scenarios">
          {pr.findings.map((f, n) => (
            <Card as="li" key={n} className="factory-result">
              <span className="factory-result-head">
                <Tag tone={SEVERITY[f.severity].tone}>{t(SEVERITY[f.severity].word)}</Tag>
                {f.file && <span className="mono small">{f.line ? `${f.file}:${f.line}` : f.file}</span>}
              </span>
              {/* The reviewer's own words: user content, not translated. */}
              <span>{f.text}</span>
            </Card>
          ))}
        </ul>
      )}

      <h4 className="factory-subheading">{t('factory.pr.budget.heading')}</h4>
      <Budget row={order} label={ref} />
      {record && (
        <dl className="factory-facts">
          <dt>{t('factory.pr.budget.tokens')}</dt>
          <dd>{formatCompact(tokenTotal(record.totals.tokens), locale)}</dd>
          <dt>{t('factory.pr.budget.calls')}</dt>
          <dd>{record.totals.turns}</dd>
          <dt>{t('factory.pr.budget.time')}</dt>
          <dd>{durationText(t, record.wallMs)}</dd>
        </dl>
      )}

      <Callout tone="info" title={t('factory.pr.notVerified.heading')} className="factory-pr-notverified">
        {pr.notVerified.length === 0 ? (
          t('factory.pr.notVerified.none')
        ) : (
          <>
            <p>{t('factory.pr.notVerified.intro', { target: pr.target ?? app.app.target })}</p>
            <ul>
              {pr.notVerified.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </>
        )}
      </Callout>

      <h4 className="factory-subheading">{t('factory.pr.read.heading')}</h4>
      {readThese.length === 0 ? (
        <p className="faint small">{t('factory.pr.read.none')}</p>
      ) : (
        <ul className="factory-names">
          {readThese.map((r) => (
            <li key={r.key}>{r.text}</li>
          ))}
        </ul>
      )}

      {record && (
        <>
          <h4 className="factory-subheading">{t('factory.pr.record.heading')}</h4>
          <dl className="factory-facts">
            <dt>{t('factory.pr.record.packet')}</dt>
            <dd className="mono">{short(record.commits.packet)}</dd>
            <dt>{t('factory.pr.record.baseline')}</dt>
            <dd className="mono">{short(record.commits.baseline)}</dd>
            <dt>{t('factory.pr.record.verified')}</dt>
            <dd className="mono">{short(record.commits.verified)}</dd>
            <dt>{t('factory.pr.record.reviewed')}</dt>
            <dd className="mono">{short(record.commits.reviewed)}</dd>
            <dt>{t('factory.pr.record.tries')}</dt>
            <dd>{t('factory.score.triesValue', { tries: record.totals.runs, failed: record.totals.fails })}</dd>
            <dt>{t('factory.pr.record.needed')}</dt>
            <dd>{record.counts.needed}</dd>
          </dl>
        </>
      )}
    </section>
  )
}
