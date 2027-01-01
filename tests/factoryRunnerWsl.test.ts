// The WSL runner (decision 2026-12-24): the argument builders (the mount, the wsl.exe call, no path in a shell string), the
// unmount when a run fails, the credential in WSLENV and never on a command line, the doctor, and the refusal off Windows.
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { RunnerExec } from '../src/main/factoryHostChecks'
import { judgePins } from '../src/main/factoryHostChecks'
import {
  KILL_RUN_SCRIPT,
  KILL_USERS_SCRIPT,
  NO_INTERNET,
  REACH_SCRIPT,
  WSL_CONF,
  WSL_DISTRO,
  WSL_FACTORY_UID,
  WSL_JUDGE_UID,
  mountArgs,
  mountDir,
  mountablePath,
  parseWslConf,
  setupScripts,
  setupWsl,
  unmountArgs,
  wslChecks,
  wslConfProblems,
  wslEnv,
  wslRunArgs,
  type WslDeps
} from '../src/main/factoryWsl'
import type { HostChild, HostIo } from '../src/main/factoryStations/hostRunner'
import type { BoxRun, StationDeps } from '../src/main/factoryStations/kit'
import { createWslRunner } from '../src/main/factoryStations/wslRunner'
import { createBox } from '../src/main/factoryStations/box'
import { dockerfileArgs } from '../src/main/factoryImage'
import type { FactoryApp } from '../src/shared/factory'
import { tempDir } from './helpers'

const WIN = 'C:\\Users\\Some One\\foreman\\workspaces\\a b\\$(calc) & "x"'
const SAFE = 'C:\\Users\\Some One\\app folder'

describe('the argument builders', () => {
  it('runs wsl.exe with --exec so no shell sees the arguments, as the factory user, in the run’s folder', () => {
    expect(wslRunArgs('factory', '/work/abc123def456', ['claude', '-p', '--append-system-prompt', 'a b; rm -rf /'])).toEqual([
      '-d', WSL_DISTRO, '-u', 'factory', '--cd', '/work/abc123def456', '--exec', 'claude', '-p', '--append-system-prompt', 'a b; rm -rf /'
    ])
    expect(WSL_DISTRO).toBe('foreman-factory')
  })

  it('mounts exactly one Windows folder with drvfs, owned by the factory user, with the path as one argument and never in a shell string', () => {
    const m = mountArgs(SAFE, 'abc123def456', { uid: WSL_FACTORY_UID })
    expect(m.dir).toBe('/work/abc123def456')
    expect(m.mkdir).toEqual(['-d', WSL_DISTRO, '-u', 'root', '--exec', 'mkdir', '-p', '/work/abc123def456'])
    expect(m.mount).toEqual(['-d', WSL_DISTRO, '-u', 'root', '--exec', 'mount', '-t', 'drvfs', SAFE, '/work/abc123def456', '-o', `metadata,uid=${WSL_FACTORY_UID},gid=${WSL_FACTORY_UID},umask=077`])
    // the path is its own element, and no element is a shell line that holds it
    expect(m.mount.filter((a) => a.includes(SAFE))).toEqual([SAFE])
    expect(m.mount).not.toContain('sh')
    expect(m.mount).not.toContain('-c')
  })

  it('mounts the judge’s folder read-only, for the judge’s uid, apart from the app’s', () => {
    const m = mountArgs(SAFE, 'abc123def456', { uid: WSL_JUDGE_UID, readOnly: true, suffix: '-judge' })
    expect(m.dir).toBe('/work/abc123def456-judge')
    expect(m.mount.at(-1)).toBe(`metadata,uid=${WSL_JUDGE_UID},gid=${WSL_JUDGE_UID},umask=077,ro`)
  })

  it('refuses a path that is not a drive-letter folder or holds a control character, and a run id that is not hex', () => {
    for (const bad of ['\\\\server\\share\\x', '/mnt/c/x', 'relative\\path', 'C:\\a\nb', 'C:\\a\u0000b']) expect(() => mountablePath(bad), bad).toThrow(/cannot mount|can’t mount|not a folder/)
    expect(() => mountDir('../etc')).toThrow(/hex/)
    expect(() => mountArgs('C:\\ok', 'zz', { uid: 1 })).toThrow(/hex/)
    // a path with spaces, quotes in the folder name and shell characters is one argument, quoted by whoever starts wsl.exe, never joined
    expect(mountablePath(SAFE)).toBe(SAFE)
  })

  it('unmounts, lazily when asked', () => {
    expect(unmountArgs('/work/x1')).toEqual(['-d', WSL_DISTRO, '-u', 'root', '--exec', 'umount', '/work/x1'])
    expect(unmountArgs('/work/x1', true)).toEqual(['-d', WSL_DISTRO, '-u', 'root', '--exec', 'umount', '-l', '/work/x1'])
  })

  it('passes variables to Linux through WSLENV only, names only on it, and drops Foreman’s own and the git tokens', () => {
    const env = wslEnv({ SystemRoot: 'C:\\Windows', FOREMAN_CLI_TOKEN: 't', GH_TOKEN: 'g', WSLENV: 'PATH/l', Path: 'C:\\x' }, { CLAUDE_CODE_OAUTH_TOKEN: 'secret-token', PATH: 'ignored', 'bad name': 'x' })
    expect(env.WSLENV).toBe('CLAUDE_CODE_OAUTH_TOKEN/u')
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('secret-token')
    expect(env.SystemRoot).toBe('C:\\Windows')
    expect(env.FOREMAN_CLI_TOKEN).toBeUndefined()
    expect(env.GH_TOKEN).toBeUndefined()
    expect(env.WSL_UTF8).toBe('1')
  })

  it('kills a run by the id its processes carry in their environment, taking the id as an argument', () => {
    expect(KILL_RUN_SCRIPT).toContain('FACTORY_RUN=$1')
  })
})

