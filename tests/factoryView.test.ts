// The window's read-only view of the factory (src/main/factoryView.ts, src/shared/factoryView.ts): empty while Flows is
// off, the CLI's rows with the command to run next, and only the count of withheld variations.
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ForemanDb } from '../src/main/db'
import { FactoryService } from '../src/main/factory'
import { factoryDetail, factoryLine, factoryOverview } from '../src/main/factoryView'
import { ELECTRON_PROFILE } from '../src/shared/factoryProfiles'
import type { FactoryOrder } from '../src/shared/factory'
import { countNeedsYou, newAppCommand, nextCommand, pathWord, publishCommand, publishDryRunCommand, shellWord } from '../src/shared/factoryView'
import { tempDir } from './helpers'

const dbs: ForemanDb[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
})

const SECRET = 'VARIATION-TEXT-THE-BUILDER-MUST-NEVER-SEE'

async function rig() {
  const base = await tempDir('foreman-factory-view-')
  const db = new ForemanDb(path.join(base, 'foreman.db'))
  dbs.push(db)
  const factory = new FactoryService({ db: () => db, enabled: () => true })
  const plan = path.join(base, 'plan.md')
  await writeFile(plan, '# Acme\n\nSay hello.\n')
  const app = await factory.create({ folder: path.join(base, 'acme app'), plan })
  const now = new Date().toISOString()
  const order: FactoryOrder = {
    id: 'order-1',
    appId: app.id,
    seq: 1,
    spec: { title: 'Greet people by name', scenarios: [{ id: 'S1', kind: 'new', text: 'It greets Ada by name.' }] },
    position: { station: 'approve', status: 'waiting', tries: {}, packetHash: 'f'.repeat(64) },
    spentCents: 0,
    createdAt: now,
    updatedAt: now
  }
  db.putFactoryOrder(order)
  return { db, factory, app, order }
}

describe('factoryOverview', () => {
  it('is empty while Flows is off, whatever is stored', async () => {
    const { factory } = await rig()
    const off = factoryOverview(factory, false)
    expect(off).toEqual({ enabled: false, apps: [], targets: [], needsYou: 0 })
    expect(factoryDetail(factory, false, { appId: 'x' })).toEqual({ enabled: false, app: null, detail: null })
  })

  it('lists each app with its work orders as the CLI rows', async () => {
    const { factory, app, order } = await rig()
    const view = factoryOverview(factory, true)
    expect(view.enabled).toBe(true)
    expect(view.apps).toHaveLength(1)
    expect(view.apps[0].app.id).toBe(app.id)
    expect(view.apps[0].app.name).toBe('acme app')
    expect(view.apps[0].orders.map((o) => o.id)).toEqual([order.id])
    expect(view.apps[0].orders[0].ref).toBe('acme app/1')
    // Waiting at its approval: it needs you, with the command that reads the packet first.
    expect(view.apps[0].orders[0].command).toBe('foreman factory show "acme app/1" --packet')
    expect(view.needsYou).toBeGreaterThanOrEqual(1)
  })

  it('never carries a withheld variation, only how many there are', async () => {
    const { db, factory, app, order } = await rig()
    db.putFactoryOrder({ ...order, baseline: { commit: 'a'.repeat(40), frozen: [], scripts: '', withheld: [{ id: 'V1', scenario: SECRET, blob: SECRET }, { id: 'V2', scenario: SECRET, blob: SECRET }] } })
    const overview = factoryOverview(factory, true)
    const detail = factoryDetail(factory, true, { appId: app.id, orderId: order.id })
    expect(overview.apps[0].orders[0].withheld).toBe(2)
    expect(detail.detail?.order.withheld).toBe(2)
    expect(JSON.stringify([overview, detail])).not.toContain(SECRET)
  })
})

