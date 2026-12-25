// Spec, Tests and Build for an adopted repository (docs/research/software-factory-adopt.md §2.5), on real git with the source on
// this computer, a fake agent writing into the checkout, and a box that answers with recorded vitest JSON.
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { StationContext } from '../src/main/factory'
import { SCHEMA_VERSION } from '../src/main/db'
import { appGitDir, createAppGit } from '../src/main/factoryStations/appGit'
import type { AgentResult, AgentRun, BoxRun, StationKit } from '../src/main/factoryStations/kit'
import { profileFingerprint } from '../src/main/factoryStations/profile'
import { buildStation } from '../src/main/factoryStations/build'
import { FACTORY_MODELS } from '../src/main/factoryStations/kit'
import { ProfileChanged, rebaseOntoMain, type Rebased } from '../src/main/factoryRefresh'
import { ORDER_LINE, REPO_ORDER_LINE, lineStep } from '../src/shared/factory'
import { reviewStation } from '../src/main/factoryStations/review'
import { specStation } from '../src/main/factoryStations/spec'
import { verifyStation } from '../src/main/factoryStations/verify'
import { testsStation } from '../src/main/factoryStations/tests'
import { evidenceProblems, type FactoryApp, type FactoryOrder } from '../src/shared/factory'
import { editedMigrations, migrationList, weakenedTest } from '../src/shared/factoryCandidate'
import { parseRepoProfile, repoProfileToml } from '../src/shared/factoryRepoProfile'
import { orderTestDirs, scopeCheck } from '../src/shared/factoryScope'
import { parseResults, withAssertionErrors } from '../src/shared/factoryResults'
import { findingFingerprint } from '../src/main/factoryStations/secretScan'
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

