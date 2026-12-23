// The window's read-only view of the factory (src/main/factoryView.ts, src/shared/factoryView.ts): empty while Flows is
// off, the CLI's rows with the command to run next, and only the count of withheld variations.
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ForemanDb } from '../src/main/db'
import { FactoryService } from '../src/main/factory'
import { factoryDetail, factoryOverview } from '../src/main/factoryView'
import type { FactoryOrder } from '../src/shared/factory'
import { countNeedsYou, nextCommand, shellWord } from '../src/shared/factoryView'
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
    expect(off).toEqual({ enabled: false, apps: [], needsYou: 0 })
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
    expect(shellWord('my app/2')).toBe('"my app/2"')
    expect(shellWord('a"b$c')).toBe('"a\\"b\\$c"')
  })

  it('counts an app and its work orders that wait, but not a discarded one', () => {
    const app = (needsYou?: string) => ({ needsYou }) as never
    const order = (needsYou: string | undefined, discarded = false) => ({ needsYou, discarded }) as never
    expect(countNeedsYou([{ app: app('a'), orders: [order('b'), order('c', true), order(undefined)] }])).toBe(2)
  })
})
