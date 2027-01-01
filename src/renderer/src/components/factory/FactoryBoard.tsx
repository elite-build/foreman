// The floor as a board (docs/research/software-factory-impl-2.md §5.2, mocks 02 A and 19): one column per station of the
// work-order line, a card for each work order in the column it is at, with its menu (LineMenu). Tab goes column by column,
// then card by card. There is no arrow-key grid, since no exported component provides one; headings give the screen-reader
// jump between columns.
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { MAX_TRIES, ORDER_STATIONS, usdText } from '../../../../shared/factory'
import type { FactoryAppView, FactoryOrderView } from '../../../../shared/factoryView'
import { useT } from '../../i18n'
import { openFactory } from '../../store'
import { Button, Card, LinkButton, Meter, Select, Status, Tag } from '../../ui'
import type { FactorySetupStatus } from '../../../../shared/factoryActions'
import { useCanAct } from './act'
import { CopyCommand } from './CopyCommand'
import { LineMenu, RunnerChip } from './FloorActions'
import { NewOrderDialog } from './NewOrderDialog'
import { askWords, STATION_WORD, STATUS_TONE, STATUS_WORD, shownStatus } from './words'
import '../../styles/factory.css'

export function Budget({ row, label }: { row: { turnLimit?: number; turnsUsed?: number; limitUsd?: number; spentUsd?: number }; label: string }) {
  const t = useT()
  const turns = row.turnLimit !== undefined && row.turnLimit > 0
  const usd = row.limitUsd !== undefined && row.limitUsd > 0
  if (!turns && !usd) return null
  const value = turns ? (row.turnsUsed ?? 0) : (row.spentUsd ?? 0)
  const max = (turns ? row.turnLimit : row.limitUsd) as number
  const words = turns
    ? t('factory.turns.value', { used: value, limit: max })
    : t('factory.spend.value', { spent: usdText(Math.round(value * 100)), limit: usdText(Math.round(max * 100)) })
  // The amount in words beside the bar, so it never rests on the bar's colour or length; the meter says it to a screen reader.
  return (
    <span className="factory-budget">
      <Meter
        label={t(turns ? 'factory.turns.label' : 'factory.spend.label', { ref: label })}
        value={value}
        max={max}
        tone={value >= max ? 'error' : value >= max * 0.8 ? 'warn' : 'ok'}
        valueText={words}
      />
      <span className="faint small" aria-hidden>
        {words}
      </span>
    </span>
  )
}

export function FactoryBoard({ apps, selectedId, onPage, onNewApp, setup }: { apps: readonly FactoryAppView[]; selectedId: string | null | undefined; onPage?: (page: 'app') => void; onNewApp?: () => void; setup?: FactorySetupStatus | null }) {
  const t = useT()
  const [adding, setAdding] = useState(false)
  const canAct = useCanAct()
  const view = apps.find((a) => a.app.id === selectedId) ?? apps[0]
  if (!view)
    return (
      <div className="factory-section">
        <p className="faint">{t('factory.apps.empty')}</p>
        {onNewApp && (
          <Button size="sm" onClick={onNewApp}>
            {t('factory.board.newApp')}
          </Button>
        )}
      </div>
    )
  const { app } = view
  const status = shownStatus(app)
  const shown = view.orders.filter((o) => !o.discarded)
  return (
    <section className="factory-section" aria-labelledby="factory-floor">
      <div className="factory-floor-head">
        <h2 id="factory-floor" className="factory-heading">
          {t('factory.board.heading')}
        </h2>
        <Select label={t('factory.board.app')} value={app.id} options={apps.map((a) => ({ value: a.app.id, label: a.app.name }))} onChange={(appId) => openFactory({ appId })} />
        <Status tone={STATUS_TONE[status]} label={t(STATUS_WORD[status])} />
        <Tag>{t(STATION_WORD[app.station])}</Tag>
        <span className="factory-floor-budget">
          <Budget row={app} label={app.name} />
        </span>
        <RunnerChip view={view} defaultRunner={setup?.defaultRunner} wslUnavailable={setup?.wslUnavailable} />
        <LineMenu view={view} />
        {onPage && <LinkButton onClick={() => onPage('app')}>{t('factory.board.appPage')}</LinkButton>}
        {onNewApp && (
          <Button size="sm" onClick={onNewApp}>
            {t('factory.board.newApp')}
          </Button>
        )}
        <Button variant="primary" size="sm" icon={<Plus size={13} />} disabled={!canAct} onClick={() => setAdding(true)}>
          {t('factory.board.new')}
        </Button>
      </div>
      <div className="factory-board">
        {ORDER_STATIONS.map((station) => {
          const id = `factory-col-${station}`
          const name = t(STATION_WORD[station])
          const here = shown.filter((o) => o.station === station)
          return (
            <section key={station} className="factory-col" aria-labelledby={id}>
              <h3 id={id} className="factory-col-head">
                {t('factory.board.column', { station: name, count: here.length })}
              </h3>
              {here.length === 0 ? (
                <p className="faint small">{t('factory.board.empty', { station: name })}</p>
              ) : (
                <ul className="factory-col-list">
                  {here.map((o) => (
                    <OrderCard key={o.id} view={view} order={o} />
                  ))}
                </ul>
              )}
            </section>
          )
        })}
      </div>
      {adding && <NewOrderDialog apps={apps} appId={app.id} onClose={() => setAdding(false)} />}
    </section>
  )
}

/** `acme-reports/5` as two unbroken parts: a long app name is cut short before the number ever is. */
function CardRef({ value }: { value: string }) {
  const cut = value.lastIndexOf('/') + 1
  return (
    <span className="mono factory-card-ref">
      <span className="factory-card-ref-app">{value.slice(0, cut)}</span>
      <span className="factory-card-ref-n">{value.slice(cut)}</span>
    </span>
  )
}

function OrderCard({ view, order }: { view: FactoryAppView; order: FactoryOrderView }) {
  const t = useT()
  const appId = view.app.id
  const runner = view.app.runner
  const status = shownStatus(order)
  const tries = order.tries[order.station] ?? 0
  const reason = order.needsYou ? askWords(t, order.needsYou) : order.reason
  return (
    <Card as="li" interactive className="factory-card" stripe={order.needsYou ? 'warn' : undefined}>
      <span className="factory-card-head">
        <LinkButton className="factory-card-title" onClick={() => openFactory({ appId, orderId: order.id })}>
          <CardRef value={order.ref} /> <span className="factory-card-name">{order.title}</span>
        </LinkButton>
        <LineMenu view={view} order={order} />
      </span>
      <Status tone={STATUS_TONE[status]} label={t(STATUS_WORD[status])} />
      {/* A recorded reason is in English, like the CLI's output. */}
      {reason && <span className="faint small">{reason}</span>}
      <Budget row={order} label={order.ref} />
      {tries > 0 && <Tag>{t('factory.tries', { n: Math.min(tries, MAX_TRIES), max: MAX_TRIES })}</Tag>}
      {/* Work outside the sealed box says so on its card: the word, with a warn glyph, never colour alone. */}
      {runner && <Tag tone={runner === 'host' ? 'warn' : 'info'}>{t(runner === 'host' ? 'factory.runner.tag.host' : 'factory.runner.tag.wsl')}</Tag>}
      {order.needsYou && order.command && (
        <span className="factory-card-copy">
          <CopyCommand command={order.command} forRef={order.ref} />
        </span>
      )}
    </Card>
  )
}
