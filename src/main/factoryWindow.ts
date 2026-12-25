// What the Factory screen can do (decision 2026-12-25). Every action is carried out by the same method `foreman factory …`
// calls, on the same host, so the checks are the CLI's own; only the words a person types are filled in here. It is reached
// by the desktop window alone: its Api methods are window scope (shared/api.ts).
import path from 'node:path'
import { ORDER_STATIONS } from '../shared/factory'
import type { FactoryAction, FactoryActionResult, FactoryCheckItem, FactoryInspection, FactoryProfileCheck, FactoryPublishView, FactoryRefusal, FactorySetupStatus } from '../shared/factoryActions'
import { factoryBranch } from '../shared/factoryPublish'
import { parseRepoProfile, unprotectedGuards } from '../shared/factoryRepoProfile'
import { profileFingerprint } from './factoryStations/profile'
import { RUNNER_REFUSED_HERE, type FactoryRunner } from '../shared/factoryRunner'
import type { GithubAccount } from '../shared/types'
import type { FactoryPublishResult } from '../shared/cli/factory'
import { FACTORY_METHODS, FACTORY_OFF } from './cli/factory'
import { FACTORY_ADOPT_METHODS } from './cli/factoryAdopt'
import { FACTORY_CONTROL_METHODS } from './cli/factoryControl'
import { FACTORY_PUBLISHING_METHODS } from './cli/factoryPublishing'
import { FACTORY_RUNNER_METHODS } from './cli/factoryRunner'
import type { CliHost } from './cli/host'
import type { CliContext } from './cli/methods'
import type { ForemanDb } from './db'
import { checkFolder, folderExtras, folderKey, readPlan } from './factory'
import type { FactoryPublishing } from './factoryPublishing'

/** The factory's part of the command line's host. */
export type FactoryHostParts = Pick<CliHost, 'factory' | 'factorySandbox' | 'factoryRunners' | 'factoryKey' | 'factoryPublishing' | 'factoryAdopt' | 'factoryGitDir'>

export interface FactoryWindowDeps {
  // Without the runners and publishing in the demo, so nothing there reaches Docker, WSL, gh or GitHub.
  parts(): FactoryHostParts
  state(): ReturnType<CliHost['state']>
  db(): ForemanDb
  // The opt-ins and what was pushed, for reading (the demo's too).
  records: Pick<FactoryPublishing, 'record' | 'armedNow' | 'published'>
  demo(): boolean
  // Says the factory's state may have changed: the window asks again.
  changed(): void
  githubAccounts(): Promise<GithubAccount[]>
  switchAccount(login: string): Promise<void>
  platform?: string
}

const METHODS = { ...FACTORY_METHODS, ...FACTORY_CONTROL_METHODS, ...FACTORY_PUBLISHING_METHODS, ...FACTORY_RUNNER_METHODS, ...FACTORY_ADOPT_METHODS }
const SETUP_DONE = 'setup-done'
const HASH = /^[0-9a-f]{64}$/
const PLAN_HEAD_LINES = 6

const message = (err: unknown): string => {
  const hint = (err as { hint?: unknown } | null)?.hint
  return `${err instanceof Error ? err.message : String(err)}${typeof hint === 'string' ? ` ${hint}` : ''}`
}

export class FactoryWindow {
  private checking: Promise<void> | null = null
  private items: FactoryCheckItem[] = []
  private checkedAt: string | undefined
  private line: string | undefined
  private error: string | undefined
  private wsl: { running: boolean; steps: FactoryCheckItem[] } = { running: false, steps: [] }
  private told = 0

  constructor(private readonly deps: FactoryWindowDeps) {}

  private call<T>(method: string, params: Record<string, unknown>, extra: Partial<CliContext> = {}): Promise<T> {
    const parts = this.deps.parts()
    const host = { ...parts, state: () => this.deps.state() } as unknown as CliHost
    const ctx: CliContext = { request: undefined as never, caller: undefined, signal: undefined, progress: () => undefined, window: true, ...extra }
    return METHODS[method].handle(host, params, ctx) as Promise<T>
  }

