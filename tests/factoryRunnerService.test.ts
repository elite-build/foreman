// The runner in the line (decision 2026-12-24): the gate asks for the app's runner, a station keeps its runner until it ends,
// a change shows from the next station, and a work order that ran outside the sealed box says so first in Verify's notVerified.
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ForemanDb } from '../src/main/db'
import { FactoryService, STUB_STATIONS, type StationRunners } from '../src/main/factory'
import { FactoryRunners } from '../src/main/factoryRunners'
import type { OrderSpec } from '../src/shared/factory'
import { NOT_SEALED, NO_METER, PARTLY_SEALED, runnerResidual, runnersIn } from '../src/shared/factoryRunner'
import { tempDir, waitFor } from './helpers'

const opened: ForemanDb[] = []
afterEach(() => {
  for (const db of opened.splice(0)) db.close()
})

const commit = 'a'.repeat(40)
const spec = (title: string): OrderSpec => ({ title, scenarios: [{ id: 'S1', kind: 'new', text: `${title}: it works.` }] })

async function rig(over: { order?: Partial<StationRunners['order']>; ready?: (appId: string, runner: string) => string | null } = {}) {
  const base = await tempDir('foreman-factory-runner-')
  const db = new ForemanDb(path.join(base, 'foreman.db'))
  opened.push(db)
  const asked: string[] = []
  const runners = new FactoryRunners({
    db: () => db,
    sandbox: { ready: async () => null, doctor: async () => [], isDemo: false },
    checks: { host: async () => [], wsl: async () => [], setupWsl: async () => [], setupHost: async () => [] },
    platform: 'win32'
  })
  runners.doctor('host')
  const svc = new FactoryService({
    db: () => db,
    enabled: () => true,
    stations: {
      app: { ...STUB_STATIONS.app, shape: async () => ({ outcome: 'pass', target: 'web', orders: [spec('One')] }) },
      order: { ...STUB_STATIONS.order, ...over.order }
    },
    sandboxReady: async (appId) => {
      asked.push(`${appId.slice(0, 4)}:${runners.of(appId)}`)
      return over.ready?.(appId, runners.of(appId)) ?? null
    },
    runners
  })
  const plan = path.join(base, 'plan.md')
  await writeFile(plan, '# Acme\n\nSay hello.\n')
  return { base, db, svc, runners, plan, asked }
}

async function toApprovedOrder(r: Awaited<ReturnType<typeof rig>>, runner?: 'host' | 'wsl') {
  const app = await r.svc.create({ folder: path.join(r.base, 'acme'), plan: r.plan })
  if (runner) await r.svc.setRunner(app.id, runner)
  await waitFor(() => expect(r.svc.app(app.id)?.position).toMatchObject({ status: 'waiting', station: 'approve' }))
  await r.svc.approve({ appId: app.id }, r.svc.appPacket(app.id).hash)
  await waitFor(() => expect(r.svc.orders(app.id)[0]?.position).toMatchObject({ status: 'waiting', station: 'approve' }))
  const order = r.svc.orders(app.id)[0]
  await r.svc.approve({ appId: app.id, orderId: order.id }, r.svc.orderPacket(order.id).hash.slice(0, 12))
  return { app, order }
}

