// What the conversation list is narrowed to: one space (Personal, or an organization) and, inside it, one repository.
// Spaces and repositories belong to a computer, so every key carries the computer's id. Pure: the choice itself is
// kept by scopePreference.ts.
import type { Repo } from '@shared/types'
import type { ComputerLink } from '../api/connection'
import { mood, type WorkspaceEntry } from './select'

/** The choice. `null` for both is everything. A repository's space is always the one it is in. */
export interface Scope {
  space: string | null
  repo: string | null
}

export const EVERYTHING: Scope = { space: null, repo: null }

export const spaceKey = (computerId: string, organizationId: string | null): string => `${computerId}|${organizationId ?? 'personal'}`
export const repoKey = (computerId: string, repoId: string): string => `${computerId}|${repoId}`

export interface RepoItem {
  key: string
  link: ComputerLink
  repo: Repo
  space: string
  /** Open workspaces (chats) in it. */
  chats: number
  needsYou: number
  working: number
}

export interface SpaceItem {
  key: string
  name: string
  link: ComputerLink
  personal: boolean
  repos: RepoItem[]
  chats: number
  needsYou: number
  working: number
}

/**
 * Every computer's spaces with their repositories and what is happening in them. Personal first, then the organizations
 * in the order the computer lists them. A space with no repository is left out, and so is an organization's memory
 * repository: the desktop never lists it either (it is Foreman's, not the person's).
 */
export function spacesOf(links: readonly ComputerLink[], entries: readonly WorkspaceEntry[]): SpaceItem[] {
  const out: SpaceItem[] = []
  for (const link of links) {
    const snap = link.snapshot
    if (!snap) continue
    const organizations = snap.organizations ?? []
    const memory = new Set(organizations.map((o) => o.memoryRepoId).filter((id): id is string => Boolean(id)))
    const known = new Set(organizations.map((o) => o.id))
    const mine = entries.filter((e) => e.link === link)
    const item = (repo: Repo, space: string): RepoItem => {
      const here = mine.filter((e) => e.workspace.repoId === repo.id)
      return {
        key: repoKey(link.computer.id, repo.id),
        link,
        repo,
        space,
        chats: here.length,
        needsYou: here.filter((e) => mood(e) === 'needs-you').length,
        working: here.filter((e) => mood(e) === 'working').length
      }
    }
    const make = (key: string, name: string, personal: boolean, repos: Repo[]): SpaceItem | null => {
      if (repos.length === 0) return null
      const items = repos.map((r) => item(r, key))
      return {
        key,
        name,
        link,
        personal,
        repos: items,
        chats: items.reduce((n, r) => n + r.chats, 0),
        needsYou: items.reduce((n, r) => n + r.needsYou, 0),
        working: items.reduce((n, r) => n + r.working, 0)
      }
    }
    const shown = snap.repos.filter((r) => !memory.has(r.id))
    const personal = make(spaceKey(link.computer.id, null), 'Personal', true, shown.filter((r) => !r.spaceId || !known.has(r.spaceId)))
    if (personal) out.push(personal)
    for (const org of organizations) {
      const space = make(spaceKey(link.computer.id, org.id), org.name, false, shown.filter((r) => r.spaceId === org.id))
      if (space) out.push(space)
    }
  }
  return out
}

export interface Resolved {
  space: SpaceItem | null
  repo: RepoItem | null
}

/** The saved choice against what exists now: a repository or space that has gone away is simply everything. */
export function resolve(scope: Scope, spaces: readonly SpaceItem[]): Resolved {
  if (scope.repo) {
    for (const space of spaces) {
      const repo = space.repos.find((r) => r.key === scope.repo)
      if (repo) return { space, repo }
    }
  }
  if (scope.space) {
    const space = spaces.find((s) => s.key === scope.space)
    if (space) return { space, repo: null }
  }
  return { space: null, repo: null }
}

/** Whether a workspace belongs to what is chosen. Everything, with nothing chosen. */
export function inScope(entry: WorkspaceEntry, chosen: Resolved): boolean {
  if (chosen.repo) return entry.link === chosen.repo.link && entry.workspace.repoId === chosen.repo.repo.id
  if (chosen.space) return entry.link === chosen.space.link && chosen.space.repos.some((r) => r.repo.id === entry.workspace.repoId)
  return true
}

/** What the title says about the choice, or null when nothing is chosen. `withComputer`: more than one computer is paired. */
export function scopeTitle(chosen: Resolved, withComputer: boolean): { title: string; subtitle: string } | null {
  const computer = (s: SpaceItem) => (withComputer ? ` · ${s.link.serverName}` : '')
  if (chosen.repo && chosen.space) return { title: chosen.repo.repo.name, subtitle: `${chosen.space.name}${computer(chosen.space)}` }
  if (chosen.space) return { title: chosen.space.name, subtitle: `All repositories${computer(chosen.space)}` }
  return null
}
