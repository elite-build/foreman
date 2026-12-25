// Which runner an app's factory work uses, and whether it may start there (decision 2026-12-24). The setting is stored beside the
// publishing opt-in, in the factory's settings rows: `runner:<appId>` for an app and `runner:default` for the factory. FactoryService
// writes it (and records `runner-set`); this reads it, holds it for the length of a station (`pin`) and keeps the one gate, keyed by
// runner: Docker's doctor pass, or the host's or WSL's.
import type { DoctorItem } from '../cli/protocol'
import { RUNNER_REFUSED_HERE, runnerOfSettings, type FactoryRunner } from '../shared/factoryRunner'
import type { ForemanDb } from './db'
import type { FactorySandbox } from './factorySandbox'

export interface RunnerChecks {
  host(o?: { onOutput?: (chunk: string) => void }): Promise<DoctorItem[]>
  wsl(o?: { onOutput?: (chunk: string) => void }): Promise<DoctorItem[]>
  // Creates and sets up the foreman-factory distro, a step at a time (`foreman factory runner wsl-setup`).
  setupWsl(o?: { onOutput?: (chunk: string) => void }): Promise<SetupStep[]>
  // Installs Foreman's copy of the acceptance judge's runner for the host (npm ci at the image's versions), once.
  setupHost(o?: { onOutput?: (chunk: string) => void }): Promise<SetupStep[]>
}
export interface SetupStep {
  name: string
  status: 'ok' | 'problem'
  detail: string
}
export interface FactoryRunnersOptions {
  db(): ForemanDb
  sandbox: Pick<FactorySandbox, 'ready' | 'doctor' | 'isDemo'>
  checks: RunnerChecks
  platform?: string
}

export class FactoryRunners {
  private readonly pinned = new Map<string, FactoryRunner>()
  // The last doctor run of the host and of WSL in this process: the problems it found, or null for a pass.
  private readonly last = new Map<FactoryRunner, string[] | null>()
  private readonly at = new Map<FactoryRunner, string>()
  private readonly running = new Map<FactoryRunner, Promise<DoctorItem[]>>()

  constructor(private readonly o: FactoryRunnersOptions) {}

  private get platform(): string {
    return this.o.platform ?? process.platform
  }

  private read = (key: string): unknown => this.o.db().factorySetting(key)

  /** The runner the app is set to now. */
  of(appId: string): FactoryRunner {
    return runnerOfSettings(this.read, appId)
  }

  defaultRunner(): FactoryRunner {
    return runnerOfSettings(this.read, undefined)
  }

  /** The runner for a station that is starting: read now and held until `unpin`. */
  pin(appId: string): FactoryRunner {
    const runner = this.of(appId)
    this.pinned.set(appId, runner)
    return runner
  }

  unpin(appId: string): void {
    this.pinned.delete(appId)
  }

  /** The runner a run in this app's station uses: the one pinned when the station started, else the setting. */
  stationRunner(appId: string): FactoryRunner {
    return this.pinned.get(appId) ?? this.of(appId)
  }

  /** Why this runner can't be chosen on this computer, or null. */
  unavailable(runner: FactoryRunner): string | null {
    return RUNNER_REFUSED_HERE(runner, this.platform)
  }

  /** null when the app's runner has passed its doctor; otherwise why its stations may not start. The one gate, keyed by runner. */
  async ready(appId: string): Promise<string | null> {
    const runner = this.of(appId)
    const refused = this.unavailable(runner)
    if (refused) return refused
    if (runner === 'docker') return this.o.sandbox.ready()
    if (this.o.sandbox.isDemo) return null
    const problems = this.last.get(runner)
    if (problems === undefined) return `the doctor has not run yet for the ${runner} runner (\`foreman factory doctor\`)`
    return problems === null ? null : `the last doctor run for the ${runner} runner found: ${problems.join('; ')}`
  }

  /** The doctor for one runner. Docker's is the sandbox's own; the other two remember their result for the gate. One run at a time. */
  doctor(runner: FactoryRunner, o: { onOutput?: (chunk: string) => void } = {}): Promise<DoctorItem[]> {
    if (runner === 'docker') return this.o.sandbox.doctor(o)
    const refused = this.unavailable(runner)
    if (refused) return Promise.resolve([{ name: runner, status: 'problem', detail: refused }])
    if (this.o.sandbox.isDemo) return Promise.resolve([{ name: runner, status: 'ok', detail: 'demo recording: nothing was checked' }])
    const busy = this.running.get(runner)
    if (busy) return busy
    const run = (runner === 'host' ? this.o.checks.host(o) : this.o.checks.wsl(o))
      .then((items) => {
        const problems = items.filter((i) => i.status === 'problem')
        this.last.set(runner, problems.length ? problems.map((p) => `${p.name}: ${p.detail}`) : null)
        this.at.set(runner, new Date().toISOString())
        return items
      })
      .finally(() => this.running.delete(runner))
    this.running.set(runner, run)
    return run
  }

  /** Sets up the WSL distro; its doctor result is forgotten, so the gate asks for a new run. */
  async setupWsl(o: { onOutput?: (chunk: string) => void } = {}): Promise<SetupStep[]> {
    const refused = this.unavailable('wsl')
    if (refused) return [{ name: 'wsl', status: 'problem', detail: refused }]
    try {
      return await this.o.checks.setupWsl(o)
    } finally {
      this.forget('wsl')
    }
  }

  /** Installs the host's copy of the judge runner. */
  async setupHost(o: { onOutput?: (chunk: string) => void } = {}): Promise<SetupStep[]> {
    try {
      return await this.o.checks.setupHost(o)
    } finally {
      this.forget('host')
    }
  }

  /** When the host's or WSL's doctor last passed in this process; undefined when it hasn't. */
  passedAt(runner: 'host' | 'wsl'): string | undefined {
    return this.last.get(runner) === null ? this.at.get(runner) : undefined
  }

  /** Forgets a runner's result (its setup changed), so the gate asks for a new doctor run. */
  forget(runner: FactoryRunner): void {
    this.last.delete(runner)
  }
}
