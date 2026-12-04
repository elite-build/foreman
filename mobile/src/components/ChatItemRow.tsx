// One chat item, as the phone shows it: a message bubble, a line of work, a note, or the end of a turn. Kinds the phone
// doesn't show (results, internal items) render nothing.
import { useState } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { ChevronDown, ChevronRight, FileText, Search, Terminal, Wrench, type LucideIcon } from 'lucide-react-native'
import type { ChatItem } from '@shared/types'
import { size, useTheme } from '../theme'
import { StatusLine, StatusMark, Text } from '../ui'

type ToolItem = Extract<ChatItem, { kind: 'tool' }>
type TurnEnd = Extract<ChatItem, { kind: 'turn-end' }>

const ICON = 14
const FILE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'Read']
const SEARCH_TOOLS = ['Grep', 'Glob']
const TARGET_KEYS = ['file_path', 'command', 'pattern', 'url'] as const

const OUTCOME_LINE: Record<TurnEnd['outcome'], string> = {
  completed: 'Turn ended',
  error: 'Turn failed',
  cancelled: 'Turn stopped',
  interrupted: 'Turn interrupted'
}

function toolIcon(name: string): LucideIcon {
  if (name === 'Bash') return Terminal
  if (FILE_TOOLS.includes(name)) return FileText
  if (SEARCH_TOOLS.includes(name)) return Search
  return Wrench
}

/** The first line of what a tool call is about, read from its input without trusting its shape. */
export function toolTarget(input: unknown): string {
  if (typeof input !== 'object' || input === null) return ''
  const record = input as Record<string, unknown>
  for (const key of TARGET_KEYS) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim().split('\n')[0]
  }
  return ''
}

/** 1m 12s, or 9s. */
export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  return minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`
}

function UserBubble({ text, steered }: { text: string; steered?: boolean }) {
  const theme = useTheme()
  return (
    <View style={{ alignItems: 'flex-end', paddingVertical: 4, gap: 4 }}>
      <View style={{ maxWidth: '85%', backgroundColor: theme.userBg, borderRadius: 16, paddingVertical: 9, paddingHorizontal: 13 }}>
        <Text variant="body" selectable>{text}</Text>
      </View>
      {steered ? <Text variant="small">Sent into the running turn</Text> : null}
    </View>
  )
}

function Thinking({ text }: { text: string }) {
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <View style={{ paddingVertical: 4 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Thinking"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        style={({ pressed }) => [{ minHeight: size.touch, flexDirection: 'row', alignItems: 'center', gap: 6 }, pressed && { opacity: 0.7 }]}
      >
        <Chevron size={ICON} color={theme.textMuted} strokeWidth={2} />
        <Text variant="muted">Thinking</Text>
      </Pressable>
      {open ? <Text variant="muted" selectable style={{ paddingLeft: 20 }}>{text}</Text> : null}
    </View>
  )
}

function ToolLine({ item }: { item: ToolItem }) {
  const theme = useTheme()
  const Icon = toolIcon(item.name)
  const target = toolTarget(item.input)
  const state = item.status === 'running' ? 'running' : item.status === 'error' ? 'failed' : ''
  const label = [item.name, target, state].filter((part) => part !== '').join(', ')
  return (
    <View accessible accessibilityLabel={label} style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap, paddingVertical: 6 }}>
      <Icon size={ICON} color={theme.textMuted} strokeWidth={2} />
      <Text variant="muted" numberOfLines={1} style={{ fontWeight: '600', color: theme.textSoft }}>{item.name}</Text>
      {target ? <Text variant="muted" numberOfLines={1} style={{ flex: 1 }}>{target}</Text> : <View style={{ flex: 1 }} />}
      {item.status === 'running' ? <ActivityIndicator size="small" color={theme.textMuted} /> : null}
      {item.status === 'error' ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <StatusMark state="failed" hideWord />
          <Text variant="muted" style={{ color: theme.red, fontWeight: '600' }}>Failed</Text>
        </View>
      ) : null}
    </View>
  )
}

function TurnEnded({ item }: { item: TurnEnd }) {
  // A turn cut by "Interrupt and send" carried on with the next message: nothing to say about it.
  if (item.restartedBy) return null
  const parts = [OUTCOME_LINE[item.outcome], item.durationMs !== undefined ? formatDuration(item.durationMs) : null]
  return <Text variant="small" style={{ textAlign: 'center', paddingVertical: 8 }}>{parts.filter(Boolean).join(' · ')}</Text>
}

export interface ChatItemRowProps {
  item: ChatItem
}

export function ChatItemRow({ item }: ChatItemRowProps) {
  switch (item.kind) {
    case 'user':
      return <UserBubble text={item.text} steered={item.steered} />
    case 'assistant':
      return (
        <View style={{ paddingVertical: 4, gap: 2 }}>
          <Text variant="body" selectable>{item.text}</Text>
          {item.streaming ? <Text variant="small">Writing…</Text> : null}
        </View>
      )
    case 'thinking':
      return <Thinking text={item.text} />
    case 'tool':
      return <ToolLine item={item} />
    case 'notice':
      return <StatusLine text={item.text} tone={item.level === 'error' ? 'error' : 'info'} />
    case 'turn-end':
      return <TurnEnded item={item} />
    default:
      return null
  }
}
