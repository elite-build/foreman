// The station registry and kit the software factory's wave-1 slices build against (src/main/factoryStations/,
// docs/research/software-factory-impl-2.md §2.4–2.5): the stubs behave as month 1, the kit's seams answer, the migration's
// tables work and the pinned models are priced.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, stat, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { ForemanDb, SCHEMA_VERSION } from '../src/main/db'
import { FactoryService, STATION_WRITES, type StationContext } from '../src/main/factory'
import { PRICES } from '../src/main/factoryProxy/proxy'
import { makeStations } from '../src/main/factoryStations'
import { appGitDir } from '../src/main/factoryStations/appGit'
import { FACTORY_MODELS, HALTED_SETTING, STALE_SCRATCH_MS, createStationKit, publishingSetting, type StationKit } from '../src/main/factoryStations/kit'
import { ORDER_LINE, type FactoryApp, type FactoryOrder, type OrderStation } from '../src/shared/factory'
import { WEB_PROFILE, type TargetProfile } from '../src/shared/factoryProfiles'
import { judgeResidual } from '../src/main/factoryJudge'
import { ProfileUnavailable } from '../src/main/factoryStations/profile'
import { makeRepo, tempDir, waitFor } from './helpers'

const opened: ForemanDb[] = []
afterEach(() => {
  for (const db of opened.splice(0)) {
    try {
      db.close()
    } catch {
      // closed by the test
    }
  }
})

async function kitRig() {
  const dir = await tempDir('foreman-factory-stations-')
  const db = new ForemanDb(path.join(dir, 'foreman.db'))
  opened.push(db)
  const kit = createStationKit({ db: () => db, cli: {} as never, sandbox: {} as never, egress: {} as never, secrets: {} as never, dataDir: dir, demo: () => false })
  return { dir, db, kit }
}

const app = (over: Partial<FactoryApp> = {}): FactoryApp =>
  ({ id: 'a1b2c3d4-0000-0000-0000-000000000000', name: 'acme', folder: '/x', target: 'web', profile: null, line: { name: 'default', version: 1 }, limitCents: 2500, spentCents: 0, ...over }) as FactoryApp
const ctxOf = (over: Partial<StationContext> = {}): StationContext => ({ app: app(), signal: new AbortController().signal, attempt: 1, recovered: false, ...over })

