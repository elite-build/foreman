// One chat, followed live: its items (newest at the bottom), the requests waiting on it, its queued messages and the
// composer. A phone that can only watch, or a computer that isn't reachable, gets no composer.
import { useState } from 'react'
import { ActivityIndicator, FlatList, ScrollView, useWindowDimensions, View, type ListRenderItem } from 'react-native'
import { ArrowUp, Square } from 'lucide-react-native'
import type { ChatItem, Session } from '@shared/types'
import type { ComputerLink } from '../api/connection'
import { canOperate } from '../store/format'
import { useChat } from '../store/useChat'
import { size, useTheme } from '../theme'
import { Button, Card, IconButton, Segmented, StatusLine, Text, TextField } from '../ui'
import { ChatItemRow } from './ChatItemRow'
import { RequestCard } from './RequestCard'

export interface ChatViewProps {
  link: ComputerLink
  session: Session
}

type Mode = 'queue' | 'steer'

// Work a subagent did is shown under its Task call, not in the parent's chat.
function isSubagentItem(item: ChatItem): boolean {
  return (item.kind === 'assistant' || item.kind === 'thinking' || item.kind === 'tool') && item.parentToolUseId !== undefined
}

function messageOf(err: unknown): string {
  return err instanceof Error && err.message !== '' ? err.message : 'The computer did not take that.'
}

function agentName(agent: string): string {
  return agent.charAt(0).toUpperCase() + agent.slice(1)
}

export function ChatView({ link, session }: ChatViewProps) {
  const theme = useTheme()
  const { height } = useWindowDimensions()
  const { items, loading, error } = useChat(link, session.id)
  const [text, setText] = useState('')
  const [mode, setMode] = useState<Mode>('queue')
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  const operable = canOperate(link)
  const running = session.status === 'running'
  const requests = link.approvals.filter((request) => request.sessionId === session.id)
  // The list is inverted, so it starts at the bottom: newest first in the data.
  const newestFirst = items.filter((item) => !isSubagentItem(item)).slice().reverse()

  const renderItem: ListRenderItem<ChatItem> = ({ item }) => <ChatItemRow item={item} />

  // Runs one call to the computer. Returns whether it went through; a failure is shown above the composer.
  const attempt = async (run: () => Promise<unknown>): Promise<boolean> => {
    setFailure(null)
    try {
      await run()
      return true
    } catch (err) {
      setFailure(messageOf(err))
      return false
    }
  }

  const send = async () => {
    const message = text.trim()
    if (message === '' || sending) return
    setSending(true)
    const sent = await attempt(() => link.call('sendMessage', session.id, message, running ? { mode } : undefined))
    setSending(false)
    if (sent) setText('')
  }

  const stop = () => void attempt(() => link.call('cancel', session.id))

  const notOperable = !operable
    ? link.status !== 'live'
      ? `Reconnect to ${link.serverName} to send`
      : 'This phone can watch but not send. Approve it again on the computer with more access.'
    : null

  return (
    <View style={{ flex: 1 }}>
      {loading && items.length === 0 && link.status === 'live' ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator accessibilityLabel="Loading chat" />
        </View>
      ) : (
        <FlatList
          inverted
          data={newestFirst}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingHorizontal: size.pad, paddingVertical: size.gap }}
          keyboardShouldPersistTaps="handled"
        />
      )}
      {error ? <StatusLine text={error} tone="error" /> : null}

      {requests.length > 0 ? (
        <ScrollView style={{ maxHeight: height * 0.55, flexGrow: 0 }} keyboardShouldPersistTaps="handled">
          {requests.map((request) => (
            <RequestCard key={request.id} link={link} request={request} />
          ))}
        </ScrollView>
      ) : null}

      {session.queue.length > 0 ? (
        <View style={{ flexGrow: 0 }}>
          {session.queue.map((message) => (
            <Card key={message.id}>
              <View style={{ gap: size.gap }}>
                <Text variant="small">Queued</Text>
                <Text variant="body" numberOfLines={2}>{message.text}</Text>
                {operable ? (
                  <View style={{ flexDirection: 'row', gap: size.gap }}>
                    <Button label="Send now" variant="quiet" small onPress={() => void attempt(() => link.call('steerQueued', session.id, message.id))} />
                    <Button label="Remove" variant="quiet" small onPress={() => void attempt(() => link.call('removeQueued', session.id, message.id))} />
                  </View>
                ) : null}
              </View>
            </Card>
          ))}
        </View>
      ) : null}

      {failure ? <StatusLine text={failure} tone="error" /> : null}

      {operable ? (
        <View style={{ gap: size.gap, padding: size.pad, borderTopWidth: 1, borderTopColor: theme.border, backgroundColor: theme.bg }}>
          {running ? (
            <>
              <Text variant="small">While it runs</Text>
              <Segmented
                label="While it runs"
                options={[{ value: 'queue', label: 'Queue' }, { value: 'steer', label: 'Steer' }]}
                value={mode}
                onChange={(value) => setMode(value === 'steer' ? 'steer' : 'queue')}
              />
            </>
          ) : null}
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: size.gap }}>
            <View style={{ flex: 1 }}>
              <TextField
                hideLabel
                label="Message"
                placeholder={`Message ${agentName(session.agent)}…`}
                value={text}
                onChangeText={setText}
                multiline
              />
            </View>
            {running ? <IconButton icon={Square} label="Stop" variant="boxed" onPress={stop} /> : null}
            <IconButton icon={ArrowUp} label="Send" variant="filled" disabled={text.trim() === '' || sending} onPress={() => void send()} />
          </View>
          <Text variant="small">{session.model}</Text>
        </View>
      ) : (
        <View style={{ padding: size.pad, borderTopWidth: 1, borderTopColor: theme.border }}>
          <Text variant="muted">{notOperable}</Text>
        </View>
      )}
    </View>
  )
}
