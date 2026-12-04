import { useState } from 'react'
import { View } from 'react-native'
import { Check, X } from 'lucide-react-native'
import type { ApprovalRequest, ApprovalResponse, Question } from '@shared/types'
import type { ComputerLink } from '../api/connection'
import { Button, Card, CodeBlock, Text, TextField } from '../ui'
import { size, useTheme } from '../theme'

type GateRequest = Extract<ApprovalRequest, { kind: 'gate' }>
type PickRequest = Extract<ApprovalRequest, { kind: 'pick' }>

export interface RequestCardProps {
  link: ComputerLink
  request: ApprovalRequest
  /** In the inbox: no card, and the answers are as short as they can be. */
  compact?: boolean
  onAnswered?(): void
}

const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit']
const CLAMP_LINES = 8
const COMPACT_LINES = 3
const JSON_LINES = 6

function toolTitle(toolName: string): string {
  if (toolName === 'Bash') return 'Wants to run a command'
  if (EDIT_TOOLS.includes(toolName)) return 'Wants to edit a file'
  return `Wants to use ${toolName}`
}

/** The text a tool request is about: the command, the file, or the input as JSON. */
function toolDetail(toolName: string, input: Record<string, unknown>): { text: string; json: boolean } {
  if (toolName === 'Bash' && typeof input.command === 'string') return { text: input.command, json: false }
  if (EDIT_TOOLS.includes(toolName) && typeof input.file_path === 'string') return { text: input.file_path, json: false }
  return { text: JSON.stringify(input, null, 2), json: true }
}

