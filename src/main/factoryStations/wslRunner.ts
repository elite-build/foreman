// The WSL runner (placeholder until its part lands).
import type { BoxResult, BoxRun, StationDeps } from './kit'

export function createWslRunner(_deps: StationDeps): { run(r: BoxRun): Promise<BoxResult> } {
  return { run: () => Promise.reject(new Error('The WSL runner is not available yet.')) }
}
