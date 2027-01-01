// The adopted-repository commands' table and tiers (docs/research/software-factory-adopt.md §2): every one of them that writes is
// admin and never an agent's, but request and refresh, which need the repository's opt-in from an agent turn. Then the handlers of
// refresh, take-over and an adopted order's CI receipt on a real service.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { factoryAdoptRunners } from '../src/cli/commands/factoryAdopt'
import { FACTORY_ADOPT_METHODS } from '../src/main/cli/factoryAdopt'
import { FACTORY_PUBLISHING_METHODS } from '../src/main/cli/factoryPublishing'
import type { CliContext } from '../src/main/cli/methods'
import { CliCodedError, tierCheck } from '../src/main/cliServer'
import { ForemanDb } from '../src/main/db'
import { FactoryService, STUB_STATIONS, type StationRunners } from '../src/main/factory'
import type { FactoryPublishing } from '../src/main/factoryPublishing'
import { appGitDir, createAppGit } from '../src/main/factoryStations/appGit'
import { profileFingerprint } from '../src/main/factoryStations/profile'
import { defaultSettings } from '../src/main/store'
import { REPO_ORDER_LINE, type FactoryApp, type FactoryOrder } from '../src/shared/factory'
import { parseRepoProfile, repoProfileToml } from '../src/shared/factoryRepoProfile'
import type { Session, Workspace } from '../src/shared/types'
import { stubHost } from './cliHost'
import { makeRepo, tempDir } from './helpers'
import { commandName } from '../src/shared/cliCommands'
import { FACTORY_ADOPT_COMMANDS } from '../src/shared/cliCommandsFactoryAdopt'

describe('factory adopt commands', () => {
  it('each has a runner', () => {
    expect(Object.keys(factoryAdoptRunners).sort()).toEqual(FACTORY_ADOPT_COMMANDS.map(commandName).sort())
  })

  it('request and refresh are open to agents, as order add is', () => {
    expect(FACTORY_ADOPT_METHODS['factory-request'].tier).toBe('act')
    expect(FACTORY_ADOPT_METHODS['factory-refresh'].tier).toBe('act')
  })

  it('the rest are admin and never the assistant’s', () => {
    for (const name of FACTORY_ADOPT_COMMANDS.map(commandName).filter((n) => n !== 'factory request' && n !== 'factory refresh')) {
      const spec = FACTORY_ADOPT_COMMANDS.find((c) => commandName(c) === name)!
      expect(spec.tier, name).toBe('admin')
      expect(spec.noAssistant, name).toBeTruthy()
      expect(FACTORY_ADOPT_METHODS[name.replace(' ', '-')].tier, name).toBe('admin')
    }
  })
})

// ---- the handlers on a real service: refresh, take-over and an adopted order's CI receipt ----

const dbs: ForemanDb[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
  vi.restoreAllMocks()
})

const OWN = readFileSync(path.join(__dirname, 'fixtures', 'factory-adopt', 'foreman.factory.toml'), 'utf8')
const PROFILE = parseRepoProfile(OWN).profile!
const sha = (c: string) => c.repeat(40)
const caller = { sessionId: 's1', turnId: 't', token: 'k' }
const tab = { id: 's1', workspaceId: 'ws1', agent: 'claude', status: 'idle', queue: [] } as unknown as Session
const ws = { id: 'ws1', repoId: 'r1', name: 'lisbon', state: 'ready' } as Workspace
const agentHost = (mayStart: boolean) => stubHost({ identifyCaller: () => ({ kind: 'turn', session: tab, ws, turnId: 't', live: true }), agentsMayStart: () => mayStart })

