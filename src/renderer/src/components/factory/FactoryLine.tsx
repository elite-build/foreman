// The line and its crew (docs/research/software-factory-impl-2.md §5.2, mock 07 A): a read-only table, one row a station:
// who works it, on which model, what it may do, its limits and whether it runs in the sealed box. The line is fixed in
// this version, so nothing here edits, sorts or selects. Models and limits are the pinned ones the stations run with.
import type { FactoryLineView, FactoryStationView } from '../../../../shared/factoryView'
import type { OrderStation } from '../../../../shared/factory'
import type { PlainKey } from '../../../../shared/i18n'
import { useT } from '../../i18n'
import { Callout, HardHat, type HardHatColour, Tag } from '../../ui'
import { STATION_WORD } from './words'
import '../../styles/factory.css'

// A fixed hat for each role: who someone is, never a state.
const HAT: Record<string, HardHatColour> = { spec: 'orange', tests: 'teal', build: 'blue', review: 'purple', shape: 'green' }
const ROLE_WORD: Record<string, PlainKey> = {
  shape: 'factory.line.role.shape',
  spec: 'factory.line.role.spec',
  tests: 'factory.line.role.tests',
  build: 'factory.line.role.build',
  review: 'factory.line.role.review'
}
const MAY_WORD: Record<OrderStation, PlainKey | undefined> = {
  spec: undefined,
  approve: 'factory.line.may.approve',
  tests: undefined,
  build: undefined,
  verify: 'factory.line.may.verify',
  review: undefined,
  'pull-request': 'factory.line.may.pullRequest'
}
const ACCESS_WORD = { write: 'factory.line.may.write', read: 'factory.line.may.read', shell: 'factory.line.may.shell' } as const

function Row({ s }: { s: FactoryStationView }) {
  const t = useT()
  const station = t(STATION_WORD[s.station])
  const may = s.access ? ACCESS_WORD[s.access] : MAY_WORD[s.station]
  return (
    <tr>
      <th scope="row">{station}</th>
      <td>
        {s.who === 'agent' ? (
          <span className="factory-crew">
            <HardHat colour={HAT[s.station] ?? 'slate'} size={20} decorative />
            {t(ROLE_WORD[s.station])}
          </span>
        ) : (
          t(s.who === 'person' ? 'factory.line.who.person' : 'factory.line.who.foreman')
        )}
      </td>
      <td className="factory-nowrap">{s.model ? <Tag mono>{s.model}</Tag> : t('factory.line.noModel')}</td>
      <td>{may ? t(may) : t('factory.none')}</td>
      <td>
        {s.turns !== undefined && s.minutes !== undefined && s.tries !== undefined
          ? t('factory.line.limits', { turns: s.turns, minutes: s.minutes, tries: s.tries })
          : s.tries !== undefined
            ? t('factory.line.limits.tries', { tries: s.tries })
            : t('factory.none')}
      </td>
      <td>{t(s.sealed ? 'factory.line.box.yes' : 'factory.line.box.no')}</td>
    </tr>
  )
}

export function FactoryLine({ line }: { line: FactoryLineView }) {
  const t = useT()
  return (
    <section className="factory-section" aria-labelledby="factory-line">
      <h3 id="factory-line" className="factory-heading">
        {t('factory.line.heading', { name: line.name, version: line.version })}
      </h3>
      <Callout tone="info">{t('factory.line.fixed')}</Callout>
      <table className="factory-table">
        <caption className="sr-only">{t('factory.line.caption', { name: line.name, version: line.version })}</caption>
        <thead>
          <tr>
            <th scope="col">{t('factory.line.col.station')}</th>
            <th scope="col">{t('factory.line.col.who')}</th>
            <th scope="col">{t('factory.line.col.model')}</th>
            <th scope="col">{t('factory.line.col.may')}</th>
            <th scope="col">{t('factory.line.col.limits')}</th>
            <th scope="col">{t('factory.line.col.box')}</th>
          </tr>
        </thead>
        <tbody>
          {line.stations.map((s) => (
            <Row key={s.station} s={s} />
          ))}
        </tbody>
      </table>
      <p className="faint small">{t('factory.line.box.note')}</p>
      <h4 className="factory-subheading">{t('factory.line.frozen.heading')}</h4>
      <ul className="factory-names">
        {line.frozen.map((p) => (
          <li key={p}>
            <Tag mono>{p}</Tag>
          </li>
        ))}
      </ul>
    </section>
  )
}
