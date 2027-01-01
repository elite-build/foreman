// The floor at the usage limit (docs/research/software-factory-impl-2.md §5.2, mock 13): when the plan's usage limit is
// reached every running line stops at once, and nothing fails. A banner says so and when work resumes, a table lists the work
// orders (and app lines) that wait, where they stopped, when they carry on and how much of their budget they have used
// (budgets are in model calls, as turns), and the apps' budgets sit under it. A line whose reset time isn't known
// has Resume (and the command to copy); the others resume by themselves.
import type { FactoryAppView } from '../../../../shared/factoryView'
import { formatClock } from '../../../../shared/i18n/time'
import { useLocale, useT } from '../../i18n'
import { Button, Callout, Status } from '../../ui'
import { act, useCanAct } from './act'
import { Budget } from './FactoryBoard'
import { CopyCommand } from './CopyCommand'
import { STATION_WORD, STATUS_TONE, STATUS_WORD } from './words'
import '../../styles/factory.css'

interface Waiting {
  key: string
  appId: string
  orderId?: string
  ref: string
  title?: string
  station: string
  resetsAt?: string
  budget: { turnLimit?: number; turnsUsed?: number }
  command?: string
}

function waiting(apps: readonly FactoryAppView[]): Waiting[] {
  const out: Waiting[] = []
  for (const v of apps) {
    const { app } = v
    if (v.pausedFor && app.status === 'paused') out.push({ key: app.id, appId: app.id, ref: app.name, station: app.station, resetsAt: v.pausedFor.resetsAt, budget: app, command: v.command })
    for (const o of v.orders) {
      if (o.status === 'paused' && o.pausedFor && !o.discarded) out.push({ key: o.id, appId: app.id, orderId: o.id, ref: o.ref, title: o.title, station: o.station, resetsAt: o.pausedFor.resetsAt, budget: o, command: o.command })
    }
  }
  return out
}

export function UsageLimit({ apps }: { apps: readonly FactoryAppView[] }) {
  const t = useT()
  const locale = useLocale()
  const canAct = useCanAct()
  const rows = waiting(apps)
  if (rows.length === 0) return null
  // The first time any of them resumes: a reset the line was told about, soonest first.
  const known = rows.flatMap((r) => (r.resetsAt ? [r.resetsAt] : [])).sort()
  const counted = apps.filter((v) => rows.some((r) => r.ref === v.app.name || r.ref.startsWith(`${v.app.name}/`)))
  return (
    <section className="factory-section" aria-labelledby="factory-limit">
      <h2 id="factory-limit" className="factory-heading">
        {t('factory.limit.heading')}
      </h2>
      <Callout tone="info" title={t('factory.limit.title')}>
        {known.length > 0 ? t('factory.limit.until', { time: formatClock(known[0], locale) }) : t('factory.limit.unknown')} {t('factory.limit.body', { count: rows.length })}
      </Callout>
      <table className="factory-table">
        <caption className="sr-only">{t('factory.limit.caption', { count: rows.length })}</caption>
        <thead>
          <tr>
            <th scope="col">{t('factory.limit.col.order')}</th>
            <th scope="col">{t('factory.limit.col.station')}</th>
            <th scope="col">{t('factory.limit.col.resumes')}</th>
            <th scope="col">{t('factory.limit.col.budget')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">
                <span className="mono">{r.ref}</span> {r.title}
              </th>
              <td>{t(STATION_WORD[r.station])}</td>
              <td>
                <span className="factory-resumes">
                  <Status tone={STATUS_TONE.paused} label={t(STATUS_WORD.paused)} />{' '}
                  <span>{r.resetsAt ? t('factory.limit.resumesAt', { time: formatClock(r.resetsAt, locale) }) : t('factory.limit.resumeUnknown')}</span>
                  {!r.resetsAt && canAct && (
                    <Button size="sm" aria-label={t('factory.limit.resume', { ref: r.ref })} onClick={() => void act({ kind: 'resume', appId: r.appId, ...(r.orderId ? { orderId: r.orderId } : {}) })}>
                      {t('factory.card.resume')}
                    </Button>
                  )}
                  {!r.resetsAt && r.command && <CopyCommand command={r.command} forRef={r.ref} />}
                </span>
              </td>
              <td>
                <Budget row={r.budget} label={r.ref} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3 className="factory-subheading">{t('factory.limit.budgets')}</h3>
      <ul className="factory-budgets">
        {counted.map((v) => (
          <li key={v.app.id}>
            <span className="mono">{v.app.name}</span>
            <Budget row={v.app} label={v.app.name} />
          </li>
        ))}
      </ul>
      <p className="faint small">{t('factory.limit.note')}</p>
    </section>
  )
}
