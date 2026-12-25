// The line an app follows (docs/research/software-factory-adopt.md, D41 and D42), and the list in §4.9: what a new-app
// run must not lose now that adopted repositories have lines of their own.
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ForemanDb } from '../src/main/db'
import { FactoryService, STUB_STATIONS, type StationRunners } from '../src/main/factory'
import { ProfileUnavailable, resolveProfile } from '../src/main/factoryStations/profile'
import {
  APP_LINE,
  ORDER_LINE,
  REPO_APP_STATIONS,
  REPO_LINE,
  REPO_ORDER_LINE,
  foldLine,
  initialPosition,
  lineOf,
  type FactoryApp,
  type FactoryOrder,
  type LineEvent
} from '../src/shared/factory'
import type { Rebased } from '../src/main/factoryRefresh'
import { FACTORY_FROZEN } from '../src/shared/factoryPaths'
import { BUILT_IN_PROFILES } from '../src/shared/factoryProfiles'
import { tempDir, waitFor } from './helpers'

const opened: ForemanDb[] = []
afterEach(() => {
  for (const db of opened.splice(0)) db.close()
})

const newApp = { line: { name: ORDER_LINE.name, version: ORDER_LINE.version } }
const adopted = { line: { name: REPO_ORDER_LINE.name, version: REPO_ORDER_LINE.version } }

describe('lineOf', () => {
  it('gives a new app the version 1 lines, and an adopted one its own', () => {
    expect(lineOf(newApp, 'app')).toBe(APP_LINE)
    expect(lineOf(newApp, 'order')).toBe(ORDER_LINE)
    expect(lineOf(adopted, 'app')).toBe(REPO_LINE)
    expect(lineOf(adopted, 'order')).toBe(REPO_ORDER_LINE)
  })

  it('gives an adopted order the same stations, and lets Verify be reopened', () => {
    expect(REPO_ORDER_LINE.stations).toEqual(ORDER_LINE.stations)
    expect(REPO_ORDER_LINE.who).toEqual(ORDER_LINE.who)
    expect(REPO_ORDER_LINE.failTo).toEqual(ORDER_LINE.failTo)
    expect(REPO_ORDER_LINE.reopenTo).toEqual(['build', 'spec', 'verify'])
  })

  it('folds an adopted app through its own stations, waiting at confirm, request and approve', () => {
    const events: LineEvent<string>[] = [
      { kind: 'start' },
      { kind: 'pass', station: 'copy' },
      { kind: 'pass', station: 'profile', packet: 'p' },
      { kind: 'approve', station: 'confirm', packet: 'p' },
      { kind: 'pass', station: 'baseline', packet: 'r' },
      { kind: 'approve', station: 'request', packet: 'r' },
      { kind: 'pass', station: 'shape', packet: 's' },
      { kind: 'approve', station: 'approve', packet: 's' }
    ]
    expect(REPO_LINE.stations).toEqual([...REPO_APP_STATIONS])
    expect(foldLine<string>(REPO_LINE, events)).toMatchObject({ station: 'approve', status: 'done' })
    const again = foldLine<string>(REPO_LINE, [...events, { kind: 'reopen', to: 'request', note: 'More' }])
    expect(again).toMatchObject({ station: 'request' })
  })
})

describe('the service on an adopted app’s line', () => {
  it('runs its stations in order and stops at the confirmation', async () => {
    const base = await tempDir('foreman-adopt-line-')
    const db = new ForemanDb(path.join(base, 'foreman.db'))
    opened.push(db)
    const ran: string[] = []
    const pass = (name: string) => async () => {
      ran.push(name)
      return { outcome: 'pass' as const }
    }
    const stations: StationRunners = { app: { ...STUB_STATIONS.app, copy: pass('copy'), profile: pass('profile') }, order: STUB_STATIONS.order }
    const at = new Date().toISOString()
    const app: FactoryApp = {
      id: 'a1',
      name: 'foreman',
      folder: path.join(base, 'foreman'),
      plan: { path: '', sha256: '', bytes: 0 },
      target: 'web',
      profile: null,
      line: adopted.line,
      source: { kind: 'repo', url: 'https://github.com/acme/shop.git', base: 'main' },
      limitCents: 100,
      spentCents: 0,
      position: initialPosition(REPO_LINE),
      createdAt: at,
      updatedAt: at
    }
    db.putFactoryApp(app, 'a1', 'copy', '')
    const service = new FactoryService({ db: () => db, enabled: () => true, stations })
    await service.start()
    await waitFor(() => expect(service.app('a1')?.position).toMatchObject({ station: 'confirm', status: 'waiting' }))
    expect(ran).toEqual(['copy', 'profile'])
    expect(service.app('a1')?.position.packetHash).toMatch(/^[0-9a-f]{64}$/)
    // Nothing pins a starter profile on it.
    expect(service.app('a1')?.profile).toBeNull()
  })
})