describe('makeStations', () => {
  it('gives every station of both lines a runner, and nothing else', async () => {
    const { kit } = await kitRig()
    const stations = makeStations(kit)
    expect(Object.keys(stations.app).sort()).toEqual(['baseline', 'copy', 'profile', 'setup', 'shape'])
    expect(Object.keys(stations.order).sort()).toEqual(['build', 'pull-request', 'review', 'spec', 'tests', 'verify'])
    // They are exactly the order's stations that are not a person's.
    expect(ORDER_LINE.stations.filter((s) => ORDER_LINE.who[s] !== 'person').sort()).toEqual(Object.keys(stations.order).sort())
  })

  it('wires every real station: none of them passes what it was never given', async () => {
    const { kit } = await kitRig()
    const stations = makeStations(kit)
    const bare = ctxOf({ order: { id: 'o1', seq: 1, appId: 'a1', spec: { title: 'T', scenarios: [] }, position: { status: 'running', station: 'spec', tries: {} } } as unknown as FactoryOrder })
    const results: [string, string][] = []
    for (const [name, run] of Object.entries(stations.app)) results.push([`app.${name}`, (await run(ctxOf())).outcome])
    for (const [name, run] of Object.entries(stations.order)) results.push([`order.${name}`, (await run(bare)).outcome])
    // Not one of them is the month-1 stub: with no plan, no shape, no pin, no baseline, no candidate and no verified commit, each holds or fails.
    for (const [name, outcome] of results) expect(['hold', 'fail'], name).toContain(outcome)
    expect(results).toHaveLength(11)
    // And without an order the order stations fail, as the stubs never did.
    for (const [name, run] of Object.entries(stations.order)) expect((await run(ctxOf())).outcome, name).toBe('fail')
  })

  it('holds a station whose app is pinned to a profile version this build lacks, whichever station asked', async () => {
    const { kit } = await kitRig()
    const stations = makeStations(kit)
    const pinned = app({ profile: { name: 'web', version: 1, fingerprint: 'x' } })
    const shape = { files: { spec: 'a', features: 'b', target: 'c', changes: 'd' }, questions: [], planCoverage: [] }
    const res = await stations.app.setup(ctxOf({ app: { ...pinned, shape } as FactoryApp }))
    expect(res).toMatchObject({ outcome: 'hold', reason: expect.stringContaining('version 1'), reopenWhen: expect.any(String) })
    const order = { id: 'o1', seq: 1, spec: { title: 'T', scenarios: [{ id: 'S1', kind: 'new', text: 't' }] }, packetCommit: 'a'.repeat(40) } as unknown as FactoryOrder
    expect(await stations.order.tests(ctxOf({ app: pinned, order }))).toMatchObject({ outcome: 'hold' })
  })

  it('runs a whole app line and one work order end to end on the real stations, ending done with the verified commit the reviewed one', async () => {
    const root = await tempDir('foreman-factory-e2e-')
    const dataDir = path.join(root, 'data')
    await mkdir(dataDir)
    const db = new ForemanDb(path.join(dataDir, 'foreman.db'))
    opened.push(db)
    const appFolder = path.join(root, 'acme')
    const profile: TargetProfile = { ...WEB_PROFILE, install: 'INSTALL', checks: [{ name: 'types', command: 'CHECK-types' }], realInterface: null, acceptance: { dir: 'acceptance', command: 'ACCEPT', results: 'vitest-json' as const } }
    const write = async (dir: string, files: Record<string, string>) => {
      for (const [name, text] of Object.entries(files)) {
        await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
        await writeFile(path.join(dir, name), text)
      }
    }
    const calls: string[] = []
    // The fake agent writes what each persona would: the four Shape files, the spec, the tests and variations, the app code. The reviewer finds nothing.
    const agent: StationKit['agent'] = {
      async run(a) {
        calls.push(a.station)
        const dir = a.box.app.folder
        const seq = a.box.order?.seq ?? 1
        if (a.station === 'shape') {
          await write(dir, {
            'factory/spec.md': '# Acme\n\nThe greeting says hello to the person.\n',
            'factory/features.md': '## WO-1: Greeting\n- S1 [new] The page says hello\n',
            'factory/target.md': 'Target: web\n\nA browser app is enough.\n',
            'factory/changes.md': '## Changes\nNothing dropped.\n\n## Questions\n### Q1: Keep it in the browser?\nRecommended: Yes\n\nEstimate: 400 turns\n'
          })
        } else if (a.station === 'spec') {
          await write(dir, { [`factory/orders/${seq}/spec.md`]: '# Greeting\n\nThe page says hello.\n', [`factory/orders/${seq}/scenarios.md`]: '- S1 [new] The page says hello\n' })
        } else if (a.station === 'tests') {
          const d = `acceptance/orders/${seq}`
          await write(dir, {
            [`${d}/S1.test.ts`]: '// S1: the page says hello\n',
            [`${d}/.withheld/S1.v1.test.ts`]: '// S1 variation 1\n',
            [`${d}/.withheld/S1.v2.test.ts`]: '// S1 variation 2\n'
          })
        } else if (a.station === 'build') {
          await write(dir, { 'src/greeting.ts': "export const greeting = () => 'hello'\n" })
        } else if (a.station === 'review') {
          return { stop: 'done', turns: 2, finalText: 'Looks right.\n```json\n{ "findings": [ { "severity": "info", "text": "Fine." } ] }\n```\n' }
        }
        return { stop: 'done', turns: 2, finalText: 'done' }
      }
    }
    // The fake box runs no container: it answers each command the stations send, and reads the scratch copy it is given.
    // The acceptance tests are red until the app has src/greeting.ts.
    const boxRuns: string[] = []
    const box: StationKit['box'] = {
      async run(r) {
        const cmd = r.command[2] ?? ''
        boxRuns.push(`${r.station}:${cmd}`)
        if (!cmd.startsWith('ACCEPT')) return { code: 0, stdout: '', stderr: '', timedOut: false, aborted: false }
        const built = await stat(path.join(r.folder as string, 'src/greeting.ts')).then(() => true, () => false)
        // The tests are in the judge's own folder; the app's copy holds none (it is built from the commit, which has no acceptance run's files).
        expect(r.judge).toBeDefined()
        const dir = path.join(r.judge!.folder, 'acceptance/orders/1')
        const names = (await readdir(dir)).filter((n) => n.endsWith('.test.ts'))
        const testResults = names.map((n) => ({
          name: `/work/acceptance/orders/1/${n}`,
          status: built ? 'passed' : 'failed',
          assertionResults: [{ ancestorTitles: [], title: 'S1: the page says hello', status: built ? 'passed' : 'failed', failureMessages: built ? [] : ['AssertionError: expected undefined to be "hello"'] }]
        }))
        const failed = built ? 0 : names.length
        return { code: built ? 0 : 1, stdout: JSON.stringify({ numTotalTests: names.length, numFailedTests: failed, success: built, testResults }), stderr: '', timedOut: false, aborted: false }
      }
    }
    const real = createStationKit({ db: () => db, cli: {} as never, sandbox: {} as never, egress: {} as never, secrets: {} as never, dataDir, demo: () => false })
    const kit: StationKit = {
      ...real,
      agent,
      box,
      profile: () => profile,
      starter: () => [
        { path: 'package.json', text: '{ "name": "acme", "scripts": { "test": "vitest run" } }\n' },
        { path: 'src/index.ts', text: 'export {}\n' },
        { path: 'acceptance/harness/setup.ts', text: 'export {}\n' }
      ]
    }
    const svc = new FactoryService({ db: () => db, enabled: () => true, stations: makeStations(kit) })
    const plan = path.join(root, 'plan.md')
    await writeFile(plan, '# Acme\n\n## Features\n- **Greeting** - says hello\n')
    const created = await svc.create({ folder: appFolder, plan })
    await waitFor(() => expect(svc.app(created.id)?.position.status, JSON.stringify(svc.events(created.id, null).slice(-2))).toBe('waiting'), { timeout: 20_000 })
    await svc.answer(created.id, { acceptRecommended: true })
    await svc.approve({ appId: created.id }, svc.appPacket(created.id).hash)
    await waitFor(() => expect(svc.orders(created.id)[0]?.position, JSON.stringify(svc.events(created.id, null).slice(-2))).toMatchObject({ status: 'waiting', station: 'approve' }), { timeout: 20_000 })
    const order = svc.orders(created.id)[0]
    await svc.approve({ appId: created.id, orderId: order.id }, svc.orderPacket(order.id).hash)
    await waitFor(() => expect(svc.orders(created.id)[0].position.status, JSON.stringify(svc.events(created.id, order.id).slice(-3))).toBe('done'), { timeout: 60_000 })

    const done = svc.orders(created.id)[0]
    expect(done.verifiedCommit).toMatch(/^[0-9a-f]{40}$/)
    expect(done.reviewedCommit).toBe(done.verifiedCommit)
    expect(done.candidateCommit).toBe(done.verifiedCommit)
    expect(done.baseline?.withheld.map((w) => w.id).sort()).toEqual(['S1.v1', 'S1.v2'])
    // Foreman made every commit, and the withheld variations are in no commit and not in the folder.
    const gd = appGitDir(dataDir, created.id)
    expect(existsSync(path.join(appFolder, '.git'))).toBe(false)
    const log = execFileSync('git', [`--git-dir=${gd}`, 'log', '--format=%an|%s'], { cwd: appFolder, encoding: 'utf8' }).trim().split('\n')
    expect(log.every((l) => l.startsWith('Foreman Factory|'))).toBe(true)
    expect((await readdir(path.join(appFolder, 'acceptance/orders/1'), { recursive: true })).join('/')).not.toContain('.withheld')
    expect(execFileSync('git', [`--git-dir=${gd}`, 'ls-tree', '-r', '--name-only', done.verifiedCommit as string], { cwd: appFolder, encoding: 'utf8' })).not.toMatch(/S1\.v\d/)
    // Every station ran for real, in order, and the pull request is a dry run for the verified commit.
    expect(calls).toEqual(['shape', 'spec', 'tests', 'build', 'review'])
    expect(boxRuns.some((r) => r.startsWith('verify:ACCEPT'))).toBe(true)
    expect(done.publish).toMatchObject({ dryRun: true })
    const pass = (station: string) => svc.events(created.id, order.id).filter((e) => e.kind === 'pass' && e.data.station === station).pop()
    expect(pass('verify')?.data.commit).toBe(done.verifiedCommit)
    expect(pass('review')?.data.commit).toBe(done.verifiedCommit)
    expect(pass('verify')?.data.notVerified).toEqual([...WEB_PROFILE.notVerified, ...judgeResidual('web')])
    expect(svc.app(created.id)?.position.status).toBe('done')
  }, 90_000)
})

