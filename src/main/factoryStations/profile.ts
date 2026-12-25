// The profile an app runs on: the exact `{ name, version }` it pinned, never "whatever is current under that name". An app
// pinned to a version this build doesn't carry is held with that reason (index.ts), not run on another version's rules.
import type { FactoryApp } from '../../shared/factory'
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
