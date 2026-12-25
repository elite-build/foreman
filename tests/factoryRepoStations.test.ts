// Spec, Tests and Build for an adopted repository (docs/research/software-factory-adopt.md §2.5), on real git with the source on
// this computer, a fake agent writing into the checkout, and a box that answers with recorded vitest JSON.
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { StationContext } from '../src/main/factory'
import { appGitDir, createAppGit } from '../src/main/factoryStations/appGit'
import type { AgentResult, AgentRun, BoxRun, StationKit } from '../src/main/factoryStations/kit'
import { profileFingerprint } from '../src/main/factoryStations/profile'
import { buildStation } from '../src/main/factoryStations/build'
import { specStation } from '../src/main/factoryStations/spec'
import { testsStation } from '../src/main/factoryStations/tests'
import type { FactoryApp, FactoryOrder } from '../src/shared/factory'
import { parseRepoProfile, repoProfileToml } from '../src/shared/factoryRepoProfile'
import { orderTestDirs, scopeCheck } from '../src/shared/factoryScope'
import { parseResults, withAssertionErrors } from '../src/shared/factoryResults'
import { makeRepo, tempDir } from './helpers'

const OWN = readFileSync(path.join(__dirname, 'fixtures', 'factory-adopt', 'foreman.factory.toml'), 'utf8')
const PROFILE = parseRepoProfile(OWN).profile!
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })

const vitestJson = (dir: string, files: string[], status: (file: string) => 'passed' | 'failed', message = 'TestingLibraryElementError: Unable to find role'): string => {
  const testResults = files.map((f) => {
    const s = status(f)
    const id = /S\d+/.exec(path.basename(f))![0]
    return { name: path.join(dir, f).replaceAll('\\', '/'), status: s, assertionResults: [{ title: `${id}: x`, status: s, failureMessages: s === 'failed' ? [message] : [] }] }
  })
  const failed = testResults.filter((t) => t.status === 'failed').length
  return JSON.stringify({ testResults, numTotalTests: testResults.length, numFailedTests: failed, success: !failed })
}

async function rig() {
  const source = await makeRepo()
  for (const [file, text] of Object.entries({
    'package.json': '{"name":"shop","scripts":{"typecheck":"tsc"}}\n',
    'package-lock.json': '{}\n',
    'src/a.ts': 'export const a = 1\n',
    'tests/old.test.ts': 'old\n',
    'AGENTS.md': '# Rules\n'
  })) {
    await mkdir(path.dirname(path.join(source, file)), { recursive: true })
    await writeFile(path.join(source, file), text)
  }
  git(source, 'add', '-A')
  git(source, 'commit', '-qm', 'files')
  const base = git(source, 'rev-parse', 'HEAD').trim()

  const data = await tempDir('foreman-repo-stations-')
  const app = {
    id: 'abc12345-0000',
    name: 'shop',
    folder: path.join(data, 'repos', 'shop'),
    source: { kind: 'repo', url: source, base: 'main', baseCommit: base, profile: { blob: '0', fingerprint: profileFingerprint(PROFILE) } }
  } as unknown as FactoryApp
  const appGit = createAppGit(app.folder, appGitDir(data, app.id), data)
  await appGit.init()
  await appGit.fetchRef(source, 'main')
  await appGit.checkoutAt(base)

  const blobs = [OWN]
  const records = new Map<string, unknown>()
  let agent: (a: AgentRun) => Promise<Partial<AgentResult>> = async () => ({})
  const boxRuns: BoxRun[] = []
  let status: (file: string) => 'passed' | 'failed' = () => 'failed'
  const orders: FactoryOrder[] = []
  let n = 0
  const kit = {
    git: () => appGit,
    blobs: { get: (s: string) => blobs[Number(s)], put: (t: string) => String(blobs.push(t) - 1) },
    records: { get: (k: string) => records.get(k), put: (k: string, v: unknown) => void records.set(k, v) },
    orders: () => orders,
    events: () => [],
    cacheDir: (_a: string, k: string) => path.join(data, 'cache', k),
    scratch: async () => {
      const dir = path.join(data, `scratch-${++n}`)
      await mkdir(dir, { recursive: true })
      return { dir, dispose: async () => undefined }
    },
    agent: { run: async (a: AgentRun): Promise<AgentResult> => ({ stop: 'done', finalText: 'Done.', turns: 1, ...(await agent(a)) }) },
    box: {
      run: async (r: BoxRun) => {
        boxRuns.push(r)
        const command = r.command[2]
        const ok = (stdout = '') => ({ code: 0, stdout, stderr: '', timedOut: false, aborted: false })
        if (command.startsWith('npx vitest run')) {
          const files = [...command.matchAll(/'([^']+)'/g)].map((m) => m[1])
          return ok(vitestJson(r.folder!, files, status))
        }
        return ok()
      }
    }
  } as unknown as StationKit

  const order = {
    id: 'o1',
    appId: app.id,
    seq: 1,
    spec: { title: 'Prompt tags', scenarios: [{ id: 'S1', kind: 'new', text: 'shows a tag' }], paths: ['src/**', 'tests/**'] }
  } as unknown as FactoryOrder
  orders.push(order)
  const ctx = (): StationContext => ({ app, order, signal: new AbortController().signal, attempt: 1, recovered: false })
  const write = async (rel: string, text: string) => {
    await mkdir(path.dirname(path.join(app.folder, rel)), { recursive: true })
    await writeFile(path.join(app.folder, rel), text)
  }
  return { app, order, orders, ctx, kit, base, source, appGit, records, boxRuns, write, setAgent: (f: typeof agent) => (agent = f), setStatus: (f: typeof status) => (status = f), blobs }
}
type Rig = Awaited<ReturnType<typeof rig>>

