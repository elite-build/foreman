// Home's lanes: one per repository (or channel), busiest first. A lane's name narrows Home to it; under it a row of what
// waits on the person (a tile each, oldest first), what runs there and a stub (what is quiet, and the way to start more).
// Lanes with nothing for the person are one line each under "Nothing needed here".
import { useId, type ReactNode } from 'react'
import { ArrowRight, Bot, FolderGit2, Users } from 'lucide-react'
import { getState, openAddRepoDialog, openEmployees, openNewWorkspace, setHomeLanesBy, setHomeScope, useStore } from '../../store'
import { newWorkspaceTarget } from '../../../../shared/organizations'
import { useT, type RendererT } from '../../i18n'
import { openTriaged } from '../Sidebar'
import { PrGlyphView } from '../Attention'
import { LiveLines } from '../employees/ProjectLive'
import { byNeedNamed, channelMembers, liveGroups, repoFacts, type HomeLane } from '../../../../shared/homeLanes'
import type { Triage } from '../../triage'
import type { AppSnapshot } from '../../../../shared/types'
import { spaceLabel } from '../needsYouWords'
import { HomeRow, waitedWords } from './HomeRows'
import { HomeTile } from './HomeTile'
import { projectNeeds } from '../../../../shared/needsYou'
import { projectStatus } from '../employees/projectWords'
import { ActionRow, Button, Callout, Card, HardHat, LinkButton, Status, Tag, type HardHatColour } from '../../ui'
import './homeLanes.css'

const MAX_PRS = 3
const MAX_QUIET = 3
const MAX_HATS = 5

// A channel's name already starts with #, so it has no icon.
const ICON = { repo: FolderGit2, 'no-repo': FolderGit2, channel: null, 'no-channel': Users, agents: Bot } as const

/** A lane's name in words: a repository's or channel's own, else what the kind is called. */
function laneName(lane: HomeLane, t: RendererT): string {
  if (lane.kind === 'no-repo') return t('home.lanes.noRepo')
  if (lane.kind === 'no-channel') return t('home.lanes.noChannel')
  if (lane.kind === 'agents') return t('home.lanes.agents')
  return lane.name
}

function runningText(lane: HomeLane, t: RendererT): string {
  const count = lane.running.length + lane.live.length
  return count ? t('home.lanes.running', { count }) : t('home.lanes.nothingRunning')
}

function LaneIcon({ lane }: { lane: HomeLane }) {
  const Icon = ICON[lane.kind]
  return Icon ? <Icon size={15} aria-hidden /> : null
}

/** A lane's title: its name, which narrows Home to it where it can (an icon first, the space while Home shows every space). */
function LaneName({ lane, snapshot, showSpace }: { lane: HomeLane; snapshot: AppSnapshot; showSpace: boolean }) {
  const t = useT()
  const name = laneName(lane, t)
  const space = showSpace ? (
    <>
      <span className="home-lane-space muted">{spaceLabel(snapshot, lane.space, t)} /</span>{' '}
    </>
  ) : null
  if (!lane.scope) {
    return (
      <span className="home-lane-name">
        <LaneIcon lane={lane} />
        {space}
        {name}
      </span>
    )
  }
  return (
    <LinkButton className="home-lane-name" title={t('home.lanes.showOnly', { name })} onClick={() => setHomeScope(lane.scope!)}>
      <LaneIcon lane={lane} />
      {space}
      {name}
      <ArrowRight className="home-lane-arrow" size={13} aria-hidden />
    </LinkButton>
  )
}

/** What a lane says about itself: a repository's open pull requests and workspaces; an agents lane's count. */
function LaneFacts({ lane, listed, snapshot }: { lane: HomeLane; listed: readonly Triage[]; snapshot: AppSnapshot }) {
  const t = useT()
  if (lane.kind === 'repo' && lane.repoId) {
    const facts = repoFacts(listed, lane.repoId)
    return (
      <>
        {facts.prs.length ? facts.prs.slice(0, MAX_PRS).map((ws) => <PrGlyphView key={ws.id} ws={ws} number />) : <span>{t('home.lanes.prs.none')}</span>}
        <span>{t('home.lanes.workspaces', { count: facts.total })}</span>
      </>
    )
  }
  if (lane.kind === 'channel' && lane.orgId && lane.channel) {
    const roster = snapshot.employees?.[lane.orgId]?.employees ?? []
    const members = channelMembers(snapshot, lane.orgId, lane.channel)
      .map((id) => roster.find((e) => e.id === id))
      .filter((e): e is (typeof roster)[number] => Boolean(e))
    const project = lane.project
    const pm = project ? roster.find((e) => e.id === project.pmId)?.name || t('projects.pmDefault') : ''
    const status = project ? projectStatus(project, t, pm, projectNeeds(project, snapshot.employeeWork?.[lane.orgId]).asks) : undefined
    return (
      <>
        {status && <Status tone={status.tone} label={status.label} />}
        {members.length > 0 && (
          <span className="home-lane-hats">
            {members.slice(0, MAX_HATS).map((e) => (
              <HardHat key={e.id} colour={e.colour as HardHatColour} size={14} />
            ))}
            <span className="sr-only">{members.map((e) => e.name || e.id).join(', ')}</span>
          </span>
        )}
      </>
    )
  }
  if (lane.kind === 'agents') {
    const count = lane.mine.filter((i) => i.triage).length + lane.running.length + lane.quiet.length
    return <span>{t('home.lanes.agentsFacts', { count })}</span>
  }
  return null
}