describe('recording a refresh', () => {
  async function service(position: FactoryOrder['position']) {
    const base = await tempDir('foreman-adopt-refresh-')
    const db = new ForemanDb(path.join(base, 'foreman.db'))
    opened.push(db)
    const hangs = () => new Promise<never>(() => undefined)
    const stations: StationRunners = { app: STUB_STATIONS.app, order: { ...STUB_STATIONS.order, spec: hangs, tests: hangs, build: hangs, verify: hangs } }
    const at = new Date().toISOString()
    const app: FactoryApp = {
      id: 'a1', name: 'foreman', folder: path.join(base, 'foreman'), plan: { path: '', sha256: '', bytes: 0 }, target: 'web', profile: null, line: adopted.line,
      source: { kind: 'repo', url: 'https://github.com/acme/shop.git', base: 'main' }, limitCents: 100, spentCents: 0,
      position: { station: 'approve', status: 'done', tries: {} }, createdAt: at, updatedAt: at
    }
    db.putFactoryApp(app, 'a1', 'done', '')
    const c = (n: string) => n.repeat(40)
    const order: FactoryOrder = {
      id: 'o1', appId: 'a1', seq: 1, spec: { title: 'Tags', scenarios: [{ id: 'S1', kind: 'new', text: 'x' }], paths: ['src/**'] }, position, spentCents: 0,
      approvedPacket: c('e').slice(0, 64), packetCommit: c('a'), baseline: { commit: c('b'), frozen: [], scripts: '', withheld: [] }, candidateCommit: c('c'), createdAt: at, updatedAt: at
    }
    db.putFactoryOrder(order)
    const svc = new FactoryService({ db: () => db, enabled: () => true, stations })
    const rebased = (to: Rebased['to']): Rebased => ({ from: { packetCommit: c('a'), candidateCommit: c('c') }, to, note: 'moved', head: c('d'), order: { packetCommit: c('d') } })
    return { svc, db, rebased }
  }

  it('moves no ref when the line refuses the step, so the head and the records never disagree', async () => {
    const r = await service({ station: 'approve', status: 'waiting', tries: {} })
    let moved = false
    await expect(r.svc.rebaseOrder({ appId: 'a1', orderId: 'o1' }, r.rebased('verify'), async () => void (moved = true))).rejects.toThrow(/can’t be refreshed now/)
    expect(moved).toBe(false)
    expect(r.db.factoryOrders('a1')[0].packetCommit).toBe('a'.repeat(40))
  })

  it('drops the approval when the order goes back to Spec, and keeps it otherwise', async () => {
    const r = await service({ station: 'pull-request', status: 'done', tries: {} })
    await r.svc.rebaseOrder({ appId: 'a1', orderId: 'o1' }, r.rebased('spec'), async () => undefined)
    const o = r.db.factoryOrders('a1')[0]
    expect(o).toMatchObject({ packetCommit: 'd'.repeat(40), position: { station: 'spec' } })
    expect(o.approvedPacket).toBeUndefined()
    expect(o.baseline).toBeUndefined()
    expect(o.candidateCommit).toBeUndefined()

    const kept = await service({ station: 'pull-request', status: 'done', tries: {} })
    await kept.svc.rebaseOrder({ appId: 'a1', orderId: 'o1' }, { ...kept.rebased('verify'), order: { packetCommit: 'd'.repeat(40), candidateCommit: 'f'.repeat(40), baseline: { commit: 'b'.repeat(40), frozen: [], scripts: '', withheld: [] } } }, async () => undefined)
    expect(kept.db.factoryOrders('a1')[0].approvedPacket).toBe('e'.repeat(40).slice(0, 64))
  })
})

describe('new-app mode keeps (§4.9)', () => {
  // `create` refusing a folder that holds anything is factoryService.test.ts's; Spec committing factory/orders/<n>/ is
  // factorySpec.test.ts's.
  it('APP_LINE and ORDER_LINE at version 1, folding as before', () => {
    expect(APP_LINE).toMatchObject({ name: 'app', version: 1, stations: ['shape', 'approve', 'setup'] })
    expect(ORDER_LINE).toMatchObject({ name: 'default', version: 1, reopenTo: ['build', 'spec'] })
    expect(
      foldLine<string>(APP_LINE, [
        { kind: 'start' },
        { kind: 'pass', station: 'shape', packet: 'p' },
        { kind: 'approve', station: 'approve', packet: 'p' },
        { kind: 'pass', station: 'setup' }
      ])
    ).toEqual({ station: 'setup', status: 'done', tries: {} })
  })

  it('the frozen paths, acceptance folder and exact profile pins of the built-in starters', () => {
    expect(FACTORY_FROZEN).toEqual(['acceptance/**', 'factory/**', '.github/**', '.factory/**'])
    expect(BUILT_IN_PROFILES.map((p) => p.name)).toEqual(['web', 'electron', 'api'])
    for (const p of BUILT_IN_PROFILES) {
      expect(resolveProfile({ target: p.name, profile: { name: p.name, version: p.version, fingerprint: 'x' } })).toBe(p)
      expect(() => resolveProfile({ target: p.name, profile: { name: p.name, version: p.version + 1, fingerprint: 'x' } })).toThrow(ProfileUnavailable)
    }
  })

  it('and never runs an adopted repository on a starter’s profile', () => {
    expect(() => resolveProfile({ target: 'web', profile: null, source: { kind: 'repo', url: 'u', base: 'main' } })).toThrow(ProfileUnavailable)
  })
})
