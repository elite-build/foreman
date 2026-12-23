// The agent runner: Claude Code headless in the box, through the proxy (docs/research/software-factory-impl-2.md §4.3). A
// stub until A2 replaces this file whole.
import type { AgentResult, AgentRun, BoxResult, BoxRun, StationDeps } from './kit'

export function createAgent(_deps: StationDeps, _box: { run(r: BoxRun): Promise<BoxResult> }): { run(a: AgentRun): Promise<AgentResult> } {
  return {
    run: async () => {
      throw new Error('The agent runner is not built yet.')
    }
  }
}
