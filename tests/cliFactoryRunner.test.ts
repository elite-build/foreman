// `foreman factory runner` (decision 2026-12-24): the table, the tiers (setting a runner is admin and never an agent's), the methods on a
// real service and database, the pin that holds a runner until a station ends, and the one gate keyed by runner.
import path from 'node:path'
import { writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { factoryRunners } from '../src/cli/commands/factory'
import { factoryRunnerRunners } from '../src/cli/commands/factoryRunner'
import { renderCommandHelp } from '../src/cli/help'
import { FACTORY_METHODS } from '../src/main/cli/factory'
import { FACTORY_RUNNER_METHODS } from '../src/main/cli/factoryRunner'
import type { CliContext } from '../src/main/cli/methods'
import { CliCodedError, tierCheck } from '../src/main/cliServer'
import { ForemanDb } from '../src/main/db'
import { FactoryService } from '../src/main/factory'
import { FactoryRunners, type RunnerChecks } from '../src/main/factoryRunners'
import { defaultSettings } from '../src/main/store'
import type { FactoryNewResult, FactoryRunnerResult } from '../src/shared/cli/factory'
import { COMMANDS, commandName, findCommand } from '../src/shared/cliCommands'
import { FACTORY_RUNNER_COMMANDS } from '../src/shared/cliCommandsFactoryRunner'
import { NO_SANDBOX_NOTICE } from '../src/shared/factoryRunner'
import { stubHost } from './cliHost'
import { tempDir } from './helpers'

const dbs: ForemanDb[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
})

const ctxOf = (): CliContext => ({ request: { method: 'x' } as CliContext['request'], caller: undefined, signal: undefined, progress: () => undefined })

async function rig(over: { platform?: string; wslOk?: boolean; hostOk?: boolean } = {}) {
  const base = await tempDir('foreman-cli-factory-runner-')
  const db = new ForemanDb(path.join(base, 'foreman.db'))
  dbs.push(db)
  const factory = new FactoryService({ db: () => db, enabled: () => true })
  const checks: RunnerChecks = {
    host: async () => [{ name: 'claude', status: over.hostOk === false ? 'problem' : 'ok', detail: 'x' }],
    wsl: async () => [{ name: 'distro', status: over.wslOk ? 'ok' : 'problem', detail: 'no foreman-factory distro' }],
    setupWsl: async () => [{ name: 'create the distro', status: 'ok', detail: 'done' }],
    setupHost: async () => []
  }
  const sandbox = { ready: async () => null, doctor: async () => [], isDemo: false }
  const runners = new FactoryRunners({ db: () => db, sandbox, checks, platform: over.platform ?? 'win32' })
  const settings = { ...defaultSettings(), flows: true }
  const host = stubHost({ state: () => ({ repos: [], workspaces: [], sessions: [], settings }), factory, factoryRunners: runners })
  const plan = path.join(base, 'plan.md')
  await writeFile(plan, '# Acme\n\nSay hello.\n')
  const call = async <T>(method: string, params?: unknown): Promise<T> => (await FACTORY_RUNNER_METHODS[method].handle(host, params, ctxOf())) as T
  const create = (name = 'acme') => FACTORY_METHODS['factory-new'].handle(host, { folder: path.join(base, name), plan }, ctxOf()) as Promise<FactoryNewResult>
  return { base, db, factory, runners, host, call, create }
}

const failure = async (p: Promise<unknown>): Promise<CliCodedError> => {
  try {
    await p
  } catch (err) {
    return err as CliCodedError
  }
  throw new Error('expected a failure')
}

