// One workspace as a conversation: who you're talking to, what they said and did, what waits on you, and the field to
// answer in. After the last message, the checks and the next git step. Its changes and checks open on their own screens.
// A workspace may hold several chats: the header names the one shown and switches between them, and "New chat here"
// starts another on the same branch. The ⋮ menu also renames, pins, labels and archives the workspace.
import { router, useLocalSearchParams } from 'expo-router'
import { useRef, useState, type ComponentRef } from 'react'
import { ActivityIndicator, KeyboardAvoidingView, Pressable, View, type TextInput } from 'react-native'
import { Archive, ArrowLeft, ChevronDown, EllipsisVertical, FileDiff, ListChecks, MessageSquare, MessageSquarePlus, Pencil, Pin, Square } from 'lucide-react-native'
import type { Repo, Session, Workspace } from '@shared/types'
import type { ComputerLink } from '../../../src/api/connection'
import { WorkspaceActions, type WorkspaceSheet } from '../../../src/components/WorkspaceActions'
import { AnswerBar, OtherAnswers } from '../../../src/components/thread/AnswerBar'
import { ChecksAttachment, checksSummary } from '../../../src/components/thread/ChecksAttachment'
import { Composer } from '../../../src/components/thread/Composer'
import { Conversation } from '../../../src/components/thread/Conversation'
import { ShipCard, shipWorthy } from '../../../src/components/thread/ShipCard'
import { useAnswer } from '../../../src/components/thread/useAnswer'
import { WaitingBanner } from '../../../src/components/thread/WaitingBanner'
import { useLink, useLinks } from '../../../src/store/AppProvider'
import { canOperate, chatAgentLabel, elapsed, errorText, linkState } from '../../../src/store/format'
import { useGitStatus } from '../../../src/store/useGitStatus'
import { size, useTheme } from '../../../src/theme'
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
  if (workspace.state === 'archived') return <Archived link={link} workspace={workspace} />
  const repo = snapshot.repos.find((r) => r.id === workspace.repoId) ?? null
  const sessions = snapshot.sessions.filter((s) => s.workspaceId === workspace.id && !s.closedAt)
  return <Thread link={link} workspace={workspace} repo={repo} sessions={sessions} stateLine={stateLine} />
}

/** The workspace was archived (by a merge, here or on the computer): its chats are kept there, and it can come back. */
function Archived({ link, workspace }: { link: ComputerLink; workspace: Workspace }) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const bringBack = async () => {
    setBusy(true)
    setFailure(null)
    try {
      await link.call('unarchiveWorkspace', workspace.id)
    } catch (err) {
      setFailure(errorText(err, `Could not bring ${workspace.name} back.`))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Screen>
      <AppBar left={<IconButton icon={ArrowLeft} label="Back" onPress={goBack} />} title={workspace.name} />
      {failure ? <StatusLine tone="error" text={failure} /> : null}
      <EmptyState
        icon={Archive}
        title={`${workspace.name} is archived`}
        body={`${workspace.prInfo?.state === 'MERGED' ? 'Its pull request was merged. ' : ''}Its chats are kept in Archived on ${link.serverName}.`}
        action={
          <>
            {canOperate(link) ? <Button label="Bring it back" variant="secondary" busy={busy} onPress={() => void bringBack()} /> : null}
            <Button label="Back to the list" variant="primary" onPress={goBack} />
          </>
        }
      />
    </Screen>
  )
}

interface ThreadProps {
  link: ComputerLink
  workspace: Workspace
  repo: Repo | null
  sessions: Session[]
  stateLine: React.ReactNode
}

function chatTitle(session: Session, index: number): string {
  return session.title?.trim() || `Chat ${index + 1}`
}

