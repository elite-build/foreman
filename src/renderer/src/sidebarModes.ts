// The sidebar's modes (Sidebar.tsx): Work (All or a single repository), and in an organization with a memory repository
// Team and Channels ahead of it (docs/ai-employees.md §10), and Factory while Flows is on. Never its memory: nothing on the left shows or opens what
// Foreman keeps for an organization (docs/decisions.md, 2026-11-18).
import type { PlainKey } from '../../shared/i18n'
import { currentSpace, spacesOn } from '../../shared/organizations'
import type { SidebarView } from '../../shared/triage'
import type { AppSnapshot, Settings } from '../../shared/types'
import type { SidebarMode } from './store'

export const SIDEBAR_MODE_LABEL: Record<SidebarMode, PlainKey> = {
  work: 'sidebar.mode.work',
  team: 'sidebar.mode.team',
  channels: 'sidebar.mode.channels',
  factory: 'sidebar.mode.factory'
}

/** The organization shown, while it is one with a memory repository (so it has a team and channels). */
export function shownOrganization(snapshot: Pick<AppSnapshot, 'organizations'>, wanted: string | null) {
  const organizations = snapshot.organizations ?? []
  if (!spacesOn(organizations)) return undefined
  const org = organizations.find((o) => o.id === currentSpace(organizations, wanted))
  return org?.memoryRepoId ? org : undefined
}

/**
 * The modes the space shown has, in the rail's order: Team and Channels in an organization, then Factory while Flows is
 * on (in every space, Personal too), then Work.
 */
export function sidebarModes(snapshot: Pick<AppSnapshot, 'organizations'> & { settings?: Pick<Settings, 'flows'> }, wanted: string | null): SidebarMode[] {
  const factory: SidebarMode[] = snapshot.settings?.flows ? ['factory'] : []
  return shownOrganization(snapshot, wanted) ? ['team', 'channels', ...factory, 'work'] : [...factory, 'work']
}

/**
 * What the sidebar's Work list shows of the remembered view: the picked repository (or all of the space's repositories
 * when repo is null), and all of it or what is saved for later.
 */
export function workView(view: SidebarView): SidebarView {
  return { ...view, filter: view.filter === 'later' ? 'later' : 'all' }
}

/** The mode picked, or Work when the space shown hasn't it (Team in Personal, or legacy saved Inbox). */
export function shownMode(mode: SidebarMode | string, modes: readonly SidebarMode[]): SidebarMode {
  return (modes as readonly string[]).includes(mode) ? (mode as SidebarMode) : 'work'
}
