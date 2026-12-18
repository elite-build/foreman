// Home narrowed to one repository or one channel: what the place says about itself (a repository's pull requests and
// workspaces; a channel's people), then what is expected of the person there as a grid of tiles, what runs, and what is
// quiet. The same tiles as the lanes, with room to read them.
import { useId } from 'react'
import { openEmployees, openNewWorkspace, useStore } from '../../store'
import { useT } from '../../i18n'
import { employeeActivity } from '../../../../shared/employeeWork'
import { channelMembers, liveGroups, repoFacts, type HomeLane, type HomeScope } from '../../../../shared/homeLanes'
import type { Triage } from '../../triage'
import type { AppSnapshot } from '../../../../shared/types'
import { openTriaged } from '../Sidebar'
import { PrGlyphView } from '../Attention'
import { LiveLines } from '../employees/ProjectLive'
import { activityText, needsYouText, rowStatus } from '../employees/words'
import { Button, Callout, Card, HardHat, LinkButton, Status, Tag, type HardHatColour } from '../../ui'
import { HomeRow, waitedWords } from './HomeRows'
import { HomeTile } from './HomeTile'

/** A repository's facts: its open pull requests and workspaces, and the way to start another. */
function RepoFacts({ repoId, listed }: { repoId: string; listed: readonly Triage[] }) {
  const t = useT()
  const facts = repoFacts(listed, repoId)
  return (
    <ul className="home-facts">
      <Card as="li" className="home-fact">
        <strong>{t('home.repo.prs')}</strong>
        <span className="home-fact-list">{facts.prs.length ? facts.prs.map((ws) => <PrGlyphView key={ws.id} ws={ws} number />) : t('home.repo.prsNone')}</span>
      </Card>
      <Card as="li" className="home-fact">
        <strong>{t('home.repo.workspaces')}</strong>
        <span>{facts.total}</span>
        <span className="home-fact-sub small muted">{t('home.repo.workspacesLine', { working: facts.working, idle: facts.idle })}</span>
        <Button size="sm" onClick={() => openNewWorkspace(repoId)}>
          {t('home.single.newHere')}
        </Button>
      </Card>
    </ul>
  )
}

/** The people of a channel: each with their state and what they are on or wait on the person for; the last card opens the channel. */
function ChannelPeople({ scope, lane, snapshot }: { scope: Extract<HomeScope, { kind: 'channel' }>; lane: HomeLane; snapshot: AppSnapshot }) {
  const t = useT()
  const roster = snapshot.employees?.[scope.space]?.employees ?? []
  const work = snapshot.employeeWork?.[scope.space]
  const people = channelMembers(snapshot, scope.space, scope.channel)
    .map((id) => roster.find((e) => e.id === id))
    .filter((e): e is (typeof roster)[number] => Boolean(e))
  const open = () => openEmployees(lane.project ? { orgId: scope.space, page: 'project', id: lane.project.id } : { orgId: scope.space, page: 'channel' })
  return (
    <ul className="home-people" aria-label={t('home.channel.people', { channel: lane.name })}>
      {people.map((e) => {
        const activity = employeeActivity(work, e.id)
        const state = rowStatus(e, activity, t)
        const line = (activity.needsYou > 0 ? needsYouText(work, e.id, t) : undefined) ?? activityText(activity, t)
        return (
          <Card as="li" key={e.id} className="home-person">
            <span className="home-person-name">
              <HardHat colour={e.colour as HardHatColour} size={18} />
              <strong>{e.name || e.id}</strong>
              {e.role && <span className="home-person-role small muted">{e.role}</span>}
            </span>
            <Status tone={state.tone} label={state.label} />
            {line && <span className="home-person-line small muted">{line}</span>}
            <LinkButton size="sm" underline onClick={() => openEmployees({ orgId: scope.space, page: 'employee', id: e.id })}>
              {t('home.channel.openEmployee', { name: e.name || e.id })}
            </LinkButton>
          </Card>
        )
      })}
      <Card as="li" className="home-person">
        <Button size="sm" onClick={open}>
          {t('home.lanes.openChannel', { channel: lane.name })}
        </Button>
      </Card>
    </ul>
  )
}

