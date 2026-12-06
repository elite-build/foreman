// Answering one request: what has been picked or typed, whether a call is in flight, and the call itself. The request's
// message (RequestMessage) and the bar at the bottom (AnswerBar) read the same state, so a pick in one is the other's button.
import { useState } from 'react'
import type { ApprovalRequest, ApprovalResponse, Question } from '@shared/types'
import type { ComputerLink } from '../../api/connection'

interface Draft {
  id: string
  /** A note on a denial, or feedback on a plan. */
  note: string
  picks: Record<number, string[]>
  /** The typed answer to a question. Present (even empty) once the "Something else" row is open. */
  other: Record<number, string>
  /** The choice of a flow's pick. */
  chosen: string | null
  error: string | null
}

const blank = (id: string): Draft => ({ id, note: '', picks: {}, other: {}, chosen: null, error: null })

export interface Answer {
  request: ApprovalRequest
  /** This phone may answer (operate access). */
  canAnswer: boolean
  /** The action in flight, by name; null when none. */
  sending: string | null
  busy: boolean
  error: string | null
  note: string
  setNote(value: string): void
  picks: Record<number, string[]>
  other: Record<number, string>
  chosen: string | null
  setChosen(step: string): void
  choose(index: number, question: Question, label: string): void
  openOther(index: number, question: Question): void
  typeOther(index: number, question: Question, value: string): void
  /** Every question has an answer. */
  complete: boolean
  /** What the Send button says it sends: the answer, or "answers" for several questions. */
  answerText: string
  respond(key: string, response: ApprovalResponse): Promise<void>
  sendAnswers(): Promise<void>
}

const MAX_SHOWN = 18

function questionsOf(request: ApprovalRequest): Question[] {
  return request.kind === 'question' ? request.questions : []
}

export function useAnswer(link: ComputerLink, request: ApprovalRequest | null): Answer | null {
  const [stored, setStored] = useState<Draft>(blank(''))
  const [sending, setSending] = useState<string | null>(null)
  if (!request) return null

  // The draft belongs to one request: the next request starts blank.
  const draft = stored.id === request.id ? stored : blank(request.id)
  // Functional, so an answer that arrives after an await patches the draft as it is then, not as it was.
  const patch = (changes: Partial<Draft>) => setStored((prev) => ({ ...(prev.id === request.id ? prev : blank(request.id)), ...changes }))
  const questions = questionsOf(request)

  const answerFor = (i: number): string => [...(draft.picks[i] ?? []), (draft.other[i] ?? '').trim()].filter(Boolean).join(', ')
  const complete = questions.length > 0 && questions.every((_, i) => answerFor(i) !== '')

  const respond = async (key: string, response: ApprovalResponse) => {
    setSending(key)
    patch({ error: null })
    try {
      await link.call('respondApproval', request.id, response, 'phone')
    } catch (err) {
      patch({ error: err instanceof Error && err.message ? err.message : 'The answer did not reach the computer.' })
    } finally {
      setSending(null)
    }
  }

  const sendAnswers = () => {
    const answers: Record<string, string> = {}
    questions.forEach((q, i) => {
      answers[q.question] = answerFor(i) || '(no answer)'
    })
    return respond('answer', { kind: 'question', answers })
  }

  const text = questions.length === 1 ? answerFor(0) : ''
  const shown = text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN - 1)}…` : text

  return {
    request,
    canAnswer: link.scopes.includes('operate'),
    sending,
    busy: sending !== null,
    error: draft.error,
    note: draft.note,
    setNote: (note) => patch({ note }),
    picks: draft.picks,
    other: draft.other,
    chosen: draft.chosen,
    setChosen: (chosen) => patch({ chosen }),
    choose: (i, q, label) => {
      if (!q.multiSelect) {
        // One answer: choosing an option puts the typed answer away.
        const other = { ...draft.other }
        delete other[i]
        patch({ picks: { ...draft.picks, [i]: [label] }, other })
        return
      }
      const current = draft.picks[i] ?? []
      patch({ picks: { ...draft.picks, [i]: current.includes(label) ? current.filter((l) => l !== label) : [...current, label] } })
    },
    openOther: (i, q) => patch({ other: { ...draft.other, [i]: draft.other[i] ?? '' }, picks: q.multiSelect ? draft.picks : { ...draft.picks, [i]: [] } }),
    typeOther: (i, q, value) => patch({ other: { ...draft.other, [i]: value }, picks: q.multiSelect ? draft.picks : { ...draft.picks, [i]: [] } }),
    complete,
    answerText: questions.length > 1 ? 'answers' : shown,
    respond,
    sendAnswers
  }
}
