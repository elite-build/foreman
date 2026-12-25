// The profile an app runs on: the exact `{ name, version }` it pinned, never "whatever is current under that name". An app
// pinned to a version this build doesn't carry is held with that reason (index.ts), not run on another version's rules.
import { createHash } from 'node:crypto'
import type { FactoryApp } from '../../shared/factory'
import {
  REPO_PROFILE_PATH,
  detectRepoProfile,
  detectedGuards,
  REPO_GUARDS_ARTIFACT,
  detectorReads,
  parseRepoProfile,
  repoProfileFingerprintText,
  repoProfileToml,
  type RepoProfile
} from '../../shared/factoryRepoProfile'
import type { StationRunner } from '../factory'
import type { AppGit } from './appGit'
import type { StationKit } from './kit'
import { BUILT_IN_PROFILES, WEB_PROFILE, type TargetProfile } from '../../shared/factoryProfiles'

export class ProfileUnavailable extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProfileUnavailable'
  }
}

/** The pinned profile; an app with none pinned yet (Shape has not run) gets its target's current one, else the web one. */
export function resolveProfile(app: Pick<FactoryApp, 'profile' | 'target' | 'source'>): TargetProfile {
  // An adopted repository runs on its own factory.toml, never on a starter's rules.
  if (app.source) throw new ProfileUnavailable('This app is an adopted repository: its own factory.toml says how to run it, and this station doesn’t read it.')
  const pin = app.profile
  if (!pin) return BUILT_IN_PROFILES.find((p) => p.name === app.target) ?? WEB_PROFILE
  const exact = BUILT_IN_PROFILES.find((p) => p.name === pin.name && p.version === pin.version)
  if (exact) return exact
  const have = BUILT_IN_PROFILES.filter((p) => p.name === pin.name).map((p) => `v${p.version}`)
  throw new ProfileUnavailable(
    `This app is pinned to the ${pin.name} profile, version ${pin.version}, and this version of Foreman ${have.length ? `only has ${have.join(', ')}` : 'has no such profile'}. It is not run on another version’s rules.`
  )
}

/**
 * What makes a fresh copy of the app runnable in the box, in order: the install (its scripts are off), then, for Electron, its
 * binary from the image's cache (offline), which the install scripts would otherwise have fetched. Setup, Tests and Verify run
 * the same steps, so a copy each of them tests is put together the same way.
 */
export function installSteps(profile: Pick<TargetProfile, 'name' | 'install'>): { name: string; command: string }[] {
  return [...(profile.install ? [{ name: 'install', command: profile.install }] : []), ...(profile.name === 'electron' ? [{ name: 'electron', command: 'node node_modules/electron/install.js' }] : [])]
}

/** The profile's build check: every starter's acceptance harness runs the built app (`npm run build` first), so it runs before them. */
export const buildStep = (profile: Pick<TargetProfile, 'checks'>): { name: string; command: string } | undefined => profile.checks.find((c) => c.name === 'build')

// ---- adopted repositories (docs/research/software-factory-adopt.md §2.2, D44) ----

/** The profile the owner confirmed for an adopted repository: the one pinned on the app, never a file in the checkout. */
export function repoProfileOf(app: Pick<FactoryApp, 'source'>, blob: (sha: string) => string | undefined): RepoProfile {
  const pin = app.source?.profile
  const text = pin ? blob(pin.blob) : undefined
  if (!pin || text === undefined) throw new ProfileUnavailable('This repository has no confirmed profile: confirm it with `foreman factory profile`.')
  const parsed = parseRepoProfile(text)
  if (!parsed.profile) throw new ProfileUnavailable(`The confirmed profile can’t be read by this version of Foreman: ${parsed.problems.join('; ')}`)
  return parsed.profile
}

export const profileFingerprint = (profile: RepoProfile): string => createHash('sha256').update(repoProfileFingerprintText(profile)).digest('hex')

/** The base commit's own profile when it differs from the confirmed one (the line then asks again), else undefined. */
export async function changedProfile(git: Pick<AppGit, 'readAt'>, commit: string, confirmed: string): Promise<string | undefined> {
  const text = await git.readAt(commit, REPO_PROFILE_PATH)
  if (text === undefined) return undefined
  const parsed = parseRepoProfile(text)
  return parsed.profile && profileFingerprint(parsed.profile) === confirmed ? undefined : text
}

/** Proposes the profile for the owner to confirm: the base commit's factory.toml, or one detected from its files. */
export const repoProfileStation =
  (kit: StationKit): StationRunner =>
  async ({ app }) => {
    const commit = app.source?.baseCommit
    if (!commit) return { outcome: 'hold', reason: 'This app has no commit to read.', reopenWhen: 'The repository is adopted again.' }
    const git = kit.git(app)
    let text = await git.readAt(commit, REPO_PROFILE_PATH)
    let note = `Read ${REPO_PROFILE_PATH} from ${commit.slice(0, 12)}.`
    // Detected whether or not the repository has its own file: the confirm screen compares the profile's protections with it.
    const paths = (await git.treeEntries(commit)).map((e) => e.path)
    const files: Record<string, string> = {}
    for (const p of paths.filter(detectorReads)) files[p] = (await git.readAt(commit, p)) ?? ''
    const detected = detectRepoProfile(paths, files, app.source?.base)
    const guards = JSON.stringify(detectedGuards(detected.profile, paths))
    if (text === undefined) {
      // The findings the owner exempted by fingerprint when adopting: the later scans read them from the profile too.
      const marked = app.source?.notSecrets ?? []
      if (marked.length) detected.profile.secrets = { ...detected.profile.secrets, allow: marked }
      text = repoProfileToml(detected.profile)
      note = `Proposed from ${[...new Set(detected.found.map((f) => f.from))].join(', ')}: the repository has no ${REPO_PROFILE_PATH}.`
    }
    const parsed = parseRepoProfile(text)
    if (!parsed.profile) {
      return { outcome: 'hold', reason: `The repository’s ${REPO_PROFILE_PATH} can’t be used: ${parsed.problems.join('; ')}`, reopenWhen: `A corrected ${REPO_PROFILE_PATH} is on ${app.source?.base} and the repository is adopted again.` }
    }
    return { outcome: 'pass', note, artifacts: [{ name: REPO_GUARDS_ARTIFACT, text: guards }, { name: REPO_PROFILE_PATH, text }] }
  }
