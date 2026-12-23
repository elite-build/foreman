// Approval 1: the packet a work order is approved on (docs/research/software-factory-impl-2.md §5.2, mock 04 B), in tabs:
// its scenarios (new or keep), the files and dependencies, Shape's answers, and the record of the hash. Beside them,
// what to decide: the packet hash, which is exactly what `foreman factory show <order> --packet` prints, and the approve
// command with it. Read only (D38): nothing here approves; Copy writes the command to the clipboard. Only counts of the
// withheld variations are known to the window, never their text.
import { useState } from 'react'
import { approveCommand, sendBackCommand, type FactoryAppView, type FactoryOrderDetail } from '../../../../shared/factoryView'
import { useT } from '../../i18n'
import { Callout, Card, Tab, TabList, TabPanel, Tabs, Tag } from '../../ui'
import { CopyCommand } from './CopyCommand'
import '../../styles/factory.css'

type PacketTab = 'scenarios' | 'files' | 'answers' | 'record'

export function OrderPacket({ app, detail }: { app: FactoryAppView; detail: FactoryOrderDetail }) {
  const t = useT()
  const [tab, setTab] = useState<PacketTab>('scenarios')
  const { order, packet, scenarios } = detail
  const changed = packet.approved !== undefined && packet.approved !== packet.hash
  const awaiting = order.station === 'approve' && order.status === 'waiting'
  // What was shown when it started waiting is no longer what is there.
  const stale = awaiting && order.packetHash !== undefined && order.packetHash !== packet.hash
  const asked = app.questions ?? []
  const added = scenarios.filter((s) => s.kind === 'new').length
  const approve = approveCommand(order.ref, packet.hash)
  const sendBack = sendBackCommand(order.ref)
  return (
    <section className="factory-packet" aria-labelledby="factory-packet">
      <h3 id="factory-packet" className="factory-heading">
        {t('factory.packet.heading', { ref: order.ref })}
      </h3>
      <div className="factory-packet-body">
        <Tabs value={tab} onChange={(v) => setTab(v as PacketTab)} className="factory-packet-tabs">
          <TabList label={t('factory.packet.tabs', { ref: order.ref })}>
            <Tab value="scenarios">{t('factory.packet.tab.scenarios')}</Tab>
            <Tab value="files">{t('factory.packet.tab.files')}</Tab>
            <Tab value="answers">{t('factory.packet.tab.answers')}</Tab>
            <Tab value="record">{t('factory.packet.tab.record')}</Tab>
          </TabList>
          <TabPanel value="scenarios" className="factory-packet-panel">
            <p className="faint small">{t('factory.packet.scenarios.summary', { new: added, keep: scenarios.length - added })}</p>
            <ul className="factory-scenarios">
              {scenarios.map((s) => (
                <Card as="li" key={s.id} className="factory-scenario">
                  <span className="mono">{s.id}</span>
                  <Tag>{t(s.kind === 'new' ? 'factory.packet.kind.new' : 'factory.packet.kind.keep')}</Tag>
                  {/* The order's own scenario text, as the spec states it. */}
                  <span className="factory-scenario-text">{s.text}</span>
                </Card>
              ))}
            </ul>
          </TabPanel>
          <TabPanel value="files" className="factory-packet-panel">
            <h4 className="factory-subheading">{t('factory.packet.files.heading')}</h4>
            {packet.files.length === 0 ? (
              <p className="faint small">{t('factory.packet.files.none')}</p>
            ) : (
              <ul className="factory-names">
                {packet.files.map((f) => (
                  <li key={f}>
                    <Tag mono>{f}</Tag>
                  </li>
                ))}
              </ul>
            )}
            <h4 className="factory-subheading">{t('factory.packet.deps.heading')}</h4>
            {packet.dependencies.length === 0 ? (
              <p className="faint small">{t('factory.packet.deps.none')}</p>
            ) : (
              <ul className="factory-names">
                {packet.dependencies.map((d) => (
                  <li key={d}>
                    <Tag mono>{d}</Tag>
                  </li>
                ))}
              </ul>
            )}
          </TabPanel>
          <TabPanel value="answers" className="factory-packet-panel">
            {asked.length === 0 ? (
              <p className="faint small">{t('factory.packet.answers.none')}</p>
            ) : (
              <ul className="factory-answers">
                {asked.map((q) => (
                  <Card as="li" key={q.id} className="factory-answer">
                    <span>
                      <span className="mono">{q.id}</span> {q.text}
                    </span>
                    {q.answer !== undefined ? <span>{q.answer}</span> : <span className="faint small">{t('factory.packet.answers.open', { recommended: q.recommended })}</span>}
                  </Card>
                ))}
              </ul>
            )}
          </TabPanel>
          <TabPanel value="record" className="factory-packet-panel">
            <dl className="factory-facts">
              <dt>{t('factory.packet.hash')}</dt>
              <dd className="mono factory-hash">{packet.hash}</dd>
              <dt>{t('factory.packet.record.approved')}</dt>
              <dd className="mono factory-hash">{packet.approved ?? t('factory.packet.record.never')}</dd>
              {packet.turnLimit !== undefined && (
                <>
                  <dt>{t('factory.packet.record.turns')}</dt>
                  <dd>{packet.turnLimit}</dd>
                </>
              )}
              <dt>{t('factory.packet.record.withheld')}</dt>
              <dd>{t('factory.packet.record.withheldCount', { count: order.withheld })}</dd>
            </dl>
            {changed && <Callout tone="warn">{t('factory.packet.changed')}</Callout>}
          </TabPanel>
        </Tabs>
        <Card className="factory-packet-side">
          <h4 className="factory-subheading">{t('factory.packet.decide')}</h4>
          <span className="faint small">{t('factory.packet.hash')}</span>
          <Tag mono className="factory-hash" data-testid="packet-hash">
            {packet.hash}
          </Tag>
          {changed && <Callout tone="warn">{t('factory.packet.changed')}</Callout>}
          {stale && <Callout tone="warn">{t('factory.packet.stale')}</Callout>}
          {awaiting ? (
            <>
              <div className="factory-side-command">
                <code className="mono small factory-command">{approve}</code>
                <CopyCommand command={approve} forRef={t('factory.packet.copy.approve', { ref: order.ref })} />
              </div>
              <div className="factory-side-command">
                <code className="mono small factory-command">{sendBack}</code>
                <CopyCommand command={sendBack} forRef={t('factory.packet.copy.sendBack', { ref: order.ref })} />
              </div>
            </>
          ) : (
            <p className="faint small">{t('factory.packet.notWaiting')}</p>
          )}
        </Card>
      </div>
    </section>
  )
}
