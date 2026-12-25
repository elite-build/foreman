// The box a station's command runs in (docs/research/software-factory-impl-2.md §4.1). Every station runs code only through
// `box.run`; which runner takes it is the app's choice (decision 2026-12-24): the sealed Docker container (dockerRunner.ts, the
// default), a dedicated WSL distro (wslRunner.ts) or this computer itself (hostRunner.ts). The choice is made once when a station
// starts and held until it ends (FactoryRunners.pin), so a change takes effect at the next station.
import { createDockerRunner } from './dockerRunner'
import { createHostRunner } from './hostRunner'
import type { BoxResult, BoxRun, StationDeps } from './kit'
import { createWslRunner } from './wslRunner'

export function createBox(deps: StationDeps): { run(r: BoxRun): Promise<BoxResult> } {
  // Nothing in `deps` is read until a run starts: the kit is built with placeholder dependencies in tests.
  const docker = createDockerRunner(deps)
  const host = createHostRunner(deps)
  const wsl = createWslRunner(deps)
  return {
    async run(r) {
      if (r.signal.aborted) return { code: null, stdout: '', stderr: '', timedOut: false, aborted: true }
      const runner = deps.runners?.stationRunner(r.app.id) ?? 'docker'
      if (r.app.source && runner !== 'host') throw new Error('An adopted repository runs on this computer only for now: `foreman factory runner <app> host --i-accept-no-sandbox`.')
      return (runner === 'host' ? host : runner === 'wsl' ? wsl : docker).run(r)
    }
  }
}
