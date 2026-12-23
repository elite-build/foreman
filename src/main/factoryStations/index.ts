// The station registry (docs/research/software-factory-impl-2.md §2.4). Frozen by G0: a station slice replaces its own file
// and never edits this one.
import type { StationRunners } from '../factory'
import { buildStation } from './build'
import type { StationKit } from './kit'
import { pullRequestStation } from './pullRequest'
import { reviewStation } from './review'
import { setupStation } from './setup'
import { shapeStation } from './shape'
import { specStation } from './spec'
import { testsStation } from './tests'
import { verifyStation } from './verify'

export function makeStations(kit: StationKit): StationRunners {
  return {
    app: { shape: shapeStation(kit), setup: setupStation(kit) },
    order: {
      spec: specStation(kit),
      tests: testsStation(kit),
      build: buildStation(kit),
      verify: verifyStation(kit),
      review: reviewStation(kit),
      'pull-request': pullRequestStation(kit)
    }
  }
}
