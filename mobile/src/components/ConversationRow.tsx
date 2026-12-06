// One workspace in the list, as a conversation: who it is with, how long ago, its state, and the one line that matters
// (what it asks, what it is doing, what it changed).
import { Pressable, View } from 'react-native'
import { agoWords } from '../store/format'
import { plainLine } from '../store/requestText'
import { summarize, type WorkspaceEntry } from '../store/select'
import { mono, size, useTheme } from '../theme'
import { Avatar, StatusMark, Text } from '../ui'

export interface ConversationRowProps {
  entry: WorkspaceEntry
  /** Show which computer each conversation is on (when more than one is paired). */
  showComputer: boolean
  /** The computer isn't reachable: the row shows what it last said, dimmed. */
  unreachable: boolean
  onPress(): void
}

export function ConversationRow({ entry, showComputer, unreachable, onPress }: ConversationRowProps) {
  const theme = useTheme()
  const { workspace, repo, link } = entry
  const summary = summarize(entry)
  const session = entry.sessions[entry.sessions.length - 1]
  const waiting = summary.mark === 'needs-you'
  const when = agoWords(workspace.statusAt)
  const { text } = summary
  const line = plainLine(text)
  const counts = text.add !== undefined ? ` +${text.add} −${text.del ?? 0}` : ''
  const back = unreachable && waiting ? ` Answer when ${link.serverName} is back.` : ''
  const label = [workspace.name, repo?.name, StatusWord[summary.mark], `${line}${counts}${back}`, when].filter(Boolean).join(', ')

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingVertical: 12, paddingHorizontal: size.pad, opacity: unreachable ? 0.62 : 1, minHeight: 72 }, pressed && { backgroundColor: theme.raised }]}
    >
      <Avatar agent={session?.agent ?? 'claude'} computer={showComputer} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
          <Text variant="body" numberOfLines={1} style={{ fontWeight: '600', fontSize: 15.5, flexShrink: 1 }}>{workspace.name}</Text>
          {repo ? <Text variant="small" numberOfLines={1} style={{ flexShrink: 2 }}>{repo.name}</Text> : null}
          <Text variant="small" style={{ marginLeft: 'auto', color: waiting ? theme.amber : theme.textMuted, fontWeight: waiting ? '600' : '400' }}>{when}</Text>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginTop: 3 }}>
          <View style={{ paddingTop: 2 }}><StatusMark state={summary.mark} /></View>
          <Text variant="soft" numberOfLines={2} style={{ flex: 1, fontSize: 13.5, lineHeight: 19, color: waiting ? theme.text : theme.textSoft }}>
            {text.lead}
            {text.code ? ' ' : ''}
            {text.code ? <Text variant="mono" style={{ fontSize: 12, backgroundColor: theme.raised }}>{` ${text.code} `}</Text> : null}
            {text.tail ?? ''}
            {text.add !== undefined ? (
              <>
                {' · '}
                <Text variant="soft" style={{ fontFamily: mono, fontSize: 12.5, color: theme.green }}>+{text.add}</Text>{' '}
                <Text variant="soft" style={{ fontFamily: mono, fontSize: 12.5, color: theme.red }}>−{text.del ?? 0}</Text>
              </>
            ) : null}
            {back}
          </Text>
        </View>
      </View>
    </Pressable>
  )
}

const StatusWord: Record<string, string> = {
  'needs-you': 'Needs you',
  working: 'Working',
  ready: 'Ready to review',
  done: 'Done',
  failed: 'Failed',
  idle: 'Idle'
}
