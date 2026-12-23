// The Pull request station (O6, docs/research/software-factory-impl-2.md §4.7), on fakes: the verified commit alone, an inert
// body, partly shown as partly, notVerified listed, a dry run that pushes nothing, and no merge anywhere.
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { evidenceProblems, type FactoryApp, type FactoryEvent, type FactoryOrder } from '../src/shared/factory'
import type { PublishPlan } from '../src/shared/factoryPublish'
import type { StationContext, StationResult } from '../src/main/factory'
import { CI_NOTE, NOT_PUBLISHED_NOTE, pullRequestStation } from '../src/main/factoryStations/pullRequest'
import type { StationKit } from '../src/main/factoryStations/kit'

const V = 'a'.repeat(40)
const LATER = 'b'.repeat(40)
const APP_ID = 'a1b2c3d4-0000-0000-0000-000000000000'

const app = { id: APP_ID, name: 'acme', folder: '/x', target: 'web', profile: null, line: { name: 'default', version: 1 } } as unknown as FactoryApp
const order = (over: Record<string, unknown> = {}): FactoryOrder =>
  ({
    id: 'o1',
    appId: APP_ID,
    seq: 1,
    spec: { title: 'Add a counter', scenarios: [{ id: 'S1', kind: 'new', text: 'The counter goes up.' }] },
    position: { status: 'running', station: 'pull-request', tries: {} },
    spentCents: 12,
    meteredMicros: 120000,
    approvedPacket: 'packethash',
    verifiedCommit: V,
    reviewedCommit: V,
    baseline: { commit: 'c'.repeat(40), frozen: [], scripts: '', withheld: [] },
    ...over
  }) as unknown as FactoryOrder

const pass = (station: string, data: Record<string, unknown>): FactoryEvent => ({ orderId: 'o1', kind: 'pass', data: { station, ...data } }) as unknown as FactoryEvent
const verifyPass = (data: Record<string, unknown> = {}): FactoryEvent =>
  pass('verify', {
    commit: V,
    results: [{ id: 'S1', outcome: 'passed', commit: V, variations: { total: 2, passed: 2 } }],
    howToTry: 'npm install && npm start',
    notVerified: [],
    ...data
  })

interface Rig {
  kit: StationKit
  publish: ReturnType<typeof vi.fn>
  head: ReturnType<typeof vi.fn>
  diffNames: ReturnType<typeof vi.fn>
  touched: string[]
}
function rig(events: FactoryEvent[], opts: { armed?: boolean; halted?: string | null; publisher?: (plan: PublishPlan) => unknown; account?: string; tree?: { path: string; blob: string; mode: string }[] } = {}): Rig {
  const tree = opts.tree ?? [{ path: 'src/counter.ts', blob: 'b'.repeat(40), mode: '100644' }]
  const publish = vi.fn(async (plan: PublishPlan) => (opts.publisher ? opts.publisher(plan) : { dryRun: true }))
  const head = vi.fn(async () => LATER)
  const diffNames = vi.fn(async () => ['src/counter.ts'])
  const touched: string[] = []
  // Any property of the publisher other than `publish` is a call the station must never make (merge, close, edit).
  const publisher = new Proxy({ publish } as Record<string, unknown>, {
    get(target, key) {
      if (key !== 'publish') touched.push(String(key))
      return target[key as string]
    }
  })
  const kit = {
    halted: () => (opts.halted === undefined ? null : opts.halted),
    publishing: () => (opts.armed ? { repo: 'acme/widgets', account: opts.account ?? 'octo', armed: true } : { armed: false }),
    git: () => ({ head, diffNames, lsTree: async () => tree, isAncestor: async (a: string, b: string) => a === b && (a === V || a === LATER) }),
    publisher,
    events: () => (events.some((e) => e.data.station === 'review') ? events : [...events, pass('review', { commit: V, findings: [] })])
  } as unknown as StationKit
  return { kit, publish, head, diffNames, touched }
}
const ctx = (o: FactoryOrder = order()): StationContext => ({ app, order: o, signal: new AbortController().signal, attempt: 1, recovered: false })
const run = (r: Rig, o?: FactoryOrder) => pullRequestStation(r.kit)(ctx(o))
const bodyOf = (res: StationResult): string => {
  if (res.outcome !== 'pass') throw new Error(`expected a pass, got ${res.outcome}: ${'reason' in res ? res.reason : ''}`)
  return res.artifacts?.find((a) => a.name === 'pull-request.md')?.text ?? ''
}

