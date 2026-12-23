// Main side of the plan: gathers what a publish dry run needs from the records and from the one commit object in the app folder
// (docs/research/software-factory-impl.md §5.8). Nothing here pushes, fetches or calls GitHub, and nothing is written.
import { execFile } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { FactoryApp, FactoryEvent, FactoryOrder } from '../shared/factory'
import { publishBlockers, publishPlan, publishPlanText, type PublishInputs, type PublishPlan, type ScenarioResult } from '../shared/factoryPublish'
import { sha256Hex } from './factory'
import { noGithubEnv } from './github'

export type GitRunner = (args: string[], cwd: string, env: Record<string, string>) => Promise<string>

const SHA = /^[0-9a-f]{40}$/
let sandboxDir: string | undefined

/** An empty folder (hooks) and an empty file (global config) for git to read instead of the app folder's and the user's. */
function emptyParts(): { dir: string; config: string } {
  if (!sandboxDir) {
    const made = mkdtempSync(path.join(os.tmpdir(), 'foreman-factory-git-'))
    sandboxDir = made
    process.once('exit', () => {
      try {
        rmSync(made, { recursive: true, force: true })
      } catch {
        // The temp sweep takes it later.
      }
    })
  }
  const dir = path.join(sandboxDir, 'hooks')
  const config = path.join(sandboxDir, 'gitconfig')
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(config, '', { flag: 'a' })
  } catch {
    // Missing: git then reads no hooks and no global config either way.
  }
  return { dir, config }
}

/** The environment git runs in: a few system variables, no GIT_* from the caller, no GitHub login, empty global config. */
export function hardenedGitEnv(): Record<string, string> {
  const keep = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL']
  const env: Record<string, string> = {}
  for (const k of keep) if (typeof process.env[k] === 'string') env[k] = process.env[k] as string
  const { dir, config } = emptyParts()
  return {
    ...env,
    ...noGithubEnv(),
    HOME: dir,
    USERPROFILE: dir,
    XDG_CONFIG_HOME: dir,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: config,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_REPLACE_OBJECTS: '1'
  }
}

