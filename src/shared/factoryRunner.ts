// Where an app's factory work runs (decision 2026-12-24): in the sealed Docker container (the default), in a dedicated WSL
// distro, or directly on this computer. Pure words and checks, shared by main, the CLI and the screens.
export const FACTORY_RUNNERS = ['docker', 'wsl', 'host'] as const
export type FactoryRunner = (typeof FACTORY_RUNNERS)[number]

export const isFactoryRunner = (v: unknown): v is FactoryRunner => typeof v === 'string' && (FACTORY_RUNNERS as readonly string[]).includes(v)

/** The `factory_settings` keys: one per app, and the factory-wide default. */
export const runnerSetting = (appId: string): string => `runner:${appId}`
export const DEFAULT_RUNNER_SETTING = 'runner:default'

/** What an order's evidence says when work ran outside the sealed box. First in `notVerified`, so the pull request opens with it. */
export const NOT_SEALED =
  'Not sealed: agent code ran as you, with your files and logins. It could have run the foreman command as you (approving, publishing, changing runners), pushed, opened or merged pull requests as you, and rewritten Foreman’s records, this one included, and the app could have answered the judge itself.'
export const PARTLY_SEALED = 'Partly sealed: the WSL distro has no internet allowlist, the model token was in the agent’s environment, and it shares one Linux VM with your other WSL distros and Docker Desktop.'
/** Said where host and WSL runs have no meter: the proxy is what counts a run’s cost and turns. */
export const NO_METER = 'No spend or turn meter ran: only each run’s own turn limit applied.'

/** The lines to put first in `notVerified` for the runners a work order's stations used (nothing for Docker alone). */
export function runnerResidual(used: Iterable<FactoryRunner>): string[] {
  const set = new Set(used)
  const out: string[] = []
  if (set.has('host')) out.push(NOT_SEALED)
  if (set.has('wsl')) out.push(PARTLY_SEALED)
  if (set.has('host') || set.has('wsl')) out.push(NO_METER)
  return out
}

/** What `host` means, said in plain words wherever it is chosen. */
export const NO_SANDBOX_NOTICE =
  'The host runner is not sealed. The agent and the code it writes run on this computer as you: they can read and change your files, use your logins (Claude, git, gh) and reach the network, and the app under test can answer the acceptance judge itself. It can also run the foreman command as you (the command reads its token from Foreman’s data folder, which that code can reach), so it can approve and publish its own work orders, change any app’s runner and rewrite Foreman’s records, the Not sealed label included. Only choose it for apps and plans you trust.'
export const WSL_NOTICE =
  'The WSL runner is partly sealed. Work runs in a dedicated distro (foreman-factory) that sees only the work folder, but it has unrestricted internet access, and the model token is in the agent’s environment, so the agent’s code can read it. Runs take turns: one in the distro at a time, whichever app.'

export const RUNNER_REFUSED_HERE = (runner: FactoryRunner, platform: string): string | null =>
  runner === 'wsl' && platform !== 'win32' ? 'The wsl runner needs Windows with WSL. On this computer use docker or host.' : null

/** An app's runner from the stored settings: its own, else the factory's default, else docker. `read` is the settings table. */
export function runnerOfSettings(read: (key: string) => unknown, appId: string | undefined): FactoryRunner {
  const own = appId === undefined ? undefined : read(runnerSetting(appId))
  if (isFactoryRunner(own)) return own
  const fallback = read(DEFAULT_RUNNER_SETTING)
  return isFactoryRunner(fallback) ? fallback : 'docker'
}

/**
 * The runners outside the sealed box that the stations of an order and of its app line used, from their events' `runner` data
 * (a station-start says where it ran, so a station stopped or lost in a crash still counts). Give it all of the app's events: the
 * app line's (Shape, Setup) have no order. A `runner-set` is a setting, not a run, and doesn't count.
 */
export function runnersIn(events: readonly { orderId: string | null; kind?: string; data: Record<string, unknown> }[], orderId: string | undefined): FactoryRunner[] {
  const used = new Set<FactoryRunner>()
  for (const e of events) {
    if (e.kind === 'runner-set' || (e.orderId !== null && e.orderId !== orderId)) continue
    if (e.data.runner === 'host' || e.data.runner === 'wsl') used.add(e.data.runner)
  }
  return [...used]
}

/** `notVerified` with what the runners used leave unsealed first (never twice), whichever station recorded the list. */
export function withRunnerResidual(notVerified: readonly string[], used: Iterable<FactoryRunner>): string[] {
  const lines = runnerResidual(used)
  return [...lines, ...notVerified.filter((n) => !lines.includes(n))]
}
