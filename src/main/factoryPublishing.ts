// Publishing to the app's own GitHub repository (docs/research/software-factory-impl-2.md §4.7, decision 2026-12-23).
// Foreman's host process publishes, never the container, and never merges. The owner opts in per app with a repository and a
// gh account (`factory publishing on`); a push goes from a bare mirror Foreman owns in its data folder, carries exactly the
// verified sha, goes only to a `factory/*` branch, and runs as the named gh account. Nothing in the app folder's `.git`
// shapes the push: AppGit.mirrorCommit fetches only the commit's objects into the mirror, and the push runs from the mirror
// with an empty hooks folder and no fsmonitor. (git still parses the folder's config while it reads those objects; the
// hardened options outrank what it could set, and no hook runs for a read.)
// Only a few commands can run, and `run` refuses anything else: `git push` to a `factory/*` branch, `gh pr create` and
// `gh pr view`, `gh pr edit --body-file` (to bring a republished pull request's body up to date), and, for a repository the Factory screen creates, `gh repo view`, `gh repo create --private` and the one
// `git push` that creates its `main`. Each in exactly the shape publishing builds.
import { execFile } from 'node:child_process'
import path from 'node:path'
import type { FactoryApp } from '../shared/factory'
import { factoryBranch, isGithubLogin, isRefSafe, parseUpstream, publishPlanText, type PublishPlan } from '../shared/factoryPublish'
import { linksIn } from '../shared/factoryVerify'
import type { ForemanDb } from './db'
import { sha256Hex } from './factory'
import { hardenedGitEnv, hardenedGitOptions } from './factoryPublish'
import { tokenRule } from '../shared/factorySecrets'
import { appGitDir, createAppGit } from './factoryStations/appGit'
import { ghActiveAccountAsync, githubEnvAsync } from './github'

export const HALTED_KEY = 'halted'
export const publishingKey = (appId: string): string => `publishing:${appId}`
export const publishedKey = (appId: string, branch: string): string => `published:${appId}:${branch}`

/** What `factory publishing on` stores. `armed` is kept for the stations' kit; the real test is `armedNow`. */
export interface PublishingRecord {
  repo: string
  account: string
  armed: boolean
  armedAt?: string
}
/** What was pushed for a branch, the next push's lease. `url` is the draft pull request, once it exists. */
export interface PublishedRecord {
  head: string
  planHash: string
  at: string
  url?: string
}

export interface ExecResult {
  code: number
  stdout: string
  stderr: string
}
export type Exec = (command: 'git' | 'gh', args: string[], o: { cwd: string; env: Record<string, string>; stdin?: string; signal?: AbortSignal }) => Promise<ExecResult>

const defaultExec: Exec = (command, args, o) =>
  new Promise((resolve, reject) => {
    // Never a shell: the arguments reach the program as they are.
    const child = execFile(command, args, { cwd: o.cwd, env: o.env, windowsHide: true, timeout: 120_000, maxBuffer: 16 * 1024 * 1024, shell: false, encoding: 'utf8', signal: o.signal }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout, stderr })
      const code = (err as { code?: unknown }).code
      if (typeof code === 'number') return resolve({ code, stdout, stderr })
      reject(new Error(`${command} could not run: ${err.message}`))
    })
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(o.stdin ?? '')
  })

export interface PublishingDeps {
  db(): ForemanDb
  dataDir: string
  exec?: Exec
  // The environment of the named gh account (its token and gh's credential helper). Default githubEnvAsync.
  githubEnv?: (account: string) => Promise<Record<string, string>>
  // gh's active account right now, asked fresh. Default ghActiveAccountAsync.
  activeAccount?: () => Promise<string | undefined>
  // The URL pushed to. Tests give a local bare repository; the default is https://github.com/<repo>.git.
  remoteUrl?: (plan: PublishPlan) => string
  // The URL a new repository's `main` is pushed to. The default is https://github.com/<repo>.git.
  newRepoUrl?: (repo: string) => string
  now?: () => number
}

const BRANCH = /^factory\/[a-z0-9][a-z0-9-]*$/
const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/
const PR_URL_ONLY = new RegExp(`^${PR_URL.source}$`)
const VIEW_FIELDS = 'headRefOid,mergeCommit,statusCheckRollup,state,url'

