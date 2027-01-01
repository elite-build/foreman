// The Factory screen's actions (src/main/factoryWindow.ts): the same methods `foreman factory` calls, on a real service and
// database, and refused to every caller but the desktop window.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiDispatcher } from '../src/main/api/dispatch'
import { ForemanDb } from '../src/main/db'
import { FactoryService, STUB_STATIONS } from '../src/main/factory'
import { FactoryPublishing } from '../src/main/factoryPublishing'
import { FactoryRunners } from '../src/main/factoryRunners'
import { FactoryWindow, type FactoryHostParts } from '../src/main/factoryWindow'
import { switchGithubAccount } from '../src/main/github'
import { computerSession, METHOD_SCOPES, WINDOW_SESSION, type ApiSession } from '../src/shared/api'
import { hostAccepts, UNAVAILABLE_REMOTELY } from '../src/shared/remote'
import { API_METHODS } from '../src/shared/types'
import { claimDemoFolder, demoDataDir, seedDemo } from '../src/main/demo'
import { appGitDir } from '../src/main/factoryStations/appGit'
import { seedScreens } from '../src/main/screenshots'
import { Store } from '../src/main/store'
import { inProcessRefusal, runCli } from '../src/main/cli/inProcess'
import { FACTORY_COMMANDS } from '../src/shared/cliCommandsFactory'
import { stubHost } from './cliHost'
import { tempDir, waitFor } from './helpers'

// screenshots.ts reads nativeTheme only while it captures; seeding the demo's factory needs none of Electron.
vi.mock('electron', () => ({ nativeTheme: {} }))

const opened: ForemanDb[] = []
afterEach(() => {
  for (const db of opened.splice(0)) db.close()
})

async function rig(over: { demo?: boolean; wslReady?: boolean } = {}) {
  const base = await tempDir('foreman-factory-window-')
  const db = new ForemanDb(path.join(base, 'foreman.db'))
  opened.push(db)
  const plan = path.join(base, 'plan.md')
  await writeFile(plan, '# Acme\n\nA tiny app.\n')
  const sandbox = {
    isDemo: false,
    ready: async () => null,
    pass: () => null,
    doctor: async (o: { onItem?: (i: { name: string; status: 'ok'; detail: string }) => void } = {}) => {
      const item = { name: 'docker', status: 'ok' as const, detail: 'Docker 1' }
      o.onItem?.(item)
      return [item]
    }
  }
  const runners = new FactoryRunners({
    db: () => db,
    sandbox,
    platform: 'win32',
    checks: { host: async () => [], wsl: async () => (over.wslReady ? [] : [{ name: 'distro', status: 'problem' as const, detail: 'no foreman-factory distro' }]), setupWsl: async () => [], setupHost: async () => [] }
  })
  // Stations that hang keep a line where the test put it.
  const factory = new FactoryService({ db: () => db, enabled: () => true, runners, stations: { ...STUB_STATIONS, app: { ...STUB_STATIONS.app, setup: () => new Promise<never>(() => undefined) } } })
  const saved: { key?: string } = {}
  const key = {
    get: () => (saved.key ? { key: saved.key, mode: 'subscription' as const, monthlyCapCents: 0, setAt: '2026-12-25T10:00:00.000Z' } : null),
    setSubscription: (k: string) => ((saved.key = k), key.get()!),
    set: (k: string) => ((saved.key = k), key.get()!),
    clear: () => void delete saved.key
  }
  const exec = vi.fn(async () => ({ code: 0, stdout: '', stderr: '' }))
  const publishing = new FactoryPublishing({ db: () => db, dataDir: base, exec, activeAccount: async () => 'owner', githubEnv: async () => ({ GH_TOKEN: 't' }) })
  const parts: FactoryHostParts = {
    factory,
    factorySandbox: sandbox as unknown as FactoryHostParts['factorySandbox'],
    factoryRunners: over.demo ? undefined : runners,
    factoryKey: key as unknown as FactoryHostParts['factoryKey'],
    factoryPublishing: over.demo ? undefined : publishing
  }
  const switched: string[] = []
  let flows = true
  const win = new FactoryWindow({
    parts: () => parts,
    state: () => ({ repos: [], workspaces: [], sessions: [], settings: { flows } }) as never,
    db: () => db,
    records: publishing,
    demo: () => over.demo === true,
    changed: () => undefined,
    githubAccounts: async () => [{ login: 'owner', active: true }],
    switchAccount: async (login) => void switched.push(login),
    platform: 'win32'
  })
  const create = (name = 'acme', extra: object = {}) => win.act({ kind: 'create', folder: path.join(base, name), plan, target: 'web', ...extra })
  return { base, db, plan, factory, runners, saved, win, publishing, exec, switched, create, off: () => void (flows = false) }
}
type Rig = Awaited<ReturnType<typeof rig>>
const atApproval = (r: Rig, id: string) => waitFor(() => expect(r.factory.app(id)?.position).toMatchObject({ station: 'approve', status: 'waiting' }))
const started = async (r: Rig) => {
  const made = await r.create()
  expect(made).toMatchObject({ ok: true })
  const id = (made as { appId: string }).appId
  await atApproval(r, id)
  return id
}

