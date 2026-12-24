// The host runner (placeholder until its part lands).
import type { BoxResult, BoxRun, StationDeps } from './kit'

export function createHostRunner(_deps: StationDeps): { run(r: BoxRun): Promise<BoxResult> } {
  return { run: () => Promise.reject(new Error('The host runner is not available yet.')) }
}
