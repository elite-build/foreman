// The station registry (docs/research/software-factory-impl-2.md §2.4): every station is a real one, and none falls back to
// a stub. A station whose app is pinned to a profile this build lacks is held here, once, whichever station asked for it.
import type { StationRunner, StationRunners } from '../factory'
import { baselineStation } from './baseline'
import { buildStation } from './build'
import { copyStation } from './copy'
import type { StationKit } from './kit'
import { ProfileUnavailable, repoProfileStation } from './profile'
import { pullRequestStation } from './pullRequest'
import { reviewStation } from './review'
import { setupStation } from './setup'
import { shapeStation } from './shape'
import { specStation } from './spec'
import { testsStation } from './tests'
import { verifyStation } from './verify'

const heldOnProfile =
  (run: StationRunner): StationRunner =>
  async (ctx) => {
    try {
      return await run(ctx)
    } catch (e) {
      if (e instanceof ProfileUnavailable) return { outcome: 'hold', reason: e.message, reopenWhen: 'The app’s profile version is available again, or the app is set up again on a version Foreman has.' }
      throw e
    }
  }

export function makeStations(kit: StationKit): StationRunners {
  return {
    app: { copy: copyStation(kit), profile: repoProfileStation(kit), baseline: heldOnProfile(baselineStation(kit)), shape: heldOnProfile(shapeStation(kit)), setup: heldOnProfile(setupStation(kit)) },
    order: {
      spec: heldOnProfile(specStation(kit)),
      tests: heldOnProfile(testsStation(kit)),
      build: heldOnProfile(buildStation(kit)),
      verify: heldOnProfile(verifyStation(kit)),
      review: heldOnProfile(reviewStation(kit)),
      'pull-request': heldOnProfile(pullRequestStation(kit))
    }
  }
}