describe('the Factory screen’s actions', () => {
  it('approves only the packet whose full hash it showed, and says when it changed', async () => {
    const r = await rig()
    const id = await started(r)
    const hash = r.factory.appPacket(id).hash
    expect(await r.win.act({ kind: 'approve', appId: id, hash: hash.slice(0, 12) })).toMatchObject({ ok: false })
    await r.factory.budget({ appId: id }, { turns: 5000 })
    const now = r.factory.appPacket(id).hash
    expect(await r.win.act({ kind: 'approve', appId: id, hash })).toEqual({ ok: false, refusal: 'packet-changed', hash: now, message: expect.stringContaining('has changed') })
    expect(r.factory.app(id)?.position).toMatchObject({ station: 'approve', status: 'waiting' })
    expect(await r.win.act({ kind: 'approve', appId: id, hash: now })).toMatchObject({ ok: true })
    expect(r.factory.events(id).find((e) => e.kind === 'approve')?.data.via).toBe('window')
  })

  it('pauses, resumes, halts and unhalts through the service, and refuses while Flows is off', async () => {
    const r = await rig()
    const id = await started(r)
    await r.win.act({ kind: 'approve', appId: id, hash: r.factory.appPacket(id).hash })
    await waitFor(() => expect(r.factory.app(id)?.position.status).toBe('running'))
    expect(await r.win.act({ kind: 'pause', appId: id })).toMatchObject({ ok: true })
    expect(r.factory.app(id)?.position.status).toBe('paused')
    expect(await r.win.act({ kind: 'resume', appId: id })).toMatchObject({ ok: true })
    expect(await r.win.act({ kind: 'halt', reason: 'Checking the bill' })).toMatchObject({ ok: true })
    expect(r.factory.haltedInfo()).toMatchObject({ reason: 'Checking the bill' })
    expect(await r.win.act({ kind: 'unhalt' })).toMatchObject({ ok: true })
    expect(r.factory.halted()).toBeNull()
    r.off()
    expect(await r.win.act({ kind: 'halt', reason: 'x' })).toMatchObject({ ok: false, message: expect.stringContaining('The factory is off') })
  })

  it('starts only in a missing or empty folder, and says what is in one that isn’t', async () => {
    const r = await rig()
    const full = path.join(r.base, 'notes')
    await mkdir(full)
    await writeFile(path.join(full, 'README.md'), 'x')
    expect(await r.win.inspect({ folder: full, plan: r.plan })).toEqual({
      folder: { state: 'refused', message: expect.stringContaining('isn’t empty'), entries: ['README.md'] },
      plan: { ok: true, bytes: 20, lines: 3, head: '# Acme\n\nA tiny app.' }
    })
    expect((await r.win.inspect({ folder: path.join(r.base, 'new') })).folder).toEqual({ state: 'missing' })
    await mkdir(path.join(r.base, 'bare'))
    expect((await r.win.inspect({ folder: path.join(r.base, 'bare') })).folder).toEqual({ state: 'empty' })
    await writeFile(path.join(r.base, 'bin'), Buffer.from([0, 1]))
    expect((await r.win.inspect({ plan: path.join(r.base, 'bin') })).plan).toEqual({ ok: false, message: 'The plan isn’t text.' })
    expect(await r.create('notes')).toMatchObject({ ok: false, message: expect.stringContaining('isn’t empty') })
    expect(r.factory.apps()).toEqual([])
  })

  it('sets the app’s runner before it starts, with the checks `factory runner` makes', async () => {
    const r = await rig()
    expect(await r.create('a', { runner: 'host' })).toMatchObject({ ok: false, message: expect.stringContaining('--i-accept-no-sandbox') })
    expect(await r.create('b', { runner: 'wsl' })).toMatchObject({ ok: false, message: expect.stringContaining('isn’t set up') })
    expect(r.factory.apps()).toEqual([])
    const made = await r.create('c', { runner: 'host', acceptNoSandbox: true })
    expect(made).toMatchObject({ ok: true })
    const id = (made as { appId: string }).appId
    expect(r.factory.runnerOf(id)).toBe('host')
    expect(r.factory.events(id).map((e) => e.kind).slice(0, 3)).toEqual(['app-created', 'runner-set', 'start'])
  })

  it('checks WSL once when it is chosen', async () => {
    const r = await rig({ wslReady: true })
    const doctor = vi.spyOn(r.runners, 'doctor')
    expect(await r.win.act({ kind: 'runner', runner: 'wsl' })).toMatchObject({ ok: true })
    expect(r.factory.defaultRunner()).toBe('wsl')
    expect(doctor.mock.calls.filter(([runner]) => runner === 'wsl')).toHaveLength(1)
  })

  it('keeps the token: it is never in an answer', async () => {
    const r = await rig()
    const token = `sk-ant-oat01-${'a'.repeat(80)}WXYZ`
    const set = await r.win.act({ kind: 'key-set', key: token })
    expect(set).toMatchObject({ ok: true })
    expect(r.saved.key).toBe(token)
    // Not even its last characters, which the CLI prints.
    for (const part of ['aaaaaaaa', 'WXYZ']) expect(JSON.stringify([set, await r.win.setup()])).not.toContain(part)
    const api = `sk-ant-api03-${'b'.repeat(80)}QRST`
    const setApi = await r.win.act({ kind: 'key-set', key: api, capUsd: 20 })
    expect(setApi).toMatchObject({ ok: true })
    expect(JSON.stringify([setApi, await r.win.setup()])).not.toContain('QRST')
    expect((await r.win.setup()).key).toEqual({ mode: 'subscription', setAt: '2026-12-25T10:00:00.000Z' })
  })

  it('runs the doctor, keeps its checks, and remembers that setup was passed', async () => {
    const r = await rig()
    expect((await r.win.setup()).done).toBe(false)
    expect(await r.win.act({ kind: 'check' })).toMatchObject({ ok: true })
    const s = await r.win.setup()
    expect(s.done).toBe(true)
    expect(s.check.items).toEqual([{ name: 'docker', status: 'ok', detail: 'Docker 1' }])
  })

  it('counts setup done once the check has passed, though Foreman ran it rather than this page', async () => {
    const r = await rig()
    await r.factory.setRunner(null, 'host')
    expect((await r.win.setup()).done).toBe(false)
    // Foreman's own check at start, not the page's Check again.
    await r.runners.doctor('host')
    expect((await r.win.setup()).done).toBe(true)
  })

  it('reaches nothing outside from the demo', async () => {
    const r = await rig({ demo: true })
    for (const action of [
      { kind: 'gh-switch', account: 'owner' },
      { kind: 'publishing-on', appId: 'x', repo: 'o/r', account: 'owner', create: true },
      { kind: 'publishing-on', appId: 'x', repo: 'o/r', account: 'owner' },
      { kind: 'runner', runner: 'wsl' },
      { kind: 'wsl-setup' }
    ] as const) {
      expect(await r.win.act(action), action.kind).toMatchObject({ ok: false })
    }
    expect(r.switched).toEqual([])
    expect(r.exec).not.toHaveBeenCalled()
    // Nor does it keep a token pasted into it.
    expect(await r.win.act({ kind: 'key-set', key: `sk-ant-oat01-${'a'.repeat(80)}` })).toMatchObject({ ok: false, message: expect.stringContaining('demo') })
    expect(r.saved.key).toBeUndefined()
  })
})

