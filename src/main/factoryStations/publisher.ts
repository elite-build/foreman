// Pushes a verified commit and opens a draft pull request (docs/research/software-factory-impl-2.md §4.7). Dry run only
// until P2 replaces this file whole: nothing leaves this computer.
import type { Publisher, StationDeps } from './kit'

export function createPublisher(_deps: StationDeps): Publisher {
  return { publish: async () => ({ dryRun: true }) }
}
