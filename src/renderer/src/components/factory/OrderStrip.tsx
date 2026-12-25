// A work order's page (docs/research/software-factory-impl-2.md §5.2, mock 05 A): the stations of the line as a strip,
// each one's state as a shape and a word, the current one the one shown, and under it what is going on there: its tries,
// a hold and when it could be reopened, or a pause for the plan's usage limit and when it resumes. Then its packet.
// The strip is a row of buttons that only choose which station's detail is shown.
import { ArrowLeft } from 'lucide-react'
import { useEffect, useState } from 'react'
import { MAX_TRIES, ORDER_STATIONS, type OrderStation } from '../../../../shared/factory'
import type { FactoryDetail, FactoryOrderView } from '../../../../shared/factoryView'
import type { PlainKey } from '../../../../shared/i18n'
import { formatClock } from '../../../../shared/i18n/time'
import { useLocale, useT } from '../../i18n'
import { api, openFactory, useStore } from '../../store'
import { Button, CardButton, Callout, Spinner, Status, type StatusTone, Tag } from '../../ui'
import { Budget } from './FactoryBoard'
import { OrderPacket } from './OrderPacket'
import { PullRequestDoc } from './PullRequestDoc'
import { askWords, STATION_WORD, STATUS_TONE, STATUS_WORD, shownStatus } from './words'
import '../../styles/factory.css'

interface Mark {
  word: PlainKey
  tone: StatusTone
}

/** Where a station stands for this work order: the ones before the current are done, the ones after are still to come. */
function stationMark(order: FactoryOrderView, station: OrderStation): Mark {
  const at = ORDER_STATIONS.indexOf(order.station)
  const here = ORDER_STATIONS.indexOf(station)
  if (here < at) return { word: STATUS_WORD.done, tone: STATUS_TONE.done }
  if (here > at) return { word: 'factory.status.upcoming', tone: 'off' }
  const status = shownStatus(order)
  return { word: STATUS_WORD[status], tone: STATUS_TONE[status] }
}

export function OrderStrip({ order }: { order: FactoryOrderView }) {
  const t = useT()
  const locale = useLocale()
  const [picked, setPicked] = useState<OrderStation | null>(null)
  const shown = picked ?? order.station
  const mark = stationMark(order, shown)
  const current = shown === order.station
  const tries = order.tries[shown] ?? 0
  const resetsAt = order.pausedFor?.resetsAt
  const paused = order.status === 'paused' && order.pausedFor !== undefined
  const reason = order.needsYou ? askWords(t, order.needsYou) : order.reason
  return (
    <section className="factory-strip-section" aria-labelledby="factory-strip">
      <h3 id="factory-strip" className="factory-heading">
        {t('factory.strip.heading')}
      </h3>
      <ol className="factory-strip" aria-label={t('factory.strip.label', { ref: order.ref })}>
        {ORDER_STATIONS.map((station) => {
          const m = stationMark(order, station)
          const n = order.tries[station] ?? 0
          return (
            <li key={station}>
              <CardButton className="factory-station" padding="sm" selected={shown === station} aria-pressed={shown === station} aria-current={station === order.station ? 'step' : undefined} onClick={() => setPicked(station)}>
                <strong>{t(STATION_WORD[station])}</strong>
                <Status tone={m.tone} label={t(m.word)} />
                {n > 0 && <span className="faint small">{t('factory.tries', { n: Math.min(n, MAX_TRIES), max: MAX_TRIES })}</span>}
              </CardButton>
            </li>
          )
        })}
      </ol>
      <div className="factory-station-detail" aria-live="polite">
        <h4 className="factory-subheading">{t('factory.at', { status: t(mark.word), station: t(STATION_WORD[shown]) })}</h4>
        {tries > 0 && <Tag>{t('factory.tries', { n: Math.min(tries, MAX_TRIES), max: MAX_TRIES })}</Tag>}
        {current && paused && (
          <Callout tone="info" title={t('factory.pause.title')}>
            {resetsAt ? t('factory.pause.until', { time: formatClock(resetsAt, locale) }) : t('factory.pause.unknown')}
          </Callout>
        )}
        {current && order.status === 'blocked' && (
          <Callout tone="error" title={t('factory.at', { status: t(STATUS_WORD.blocked), station: t(STATION_WORD[order.station]) })}>
            {/* The CLI's own sentence, in English like the CLI's output. */}
            {order.reason}
          </Callout>
        )}
        {current && order.reopenWhen && <Callout tone="info">{t('factory.reopenWhen', { when: order.reopenWhen })}</Callout>}
        {current && reason && order.status !== 'blocked' && !paused && <p className="faint small">{reason}</p>}
      </div>
    </section>
  )
}

/** The page for one work order: its strip, its budget and its packet. */
export function OrderPage({ appId, orderId }: { appId: string; orderId: string }) {
  const t = useT()
  // The overview is asked again when the factory changes; the detail follows it.
  const factory = useStore((s) => s.factory)
  const [loaded, setLoaded] = useState<FactoryDetail | null>(null)
  useEffect(() => {
    let live = true
    api
      .factoryDetail({ appId, orderId })
      .then((d) => {
        if (live) setLoaded(d)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [appId, orderId, factory])
  const back = (
    <Button variant="ghost" size="sm" icon={<ArrowLeft size={13} />} onClick={() => openFactory({ appId })}>
      {t('factory.order.back')}
    </Button>
  )
  if (!loaded) return <Spinner label={t('factory.order.loading')} />
  if (!loaded.app || !loaded.detail)
    return (
      <div className="factory-section">
        {back}
        <p className="faint">{t('factory.order.gone')}</p>
      </div>
    )
  const { app, detail } = loaded
  const { order } = detail
  const status = shownStatus(order)
  return (
    <div className="factory-order">
      {back}
      <div className="factory-order-head">
        <h2 className="factory-heading">
          <span className="mono">{order.ref}</span> {order.title}
        </h2>
        <Status tone={STATUS_TONE[status]} label={t(STATUS_WORD[status])} />
        <span className="factory-floor-budget">
          <Budget row={order} label={order.ref} />
        </span>
      </div>
      <OrderStrip order={order} />
      <PullRequestDoc app={app} detail={detail} />
      <OrderPacket app={app} detail={detail} />
    </div>
  )
}
