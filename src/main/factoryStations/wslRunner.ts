// The WSL runner (decision 2026-12-24): a station's command runs in the `foreman-factory` distro as the user `factory`, on exactly one
// Windows folder. The folder is mounted with `mount -t drvfs` (as root, the Windows drives themselves are never mounted) at
// /work/<run id> and unmounted in `finally`. Every wsl.exe call is an argument list with `--exec`, so no shell sees a path.
// Partly sealed: the distro sees only that folder, but it has unrestricted internet, and the model token is in the agent's environment
// (it travels in WSLENV, never on a command line), so the agent's own code can read it. Docker keeps the token in a proxy instead.
// Every app's run uses the same two users, so runs take turns (one in the distro at a time, whichever app): no run can read another's
// folder or token, and when a run ends every process of those users is killed, not only those still carrying the run's id. Each run
// gets an empty home and /tmp of its own, removed after it, so nothing an earlier run left (Claude Code's transcripts) is read.
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { FactoryKeyStore } from '../factoryEgress'
import { realExec, type RunnerExec } from '../factoryHostChecks'
import {
  FREE_PORT_ARGV,
  WSL_BROWSERS,
  WSL_FACTORY_UID,
  WSL_FACTORY_USER,
  WSL_JUDGE_UID,
  WSL_JUDGE_USER,
  homeArgs,
  killRunArgs,
  killUsersArgs,
  mountArgs,
  realWslDeps,
  rmdirArgs,
  unmountArgs,
  wslEnv,
  wslRunArgs
} from '../factoryWsl'
import { realAppFolder } from '../factorySandbox'
import { appGitDir, createAppGit } from './appGit'
import { DEFAULT_OUTPUT_BYTES, attach, supervise, type RunChild, type Started } from './boxIo'
import { realHostIo, type HostIo } from './hostRunner'
import { resolveProfile } from './profile'
import type { BoxJudge, BoxResult, BoxRun, StationDeps } from './kit'

const APP_LOG_BYTES = 16 * 1024
const LOOPBACK = '127.0.0.1'

// The distro's turn: one run at a time, for every app and every runner made in this process.
let turn: Promise<void> = Promise.resolve()
/** Waits for the distro; null when the run was aborted while waiting. The returned function lets the next run in. */
function waitTurn(signal: AbortSignal): Promise<(() => void) | null> {
  let release: () => void = () => undefined
  const mine = new Promise<void>((resolve) => (release = resolve))
  const before = turn
  turn = before.then(() => mine)
  return new Promise((resolve) => {
    const onAbort = (): void => {
      // Still in the queue: the turn passes on when it comes.
      void before.then(release)
      resolve(null)
    }
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    void before.then(() => {
      signal.removeEventListener('abort', onAbort)
      if (signal.aborted) return
      resolve(release)
    })
  })
}

export interface WslRunnerIo {
  host: HostIo
  exec: RunnerExec
  wslExe: string
}