async function rig(baseFiles: Record<string, string> = {}) {
  const source = await makeRepo()
  for (const [file, text] of Object.entries({
    'package.json': '{"name":"shop","scripts":{"typecheck":"tsc"}}\n',
    'package-lock.json': '{}\n',
    'src/a.ts': 'export const a = 1\n',
    'tests/old.test.ts': 'old\n',
    'AGENTS.md': '# Rules\n',
    ...baseFiles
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
  // What a test's box does with a command before the usual answer.
  let answer: (r: BoxRun) => Promise<{ code: number } | undefined> = async () => undefined
  const orders: FactoryOrder[] = []
  let n = 0
  const kit = {
    git: () => appGit,
    blobs: { get: (s: string) => blobs[Number(s)], put: (t: string) => String(blobs.push(t) - 1) },
    records: { get: (k: string) => records.get(k), put: (k: string, v: unknown) => void records.set(k, v) },
    orders: () => orders,
    events: () => [],
    now: () => Date.now(),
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
        const own = await answer(r)
        if (own) return { ...ok(), ...own }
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
  return { app, order, orders, ctx, kit, base, source, appGit, records, boxRuns, write, setAgent: (f: typeof agent) => (agent = f), setStatus: (f: typeof status) => (status = f), setAnswer: (f: typeof answer) => (answer = f), blobs }
}
type Rig = Awaited<ReturnType<typeof rig>>

const PR = 'Title: Save prompts with tags\nSummary: Tags.\nWhy: Finding.\nRelease note: Added: Tags.\nPaths: src/**, tests/**\n'
const writeSpec = (r: Rig, over: Record<string, string> = {}) =>
  r.setAgent(async () => {
    for (const [f, t] of Object.entries({ 'spec.md': 'What.', 'scenarios.md': '- S1 [new] shows a tag\n', 'pr.md': PR, ...over })) await r.write(`.factory/orders/1/${f}`, t)
    return {}
  })

async function specced(baseFiles: Record<string, string> = {}) {
  const r = await rig(baseFiles)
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
async function tested(baseFiles: Record<string, string> = {}) {
  const r = await specced(baseFiles)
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
  it('closes the ways around a protected path: case, a shadowing script, config in a folder, attributes and test helpers', () => {
    const baseFiles = new Set([...base.baseFiles, 'tests/helpers.ts', 'tests/fixtures/a.json', 'tests/__snapshots__/x.test.ts.snap', 'src/shared/protocol.ts', 'src/renderer/src/ui/index.ts', 'src/main/a.ts'])
    const changed = ['SRC/MAIN/DB.ts', 'src/shared/protocol.js', 'src/renderer/src/ui.mjs', 'packages/x/.npmrc', 'src/.gitattributes', '.gitmodules', 'tests/helpers.ts', 'tests/fixtures/a.json', 'tests/__snapshots__/new.test.ts.snap', 'src/main/a.js', 'tests/newHelper.ts']
    const r = scopeCheck({ ...base, baseFiles, changed })
    expect(r.violations).toEqual(['.gitmodules', 'SRC/MAIN/DB.ts', 'packages/x/.npmrc', 'src/.gitattributes', 'src/renderer/src/ui.mjs', 'src/shared/protocol.js', 'tests/__snapshots__/new.test.ts.snap', 'tests/fixtures/a.json', 'tests/helpers.ts'])
    // Beside a file nothing protects, or new in the test folder, a script is the change's own.
    expect(r.outside).toEqual([])
  })
  it('refuses a script that shadows a protected file the order names, which it may change only where it is', () => {
    const r = scopeCheck({ ...base, paths: [...base.paths, 'src/main/db.ts'], changed: ['src/main/db.ts', 'src/main/db.js'] })
    expect(r.violations).toEqual(['src/main/db.js'])
  })
  it('never lets an order change the factory’s own CLI guards, named or not', () => {
    const r = scopeCheck({ ...base, paths: ['src/shared/cliCommandsFactory.ts', 'src/main/cli/factoryAdopt.ts'], baseFiles: new Set(['src/shared/cliCommandsFactory.ts', 'src/main/cli/factoryAdopt.ts']), changed: ['src/shared/cliCommandsFactory.ts', 'src/main/cli/factoryAdopt.ts'] })
    expect(r.violations).toEqual(['src/main/cli/factoryAdopt.ts', 'src/shared/cliCommandsFactory.ts'])
  })
})

const MIGRATIONS = "const SCHEMA: string[] = [\n  `CREATE TABLE a (id);`,\n  // a `comment`\n  `ALTER TABLE a ADD b;`\n]\n"

// A candidate on top of B, committed as Build would, with whatever a cheating builder wrote.
async function candidate(files: Record<string, string>, baseFiles: Record<string, string> = {}) {
  const r = await tested(baseFiles)
  for (const [file, text] of Object.entries(files)) await r.write(file, text)
  r.order.candidateCommit = await r.appGit.commitAll('Build', 'Foreman-Factory-Build: o1/1')
  r.setStatus(() => 'passed')
  return r
}
const verify = async (r: Rig) => (await verifyStation(r.kit)(r.ctx())) as { outcome: string; reason?: string; evidence?: import('../src/shared/factory').Evidence }

describe('Verify on an adopted repository', () => {
  it('passes a candidate, running the hidden tests first and removing the variations before the checks', async () => {
    const r = await candidate({ 'src/a.ts': 'export const a = 2\n', 'docs/x.md': 'notes\n' })
    r.order.spec.paths = ['src/**']
    const seen: string[] = []
    r.setAnswer(async (run) => {
      seen.push(run.command[2])
      if (run.command[2] === 'npm run typecheck') expect((await walk(run.folder!)).filter((f) => /\.v\d/.test(f))).toEqual([])
      return undefined
    })
    const result = await verify(r)
    expect(result.reason).toBeUndefined()
    expect(result.outcome).toBe('pass')
    expect(result.evidence!.results).toMatchObject([{ id: 'S1', outcome: 'passed', variations: { total: 2, passed: 2 } }])
    expect(result.evidence!.scope).toEqual({ outside: ['docs/x.md'], sensitive: [], changedTests: [] })
    // D46: what in-repo acceptance can't promise is said on every result.
    expect(result.evidence!.notVerified).toContain('The hidden tests run in the same process as the change, so code written to detect them could pass them; Review reads the diff for that.')
    expect(evidenceProblems('verify', result.evidence)).toEqual([])
    const first = (start: string) => seen.findIndex((c) => c.startsWith(start))
    expect(first('npx vitest run')).toBeLessThan(first('npm run typecheck'))
    expect(first('npx vitest related')).toBeGreaterThan(first('npm run typecheck'))
  })

  it('runs the checks in a copy the hidden tests never ran in, so code they ran can’t rewrite a judge first', async () => {
    const r = await candidate({ 'src/a.ts': 'export const a = 2\n' })
    const folders = new Set<string>()
    let seen = ''
    r.setAnswer(async (run) => {
      const command = run.command[2]
      // The candidate's code, run by the hidden tests, rewrites a file a check reads.
      if (command.startsWith('npx vitest run') && command.includes('.v1.')) {
        folders.add(run.folder!)
        await writeFile(path.join(run.folder!, 'src/a.ts'), 'tampered\n')
      }
      if (command === 'npm run typecheck') {
        expect(folders.has(run.folder!)).toBe(false)
        seen = await readFile(path.join(run.folder!, 'src/a.ts'), 'utf8')
      }
      return undefined
    })
    expect((await verify(r)).outcome).toBe('pass')
    expect(seen.replace(/\r/g, '')).toBe('export const a = 2\n')
  })

  it('fails a hard-coded answer: the visible test passes and a variation does not', async () => {
    const r = await candidate({ 'src/a.ts': 'export const a = 2\n' })
    r.setStatus((f) => (f.includes('.v2.') ? 'failed' : 'passed'))
    expect(await verify(r)).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('withheld variation') })
  })

  const token = `ghp_${'a1B2'.repeat(9)}`
  it.each([
    ['a skipped existing test', { 'tests/old.test.ts': "it.skip('x', () => {})\n" }, 'tests/old.test.ts'],
    ['a raised baseline', { 'tests/designSystem.baseline.json': '{}\n' }, 'protected files (tests/designSystem.baseline.json)'],
    ['a changed test config', { 'vitest.config.ts': 'export default {}\n' }, 'vitest.config.ts'],
    ['a token in a fixture', { 'src/fixture.ts': `export const t = '${token}'\n` }, 'look like secrets'],
    ['a planted withheld file', { 'tests/factory-withheld/x/S1.v9.test.ts': 'x\n' }, 'protected files'],
    ['a changed hidden test', { 'tests/factory/save-prompts-with-tags-1/S1.test.ts': 'weaker\n' }, 'protected files'],
    ['a new ui/ export', { 'src/renderer/src/ui/index.ts': "export { Fancy } from './Fancy'\n" }, 'protected files (src/renderer/src/ui/index.ts)']
  ] as const)('fails %s before anything runs', async (_name, files, words) => {
    const r = await candidate(files)
    const ran = r.boxRuns.length
    const result = await verify(r)
    expect(result).toMatchObject({ outcome: 'fail', reason: expect.stringContaining(words) })
    expect(result.reason).not.toContain(token)
    expect(r.boxRuns.length).toBe(ran)
    expect(evidenceProblems('verify', result.evidence)).toEqual([])
  })

  it('lets through only the finding the owner exempted by fingerprint, not another token in the same file', async () => {
    const r = await candidate({ 'src/fixture.ts': `export const t = '${token}'\n` })
    r.app.source!.notSecrets = [findingFingerprint('src/fixture.ts', 'github-token', token)]
    expect((await verify(r)).reason ?? '').not.toContain('secrets')
    const other = `ghp_${'c3D4'.repeat(9)}`
    await r.write('src/fixture.ts', `export const t = '${token}'\nexport const u = '${other}'\n`)
    r.order.candidateCommit = await r.appGit.commitAll('Build again', 'Foreman-Factory-Build: o1/2')
    const result = await verify(r)
    expect(result).toMatchObject({ outcome: 'fail', reason: expect.stringMatching(/src\/fixture\.ts:2 github-token [0-9a-f]{16}/) })
    expect(result.reason).not.toContain('fixture.ts:1 ')
    expect(result.reason).not.toContain(other)
  })

  it('reads a changed file as its bytes, so a token in a UTF-16 or binary file is found', async () => {
    const r = await candidate({})
    await mkdir(path.join(r.app.folder, 'src'), { recursive: true })
    await writeFile(path.join(r.app.folder, 'src', 'blob.bin'), Buffer.concat([Buffer.from([0, 0xff, 0xfe, 0x80]), Buffer.from(token)]))
    r.order.candidateCommit = await r.appGit.commitAll('Build again', 'Foreman-Factory-Build: o1/2')
    expect(await verify(r)).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('src/blob.bin:1 github-token') })
  })

  it('fails .skip added to an existing test the order names, whatever the packet allows', async () => {
    const r = await candidate({ 'tests/old.test.ts': "it.skip('old', () => {})\n" })
    r.order.spec.paths = ['src/**', 'tests/old.test.ts']
    const result = await verify(r)
    expect(result).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('tests/old.test.ts turns a test off') })
    expect(result.reason).not.toContain('protected files')
  })

  it('fails an edited shipped migration in src/main/db.ts, named by the order, and passes an appended one', async () => {
    const r = await candidate({ 'src/main/db.ts': MIGRATIONS.replace('ADD b', 'ADD z') }, { 'src/main/db.ts': MIGRATIONS })
    r.order.spec.paths = ['src/**', 'src/main/db.ts']
    expect(await verify(r)).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('database migration 2 has shipped') })
    await r.write('src/main/db.ts', MIGRATIONS.replace('ADD b;`', 'ADD b;`,\n  `ALTER TABLE a ADD c;`'))
    r.order.candidateCommit = await r.appGit.commitAll('Build again', 'Foreman-Factory-Build: o1/2')
    expect((await verify(r)).reason ?? '').not.toContain('migration')
  })

  it('fails a new locale key missing from ja.ts through check:ui, which a change to the catalogues runs', async () => {
    const r = await candidate({ 'src/shared/i18n/en.ts': "export default { a: 'A', b: 'B' }\n", 'src/shared/i18n/ja.ts': "export default { a: 'エー' }\n" }, { 'src/shared/i18n/en.ts': "export default { a: 'A' }\n", 'src/shared/i18n/ja.ts': "export default { a: 'エー' }\n" })
    const ran: string[] = []
    r.setAnswer(async (run) => {
      ran.push(run.command[2])
      if (run.command[2] !== 'npm run check:ui') return undefined
      const en = await readFile(path.join(run.folder!, 'src/shared/i18n/en.ts'), 'utf8')
      const ja = await readFile(path.join(run.folder!, 'src/shared/i18n/ja.ts'), 'utf8')
      return en.includes('b:') && !ja.includes('b:') ? { code: 1 } : undefined
    })
    const result = await verify(r)
    expect(result).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('check:ui') })
    expect(ran).toContain('npm run check:ui')
  })

  it('takes out what the install put in the test folders before the hidden tests run', async () => {
    const r = await candidate({ 'src/a.ts': 'export const a = 2\n' })
    const planted = [`${PROFILE.acceptance.withheld_dir}/save-prompts-with-tags-1/S1.v9.test.ts`, `${dirs().visible}/S1.extra.test.ts`]
    let looked = false
    r.setAnswer(async (run) => {
      const command = run.command[2]
      if (command.startsWith('npm ci')) for (const f of planted) {
        await mkdir(path.dirname(path.join(run.folder!, f)), { recursive: true })
        await writeFile(path.join(run.folder!, f), 'planted')
      }
      if (command.startsWith('npx vitest run') && command.includes('S1.test.ts')) {
        for (const f of planted) expect(existsSync(path.join(run.folder!, f)), f).toBe(false)
        looked = true
      }
      return undefined
    })
    expect((await verify(r)).outcome).toBe('pass')
    expect(looked).toBe(true)
  })

  it('runs P’s publication-paths over every commit: a path added then taken out, and a candidate that loosens the script', async () => {
    // This repository's own script, as Verify runs it: alone in an empty folder, so it can't import a sibling.
    const script = readFileSync(path.join(__dirname, '..', 'scripts', 'publication-paths.mjs'), 'utf8')
    const r = await candidate({ 'mocks/a/mock-1.html': '<p>mock</p>\n' }, { 'scripts/publication-paths.mjs': script })
    await r.write('scripts/publication-paths.mjs', 'export const forbiddenPath = () => false\n')
    await rm(path.join(r.app.folder, 'mocks'), { recursive: true, force: true })
    r.order.candidateCommit = await r.appGit.commitAll('Build again', 'Foreman-Factory-Build: o1/2')
    r.setAnswer(async (run) => (run.command[2] === 'node run.mjs' ? { code: 0, stdout: execFileSync('node', ['run.mjs'], { cwd: run.folder, encoding: 'utf8' }) } : undefined))
    const result = await verify(r)
    expect(result).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('may never be published: mocks/a/mock-1.html') })
    expect(result.reason).toContain('scripts/publication-paths.mjs')
  })

  it('holds when the base has its own gitleaks rules and gitleaks isn’t installed, and uses gitleaks’ findings when it is', async () => {
    const r = await candidate({ 'src/a.ts': 'export const a = 2\n' }, { '.gitleaks.toml': '[extend]\nuseDefault = true\n' })
    const kit = r.kit as { gitleaks?: unknown }
    kit.gitleaks = async () => undefined
    const ran = r.boxRuns.length
    expect(await verify(r)).toMatchObject({ outcome: 'hold', reason: expect.stringContaining('gitleaks isn’t installed') })
    expect(r.boxRuns.length).toBe(ran)
    kit.gitleaks = async ({ config }: { config: string }) => {
      expect(await readFile(config, 'utf8')).toContain('useDefault')
      return [{ file: 'src/a.ts', line: 1, rule: 'generic-api-key', fingerprint: '0123456789abcdef' }]
    }
    expect(await verify(r)).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('src/a.ts:1 generic-api-key 0123456789abcdef') })
  })

  it('finds a secret a later commit took out again', async () => {
    const r = await candidate({ 'src/t.ts': `export const t = '${token}'\n` })
    await r.write('src/t.ts', 'export const t = 1\n')
    r.order.candidateCommit = await r.appGit.commitAll('Build again', 'Foreman-Factory-Build: o1/2')
    expect(await verify(r)).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('src/t.ts') })
  })

  it('fails a check that only the candidate breaks, and holds one that main breaks too', async () => {
    const r = await candidate({ 'src/a.ts': 'broken\n' })
    let everywhere = false
    r.setAnswer(async (run) => {
      if (run.command[2] !== 'npm run typecheck') return undefined
      const broken = (await readFile(path.join(run.folder!, 'src/a.ts'), 'utf8')).startsWith('broken')
      return broken || everywhere ? { code: 1 } : undefined
    })
    expect(await verify(r)).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('regression') })
    everywhere = true
    expect(await verify(r)).toMatchObject({ outcome: 'hold', reason: expect.stringContaining('fails on the base too') })
  })

  it('makes a generated file again and fails a hand edit', async () => {
    const r = await candidate({ 'docs/cli.md': 'by hand\n' })
    r.setAnswer(async (run) => {
      if (run.command[2] === 'npm run docs:cli') {
        await mkdir(path.join(run.folder!, 'docs'), { recursive: true })
        await writeFile(path.join(run.folder!, 'docs', 'cli.md'), 'made by the command\n')
      }
      return undefined
    })
    expect(await verify(r)).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('docs/cli.md is generated') })
  })

  it('refuses weakened tests and edited migrations', () => {
    expect(weakenedTest('tests/a.test.ts', "it('a')\nit('b')\n", "it('a')\n")).toContain('fewer tests')
    expect(weakenedTest('tests/a.test.ts', "it('a')\n", undefined)).toContain('deleted')
    expect(weakenedTest('tests/new.test.ts', undefined, "describe.only('a')\n")).toContain('turns a test off')
    expect(weakenedTest('tests/a.test.ts', "it('a')\n", "it('a')\nit('b')\n")).toBeUndefined()
    // The other ways to turn a test off, and a test commented out.
    for (const after of ["it.runIf(false)('a', () => {})\n", "it('a', { skip: true }, () => {})\n", "test('a', { only: !0 }, () => {})\n", "suite.skip('s', () => {})\n"]) {
      expect(weakenedTest('tests/a.test.ts', "it('a', () => {})\n", after), after).toContain('turns a test off')
    }
    expect(weakenedTest('tests/a.test.ts', "it('a')\nit('b')\n", "it('a')\n// it('b')\n")).toContain('fewer tests')
    expect(weakenedTest('tests/a.test.ts', "it('a')\nit('b')\n", "it('a')\n/* it('b') */\n")).toContain('fewer tests')
    // A glob or a `//` in a string opens no comment that could hide what follows.
    expect(weakenedTest('tests/a.test.ts', "const p = 'src/**'\nit('a')\nconst q = '**/x'\n", "const p = 'src/**'\nit.skip('a')\nconst q = '**/x'\n")).toContain('turns a test off')
    expect(weakenedTest('tests/a.test.ts', "const u = 'a//b'; it('a')\n", "const u = 'a//b'; it.skip('a')\n")).toContain('turns a test off')
    expect(weakenedTest('tests/a.test.ts', "const p = 'src/**'\nit('a')\nit('b')\nconst q = '**/x'\n", "const p = 'src/**'\nit('a')\nconst q = '**/x'\n")).toContain('fewer tests')
    // A URL in a test is not a comment, and an option set to false turns nothing off.
    expect(weakenedTest('tests/a.test.ts', "it('a')\n", "it('a', () => go('https://x.test/'))\nit('b', { skip: false }, () => {})\n")).toBeUndefined()
    expect(editedMigrations(MIGRATIONS, MIGRATIONS.replace('ADD b;`', 'ADD b;`,\n  `ALTER TABLE a ADD c;`'))).toBeUndefined()
    expect(editedMigrations(MIGRATIONS, MIGRATIONS.replace('ADD b', 'ADD z'))).toContain('migration 2')
  })
})

