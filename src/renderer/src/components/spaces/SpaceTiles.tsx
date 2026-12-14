// The spaces and repositories on the sidebar's rail, and the switcher the list's title opens (docs/ai-employees.md §3, §10;
// docs/decisions.md, 2026-12-14).
import { ChevronDown, FolderGit2, Hash, Layers, Plus, Settings2, User, Users } from 'lucide-react'
import { useState } from 'react'
import { currentSpace, spaceIcon, type Organization } from '../../../../shared/organizations'
import { formatDate } from '../../../../shared/i18n/time'
import type { Repo } from '../../../../shared/types'
import { useT } from '../../i18n'
import { useNeedsYou } from '../../needsYou'
import { openAddRepoDialog, openSettingsPage, setSpace, useStore, type SidebarMode } from '../../store'
import { Button, Card, CardButton, ContextMenu, Glyph, HoverCard, IconButton, MenuButton, MenuGroup, MenuItem, MenuRadioItem, MenuSeparator } from '../../ui'
import { RepoIconView } from '../settings/RepoIcon'

type SpaceEntry = { id: string | null; name: string; org?: Organization }

export interface RepoRailStat {
  open: number
  needs: number
}

const TILE_LIMIT = 5

/** Two-letter initials for a repository tile (e.g. "atlas" -> "at", "my-app" -> "ma"). */
function repoInitials(name: string): string {
  const parts = name.split(/[-_.\s/]+/).filter(Boolean)
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toLowerCase()
  return name.slice(0, 2).toLowerCase()
}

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

export interface SpaceTilesProps {
  railNames?: boolean
  mode?: SidebarMode
  pickedRepo?: string | null
  modes?: SidebarMode[]
  spaceRepos?: Repo[]
  repoStats?: Map<string, RepoRailStat>
  channelWaits?: number
  spaceNeedsCount?: number
  onPickMode?: (mode: SidebarMode) => void
  onPickRepo?: (repoId: string | null) => void
}

/**
 * The spaces on the rail (docs/decisions.md, 2026-12-14): Personal, then each organization. The one shown opens into a
 * card (ui/Card) holding its navigation: in an organization, Team and Channels first, then All and its repositories; in
 * Personal, All and its repositories straight away. In tiles mode (70px), repositories are two-letter tiles (up to 5,
 * then +N / Less) with HoverCards; in names mode (212px), all repositories show by name with their status line.
 */
