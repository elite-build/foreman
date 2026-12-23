// Git on an app's folder, through a hardened runner (docs/research/software-factory-impl-2.md §4.2). The folder is the agent's
// to write, so nothing in it may run: no shell, a fixed list of subcommands, the hardened environment and options of
// factoryPublish.ts (empty hooks folder, no fsmonitor, no replace refs, empty global config), and the folder's own filter
// and textconv drivers switched off. The commit identity is set on each command; no config file is ever written.
import { execFile } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { matchGlob, normalizePath } from '../../shared/factoryPaths'
import { assertGitConfigSafe, hardenedGitEnv, hardenedGitOptions } from '../factoryPublish'

export const FACTORY_AUTHOR = { name: 'Foreman Factory', email: 'factory@foreman.invalid' } as const

export interface AppGitStatusEntry {
  path: string
  /** The two-letter porcelain code: `??` untracked, ` M` modified, `A ` added, and so on. */
  code: string
}

export interface AppGitTreeEntry {
  path: string
  blob: string
  mode: string
}

export interface AppGit {
  readonly folder: string
  /** Makes the folder a repository on `main` (and the folder itself when missing). Does nothing when it already is one. */
  init(): Promise<void>
  /** Every change, untracked files included, and nothing ignored. */
  status(): Promise<AppGitStatusEntry[]>
  /** Stages everything and commits it as the factory, with the trailer on its own last line. Always makes a commit, even an empty one. */
  commitAll(message: string, trailer: string): Promise<string>
  /** The checked-out commit, or undefined for a folder with no commit. */
  head(): Promise<string | undefined>
  isAncestor(ancestor: string, descendant: string): Promise<boolean>
  /** Paths that differ between two commits (against the empty tree when `from` is undefined). */
  diffNames(from: string | undefined, to: string): Promise<string[]>
  /** The blob id of a path at a commit, or undefined when it isn't there. */
  blobAt(sha: string, file: string): Promise<string | undefined>
  /** The text of a path at a commit, or undefined when it isn't there. */
  readAt(sha: string, file: string): Promise<string | undefined>
  /** The files of a commit that match any glob (all of them when no glob is given). */
  lsTree(sha: string, globs?: readonly string[]): Promise<AppGitTreeEntry[]>
  /** Puts paths back as they are at the commit (index and folder); a path the commit lacks is deleted. */
  restore(sha: string, paths: readonly string[]): Promise<void>
  /** Deletes untracked, not ignored, files that match a glob (all of them when none is given). Returns what it removed. */
  cleanPaths(globs?: readonly string[]): Promise<string[]>
  /** Writes the commit's files into `dir` (made if missing), with no `.git`, through a bare repository Foreman owns. */
  exportTo(sha: string, dir: string): Promise<void>
  /** Copies the commit and its history into a bare repository Foreman owns, made at `bareDir` when missing. */
  mirrorCommit(sha: string, bareDir: string): Promise<void>
  /**
   * Puts HEAD back on `main` at `sha`, leaving the folder's files as they are: a commit an agent made itself is taken out of the
   * history (Foreman makes every commit) while its work stays, uncommitted, for the next try.
   */
  rewindTo(sha: string): Promise<void>
}

const SHA = /^[0-9a-f]{40}$/
const TRAILER = /^[A-Za-z][A-Za-z0-9-]*: [^\r\n\0]+$/
const BRANCH = 'main'

/**
 * A repository the agent made one folder down (`git init sub` in the box, where only `/work/.git` is read-only) becomes a gitlink
 * once added, and then status, add and commit would start another git inside it to see whether it changed: a git that reads that
 * repository's own config, so its filter, textconv or include would run or be read on this computer. Nothing here looks inside one.
 */
const SUBMODULES_OFF = ['-c', 'diff.ignoreSubmodules=all', '-c', 'submodule.recurse=false', '-c', 'status.submoduleSummary=false']

/** Every subcommand this runner will start. */
const ALLOWED = new Set(['init', 'status', 'add', 'commit', 'rev-parse', 'merge-base', 'diff', 'ls-tree', 'ls-files', 'cat-file', 'restore', 'rm', 'fetch', 'checkout', 'config', 'update-ref', 'symbolic-ref'])

interface RunOptions {
  cwd: string
  gitDir?: string
  workTree?: string
  /** Exit codes that are an answer, not a failure. */
  okCodes?: number[]
  /** Switch off the clean, smudge and textconv commands a config in `cwd` names. */
  guardConfig?: boolean
  /** Set the factory's commit identity for this command. */
  identity?: boolean
}