  private factory(): NonNullable<CliHost['factory']> {
    const factory = this.deps.parts().factory
    if (!factory) throw new Error('This Foreman has no software factory.')
    return factory
  }

  private requireOn(): void {
    if (!this.deps.state().settings.flows) throw new Error(FACTORY_OFF)
  }

  /** `<app>` or `<app>/<n>`, by id, as the methods take a target. */
  private ref(appId: string, orderId?: string): string {
    if (orderId === undefined) return appId
    const order = this.factory().orders(appId).find((o) => o.id === orderId)
    if (!order) throw new Error('That work order is gone.')
    return `${appId}/${order.seq}`
  }

  private say(): void {
    this.told = Date.now()
    this.deps.changed()
  }

  /** Output lines arrive by the hundred (an image being built): told at most twice a second. */
  private output(chunk: string): void {
    const last = chunk.split(/\r?\n/).filter((l) => l.trim()).pop()
    if (!last) return
    this.line = last.trim().slice(0, 200)
    if (Date.now() - this.told >= 500) this.say()
  }

  async act(action: FactoryAction): Promise<FactoryActionResult> {
    try {
      const done = await this.run(action)
      return { ok: true, ...done }
    } catch (err) {
      return { ok: false, message: message(err), ...(await this.refusal(action).catch(() => ({ refusal: 'refused' as const }))) }
    } finally {
      // Some changes announce themselves (the service's); a key, an opt-in or a default don't.
      this.say()
    }
  }

  /** Why it was refused, where the screen has words of its own: read after the refusal, never instead of its checks. */
  private async refusal(action: FactoryAction): Promise<{ refusal: FactoryRefusal; hash?: string }> {
    if (action.kind === 'approve') {
      const factory = this.factory()
      const now = action.orderId === undefined ? factory.appPacket(action.appId).hash : factory.orderPacket(action.orderId).hash
      if (now !== action.hash) return { refusal: 'packet-changed', hash: now }
    }
    if (action.kind === 'publish') {
      // First, whatever else is true by now: the push is recorded before the pull request is opened, so a record of this plan
      // without a link is a branch that went out.
      const app = this.factory().app(action.appId)
      const order = this.factory().orders(action.appId).find((o) => o.id === action.orderId)
      const pushed = app && order ? this.deps.records.published(app.id, factoryBranch(app.name, order.seq)) : undefined
      if (pushed && !pushed.url && pushed.planHash === action.planHash) return { refusal: 'pushed' }
      if (this.factory().stationRunning(action.appId)) return { refusal: 'station-running' }
      const view = await this.publishView({ appId: action.appId, orderId: action.orderId })
      if (view.plan && view.plan.hash !== action.planHash) return { refusal: 'plan-changed', hash: view.plan.hash }
      const account = view.publishing.account
      if (account && !view.accounts.some((a) => a.active && a.login.toLowerCase() === account.toLowerCase())) return { refusal: 'gh-account' }
    }
    return { refusal: 'refused' }
  }

