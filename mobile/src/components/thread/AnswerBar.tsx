// The bottom of a conversation while a request waits: the composer becomes the answer bar. One filled button says what it
// does; typing in the field below it is the other answer (a denial with a note, a plan sent back), and the field says so.
import { forwardRef, type ComponentRef } from 'react'
import { TextInput, View } from 'react-native'
import { Check, Ellipsis, FileDiff, Pencil, ShieldCheck, X } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { approveLabels } from '../../store/requestText'
import { size, useTheme } from '../../theme'
import { Button, IconButton, Sheet, SheetRow, StatusLine, StatusMark, Text, TextField } from '../../ui'
import type { Answer } from './useAnswer'
import { useKeyboardShown } from './useKeyboardShown'

export interface AnswerBarProps {
  answer: Answer
  /** Requests waiting in this conversation, this one included. */
  count: number
  /** A line above the buttons: what is still waiting, when the bar is not under the conversation it belongs to. */
  heading?: string
  onMore(): void
  /** Where a question or pick is answered: the conversation itself. Only the Changes screen passes it. */
  onOpenConversation?(): void
}

export const AnswerBar = forwardRef<ComponentRef<typeof TextInput>, AnswerBarProps>(function AnswerBar({ answer, count, heading, onMore, onOpenConversation }, noteRef) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardShown()
  const { request, busy, sending, note } = answer
  const typed = note.trim() !== ''
  const sendNote = (key: string, response: Parameters<Answer['respond']>[1]) => void answer.respond(key, response)

  const buttons = (() => {
    if (!answer.canAnswer) return <Text variant="muted">This phone can watch but not answer. Approve it again on the computer with more access.</Text>
    switch (request.kind) {
      case 'tool': {
        if (typed) return <Button label="Deny with this note" variant="primary" full busy={sending === 'note'} disabled={busy} onPress={() => sendNote('note', { kind: 'tool', allow: false, message: note.trim() })} />
        const approve = approveLabels(request)
        return (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap }}>
            <Button label="Deny" variant="secondary" busy={sending === 'deny'} disabled={busy} onPress={() => sendNote('deny', { kind: 'tool', allow: false })} />
            <Button label={approve.label} accessibilityLabel={approve.accessibilityLabel} variant="primary" icon={Check} grow busy={sending === 'approve'} disabled={busy} onPress={() => sendNote('approve', { kind: 'tool', allow: true })} />
            <IconButton icon={Ellipsis} label="Other answers" variant="outline" onPress={onMore} />
          </View>
        )
      }
      case 'plan':
        if (typed) return <Button label="Send changes" variant="primary" full busy={sending === 'feedback'} disabled={busy} onPress={() => sendNote('feedback', { kind: 'plan', approve: false, feedback: note.trim() })} />
        return <Button label="Approve plan" variant="primary" icon={Check} full busy={sending === 'approve'} disabled={busy} onPress={() => sendNote('approve', { kind: 'plan', approve: true })} />
      case 'question': {
        if (onOpenConversation) return <Button label="Answer in the conversation" variant="primary" full onPress={onOpenConversation} />
        const label = answer.answerText ? `Send ${answer.answerText}` : 'Send answer'
        return (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap }}>
            <Button label="Skip" variant="quiet" busy={sending === 'skip'} disabled={busy} onPress={() => sendNote('skip', { kind: 'question', skipped: true, answers: {} })} />
            <Button label={label} variant="primary" icon={Check} grow busy={sending === 'answer'} disabled={busy || !answer.complete} onPress={() => void answer.sendAnswers()} />
          </View>
        )
      }
      case 'gate':
        return (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap }}>
            <Button label="Stop" variant="danger" busy={sending === 'stopped'} disabled={busy} onPress={() => sendNote('stopped', { kind: 'gate', answer: 'stopped' })} />
            <Button label="Send back" variant="secondary" busy={sending === 'sent-back'} disabled={busy} onPress={() => sendNote('sent-back', { kind: 'gate', answer: 'sent-back' })} />
            <Button label="Continue" variant="primary" icon={Check} grow busy={sending === 'continued'} disabled={busy} onPress={() => sendNote('continued', { kind: 'gate', answer: 'continued' })} />
          </View>
        )
      case 'pick': {
        if (onOpenConversation) return <Button label="Choose in the conversation" variant="primary" full onPress={onOpenConversation} />
        return (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap }}>
            <Button label="Stop the flow" variant="danger" busy={sending === 'stop-flow'} disabled={busy} onPress={() => sendNote('stop-flow', { kind: 'pick', chosen: null })} />
            <Button label={answer.chosen ? `Choose ${answer.chosen}` : 'Choose one'} variant="primary" grow busy={sending === 'pick'} disabled={busy || answer.chosen === null} onPress={() => answer.chosen !== null && sendNote('pick', { kind: 'pick', chosen: answer.chosen })} />
          </View>
        )
      }
    }
  })()

  // The field is the second way to answer: a denial with a note, or a plan sent back. Questions, gates and picks have none.
  const noteLabel = request.kind === 'tool' ? 'Deny with a note' : request.kind === 'plan' ? 'Ask for changes' : null

  return (
    <View style={{ borderTopWidth: 1, borderTopColor: theme.line, backgroundColor: theme.bg, paddingTop: 10, paddingHorizontal: 12, paddingBottom: keyboard ? 10 : Math.max(insets.bottom, 10), gap: size.gap }}>
      {answer.error ? <View style={{ marginHorizontal: -12 }}><StatusLine tone="error" text={answer.error} /></View> : null}
      {heading ? <View style={{ paddingHorizontal: 4 }}><StatusMark state="needs-you" label={heading} /></View> : null}
      {count > 1 ? <Text variant="small" style={{ paddingHorizontal: 4 }}>1 of {count} waiting</Text> : null}
      {buttons}
      {noteLabel && answer.canAnswer ? (
        <TextField
          ref={noteRef}
          shape="pill"
          label={noteLabel}
          placeholder={`Or ${noteLabel.charAt(0).toLowerCase()}${noteLabel.slice(1)}…`}
          value={note}
          onChangeText={answer.setNote}
          multiline
        />
      ) : null}
    </View>
  )
})

