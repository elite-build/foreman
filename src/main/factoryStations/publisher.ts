// The kit's publisher (docs/research/software-factory-impl-2.md §4.7). It hands the plan to FactoryPublishing, which pushes the
// verified commit to the app's own repository and opens a draft pull request, from this process and never a container. It
// can't merge: the only commands behind it are `git push`, `gh pr create` and `gh pr view` (../factoryPublishing.ts).
import { FactoryPublishing } from '../factoryPublishing'
import type { Publisher, StationDeps } from './kit'

export function createPublisher(deps: StationDeps): Publisher {
  const publishing = new FactoryPublishing({ db: () => deps.db(), dataDir: deps.dataDir })
  return {
    async publish(plan, hash, signal) {
      // Nothing leaves this computer in the demo, whatever the opt-in says.
      if (deps.demo()) return { dryRun: true }
      return publishing.publish(plan, hash, signal)
    }
  }
}