describe('/etc/wsl.conf', () => {
  it('is written with automount, interop and appendWindowsPath off, and factory the default user', () => {
    expect(parseWslConf(WSL_CONF)).toEqual({ automount: { enabled: 'false', mountfstab: 'false' }, interop: { enabled: 'false', appendwindowspath: 'false' }, user: { default: 'factory' } })
    expect(wslConfProblems(parseWslConf(WSL_CONF))).toEqual([])
  })
  it('is checked key by key', () => {
    expect(wslConfProblems(parseWslConf('[automount]\nenabled=true\n[interop]\nenabled = false # no\n'))).toEqual([
      '[automount] enabled must be false',
      '[interop] appendwindowspath must be false',
      '[user] default must be factory'
    ])
  })
})

interface Call {
  file: string
  args: string[]
  env: Record<string, string>
  stdin?: string
}

function rig(over: { mountFails?: boolean; unmountFails?: boolean; lazyFails?: boolean; platform?: string; key?: 'subscription' | 'api' | null } = {}) {
  const calls: Call[] = []
  const spawned: { args: string[]; env: Record<string, string>; finish(code: number, out?: string, err?: string): void; child: HostChild }[] = []
  const exec: RunnerExec = async (file, args, o) => {
    calls.push({ file, args, env: o?.env ?? {}, ...(o?.stdin !== undefined ? { stdin: o.stdin } : {}) })
    const verb = args[args.indexOf('--exec') + 1]
    if (verb === 'mount' && over.mountFails) return { code: 32, stdout: '', stderr: 'mount: wrong fs type\n' }
    if (verb === 'umount') return args.includes('-l') ? { code: over.lazyFails ? 1 : 0, stdout: '', stderr: '' } : { code: over.unmountFails ? 32 : 0, stdout: '', stderr: 'busy' }
    if (verb === 'node') return { code: 0, stdout: '45678\n', stderr: '' }
    return { code: 0, stdout: '', stderr: '' }
  }
  const host: HostIo = {
    platform: over.platform ?? 'win32',
    spawn(file, args, o) {
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      let exit: (n: number) => void = () => undefined
      const exited = new Promise<number>((r) => (exit = r))
      const child: HostChild = { pid: 500 + spawned.length, stdin: new Writable({ write: (_c, _e, cb) => cb() }), stdout, stderr, exited, kill: () => (stdout.end(), stderr.end(), exit(1)) }
      spawned.push({ args, env: o.env, child, finish: (code, out = '', err = '') => (out && stdout.write(out), err && stderr.write(err), stdout.end(), stderr.end(), exit(code)) })
      return child
    },
    killTree: async () => undefined,
    baseEnv: () => ({ SystemRoot: 'C:\\Windows', FOREMAN_TURN_TOKEN: 'x' }),
    gitSh: () => null,
    claude: () => null,
    program: () => null,
    freePort: async () => 1,
    judgeDir: () => '',
    linkModules: async () => async () => undefined
  }
  return { calls, spawned, exec, host }
}