describe('factoryDetail', () => {
  it('answers one app, and a work order with its scenarios when asked', async () => {
    const { factory, app, order } = await rig()
    const some = factoryDetail(factory, true, { appId: app.id, orderId: order.id })
    expect(some.app?.app.id).toBe(app.id)
    expect(some.detail?.order.id).toBe(order.id)
    expect(some.detail?.scenarios).toEqual(order.spec.scenarios.map((s) => ({ id: s.id, kind: s.kind, text: s.text })))
    expect(factoryDetail(factory, true, { appId: app.id }).detail).toBeNull()
  })

  it('carries the packet hash `show --packet` prints, with the file names and dependencies but not their contents', async () => {
    const { db, factory, app, order } = await rig()
    db.putFactoryOrder({ ...order, files: { 'factory/spec.md': 'a'.repeat(40), 'factory/changes.md': 'b'.repeat(40) }, dependencies: ['left-pad'], turnLimit: 120 })
    const { detail } = factoryDetail(factory, true, { appId: app.id, orderId: order.id })
    // `show --packet` answers `factory.orderPacket(order).hash`, the sha256 of the packet's canonical text.
    const printed = factory.orderPacket(order.id)
    expect(detail?.packet.hash).toBe(printed.hash)
    expect(detail?.packet.hash).toBe(createHash('sha256').update(printed.text).digest('hex'))
    expect(detail?.packet.files).toEqual(['factory/changes.md', 'factory/spec.md'])
    expect(detail?.packet.dependencies).toEqual(['left-pad'])
    expect(detail?.packet.turnLimit).toBe(120)
    expect(JSON.stringify(detail)).not.toContain('a'.repeat(40))
    expect(detail?.packet.approved).toBeUndefined()
  })

  it('carries the packet approved before, a hold’s reopenWhen and a usage-limit pause with its reset', async () => {
    const { db, factory, app, order } = await rig()
    db.putFactoryOrder({ ...order, approvedPacket: 'c'.repeat(64), reopenWhen: 'The limiter is shared', pausedFor: { usageLimit: true, resetsAt: '2026-12-21T14:05:00.000Z' } })
    const { detail } = factoryDetail(factory, true, { appId: app.id, orderId: order.id })
    expect(detail?.packet.approved).toBe('c'.repeat(64))
    expect(detail?.order.reopenWhen).toBe('The limiter is shared')
    expect(detail?.order.pausedFor).toEqual({ resetsAt: '2026-12-21T14:05:00.000Z' })
    db.putFactoryOrder({ ...order, pausedFor: { usageLimit: true } })
    expect(factoryDetail(factory, true, { appId: app.id, orderId: order.id }).detail?.order.pausedFor).toEqual({})
  })

  it('carries the app page: the packet hash `show --packet` prints, Shape’s files only while unchanged, and Setup’s result', async () => {
    const { db, factory, app } = await rig()
    const sha = (text: string) => createHash('sha256').update(text).digest('hex')
    await mkdir(path.join(app.folder, 'factory'), { recursive: true })
    await writeFile(path.join(app.folder, 'factory', 'spec.md'), '# Spec\n')
    await writeFile(path.join(app.folder, 'factory', 'target.md'), 'edited since\n')
    const shaped = {
      ...app,
      target: 'electron',
      profile: { name: 'electron', version: 1, fingerprint: 'f' },
      shape: {
        files: { spec: sha('# Spec\n'), features: sha('f'), target: sha('what Shape wrote\n'), changes: sha('c') },
        questions: [{ id: 'Q1', text: 'Where is the data kept?', recommended: 'In a file' }],
        estimate: { turns: 900 },
        planCoverage: [{ heading: 'Left out', where: 'missing' as const }]
      },
      setup: { commit: '5e0b1d7c3a94', checks: [{ name: 'types', outcome: 'passed' as const, ms: 11000, log: 'NEVER-SHOWN' }] }
    }
    db.putFactoryApp(shaped, '', 'approve')
    const { page } = factoryDetail(factory, true, { appId: app.id })
    expect(page?.packet.hash).toBe(factory.appPacket(app.id).hash)
    expect(page?.packet.orders.map((o) => o.title)).toEqual(['Greet people by name'])
    expect(page?.open).toBe(1)
    const files = Object.fromEntries((page?.shape?.files ?? []).map((f) => [f.name, f]))
    expect(files.spec).toMatchObject({ changed: false, text: '# Spec\n' })
    expect(files.target.changed).toBe(true)
    expect(files.target.text).toBeUndefined()
    expect(files.changes.changed).toBe(true)
    expect(page?.shape?.estimate).toEqual({ turns: 900 })
    expect(page?.notVerified).toEqual(ELECTRON_PROFILE.notVerified)
    expect(page?.verifies).toEqual(['types', 'lint', 'unit', 'build', 'electron'])
    expect(page?.setup).toEqual({ commit: '5e0b1d7c3a94', checks: [{ name: 'types', outcome: 'passed', ms: 11000 }] })
    expect(JSON.stringify(page)).not.toContain('NEVER-SHOWN')
    // A work order's detail has none of it.
    expect(factoryDetail(factory, true, { appId: app.id, orderId: 'order-1' }).page).toBeUndefined()
  })

  it('offers the targets with their checks and what nobody checks, and an app paused for the usage limit', async () => {
    const { db, factory, app } = await rig()
    db.putFactoryApp({ ...app, pausedFor: { usageLimit: true, resetsAt: '2026-12-21T14:05:00.000Z' } }, '', 'approve')
    const view = factoryOverview(factory, true)
    expect(view.targets.map((t) => t.name)).toEqual(['web', 'electron', 'api'])
    expect(view.targets[1].notVerified).toContain('The Windows installer (NSIS or Squirrel)')
    expect(view.apps[0].pausedFor).toEqual({ resetsAt: '2026-12-21T14:05:00.000Z' })
  })

  it('says nothing about an app that is gone', async () => {
    const { factory } = await rig()
    expect(factoryDetail(factory, true, { appId: 'nope' })).toEqual({ enabled: true, app: null, detail: null })
  })
})

