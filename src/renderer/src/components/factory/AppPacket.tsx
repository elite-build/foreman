// The app approval (docs/research/software-factory-impl-2.md §5.2, mock 11): one approval for the whole app, on one page:
// the work orders in build order with their scenarios (new or keep), the target with what the box can and cannot verify,
// the questions as answered, the budget and the packet hash, exactly what `foreman factory show <app> --packet` prints. The
// decision is in the bar under the page (DecisionBar). Only the work orders' own scenarios are shown, never withheld
// variations.
import type { FactoryAppPageView, FactoryAppView } from '../../../../shared/factoryView'
import { useT } from '../../i18n'
import { Callout, Card, Disclosure, Tag } from '../../ui'
import { DecisionBar } from './DecisionBar'
import { Scenarios } from './ShapeOutput'
import '../../styles/factory.css'

export function AppPacket({ view, page }: { view: FactoryAppView; page: FactoryAppPageView }) {
  const t = useT()
  const { app } = view
  const { packet } = page
  const awaiting = app.station === 'approve' && app.status === 'waiting'
  const added = packet.orders.reduce((n, o) => n + o.scenarios.filter((s) => s.kind === 'new').length, 0)
  const kept = packet.orders.reduce((n, o) => n + o.scenarios.filter((s) => s.kind === 'keep').length, 0)
  return (
    <section className="factory-packet" aria-labelledby="factory-app-packet">
      <h2 id="factory-app-packet" className="factory-heading">
        {t('factory.appPacket.heading', { app: app.name })}
      </h2>
      <p className="faint small">{t('factory.appPacket.intro')}</p>
      {page.open > 0 && <Callout tone="warn">{t('factory.appPacket.open', { count: page.open })}</Callout>}
      {!awaiting && <p className="faint small">{t('factory.appPacket.notWaiting')}</p>}
        <div className="factory-section">
          <h3 className="factory-subheading">{t('factory.appPacket.orders', { count: packet.orders.length, new: added, keep: kept })}</h3>
          {packet.orders.length === 0 ? (
            <p className="faint small">{t('factory.appPacket.noOrders')}</p>
          ) : (
            <ol className="factory-feature-list">
              {packet.orders.map((o) => {
                const fresh = o.scenarios.filter((s) => s.kind === 'new').length
                return (
                  <li key={o.seq}>
                    <Disclosure
                      label={
                        <>
                          <span className="mono">{o.ref}</span> {o.title} <Tag>{t('factory.packet.scenarios.summary', { new: fresh, keep: o.scenarios.length - fresh })}</Tag>
                        </>
                      }
                    >
                      <Scenarios scenarios={o.scenarios} />
                    </Disclosure>
                  </li>
                )
              })}
            </ol>
          )}
          <h3 className="factory-subheading">{t('factory.appPacket.approving')}</h3>
          <dl className="factory-facts">
            <dt>{t('factory.appPacket.target')}</dt>
            <dd>
              <Tag mono>{page.target}</Tag>
            </dd>
            <dt>{t('factory.runner.label')}</dt>
            <dd>
              <Tag tone={page.runner === 'host' ? 'warn' : page.runner === 'wsl' ? 'info' : 'neutral'}>{t(`factory.runner.${page.runner}`)}</Tag>
            </dd>
            <dt>{t('factory.appPacket.budget')}</dt>
            <dd>{packet.turnLimit !== undefined ? t('factory.appPacket.turns', { turns: packet.turnLimit }) : t('factory.none')}</dd>
            {page.shape?.estimate?.turns !== undefined && (
              <>
                <dt>{t('factory.appPacket.estimate')}</dt>
                <dd>{t('factory.appPacket.turns', { turns: page.shape.estimate.turns })}</dd>
              </>
            )}
            <dt>{t('factory.appPacket.answers')}</dt>
            <dd>{t('factory.appPacket.answerCount', { count: packet.answers.length })}</dd>
            <dt>{t('factory.packet.hash')}</dt>
            <dd className="mono factory-hash" data-testid="app-packet-hash">
              {packet.hash}
            </dd>
          </dl>
          {page.runner !== 'docker' && <Callout tone="warn">{t(`factory.runner.note.${page.runner}`)}</Callout>}
          {packet.answers.length > 0 && (
            <ul className="factory-answers">
              {packet.answers.map((a) => (
                <Card as="li" key={a.id} className="factory-answer">
                  <span>
                    <span className="mono">{a.id}</span> {a.question}
                  </span>
                  <span>
                    {a.text} {a.recommended && <Tag>{t('factory.questions.recommended')}</Tag>}
                  </span>
                </Card>
              ))}
            </ul>
          )}
          <h3 className="factory-subheading">{t('factory.verified.heading')}</h3>
          <ul className="factory-names">
            {page.verifies.map((v) => (
              <li key={v}>
                <Tag mono>{v}</Tag>
              </li>
            ))}
          </ul>
          <h3 className="factory-subheading">{t('factory.notVerified.heading')}</h3>
          <Callout tone="warn">
            {page.notVerified.length === 0 ? (
              t('factory.notVerified.none')
            ) : (
              <ul className="factory-list">
                {page.notVerified.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            )}
          </Callout>
        </div>
      {awaiting && page.open === 0 && (
        <DecisionBar
          appId={app.id}
          name={app.name}
          hash={packet.hash}
          // A budget in model calls is said only when the packet has one, as the page above does: never as 0.
          summary={
            packet.turnLimit !== undefined
              ? t('factory.decision.appSummary', { orders: packet.orders.length, new: added, turns: packet.turnLimit })
              : t('factory.decision.appSummaryNoTurns', { orders: packet.orders.length, new: added })
          }
          details={[
            t('factory.decision.appHolds', { orders: packet.orders.map((o) => o.ref).join(', '), target: page.target, answers: packet.answers.length }),
            packet.turnLimit !== undefined
              ? t('factory.decision.appRuns', { runner: t(`factory.runner.${page.runner}`), turns: packet.turnLimit })
              : t('factory.decision.appRunsOn', { runner: t(`factory.runner.${page.runner}`) }),
            t('factory.decision.appNext')
          ]}
          sendBackTo={t('factory.station.shape')}
        />
      )}
    </section>
  )
}
