// What every station is given (docs/research/software-factory-impl-2.md §2.4): the box a command runs in, the agent runner,
// git, the blob store, the target's profile and starter, scratch folders, the app's publishing opt-in, the
// kill switch and the clock. Frozen by G0: a station slice replaces its own file and never edits this one; the pieces
// behind it (box.ts, agent.ts, appGit.ts, ../factoryStarters.ts) are replaced whole by their slices.
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import type { FactoryApp, FactoryEvent, FactoryOrder } from '../../shared/factory'
import type { TargetProfile } from '../../shared/factoryProfiles'
import type { DockerCli } from '../cloud/dockerProvider'
import type { ForemanDb } from '../db'
import type { FactoryEgress } from '../factoryEgress'
import type { FactoryRunner } from '../../shared/factoryRunner'
import type { FactorySandbox } from '../factorySandbox'
import { starterFiles } from '../factoryStarters'
import type { SecretStore } from '../secrets'
import { createAgent } from './agent'
import { appGitDir, createAppGit, type AppGit } from './appGit'
import { createBox } from './box'
import { resolveProfile } from './profile'
import type { GitleaksScan } from './secretScan'
import { githubEnvAsync } from '../github'

export type { AppGit } from './appGit'

/** One command in the sealed work container. `proxy` says which egress the container gets: the model's, the package registry's or none. */
export interface BoxRun {
  app: FactoryApp
  order?: FactoryOrder
  station: string
  // The folder mounted as /work; the app's own when absent.
  folder?: string
  readOnly?: boolean
  command: string[]
  stdin?: string
  env?: Record<string, string>
  // xvfb-run (the electron profile)
  display?: boolean
  proxy: 'model' | 'packages' | 'none'
  timeoutMs: number
  signal: AbortSignal
  maxOutputBytes?: number
  // An acceptance run, judged apart from the app: `folder` is the app, started in its own container by `judge.app`, and `command`
  // is the judge's, in a container of its own as another user (src/main/factoryJudge.ts). Its stdout is the verdict.
  judge?: BoxJudge
}
export interface BoxJudge {
  // Foreman's folder, mounted read-only as the judge's /work: the tests and the harness, built from git objects and the blob store.
  folder: string
  // The app: a shell line run in its container from `folder` of the BoxRun, and the port the judge reaches it on.
  // `local` is how the host and WSL runners start it: a shell line with `{port}` for the port they chose, no forwarder (the app binds the
  // loopback address, and the judge reaches it there).
  app: { command: string; port: number; display: boolean; env: Record<string, string>; local?: { command: string } }
  // The judge's environment; `{host}` in a value is the app container's name.
  env: Record<string, string>
}
export interface BoxResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  aborted: boolean
  // A judged run: the app's own output, for a person to read. Never a verdict.
  appLog?: string
}
/** One agent run (Claude Code headless, through the proxy) in the box. */
export interface AgentRun {
  station: string
  persona: string
  prompt: string
  tools: 'write' | 'read' | 'shell'
  model: string
  maxTurns: number
  box: Omit<BoxRun, 'command' | 'stdin' | 'proxy'>
}
export interface AgentResult {
  stop: 'done' | 'max-turns' | 'timeout' | 'aborted' | 'usage-limit' | 'error'
  finalText: string
  turns: number
  resetsAt?: string
  error?: string
}
export interface StationKit {
  box: { run(r: BoxRun): Promise<BoxResult> }
  agent: { run(a: AgentRun): Promise<AgentResult> }
  /** Git on an app's folder; its history is in Foreman's data folder, not in the folder (appGit.ts). */
  git(app: { id: string; folder: string }): AppGit
  blobs: { put(text: string): string; get(sha: string): string | undefined }
  // The app's pinned `{ name, version }`, exactly; throws ProfileUnavailable (the registry holds the station) when this build lacks it.
  profile(app: FactoryApp): TargetProfile
  // A read-only view of the factory's events: an order's (appId, orderId) or the app line's (orderId null). Stations read each other's records here.
  events(appId: string, orderId: string | null): FactoryEvent[]
  starter(id: string): { path: string; text: string }[]
  scratch(appId: string, label: string): Promise<{ dir: string; dispose(): Promise<void> }>
  // The app's publishing opt-in (`factory publishing on`): the repository and the gh account a plan is made for. The kit holds
  // no way to push: only the owner's `foreman factory publish --plan` does (FactoryPublishing, in core).
  publishing(appId: string): { repo?: string; account?: string }
  // Why the factory is halted (the kill switch), or null.
  halted(): string | null
  planText(appId: string): string
  now(): number
  // The runner this station's runs go to. Only the stations of an adopted repository ask.
  runner?(appId: string): FactoryRunner
  // Foreman's own records about an app (`factory_settings`), and where an app's installed `node_modules` are cached.
  records?: { get<T>(key: string): T | undefined; put(key: string, value: unknown): void }
  cacheDir?(appId: string, key: string): string
  // The last text of a named artifact of an app's line (the request, say).
  artifact?(appId: string, name: string): string | undefined
  // The app's work orders (to wait for one another, D43), and the environment a private source repository is read with.
  orders?(appId: string): FactoryOrder[]
  sourceEnv?(account: string): Promise<Record<string, string>>
  // The secret scan's gitleaks; the installed one when not given.
  gitleaks?: GitleaksScan
}

