// The host runner (decision 2026-12-24): a station's command runs directly on this computer, as the owner, with no container and no
// proxy. Nothing is sealed: the agent keeps the owner's normal Claude login, and its code can read the owner's files and logins. What
// is kept: the app's git directory is still in Foreman's data folder, `checkTree` still looks at the folder before a run, the
// timeout and abort still kill the whole process tree, and a judged run's verdict is still only the judge's own stdout.
//
// argv runs without a shell. `['sh', '-c', x]` runs with Git for Windows' sh on Windows and /bin/sh elsewhere; `claude` runs as the
// real executable. The environment starts from Foreman's agent base and loses every FOREMAN_* variable (the turn token among them)
// and the git host tokens, and its PATH loses empty and relative entries (sh reads an empty one as the app folder). `display` is
// ignored (an Electron app opens a real window), and the memory and pid limits don't apply.
//
// None of that is a boundary. The agent runs as the owner: the `foreman` command on its PATH reads the launch token from Foreman's
// data folder and, with no turn token, is the owner at a terminal, so it can approve, publish, change runners or set keys; it can
// write Foreman's database and the app's git history; and gh's and Git's own stored logins work without any variable. On Windows a
// process that leaves the run's tree (a background job whose parent exited) is not found by the tree kill and lives until Foreman
// quits. NOT_SEALED says so in every order that ran here.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import net from 'node:net'
import path from 'node:path'
import { bundledClaudeExecutable, agentBaseEnv, findOnPath, isWindows, killProcessTree, treeSpawnOptions } from '../platform'
import { realProbe, findGitSh, gitUnixBin } from '../shells'
import { longPath, realAppFolder } from '../factorySandbox'
import { JUDGE_BIN } from '../factoryJudge'
import { appGitDir, createAppGit } from './appGit'
import { DEFAULT_OUTPUT_BYTES, attach, supervise, type RunChild, type Started } from './boxIo'
import { resolveProfile } from './profile'
import type { BoxJudge, BoxResult, BoxRun, StationDeps } from './kit'
import { removeScratch } from './fsSafe'

// How much of the app's own output a judged run keeps.
const APP_LOG_BYTES = 16 * 1024
const LOOPBACK = '127.0.0.1'

/** The variables a host run never gets, whatever the owner's environment holds: Foreman's own, and the tokens that publish. */
const DROPPED = new Set(['GH_TOKEN', 'GITHUB_TOKEN', 'GITLAB_TOKEN', 'ELECTRON_RUN_AS_NODE'])
export function hostEnv(base: Record<string, string>, platform: string = process.platform): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) {
    const key = k.toUpperCase()
    if (key.startsWith('FOREMAN_') || DROPPED.has(key)) continue
    env[k] = key === 'PATH' ? absolutePath(v, platform) : v
  }
  // cmd.exe (npm's script shell on Windows) looks in the current folder, the app's, before PATH unless this is set.
  if (platform === 'win32') env.NoDefaultCurrentDirectoryInExePath = '1'
  return env
}

/**
 * For an adopted repository's runs, so a slip doesn't act as the owner: gh reads an empty config folder, git an empty global
 * config with the factory's identity and no credential helper. It is accident prevention, not a boundary (NOT_SEALED).
 */
export async function guardedLogins(dir: string): Promise<Record<string, string>> {
  const config = path.join(dir, 'gitconfig')
  await writeFile(config, '[user]\n\tname = Foreman Factory\n\temail = factory@foreman.invalid\n[init]\n\tdefaultBranch = main\n')
  await mkdir(path.join(dir, 'gh'), { recursive: true })
  return {
    FOREMAN_DATA_DIR: path.join(dir, 'foreman-data'),
    GH_CONFIG_DIR: path.join(dir, 'gh'),
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
    GIT_TERMINAL_PROMPT: '0'
  }
}

