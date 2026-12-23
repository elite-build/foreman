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
export function resolveProfile(app: Pick<FactoryApp, 'profile' | 'target'>): TargetProfile {
  const pin = app.profile
  if (!pin) return BUILT_IN_PROFILES.find((p) => p.name === app.target) ?? WEB_PROFILE
  const exact = BUILT_IN_PROFILES.find((p) => p.name === pin.name && p.version === pin.version)
  if (exact) return exact
  const have = BUILT_IN_PROFILES.filter((p) => p.name === pin.name).map((p) => `v${p.version}`)
  throw new ProfileUnavailable(
    `This app is pinned to the ${pin.name} profile, version ${pin.version}, and this version of Foreman ${have.length ? `only has ${have.join(', ')}` : 'has no such profile'}. It is not run on another version’s rules.`
  )
}
