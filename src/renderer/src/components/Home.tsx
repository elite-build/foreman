// Home: the work first, in lanes. The Space row and the links under it pick what Home shows (everything, a space, a
// repository); under them a lane per repository holds what waits on the person (every kind, from the shared needs-you
// list: workspaces and AI employees' questions, held actions and proposals), what runs, and what is quiet. The other
// sections the person turned on, the log, and Get started (folded to one row) follow. The rail picks the same scopes.
import { Fragment, useState } from 'react'
import { useStore } from '../store'
import { useClock } from '../clock'
import { BUCKET_LABEL, listsWorkspace, liveRepo, projectWorkspaceIds, triageAll, type Triage } from '../triage'
import { snapshotInSpace, spacesOn } from '../../../shared/organizations'
import type { NeedsYouItem } from '../../../shared/needsYou'
import type { PlainKey } from '../../../shared/i18n'
import { compareGroups } from '../../../shared/compare'
import { DEFAULT_DONE_DAYS } from '../../../shared/board'
import { matchesView, VIEW_LABEL, viewsOn, type ViewId } from '../../../shared/views'
import { putAway } from '../../../shared/later'
import { hasChannels, resolveScope, scopeItems, scopeLanes, scopeListed, spaceLanes, type HomeScope, type LanesInput } from '../../../shared/homeLanes'
import { laterWhen } from '../later'
import { IntegrationsHome } from './IntegrationsHome'
import { AddRepoCards } from './AddRepository'
import { GetStarted } from './GetStarted'
import { CompareRow } from './CompareDialogs'
import { ScheduledCard } from './ScheduleDialogs'
import { PendingHandOffs } from './HandOffDialogs'
import { StoppedLine } from './StopSafely'
import { ReconnectedLine } from './KeepRunning'
import { DockerLeftLines } from './ArchiveDialog'
import { needsYouOf, useTriageInput } from '../needsYou'
import { spaceLabel } from './needsYouWords'
import { HomeBoard, useHomeLayout } from './HomeBoard'
import { useT } from '../i18n'
import { RecentCard } from './Attention'
import { HomeCard } from './home/HomeRows'
import { HomeHeader, titleOf } from './home/HomeHeader'
import { LinksRow, SpaceRow } from './home/HomeScopeBar'
import { LaneStack, NoChannelsNote, NoReposNote } from './home/HomeLanes'
import { HomeSingle } from './home/HomeSingle'
import { Callout } from '../ui'

const ALL_CLEAR_MESSAGES: PlainKey[] = [
  'home.empty.quip1',
  'home.empty.quip2',
  'home.empty.quip3',
  'home.empty.quip4',
  'home.empty.quip5',
  'home.empty.quip6',
  'home.empty.quip7',
  'home.empty.quip8',
  'home.empty.quip9',
  'home.empty.quip10',
  'home.empty.quip11',
  'home.empty.quip12',
  'home.empty.quip13',
  'home.empty.quip14',
  'home.empty.quip15'
]

