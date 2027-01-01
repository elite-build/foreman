// The sidebar's Factory mode (docs/research/software-factory-impl-2.md §5.2, mock 01 A): the factory's apps, each with its
// work orders under it. A row says its state by shape and word; picking one opens the Factory page. Picking changes nothing.
import { useT } from '../../i18n'
import { openFactory, useStore } from '../../store'
import { ActionRow, Status } from '../../ui'
import '../../styles/factory.css'
import { STATION_WORD, STATUS_TONE, STATUS_WORD, shownStatus } from './words'

export function FactoryList() {
  const t = useT()
  const factory = useStore((s) => s.factory)
  const route = useStore((s) => s.factoryView)
  const apps = factory?.apps ?? []
  return (
    <>
      <ul className="sb-list" aria-label={t('factory.list.label')}>
        {apps.map(({ app, orders }) => {
          const status = shownStatus(app)
          const selected = route?.appId === app.id && !route.orderId
          return (
            <li key={app.id}>
              <ActionRow className="sb-row" primaryProps={{ className: 'sb-row-main', title: app.name }} selected={selected} onPress={() => openFactory({ appId: app.id })}>
                <span className="sb-row-icon">
                  <Status compact tone={STATUS_TONE[status]} label={t(STATUS_WORD[status])} />
                </span>
                <span className="sb-row-name">{app.name}</span>
                <span className="sb-row-line">{t('factory.at', { status: t(STATUS_WORD[status]), station: t(STATION_WORD[app.station]) })}</span>
              </ActionRow>
              {orders.length > 0 && (
                <ul className="sb-list factory-orders" aria-label={t('factory.orders.label', { app: app.name })}>
                  {orders
                    .filter((o) => !o.discarded)
                    .map((o) => {
                      const state = shownStatus(o)
                      return (
                        <li key={o.id}>
                          <ActionRow
                            className="sb-row"
                            primaryProps={{ className: 'sb-row-main', title: `${o.ref} ${o.title}` }}
                            selected={route?.orderId === o.id}
                            onPress={() => openFactory({ appId: app.id, orderId: o.id })}
                          >
                            <span className="sb-row-icon">
                              <Status compact tone={STATUS_TONE[state]} label={t(STATUS_WORD[state])} />
                            </span>
                            <span className="sb-row-name">{o.title}</span>
                            <span className="sb-row-line">{t('factory.at', { status: t(STATUS_WORD[state]), station: t(STATION_WORD[o.station]) })}</span>
                          </ActionRow>
                        </li>
                      )
                    })}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
      {apps.length === 0 && <p className="sb-empty">{t('factory.apps.empty')}</p>}
    </>
  )
}
