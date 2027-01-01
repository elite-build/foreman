// The space shown on the sidebar's rail, its switcher and its repositories (docs/ai-employees.md §3, §10;
// docs/decisions.md, 2026-12-21).
import { ChevronsUpDown, Factory, FolderGit2, Hash, House, Layers, Plus, Settings2, User, Users } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { currentSpace, type Organization } from '../../../../shared/organizations'
import { formatDate } from '../../../../shared/i18n/time'
import type { Repo } from '../../../../shared/types'
import { useT } from '../../i18n'
import { useNeedsYou } from '../../needsYou'
import { applyLinkRoute, openAddRepoDialog, openSettingsPage, setSpace, useStore, type SidebarMode } from '../../store'
import { Button, Card, CardButton, ContextMenu, type CardButtonProps, Glyph, HoverCard, IconButton, MenuButton, MenuGroup, MenuItem, MenuRadioItem, MenuSeparator } from '../../ui'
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
  const wanted = useStore((s) => s.space)
  const { counts } = useNeedsYou()
  const shown = currentSpace(organizations, wanted)
  const spaces: SpaceEntry[] = [{ id: null, name: t('spaces.personal') }, ...organizations.map((org) => ({ id: org.id, name: org.name, org }))]
  return { spaces, shown, waiting: (id: string | null) => counts.bySpace.get(id) ?? 0 }
}

/** A space's face: Personal is you; an organization is its own icon, else its initial (never a repository's). */
function SpaceFace({ space, size }: { space: SpaceEntry; size: number }) {
  if (space.id === null) return <User size={size} aria-hidden />
  const icon = space.org?.icon
  if (icon) return <RepoIconView icon={icon} name={space.name} size={size + 2} />
  return (
    <span className="rail-initial" aria-hidden>
      {Array.from(space.name)[0]?.toUpperCase() ?? '?'}
    </span>
  )
}

/**
 * A square tile on the rail with its name under it: a space, Team, Channels, All or a repository, so the column is one
 * shape. There is no system tooltip (it opened under the pointer, over the next tile, and at once on every tile after
 * the first): the full name shows beside the tile, after a pause, and only when the name under it is cut short.
 */