describe('the next command', () => {
  it('is only given when something needs you, and quotes a name with spaces', () => {
    expect(nextCommand('acme', { status: 'running' })).toBeUndefined()
    expect(nextCommand('acme/1', { status: 'waiting', needsYou: 'x' })).toBe('foreman factory show acme/1 --packet')
    expect(nextCommand('acme/1', { status: 'paused', needsYou: 'x' })).toBe('foreman factory resume acme/1')
    expect(nextCommand('acme/1', { status: 'blocked', needsYou: 'x' })).toBe('foreman factory status acme/1')
    // Ready to publish: read the plan first; the push, with its hash, comes after.
    expect(nextCommand('acme/1', { status: 'done', needsYou: 'x' })).toBe('foreman factory publish acme/1 --dry-run')
    expect(nextCommand('acme/1', { status: 'done' })).toBeUndefined()
    expect(shellWord('my app/2')).toBe('"my app/2"')
    expect(shellWord('a"b$c')).toBe('"a\\"b\\$c"')
  })

  it('counts an app and its work orders that wait, but not a discarded one', () => {
    const app = (needsYou?: string) => ({ needsYou }) as never
    const order = (needsYou: string | undefined, discarded = false) => ({ needsYou, discarded }) as never
    expect(countNeedsYou([{ app: app('a'), orders: [order('b'), order('c', true), order(undefined)] }])).toBe(2)
  })
})

