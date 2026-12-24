// The doctor's checks for the host and WSL runners, and the setup each needs (decision 2026-12-24).
import type { FactoryKeyData } from './factoryEgress'
import { hostChecks, realExec, setupHostJudge, type RunnerExec } from './factoryHostChecks'
import type { RunnerChecks, SetupStep } from './factoryRunners'
import { realHostIo, type HostIo } from './factoryStations/hostRunner'

export interface RunnerChecksOptions {
  dataDir: string
  key(): FactoryKeyData | null
  exec?: RunnerExec
  io?: HostIo
}

export function runnerChecks(o: RunnerChecksOptions): RunnerChecks {
  const exec = o.exec ?? realExec
  const io = o.io ?? realHostIo(o.dataDir)
  const unavailable = async (): Promise<SetupStep[]> => [{ name: 'wsl', status: 'problem', detail: 'not available yet' }]
  return {
    host: (c) => hostChecks({ io, exec, ...(c?.onOutput ? { onOutput: c.onOutput } : {}) }),
    wsl: async () => [{ name: 'wsl', status: 'problem', detail: 'not available yet' }],
    setupWsl: unavailable,
    setupHost: (c) => setupHostJudge({ io, exec, ...(c?.onOutput ? { onOutput: c.onOutput } : {}) })
  }
}