describe('the runner in the line', () => {
  it('asks the gate about the app’s own runner, and holds the line with its reason until that runner passes', async () => {
    let hostOk = false
    const r = await rig({ ready: (_id, runner) => (runner === 'host' && !hostOk ? 'the doctor has not run yet for the host runner' : null) })
    await r.svc.setRunner(null, 'host')
    const app = await r.svc.create({ folder: path.join(r.base, 'acme'), plan: r.plan })
    await waitFor(() => expect(r.svc.holdOfApp(app.id)).toEqual({ gate: 'sandbox', reason: 'the doctor has not run yet for the host runner' }))
    expect(r.asked.every((a) => a.endsWith(':host'))).toBe(true)
    hostOk = true
    r.svc.recheck()
    await waitFor(() => expect(r.svc.app(app.id)?.position).toMatchObject({ status: 'waiting', station: 'approve' }))
    expect(r.svc.holdOfApp(app.id)).toBeUndefined()
  })

  it('records runner-set for the app, and for the apps a changed default reaches', async () => {
    const r = await rig()
    const a = await r.svc.create({ folder: path.join(r.base, 'a'), plan: r.plan })
    const b = await r.svc.create({ folder: path.join(r.base, 'b'), plan: r.plan })
    await r.svc.setRunner(b.id, 'host')
    const out = await r.svc.setRunner(null, 'host')
    expect(out.changed).toEqual([a.id])
    expect(r.svc.events(a.id).filter((e) => e.kind === 'runner-set').map((e) => e.data)).toEqual([{ runner: 'host', from: 'docker', scope: 'default' }])
    expect(r.svc.events(b.id).filter((e) => e.kind === 'runner-set').map((e) => e.data)).toEqual([{ runner: 'host', from: 'docker', scope: 'app' }])
    // Setting the same runner again records nothing.
    expect((await r.svc.setRunner(a.id, 'host')).changed).toEqual([])
  })

  it('keeps a station’s runner until the station ends, and the next station uses the new one', async () => {
    const seen: string[] = []
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    const r = await rig({
      order: {
        tests: async (ctx) => {
          seen.push(`tests:${r.runners.stationRunner(ctx.app.id)}`)
          await r.svc.setRunner(ctx.app.id, 'docker')
          seen.push(`tests-after-change:${r.runners.stationRunner(ctx.app.id)}`)
          release()
          return { outcome: 'pass' }
        },
        build: async (ctx) => {
          await gate
          seen.push(`build:${r.runners.stationRunner(ctx.app.id)}`)
          return { outcome: 'pass' }
        }
      }
    })
    await toApprovedOrder(r, 'host')
    await waitFor(() => expect(seen).toContain('build:docker'))
    expect(seen.slice(0, 2)).toEqual(['tests:host', 'tests-after-change:host'])
  })

  it('puts Not sealed first in Verify’s notVerified when any station of the order ran on host, and says so in that station’s events', async () => {
    const r = await rig({ order: { verify: async () => ({ outcome: 'pass', commit, evidence: { notVerified: ['Windows installer'] } as never }) } })
    const { app, order } = await toApprovedOrder(r, 'host')
    await waitFor(() => expect(r.svc.orders(app.id)[0].position.status).toBe('done'))
    const events = r.svc.events(app.id, order.id)
    const verify = events.find((e) => e.kind === 'pass' && e.data.station === 'verify')!
    expect(verify.data.notVerified).toEqual([NOT_SEALED, NO_METER, 'Windows installer'])
    expect(verify.data.runner).toBe('host')
    expect(events.filter((e) => e.kind === 'pass' && e.data.runner === 'host').map((e) => e.data.station)).toEqual(expect.arrayContaining(['spec', 'tests', 'build', 'verify', 'review']))
  })

  it('leaves a docker order’s evidence and events exactly as they were', async () => {
    const r = await rig({ order: { verify: async () => ({ outcome: 'pass', commit, evidence: { notVerified: ['Windows installer'] } as never }) } })
    const { app, order } = await toApprovedOrder(r)
    await waitFor(() => expect(r.svc.orders(app.id)[0].position.status).toBe('done'))
    const verify = r.svc.events(app.id, order.id).find((e) => e.kind === 'pass' && e.data.station === 'verify')!
    expect(verify.data.notVerified).toEqual(['Windows installer'])
    expect('runner' in verify.data).toBe(false)
  })

  it('counts an order that switched back as host if any earlier station ran there', async () => {
    const r = await rig({
      order: {
        spec: async (ctx) => {
          await r.svc.setRunner(ctx.app.id, 'docker')
          return { outcome: 'pass', spec: spec('One') } as never
        },
        verify: async () => ({ outcome: 'pass', commit, evidence: { notVerified: [] } as never })
      }
    })
    const { app } = await toApprovedOrder(r, 'host')
    await waitFor(() => expect(r.svc.orders(app.id)[0].position.status).toBe('done'))
    const verify = r.svc.events(app.id, r.svc.orders(app.id)[0].id).find((e) => e.kind === 'pass' && e.data.station === 'verify')!
    expect(verify.data.notVerified).toEqual(expect.arrayContaining([NOT_SEALED]))
    expect(verify.data).not.toHaveProperty('runner')
  })
})