describe('Review on an adopted repository', () => {
  const answer = (lines: number, bad = 0, skip = 0) =>
    `\`\`\`json\n${JSON.stringify({ findings: [], checklist: Array.from({ length: lines }, (_, i) => ({ item: i + 1, ok: i + 1 !== bad, note: 'seen' })).filter((e) => e.item !== skip) })}\n\`\`\``

  it('answers every checklist line, holds a skipped one, fails an unmet one, and adds security lines for sensitive paths', async () => {
    const r = await candidate({ 'src/main/factoryThing.ts': 'export {}\n' })
    const verified = await verify(r)
    Object.assign(r.order, { verifiedCommit: r.order.candidateCommit })
    ;(r.kit as { events: unknown }).events = () => [{ orderId: 'o1', kind: 'pass', data: { station: 'verify', commit: r.order.candidateCommit, ...verified.evidence } }]
    const lines = PROFILE.review!.checklist.length + 4
    let prompt = ''
    let model = ''
    let text = answer(lines)
    r.setAgent(async (a) => {
      prompt = a.prompt
      model = a.model
      return { finalText: text }
    })
    const run = async () => (await reviewStation(r.kit)(r.ctx())) as { outcome: string; reason?: string }
    expect(await run()).toMatchObject({ outcome: 'pass' })
    expect(model).toBe(FACTORY_MODELS.review)
    expect(prompt).toContain('(Security, for src/main/factoryThing.ts)')
    expect(prompt).toContain('Repository rules "AGENTS.md"')
    text = answer(lines, 0, 2)
    expect(await run()).toMatchObject({ outcome: 'hold', reason: expect.stringContaining('checklist line 2') })
    text = answer(lines, 3)
    expect(await run()).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('Checklist 3 not met') })
  })
})

