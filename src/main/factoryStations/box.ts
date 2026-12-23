// The sealed work container a station's command runs in (docs/research/software-factory-impl-2.md §4.1). One call is one
// `docker run --rm -i` on the app's internal network, from the image the doctor tested, with an egress proxy of its own for
// the run when it needs one. The proxy is always stopped (and its meter settled) in `finally`, whatever happened.
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { ProxyHandle } from '../factoryEgress'
import { FactoryKeyStore } from '../factoryEgress'
import { WORK_PROXY_ENV, ensureInternalNetwork, hostUser, realAppFolder, workOrderRunArgs, workProxyEnv } from '../factorySandbox'
import { judgeUser } from '../factoryJudge'
import type { TargetProfile } from '../../shared/factoryProfiles'
import { appGitDir, createAppGit } from './appGit'
import { resolveProfile } from './profile'
import type { BoxJudge, BoxResult, BoxRun, StationDeps } from './kit'

const DEFAULT_OUTPUT_BYTES = 1024 * 1024
// How long to wait for the output streams to end once the container has exited.
const STREAM_END_MS = 2000
// How much of the app container's own output a judged run keeps.
const APP_LOG_BYTES = 16 * 1024
// Of the proxy's variables, the ones that only name the proxy: what a package-registry run gets (no model route, no credential).
const NETWORK_ENV = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy']

const short = (id: string): string => id.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 8) || 'app'
const label = (v: string): string => v.replace(/[\r\n\0]/g, ' ').slice(0, 120)

/** The last `max` bytes of a stream, with a note on top when the start was dropped. */
class Tail {
  private chunks: Buffer[] = []
  private size = 0
  private dropped = false
  constructor(private readonly max: number) {}

  push(chunk: Buffer): void {
    this.chunks.push(chunk)
    this.size += chunk.length
    // Compacted at twice the limit, so a long stream isn't re-copied on every chunk.
    if (this.size > this.max * 2) this.compact()
  }

  private compact(): void {
    const all = Buffer.concat(this.chunks)
    if (all.length > this.max) this.dropped = true
    this.chunks = [all.subarray(Math.max(0, all.length - this.max))]
    this.size = this.chunks[0].length
  }

  text(): string {
    this.compact()
    const body = this.chunks[0].toString('utf8')
    return this.dropped ? `[earlier output dropped]\n${body}` : body
  }
}

