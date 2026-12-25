// The host runner (decision 2026-12-24): environment scrubbing, the sh mapping on Windows and elsewhere, the process tree killed on a
// timeout or an abort, the judged run's wiring, and the host doctor. A fake spawner stands in for the computer; with
// FOREMAN_HOST_TESTS=1 one real folder runs a shell line and a judged run with a tiny fake judge.
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { dockerfileArgs } from '../src/main/factoryImage'
import { hostChecks, judgePins, type RunnerExec } from '../src/main/factoryHostChecks'
import { JUDGE_BIN } from '../src/main/factoryJudge'
import { createBox } from '../src/main/factoryStations/box'
import { createHostRunner, hostCommand, hostEnv, hostJudgeCommand, realHostIo, type HostChild, type HostIo } from '../src/main/factoryStations/hostRunner'
import type { BoxRun, StationDeps } from '../src/main/factoryStations/kit'
import type { FactoryApp } from '../src/shared/factory'
import { findGitSh, gitUnixBin, type ShellProbe } from '../src/main/shells'
import { tempDir } from './helpers'

interface Spawned {
  file: string
  args: string[]
  cwd: string
  env: Record<string, string>
  stdin: string
  finish(code: number, out?: string, err?: string): void
  child: HostChild
}

function fakeIo(over: Partial<HostIo> = {}): { io: HostIo; spawned: Spawned[]; killed: number[]; links: string[] } {
  const spawned: Spawned[] = []
  const killed: number[] = []
  const links: string[] = []
  let pid = 100
  const io: HostIo = {
    platform: 'win32',
    spawn(file, args, o) {
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      let text = ''
      let exit: (n: number) => void = () => undefined
      const exited = new Promise<number>((r) => (exit = r))
      const child: HostChild = {
        pid: ++pid,
        stdin: new Writable({ write: (c, _e, cb) => ((text += c.toString('utf8')), cb()) }),
        stdout,
        stderr,
        exited,
        kill: () => {
          stdout.end()
          stderr.end()
          exit(1)
        }
      }
      const s: Spawned = {
        file,
        args,
        cwd: o.cwd,
        env: o.env,
        get stdin() {
          return text
        },
        finish(code, out = '', err = '') {
          if (out) stdout.write(out)
          if (err) stderr.write(err)
          stdout.end()
          stderr.end()
          exit(code)
        },
        child
      } as Spawned
      spawned.push(s)
      return child
    },
    killTree: async (p) => void killed.push(p),
    baseEnv: () => ({ PATH: 'C:\\bin', Path: 'C:\\bin', HOME: 'C:\\Users\\me' }),
    gitSh: () => 'C:\\Program Files\\Git\\bin\\sh.exe',
    claude: () => 'C:\\Users\\me\\.local\\bin\\claude.exe',
    program: (n) => (n === 'node' ? 'C:\\node\\node.exe' : n === 'git' ? 'C:\\git\\git.exe' : n === 'npm' ? 'C:\\node\\npm.cmd' : null),
    freePort: async () => 45123,
    judgeDir: () => 'C:\\data\\factory\\judge',
    async linkModules(folder, target) {
      links.push(`${folder} -> ${target}`)
      return async () => void links.push('unlinked')
    },
    ...over
  }
  return { io, spawned, killed, links }
}

async function rig(io: HostIo) {
  const dataDir = await tempDir('host-data-')
  const deps = { dataDir } as unknown as StationDeps
  const folder = await tempDir('host-app-')
  const app = { id: 'a1b2c3d4-0000-0000-0000-000000000000', name: 'acme', folder, target: 'web', profile: null } as unknown as FactoryApp
  const base = (over: Partial<BoxRun> = {}): BoxRun => ({ app, station: 'build', command: ['npm', 'test'], proxy: 'model', timeoutMs: 60_000, signal: new AbortController().signal, ...over })
  return { deps, dataDir, folder, app, runner: createHostRunner(deps, io), base }
}

