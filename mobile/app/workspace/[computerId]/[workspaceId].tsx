// One workspace as a conversation: who you're talking to, what they said and did, what waits on you, and the field to
// answer in. Its changes open on their own screen. Several chats in a workspace are chosen from the ⋯ menu.
import { router, useLocalSearchParams } from 'expo-router'
import { useRef, useState, type ComponentRef } from 'react'
import { ActivityIndicator, KeyboardAvoidingView, View, type TextInput } from 'react-native'
import { ArrowLeft, EllipsisVertical, FileDiff, MessageSquare, Square } from 'lucide-react-native'
import type { Repo, Session, Workspace } from '@shared/types'
import type { ComputerLink } from '../../../src/api/connection'
import { AnswerBar, OtherAnswers } from '../../../src/components/thread/AnswerBar'
import { Composer } from '../../../src/components/thread/Composer'
import { Conversation } from '../../../src/components/thread/Conversation'
import { useAnswer } from '../../../src/components/thread/useAnswer'
import { WaitingBanner } from '../../../src/components/thread/WaitingBanner'
import { useLink, useLinks } from '../../../src/store/AppProvider'
import { agentLabel, canOperate, elapsed, linkState } from '../../../src/store/format'
import { size } from '../../../src/theme'
import { AppBar, Avatar, Button, EmptyState, IconButton, Screen, Sheet, SheetRow, StatusLine, StatusMark, Text } from '../../../src/ui'

function goBack() {
  if (router.canGoBack()) router.back()
  else router.replace('/')
}

function NotFound({ computer }: { computer: string }) {
  return (
    <Screen>
      <AppBar left={<IconButton icon={ArrowLeft} label="Back" onPress={goBack} />} title="Workspace" />
      <EmptyState title={`This workspace isn't on ${computer} any more`} action={<Button label="Back" variant="secondary" onPress={goBack} />} />
    </Screen>
  )
}

export default function WorkspaceScreen() {
  const { computerId, workspaceId } = useLocalSearchParams<{ computerId: string; workspaceId: string }>()
  const link = useLink(computerId)
  if (!link) return <NotFound computer="this computer" />

  const state = linkState(link)
  const stateLine = state.line ? (
    <StatusLine
      title={state.line.title}
      text={state.line.text}
      tone={state.line.tone}
      offline={link.status === 'reconnecting'}
      action={state.action === 'retry' ? { label: 'Retry', onPress: () => link.retry() } : state.action === 'pair-again' ? { label: 'Pair again', onPress: () => router.push('/pair') } : undefined}
    />
  ) : null

  const snapshot = link.snapshot
  if (!snapshot) {
    return (
      <Screen>
        <AppBar left={<IconButton icon={ArrowLeft} label="Back" onPress={goBack} />} title="Workspace" />
        {stateLine}
        <ActivityIndicator accessibilityLabel="Loading the workspace" style={{ marginTop: size.pad }} />
      </Screen>
    )
  }

  const workspace = snapshot.workspaces.find((w) => w.id === workspaceId)
  if (!workspace) return <NotFound computer={link.serverName} />
  const repo = snapshot.repos.find((r) => r.id === workspace.repoId) ?? null
  const sessions = snapshot.sessions.filter((s) => s.workspaceId === workspace.id)
  return <Thread link={link} workspace={workspace} repo={repo} sessions={sessions} stateLine={stateLine} />
}

interface ThreadProps {
  link: ComputerLink
  workspace: Workspace
  repo: Repo | null
  sessions: Session[]
  stateLine: React.ReactNode
}