  private async run(action: FactoryAction): Promise<{ text: string; appId?: string; url?: string }> {
    const text = async (method: string, params: Record<string, unknown>): Promise<{ text: string }> => ({ text: (await this.call<{ text: string }>(method, params)).text })
    switch (action.kind) {
      case 'create': {
        const { kind: _, ...input } = action
        const made = await this.call<{ id: string; text: string }>('factory-new', { ...input })
        return { text: made.text, appId: made.id }
      }
      case 'adopt': {
        const { kind: _, ...input } = action
        const made = await this.call<{ id: string; text: string }>('factory-adopt', { ...input })
        return { text: made.text, appId: made.id }
      }
      case 'profile-confirm':
        if (!HASH.test(action.hash)) throw new Error('Confirm takes the full hash of the profile you read.')
        return text('factory-profile', { app: action.appId, toml: action.toml, confirm: action.hash })
      case 'baseline':
        return text('factory-baseline', { app: action.appId, run: true })
      case 'quarantine':
        return text('factory-quarantine', { app: action.appId, tests: action.tests, reopenWhen: action.reopenWhen })
      case 'request':
        return text('factory-request', { app: action.appId, request: action.request })
      case 'answer':
        return text('factory-answer', { app: action.appId, acceptRecommended: true, answers: action.answers })
      case 'approve':
        if (!HASH.test(action.hash)) throw new Error('Approve takes the full hash of the packet you read.')
        return text('factory-approve', { target: this.ref(action.appId, action.orderId), packet: action.hash })
      case 'send-back':
        return text('factory-send-back', { target: this.ref(action.appId, action.orderId), note: action.note })
      case 'pause':
        return text('factory-pause', { target: this.ref(action.appId, action.orderId) })
      case 'resume':
        return text('factory-resume', { target: this.ref(action.appId, action.orderId) })
      case 'discard':
        return text('factory-discard', { order: this.ref(action.appId, action.orderId), reopenWhen: action.reopenWhen })
      case 'order-add':
        return text('factory-order-add', { app: action.appId, requirement: action.requirement })
      case 'budget':
        return text('factory-budget', { target: this.ref(action.appId, action.orderId), ...(action.turns !== undefined ? { turns: action.turns } : {}), ...(action.usd !== undefined ? { usd: action.usd } : {}) })
      case 'halt':
        return text('factory-halt', { reason: action.reason })
      case 'unhalt':
        return text('factory-unhalt', {})
      case 'runner':
        return text('factory-runner-set', { ...(action.appId ? { app: action.appId } : {}), runner: action.runner, acceptNoSandbox: action.acceptNoSandbox === true })
      case 'wsl-setup':
        return this.setupWsl()
      case 'check':
        await this.check()
        if (this.error) throw new Error(this.error)
        return { text: '' }
      case 'key-set': {
        // The demo calls no model and sends nothing out: a real token pasted there would only be kept in its data folder.
        if (this.deps.demo()) throw new Error('The demo keeps no token: it calls no model and nothing leaves it.')
        const api = action.capUsd !== undefined
        await this.call('factory-key-set', { key: action.key, ...(api ? { api: true, capUsd: action.capUsd } : {}) })
        // Not the CLI's sentence: it names the key's last characters, and no part of the key comes back to the window.
        return { text: api ? 'Saved the factory’s API key.' : 'Saved the factory’s Claude subscription token.' }
      }
      case 'key-clear':
        return text('factory-key-clear', {})
      case 'publishing-on': {
        if (!action.create) return text('factory-publishing-on', { app: action.appId, repo: action.repo, account: action.account })
        this.requireOn()
        const publishing = this.deps.parts().factoryPublishing
        if (!publishing) throw new Error('This Foreman cannot publish.')
        const app = this.factory().app(action.appId)
        if (!app) throw new Error('That factory app is gone.')
        await publishing.createRepo(app, action.repo.trim(), action.account.trim())
        return { text: `Created ${action.repo}, pushed main and turned publishing on for ${app.name}.` }
      }
      case 'publishing-off':
        return text('factory-publishing-off', { app: action.appId })
      case 'publish': {
        const done = await this.call<FactoryPublishResult>('factory-publish', { order: this.ref(action.appId, action.orderId), plan: action.planHash })
        // A plan with blockers comes back without a push.
        if (!done.published) throw new Error(done.text)
        return { text: done.text, url: done.published.url }
      }
      case 'ci-receipt':
        return text('factory-ci-receipt', { order: this.ref(action.appId, action.orderId) })
      case 'gh-switch':
        this.requireOn()
        if (!this.deps.parts().factoryPublishing) throw new Error('This Foreman cannot publish.')
        await this.deps.switchAccount(action.account)
        return { text: `gh’s active account is now ${action.account}.` }
    }
    throw new Error('Unknown factory action')
  }