const CONFIG_FILES = ['config', 'config.worktree']
const MAX_CONFIG_BYTES = 1024 * 1024
// A section that pulls in another file, or a value that is a network path (a UNC share on Windows, where git would open it and send
// this computer's credentials to the host named in it).
const INCLUDE_SECTION = /\[\s*include(?:if)?\s*(?:\]|")/i
const NETWORK_VALUE = /=\s*"?(?:\\{2,}|\/{2})/

/**
 * Why git must not read this folder's repository config, or undefined. Git reads `<folder>/.git/config` and follows `include.path`
 * and `includeIf` into any file, and there is no option that turns that off; the folder is the agent's to write (its box keeps `.git`
 * read-only, but a folder that had none could be given one). So an include, or any value that starts with `\\` or `//`, is refused before
 * any host git starts. Nothing is read from a folder with no `.git`.
 */
export function gitConfigProblem(folder: string): string | undefined {
  for (const name of CONFIG_FILES) {
    const file = path.join(folder, '.git', name)
    let size: number
    try {
      const st = lstatSync(file)
      if (!st.isFile()) return `The app folder’s .git/${name} is not a plain file, so the factory won’t run git in it.`
      size = st.size
    } catch {
      continue
    }
    if (size > MAX_CONFIG_BYTES) return `The app folder’s .git/${name} is too large to check, so the factory won’t run git in it.`
    const text = readFileSync(file, 'utf8')
    if (INCLUDE_SECTION.test(text)) return `The app folder’s .git/${name} includes another config file, which git would follow, so the factory won’t run git in it.`
    if (NETWORK_VALUE.test(text)) return `The app folder’s .git/${name} names a network path (\\ or //), which git could open, so the factory won’t run git in it.`
  }
  return undefined
}

/** Throws the reason, if there is one: call before any host git reads an app folder's repository. */
export function assertGitConfigSafe(folder: string): void {
  const problem = gitConfigProblem(folder)
  if (problem) throw new Error(problem)
}

/** The options before the subcommand: no hooks, no fsmonitor, no replace refs. */
export function hardenedGitOptions(): string[] {
  return ['-c', `core.hooksPath=${emptyParts().dir}`, '-c', 'core.fsmonitor=false', '--no-replace-objects']
}

// The only three things F5 asks of the app folder. Anything else is refused before git starts.
export function allowedGitArgs(args: readonly string[]): boolean {
  const sha = args[args.length - 1] ?? ''
  const exact = (...rest: string[]): boolean => args.length === rest.length + 1 && rest.every((r, i) => args[i] === r)
  if (exact('rev-parse', '--verify')) return /^[0-9a-f]{40}\^\{commit\}$/.test(sha)
  if (exact('cat-file', '-p')) return SHA.test(sha)
  // --root: a first commit is compared with the empty tree, so its files are listed too.
  if (exact('diff-tree', '-r', '--root', '--name-only', '-z', '--no-renames')) return SHA.test(sha)
  return false
}

const defaultRunner: GitRunner = (args, cwd, env) =>
  new Promise((resolve, reject) => {
    // Never a shell: the arguments reach git as they are.
    execFile('git', args, { cwd, env, windowsHide: true, timeout: 20_000, maxBuffer: 16 * 1024 * 1024, shell: false, encoding: 'utf8' }, (err, stdout) => (err ? reject(err) : resolve(stdout)))
  })

export interface CommitInfo {
  sha: string
  tree: string
  parents: number
  subject: string
}

/** Reads the verified commit from the app folder, with a git that runs no hook and never reads a folder config that includes a file. */
export class HardenedGit {
  constructor(
    private readonly folder: string,
    private readonly runner: GitRunner = defaultRunner
  ) {}

  private async run(args: string[]): Promise<string> {
    if (!allowedGitArgs(args)) throw new Error(`git ${args[0] ?? ''} is not one of the reads the factory allows.`)
    assertGitConfigSafe(this.folder)
    return this.runner([...hardenedGitOptions(), ...args], this.folder, hardenedGitEnv())
  }

  /** The commit's description, or undefined when the folder has no such commit (or isn't a repository). */
  async commit(sha: string): Promise<CommitInfo | undefined> {
    if (!SHA.test(sha)) return undefined
    try {
      const verified = (await this.run(['rev-parse', '--verify', `${sha}^{commit}`])).trim()
      if (verified !== sha) return { sha: verified, tree: '', parents: 0, subject: '' }
      const text = await this.run(['cat-file', '-p', sha])
      const split = text.indexOf('\n\n')
      const head = (split < 0 ? text : text.slice(0, split)).split('\n')
      const tree = head.find((l) => l.startsWith('tree '))?.slice(5).trim() ?? ''
      const parents = head.filter((l) => l.startsWith('parent ')).length
      const subject = (split < 0 ? '' : text.slice(split + 2)).split('\n')[0].trim()
      return { sha: verified, tree, parents, subject }
    } catch {
      return undefined
    }
  }

  /** Paths the commit changes against its parent (against nothing for a first commit). A merge commit lists none. */
  async changedFiles(sha: string): Promise<string[]> {
    if (!SHA.test(sha)) return []
    try {
      return parseDiffTreeNames(await this.run(['diff-tree', '-r', '--root', '--name-only', '-z', '--no-renames', sha]), sha)
    } catch {
      return []
    }
  }
}

/** `diff-tree -z` output: the commit id first (when git prints one), then each path ended by a NUL. */
export function parseDiffTreeNames(out: string, sha: string): string[] {
  const parts = out.split('\0')
  if (parts[parts.length - 1] === '') parts.pop()
  if (parts.length && parts[0].replace(/\n$/, '') === sha) parts.shift()
  return parts.filter((p) => p !== '')
}

const str = (v: unknown): v is string => typeof v === 'string'
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The last pass event of a station for the order: what that station recorded. */
function lastPass(events: FactoryEvent[], orderId: string, station: string): Record<string, unknown> | undefined {
  const found = events.filter((e) => e.orderId === orderId && e.kind === 'pass' && e.data.station === station).pop()
  return found?.data
}

function resultsOf(data: Record<string, unknown> | undefined): ScenarioResult[] {
  const raw = data?.results
  if (!Array.isArray(raw)) return []
  const out: ScenarioResult[] = []
  for (const r of raw) {
    if (!isObj(r) || !str(r.id) || !str(r.outcome) || !str(r.commit)) continue
    out.push({ id: r.id, outcome: r.outcome as ScenarioResult['outcome'], commit: r.commit, ...(str(r.detail) ? { detail: r.detail } : {}) })
  }
  return out
}

export interface PublishOptions {
  // What the app opted in to (`factory publishing on`): the plan is for exactly this repository and account.
  optIn?: { repo: string; account: string }
  base: string
}

/** The inputs of a plan, from the order's rows and events, with the commit read from the app folder. */
export async function gatherPublishInputs(app: FactoryApp, order: FactoryOrder, events: FactoryEvent[], opts: PublishOptions, git: HardenedGit = new HardenedGit(app.folder)): Promise<PublishInputs> {
  const verify = lastPass(events, order.id, 'verify')
  const review = lastPass(events, order.id, 'review')
  const sha = order.verifiedCommit
  const commit = sha && SHA.test(sha) ? await git.commit(sha) : undefined
  const changedFiles = commit && commit.sha === sha ? await git.changedFiles(sha as string) : []
  const findings = Array.isArray(review?.findings) ? (review.findings as unknown[]).filter(isObj).filter((f) => str(f.severity) && str(f.text)).map((f) => ({ severity: f.severity as string, text: f.text as string })) : []
  const notVerified = Array.isArray(verify?.notVerified) ? (verify.notVerified as unknown[]).filter(str) : []
  const howToTry = str(verify?.howToTry) ? verify.howToTry : undefined
  const unmetered = order.spentCents === 0 && !order.meteredMicros
  return {
    app: { name: app.name, id: app.id },
    order: {
      seq: order.seq,
      title: order.spec.title,
      scenarios: order.spec.scenarios,
      tries: order.position.tries as Record<string, number>,
      spentCents: unmetered ? null : order.spentCents,
      ...(order.approvedPacket ? { approvedPacket: order.approvedPacket } : {}),
      ...(order.verifiedCommit ? { verifiedCommit: order.verifiedCommit } : {}),
      ...(order.reviewedCommit ? { reviewedCommit: order.reviewedCommit } : {}),
      status: order.position.status,
      station: order.position.station
    },
    ...(commit ? { commit } : {}),
    results: resultsOf(verify),
    unresolvedFindings: findings,
    notVerified,
    changedFiles,
    ...(howToTry ? { howToTry } : {}),
    ...(opts.optIn ? { repo: opts.optIn.repo, account: opts.optIn.account, optIn: opts.optIn } : {}),
    base: opts.base,
    line: { name: app.line.name, version: app.line.version },
    profile: app.profile ? { name: app.profile.name, version: app.profile.version } : null
  }
}

export interface PublishDryRun {
  blockers: string[]
  plan?: PublishPlan
  hash?: string
  text: string
}

/** The plan as a person reads it: what would be pushed and how, then the pull request, then the hash. */
export function publishText(plan: PublishPlan, hash: string): string {
  const quote = (a: string): string => (/^[\w@%+=:,./^{}-]+$/.test(a) ? a : JSON.stringify(a))
  return [
    `Push ${plan.commit.slice(0, 12)} to ${plan.remoteUrl} as ${plan.branch}`,
    '',
    `git ${plan.push.map(quote).join(' ')}`,
    `gh ${plan.pr.args.map(quote).join(' ')}   (the body below goes in on standard input)`,
    '',
    `Pull request title: ${plan.pr.title}`,
    `Base ${plan.pr.base}, head ${plan.pr.head}, as a draft.`,
    '',
    'Pull request body:',
    plan.pr.body,
    '',
    'Nothing was pushed: this is a dry run, and nothing left this computer.',
    `Plan: ${hash}`
  ].join('\n')
}

/** Blockers, or the plan with its hash and text. Reads the app folder; writes and sends nothing. */
export async function publishDryRun(app: FactoryApp, order: FactoryOrder, events: FactoryEvent[], opts: PublishOptions, git?: HardenedGit): Promise<PublishDryRun> {
  const inputs = await gatherPublishInputs(app, order, events, opts, git)
  const blockers = publishBlockers(inputs)
  if (blockers.length) return { blockers, text: ['Nothing can be published yet:', ...blockers.map((b) => `- ${b}`)].join('\n') }
  const plan = publishPlan(inputs)
  const hash = sha256Hex(publishPlanText(plan))
  return { blockers: [], plan, hash, text: publishText(plan, hash) }
}
