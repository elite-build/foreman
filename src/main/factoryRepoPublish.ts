// What publishing an adopted repository's work order needs beyond the records (docs/research/software-factory-adopt.md §4.1
// and §4.7): a fresh look at the base branch, whether it conflicts with or overlaps the change, and the facts the repository's
// pull request template is filled from. It fetches and reads; it writes nothing outside Foreman's git directory and pushes nothing.
import path from 'node:path'
import type { FactoryApp, FactoryEvent, FactoryOrder } from '../shared/factory'
import type { Quarantined } from '../shared/factoryBaseline'
import { matchGlob } from '../shared/factoryPaths'
import { REPO_PROFILE_PATH, type RepoProfile } from '../shared/factoryRepoProfile'
import type { AdoptedPublish } from '../shared/factoryRepoPr'
import type { AppGit } from './factoryStations/appGit'

const SOURCE = /\.[cm]?[jt]sx?$/
const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.mjs', '/index.ts', '/index.tsx']
const IMPORT = /(?:\bfrom\s+|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g
const MAX_VISITED = 1500

/** Every file the roots import, at a commit, directly or through others. Relative imports only. */
async function imported(git: Pick<AppGit, 'readAt'>, commit: string, files: ReadonlySet<string>, roots: readonly string[], cache: Map<string, string[]>): Promise<Set<string>> {
  const seen = new Set<string>()
  const queue = [...roots]
  while (queue.length && seen.size < MAX_VISITED) {
    const file = queue.pop()!
    if (!SOURCE.test(file) || !files.has(file)) continue
    let direct = cache.get(file)
    if (!direct) {
      const text = (await git.readAt(commit, file)) ?? ''
      direct = [...text.matchAll(IMPORT)].flatMap((m) => {
        const target = path.posix.join(path.posix.dirname(file), m[1])
        return EXTENSIONS.map((e) => `${target}${e}`).filter((c) => files.has(c)).slice(0, 1)
      })
      cache.set(file, direct)
    }
    for (const next of direct) {
      if (seen.has(next)) continue
      seen.add(next)
      queue.push(next)
    }
  }
  return seen
}

export interface MainState {
  mainAt: string
  ahead: number
  conflicts: string[]
  // Files main changed that the change touches, imports, or is imported by.
  overlap: string[]
}

/** How main has moved since P, as far as it matters to the change P..C. */
export async function mainSince(git: AppGit, profile: RepoProfile, p: string, c: string, m: string): Promise<MainState> {
  if (m === p) return { mainAt: m, ahead: 0, conflicts: [], overlap: [] }
  const ahead = (await git.commitsBetween(p, m)).length
  const conflicts = await git.mergeConflicts(m, c)
  const theirs = await git.diffNames(p, m)
  const ours = await git.diffNames(p, c)
  const mine = new Set(ours)
  const overlap = new Set(theirs.filter((f) => mine.has(f) || f === REPO_PROFILE_PATH || profile.install.cache.includes(f)))
  // Catalogues and the like are imported by everything, so they count only when both sides change them.
  const wide = (f: string): boolean => (profile.tests.affected_ignore ?? []).some((g) => matchGlob(g, f))
  const atC = new Set((await git.lsTree(c)).map((e) => e.path))
  const used = await imported(git, c, atC, ours.filter((f) => !wide(f)), new Map())
  for (const f of theirs) if (used.has(f) && !wide(f)) overlap.add(f)
  const atM = new Set((await git.lsTree(m)).map((e) => e.path))
  const cache = new Map<string, string[]>()
  for (const f of theirs) {
    if (overlap.has(f) || wide(f) || !atM.has(f)) continue
    const uses = await imported(git, m, atM, [f], cache)
    if (ours.some((o) => !wide(o) && uses.has(o))) overlap.add(f)
  }
  return { mainAt: m, ahead, conflicts, overlap: [...overlap].sort() }
}

/** Why main as it is now stops a publish. */
export function mainBlockers(state: MainState, base: string, ref: string): string[] {
  const named = (files: string[]): string => `${files.slice(0, 8).join(', ')}${files.length > 8 ? ` and ${files.length - 8} more` : ''}`
  if (state.conflicts.length) return [`${base} moved and conflicts with the change in ${named(state.conflicts)}. Run \`foreman factory refresh ${ref}\`.`]
  if (state.overlap.length) return [`${base} moved where the change is (${named(state.overlap)}), so what was verified isn’t what a merge would give. Run \`foreman factory refresh ${ref}\`.`]
  return []
}

export interface RepoPublishDeps {
  git: AppGit
  profile: RepoProfile
  fingerprint: string
  quarantine: readonly Quarantined[]
  events: readonly FactoryEvent[]
  env?: Record<string, string>
}

export async function adoptedPublishInputs(deps: RepoPublishDeps, app: FactoryApp, order: FactoryOrder): Promise<AdoptedPublish> {
  const { git, profile } = deps
  const source = app.source!
  const p = order.packetCommit
  const c = order.verifiedCommit
  const verify = deps.events.filter((e) => e.orderId === order.id && e.kind === 'pass' && e.data.station === 'verify').pop()?.data
  const base: AdoptedPublish = {
    verifiedBase: p ?? '',
    mainAt: p ?? '',
    ahead: 0,
    profile: deps.fingerprint,
    ...(order.spec.summary ? { summary: order.spec.summary } : {}),
    ...(order.spec.why ? { why: order.spec.why } : {}),
    releaseNote: order.spec.releaseNote ?? [],
    changed: [],
    checks: (verify?.checks as AdoptedPublish['checks'] | undefined) ?? [],
    hidden: { visible: order.baseline?.frozen.length ?? 0, variations: order.baseline?.withheld.length ?? 0 },
    ...(verify?.affected ? { affected: verify.affected as AdoptedPublish['affected'] } : {}),
    quarantined: deps.quarantine.map((q) => q.test),
    ...(verify?.scope ? { scope: verify.scope as AdoptedPublish['scope'] } : {}),
    blockers: []
  }
  if (order.discarded) base.blockers.push(`Work order ${order.seq} was taken over or discarded, so the factory doesn’t push its branch.`)
  // Without a verified commit the usual blockers already say why nothing can be published.
  if (!p || !c) return base
  const template = await git.readAt(p, profile.pr?.template ?? '.github/pull_request_template.md')
  const m = await git.fetchRef(source.url, source.base, deps.env)
  const state = await mainSince(git, profile, p, c, m)
  return {
    ...base,
    ...(template !== undefined ? { template } : {}),
    changed: await git.diffNames(p, c),
    mainAt: m,
    ahead: state.ahead,
    blockers: [...base.blockers, ...mainBlockers(state, source.base, `${app.name}/${order.seq}`)]
  }
}