describe('the host environment', () => {
  it('drops every FOREMAN_ variable (the turn token among them) and the git host tokens, and keeps the owner’s login and the rest', () => {
    const env = hostEnv({
      PATH: '/bin',
      HOME: '/home/me',
      FOREMAN_SESSION_ID: 's',
      foreman_cli_token: 't',
      FOREMAN_LAUNCH_TOKEN: 'l',
      FOREMAN_TURN_TOKEN: 'k',
      GH_TOKEN: 'g',
      GITHUB_TOKEN: 'g2',
      GITLAB_TOKEN: 'g3',
      ELECTRON_RUN_AS_NODE: '1',
      ANTHROPIC_API_KEY: 'mine',
      CLAUDE_CONFIG_DIR: '/home/me/.claude'
    }, 'linux')
    expect(Object.keys(env).sort()).toEqual(['ANTHROPIC_API_KEY', 'CLAUDE_CONFIG_DIR', 'HOME', 'PATH'])
  })

  it('keeps only absolute PATH entries, so neither sh nor cmd.exe finds a program in the app folder', () => {
    // sh reads an empty entry as the current folder, which is the app's
    expect(hostEnv({ PATH: '/usr/bin::.:bin:/opt/x/bin:' }, 'linux').PATH).toBe('/usr/bin:/opt/x/bin')
    const win = hostEnv({ Path: 'C:\\Windows\\System32;;.;node_modules\\.bin;\\tools;C:\\Program Files\\nodejs;' }, 'win32')
    expect(win.Path).toBe('C:\\Windows\\System32;C:\\Program Files\\nodejs')
    expect(win.NoDefaultCurrentDirectoryInExePath).toBe('1')
    expect(hostEnv({ PATH: '/bin' }, 'darwin').NoDefaultCurrentDirectoryInExePath).toBeUndefined()
  })

  it('starts from the agent base: a parent Claude Code session’s markers are already gone', () => {
    const before = process.env.CLAUDECODE
    process.env.CLAUDECODE = '1'
    try {
      expect(realHostIo('/data').baseEnv().CLAUDECODE).toBeUndefined()
    } finally {
      if (before === undefined) delete process.env.CLAUDECODE
      else process.env.CLAUDECODE = before
    }
  })
})

describe('the program a command runs', () => {
  it('runs `sh -c` with Git for Windows’ sh on Windows and /bin/sh elsewhere, and never a shell around it', () => {
    const { io } = fakeIo()
    expect(hostCommand(['sh', '-c', 'echo hi'], io)).toMatchObject({ file: 'C:\\Program Files\\Git\\bin\\sh.exe', args: ['-c', 'echo hi'] })
    expect(hostCommand(['sh', '-c', 'echo hi'], { ...io, platform: 'darwin' })).toEqual({ file: '/bin/sh', args: ['-c', 'echo hi'] })
    expect(hostCommand(['sh', '-c', 'echo hi'], { ...io, platform: 'linux' }).file).toBe('/bin/sh')
  })

  it('says what to install when Git’s sh or claude is missing', () => {
    const { io } = fakeIo({ gitSh: () => null, claude: () => null })
    expect(() => hostCommand(['sh', '-c', 'x'], io)).toThrow(/Git for Windows/)
    expect(() => hostCommand(['claude', '-p'], io)).toThrow(/Claude Code was not found/)
  })

  it('runs claude as the real executable, and refuses a .cmd script it could not run without a shell', () => {
    const { io } = fakeIo()
    expect(hostCommand(['claude', '-p', '--model', 'm'], io)).toEqual({ file: 'C:\\Users\\me\\.local\\bin\\claude.exe', args: ['-p', '--model', 'm'] })
    expect(() => hostCommand(['npm', 'test'], io)).toThrow(/script .*npm\.cmd.*sh -c/)
    expect(hostCommand(['node', '-v'], io).file).toBe('C:\\node\\node.exe')
    expect(hostCommand(['node', '-v'], { ...io, platform: 'linux' }).file).toBe('node')
  })

  it('maps the image’s judge runner path to Foreman’s own copy, quoted for sh', () => {
    const cmd = hostJudgeCommand(['sh', '-c', `${JUDGE_BIN}/playwright test --config x`], 'C:\\Users\\a b\\data\\factory\\judge')
    expect(cmd[2]).toBe("'C:/Users/a b/data/factory/judge/node_modules/.bin/'playwright test --config x")
    expect(cmd[2]).not.toContain('/opt/factory-judge')
  })
})

