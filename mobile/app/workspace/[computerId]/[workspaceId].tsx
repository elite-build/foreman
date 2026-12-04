// One workspace on one computer: its chats (a chat per session) and what the agent changed.
import { router, useLocalSearchParams } from 'expo-router'
import { useState } from 'react'
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native'
import { ChevronLeft } from 'lucide-react-native'
import type { Session } from '@shared/types'
import { ChangesView } from '../../../src/components/ChangesView'
import { ChatView } from '../../../src/components/ChatView'
import { linkState } from '../../../src/store/format'
import { useLink } from '../../../src/store/AppProvider'
import { size } from '../../../src/theme'
import { AppBar, Button, Chip, EmptyState, IconButton, Screen, StatusLine, Tabs, Text } from '../../../src/ui'

type Tab = 'chat' | 'changes'

function NotFound({ computer }: { computer: string }) {
  return (
    <Screen>
      <EmptyState
        title={`This workspace isn't on ${computer} any more`}
        action={<Button label="Back" variant="secondary" onPress={() => router.back()} />}
      />
    </Screen>
  )
}

export default function WorkspaceScreen() {
  const { computerId, workspaceId } = useLocalSearchParams<{ computerId: string; workspaceId: string }>()
  const link = useLink(computerId)
  const [tab, setTab] = useState<Tab>('chat')
  const [chosenId, setChosenId] = useState<string | null>(null)

  if (!link) return <NotFound computer="this computer" />

  const back = <IconButton icon={ChevronLeft} label="Back" onPress={() => router.back()} />
  const snapshot = link.snapshot
  const state = linkState(link)
  const stateLine = state.line ? (
    <StatusLine
      text={state.line.text}
      tone={state.line.tone}
      action={state.action === 'retry' ? { label: 'Retry', onPress: () => link.retry() } : state.action === 'pair-again' ? { label: 'Pair again', onPress: () => router.push('/pair') } : undefined}
    />
  ) : null

  if (!snapshot) {
    return (
      <Screen>
        <AppBar title="Workspace" left={back} />
        {stateLine}
        <ActivityIndicator accessibilityLabel="Loading workspace" style={{ marginTop: size.pad }} />
      </Screen>
    )
  }

  const workspace = snapshot.workspaces.find((w) => w.id === workspaceId)
  if (!workspace) return <NotFound computer={link.serverName} />

  const repo = snapshot.repos.find((r) => r.id === workspace.repoId)
  const sessions = snapshot.sessions.filter((s) => s.workspaceId === workspace.id)
  // The chat that opens: one with a request waiting, else one running, else the last.
  const fallback: Session | undefined =
    sessions.find((s) => link.approvals.some((a) => a.sessionId === s.id)) ??
    sessions.find((s) => s.status === 'running') ??
    sessions[sessions.length - 1]
  const current = sessions.find((s) => s.id === chosenId) ?? fallback
  const subtitle = [link.serverName, repo?.name, workspace.branch].filter(Boolean).join(' · ')

  return (
    <Screen>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <AppBar title={workspace.name} subtitle={subtitle} left={back} />
        {stateLine}
        <Tabs
          tabs={[
            { value: 'chat', label: 'Chat' },
            { value: 'changes', label: 'Changes', count: workspace.diffStat?.files }
          ]}
          value={tab}
          onChange={(value) => setTab(value === 'changes' ? 'changes' : 'chat')}
        />
        <View style={{ flex: 1 }}>
          {tab === 'chat' ? (
            <>
              {sessions.length > 1 ? (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                  style={{ flexGrow: 0 }}
                  contentContainerStyle={{ gap: size.gap, paddingHorizontal: size.pad, paddingVertical: size.gap }}
                >
                  {sessions.map((session, index) => (
                    <Chip
                      key={session.id}
                      label={session.title?.trim() || `Chat ${index + 1}`}
                      selected={current?.id === session.id}
                      onPress={() => setChosenId(session.id)}
                    />
                  ))}
                </ScrollView>
              ) : null}
              {current ? (
                <ChatView key={current.id} link={link} session={current} />
              ) : (
                <EmptyState title="No chat yet" body="Start one on the computer." />
              )}
            </>
          ) : (
            <ChangesView link={link} workspaceId={workspace.id} />
          )}
        </View>
      </KeyboardAvoidingView>
    </Screen>
  )
}
