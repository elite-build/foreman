// What the screens list, gathered from every computer: the requests waiting on the person, and the workspaces.
import type { ApprovalRequest, Repo, Session, Workspace } from '@shared/types'
import type { ComputerLink } from '../api/connection'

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

/** Every computer's open workspaces (not archived), most recently changed first within each computer. */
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
  return out.sort((a, b) => (b.workspace.statusAt ?? '').localeCompare(a.workspace.statusAt ?? ''))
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