/** The `gh pr create` publishing runs, argument for argument: a draft, with the body on standard input. */
export function prCreateArgs(pr: { repo: string; base: string; head: string; title: string }): string[] {
  return ['pr', 'create', '--repo', pr.repo, '--base', pr.base, '--head', pr.head, '--title', pr.title, '--body-file', '-', '--draft']
}

/** The text with every token in it replaced by `***`, trimmed: what gh and git say can go into an error. */
const redact = (text: string, secrets: readonly string[]): string => secrets.reduce((acc, t) => acc.split(t).join('***'), text).trim()

/** The only git a publish may run: a push of one sha to one factory branch, with hooks off, `--no-verify` and a lease. */
export function allowedPush(args: readonly string[]): boolean {
  const at = args.indexOf('push')
  if (at < 0) return false
  const before = args.slice(0, at)
  if (before.some((a) => !(a === '-c' || a.startsWith('core.hooksPath=') || a === 'core.fsmonitor=false' || a === '--no-replace-objects' || a.startsWith('--git-dir=')))) return false
  const rest = args.slice(at + 1)
  if (rest.length !== 5 || rest[0] !== '--no-verify' || rest[1] !== '--porcelain') return false
  const lease = /^--force-with-lease=refs\/heads\/(factory\/[a-z0-9][a-z0-9-]*):([0-9a-f]{40})?$/.exec(rest[2])
  const spec = /^([0-9a-f]{40}):refs\/heads\/(factory\/[a-z0-9][a-z0-9-]*)$/.exec(rest[4])
  return !!lease && !!spec && lease[1] === spec[2] && !rest[3].startsWith('-')
}
/** The options a push may have before the subcommand. */
const hardPushPrefix = (args: readonly string[]): boolean => args.every((a) => a === '-c' || a.startsWith('core.hooksPath=') || a === 'core.fsmonitor=false' || a === '--no-replace-objects' || a.startsWith('--git-dir='))

/**
 * The one push to `main`: of one sha into a repository publishing has just created, with an empty lease, so it can only
 * create the branch and never move one that is there.
 */
export function allowedFirstPush(args: readonly string[]): boolean {
  const at = args.indexOf('push')
  if (at < 0 || !hardPushPrefix(args.slice(0, at))) return false
  const rest = args.slice(at + 1)
  return (
    rest.length === 5 &&
    rest[0] === '--no-verify' &&
    rest[1] === '--porcelain' &&
    rest[2] === '--force-with-lease=refs/heads/main:' &&
    !rest[3].startsWith('-') &&
    /^[0-9a-f]{40}:refs\/heads\/main$/.test(rest[4])
  )
}

const REPO_VIEW_FIELDS = 'isEmpty,visibility'
export const repoViewArgs = (repo: string): string[] => ['repo', 'view', repo, '--json', REPO_VIEW_FIELDS]
export const repoCreateArgs = (repo: string): string[] => ['repo', 'create', repo, '--private']

/**
 * `gh pr create --draft` with the body on standard input, `gh pr view --json` of one pull request, or `gh pr edit` of its
 * body alone: no other gh command, and only in the shape publishing builds. The repository, base and factory branch are checked, and the title can't start
 * with a dash, so no value can be read as an option.
 */
export function allowedGh(args: readonly string[]): boolean {
  const same = (shape: readonly string[]): boolean => args.length === shape.length && shape.every((a, i) => args[i] === a)
  if (args[0] === 'repo') {
    const repo = args[2] ?? ''
    return !!parseUpstream(repo) && !repo.startsWith('-') && (same(repoViewArgs(repo)) || same(repoCreateArgs(repo)))
  }
  if (args[0] !== 'pr') return false
  if (args[1] === 'create') {
    const [repo, base, head, title] = [args[3] ?? '', args[5] ?? '', args[7] ?? '', args[9] ?? '']
    const shape = prCreateArgs({ repo, base, head, title })
    if (args.length !== shape.length || args.some((a, i) => a !== shape[i])) return false
    return !!parseUpstream(repo) && isRefSafe(base) && BRANCH.test(head) && isRefSafe(head) && base !== head && title.trim() !== '' && !title.startsWith('-')
  }
  if (args[1] === 'edit') return args.length === 7 && PR_URL_ONLY.test(args[2]) && args[3] === '--repo' && !!parseUpstream(args[4]) && args[5] === '--body-file' && args[6] === '-'
  if (args[1] === 'view') return args.length === 7 && PR_URL_ONLY.test(args[2]) && args[3] === '--repo' && !!parseUpstream(args[4]) && args[5] === '--json' && args[6] === VIEW_FIELDS
  return false
}

