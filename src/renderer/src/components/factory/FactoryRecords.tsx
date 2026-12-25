// Records and the scorecard (docs/research/software-factory-impl-2.md §5.2, mock 08): what each work order took, and the
// app's figures added up. Nothing here changes anything. A partly verified scenario is its own count and its own row: it is never part of
// "passed" or "fully verified" (lesson 5). Numbers come from the pure records (shared/factoryRecords.ts), not from here.
import type { InterventionKind, OrderRecord, Scorecard } from '../../../../shared/factoryRecords'
import { tokenTotal } from '../../../../shared/factoryRecords'
import type { PlainKey } from '../../../../shared/i18n'
import { formatCompact, formatNumber } from '../../../../shared/i18n/time'
import type { Locale } from '../../../../shared/i18n'
import { useLocale, useT } from '../../i18n'
import { openFactory } from '../../store'
import { Callout, Disclosure, LinkButton, Tab, TabList, TabPanel, Tabs, Tag } from '../../ui'
import { STATION_WORD } from './words'
import { useState } from 'react'
import '../../styles/factory.css'

export const OUTCOME_WORD: Record<OrderRecord['outcome'], PlainKey> = {
  queued: 'factory.outcome.queued',
  running: 'factory.outcome.running',
  waiting: 'factory.outcome.waiting',
  blocked: 'factory.outcome.blocked',
  paused: 'factory.outcome.paused',
  stopped: 'factory.outcome.stopped',
  discarded: 'factory.outcome.discarded',
  'dry-run': 'factory.outcome.dryRun',
  published: 'factory.outcome.published',
  merged: 'factory.outcome.merged',
  done: 'factory.outcome.done'
}

const KIND_WORD: Record<InterventionKind, PlainKey> = {
  answers: 'factory.kind.answers',
  approve: 'factory.kind.approve',
  'send-back': 'factory.kind.sendBack',
  resume: 'factory.kind.resume',
  pause: 'factory.kind.pause',
  'budget-raised': 'factory.kind.budgetRaised',
  halted: 'factory.kind.halted',
  unhalted: 'factory.kind.unhalted',
  reopen: 'factory.kind.reopen',
  discarded: 'factory.kind.discarded',
  'review-note': 'factory.kind.reviewNote'
}

type Translate = ReturnType<typeof useT>

/** A time as "2 h 5 min" or "40 min"; a dash for none. */
export function durationText(t: Translate, ms: number): string {
  if (!(ms > 0)) return t('factory.none')
  const minutes = Math.max(1, Math.round(ms / 60_000))
  return minutes < 60 ? t('factory.duration.min', { n: minutes }) : t('factory.duration.hm', { h: Math.floor(minutes / 60), m: minutes % 60 })
}

export const centsText = (cents: number, locale: Locale): string => new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' }).format(cents / 100)

/** How an order's scenarios stand, in words. Partly is said as partly. */
export function scenarioWords(t: Translate, s: OrderRecord['scenarios']): string {
  return s.recorded ? t('factory.records.scenarios', { passed: s.passed, partly: s.partly, failed: s.failed }) : t('factory.records.scenarios.none')
}

