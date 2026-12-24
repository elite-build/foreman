// The Tests station (O2): withheld variations never reach the folder or commit B, the baseline must be red for the right
// reason, and commit B is made once. Real git in a temporary folder; the box and the agent are fakes.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createAppGit } from '../src/main/factoryStations/appGit'
import type { AgentResult, AgentRun, BoxResult, BoxRun, StationKit } from '../src/main/factoryStations/kit'
import { scriptsHash, testsMarker, testsStation, testsTrailer } from '../src/main/factoryStations/tests'
import type { StationContext } from '../src/main/factory'
import type { FactoryApp, FactoryOrder, FactoryScenario } from '../src/shared/factory'
import { WEB_PROFILE, type TargetProfile } from '../src/shared/factoryProfiles'
import { tempDir, gitDirNextTo } from './helpers'

const SECRET = 'SECRET_WITHHELD_VALUE_9137'
const PACKAGE = JSON.stringify({ name: 'acme', scripts: { test: 'vitest run' } })

type Behaviour = 'assert' | 'error' | 'pass'

const profile: TargetProfile = { ...WEB_PROFILE, install: 'npm ci', acceptance: { dir: 'acceptance', command: 'npx vitest run --reporter=json', results: 'vitest-json' } }

function vitestJson(files: Record<string, Behaviour>): string {
  const testResults = Object.entries(files).map(([name, b]) => {
    const scenario = /S(\d+)/.exec(name)?.[1] ?? '0'
    const failed = b !== 'pass'
    return {
      name,
      status: failed ? 'failed' : 'passed',
      assertionResults: [
        {
          ancestorTitles: [],
          title: `S${scenario}: checks the behaviour`,
          status: failed ? 'failed' : 'passed',
          failureMessages: b === 'assert' ? ['AssertionError: expected 1 to be 2'] : b === 'error' ? ['ReferenceError: totalOf is not defined'] : []
        }
      ]
    }
  })
  const all = testResults.flatMap((r) => r.assertionResults)
  return JSON.stringify({ numTotalTests: all.length, numFailedTests: all.filter((a) => a.status === 'failed').length, success: all.every((a) => a.status === 'passed'), testResults })
}

const scenario = (id: string, kind: 'new' | 'keep'): FactoryScenario => ({ id, kind, text: `${id} text` })

interface Rig {
  kit: StationKit
  app: FactoryApp
  order: FactoryOrder
  git: ReturnType<typeof createAppGit>
  base: string
  boxRuns: BoxRun[]
  agentRuns: AgentRun[]
  scratchFiles: Record<string, string>[]
  blobs: Map<string, string>
  ctx(): StationContext
}

interface RigOptions {
  scenarios?: FactoryScenario[]
  // The files the agent writes, relative to the app folder
  files?: Record<string, string>
  agent?: Partial<AgentResult>
  // What each test file does on the baseline, by file name
  behaviour?: (file: string) => Behaviour
}

