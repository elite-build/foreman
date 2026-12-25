// Git on an app's folder, through a hardened runner (docs/research/software-factory-impl-2.md §4.2). The folder is the agent's
// to write, so nothing in it may run: no shell, a fixed list of subcommands, the hardened environment and options of
// factoryPublish.ts (empty hooks folder, no fsmonitor, no replace refs, empty global config), and the folder's own filter
// and textconv drivers switched off. The commit identity is set on each command; no config file is ever written.
//
// The app's git directory is Foreman's, a bare repository under its data folder (`appGitDir`), and the folder holds no `.git` at
// all: every command names it (`--git-dir`), and a command that reads or writes the files names the folder as its work tree. The
// box mounts only the folder, so nothing in it can reach the history, whatever the disk does with `.GIT` or `GIT~1`. A command
// that needs only objects and refs runs from inside the git directory and never opens the folder; one that needs the files first
// has the folder checked (`checkTree`: no `.git`, no link, in any case).
import { execFile } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { rename, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { matchGlob, normalizePath } from '../../shared/factoryPaths'
import { assertGitRepoSafe, hardenedGitEnv, hardenedGitOptions } from '../factoryPublish'
import { findTreeProblem, treeProblemText } from './workTree'

export const FACTORY_AUTHOR = { name: 'Foreman Factory', email: 'factory@foreman.invalid' } as const

/**
 * Where an app's git directory is: under Foreman's data folder, next to the mirrors and exports, by the app's full id (the mirror's
 * short id can collide). Never inside the app folder.
 */
export function appGitDir(dataDir: string, appId: string): string {
  const id = appId.toLowerCase().replace(/[^a-z0-9-]/g, '')
  if (!id) throw new Error('An app’s git folder needs the app’s id.')
  return path.join(dataDir, 'factory', 'git', `${id}.git`)
}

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

export interface RepoTreeEntry extends AppGitTreeEntry {
  /** The blob's size in bytes; 0 for a submodule. */
  size: number
}

export interface AppGit {
  readonly folder: string
  /** The app's git directory: Foreman's, outside the folder. */
  readonly gitDir: string
  /** Makes the app's git directory, on `main` (and the folder itself when missing). Does nothing when it already is one. The folder gets no `.git`. */
  init(): Promise<void>
  /** Throws, in plain words, when the folder holds a `.git` (in any case, or as `GIT~1`), a link, or a file git would block on. */
  checkTree(): Promise<void>
  /**
   * An app made before the git directory moved has its `.git` in the folder. Checks it, copies its branches into the app's git
   * directory, makes the index, and deletes the folder's `.git`. Host side, and only while no station of the app runs. 'none' when
   * the folder has no `.git`.
   */
  adoptLegacy(): Promise<'none' | 'moved'>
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
  /** The bytes of a path at a commit, as they are (a binary, a UTF-16 file), or undefined when it isn't there. */
  bytesAt(sha: string, file: string): Promise<Buffer | undefined>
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
   * Fetches one branch of another repository (a URL, or a folder on this computer) into `refs/remotes/origin/<branch>` and gives
   * its commit. Only objects and that ref come across: no working tree, hooks, config, stash or other branch. `env` is added to
   * the hardened environment (the gh account a private repository is read with).
   */
  fetchRef(source: string, branch: string, env?: Record<string, string>): Promise<string>
  /** A copy of `sha` in `dir` that is a repository, with its history, for a check that compares commits (D50). Scratch only. */
  cloneTo(sha: string, dir: string): Promise<void>
  /** The commits after `from` up to `to`, oldest first. */
  commitsBetween(from: string, to: string): Promise<string[]>
  /** The files a merge of the two commits would conflict in. Nothing is checked out or committed. */
  mergeConflicts(ours: string, theirs: string): Promise<string[]>
  /** `from..to` applied onto `onto`, in a new repository at `dir`, hooks off. The new head (kept in the app's git directory), or the conflicted files. */
  rebase(onto: string, from: string, to: string, dir: string): Promise<{ head: string } | { conflicts: string[] }>
  /** `git range-diff` of one series of commits against another. */
  rangeDiff(fromA: string, toA: string, fromB: string, toB: string): Promise<string>
  /** Every entry of a commit with its size. */
  treeEntries(sha: string): Promise<RepoTreeEntry[]>
  /** The head of one work order of an adopted repository (`refs/factory/orders/<n>`, D43a), or undefined. */
  orderRef(seq: number): Promise<string | undefined>
  setOrderRef(seq: number, sha: string): Promise<void>
  /** Puts `main` at `sha` and makes the folder its files. Untracked files stay. `.factory/` is excluded from git from here on. */
  checkoutAt(sha: string): Promise<void>
  /**
   * Puts HEAD back on `main` at `sha`, leaving the folder's files as they are: a commit an agent made itself is taken out of the
   * history (Foreman makes every commit) while its work stays, uncommitted, for the next try.
   */
  rewindTo(sha: string): Promise<void>
}

const SHA = /^[0-9a-f]{40}$/
const TRAILER = /^[A-Za-z][A-Za-z0-9-]*: [^\r\n\0]+$/
const BRANCH = 'main'
const BRANCH_NAME = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]+$/
const FETCH_TIMEOUT_MS = 10 * 60_000