export function Home() {
  const base = useTriageInput()
  const [allClearIndex] = useState(() => Math.floor(Math.random() * ALL_CLEAR_MESSAGES.length))
  // Elapsed times on running rows move with the clock (stopped while the window is minimized or hidden).
  const now = useClock(30_000)
  const input = { ...base, now }
  const { snapshot } = input
  const organizations = snapshot.organizations ?? []
  const spaces = spacesOn(organizations)
  // What Home shows: the repository the rail picked, else a channel or the space the person narrowed to, else every space.
  const homeScope = useStore((s) => s.homeScope)
  const homeChannel = useStore((s) => s.homeChannel ?? null)
  const picked = useStore((s) => s.sidebarView.repo)
  const wanted = useStore((s) => s.space)
  const only = useStore((s) => s.homeOnlyMine ?? false)
  const wantedBy = useStore((s) => s.homeLanesBy ?? 'repo')
  // #21: the board replaces the lanes below the header when it's on and picked. It has no channels, so a channel picked earlier shows its space.
  const { enabled: boardEnabled, layout } = useHomeLayout()
  const hasRepos = snapshot.repos.length > 0
  const board = layout === 'board' && hasRepos
  const resolved = resolveScope(snapshot, { repo: liveRepo(snapshot, picked), homeChannel, homeScope, space: wanted })
  const scope: HomeScope = board && resolved.kind === 'channel' ? { kind: 'space', space: resolved.space } : resolved
  const repoId = scope.kind === 'repo' ? scope.repoId : null
  const repo = snapshot.repos.find((r) => r.id === repoId)
  const allSpaces = scope.kind === 'all'
  const space = scope.kind === 'all' ? null : scope.space
  const shown = allSpaces ? snapshot : snapshotInSpace(snapshot, space)
  const scoped = { ...input, snapshot: shown }
  const all = triageAll(scoped, repoId)
  // Put away for later: out of Home and the board until its day (a Later section can still show them). A project's
  // workspace is its channel's: only listed while it waits on an approval.
  const projectIds = projectWorkspaceIds(snapshot)
  const items = all.filter((x) => !putAway(x, now) && listsWorkspace(x, projectIds, input))
  // What needs you: the shared list over every space; the lanes and the header narrow it to the scope.
  const need = needsYouOf(input)
  // A comparison gets one row of its own; a member that needs you still shows among what needs you.
  const compares = compareGroups(shown.workspaces.filter((w) => !repoId || w.repoId === repoId), snapshot.sessions)
  const comparedAll = new Set(compareGroups(snapshot.workspaces, snapshot.sessions).flatMap((g) => g.members.map((m) => m.ws.id)))
  const listed = need.triaged.filter((x) => !putAway(x, now) && listsWorkspace(x, projectIds, input) && !comparedAll.has(x.ws.id))
  const laneInput: LanesInput = { snapshot, items: need.items, listed }
  const needs = scopeItems(laneInput, scope)
  // Lanes by channel only while some space has channels; otherwise by repository, and the control is not offered.
  const anyChannels = organizations.some((o) => hasChannels(snapshot, o.id))
  const by = anyChannels ? wantedBy : 'repo'
  const lanes = scopeLanes(laneInput, scope, by)
  const running = lanes.reduce((n, l) => n + l.running.length + l.live.length, 0)
  // Only worth saying which repo a row belongs to when showing them all, and which space when showing every space.
  const repoNames = repo ? undefined : new Map(snapshot.repos.map((r) => [r.id, r.name]))
  const t = useT()
  const tagSpaces = spaces && allSpaces && !repo
  const spaceName = tagSpaces ? (id: string | null) => spaceLabel(snapshot, id, t) : undefined
  const repoSpace = new Map(snapshot.repos.map((r) => [r.id, r.spaceId && organizations.some((o) => o.id === r.spaceId) ? r.spaceId : null]))
  const spaceOf = spaceName ? (id: string) => spaceName(repoSpace.get(id) ?? null) : undefined
  // The sections Settings → Appearance → Sidebar & Home turns on, in its order. Needs you is the lanes; Working is the running tiles in them.
  const homeViews = viewsOn(snapshot.settings.views, 'home')
  const doneDays = snapshot.settings.homeDoneDays || DEFAULT_DONE_DAYS
  const sectionTitle = (id: ViewId) => (id === 'working' ? t(BUCKET_LABEL.working) : t(VIEW_LABEL[id]))
  const sectionItems = (id: ViewId): Triage[] =>
    id === 'later'
      ? all.filter((x) => matchesView(id, x, { now, doneDays })).map((x) => (putAway(x, now) ? { ...x, label: laterWhen(x.ws, t), tone: undefined } : x))
      : items.filter((x) => matchesView(id, x, { now, doneDays })).sort((a, b) => b.since.localeCompare(a.since))
  const comparesCard = compares.length > 0 && (
    <section className="home-card">
      <header className="home-card-head">
        <span className="home-card-title">{t('home.compare.title')}</span>
        <span className="home-card-hint">{compares.length}</span>
      </header>
      {compares.map((g) => (
        <CompareRow key={g.id} group={g} />
      ))}
    </section>
  )
  const busy = running > 0 ? ` · ${t('triage.agentsWorking', { count: running })}` : ''
  // A space with no repository has no lane by repository.
  const noRepos = by === 'repo' && scope.kind === 'space' && scope.space !== null && !spaceLanes(laneInput, scope.space, 'repo').some((l) => l.kind === 'repo')
  // Lanes by channel in a space that has none (Personal, or an organization without channels): one lane, and the way back.
  const noChannels = by === 'channel' && scope.kind === 'space' && !hasChannels(snapshot, scope.space)
  const single = scope.kind === 'repo' || scope.kind === 'channel' ? scope : null

  return (
    <div className={`home ${board ? 'board-mode' : ''}`}>
      <div className="titlebar drag" />
      <div className="home-scroll">
        <div className={`home-inner${hasRepos && !board ? ' home-inner--lanes' : ''}`}>
          {/* The scope bar first: where Home is looking; then what it says about that place. */}
          {hasRepos && spaces && <SpaceRow input={laneInput} scope={scope} total={need.counts.total} bySpace={need.counts.bySpace} />}
          {hasRepos && <LinksRow input={laneInput} scope={scope} channels={!board} />}
          <HomeHeader snapshot={snapshot} scope={scope} needs={needs} running={running} board={board} boardEnabled={boardEnabled} layoutControls={hasRepos} by={by} showBy={anyChannels && (scope.kind === 'all' || scope.kind === 'space')} />

          {!hasRepos ? (
            <>
              {/* Nothing to work on yet: Get started is the first thing, open. */}
              <GetStarted expanded />
              <div className="home-empty">
                <p className="muted">{t('home.empty.intro')}</p>
                <AddRepoCards />
              </div>
            </>
          ) : board ? (
            <>
              <ReconnectedLine />
              <StoppedLine repoId={repoId} />
              <DockerLeftLines />
              <HomeBoard items={scopeListed(laneInput, scope)} needs={needs.filter((i: NeedsYouItem) => i.kind !== 'workspace')} repoNames={repoNames} spaceOf={spaceOf} spaceName={spaceName} now={now} />
              {/* Get started under the lanes, one row, so the lanes keep the height. */}
              <GetStarted />
            </>
          ) : (
            <>
              {/* #1: turns a quit or crash stopped, one line until each is retried or dismissed. */}
              <ReconnectedLine />
              <StoppedLine repoId={repoId} />
              {/* G3 · O18: Docker containers an archive couldn't remove. */}
              <DockerLeftLines />
              {single ? (
                <HomeSingle scope={single} lane={lanes[0]} listed={scopeListed(laneInput, scope)} only={only} showRunning={homeViews.includes('working')} snapshot={snapshot} name={lanes[0]?.name ?? titleOf(snapshot, scope, t)} />
              ) : (
                <>
                  {/* Not a live region: the lanes re-render as the ages tick. A change in the count is said once, by the header. */}
                  {needs.length === 0 && (
                    <Callout tone={running ? 'info' : 'neutral'} className="home-banner">
                      <strong>{t(ALL_CLEAR_MESSAGES[allClearIndex])}</strong>
                      {busy}
                    </Callout>
                  )}
                  {noRepos && scope.kind === 'space' && scope.space && <NoReposNote space={scope.space} />}
                  {noChannels && scope.kind === 'space' && <NoChannelsNote space={scope.space} />}
                  <LaneStack lanes={lanes} listed={scopeListed(laneInput, scope)} only={only} showRunning={homeViews.includes('working')} showSpace={allSpaces && spaces} />
                </>
              )}
              <PendingHandOffs repoId={repoId ?? undefined} />
              {/* Integrations: Slack messages waiting for Send or Skip, connections that need attention. */}
              <IntegrationsHome repoId={repoId ?? undefined} />
              {!only && (
                <>
                  {/* Scheduled runs follow the lanes; comparisons follow Working, wherever it is (or last without it). */}
                  <ScheduledCard repoId={repoId ?? undefined} />
                  {homeViews
                    .filter((id) => id !== 'needs-you')
                    .map((id) => (
                      <Fragment key={id}>
                        {id !== 'working' && <HomeCard title={sectionTitle(id)} items={sectionItems(id)} repoNames={repoNames} spaceOf={spaceOf} />}
                        {id === 'working' && comparesCard}
                      </Fragment>
                    ))}
                  {!homeViews.includes('working') && comparesCard}
                  {/* #3: what happened, as history; it never resolves anything above, so it comes after the work. */}
                  <RecentCard repoId={repoId} repoNames={repoNames} />
                </>
              )}
              {items.length === 0 && needs.length === 0 && <p className="faint home-hint">{t('home.empty.noWorkspaces')}</p>}
              {/* Get started, folded to one row under the work (⌘K brings it back once hidden). The shortcuts are in the menu bar. */}
              <GetStarted />
            </>
          )}
        </div>
      </div>
    </div>
  )
}