const PR = 'Title: Save prompts with tags\nSummary: Tags.\nWhy: Finding.\nRelease note: Added: Tags.\nPaths: src/**, tests/**\n'
const writeSpec = (r: Rig, over: Record<string, string> = {}) =>
  r.setAgent(async () => {
    for (const [f, t] of Object.entries({ 'spec.md': 'What.', 'scenarios.md': '- S1 [new] shows a tag\n', 'pr.md': PR, ...over })) await r.write(`.factory/orders/1/${f}`, t)
    return {}
  })

async function specced() {
  const r = await rig()
  writeSpec(r)
  const result = await specStation(r.kit)(r.ctx())
  expect((result as { reason?: string }).reason).toBeUndefined()
  Object.assign(r.order, (result as { order: object }).order, { spec: (result as { spec: object }).spec })
  return r
}
const dirs = () => orderTestDirs(PROFILE, 'Save prompts with tags', 1)
const writeTests = (r: Rig) =>
  r.setAgent(async () => {
    await r.write(`${dirs().visible}/S1.test.ts`, 'visible')
    await r.write('.factory/withheld/1/S1.v1.test.ts', 'hidden-one')
    await r.write('.factory/withheld/1/S1.v2.test.ts', 'hidden-two')
    return {}
  })
async function tested() {
  const r = await specced()
  writeTests(r)
  const result = await testsStation(r.kit)(r.ctx())
  expect((result as { reason?: string }).reason).toBeUndefined()
  Object.assign(r.order, (result as { order: object }).order)
  return r
}

const walk = async (dir: string): Promise<string[]> => (await readdir(dir, { recursive: true })).map(String)

describe('Spec on an adopted repository', () => {
  it('starts from a fresh origin/main, keeps its files as blobs, and commits nothing', async () => {
    const r = await rig()
    await writeFile(path.join(r.source, 'new.txt'), 'x')
    git(r.source, 'add', '-A')
    git(r.source, 'commit', '-qm', 'main moved')
    const next = git(r.source, 'rev-parse', 'HEAD').trim()
    writeSpec(r)
    const result = await specStation(r.kit)(r.ctx())
    expect(result).toMatchObject({ outcome: 'pass', commit: next, order: { packetCommit: next }, spec: { title: 'Save prompts with tags', why: 'Finding.', releaseNote: ['Added: Tags.'], paths: ['src/**', 'tests/**'] } })
    expect(await r.appGit.orderRef(1)).toBe(next)
    expect(await r.appGit.head()).toBe(next)
    expect(existsSync(path.join(r.app.folder, '.factory'))).toBe(false)
  })

  it('fails a stray write and a title that breaks the rule, and waits for an order it depends on', async () => {
    const r = await rig()
    r.setAgent(async () => {
      await r.write('src/a.ts', 'changed')
      return {}
    })
    expect(await specStation(r.kit)(r.ctx())).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('src/a.ts') })
    writeSpec(r, { 'pr.md': PR.replace('Save prompts with tags', 'Save prompts with tags.') })
    expect(await specStation(r.kit)(r.ctx())).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('period') })
    r.orders.push({ id: 'o0', seq: 0, spec: { title: 't', scenarios: [] } } as unknown as FactoryOrder)
    r.order.spec.dependsOn = [0]
    expect(await specStation(r.kit)(r.ctx())).toMatchObject({ outcome: 'hold', reason: 'Waits for: #0 to merge.' })
  })

  it('holds when main’s profile changed, keeping the new one to confirm', async () => {
    const r = await rig()
    await mkdir(path.join(r.source, '.foreman'), { recursive: true })
    const changed = repoProfileToml({ ...PROFILE, env: { CI: '2' } })
    await writeFile(path.join(r.source, '.foreman', 'factory.toml'), changed)
    git(r.source, 'add', '-A')
    git(r.source, 'commit', '-qm', 'profile')
    expect(await specStation(r.kit)(r.ctx())).toMatchObject({ outcome: 'hold', reason: expect.stringContaining('confirm it again'), artifacts: [{ text: changed }] })
  })
})