/**
 * A repository the agent made one folder down (`git init sub` in the box, where only `/work/.git` is read-only) becomes a gitlink
 * once added, and then status, add and commit would start another git inside it to see whether it changed: a git that reads that
 * repository's own config, so its filter, textconv or include would run or be read on this computer. Nothing here looks inside one.
 */
const SUBMODULES_OFF = ['-c', 'diff.ignoreSubmodules=all', '-c', 'submodule.recurse=false', '-c', 'status.submoduleSummary=false']

/** Every subcommand this runner will start. */
const ALLOWED = new Set(['init', 'status', 'add', 'commit', 'rev-parse', 'merge-base', 'diff', 'ls-tree', 'ls-files', 'cat-file', 'restore', 'rm', 'fetch', 'checkout', 'config', 'update-ref', 'symbolic-ref', 'read-tree', 'check-ignore', 'rev-list', 'merge-tree', 'rebase', 'range-diff'])

// The commands that read or write the folder's files: they get the folder as the work tree, and the folder is checked first. The
// others (refs, objects, the index alone) run from inside the git directory and never open the folder.
const TREE_COMMANDS = new Set(['status', 'add', 'commit', 'restore', 'rm', 'ls-files', 'check-ignore'])
// Written into the git directory while an old app's history moves in, and removed once its `.git` is gone: it says that a `.git` in
// the folder is the one being moved (a crash between the two), not one the agent made.
const MOVING = 'foreman-moving-legacy-git'

interface RunOptions {
  cwd: string
  gitDir?: string
  workTree?: string
  /** Exit codes that are an answer, not a failure. */
  okCodes?: number[]
  /** The folder was just checked (`checkTree`), or is being: don't walk it again for this command. */
  walked?: boolean
  /** Run from the git directory with no work tree, though the command is one that usually has it (the index alone). */
  indexOnly?: boolean
  /** Switch off the clean, smudge and textconv commands a config in `cwd` names. */
  guardConfig?: boolean
  /** Set the factory's commit identity for this command. */
  identity?: boolean
  /** Keep standard output as bytes (`Ran.bytes`), for a file that may not be UTF-8 text. */
  bytes?: boolean
}

interface Ran {
  code: number
  stdout: string
  bytes?: Buffer
}

function exec(args: string[], cwd: string, env: Record<string, string>, timeout = 120_000): Promise<Ran & { stderr: string }> {
  return new Promise((resolve, reject) => {
    // Never a shell: the arguments reach git as they are.
    execFile('git', args, { cwd, env, windowsHide: true, timeout, maxBuffer: 64 * 1024 * 1024, shell: false, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout, stderr })
      const code = typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : -1
      if (code > 0) return resolve({ code, stdout, stderr })
      reject(new Error(`git ${args.find((a) => ALLOWED.has(a)) ?? ''} failed: ${stderr.trim() || err.message}`))
    })
  })
}