describe('who may act', () => {
  // Every factory method but the two that only read.
  const methods = API_METHODS.filter((m) => m.startsWith('factory') && m !== 'factoryOverview' && m !== 'factoryDetail')
  const phone: ApiSession = { id: 'p', kind: 'phone', name: 'Phone', scopes: ['read', 'operate', 'admin'] }
  const browser: ApiSession = { id: 'b', kind: 'browser', name: 'Browser', scopes: ['read', 'operate', 'admin'] }

  it('refuses a phone, a browser and a paired computer, and lets the window through', async () => {
    const called = vi.fn(async () => undefined)
    const api = Object.fromEntries(methods.map((m) => [m, called])) as never
    const dispatcher = new ApiDispatcher({ api, signals: {} as never })
    for (const method of methods) {
      expect(METHOD_SCOPES[method], method).toBe('window')
      expect(UNAVAILABLE_REMOTELY.has(method), method).toBe(true)
      expect(hostAccepts(method), method).toBe(false)
      for (const session of [phone, browser, computerSession('d', 'Desk')]) {
        await expect((async () => dispatcher.invoke(session, method, []))(), `${session.kind} ${method}`).rejects.toThrow()
      }
    }
    expect(called).not.toHaveBeenCalled()
    for (const method of methods) await dispatcher.invoke(WINDOW_SESSION, method, [])
    expect(called).toHaveBeenCalledTimes(methods.length)
  })
})

