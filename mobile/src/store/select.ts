// What the screens list, gathered from every computer: the requests waiting on the person, and the workspaces.
import type { ApprovalRequest, Repo, Session, Workspace } from '@shared/types'
import type { ComputerLink } from '../api/connection'
import { agoWords } from './format'
import { requestLine, type RowText } from './requestText'

export interface InboxEntry {
  link: ComputerLink
  request: ApprovalRequest
  session: Session | null
  workspace: Workspace | null
  repo: Repo | null
}

export interface WorkspaceEntry {
  link: ComputerLink
  workspace: Workspace
  repo: Repo | null
  sessions: Session[]
  /** Requests waiting in this workspace's chats. */
  waiting: number
  running: boolean
}

export type WorkspaceMood = 'needs-you' | 'working' | 'failed' | 'done' | 'idle'

export function inbox(links: readonly ComputerLink[]): InboxEntry[] {
  const out: InboxEntry[] = []
  for (const link of links) {
    const snap = link.snapshot
    for (const request of link.approvals) {
      const session = snap?.sessions.find((s) => s.id === request.sessionId) ?? null
      const workspace = session ? snap?.workspaces.find((w) => w.id === session.workspaceId) ?? null : null
      const repo = workspace ? snap?.repos.find((r) => r.id === workspace.repoId) ?? null : null
      out.push({ link, request, session, workspace, repo })
    }
  }
  return out
}

/** Every computer's open workspaces (not archived): pinned first, then the most recently changed. */
export function workspaces(links: readonly ComputerLink[]): WorkspaceEntry[] {
  const out: WorkspaceEntry[] = []
  for (const link of links) {
    const snap = link.snapshot
    if (!snap) continue
    for (const workspace of snap.workspaces) {
      if (workspace.state === 'archived' || workspace.state === 'history') continue
      const sessions = snap.sessions.filter((s) => s.workspaceId === workspace.id)
      const ids = new Set(sessions.map((s) => s.id))
      out.push({
        link,
        workspace,
        repo: snap.repos.find((r) => r.id === workspace.repoId) ?? null,
        sessions,
        waiting: link.approvals.filter((a) => ids.has(a.sessionId)).length,
        running: sessions.some((s) => s.status === 'running')
      })
    }
  }
  // A pinned workspace stays above the rest of its group, as in the sidebar.
  return out.sort((a, b) => Number(Boolean(b.workspace.pinned)) - Number(Boolean(a.workspace.pinned)) || (b.workspace.statusAt ?? '').localeCompare(a.workspace.statusAt ?? ''))
}

export function mood(entry: WorkspaceEntry): WorkspaceMood {
  if (entry.waiting > 0) return 'needs-you'
  if (entry.running) return 'working'
  if (entry.workspace.state === 'error' || entry.workspace.state === 'setup-failed') return 'failed'
  if (entry.workspace.status === 'done' || entry.workspace.prInfo?.state === 'MERGED') return 'done'
  return 'idle'
}

/** The chat to open for a workspace: one that is waiting on the person, else one running, else the newest. */
export function mainSession(entry: WorkspaceEntry): Session | null {
  const waiting = new Set(entry.link.approvals.map((a) => a.sessionId))
  return entry.sessions.find((s) => waiting.has(s.id)) ?? entry.sessions.find((s) => s.status === 'running') ?? entry.sessions[entry.sessions.length - 1] ?? null
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Where a workspace sits in the conversation list: what needs the person first, then what is running, then the rest. */
export type Group = 'needs-you' | 'failed' | 'working' | 'ready' | 'quiet'

export const GROUP_ORDER: readonly Group[] = ['needs-you', 'failed', 'working', 'ready', 'quiet']

export function group(entry: WorkspaceEntry, now = Date.now()): Group {
  const m = mood(entry)
  if (m === 'needs-you') return 'needs-you'
  if (m === 'failed') return 'failed'
  if (m === 'working') return 'working'
  if (m === 'done') return 'quiet'
  // Finished work with changes to read, or one in review, is ready for the person; anything older goes quiet.
  const turn = mainSession(entry)?.lastTurn
  const recent = turn !== undefined && now - Date.parse(turn.endedAt) <= DAY_MS
  const changed = (entry.workspace.diffStat?.files ?? 0) > 0
  if (entry.workspace.status === 'in-review' || (changed && recent)) return 'ready'
  return 'quiet'
}

/** The request of this workspace that has waited longest, or null. */
export function firstRequest(entry: WorkspaceEntry): ApprovalRequest | null {
  const ids = new Set(entry.sessions.map((s) => s.id))
  return entry.link.approvals.find((a) => ids.has(a.sessionId)) ?? null
}

/** Every request waiting in a workspace's chats, oldest first. */
export function requestsOf(link: ComputerLink, workspaceId: string): ApprovalRequest[] {
  const ids = new Set((link.snapshot?.sessions ?? []).filter((s) => s.workspaceId === workspaceId).map((s) => s.id))
  return link.approvals.filter((a) => ids.has(a.sessionId))
}

export interface RowSummary {
  mark: 'needs-you' | 'working' | 'ready' | 'done' | 'failed' | 'idle'
  text: RowText
}

/** The state and the one line a workspace's row shows in the list. */
export function summarize(entry: WorkspaceEntry, now = Date.now()): RowSummary {
  const g = group(entry, now)
  const session = mainSession(entry)
  const stat = entry.workspace.diffStat
  switch (g) {
    case 'needs-you': {
      const request = firstRequest(entry)
      return { mark: 'needs-you', text: request ? requestLine(request) : { lead: 'Waiting on you' } }
    }
    case 'failed':
      return { mark: 'failed', text: { lead: entry.workspace.state === 'setup-failed' ? 'Setup failed' : 'Something went wrong' } }
    case 'working':
      return { mark: 'working', text: { lead: session?.title?.trim() || 'Working' } }
    case 'ready':
      return { mark: 'ready', text: stat && stat.files > 0 ? { lead: `${stat.files} ${stat.files === 1 ? 'file' : 'files'}`, add: stat.additions, del: stat.deletions } : { lead: session?.title?.trim() || 'In review' } }
    case 'quiet': {
      const done = mood(entry) === 'done'
      return { mark: done ? 'done' : 'idle', text: { lead: done ? 'Done' : `Idle since ${agoWords(entry.workspace.statusAt)}` } }
    }
  }
}