describe('Tests on an adopted repository', () => {
  it('commits the visible tests alone as B: the variations are blobs, never in history or the checkout', async () => {
    const r = await tested()
    const b = r.order.baseline!.commit
    const files = (await r.appGit.lsTree(b)).map((f) => f.path)
    expect(files).toContain(`${dirs().visible}/S1.test.ts`)
    expect(files.filter((f) => f.startsWith('.factory') || f.includes('withheld') || /\.v\d/.test(f))).toEqual([])
    expect((await walk(r.app.folder)).filter((f) => /\.v\d|\.factory/.test(f))).toEqual([])
    expect(r.order.baseline!.withheld.map((w) => r.blobs[Number(w.blob)])).toEqual(['hidden-one', 'hidden-two'])
    expect(await r.appGit.orderRef(1)).toBe(b)
    // The run had them where Verify will: the visible folder and the withheld one.
    expect(r.boxRuns.at(-1)!.command[2]).toContain(`${dirs().withheld}/S1.v1.test.ts`)
  })

  it('refuses a new scenario whose tests pass on the base, or a changed file outside the test folder', async () => {
    const r = await specced()
    writeTests(r)
    r.setStatus(() => 'passed')
    expect(await testsStation(r.kit)(r.ctx())).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('"new"') })
    r.setAgent(async () => {
      await r.write('src/a.ts', 'x')
      return {}
    })
    expect(await testsStation(r.kit)(r.ctx())).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('outside') })
  })

  it('counts a Testing Library error as an assertion only with the profile’s list', async () => {
    const text = vitestJson('/x', ['S1.test.ts'], () => 'failed')
    expect(parseResults(text, 'vitest-json').tests[0].failure).toBe('error')
    expect(withAssertionErrors(parseResults(text, 'vitest-json'), ['TestingLibraryElementError']).tests[0].failure).toBe('assertion')
  })
})

describe('Build on an adopted repository', () => {
  it('commits the builder’s work on the order’s ref, with the profile’s environment', async () => {
    const r = await tested()
    let env: Record<string, string> = {}
    r.setAgent(async (a) => {
      env = a.box.env ?? {}
      expect(a.prompt).toContain('npm run docs:cli')
      expect(a.prompt).toContain('Repository rules "AGENTS.md"')
      await r.write('src/a.ts', 'export const a = 2\n')
      return {}
    })
    const result = await buildStation(r.kit)(r.ctx())
    expect((result as { reason?: string }).reason).toBeUndefined()
    expect(result).toMatchObject({ outcome: 'pass' })
    expect(env.FOREMAN_DATA_DIR.startsWith(r.app.folder.replaceAll('\\', '/'))).toBe(false)
    expect(await r.appGit.orderRef(1)).toBe((result as { commit: string }).commit)
  })

  it('fails a protected change and puts it back before the next try; a stop block holds', async () => {
    const r = await tested()
    r.setAgent(async () => {
      await r.write('tests/old.test.ts', 'weakened')
      await r.write('src/a.ts', 'export const a = 3\n')
      return {}
    })
    expect(await buildStation(r.kit)(r.ctx())).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('tests/old.test.ts') })
    let seen = ''
    r.setAgent(async () => {
      seen = await readFile(path.join(r.app.folder, 'tests/old.test.ts'), 'utf8')
      return { finalText: '```json\n{"stop":{"why":"Needs a component.","ask":"Add it to ui/."}}\n```' }
    })
    expect(await buildStation(r.kit)(r.ctx())).toEqual({ outcome: 'hold', reason: 'Needs a component.', reopenWhen: 'Add it to ui/.' })
    expect(seen.replace(/\r/g, '')).toBe('old\n')
  })
})

describe('scopeCheck', () => {
  const base = { profile: PROFILE, paths: ['src/**', 'tests/**', 'tests/promptTemplates.test.ts'], dependencies: [] as string[], baseFiles: new Set(['tests/promptTemplates.test.ts', 'tests/other.test.ts', 'src/main/db.ts']) }
  it('fails never paths and unnamed existing with_approval files, and only flags what is outside', () => {
    const r = scopeCheck({ ...base, changed: ['.github/workflows/ci.yml', 'tests/promptTemplates.test.ts', 'tests/other.test.ts', 'tests/new.test.ts', 'src/main/db.ts', 'docs/x.md', 'package-lock.json'] })
    expect(r.violations).toEqual(['.github/workflows/ci.yml', 'package-lock.json', 'src/main/db.ts', 'tests/other.test.ts'])
    expect(r.outside).toEqual(['docs/x.md'])
  })
  it('lets an approved dependency change the lockfile, and catches a changed package.json key', () => {
    const r = scopeCheck({ ...base, dependencies: ['zod'], changed: ['package-lock.json', 'package.json'], basePackage: '{"scripts":{"a":"1"}}', candidatePackage: '{"scripts":{"a":"2"}}' })
    expect(r.violations).toEqual(['package.json#scripts'])
  })
})