export interface CiReceipt {
  head: string
  mergeSha?: string
  state?: string
  url?: string
  runs: { id: number; job: string; conclusion: string }[]
}

export class FactoryPublishing {
  private readonly exec: Exec
  private readonly queue = new Map<string, Promise<unknown>>()

  constructor(private readonly deps: PublishingDeps) {
    this.exec = deps.exec ?? defaultExec
  }

  private get db(): ForemanDb {
    return this.deps.db()
  }

  private iso(): string {
    return new Date(this.deps.now?.() ?? Date.now()).toISOString()
  }

  // ---- the opt-in ----

  record(appId: string): PublishingRecord | undefined {
    const s = this.db.factorySetting<Partial<PublishingRecord> | null>(publishingKey(appId))
    if (!s || typeof s.repo !== 'string' || typeof s.account !== 'string') return undefined
    return { repo: s.repo, account: s.account, armed: s.armed === true, ...(typeof s.armedAt === 'string' ? { armedAt: s.armedAt } : {}) }
  }

  /** Why the factory is halted, or null. */
  halted(): string | null {
    const s = this.db.factorySetting<{ reason?: unknown } | null>(HALTED_KEY)
    if (s === undefined || s === null) return null
    return typeof s === 'object' && typeof s.reason === 'string' ? s.reason : ''
  }

  /** Armed is derived: opted in, not halted now, and no halt since the opt-in. */
  armedNow(appId: string): { armed: true } | { armed: false; why: string } {
    const r = this.record(appId)
    if (!r) return { armed: false, why: 'Publishing is not turned on for this app: run `foreman factory publishing on <app> --repo <owner/name> --account <login>`.' }
    if (!r.armedAt) return { armed: false, why: 'Publishing is turned off for this app.' }
    const halted = this.halted()
    if (halted !== null) return { armed: false, why: `The factory is halted${halted ? `: ${halted}` : ''}.` }
    if (this.haltedSince(appId, r.armedAt)) return { armed: false, why: 'The kill switch was used after publishing was turned on, which turns it off. Run `foreman factory publishing on` again.' }
    return { armed: true }
  }

  /**
   * Whether a halt came at or after the opt-in: that disarms the app, even once the factory is unhalted (which clears the
   * stored switch). Each live app has a `halted` event for every halt, so the app's own record outlives `unhalt`.
   */
  private haltedSince(appId: string, armedAt: string): boolean {
    const since = Date.parse(armedAt)
    const halt = this.db.factorySetting<{ at?: unknown } | null>(HALTED_KEY)
    if (halt && typeof halt.at === 'string' && Date.parse(halt.at) >= since) return true
    return this.db.factoryEvents(appId, { orderId: null }).some((e) => e.kind === 'halted' && Date.parse(e.at) >= since)
  }

  optIn(app: FactoryApp, repo: string, account: string): PublishingRecord {
    if (!parseUpstream(repo)) throw new Error(`"${repo}" is not a repository in the form owner/name.`)
    if (!isGithubLogin(account)) throw new Error(`"${account}" is not a GitHub login.`)
    const rec: PublishingRecord = { repo, account, armed: true, armedAt: this.iso() }
    this.db.putFactorySetting(publishingKey(app.id), rec)
    return rec
  }

  optOut(app: FactoryApp): PublishingRecord | undefined {
    const r = this.record(app.id)
    if (!r) return undefined
    const off: PublishingRecord = { repo: r.repo, account: r.account, armed: false }
    this.db.putFactorySetting(publishingKey(app.id), off)
    return off
  }

  published(appId: string, branch: string): PublishedRecord | undefined {
    const s = this.db.factorySetting<Partial<PublishedRecord> | null>(publishedKey(appId, branch))
    return s && typeof s.head === 'string' ? { head: s.head, planHash: String(s.planHash ?? ''), at: String(s.at ?? ''), ...(typeof s.url === 'string' ? { url: s.url } : {}) } : undefined
  }

  // ---- publishing ----