function collect(stream: Readable, tail: Tail): Promise<void> {
  return new Promise((resolve) => {
    stream.on('data', (c: Buffer | string) => tail.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
    stream.once('end', resolve)
    stream.once('close', resolve)
    stream.once('error', () => resolve())
  })
}

export function createBox(deps: StationDeps): { run(r: BoxRun): Promise<BoxResult> } {
  // Nothing in `deps` is read until a run starts: the kit is built with placeholder dependencies in tests.
  /** One `docker run` on the CLI: its stdin sent, its output kept (the last `maxOutputBytes`), and every container in `kills` killed on a timeout or an abort. */
  async function execute(args: string[], r: BoxRun, kills: string[]): Promise<BoxResult> {
    // 4. Start it, and send stdin.
    const child = deps.cli.start(args)
    const max = r.maxOutputBytes ?? DEFAULT_OUTPUT_BYTES
    const out = new Tail(max)
    const err = new Tail(max)
    const ended = Promise.all([collect(child.stdout, out), collect(child.stderr, err)])
    child.stdin.on('error', () => undefined)
    child.stdin.end(r.stdin ?? '')
  
    // 6. Kill on timeout or abort: the container first (the CLI process alone would leave it running), then the process.
    let timedOut = false
    let aborted = false
    let killed = false
    const kill = (): void => {
      if (killed) return
      killed = true
      for (const n of kills) void deps.cli.run(['kill', n]).catch(() => undefined)
      child.kill()
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, r.timeoutMs)
    const onAbort = (): void => {
      aborted = true
      kill()
    }
    r.signal.addEventListener('abort', onAbort, { once: true })
    if (r.signal.aborted) onAbort()
    let code: number
    try {
      code = await child.exited
    } finally {
      clearTimeout(timer)
      r.signal.removeEventListener('abort', onAbort)
    }
    // 5. The output tail, once the streams have ended (a stream that never does is not waited for).
    await Promise.race([ended, new Promise<void>((resolve) => setTimeout(resolve, STREAM_END_MS).unref?.())])
    return { code: timedOut || aborted ? null : code, stdout: out.text(), stderr: err.text(), timedOut, aborted }
  }

  /**
   * An acceptance run, apart from the app. The app starts in a container of its own (detached, as the app's user, on the candidate's
   * folder); the judge runs once in another, as the judge's user, on Foreman's read-only folder, and reaches the app by its name on
   * the app's internal network. Nothing is shared between them: not a mount, a process namespace, a stream or a user. What the judge
   * prints is the verdict; the app's own output only goes in `appLog`.
   */
  async function runJudged(r: BoxRun, j: BoxJudge, c: { name: string; image: string; folder: string; network: string; profile: TargetProfile }): Promise<BoxResult> {
    const appName = `${c.name}-app`
    const appUser = hostUser()
    const judgeFolder = await realAppFolder(j.folder)
    if (path.resolve(judgeFolder).toLowerCase() === path.resolve(c.folder).toLowerCase()) throw new Error('The judge’s folder is the app’s own: they must be different folders.')
    const profileEnv = (c.profile as { env?: Record<string, string> }).env ?? {}
    const limits = { memoryMb: c.profile.container.memoryMb, pids: c.profile.container.pids, cpus: c.profile.container.cpus, tmpMb: c.profile.container.tmpMb }
    const labels = { 'foreman.factory.app': r.app.id, 'foreman.factory.role': 'work', 'foreman.factory.station': label(r.station), ...(r.order ? { 'foreman.factory.order': r.order.id } : {}) }
    const appCommand = ['sh', '-c', j.app.command]
    const appArgs = workOrderRunArgs({
      name: appName,
      image: c.image,
      appFolder: c.folder,
      network: c.network,
      user: appUser,
      limits,
      env: { ...profileEnv, ...(r.env ?? {}), ...j.app.env },
      labels: { ...labels, 'foreman.factory.part': 'app' },
      command: j.app.display ? ['xvfb-run', '-a', ...appCommand] : appCommand,
      mode: 'detached'
    })
    const judgeEnv = Object.fromEntries(Object.entries(j.env).map(([k, v]) => [k, v.replaceAll('{host}', appName)]))
    const judgeArgs = workOrderRunArgs({
      name: c.name,
      image: c.image,
      appFolder: judgeFolder,
      network: c.network,
      user: judgeUser(appUser),
      limits,
      env: { ...profileEnv, ...judgeEnv },
      labels: { ...labels, 'foreman.factory.part': 'judge' },
      command: r.command,
      mode: 'once',
      interactive: true,
      readOnly: true
    })
    const started = await deps.cli.run(appArgs)
    if (started.code !== 0) throw new Error(`Couldn’t start the app’s container: ${started.stderr.trim().split(/\r?\n/).pop() || `docker exited with code ${started.code}`}`)
    const result = await execute(judgeArgs, r, [c.name, appName])
    // What the app printed, for a person: read after the verdict, kept short, and never parsed.
    const logs = await deps.cli.run(['logs', '--tail', '200', appName]).catch(() => undefined)
    const appLog = logs ? `${logs.stdout.toString('utf8')}${logs.stderr}`.slice(-APP_LOG_BYTES) : ''
    return { ...result, appLog }
  }

  async function run(r: BoxRun): Promise<BoxResult> {
    if (r.signal.aborted) return { code: null, stdout: '', stderr: '', timedOut: false, aborted: true }
    const passed = deps.sandbox.pass()
    if (!passed) throw new Error('Run `foreman factory doctor` first: work containers run the image the doctor tested.')
    const profile = resolveProfile(r.app)
    // The app's own folder (not a scratch copy or an export, which Foreman made) holds no `.git` in any case and no link before a
    // box mounts it writable: the history is in Foreman's data folder, which no box mounts (appGit.ts).
    if (r.folder === undefined || path.resolve(r.folder).toLowerCase() === path.resolve(r.app.folder).toLowerCase()) {
      await createAppGit(r.app.folder, appGitDir(deps.dataDir, r.app.id), deps.dataDir).checkTree()
    }
    const folder = await realAppFolder(r.folder ?? r.app.folder)
    const network = `foreman-factory-${short(r.app.id)}`
    const name = `foreman-factory-${short(r.app.id)}-${randomBytes(4).toString('hex')}`
    // 1. The app's internal network (the proxy joins it as `proxy`).
    await ensureInternalNetwork(deps.cli, network, r.app.id)

    let handle: ProxyHandle | null = null
    let failure: unknown
    try {
      // 2. The proxy, when the station reaches anything. A package-registry run holds no model credential.
      if (r.proxy !== 'none') handle = await deps.egress.start({ appId: r.app.id, orderId: r.order?.id ?? null }, { credential: r.proxy === 'model' })
      if (r.signal.aborted) return { code: null, stdout: '', stderr: '', timedOut: false, aborted: true }

      // An acceptance run: the app in one container, the judge in another (docs/research/software-factory-impl-2.md D39).
      if (r.judge) {
        if (r.proxy !== 'none') throw new Error('A judged run reaches nothing outside: its proxy must be none.')
        return await runJudged(r, r.judge, { name, image: passed.imageId, folder, network, profile })
      }

      // 3. The sealed arguments. The proxy's variables come last, so nothing a profile or a station sets can replace them.
      const mode = new FactoryKeyStore(deps.secrets).get()?.mode ?? 'api'
      const proxyEnv = r.proxy === 'model' ? workProxyEnv(mode) : r.proxy === 'packages' ? Object.fromEntries(NETWORK_ENV.map((k) => [k, WORK_PROXY_ENV[k]])) : {}
      const profileEnv = (profile as { env?: Record<string, string> }).env ?? {}
      const args = workOrderRunArgs({
        name,
        image: passed.imageId,
        appFolder: folder,
        network,
        user: hostUser(),
        limits: { memoryMb: profile.container.memoryMb, pids: profile.container.pids, cpus: profile.container.cpus, tmpMb: profile.container.tmpMb },
        env: { ...profileEnv, ...(r.env ?? {}), ...proxyEnv },
        labels: {
          'foreman.factory.app': r.app.id,
          'foreman.factory.role': 'work',
          'foreman.factory.station': label(r.station),
          ...(r.order ? { 'foreman.factory.order': r.order.id } : {})
        },
        command: r.display ? ['xvfb-run', '-a', ...r.command] : r.command,
        mode: 'once',
        interactive: true,
        ...(r.readOnly ? { readOnly: true } : {})
      })

      return await execute(args, r, [name])
    } catch (e) {
      failure = e
      throw e
    } finally {
      // 7. Whatever happened: the container (a killed docker CLI can leave one), then the proxy, which settles the meter (D11).
      const left: string[] = []
      for (const n of r.judge ? [name, `${name}-app`] : [name]) if (!(await removed(n))) left.push(n)
      if (handle) {
        try {
          await deps.egress.stop(handle)
        } catch (e) {
          if (failure === undefined) throw e
        }
      }
      // A box that may still be running may still be writing the folder, after the station's host git has checked it: the run
      // fails, so nothing reads or commits the folder after it.
      if (left.length && failure === undefined) throw new Error(`The work container ${left.join(' and ')} could not be removed and may still be writing the folder it mounted, so the factory stops here. Remove it (docker rm -f) and run the station again.`)
    }
  }

  /** Removes a container; false only when Docker says it is still there afterwards. */
  async function removed(n: string): Promise<boolean> {
    for (let i = 0; i < 2; i++) {
      const rm = await deps.cli.run(['rm', '-f', n]).catch(() => undefined)
      if (rm?.code === 0) return true
    }
    const seen = await deps.cli.run(['container', 'inspect', '--format', '{{.Id}}', n]).catch(() => undefined)
    return seen?.code !== 0
  }

  return { run }
}
