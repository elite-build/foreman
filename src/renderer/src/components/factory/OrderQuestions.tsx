// Shape's questions (docs/research/software-factory-impl-2.md §5.2, mock 03 frame 2): asked all at once, the recommended
// answer picked for each. Read only (D38): choosing only composes `foreman factory answer …`, and Copy writes it to the
// clipboard. A question's text and its answers are Shape's own words, shown as they are.
import { useState } from 'react'
import { answerCommand, type FactoryAppView } from '../../../../shared/factoryView'
import { useT } from '../../i18n'
import { Card, RadioList, Tag, TextInput } from '../../ui'
import { CopyCommand } from './CopyCommand'
import '../../styles/factory.css'

type Choice = 'recommended' | 'other'

export function OrderQuestions({ view }: { view: FactoryAppView }) {
  const t = useT()
  const [choice, setChoice] = useState<Record<string, Choice>>({})
  const [typed, setTyped] = useState<Record<string, string>>({})
  const open = (view.questions ?? []).filter((q) => q.answer === undefined)
  if (open.length === 0) return null
  const custom: Record<string, string> = {}
  for (const q of open) if (choice[q.id] === 'other' && typed[q.id]?.trim()) custom[q.id] = typed[q.id].trim()
  const unfinished = open.some((q) => choice[q.id] === 'other' && !typed[q.id]?.trim())
  const command = answerCommand(view.app.name, custom)
  return (
    <section className="factory-questions" aria-labelledby="factory-questions">
      <h3 id="factory-questions" className="factory-heading">
        {t('factory.questions.heading', { app: view.app.name })}
      </h3>
      <p className="faint small">{t('factory.questions.intro')}</p>
      <ul className="factory-question-list">
        {open.map((q) => {
          const picked = choice[q.id] ?? 'recommended'
          return (
            <Card as="li" key={q.id} className="factory-question">
              <RadioList
                legend={
                  <>
                    <span className="mono">{q.id}</span> {q.text}
                  </>
                }
                value={picked}
                onChange={(v: Choice) => setChoice((c) => ({ ...c, [q.id]: v }))}
                options={[
                  {
                    value: 'recommended',
                    label: (
                      <>
                        {q.recommended} <Tag>{t('factory.questions.recommended')}</Tag>
                      </>
                    )
                  },
                  {
                    value: 'other',
                    label: t('factory.questions.other'),
                    extra:
                      picked === 'other' ? (
                        <TextInput aria-label={t('factory.questions.otherLabel', { id: q.id })} value={typed[q.id] ?? ''} onChange={(e) => setTyped((s) => ({ ...s, [q.id]: e.target.value }))} />
                      ) : undefined
                  }
                ]}
              />
            </Card>
          )
        })}
      </ul>
      <div className="factory-questions-foot">
        <code className="mono small factory-command">{command}</code>
        {unfinished ? <span className="faint small">{t('factory.questions.unfinished')}</span> : <CopyCommand command={command} forRef={t('factory.questions.copyFor', { app: view.app.name })} />}
      </div>
    </section>
  )
}
