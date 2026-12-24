// The app approval (docs/research/software-factory-impl-2.md §5.2, mock 11): one approval for the whole app, on one page:
// the work orders in build order with their scenarios (new or keep), the target with what the box can and cannot verify,
// the questions as answered and the budget. Beside it, what to decide: the packet hash, exactly what
// `foreman factory show <app> --packet` prints, and the approve command that carries it. Read only (D38): nothing here
// approves; Copy writes the command to the clipboard. Only the work orders' own scenarios are shown, never withheld variations.
import { approveCommand, sendBackCommand, type FactoryAppPageView, type FactoryAppView } from '../../../../shared/factoryView'
import { useT } from '../../i18n'
import { Callout, Card, Disclosure, Tag } from '../../ui'
import { CopyCommand } from './CopyCommand'
import { Scenarios } from './ShapeOutput'
import '../../styles/factory.css'

export function AppPacket({ view, page }: { view: FactoryAppView; page: FactoryAppPageView }) {
  const t = useT()
  const { app } = view
  const { packet } = page
  const awaiting = app.station === 'approve' && app.status === 'waiting'
  const added = packet.orders.reduce((n, o) => n + o.scenarios.filter((s) => s.kind === 'new').length, 0)
  const kept = packet.orders.reduce((n, o) => n + o.scenarios.filter((s) => s.kind === 'keep').length, 0)
  const approve = approveCommand(app.name, packet.hash)
  const sendBack = sendBackCommand(app.name)
  return (
    <section className="factory-packet" aria-labelledby="factory-app-packet">
      <h2 id="factory-app-packet" className="factory-heading">
        {t('factory.appPacket.heading', { app: app.name })}
      </h2>
      <p className="faint small">{t('factory.appPacket.intro')}</p>
      <div className="factory-packet-body">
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
        <Card className="factory-packet-side">
          <h3 className="factory-subheading">{t('factory.packet.decide')}</h3>
          <span className="faint small">{t('factory.packet.hash')}</span>
          <Tag mono className="factory-hash" data-testid="app-packet-hash">
            {packet.hash}
          </Tag>
          <p className="faint small">{t('factory.appPacket.fingerprint')}</p>
          {page.open > 0 && <Callout tone="warn">{t('factory.appPacket.open', { count: page.open })}</Callout>}
          {awaiting && page.open === 0 ? (
            <>
              <div className="factory-side-command">
                <code className="mono small factory-command">{approve}</code>
                <CopyCommand command={approve} forRef={t('factory.appPacket.copy.approve', { app: app.name })} />
              </div>
              <div className="factory-side-command">
                <code className="mono small factory-command">{sendBack}</code>
                <CopyCommand command={sendBack} forRef={t('factory.appPacket.copy.sendBack', { app: app.name })} />
              </div>
            </>
          ) : (
            !awaiting && <p className="faint small">{t('factory.appPacket.notWaiting')}</p>
          )}
        </Card>
      </div>
    </section>
  )
}
