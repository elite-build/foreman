// Running the hub's tunnel on this computer (docs/connect.md): fetch a pinned `cloudflared`, check its
// checksum before it is ever run, and keep it running with the token the hub gave, restarting it if it stops. The token goes
// in the environment (`TUNNEL_TOKEN`), not on the command line, where any program could read it from the process list.
import { spawn as nodeSpawn, execFile, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { TunnelState } from '../../shared/connectHub'
import release from './release.json'

export type { TunnelState }
export interface Asset { file: string; kind: 'bin' | 'tgz'; sha256: string }
export interface Release { version: string; assets: Record<string, Asset> }
export const PINNED: Release = release as Release

const DOWNLOAD_BASE = 'https://github.com/cloudflare/cloudflared/releases/download'
const BACKOFF_MS = [2_000, 5_000, 10_000, 20_000, 40_000, 60_000]
/** It has been up this long: the next failure starts the backoff from the beginning again. */
const STABLE_MS = 60_000

/** `win32-x64`, `darwin-arm64`, …; null where there is no build. */
export const platformKey = (platform: string, arch: string): string => `${platform}-${arch}`

export interface TunnelInfo { state: TunnelState; error?: string }

interface BinaryDeps {
  /** Where the binary is kept: `<data folder>/cloudflared`. */
  dir: string
  release?: Release
  platform?: string
  arch?: string
  fetch?: typeof fetch
  /** Unpacks a .tgz into a folder; the system's own `tar` by default. */
  extract?: (archive: string, into: string) => Promise<void>
}

const tarExtract = (archive: string, into: string) =>
  new Promise<void>((resolve, reject) => execFile('tar', ['-xzf', archive, '-C', into], { windowsHide: true }, (err) => (err ? reject(new Error(`Could not unpack cloudflared: ${err.message}`)) : resolve())))

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const exists = (file: string) => stat(file).then(() => true, () => false)

/** The pinned `cloudflared` for this computer, downloaded and verified once and kept. */
export class CloudflaredBinary {
  constructor(private deps: BinaryDeps) {}

  private get release(): Release { return this.deps.release ?? PINNED }

  /** Whether there is a build for this computer at all. */
  get supported(): boolean {
    return Boolean(this.release.assets[platformKey(this.deps.platform ?? process.platform, this.deps.arch ?? process.arch)])
  }

  /** The path to a verified binary, fetching it first if it is not there. `progress` hears when it is downloading. */
  async ensure(progress?: () => void): Promise<string> {
    const key = platformKey(this.deps.platform ?? process.platform, this.deps.arch ?? process.arch)
    const asset = this.release.assets[key]
    if (!asset) throw new Error(`There is no cloudflared build for this computer (${key}).`)
    const folder = path.join(this.deps.dir, this.release.version)
    const binary = path.join(folder, (this.deps.platform ?? process.platform) === 'win32' ? 'cloudflared.exe' : 'cloudflared')
    const marker = `${binary}.verified`
    // Verified before: the marker holds the checksum of the download it came from, so a different pin downloads again.
    if ((await exists(binary)) && (await readFile(marker, 'utf8').catch(() => '')).trim() === asset.sha256) return binary
    progress?.()
    await mkdir(folder, { recursive: true })
    const response = await (this.deps.fetch ?? fetch)(`${DOWNLOAD_BASE}/${this.release.version}/${asset.file}`, { redirect: 'follow' }).catch((err: unknown) => {
      throw new Error(`Could not download cloudflared: ${err instanceof Error ? err.message : String(err)}`)
    })
    if (!response.ok) throw new Error(`Could not download cloudflared: ${response.status}.`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    // The checksum is checked before the file is put anywhere it could be run from.
    if (sha256(bytes) !== asset.sha256) throw new Error('The cloudflared download did not match its published checksum, so it was not used.')
    const download = path.join(folder, `${asset.file}.part`)
    await writeFile(download, bytes)
    try {
      if (asset.kind === 'tgz') {
        const unpacked = path.join(folder, 'unpacked')
        await rm(unpacked, { recursive: true, force: true })
        await mkdir(unpacked, { recursive: true })
        await (this.deps.extract ?? tarExtract)(download, unpacked)
        await rename(path.join(unpacked, 'cloudflared'), binary)
        await rm(unpacked, { recursive: true, force: true })
      } else {
        await rename(download, binary)
      }
    } finally {
      await rm(download, { force: true })
    }
    if ((this.deps.platform ?? process.platform) !== 'win32') await chmod(binary, 0o755)
    await writeFile(marker, asset.sha256)
    return binary
  }
}

interface RunnerDeps {
  /** The verified binary's path (CloudflaredBinary.ensure). */
  binary(progress: () => void): Promise<string>
  spawn?: typeof nodeSpawn
  /** The tunnel's state changed: Settings redraws. */
  onChange?(): void
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  now?: () => number
}

/** Keeps `cloudflared tunnel run` going with a token, and says how it is doing. */
export class TunnelRunner {
  private token: string | null = null
  private child: ChildProcess | null = null
  private timer: unknown = null
  private attempt = 0
  private startedAt = 0
  private running = false
  private generation = 0
  private current: TunnelInfo = { state: 'off' }

  constructor(private deps: RunnerDeps) {}

  info(): TunnelInfo { return { ...this.current } }

  private set(state: TunnelState, error?: string): void {
    if (this.current.state === state && this.current.error === error) return
    this.current = error ? { state, error } : { state }
    this.deps.onChange?.()
  }

  /** Starts it with this token; the same token while it is already going changes nothing. */
  start(token: string): void {
    if (this.token === token && this.current.state !== 'off' && this.current.state !== 'failed') return
    this.stop()
    this.token = token
    this.attempt = 0
    void this.launch(++this.generation)
  }

  stop(): void {
    this.generation++
    this.token = null
    if (this.timer) (this.deps.clearTimer ?? clearTimeout)(this.timer as never)
    this.timer = null
    const child = this.child
    this.child = null
    if (child && child.exitCode === null) child.kill()
    this.set('off')
  }

  private async launch(generation: number): Promise<void> {
    let binary: string
    try {
      this.set('downloading')
      binary = await this.deps.binary(() => this.set('downloading'))
    } catch (err) {
      if (generation === this.generation) this.failed(generation, err instanceof Error ? err.message : String(err))
      return
    }
    if (generation !== this.generation || !this.token) return
    this.set('starting')
    this.running = false
    let tail = ''
    const child = (this.deps.spawn ?? nodeSpawn)(binary, ['tunnel', '--no-autoupdate', 'run'], { env: { ...process.env, TUNNEL_TOKEN: this.token }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    this.child = child
    this.startedAt = (this.deps.now ?? Date.now)()
    child.stderr?.on('data', (chunk: Buffer | string) => {
      const text = String(chunk)
      tail = (tail + text).slice(-600)
      // cloudflared says so on stderr when its first connection to Cloudflare is up.
      if (generation === this.generation && /Registered tunnel connection/i.test(text)) {
        this.running = true
        this.set('running')
      }
    })
    child.once('error', (err) => {
      if (generation === this.generation) this.failed(generation, `Could not start cloudflared: ${err.message}`)
    })
    child.once('exit', (code, signal) => {
      if (generation !== this.generation) return
      this.child = null
      const last = tail.trim().split('\n').at(-1)?.slice(0, 200)
      this.failed(generation, `cloudflared stopped (${signal ?? `code ${code}`})${last ? `: ${last}` : ''}`)
    })
  }

  /** Down for a reason: say so, and try again after a wait that grows, starting over once it has stayed up for a while. */
  private failed(generation: number, reason: string): void {
    if (generation !== this.generation) return
    this.set('failed', reason)
    if ((this.deps.now ?? Date.now)() - this.startedAt > STABLE_MS && this.running) this.attempt = 0
    const wait = BACKOFF_MS[Math.min(this.attempt++, BACKOFF_MS.length - 1)]
    const set = this.deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms).unref())
    this.timer = set(() => {
      this.timer = null
      if (generation === this.generation && this.token) void this.launch(generation)
    }, wait)
  }
}