describe('what a runner leaves unverified', () => {
  it('says Not sealed for host and Partly sealed for wsl, and nothing for docker', () => {
    expect(runnerResidual(['docker'])).toEqual([])
    expect(runnerResidual(['host'])).toEqual([NOT_SEALED, NO_METER])
    expect(runnerResidual(['wsl'])).toEqual([PARTLY_SEALED, NO_METER])
    expect(runnerResidual(['host', 'wsl'])).toEqual([NOT_SEALED, PARTLY_SEALED, NO_METER])
    expect(NOT_SEALED).toContain('agent code ran as you')
    expect(NOT_SEALED).toContain('answered the judge itself')
    expect(PARTLY_SEALED).toContain('no internet allowlist')
  })
})

describe('the pull request says it too', () => {
  it('carries Not sealed into the plan inputs, the PR body and the Pull request page', async () => {
    const { gatherPublishInputs } = await import('../src/main/factoryPublish')
    const { publishPlan } = await import('../src/shared/factoryPublish')
    const { factoryDetail } = await import('../src/main/factoryView')
    const r = await rig({ order: { verify: async () => ({ outcome: 'pass', commit, evidence: { notVerified: ['Windows installer'], howToTry: 'npm start' } as never }), review: async () => ({ outcome: 'pass', commit }) } })
    const { app, order } = await toApprovedOrder(r, 'host')
    await waitFor(() => expect(r.svc.orders(app.id)[0].position.status).toBe('done'))
    const now = r.svc.orders(app.id)[0]
    const events = r.svc.events(app.id)
    const git = { commit: async () => ({ sha: commit, tree: 'b'.repeat(40), parents: 1, subject: 'One' }), changedFiles: async () => ['a.ts'] }
    const inputs = await gatherPublishInputs(r.svc.app(app.id)!, now, events, { base: 'main', optIn: { repo: 'acme/widgets', account: 'owner' } }, git as never)
    expect(inputs.notVerified.slice(0, 2)).toEqual([NOT_SEALED, NO_METER])
    const plan = publishPlan({ ...inputs, results: [{ id: 'S1', outcome: 'passed', commit }] })
    expect(plan.pr.body).toContain('Not sealed: agent code ran as you')
    expect(plan.pr.body).toContain('Windows installer')
    const page = factoryDetail(r.svc as never, true, { appId: app.id, orderId: order.id })
    expect(page.detail?.pullRequest?.notVerified[0]).toBe(NOT_SEALED)
  })
})

describe('a runner used after Verify still shows in the pull request', () => {
  it('lists Not sealed when only Review ran on host, though Verify’s own list has none', async () => {
    const { gatherPublishInputs } = await import('../src/main/factoryPublish')
    const { factoryDetail } = await import('../src/main/factoryView')
    const r = await rig({
      order: {
        verify: async (ctx) => {
          await r.svc.setRunner(ctx.app.id, 'host')
          return { outcome: 'pass', commit, evidence: { notVerified: ['Windows installer'] } as never }
        },
        review: async () => ({ outcome: 'pass', commit })
      }
    })
    const { app, order } = await toApprovedOrder(r)
    await waitFor(() => expect(r.svc.orders(app.id)[0].position.status).toBe('done'))
    const events = r.svc.events(app.id)
    const verify = events.find((e) => e.kind === 'pass' && e.data.station === 'verify' && e.orderId === order.id)!
    expect(verify.data.notVerified).toEqual(['Windows installer'])
    const git = { commit: async () => undefined, changedFiles: async () => [] }
    const inputs = await gatherPublishInputs(r.svc.app(app.id)!, r.svc.orders(app.id)[0], events, { base: 'main' }, git as never)
    expect(inputs.notVerified).toEqual([NOT_SEALED, NO_METER, 'Windows installer'])
    expect(factoryDetail(r.svc as never, true, { appId: app.id, orderId: order.id }).detail?.pullRequest?.notVerified.slice(0, 2)).toEqual([NOT_SEALED, NO_METER])
  })
})