function RailTile({ name, on = false, small = false, children, ...button }: { name: string; on?: boolean; small?: boolean; children: ReactNode } & CardButtonProps) {
  const nameRef = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  const cut = () => {
    const el = nameRef.current
    return !!el && el.scrollWidth > el.clientWidth + 1
  }
  return (
    <span className={`rail-space ${on ? 'on' : ''}`}>
      <HoverCard
        label={name}
        side="right"
        openDelay={600}
        closeDelay={0}
        openOnFocus="keyboard"
        open={open}
        onOpenChange={(next) => setOpen(next && cut())}
        className="rail-tile-card"
        trigger={(props) => (
          <CardButton {...button} {...props} className="rail-tile">
            {children}
          </CardButton>
        )}
      >
        <span className="ws-card-title">{name}</span>
      </HoverCard>
      <span ref={nameRef} className={`rail-space-name ${small ? 'small' : ''}`} aria-hidden>
        {name}
      </span>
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
 * The space shown on the rail (docs/decisions.md, 2026-12-21): a card (ui/Card) headed by a switcher that opens every
 * space, with what waits in the others, Add to Foreman and Manage spaces. The card holds its navigation: in an
 * organization, Team and Channels first, then All and its repositories; in Personal, All and its repositories straight
 * away. In tiles mode (70px), every entry is a square tile with its name under it (repositories up to 5, then +N / Less);
 * in names mode (212px), all repositories show by name with their status line.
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
  const { spaces, shown, waiting } = useSpaces()
  const [menu, setMenu] = useState<{ org: Organization; x: number; y: number } | null>(null)
  const [moreOpen, setMoreOpen] = useState(false)

  // Home is one click from anywhere, as Go → Home is in the menu bar.
  const atHome = useStore((s) => s.selectedWorkspaceId === null && !s.settingsPage && !s.automations && !s.memoryView && !s.employeesView && !s.factoryView)
  const goHome = () => applyLinkRoute({ kind: 'home' })
  // What waits on the person in the software factory (null while Flows is off).
  const factoryWaits = useStore((s) => s.factory?.needsYou ?? 0)
  const hasOrgModes = modes.some((m) => m !== 'work')
  const visibleRepos = railNames || moreOpen || spaceRepos.length <= TILE_LIMIT ? spaceRepos : spaceRepos.slice(0, TILE_LIMIT)
  const hiddenCount = spaceRepos.length - visibleRepos.length

  const statusLine = (stat: RepoRailStat | undefined) => {
    if (!stat || (stat.open === 0 && stat.needs === 0)) return t('sidebar.rail.nothingOpen')
    if (stat.needs > 0) return t('sidebar.rail.needsCount', { count: stat.needs })
    return t('sidebar.rail.openCount', { count: stat.open })
  }

  const space = spaces.find((s) => s.id === shown) ?? spaces[0]
  const elsewhere = spaces.reduce((sum, s) => (s.id === space.id ? sum : sum + waiting(s.id)), 0)
  const switchLabel =
    elsewhere > 0
      ? t('spaces.switcher.triggerWaiting', { space: space.name, waiting: t('sidebar.rail.needsCount', { count: elsewhere }) })
      : t('spaces.switcher.trigger', { space: space.name })

  return (
    <nav className={`rail-spaces ${railNames ? 'names' : ''}`} aria-label={t('sidebar.spaces.label')}>
      <Card className={`rail-space-card ${railNames ? 'names' : ''}`}>
        <MenuButton
          look="button"
          portal
          placement="right-start"
          label={t('spaces.switcher.label')}
          aria-label={switchLabel}
          className="rail-switch-wrap"
          triggerClassName={`rail-switch ${railNames ? 'names' : ''}`}
          onContextMenu={(e) => {
            if (!space.org) return
            e.preventDefault()
            setMenu({ org: space.org, x: e.clientX, y: e.clientY })
          }}
          trigger={
            <>
              <span className="rail-switch-face">
                <SpaceFace space={space} size={railNames ? 15 : 16} />
              </span>
              <span className={`rail-switch-name ${railNames ? 'names' : ''}`}>{space.name}</span>
              <ChevronsUpDown size={12} aria-hidden className="rail-switch-chevron" />
              {elsewhere > 0 && (
                <span className="rail-badge" aria-hidden>
                  {elsewhere > 9 ? '9+' : elsewhere}
                </span>
              )}
            </>
          }
        >
          <MenuGroup label={t('spaces.switcher.heading')}>
            {spaces.map((entry) => {
              const on = entry.id === space.id
              const count = on ? 0 : waiting(entry.id)
              return (
                <MenuRadioItem
                  key={entry.id ?? 'personal'}
                  checked={on}
                  icon={<SpaceFace space={entry} size={14} />}
                  description={
                    entry.org
                      ? t('spaces.org.since', { date: formatDate(entry.org.createdAt, t.locale, { day: 'numeric', month: 'short', year: 'numeric' }) })
                      : t('spaces.personal.detail')
                  }
                  hint={
                    count > 0 ? (
                      <span className="space-menu-waits">
                        <Glyph name="warn" />
                        {count}
                      </span>
                    ) : undefined
                  }
                  aria-label={count ? t('sidebar.rail.needYou', { label: entry.name, count }) : undefined}
                  onSelect={() => setSpace(entry.id)}
                >
                  {entry.name}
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
        {railNames ? (
          <CardButton className="rail-name-row" selected={atHome} aria-current={atHome ? 'page' : undefined} onClick={goHome}>
            <span className="rail-row-icon">
              <House size={15} aria-hidden />
            </span>
            <span className="rail-row-text">
              <span className="rail-row-name">{t('menu.go.home')}</span>
            </span>
          </CardButton>
        ) : (
          <RailTile name={t('menu.go.home')} small on={atHome} selected={atHome} aria-current={atHome ? 'page' : undefined} aria-label={t('menu.go.home')} onClick={goHome}>
            <House size={16} aria-hidden />
          </RailTile>
        )}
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
                  <RailTile
                    name={t('sidebar.mode.team')}
                    small
                    on={mode === 'team'}
                    selected={mode === 'team'}
                    aria-current={mode === 'team' ? 'page' : undefined}
                    aria-label={t('sidebar.mode.team')}
                    onClick={() => onPickMode('team')}
                  >
                    <Users size={16} aria-hidden />
                  </RailTile>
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
                  <RailTile
                    name={t('sidebar.mode.channels')}
                    small
                    on={mode === 'channels'}
                    selected={mode === 'channels'}
                    aria-current={mode === 'channels' ? 'page' : undefined}
                    aria-label={channelWaits > 0 ? t('sidebar.rail.needYou', { label: t('sidebar.mode.channels'), count: channelWaits }) : t('sidebar.mode.channels')}
                    onClick={() => onPickMode('channels')}
                  >
                    <Hash size={16} aria-hidden />
                    {channelWaits > 0 && (
                      <span className="rail-badge" aria-hidden>
                        {channelWaits > 9 ? '9+' : channelWaits}
                      </span>
                    )}
                  </RailTile>
                ))}
              {modes.includes('factory') &&
                (railNames ? (
                  <CardButton
                    className="rail-name-row"
                    selected={mode === 'factory'}
                    aria-current={mode === 'factory' ? 'page' : undefined}
                    aria-label={factoryWaits > 0 ? t('sidebar.rail.needYou', { label: t('sidebar.mode.factory'), count: factoryWaits }) : undefined}
                    onClick={() => onPickMode('factory')}
                  >
                    <span className="rail-row-icon">
                      <Factory size={15} aria-hidden />
                    </span>
                    <span className="rail-row-text">
                      <span className="rail-row-name">{t('sidebar.mode.factory')}</span>
                      {factoryWaits > 0 && <span className="rail-row-sub warn">{t('sidebar.rail.needsCount', { count: factoryWaits })}</span>}
                    </span>
                  </CardButton>
                ) : (
                  <RailTile
                    name={t('sidebar.mode.factory')}
                    small
                    on={mode === 'factory'}
                    selected={mode === 'factory'}
                    aria-current={mode === 'factory' ? 'page' : undefined}
                    aria-label={factoryWaits > 0 ? t('sidebar.rail.needYou', { label: t('sidebar.mode.factory'), count: factoryWaits }) : t('sidebar.mode.factory')}
                    onClick={() => onPickMode('factory')}
                  >
                    <Factory size={16} aria-hidden />
                    {factoryWaits > 0 && (
                      <span className="rail-badge" aria-hidden>
                        {factoryWaits > 9 ? '9+' : factoryWaits}
                      </span>
                    )}
                  </RailTile>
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
                <RailTile
                  name={t('sidebar.rail.all')}
                  small
                  on={mode === 'work' && pickedRepo === null}
                  selected={mode === 'work' && pickedRepo === null}
                  aria-current={mode === 'work' && pickedRepo === null ? 'page' : undefined}
                  aria-label={spaceNeedsCount > 0 ? t('sidebar.rail.needYou', { label: t('sidebar.rail.all'), count: spaceNeedsCount }) : t('sidebar.rail.all')}
                  onClick={() => onPickRepo(null)}
                >
                  <Layers size={16} aria-hidden />
                  {spaceNeedsCount > 0 && (
                    <span className="rail-badge" aria-hidden>
                      {spaceNeedsCount > 9 ? '9+' : spaceNeedsCount}
                    </span>
                  )}
                </RailTile>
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
                  <RailTile
                    key={repo.id}
                    name={repo.name}
                    small
                    on={selected}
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
                  </RailTile>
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