describe('Pull request station', () => {
  it('plans for the verified commit only, never a later head', async () => {
    const r = rig([verifyPass()])
    const res = await run(r)
    expect(r.head).not.toHaveBeenCalled()
    expect(r.diffNames).toHaveBeenCalledWith('c'.repeat(40), V)
    const text = bodyOf(res)
    expect(text).toContain(`Verified commit: ${V}`)
    expect(text).not.toContain(LATER)
    expect(text).toContain(`${V}:refs/heads/factory/acme-1`)
  })

  it('holds when a result was recorded against some other commit', async () => {
    const r = rig([verifyPass({ results: [{ id: 'S1', outcome: 'passed', commit: LATER, variations: { total: 1, passed: 1 } }] })])
    const res = await run(r)
    expect(res).toMatchObject({ outcome: 'hold' })
    expect(JSON.stringify(res)).toContain('not the verified commit')
  })

  it('holds when Review looked at a different commit than Verify, or when nothing was verified', async () => {
    expect(await run(rig([verifyPass()]), order({ reviewedCommit: LATER }))).toMatchObject({ outcome: 'hold' })
    const none = order()
    delete (none as { verifiedCommit?: string }).verifiedCommit
    expect(await run(rig([verifyPass()]), none)).toMatchObject({ outcome: 'hold' })
  })

  it('holds, and plans nothing, unless Review passed the very commit Verify passed', async () => {
    const noReview = order()
    delete (noReview as { reviewedCommit?: string }).reviewedCommit
    const r = rig([verifyPass()], { armed: true })
    expect(await run(r, noReview)).toMatchObject({ outcome: 'hold', reason: expect.stringContaining('Review has not passed') })
    // The order row says V, but the recorded passes say otherwise.
    expect(await run(rig([verifyPass(), pass('review', { commit: LATER })]))).toMatchObject({ outcome: 'hold', reason: expect.stringContaining('do not both name') })
    expect(await run(rig([verifyPass({ commit: LATER })]))).toMatchObject({ outcome: 'hold' })
    expect(r.publish).not.toHaveBeenCalled()
  })

  it('fails without an order', async () => {
    expect(await pullRequestStation(rig([]).kit)({ app, signal: new AbortController().signal, attempt: 1, recovered: false })).toMatchObject({ outcome: 'fail' })
  })

  it('holds while the factory is halted, and without Verify’s evidence', async () => {
    const halted = rig([verifyPass()], { halted: 'owner asked' })
    expect(await run(halted)).toMatchObject({ outcome: 'hold', reason: expect.stringContaining('owner asked') })
    expect(halted.publish).not.toHaveBeenCalled()
    expect(await run(rig([]))).toMatchObject({ outcome: 'hold' })
  })

  it('writes an inert body: agent text sits in code spans, hidden characters are gone', async () => {
    const evil = 'Ping @everyone, fixes #12 <img src=x onerror=alert(1)> [x](http://evil.test)‮'
    const r = rig([
      verifyPass({ howToTry: 'run it\n```\n@octocat close this\n```' }),
      pass('review', { commit: V, findings: [{ severity: 'low', text: `${evil}` }] })
    ])
    const text = bodyOf(await run(r, order({ spec: { title: 'T', scenarios: [{ id: 'S1', kind: 'new', text: evil }] } })))
    expect(text).not.toMatch(/[‮​]/)
    const spans = text.split('\n').filter((l) => /@everyone|#12|<img|evil\.test/.test(l))
    expect(spans.length).toBeGreaterThan(0)
    for (const line of spans) expect(line).toMatch(/`[^`]*(@everyone|#12|<img|evil\.test)[^`]*`/)
    // The agent's multi-line text can't close its own fence: the fence is longer than any run inside.
    expect(text).toContain('````')
    expect(text).toContain('@octocat close this')
  })

  it('shows a partly verified scenario as partly, and never counts it as passed', async () => {
    const r = rig([
      verifyPass({
        results: [{ id: 'S1', outcome: 'partly', commit: V, variations: { total: 4, passed: 4 }, detail: '10,000 of 50,000 rows' }]
      })
    ])
    const text = bodyOf(await run(r))
    expect(text).toContain('Partly verified: `10,000 of 50,000 rows`')
    expect(text).toContain('0 passed, 1 partly verified')
    expect(text).not.toMatch(/: Passed/)
  })

  it('lists everything in notVerified, and puts the CI note in the evidence', async () => {
    const list = ['Windows installer (NSIS/Squirrel)', 'Code signing']
    const res = await run(rig([verifyPass({ notVerified: list })]))
    const text = bodyOf(res)
    for (const n of list) expect(text).toContain(`- \`${n}\``)
    expect(res).toMatchObject({ outcome: 'pass', evidence: { ciReceipt: { head: V, runs: [], note: CI_NOTE } } })
    if (res.outcome === 'pass') expect(evidenceProblems('pull-request', res.evidence)).toEqual([])
  })

  it('is a dry run when publishing is off: it records the plan hash and pushes nothing', async () => {
    const r = rig([verifyPass()])
    const res = await run(r)
    expect(r.publish).not.toHaveBeenCalled()
    expect(res).toMatchObject({ outcome: 'pass', note: NOT_PUBLISHED_NOTE, order: { publish: { dryRun: true } } })
    if (res.outcome === 'pass') expect(res.order?.publish?.planHash).toMatch(/^[0-9a-f]{64}$/)
    expect(r.touched).toEqual([])
  })

  it('holds, and never calls the publisher, when the verified commit adds a link or a submodule', async () => {
    for (const mode of ['120000', '160000']) {
      const r = rig([verifyPass()], { armed: true, tree: [{ path: 'src/counter.ts', blob: 'b'.repeat(40), mode }] })
      expect(await run(r)).toMatchObject({ outcome: 'hold', reason: expect.stringContaining('src/counter.ts') })
      expect(r.publish).not.toHaveBeenCalled()
    }
  })

  it('hands an armed app’s plan to the publisher once, with the same hash it recorded, and takes only a url and head from it', async () => {
    const r = rig([verifyPass()], { armed: true, account: 'factory-bot', publisher: () => ({ url: 'https://github.com/acme/widgets/pull/9', head: V }) })
    const res = await run(r)
    expect(r.publish).toHaveBeenCalledTimes(1)
    const [plan, hash] = r.publish.mock.calls[0] as unknown as [PublishPlan, string]
    expect(plan.commit).toBe(V)
    expect(plan.pr.draft).toBe(true)
    expect(res).toMatchObject({ outcome: 'pass', order: { publish: { planHash: hash, url: 'https://github.com/acme/widgets/pull/9', head: V, dryRun: false } } })
    expect(r.touched).toEqual([])
  })

  it('stays a dry run when an armed publisher answers dryRun, and holds when it throws', async () => {
    const dry = await run(rig([verifyPass()], { armed: true, account: 'factory-bot' }))
    expect(dry).toMatchObject({ outcome: 'pass', order: { publish: { dryRun: true } } })
    const failing = await run(
      rig([verifyPass()], {
        armed: true,
        account: 'factory-bot',
        publisher: () => {
          throw new Error('gh is not signed in')
        }
      })
    )
    expect(failing).toMatchObject({ outcome: 'hold', reason: expect.stringContaining('gh is not signed in') })
  })

  it('never calls or names a merge', () => {
    const src = readFileSync(new URL('../src/main/factoryStations/pullRequest.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/\bmerge/i)
  })
})
