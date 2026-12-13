// A request, as a message in the conversation: a command to run, a question as a poll, a plan, a flow's gate or pick.
// It only shows and collects; the buttons that send are in the AnswerBar, which reads the same Answer.
import { useState, type ReactNode } from 'react'
import { Pressable, TextInput, View } from 'react-native'
import { Check } from 'lucide-react-native'
import type { ApprovalRequest, Question } from '@shared/types'
import { EDIT_TOOLS, toolDetail, toolTitle } from '../../store/requestText'
import { size, useTheme } from '../../theme'
import { Button, Markdown, StatusMark, Text } from '../../ui'
import type { Answer } from './useAnswer'

const JSON_LINES = 6
const COMMAND_LINES = 8
const PLAN_LINES = 8

export interface RequestMessageProps {
  request: ApprovalRequest
  /** The answer being given, when this is the request the bar is answering; null for one waiting behind it. */
  answer: Answer | null
  /** How long it has waited: "2 min". */
  when: string
}

function Card({ children }: { children: ReactNode }) {
  const theme = useTheme()
  return (
    <View style={{ flex: 1, backgroundColor: theme.panel, borderWidth: 1, borderColor: theme.lineStrong, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderBottomRightRadius: 18, borderBottomLeftRadius: 4, paddingTop: 11, paddingBottom: 12 }}>
      {children}
    </View>
  )
}

function Head({ label }: { label: string }) {
  return (
    <View style={{ paddingHorizontal: 14, paddingBottom: 6 }}>
      <StatusMark state="needs-you" label={label} />
    </View>
  )
}

function CommandBlock({ text, prompt, lines }: { text: string; prompt: boolean; lines: number }) {
  const theme = useTheme()
  return (
    <View style={{ flexDirection: 'row', gap: 8, marginHorizontal: 14, marginTop: 2, marginBottom: 8, paddingVertical: 10, paddingHorizontal: 12, backgroundColor: theme.raised, borderRadius: 8 }}>
      {prompt ? <Text variant="mono" style={{ color: theme.textMuted, fontSize: size.text }}>$</Text> : null}
      <Text variant="mono" numberOfLines={lines} selectable style={{ flex: 1, fontSize: size.text, fontWeight: '500' }}>{text}</Text>
    </View>
  )
}

/** A radio or checkbox row of a poll: 56 high, the choice and why. */
function ChoiceRow({ label, description, selected, multi, disabled, onPress }: { label: string; description?: string; selected: boolean; multi: boolean; disabled: boolean; onPress(): void }) {
  const theme = useTheme()
  return (
    <Pressable
      accessibilityRole={multi ? 'checkbox' : 'radio'}
      accessibilityLabel={[label, description].filter(Boolean).join('. ')}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6, paddingHorizontal: 14, borderTopWidth: 1, borderTopColor: theme.line, backgroundColor: selected ? theme.selected : 'transparent' },
        pressed && { opacity: 0.7 }
      ]}
    >
      <View style={{ width: 20, height: 20, borderRadius: multi ? 5 : 10, borderWidth: 2, borderColor: selected ? theme.text : theme.control, alignItems: 'center', justifyContent: 'center', backgroundColor: selected && multi ? theme.text : 'transparent' }}>
        {selected && !multi ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: theme.text }} /> : null}
        {selected && multi ? <Check size={13} color={theme.bg} strokeWidth={3} /> : null}
      </View>
      <View style={{ flex: 1 }}>
        <Text variant="body" style={{ fontWeight: '600' }}>{label}</Text>
        {description ? <Text variant="small" style={{ lineHeight: 17 }}>{description}</Text> : null}
      </View>
    </Pressable>
  )
}