describe('finding Git’s sh', () => {
  const probe = (files: string[], env: Record<string, string> = {}): ShellProbe => ({ env: { ProgramFiles: 'C:\\Program Files', ...env }, exists: (f) => files.includes(f) })
  it('prefers Git’s usr\\bin, then bin, from the usual folders and from a git.exe on PATH, and never WSL’s', () => {
    expect(findGitSh(probe(['C:\\Program Files\\Git\\usr\\bin\\sh.exe', 'C:\\Program Files\\Git\\bin\\sh.exe']))).toBe('C:\\Program Files\\Git\\usr\\bin\\sh.exe')
    expect(findGitSh(probe(['C:\\Program Files\\Git\\bin\\sh.exe']))).toBe('C:\\Program Files\\Git\\bin\\sh.exe')
    expect(findGitSh(probe(['D:\\Tools\\Git\\bin\\sh.exe', 'D:\\Tools\\Git\\cmd\\git.exe'], { PATH: 'D:\\Tools\\Git\\cmd' }))).toBe('D:\\Tools\\Git\\bin\\sh.exe')
    expect(findGitSh(probe(['C:\\Windows\\System32\\sh.exe']))).toBeNull()
    expect(gitUnixBin('C:\\Program Files\\Git\\bin\\sh.exe')).toBe('C:\\Program Files\\Git\\usr\\bin')
    expect(gitUnixBin('C:\\Program Files\\Git\\usr\\bin\\sh.exe')).toBe('C:\\Program Files\\Git\\usr\\bin')
  })
})