async function rig(order: Partial<FactoryOrder> = {}, publishing: Partial<FactoryPublishing> = {}) {
  const base = await tempDir('foreman-cli-adopt-')
  const db = new ForemanDb(path.join(base, 'foreman.db'))
  dbs.push(db)
  const source = await makeRepo({ 'README.md': 'x\n' })
  const at = new Date().toISOString()
  const app: FactoryApp = {
    id: 'a1b2c3d4', name: 'shop', folder: path.join(base, 'factory', 'repos', 'shop'), plan: { path: '', sha256: '', bytes: 0 }, target: 'web', profile: null,
    line: { name: REPO_ORDER_LINE.name, version: REPO_ORDER_LINE.version },
    source: { kind: 'repo', url: source, base: 'main', baseCommit: sha('a'), profile: { blob: db.putFactoryBlob(OWN), fingerprint: profileFingerprint(PROFILE) } },
    limitCents: 100, spentCents: 0, position: { station: 'approve', status: 'done', tries: {} }, createdAt: at, updatedAt: at
  }
  db.putFactoryApp(app, app.id, 'done', '')
  db.putFactoryOrder({
    id: 'o1', appId: app.id, seq: 1, spec: { title: 'Tags', scenarios: [{ id: 'S1', kind: 'new', text: 'x' }], paths: ['src/**'] },
    position: { station: 'pull-request', status: 'done', tries: {} }, spentCents: 0, packetCommit: sha('a'),
    baseline: { commit: sha('b'), frozen: [], scripts: '', withheld: [] }, candidateCommit: sha('c'), createdAt: at, updatedAt: at, ...order
  })
  const hangs = () => new Promise<never>(() => undefined)
  const stations: StationRunners = { app: STUB_STATIONS.app, order: { ...STUB_STATIONS.order, spec: hangs, tests: hangs, build: hangs, verify: hangs, review: hangs } }
  const factory = new FactoryService({ db: () => db, enabled: () => true, stations })
  const gitDir = appGitDir(base, app.id)
  await createAppGit(app.folder, gitDir, base).init()
  const settings = { ...defaultSettings(), flows: true }
  const host = stubHost({ state: () => ({ repos: [], workspaces: [], sessions: [], settings }), factory, factoryGitDir: () => gitDir, factoryPublishing: publishing as FactoryPublishing })
  const ctx = (extra: Partial<CliContext> = {}): CliContext => ({ request: { method: 'x' } as CliContext['request'], caller: undefined, signal: undefined, progress: () => undefined, ...extra })
  const methods = { ...FACTORY_ADOPT_METHODS, ...FACTORY_PUBLISHING_METHODS }
  const call = async <T>(method: string, params: unknown, c: CliContext = ctx()): Promise<T> => (await methods[method].handle(host, params, c)) as T
  return { db, factory, host, source, app, call, ctx }
}

const failure = async (p: Promise<unknown>): Promise<CliCodedError> => {
  try {
    await p
  } catch (err) {
    return err as CliCodedError
  }
  throw new Error('expected a failure')
}

describe('factory refresh', () => {
  it('needs the repository’s opt-in from an agent turn, and is served to a person', () => {
    expect(tierCheck('factory-refresh', 'act', { v: 2, method: 'factory-refresh', params: {}, caller }, agentHost(false))).toMatchObject({ code: 'refused', error: expect.stringContaining('Let agents start workspaces and queue messages') })
    expect(tierCheck('factory-refresh', 'act', { v: 2, method: 'factory-refresh', params: {}, caller }, agentHost(true))).toBeNull()
    expect(tierCheck('factory-refresh', 'act', { v: 2, method: 'factory-refresh', params: {} }, stubHost())).toBeNull()
  })

  it('refuses a turn started through an outside agent’s access, a running station, and an order that isn’t an adopted one’s', async () => {
    const r = await rig()
    expect(await failure(r.call('factory-refresh', { order: 'shop/1' }, r.ctx({ cap: { level: 'read' } as never })))).toMatchObject({ code: 'refused', message: expect.stringContaining('capped') })
    expect(await failure(r.call('factory-refresh', { order: 'shop' }))).toMatchObject({ code: 'refused', message: expect.stringContaining('<app>/<n>') })
    vi.spyOn(r.factory, 'stationRunning').mockReturnValue(true)
    expect(await failure(r.call('factory-refresh', { order: 'shop/1' }))).toMatchObject({ code: 'refused', message: expect.stringContaining('A station is running') })
  })

  it('says when main hasn’t moved, and keeps a changed profile for the owner to confirm', async () => {
    const r = await rig()
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: r.source, encoding: 'utf8' }).trim()
    r.db.putFactoryOrder({ ...r.db.factoryOrders(r.app.id)[0], packetCommit: head })
    expect((await r.call<{ text: string }>('factory-refresh', { order: 'shop/1' })).text).toContain('has not moved')
    const changed = repoProfileToml({ ...PROFILE, env: { CI: '2' } })
    await mkdir(path.join(r.source, '.foreman'), { recursive: true })
    await writeFile(path.join(r.source, '.foreman', 'factory.toml'), changed)
    execFileSync('git', ['add', '-A'], { cwd: r.source })
    execFileSync('git', ['commit', '-qm', 'profile'], { cwd: r.source })
    expect(await failure(r.call('factory-refresh', { order: 'shop/1' }))).toMatchObject({ code: 'refused', message: expect.stringContaining('Confirm it first') })
    expect(r.factory.profileDraft(r.app.id)).toBe(changed)
    // Nothing of the order moved.
    expect(r.db.factoryOrders(r.app.id)[0]).toMatchObject({ packetCommit: head, candidateCommit: sha('c') })
  })
})

