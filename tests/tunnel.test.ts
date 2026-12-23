import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { CloudflaredBinary, PINNED, TunnelRunner, type Release } from '../src/main/tunnel/cloudflared'
import { ConnectHub } from '../src/main/connectHub'
import type { SecretStore } from '../src/main/secrets'
import type { Store } from '../src/main/store'

// The tunnel the hub makes for a computer with no public address (docs/connect.md): fetching a pinned
// `cloudflared` and refusing one that doesn't match its checksum, keeping it running, and a computer's side of registering
// for a tunnel, stopping it and letting go of its address.

const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')

describe('the pinned release', () => {
  it('has a build and a full sha256 for each platform it names, and no other version', () => {
    expect(PINNED.version).toMatch(/^\d{4}\.\d+\.\d+$/)
    for (const key of ['win32-x64', 'darwin-x64', 'darwin-arm64', 'linux-x64', 'linux-arm64']) {
      expect(PINNED.assets[key], key).toMatchObject({ sha256: expect.stringMatching(/^[0-9a-f]{64}$/) })
    }
  })
})

describe('fetching cloudflared', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'foreman-cloudflared-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  const bytes = new TextEncoder().encode('pretend this is a program')
  const release = (kind: 'bin' | 'tgz' = 'bin', digest = sha(bytes)): Release => ({ version: '2026.1.0', assets: { 'linux-x64': { file: 'cloudflared-linux-amd64', kind, sha256: digest } } })
  const serving = (body: Uint8Array = bytes, status = 200) => vi.fn(async (_url: string | URL | Request) => new Response(status === 200 ? (body as unknown as BodyInit) : null, { status }))
  const binary = (over: Record<string, unknown> = {}) => new CloudflaredBinary({ dir, release: release(), platform: 'linux', arch: 'x64', ...over })

  it('downloads it once from the release’s address, checks the checksum, and keeps it', async () => {
    const fetcher = serving()
    const first = await binary({ fetch: fetcher }).ensure()
    expect(String(fetcher.mock.calls[0][0])).toBe('https://github.com/cloudflare/cloudflared/releases/download/2026.1.0/cloudflared-linux-amd64')
    expect(await readFile(first)).toEqual(Buffer.from(bytes))
    // A second start uses what is there.
    expect(await binary({ fetch: fetcher }).ensure()).toBe(first)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('refuses a download that is not what the release published, and leaves nothing to run', async () => {
    const fetcher = serving(new TextEncoder().encode('something else'))
    await expect(binary({ fetch: fetcher }).ensure()).rejects.toThrow('did not match its published checksum')
    expect(existsSync(path.join(dir, '2026.1.0', 'cloudflared'))).toBe(false)
    expect(existsSync(path.join(dir, '2026.1.0', 'cloudflared-linux-amd64.part'))).toBe(false)
  })

  it('downloads again when the pin changes, and not when a file is there without its marker', async () => {
    await binary({ fetch: serving() }).ensure()
    const other = new TextEncoder().encode('the next build')
    const fetcher = serving(other)
    const again = await new CloudflaredBinary({ dir, release: release('bin', sha(other)), platform: 'linux', arch: 'x64', fetch: fetcher }).ensure()
    expect(await readFile(again)).toEqual(Buffer.from(other))
    // A file that someone put there is not trusted without the marker of a verified download.
    const planted = path.join(dir, '2026.1.0', 'cloudflared')
    await rm(`${planted}.verified`)
    await writeFile(planted, 'planted')
    const refetch = serving(other)
    await new CloudflaredBinary({ dir, release: release('bin', sha(other)), platform: 'linux', arch: 'x64', fetch: refetch }).ensure()
    expect(refetch).toHaveBeenCalledTimes(1)
    expect(await readFile(planted)).toEqual(Buffer.from(other))
  })

  it('says so for a computer with no build, a server error and a dropped connection', async () => {
    expect(binary({ arch: 'ia32' }).supported).toBe(false)
    await expect(binary({ arch: 'ia32' }).ensure()).rejects.toThrow('no cloudflared build for this computer (linux-ia32)')
    await expect(binary({ fetch: serving(bytes, 503) }).ensure()).rejects.toThrow('Could not download cloudflared: 503')
    await expect(binary({ fetch: vi.fn(async () => { throw new Error('offline') }) }).ensure()).rejects.toThrow('Could not download cloudflared: offline')
  })

  it('unpacks an archive after the checksum has passed, and names the program on Windows with .exe', async () => {
    const extract = vi.fn(async (_archive: string, into: string) => { await writeFile(path.join(into, 'cloudflared'), 'unpacked program') })
    const file = await new CloudflaredBinary({ dir, release: release('tgz'), platform: 'linux', arch: 'x64', fetch: serving(), extract }).ensure()
    expect(extract).toHaveBeenCalledTimes(1)
    expect(await readFile(file, 'utf8')).toBe('unpacked program')
    const windows: Release = { version: '2026.1.0', assets: { 'win32-x64': { file: 'cloudflared-windows-amd64.exe', kind: 'bin', sha256: sha(bytes) } } }
    const exe = await new CloudflaredBinary({ dir, release: windows, platform: 'win32', arch: 'x64', fetch: serving() }).ensure()
    expect(path.basename(exe)).toBe('cloudflared.exe')
    // A bad checksum never reaches the unpacker.
    const never = vi.fn()
    await expect(new CloudflaredBinary({ dir: path.join(dir, 'other'), release: release('tgz', 'f'.repeat(64)), platform: 'linux', arch: 'x64', fetch: serving(), extract: never }).ensure()).rejects.toThrow('checksum')
    expect(never).not.toHaveBeenCalled()
  })
})

describe('keeping the tunnel running', () => {
  class FakeChild extends EventEmitter {
    stderr = new EventEmitter()
    exitCode: number | null = null
    kill = vi.fn(() => { this.exitCode = 0; return true })
    die(code: number) { this.exitCode = code; this.emit('exit', code, null) }
  }
  const setup = (binary: () => Promise<string> = async () => '/x/cloudflared') => {
    const children: FakeChild[] = []
    const spawn = vi.fn((..._args: unknown[]) => { const c = new FakeChild(); children.push(c); return c })
    const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = []
    const changes = vi.fn()
    const runner = new TunnelRunner({
      binary, spawn: spawn as never, onChange: changes,
      setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t },
      clearTimer: (t) => { (t as { cleared: boolean }).cleared = true }
    })
    return { runner, children, spawn, timers, changes }
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve))

  it('runs cloudflared with the token in the environment and not on the command line, and says when it is connected', async () => {
    const { runner, spawn, children } = setup()
    runner.start('the-token')
    expect(runner.info().state).toBe('downloading')
    await settle()
    expect(runner.info().state).toBe('starting')
    const [file, args, options] = spawn.mock.calls[0] as [string, string[], { env: Record<string, string> }]
    expect(file).toBe('/x/cloudflared')
    expect(args).toEqual(['tunnel', '--no-autoupdate', 'run'])
    expect(args.join(' ')).not.toContain('the-token')
    expect(options.env.TUNNEL_TOKEN).toBe('the-token')
    children[0].stderr.emit('data', Buffer.from('INF Registered tunnel connection connIndex=0'))
    expect(runner.info()).toEqual({ state: 'running' })
  })

  it('starts the same token only once, and a new token replaces the old run', async () => {
    const { runner, spawn, children } = setup()
    runner.start('a')
    runner.start('a')
    await settle()
    expect(spawn).toHaveBeenCalledTimes(1)
    runner.start('b')
    await settle()
    expect(children[0].kill).toHaveBeenCalled()
    expect(spawn).toHaveBeenCalledTimes(2)
    expect((spawn.mock.calls[1][2] as { env: Record<string, string> }).env.TUNNEL_TOKEN).toBe('b')
  })

  it('says why it stopped, and tries again after a wait that grows', async () => {
    const { runner, children, timers, spawn } = setup()
    runner.start('t')
    await settle()
    children[0].stderr.emit('data', Buffer.from('ERR could not reach the edge\n'))
    children[0].die(1)
    expect(runner.info()).toEqual({ state: 'failed', error: 'cloudflared stopped (code 1): ERR could not reach the edge' })
    expect(timers.map((t) => t.ms)).toEqual([2_000])
    timers[0].fn()
    await settle()
    expect(spawn).toHaveBeenCalledTimes(2)
    children[1].die(1)
    timers[1].fn()
    await settle()
    children[2].die(1)
    expect(timers.map((t) => t.ms)).toEqual([2_000, 5_000, 10_000])
    for (let i = 0; i < 6; i++) {
      timers.at(-1)!.fn()
      await settle()
      children.at(-1)!.die(1)
    }
    expect(timers.at(-1)!.ms).toBe(60_000)
  })

  it('stops for good: kills it, and a retry that was waiting does nothing', async () => {
    const { runner, children, timers, spawn } = setup()
    runner.start('t')
    await settle()
    children[0].die(1)
    runner.stop()
    expect(timers[0].cleared).toBe(true)
    timers[0].fn()
    await settle()
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(runner.info()).toEqual({ state: 'off' })
    const running = setup()
    running.runner.start('t')
    await settle()
    running.runner.stop()
    expect(running.children[0].kill).toHaveBeenCalled()
    // It dying afterwards, because it was killed, does not start it again.
    running.children[0].die(0)
    expect(running.timers).toHaveLength(0)
  })

  it('reports a download that failed, and goes on trying', async () => {
    let n = 0
    const { runner, timers, spawn } = setup(async () => { if (++n === 1) throw new Error('The cloudflared download did not match its published checksum, so it was not used.'); return '/x/cloudflared' })
    runner.start('t')
    await settle()
    expect(runner.info()).toMatchObject({ state: 'failed', error: expect.stringContaining('checksum') })
    expect(spawn).not.toHaveBeenCalled()
    timers[0].fn()
    await settle()
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('tells Settings when anything changes, and only then', async () => {
    const { runner, children, changes } = setup()
    runner.start('t')
    await settle()
    const before = changes.mock.calls.length
    children[0].stderr.emit('data', Buffer.from('Registered tunnel connection'))
    children[0].stderr.emit('data', Buffer.from('Registered tunnel connection'))
    expect(changes.mock.calls.length).toBe(before + 1)
  })
})

describe('a computer with no address asks the hub for a tunnel', () => {
  const HUB = 'https://hub.test'
  const HOST = 'abcdef012345.t.example.com'
  const KEY = 'k'.repeat(43)
  interface World { requests: Array<{ url: string; body: Record<string, unknown> }>; tunnels: boolean; tunnel: unknown }

  function setup(over: { address?: string; enabled?: boolean; tunnels?: boolean; tunnel?: unknown; adopt?: (url: string) => Promise<void> } = {}) {
    const world: World = { requests: [], tunnels: over.tunnels ?? true, tunnel: 'tunnel' in over ? over.tunnel : { hostname: HOST, token: 'cf-tunnel-token' } }
    const st = { settings: { mobileUrl: over.address ?? '', mobileEnabled: over.enabled ?? false, connectHubKey: '' }, connectHub: undefined as undefined | { url: string; machineId: string; name: string; userId?: string; tunnel?: { hostname: string } } }
    const map = new Map<string, string>()
    const secrets = { appSecret: (k: string) => map.get(k), setAppSecret: (k: string, v: string | null) => (v === null ? map.delete(k) : map.set(k, v)) } as unknown as SecretStore
    const tunnel = { start: vi.fn(), stop: vi.fn(), info: vi.fn(() => ({ state: 'running' as const })) }
    const adoptAddress = vi.fn(over.adopt ?? (async (url: string) => { st.settings.mobileUrl = url; st.settings.mobileEnabled = true }))
    const releaseAddress = vi.fn(async () => { st.settings.mobileUrl = ''; st.settings.mobileEnabled = false })
    const fetcher = (async (url: string, init?: RequestInit) => {
      const body = init?.body && typeof init.body === 'string' && init.body.startsWith('{') ? (JSON.parse(init.body) as Record<string, unknown>) : {}
      world.requests.push({ url: String(url), body })
      if (url.endsWith('/api/config')) return new Response(JSON.stringify({ githubClientId: 'cid', tunnels: world.tunnels }))
      if (url.includes('/api/machines/register')) {
        const reply: Record<string, unknown> = { id: 'machine-1', secret: 'check-in-secret', key: KEY, uid: '1', login: 'alice' }
        if (body.managedTunnel === true && world.tunnel !== undefined) reply.tunnel = world.tunnel
        return new Response(JSON.stringify(reply))
      }
      if (url.endsWith('/api/machines/leave')) return new Response('{"ok":true}')
      return new Response('{}', { status: 404 })
    }) as unknown as typeof fetch
    const hub = new ConnectHub({
      store: { state: st, save: () => undefined } as unknown as Store, secrets, platform: 'win32',
      address: () => st.settings.mobileUrl, enabled: () => st.settings.mobileEnabled, name: () => 'Desktop', hubUrl: () => HUB,
      fetch: fetcher, tunnel, adoptAddress, releaseAddress
    })
    return { hub, st, map, world, tunnel, adoptAddress, releaseAddress }
  }
  const CODE = 'FM-ABCDE-FGHJK'
  afterEach(() => vi.restoreAllMocks())

  it('asks for a tunnel when there is no address, takes the hub’s address as its own, and runs the tunnel with its token', async () => {
    const { hub, st, map, world, tunnel, adoptAddress } = setup()
    const info = await hub.register(HUB, CODE)
    const register = world.requests.find((r) => r.url.endsWith('/api/machines/register'))!
    expect(register.body).toMatchObject({ code: CODE, managedTunnel: true })
    expect(register.body).not.toHaveProperty('origin')
    expect(adoptAddress).toHaveBeenCalledWith(`https://${HOST}`)
    expect(st.connectHub).toMatchObject({ machineId: 'machine-1', userId: '1', tunnel: { hostname: HOST } })
    // The token is in the vault, never in state.
    expect(map.get('connect:tunnel-token')).toBe('cf-tunnel-token')
    expect(JSON.stringify(st)).not.toContain('cf-tunnel-token')
    expect(info).toMatchObject({ registered: true, address: `https://${HOST}`, tunnel: { hostname: HOST, state: 'running' } })
    expect(tunnel.start).toHaveBeenCalledWith('cf-tunnel-token')
    hub.close()
  })

  it('leaves an address of its own alone and asks for no tunnel', async () => {
    const { hub, world, tunnel, adoptAddress, st } = setup({ address: 'https://mine.example.com', enabled: true, tunnel: undefined })
    await hub.register(HUB, CODE)
    const register = world.requests.find((r) => r.url.endsWith('/api/machines/register'))!
    expect(register.body).toMatchObject({ origin: 'https://mine.example.com' })
    expect(register.body).not.toHaveProperty('managedTunnel')
    expect(adoptAddress).not.toHaveBeenCalled()
    expect(tunnel.start).not.toHaveBeenCalled()
    expect(st.connectHub?.tunnel).toBeUndefined()
    expect(hub.info().tunnel).toBeUndefined()
    hub.close()
  })

  it('does not replace an address that is set but not turned on', async () => {
    const { hub, world } = setup({ address: 'https://mine.example.com', enabled: false })
    await expect(hub.register(HUB, CODE)).rejects.toThrow('Turn on private access first')
    expect(world.requests).toEqual([])
  })

  it('refuses a tunnel that is not shaped like the hub makes them, and registers nothing', async () => {
    for (const bad of [{ hostname: 'evil.example.com', token: 't' }, { hostname: HOST, token: '' }, { hostname: `${HOST}/path`, token: 't' }, 'nope', null]) {
      const { hub, st, adoptAddress, tunnel } = setup({ tunnel: bad })
      await expect(hub.register(HUB, CODE)).rejects.toThrow('tunnel did not come in a form')
      expect(adoptAddress).not.toHaveBeenCalled()
      expect(tunnel.start).not.toHaveBeenCalled()
      expect(st.connectHub).toBeUndefined()
    }
  })

  it('tells the hub to forget the computer when private access cannot go on at the tunnel’s address, and keeps nothing', async () => {
    const { hub, st, map, world, tunnel } = setup({ adopt: async () => { throw new Error('Port 47632 is in use.') } })
    await expect(hub.register(HUB, CODE)).rejects.toThrow('Port 47632 is in use.')
    expect(world.requests.some((r) => r.url.endsWith('/api/machines/leave'))).toBe(true)
    expect(st.connectHub).toBeUndefined()
    expect([...map.keys()]).toEqual([])
    expect(tunnel.start).not.toHaveBeenCalled()
  })

  it('says a hub that does not make tunnels cannot help a computer with no address, before asking GitHub for anything', async () => {
    const github = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', github)
    const { hub, world } = setup({ tunnels: false })
    await expect(hub.signIn()).rejects.toThrow('does not make tunnels')
    expect(world.requests.map((r) => r.url)).toEqual([`${HUB}/api/config`])
    expect(github).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('asks the hub whether it makes tunnels when Settings asks, keeps the answer a while, and says nothing once linked', async () => {
    const { hub, world } = setup()
    expect(hub.info().hubMakesTunnels).toBeUndefined()
    expect((await hub.describe()).hubMakesTunnels).toBe(true)
    await hub.describe()
    expect(world.requests.filter((r) => r.url.endsWith('/api/config'))).toHaveLength(1)
    const shut = setup({ tunnels: false })
    expect((await shut.hub.describe()).hubMakesTunnels).toBe(false)
    // An address of its own: the question doesn't matter, and isn't asked.
    const own = setup({ address: 'https://mine.example.com', enabled: true })
    expect((await own.hub.describe()).hubMakesTunnels).toBeUndefined()
    expect(own.world.requests).toEqual([])
    await hub.register(HUB, CODE)
    expect((await hub.describe()).hubMakesTunnels).toBeUndefined()
    hub.close()
  })

  it('signs in with GitHub and asks for a tunnel in the same registration', async () => {
    const { hub, world, st } = setup()
    const base = (hub as unknown as { deps: { fetch: typeof fetch } }).deps.fetch
    ;(hub as unknown as { deps: { fetch: typeof fetch; sleep: () => Promise<void> } }).deps.sleep = async () => undefined
    ;(hub as unknown as { deps: { fetch: typeof fetch } }).deps.fetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/login/device/code')) return new Response(JSON.stringify({ device_code: 'dc', user_code: 'ABCD-EFGH', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 }))
      if (url.endsWith('/login/oauth/access_token')) return new Response(JSON.stringify({ access_token: 'gho_x' }))
      return base(url, init)
    }) as typeof fetch
    await hub.signIn()
    await vi.waitFor(() => expect(hub.info().phase).toBe('registered'))
    const register = world.requests.find((r) => r.url.endsWith('/api/machines/register-github'))!
    expect(register.body).toMatchObject({ githubToken: 'gho_x', managedTunnel: true })
    expect(register.body).not.toHaveProperty('origin')
    expect(st.connectHub?.tunnel?.hostname).toBe(HOST)
    hub.close()
  })

  it('runs the tunnel only while private access is on, and stops it when it goes off', async () => {
    const { hub, st, tunnel } = setup()
    await hub.register(HUB, CODE)
    expect(tunnel.start).toHaveBeenCalledTimes(1)
    // Its port was taken and private access went off: the tunnel would hand the internet to whatever holds the port.
    st.settings.mobileEnabled = false
    tunnel.stop.mockClear()
    await hub.beat()
    expect(tunnel.stop).toHaveBeenCalled()
    tunnel.start.mockClear()
    st.settings.mobileEnabled = true
    await hub.beat()
    expect(tunnel.start).toHaveBeenCalledWith('cf-tunnel-token')
    hub.close()
  })

  it('refuses to join a second hub while linked to one, so nothing is orphaned', async () => {
    const { hub, world } = setup()
    await hub.register(HUB, CODE)
    const before = world.requests.length
    await expect(hub.register('https://other.test', CODE)).rejects.toThrow('already linked to https://hub.test')
    expect(world.requests.length).toBe(before)
    hub.close()
  })

  it('stops the tunnel and lets go of its address when the computer leaves, and keeps the address when it is not the tunnel’s', async () => {
    const { hub, st, map, tunnel, releaseAddress } = setup()
    await hub.register(HUB, CODE)
    tunnel.stop.mockClear()
    await hub.leave()
    expect(tunnel.stop).toHaveBeenCalled()
    expect(releaseAddress).toHaveBeenCalledTimes(1)
    expect(map.has('connect:tunnel-token')).toBe(false)
    expect(st.connectHub).toBeUndefined()
    // The person pointed private access somewhere else after joining: that one is theirs.
    const other = setup()
    await other.hub.register(HUB, CODE)
    other.st.settings.mobileUrl = 'https://mine.example.com'
    await other.hub.leave()
    expect(other.tunnel.stop).toHaveBeenCalled()
    expect(other.releaseAddress).not.toHaveBeenCalled()
    expect(other.st.settings.mobileUrl).toBe('https://mine.example.com')
  })

  it('starts the tunnel again when Foreman starts, and stops it when Foreman closes', async () => {
    const { hub, tunnel } = setup()
    await hub.register(HUB, CODE)
    hub.close()
    expect(tunnel.stop).toHaveBeenCalledTimes(1)
    tunnel.start.mockClear()
    hub.start(false)
    expect(tunnel.start).toHaveBeenCalledWith('cf-tunnel-token')
    hub.close()
  })
})