describe('the writes each station may make', () => {
  it('is one table: Shape its shape and Setup its setup; Spec’s files, Tests’ baseline, Build’s candidate, Pull request’s publish', () => {
    expect(STATION_WRITES).toEqual({
      app: { shape: ['shape'], setup: ['setup'] },
      order: { spec: ['files', 'dependencies', 'packetCommit'], tests: ['baseline'], build: ['candidateCommit'], 'pull-request': ['publish'], rebase: ['packetCommit', 'baseline', 'candidateCommit'] }
    })
    const stations: readonly string[] = ORDER_LINE.stations
    // `rebase` is Refresh's event, not a station.
    for (const station of Object.keys(STATION_WRITES.order).filter((s) => s !== 'rebase')) expect(stations).toContain(station as OrderStation)
  })
})

describe('the pinned models', () => {
  it('are one per model station, and every one is priced (so API mode can meter it)', () => {
    expect(FACTORY_MODELS).toEqual({ shape: 'claude-opus-5-5', spec: 'claude-sonnet-5-5', tests: 'claude-sonnet-5-5', build: 'claude-sonnet-5-5', review: 'claude-opus-5-5' })
    for (const model of Object.values(FACTORY_MODELS)) expect(Object.keys(PRICES), model).toContain(model)
  })
})