/** The lane's last cell: what is quiet in it, and the way to start more. */
/**
 * H19: a lane without a repository opens New workspace on the one the sidebar's New would (`openNewWorkspace(null)` closes the
 * dialog), and with no repository at all, Add repository.
 */
function newWorkspaceFrom(repoId: string | null | undefined): void {
  const s = getState()
  const target = repoId ?? (s.snapshot ? newWorkspaceTarget(s.snapshot, { space: s.space, picked: s.sidebarView.repo, selectedWorkspaceId: s.selectedWorkspaceId }) : undefined)
  if (target) openNewWorkspace(target)
  else openAddRepoDialog('add')
}

function LaneStub({ lane, only }: { lane: HomeLane; only: boolean }) {
  const t = useT()
  const running = lane.running.length + lane.live.length
  const head = only && running ? t('home.lanes.stub.hiddenRunning', { count: running }) : running ? t('home.lanes.stub.quiet') : t('home.lanes.stub.nothingRunning')
  let action: ReactNode
  if (lane.kind === 'channel' && lane.orgId) {
    const orgId = lane.orgId
    action = (
      <Button size="sm" onClick={() => openEmployees(lane.project ? { orgId, page: 'project', id: lane.project.id } : { orgId, page: 'channel' })}>
        {t('home.lanes.openChannel', { channel: lane.name })}
      </Button>
    )
  } else if (lane.kind === 'no-channel' && lane.orgId) {
    const orgId = lane.orgId
    action = (
      <Button size="sm" onClick={() => openEmployees({ orgId, page: 'team' })}>
        {t('sidebar.team.page')}
      </Button>
    )
  } else {
    action = (
      <Button size="sm" onClick={() => newWorkspaceFrom(lane.repoId)}>
        {t('home.lanes.newWorkspace')}
      </Button>
    )
  }
  return (
    <Card empty as="li" className="home-lane-stub">
      <strong>{head}</strong>
      {lane.quiet.length ? (
        <span className="home-lane-quiet">
          {lane.quiet.slice(0, MAX_QUIET).map((x) => (
            <LinkButton key={x.ws.id} size="sm" onClick={() => openTriaged(x)}>
              {x.ws.name}
            </LinkButton>
          ))}
        </span>
      ) : (
        <span>{t('home.lanes.stub.nothingIdle')}</span>
      )}
      {action}
    </Card>
  )
}

function BusyLane({ lane, listed, only, showRunning, showSpace, snapshot, repoNames }: { lane: HomeLane; listed: readonly Triage[]; only: boolean; showRunning: boolean; showSpace: boolean; snapshot: AppSnapshot; repoNames: Map<string, string> }) {
  const t = useT()
  const id = useId()
  const name = laneName(lane, t)
  const who = (orgId: string) => (employeeId: string) => snapshot.employees?.[orgId]?.employees.find((e) => e.id === employeeId)?.name ?? employeeId
  return (
    <section className="home-lane" aria-labelledby={id}>
      <div className="home-lane-head">
        <h2 id={id} className="home-lane-title">
          <LaneName lane={lane} snapshot={snapshot} showSpace={showSpace} />
        </h2>
        <span className="home-lane-facts small muted">
          <LaneFacts lane={lane} listed={listed} snapshot={snapshot} />
        </span>
        <span className="home-lane-count small muted">
          {lane.mine.length ? (
            <>
              <Tag tone="warn">{t('home.lanes.forYou', { count: lane.mine.length })}</Tag> · {runningText(lane, t)} · {t('home.lanes.oldestShort', { age: waitedWords(lane.mine[0].since, t) })}
            </>
          ) : (
            <>
              {t('home.lanes.nothingForYou')} · {runningText(lane, t)}
            </>
          )}
        </span>
      </div>
      <ul className="home-lane-row" aria-label={t('home.lanes.rowLabel', { name })}>
        {lane.mine.map((item) => (
          <li key={item.id} className="home-lane-cell">
            <HomeTile item={item} repoName={lane.kind === 'repo' ? undefined : item.repoId ? repoNames.get(item.repoId) : undefined} />
          </li>
        ))}
        {showRunning &&
          !only &&
          lane.running.map((x) => (
            <li key={x.ws.id} className="home-lane-cell">
              <HomeRow tile t={x} repoName={lane.kind === 'repo' ? undefined : repoNames.get(x.ws.repoId)} />
            </li>
          ))}
        {showRunning && !only && liveGroups(lane).map((g) => <LiveLines key={g.project.id} project={g.project} live={g.live} who={who(g.project.orgId)} />)}
        <LaneStub lane={lane} only={only} />
      </ul>
    </section>
  )
}