function Poll({ index, question, answer, canAnswer }: { index: number; question: Question; answer: Answer | null; canAnswer: boolean }) {
  const theme = useTheme()
  const live = answer !== null && canAnswer
  const chosen = answer?.picks[index] ?? []
  const otherOpen = answer !== null && answer.other[index] !== undefined
  return (
    <View>
      {question.header ? <Text variant="small" style={{ paddingHorizontal: 14, fontWeight: '600' }}>{question.header}</Text> : null}
      <Text variant="heading" style={{ paddingHorizontal: 14, marginTop: 2, marginBottom: 8, fontSize: 17, lineHeight: 22 }}>{question.question}</Text>
      {question.options.map((option) => (
        <ChoiceRow
          key={option.label}
          label={option.label}
          description={option.description}
          selected={chosen.includes(option.label)}
          multi={question.multiSelect === true}
          disabled={!live || answer.busy}
          onPress={() => answer?.choose(index, question, option.label)}
        />
      ))}
      {live ? (
        <>
          <ChoiceRow
            label="Something else…"
            selected={otherOpen}
            multi={false}
            disabled={answer.busy}
            onPress={() => answer.openOther(index, question)}
          />
          {otherOpen ? (
            <View style={{ paddingHorizontal: 14, paddingBottom: 6 }}>
              <TextInput
                accessibilityLabel={`Your answer to: ${question.question}`}
                autoFocus
                value={answer.other[index] ?? ''}
                onChangeText={(value) => answer.typeOther(index, question, value)}
                placeholder="Type an answer"
                placeholderTextColor={theme.textMuted}
                style={{ minHeight: size.touch, paddingHorizontal: 14, paddingVertical: 10, borderWidth: 1, borderColor: theme.control, borderRadius: size.radius, backgroundColor: theme.sheet, color: theme.text, fontSize: 16 }}
              />
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  )
}

function Plan({ plan }: { plan: string }) {
  const [all, setAll] = useState(false)
  const long = plan.split('\n').length > PLAN_LINES
  return (
    <View style={{ paddingHorizontal: 14, gap: 4 }}>
      <Text variant="heading" style={{ fontSize: 17 }}>Plan to review</Text>
      {/* Folded, the plan shows its first lines, set as Markdown like a message. */}
      <Markdown text={all ? plan : plan.split('\n').slice(0, PLAN_LINES).join('\n')} tone="soft" />
      {long && !all ? <View style={{ alignSelf: 'flex-start' }}><Button label="Show all" variant="quiet" small onPress={() => setAll(true)} /></View> : null}
    </View>
  )
}

export function RequestMessage({ request, answer, when }: RequestMessageProps) {
  const theme = useTheme()
  const since = when ? ` · ${when}` : ''
  const canAnswer = answer?.canAnswer ?? true

  const body = (() => {
    switch (request.kind) {
      case 'tool': {
        const detail = toolDetail(request.toolName, request.input)
        const note = request.reason ?? (typeof request.input.description === 'string' ? request.input.description : undefined)
        return (
          <>
            <Head label={`${toolTitle(request.toolName)}${since}`} />
            {'subagent' in request && request.subagent ? <Text variant="small" style={{ paddingHorizontal: 14, paddingBottom: 4 }}>From subagent: {request.subagent.name}</Text> : null}
            <CommandBlock text={detail.text} prompt={request.toolName === 'Bash'} lines={detail.json ? JSON_LINES : EDIT_TOOLS.includes(request.toolName) ? 2 : COMMAND_LINES} />
            {note ? <Text variant="muted" style={{ paddingHorizontal: 14, color: theme.textMuted }}>{note}</Text> : null}
          </>
        )
      }
      case 'question':
        return (
          <>
            <Head label={`Asks you${since}`} />
            {'subagent' in request && request.subagent ? <Text variant="small" style={{ paddingHorizontal: 14, paddingBottom: 4 }}>From subagent: {request.subagent.name}</Text> : null}
            {request.questions.map((question, i) => <Poll key={`${i}-${question.question}`} index={i} question={question} answer={answer} canAnswer={canAnswer} />)}
          </>
        )
      case 'plan':
        return (
          <>
            <Head label={`Has a plan for you${since}`} />
            <Plan plan={request.plan} />
          </>
        )
      case 'gate':
        return (
          <>
            <Head label={`${request.flowName} · ${request.step}${since}`} />
            <Text variant="heading" style={{ paddingHorizontal: 14, fontSize: 17, lineHeight: 22 }}>{request.ask}</Text>
            {request.show.map((item, i) => <Text key={i} variant="muted" style={{ paddingHorizontal: 14, marginTop: 4 }}>{item.summary}</Text>)}
          </>
        )
      case 'pick':
        return (
          <>
            <Head label={`${request.flowName} · ${request.step}${since}`} />
            <Text variant="heading" style={{ paddingHorizontal: 14, fontSize: 17, lineHeight: 22, marginBottom: 8 }}>{request.ask}</Text>
            {request.choices.map((choice) => (
              <ChoiceRow
                key={`${choice.step}-${choice.workspaceId}`}
                label={choice.step}
                description={choice.summary}
                selected={answer?.chosen === choice.step}
                multi={false}
                disabled={answer === null || !canAnswer || answer.busy}
                onPress={() => answer?.setChosen(choice.step)}
              />
            ))}
          </>
        )
    }
  })()

  return (
    <Card>
      {body}
      {answer && !canAnswer ? <Text variant="muted" style={{ paddingHorizontal: 14, marginTop: 8 }}>This phone can watch but not answer. Approve it again on the computer with more access.</Text> : null}
    </Card>
  )
}