  private run(command: 'git' | 'gh', args: string[], o: Parameters<Exec>[2]): Promise<ExecResult> {
    // Every command passes here, and only these may run (D36): there is no way to close, edit or call the API.
    if (command === 'git' ? !allowedPush(args) && !allowedFirstPush(args) : !allowedGh(args)) return Promise.reject(new Error(`${command} ${args[0] ?? ''} is not one of the commands publishing may run.`))
    return this.exec(command, args, o)
  }

  private serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prior = this.queue.get(key) ?? Promise.resolve()
    const next = prior.then(fn, fn)
    const tail = next.then(
      () => undefined,
      () => undefined
    )
    this.queue.set(key, tail)
    void tail.then(() => {
      if (this.queue.get(key) === tail) this.queue.delete(key)
    })
    return next
  }

  /** The named account's environment, after checking gh's active account is that account. Never the active one by default. */
  private async accountEnv(account: string): Promise<Record<string, string>> {
    const active = await (this.deps.activeAccount ?? (() => ghActiveAccountAsync(true)))()
    if (!active) throw new Error(`gh is not signed in, so ${account} can't be checked as its active account. Run \`gh auth login\`.`)
    if (active.toLowerCase() !== account.toLowerCase()) {
      throw new Error(`gh's active account is ${active}, but this app publishes as ${account}. Foreman won't use another account: run \`gh auth switch --user ${account}\`.`)
    }
    try {
      return await (this.deps.githubEnv ?? githubEnvAsync)(account)
    } catch (err) {
      throw new Error(`The gh account ${account} can't be used: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /**
   * Refuses a plan whose work order was taken over or discarded: the factory never pushes its branch again (§4.6). And, for an
   * adopted repository, one whose commit is no longer the order's verified one: a refresh while this ran made it stale.
   */
  private notTakenOver(app: FactoryApp, plan: PublishPlan): void {
    const order = this.db.factoryOrders(plan.appId).find((o) => factoryBranch(app.name, o.seq) === plan.branch)
    if (order?.discarded) throw new Error(`Work order ${order.seq} was taken over or discarded, so the factory doesn’t push ${plan.branch}; nothing was published.`)
    if (plan.verifiedBase && order && order.verifiedCommit !== plan.commit) throw new Error(`Work order ${order.seq} was refreshed or built again since this plan was made, so ${plan.commit.slice(0, 12)} is no longer what was verified; nothing was published.`)
  }

  private mirrorOf(appId: string): string {
    return path.join(this.deps.dataDir, 'factory', 'mirrors', `${appId.replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'app'}.git`)
  }

  private recheck(appId: string): PublishingRecord {
    const a = this.armedNow(appId)
    if (!a.armed) throw new Error(a.why)
    return this.record(appId) as PublishingRecord
  }

  /** Pushes the plan's verified sha and opens the draft pull request. Refuses, with its reason, rather than do less than the plan says. */
  publish(plan: PublishPlan, hash: string, signal?: AbortSignal): Promise<{ url: string; head: string }> {
    return this.serial(plan.appId, () => this.publishNow(plan, hash, signal))
  }

  private async publishNow(plan: PublishPlan, hash: string, signal?: AbortSignal): Promise<{ url: string; head: string }> {
    const rec = this.recheck(plan.appId)
    if (sha256Hex(publishPlanText(plan)) !== hash) throw new Error('The plan does not match its hash, so nothing was published.')
    if (plan.repo.toLowerCase() !== rec.repo.toLowerCase() || plan.account.toLowerCase() !== rec.account.toLowerCase()) {
      throw new Error(`The plan is for ${plan.repo} as ${plan.account}, which isn't what this app opted in to (${rec.repo} as ${rec.account}).`)
    }
    if (!BRANCH.test(plan.branch) || !isRefSafe(plan.branch) || plan.pr.base === plan.branch || plan.pr.head !== plan.branch) throw new Error(`The branch ${plan.branch} must be under factory/ and isn't the base.`)
    if (!/^[0-9a-f]{40}$/.test(plan.commit) || plan.refspec !== `${plan.commit}:refs/heads/${plan.branch}`) throw new Error('The plan does not push exactly the verified commit to its branch.')
    // The hash only says the plan is the one it was made as. What it runs is checked against the opt-in here, so no plan
    // can push to another remote or hand gh another repository, branch or option.
    if (plan.remoteUrl !== `https://github.com/${rec.repo}.git`) throw new Error(`The plan pushes to ${plan.remoteUrl}, not to ${rec.repo} on GitHub, so nothing was published.`)
    if (plan.pr.repo !== plan.repo || !allowedGh(plan.pr.args) || plan.pr.args.join('\n') !== prCreateArgs(plan.pr).join('\n')) {
      throw new Error('The plan’s pull request is not one publishing opens (a draft in the opted-in repository, from its factory branch, with a title that is not an option), so nothing was published.')
    }
    // A pull request never carries a secret: the commits were scanned at Verify, and its words are scanned here.
    if (tokenRule(plan.pr.title) || tokenRule(plan.pr.body)) throw new Error('The pull request’s title or body holds what looks like a secret (a token of a real shape), so nothing was published. Send the work order back with what to take out.')
    const prior = this.published(plan.appId, plan.branch)
    if (prior?.url && prior.head === plan.commit && (!plan.verifiedBase || prior.planHash === hash)) return { url: prior.url, head: prior.head }
    const app = this.db.factoryApps().find((a) => a.id === plan.appId)
    if (!app) throw new Error('That factory app is gone.')
    this.notTakenOver(app, plan)

    const ghEnv = await this.accountEnv(plan.account)
    const secrets = [ghEnv.GH_TOKEN, ghEnv.GITHUB_TOKEN].filter((t): t is string => !!t)
    const clean = (s: string): string => redact(s, secrets)
    const env = { ...hardenedGitEnv(), ...ghEnv, GIT_TERMINAL_PROMPT: '0' }

    // No link or submodule goes out, whatever the stations before let through (the same rule as Build's, Verify's and Pull
    // request's). Checked here on the verified commit's diff against the work order's baseline (the whole tree when no order
    // names it), before anything is mirrored or pushed.
    // From Foreman's own git directory for the app, by object and sha: the app folder is never opened here.
    const appGit = createAppGit(app.folder, appGitDir(this.deps.dataDir, app.id), this.deps.dataDir)
    const baseline = this.db.factoryOrders(plan.appId).find((o) => o.verifiedCommit === plan.commit)?.baseline?.commit
    let links: string[]
    try {
      const tree = await appGit.lsTree(plan.commit)
      links = linksIn(tree, baseline ? await appGit.diffNames(baseline, plan.commit) : tree.map((e) => e.path))
    } catch (e) {
      throw new Error(`The verified commit could not be checked for links, so nothing was published: ${e instanceof Error ? e.message : String(e)}`)
    }
    if (links.length) throw new Error(`The verified commit holds a link or submodule (${links.slice(0, 5).join(', ')}), which can point outside any folder it is checked out into, so it is not published.`)

    // The commit goes into a bare repository Foreman made; nothing but objects comes out of the app folder.
    const mirror = this.mirrorOf(plan.appId)
    await appGit.mirrorCommit(plan.commit, mirror)

    // The kill switch, once more, right before anything leaves this computer, and the order still the factory's: a take-over
    // while this ran (the service's queue isn't this one) stops the push.
    this.recheck(plan.appId)
    this.notTakenOver(app, plan)
    if (signal?.aborted) throw new Error('Publishing was stopped before the push.')
    const remote = this.deps.remoteUrl ? this.deps.remoteUrl(plan) : plan.remoteUrl
    const lease = prior?.head ?? ''
    const push = [...hardenedGitOptions(), `--git-dir=${mirror}`, 'push', '--no-verify', '--porcelain', `--force-with-lease=refs/heads/${plan.branch}:${lease}`, remote, plan.refspec]
    const pushed = await this.run('git', push, { cwd: mirror, env, ...(signal ? { signal } : {}) })
    if (pushed.code !== 0) throw new Error(`The push to ${plan.repo} failed: ${clean(pushed.stderr || pushed.stdout) || `exit ${pushed.code}`}`)
    // Until an adopted repository's body is brought up to date, the record keeps the old plan's hash, so publishing again retries.
    const record: PublishedRecord = { head: plan.commit, planHash: prior?.url && plan.verifiedBase ? prior.planHash : hash, at: this.iso(), ...(prior?.url ? { url: prior.url } : {}) }
    this.db.putFactorySetting(publishedKey(plan.appId, plan.branch), record)

    if (prior?.url && !plan.verifiedBase) return { url: prior.url, head: plan.commit }
    if (prior?.url) {
      // An adopted repository's body says which commit was verified and on what, so a new push brings it up to date.
      this.recheck(plan.appId)
      const edited = await this.run('gh', ['pr', 'edit', prior.url, '--repo', plan.repo, '--body-file', '-'], { cwd: mirror, env, stdin: plan.pr.body, ...(signal ? { signal } : {}) })
      if (edited.code !== 0) throw new Error(`The branch ${plan.branch} was pushed, but the pull request's body could not be updated: ${clean(edited.stderr || edited.stdout) || `exit ${edited.code}`}. Publish again to retry.`)
      this.db.putFactorySetting(publishedKey(plan.appId, plan.branch), { ...record, planHash: hash })
      return { url: prior.url, head: plan.commit }
    }
    // And again before the pull request: a halt during the push stops the rest.
    this.recheck(plan.appId)
    if (signal?.aborted) throw new Error(`The branch ${plan.branch} was pushed, but publishing was stopped before the draft pull request was opened. Publish again to open it.`)
    const made = await this.run('gh', plan.pr.args, { cwd: mirror, env, stdin: plan.pr.body, ...(signal ? { signal } : {}) })
    const url = PR_URL.exec(made.stdout)?.[0]
    if (made.code !== 0 || !url) {
      throw new Error(`The branch ${plan.branch} was pushed, but the draft pull request could not be opened: ${clean(made.stderr || made.stdout) || `exit ${made.code}`}. Publish again to retry.`)
    }
    this.db.putFactorySetting(publishedKey(plan.appId, plan.branch), { ...record, url })
    return { url, head: plan.commit }
  }

  /**
   * Creates the app's repository, private, pushes Setup's first commit to it as `main` (so a pull request has a base) and
   * turns publishing on. The Factory screen's, behind its confirmation. A repository that is already there is used only
   * when it is empty (an earlier try that stopped before the push).
   */
  createRepo(app: FactoryApp, repo: string, account: string): Promise<PublishingRecord> {
    return this.serial(app.id, () => this.createRepoNow(app, repo, account))
  }

  private async createRepoNow(app: FactoryApp, repo: string, account: string): Promise<PublishingRecord> {
    if (!parseUpstream(repo)) throw new Error(`"${repo}" is not a repository in the form owner/name.`)
    if (!isGithubLogin(account)) throw new Error(`"${account}" is not a GitHub login.`)
    const commit = app.setup?.commit
    if (!commit || !/^[0-9a-f]{40}$/.test(commit)) throw new Error(`Setup hasn't finished for ${app.name}, so there is no first commit to push as main.`)
    const halted = (): void => {
      const why = this.halted()
      if (why !== null) throw new Error(`The factory is halted${why ? `: ${why}` : ''}.`)
    }
    halted()
    const ghEnv = await this.accountEnv(account)
    const secrets = [ghEnv.GH_TOKEN, ghEnv.GITHUB_TOKEN].filter((t): t is string => !!t)
    const clean = (s: string): string => redact(s, secrets)
    const env = { ...hardenedGitEnv(), ...ghEnv, GIT_TERMINAL_PROMPT: '0' }

    const appGit = createAppGit(app.folder, appGitDir(this.deps.dataDir, app.id), this.deps.dataDir)
    let links: string[]
    try {
      const tree = await appGit.lsTree(commit)
      links = linksIn(tree, tree.map((e) => e.path))
    } catch (e) {
      throw new Error(`The first commit could not be checked for links, so nothing was created: ${e instanceof Error ? e.message : String(e)}`)
    }
    if (links.length) throw new Error(`The first commit holds a link or submodule (${links.slice(0, 5).join(', ')}), so it is not published.`)
    const mirror = this.mirrorOf(app.id)
    await appGit.mirrorCommit(commit, mirror)

    halted()
    const seen = await this.run('gh', repoViewArgs(repo), { cwd: mirror, env })
    if (seen.code === 0) {
      let found: { isEmpty?: unknown; visibility?: unknown } = {}
      try {
        found = JSON.parse(seen.stdout) as typeof found
      } catch {
        // Read as neither empty nor private.
      }
      if (found.isEmpty !== true) throw new Error(`${repo} already exists and isn't empty. Choose "Use a repository that exists".`)
      // The repository this creates is private: one an earlier try left is used only when it still is.
      if (found.visibility !== 'PRIVATE') throw new Error(`${repo} already exists and isn't private, so the factory won't push to it as a new private repository. Nothing was pushed.`)
    } else {
      // Anything but "there is no such repository" (no network, no access) stops here rather than guess.
      if (!/could not resolve to a repository|not found/i.test(seen.stderr)) throw new Error(`gh could not look for ${repo}: ${clean(seen.stderr) || `exit ${seen.code}`}`)
      const made = await this.run('gh', repoCreateArgs(repo), { cwd: mirror, env })
      if (made.code !== 0) throw new Error(`${repo} could not be created: ${clean(made.stderr || made.stdout) || `exit ${made.code}`}`)
    }

    halted()
    const url = this.deps.newRepoUrl ? this.deps.newRepoUrl(repo) : `https://github.com/${repo}.git`
    const push = [...hardenedGitOptions(), `--git-dir=${mirror}`, 'push', '--no-verify', '--porcelain', '--force-with-lease=refs/heads/main:', url, `${commit}:refs/heads/main`]
    const pushed = await this.run('git', push, { cwd: mirror, env })
    if (pushed.code !== 0) throw new Error(`${repo} was created, but pushing main failed: ${clean(pushed.stderr || pushed.stdout) || `exit ${pushed.code}`}. Try again.`)
    halted()
    return this.optIn(app, repo, account)
  }

  /** Reads the draft pull request's head, merge commit and checks. A read: it changes nothing on GitHub. */
  async ciReceipt(appId: string, branch: string, signal?: AbortSignal): Promise<CiReceipt> {
    const rec = this.record(appId)
    const done = this.published(appId, branch)
    if (!rec || !done?.url) throw new Error('Nothing was published for this work order yet, so there is no pull request to read.')
    const ghEnv = await this.accountEnv(rec.account)
    const secrets = [ghEnv.GH_TOKEN, ghEnv.GITHUB_TOKEN].filter((t): t is string => !!t)
    const env = { ...hardenedGitEnv(), ...ghEnv }
    const args = ['pr', 'view', done.url, '--repo', rec.repo, '--json', VIEW_FIELDS]
    const out = await this.run('gh', args, { cwd: this.deps.dataDir, env, ...(signal ? { signal } : {}) })
    if (out.code !== 0) throw new Error(`gh could not read the pull request: ${redact(out.stderr, secrets) || `exit ${out.code}`}`)
    let raw: { headRefOid?: unknown; mergeCommit?: { oid?: unknown } | null; statusCheckRollup?: unknown; state?: unknown; url?: unknown }
    try {
      raw = JSON.parse(out.stdout)
    } catch {
      throw new Error('gh answered with something that is not JSON.')
    }
    const runs: CiReceipt['runs'] = []
    if (Array.isArray(raw.statusCheckRollup)) {
      raw.statusCheckRollup.forEach((c: Record<string, unknown>, i: number) => {
        const name = typeof c.name === 'string' ? c.name : typeof c.context === 'string' ? c.context : 'check'
        const conclusion = typeof c.conclusion === 'string' && c.conclusion ? c.conclusion : typeof c.state === 'string' ? c.state : 'pending'
        runs.push({ id: typeof c.databaseId === 'number' ? c.databaseId : i + 1, job: name, conclusion: conclusion.toLowerCase() })
      })
    }
    return {
      head: typeof raw.headRefOid === 'string' ? raw.headRefOid : '',
      ...(raw.mergeCommit && typeof raw.mergeCommit.oid === 'string' ? { mergeSha: raw.mergeCommit.oid } : {}),
      ...(typeof raw.state === 'string' ? { state: raw.state } : {}),
      ...(typeof raw.url === 'string' ? { url: raw.url } : {}),
      runs
    }
  }
}

/** What an owner reads after `factory publishing on`: the cost of publishing as themselves, said once. */
export const OPT_IN_NOTICE =
  "A same-repository branch runs the repository's workflows with its secrets, and agent-written tests and build scripts run in them. Keep secrets out of workflows triggered by `factory/*` branches. Pushes appear as your account, and a protected branch that needs a review from someone other than the last pusher will need a second reviewer. Foreman never merges."
