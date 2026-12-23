// The Factory page (docs/research/software-factory-impl-2.md §5.2), the first, minimal screen: what needs you, then the
// floor, a board of the work orders by station. It only reads (D38): what a person could do is shown as a command to copy.
import { Factory, X } from 'lucide-react'
import type { FactoryAppView } from '../../../../shared/factoryView'
import { useT } from '../../i18n'
import { closeFactory, useStore } from '../../store'
import { ActionRow, Callout, IconButton, Spinner, Status, Tag } from '../../ui'
import { CopyCommand } from './CopyCommand'
import { FactoryBoard } from './FactoryBoard'
import { OrderPage } from './OrderStrip'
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
            {route?.appId && route.orderId ? <OrderPage appId={route.appId} orderId={route.orderId} /> : <FactoryBoard apps={apps} selectedId={route?.appId} />}
          </>
        )}
      </div>
    </div>
  )
}