async function rig(opts: RigOptions = {}): Promise<Rig> {
  const dir = await tempDir('factory-tests-station-')
  const folder = path.join(dir, 'app')
  const scratchRoot = path.join(dir, 'scratch')
  await mkdir(folder, { recursive: true })
  const git = createAppGit(folder, gitDirNextTo(folder))
  await git.init()
  await mkdir(path.join(folder, 'acceptance', 'harness'), { recursive: true })
  await writeFile(path.join(folder, 'package.json'), PACKAGE)
  await writeFile(path.join(folder, 'acceptance', 'harness', 'setup.ts'), 'export {}\n')
  const base = await git.commitAll('Starter', 'Foreman-Factory-Setup: app-1')

  const scenarios = opts.scenarios ?? [scenario('S1', 'new'), scenario('S2', 'keep')]
  const files =
    opts.files ??
    Object.fromEntries(
      scenarios.flatMap((s) => [
        [`acceptance/orders/1/${s.id}.test.ts`, `// visible ${s.id}\n`],
        [`acceptance/orders/1/.withheld/${s.id}.v1.test.ts`, `// ${s.id} v1 ${SECRET}\n`],
        [`acceptance/orders/1/.withheld/${s.id}.v2.test.ts`, `// ${s.id} v2 ${SECRET}\n`]
      ])
    )
  const behaviour = opts.behaviour ?? ((f: string) => (/S1/.test(f) ? 'assert' : 'pass'))
  const blobs = new Map<string, string>()
  const boxRuns: BoxRun[] = []
  const agentRuns: AgentRun[] = []
  const scratchFiles: Record<string, string>[] = []
  let n = 0

  const walk = async (root: string, rel = ''): Promise<string[]> => {
    const out: string[] = []
    for (const e of await readdir(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) out.push(...(await walk(root, r)))
      else out.push(r)
    }
    return out
  }

  const kit = {
    git: (app: { folder: string }) => createAppGit(app.folder, gitDirNextTo(app.folder)),
    profile: () => profile,
    blobs: { put: (t: string) => { const k = `blob${blobs.size}-${t.length}-${[...t].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)}`; blobs.set(k, t); return k }, get: (k: string) => blobs.get(k) },
    scratch: async () => {
      const d = path.join(scratchRoot, `s${++n}`)
      await mkdir(d, { recursive: true })
      return { dir: d, dispose: () => rm(d, { recursive: true, force: true }) }
    },
    agent: {
      run: async (a: AgentRun): Promise<AgentResult> => {
        agentRuns.push(a)
        if (!opts.agent?.stop || opts.agent.stop === 'done') {
          for (const [name, text] of Object.entries(files)) {
            await mkdir(path.dirname(path.join(folder, name)), { recursive: true })
            await writeFile(path.join(folder, name), text)
          }
        }
        return { stop: 'done', finalText: 'ok', turns: 3, ...opts.agent }
      }
    },
    box: {
      run: async (r: BoxRun): Promise<BoxResult> => {
        boxRuns.push(r)
        const ok: BoxResult = { code: 0, stdout: '', stderr: '', timedOut: false, aborted: false }
        // The variations are never in the app's copy, not even for the acceptance run: nothing the app runs can see one
        for (const s of scenarios) expect(existsSync(path.join(r.folder!, `acceptance/orders/1/${s.id}.v1.test.ts`))).toBe(false)
        if (!r.judge) {
          expect(r.judge).toBeUndefined()
          return ok
        }
        // The acceptance run: the tests are in the judge's own folder, in another container, never in the app's
        expect(r.judge).toBeDefined()
        expect(r.judge!.folder).not.toBe(r.folder)
        expect(r.proxy).toBe('none')
        const all = await walk(r.judge!.folder, 'acceptance/orders/1')
        scratchFiles.push(Object.fromEntries(await Promise.all(all.map(async (f) => [f, await readFile(path.join(r.judge!.folder, f), 'utf8')] as const))))
        const tests = Object.fromEntries(all.filter((f) => /\.test\.ts$/.test(f)).map((f) => [path.join(r.folder!, f), behaviour(path.basename(f))]))
        // A red baseline exits non-zero
        return { ...ok, code: 1, stdout: `${vitestJson(tests)}\n` }
      }
    }
  } as unknown as StationKit

  const app = { id: 'a1b2c3d4-0000-0000-0000-000000000000', name: 'acme', folder, target: 'web', profile: null } as unknown as FactoryApp
  const order = { id: 'order-1', appId: app.id, seq: 1, packetCommit: base, spec: { title: 'Totals', scenarios }, files: { 'spec.md': kit.blobs.put('The spec says totals add up.') } } as unknown as FactoryOrder
  const ctx = (): StationContext => ({ app, order, signal: new AbortController().signal, attempt: 1, recovered: false })
  return { kit, app, order, git, base, boxRuns, agentRuns, scratchFiles, blobs, ctx }
}

const gitOut = (cwd: string, args: string[]): string => execFileSync('git', [`--git-dir=${gitDirNextTo(cwd)}`, `--work-tree=${cwd}`, '-c', 'core.bare=false', ...args], { cwd, encoding: 'utf8', windowsHide: true }).trim()