// Compared as the OS resolves them, so a Windows 8.3 alias (`C:\\Users\\RUNNER~1`) or a link to the folder can't read as outside it.
const insideOf = (outer: string, inner: string): boolean => {
  const rel = path.relative(longPath(path.resolve(outer)).toLowerCase(), longPath(path.resolve(inner)).toLowerCase())
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * The environment of an adopted repository's run: the profile's (D57), then the guards, which it can't undo. The login
 * guards always win. Its `FOREMAN_DATA_DIR` stands only when it is an absolute folder outside the folders the run sees, not
 * Foreman's own data folder, one holding it or one inside it (but its scratch); else the run's scratch one is used, so no
 * test reaches real data.
 */
export function adoptedEnv(env: Record<string, string>, guards: Record<string, string>, at: { folders: readonly string[]; dataDir: string }): Record<string, string> {
  const out = { ...env }
  for (const [k, v] of Object.entries(guards)) if (k !== 'FOREMAN_DATA_DIR') out[k] = v
  const data = out.FOREMAN_DATA_DIR
  const scratch = path.join(at.dataDir, 'factory-scratch')
  const safe = !!data && path.isAbsolute(data) && !at.folders.some((f) => insideOf(f, data)) && !insideOf(data, at.dataDir) && (!insideOf(at.dataDir, data) || insideOf(scratch, data))
  if (!safe && guards.FOREMAN_DATA_DIR) out.FOREMAN_DATA_DIR = guards.FOREMAN_DATA_DIR
  return out
}

// One run of an adopted repository at a time, machine-wide (D58): its suite has failed for load alone.
let adoptedQueue: Promise<unknown> = Promise.resolve()
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const next = adoptedQueue.then(task, task)
  adoptedQueue = next.catch(() => undefined)
  return next
}

/** PATH without empty or relative entries: sh reads an empty entry as the current folder, which is the app's. */
function absolutePath(value: string, platform: string): string {
  const sep = platform === 'win32' ? ';' : ':'
  const absolute = platform === 'win32' ? path.win32.isAbsolute : path.posix.isAbsolute
  return value
    .split(sep)
    // On Windows `\bin` is absolute to path.win32 but relative to the current drive: only `C:\…` and `\\server\…` stay.
    .filter((dir) => dir.trim() && absolute(dir) && !(platform === 'win32' && /^[\\/](?![\\/])/.test(dir)))
    .join(sep)
}

export type HostChild = RunChild
/** Everything the runner asks of the computer, so a test can describe any one. */
export interface HostIo {
  platform: string
  spawn(file: string, args: string[], o: { cwd: string; env: Record<string, string> }): HostChild
  killTree(pid: number): Promise<void>
  /** POSIX: the process group of a child that has exited, which its background jobs may still be in. Never a lone pid. */
  killGroup?(pid: number): void
  baseEnv(): Record<string, string>
  gitSh(): string | null
  claude(): string | null
  /** A program on PATH, as a full path (an .exe on Windows), or null. */
  program(name: string): string | null
  freePort(): Promise<number>
  /** Foreman's copy of the judge's runner, `<data>/factory/judge`. */
  judgeDir(): string
  /** Makes `<folder>/node_modules` lead to the judge's, and returns what undoes it. */
  linkModules(folder: string, target: string): Promise<() => Promise<void>>
}

export function realHostIo(dataDir: string): HostIo {
  return {
    platform: process.platform,
    spawn(file, args, o) {
      const child = spawn(file, args, { cwd: o.cwd, env: o.env, shell: false, stdio: ['pipe', 'pipe', 'pipe'], ...treeSpawnOptions })
      const exited = new Promise<number>((resolve) => {
        child.once('error', (err) => {
          // A program that can't start reads as the shell's "not found" or "not executable", with the reason where the tail shows it.
          child.stderr.push(Buffer.from(`${file}: ${err.message}\n`))
          resolve((err as NodeJS.ErrnoException).code === 'ENOENT' ? 127 : 126)
        })
        child.once('close', (code, signal) => resolve(code ?? (signal ? 128 : 1)))
      })
      return { ...(child.pid !== undefined ? { pid: child.pid } : {}), stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, exited, kill: () => void child.kill() }
    },
    killTree: killProcessTree,
    killGroup(pid) {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        // The group is gone.
      }
    },
    baseEnv: agentBaseEnv,
    gitSh: () => findGitSh(realProbe()),
    claude() {
      const found = findOnPath('claude')
      if (found && !/\.(cmd|bat)$/i.test(found)) return found
      return bundledClaudeExecutable() ?? null
    },
    program: (name) => findOnPath(name),
    freePort: () =>
      new Promise((resolve, reject) => {
        const server = net.createServer()
        server.once('error', reject)
        server.listen(0, LOOPBACK, () => {
          const port = (server.address() as net.AddressInfo).port
          server.close(() => resolve(port))
        })
      }),
    judgeDir: () => path.join(dataDir, 'factory', 'judge'),
    async linkModules(folder, target) {
      const link = path.join(folder, 'node_modules')
      if (existsSync(link)) return async () => undefined
      await mkdir(folder, { recursive: true })
      await symlink(target, link, isWindows ? 'junction' : 'dir')
      // Removing a junction or a link removes the link only, never what it points at.
      return () => rm(link, { force: true, recursive: false }).catch(() => undefined)
    }
  }
}