  private async setupWsl(): Promise<{ text: string }> {
    if (this.wsl.running) throw new Error('WSL is already being set up.')
    this.wsl = { running: true, steps: [] }
    this.say()
    try {
      const done = await this.call<{ text: string; steps?: FactoryCheckItem[] }>('factory-runner-wsl-setup', {}, { progress: (line) => this.output(line) })
      this.wsl = { running: false, steps: done.steps ?? [] }
      return { text: done.text }
    } finally {
      this.wsl = { ...this.wsl, running: false }
      this.line = undefined
    }
  }

  private used(): FactoryRunner[] {
    const factory = this.factory()
    const apps = factory.apps()
    const runners = apps.length ? apps.map((a) => factory.runnerOf(a.id)) : [factory.defaultRunner()]
    return this.deps.parts().factoryRunners ? [...new Set(runners)] : ['docker']
  }

  /** The doctor, one run at a time: a second press waits for the first. Its checks are kept as they arrive. */
  private check(): Promise<void> {
    this.checking ??= (async () => {
      this.items = []
      this.error = undefined
      this.line = undefined
      this.say()
      try {
        const done = await this.call<{ items: FactoryCheckItem[] }>(
          'factory-doctor',
          {},
          {
            progress: (line) => this.output(line),
            onItem: (item) => {
              this.items = [...this.items, item]
              this.say()
            }
          }
        )
        this.items = done.items
        this.checkedAt = new Date().toISOString()
        if (done.items.every((i) => i.status !== 'problem')) this.deps.db().putFactorySetting(SETUP_DONE, true)
      } catch (err) {
        this.error = message(err)
      }
    })().finally(() => {
      this.checking = null
      this.line = undefined
      this.say()
    })
    return this.checking
  }

  private async passed(runners: FactoryRunner[]): Promise<{ passed: boolean; at?: string }> {
    const { factorySandbox: sandbox, factoryRunners } = this.deps.parts()
    let at: string | undefined
    for (const runner of runners) {
      if (runner === 'docker') {
        const pass = sandbox?.pass()
        // `ready` asks Docker who it is, so only once something has passed.
        if (!pass || (await sandbox?.ready()) !== null) return { passed: false }
        at = pass.at
      } else {
        const when = factoryRunners?.passedAt(runner)
        if (!when) return { passed: false }
        at = when
      }
    }
    return { passed: true, ...(at ? { at } : {}) }
  }

  async setup(): Promise<FactorySetupStatus> {
    const factory = this.factory()
    const key = this.deps.parts().factoryKey?.get()
    const runners = this.used()
    const unavailable = RUNNER_REFUSED_HERE('wsl', this.deps.platform ?? process.platform)
    const state = await this.passed(runners).catch(() => ({ passed: false }) as { passed: boolean; at?: string })
    return {
      flows: Boolean(this.deps.state().settings.flows),
      demo: this.deps.demo(),
      // A check that passed, from this page or Foreman's own at start, finishes setup as well as one run here.
      done: this.deps.db().factorySetting(SETUP_DONE) === true || factory.apps().length > 0 || state.passed,
      defaultRunner: factory.defaultRunner(),
      ...(unavailable ? { wslUnavailable: unavailable } : {}),
      ...(key ? { key: { mode: key.mode ?? 'api', setAt: key.setAt, ...((key.mode ?? 'api') === 'api' ? { capUsd: key.monthlyCapCents / 100 } : {}) } } : {}),
      check: {
        running: this.checking !== null,
        runners,
        items: this.items,
        passed: this.checking === null && state.passed,
        ...(state.at ?? this.checkedAt ? { at: state.at ?? this.checkedAt } : {}),
        ...(this.line ? { line: this.line } : {}),
        ...(this.error ? { error: this.error } : {})
      },
      wsl: this.wsl
    }
  }

