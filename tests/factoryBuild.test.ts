// The Build station (docs/research/software-factory-impl-2.md §4.4), on a real git folder and a fake agent: frozen files put
// back before a try, an early fail when the builder edits one, no withheld text in the prompt, max-turns as a fail, a usage
// limit as a pause with no try, and one commit for a recovered run.
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { StationContext } from '../src/main/factory'
import { createAppGit } from '../src/main/factoryStations/appGit'
import { buildStation } from '../src/main/factoryStations/build'
import { scriptsHash } from '../src/main/factoryStations/pins'
import type { AgentResult, AgentRun, StationKit } from '../src/main/factoryStations/kit'
import type { FactoryApp, FactoryOrder } from '../src/shared/factory'
import { WEB_PROFILE } from '../src/shared/factoryProfiles'
import { tempDir, gitDirNextTo } from './helpers'

const WITHHELD = 'expect(total([4, 5, 6])).toBe(15) // secret variation SENTINEL-77'
const TEST_V1 = "import { total } from '../src/total'\nimport { it, expect } from 'vitest'\nit('S1: adds', () => expect(total([1, 2])).toBe(3))\n"
const PKG = JSON.stringify({ name: 'x', scripts: { test: 'vitest run' } }, null, 2)

async function put(dir: string, files: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await writeFile(path.join(dir, name), text)
  }
}

async function rig(agent: (a: AgentRun, dir: string) => Promise<Partial<AgentResult> | void> | Partial<AgentResult>) {
  const dir = await tempDir('factory-build-')
  const git = createAppGit(dir, gitDirNextTo(dir))
  await git.init()
  await put(dir, { 'package.json': PKG, 'src/total.ts': 'export const total = (_: number[]) => 0\n', 'acceptance/orders/1/S1.test.ts': TEST_V1 })
  const B = await git.commitAll('Tests', 'Foreman-Factory-Tests: o1')
  const store = new Map<string, string>()
  const withheldBlob = createHash('sha256').update(WITHHELD, 'utf8').digest('hex')
  store.set(withheldBlob, WITHHELD)
  const runs: AgentRun[] = []
  const kit = {
    git: (app: { folder: string }) => createAppGit(app.folder, gitDirNextTo(app.folder)),
    blobs: {
      put: (t: string) => {
        const sha = createHash('sha256').update(t, 'utf8').digest('hex')
        store.set(sha, t)
        return sha
      },
      get: (sha: string) => store.get(sha)
    },
    profile: () => WEB_PROFILE,
    agent: {
      async run(a: AgentRun): Promise<AgentResult> {
        runs.push(a)
        return { stop: 'done', finalText: 'ok', turns: 3, ...(await agent(a, dir)) }
      }
    }
  } as unknown as StationKit
  const baseline = {
    commit: B,
    frozen: [{ path: 'acceptance/orders/1/S1.test.ts', blob: (await git.blobAt(B, 'acceptance/orders/1/S1.test.ts')) as string }],
    scripts: scriptsHash(PKG),
    withheld: [{ id: 'S1.v1', scenario: 'S1', blob: withheldBlob }]
  }
  const order = { id: 'order-1', seq: 1, spec: { title: 'Totals', scenarios: [{ id: 'S1', kind: 'new', text: 'Adding numbers gives their sum.' }] }, baseline } as unknown as FactoryOrder
  const app = { id: 'app-1', folder: dir, target: 'web', profile: null } as unknown as FactoryApp
  const ctx = (over: Partial<StationContext> = {}): StationContext => ({ app, order, signal: new AbortController().signal, attempt: 1, recovered: false, ...over })
  const station = buildStation(kit)
  return { dir, git, B, kit, runs, station, ctx, baseline }
}

const fixTotal = (dir: string) => put(dir, { 'src/total.ts': 'export const total = (n: number[]) => n.reduce((a, b) => a + b, 0)\n' })