describe('approval 2, records and the line', () => {
  const at = '2026-12-23T10:00:00.000Z'
  const verifyPass = (data: Record<string, unknown>) => ({ kind: 'pass' as const, data: { station: 'verify', ...data }, at })

  it('carries the verify evidence, with partly as partly and the commands to publish', async () => {
    const { db, factory, app, order } = await rig()
    db.putFactoryOrder({ ...order, position: { ...order.position, station: 'pull-request', status: 'waiting' }, publish: { planHash: 'd'.repeat(64), dryRun: true } })
    db.appendFactoryEvent({ appId: app.id, orderId: order.id, ...verifyPass({
      results: [
        { id: 'S1', outcome: 'passed', commit: 'a'.repeat(40), variations: { total: 3, passed: 3 } },
        { id: 'S2', outcome: 'partly', commit: 'a'.repeat(40), variations: { total: 2, passed: 2 }, size: { asked: '50,000 rows', tested: '10,000 rows' }, detail: 'Partly verified.' }
      ],
      checks: [{ name: 'types', outcome: 'passed', ms: 1 }, { name: 'e2e', outcome: 'skipped', ms: 0 }],
      howToTry: 'npm start',
      notVerified: ['Code signing']
    }) })
    db.appendFactoryEvent({ appId: app.id, orderId: order.id, kind: 'pass', data: { station: 'review', findings: [{ severity: 'medium', file: 'src/a.ts', line: 4, text: 'The name is not escaped.' }] }, at })
    const { detail } = factoryDetail(factory, true, { appId: app.id, orderId: order.id })
    const pr = detail?.pullRequest
    expect(pr?.results.map((r) => [r.id, r.outcome, r.text])).toEqual([['S1', 'passed', 'It greets Ada by name.'], ['S2', 'partly', undefined]])
    expect(pr?.results[1].size).toEqual({ asked: '50,000 rows', tested: '10,000 rows' })
    expect(pr?.checks).toEqual([{ name: 'types', outcome: 'passed' }, { name: 'e2e', outcome: 'skipped' }])
    expect(pr?.findings).toEqual([{ severity: 'medium', file: 'src/a.ts', line: 4, text: 'The name is not escaped.' }])
    expect(pr?.howToTry).toBe('npm start')
    expect(pr?.notVerified).toEqual(['Code signing'])
    expect(pr?.pullRequest).toEqual({ dryRun: true })
    expect(pr?.commands).toEqual({ dryRun: publishDryRunCommand('acme app/1'), publish: publishCommand('acme app/1', 'd'.repeat(64)) })
    expect(pr?.commands.dryRun).toBe('foreman factory publish "acme app/1" --dry-run')
    expect(detail?.record?.scenarios).toMatchObject({ recorded: true, partly: 1 })
  })

  it('has no pull request section before Verify has recorded anything, and no publish command before a plan', async () => {
    const { db, factory, app, order } = await rig()
    expect(factoryDetail(factory, true, { appId: app.id, orderId: order.id }).detail?.pullRequest).toBeUndefined()
    db.appendFactoryEvent({ appId: app.id, orderId: order.id, ...verifyPass({ results: [] }) })
    const pr = factoryDetail(factory, true, { appId: app.id, orderId: order.id }).detail?.pullRequest
    expect(pr?.commands.publish).toBeUndefined()
    expect(pr?.results).toEqual([])
  })

  it('lists the target’s own notVerified list for Electron when the evidence has none', async () => {
    const { db, factory, app, order } = await rig()
    db.putFactoryApp({ ...app, profile: { name: 'electron', version: 1, fingerprint: 'f'.repeat(64) } }, '', 'building')
    db.appendFactoryEvent({ appId: app.id, orderId: order.id, ...verifyPass({ results: [] }) })
    const pr = factoryDetail(factory, true, { appId: app.id, orderId: order.id }).detail?.pullRequest
    expect(pr?.notVerified).toEqual(ELECTRON_PROFILE.notVerified)
    expect(pr?.notVerified.length).toBeGreaterThan(3)
  })

  it('never counts a partly verified order as passed or fully verified in the scorecard', async () => {
    const { db, factory, app, order } = await rig()
    db.appendFactoryEvent({ appId: app.id, orderId: order.id, ...verifyPass({
      results: [
        { id: 'S1', outcome: 'passed', commit: 'a'.repeat(40), variations: { total: 1, passed: 1 } },
        { id: 'S2', outcome: 'partly', commit: 'a'.repeat(40), variations: { total: 1, passed: 1 } }
      ]
    }) })
    const { scorecard, records, line } = factoryDetail(factory, true, { appId: app.id })
    expect(scorecard?.verified).toBe(0)
    expect(scorecard?.partlyVerified).toBe(1)
    expect(scorecard?.scenarios).toEqual({ passed: 1, partly: 1, failed: 0 })
    expect(records).toHaveLength(1)
    expect(line?.stations.map((s) => s.station)).toEqual(['spec', 'approve', 'tests', 'build', 'verify', 'review', 'pull-request'])
  })

  it('describes the line: pinned models and limits for agents, none for a person or Foreman', () => {
    const line = factoryLine({ line: { name: 'default', version: 1 } })
    const by = Object.fromEntries(line.stations.map((s) => [s.station, s]))
    expect(by.build).toMatchObject({ who: 'agent', access: 'shell', sealed: true })
    expect(by.build.model).toBeTruthy()
    expect(by.build.turns).toBeGreaterThan(0)
    expect(by.review.access).toBe('read')
    expect(by.approve).toEqual({ station: 'approve', who: 'person', sealed: false })
    expect(by.verify).toMatchObject({ who: 'foreman', sealed: true })
    expect(by['pull-request']).toMatchObject({ who: 'foreman', sealed: false })
    expect(line.frozen).toContain('acceptance/**')
  })
})

describe('the new-app command', () => {
  it('quotes a path with a space and leaves a Windows path’s backslashes alone', () => {
    expect(pathWord('C:\\apps\\ledger')).toBe('C:\\apps\\ledger')
    expect(pathWord('C:\\my apps\\ledger')).toBe('"C:\\my apps\\ledger"')
    expect(pathWord('/home/a/plan.md')).toBe('/home/a/plan.md')
    expect(newAppCommand({ folder: 'C:\\my apps\\ledger', plan: 'plan.md', target: 'electron', turns: 900 })).toBe('foreman factory new "C:\\my apps\\ledger" --plan plan.md --target electron --turns 900')
    expect(newAppCommand({ folder: './acme', plan: 'plan.md', target: 'auto' })).toBe('foreman factory new ./acme --plan plan.md --target auto')
  })
})
