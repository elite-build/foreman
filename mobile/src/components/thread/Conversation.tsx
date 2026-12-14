// One workspace's conversation, followed live: you on the right, the agent on the left, its work folded to a line between
// messages, the changes as an attachment, and what waits on you (requests, queued messages) at the bottom, newest last.
import { memo, useMemo, useState, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, Pressable, View, type ListRenderItem } from 'react-native'
import { ChevronDown, ChevronRight, FileDiff, FileText, ImageIcon, ListChecks, Paperclip, Search, Terminal, Wrench, type LucideIcon } from 'lucide-react-native'
import type { ApprovalRequest, DiffStat, QueuedMessage, Repo, Session, Workspace } from '@shared/types'
import type { ComputerLink } from '../../api/connection'
import { agoWords, agentLabel, canOperate, clock } from '../../store/format'
import { useChat } from '../../store/useChat'
import { mono, size, useTheme } from '../../theme'
import { Avatar, Button, Markdown, StatusLine, Text } from '../../ui'
import { buildRows, liveLabel, stepSummary, toolTarget, type Row } from './rows'
import { RequestMessage } from './RequestMessage'
import type { Answer } from './useAnswer'

export interface ConversationProps {
  link: ComputerLink
  session: Session
  workspace: Workspace
  repo: Repo | null
  /** Waiting in this conversation, oldest first. */
  requests: ApprovalRequest[]
  /** The answer being given to requests[0]. */
  answer: Answer | null
  onOpenChanges(): void
  /** Show which computer each conversation is on (when more than one is paired). */
  showComputer: boolean
  /** What comes after the last message, before any request: the checks, and the next git step. */
  tail?: ReactNode
}

type Entry =
  | { type: 'row'; row: Row }
  | { type: 'request'; request: ApprovalRequest; first: boolean }
  | { type: 'queued'; message: QueuedMessage }
  | { type: 'tail'; node: ReactNode }

const GUTTER = 32

function toolIcon(name: string): LucideIcon {
  if (name === 'Bash') return Terminal
  if (['Edit', 'Write', 'MultiEdit', 'Read'].includes(name)) return FileText
  if (['Grep', 'Glob'].includes(name)) return Search
  return Wrench
}

function agentSide(avatar: React.ReactNode, children: React.ReactNode, wide = false) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, width: wide ? '100%' : '92%', paddingVertical: 2 }}>
      <View style={{ width: 24 }}>{avatar}</View>
      <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-start' }}>{children}</View>
    </View>
  )
}

function Attached({ icon: Icon, label }: { icon: LucideIcon; label: string }) {
  const theme = useTheme()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
      <Icon size={14} color={theme.textSoft} strokeWidth={2} />
      <Text variant="small" style={{ color: theme.textSoft }}>{label}</Text>
    </View>
  )
}

function UserBubble({ row }: { row: Extract<Row, { type: 'user' }> }) {
  const theme = useTheme()
  const time = Number.isNaN(Date.parse(row.at)) ? '' : clock(Date.parse(row.at))
  return (
    <View style={{ alignItems: 'flex-end', paddingVertical: 2 }}>
      <View style={{ maxWidth: '84%', backgroundColor: theme.userBg, paddingVertical: 9, paddingHorizontal: 13, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderBottomLeftRadius: 18, borderBottomRightRadius: 4 }}>
        {row.text.trim() !== '' ? <Text variant="body" selectable>{row.text}</Text> : null}
        {row.images > 0 ? <Attached icon={ImageIcon} label={row.images === 1 ? '1 image' : `${row.images} images`} /> : null}
        {row.files > 0 ? <Attached icon={Paperclip} label={row.files === 1 ? '1 file' : `${row.files} files`} /> : null}
        {time ? <Text variant="small" style={{ textAlign: 'right', marginTop: 2 }}>{time}</Text> : null}
      </View>
      {row.steered ? <Text variant="small" style={{ marginTop: 2 }}>Sent into the running turn</Text> : null}
    </View>
  )
}