describe('the assistant’s Run card', () => {
  // Its click is an Api call any session holding admin may make (a phone, a controlling computer): factory commands only read there.
  it('runs no factory command but the ones that read', async () => {
    const writes = FACTORY_COMMANDS.filter((c) => c.tier !== 'read')
    expect(writes.map((c) => c.path.join(' '))).toEqual(expect.arrayContaining(['factory approve', 'factory publish', 'factory budget', 'factory key clear', 'factory runner']))
    for (const spec of writes) expect(inProcessRefusal(spec, {}), spec.path.join(' ')).toMatch(/own window/)
    for (const spec of FACTORY_COMMANDS.filter((c) => c.tier === 'read')) expect(inProcessRefusal(spec, {}), spec.path.join(' ')).toBeUndefined()
    const send = vi.fn()
    const result = await runCli(['factory', 'approve', 'acme', '--packet', 'a'.repeat(64)], stubHost({ factory: { start: send } as never }), { confirmed: true, cwd: '.' })
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toMatch(/own window/)
    expect(send).not.toHaveBeenCalled()
  })
})

describe('gh auth switch', () => {
  const deps = (active = 'other') => {
    let now = active
    return { run: vi.fn(async (args: string[]) => void (now = args[args.length - 1])), accounts: async () => [{ login: 'owner', active: false }], active: async () => now }
  }

  it('runs only for a login gh holds, spelled exactly', async () => {
    const d = deps()
    await switchGithubAccount('owner', d)
    expect(d.run.mock.calls).toEqual([[['auth', 'switch', '--hostname', 'github.com', '--user', 'owner']]])
    for (const bad of ['Owner', 'nobody', '--help', 'owner --hostname x', '']) await expect(switchGithubAccount(bad, deps()), bad).rejects.toThrow()
    const untouched = deps()
    await expect(switchGithubAccount('nobody', untouched)).rejects.toThrow(/isn’t signed in/)
    expect(untouched.run).not.toHaveBeenCalled()
  })
})

