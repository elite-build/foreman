// Adopting an existing repository (docs/research/software-factory-adopt.md §2.1 and §4.5): one branch is fetched into a bare
// repository in Foreman's data folder and its tree checked (links, submodules, size, secrets) before an app is recorded. The
// source's working tree is never read, so an untracked `.env`, a stash, hooks and git config can't come across.
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { normalizePath } from '../shared/factoryPaths'
import type { FactoryApp, RepoSource } from '../shared/factory'
import type { FactoryRunner } from '../shared/factoryRunner'
import { FactoryError, type FactoryService } from './factory'
import { appGitDir, createAppGit, type AppGit, type RepoTreeEntry } from './factoryStations/appGit'
import { FINGERPRINT, builtinScan, findingLine, nameFindings, runGitleaks, unexempted, type GitleaksScan } from './factoryStations/secretScan'
import { gitRepoProblem } from './factoryPublish'
import { githubEnvAsync } from './github'
import { removeScratch, removeTree } from './factoryStations/fsSafe'

export const MAX_REPO_FILES = 50_000
export const MAX_REPO_BYTES = 2 * 1024 ** 3
const SHOWN = 20
export { builtinScan, runGitleaks, type GitleaksScan }
// The findings a refusal lists, each with its fingerprint (the owner needs every one of them to exempt it).
const FINDINGS_SHOWN = 200

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const GITHUB_REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]*)\/(?!\.\.?$)[A-Za-z0-9._-]+$/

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
  // Already checked by the caller (checkedRunner).
  runner?: FactoryRunner
}

const invalid = (m: string) => new FactoryError('invalid', m)
const refused = (m: string, hint?: string) => new FactoryError('refused', m, hint)
const list = (paths: string[]): string => `${paths.slice(0, SHOWN).join(', ')}${paths.length > SHOWN ? ` and ${paths.length - SHOWN} more` : ''}`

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

export class FactoryAdopt {
  constructor(private readonly deps: FactoryAdoptDeps) {}

  /**
   * Checks a base commit already in the app's git directory for secrets, and throws listing each finding by file, line, rule and
   * fingerprint (never what matched). `notSecrets` are fingerprints the owner exempted, one finding each.
   */
  async scan(git: AppGit, sha: string, entries: readonly RepoTreeEntry[], notSecrets: readonly string[], work: string): Promise<void> {
    const dir = path.join(work, 'tree')
    await git.exportTo(sha, dir)
    // The repository's own gitleaks rules, read from the base commit, else Foreman's own patterns.
    const config = path.join(dir, '.gitleaks.toml')
    const rules = existsSync(config) ? await readFile(config, 'utf8') : undefined
    let found = rules !== undefined ? await (this.deps.gitleaks ?? runGitleaks)({ dir, config, work }) : undefined
    const byRepo = found !== undefined
    // A file named for credentials is a finding even when gitleaks allows its content.
    if (found) found = [...found, ...(await nameFindings(dir, entries.map((e) => e.path)))]
    found ??= await builtinScan(dir, entries)
    const left = unexempted(found, notSecrets)
    if (!left.length) return
    const shown = left.slice(0, FINDINGS_SHOWN).map((f) => `  ${findingLine(f)}`)
    const more = left.length > FINDINGS_SHOWN ? [`  and ${left.length - FINDINGS_SHOWN} more`] : []
    const minVersion = /minVersion\s*=\s*"v?([\d.]+)"/.exec(rules ?? '')?.[1]
    const how = byRepo
      ? `These are what the repository's own .gitleaks.toml finds. A real secret has to come out of the branch first. A fixture or placeholder is allowed in .gitleaks.toml on the base branch, or exempted here: --not-secret <fingerprint,…>.`
      : rules !== undefined
        ? `gitleaks isn't installed, so Foreman's own patterns were used, and they don't know this repository's allowlist. Install gitleaks${minVersion ? ` ${minVersion} or later` : ''} (its .gitleaks.toml's rules are then used, as its own security check uses them) and adopt again. Only if each finding is a fixture or placeholder: --not-secret <fingerprint,…>.`
        : `A real secret has to come out of the branch first. Only if each finding is a fixture or placeholder: --not-secret <fingerprint,…>, with the fingerprints above.`
    throw refused(
      [`The repository holds what look like secrets${byRepo ? ' (by its .gitleaks.toml)' : ' (by Foreman’s own patterns)'}; each is file:line, rule and fingerprint. Nothing was adopted.`, ...shown, ...more].join('\n'),
      how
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
    const notSecrets = [...new Set((input.notSecrets ?? []).map((p) => p.trim().toLowerCase()).filter(Boolean))]
    const odd = notSecrets.filter((f) => !FINGERPRINT.test(f))
    if (odd.length) throw invalid(`--not-secret takes the fingerprints a refusal listed (16 hex characters), one finding each, never a file: ${odd.slice(0, 5).join(', ')}.`)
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
      const app = await factory.addAdopted({ id, name, folder, source, ...(input.limitCents !== undefined ? { limitCents: input.limitCents } : {}), ...(input.turnLimit !== undefined ? { turnLimit: input.turnLimit } : {}), ...(input.runner ? { runner: input.runner } : {}) })
      adopted = true
      return app
    } finally {
      await removeScratch(work)
      if (!adopted) {
        await removeTree(gitDir)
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