/** A lane with nothing for the person: one line, that narrows Home to it. */
function CalmLane({ lane, snapshot, showSpace }: { lane: HomeLane; snapshot: AppSnapshot; showSpace: boolean }) {
  const t = useT()
  const name = laneName(lane, t)
  return (
    <ActionRow role="listitem" divided onPress={lane.scope ? () => setHomeScope(lane.scope!) : undefined} primaryProps={{ className: 'home-calm-flow', title: lane.scope ? t('home.lanes.showOnly', { name }) : undefined }}>
        <span className="home-lane-name">
          <LaneIcon lane={lane} />
          {showSpace && (
            <>
              <span className="home-lane-space muted">{spaceLabel(snapshot, lane.space, t)} /</span>{' '}
            </>
          )}
          {name}
        </span>
        <span className="home-calm-text small muted">
          {t('home.lanes.nothingForYou')} · {runningText(lane, t)}
        </span>
    </ActionRow>
  )
}

/** Busy lanes (something waits on the person) in the order given, then the calm ones under "Nothing needed here" (not under Only what needs me). */
export function LaneStack({ lanes, listed, only, showRunning, showSpace }: { lanes: HomeLane[]; listed: readonly Triage[]; only: boolean; showRunning: boolean; showSpace: boolean }) {
  const t = useT()
  const snapshot = useStore((s) => s.snapshot!)
  const calmId = useId()
  const repoNames = new Map(snapshot.repos.map((r) => [r.id, r.name]))
  // Ties between lanes the view names (No repository, Agents...) go by the name it shows.
  const ordered = [...lanes].sort(byNeedNamed((l) => laneName(l, t)))
  const busy = ordered.filter((l) => l.mine.length)
  const calm = ordered.filter((l) => !l.mine.length)
  return (
    <div className="home-lanes">
      {busy.map((lane) => (
        <BusyLane key={lane.key} lane={lane} listed={listed} only={only} showRunning={showRunning} showSpace={showSpace} snapshot={snapshot} repoNames={repoNames} />
      ))}
      {!only && calm.length > 0 && (
        <section className="home-lane-calm" aria-labelledby={calmId}>
          <h2 id={calmId} className="home-lane-quiet-title muted">
            {t('home.lanes.quietTitle')}
          </h2>
          <div role="list" className="home-calm-list" aria-labelledby={calmId}>
            {calm.map((lane) => (
              <CalmLane key={lane.key} lane={lane} snapshot={snapshot} showSpace={showSpace} />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

/** A space with no repository: lanes by repository have nothing to show; say so, with the way to add one. */
export function NoReposNote({ space }: { space: string }) {
  const t = useT()
  const snapshot = useStore((s) => s.snapshot!)
  return (
    <Callout tone="neutral" actions={<Button size="sm" onClick={() => openAddRepoDialog('add')}>{t('sidebar.rail.addRepo')}</Button>}>
      {t('home.lanes.noRepos.space', { space: spaceLabel(snapshot, space, t) })}
    </Callout>
  )
}

/** Lanes by channel where a space has none: its work is in one lane; say so, with the way back to lanes by repository. */
export function NoChannelsNote({ space }: { space: string | null }) {
  const t = useT()
  const snapshot = useStore((s) => s.snapshot!)
  return (
    <Callout tone="neutral" actions={<LinkButton onClick={() => setHomeLanesBy('repo')}>{t('home.lanes.toRepo')}</LinkButton>}>
      {space ? t('home.lanes.noChannels.space', { space: spaceLabel(snapshot, space, t) }) : t('home.lanes.noChannels.personal')}
    </Callout>
  )
}