export interface StationDeps {
  db(): ForemanDb
  cli: DockerCli
  sandbox: FactorySandbox
  egress: FactoryEgress
  secrets: SecretStore
  dataDir: string
  demo(): boolean
  // Which runner takes a station's commands (src/main/factoryRunners.ts); absent (tests): docker.
  runners?: { stationRunner(appId: string): FactoryRunner }
}

// D22: pinned models. Priced ids, so API mode can meter them (every one is a key of the proxy's PRICES).
export const FACTORY_MODELS: Record<'shape' | 'spec' | 'tests' | 'build' | 'review', string> = {
  shape: 'claude-opus-5-5',
  spec: 'claude-sonnet-5-5',
  tests: 'claude-sonnet-5-5',
  build: 'claude-sonnet-5-5',
  review: 'claude-opus-5-5'
}

// `factory_settings` keys (§2.5): the kill switch, and an app's publishing opt-in.
export const HALTED_SETTING = 'halted'
export const publishingSetting = (appId: string): string => `publishing:${appId}`

// A scratch folder older than this was left by a run that never ended (Foreman quit or crashed mid-station): no station runs
// that long, and an adopted repository's copies hold its installed node_modules, a gigabyte or more each.
export const STALE_SCRATCH_MS = 24 * 60 * 60_000

/** Removes the scratch folders a run left behind, by age; what is younger may belong to a run going on now. */
export async function sweepScratch(root: string, now = Date.now()): Promise<string[]> {
  const removed: string[] = []
  for (const name of await readdir(root).catch(() => [] as string[])) {
    const dir = path.join(root, name)
    const at = await stat(dir).catch(() => undefined)
    if (!at || now - at.mtimeMs < STALE_SCRATCH_MS) continue
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    removed.push(name)
  }
  return removed
}

export function createStationKit(deps: StationDeps): StationKit {
  const box = createBox(deps)
  let swept: Promise<unknown> | undefined
  return {
    box,
    agent: createAgent(deps, box),
    // An export or a mirror goes only under the factory's own data folder.
    git: (app) => createAppGit(app.folder, appGitDir(deps.dataDir, app.id), deps.dataDir),
    blobs: { put: (text) => deps.db().putFactoryBlob(text), get: (sha) => deps.db().factoryBlob(sha) },
    profile: (app) => resolveProfile(app),
    events: (appId, orderId) => deps.db().factoryEvents(appId, { orderId }),
    starter: (id) => starterFiles(id),
    // Foreman's own scratch folders, under its data folder and never inside an app's (D30).
    async scratch(appId, label) {
      const root = path.join(deps.dataDir, 'factory-scratch')
      await (swept ??= sweepScratch(root))
      await mkdir(root, { recursive: true })
      const dir = await mkdtemp(path.join(root, `${appId.replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'app'}-${label.replace(/[^a-z0-9-]/gi, '-').slice(0, 24)}-`))
      return { dir, dispose: () => rm(dir, { recursive: true, force: true }) }
    },
    publishing(appId) {
      const s = deps.db().factorySetting<{ repo?: string; account?: string }>(publishingSetting(appId))
      return { ...(s?.repo ? { repo: s.repo } : {}), ...(s?.account ? { account: s.account } : {}) }
    },
    halted() {
      // Absent or null: not halted (the db has no delete, so `unhalt` stores null). Any object: halted, for its reason.
      const s = deps.db().factorySetting<{ reason?: unknown } | null>(HALTED_SETTING)
      if (s === undefined || s === null) return null
      return typeof s === 'object' && typeof s.reason === 'string' ? s.reason : ''
    },
    planText: (appId) => deps.db().factoryPlanText(appId) ?? '',
    now: () => Date.now(),
    runner: (appId) => deps.runners?.stationRunner(appId) ?? 'docker',
    orders: (appId) => deps.db().factoryOrders(appId),
    sourceEnv: (account) => githubEnvAsync(account),
    artifact: (appId, name) => {
      const last = deps.db().factoryEvents(appId, { orderId: null }).filter((e) => e.kind === 'artifact' && e.data.name === name).at(-1)
      return typeof last?.data.sha256 === 'string' ? deps.db().factoryBlob(last.data.sha256) : undefined
    },
    records: { get: (key) => deps.db().factorySetting(key), put: (key, value) => deps.db().putFactorySetting(key, value) },
    cacheDir: (appId, key) => path.join(deps.dataDir, 'factory', 'cache', appId.replace(/[^a-z0-9]/gi, '').slice(0, 8), key.replace(/[^a-z0-9]/gi, ''))
  }
}