export interface OtherAnswersProps {
  visible: boolean
  onClose(): void
  answer: Answer
  /** Moves to the note field. */
  onNote(): void
  /** Opens the workspace's changes, when it has some. */
  onChanges?(subtitle: string): void
  changesSubtitle?: string
}

// ⋯ on a tool request: the answers that aren't Approve or Deny.
export function OtherAnswers({ visible, onClose, answer, onNote, onChanges, changesSubtitle }: OtherAnswersProps) {
  const request = answer.request
  if (request.kind !== 'tool') return null
  const done = (key: string, response: Parameters<Answer['respond']>[1]) => {
    onClose()
    void answer.respond(key, response)
  }
  return (
    <Sheet visible={visible} onClose={onClose} title="Other answers" kicker={request.toolName === 'Bash' ? String(request.input.command ?? '').split('\n')[0] : request.toolName}>
      {request.alternate === 'always-allow' ? (
        <SheetRow icon={ShieldCheck} title="Always allow" subtitle={request.alwaysScope ? `Approve now, and allow ${request.alwaysScope} in this workspace without asking` : 'Approve now, and allow this without asking'} onPress={() => done('always', { kind: 'tool', allow: true, alternate: true })} />
      ) : null}
      {request.alternate === 'edits-for-session' ? (
        <SheetRow icon={Pencil} title="Allow edits in this chat" subtitle="Approve now, and stop asking about edits in this chat" onPress={() => done('edits', { kind: 'tool', allow: true, alternate: true })} />
      ) : null}
      <SheetRow icon={X} title="Deny with a note" subtitle="Tell the agent why, so it tries another way" onPress={() => { onClose(); onNote() }} />
      {onChanges ? <SheetRow icon={FileDiff} title="Read the changes first" subtitle={changesSubtitle} onPress={() => { onClose(); onChanges(changesSubtitle ?? '') }} /> : null}
    </Sheet>
  )
}