function AgentBubble({ row, agent }: { row: Extract<Row, { type: 'agent' }>; agent: string }) {
  const theme = useTheme()
  return agentSide(
    row.avatar ? <Avatar agent={agent} size="xs" /> : null,
    <View style={{ maxWidth: '100%', backgroundColor: theme.panel, borderWidth: 1, borderColor: theme.line, paddingVertical: 9, paddingHorizontal: 13, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderBottomRightRadius: 18, borderBottomLeftRadius: 4 }}>
      <Markdown text={row.text} />
      {row.streaming ? <Text variant="small" style={{ marginTop: 2 }}>Writing…</Text> : null}
    </View>
  )
}

function Steps({ row }: { row: Extract<Row, { type: 'steps' }> }) {
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  const count = row.tools.length
  const label = count > 0 ? `${count} ${count === 1 ? 'step' : 'steps'}` : 'Thinking'
  const summary = stepSummary(row.tools)
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <View style={{ paddingLeft: GUTTER }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}${summary ? `: ${summary}` : ''}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
        style={({ pressed }) => [{ minHeight: size.touch, flexDirection: 'row', alignItems: 'center', gap: 8, paddingRight: 4 }, pressed && { opacity: 0.7 }]}
      >
        <ListChecks size={16} color={theme.textMuted} strokeWidth={2} />
        <Text variant="muted" style={{ flex: 1 }} numberOfLines={open ? 1 : 2}>
          <Text variant="muted" style={{ color: theme.textSoft, fontWeight: '600' }}>{label}</Text>
          {summary ? ` · ${summary}` : ''}
        </Text>
        <Chevron size={14} color={theme.textMuted} strokeWidth={2.2} />
      </Pressable>
      {open ? (
        <View style={{ paddingBottom: 6 }}>
          {row.thinking.map((t) => <Text key={t.id} variant="muted" selectable style={{ paddingVertical: 4 }}>{t.text}</Text>)}
          {row.tools.map((tool) => {
            const Icon = toolIcon(tool.name)
            const target = toolTarget(tool.input)
            return (
              <View key={tool.id} accessible accessibilityLabel={[tool.name, target, tool.status === 'error' ? 'failed' : ''].filter(Boolean).join(', ')} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 5 }}>
                <Icon size={14} color={theme.textMuted} strokeWidth={2} />
                <Text variant="muted" style={{ color: theme.textSoft, fontWeight: '600' }}>{tool.name}</Text>
                <Text variant="muted" numberOfLines={1} style={{ flex: 1, fontFamily: mono, fontSize: 12 }}>{target}</Text>
                {tool.status === 'error' ? <Text variant="muted" style={{ color: theme.red, fontWeight: '600' }}>Failed</Text> : null}
              </View>
            )
          })}
        </View>
      ) : null}
    </View>
  )
}

