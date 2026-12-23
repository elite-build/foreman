// Home's scope bar: the Space row (Everything, Personal, each organization, with how much waits in each), and under it the
// links to every repository in the scope with how much waits in each. The rail picks the same scopes (store: setHomeScope).
import { type ReactNode } from 'react'
import { setHomeScope } from '../../store'
import { useT } from '../../i18n'
import { spacesOn } from '../../../../shared/organizations'
import { hasChannels, spaceLanes, type HomeScope, type LanesInput } from '../../../../shared/homeLanes'
import { spaceLabel } from '../needsYouWords'
import { Glyph, LinkButton, Segmented } from '../../ui'

/** "site ▲2": a name with how much waits in it, in shape and number, and in words for a screen reader. */
export function CountLabel({ name, count }: { name: string; count: number }): ReactNode {
  const t = useT()
  if (!count) return name
  return (
    <>
      <span aria-hidden>
        {name}
        <span className="home-space-count">
          <Glyph name="warn" />
          {count}
        </span>
      </span>
      <span className="sr-only">{t('home.space.option', { space: name, count })}</span>
    </>
  )
}

/** The space a scope is in (a repository or a channel lights its space). */
const spaceOfScope = (scope: HomeScope): string | null | undefined => (scope.kind === 'all' ? undefined : scope.space)

/** "Space: Everything · Personal · Acme", each with its count. */
export function SpaceRow({ input, scope, total, bySpace }: { input: LanesInput; scope: HomeScope; total: number; bySpace: Map<string | null, number> }) {
  const t = useT()
  const organizations = input.snapshot.organizations ?? []
  const at = spaceOfScope(scope)
  return (
    <div className="home-space">
      <span className="home-space-label" aria-hidden>
        {t('home.space.label')}
      </span>
      <Segmented<string>
        small
        label={t('home.space.label')}
        value={at === undefined ? 'all' : (at ?? 'personal')}
        options={[
          { value: 'all', label: <CountLabel name={t('home.space.all')} count={total} /> },
          { value: 'personal', label: <CountLabel name={t('spaces.personal')} count={bySpace.get(null) ?? 0} /> },
          ...organizations.map((o) => ({ value: o.id, label: <CountLabel name={o.name} count={bySpace.get(o.id) ?? 0} /> }))
        ]}
        onChange={(value) => setHomeScope(value === 'all' ? { kind: 'all' } : { kind: 'space', space: value === 'personal' ? null : value })}
      />
    </div>
  )
}

/**
 * The links under the Space row: on Everything one row per space (its name narrows to it, then its repositories), on a
 * space that one row. Each organization's row also lists its channels (the organization's own and each project's); Personal
 * has none, and an organization without channels says so. The link for what Home shows carries `aria-current`.
 */
export function LinksRow({ input, scope, channels = true }: { input: LanesInput; scope: HomeScope; channels?: boolean }) {
  const t = useT()
  const { snapshot } = input
  const organizations = snapshot.organizations ?? []
  const spaces = spacesOn(organizations)
  const at = spaceOfScope(scope)
  const shown: (string | null)[] = at !== undefined ? [at] : spaces ? [null, ...organizations.map((o) => o.id)] : [null]
  const named = spaces && at === undefined
  return (
    <nav className="home-links" aria-label={t('home.links.label')}>
      {shown.map((space) => {
        const repos = spaceLanes(input, space, 'repo').filter((l) => l.kind === 'repo')
        const channelLanes = channels && space && hasChannels(snapshot, space) ? spaceLanes(input, space, 'channel').filter((l) => l.kind === 'channel') : []
        return (
          <div className="home-links-row" key={space ?? 'personal'}>
            {named && (
              <LinkButton underline className="home-links-space" onClick={() => setHomeScope({ kind: 'space', space })}>
                <strong>{spaceLabel(snapshot, space, t)}</strong>
              </LinkButton>
            )}
            <span className="home-links-group">
              <span className="home-links-label small muted">{t('home.links.repos')}</span>
              {repos.length === 0 && <span className="home-links-none small muted">{t('home.links.noRepos')}</span>}
              {repos.map((lane) => (
                <LinkButton key={lane.key} underline aria-current={scope.kind === 'repo' && scope.repoId === lane.repoId ? 'page' : undefined} onClick={() => setHomeScope(lane.scope!)}>
                  <CountLabel name={lane.name} count={lane.mine.length} />
                </LinkButton>
              ))}
            </span>
            {channels && space && (
              <span className="home-links-group">
                <span className="home-links-label small muted">{t('home.links.channels')}</span>
                {channelLanes.length === 0 && <span className="home-links-none small muted">{t('home.links.noChannels')}</span>}
                {channelLanes.map((lane) => (
                  <LinkButton key={lane.key} underline aria-current={scope.kind === 'channel' && scope.space === lane.orgId && scope.channel === lane.channel ? 'page' : undefined} onClick={() => setHomeScope(lane.scope!)}>
                    <CountLabel name={lane.name} count={lane.mine.length} />
                  </LinkButton>
                ))}
              </span>
            )}
          </div>
        )
      })}
    </nav>
  )
}