export function SpaceTiles({
  railNames = false,
  mode = 'work',
  pickedRepo = null,
  modes = ['work'],
  spaceRepos = [],
  repoStats = new Map(),
  channelWaits = 0,
  spaceNeedsCount = 0,
  onPickMode = () => {},
  onPickRepo = () => {}
}: SpaceTilesProps) {
  const t = useT()
  const { spaces, shown, repos, waiting } = useSpaces()
  const [menu, setMenu] = useState<{ org: Organization; x: number; y: number } | null>(null)
  const [moreOpen, setMoreOpen] = useState(false)

  const hasOrgModes = modes.includes('team') || modes.includes('channels')
  const visibleRepos = railNames || moreOpen || spaceRepos.length <= TILE_LIMIT ? spaceRepos : spaceRepos.slice(0, TILE_LIMIT)
  const hiddenCount = spaceRepos.length - visibleRepos.length

  const statusLine = (stat: RepoRailStat | undefined) => {
    if (!stat || (stat.open === 0 && stat.needs === 0)) return t('sidebar.rail.nothingOpen')
    if (stat.needs > 0) return t('sidebar.rail.needsCount', { count: stat.needs })
    return t('sidebar.rail.openCount', { count: stat.open })
  }

  return (
    <nav className={`rail-spaces ${railNames ? 'names' : ''}`} aria-label={t('sidebar.spaces.label')}>
      {spaces.map((space) => {
        const { id, name, org } = space
        const on = id === shown
        const count = on ? 0 : waiting(id)
        const label = count ? t('sidebar.rail.needYou', { label: name, count }) : name
        const onContextMenu = org
          ? (e: React.MouseEvent) => {
              e.preventDefault()
              setMenu({ org, x: e.clientX, y: e.clientY })
            }
          : undefined

        const header = railNames ? (
          <CardButton
            key={id ?? 'personal'}
            className={`rail-name-row rail-space-row ${on ? 'on' : ''}`}
            selected={on && mode === 'work' && pickedRepo === null}
            aria-pressed={on}
            aria-label={label}
            title={label}
            onClick={() => (on ? onPickRepo(null) : setSpace(id))}
            onContextMenu={onContextMenu}
          >
            <span className="rail-row-icon">
              <SpaceFace space={space} repos={repos} size={15} />
            </span>
            <span className="rail-row-text">
              <span className="rail-row-name">{name}</span>
            </span>
            {count > 0 && (
              <span className="rail-row-badge" aria-hidden>
                <Glyph name="warn" />
                {count > 9 ? '9+' : count}
              </span>
            )}
          </CardButton>
        ) : (
          <span key={id ?? 'personal'} className={`rail-space ${on ? 'on' : ''}`}>
            <CardButton
              className="rail-tile"
              selected={on && mode === 'work' && pickedRepo === null}
              aria-pressed={on}
              aria-label={label}
              title={label}
              onClick={() => (on ? onPickRepo(null) : setSpace(id))}
              onContextMenu={onContextMenu}
            >
              <SpaceFace space={space} repos={repos} size={16} />
              {count > 0 && (
                <span className="rail-badge" aria-hidden>
                  {count > 9 ? '9+' : count}
                </span>
              )}
            </CardButton>
            <span className="rail-space-name" aria-hidden>
              {name}
            </span>
          </span>
        )

        if (!on) return header

        return (
          <Card key={id ?? 'personal'} className={`rail-space-card ${railNames ? 'names' : ''}`}>
            {header}
            {hasOrgModes && (
              <>
                <div className="rail-org-modes">
                  {modes.includes('team') &&
                    (railNames ? (
                      <CardButton className="rail-name-row" selected={mode === 'team'} aria-current={mode === 'team' ? 'page' : undefined} onClick={() => onPickMode('team')}>
                        <span className="rail-row-icon">
                          <Users size={15} aria-hidden />
                        </span>
                        <span className="rail-row-text">
                          <span className="rail-row-name">{t('sidebar.mode.team')}</span>
                        </span>
                      </CardButton>
                    ) : (
                      <CardButton className="rail-sub-tile" selected={mode === 'team'} aria-current={mode === 'team' ? 'page' : undefined} aria-label={t('sidebar.mode.team')} title={t('sidebar.mode.team')} onClick={() => onPickMode('team')}>
                        <Users size={15} aria-hidden />
                        <span className="rail-sub-label" aria-hidden>
                          {t('sidebar.mode.team')}
                        </span>
                      </CardButton>
                    ))}
                  {modes.includes('channels') &&
                    (railNames ? (
                      <CardButton
                        className="rail-name-row"
                        selected={mode === 'channels'}
                        aria-current={mode === 'channels' ? 'page' : undefined}
                        aria-label={channelWaits > 0 ? t('sidebar.rail.needYou', { label: t('sidebar.mode.channels'), count: channelWaits }) : undefined}
                        onClick={() => onPickMode('channels')}
                      >
                        <span className="rail-row-icon">
                          <Hash size={15} aria-hidden />
                        </span>
                        <span className="rail-row-text">
                          <span className="rail-row-name">{t('sidebar.mode.channels')}</span>
                          {channelWaits > 0 && <span className="rail-row-sub warn">{t('sidebar.rail.needsCount', { count: channelWaits })}</span>}
                        </span>
                      </CardButton>
                    ) : (
                      <CardButton
                        className="rail-sub-tile"
                        selected={mode === 'channels'}
                        aria-current={mode === 'channels' ? 'page' : undefined}
                        aria-label={channelWaits > 0 ? t('sidebar.rail.needYou', { label: t('sidebar.mode.channels'), count: channelWaits }) : t('sidebar.mode.channels')}
                        title={t('sidebar.mode.channels')}
                        onClick={() => onPickMode('channels')}
                      >
                        <span className="rail-mode-icon">
                          <Hash size={15} aria-hidden />
                          {channelWaits > 0 && (
                            <span className="rail-badge" aria-hidden>
                              {channelWaits > 9 ? '9+' : channelWaits}
                            </span>
                          )}
                        </span>
                        <span className="rail-sub-label" aria-hidden>
                          {t('sidebar.mode.channels')}
                        </span>
                      </CardButton>
                    ))}
                </div>
                <span className="rail-divider" aria-hidden />
              </>
            )}

            <div className="rail-repos">
              {spaceRepos.length === 0 ? (
                railNames ? (
                  <Button variant="ghost" size="sm" icon={<Plus size={14} />} className="rail-empty-add" onClick={() => openAddRepoDialog('add')}>
                    {t('sidebar.rail.addRepo')}
                  </Button>
                ) : (
                  <IconButton className="rail-empty-tile" label={t('sidebar.rail.addRepo')} onClick={() => openAddRepoDialog('add')}>
                    <Plus size={15} />
                  </IconButton>
                )
              ) : (
                <>
                  {railNames ? (
                    <CardButton
                      className="rail-name-row"
                      selected={mode === 'work' && pickedRepo === null}
                      aria-current={mode === 'work' && pickedRepo === null ? 'page' : undefined}
                      onClick={() => onPickRepo(null)}
                    >
                      <span className="rail-row-icon">
                        <Layers size={15} aria-hidden />
                      </span>
                      <span className="rail-row-text">
                        <span className="rail-row-name">{t('sidebar.rail.all')}</span>
                        {spaceNeedsCount > 0 && <span className="rail-row-sub warn">{t('sidebar.rail.needsCount', { count: spaceNeedsCount })}</span>}
                      </span>
                    </CardButton>
                  ) : (
                    <CardButton
                      className="rail-repo-tile"
                      selected={mode === 'work' && pickedRepo === null}
                      aria-current={mode === 'work' && pickedRepo === null ? 'page' : undefined}
                      aria-label={spaceNeedsCount > 0 ? t('sidebar.rail.needYou', { label: t('sidebar.rail.all'), count: spaceNeedsCount }) : t('sidebar.rail.all')}
                      title={t('sidebar.rail.all')}
                      onClick={() => onPickRepo(null)}
                    >
                      <span className="rail-repo-abbr" aria-hidden>
                        {t('sidebar.rail.all')}
                      </span>
                      {spaceNeedsCount > 0 && (
                        <span className="rail-badge" aria-hidden>
                          {spaceNeedsCount > 9 ? '9+' : spaceNeedsCount}
                        </span>
                      )}
                    </CardButton>
                  )}

                  {visibleRepos.map((repo) => {
                    const stat = repoStats.get(repo.id)
                    const needs = stat?.needs ?? 0
                    const selected = mode === 'work' && pickedRepo === repo.id
                    const repoLabel = needs > 0 ? t('sidebar.rail.needYou', { label: repo.name, count: needs }) : repo.name

                    if (railNames) {
                      return (
                        <CardButton
                          key={repo.id}
                          className="rail-name-row"
                          selected={selected}
                          aria-current={selected ? 'page' : undefined}
                          aria-label={repoLabel}
                          onClick={() => onPickRepo(repo.id)}
                        >
                          <span className="rail-row-icon">
                            {repo.icon ? <RepoIconView icon={repo.icon} name={repo.name} size={15} /> : <FolderGit2 size={15} aria-hidden />}
                          </span>
                          <span className="rail-row-text">
                            <span className="rail-row-name">{repo.name}</span>
                            <span className={`rail-row-sub ${needs > 0 ? 'warn' : ''}`}>{statusLine(stat)}</span>
                          </span>
                        </CardButton>
                      )
                    }

                    return (
                      <HoverCard
                        key={repo.id}
                        label={repo.name}
                        trigger={(props) => (
                          <CardButton
                            {...props}
                            className="rail-repo-tile"
                            selected={selected}
                            aria-current={selected ? 'page' : undefined}
                            aria-label={repoLabel}
                            onClick={() => onPickRepo(repo.id)}
                          >
                            {repo.icon ? (
                              <RepoIconView icon={repo.icon} name={repo.name} size={18} />
                            ) : (
                              <span className="rail-repo-abbr" aria-hidden>
                                {repoInitials(repo.name)}
                              </span>
                            )}
                            {needs > 0 && (
                              <span className="rail-badge" aria-hidden>
                                {needs > 9 ? '9+' : needs}
                              </span>
                            )}
                          </CardButton>
                        )}
                      >
                        <span className="ws-card-title">{repo.name}</span>
                        <span className="ws-card-line">{repo.rootPath}</span>
                        <span className="ws-card-line">{statusLine(stat)}</span>
                      </HoverCard>
                    )
                  })}

                  {!railNames && hiddenCount > 0 && (
                    <Button variant="ghost" size="sm" className="rail-more-btn" onClick={() => setMoreOpen(true)}>
                      +{hiddenCount}
                    </Button>
                  )}
                  {!railNames && moreOpen && spaceRepos.length > TILE_LIMIT && (
                    <Button variant="ghost" size="sm" className="rail-more-btn" onClick={() => setMoreOpen(false)}>
                      {t('sidebar.rail.less')}
                    </Button>
                  )}
                </>
              )}
            </div>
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
