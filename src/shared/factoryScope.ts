// What a work order of an adopted repository may change (docs/research/software-factory-adopt.md §3.3, D53): `never` paths
// fail, `with_approval` files that exist on the base fail unless the approved packet names them one by one, listed
// `package.json` keys must not change, and a change outside the order's Paths only flags. Pure.
import { matchGlob } from './factoryPaths'
import { REPO_ALWAYS_PROTECTED, type RepoProfile } from './factoryRepoProfile'

export interface ScopeInput {
  profile: RepoProfile
  // The order's approved Paths, and whether its packet approved new dependencies (the lockfile may then change).
  paths: readonly string[]
  dependencies: readonly string[]
  changed: readonly string[]
  // The files of the base commit, and its `package.json` with the candidate's.
  baseFiles: ReadonlySet<string>
  basePackage?: string
  candidatePackage?: string
}
export interface ScopeResult {
  // Protected paths changed: these fail.
  violations: string[]
  // Changed, not protected, but outside the order's Paths: these are flagged.
  outside: string[]
  // Changes Review should read with the strong model, listed first in the pull request.
  sensitive: string[]
}

const matches = (globs: readonly string[], file: string): boolean => globs.some((g) => matchGlob(g, file, { ignoreCase: true }))
const matchesExactly = (globs: readonly string[], file: string): boolean => globs.some((g) => matchGlob(g, file))

/** The order's Paths with what travels with them: `[[together]]` and generated files whose inputs are in scope. */
export function widenedPaths(profile: RepoProfile, paths: readonly string[], changed: readonly string[]): string[] {
  const out = [...paths]
  for (const t of profile.together ?? []) if (changed.some((c) => matchGlob(t.when, c))) out.push(...t.paths)
  for (const g of profile.generated ?? []) if (changed.some((c) => matches(g.inputs, c))) out.push(...g.paths)
  return out
}

function changedKeys(keys: readonly string[], base?: string, candidate?: string): string[] {
  const read = (text?: string): Record<string, unknown> => {
    try {
      return JSON.parse(text ?? '{}') as Record<string, unknown>
    } catch {
      return { __unreadable: true }
    }
  }
  const before = read(base)
  const after = read(candidate)
  if (after.__unreadable) return ['package.json (unreadable)']
  return keys.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).map((k) => `package.json#${k}`)
}

export function scopeCheck(input: ScopeInput): ScopeResult {
  const { profile, paths, changed, baseFiles } = input
  const never = [...REPO_ALWAYS_PROTECTED, ...profile.protected.never]
  const lockfiles = input.dependencies.length ? profile.install.cache : []
  const violations: string[] = []
  for (const file of changed) {
    if (matches(never, file) && !lockfiles.includes(file)) violations.push(file)
    // A new file under a glob is free; an existing one must be named itself, not only covered by a glob.
    else if (baseFiles.has(file) && matches(profile.protected.with_approval, file) && !paths.includes(file)) violations.push(file)
  }
  if (changed.includes('package.json')) violations.push(...changedKeys(profile.protected.package_json, input.basePackage, input.candidatePackage))
  const scope = widenedPaths(profile, paths, changed)
  const lockOrManifest = new Set([...lockfiles, ...(input.dependencies.length ? ['package.json'] : [])])
  const outside = changed.filter((f) => !violations.includes(f) && !lockOrManifest.has(f) && !matchesExactly(scope, f))
  return { violations: violations.sort(), outside: outside.sort(), sensitive: changed.filter((f) => matches(profile.review?.sensitive ?? [], f)).sort() }
}

/** The folder of one order's acceptance tests: `<dir>/<slug>-<n>`, and its variations beside it under `withheld_dir`. */
export function orderTestDirs(profile: RepoProfile, title: string, seq: number): { visible: string; withheld: string } {
  const slug = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '') || 'order'
  return { visible: `${profile.acceptance.dir}/${slug}-${seq}`, withheld: `${profile.acceptance.withheld_dir}/${slug}-${seq}` }
}