describe('publishing from the window', () => {
  // The demo's acme-reports/1 is verified, reviewed and opted in to a made-up repository: its plan has no blockers.
  async function publishable(gh: (args: string[]) => { code: number; stdout: string; stderr: string } = () => ({ code: 0, stdout: 'https://github.com/ada-example/acme-reports/pull/3\n', stderr: '' })) {
    const root = path.join(await tempDir('foreman-factory-window-publish-'), 'demo')
    claimDemoFolder(root, true)
    await seedDemo(root, (r, dataDir) => seedScreens(r, dataDir, { flows: true, terminalShell: 'auto' }, { parts: ['factory'] }), ['factory'])
    const store = new Store(demoDataDir(root))
    await store.load()
    opened.push(store.db)
    const factory = new FactoryService({ db: () => store.db, enabled: () => true, stations: STUB_STATIONS, frozen: () => true })
    const calls: string[][] = []
    // Nothing leaves this computer: git and gh are answered here.
    const exec = vi.fn(async (command: 'git' | 'gh', args: string[]) => {
      calls.push([command, ...args])
      return command === 'git' ? { code: 0, stdout: '', stderr: '' } : gh(args)
    })
    let active = 'ada-example'
    const publishing = new FactoryPublishing({ db: () => store.db, dataDir: store.dir, exec, activeAccount: async () => active, githubEnv: async () => ({ GH_TOKEN: 't' }) })
    const parts: FactoryHostParts = { factory, factoryPublishing: publishing, factoryGitDir: (id) => appGitDir(store.dir, id) }
    const win = new FactoryWindow({
      parts: () => parts,
      state: () => ({ repos: [], workspaces: [], sessions: [], settings: { flows: true } }) as never,
      db: () => store.db,
      records: publishing,
      demo: () => false,
      changed: () => undefined,
      githubAccounts: async () => [{ login: active, active: true }],
      switchAccount: async () => undefined
    })
    const acme = factory.apps().find((a) => a.name === 'acme-reports')!
    const first = factory.orders(acme.id).find((o) => o.seq === 1)!
    const view = await win.publishView({ appId: acme.id, orderId: first.id })
    expect(view.blockers).toEqual([])
    return { win, factory, publishing, calls, acme, first, plan: view.plan!, switchTo: (login: string) => void (active = login) }
  }
  const pushes = (calls: string[][]) => calls.filter((c) => c[0] === 'git')

  it('pushes only the plan whose hash the screen showed', async () => {
    const p = await publishable()
    const stale = await p.win.act({ kind: 'publish', appId: p.acme.id, orderId: p.first.id, planHash: 'f'.repeat(64) })
    expect(stale).toEqual({ ok: false, refusal: 'plan-changed', hash: p.plan.hash, message: expect.stringContaining('plan has changed') })
    expect(p.calls).toEqual([])
    p.switchTo('someone-else')
    expect(await p.win.act({ kind: 'publish', appId: p.acme.id, orderId: p.first.id, planHash: p.plan.hash })).toMatchObject({ ok: false, refusal: 'gh-account' })
    expect(p.calls).toEqual([])
    p.switchTo('ada-example')
    expect(await p.win.act({ kind: 'publish', appId: p.acme.id, orderId: p.first.id, planHash: p.plan.hash })).toEqual({ ok: true, text: expect.stringContaining('draft pull request'), url: 'https://github.com/ada-example/acme-reports/pull/3' })
    expect(pushes(p.calls).map((c) => c[c.length - 1])).toEqual([`${p.plan.commit}:refs/heads/${p.plan.branch}`])
  })

  it('says the branch went out when the pull request could not be opened, not that nothing was pushed', async () => {
    const p = await publishable(() => ({ code: 1, stdout: '', stderr: 'HTTP 502' }))
    const result = await p.win.act({ kind: 'publish', appId: p.acme.id, orderId: p.first.id, planHash: p.plan.hash })
    expect(result).toEqual({ ok: false, refusal: 'pushed', message: expect.stringContaining('was pushed, but the draft pull request could not be opened') })
    expect(pushes(p.calls)).toHaveLength(1)
  })

  it('says the branch went out even when a station started while it was pushed', async () => {
    const p = await publishable(() => ({ code: 1, stdout: '', stderr: 'HTTP 502' }))
    // Not running when Push was pressed, running by the time the refusal is worded.
    vi.spyOn(p.factory, 'stationRunning').mockReturnValueOnce(false).mockReturnValue(true)
    expect(await p.win.act({ kind: 'publish', appId: p.acme.id, orderId: p.first.id, planHash: p.plan.hash })).toMatchObject({ ok: false, refusal: 'pushed' })
    expect(pushes(p.calls)).toHaveLength(1)
  })
})
