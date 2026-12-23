// Home's header: what Home shows (Everything, a space, a repository, a channel), how much is expected of the person and how
// long the oldest has waited, Next (the oldest in scope), and Show (everything, or only what needs the person).
import { useEffect, useRef } from 'react'
import { setHomeLanesBy, setHomeOnlyMine, useStore } from '../../store'
import { announce } from '../../announce'
import { useT } from '../../i18n'
import { shortcutHint } from '../../shortcuts'
import { channelSlug } from '../../../../shared/projects'
import { orgChannelName, scopeKey, type HomeScope, type LanesBy } from '../../../../shared/homeLanes'
import type { NeedsYouItem } from '../../../../shared/needsYou'
import type { AppSnapshot } from '../../../../shared/types'
import { openTriaged } from '../Sidebar'
import { HomeLayoutControls } from '../HomeBoard'
import { isEmployeeItem, openEmployeeItem, spaceLabel } from '../needsYouWords'
import { waitedWords } from './HomeRows'
import { Button, Kbd, Segmented } from '../../ui'

/**
 * Says a change in how much needs you, once per change ("Needs you: 5, was 4"), through the window's one polite region
 * (the Announcer), keyed so a burst of changes says the last count. Nothing on the first render, on a clock tick (the
 * count doesn't move) or when the person narrows Home to another scope (`scope`): they asked for that.
 */
export function useNeedsYouAnnouncement(count: number, scope: string): void {
  const t = useT()
  const last = useRef<{ count: number; scope: string } | null>(null)
  useEffect(() => {
    const was = last.current
    last.current = { count, scope }
    if (!was || was.scope !== scope || was.count === count) return
    announce(t('home.needs.changed', { count, was: was.count }), 'home:needs-you')
  }, [count, scope, t])
}

/** What Home is showing, as the title says it. */
export function titleOf(snapshot: AppSnapshot, scope: HomeScope, t: ReturnType<typeof useT>): string {
  if (scope.kind === 'all') return t('home.space.all')
  if (scope.kind === 'space') return spaceLabel(snapshot, scope.space, t)
  if (scope.kind === 'repo') return snapshot.repos.find((r) => r.id === scope.repoId)?.name ?? ''
  if (scope.channel === 'org') return orgChannelName(snapshot.organizations?.find((o) => o.id === scope.space) ?? { name: '' })
  const project = snapshot.projects?.[scope.space]?.find((p) => p.id === scope.channel)
  return project ? `#${channelSlug(project)}` : ''
}

export function HomeHeader({
  snapshot,
  scope,
  needs,
  running,
  board,
  boardEnabled,
  layoutControls,
  by,
  showBy
}: {
  snapshot: AppSnapshot
  scope: HomeScope
  // What needs the person in this scope, oldest first.
  needs: NeedsYouItem[]
  running: number
  board: boolean
  boardEnabled: boolean
  layoutControls: boolean
  // How the lanes are grouped, and whether the person can change it (Everything or a space, while some space has channels).
  by: LanesBy
  showBy: boolean
}) {
  const t = useT()
  const platform = snapshot.platform
  const only = useStore((s) => s.homeOnlyMine ?? false)
  const key = shortcutHint('workspace.nextAttention', platform)
  const repo = scope.kind === 'repo' ? snapshot.repos.find((r) => r.id === scope.repoId) : undefined
  // A change in the count is said once; narrowing Home to another scope isn't news.
  useNeedsYouAnnouncement(needs.length, scopeKey(scope))
  const open = (item: NeedsYouItem) => (item.triage && !isEmployeeItem(item) ? openTriaged(item.triage) : openEmployeeItem(item))
  const subtitle = [needs.length ? t('home.lanes.expected', { count: needs.length }) : t('home.lanes.nothingExpected'), needs.length ? t('home.lanes.oldest', { age: waitedWords(needs[0].since, t) }) : '', t('home.lanes.running', { count: running })]
    .filter(Boolean)
    .join(' · ')
  return (
    <header className="home-head">
      <div className="home-head-text">
        <h1>{titleOf(snapshot, scope, t)}</h1>
        <div className="faint small home-head-sub">
          {subtitle}
          {board && ` · ${t('home.board.fromFacts')}`}
        </div>
        {repo && <div className="faint small home-head-sub">{repo.rootPath}</div>}
      </div>
      {/* New workspace and Import are the sidebar's New (its ▾ lists everything to make). */}
      <div className="header-actions">
        {needs.length > 0 && (
          <Button size="sm" onClick={() => open(needs[0])} title={key ? t('home.banner.nextTitle', { key }) : undefined} aria-keyshortcuts={platform === 'darwin' ? 'Meta+Alt+L' : 'Control+Alt+L'}>
            {t('home.banner.next')}
            {key && <Kbd aria-hidden>{key}</Kbd>}
          </Button>
        )}
        {!board && showBy && (
          <div className="home-head-control">
            <span className="home-head-control-label small muted" aria-hidden>
              {t('home.lanes.by')}
            </span>
            <Segmented<LanesBy>
              small
              label={t('home.lanes.by')}
              value={by}
              options={[
                { value: 'repo', label: t('home.lanes.byRepo') },
                { value: 'channel', label: t('home.lanes.byChannel') }
              ]}
              onChange={setHomeLanesBy}
            />
          </div>
        )}
        {!board && (
          <div className="home-head-control">
            <span className="home-head-control-label small muted" aria-hidden>
              {t('home.lanes.show')}
            </span>
            <Segmented<'all' | 'mine'>
              small
              label={t('home.lanes.show')}
              value={only ? 'mine' : 'all'}
              options={[
                { value: 'all', label: t('home.lanes.showAll') },
                { value: 'mine', label: t('home.lanes.showMine') }
              ]}
              onChange={(value) => setHomeOnlyMine(value === 'mine')}
            />
          </div>
        )}
        {boardEnabled && layoutControls && <HomeLayoutControls />}
      </div>
    </header>
  )
}