export function RequestCard({ link, request, compact = false, onAnswered }: RequestCardProps) {
  const theme = useTheme()
  const [sending, setSending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Reveals the note (deny with a note) or the feedback (ask for changes) field; `typed` is what is in it.
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [picks, setPicks] = useState<Record<number, string[]>>({})
  const [other, setOther] = useState<Record<number, string>>({})

  const canAnswer = link.scopes.includes('operate')
  const busy = sending !== null

  const send = async (key: string, response: ApprovalResponse) => {
    setSending(key)
    setError(null)
    try {
      await link.call('respondApproval', request.id, response, 'phone')
      onAnswered?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The answer did not reach the computer.')
    } finally {
      setSending(null)
    }
  }

  const sendable = (key: string) => ({ disabled: busy, busy: sending === key })

  // Questions: the answer for one question is its chosen labels and the typed text, joined.
  const questions: Question[] = request.kind === 'question' ? request.questions : []
  const answerFor = (i: number): string => [...(picks[i] ?? []), (other[i] ?? '').trim()].filter(Boolean).join(', ')
  const complete = questions.length > 0 && questions.every((_, i) => answerFor(i) !== '')
  const buildAnswers = (): Record<string, string> => {
    const answers: Record<string, string> = {}
    questions.forEach((q, i) => {
      answers[q.question] = answerFor(i) || '(no answer)'
    })
    return answers
  }

  const choose = (i: number, q: Question, label: string) => {
    if (!q.multiSelect) {
      if (compact && questions.length === 1) {
        const typedText = (other[i] ?? '').trim()
        void send('answer', { kind: 'question', answers: { [q.question]: [label, typedText].filter(Boolean).join(', ') } })
        return
      }
      setPicks((prev) => ({ ...prev, [i]: [label] }))
      return
    }
    setPicks((prev) => {
      const current = prev[i] ?? []
      return { ...prev, [i]: current.includes(label) ? current.filter((l) => l !== label) : [...current, label] }
    })
  }

  // Tool requests
  const renderTool = (req: Extract<ApprovalRequest, { kind: 'tool' }>) => {
    const detail = toolDetail(req.toolName, req.input)
    return (
      <>
        <Text variant="heading">{toolTitle(req.toolName)}</Text>
        {'subagent' in req && req.subagent ? <Text variant="small">From subagent: {req.subagent.name}</Text> : null}
        <CodeBlock text={detail.text} maxLines={detail.json ? JSON_LINES : undefined} />
        {req.reason ? <Text variant="soft">{req.reason}</Text> : null}
        {canAnswer ? (
          <>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: size.gap }}>
              <Button label="Approve" variant="primary" icon={Check} {...sendable('approve')} onPress={() => void send('approve', { kind: 'tool', allow: true })} />
              <Button label="Deny" variant="secondary" icon={X} {...sendable('deny')} onPress={() => void send('deny', { kind: 'tool', allow: false })} />
            </View>
            {req.alternate === 'always-allow' ? (
              <View style={{ gap: 4 }}>
                <Button label="Always allow" variant="quiet" {...sendable('always')} onPress={() => void send('always', { kind: 'tool', allow: true, alternate: true })} />
                {req.alwaysScope ? <Text variant="small">Always allows: {req.alwaysScope}</Text> : null}
              </View>
            ) : null}
            {req.alternate === 'edits-for-session' ? (
              <Button label="Allow edits in this chat" variant="quiet" {...sendable('edits')} onPress={() => void send('edits', { kind: 'tool', allow: true, alternate: true })} />
            ) : null}
            {compact ? null : (
              <>
                <Button label="Deny with a note" variant="quiet" disabled={busy} onPress={() => setOpen((v) => !v)} />
                {open ? (
                  <>
                    <TextField label="Note for the agent" value={typed} onChangeText={setTyped} multiline />
                    <Button
                      label="Deny with this note"
                      variant="secondary"
                      disabled={busy || typed.trim() === ''}
                      busy={sending === 'note'}
                      onPress={() => void send('note', { kind: 'tool', allow: false, message: typed.trim() })}
                    />
                  </>
                ) : null}
              </>
            )}
          </>
        ) : null}
      </>
    )
  }

  // Questions
  const renderQuestions = (req: Extract<ApprovalRequest, { kind: 'question' }>) => (
    <>
      {'subagent' in req && req.subagent ? <Text variant="small">From subagent: {req.subagent.name}</Text> : null}
      {questions.map((q, i) => {
        const chosen = picks[i] ?? []
        return (
          <View key={`${i}-${q.question}`} style={{ gap: 6 }}>
            {q.header ? <Text variant="small" style={{ fontWeight: '600' }}>{q.header}</Text> : null}
            <Text variant="body" style={{ fontWeight: '600' }}>{q.question}</Text>
            {canAnswer ? (
              q.options.map((option) => {
                const selected = chosen.includes(option.label)
                return (
                  <View key={option.label} style={{ gap: 2 }}>
                    <Button
                      label={option.label}
                      variant={selected ? 'primary' : 'secondary'}
                      icon={selected ? Check : undefined}
                      full
                      disabled={busy}
                      accessibilityHint={selected ? 'Selected' : undefined}
                      onPress={() => choose(i, q, option.label)}
                    />
                    {option.description ? <Text variant="small">{option.description}</Text> : null}
                  </View>
                )
              })
            ) : (
              <Text variant="muted">{q.options.map((o) => o.label).join(' · ')}</Text>
            )}
            {canAnswer ? (
              <TextField
                label="Something else"
                value={other[i] ?? ''}
                placeholder="Type an answer"
                onChangeText={(value) => setOther((prev) => ({ ...prev, [i]: value }))}
              />
            ) : null}
          </View>
        )
      })}
      {canAnswer ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: size.gap }}>
          <Button
            label="Send answer"
            variant="primary"
            icon={Check}
            disabled={busy || !complete}
            busy={sending === 'answer'}
            onPress={() => void send('answer', { kind: 'question', answers: buildAnswers() })}
          />
          <Button label="Skip" variant="quiet" {...sendable('skip')} onPress={() => void send('skip', { kind: 'question', skipped: true, answers: {} })} />
        </View>
      ) : null}
    </>
  )

  // Plans
  const renderPlan = (req: Extract<ApprovalRequest, { kind: 'plan' }>) => {
    const lines = req.plan.split('\n').length
    const limit = compact ? COMPACT_LINES : CLAMP_LINES
    const clamped = !expanded && lines > limit
    return (
      <>
        <Text variant="heading">Plan to review</Text>
        <Text variant="soft" numberOfLines={clamped ? limit : undefined}>{req.plan}</Text>
        {clamped ? <Button label="Show all" variant="quiet" small onPress={() => setExpanded(true)} /> : null}
        {canAnswer ? (
          <>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: size.gap }}>
              <Button label="Approve plan" variant="primary" icon={Check} {...sendable('approve')} onPress={() => void send('approve', { kind: 'plan', approve: true })} />
              <Button label="Ask for changes" variant="secondary" disabled={busy} onPress={() => setOpen((v) => !v)} />
            </View>
            {open ? (
              <>
                <TextField label="Feedback on the plan" value={typed} onChangeText={setTyped} multiline />
                <Button
                  label="Send"
                  variant="secondary"
                  disabled={busy || typed.trim() === ''}
                  busy={sending === 'feedback'}
                  onPress={() => void send('feedback', { kind: 'plan', approve: false, feedback: typed.trim() })}
                />
              </>
            ) : null}
          </>
        ) : null}
      </>
    )
  }

  // A flow's gate: the person decides whether the run goes on.
  const renderGate = (req: GateRequest) => (
    <>
      <Text variant="small">{req.flowName} · {req.step}</Text>
      <Text variant="heading">{req.ask}</Text>
      {req.show.map((item, i) => (
        <Text key={i} variant="muted">{item.summary}</Text>
      ))}
      {canAnswer ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: size.gap }}>
          <Button label="Continue" variant="primary" icon={Check} {...sendable('continued')} onPress={() => void send('continued', { kind: 'gate', answer: 'continued' })} />
          <Button label="Send back" variant="secondary" {...sendable('sent-back')} onPress={() => void send('sent-back', { kind: 'gate', answer: 'sent-back' })} />
          <Button label="Stop" variant="danger" {...sendable('stopped')} onPress={() => void send('stopped', { kind: 'gate', answer: 'stopped' })} />
        </View>
      ) : null}
    </>
  )

  // A flow's pick: the person chooses which sibling result the run goes on in.
  const renderPick = (req: PickRequest) => (
    <>
      <Text variant="small">{req.flowName} · {req.step}</Text>
      <Text variant="heading">{req.ask}</Text>
      {req.choices.map((choice) => (
        <View key={`${choice.step}-${choice.workspaceId}`} style={{ gap: 2 }}>
          {canAnswer ? (
            <Button label={choice.step} variant="secondary" full {...sendable(`pick-${choice.step}`)} onPress={() => void send(`pick-${choice.step}`, { kind: 'pick', chosen: choice.step })} />
          ) : (
            <Text variant="body" style={{ fontWeight: '600' }}>{choice.step}</Text>
          )}
          <Text variant="small">{choice.summary}</Text>
        </View>
      ))}
      {canAnswer ? (
        <Button label="Stop the flow" variant="danger" {...sendable('stop-flow')} onPress={() => void send('stop-flow', { kind: 'pick', chosen: null })} />
      ) : null}
    </>
  )

  const body = (() => {
    switch (request.kind) {
      case 'tool': return renderTool(request)
      case 'question': return renderQuestions(request)
      case 'plan': return renderPlan(request)
      case 'gate': return renderGate(request)
      case 'pick': return renderPick(request)
    }
  })()

  const content = (
    <View style={{ gap: size.gap }}>
      {body}
      {canAnswer ? null : <Text variant="muted">This phone can watch but not answer. Approve it again on the computer with more access.</Text>}
      {error ? <Text variant="small" style={{ color: theme.red }}>{error}</Text> : null}
    </View>
  )

  return compact ? content : <Card tone="attention">{content}</Card>
}