/** The program and arguments for an argv, with no shell: Git's sh for `sh -c` on Windows, the real `claude`, a program found on PATH. */
export function hostCommand(argv: readonly string[], io: Pick<HostIo, 'platform' | 'gitSh' | 'claude' | 'program'>): { file: string; args: string[]; unixBin?: string } {
  const [first, ...rest] = argv
  if (!first) throw new Error('There is no command to run.')
  if (first === 'sh') {
    if (io.platform !== 'win32') return { file: '/bin/sh', args: rest }
    const sh = io.gitSh()
    if (!sh) throw new Error('Git for Windows’ sh was not found, so a shell line can’t run on the host. Install Git for Windows, then run `foreman factory doctor`.')
    return { file: sh, args: rest, unixBin: gitUnixBin(sh) }
  }
  if (first === 'claude') {
    const exe = io.claude()
    if (!exe) throw new Error('Claude Code was not found on this computer. Install it (https://claude.com/claude-code), sign in, then run `foreman factory doctor`.')
    return { file: exe, args: rest }
  }
  if (io.platform === 'win32') {
    const found = io.program(first)
    if (!found) throw new Error(`${first} was not found on this computer’s PATH.`)
    if (/\.(cmd|bat)$/i.test(found)) throw new Error(`${first} is a script (${path.basename(found)}) that can’t run without a shell: run it from an sh -c line instead.`)
    return { file: found, args: rest }
  }
  return { file: first, args: rest }
}

/** The PATH with `dir` first, under whatever name the environment spells it (Path on Windows). */
function withPathFirst(env: Record<string, string>, dir: string, sep: string): Record<string, string> {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
  return { ...env, [key]: env[key] ? `${dir}${sep}${env[key]}` : dir }
}