export function HomeSingle({ scope, lane, listed, only, showRunning, snapshot, name }: { scope: Extract<HomeScope, { kind: 'repo' | 'channel' }>; lane: HomeLane | undefined; listed: readonly Triage[]; only: boolean; showRunning: boolean; snapshot: AppSnapshot; name: string }) {
  const t = useT()
  const expectedId = useId()
  const runningId = useId()
  const repoNames = new Map(snapshot.repos.map((r) => [r.id, r.name]))
  const mine = lane?.mine ?? []
  const running = lane?.running ?? []
  const quiet = lane?.quiet ?? []
  const groups = lane ? liveGroups(lane) : []
  const who = (orgId: string) => (employeeId: string) => snapshot.employees?.[orgId]?.employees.find((e) => e.id === employeeId)?.name ?? employeeId
  const nothingRunning = running.length === 0 && groups.length === 0
  const startHere =
    scope.kind === 'repo' ? (
      <Button size="sm" onClick={() => openNewWorkspace(scope.repoId)}>
        {t('home.single.newHere')}
      </Button>
    ) : (
      <Button size="sm" onClick={() => openEmployees(lane?.project ? { orgId: scope.space, page: 'project', id: lane.project.id } : { orgId: scope.space, page: 'channel' })}>
        {t('home.lanes.openChannel', { channel: name })}
      </Button>
    )
  return (
    <div className="home-single">
      {scope.kind === 'repo' ? <RepoFacts repoId={scope.repoId} listed={listed} /> : lane && <ChannelPeople scope={scope} lane={lane} snapshot={snapshot} />}
      <section className="home-single-section" aria-labelledby={expectedId}>
        <div className="home-single-head">
          <h2 id={expectedId} className="home-single-title">
            {t('home.single.expected')}
          </h2>
          <Tag tone={mine.length ? 'warn' : 'neutral'}>{mine.length}</Tag>
          {mine.length > 0 && <span className="home-single-sub small muted">{t('home.single.oldestFirst', { age: waitedWords(mine[0].since, t) })}</span>}
        </div>
        {mine.length ? (
          <ul className="home-grid" aria-labelledby={expectedId}>
            {mine.map((item) => (
              <li key={item.id} className="home-lane-cell">
                <HomeTile item={item} repoName={scope.kind === 'repo' || !item.repoId ? undefined : repoNames.get(item.repoId)} />
              </li>
            ))}
          </ul>
        ) : (
          <Callout tone="neutral">{t('home.single.nothingFor', { name })}</Callout>
        )}
      </section>
      {!only && (
        <section className="home-single-section" aria-labelledby={runningId}>
          <div className="home-single-head">
            <h2 id={runningId} className="home-single-title">
              {t('home.single.running')}
            </h2>
            <span className="home-single-sub small muted">{t('home.single.runningSub')}</span>
          </div>
          {showRunning && !nothingRunning ? (
            <ul className="home-grid" aria-labelledby={runningId}>
              {running.map((x) => (
                <li key={x.ws.id} className="home-lane-cell">
                  <HomeRow tile t={x} repoName={scope.kind === 'repo' || !x.ws.repoId ? undefined : repoNames.get(x.ws.repoId)} />
                </li>
              ))}
              {groups.map((g) => (
                <LiveLines key={g.project.id} project={g.project} live={g.live} who={who(g.project.orgId)} />
              ))}
            </ul>
          ) : (
            <Callout tone="neutral" actions={startHere}>
              {t('home.single.nothingRunning', { name })}
            </Callout>
          )}
        </section>
      )}
      {!only && quiet.length > 0 && (
        <p className="home-single-quiet">
          <strong>{t('home.single.quiet')}</strong>{' '}
          {quiet.map((x) => (
            <LinkButton key={x.ws.id} size="sm" onClick={() => openTriaged(x)}>
              {x.ws.name}
            </LinkButton>
          ))}
        </p>
      )}
    </div>
  )
}
