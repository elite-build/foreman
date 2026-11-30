// What an employee will send off this computer without asking you (docs/ai-employees.md §5.3), at hire (Pick a job's
// Who you get) and on the approve page: the held push's "Leaves this computer" tag and "can't be undone", the actions,
// and the line that says where to make it ask first. The grant stands (decisions.md, 2026-11-17); this only shows it.
import { useT } from '../../i18n'
import { Tag } from '../../ui'
import type { LeavesLine } from './words'

export function LeavesGroup({ id, name, lines, foot }: { id: string; name: string; lines: LeavesLine[]; foot: string }) {
  const t = useT()
  if (!lines.length) return null
  const count = lines.length
  const allFinal = lines.every((line) => line.cantUndo)
  return (
    <section id={id} className="employee-leaves" aria-labelledby={`${id}-lede`}>
      <p id={`${id}-lede`} className="employee-leaves-lede">
        <Tag tone="warn">{t('decision.leaves')}</Tag> {allFinal ? t('employees.plan.leaves.lede', { name, count }) : t('employees.plan.leaves.ledeSome', { name, count })}
      </p>
      <ul className="employee-plan-bullets">
        {lines.map((line, i) => (
          <li key={i}>
            {line.text}
            {!allFinal && line.cantUndo && <span className="employee-faint"> {t('employees.plan.leaves.cantUndo')}</span>}
          </li>
        ))}
      </ul>
      <p className="employee-faint">{foot}</p>
    </section>
  )
}