describe('what counts as a run outside the box', () => {
  it('puts Not sealed in Verify’s evidence when only the app line (here Shape) ran on host', async () => {
    const r = await rig({ order: { verify: async () => ({ outcome: 'pass', commit, evidence: { notVerified: [] } as never }) } })
    await r.svc.setRunner(null, 'host')
    const app = await r.svc.create({ folder: path.join(r.base, 'acme'), plan: r.plan })
    await waitFor(() => expect(r.svc.app(app.id)?.position).toMatchObject({ status: 'waiting', station: 'approve' }))
    // Shape ran on host; Setup (after the app's approval) and the order run in Docker.
    await r.svc.setRunner(app.id, 'docker')
    await r.svc.approve({ appId: app.id }, r.svc.appPacket(app.id).hash)
    await waitFor(() => expect(r.svc.orders(app.id)[0]?.position).toMatchObject({ status: 'waiting', station: 'approve' }))
    const order = r.svc.orders(app.id)[0]
    await r.svc.approve({ appId: app.id, orderId: order.id }, r.svc.orderPacket(order.id).hash.slice(0, 12))
    await waitFor(() => expect(r.svc.orders(app.id)[0].position.status).toBe('done'))
    const verify = r.svc.events(app.id, order.id).find((e) => e.kind === 'pass' && e.data.station === 'verify')!
    expect(verify.data.notVerified).toEqual([NOT_SEALED, NO_METER])
    expect(r.svc.events(app.id, null).filter((e) => e.kind === 'station-start').map((e) => [e.data.station, e.data.runner])).toEqual([['shape', 'host'], ['setup', undefined]])
  })

  it('records the runner on the station-start, so a station stopped before it finished still counts', async () => {
    let release: () => void = () => undefined
    const r = await rig({ order: { build: (ctx) => new Promise((resolve) => { release = () => resolve({ outcome: 'pass' }); ctx.signal.addEventListener('abort', () => resolve({ outcome: 'fail', reason: 'stopped' })) }) } })
    const { app, order } = await toApprovedOrder(r, 'host')
    await waitFor(() => expect(r.svc.events(app.id, order.id).some((e) => e.kind === 'station-start' && e.data.station === 'build')).toBe(true))
    const start = r.svc.events(app.id, order.id).find((e) => e.kind === 'station-start' && e.data.station === 'build')!
    expect(start.data.runner).toBe('host')
    // Only the station-start is on record (no pass, fail or hold): it still counts.
    expect(runnersIn([{ orderId: order.id, kind: 'station-start', data: { station: 'build', runner: 'host' } }], order.id)).toEqual(['host'])
    release()
  })

  it('does not count a runner-set: an app switched to host and back, with nothing run there, stays sealed', () => {
    const events = [
      { orderId: null, kind: 'runner-set', data: { runner: 'host', from: 'docker', scope: 'app' } },
      { orderId: null, kind: 'runner-set', data: { runner: 'docker', from: 'host', scope: 'app' } },
      { orderId: 'o1', kind: 'pass', data: { station: 'verify' } }
    ]
    expect(runnersIn(events, 'o1')).toEqual([])
    // another order's host run is not this one's
    expect(runnersIn([{ orderId: 'o2', kind: 'pass', data: { runner: 'host' } }], 'o1')).toEqual([])
  })
})