async function boxRun(over: Partial<BoxRun> = {}) {
  const folder = await tempDir('wsl-app-')
  const app = { id: 'a1b2c3d4-0000-0000-0000-000000000000', name: 'acme', folder, target: 'web', profile: null } as unknown as FactoryApp
  const run: BoxRun = { app, station: 'build', command: ['claude', '-p'], stdin: 'the prompt', proxy: 'model', timeoutMs: 60_000, signal: new AbortController().signal, ...over }
  return run
}
const depsOf = async (key: 'subscription' | 'api' | null = 'subscription'): Promise<StationDeps> =>
  ({ dataDir: await tempDir('wsl-data-'), secrets: { appSecret: () => (key ? JSON.stringify({ key: 'sk-the-token', monthlyCapCents: 0, setAt: '2026-01-01T00:00:00.000Z', mode: key }) : undefined) } }) as unknown as StationDeps

const verbOf = (c: Call): string => c.args[c.args.indexOf('--exec') + 1]

describe('the WSL runner', () => {
  it('mounts the run’s folder, runs as the factory user in it with the token in WSLENV only, and unmounts', async () => {
    const r = rig()
    const run = await boxRun()
    const runner = createWslRunner(await depsOf(), { host: r.host, exec: r.exec, wslExe: 'wsl.exe' })
    const p = runner.run(run)
    await vi.waitFor(() => expect(r.spawned).toHaveLength(1))
    const s = r.spawned[0]
    expect(s.args.slice(0, 7)).toEqual(['-d', WSL_DISTRO, '-u', 'factory', '--cd', expect.stringMatching(/^\/work\/[0-9a-f]{12}$/), '--exec'])
    expect(s.args.slice(7)).toEqual(['env', expect.stringMatching(/^HOME=\/work\/[0-9a-f]{12}-home$/), 'claude', '-p'])
    // the credential: in the environment of wsl.exe, named in WSLENV, in no argument of any call
    expect(s.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-the-token')
    expect(s.env.WSLENV.split(':')).toContain('CLAUDE_CODE_OAUTH_TOKEN/u')
    expect(s.env.FOREMAN_TURN_TOKEN).toBeUndefined()
    s.finish(0, 'done')
    expect(await p).toMatchObject({ code: 0, stdout: 'done', timedOut: false, aborted: false })
    expect(JSON.stringify([r.calls.map((c) => c.args), s.args])).not.toContain('sk-the-token')
    // the run's own home, mkdir, mount (the Windows folder, as an argument), then kill, unmount, rmdir
    const verbs = r.calls.map(verbOf)
    expect(r.calls[0].args.slice(-3)).toEqual(['sh', expect.stringMatching(/^\/work\/[0-9a-f]{12}-home$/), 'factory'])
    expect(verbs.slice(1, 3)).toEqual(['mkdir', 'mount'])
    expect(verbs).toContain('umount')
    expect(verbs.indexOf('umount')).toBeGreaterThan(verbs.indexOf('mount'))
    const mount = r.calls.find((c) => verbOf(c) === 'mount') as Call
    expect(mount.args).toContain(await (await import('node:fs/promises')).realpath(run.app.folder))
    expect(mount.args).toContain('drvfs')
    expect(verbs.at(-1)).toBe('rmdir')
  })

  it('uses an API key as ANTHROPIC_API_KEY when that is the credential, and none for a packages run', async () => {
    const r = rig()
    const runner = createWslRunner(await depsOf('api'), { host: r.host, exec: r.exec, wslExe: 'wsl.exe' })
    const p = runner.run(await boxRun())
    await vi.waitFor(() => expect(r.spawned).toHaveLength(1))
    expect(r.spawned[0].env.ANTHROPIC_API_KEY).toBe('sk-the-token')
    expect(r.spawned[0].env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    r.spawned[0].finish(0)
    await p
    const r2 = rig()
    const p2 = createWslRunner(await depsOf(), { host: r2.host, exec: r2.exec, wslExe: 'wsl.exe' }).run(await boxRun({ command: ['sh', '-c', 'npm ci'], proxy: 'packages' }))
    await vi.waitFor(() => expect(r2.spawned).toHaveLength(1))
    expect(Object.keys(r2.spawned[0].env).some((k) => /TOKEN|API_KEY/.test(k))).toBe(false)
    r2.spawned[0].finish(0)
    await p2
  })

  it('says so when the factory has no model credential, before mounting anything', async () => {
    const r = rig()
    const runner = createWslRunner(await depsOf(null), { host: r.host, exec: r.exec, wslExe: 'wsl.exe' })
    await expect(runner.run(await boxRun())).rejects.toThrow(/foreman factory key set/)
    expect(r.calls).toEqual([])
  })

  it('unmounts and removes the mount point when the run fails to start, and when it times out', async () => {
    const r = rig()
    const runner = createWslRunner(await depsOf(), { host: r.host, exec: r.exec, wslExe: 'wsl.exe' })
    const res = await runner.run(await boxRun({ timeoutMs: 20 }))
    expect(res).toMatchObject({ code: null, timedOut: true })
    expect(r.calls.map(verbOf).filter((v) => v === 'umount' || v === 'rmdir')).toEqual(['umount', 'rmdir'])
    // the run's processes are killed inside the distro by their id
    expect(r.calls.some((c) => verbOf(c) === 'sh' && c.args.includes(KILL_RUN_SCRIPT))).toBe(true)
  })

  it('unmounts after a failed mount only what was mounted, and says what failed', async () => {
    const r = rig({ mountFails: true })
    const runner = createWslRunner(await depsOf(), { host: r.host, exec: r.exec, wslExe: 'wsl.exe' })
    await expect(runner.run(await boxRun())).rejects.toThrow(/could not be mounted.*wrong fs type/)
    expect(r.calls.map(verbOf)).not.toContain('umount')
    expect(r.spawned).toEqual([])
  })

  it('falls back to a lazy unmount, and stops the factory if the folder will not let go', async () => {
    const lazy = rig({ unmountFails: true })
    const p = createWslRunner(await depsOf(), { host: lazy.host, exec: lazy.exec, wslExe: 'wsl.exe' }).run(await boxRun())
    await vi.waitFor(() => expect(lazy.spawned).toHaveLength(1))
    lazy.spawned[0].finish(0)
    await p
    expect(lazy.calls.filter((c) => verbOf(c) === 'umount').map((c) => c.args.includes('-l'))).toEqual([false, true])
    const stuck = rig({ unmountFails: true, lazyFails: true })
    const q = createWslRunner(await depsOf(), { host: stuck.host, exec: stuck.exec, wslExe: 'wsl.exe' }).run(await boxRun())
    await vi.waitFor(() => expect(stuck.spawned).toHaveLength(1))
    stuck.spawned[0].finish(0)
    await expect(q).rejects.toThrow(/could not let go.*may still be written/)
  })

  it('is refused off Windows, and is what createBox takes for an app set to wsl', async () => {
    const r = rig({ platform: 'darwin' })
    await expect(createWslRunner(await depsOf(), { host: r.host, exec: r.exec, wslExe: 'wsl.exe' }).run(await boxRun())).rejects.toThrow(/needs Windows/)
    const deps = { ...(await depsOf()), runners: { stationRunner: () => 'wsl' as const } } as StationDeps
    // on this machine's real platform: Windows reaches the real wsl.exe path only after checkTree, so refuse before with a .git
    const run = await boxRun()
    await mkdir(path.join(run.app.folder, '.git'))
    if (process.platform === 'win32') await expect(createBox(deps).run(run)).rejects.toThrow(/holds a \.git/)
    else await expect(createBox(deps).run(run)).rejects.toThrow(/needs Windows/)
  })

  it('gives each run an empty home and /tmp of its own, and removes it after', async () => {
    const r = rig()
    const p = createWslRunner(await depsOf(), { host: r.host, exec: r.exec, wslExe: 'wsl.exe' }).run(await boxRun())
    await vi.waitFor(() => expect(r.spawned).toHaveLength(1))
    const { env, args } = r.spawned[0]
    // wsl.exe would put the passwd home over a HOME from WSLENV, so `env` sets it, as an argument with no shell
    const home = args[args.indexOf('env') + 1].replace(/^HOME=/, '')
    expect(home).toMatch(/^\/work\/[0-9a-f]{12}-home$/)
    expect(env.TMPDIR).toBe(`${home}/tmp`)
    expect(env.WSLENV.split(':')).toContain('TMPDIR/u')
    r.spawned[0].finish(0)
    await p
    expect(r.calls.some((c) => c.args.slice(-4).join(' ') === `rm -rf --one-file-system ${home}`)).toBe(true)
  })

  it('kills every process of the factory’s users when a run ends, so one that dropped its run id goes too', async () => {
    const r = rig()
    const p = createWslRunner(await depsOf(), { host: r.host, exec: r.exec, wslExe: 'wsl.exe' }).run(await boxRun())
    await vi.waitFor(() => expect(r.spawned).toHaveLength(1))
    r.spawned[0].finish(0)
    await p
    const verbs = r.calls.map((c) => c.args.at(-1))
    expect(verbs).toContain(KILL_USERS_SCRIPT)
    // as root, before the folder is let go
    const at = r.calls.findIndex((c) => c.args.at(-1) === KILL_USERS_SCRIPT)
    expect(r.calls[at].args.slice(0, 4)).toEqual(['-d', WSL_DISTRO, '-u', 'root'])
    expect(at).toBeLessThan(r.calls.findIndex((c) => verbOf(c) === 'umount'))
    expect(KILL_USERS_SCRIPT).toContain(`"${WSL_FACTORY_UID}"`)
    expect(KILL_USERS_SCRIPT).toContain(`"${WSL_JUDGE_UID}"`)
  })

  it('runs one at a time, whichever app: a second app’s run waits for the first to be let go, and an abort while waiting runs nothing', async () => {
    const r = rig()
    const runner = createWslRunner(await depsOf(), { host: r.host, exec: r.exec, wslExe: 'wsl.exe' })
    const other = createWslRunner(await depsOf(), { host: r.host, exec: r.exec, wslExe: 'wsl.exe' })
    const first = runner.run(await boxRun())
    await vi.waitFor(() => expect(r.spawned).toHaveLength(1))
    const second = other.run(await boxRun({ command: ['sh', '-c', 'echo b'] }))
    const stop = new AbortController()
    const third = other.run(await boxRun({ signal: stop.signal }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(r.spawned).toHaveLength(1)
    stop.abort()
    expect(await third).toMatchObject({ aborted: true, code: null })
    const before = r.calls.length
    r.spawned[0].finish(0)
    await first
    // the first run's folder was let go before the second mounted anything
    await vi.waitFor(() => expect(r.spawned).toHaveLength(2))
    const firstUmount = r.calls.findIndex((c) => verbOf(c) === 'umount')
    const secondMount = r.calls.findIndex((c, i) => i >= before && verbOf(c) === 'mount')
    expect(firstUmount).toBeGreaterThan(-1)
    expect(secondMount).toBeGreaterThan(firstUmount)
    r.spawned[1].finish(0, 'b')
    expect(await second).toMatchObject({ code: 0, stdout: 'b' })
    expect(r.spawned).toHaveLength(2)
  })

  describe('a judged run', () => {
    const judge = (folder: string) => ({
      folder,
      app: { command: 'x', local: { command: 'exec npm run start -- --port {port}' }, port: 3100, display: false, env: { FACTORY_FORWARD: 'x' } },
      env: { BASE_URL: 'http://{host}:3100' }
    })
    it('runs the app as factory on a port from the distro and the judge as factory-judge on the judge folder, mounted read-only, reaching 127.0.0.1', async () => {
      const r = rig()
      const jf = await tempDir('wsl-judge-')
      const p = createWslRunner(await depsOf(), { host: r.host, exec: r.exec, wslExe: 'wsl.exe' }).run(await boxRun({ command: ['sh', '-c', '/opt/factory-judge/node_modules/.bin/vitest run'], proxy: 'none', judge: judge(jf) }))
      await vi.waitFor(() => expect(r.spawned).toHaveLength(2))
      const [app, jd] = r.spawned
      expect(app.args.slice(2, 4)).toEqual(['-u', 'factory'])
      expect(app.args.slice(-3)).toEqual(['sh', '-c', 'exec npm run start -- --port 45678'])
      expect(jd.args.slice(2, 4)).toEqual(['-u', 'factory-judge'])
      expect(jd.args[5]).toMatch(/^\/work\/[0-9a-f]{12}-judge$/)
      expect(jd.env.BASE_URL).toBe('http://127.0.0.1:45678')
      expect(jd.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
      const mounts = r.calls.filter((c) => verbOf(c) === 'mount')
      expect(mounts).toHaveLength(2)
      expect(mounts[1].args.at(-1)).toMatch(/,ro$/)
      app.child.stdout.push('app log\n')
      jd.finish(0, '{"verdict":"pass"}')
      expect(await p).toMatchObject({ code: 0, stdout: '{"verdict":"pass"}', appLog: 'app log\n' })
      expect(r.calls.filter((c) => verbOf(c) === 'umount')).toHaveLength(2)
    })
  })
})

describe('the WSL doctor', () => {
  const pins = judgePins()
  const good = (verb: string, args: string[]): string => {
    const cmd = args.slice(args.indexOf('--exec') + 1)
    if (verb === 'cat') return WSL_CONF
    if (verb === 'id') return `${cmd[2] === 'factory' ? WSL_FACTORY_UID : WSL_JUDGE_UID}\n`
    if (verb === 'node') return `v${pins.node}\n`
    if (verb === 'claude') return `${pins.claude} (Claude Code)\n`
    if (cmd[0].endsWith('vitest')) return `vitest/${pins.vitest} win32-x64 node-v24\n`
    return `Version ${pins.playwright}\n`
  }
  const deps = (over: { distros?: string[]; reply?: (verb: string, args: string[]) => { code: number; stdout: string; stderr: string } } = {}): WslDeps => ({
    wslExe: 'wsl.exe',
    env: {},
    distros: async () => over.distros ?? [WSL_DISTRO],
    exec: async (_f, args) => {
      const verb = args[args.indexOf('--exec') + 1]
      return over.reply?.(verb, args) ?? { code: 0, stdout: good(verb, args), stderr: '' }
    }
  })

  it('passes when the distro, wsl.conf, users and pinned versions are right', async () => {
    const items = await wslChecks(deps())
    expect(items.filter((i) => i.status === 'problem')).toEqual([])
    expect(items.map((i) => i.name)).toEqual(['distro', 'wsl.conf', 'user factory', 'user factory-judge', 'node', 'claude', 'judge runner (vitest)', 'judge runner (playwright)'])
  })

  it('finds the distro by its exact name only: a distro called factory, or foreman-factory-2, is not it', async () => {
    for (const distros of [[], ['factory'], ['foreman-factory-2', 'Ubuntu-24.04'], ['FOREMAN-FACTORY']]) {
      const items = await wslChecks(deps({ distros }))
      expect(items, distros.join()).toHaveLength(1)
      expect(items[0]).toMatchObject({ name: 'distro', status: 'problem', fix: expect.stringContaining('wsl-setup') })
    }
  })

  it('names a wrong wsl.conf, a missing user, and a version that is not the pin', async () => {
    const items = await wslChecks(
      deps({
        reply: (verb, args) => {
          if (verb === 'cat') return { code: 0, stdout: '[interop]\nenabled=true\n', stderr: '' }
          if (verb === 'id') return args.includes('factory-judge') ? { code: 1, stdout: '', stderr: 'no such user' } : { code: 0, stdout: `${WSL_FACTORY_UID}\n`, stderr: '' }
          if (verb === 'node') return { code: 0, stdout: 'v22.1.0\n', stderr: '' }
          if (verb === 'claude') return { code: 127, stdout: '', stderr: 'not found' }
          return { code: 0, stdout: good(verb, args), stderr: '' }
        }
      })
    )
    const bad = Object.fromEntries(items.filter((i) => i.status === 'problem').map((i) => [i.name, i.detail]))
    expect(Object.keys(bad)).toEqual(['wsl.conf', 'user factory-judge', 'node', 'claude'])
    expect(bad['wsl.conf']).toContain('[automount] enabled must be false')
    expect(bad.node).toContain(`pins ${pins.node}`)
  })
})

describe('wsl-setup', () => {
  it('takes its versions from the Docker image’s pins and runs only Foreman’s own scripts', () => {
    const args = dockerfileArgs()
    const text = setupScripts().map((s) => s.script).join('\n')
    expect(text).toContain(`v${args.NODE_VERSION}`)
    expect(text).toContain(`@anthropic-ai/claude-code@${args.CLAUDE_CODE_VERSION}`)
    expect(text).toContain(`@playwright/test@${args.PLAYWRIGHT_VERSION}`)
    expect(text).toContain(`vitest@${args.VITEST_VERSION}`)
    expect(text).toContain(`--uid ${WSL_JUDGE_UID}`)
  })

  it('prints each step, in order, ends with wsl --terminate, and leaves a distro of another name alone', async () => {
    const out: string[] = []
    const calls: string[][] = []
    let listed: string[] = ['Ubuntu-24.04', 'factory']
    const logDir = await tempDir('wsl-log-')
    const steps = await setupWsl({
      wslExe: 'wsl.exe',
      env: {},
      platform: 'win32',
      logFile: path.join(logDir, 'wsl-setup.log'),
      onOutput: (c) => out.push(c),
      distros: async () => listed,
      exec: async (_f, args, o) => {
        calls.push(args)
        if (args[0] === '--install') listed = [...listed, WSL_DISTRO]
        if (o?.stdin !== undefined) expect(o.stdin).toBe(WSL_CONF)
        return { code: 0, stdout: '', stderr: '' }
      }
    })
    expect(steps.every((s) => s.status === 'ok')).toBe(true)
    expect(calls[0]).toEqual(['--install', 'Ubuntu-24.04', '--name', WSL_DISTRO, '--no-launch'])
    expect(calls.at(-1)).toEqual(['--terminate', WSL_DISTRO])
    // nothing but the new distro is named by any call
    for (const c of calls) expect(c.includes('factory') || c.includes('Ubuntu-24.04') && c[0] !== '--install').toBe(false)
    // wsl.conf is written, and read by a restart, before anything is downloaded: the installs run with the Windows drives unmounted
    const [users, ...installs] = setupScripts().map((s) => s.name)
    expect(steps.map((s) => s.name)).toEqual(['create the distro', users, 'write /etc/wsl.conf', 'wsl --terminate', 'internet access', ...installs, 'wsl --terminate'])
    const confAt = calls.findIndex((c) => c.at(-1) === 'cat > /etc/wsl.conf')
    const firstDownload = calls.findIndex((c) => /apt-get|curl|npm/.test(c.at(-1) ?? ''))
    expect(confAt).toBeGreaterThan(0)
    expect(calls[confAt + 1]).toEqual(['--terminate', WSL_DISTRO])
    expect(firstDownload).toBeGreaterThan(confAt + 1)
    expect(out.join('')).toContain('== create the distro foreman-factory')
    expect(out.join('')).toContain('ok: wsl --terminate')
  })

  it('stops at the first step that fails and says which', async () => {
    const steps = await setupWsl({
      wslExe: 'wsl.exe',
      env: {},
      platform: 'win32',
      logFile: path.join(await tempDir('wsl-log-'), 'x.log'),
      distros: async () => [WSL_DISTRO],
      exec: async (_f, args) => (args.join(' ').includes('install Node') || args.at(-1)?.includes('nodejs.org') ? { code: 1, stdout: '', stderr: 'curl: (6) Could not resolve host\n' } : { code: 0, stdout: '', stderr: '' })
    })
    expect(steps.at(-1)).toMatchObject({ status: 'problem', detail: 'curl: (6) Could not resolve host' })
    expect(steps.at(-1)?.name).toContain('Node')
    // the stop after wsl.conf ran; the last one, after the installs, did not
    expect(steps.filter((s) => s.name === 'wsl --terminate')).toHaveLength(1)
  })

  it('stops before downloading anything, and says what to do, when the VM has no internet', async () => {
    const calls: string[][] = []
    const steps = await setupWsl({
      wslExe: 'wsl.exe',
      env: {},
      platform: 'win32',
      logFile: path.join(await tempDir('wsl-log-'), 'x.log'),
      distros: async () => [WSL_DISTRO],
      exec: async (_f, args) => (calls.push(args), args.at(-1) === REACH_SCRIPT ? { code: 124, stdout: '', stderr: '' } : { code: 0, stdout: '', stderr: '' })
    })
    expect(steps.at(-1)).toEqual({ name: 'internet access', status: 'problem', detail: NO_INTERNET })
    expect(NO_INTERNET).toContain('wsl --shutdown')
    expect(calls.some((c) => /apt-get|curl|npm/.test(c.at(-1) ?? ''))).toBe(false)
  })

  it('is refused off Windows', async () => {
    const steps = await setupWsl({ wslExe: 'wsl.exe', env: {}, platform: 'darwin', logFile: path.join(await tempDir('wsl-log-'), 'x.log'), distros: async () => [], exec: async () => ({ code: 0, stdout: '', stderr: '' }) })
    expect(steps).toEqual([{ name: 'wsl', status: 'problem', detail: 'The wsl runner needs Windows with WSL.' }])
  })
})

// The real wsl.exe, read-only: lists the distros (it changes nothing). Off unless FOREMAN_HOST_TESTS=1 on Windows.
describe.runIf(process.env.FOREMAN_HOST_TESTS === '1' && process.platform === 'win32')('the WSL doctor on this computer', () => {
  it('finds no foreman-factory distro until wsl-setup has run, whatever other distros exist, and says what to run', async () => {
    const { realWslDeps } = await import('../src/main/factoryWsl')
    const { realExec } = await import('../src/main/factoryHostChecks')
    const items = await wslChecks(realWslDeps(realExec, { ...process.env } as Record<string, string>))
    console.log(items.map((i) => `${i.status} ${i.name}: ${i.detail}`).join('\n'))
    expect(items[0].name).toBe('distro')
    if (items[0].status === 'problem') expect(items[0].fix).toContain('wsl-setup')
  })
})