function RecordDetail({ record, appId, locale }: { record: OrderRecord; appId: string; locale: Locale }) {
  const t = useT()
  const c = record.commits
  const short = (sha?: string): string => (sha ? sha.slice(0, 7) : t('factory.none'))
  return (
    <div className="factory-record-detail">
      <p className="faint small">
        {t('factory.records.commits', { packet: short(c.packet), baseline: short(c.baseline), verified: short(c.verified), reviewed: short(c.reviewed), published: short(c.published) })}
      </p>
      <table className="factory-table">
        <caption className="sr-only">{t('factory.records.stationsCaption', { ref: record.title })}</caption>
        <thead>
          <tr>
            <th scope="col">{t('factory.line.col.station')}</th>
            <th scope="col">{t('factory.line.col.who')}</th>
            <th scope="col">{t('factory.records.col.tokens')}</th>
            <th scope="col">{t('factory.records.col.time')}</th>
            <th scope="col">{t('factory.records.col.tries')}</th>
          </tr>
        </thead>
        <tbody>
          {record.stations.map((s) => (
            <tr key={s.station}>
              <th scope="row">{t(STATION_WORD[s.station] ?? 'factory.station.spec')}</th>
              <td>{s.who === 'person' ? t('factory.line.who.person') : s.who === 'foreman' ? t('factory.line.who.foreman') : (s.model ?? t('factory.none'))}</td>
              <td className="num">{s.who === 'person' ? t('factory.none') : formatCompact(tokenTotal(s.tokens), locale)}</td>
              <td className="num">{s.who === 'person' ? (s.waitedMs ? t('factory.records.waiting', { time: durationText(t, s.waitedMs) }) : t('factory.none')) : durationText(t, s.ms)}</td>
              <td className="num">{s.who === 'person' ? t('factory.none') : t('factory.records.triesFailed', { runs: s.runs, fails: s.fails })}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h5 className="factory-subheading">{t('factory.records.needed', { n: record.counts.needed })}</h5>
      {record.interventions.length === 0 ? (
        <p className="faint small">{t('factory.records.needed.none')}</p>
      ) : (
        <ul className="factory-names">
          {record.interventions.map((i, n) => (
            <li key={`${i.at}-${n}`} className="small">
              <Tag>{t(KIND_WORD[i.kind])}</Tag> {i.station ? t(STATION_WORD[i.station] ?? 'factory.station.spec') : null}
              {i.detail ? <span className="faint"> {i.detail}</span> : null}
            </li>
          ))}
        </ul>
      )}
      {record.notVerified.length > 0 && (
        <Callout tone="info" title={t('factory.pr.notVerified.heading')}>
          <ul>
            {record.notVerified.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </Callout>
      )}
      <LinkButton onClick={() => openFactory({ appId, orderId: record.orderId })}>{t('factory.records.open')}</LinkButton>
    </div>
  )
}

function RecordsTable({ appId, appName, records }: { appId: string; appName: string; records: OrderRecord[] }) {
  const t = useT()
  const locale = useLocale()
  if (records.length === 0) return <p className="faint">{t('factory.order.none')}</p>
  return (
    <>
      <table className="factory-table">
        <caption className="sr-only">{t('factory.records.caption', { app: appName })}</caption>
        <thead>
          <tr>
            <th scope="col">{t('factory.records.col.order')}</th>
            <th scope="col">{t('factory.records.col.outcome')}</th>
            <th scope="col">{t('factory.records.col.scenarios')}</th>
            <th scope="col">{t('factory.records.col.tokens')}</th>
            <th scope="col">{t('factory.records.col.time')}</th>
            <th scope="col">{t('factory.records.col.needed')}</th>
          </tr>
        </thead>
        <tbody>
          {records.map((r) => (
            <tr key={r.orderId}>
              <th scope="row">
                <span className="mono">{r.seq}</span> {r.title}
              </th>
              <td>{t(OUTCOME_WORD[r.outcome])}</td>
              <td>{scenarioWords(t, r.scenarios)}</td>
              <td className="num">{formatCompact(tokenTotal(r.totals.tokens), locale)}</td>
              <td className="num">{durationText(t, r.wallMs)}</td>
              <td className="num">{formatNumber(r.counts.needed, locale)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="factory-record-list">
        {records.map((r) => (
          <Disclosure key={r.orderId} label={t('factory.records.details', { seq: r.seq, title: r.title })}>
            <RecordDetail record={r} appId={appId} locale={locale} />
          </Disclosure>
        ))}
      </div>
    </>
  )
}

/** The rows of the scorecard. Partly verified has its own row and is in none of the others. */
export function scorecardRows(t: Translate, card: Scorecard, locale: Locale): { key: string; label: string; value: string }[] {
  const of = (n: number, total: number): string => t('factory.score.of', { n, total })
  const i = card.interventions
  return [
    { key: 'orders', label: t('factory.score.orders'), value: card.discarded ? t('factory.score.ordersDiscarded', { n: card.orders, discarded: card.discarded }) : String(card.orders) },
    { key: 'pr', label: t('factory.score.reachedPr'), value: of(card.reachedPr, card.orders) + (card.reachedPr ? ` (${t(card.published ? 'factory.score.pushed' : 'factory.score.dryRun', { n: card.published })})` : '') },
    { key: 'accepted', label: t('factory.score.accepted'), value: of(card.acceptedWithoutEdits, card.reachedPr) + (card.acceptanceUnknown ? ` (${t('factory.score.notSaid', { n: card.acceptanceUnknown })})` : '') },
    { key: 'verified', label: t('factory.score.verified'), value: of(card.verified, card.orders) },
    { key: 'partly', label: t('factory.score.partly'), value: String(card.partlyVerified) },
    { key: 'scenarios', label: t('factory.score.scenarios'), value: t('factory.records.scenarios', card.scenarios) },
    { key: 'tries', label: t('factory.score.tries'), value: t('factory.score.triesValue', { tries: card.tries, failed: card.failedTries }) },
    { key: 'turns', label: t('factory.score.turns'), value: formatNumber(card.turns, locale) },
    { key: 'tokens', label: t('factory.score.tokens'), value: formatCompact(card.tokens, locale) },
    { key: 'cost', label: t('factory.score.cost'), value: centsText(card.cents, locale) },
    { key: 'running', label: t('factory.score.running'), value: durationText(t, card.runMs) },
    { key: 'avg', label: t('factory.score.avg'), value: card.avgMsToPr !== undefined ? t('factory.score.avgValue', { time: durationText(t, card.avgMsToPr), tokens: formatCompact(card.avgTokensPerPr ?? 0, locale) }) : t('factory.none') },
    { key: 'needed', label: t('factory.score.needed'), value: t('factory.score.neededValue', { n: i.needed, approvals: i.approvals, extra: i.extraAsks }) },
    { key: 'limit', label: t('factory.score.limit'), value: t('factory.score.limitValue', { n: card.usageLimit.pauses, time: durationText(t, card.usageLimit.waitedMs) }) },
    { key: 'review', label: t('factory.score.review'), value: card.review.orders ? t('factory.score.reviewValue', { minutes: card.review.minutes, n: card.review.orders }) : t('factory.score.notSaidAll') }
  ]
}

function ScorecardTable({ appName, card }: { appName: string; card: Scorecard }) {
  const t = useT()
  const locale = useLocale()
  return (
    <>
      <p className="faint small">{t('factory.score.partlyNote')}</p>
      <table className="factory-table">
        <caption className="sr-only">{t('factory.score.caption', { app: appName })}</caption>
        <thead>
          <tr>
            <th scope="col">{t('factory.score.col.measure')}</th>
            <th scope="col">{t('factory.score.col.value')}</th>
          </tr>
        </thead>
        <tbody>
          {scorecardRows(t, card, locale).map((r) => (
            <tr key={r.key} data-row={r.key}>
              <th scope="row">{r.label}</th>
              <td className="num">{r.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

type RecordsTab = 'orders' | 'scorecard'

export function FactoryRecords({ appId, appName, records, scorecard }: { appId: string; appName: string; records: OrderRecord[]; scorecard: Scorecard }) {
  const t = useT()
  const [tab, setTab] = useState<RecordsTab>('orders')
  return (
    <Tabs value={tab} onChange={(v) => setTab(v as RecordsTab)}>
      <TabList label={t('factory.records.tabs', { app: appName })}>
        <Tab value="orders">{t('factory.records.tab.orders')}</Tab>
        <Tab value="scorecard">{t('factory.records.tab.scorecard')}</Tab>
      </TabList>
      <TabPanel value="orders" className="factory-packet-panel">
        <RecordsTable appId={appId} appName={appName} records={records} />
      </TabPanel>
      <TabPanel value="scorecard" className="factory-packet-panel">
        <ScorecardTable appName={appName} card={scorecard} />
      </TabPanel>
    </Tabs>
  )
}
