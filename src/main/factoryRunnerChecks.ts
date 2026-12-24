// The doctor's checks for the host and WSL runners, and the setup each needs (filled in by the host and wsl parts).
import type { DoctorItem } from '../cli/protocol'
import type { FactoryKeyData } from './factoryEgress'
import type { RunnerChecks, SetupStep } from './factoryRunners'

export interface RunnerChecksOptions {
  dataDir: string
  key(): FactoryKeyData | null
}

export function runnerChecks(_o: RunnerChecksOptions): RunnerChecks {
  const todo = (name: string) => async (): Promise<DoctorItem[]> => [{ name, status: 'problem', detail: 'not available yet' }]
  const none = async (): Promise<SetupStep[]> => [{ name: 'setup', status: 'problem', detail: 'not available yet' }]
  return { host: todo('host'), wsl: todo('wsl'), setupWsl: none, setupHost: none }
}
