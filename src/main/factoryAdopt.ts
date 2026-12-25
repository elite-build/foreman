// Adopting an existing repository (docs/research/software-factory-adopt.md §2.1 and §4.5): one branch is fetched into a bare
// repository in Foreman's data folder and its tree checked (links, submodules, size, secrets) before an app is recorded. The
// source's working tree is never read, so an untracked `.env`, a stash, hooks and git config can't come across.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isSecretFileName, secretRule } from '../shared/factorySecrets'
import { normalizePath } from '../shared/factoryPaths'
import type { FactoryApp, RepoSource } from '../shared/factory'
import { FactoryError, type FactoryService } from './factory'
import { appGitDir, createAppGit, type AppGit, type RepoTreeEntry } from './factoryStations/appGit'
import { gitRepoProblem } from './factoryPublish'
import { githubEnvAsync } from './github'

export const MAX_REPO_FILES = 50_000
export const MAX_REPO_BYTES = 2 * 1024 ** 3
// A file bigger than this isn't read by the built-in scan (its name is still checked).
const MAX_SCANNED_BYTES = 2 * 1024 * 1024
const SHOWN = 20
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const GITHUB_REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]*)\/(?!\.\.?$)[A-Za-z0-9._-]+$/

/** What gitleaks found, as file paths; undefined when gitleaks isn't installed. */
export type GitleaksScan = (input: { dir: string; config: string; work: string }) => Promise<string[] | undefined>

export interface FactoryAdoptDeps {
  factory(): FactoryService
  dataDir: string
  githubEnv?: (account: string) => Promise<Record<string, string>>
  gitleaks?: GitleaksScan
}

export interface AdoptInput {
  name: string
  // A GitHub `owner/name`, or a folder on this computer; exactly one.
  repo?: string
  from?: string
  base?: string
  account?: string
  notSecrets?: string[]
  limitCents?: number
  turnLimit?: number
}

const invalid = (m: string) => new FactoryError('invalid', m)
const refused = (m: string, hint?: string) => new FactoryError('refused', m, hint)
const list = (paths: string[]): string => `${paths.slice(0, SHOWN).join(', ')}${paths.length > SHOWN ? ` and ${paths.length - SHOWN} more` : ''}`

/** gitleaks with the flags `scripts/check-security.mjs` uses, so a repository that passes its own check passes this one. */
export const runGitleaks: GitleaksScan = async ({ dir, config, work }) => {
  const report = path.join(work, 'gitleaks.json')
  const ignore = path.join(work, 'gitleaksignore')
  await writeFile(ignore, '')
  const args = ['dir', dir, '--config', config, '--gitleaks-ignore-path', ignore, '--ignore-gitleaks-allow', '--redact=100', '--no-banner', '--no-color', '--max-decode-depth=5', '--max-archive-depth=2', '--timeout=300', '--report-format=json', '--report-path', report]
  const code = await new Promise<number | 'missing'>((resolve, reject) => {
    execFile('gitleaks', args, { cwd: work, windowsHide: true, timeout: 330_000, maxBuffer: 8 * 1024 * 1024 }, (err) => {
      if (!err) return resolve(0)
      const c = (err as { code?: unknown }).code
      if (c === 'ENOENT') return resolve('missing')
      if (typeof c === 'number') return resolve(c)
      reject(err)
    })
  })
  if (code === 'missing') return undefined
  if (code !== 0 && code !== 1) throw new Error(`gitleaks failed (status ${code}), so the secret scan is incomplete.`)
  const found = JSON.parse(await readFile(report, 'utf8')) as { File?: string }[]
  return [...new Set(found.map((f) => path.relative(dir, path.resolve(dir, f.File ?? '')).replaceAll('\\', '/')))]
}

/** Why the base tree can't be adopted, or undefined: links, submodules, odd paths and size. */
export function treeRefusal(entries: readonly RepoTreeEntry[]): string | undefined {
  const links = entries.filter((e) => e.mode === '120000').map((e) => e.path)
  if (links.length) return `The repository holds links, which the factory won’t copy: ${list(links)}.`
  const modules = entries.filter((e) => e.mode === '160000').map((e) => e.path)
  if (modules.length) return `The repository holds submodules, which the factory won’t copy: ${list(modules)}.`
  const odd = entries.filter((e) => normalizePath(e.path) === undefined || e.path.split('/').some((p) => p.toLowerCase() === '.git')).map((e) => e.path)
  if (odd.length) return `The repository holds paths the factory can’t copy: ${list(odd)}.`
  if (entries.length > MAX_REPO_FILES) return `The repository has ${entries.length} files; the factory copies up to ${MAX_REPO_FILES}.`
  if (entries.reduce((n, e) => n + e.size, 0) > MAX_REPO_BYTES) return 'The repository is over 2 GB.'
  return undefined
}

/** The paths of an exported tree the built-in scan flags, by name or content. */
export async function builtinScan(dir: string, entries: readonly RepoTreeEntry[]): Promise<string[]> {
  const flagged: string[] = []
  for (const e of entries) {
    let text = ''
    if (e.size <= MAX_SCANNED_BYTES) {
      const bytes = await readFile(path.join(dir, ...e.path.split('/')))
      // Binary files aren't searched for tokens.
      if (!bytes.subarray(0, 8000).includes(0)) text = bytes.toString('utf8')
    }
    if (secretRule(e.path, text)) flagged.push(e.path)
  }
  return flagged
}