  /** A folder and a plan as an app would be started from them: the service's own checks, and the plan's first lines. */
  async inspect(input: { folder?: string; plan?: string }): Promise<FactoryInspection> {
    const out: FactoryInspection = {}
    const plan = input.plan?.trim()
    const folder = input.folder?.trim()
    if (folder) {
      try {
        if (!path.isAbsolute(folder)) throw new Error('The folder must be an absolute path.')
        if (/[,\r\n]/.test(folder)) throw new Error('The folder’s path can’t contain a comma or a line break.')
        const resolved = path.resolve(folder)
        const exists = await checkFolder(resolved, plan ? path.resolve(plan) : undefined)
        const taken = this.deps.db().factoryAppByFolder(folderKey(resolved))
        if (taken) throw new Error(`${resolved} is already the factory app ${taken.name}.`)
        out.folder = { state: exists ? 'empty' : 'missing' }
      } catch (err) {
        const entries = await folderExtras(path.resolve(folder), plan ? path.resolve(plan) : undefined).catch(() => [] as string[])
        out.folder = { state: 'refused', message: message(err), ...(entries.length ? { entries } : {}) }
      }
    }
    if (plan) {
      try {
        if (!path.isAbsolute(plan)) throw new Error('The plan must be an absolute path.')
        const { bytes, text } = await readPlan(path.resolve(plan))
        const lines = text.replace(/\r?\n$/, '').split(/\r?\n/)
        out.plan = { ok: true, bytes: bytes.length, lines: lines.length, head: lines.slice(0, PLAN_HEAD_LINES).join('\n') }
      } catch (err) {
        out.plan = { ok: false, message: message(err) }
      }
    }
    return out
  }

  /** A profile's problems, hash and unprotected guards, as `foreman factory profile` would read it. It saves nothing. */
  async profileCheck(input: { appId: string; toml: string }): Promise<FactoryProfileCheck> {
    this.requireOn()
    const factory = this.factory()
    const parsed = parseRepoProfile(input.toml)
    if (!parsed.profile) return { problems: parsed.problems, unprotected: [] }
    const guards = factory.guardsOf(input.appId)
    return { hash: profileFingerprint(parsed.profile), problems: [], unprotected: guards ? unprotectedGuards(parsed.profile, guards, guards.files) : [] }
  }

  /** The opt-in and the dry run of exactly what Push would do. It pushes nothing. */
  async publishView(input: { appId: string; orderId: string }): Promise<FactoryPublishView> {
    this.requireOn()
    const factory = this.factory()
    const app = factory.app(input.appId)
    const order = factory.orders(input.appId).find((o) => o.id === input.orderId)
    if (!app || !order) throw new Error('That work order is gone.')
    const record = this.deps.records.record(app.id)
    const armed = record ? this.deps.records.armedNow(app.id) : undefined
    const branch = factoryBranch(app.name, order.seq)
    const published = this.deps.records.published(app.id, branch)
    const view: FactoryPublishView = {
      publishing: { on: armed?.armed === true, ...(record ? { repo: record.repo, account: record.account } : {}), ...(armed && !armed.armed ? { why: armed.why } : {}) },
      accounts: this.deps.demo() ? (record ? [{ login: record.account, active: true }] : []) : await this.deps.githubAccounts().catch(() => []),
      ...(app.setup ? { firstCommit: app.setup.commit } : {}),
      blockers: [],
      stationRunning: factory.stationRunning(app.id),
      ...(published ? { published: { head: published.head, at: published.at, ...(published.url ? { url: published.url } : {}) } } : {})
    }
    if (ORDER_STATIONS.indexOf(order.position.station) < ORDER_STATIONS.indexOf('pull-request')) return view
    // The dry run is `foreman factory publish --dry-run`, which only reads the opt-in from publishing.
    const parts = this.deps.parts()
    const host = { ...parts, factoryPublishing: this.deps.records, state: () => this.deps.state() } as unknown as CliHost
    const ctx: CliContext = { request: undefined as never, caller: undefined, signal: undefined, progress: () => undefined, window: true }
    const run = (await METHODS['factory-publish'].handle(host, { order: `${app.id}/${order.seq}`, dryRun: true }, ctx)) as FactoryPublishResult
    view.blockers = run.blockers
    if (run.plan && run.hash) {
      const p = run.plan
      view.plan = { hash: run.hash, repo: p.repo, account: p.account, branch: p.branch, commit: p.commit, base: p.pr.base, title: p.pr.title, body: p.pr.body, files: run.files ?? [], isNew: !published }
    }
    return view
  }
}
