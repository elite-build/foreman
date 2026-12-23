// The sealed work container a station's command runs in (docs/research/software-factory-impl-2.md §4.1). A stub until A1
// replaces this file whole.
import type { BoxResult, BoxRun, StationDeps } from './kit'

export function createBox(_deps: StationDeps): { run(r: BoxRun): Promise<BoxResult> } {
  return {
    run: async () => {
      throw new Error('The box runner is not built yet.')
    }
  }
}
