// A chat's items as the messages a conversation shows. Pure: the work between messages folds into one "N steps" line, the
// tool still running becomes the live line, and the workspace's changes are one attachment. Kinds the phone doesn't show
// (results, internal items) and work a subagent did (shown under its Task call, not in the parent's chat) are dropped.
import type { ChatItem, DiffStat } from '@shared/types'

type Tool = Extract<ChatItem, { kind: 'tool' }>
type Thinking = Extract<ChatItem, { kind: 'thinking' }>
type TurnEnd = Extract<ChatItem, { kind: 'turn-end' }>

export interface Progress {
  done: number
  total: number
}

export type Row =
  | { type: 'user'; id: string; text: string; at: string; steered: boolean; images: number; files: number }
  | { type: 'agent'; id: string; text: string; streaming: boolean; avatar: boolean }
  | { type: 'steps'; id: string; tools: Tool[]; thinking: Thinking[] }
  | { type: 'live'; id: string; tool: Tool; progress: Progress | null }
  | { type: 'changes'; id: string; stat: DiffStat; running: boolean }
  | { type: 'notice'; id: string; level: 'info' | 'error'; text: string }
  | { type: 'end'; id: string; item: TurnEnd }

const TARGET_KEYS = ['file_path', 'command', 'pattern', 'url'] as const
const FILE_TOOLS = ['Edit', 'MultiEdit', 'Write', 'Read']
const SHOWN_STEPS = 3
const COMMAND_CHARS = 28

function isSubagentItem(item: ChatItem): boolean {
  return (item.kind === 'assistant' || item.kind === 'thinking' || item.kind === 'tool') && item.parentToolUseId !== undefined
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

const base = (path: string) => path.split(/[\\/]/).pop() || path

function stepPhrase(tool: Tool): string {
  const target = toolTarget(tool.input)
  switch (tool.name) {
    case 'Read': return `read ${base(target)}`.trim()
    case 'Edit':
    case 'MultiEdit': return `edited ${base(target)}`.trim()
    case 'Write': return `created ${base(target)}`.trim()
    case 'Bash': return `ran ${target.length > COMMAND_CHARS ? `${target.slice(0, COMMAND_CHARS - 1)}…` : target}`.trim()
    case 'Grep':
    case 'Glob': return `searched ${target}`.trim()
    default: return `used ${tool.name}`
  }
}

/** "read redirect.ts, edited session.ts, created 0042_return_path.sql": what a folded run of steps did. */
export function stepSummary(tools: readonly Tool[]): string {
  const phrases = tools.map(stepPhrase)
  const unique = phrases.filter((phrase, i) => phrases.indexOf(phrase) === i)
  const shown = unique.slice(0, SHOWN_STEPS).join(', ')
  return unique.length > SHOWN_STEPS ? `${shown} and ${unique.length - SHOWN_STEPS} more` : shown
}

/** What a tool that is still running is doing, in a few words. */
export function liveLabel(tool: Tool): string {
  const input = typeof tool.input === 'object' && tool.input !== null ? (tool.input as Record<string, unknown>) : {}
  if (typeof input.description === 'string' && input.description.trim() !== '') return input.description.trim()
  const target = toolTarget(tool.input)
  if (tool.name === 'Bash') return `Running ${target}`.trim()
  if (FILE_TOOLS.includes(tool.name)) return `${tool.name === 'Read' ? 'Reading' : tool.name === 'Write' ? 'Writing' : 'Editing'} ${base(target)}`.trim()
  return `${tool.name} ${target}`.trim()
}

/** "212 of 340": a count the agent put in its own words, newest first. Only a count that can be a fraction. */
export function progressOf(texts: readonly (string | undefined)[]): Progress | null {
  for (const text of texts) {
    const match = text ? /(\d+)\s+of\s+(\d+)/.exec(text) : null
    if (!match) continue
    const done = Number(match[1])
    const total = Number(match[2])
    if (total > 0 && done <= total) return { done, total }
  }
  return null
}

export interface BuildOptions {
  /** The workspace's changes so far, when it has any: one attachment among the messages. */
  stat?: DiffStat
  running: boolean
  /** Requests follow the messages, so the last message gets no avatar of its own: the request has it. */
  requestsFollow: boolean
}

/** Oldest first. */
export function buildRows(items: readonly ChatItem[], options: BuildOptions): Row[] {
  const rows: Row[] = []
  let tools: Tool[] = []
  let thinking: Thinking[] = []
  let runId = ''

  const flush = () => {
    if (tools.length > 0 || thinking.length > 0) {
      const live = options.running ? tools.filter((t) => t.status === 'running').pop() : undefined
      const folded = live ? tools.filter((t) => t !== live) : tools
      if (folded.length > 0 || thinking.length > 0) rows.push({ type: 'steps', id: `steps-${runId}`, tools: folded, thinking })
      if (live) {
        const texts = items.filter((i): i is Extract<ChatItem, { kind: 'assistant' }> => i.kind === 'assistant' && !isSubagentItem(i)).map((i) => i.text).reverse().slice(0, 3)
        const description = typeof (live.input as { description?: unknown } | null)?.description === 'string' ? (live.input as { description: string }).description : undefined
        rows.push({ type: 'live', id: `live-${live.id}`, tool: live, progress: progressOf([description, ...texts]) })
      }
    }
    tools = []
    thinking = []
  }

  for (const item of items) {
    if (isSubagentItem(item)) continue
    switch (item.kind) {
      case 'tool':
        if (tools.length === 0 && thinking.length === 0) runId = item.id
        tools.push(item)
        break
      case 'thinking':
        if (tools.length === 0 && thinking.length === 0) runId = item.id
        thinking.push(item)
        break
      case 'user':
        flush()
        rows.push({
          type: 'user', id: item.id, text: item.text, at: item.at, steered: item.steered === true,
          images: (item.attachments ?? []).filter((a) => a.kind === 'image').length,
          files: (item.attachments ?? []).filter((a) => a.kind !== 'image').length
        })
        break
      case 'assistant':
        flush()
        rows.push({ type: 'agent', id: item.id, text: item.text, streaming: item.streaming === true, avatar: false })
        break
      case 'notice':
        flush()
        rows.push({ type: 'notice', id: item.id, level: item.level === 'error' ? 'error' : 'info', text: item.text })
        break
      case 'turn-end':
        flush()
        // A turn cut by "Interrupt and send" carried on with the next message: nothing to say about it.
        if (!item.restartedBy) rows.push({ type: 'end', id: item.id, item })
        break
      default:
        break
    }
  }
  flush()

  // The changes sit after the last run of steps (where the agent made them), else at the end.
  if (options.stat && options.stat.files > 0) {
    const attachment: Row = { type: 'changes', id: 'changes', stat: options.stat, running: options.running }
    let at = -1
    rows.forEach((row, i) => { if (row.type === 'steps') at = i })
    if (at === -1) rows.push(attachment)
    else rows.splice(at + 1, 0, attachment)
  }

  // An avatar goes on the last message of the agent's run: before the person speaks again, or at the end when no request follows.
  rows.forEach((row, i) => {
    if (row.type !== 'agent') return
    const next = rows.slice(i + 1).find((r) => r.type !== 'end')
    row.avatar = next === undefined ? !options.requestsFollow : next.type === 'user'
  })
  return rows
}
