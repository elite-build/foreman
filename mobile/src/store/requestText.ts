// What a request says, in the few ways the screens need it: the line in the conversation list, the title of the message
// and what the Approve button names. Pure, so it reads the same wherever it is shown.
import type { ApprovalRequest } from '@shared/types'

export const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit']

export function toolTitle(toolName: string): string {
  if (toolName === 'Bash') return 'Wants to run a command'
  if (EDIT_TOOLS.includes(toolName)) return 'Wants to edit a file'
  return `Wants to use ${toolName}`
}

/** The text a tool request is about: the command, the file, or the input as JSON. */
export function toolDetail(toolName: string, input: Record<string, unknown>): { text: string; json: boolean } {
  if (toolName === 'Bash' && typeof input.command === 'string') return { text: input.command, json: false }
  if (EDIT_TOOLS.includes(toolName) && typeof input.file_path === 'string') return { text: input.file_path, json: false }
  return { text: JSON.stringify(input, null, 2), json: true }
}

/** A sentence with one part in code: "Can I run `npm run db:migrate`?", and the counts a finished change carries. */
export interface RowText {
  lead: string
  code?: string
  tail?: string
  add?: number
  del?: number
}

/** A RowText as one plain string: "Can I run npm run db:migrate?". */
export function plainLine(text: RowText): string {
  return `${text.lead}${text.code ? ` ${text.code}` : ''}${text.tail ?? ''}`
}

export function requestLine(request: ApprovalRequest): RowText {
  switch (request.kind) {
    case 'tool': {
      const detail = toolDetail(request.toolName, request.input)
      if (detail.json) return { lead: `Can I use ${request.toolName}?` }
      const first = detail.text.split('\n')[0]
      return { lead: request.toolName === 'Bash' ? 'Can I run' : 'Can I edit', code: first, tail: '?' }
    }
    case 'question': return { lead: request.questions[0]?.question ?? 'Has a question for you' }
    case 'plan': return { lead: 'Has a plan for you to review' }
    case 'gate': return { lead: request.ask }
    case 'pick': return { lead: request.ask }
  }
}

const APPROVE_CODE_CHARS = 24

/** What the Approve button says, and what a screen reader says: it names the command it approves. */
export function approveLabels(request: Extract<ApprovalRequest, { kind: 'tool' }>): { label: string; accessibilityLabel: string } {
  const detail = toolDetail(request.toolName, request.input)
  if (detail.json) return { label: 'Approve', accessibilityLabel: `Approve ${request.toolName}` }
  if (EDIT_TOOLS.includes(request.toolName)) return { label: 'Approve edit', accessibilityLabel: `Approve edit of ${detail.text}` }
  const first = detail.text.split('\n')[0]
  // "npm run db:migrate" is approved as "db:migrate": the script is what matters. A screen reader still hears the whole command.
  const named = first.replace(/^(npm|pnpm|yarn|bun)(\s+run)?\s+/, '')
  const short = named.length > APPROVE_CODE_CHARS ? `${named.slice(0, APPROVE_CODE_CHARS - 1)}…` : named
  return { label: `Approve ${short}`, accessibilityLabel: `Approve ${first}` }
}
