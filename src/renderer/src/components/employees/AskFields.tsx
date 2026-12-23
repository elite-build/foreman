// The fields of an employee's questions (docs/ai-employees.md §6.4, §15): Priya's questions before she plans
// (ProjectPage's QuestionsCard) and any employee's ask_person (EmployeeDecisions' QuestionDecision) answer the same way.
// Each option shows the line of what it means; the one the employee would pick carries a "Recommended" tag and why.
// Nothing is picked for the person: "Use <name>'s picks for the rest" fills only the questions still unanswered, and
// nothing is sent until they send. Composed from the design system (RadioList, Checkbox, Field, Tag, Button).
import { answerFrom, canFillRecommended, fillRecommended, type AskItem } from '../../../../shared/asks'
import { MAX_ANSWER } from '../../../../shared/employeeWork'
import { useT } from '../../i18n'
import { Button, Checkbox, Field, Kbd, RadioList, Tag, TextArea } from '../../ui'

/** What was picked in each question (option indexes as strings, 'own' for the person's words), by question. */
export type AskPicks = Record<number, string[]>
/** What the person wrote for each question. */
export type AskOwn = Record<number, string>

/** One answer per question from what was picked and written ('' for one not answered yet). */
export function askAnswers(items: readonly AskItem[], picks: AskPicks, own: AskOwn): string[] {
  return items.map((item, i) => answerFrom(item, picks[i] ?? [], own[i] ?? ''))
}

/** Pick option `n` of a question in place of what was picked (a radio), or toggle it (several may be picked). */
export function pickOption(item: AskItem, picked: readonly string[], value: string): string[] {
  if (!item.multi) return [value]
  return picked.includes(value) ? picked.filter((p) => p !== value) : [...picked, value]
}

/**
 * One question's answer fields, without the question's own words (the card says them): its options (each with what it
 * means, the recommended one tagged with why), "In my own words", or only a text box when it has no options.
 */
export function AskItemFields({
  item,
  name,
  picked,
  own,
  onPick,
  onOwn,
  keyHints,
  rows = 2,
  legend
}: {
  item: AskItem
  // The employee who asks, for "Why Priya would pick it".
  name: string
  picked: readonly string[]
  own: string
  onPick: (picked: string[]) => void
  onOwn: (text: string) => void
  // Show keys 1 to n beside the options (the card handles them).
  keyHints?: boolean
  rows?: number
  // A visible name for the options (a card already named by the question): else the question, hidden.
  legend?: string
}) {
  const t = useT()
  const hasOptions = item.options.length > 0
  const ownField = (
    <Field label={t(hasOptions ? 'employees.question.own' : 'employees.question.answer')} description={hasOptions ? undefined : item.why}>
      {(c) => <TextArea {...c} rows={rows} maxLength={MAX_ANSWER} value={own} onChange={(e) => onOwn(e.target.value)} />}
    </Field>
  )
  if (!hasOptions) return ownField
  const label = (text: string, n: number) => (
    <>
      {keyHints && <Kbd aria-hidden="true">{n + 1}</Kbd>} {text}
      {item.recommended === n && (
        <>
          {' '}
          <Tag tone="ok">{t('employees.ask.recommended')}</Tag>
        </>
      )}
    </>
  )
  const description = (n: number) => {
    const detail = item.options[n].detail
    const why = item.recommended === n && item.whyRecommended ? t('employees.ask.whyPick', { name, why: item.whyRecommended }) : ''
    if (!detail && !why) return undefined
    return (
      <>
        {detail && <span className="employee-ask-line">{detail}</span>}
        {why && <span className="employee-ask-line">{why}</span>}
      </>
    )
  }
  const toggle = (value: string) => onPick(pickOption(item, picked, value))
  if (item.multi)
    return (
      <>
        {item.why && <span className="employee-faint">{item.why}</span>}
        <div className="employee-ask-multi" role="group" aria-label={legend ?? item.question}>
          <span className="employee-faint">{t('employees.ask.pickAny')}</span>
          {item.options.map((o, n) => (
            <Checkbox key={o.label} checked={picked.includes(String(n))} onChange={() => toggle(String(n))}>
              <span className="employee-ask-option">
                <span>{label(o.label, n)}</span>
                {description(n)}
              </span>
            </Checkbox>
          ))}
          <Checkbox checked={picked.includes('own')} onChange={() => toggle('own')}>
            {keyHints && <Kbd aria-hidden="true">{item.options.length + 1}</Kbd>} {t('employees.question.ownOption')}
          </Checkbox>
          {picked.includes('own') && ownField}
        </div>
      </>
    )
  return (
    <>
      {item.why && <span className="employee-faint">{item.why}</span>}
      <RadioList
        legend={legend ?? item.question}
        hideLegend={!legend}
        value={picked[0]}
        onChange={(v) => onPick([v])}
        options={[
          ...item.options.map((o, n) => ({ value: String(n), label: label(o.label, n), description: description(n) })),
          {
            value: 'own',
            label: (
              <>
                {keyHints && <Kbd aria-hidden="true">{item.options.length + 1}</Kbd>} {t('employees.question.ownOption')}
              </>
            ),
            ...(picked[0] === 'own' ? { extra: ownField } : {})
          }
        ]}
      />
    </>
  )
}

/**
 * "Use <name>'s picks for the rest": shown while a question still unanswered has a recommendation. It fills those only;
 * what the person picked or wrote stays.
 */
export function UsePicksButton({ items, picks, answers, name, onPicks, disabled }: { items: readonly AskItem[]; picks: AskPicks; answers: readonly string[]; name: string; onPicks: (picks: AskPicks) => void; disabled?: boolean }) {
  const t = useT()
  const answered = (i: number) => Boolean(answers[i])
  if (!canFillRecommended(items, answered)) return null
  return (
    <Button size="sm" disabled={disabled} title={t('employees.ask.usePicksHint', { name })} onClick={() => onPicks(fillRecommended(items, picks, answered))}>
      {t('employees.ask.usePicks', { name })}
    </Button>
  )
}
