// Shape's questions (mock 16 B), on the App tab beside Shape's files: asked all at once, the recommended answer picked for
// each, with Send answers in a bar under the page. A question's text, its reason and its answers are Shape's own words.
import { useState } from 'react'
import { answerCommand, type FactoryAppView } from '../../../../shared/factoryView'
import { useT } from '../../i18n'
import { Button, Card, RadioList, Tag, TextInput } from '../../ui'
import { act, ElsewhereNote, FootBar, useCanAct } from './act'
import { CopyCommand } from './CopyCommand'
import '../../styles/factory.css'

type Choice = 'recommended' | 'other'

export function OrderQuestions({ view }: { view: FactoryAppView }) {
  const t = useT()
  const canAct = useCanAct()
  const [choice, setChoice] = useState<Record<string, Choice>>({})
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const open = (view.questions ?? []).filter((q) => q.answer === undefined)
  if (open.length === 0) return null
  const custom: Record<string, string> = {}
  for (const q of open) if (choice[q.id] === 'other' && typed[q.id]?.trim()) custom[q.id] = typed[q.id].trim()
  const unfinished = open.some((q) => choice[q.id] === 'other' && !typed[q.id]?.trim())
  const own = Object.keys(custom).length
  const send = async () => {
    setBusy(true)
    await act({ kind: 'answer', appId: view.app.id, answers: custom })
    setBusy(false)
  }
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
              {q.why && <p className="faint small">{q.why}</p>}
            </Card>
          )
        })}
      </ul>
      <FootBar label={t('factory.questions.bar')}>
        <span className="factory-bar-what faint small">{unfinished ? t('factory.questions.unfinished') : t('factory.questions.count', { total: open.length, recommended: open.length - own, own })}</span>
        {!unfinished && <CopyCommand command={answerCommand(view.app.name, custom)} forRef={t('factory.questions.copyFor', { app: view.app.name })} />}
        {canAct ? (
          <Button variant="primary" disabled={unfinished || busy} onClick={() => void send()}>
            {t('factory.questions.send')}
          </Button>
        ) : (
          <ElsewhereNote />
        )}
      </FootBar>
    </section>
  )
}