function Thread({ link, workspace, repo, sessions, stateLine }: ThreadProps) {
  const theme = useTheme()
  const links = useLinks()
  const [chosenId, setChosenId] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const [chats, setChats] = useState(false)
  const [newChat, setNewChat] = useState(false)
  const [creating, setCreating] = useState(false)
  const [other, setOther] = useState(false)
  const [acting, setActing] = useState<WorkspaceSheet | null>(null)
  const [stopError, setStopError] = useState<string | null>(null)
  const noteRef = useRef<ComponentRef<typeof TextInput>>(null)
  const operable = canOperate(link)

  // The chat that opens: one with a request waiting, else one running, else the last.
  const fallback: Session | undefined =
    sessions.find((s) => link.approvals.some((a) => a.sessionId === s.id)) ?? sessions.find((s) => s.status === 'running') ?? sessions[sessions.length - 1]
  const current = sessions.find((s) => s.id === chosenId) ?? fallback
  const currentIndex = current ? sessions.indexOf(current) : -1

  const requests = current ? link.approvals.filter((a) => a.sessionId === current.id) : []
  const answer = useAnswer(link, requests[0] ?? null)

  const openChanges = () => router.push({ pathname: '/changes/[computerId]/[workspaceId]', params: { computerId: link.computer.id, workspaceId: workspace.id } })
  const openChecks = () => router.push({ pathname: '/checks/[computerId]/[workspaceId]', params: { computerId: link.computer.id, workspaceId: workspace.id } })
  const stat = workspace.diffStat
  const changesSubtitle = stat && stat.files > 0 ? `${stat.files} ${stat.files === 1 ? 'file' : 'files'}, +${stat.additions} −${stat.deletions}` : 'No changes yet'
  // A turn that waits on a request is not 'working' for the person: it is waiting on them.
  const running = current?.status === 'running' && requests.length === 0
  const anyRunning = sessions.some((s) => s.status === 'running')

  // The next git step, read when this chat is quiet and the phone may act on it.
  const git = useGitStatus(link, workspace, current?.lastTurn?.endedAt, operable && Boolean(current) && !anyRunning && requests.length === 0)
  const checks = checksSummary(workspace)
  const tail = current && !running && requests.length === 0 ? (
    <>
      {checks ? <ChecksAttachment summary={checks} onOpen={openChecks} /> : null}
      {operable && git.status && shipWorthy(git.status) ? <ShipCard link={link} workspace={workspace} session={current} status={git.status} onRefresh={git.refresh} onArchive={() => setActing('archive')} /> : null}
    </>
  ) : null

  const stop = async () => {
    if (!current) return
    setStopError(null)
    try {
      await link.call('cancel', current.id)
    } catch (err) {
      setStopError(errorText(err, 'The computer did not stop it.'))
    }
  }

  const startChat = async (loadout: { agent: string; model: string; effort?: Session['effort']; fast?: boolean }) => {
    if (creating) return
    setCreating(true)
    setStopError(null)
    try {
      const created = await link.call('createSession', workspace.id, { agent: loadout.agent as Session['agent'], model: loadout.model, ...(loadout.effort ? { effort: loadout.effort } : {}), ...(loadout.fast ? { fastMode: true } : {}) })
      setChosenId(created.id)
      setNewChat(false)
      setChats(false)
    } catch (err) {
      setStopError(errorText(err, 'Could not start a chat here.'))
      setNewChat(false)
    } finally {
      setCreating(false)
    }
  }

  // Who a new chat here can be with: this chat's agent and model first, then the computer's default models.
  const loadouts = link.snapshot?.settings?.loadouts ?? []
  const choices: { agent: string; model: string; effort?: Session['effort']; fast?: boolean; why: string }[] = []
  const seen = new Set<string>()
  const offer = (choice: (typeof choices)[number]) => {
    const key = `${choice.agent}|${choice.model}`
    if (seen.has(key)) return
    seen.add(key)
    choices.push(choice)
  }
  if (current) offer({ agent: current.agent, model: current.model, effort: current.effort, fast: current.fastMode, why: 'The same as this chat' })
  loadouts.forEach((l, i) => offer({ agent: l.agent, model: l.model, effort: l.effort, fast: l.fast, why: i === 0 ? `${link.serverName}'s default` : 'One of the computer’s models' }))

  const who = (session: Session) => chatAgentLabel(link.snapshot, session.agent, session.model)
  const subtitle = [current ? who(current) : null, repo?.name, link.serverName].filter(Boolean).join(' · ')
  // The files are in the changes card below; beside Stop there is room for the state and how long.
  const workingLabel = ['Working', elapsed(current?.turnStartedAt)].filter(Boolean).join(' · ')
  const several = sessions.length > 1
  const whichChat = current && several ? `Chat ${currentIndex + 1} of ${sessions.length} · ${who(current)}` : null

  return (
    <Screen edges={['top']}>
      {/* Padding on Android too: it draws edge to edge, so the window no longer shrinks for the keyboard. */}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <AppBar
          divider
          left={<IconButton icon={ArrowLeft} label="Back" onPress={goBack} />}
          right={
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              {running && operable ? <Button label="Stop" variant="secondary" small icon={Square} onPress={() => void stop()} /> : null}
              <IconButton icon={EllipsisVertical} label="About this workspace" onPress={() => setMenu(true)} />
            </View>
          }
        >
          <Pressable
            accessibilityRole={several ? 'button' : undefined}
            accessibilityLabel={several ? `${workspace.name}, ${whichChat}. Switch chats` : undefined}
            disabled={!several}
            onPress={() => setChats(true)}
            style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 10 }, pressed && { opacity: 0.7 }]}
          >
            <Avatar agent={current?.agent ?? 'claude'} size="sm" computer={links.length > 1} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text variant="heading" numberOfLines={1} accessibilityRole="header">{workspace.name}</Text>
              {running ? (
                <StatusMark state="working" label={several ? `${workingLabel} · chat ${currentIndex + 1} of ${sessions.length}` : workingLabel} />
              ) : whichChat ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                  <Text variant="small" numberOfLines={1} style={{ color: theme.text, fontWeight: '600', flexShrink: 1 }}>{whichChat}</Text>
                  <ChevronDown size={13} color={theme.textSoft} strokeWidth={2.2} />
                </View>
              ) : (
                <Text variant="small" numberOfLines={1}>{subtitle}</Text>
              )}
            </View>
          </Pressable>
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
            tail={tail}
          />
        ) : (
          <EmptyState icon={MessageSquare} title="No chat yet" body={operable ? 'Start one with New chat here, in the ⋮ menu.' : 'Start one on the computer.'} />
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
        <SheetRow icon={MessageSquare} title="Chats" subtitle={several ? `${sessions.length} in this workspace` : 'One so far'} onPress={() => { setMenu(false); setChats(true) }} />
        <SheetRow icon={FileDiff} title="Changes" subtitle={changesSubtitle} onPress={() => { setMenu(false); openChanges() }} />
        <SheetRow icon={ListChecks} title="Checks" subtitle={checks?.text ?? 'The repository’s own checks'} onPress={() => { setMenu(false); openChecks() }} />
        {operable ? (
          <>
            <SheetRow icon={Pencil} title="Rename" onPress={() => { setMenu(false); setActing('rename') }} />
            <SheetRow icon={Pin} title="Pin and labels" subtitle={workspace.pinned ? 'Pinned' : undefined} onPress={() => { setMenu(false); setActing('menu') }} />
            <SheetRow icon={Archive} title="Archive…" onPress={() => { setMenu(false); setActing('archive') }} />
          </>
        ) : null}
      </Sheet>

      <Sheet visible={chats} onClose={() => setChats(false)} title="Chats in this workspace" kicker={`${workspace.name} · branch ${workspace.branch}`}>
        {sessions.map((session, index) => {
          const waiting = link.approvals.some((a) => a.sessionId === session.id)
          const state = waiting ? 'Needs you' : session.status === 'running' ? 'Working' : 'Idle'
          return (
            <SheetRow
              key={session.id}
              icon={MessageSquare}
              title={chatTitle(session, index)}
              subtitle={`${who(session)} · ${state}`}
              selected={current?.id === session.id}
              onPress={() => { setChosenId(session.id); setChats(false) }}
            />
          )
        })}
        {operable ? <SheetRow icon={MessageSquarePlus} title="New chat here" subtitle="Same folder and branch, a fresh conversation" onPress={() => { setChats(false); setNewChat(true) }} /> : null}
      </Sheet>

      <Sheet visible={newChat} onClose={() => setNewChat(false)} title="New chat with" kicker={`${workspace.name} · same branch`}>
        {creating ? <ActivityIndicator accessibilityLabel="Starting the chat" color={theme.textMuted} style={{ paddingVertical: 8 }} /> : null}
        {choices.map((choice) => (
          <SheetRow key={`${choice.agent}|${choice.model}`} title={chatAgentLabel(link.snapshot, choice.agent, choice.model)} subtitle={choice.why} disabled={creating} onPress={() => void startChat(choice)} />
        ))}
      </Sheet>

      <WorkspaceActions link={link} workspace={workspace} open={acting} onOpen={setActing} onArchived={goBack} />
    </Screen>
  )
}