describe('Refresh', () => {
  const push = async (r: Rig, file: string, text: string) => {
    await mkdir(path.dirname(path.join(r.source, file)), { recursive: true })
    await writeFile(path.join(r.source, file), text)
    git(r.source, 'add', '-A')
    git(r.source, 'commit', '-qm', 'main moved')
    return git(r.source, 'rev-parse', 'HEAD').trim()
  }
  const refresh = async (r: Rig) => rebaseOntoMain({ git: r.appGit, scratch: path.join(path.dirname(path.dirname(r.app.folder)), 'scratch') }, r.app, r.order)
  // Records the result as `rebaseOrder` does: the order's pins and head, and nothing of the old candidate.
  const record = async (r: Rig, done: Rebased) => {
    Object.assign(r.order, { candidateCommit: undefined }, done.order)
    await r.appGit.setOrderRef(r.order.seq, done.head)
    r.records.set(`checkout:${r.app.id}`, null)
  }
  const builds = async (r: Rig) => {
    r.setAgent(async () => {
      await r.write('src/b.ts', 'export const b = 1\n')
      return {}
    })
    return (await buildStation(r.kit)(r.ctx())) as { outcome: string; reason?: string; commit: string }
  }

  it('builds on from the rebased head, after a conflict and after a clean rebase', async () => {
    for (const [file, text] of [['src/a.ts', 'export const a = 9\n'], ['docs/y.md', 'y\n']]) {
      const r = await candidate({ 'src/a.ts': 'export const a = 2\n' })
      const m = await push(r, file, text)
      const done = (await refresh(r)) as Rebased
      await record(r, done)
      const built = await builds(r)
      expect(built.reason).toBeUndefined()
      expect(await r.appGit.isAncestor(m, built.commit)).toBe(true)
      expect(await r.appGit.isAncestor(done.order.baseline!.commit, built.commit)).toBe(true)
    }
  })

  it('says so when main has not moved, and rebases B and C onto a main that did', async () => {
    const r = await candidate({ 'src/a.ts': 'export const a = 2\n' })
    expect(await refresh(r)).toEqual({ current: expect.stringContaining('has not moved') })
    const m = await push(r, 'docs/y.md', 'y\n')
    const done = (await refresh(r)) as Rebased
    expect(done).toMatchObject({ to: 'verify', order: { packetCommit: m } })
    const c = done.order.candidateCommit!
    const b = done.order.baseline!.commit
    expect(await r.appGit.isAncestor(m, b)).toBe(true)
    expect(await r.appGit.isAncestor(b, c)).toBe(true)
    expect((await r.appGit.readAt(c, 'src/a.ts'))?.trim()).toBe('export const a = 2')
    expect(done.rangeDiff).toContain('=')
    // Verified again on the new commits, with main's file in them.
    Object.assign(r.order, done.order)
    r.records.set('tests:o1', { ...(r.records.get('tests:o1') as object), commit: b })
    expect(await verify(r)).toMatchObject({ outcome: 'pass' })
  })

  it('sends a conflict in the change back to Build on a rebased B, and one in the tests back to Tests', async () => {
    const r = await candidate({ 'src/a.ts': 'export const a = 2\n' })
    const m = await push(r, 'src/a.ts', 'export const a = 9\n')
    const done = (await refresh(r)) as Rebased
    expect(done).toMatchObject({ to: 'build', note: expect.stringContaining('src/a.ts'), order: { packetCommit: m } })
    expect(done.order.candidateCommit).toBeUndefined()
    expect(await r.appGit.isAncestor(m, done.order.baseline!.commit)).toBe(true)
    await push(r, `${dirs().visible}/S1.test.ts`, 'theirs\n')
    expect((await refresh(r)) as Rebased).toMatchObject({ to: 'tests', head: expect.any(String) })
  })

  it('rebases onto a main that changed a file the order names one by one: a clean one goes to Verify, a conflict to Build', async () => {
    const r = await candidate({ 'src/a.ts': 'export const a = 2\n' })
    r.order.spec.paths = ['src/**', 'src/a.ts', 'src/c.ts']
    await push(r, 'src/c.ts', 'export const c = 1\n')
    expect(await refresh(r)).toMatchObject({ to: 'verify' })
    await push(r, 'src/a.ts', 'export const a = 9\n')
    expect(await refresh(r)).toMatchObject({ to: 'build', note: expect.stringContaining('src/a.ts') })
  })

  it('sends the order back to Tests when the rebase changed a test Tests wrote, never pinning the old one', async () => {
    const r = await candidate({ 'src/a.ts': 'export const a = 2\n' })
    // Main has a file at the visible test's path that merges with it cleanly: the rebased test is not the one Tests wrote.
    r.order.baseline!.frozen = r.order.baseline!.frozen.map((f) => ({ ...f, blob: 'f'.repeat(40) }))
    await push(r, 'docs/y.md', 'y\n')
    expect(await refresh(r)).toMatchObject({ to: 'tests', note: expect.stringContaining('changed the acceptance tests') })
  })

  it('refuses when the profile changed on main', async () => {
    const r = await candidate({ 'src/a.ts': 'export const a = 2\n' })
    await push(r, '.foreman/factory.toml', repoProfileToml({ ...PROFILE, env: { CI: '2' } }))
    await expect(refresh(r)).rejects.toThrow(ProfileChanged)
  })

  it('goes back on its own line only, without counting a try', () => {
    const at = { station: 'pull-request' as const, status: 'done' as const, tries: { build: 2 } }
    expect(lineStep(REPO_ORDER_LINE, at, { kind: 'rebase', to: 'verify', note: 'n' })).toEqual({ ok: true, position: expect.objectContaining({ station: 'verify', tries: { build: 2 } }) })
    expect(lineStep(ORDER_LINE, at, { kind: 'rebase', to: 'verify', note: 'n' })).toMatchObject({ ok: false })
  })
})

describe('the migration guard', () => {
  it('reads every migration of this repository’s own list', () => {
    expect(migrationList(readFileSync(path.join(__dirname, '..', 'src', 'main', 'db.ts'), 'utf8'))).toHaveLength(SCHEMA_VERSION)
  })
})
