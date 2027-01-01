// The doctor's checks for the host and WSL runners, and the setup each needs (decision 2026-12-24).
import path from 'node:path'
import type { FactoryKeyData } from './factoryEgress'
import { hostChecks, realExec, setupHostJudge, type RunnerExec } from './factoryHostChecks'
import { realWslDeps, setupWsl, wslChecks } from './factoryWsl'
import type { RunnerChecks } from './factoryRunners'
import { hostEnv, realHostIo, type HostIo } from './factoryStations/hostRunner'

export interface RunnerChecksOptions {
  dataDir: string
  key(): FactoryKeyData | null
  exec?: RunnerExec
  io?: HostIo
}

export function runnerChecks(o: RunnerChecksOptions): RunnerChecks {
  const exec = o.exec ?? realExec
  const io = o.io ?? realHostIo(o.dataDir)
  const wsl = realWslDeps(exec, hostEnv(io.baseEnv(), io.platform), io.platform)
  const progress = (c?: { onOutput?: (chunk: string) => void }) => (c?.onOutput ? { onOutput: c.onOutput } : {})
  return {
    host: (c) => hostChecks({ io, exec, ...progress(c) }),
    wsl: () => wslChecks(wsl),
    setupWsl: (c) => setupWsl({ ...wsl, platform: io.platform, logFile: path.join(o.dataDir, 'factory', 'wsl-setup.log'), ...progress(c) }),
    setupHost: (c) => setupHostJudge({ io, exec, ...progress(c) })
  }
}
