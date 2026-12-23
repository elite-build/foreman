// The sealed work container a station's command runs in (docs/research/software-factory-impl-2.md §4.1). One call is one
// `docker run --rm -i` on the app's internal network, from the image the doctor tested, with an egress proxy of its own for
// the run when it needs one. The proxy is always stopped (and its meter settled) in `finally`, whatever happened.
import { createHash, randomBytes } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { ProxyHandle } from '../factoryEgress'
import { FactoryKeyStore } from '../factoryEgress'
import { WORK_PROXY_ENV, ensureInternalNetwork, gitFolderOf, hostUser, realAppFolder, workOrderRunArgs, workProxyEnv } from '../factorySandbox'
import { judgeUser } from '../factoryJudge'
import type { TargetProfile } from '../../shared/factoryProfiles'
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
/**
 * The folder's `.git`, to be mounted read-only over it: an agent in the box can't plant a config that the host's git then reads (an
 * include of a UNC path would send this computer's Windows credentials). Foreman makes every commit on the host. A `.git` that is
 * a link or a file is refused; a folder with none gets no mount (the host's git refuses a planted one, appGit.ts).
 *
 * The mount is not the whole answer: on a case-insensitive disk (Docker Desktop on Windows and macOS) `/work/.GIT`, or the short
 * name `GIT~1`, reaches the same folder through the writable mount of the app folder. So the host's git checks the whole `.git`
 * before it starts (gitRepoProblem), and a writable run fails if its `.git` changed (`gitSnapshot`).
 */
function gitMount(folder: string): { gitFolder?: string } {
  let st
  try {
    st = lstatSync(path.join(folder, '.git'))
  } catch {
    return {}
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('The app folder’s .git is not a plain folder (a link, or a file naming another repository), so the factory won’t run in it.')
  return { gitFolder: gitFolderOf(folder) }
}

/** Every entry of a `.git` (links not followed) with its content's hash: what a run must leave exactly as it was. */
function gitSnapshot(gitFolder: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (dir: string, rel: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isSymbolicLink()) out.set(r, `link ${readlinkSync(full)}`)
      else if (e.isDirectory()) {
        out.set(r, 'dir')
        walk(full, r)
      } else if (e.isFile()) out.set(r, createHash('sha256').update(readFileSync(full)).digest('hex'))
      // A FIFO or a device is never read (a FIFO would block): a real repository has none, so its presence is the change.
      else out.set(r, 'special')
    }
  }
  walk(gitFolder, '')
  return out
}

/** The first path of `.git` that differs from the snapshot, or undefined. */
function gitChanged(gitFolder: string, before: Map<string, string>): string | undefined {
  let after: Map<string, string>
  try {
    after = gitSnapshot(gitFolder)
  } catch {
    return '.git'
  }
  for (const [p, h] of after) if (before.get(p) !== h) return p
  for (const p of before.keys()) if (!after.has(p)) return p
  return undefined
}

const gitChangedError = (p: string): Error =>
  new Error(`The run changed the app folder’s .git (${p === '.git' ? 'the folder itself' : p}), which the box must never write, so the factory stopped. Put the repository back as Foreman left it before running it again.`)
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
      ...gitMount(c.folder),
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
    const folder = await realAppFolder(r.folder ?? r.app.folder)
    const network = `foreman-factory-${short(r.app.id)}`
    const name = `foreman-factory-${short(r.app.id)}-${randomBytes(4).toString('hex')}`
    // 1. The app's internal network (the proxy joins it as `proxy`).
    await ensureInternalNetwork(deps.cli, network, r.app.id)

    // The folder's .git as it is before a run that can write the folder (the judged app's container always can): see gitMount.
    const gitFolder = gitMount(folder).gitFolder
    const before = gitFolder !== undefined && (!r.readOnly || r.judge) ? gitSnapshot(gitFolder) : undefined
    /** Removes the run's containers, then fails the run if its .git is not as it was. */
    const unchanged = async <T>(result: T): Promise<T> => {
      if (!before || gitFolder === undefined) return result
      await deps.cli.run(['rm', '-f', name]).catch(() => undefined)
      if (r.judge) await deps.cli.run(['rm', '-f', `${name}-app`]).catch(() => undefined)
      const changed = gitChanged(gitFolder, before)
      if (changed) throw gitChangedError(changed)
      return result
    }

    let handle: ProxyHandle | null = null
    let failure: unknown
    try {
      // 2. The proxy, when the station reaches anything. A package-registry run holds no model credential.
      if (r.proxy !== 'none') handle = await deps.egress.start({ appId: r.app.id, orderId: r.order?.id ?? null }, { credential: r.proxy === 'model' })
      if (r.signal.aborted) return { code: null, stdout: '', stderr: '', timedOut: false, aborted: true }

      // An acceptance run: the app in one container, the judge in another (docs/research/software-factory-impl-2.md D39).
      if (r.judge) {
        if (r.proxy !== 'none') throw new Error('A judged run reaches nothing outside: its proxy must be none.')
        return await unchanged(await runJudged(r, r.judge, { name, image: passed.imageId, folder, network, profile }))
      }

      // 3. The sealed arguments. The proxy's variables come last, so nothing a profile or a station sets can replace them.
      const mode = new FactoryKeyStore(deps.secrets).get()?.mode ?? 'api'
      const proxyEnv = r.proxy === 'model' ? workProxyEnv(mode) : r.proxy === 'packages' ? Object.fromEntries(NETWORK_ENV.map((k) => [k, WORK_PROXY_ENV[k]])) : {}
      const profileEnv = (profile as { env?: Record<string, string> }).env ?? {}
      const args = workOrderRunArgs({
        name,
        image: passed.imageId,
        appFolder: folder,
        ...gitMount(folder),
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

      return await unchanged(await execute(args, r, [name]))
    } catch (e) {
      failure = e
      throw e
    } finally {
      // 7. Whatever happened: the container (a killed docker CLI can leave one), then the proxy, which settles the meter (D11).
      await deps.cli.run(['rm', '-f', name]).catch(() => undefined)
      if (r.judge) await deps.cli.run(['rm', '-f', `${name}-app`]).catch(() => undefined)
      if (handle) {
        try {
          await deps.egress.stop(handle)
        } catch (e) {
          if (failure === undefined) throw e
        }
      }
    }
  }

  return { run }
}