describe('factory take-over', () => {
  it('is never an agent turn’s', () => {
    expect(tierCheck('factory-take-over', 'admin', { v: 2, method: 'factory-take-over', params: {}, caller, token: 'test-token' }, agentHost(true))).toMatchObject({ code: 'refused' })
    expect(tierCheck('factory-take-over', 'admin', { v: 2, method: 'factory-take-over', params: {}, token: 'test-token' }, stubHost())).toBeNull()
  })

  it('refuses an order with no published pull request, and takes over one that has, even after a refresh cleared the order’s record', async () => {
    const none = await rig({}, { published: () => undefined })
    expect(await failure(none.call('factory-take-over', { order: 'shop/1' }))).toMatchObject({ code: 'refused', message: expect.stringContaining('no published pull request') })
    const url = 'https://github.com/acme/shop/pull/7'
    const r = await rig({}, { published: () => ({ head: sha('c'), planHash: 'h', at: '', url }) })
    expect((await r.call<{ text: string }>('factory-take-over', { order: 'shop/1' })).text).toContain(url)
    expect(r.db.factoryOrders(r.app.id)[0]).toMatchObject({ discarded: true, reopenWhen: 'Taken over by hand.' })
    expect(await failure(r.call('factory-take-over', { order: 'shop/1' }))).toMatchObject({ code: 'refused', message: expect.stringContaining('already') })
  })
})

describe('factory ci-receipt on an adopted repository', () => {
  const receipt = { url: 'https://github.com/acme/shop/pull/7', state: 'MERGED', head: sha('c'), mergeSha: sha('d'), runs: [{ id: 1, job: 'Types and design system', conclusion: 'success' }, { id: 2, job: 'Tests and build', conclusion: 'skipped' }] }
  const receipts = (r: Awaited<ReturnType<typeof rig>>) => r.db.factoryEvents(r.app.id, { orderId: 'o1' }).filter((e) => e.kind === 'ci-receipt')

  it('is a read anyone may make, and says for each required check whether it passed or was not run', async () => {
    expect(tierCheck('factory-ci-receipt', 'read', { v: 2, method: 'factory-ci-receipt', caller } as never, agentHost(false))).toBeNull()
    const r = await rig({}, { ciReceipt: async () => receipt as never })
    const text = (await r.call<{ text: string }>('factory-ci-receipt', { order: 'shop/1' })).text
    expect(text).toMatch(/passed\s+Types and design system/)
    expect(text).toMatch(/not run\s+Tests and build/)
    expect(receipts(r)).toHaveLength(1)
    // The same answer again records nothing new.
    await r.call('factory-ci-receipt', { order: 'shop/1' })
    expect(receipts(r)).toHaveLength(1)
  })

  it('records nothing for an agent turn, capped or not: a dependent order waits for a person’s read', async () => {
    const r = await rig({}, { ciReceipt: async () => receipt as never })
    await r.call('factory-ci-receipt', { order: 'shop/1' }, r.ctx({ caller }))
    await r.call('factory-ci-receipt', { order: 'shop/1' }, r.ctx({ cap: { level: 'read' } as never }))
    expect(receipts(r)).toEqual([])
  })
})