export class FactoryAdopt {
  constructor(private readonly deps: FactoryAdoptDeps) {}

  /** Checks a base commit already in the app's git directory for secrets, and throws naming the files (never what matched). */
  async scan(git: AppGit, sha: string, entries: readonly RepoTreeEntry[], notSecrets: readonly string[], work: string): Promise<void> {
    const dir = path.join(work, 'tree')
    await git.exportTo(sha, dir)
    const marked = new Set(notSecrets)
    // The repository's own gitleaks rules, read from the base commit, else Foreman's own patterns.
    const config = path.join(dir, '.gitleaks.toml')
    let found: string[] | undefined
    if (existsSync(config)) found = await (this.deps.gitleaks ?? runGitleaks)({ dir, config, work })
    const byRepo = found !== undefined
    found ??= await builtinScan(dir, entries)
    // A file named for credentials is refused even when gitleaks allows its content.
    const flagged = [...new Set([...found, ...entries.map((e) => e.path).filter(isSecretFileName)])].filter((p) => !marked.has(p)).sort()
    if (!flagged.length) return
    throw refused(
      `The repository holds what look like secrets${byRepo ? ' (by its .gitleaks.toml)' : ''}: ${list(flagged)}. Nothing was adopted.`,
      'If they are test fixtures, name them: --not-secret <path,path>.'
    )
  }

  async adopt(input: AdoptInput): Promise<FactoryApp> {
    const factory = this.deps.factory()
    const name = input.name.trim()
    if (!NAME.test(name)) throw invalid('The name must be letters, digits, dots, dashes or underscores, up to 64 characters.')
    if (factory.apps().some((a) => a.name.toLowerCase() === name.toLowerCase())) throw refused(`There is already a factory app named ${name}.`)
    if (!!input.repo === !!input.from) throw invalid('Give the repository: --repo owner/name, or --from <folder>.')
    const base = (input.base ?? 'main').trim()
    const account = input.account?.trim()
    const url = input.repo !== undefined ? this.githubUrl(input.repo) : await this.localSource(input.from as string)
    const env = input.repo !== undefined && account ? await (this.deps.githubEnv ?? githubEnvAsync)(account) : {}

    const id = randomUUID()
    const folder = path.join(this.deps.dataDir, 'factory', 'repos', `${id.slice(0, 8)}-${name}`)
    const gitDir = appGitDir(this.deps.dataDir, id)
    const scratch = path.join(this.deps.dataDir, 'factory-scratch')
    await mkdir(scratch, { recursive: true })
    const work = await mkdtemp(path.join(scratch, `${id.slice(0, 8)}-adopt-`))
    let adopted = false
    try {
      const git = createAppGit(folder, gitDir, this.deps.dataDir)
      await git.init()
      let sha: string
      try {
        sha = await git.fetchRef(url, base, env)
      } catch (e) {
        throw refused(`${input.repo ?? input.from}’s ${base} couldn’t be fetched: ${e instanceof Error ? e.message : String(e)}`)
      }
      const entries = await git.treeEntries(sha)
      const problem = treeRefusal(entries)
      if (problem) throw refused(`${problem} Nothing was adopted.`)
      const notSecrets = [...new Set((input.notSecrets ?? []).map((p) => p.trim().replaceAll('\\', '/')).filter(Boolean))]
      await this.scan(git, sha, entries, notSecrets, work)
      const source: RepoSource = {
        kind: 'repo',
        url,
        base,
        baseCommit: sha,
        ...(account ? { account } : {}),
        ...(notSecrets.length ? { notSecrets } : {}),
        files: entries.length,
        bytes: entries.reduce((n, e) => n + e.size, 0)
      }
      const app = await factory.addAdopted({ id, name, folder, source, ...(input.limitCents !== undefined ? { limitCents: input.limitCents } : {}), ...(input.turnLimit !== undefined ? { turnLimit: input.turnLimit } : {}) })
      adopted = true
      return app
    } finally {
      await rm(work, { recursive: true, force: true })
      if (!adopted) {
        await rm(gitDir, { recursive: true, force: true })
        // Only the folder made here, and only while it is empty.
        if ((await readdir(folder).catch(() => ['']))?.length === 0) await rm(folder, { recursive: true, force: true })
      }
    }
  }

  private githubUrl(repo: string): string {
    const r = repo.trim().replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '')
    if (!GITHUB_REPO.test(r)) throw invalid('--repo is a GitHub repository as owner/name.')
    return `https://github.com/${r}.git`
  }

  private async localSource(from: string): Promise<string> {
    if (!path.isAbsolute(from)) throw invalid('--from must be an absolute folder.')
    const folder = path.resolve(from)
    if (!(await stat(folder).catch(() => undefined))?.isDirectory()) throw invalid(`There is no folder ${folder}.`)
    const dot = path.join(folder, '.git')
    const gitDir = existsSync(dot) ? dot : folder
    if (gitDir === dot && !lstatSync(dot).isDirectory()) throw refused(`${folder} is a worktree of another repository: give the main checkout.`)
    if (!existsSync(path.join(gitDir, 'HEAD'))) throw invalid(`${folder} is not a git repository.`)
    const problem = gitRepoProblem(folder, gitDir)
    if (problem) throw refused(problem)
    return folder
  }
}