describe('the migration', () => {
  it('adds the factory’s blobs and settings, and nothing in them is read by an agent', async () => {
    const { db } = await kitRig()
    const tables = (db.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'factory_%' ORDER BY name").all() as { name: string }[]).map((t) => t.name)
    expect(tables).toEqual(['factory_apps', 'factory_blobs', 'factory_events', 'factory_orders', 'factory_settings'])
    expect((db.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION)
    const cols = (t: string) => (db.db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name)
    expect(cols('factory_blobs')).toEqual(['sha256', 'text', 'bytes', 'created_at'])
    expect(cols('factory_settings')).toEqual(['key', 'json', 'updated_at'])
  })

  it('upgrades a database from before it: the tables appear, and what was there stays', async () => {
    const dir = await tempDir('foreman-factory-upgrade-')
    const file = path.join(dir, 'foreman.db')
    const fresh = new ForemanDb(file)
    fresh.putFactoryBlob('kept')
    fresh.appendFactoryEvent({ appId: 'a1', orderId: null, kind: 'app-created', data: { folder: '/x' }, at: '2026-12-23T00:00:00.000Z' })
    fresh.db.exec('DROP TABLE factory_settings; DROP TABLE factory_blobs;')
    fresh.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`)
    fresh.close()
    const upgraded = new ForemanDb(file)
    opened.push(upgraded)
    expect((upgraded.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION)
    // The month-1 records stay, and stay append-only.
    expect(upgraded.factoryEvents('a1').map((e) => [e.kind, e.data])).toEqual([['app-created', { folder: '/x' }]])
    expect(() => upgraded.db.exec("UPDATE factory_events SET kind = 'x'")).toThrow(/append-only/)
    expect(() => upgraded.db.exec('DELETE FROM factory_events')).toThrow(/append-only/)
    expect(upgraded.factoryBlob(createHash('sha256').update('kept').digest('hex'))).toBeUndefined()
    upgraded.putFactoryBlob('again')
    expect(upgraded.factoryBlob(createHash('sha256').update('again').digest('hex'))).toBe('again')
    upgraded.putFactorySetting('k', { a: 1 })
    expect(upgraded.factorySetting('k')).toEqual({ a: 1 })
  })

  it('keeps blobs by the sha256 of their UTF-8 text, once, with their size in bytes', async () => {
    const { db } = await kitRig()
    const text = 'héllo — 世界'
    const sha = db.putFactoryBlob(text)
    expect(sha).toBe(createHash('sha256').update(text, 'utf8').digest('hex'))
    expect(db.putFactoryBlob(text)).toBe(sha)
    expect(db.factoryBlob(sha)).toBe(text)
    expect(db.factoryBlob('0'.repeat(64))).toBeUndefined()
    expect(db.db.prepare('SELECT COUNT(*) AS n, bytes FROM factory_blobs').get()).toEqual({ n: 1, bytes: Buffer.byteLength(text, 'utf8') })
    expect(db.putFactoryBlob('')).toBe(createHash('sha256').update('').digest('hex'))
    expect(db.factoryBlob(db.putFactoryBlob(''))).toBe('')
  })

  it('keeps settings by key, replacing the value, and reads a missing one as undefined', async () => {
    const { db } = await kitRig()
    expect(db.factorySetting('halted')).toBeUndefined()
    db.putFactorySetting('halted', { reason: 'a' })
    db.putFactorySetting('halted', { reason: 'b' })
    expect(db.factorySetting('halted')).toEqual({ reason: 'b' })
    expect(db.db.prepare('SELECT COUNT(*) AS n FROM factory_settings').get()).toEqual({ n: 1 })
  })
})

describe('createStationKit', () => {
  it('keeps blobs, reads the plan and answers the clock', async () => {
    const { kit, db } = await kitRig()
    const sha = kit.blobs.put('a spec')
    expect(kit.blobs.get(sha)).toBe('a spec')
    expect(kit.blobs.get('f'.repeat(64))).toBeUndefined()
    expect(kit.planText('nope')).toBe('')
    expect(Math.abs(kit.now() - Date.now())).toBeLessThan(5000)
    expect(db.factoryBlob(sha)).toBe('a spec')
  })

  it('removes the scratch folders a run that never ended left behind, by age, the first time it makes one', async () => {
    const { kit, dir } = await kitRig()
    const root = path.join(dir, 'factory-scratch')
    for (const name of ['old-verify-1', 'new-verify-2']) await mkdir(path.join(root, name, 'tree', 'node_modules'), { recursive: true })
    const old = new Date(Date.now() - STALE_SCRATCH_MS - 60_000)
    await utimes(path.join(root, 'old-verify-1'), old, old)
    const made = await kit.scratch('a1', 'verify-3')
    expect((await readdir(root)).sort()).toEqual(['new-verify-2', path.basename(made.dir)].sort())
    await made.dispose()
  })

  it('says whether the factory is halted, and why, from its settings', async () => {
    const { kit, db } = await kitRig()
    expect(kit.halted()).toBeNull()
    db.putFactorySetting(HALTED_SETTING, { reason: 'Maintenance.' })
    expect(kit.halted()).toBe('Maintenance.')
    db.putFactorySetting(HALTED_SETTING, {})
    expect(kit.halted()).toBe('')
    // The db has no delete: `unhalt` stores null, which is not halted (and must not throw).
    db.putFactorySetting(HALTED_SETTING, null)
    expect(kit.halted()).toBeNull()
  })

  it('reads an app’s publishing opt-in from its settings: the repository and account a plan is made for, and no armed flag', async () => {
    const { kit, db } = await kitRig()
    expect(kit.publishing('a1')).toEqual({})
    db.putFactorySetting(publishingSetting('a1'), { repo: 'acme/widgets', account: 'octo', armed: true })
    expect(kit.publishing('a1')).toEqual({ repo: 'acme/widgets', account: 'octo' })
    db.putFactorySetting(publishingSetting('a1'), { repo: 'acme/widgets', account: 'octo' })
    expect(kit.publishing('a1')).toEqual({ repo: 'acme/widgets', account: 'octo' })
    expect(kit.publishing('other')).toEqual({})
  })

  it('gives the app’s profile, the web one for an app with none pinned', async () => {
    const { kit } = await kitRig()
    expect(kit.profile(app())).toBe(WEB_PROFILE)
    expect(kit.profile(app({ target: 'auto' }))).toBe(WEB_PROFILE)
    expect(kit.profile(app({ profile: { name: 'web', version: WEB_PROFILE.version, fingerprint: 'x' } }))).toBe(WEB_PROFILE)
    expect(kit.profile(app({ target: 'electron' })).name).toBe('electron')
  })

  it('resolves the profile an app pinned exactly, and refuses a version this build lacks rather than running another', async () => {
    const { kit } = await kitRig()
    expect(() => kit.profile(app({ profile: { name: 'web', version: 1, fingerprint: 'x' } }))).toThrow(ProfileUnavailable)
    expect(() => kit.profile(app({ profile: { name: 'web', version: 1, fingerprint: 'x' } }))).toThrow(/version 1.*only has v2/)
    expect(() => kit.profile(app({ profile: { name: 'ruby', version: 1, fingerprint: 'x' } }))).toThrow(/no such profile/)
  })

  it('reads the factory’s events, an order’s or the app line’s, and writes none', async () => {
    const { kit, db } = await kitRig()
    const add = (orderId: string | null, kind: 'start' | 'pass') => db.appendFactoryEvent({ appId: 'a1', orderId, kind, data: { station: 'verify' }, at: '2026-12-23T00:00:00.000Z' })
    add(null, 'start')
    add('o1', 'pass')
    add('o2', 'pass')
    expect(kit.events('a1', 'o1').map((x) => [x.orderId, x.kind])).toEqual([['o1', 'pass']])
    expect(kit.events('a1', null).map((x) => x.kind)).toEqual(['start'])
    expect(kit.events('other', 'o1')).toEqual([])
  })

  it('confines an export and a mirror to the factory’s data folder', async () => {
    const { kit, dir } = await kitRig()
    const folder = await tempDir('foreman-factory-app-')
    const git = kit.git({ id: 'a1b2c3d4-xyz', folder })
    await git.init()
    await writeFile(path.join(folder, 'README.md'), 'hello\n')
    const head = await git.commitAll('Starter', 'Foreman-Factory-Setup: a1b2c3d4-xyz')
    // Its history is under the data folder, and the app's folder holds no .git.
    expect(git.gitDir.startsWith(dir)).toBe(true)
    expect(existsSync(path.join(folder, '.git'))).toBe(false)
    const outside = await tempDir('foreman-factory-outside-')
    await expect(git.exportTo(head, path.join(outside, 'x'))).rejects.toThrow(/data folder/)
    await expect(git.mirrorCommit(head, path.join(outside, 'mirror.git'))).rejects.toThrow(/data folder/)
    await expect(stat(path.join(outside, 'x'))).rejects.toMatchObject({ code: 'ENOENT' })
    await git.exportTo(head, path.join(dir, 'factory-scratch', 'ok'))
    expect((await stat(path.join(dir, 'factory-scratch', 'ok', 'README.md'))).isFile()).toBe(true)
  })

  it('makes scratch folders under Foreman’s own folder, never an app’s, and removes them', async () => {
    const { kit, dir } = await kitRig()
    const a = await kit.scratch('a1b2c3d4-xyz', 'verify')
    const b = await kit.scratch('a1b2c3d4-xyz', 'verify')
    expect(a.dir).not.toBe(b.dir)
    expect(path.dirname(a.dir)).toBe(path.join(dir, 'factory-scratch'))
    expect(path.basename(a.dir)).toMatch(/^a1b2c3d4-verify-/)
    expect((await stat(a.dir)).isDirectory()).toBe(true)
    await a.dispose()
    await expect(stat(a.dir)).rejects.toMatchObject({ code: 'ENOENT' })
    await a.dispose()
    expect((await stat(b.dir)).isDirectory()).toBe(true)
    await b.dispose()
    // A label that is a path can't climb out of it.
    const odd = await kit.scratch('../../x', '../..')
    expect(path.dirname(odd.dir)).toBe(path.join(dir, 'factory-scratch'))
    await odd.dispose()
  })

  // Only the seams' presence: box, agent, git and starters are replaced whole by their own slices (A1, A2,
  // A3, K1, P2), each tested in its own file, so asserting the stubs' behaviour here would fail the moment one lands.
  it('has every seam a station slice builds against', async () => {
    const { kit } = await kitRig()
    expect(typeof kit.box.run).toBe('function')
    expect(typeof kit.agent.run).toBe('function')
    expect(typeof kit.git).toBe('function')
    expect(typeof kit.starter).toBe('function')
    // The kit has no way to push: only the owner's `factory publish --plan` does.
    expect(kit).not.toHaveProperty('publisher')
  })
})