/** Mapping of the image's judge runner path to Foreman's own copy, quoted for sh, in a shell line. */
export function hostJudgeCommand(argv: readonly string[], judgeDir: string): string[] {
  const bin = `${judgeDir.replace(/\\/g, '/')}/node_modules/.bin/`
  const quoted = `'${bin.replace(/'/g, `'\\''`)}'`
  return argv.map((a) => a.split(`${JUDGE_BIN}/`).join(quoted))
}

export function createHostRunner(deps: StationDeps, io: HostIo = realHostIo(deps.dataDir)): { run(r: BoxRun): Promise<BoxResult> } {
  const sep = io.platform === 'win32' ? ';' : ':'

  // Children that have exited: their pid may belong to another process by now, so a kill never goes to it.
  const finished = new WeakSet<HostChild>()

  function start(argv: readonly string[], cwd: string, env: Record<string, string>, o: { stdin?: string; max: number }): Started {
    const cmd = hostCommand(argv, io)
    const runEnv = cmd.unixBin ? withPathFirst(env, cmd.unixBin, sep) : env
    const child = io.spawn(cmd.file, cmd.args, { cwd, env: runEnv })
    void child.exited.then(() => finished.add(child))
    return attach(child, o)
  }

  /**
   * The whole tree of each child, gone: the process and everything it started. A child that has exited is not killed by its pid
   * (which may be another process's by now), but on POSIX its process group still holds what it left running, and that goes.
   */
  async function killAll(children: HostChild[]): Promise<void> {
    if (io.platform !== 'win32') for (const c of children) if (finished.has(c) && c.pid !== undefined) io.killGroup?.(c.pid)
    await Promise.all(children.filter((c) => !finished.has(c)).map((c) => (c.pid !== undefined ? io.killTree(c.pid) : Promise.resolve()).catch(() => undefined).then(() => c.kill())))
  }

  async function runJudged(r: BoxRun, j: BoxJudge, folder: string, env: Record<string, string>): Promise<BoxResult> {
    if (!j.app.local) throw new Error('This judge has no way to start the app on the host.')
    const judgeFolder = await realAppFolder(j.folder)
    if (path.resolve(judgeFolder).toLowerCase() === path.resolve(folder).toLowerCase()) throw new Error('The judge’s folder is the app’s own: they must be different folders.')
    const judgeDir = io.judgeDir()
    if (!existsSync(path.join(judgeDir, 'node_modules'))) throw new Error('Foreman’s copy of the acceptance judge is not installed: run `foreman factory doctor`.')
    const port = await io.freePort()
    const appEnv = { ...env, ...Object.fromEntries(Object.entries(j.app.env).filter(([k]) => k !== 'FACTORY_FORWARD')) }
    // The judge reaches the app on the loopback address and the port chosen above, where the container run gives a name and a fixed port.
    const judgeEnv = Object.fromEntries(
      Object.entries(j.env).map(([k, v]) => [k, v === String(j.app.port) ? String(port) : v.replaceAll('{host}', LOOPBACK).replaceAll(`:${j.app.port}`, `:${port}`)])
    )
    const max = r.maxOutputBytes ?? DEFAULT_OUTPUT_BYTES
    const app = start(['sh', '-c', j.app.local.command.replaceAll('{port}', String(port))], folder, appEnv, { max: APP_LOG_BYTES })
    let judge: Started | undefined
    const unlink = await io.linkModules(judgeFolder, path.join(judgeDir, 'node_modules'))
    try {
      judge = start(hostJudgeCommand(r.command, judgeDir), judgeFolder, { ...env, ...judgeEnv }, { max })
      const result = await supervise(judge, () => void killAll([app.child, ...(judge ? [judge.child] : [])]), r)
      return { ...result, appLog: `${app.out.text()}${app.err.text()}`.slice(-APP_LOG_BYTES) }
    } finally {
      // The app and everything it started, whatever happened (a judge that threw, a station that was aborted).
      await killAll([app.child, ...(judge ? [judge.child] : [])])
      await unlink().catch(() => undefined)
    }
  }

  async function run(r: BoxRun): Promise<BoxResult> {
    if (!r.app.source) return runNow(r)
    return oneAtATime(async () => {
      const logins = await mkdtemp(path.join(os.tmpdir(), 'foreman-factory-logins-'))
      try {
        // Under the profile's own environment (D57), with the guards it can't undo.
        return await runNow(r, await guardedLogins(logins))
      } finally {
        await removeScratch(logins)
      }
    })
  }

  async function runNow(r: BoxRun, guards: Record<string, string> = {}): Promise<BoxResult> {
    if (r.signal.aborted) return { code: null, stdout: '', stderr: '', timedOut: false, aborted: true }
    // An adopted repository has no starter profile: its station gives the environment of its factory.toml with each run.
    const profile = r.app.source ? {} : resolveProfile(r.app)
    // The same host-side look at the folder the container runner has: no `.git`, no link, before anything runs in it.
    if (r.folder === undefined || path.resolve(r.folder).toLowerCase() === path.resolve(r.app.folder).toLowerCase()) {
      await createAppGit(r.app.folder, appGitDir(deps.dataDir, r.app.id), deps.dataDir).checkTree()
    }
    const folder = await realAppFolder(r.folder ?? r.app.folder)
    const profileEnv = (profile as { env?: Record<string, string> }).env ?? {}
    const merged = { ...hostEnv(io.baseEnv(), io.platform), ...profileEnv, ...(r.env ?? {}) }
    const env = r.app.source ? adoptedEnv(merged, guards, { folders: [folder, r.app.folder], dataDir: deps.dataDir }) : merged
    if (r.judge) {
      if (r.proxy !== 'none') throw new Error('A judged run reaches nothing outside: its proxy must be none.')
      return runJudged(r, r.judge, folder, env)
    }
    const started = start(r.command, folder, env, { ...(r.stdin !== undefined ? { stdin: r.stdin } : {}), max: r.maxOutputBytes ?? DEFAULT_OUTPUT_BYTES })
    try {
      return await supervise(started, () => void killAll([started.child]), r)
    } finally {
      // A command that left something running (a dev server, a watcher) leaves it no longer: its tree is killed with the run.
      await killAll([started.child])
    }
  }

  return { run }
}