describe('the runner command table', () => {
  it('declares runner and runner wsl-setup, with help, examples that parse and a runner for each', () => {
    expect(FACTORY_RUNNER_COMMANDS.map(commandName)).toEqual(['factory runner', 'factory runner wsl-setup'])
    for (const spec of FACTORY_RUNNER_COMMANDS) {
      const name = commandName(spec)
      expect(COMMANDS, name).toContain(spec)
      const help = renderCommandHelp(spec)
      for (const option of Object.keys(spec.options)) expect(help, `${name} --${option}`).toContain(`--${option}`)
      for (const example of spec.examples ?? []) expect(findCommand(example.split(' ').slice(1), COMMANDS), example).toMatchObject({ spec })
    }
    expect(Object.keys(factoryRunnerRunners).sort()).toEqual(['factory runner', 'factory runner wsl-setup'])
    for (const name of Object.keys(factoryRunnerRunners)) expect(factoryRunners[name], name).toBeTypeOf('function')
  })

  it('makes setting a runner and the WSL setup admin and never an assistant’s; showing is a read', () => {
    expect(Object.fromEntries(Object.entries(FACTORY_RUNNER_METHODS).map(([m, d]) => [m, d.tier]))).toEqual({ 'factory-runner': 'read', 'factory-runner-set': 'admin', 'factory-runner-wsl-setup': 'admin' })
    expect(FACTORY_RUNNER_COMMANDS.every((c) => c.tier === 'admin' && c.noAssistant)).toBe(true)
    const caller = { sessionId: 's1', turnId: 't', token: 'k' }
    for (const method of ['factory-runner-set', 'factory-runner-wsl-setup']) {
      expect(tierCheck(method, 'admin', { v: 2, method, caller, token: 'whatever' } as never, stubHost({ cliToken: () => 'whatever' })), method).toMatchObject({ code: 'refused' })
    }
    expect(tierCheck('factory-runner', 'read', { v: 2, method: 'factory-runner', caller } as never, stubHost())).toBeNull()
  })

  it('says in plain words what host means', () => {
    expect(renderCommandHelp(FACTORY_RUNNER_COMMANDS[0])).toContain('no sealing at all')
    expect(NO_SANDBOX_NOTICE).toContain('not sealed')
  })
})

describe('the runner methods', () => {
  it('starts on docker, and shows the default and each app', async () => {
    const r = await rig()
    await r.create()
    const out = await r.call<FactoryRunnerResult>('factory-runner')
    expect(out.default).toBe('docker')
    expect(out.apps).toEqual([{ app: 'acme', runner: 'docker', own: false }])
    expect((await r.call<FactoryRunnerResult>('factory-runner', { app: 'acme' })).text).toBe('acme: docker (the default)')
  })

  it('refuses host without --i-accept-no-sandbox, and says what it means', async () => {
    const r = await rig()
    await r.create()
    const err = await failure(r.call('factory-runner-set', { app: 'acme', runner: 'host' }))
    expect(err.code).toBe('invalid')
    expect(err.message).toContain('--i-accept-no-sandbox')
    expect(err.hint).toContain('not sealed')
    expect(r.factory.runnerOf(r.factory.apps()[0].id)).toBe('docker')
  })

  it('sets host with the flag, records runner-set, and the plain notice is in the reply', async () => {
    const r = await rig()
    const created = await r.create()
    const out = await r.call<FactoryRunnerResult>('factory-runner-set', { app: 'acme', runner: 'host', acceptNoSandbox: true })
    expect(out.text).toContain('acme now runs on host.')
    expect(out.text).toContain('not sealed')
    expect(out.apps).toEqual([{ app: 'acme', runner: 'host', own: true }])
    const events = r.db.factoryEvents(created.app.id).filter((e) => e.kind === 'runner-set')
    expect(events.map((e) => e.data)).toEqual([{ runner: 'host', from: 'docker', scope: 'app' }])
  })

  it('sets the default for apps without a setting of their own, and leaves the others', async () => {
    const r = await rig()
    await r.create('acme')
    await r.create('beta')
    await r.call('factory-runner-set', { app: 'beta', runner: 'host', acceptNoSandbox: true })
    await r.call('factory-runner-set', { runner: 'host', acceptNoSandbox: true })
    const out = await r.call<FactoryRunnerResult>('factory-runner')
    expect(out.default).toBe('host')
    expect(out.apps.map((a) => [a.app, a.runner, a.own]).sort()).toEqual([['acme', 'host', false], ['beta', 'host', true]])
    await r.call('factory-runner-set', { runner: 'docker' })
    expect((await r.call<FactoryRunnerResult>('factory-runner')).apps.map((a) => [a.app, a.runner]).sort()).toEqual([['acme', 'docker'], ['beta', 'host']])
  })

  it('refuses wsl until the distro is set up, and off Windows', async () => {
    const r = await rig()
    await r.create()
    const err = await failure(r.call('factory-runner-set', { app: 'acme', runner: 'wsl' }))
    expect(err.code).toBe('refused')
    expect(err.message).toContain('isn’t set up')
    expect(err.hint).toContain('wsl-setup')
    const ok = await rig({ wslOk: true })
    await ok.create()
    expect((await ok.call<FactoryRunnerResult>('factory-runner-set', { app: 'acme', runner: 'wsl' })).apps[0].runner).toBe('wsl')
    const mac = await rig({ platform: 'darwin', wslOk: true })
    await mac.create()
    expect((await failure(mac.call('factory-runner-set', { app: 'acme', runner: 'wsl' }))).message).toContain('needs Windows')
    expect((await failure(mac.call('factory-runner-wsl-setup'))).message).toContain('needs Windows')
    // host means this computer on macOS and Linux
    expect((await mac.call<FactoryRunnerResult>('factory-runner-set', { app: 'acme', runner: 'host', acceptNoSandbox: true })).apps[0].runner).toBe('host')
  })

  it('rejects a word that is not a runner', async () => {
    const r = await rig()
    await r.create()
    expect((await failure(r.call('factory-runner-set', { app: 'acme', runner: 'podman' }))).code).toBe('invalid')
  })
})