export function createWslRunner(deps: StationDeps, io?: Partial<WslRunnerIo> & { platform?: string }): { run(r: BoxRun): Promise<BoxResult> } {
  const host = io?.host ?? realHostIo(deps.dataDir)
  const exec = io?.exec ?? realExec
  const platform = io?.platform ?? host.platform
  const wslExe = io?.wslExe ?? realWslDeps(exec, {}).wslExe
  const callEnv = (pass: Record<string, string> = {}): Record<string, string> => wslEnv(host.baseEnv(), pass)

  /** A control call to the distro, as root (mount, kill, unmount). */
  const control = (args: string[]) => exec(wslExe, args, { env: callEnv(), timeoutMs: 60_000 })

  async function killRun(runId: string): Promise<void> {
    await control(killRunArgs(runId)).catch(() => undefined)
  }
  /** Every process of the factory's two users: only one run is in the distro, so they are all this run's. */
  async function killUsers(): Promise<void> {
    await control(killUsersArgs()).catch(() => undefined)
  }

  /** One of the run's own processes: wsl.exe running `argv` as `user` in `cwd`. Its environment carries the run's variables via WSLENV. */
  function start(runId: string, user: string, cwd: string, argv: readonly string[], env: Record<string, string>, o: { stdin?: string; max: number }): Started {
    // wsl.exe sets HOME from the user's passwd entry over what WSLENV brings, so the run's own home is set by `env`, still no shell.
    const { HOME: home, ...pass } = env
    const command = home ? ['env', `HOME=${home}`, ...argv] : argv
    const child = host.spawn(wslExe, wslRunArgs(user, cwd, command), { cwd: deps.dataDir, env: callEnv({ ...pass, FACTORY_RUN: runId }) })
    return attach(child, o)
  }

  /** The processes of the run are gone: wsl.exe's own tree on this side, and everything carrying the run's id inside the distro. */
  async function killAll(runId: string, children: RunChild[]): Promise<void> {
    await Promise.all([...children.map((c) => (c.pid !== undefined ? host.killTree(c.pid) : Promise.resolve()).catch(() => undefined).then(() => c.kill())), killRun(runId)])
  }

  /** The credential a model run carries: the subscription token as CLAUDE_CODE_OAUTH_TOKEN, or an API key. Visible to the agent's code. */
  function credential(r: BoxRun): Record<string, string> {
    if (r.proxy !== 'model') return {}
    const key = new FactoryKeyStore(deps.secrets).get()
    if (!key) throw new Error('The factory has no model credential: run `foreman factory key set`.')
    return key.mode === 'subscription' ? { CLAUDE_CODE_OAUTH_TOKEN: key.key } : { ANTHROPIC_API_KEY: key.key }
  }

  async function runJudged(r: BoxRun, j: BoxJudge, runId: string, appDir: string, judgeFolder: string, env: Record<string, string>): Promise<BoxResult> {
    if (!j.app.local) throw new Error('This judge has no way to start the app in WSL.')
    const judgeMount = mountArgs(judgeFolder, runId, { uid: WSL_JUDGE_UID, readOnly: true, suffix: '-judge' })
    const mounted = await control(judgeMount.mkdir).then(() => control(judgeMount.mount))
    if (mounted.code !== 0) throw new Error(`The judge’s folder could not be mounted read-only: ${mounted.stderr.trim().split(/\r?\n/)[0] ?? `exit ${mounted.code}`}`)
    let app: Started | undefined
    let judge: Started | undefined
    try {
      const portRun = await exec(wslExe, wslRunArgs(WSL_FACTORY_USER, '/', FREE_PORT_ARGV), { env: callEnv(), timeoutMs: 30_000 })
      const port = Number(portRun.stdout.trim())
      if (portRun.code !== 0 || !Number.isInteger(port) || port < 1024) throw new Error('Could not find a free port in the distro.')
      const appEnv = { ...env, ...Object.fromEntries(Object.entries(j.app.env).filter(([k]) => k !== 'FACTORY_FORWARD')) }
      const localCommand = j.app.local.command.replaceAll('{port}', String(port))
      // The app runs as the factory user on the candidate's folder; the judge as another user on Foreman's folder, read-only.
      app = start(runId, WSL_FACTORY_USER, appDir, j.app.display ? ['xvfb-run', '-a', 'sh', '-c', localCommand] : ['sh', '-c', localCommand], appEnv, { max: APP_LOG_BYTES })
      const judgeEnv = Object.fromEntries(
        Object.entries(j.env).map(([k, v]) => [k, v === String(j.app.port) ? String(port) : v.replaceAll('{host}', LOOPBACK).replaceAll(`:${j.app.port}`, `:${port}`)])
      )
      judge = start(runId, WSL_JUDGE_USER, judgeMount.dir, r.command, { PLAYWRIGHT_BROWSERS_PATH: WSL_BROWSERS, ...judgeEnv }, { max: r.maxOutputBytes ?? DEFAULT_OUTPUT_BYTES })
      const started = [app.child, judge.child]
      const result = await supervise(judge, () => void killAll(runId, started), r)
      return { ...result, appLog: `${app.out.text()}${app.err.text()}`.slice(-APP_LOG_BYTES) }
    } finally {
      await killAll(runId, [...(app ? [app.child] : []), ...(judge ? [judge.child] : [])])
      await unmount(judgeMount.dir)
    }
  }

  /** Unmounts a run's folder (lazily if busy) and removes its mount point; false when it is still mounted. */
  async function unmount(dir: string): Promise<boolean> {
    let gone = (await control(unmountArgs(dir)).catch(() => undefined))?.code === 0
    if (!gone) gone = (await control(unmountArgs(dir, true)).catch(() => undefined))?.code === 0
    if (gone) await control(rmdirArgs(dir)).catch(() => undefined)
    return gone
  }

  async function run(r: BoxRun): Promise<BoxResult> {
    if (r.signal.aborted) return { code: null, stdout: '', stderr: '', timedOut: false, aborted: true }
    if (platform !== 'win32') throw new Error('The wsl runner needs Windows with WSL.')
    const profile = resolveProfile(r.app)
    if (r.folder === undefined || path.resolve(r.folder).toLowerCase() === path.resolve(r.app.folder).toLowerCase()) {
      await createAppGit(r.app.folder, appGitDir(deps.dataDir, r.app.id), deps.dataDir).checkTree()
    }
    const folder = await realAppFolder(r.folder ?? r.app.folder)
    const judgeFolder = r.judge ? await realAppFolder(r.judge.folder) : undefined
    if (judgeFolder && path.resolve(judgeFolder).toLowerCase() === path.resolve(folder).toLowerCase()) throw new Error('The judge’s folder is the app’s own: they must be different folders.')
    const runId = randomBytes(6).toString('hex')
    const appMount = mountArgs(folder, runId, { uid: WSL_FACTORY_UID })
    const home = homeArgs(runId)
    const profileEnv = (profile as { env?: Record<string, string> }).env ?? {}
    // The run's own home and /tmp, then the credential last, so nothing a profile or a station sets can replace them.
    const env = { PLAYWRIGHT_BROWSERS_PATH: WSL_BROWSERS, DISABLE_AUTOUPDATER: '1', ...profileEnv, ...(r.env ?? {}), HOME: home.dir, TMPDIR: `${home.dir}/tmp`, ...credential(r) }
    const release = await waitTurn(r.signal)
    if (!release) return { code: null, stdout: '', stderr: '', timedOut: false, aborted: true }
    try {
      return await runInTurn(r, runId, appMount, home, judgeFolder, env)
    } finally {
      release()
    }
  }

  async function runInTurn(r: BoxRun, runId: string, appMount: ReturnType<typeof mountArgs>, home: ReturnType<typeof homeArgs>, judgeFolder: string | undefined, env: Record<string, string>): Promise<BoxResult> {
    let failure: unknown
    let mountedApp = false
    try {
      const madeHome = await control(home.make)
      if (madeHome.code !== 0) throw new Error(`The distro could not make the run’s home ${home.dir}: ${madeHome.stderr.trim().split(/\r?\n/)[0] ?? `exit ${madeHome.code}`}. Run \`foreman factory doctor\`.`)
      const made = await control(appMount.mkdir)
      if (made.code !== 0) throw new Error(`The distro could not make ${appMount.dir}: ${made.stderr.trim().split(/\r?\n/)[0] ?? `exit ${made.code}`}. Run \`foreman factory doctor\`.`)
      const mount = await control(appMount.mount)
      if (mount.code !== 0) throw new Error(`The app’s folder could not be mounted in the distro: ${mount.stderr.trim().split(/\r?\n/)[0] ?? `exit ${mount.code}`}`)
      mountedApp = true
      if (r.judge && judgeFolder) {
        if (r.proxy !== 'none') throw new Error('A judged run reaches nothing outside: its proxy must be none.')
        return await runJudged(r, r.judge, runId, appMount.dir, judgeFolder, env)
      }
      const argv = r.display ? ['xvfb-run', '-a', ...r.command] : r.command
      const started = start(runId, WSL_FACTORY_USER, appMount.dir, argv, env, { ...(r.stdin !== undefined ? { stdin: r.stdin } : {}), max: r.maxOutputBytes ?? DEFAULT_OUTPUT_BYTES })
      try {
        return await supervise(started, () => void killAll(runId, [started.child]), r)
      } finally {
        await killAll(runId, [started.child])
      }
    } catch (e) {
      failure = e
      throw e
    } finally {
      // Whatever happened: nothing of the run is left, then the folder is let go. A folder that is still mounted may still be written.
      await killRun(runId)
      await killUsers()
      await control(home.remove).catch(() => undefined)
      const gone = mountedApp ? await unmount(appMount.dir) : true
      if (!gone && failure === undefined) throw new Error(`The distro could not let go of ${appMount.dir}, and the folder may still be written to, so the factory stops here. Run \`wsl --terminate ${'foreman-factory'}\` and run the station again.`)
    }
  }

  return { run }
}