function Thread({ link, workspace, repo, sessions, stateLine }: ThreadProps) {
  const links = useLinks()
  const [chosenId, setChosenId] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const [other, setOther] = useState(false)
  const [stopError, setStopError] = useState<string | null>(null)
  const noteRef = useRef<ComponentRef<typeof TextInput>>(null)

  // The chat that opens: one with a request waiting, else one running, else the last.
  const fallback: Session | undefined =
    sessions.find((s) => link.approvals.some((a) => a.sessionId === s.id)) ?? sessions.find((s) => s.status === 'running') ?? sessions[sessions.length - 1]
  const current = sessions.find((s) => s.id === chosenId) ?? fallback

  const requests = current ? link.approvals.filter((a) => a.sessionId === current.id) : []
  const answer = useAnswer(link, requests[0] ?? null)

  const openChanges = () => router.push({ pathname: '/changes/[computerId]/[workspaceId]', params: { computerId: link.computer.id, workspaceId: workspace.id } })
  const stat = workspace.diffStat
  const changesSubtitle = stat && stat.files > 0 ? `${stat.files} ${stat.files === 1 ? 'file' : 'files'}, +${stat.additions} −${stat.deletions}` : 'No changes yet'
  // A turn that waits on a request is not 'working' for the person: it is waiting on them.
  const running = current?.status === 'running' && requests.length === 0

  const stop = async () => {
    if (!current) return
    setStopError(null)
    try {
      await link.call('cancel', current.id)
    } catch (err) {
      setStopError(err instanceof Error && err.message ? err.message : 'The computer did not stop it.')
    }
  }

  const subtitle = [current ? agentLabel(current.agent, current.model) : null, repo?.name, link.serverName].filter(Boolean).join(' · ')
  // The files are in the changes card below; beside Stop there is room for the state and how long.
  const workingLabel = ['Working', elapsed(current?.turnStartedAt)].filter(Boolean).join(' · ')

  return (
    <Screen edges={['top']}>
      {/* Padding on Android too: it draws edge to edge, so the window no longer shrinks for the keyboard. */}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <AppBar
          divider
          left={<IconButton icon={ArrowLeft} label="Back" onPress={goBack} />}
          right={
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              {running && canOperate(link) ? <Button label="Stop" variant="secondary" small icon={Square} onPress={() => void stop()} /> : null}
              <IconButton icon={EllipsisVertical} label="About this workspace" onPress={() => setMenu(true)} />
            </View>
          }
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Avatar agent={current?.agent ?? 'claude'} size="sm" computer={links.length > 1} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text variant="heading" numberOfLines={1} accessibilityRole="header">{workspace.name}</Text>
              {running ? <StatusMark state="working" label={workingLabel} /> : <Text variant="small" numberOfLines={1}>{subtitle}</Text>}
            </View>
          </View>
        </AppBar>
        {stateLine}
        {stopError ? <StatusLine tone="error" text={stopError} /> : null}
        <WaitingBanner workspaceId={workspace.id} />
        {current ? (
          <Conversation
            key={`conversation-${current.id}`}
            link={link}
            session={current}
            workspace={workspace}
            repo={repo}
            requests={requests}
            answer={answer}
            onOpenChanges={openChanges}
            showComputer={links.length > 1}
          />
        ) : (
          <EmptyState icon={MessageSquare} title="No chat yet" body="Start one on the computer." />
        )}
        {current ? answer ? (
          <AnswerBar ref={noteRef} answer={answer} count={requests.length} onMore={() => setOther(true)} />
        ) : (
          <Composer key={`composer-${current.id}`} link={link} session={current} />
        ) : null}
      </KeyboardAvoidingView>

      {answer ? (
        <OtherAnswers
          visible={other}
          onClose={() => setOther(false)}
          answer={answer}
          onNote={() => setTimeout(() => noteRef.current?.focus(), 300)}
          onChanges={stat && stat.files > 0 ? openChanges : undefined}
          changesSubtitle={changesSubtitle}
        />
      ) : null}

      <Sheet visible={menu} onClose={() => setMenu(false)} title="This workspace" kicker={workspace.name}>
        {sessions.length > 1
          ? sessions.map((session, index) => (
              <SheetRow
                key={session.id}
                icon={MessageSquare}
                title={session.title?.trim() || `Chat ${index + 1}`}
                subtitle={agentLabel(session.agent, session.model)}
                selected={current?.id === session.id}
                onPress={() => { setChosenId(session.id); setMenu(false) }}
              />
            ))
          : null}
        <SheetRow icon={FileDiff} title="Changes" subtitle={changesSubtitle} onPress={() => { setMenu(false); openChanges() }} />
      </Sheet>
    </Screen>
  )
}