function Live({ row, agent }: { row: Extract<Row, { type: 'live' }>; agent: string }) {
  const theme = useTheme()
  const pct = row.progress ? Math.round((row.progress.done / row.progress.total) * 100) : null
  return agentSide(
    <Avatar agent={agent} size="xs" />,
    <View accessible accessibilityLabel={`${liveLabel(row.tool)}${row.progress ? `, ${row.progress.done} of ${row.progress.total}` : ''}`} style={{ alignSelf: 'stretch', backgroundColor: theme.panel, borderWidth: 1, borderColor: theme.line, paddingVertical: 10, paddingHorizontal: 13, gap: 8, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderBottomRightRadius: 18, borderBottomLeftRadius: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <ActivityIndicator size="small" color={theme.markInfo} />
        <Text variant="body" numberOfLines={2} style={{ flex: 1, fontWeight: '600' }}>{liveLabel(row.tool)}</Text>
      </View>
      {pct !== null && row.progress ? (
        <>
          <View style={{ height: 4, borderRadius: 2, backgroundColor: theme.lineStrong, overflow: 'hidden' }}>
            <View style={{ height: 4, width: `${pct}%`, backgroundColor: theme.markInfo, borderRadius: 2 }} />
          </View>
          <Text variant="small">{row.progress.done} of {row.progress.total}</Text>
        </>
      ) : null}
    </View>
  )
}

function Changes({ stat, running, onOpen }: { stat: DiffStat; running: boolean; onOpen(): void }) {
  const theme = useTheme()
  const title = running ? `${stat.files} ${stat.files === 1 ? 'file' : 'files'} so far` : `${stat.files} ${stat.files === 1 ? 'file' : 'files'} changed`
  return (
    <View style={{ paddingLeft: GUTTER, paddingVertical: 2, width: '92%' }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${stat.additions} added, ${stat.deletions} removed. Open the changes`}
        onPress={onOpen}
        style={({ pressed }) => [{ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: theme.panel, borderWidth: 1, borderColor: theme.line, borderRadius: 14, paddingVertical: 8, paddingLeft: 12, paddingRight: 8 }, pressed && { opacity: 0.7 }]}
      >
        <View style={{ width: 34, height: 34, borderRadius: 8, backgroundColor: theme.raised, alignItems: 'center', justifyContent: 'center' }}>
          <FileDiff size={16} color={theme.textSoft} strokeWidth={2} />
        </View>
        <View style={{ flex: 1 }}>
          <Text variant="body" style={{ fontWeight: '600' }}>{title}</Text>
          <Text variant="small" style={{ fontFamily: mono }}>
            <Text variant="small" style={{ color: theme.green, fontFamily: mono }}>+{stat.additions}</Text>{' '}
            <Text variant="small" style={{ color: theme.red, fontFamily: mono }}>−{stat.deletions}</Text>
          </Text>
        </View>
        <Text variant="muted" style={{ color: theme.blue, fontWeight: '600' }}>Changes</Text>
        <ChevronRight size={16} color={theme.blue} strokeWidth={2.2} />
      </Pressable>
    </View>
  )
}

function Queued({ message, session, link }: { message: QueuedMessage; session: Session; link: ComputerLink }) {
  const theme = useTheme()
  const operable = canOperate(link)
  const [failure, setFailure] = useState<string | null>(null)
  const run = async (method: 'steerQueued' | 'removeQueued') => {
    setFailure(null)
    try {
      await link.call(method, session.id, message.id)
    } catch (err) {
      setFailure(err instanceof Error && err.message ? err.message : 'The computer did not take that.')
    }
  }
  return (
    <View style={{ alignItems: 'flex-end', paddingVertical: 2 }}>
      <View style={{ maxWidth: '94%', borderWidth: 1.5, borderStyle: 'dashed', borderColor: theme.control, paddingTop: 8, paddingHorizontal: 13, paddingBottom: 4, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderBottomLeftRadius: 18, borderBottomRightRadius: 4 }}>
        <Text variant="soft" numberOfLines={3}>{message.text}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 36 }}>
          <Text variant="small" style={{ flex: 1 }}>Queued · after this turn</Text>
          {operable ? (
            <>
              <Button label="Send now" variant="quiet" small onPress={() => void run('steerQueued')} />
              <Button label="Cancel" variant="quiet" small onPress={() => void run('removeQueued')} />
            </>
          ) : null}
        </View>
        {failure ? <Text variant="small" style={{ color: theme.red }}>{failure}</Text> : null}
      </View>
    </View>
  )
}

function Intro({ link, session, workspace, repo, startedAt, showComputer }: { link: ComputerLink; session: Session; workspace: Workspace; repo: Repo | null; startedAt: string | null; showComputer: boolean }) {
  const theme = useTheme()
  const where = [`${agentLabel(session.agent, session.model)} on ${link.serverName}`, repo?.name].filter(Boolean).join(' · ')
  const started = startedAt && !Number.isNaN(Date.parse(startedAt)) ? ` · started ${clock(Date.parse(startedAt))}` : ''
  return (
    <View style={{ alignItems: 'center', gap: 3, paddingTop: 18, paddingBottom: 14 }}>
      <Avatar agent={session.agent} computer={showComputer} />
      <Text variant="heading" style={{ marginTop: 6 }}>{workspace.name}</Text>
      <Text variant="small" style={{ textAlign: 'center' }}>{where}</Text>
      <Text variant="small" style={{ textAlign: 'center' }}>
        Its own branch, <Text variant="small" style={{ fontFamily: mono, color: theme.textSoft }}>{workspace.branch}</Text>{started}
      </Text>
    </View>
  )
}

export const Conversation = memo(function Conversation({ link, session, workspace, repo, requests, answer, onOpenChanges, showComputer, tail }: ConversationProps) {
  const { items, loading, error } = useChat(link, session.id)
  // A turn that waits on a request is waiting on the person: no live line, no "so far".
  const running = session.status === 'running' && requests.length === 0

  const rows = useMemo(
    () => buildRows(items, { stat: workspace.diffStat, running, requestsFollow: requests.length > 0 }),
    [items, workspace.diffStat, running, requests.length]
  )

  const entries: Entry[] = [
    ...rows.map((row): Entry => ({ type: 'row', row })),
    ...(tail ? [{ type: 'tail', node: tail } as Entry] : []),
    ...requests.map((request, i): Entry => ({ type: 'request', request, first: i === 0 })),
    ...session.queue.map((message): Entry => ({ type: 'queued', message }))
  ]
  // The list is inverted so it starts at the bottom: newest first in the data.
  const data = entries.slice().reverse()
  const first = items[0]
  const startedAt = first && first.kind === 'user' ? first.at : null

  const renderItem: ListRenderItem<Entry> = ({ item }) => {
    if (item.type === 'queued') return <Queued message={item.message} session={session} link={link} />
    if (item.type === 'tail') return <View style={{ gap: 6 }}>{item.node}</View>
    if (item.type === 'request') {
      return agentSide(
        <Avatar agent={session.agent} size="xs" />,
        <RequestMessage request={item.request} answer={item.first ? answer : null} when={agoWords(workspace.statusAt)} />,
        true
      )
    }
    const row = item.row
    switch (row.type) {
      case 'user': return <UserBubble row={row} />
      case 'agent': return <AgentBubble row={row} agent={session.agent} />
      case 'steps': return <Steps row={row} />
      case 'live': return <Live row={row} agent={session.agent} />
      case 'changes': return <Changes stat={row.stat} running={row.running} onOpen={onOpenChanges} />
      case 'notice': return <StatusLine text={row.text} tone={row.level === 'error' ? 'error' : 'info'} />
      case 'end': {
        const ended = row.item
        const word = ended.outcome === 'completed' ? 'Turn ended' : ended.outcome === 'error' ? 'Turn failed' : ended.outcome === 'cancelled' ? 'Turn stopped' : 'Turn interrupted'
        const seconds = ended.durationMs !== undefined ? Math.round(ended.durationMs / 1000) : null
        const took = seconds === null ? '' : seconds >= 60 ? ` · ${Math.floor(seconds / 60)}m ${seconds % 60}s` : ` · ${seconds}s`
        return <Text variant="small" style={{ textAlign: 'center', paddingVertical: 8 }}>{word}{took}</Text>
      }
    }
  }

  if (loading && items.length === 0 && link.status === 'live') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator accessibilityLabel="Loading the conversation" />
      </View>
    )
  }

  return (
    <View style={{ flex: 1 }}>
      {error ? <StatusLine text={error} tone="error" /> : null}
      <FlatList
        inverted
        data={data}
        keyExtractor={(entry) => (entry.type === 'row' ? entry.row.id : entry.type === 'request' ? `request-${entry.request.id}` : entry.type === 'tail' ? 'tail' : `queued-${entry.message.id}`)}
        renderItem={renderItem}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: 14, paddingVertical: 8, gap: 6 }}
        keyboardShouldPersistTaps="handled"
        ListFooterComponent={<Intro link={link} session={session} workspace={workspace} repo={repo} startedAt={startedAt} showComputer={showComputer} />}
      />
    </View>
  )
})
