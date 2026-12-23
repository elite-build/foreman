// The Factory page (docs/research/software-factory-impl-2.md §5.2), the first, minimal screen: what needs you, then the
// apps with their work orders. It only reads (D38): what a person could do is shown as a command to copy.
import { Factory, X } from 'lucide-react'
import { usdText } from '../../../../shared/factory'
import type { FactoryAppView, FactoryOrderView } from '../../../../shared/factoryView'
import { useT } from '../../i18n'
import { closeFactory, useStore } from '../../store'
import { ActionRow, Callout, Card, IconButton, Meter, Spinner, Status, Tag } from '../../ui'
import { CopyCommand } from './CopyCommand'
import { STATION_WORD, STATUS_TONE, STATUS_WORD, shownStatus } from './words'
import '../../styles/factory.css'

interface Ask {
  key: string
  ref: string
  title?: string
  status: Parameters<typeof shownStatus>[0]
  station: string
  detail: string
  command?: string
}

function asks(apps: readonly FactoryAppView[]): Ask[] {
  const out: Ask[] = []
  for (const { app, orders, command } of apps) {
    if (app.needsYou) out.push({ key: app.id, ref: app.name, status: app, station: app.station, detail: app.needsYou, command })
    for (const o of orders) if (o.needsYou && !o.discarded) out.push({ key: o.id, ref: o.ref, title: o.title, status: o, station: o.station, detail: o.needsYou, command: o.command })
  }
  return out
}

export function FactoryView() {
  const t = useT()
  const flows = useStore((s) => Boolean(s.snapshot?.settings.flows))
  const factory = useStore((s) => s.factory)
  const route = useStore((s) => s.factoryView)
  const apps = factory?.apps ?? []
  const waiting = asks(apps)
  return (
    <div className="factory-view">
      <header className="titlebar drag factory-head">
        <span className="factory-title" role="heading" aria-level={1}>
          <Factory size={15} aria-hidden /> {t('factory.title')}
        </span>
        <span className="factory-head-end">
          <IconButton label={t('factory.close')} onClick={closeFactory}>
            <X size={15} />
          </IconButton>
        </span>
      </header>
      <div className="factory-body">
        {!flows ? (
          <Callout tone="info">{t('factory.off')}</Callout>
        ) : !factory ? (
          <Spinner label={t('factory.loading')} />
        ) : (
          <>
            <Callout tone="info">{t('factory.readOnly')}</Callout>
            <section className="factory-section" aria-labelledby="factory-needs">
              <h2 id="factory-needs" className="factory-heading">
                {t('factory.needs.heading')}
              </h2>
              {waiting.length === 0 ? (
                <p className="faint">{t('factory.needs.none')}</p>
              ) : (
                <ul className="factory-asks" aria-labelledby="factory-needs">
                  {waiting.map((a) => {
                    const status = shownStatus(a.status)
                    return (
                      <li key={a.key}>
                        <ActionRow card className="factory-ask" actions={a.command ? <CopyCommand command={a.command} forRef={a.ref} /> : undefined}>
                          <span className="factory-ask-text">
                            <span className="factory-ask-name">
                              <Status tone={STATUS_TONE[status]} label={t(STATUS_WORD[status])} />
                              <span className="mono">{a.ref}</span>
                              {a.title && <span>{a.title}</span>}
                              <Tag>{t(STATION_WORD[a.station])}</Tag>
                            </span>
                            {/* The CLI's own sentence, in English like the CLI's output. */}
                            <span className="faint small">{a.detail}</span>
                          </span>
                        </ActionRow>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
            <section className="factory-section" aria-labelledby="factory-apps">
              <h2 id="factory-apps" className="factory-heading">
                {t('factory.apps.heading')}
              </h2>
              {apps.length === 0 ? (
                <p className="faint">{t('factory.apps.empty')}</p>
              ) : (
                <ul className="factory-apps" aria-labelledby="factory-apps">
                  {apps.map((a) => (
                    <li key={a.app.id}>
                      <AppCard view={a} selected={route?.appId === a.app.id} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  )
}

function Budget({ row, label }: { row: { turnLimit?: number; turnsUsed?: number; limitUsd?: number; spentUsd?: number }; label: string }) {
  const t = useT()
  if (row.turnLimit !== undefined && row.turnLimit > 0) {
    const used = row.turnsUsed ?? 0
    return (
      <Meter
        label={t('factory.turns.label', { ref: label })}
        value={used}
        max={row.turnLimit}
        tone={used >= row.turnLimit ? 'error' : used >= row.turnLimit * 0.8 ? 'warn' : 'ok'}
        valueText={t('factory.turns.value', { used, limit: row.turnLimit })}
      />
    )
  }
  if (row.limitUsd !== undefined && row.limitUsd > 0) {
    const spent = row.spentUsd ?? 0
    return (
      <Meter
        label={t('factory.spend.label', { ref: label })}
        value={spent}
        max={row.limitUsd}
        tone={spent >= row.limitUsd ? 'error' : spent >= row.limitUsd * 0.8 ? 'warn' : 'ok'}
        valueText={t('factory.spend.value', { spent: usdText(Math.round(spent * 100)), limit: usdText(Math.round(row.limitUsd * 100)) })}
      />
    )
  }
  return null
}

function AppCard({ view, selected }: { view: FactoryAppView; selected: boolean }) {
  const t = useT()
  const { app, orders } = view
  const status = shownStatus(app)
  const needs = Boolean(app.needsYou) || orders.some((o) => o.needsYou && !o.discarded)
  const id = `factory-app-${app.id}`
  const shown = orders.filter((o) => !o.discarded)
  return (
    <Card as="section" interactive className="factory-app" selected={selected} stripe={needs ? 'warn' : undefined} aria-labelledby={id} aria-current={selected ? 'true' : undefined}>
      <div className="factory-app-head">
        <h3 id={id} className="factory-app-name">
          {app.name}
        </h3>
        <Status tone={STATUS_TONE[status]} label={t(STATUS_WORD[status])} />
        <Tag>{t(STATION_WORD[app.station])}</Tag>
        <span className="faint small mono factory-app-folder">{app.folder}</span>
      </div>
      <Budget row={app} label={app.name} />
      {shown.length === 0 ? (
        <p className="faint">{t('factory.order.none')}</p>
      ) : (
        <ul className="factory-order-list" aria-label={t('factory.orders.label', { app: app.name })}>
          {shown.map((o) => (
            <li key={o.id}>
              <OrderLine order={o} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

function OrderLine({ order }: { order: FactoryOrderView }) {
  const t = useT()
  const status = shownStatus(order)
  return (
    <div className="factory-order">
      <Status tone={STATUS_TONE[status]} label={t(STATUS_WORD[status])} />
      <span className="mono">{order.ref}</span>
      <span className="factory-order-title">{order.title}</span>
      <Tag>{t(STATION_WORD[order.station])}</Tag>
      <Budget row={order} label={order.ref} />
    </div>
  )
}
