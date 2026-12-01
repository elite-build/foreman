// The spaces at the top of the sidebar's rail, and the switcher the list's title opens (docs/ai-employees.md §3, §10;
// docs/decisions.md, 2026-11-18 and 2026-12-01).
import { ChevronDown, Plus, Settings2, User } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { currentSpace, spaceIcon, type Organization } from '../../../../shared/organizations'
import { formatDate } from '../../../../shared/i18n/time'
import type { Repo } from '../../../../shared/types'
import { useT } from '../../i18n'
import { useNeedsYou } from '../../needsYou'
import { openAddRepoDialog, openSettingsPage, setSpace, useStore } from '../../store'
import { Card, CardButton, ContextMenu, Glyph, IconButton, MenuButton, MenuGroup, MenuItem, MenuRadioItem, MenuSeparator } from '../../ui'
import { RepoIconView } from '../settings/RepoIcon'

type SpaceEntry = { id: string | null; name: string; org?: Organization }

// Personal, then each organization, with what waits in each (the shared needs-you count): the rail and the switcher agree.
function useSpaces() {
  const t = useT()
  const organizations = useStore((s) => s.snapshot!.organizations) ?? []
  const repos = useStore((s) => s.snapshot!.repos)
  const wanted = useStore((s) => s.space)
  const { counts } = useNeedsYou()
  const shown = currentSpace(organizations, wanted)
  const spaces: SpaceEntry[] = [{ id: null, name: t('spaces.personal') }, ...organizations.map((org) => ({ id: org.id, name: org.name, org }))]
  return { spaces, shown, repos, waiting: (id: string | null) => counts.bySpace.get(id) ?? 0 }
}

/** A space's face: Personal is you; an organization is its own icon (or its repository of the same name's), else its initial. */
function SpaceFace({ space, repos, size }: { space: SpaceEntry; repos: Repo[]; size: number }) {
  if (space.id === null) return <User size={size} aria-hidden />
  const icon = space.org ? spaceIcon(space.org, repos) : undefined
  if (icon) return <RepoIconView icon={icon} name={space.name} size={size + 2} />
  return (
    <span className="rail-initial" aria-hidden>
      {Array.from(space.name)[0]?.toUpperCase() ?? '?'}
    </span>
  )
}

/**
 * The spaces at the top of the rail (docs/ai-employees.md §3, §10): Personal, then each organization, a tile each with its
 * name under it. The one shown opens into a card (ui/Card) holding `modes`, its Inbox, Work, Team and Channels, so whose
 * modes they are is never in doubt, the list hidden or not. Every other space says ▲ and how much waits in it, so where
 * else you're wanted is in sight too (what waits here is on Inbox). A tile shows its space (and Home); right-click an
 * organization's for Manage spaces (never its memory: nothing on the left opens it, docs/decisions.md). + under them opens
 * Add to Foreman: a repository, or an organization.
 */
export function SpaceTiles({ modes }: { modes?: ReactNode }) {
  const t = useT()
  const { spaces, shown, repos, waiting } = useSpaces()
  const [menu, setMenu] = useState<{ org: Organization; x: number; y: number } | null>(null)
  return (
    <nav className="rail-spaces" aria-label={t('sidebar.spaces.label')}>
      {spaces.map((space) => {
        const { id, name, org } = space
        const on = id === shown
        const count = on ? 0 : waiting(id)
        const label = count ? t('sidebar.rail.needYou', { label: name, count }) : name
        const tile = (
          <span key={id ?? 'personal'} className={`rail-space ${on ? 'on' : ''}`}>
            <CardButton
              className="rail-tile"
              selected={on}
              aria-pressed={on}
              aria-label={label}
              title={label}
              onClick={() => setSpace(id)}
              onContextMenu={
                org
                  ? (e) => {
                      e.preventDefault()
                      setMenu({ org, x: e.clientX, y: e.clientY })
                    }
                  : undefined
              }
            >
              <SpaceFace space={space} repos={repos} size={16} />
              {count > 0 && (
                <span className="rail-badge" aria-hidden>
                  {count > 9 ? '9+' : count}
                </span>
              )}
            </CardButton>
            {/* The tile's name says it; this is the same word for the eye. */}
            <span className="rail-space-name" aria-hidden>
              {name}
            </span>
          </span>
        )
        if (!on || !modes) return tile
        return (
          <Card key={id ?? 'personal'} className="rail-space-card">
            {tile}
            {modes}
          </Card>
        )
      })}
      <IconButton className="rail-new-space" label={t('spaces.add.label')} onClick={() => openAddRepoDialog('add')}>
        <Plus size={15} />
      </IconButton>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} label={menu.org.name} onClose={() => setMenu(null)}>
          <MenuItem icon={<Settings2 size={14} />} onSelect={() => openSettingsPage({ section: 'spaces' })}>
            {t('spaces.manage')}
          </MenuItem>
        </ContextMenu>
      )}
    </nav>
  )
}

/**
 * The list's title: the space shown, in the title's size, and ▾. It opens every space with what it is and what waits in
 * it, then Add to Foreman and Manage spaces, the way a workspace's name opens its menu (docs/decisions.md, 2026-12-01).
 */
export function SpaceMenu() {
  const t = useT()
  const { spaces, shown, repos, waiting } = useSpaces()
  const name = spaces.find((s) => s.id === shown)?.name ?? t('spaces.personal')
  return (
    <MenuButton
      look="ghost"
      portal
      placement="bottom-start"
      label={t('spaces.switcher.label')}
      className="sidebar-space-menu"
      triggerClassName="sidebar-space-trigger"
      trigger={
        <>
          <span className="sidebar-title-space">{name}</span>
          <ChevronDown size={15} aria-hidden />
        </>
      }
    >
      <MenuGroup label={t('spaces.switcher.heading')}>
        {spaces.map((space) => {
          const on = space.id === shown
          const count = on ? 0 : waiting(space.id)
          return (
            <MenuRadioItem
              key={space.id ?? 'personal'}
              checked={on}
              icon={<SpaceFace space={space} repos={repos} size={14} />}
              description={
                space.org ? t('spaces.org.since', { date: formatDate(space.org.createdAt, t.locale, { day: 'numeric', month: 'short', year: 'numeric' }) }) : t('spaces.personal.detail')
              }
              hint={
                count > 0 ? (
                  <span className="space-menu-waits">
                    <Glyph name="warn" />
                    {count}
                  </span>
                ) : undefined
              }
              aria-label={count ? t('sidebar.rail.needYou', { label: space.name, count }) : undefined}
              onSelect={() => setSpace(space.id)}
            >
              {space.name}
            </MenuRadioItem>
          )
        })}
      </MenuGroup>
      <MenuSeparator />
      <MenuItem icon={<Plus size={14} />} onSelect={() => openAddRepoDialog('add')}>
        {t('spaces.add.label')}
      </MenuItem>
      <MenuItem icon={<Settings2 size={14} />} onSelect={() => openSettingsPage({ section: 'spaces' })}>
        {t('spaces.manage')}
      </MenuItem>
    </MenuButton>
  )
}