describe('Tests station', () => {
  it('writes the tests, keeps the variations out of the folder and out of commit B, and passes with the baseline', async () => {
    const r = await rig()
    const res = await testsStation(r.kit)(r.ctx())
    expect(res.outcome).toBe('pass')
    if (res.outcome !== 'pass') return
    const b = res.commit!
    expect(res.order?.baseline?.commit).toBe(b)
    expect(await r.git.head()).toBe(b)
    expect(gitOut(r.app.folder, ['log', '-1', '--format=%B', b])).toContain(testsTrailer('order-1'))

    // Absent from the folder, from B's tree and from every blob git holds
    expect(existsSync(path.join(r.app.folder, 'acceptance/orders/1/.withheld'))).toBe(false)
    const tree = gitOut(r.app.folder, ['ls-tree', '-r', '--name-only', b]).split('\n')
    expect(tree.filter((p) => /withheld|\.v\d\./.test(p))).toEqual([])
    expect(tree).toEqual(expect.arrayContaining(['acceptance/orders/1/S1.test.ts', 'acceptance/orders/1/S2.test.ts', testsMarker(1)]))
    for (const p of tree) expect(gitOut(r.app.folder, ['show', `${b}:${p}`])).not.toContain(SECRET)
    expect(gitOut(r.app.folder, ['status', '--short'])).toBe('')

    // They went into the blob store, by id, and the baseline run saw them in its scratch copy
    const w = res.order!.baseline!.withheld
    expect(w.map((x) => x.id)).toEqual(['S1.v1', 'S1.v2', 'S2.v1', 'S2.v2'])
    expect(w.map((x) => x.scenario)).toEqual(['S1', 'S1', 'S2', 'S2'])
    for (const x of w) expect(r.blobs.get(x.blob)).toContain(SECRET)
    expect(Object.keys(r.scratchFiles[0]).sort()).toEqual(['acceptance/orders/1/S1.test.ts', 'acceptance/orders/1/S1.v1.test.ts', 'acceptance/orders/1/S1.v2.test.ts', 'acceptance/orders/1/S2.test.ts', 'acceptance/orders/1/S2.v1.test.ts', 'acceptance/orders/1/S2.v2.test.ts'])
    // The marker lists blob ids, never their text
    expect(await readFile(path.join(r.app.folder, testsMarker(1)), 'utf8')).not.toContain(SECRET)

    // The agent was never asked to run anything, and the prompt carries the scenarios as data
    expect(r.agentRuns).toHaveLength(1)
    expect(r.agentRuns[0]).toMatchObject({ tools: 'write', station: 'tests' })
    expect(r.agentRuns[0].prompt).toContain('S1 (new)')
    // The frozen blobs and the scripts hash come from B
    expect(res.order!.baseline!.frozen.map((f) => f.path)).toEqual(expect.arrayContaining(['acceptance/orders/1/S1.test.ts', 'acceptance/harness/setup.ts', testsMarker(1)]))
    expect(res.order!.baseline!.scripts).toBe(scriptsHash(PACKAGE))
    // Install in the box with the package proxy, then the build (the harness runs the built app) and the tests with none
    expect(r.boxRuns.map((x) => [x.proxy, x.command[2]])).toEqual([['packages', profile.install], ['none', 'npm run build'], ['none', expect.stringContaining('acceptance/orders/1/')]])
  })

  it('fails a "new" scenario whose test passes, leaving no commit and no files', async () => {
    const r = await rig({ behaviour: () => 'pass' })
    const res = await testsStation(r.kit)(r.ctx())
    expect(res).toMatchObject({ outcome: 'fail' })
    expect((res as { reason: string }).reason).toMatch(/S1.*"new".*pass/)
    expect(await r.git.head()).toBe(r.base)
    expect(gitOut(r.app.folder, ['status', '--short'])).toBe('')
    // No file is left behind (an empty folder may be)
    const left = await readdir(path.join(r.app.folder, 'acceptance/orders'), { recursive: true, withFileTypes: true })
    expect(left.filter((e) => e.isFile())).toEqual([])
  })

  it('holds, never passes, an order Spec never pinned, and fails without an order', async () => {
    const r = await rig()
    const unpinned = { ...r.order, packetCommit: undefined } as FactoryOrder
    expect(await testsStation(r.kit)({ ...r.ctx(), order: unpinned })).toMatchObject({ outcome: 'hold', reopenWhen: expect.stringContaining('Spec') })
    expect(await testsStation(r.kit)({ ...r.ctx(), order: undefined })).toMatchObject({ outcome: 'fail' })
    expect(r.agentRuns).toHaveLength(0)
  })

  it('refuses a visible test named like a withheld variation, which a variation would overwrite', async () => {
    const r = await rig({
      scenarios: [scenario('S1', 'new')],
      files: {
        'acceptance/orders/1/S1.test.ts': '// visible\n',
        'acceptance/orders/1/S1.v1.test.ts': '// disguised as a variation\n',
        'acceptance/orders/1/.withheld/S1.v1.test.ts': `// ${SECRET}\n`,
        'acceptance/orders/1/.withheld/S1.v2.test.ts': `// ${SECRET}\n`
      }
    })
    const res = await testsStation(r.kit)(r.ctx())
    expect(res).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('named like a withheld variation') })
    expect(await r.git.head()).toBe(r.base)
    expect(r.boxRuns).toHaveLength(0)
  })

  it('tells an error from an assertion: a "new" scenario that breaks instead of asserting fails', async () => {
    const r = await rig({ behaviour: (f) => (/S1/.test(f) ? 'error' : 'pass') })
    const res = await testsStation(r.kit)(r.ctx())
    expect(res.outcome).toBe('fail')
    const reason = (res as { reason: string }).reason
    expect(reason).toMatch(/S1 fails for a reason that is not an assertion/)
    // The reason says nothing about the withheld files' content or the failure's values
    expect(reason).not.toContain(SECRET)
    expect(reason).not.toContain('totalOf')
    expect(await r.git.head()).toBe(r.base)
  })

  it('passes when the "new" scenario fails as an assertion, and fails when a "keep" scenario is red', async () => {
    const good = await rig()
    expect((await testsStation(good.kit)(good.ctx())).outcome).toBe('pass')
    const keepRed = await rig({ behaviour: () => 'assert' })
    const res = await testsStation(keepRed.kit)(keepRed.ctx())
    expect(res.outcome).toBe('fail')
    expect((res as { reason: string }).reason).toMatch(/S2.*"keep".*does not pass/)
    // A "keep" variation that is red also fails, even when its visible test passes
    const keepVar = await rig({ behaviour: (f) => (/S1/.test(f) || /S2\.v1/.test(f) ? 'assert' : 'pass') })
    const res2 = await testsStation(keepVar.kit)(keepVar.ctx())
    expect(res2.outcome).toBe('fail')
    expect((res2 as { reason: string }).reason).toMatch(/S2.*"keep".*variations/)
  })

  it('fails a scenario with no visible test, and one with too few variations', async () => {
    const noVisible = await rig({ files: { 'acceptance/orders/1/S1.test.ts': '// s1\n', 'acceptance/orders/1/.withheld/S1.v1.test.ts': 'a', 'acceptance/orders/1/.withheld/S1.v2.test.ts': 'b', 'acceptance/orders/1/.withheld/S2.v1.test.ts': 'c', 'acceptance/orders/1/.withheld/S2.v2.test.ts': 'd' } })
    const r1 = await testsStation(noVisible.kit)(noVisible.ctx())
    expect((r1 as { reason: string }).reason).toMatch(/Scenario S2 has no test/)
    expect(existsSync(path.join(noVisible.app.folder, 'acceptance/orders/1/.withheld'))).toBe(false)

    const few = await rig({ files: { 'acceptance/orders/1/S1.test.ts': '//\n', 'acceptance/orders/1/S2.test.ts': '//\n', 'acceptance/orders/1/.withheld/S1.v1.test.ts': 'a', 'acceptance/orders/1/.withheld/S2.v1.test.ts': 'b', 'acceptance/orders/1/.withheld/S2.v2.test.ts': 'c' } })
    const r2 = await testsStation(few.kit)(few.ctx())
    expect(r2.outcome).toBe('fail')
    expect((r2 as { reason: string }).reason).toMatch(/Scenario S1 has 1 withheld variation;/)
    expect(few.boxRuns).toHaveLength(0)
    expect(await few.git.head()).toBe(few.base)
  })

  it('makes commit B once: a re-run after the commit, before the pass, commits nothing and passes the same', async () => {
    const r = await rig()
    const first = await testsStation(r.kit)(r.ctx())
    expect(first.outcome).toBe('pass')
    const head = await r.git.head()
    const count = gitOut(r.app.folder, ['rev-list', '--count', 'HEAD'])
    expect(count).toBe('2')

    // Recovery: a fresh runner, the same order
    const again = await testsStation(r.kit)({ ...r.ctx(), recovered: true })
    expect(again).toEqual(first)
    expect(await r.git.head()).toBe(head)
    expect(gitOut(r.app.folder, ['rev-list', '--count', 'HEAD'])).toBe(count)
    // It neither ran the agent nor the box again
    expect(r.agentRuns).toHaveLength(1)
    expect(r.boxRuns).toHaveLength(3)
  })

  it('after a reopen at Spec, an older B still in the tree is not taken for this run\'s commit', async () => {
    const r = await rig()
    await testsStation(r.kit)(r.ctx())
    // Spec runs again on top of B (and of whatever Build added): the old marker is still in HEAD's tree, for the same order.
    await writeFile(path.join(r.app.folder, 'factory-spec-again.md'), 'a revised spec\n')
    const spec = await r.git.commitAll('Spec for work order 1, again', 'Foreman-Factory-Spec: order-1')
    expect(await r.git.readAt(spec, testsMarker(1))).toBeDefined()
    const res = await testsStation(r.kit)({ ...r.ctx(), order: { ...r.order, packetCommit: spec } as FactoryOrder })
    // The writer ran again and a new B was made on the new pin; the old marker did not pass the station.
    expect(r.agentRuns).toHaveLength(2)
    expect(res).toMatchObject({ outcome: 'pass' })
    expect(res.outcome === 'pass' && res.commit).not.toBe(spec)
    expect(res.outcome === 'pass' && res.order?.baseline?.commit).toBe(await r.git.head())
  })

  it('does not take another order\'s commit for its own', async () => {
    const r = await rig()
    await testsStation(r.kit)(r.ctx())
    const other = { ...r.order, id: 'order-2' } as FactoryOrder
    const res = await testsStation(r.kit)({ ...r.ctx(), order: other })
    // order 2's folder is the same seq here, so it runs again and commits its own B
    expect(res.outcome).toBe('pass')
    expect(r.agentRuns).toHaveLength(2)
    expect(gitOut(r.app.folder, ['rev-list', '--count', 'HEAD'])).toBe('3')
  })

  it('removes and fails a write outside the order\'s folder', async () => {
    const r = await rig({
      files: { 'acceptance/orders/1/S1.test.ts': '//\n', 'src/hack.ts': 'export {}\n', 'package.json': '{"scripts":{"test":"exit 0"}}' }
    })
    const res = await testsStation(r.kit)(r.ctx())
    expect(res.outcome).toBe('fail')
    expect((res as { reason: string }).reason).toMatch(/src\/hack\.ts/)
    expect(existsSync(path.join(r.app.folder, 'src/hack.ts'))).toBe(false)
    expect(await readFile(path.join(r.app.folder, 'package.json'), 'utf8')).toBe(PACKAGE)
    expect(await r.git.head()).toBe(r.base)
  })

  it('rejects a withheld file with the wrong name, and a stray file under .withheld', async () => {
    const r = await rig({ files: { 'acceptance/orders/1/S1.test.ts': '//\n', 'acceptance/orders/1/S2.test.ts': '//\n', 'acceptance/orders/1/.withheld/notes.txt': SECRET } })
    const res = await testsStation(r.kit)(r.ctx())
    expect(res.outcome).toBe('fail')
    expect((res as { reason: string }).reason).toMatch(/not named S<k>\.v<j>\.test\.ts/)
    expect(existsSync(path.join(r.app.folder, 'acceptance/orders/1/.withheld'))).toBe(false)
  })

  it('maps the agent\'s stops: usage limit pauses, the rest fail', async () => {
    const limit = await rig({ agent: { stop: 'usage-limit', resetsAt: '2026-12-24T00:00:00.000Z' } })
    expect(await testsStation(limit.kit)(limit.ctx())).toEqual({ outcome: 'usage-limit', resetsAt: '2026-12-24T00:00:00.000Z' })
    const max = await rig({ agent: { stop: 'max-turns' } })
    expect(await testsStation(max.kit)(max.ctx())).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('turns') })
    expect(await max.git.head()).toBe(max.base)
  })

  it('fails when the packages will not install, with the log tail', async () => {
    const r = await rig()
    const run = r.kit.box.run
    r.kit.box.run = async (b) => (b.proxy === 'packages' ? { code: 1, stdout: '', stderr: 'npm ERR! no network', timedOut: false, aborted: false } : run(b))
    const res = await testsStation(r.kit)(r.ctx())
    expect(res).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('npm ERR! no network') })
    expect(await r.git.head()).toBe(r.base)
  })

  it('hashes package.json scripts independent of key order', () => {
    expect(scriptsHash('{"scripts":{"a":"1","b":"2"}}')).toBe(scriptsHash('{"scripts":{"b":"2","a":"1"},"name":"x"}'))
    expect(scriptsHash('{"scripts":{"a":"1"}}')).not.toBe(scriptsHash('{"scripts":{"a":"2"}}'))
    expect(scriptsHash(undefined)).toBe(scriptsHash('{}'))
  })
})