describe('the host runner', () => {
  it('runs in the app’s folder with the scrubbed environment, the profile’s and the station’s, and sends stdin', async () => {
    const f = fakeIo({ baseEnv: () => ({ PATH: 'C:\\bin', FOREMAN_TURN_TOKEN: 'k', GH_TOKEN: 'g', HOME: 'C:\\Users\\me' }) })
    const r = await rig(f.io)
    const run = r.runner.run(r.base({ command: ['claude', '-p'], stdin: 'the prompt', env: { EXTRA: '1' } }))
    await vi.waitFor(() => expect(f.spawned).toHaveLength(1))
    const s = f.spawned[0]
    expect(s.file).toBe('C:\\Users\\me\\.local\\bin\\claude.exe')
    expect(s.args).toEqual(['-p'])
    expect(s.cwd).toBe(await (await import('node:fs/promises')).realpath(r.folder))
    expect(s.env).toMatchObject({ HOME: 'C:\\Users\\me', EXTRA: '1' })
    expect(Object.keys(s.env).some((k) => k.startsWith('FOREMAN_') || k === 'GH_TOKEN')).toBe(false)
    // no credential is added: the agent keeps the owner’s own login
    expect(Object.keys(s.env).some((k) => /ANTHROPIC|CLAUDE_CODE_OAUTH/.test(k))).toBe(false)
    s.finish(0, 'out', 'err')
    expect(await run).toEqual({ code: 0, stdout: 'out', stderr: 'err', timedOut: false, aborted: false })
    expect(s.stdin).toBe('the prompt')
  })

  it('gives an adopted repository’s runs scratch logins and data that its profile can’t undo, one run at a time', async () => {
    const f = fakeIo()
    const r = await rig(f.io)
    const app = { ...r.app, source: { kind: 'repo', url: 'x', base: 'main' } } as FactoryApp
    const copy = await tempDir('host-copy-')
    // A profile pointing the run at the checkout's data and the owner's gh login.
    const env = { FOREMAN_DATA_DIR: path.join(copy, 'data'), GH_CONFIG_DIR: 'C:\\Users\\me\\AppData\\Roaming\\GitHub CLI' }
    const first = r.runner.run(r.base({ app, folder: copy, command: ['sh', '-c', 'npm test'], env }))
    const second = r.runner.run(r.base({ app, folder: copy, command: ['sh', '-c', 'npm test'], env }))
    await vi.waitFor(() => expect(f.spawned).toHaveLength(1))
    const s = f.spawned[0]
    const scratch = path.dirname(s.env.GH_CONFIG_DIR)
    expect(path.basename(scratch)).toMatch(/^foreman-factory-logins-/)
    expect(s.env.FOREMAN_DATA_DIR).toBe(path.join(scratch, 'foreman-data'))
    expect(s.env.GIT_CONFIG_GLOBAL.startsWith(scratch)).toBe(true)
    // The second waits for the first.
    await new Promise((done) => setTimeout(done, 50))
    expect(f.spawned).toHaveLength(1)
    s.finish(0)
    await first
    await vi.waitFor(() => expect(f.spawned).toHaveLength(2))
    expect(existsSync(scratch)).toBe(false)
    f.spawned[1].finish(0)
    await second
  })

  it('runs a shell line with Git’s sh and puts Git’s unix tools first on the PATH', async () => {
    const f = fakeIo({ baseEnv: () => ({ Path: 'C:\\bin' }) })
    const r = await rig(f.io)
    const run = r.runner.run(r.base({ command: ['sh', '-c', 'npm test'], proxy: 'packages' }))
    await vi.waitFor(() => expect(f.spawned).toHaveLength(1))
    expect(f.spawned[0].file).toBe('C:\\Program Files\\Git\\bin\\sh.exe')
    expect(f.spawned[0].args).toEqual(['-c', 'npm test'])
    expect(f.spawned[0].env.Path.startsWith('C:\\Program Files\\Git\\usr\\bin;')).toBe(true)
    f.spawned[0].finish(0)
    await run
  })

  it('kills the whole process tree on a timeout and reports it, with the output so far', async () => {
    const f = fakeIo()
    const r = await rig(f.io)
    const p = r.runner.run(r.base({ command: ['sh', '-c', 'sleep 99'], timeoutMs: 30 }))
    const res = await p
    expect(res).toMatchObject({ code: null, timedOut: true, aborted: false })
    expect(f.killed).toEqual([101])
  })

  it('on POSIX, ends what a command left running in its process group after it exited, by the group and never by the bare pid', async () => {
    const groups: number[] = []
    const f = fakeIo({ platform: 'linux', killGroup: (p) => void groups.push(p) })
    const r = await rig(f.io)
    const p = r.runner.run(r.base({ command: ['sh', '-c', 'npm run dev & echo started'] }))
    await vi.waitFor(() => expect(f.spawned).toHaveLength(1))
    f.spawned[0].finish(0, 'started')
    expect(await p).toMatchObject({ code: 0 })
    expect(groups).toEqual([101])
    // the exited pid itself is not signalled: it may be another process's now
    expect(f.killed).toEqual([])
  })

  it('kills the tree on an abort, and starts nothing when it is already aborted', async () => {
    const f = fakeIo()
    const r = await rig(f.io)
    const c = new AbortController()
    const p = r.runner.run(r.base({ command: ['sh', '-c', 'sleep 99'], signal: c.signal }))
    await vi.waitFor(() => expect(f.spawned).toHaveLength(1))
    c.abort()
    expect(await p).toMatchObject({ code: null, aborted: true, timedOut: false })
    expect(f.killed).toEqual([101])
    const done = new AbortController()
    done.abort()
    expect(await r.runner.run(r.base({ signal: done.signal }))).toMatchObject({ aborted: true })
    expect(f.spawned).toHaveLength(1)
  })

  it('still refuses an app folder that holds a .git before anything runs', async () => {
    const f = fakeIo()
    const r = await rig(f.io)
    await mkdir(path.join(r.folder, '.git'))
    await expect(r.runner.run(r.base({ command: ['sh', '-c', 'x'] }))).rejects.toThrow(/holds a \.git/)
    expect(f.spawned).toEqual([])
  })

  it('is what createBox uses for an app set to host, and never asks Docker or the proxy', async () => {
    const f = fakeIo()
    const r = await rig(f.io)
    const egress = { start: vi.fn(), stop: vi.fn() }
    const deps = { ...r.deps, runners: { stationRunner: () => 'host' as const }, egress, sandbox: { pass: () => null }, cli: { run: vi.fn(), start: vi.fn() } } as unknown as StationDeps
    // createBox builds the real host runner: a folder it refuses (a .git) proves it took the run, and no sandbox pass is needed for host.
    await mkdir(path.join(r.folder, '.git'))
    const box = createBox(deps)
    await expect(box.run(r.base({ command: ['sh', '-c', 'x'] }))).rejects.toThrow(/holds a .git/)
    expect(egress.start).not.toHaveBeenCalled()
    expect((deps.cli.run as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled()
  })

  describe('a judged run', () => {
    const judge = (folder: string) => ({
      folder,
      app: { command: 'forwarder & app', local: { command: 'exec npm run start -- --port {port}' }, port: 3100, display: false, env: { FACTORY_FORWARD: 'x', EXTRA: 'e' } },
      env: { BASE_URL: 'http://{host}:3100', PORT_ONLY: '3100' }
    })

    it('starts the app in the candidate folder on a free loopback port and runs the judge from Foreman’s folder with the verdict from its stdout alone', async () => {
      const f = fakeIo({ judgeDir: () => path.join(r0.dataDir, 'judge') })
      const r0 = await rig(f.io)
      await mkdir(path.join(r0.dataDir, 'judge', 'node_modules'), { recursive: true })
      const judgeFolder = await tempDir('host-judge-')
      const run = r0.runner.run(r0.base({ command: ['sh', '-c', `${JUDGE_BIN}/vitest run`], proxy: 'none', judge: judge(judgeFolder) }))
      await vi.waitFor(() => expect(f.spawned).toHaveLength(2))
      const [app, jd] = f.spawned
      expect(app.args).toEqual(['-c', 'exec npm run start -- --port 45123'])
      expect(app.cwd).toBe(await (await import('node:fs/promises')).realpath(r0.folder))
      expect(app.env).toMatchObject({ EXTRA: 'e' })
      expect(app.env.FACTORY_FORWARD).toBeUndefined()
      expect(jd.cwd).toBe(await (await import('node:fs/promises')).realpath(judgeFolder))
      expect(jd.env).toMatchObject({ BASE_URL: 'http://127.0.0.1:45123', PORT_ONLY: '45123' })
      expect(jd.args[1]).toContain('node_modules/.bin/\'vitest run'.slice(0, 0) + 'node_modules/.bin/')
      expect(jd.args[1]).not.toContain('/opt/factory-judge')
      expect(f.links[0]).toContain(`${await (await import('node:fs/promises')).realpath(judgeFolder)} -> ${path.join(r0.dataDir, 'judge', 'node_modules')}`)
      app.child.stdout.push('the app says hi\n')
      jd.finish(0, '{"verdict":"pass"}', '')
      const res = await run
      expect(res).toMatchObject({ code: 0, stdout: '{"verdict":"pass"}', appLog: 'the app says hi\n' })
      // the app's whole tree is killed when the judge is done, and the link is removed
      expect(f.killed).toEqual([101])
      expect(f.links.at(-1)).toBe('unlinked')
    })

    it('refuses a judge whose runner is not installed, naming the doctor, and starts nothing', async () => {
      const f = fakeIo({ judgeDir: () => path.join('Z:\\', 'nowhere') })
      const r0 = await rig(f.io)
      const judgeFolder = await tempDir('host-judge-')
      await expect(r0.runner.run(r0.base({ command: ['sh', '-c', 'x'], proxy: 'none', judge: judge(judgeFolder) }))).rejects.toThrow(/foreman factory doctor/)
      expect(f.spawned).toEqual([])
    })

    it('kills the app and the judge on a timeout, and removes the link', async () => {
      const f = fakeIo({ judgeDir: () => path.join(r0.dataDir, 'judge') })
      const r0 = await rig(f.io)
      await mkdir(path.join(r0.dataDir, 'judge', 'node_modules'), { recursive: true })
      const judgeFolder = await tempDir('host-judge-')
      const res = await r0.runner.run(r0.base({ command: ['sh', '-c', 'x'], proxy: 'none', timeoutMs: 30, judge: judge(judgeFolder) }))
      expect(res).toMatchObject({ code: null, timedOut: true })
      expect(f.killed.sort()).toEqual([101, 102])
      expect(f.links.at(-1)).toBe('unlinked')
    })
  })
})

describe('the host doctor', () => {
  const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' })
  const execFor = (over: Record<string, { code: number | null; stdout: string; stderr: string }> = {}): RunnerExec => async (file, args) => {
    const key = `${path.basename(file).replace(/\.exe$/, '')} ${args[0]}`
    if (over[key]) return over[key]
    if (/claude/.test(file) && args[0] === 'auth') return ok('{"loggedIn":true,"authMethod":"claude.ai","email":"me@example.com"}')
    if (/claude/.test(file)) return ok('2.1.339 (Claude Code)')
    if (/sh/.test(path.basename(file))) return ok('ok\n')
    if (/node/.test(file)) return ok('v24.12.0\n')
    return ok('git version 2.50.0\n')
  }
  const installed = async () => {
    const dir = await tempDir('host-judge-dir-')
    const pins = judgePins()
    for (const [pkg, version] of [['@playwright/test', pins.playwright], ['vitest', pins.vitest]]) {
      await mkdir(path.join(dir, 'node_modules', pkg), { recursive: true })
      await writeFile(path.join(dir, 'node_modules', pkg, 'package.json'), JSON.stringify({ version }))
    }
    await writeFile(path.join(dir, `.chromium-${pins.playwright}`), 'x')
    return dir
  }

  it('passes when claude is found and signed in, node, npm, git and Git’s sh are there and the judge runner is installed at the pins', async () => {
    const dir = await installed()
    const items = await hostChecks({ io: fakeIo({ judgeDir: () => dir }).io, exec: execFor() })
    expect(items.map((i) => [i.name, i.status])).toEqual([['claude', 'ok'], ['claude login', 'ok'], ['node', 'ok'], ['git', 'ok'], ['npm', 'ok'], ['sh', 'ok'], ['judge runner', 'ok']])
    expect(items.find((i) => i.name === 'claude login')?.detail).toContain('claude.ai')
  })

  it('names each thing that is missing, with what to do', async () => {
    const dir = await tempDir('host-judge-empty-')
    const { io } = fakeIo({ judgeDir: () => dir, claude: () => null, gitSh: () => null, program: () => null })
    const items = await hostChecks({ io, exec: execFor() })
    const problems = items.filter((i) => i.status === 'problem').map((i) => i.name)
    expect(problems).toEqual(['claude', 'node', 'git', 'npm', 'sh', 'judge runner'])
    expect(items.find((i) => i.name === 'sh')?.fix).toContain('Git for Windows')
  })

  it('says when claude is not signed in', async () => {
    const dir = await installed()
    const exec = execFor({ 'claude auth': { code: 1, stdout: '{"loggedIn":false}', stderr: '' } })
    const items = await hostChecks({ io: fakeIo({ judgeDir: () => dir }).io, exec })
    expect(items.find((i) => i.name === 'claude login')).toMatchObject({ status: 'problem', fix: expect.stringContaining('claude auth login') })
  })

  it('installs the judge’s runner itself when it is missing (npm ci, then Chromium), and only then', async () => {
    const dir = await tempDir('host-judge-fresh-')
    const calls: string[] = []
    const exec: RunnerExec = async (file, args, o) => {
      calls.push(`${path.basename(file)} ${args.join(' ')}`)
      if (args[0] === 'ci') {
        const pins = judgePins()
        for (const [pkg, version] of [['@playwright/test', pins.playwright], ['vitest', pins.vitest]]) {
          await mkdir(path.join(dir, 'node_modules', pkg), { recursive: true })
          await writeFile(path.join(dir, 'node_modules', pkg, 'package.json'), JSON.stringify({ version }))
        }
        expect(o?.cwd).toBe(dir)
      }
      return execFor()(file, args, o)
    }
    const items = await hostChecks({ io: fakeIo({ judgeDir: () => dir }).io, exec })
    expect(items.at(-1)).toMatchObject({ name: 'judge runner', status: 'ok' })
    expect(calls.filter((c) => /^npm ci/.test(c))).toEqual(['npm ci --ignore-scripts --no-audit --no-fund'])
    expect(calls.some((c) => /playwright[\\/]cli\.js install chromium/.test(c))).toBe(true)
    expect(JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')).dependencies).toEqual({ '@playwright/test': judgePins().playwright, vitest: judgePins().vitest })
    expect(existsSync(path.join(dir, 'package-lock.json'))).toBe(true)
  })

  it('pins the judge runner to the versions the Docker image pins', async () => {
    const pkg = JSON.parse(await readFile(path.join(__dirname, '..', 'resources', 'factory', 'judge-runner', 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
    const args = dockerfileArgs(await readFile(path.join(__dirname, '..', 'resources', 'factory', 'node.Dockerfile'), 'utf8'))
    expect(pkg.dependencies).toEqual({ '@playwright/test': args.PLAYWRIGHT_VERSION, vitest: args.VITEST_VERSION })
    const lock = JSON.parse(await readFile(path.join(__dirname, '..', 'resources', 'factory', 'judge-runner', 'package-lock.json'), 'utf8')) as { packages: Record<string, { version?: string }> }
    expect(lock.packages['node_modules/vitest'].version).toBe(args.VITEST_VERSION)
    expect(lock.packages['node_modules/@playwright/test'].version).toBe(args.PLAYWRIGHT_VERSION)
  })
})

// Real tools: a shell line in a real folder, and a judged run with a tiny fake judge. Off unless FOREMAN_HOST_TESTS=1.
describe.runIf(process.env.FOREMAN_HOST_TESTS === '1')('the host runner on this computer', () => {
  it('runs one sh -c line in the run’s folder', async () => {
    const dataDir = await tempDir('host-real-data-')
    const folder = await tempDir('host-real-app-')
    await writeFile(path.join(folder, 'hello.txt'), 'hi from the folder')
    const app = { id: 'a1b2c3d4-0000-0000-0000-000000000000', name: 'acme', folder, target: 'web', profile: null } as unknown as FactoryApp
    const runner = createHostRunner({ dataDir } as unknown as StationDeps)
    process.env.FOREMAN_HOST_PROBE = 'must-not-leak'
    const res = await runner.run({ app, station: 'build', command: ['sh', '-c', 'cat hello.txt; echo; echo "probe=${FOREMAN_HOST_PROBE:-none}"; echo $PWD >/dev/null; exit 3'], proxy: 'packages', timeoutMs: 60_000, signal: new AbortController().signal })
    delete process.env.FOREMAN_HOST_PROBE
    expect(res.code).toBe(3)
    expect(res.stdout).toContain('hi from the folder')
    expect(res.stdout).toContain('probe=none')
  })

  it('judges an app started on a free loopback port, from the judge folder, taking the verdict from the judge’s stdout', async () => {
    const dataDir = await tempDir('host-real-data-')
    const folder = await tempDir('host-real-app-')
    const judgeFolder = await tempDir('host-real-judge-')
    const nodeModules = path.join(dataDir, 'factory', 'judge', 'node_modules')
    await mkdir(path.join(nodeModules, '.bin'), { recursive: true })
    // The app answers "pong" on its port; the fake judge asks it and prints a verdict line.
    await writeFile(path.join(folder, 'app.js'), "require('http').createServer((q,s)=>s.end('pong')).listen(Number(process.argv[2]),'127.0.0.1')\n")
    await writeFile(path.join(judgeFolder, 'judge.js'), "const u=process.env.BASE_URL;const t=Date.now();(async()=>{for(;;){try{const r=await fetch(u);console.log(JSON.stringify({verdict:(await r.text())==='pong'?'pass':'fail',url:u,cwd:require('path').basename(process.cwd())}));return}catch{if(Date.now()-t>20000){console.log('{\"verdict\":\"timeout\"}');return}await new Promise(r=>setTimeout(r,100))}}})()\n")
    const app = { id: 'a1b2c3d4-0000-0000-0000-000000000000', name: 'acme', folder, target: 'web', profile: null } as unknown as FactoryApp
    const runner = createHostRunner({ dataDir } as unknown as StationDeps)
    const res = await runner.run({
      app,
      station: 'verify',
      command: ['sh', '-c', 'node judge.js'],
      proxy: 'none',
      timeoutMs: 60_000,
      signal: new AbortController().signal,
      judge: { folder: judgeFolder, app: { command: 'x', local: { command: 'exec node app.js {port}' }, port: 3100, display: false, env: {} }, env: { BASE_URL: 'http://{host}:3100' } }
    })
    expect(res.code).toBe(0)
    const verdict = JSON.parse(res.stdout.trim().split('\n').pop() as string) as { verdict: string; url: string; cwd: string }
    expect(verdict.verdict).toBe('pass')
    expect(verdict.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(verdict.cwd).toBe(path.basename(judgeFolder))
    // the junction put in the judge's folder is removed, never what it points at: the judge runner's own files are still there
    expect(existsSync(path.join(nodeModules, '.bin'))).toBe(true)
    expect(existsSync(path.join(judgeFolder, 'node_modules'))).toBe(false)
  })
})

// The doctor against the real tools of this computer, installing the judge's runner into a temporary folder (minutes, and the network).
describe.runIf(process.env.FOREMAN_HOST_TESTS === '1')('the host doctor on this computer', () => {
  it('passes with the real claude, node, npm, git and Git’s sh, and installs the judge runner at the pins', async () => {
    const dataDir = await tempDir('host-real-doctor-')
    const { realExec } = await import('../src/main/factoryHostChecks')
    const io = realHostIo(dataDir)
    const progress: string[] = []
    const items = await hostChecks({ io, exec: realExec, onOutput: (c) => progress.push(c) })
    console.log(items.map((i) => `${i.status} ${i.name}: ${i.detail}`).join('\n'))
    expect(items.filter((i) => i.status === 'problem')).toEqual([])
  }, 1_200_000)
})