interface Ran {
  code: number
  stdout: string
}

function exec(args: string[], cwd: string, env: Record<string, string>): Promise<Ran & { stderr: string }> {
  return new Promise((resolve, reject) => {
    // Never a shell: the arguments reach git as they are.
    execFile('git', args, { cwd, env, windowsHide: true, timeout: 120_000, maxBuffer: 64 * 1024 * 1024, shell: false, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout, stderr })
      const code = typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : -1
      if (code > 0) return resolve({ code, stdout, stderr })
      reject(new Error(`git ${args.find((a) => ALLOWED.has(a)) ?? ''} failed: ${stderr.trim() || err.message}`))
    })
  })
}

function checkSha(sha: string): string {
  if (!SHA.test(sha)) throw new Error(`"${sha}" is not a full commit id.`)
  return sha
}

function checkPath(p: string): string {
  const n = normalizePath(p)
  if (n === undefined) throw new Error(`"${p}" is not a path inside the app folder.`)
  return n
}

/** The `-c key=` overrides that stop a filter or textconv command named in the folder's own config from running. */
async function configGuards(cwd: string, env: Record<string, string>, repoOptions: string[] = []): Promise<string[]> {
  const out: string[] = []
  const listed = await exec(['--no-replace-objects', ...['-c', 'core.fsmonitor=false'], ...repoOptions, 'config', '--list', '-z', '--includes'], cwd, env).catch(() => undefined)
  if (!listed || listed.code !== 0) return out
  for (const entry of listed.stdout.split('\0')) {
    const key = entry.split('\n')[0]
    const m = /^(filter\.[^\n]+\.(?:clean|smudge|process)|diff\.[^\n]+\.(?:textconv|command)|merge\.[^\n]+\.driver)$/i.exec(key)
    if (m) out.push('-c', `${key}=`)
  }
  return out
}

/** Whether something is at `p`, without following a link. */
function lexists(p: string): boolean {
  try {
    lstatSync(p)
    return true
  } catch {
    return false
  }
}

/** The real path of `p`, or of its nearest existing parent with the rest appended (for a folder not made yet). */
function realOrPlanned(p: string): string {
  const abs = path.resolve(p)
  const rest: string[] = []
  let at = abs
  for (;;) {
    try {
      return path.join(realpathSync(at), ...rest.reverse())
    } catch {
      const up = path.dirname(at)
      if (up === at) return abs
      rest.push(path.basename(at))
      at = up
    }
  }
}