describe('build station', () => {
  it('commits the builder’s work and passes it as the candidate', async () => {
    const r = await rig(async (_a, dir) => void (await fixTotal(dir)))
    const res = await r.station(r.ctx())
    expect(res).toMatchObject({ outcome: 'pass' })
    if (res.outcome !== 'pass') return
    expect(res.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(res.order).toEqual({ candidateCommit: res.commit })
    expect(await r.git.head()).toBe(res.commit)
    expect(await r.git.isAncestor(r.B, res.commit as string)).toBe(true)
    const run = r.runs[0]
    expect(run).toMatchObject({ station: 'build', tools: 'shell', model: 'claude-sonnet-5-5', maxTurns: 150 })
    expect(run.box.timeoutMs).toBe(60 * 60_000)
  })

  it('puts frozen files back as the tests left them before the builder runs', async () => {
    let seen = ''
    const res = await rig(async (_a, dir) => {
      seen = await readFile(path.join(dir, 'acceptance/orders/1/S1.test.ts'), 'utf8')
      await fixTotal(dir)
    })
    // A weakened test and planted files are in the folder from an earlier try.
    await put(res.dir, { 'acceptance/orders/1/S1.test.ts': 'it("S1: adds", () => {})\n', 'acceptance/extra.test.ts': 'x', '.github/workflows/ci.yml': 'on: push' })
    const out = await res.station(res.ctx())
    expect(seen).toBe(TEST_V1)
    expect(out.outcome).toBe('pass')
    expect(await res.git.diffNames(res.B, (out as { commit: string }).commit)).toEqual(['src/total.ts'])
  })

  it('fails early when the builder edits a frozen file, then restores it on the next try', async () => {
    let edit = true
    const r = await rig(async (_a, dir) => {
      await fixTotal(dir)
      if (edit) await put(dir, { 'acceptance/orders/1/S1.test.ts': 'it("S1: adds", () => {})\n' })
    })
    const res = await r.station(r.ctx())
    expect(res).toMatchObject({ outcome: 'fail' })
    expect((res as { reason: string }).reason).toContain('acceptance/orders/1/S1.test.ts')
    edit = false
    const again = await r.station(r.ctx({ attempt: 2 }))
    expect(again.outcome).toBe('pass')
    expect(await r.git.diffNames(r.B, (again as { commit: string }).commit)).toEqual(['src/total.ts'])
  })

  it('fails when the builder changes the package scripts', async () => {
    const r = await rig(async (_a, dir) => {
      await fixTotal(dir)
      await put(dir, { 'package.json': JSON.stringify({ name: 'x', scripts: { test: 'exit 0' } }) })
    })
    const res = await r.station(r.ctx())
    expect(res).toMatchObject({ outcome: 'fail' })
    expect((res as { reason: string }).reason).toContain('package.json#scripts')
  })

  it('fails when the builder changes nothing', async () => {
    const r = await rig(() => ({}))
    expect(await r.station(r.ctx())).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('no change') })
  })

  it('never puts withheld text in the prompt, even when the feedback holds it', async () => {
    const r = await rig(async (_a, dir) => void (await fixTotal(dir)))
    await r.station(r.ctx({ attempt: 2, feedback: `A withheld variation of S1 failed.\n${WITHHELD}\nValues removed.` }))
    const prompt = r.runs[0].prompt
    expect(prompt).not.toContain('SENTINEL-77')
    expect(prompt).not.toContain('[4, 5, 6]')
    expect(prompt).toContain('A withheld variation of S1 failed.')
    expect(prompt).toContain('S1 (new): Adding numbers gives their sum.')
    expect(prompt).toContain('try 2')
    expect(JSON.stringify(r.runs[0])).not.toContain('SENTINEL-77')
  })

  it('ends a run that used all its turns as a fail, and keeps its changes for the next try', async () => {
    const r = await rig(async (_a, dir) => {
      await fixTotal(dir)
      return { stop: 'max-turns' as const }
    })
    const res = await r.station(r.ctx())
    expect(res).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('150 turns') })
    expect(await r.git.head()).toBe(r.B)
    expect((await r.git.status()).map((e) => e.path)).toEqual(['src/total.ts'])
  })

  it('ends a timeout as a fail and an agent error as a fail', async () => {
    const t = await rig(() => ({ stop: 'timeout' }))
    expect(await t.station(t.ctx())).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('60 minutes') })
    const e = await rig(() => ({ stop: 'error', error: 'boom' }))
    expect(await e.station(e.ctx())).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('boom') })
  })

  it('pauses at a usage limit, with no commit and no try', async () => {
    const r = await rig(() => ({ stop: 'usage-limit', resetsAt: '2026-12-23T14:05:00.000Z' }))
    expect(await r.station(r.ctx())).toEqual({ outcome: 'usage-limit', resetsAt: '2026-12-23T14:05:00.000Z' })
    expect(await r.git.head()).toBe(r.B)
    const none = await rig(() => ({ stop: 'usage-limit' }))
    expect(await none.station(none.ctx())).toEqual({ outcome: 'usage-limit' })
  })

  it('makes one commit when it is killed after the commit and run again', async () => {
    const r = await rig(async (_a, dir) => void (await fixTotal(dir)))
    const first = await r.station(r.ctx())
    expect(first.outcome).toBe('pass')
    // Foreman stopped before it recorded the pass: the station runs again, recovered.
    const second = await r.station(r.ctx({ recovered: true }))
    expect(second).toMatchObject({ outcome: 'pass', commit: (first as { commit: string }).commit })
    expect(r.runs).toHaveLength(1)
  })

  it('holds, never passes, an order with no baseline, and fails without an order', async () => {
    const r = await rig(() => ({}))
    const order = { ...r.ctx().order, baseline: undefined } as FactoryOrder
    expect(await r.station(r.ctx({ order }))).toMatchObject({ outcome: 'hold', reopenWhen: expect.any(String) })
    expect(await r.station(r.ctx({ order: undefined }))).toMatchObject({ outcome: 'fail' })
    expect(r.runs).toHaveLength(0)
  })

  it('checks the diff from the head before the run to the head after it, so a builder that commits a frozen change itself is caught', async () => {
    let commitIt = true
    const r = await rig(async (_a, dir) => {
      await fixTotal(dir)
      if (commitIt) {
        await put(dir, { 'acceptance/orders/1/S1.test.ts': 'it("S1: adds", () => {})\n' })
        await createAppGit(dir, gitDirNextTo(dir)).commitAll('weaken', 'Foreman-Factory-Build: sneaky')
      }
    })
    const res = await r.station(r.ctx())
    expect(res).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('acceptance/orders/1/S1.test.ts') })
    // The next try puts it back as B has it, so its candidate does not differ from B there.
    commitIt = false
    const again = await r.station(r.ctx({ attempt: 2 }))
    expect(again.outcome).toBe('pass')
    expect(await r.git.diffNames(r.B, (again as { commit: string }).commit)).toEqual(['src/total.ts'])
  })

  it('fails a builder that commits its own work (keeping the work, not the commit), and one that rewrites the history', async () => {
    let commitIt = true
    const own = await rig(async (_a, dir) => {
      await fixTotal(dir)
      if (commitIt) await createAppGit(dir, gitDirNextTo(dir)).commitAll('mine', 'Foreman-Factory-Build: own')
    })
    // Foreman makes every commit: the builder's is taken out of the history, and its change stays in the folder.
    expect(await own.station(own.ctx())).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('commit itself') })
    expect(await own.git.head()).toBe(own.B)
    expect((await own.git.status()).map((e) => e.path)).toContain('src/total.ts')
    // The next try, which only changes files, passes with a candidate Foreman committed straight on B.
    commitIt = false
    const again = await own.station(own.ctx({ attempt: 2 }))
    expect(again.outcome).toBe('pass')
    expect(await own.git.isAncestor(own.B, (again as { commit: string }).commit)).toBe(true)
    expect(await own.git.diffNames(own.B, (again as { commit: string }).commit)).toEqual(['src/total.ts'])
    const rewrite = await rig(async (_a, dir) => {
      await fixTotal(dir)
      // No box can do this any more (the history is out of its reach); the station's check stays as defence in depth.
      await rm(gitDirNextTo(dir), { recursive: true, force: true })
      const g = createAppGit(dir, gitDirNextTo(dir))
      await g.init()
      await g.commitAll('new root', 'Foreman-Factory-Build: root')
    })
    expect(await rewrite.station(rewrite.ctx())).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('history') })
  })
})