function execBytes(args: string[], cwd: string, env: Record<string, string>): Promise<Ran & { stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, env, windowsHide: true, timeout: 120_000, maxBuffer: 64 * 1024 * 1024, shell: false, encoding: 'buffer' }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout: '', bytes: stdout, stderr: stderr.toString('utf8') })
      const code = typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : -1
      if (code > 0) return resolve({ code, stdout: '', bytes: stdout, stderr: stderr.toString('utf8') })
      reject(new Error(`git ${args.find((a) => ALLOWED.has(a)) ?? ''} failed: ${stderr.toString('utf8').trim() || err.message}`))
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
    readonly gitDir: string,
    // When set, `exportTo` and `mirrorCommit` write only below this folder (the factory's data folder), and so does the git directory.
    private readonly confineTo?: string
  ) {}

  /**
   * The git directory must be Foreman's: neither inside the app folder nor holding it (by real path, so a link can't bring it back),
   * and inside the data folder. Then it must still be a repository git may read (`gitRepoProblem`: a real directory with no link
   * inside, no `commondir`, no alternates, no grafts and a config git may read). Nothing in the box can reach it, so this is defence in
   * depth; the explicit --git-dir and --work-tree keep a planted `core.worktree` from pointing the commands elsewhere.
   */
  private checkRepo(): void {
    this.checkLocation()
    assertGitRepoSafe(this.folder, this.gitDir)
  }

  private checkLocation(): void {
    const dir = realOrPlanned(this.gitDir)
    const app = realOrPlanned(this.folder)
    if (within(app, dir) || within(dir, app)) throw new Error('The app’s git folder must be outside the app folder, and not hold it.')
    if (this.confineTo !== undefined && !within(realOrPlanned(this.confineTo), dir)) throw new Error('The app’s git folder must be inside the factory’s data folder.')
  }

  /** The options that pin a command to this app's repository, and to its folder as the work tree when it reads or writes files. */
  private repoOptions(tree: boolean): string[] {
    return [`--git-dir=${this.gitDir}`, ...(tree ? [`--work-tree=${this.folder}`, '-c', 'core.bare=false'] : [])]
  }

  async checkTree(): Promise<void> {
    const problem = await findTreeProblem(this.folder, { skippable: (rel) => this.gitLeavesAlone(rel) })
    if (problem) throw new Error(treeProblemText(problem))
  }

  /** Whether git skips a directory of the folder: its ignore rules exclude it and the index holds nothing under it. See `findTreeProblem`. */
  private async gitLeavesAlone(rel: string): Promise<boolean> {
    if (!lexists(path.join(this.gitDir, 'HEAD'))) return false
    const ignored = await this.run('check-ignore', ['-q', '--', `${rel}/`], { walked: true, okCodes: [1] })
    if (ignored.code !== 0) return false
    return (await this.run('ls-files', ['-z', '--', `${rel}/`], { walked: true })).stdout.length === 0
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
    // A command on the app's own repository is pinned to it (`init` makes it, so there is nothing to pin yet; one with its own
    // `gitDir` is on another repository: a mirror, an export).
    const own = !o.gitDir && sub !== 'init'
    const tree = own && TREE_COMMANDS.has(sub) && !o.indexOnly
    if (own && !lexists(this.gitDir)) throw new Error('This app has no git history yet.')
    const cwd = o.cwd ?? (tree ? this.folder : own ? this.gitDir : this.folder)
    // A folder that isn't a repository is not the repository around it: discovery stops at the folder.
    const env: Record<string, string> = { ...hardenedGitEnv(), GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(cwd)) }
    const pre = [...hardenedGitOptions(), '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.quotepath=off', '-c', 'gc.auto=0', ...SUBMODULES_OFF]
    if (own) {
      this.checkRepo()
      // Before git looks through the work tree: it reads any `sub/.git` it meets (a `gitdir:` file is followed to the path it names,
      // which can be a network share), and a link or a FIFO is not a file it can read safely.
      if (tree && !o.walked) await this.checkTree()
      pre.push(...this.repoOptions(tree))
      env.GIT_COMMON_DIR = this.gitDir
    }
    if (o.gitDir) pre.push(`--git-dir=${o.gitDir}`)
    if (o.workTree) pre.push(`--work-tree=${o.workTree}`, '-c', 'core.bare=false')
    if (o.identity) pre.push(...factoryIdentityOptions())
    if (o.guardConfig) pre.push(...(await configGuards(cwd, env, own ? this.repoOptions(tree) : [])))
    // check-ignore takes paths, not pathspecs, and refuses the magic that --literal-pathspecs sets.
    if (sub !== 'check-ignore') pre.push('--literal-pathspecs')
    const ran = o.bytes ? await execBytes([...pre, sub, ...args], cwd, env) : await exec([...pre, sub, ...args], cwd, env)
    if (ran.code !== 0 && !(o.okCodes ?? []).includes(ran.code)) throw new Error(`git ${sub} failed: ${ran.stdout.trim() || ran.stderr.trim() || 'exit ' + ran.code}`)
    return ran
  }

  private guarded(sub: string, args: string[], o: Partial<RunOptions> = {}): Promise<Ran> {
    return this.run(sub, args, { ...o, guardConfig: true })
  }

  async init(): Promise<void> {
    mkdirSync(this.folder, { recursive: true })
    this.checkRepo()
    // The folder holds no `.git`: a stray one is refused, not adopted (`adoptLegacy` moves an old app's, once, before a station).
    await this.checkTree()
    if (lexists(path.join(this.gitDir, 'HEAD'))) {
      // Already the app's repository: it is checked (a git directory that leads elsewhere is refused) and left as it is.
      if ((await this.run('rev-parse', ['--git-dir'], { okCodes: [128] })).code === 0) return
      throw new Error('The app’s git folder can’t be read as a repository.')
    }
    mkdirSync(this.gitDir, { recursive: true })
    await this.run('init', ['-q', '--bare', `--initial-branch=${BRANCH}`, '--template=', '--', this.gitDir], { cwd: this.gitDir })
  }

  async adoptLegacy(): Promise<'none' | 'moved'> {
    const old = path.join(this.folder, '.git')
    const marker = path.join(this.gitDir, MOVING)
    this.checkLocation()
    if (!lexists(old)) {
      // The folder's `.git` went but the marker stayed (a crash between the two): the move is done.
      await rm(marker, { force: true })
      return 'none'
    }
    if (lexists(this.gitDir)) {
      if (!lexists(marker)) {
        throw new Error('The app folder holds a .git, and Foreman already keeps this app’s history in its own data folder. Remove the folder’s .git (clone the app’s factory/ branch from GitHub to work with your own git).')
      }
      // A move that was cut short after the history was copied: only the index and the old `.git` are left.
    } else {
      assertGitRepoSafe(this.folder, old)
      // Built beside its place and renamed into it, so the git directory is whole or absent.
      const staged = `${this.gitDir}.moving`
      await rm(staged, { recursive: true, force: true })
      mkdirSync(staged, { recursive: true })
      try {
        await this.run('init', ['-q', '--bare', `--initial-branch=${BRANCH}`, '--template=', '--', staged], { cwd: staged })
        await this.fetchFrom(old, staged, '+refs/heads/*:refs/heads/*')
        await writeFile(path.join(staged, MOVING), 'The history of this app is moving in from the app folder’s .git.\n')
        await rename(staged, this.gitDir)
      } catch (e) {
        await rm(staged, { recursive: true, force: true })
        throw e
      }
    }
    // The index the old repository had is not kept (the box could have written it): it is made from HEAD, so the files that are
    // there compare against the last commit, as before.
    if ((await this.head()) !== undefined) await this.run('read-tree', ['HEAD'])
    await rm(old, { recursive: true, force: true })
    await rm(marker, { force: true })
    return 'moved'
  }

  async status(): Promise<AppGitStatusEntry[]> {
    const out = (await this.guarded('status', ['--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=all'])).stdout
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
    // (which no option here turns off), and that git runs the filters its own config names. `run` refuses a folder that holds one;
    // a gitlink an earlier commit left in the index is dropped before the add, and one the add made anyway is taken out and refused.
    await this.checkTree()
    await this.dropGitlinks()
    await this.guarded('add', ['--all', '--', '.'], { walked: true })
    const added = await this.dropGitlinks()
    if (added.length) {
      const shown = added.slice(0, 3).join(', ') + (added.length > 3 ? ` and ${added.length - 3} more` : '')
      throw new Error(`The app folder holds another git repository (${shown}): the factory commits files, not repositories, so it won’t commit. Remove its .git and run it again.`)
    }
    await this.guarded('commit', ['--quiet', '--allow-empty', '--no-verify', '--no-gpg-sign', '--no-edit', '--cleanup=verbatim', '-m', full], { identity: true, walked: true })
    return (await this.head()) as string
  }

  /** Takes every gitlink out of the index (not the folder), and says which there were. */
  private async dropGitlinks(): Promise<string[]> {
    // --stage reads the index alone, and `rm --cached --force` writes it alone: no git is started inside a gitlink.
    const out = (await this.run('ls-files', ['--stage', '-z'], { indexOnly: true })).stdout
    const links = out.split('\0').filter((l) => l.startsWith('160000 ')).map((l) => l.slice(l.indexOf('\t') + 1))
    if (links.length) await this.run('rm', ['-q', '--cached', '--force', '--', ...links], { walked: true })
    return links
  }

  async head(): Promise<string | undefined> {
    if (!existsSync(this.folder) || !lexists(this.gitDir)) return undefined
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

  async bytesAt(sha: string, file: string): Promise<Buffer | undefined> {
    const blob = await this.blobAt(sha, file)
    if (!blob) return undefined
    return (await this.run('cat-file', ['blob', blob], { bytes: true })).bytes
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

  /** Fetches from a repository (the app's git directory, or an old app's `.git`) into a bare one Foreman owns, by a hardened git. */
  private async fetchFrom(source: string, bare: string, refspec: string): Promise<void> {
    // The source is local, so no network, but a plain sha is only wanted when the serving side allows it.
    if (source === this.gitDir) this.checkRepo()
    else assertGitRepoSafe(this.folder, source)
    const env = hardenedGitEnv()
    const pre = [...hardenedGitOptions(), '-c', 'uploadpack.allowAnySHA1InWant=true', '-c', 'protocol.version=2', '-c', 'core.autocrlf=false', '-c', 'fetch.fsckObjects=true', `--git-dir=${bare}`]
    const ran = await exec([...pre, 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--no-auto-gc', '--', source, refspec], bare, env)
    if (ran.code !== 0) throw new Error(`git fetch failed: ${ran.stderr.trim() || 'exit ' + ran.code}`)
  }

  /** Fetches the commit from the app's git directory into a bare repository (and keeps it under a ref so it isn't pruned). */
  private async fetchInto(bare: string, sha: string): Promise<void> {
    await this.fetchFrom(this.gitDir, bare, `+${sha}:refs/factory/${sha}`)
    const has = await this.run('cat-file', ['-e', `${sha}^{commit}`], { cwd: bare, gitDir: bare, okCodes: [1, 128] })
    if (has.code !== 0) throw new Error(`The app has no commit ${sha}.`)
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

  async cloneTo(sha: string, dir: string): Promise<void> {
    checkSha(sha)
    dir = this.outsideFolder(dir, 'copy folder')
    if (lexists(dir) && (!lstatSync(dir).isDirectory() || readdirSync(dir).length > 0)) throw new Error('The copy folder must be new or empty.')
    mkdirSync(dir, { recursive: true })
    await this.run('init', ['-q', '--template=', `--initial-branch=${BRANCH}`, '--', dir], { cwd: dir })
    const own = path.join(dir, '.git')
    await this.fetchInto(own, sha)
    await this.run('checkout', ['--force', '--quiet', '-B', BRANCH, sha], { cwd: dir, gitDir: own, workTree: path.resolve(dir) })
  }

  async mergeConflicts(ours: string, theirs: string): Promise<string[]> {
    const ran = await this.guarded('merge-tree', ['--write-tree', '--name-only', '--no-messages', '-z', checkSha(ours), checkSha(theirs)], { okCodes: [1] })
    // The merged tree's id comes first, then each conflicted file.
    return ran.code === 0 ? [] : [...new Set(ran.stdout.split('\0').slice(1).filter(Boolean))]
  }

  async rebase(onto: string, from: string, to: string, dir: string): Promise<{ head: string } | { conflicts: string[] }> {
    checkSha(onto)
    checkSha(from)
    await this.cloneTo(to, dir)
    dir = this.outsideFolder(dir, 'copy folder')
    const own = path.join(dir, '.git')
    await this.fetchInto(own, onto)
    const at = { cwd: dir, gitDir: own, workTree: dir }
    const ran = await this.run('rebase', ['--quiet', '--no-autosquash', '--no-gpg-sign', '--empty=keep', '--reapply-cherry-picks', '--onto', onto, from, checkSha(to)], { ...at, identity: true, okCodes: [1, 128] })
    if (ran.code !== 0) {
      const conflicts = (await this.run('diff', ['--name-only', '--diff-filter=U', '-z'], at)).stdout.split('\0').filter(Boolean)
      await this.run('rebase', ['--abort'], { ...at, okCodes: [1, 128] })
      if (!conflicts.length) throw new Error(`git rebase failed: ${ran.stdout.trim() || 'exit ' + ran.code}`)
      return { conflicts }
    }
    const head = (await this.run('rev-parse', ['--verify', 'HEAD^{commit}'], at)).stdout.trim()
    this.checkRepo()
    await this.fetchFrom(own, this.gitDir, `+${head}:refs/factory/${head}`)
    return { head }
  }

  async rangeDiff(fromA: string, toA: string, fromB: string, toB: string): Promise<string> {
    return (await this.run('range-diff', ['--no-color', `${checkSha(fromA)}..${checkSha(toA)}`, `${checkSha(fromB)}..${checkSha(toB)}`])).stdout
  }

  async commitsBetween(from: string, to: string): Promise<string[]> {
    const out = (await this.run('rev-list', ['--reverse', `${checkSha(from)}..${checkSha(to)}`])).stdout
    return out.split('\n').map((l) => l.trim()).filter((l) => SHA.test(l))
  }

  async fetchRef(source: string, branch: string, extra: Record<string, string> = {}): Promise<string> {
    if (source.startsWith('-') || !BRANCH_NAME.test(branch)) throw new Error('That isn’t a repository and branch the factory can fetch.')
    this.checkRepo()
    const ref = `refs/remotes/origin/${branch}`
    const pre = [...hardenedGitOptions(), '-c', 'protocol.version=2', '-c', 'core.autocrlf=false', '-c', 'fetch.fsckObjects=true', `--git-dir=${this.gitDir}`]
    const ran = await exec(
      [...pre, 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--no-auto-gc', '--', source, `+refs/heads/${branch}:${ref}`],
      this.gitDir,
      { ...hardenedGitEnv(), ...extra, GIT_TERMINAL_PROMPT: '0' },
      FETCH_TIMEOUT_MS
    )
    if (ran.code !== 0) throw new Error(`git fetch failed: ${ran.stderr.trim() || 'exit ' + ran.code}`)
    return (await this.run('rev-parse', ['--verify', `${ref}^{commit}`])).stdout.trim()
  }

  async treeEntries(sha: string): Promise<RepoTreeEntry[]> {
    const out = (await this.run('ls-tree', ['-r', '-l', '-z', '--full-tree', checkSha(sha)])).stdout
    const entries: RepoTreeEntry[] = []
    for (const line of out.split('\0')) {
      const tab = line.indexOf('\t')
      if (tab < 0) continue
      const [mode, , blob, size] = line.slice(0, tab).split(/ +/)
      entries.push({ path: line.slice(tab + 1), blob, mode, size: Number(size) || 0 })
    }
    return entries
  }

  async orderRef(seq: number): Promise<string | undefined> {
    const r = await this.run('rev-parse', ['--verify', '--quiet', `refs/factory/orders/${Math.trunc(seq)}^{commit}`], { okCodes: [1, 128] })
    const sha = r.stdout.trim()
    return r.code === 0 && SHA.test(sha) ? sha : undefined
  }

  async setOrderRef(seq: number, sha: string): Promise<void> {
    await this.run('update-ref', ['--no-deref', `refs/factory/orders/${Math.trunc(seq)}`, checkSha(sha)])
  }

  async checkoutAt(sha: string): Promise<void> {
    checkSha(sha)
    this.checkRepo()
    mkdirSync(this.folder, { recursive: true })
    await this.checkTree()
    mkdirSync(path.join(this.gitDir, 'info'), { recursive: true })
    await writeFile(path.join(this.gitDir, 'info', 'exclude'), '.factory/\nnode_modules/\n')
    await this.run('symbolic-ref', ['HEAD', `refs/heads/${BRANCH}`])
    await this.run('update-ref', ['--no-deref', `refs/heads/${BRANCH}`, sha])
    await this.run('read-tree', ['--reset', '-u', sha], { cwd: this.folder, gitDir: this.gitDir, workTree: this.folder, guardConfig: true })
    await this.checkTree()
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

/** `gitDir` is the app's own (`appGitDir`), outside `folder`; `confineTo` the data folder that exports, mirrors and it must be inside. */
export function createAppGit(folder: string, gitDir: string, confineTo?: string): AppGit {
  return new AppGitImpl(path.resolve(folder), path.resolve(gitDir), confineTo)
}