describe('the runner gate and pin', () => {
  it('keeps the pinned runner until the station ends, then uses the new setting', async () => {
    const r = await rig()
    const created = await r.create()
    const id = created.app.id
    expect(r.runners.pin(id)).toBe('docker')
    await r.factory.setRunner(id, 'host')
    expect(r.runners.of(id)).toBe('host')
    expect(r.runners.stationRunner(id)).toBe('docker')
    r.runners.unpin(id)
    expect(r.runners.stationRunner(id)).toBe('host')
  })

  it('has one gate keyed by runner: docker asks the sandbox, host and wsl need their own doctor pass', async () => {
    const r = await rig({ wslOk: true })
    const id = (await r.create()).app.id
    expect(await r.runners.ready(id)).toBeNull()
    await r.factory.setRunner(id, 'host')
    expect(await r.runners.ready(id)).toContain('has not run yet for the host runner')
    await r.runners.doctor('host')
    expect(await r.runners.ready(id)).toBeNull()
    const bad = await rig({ hostOk: false })
    const bid = (await bad.create()).app.id
    await bad.factory.setRunner(bid, 'host')
    await bad.runners.doctor('host')
    expect(await bad.runners.ready(bid)).toContain('found: claude: x')
  })
})

describe('the gate, keyed by runner both ways', () => {
  const runnersWith = (sandboxReady: string | null, settings: Record<string, unknown>) =>
    new FactoryRunners({
      db: () => ({ factorySetting: (k: string) => settings[k] }) as unknown as ForemanDb,
      sandbox: { ready: async () => sandboxReady, doctor: async () => [], isDemo: false },
      checks: { host: async () => [], wsl: async () => [{ name: 'distro', status: 'problem', detail: 'none' }], setupWsl: async () => [], setupHost: async () => [] },
      platform: 'win32'
    })

  it('a host doctor pass does not unlock a docker app, and a docker pass does not unlock host or wsl', async () => {
    const held = runnersWith('the sandbox doctor has not passed', { 'runner:d': 'docker', 'runner:h': 'host', 'runner:w': 'wsl' })
    await held.doctor('host')
    expect(await held.ready('h')).toBeNull()
    expect(await held.ready('d')).toBe('the sandbox doctor has not passed')
    // an app with no setting of its own, and an unreadable one, are docker
    expect(await held.ready('none')).toBe('the sandbox doctor has not passed')
    const open = runnersWith(null, { 'runner:h': 'host', 'runner:w': 'wsl', 'runner:x': 'podman' })
    expect(await open.ready('x')).toBeNull()
    expect(open.of('x')).toBe('docker')
    expect(await open.ready('h')).toContain('has not run yet for the host runner')
    await open.doctor('wsl')
    expect(await open.ready('w')).toContain('found: distro: none')
  })
})

describe('who may set a runner', () => {
  it('refuses a call with a turn token, and a call without the launch token, and serves only the command that holds it', () => {
    const host = stubHost({ cliToken: () => 'the-token' })
    const turn = { sessionId: 's1', turnId: 't', token: 'k' }
    const set = (request: Record<string, unknown>) => tierCheck('factory-runner-set', 'admin', { v: 2, method: 'factory-runner-set', ...request } as never, host)
    expect(set({ caller: turn, token: 'the-token' })).toMatchObject({ code: 'refused' })
    expect(set({})).toMatchObject({ code: 'refused' })
    expect(set({ token: 'not-it' })).toMatchObject({ code: 'refused' })
    // Version 1 never had the method, so it is refused there too.
    expect(tierCheck('factory-runner-set', 'admin', { method: 'factory-runner-set' } as never, host)).toMatchObject({ code: 'refused' })
    // The token alone is what passes: any process of the owner that can read the data folder (a host agent included) holds it.
    expect(set({ token: 'the-token' })).toBeNull()
  })
})