const within = (parent: string, child: string): boolean => {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

class AppGitImpl implements AppGit {
  constructor(
    readonly folder: string,
    // When set, `exportTo` and `mirrorCommit` write only below this folder (the factory's data folder).
    private readonly confineTo?: string
  ) {}

  private get gitDir(): string {
    return path.join(this.folder, '.git')
  }

  /**
   * The folder's `.git` is the agent's to write, so it must still be this folder's own repository: a real directory (not a
   * link, not a `gitdir:` file naming another repository), with no `commondir` (another repository's refs and config) and no
   * alternates (another repository's objects, which a fetch would carry into a mirror). The explicit --git-dir and --work-tree
   * then keep a planted `core.worktree` from pointing the commands at a folder outside.
   */
  private checkRepo(): void {
    const g = this.gitDir
    let st
    try {
      st = lstatSync(g)
    } catch {
      return
    }
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('The app folder’s .git is not a plain folder (a link, or a file naming another repository), so the factory won’t use it.')
    // A real repository holds no link (or junction) anywhere inside .git; one there (logs, refs/heads, an objects folder)
    // would have git write its reflog, refs or objects on a host path.
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const rel = path.relative(g, path.join(dir, e.name)).replace(/\\/g, '/')
        if (e.isSymbolicLink()) throw new Error(`The app folder’s .git/${rel} is a link, so the factory won’t use it.`)
        if (e.isDirectory()) walk(path.join(dir, e.name))
      }
    }
    walk(g)
    if (lexists(path.join(g, 'commondir'))) throw new Error('The app folder’s .git names another repository (commondir), so the factory won’t use it.')
    const alternates = path.join(g, 'objects', 'info', 'alternates')
    if (lexists(alternates) && readFileSync(alternates, 'utf8').trim()) throw new Error('The app folder’s .git borrows objects from another repository (alternates), so the factory won’t use it.')
    // Git follows an include in the repository config to any file, a UNC share among them: refused before any git reads it.
    assertGitConfigSafe(this.folder)
  }

  /** The options that pin a command to this folder's own repository and work tree. */
  private repoOptions(): string[] {
    return [`--git-dir=${this.gitDir}`, `--work-tree=${this.folder}`]
  }

  /** Removes a path inside the folder, unless a folder on the way to it is a link (which would lead outside). */
  private async removeInside(rel: string, recursive: boolean): Promise<boolean> {
    const parts = rel.split('/')
    let at = this.folder
    for (const part of parts.slice(0, -1)) {
      at = path.join(at, part)
      let st
      try {
        st = lstatSync(at)
      } catch {
        return false
      }
      if (st.isSymbolicLink() || !st.isDirectory()) return false
    }
    await rm(path.join(this.folder, ...parts), { recursive, force: true })
    return true
  }

  /** A folder outside the app folder (neither inside it, nor holding it), as its real path. */
  private outsideFolder(dir: string, what: string): string {
    const real = realOrPlanned(dir)
    const app = realOrPlanned(this.folder)
    if (within(app, real) || within(real, app)) throw new Error(`The ${what} must be outside the app folder, and not hold it.`)
    if (this.confineTo !== undefined && !within(realOrPlanned(this.confineTo), real)) throw new Error(`The ${what} must be inside the factory’s data folder.`)
    return real
  }

  private async run(sub: string, args: string[], o: Partial<RunOptions> = {}): Promise<Ran> {
    if (!ALLOWED.has(sub)) throw new Error(`git ${sub} is not one of the commands the factory allows.`)
    const cwd = o.cwd ?? this.folder
    // A folder that isn't a repository is not the repository around it: discovery stops at the folder.
    const env: Record<string, string> = { ...hardenedGitEnv(), GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(cwd)) }
    const pre = [...hardenedGitOptions(), '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.quotepath=off', '-c', 'gc.auto=0', ...SUBMODULES_OFF]
    // A command on the app folder's own repository is pinned to it (`init` makes it, so there is nothing to pin yet).
    const own = !o.gitDir && sub !== 'init' && path.resolve(cwd) === this.folder
    if (own) {
      this.checkRepo()
      pre.push(...this.repoOptions())
      env.GIT_COMMON_DIR = this.gitDir
    }
    if (o.gitDir) pre.push(`--git-dir=${o.gitDir}`)
    if (o.workTree) pre.push(`--work-tree=${o.workTree}`, '-c', 'core.bare=false')
    if (o.identity) pre.push(...factoryIdentityOptions())
    if (o.guardConfig) pre.push(...(await configGuards(cwd, env, own ? this.repoOptions() : [])))
    pre.push('--literal-pathspecs')
    const ran = await exec([...pre, sub, ...args], cwd, env)
    if (ran.code !== 0 && !(o.okCodes ?? []).includes(ran.code)) throw new Error(`git ${sub} failed: ${ran.stdout.trim() || 'exit ' + ran.code}`)
    return ran
  }

  private guarded(sub: string, args: string[], o: Partial<RunOptions> = {}): Promise<Ran> {
    return this.run(sub, args, { ...o, guardConfig: true })
  }

  async init(): Promise<void> {
    mkdirSync(this.folder, { recursive: true })
    // Already a repository: it is checked (a .git that leads elsewhere is refused) and left as it is.
    if (lexists(this.gitDir)) {
      if ((await this.run('rev-parse', ['--is-inside-work-tree'], { okCodes: [128] })).stdout.trim() === 'true') return
      throw new Error('The app folder has a .git that git can’t read as a repository.')
    }
    await this.run('init', ['-q', `--initial-branch=${BRANCH}`, '--template=', '--', this.folder])
  }

  async status(): Promise<AppGitStatusEntry[]> {
    const out = (await this.guarded('status', ['--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'])).stdout
    const entries: AppGitStatusEntry[] = []
    for (const part of out.split('\0')) if (part.length > 3) entries.push({ code: part.slice(0, 2), path: part.slice(3) })
    return entries
  }

  async commitAll(message: string, trailer: string): Promise<string> {
    if (!TRAILER.test(trailer)) throw new Error('A trailer is "Token: value" on one line.')
    if (message.includes('\0')) throw new Error('A commit message has no NUL.')
    const full = `${message.replace(/\s+$/, '')}\n\n${trailer}\n`
    // Not --force: an ignored file would then be committed while `status()`, which every scope check reads, never lists it.
    // What is committed is what status shows: tracked files (ignored or not) and untracked files that aren't ignored.
    // A repository inside the folder is never committed: once it is a gitlink in the index, the next add starts a git inside it
    // (which no option here turns off), and that git runs the filters its own config names. A new one is taken out again.
    await this.refuseNested(false)
    await this.guarded('add', ['--all', '--', '.'])
    await this.refuseNested(true)
    await this.guarded('commit', ['--quiet', '--allow-empty', '--no-verify', '--no-gpg-sign', '--no-edit', '--cleanup=verbatim', '-m', full], { identity: true })
    return (await this.head()) as string
  }

  /** Throws when the index holds a gitlink (another repository inside the folder); `unstage` takes them out of the index first. */
  private async refuseNested(unstage: boolean): Promise<void> {
    // --stage reads the index alone: nothing in the folder, and no git is started inside a gitlink.
    const out = (await this.run('ls-files', ['--stage', '-z'])).stdout
    const links = out.split('\0').filter((l) => l.startsWith('160000 ')).map((l) => l.slice(l.indexOf('\t') + 1))
    if (!links.length) return
    if (unstage) await this.run('rm', ['-q', '--cached', '--force', '--', ...links])
    const shown = links.slice(0, 3).join(', ') + (links.length > 3 ? ` and ${links.length - 3} more` : '')
    throw new Error(`The app folder holds another git repository (${shown}): the factory commits files, not repositories, so it won’t commit. Remove its .git and run it again.`)
  }

  async head(): Promise<string | undefined> {
    if (!existsSync(this.folder)) return undefined
    const r = await this.run('rev-parse', ['--verify', '--quiet', 'HEAD^{commit}'], { okCodes: [1, 128] })
    const sha = r.stdout.trim()
    return r.code === 0 && SHA.test(sha) ? sha : undefined
  }

  async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    return (await this.run('merge-base', ['--is-ancestor', checkSha(ancestor), checkSha(descendant)], { okCodes: [1] })).code === 0
  }

  async diffNames(from: string | undefined, to: string): Promise<string[]> {
    const base = ['-z', '--name-only', '--no-renames', '--no-ext-diff', '--no-textconv']
    const out =
      from === undefined
        ? (await this.run('diff', [...base, '4b825dc642cb6eb9a060e54bf8d69288fbee4904', checkSha(to)])).stdout
        : (await this.run('diff', [...base, checkSha(from), checkSha(to)])).stdout
    return out.split('\0').filter(Boolean)
  }

  async blobAt(sha: string, file: string): Promise<string | undefined> {
    const r = await this.run('rev-parse', ['--verify', '--quiet', `${checkSha(sha)}:${checkPath(file)}`], { okCodes: [1, 128] })
    const blob = r.stdout.trim()
    return r.code === 0 && SHA.test(blob) ? blob : undefined
  }

  async readAt(sha: string, file: string): Promise<string | undefined> {
    const blob = await this.blobAt(sha, file)
    if (!blob) return undefined
    return (await this.run('cat-file', ['blob', blob])).stdout
  }

  async lsTree(sha: string, globs?: readonly string[]): Promise<AppGitTreeEntry[]> {
    const out = (await this.run('ls-tree', ['-r', '-z', '--full-tree', checkSha(sha)])).stdout
    const files: AppGitTreeEntry[] = []
    for (const line of out.split('\0')) {
      const tab = line.indexOf('\t')
      if (tab < 0) continue
      const [mode, type, blob] = line.slice(0, tab).split(' ')
      const p = line.slice(tab + 1)
      if (type !== 'blob' && type !== 'commit') continue
      if (globs && globs.length && !globs.some((g) => matchGlob(g, p))) continue
      files.push({ path: p, blob, mode })
    }
    return files
  }

  async restore(sha: string, paths: readonly string[]): Promise<void> {
    checkSha(sha)
    const wanted = [...new Set(paths.map(checkPath))]
    const present = new Set((await this.lsTree(sha)).map((f) => f.path))
    const back = wanted.filter((p) => present.has(p))
    const gone = wanted.filter((p) => !present.has(p))
    for (let i = 0; i < back.length; i += 100) await this.guarded('restore', ['--source', sha, '--staged', '--worktree', '--', ...back.slice(i, i + 100)])
    for (let i = 0; i < gone.length; i += 100) await this.guarded('rm', ['-q', '--cached', '--ignore-unmatch', '-r', '--', ...gone.slice(i, i + 100)])
    for (const p of gone) await this.removeInside(p, true)
  }

  async cleanPaths(globs?: readonly string[]): Promise<string[]> {
    const out = (await this.guarded('ls-files', ['--others', '--exclude-standard', '-z'])).stdout
    const removed: string[] = []
    for (const p of out.split('\0').filter(Boolean)) {
      if (globs && globs.length && !globs.some((g) => matchGlob(g, p))) continue
      const n = normalizePath(p)
      if (!n) continue
      if (await this.removeInside(n, false)) removed.push(n)
    }
    return removed
  }

  /** Fetches the commit from the app folder into a bare repository (and keeps it under a ref so it isn't pruned). */
  private async fetchInto(bare: string, sha: string): Promise<void> {
    // The folder is local, so no network, but a plain sha is only wanted when the serving side allows it.
    this.checkRepo()
    const env = hardenedGitEnv()
    const pre = [...hardenedGitOptions(), '-c', 'uploadpack.allowAnySHA1InWant=true', '-c', 'protocol.version=2', '-c', 'core.autocrlf=false', `--git-dir=${bare}`]
    const ran = await exec([...pre, 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--no-auto-gc', '--', this.gitDir, `+${sha}:refs/factory/${sha}`], bare, env)
    if (ran.code !== 0) throw new Error(`git fetch failed: ${ran.stderr.trim() || 'exit ' + ran.code}`)
    const has = await this.run('cat-file', ['-e', `${sha}^{commit}`], { cwd: bare, gitDir: bare, okCodes: [1, 128] })
    if (has.code !== 0) throw new Error(`The app folder has no commit ${sha}.`)
  }

  private async ensureBare(bare: string): Promise<void> {
    mkdirSync(bare, { recursive: true })
    const there = await stat(path.join(bare, 'HEAD')).then(
      () => true,
      () => false
    )
    if (!there) await this.run('init', ['-q', '--bare', '--template=', '--', bare], { cwd: bare })
  }

  async exportTo(sha: string, dir: string): Promise<void> {
    checkSha(sha)
    // A new or empty folder outside the app's: an export into a full one would keep files the commit doesn't have, and
    // `checkout --force` would overwrite whatever was there.
    dir = this.outsideFolder(dir, 'export folder')
    if (lexists(dir) && (!lstatSync(dir).isDirectory() || readdirSync(dir).length > 0)) throw new Error('The export folder must be new or empty.')
    const holder = mkdtempSync(path.join(os.tmpdir(), 'foreman-factory-export-'))
    const bare = path.join(holder, 'repo.git')
    try {
      await this.ensureBare(bare)
      await this.fetchInto(bare, sha)
      mkdirSync(dir, { recursive: true })
      await this.run('checkout', ['--force', '--quiet', sha, '--', '.'], { cwd: dir, gitDir: bare, workTree: path.resolve(dir) })
      // A tree can't carry a `.git` through checkout, but the promise is cheap to keep.
      await rm(path.join(dir, '.git'), { recursive: true, force: true })
    } finally {
      rmSync(holder, { recursive: true, force: true })
    }
  }

  async rewindTo(sha: string): Promise<void> {
    checkSha(sha)
    await this.run('symbolic-ref', ['HEAD', `refs/heads/${BRANCH}`])
    await this.run('update-ref', ['--no-deref', `refs/heads/${BRANCH}`, sha])
  }

  async mirrorCommit(sha: string, bareDir: string): Promise<void> {
    checkSha(sha)
    // New, empty, or a bare repository already (a later mirror adds to it); never some other folder.
    bareDir = this.outsideFolder(bareDir, 'mirror')
    if (lexists(bareDir)) {
      const st = lstatSync(bareDir)
      const bare = st.isDirectory() && lexists(path.join(bareDir, 'HEAD')) && lexists(path.join(bareDir, 'objects')) && !lexists(path.join(bareDir, '.git'))
      if (!st.isDirectory() || (readdirSync(bareDir).length > 0 && !bare)) throw new Error('The mirror must be a new or empty folder, or a bare repository.')
    }
    await this.ensureBare(bareDir)
    await this.fetchInto(bareDir, sha)
  }
}

/** The identity of a factory commit, as the `-c` options a single command takes. */
export function factoryIdentityOptions(): string[] {
  return ['-c', `user.name=${FACTORY_AUTHOR.name}`, '-c', `user.email=${FACTORY_AUTHOR.email}`, '-c', 'commit.gpgsign=false']
}

export function createAppGit(folder: string, confineTo?: string): AppGit {
  return new AppGitImpl(path.resolve(folder), confineTo)
}
