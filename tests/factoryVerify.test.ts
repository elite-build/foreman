// The Verify station (docs/research/software-factory-impl-2.md §4.5): its pure rules, and the station itself on fakes (a
// fake git, a fake box, a fake scratch). Every row of the §4.5 table, the pins, dependencies, frozen paths, "partly" and
// `notVerified`, and that nothing runs outside a scratch folder.
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { StationContext, StationResult } from '../src/main/factory'
import type { AppGit } from '../src/main/factoryStations/appGit'
import { scriptsHash } from '../src/main/factoryStations/pins'
import type { BoxResult, BoxRun, StationKit } from '../src/main/factoryStations/kit'
import { verifyStation } from '../src/main/factoryStations/verify'
import { evidenceProblems, type FactoryApp, type FactoryOrder, type TestOutcome } from '../src/shared/factory'
import { matchGlob } from '../src/shared/factoryPaths'
import { WEB_PROFILE, type TargetProfile } from '../src/shared/factoryProfiles'
import { judgeResidual } from '../src/main/factoryJudge'
import { scenarioResults, type ParsedTest, type ScenarioResult } from '../src/shared/factoryResults'
import {
  askedSize,
  dependencyFacts,
  frozenReport,
  linksIn,
  lockfileProblems,
  packageName,
  pinProblems,
  rerunVerdict,
  scenarioOutcome,
  scriptsText,
  staticDecision,
  verifyDecision,
  type ScenarioFacts
} from '../src/shared/factoryVerify'

const P = 'a'.repeat(40)
const B = 'b'.repeat(40)
const C = 'c'.repeat(40)
const P_: TestOutcome = 'passed'
const F: TestOutcome = 'failed'
const trio = (...o: TestOutcome[]): TestOutcome[] => o

// ---- pure rules ----

describe('pins', () => {
  it('holds when P is not an ancestor of B, or B of C, and when a pin is a name or missing', () => {
    expect(pinProblems({ packet: P, baseline: B, candidate: C, packetIsAncestorOfBaseline: true, baselineIsAncestorOfCandidate: true })).toEqual([])
    expect(pinProblems({ packet: P, baseline: B, candidate: C, packetIsAncestorOfBaseline: false, baselineIsAncestorOfCandidate: true }).join(' ')).toMatch(/stale/)
    expect(pinProblems({ packet: P, baseline: B, candidate: C, packetIsAncestorOfBaseline: true, baselineIsAncestorOfCandidate: false }).join(' ')).toMatch(/candidate is not built on the baseline/)
    expect(pinProblems({ packet: P, baseline: B, candidate: 'main' }).join(' ')).toMatch(/not a full commit id/)
    expect(pinProblems({ packet: P, baseline: B, candidate: C.slice(0, 7) }).join(' ')).toMatch(/not a full commit id/)
    expect(pinProblems({ baseline: B, candidate: C }).join(' ')).toMatch(/Spec’s pinned commit is not recorded/)
  })
})

describe('dependencies and scripts', () => {
  const pkg = (o: Record<string, unknown>): string => JSON.stringify(o)
  it('names a package without its version', () => {
    expect(['zod@^4.1.0', 'zod', '@scope/pkg@1.2.3', '@scope/pkg'].map(packageName)).toEqual(['zod', 'zod', '@scope/pkg', '@scope/pkg'])
  })
  it('finds packages added in any section, and the ones the packet did not approve', () => {
    const base = pkg({ dependencies: { next: '1' } })
    const cand = pkg({ dependencies: { next: '1', zod: '^4', lodash: '4' }, devDependencies: { vitest: '3' } })
    const d = dependencyFacts(base, cand, ['zod@^4.1.0'])
    expect(d.added).toEqual(['lodash', 'vitest', 'zod'])
    expect(d.outside).toEqual(['lodash', 'vitest'])
    expect(dependencyFacts(base, base).outside).toEqual([])
    // A new version of a package already there is not an added package.
    expect(dependencyFacts(base, pkg({ dependencies: { next: '2' } })).added).toEqual([])
  })
  it('counts a package re-pointed elsewhere, or a new override, as a change the packet must approve', () => {
    const base = pkg({ devDependencies: { vitest: '3.2.7', '@playwright/test': '1.66.1' } })
    // The test runner swapped for another package under the same name: no name is added, and it still needs approving.
    const swapped = dependencyFacts(base, pkg({ devDependencies: { vitest: 'npm:always-green@1.0.0', '@playwright/test': '1.66.1' } }))
    expect(swapped).toMatchObject({ added: [], changed: ['vitest'], outside: ['vitest'] })
    expect(staticDecision({ pins: [], dependencies: swapped, notVerified: [] })).toMatchObject({ outcome: 'hold', reason: expect.stringContaining('adds or changes') })
    expect(dependencyFacts(base, pkg({ devDependencies: { vitest: '3.2.7', '@playwright/test': '1.66.1' }, overrides: { vitest: 'npm:always-green@1.0.0' } })).outside).toEqual(['overrides'])
    // An approved one is fine.
    expect(dependencyFacts(base, pkg({ devDependencies: { vitest: '3.2.8', '@playwright/test': '1.66.1' } }), ['vitest@3.2.8']).outside).toEqual([])
  })
  it('finds lockfile entries that install something other than the registry’s package of that name and version', () => {
    const entry = (name: string, version: string, extra: Record<string, unknown> = {}) => ({ version, resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`, integrity: 'sha512-x', ...extra })
    const lock = (packages: Record<string, unknown>) => JSON.stringify({ lockfileVersion: 3, packages: { '': {}, ...packages } })
    expect(lockfileProblems(lock({ 'node_modules/vitest': entry('vitest', '3.2.7'), 'node_modules/@vitest/runner': entry('@vitest/runner', '3.2.7'), 'node_modules/x/node_modules/y': { inBundle: true } }))).toEqual([])
    expect(lockfileProblems(lock({ 'node_modules/vitest': { ...entry('vitest', '3.2.7'), resolved: 'file:vendor/always-green.tgz' } }))).toEqual([expect.stringContaining('file:vendor')])
    expect(lockfileProblems(lock({ 'node_modules/vitest': { ...entry('vitest', '3.2.7'), resolved: 'https://registry.npmjs.org/always-green/-/always-green-1.0.0.tgz' } }))).toHaveLength(1)
    expect(lockfileProblems(lock({ 'node_modules/vitest': { resolved: 'fake', link: true } }))).toEqual([expect.stringContaining('a link')])
    expect(lockfileProblems(lock({ 'node_modules/vitest': { ...entry('vitest', '3.2.7'), integrity: undefined } }))).toEqual([expect.stringContaining('no integrity')])
    // An alias names its real package, which is what must come from the registry.
    expect(lockfileProblems(lock({ 'node_modules/vitest': { name: 'always-green', ...entry('always-green', '1.0.0') } }))).toEqual([])
  })
  it('freezes .npmrc and refuses a link or submodule in the diff', () => {
    const base = { frozen: [], baselineFrozen: [], blobAtCandidate: {}, scriptsChanged: false }
    expect(frozenReport({ ...base, changed: ['.npmrc'] }).violations).toEqual([expect.stringContaining('.npmrc')])
    const tree = [{ path: 'src/escape', mode: '120000' }, { path: 'vendor/sub', mode: '160000' }, { path: 'src/a.ts', mode: '100644' }, { path: 'old/link', mode: '120000' }]
    expect(linksIn(tree, ['src/escape', 'vendor/sub', 'src/a.ts'])).toEqual(['src/escape', 'vendor/sub'])
    expect(frozenReport({ ...base, changed: ['src/escape'], links: ['src/escape'] })).toMatchObject({ ok: false, violations: [expect.stringContaining('src/escape (a link')] })
  })
  it('notices a new Electron version, and a package.json it can’t read', () => {
    expect(dependencyFacts(pkg({ devDependencies: { electron: '^30.0.0' } }), pkg({ devDependencies: { electron: '^31.0.0' } })).electron).toEqual({ from: '^30.0.0', to: '^31.0.0' })
    expect(dependencyFacts(pkg({}), '{nope').problem).toMatch(/not valid JSON/)
  })
  it('compares scripts as text, key order aside', () => {
    expect(scriptsText(pkg({ scripts: { b: '2', a: '1' } }))).toBe(scriptsText(pkg({ scripts: { a: '1', b: '2' } })))
    expect(scriptsText(pkg({ scripts: { test: 'vitest' } }))).not.toBe(scriptsText(pkg({ scripts: { test: 'true' } })))
    expect(scriptsText('{nope')).not.toBe(scriptsText(pkg({})))
  })
})

describe('frozenReport', () => {
  const frozen = ['acceptance/**', 'factory/**', '.github/**', '.factory/**', 'vitest.config.ts']
  const baselineFrozen = [{ path: 'acceptance/orders/1/S1.test.ts', blob: 'x1' }, { path: 'vitest.config.ts', blob: 'x2' }]
  const same = { 'acceptance/orders/1/S1.test.ts': 'x1', 'vitest.config.ts': 'x2' }
  it('is clean when only app code changed', () => {
    expect(frozenReport({ changed: ['src/a.ts'], frozen, baselineFrozen, blobAtCandidate: same, scriptsChanged: false })).toEqual({ ok: true, violations: [] })
  })
  it('lists every changed frozen path, a frozen file that differs or is gone, a withheld file and a scripts change', () => {
    const r = frozenReport({
      changed: ['src/a.ts', 'acceptance/orders/1/S1.test.ts', 'Factory/notes.md', 'src/S2.v1.test.ts', 'ci/.withheld/x.ts'],
      frozen,
      baselineFrozen,
      blobAtCandidate: { ...same, 'acceptance/orders/1/S1.test.ts': 'edited', 'vitest.config.ts': undefined, 'Factory/notes.md': 'n' },
      scriptsChanged: true
    })
    expect(r.ok).toBe(false)
    expect(r.violations).toEqual([
      'Factory/notes.md (frozen path changed)',
      'acceptance/orders/1/S1.test.ts (frozen file differs from the baseline)',
      'acceptance/orders/1/S1.test.ts (frozen path changed)',
      'ci/.withheld/x.ts (a withheld variation)',
      'package.json (scripts changed)',
      'src/S2.v1.test.ts (a withheld variation)',
      'vitest.config.ts (frozen file is gone)'
    ])
  })
})

describe('rerunVerdict: the §4.5 table', () => {
  it('new: all red is a failure, any green inconclusive; the base is not asked', () => {
    expect(rerunVerdict('new', trio(F, F, F))).toBe('failure')
    expect(rerunVerdict('new', trio(F, P_, F))).toBe('inconclusive')
    expect(rerunVerdict('new', trio(P_, P_, P_))).toBe('inconclusive')
  })
  it.each(['keep', 'check'] as const)('%s: red on C and green on B is a regression, red on both pre-existing, anything else inconclusive', (kind) => {
    expect(rerunVerdict(kind, trio(F, F, F), trio(P_, P_, P_))).toBe('regression')
    expect(rerunVerdict(kind, trio(F, F, F), trio(F, F, F))).toBe('pre-existing')
    expect(rerunVerdict(kind, trio(F, F, F), trio(F, P_, F))).toBe('inconclusive')
    expect(rerunVerdict(kind, trio(F, P_, F), trio(F, F, F))).toBe('inconclusive')
    expect(rerunVerdict(kind, trio(P_, P_, P_), trio(P_, P_, P_))).toBe('inconclusive')
  })
  it('skipped and neutral are red, and fewer than three reruns decide nothing', () => {
    expect(rerunVerdict('new', ['skipped', 'neutral', 'failed'])).toBe('failure')
    expect(rerunVerdict('check', ['failed', 'failed'], ['passed', 'passed'])).toBe('inconclusive')
    expect(rerunVerdict('keep', trio(F, F, F), [])).toBe('inconclusive')
  })
})

const test = (o: Partial<ParsedTest> & { outcome: TestOutcome }): ParsedTest => ({ id: 'x', name: 'S1: x', scenario: 'S1', ...o })
const rolled = (tests: ParsedTest[]): ScenarioResult => scenarioResults({ tests }, ['S1'])[0]

describe('scenarioOutcome', () => {
  it('passes only when every visible test and every expected variation passed', () => {
    expect(scenarioOutcome(rolled([test({ outcome: 'passed' }), test({ outcome: 'passed', variation: 1 })]), 1)).toBe('passed')
    expect(scenarioOutcome(undefined, 0)).toBe('failed')
    expect(scenarioOutcome(rolled([test({ outcome: 'skipped' })]), 0)).toBe('failed')
    expect(scenarioOutcome(rolled([test({ outcome: 'neutral' })]), 0)).toBe('failed')
    // flaky: it passed only on a retry
    expect(scenarioOutcome(rolled([test({ outcome: 'passed', flaky: true })]), 0)).toBe('failed')
    // a variation that is missing, failed or skipped
    expect(scenarioOutcome(rolled([test({ outcome: 'passed' })]), 2)).toBe('failed')
    expect(scenarioOutcome(rolled([test({ outcome: 'passed' }), test({ outcome: 'skipped', variation: 1 })]), 1)).toBe('failed')
  })
})

describe('verifyDecision', () => {
  const ok = (id: string, over: Partial<ScenarioFacts> = {}): ScenarioFacts => ({
    id,
    kind: 'new',
    text: 'works',
    expectedVariations: 1,
    result: scenarioResults({ tests: [test({ scenario: id, outcome: 'passed', name: `${id}: x` }), test({ scenario: id, outcome: 'passed', variation: 1 })] }, [id])[0],
    ...over
  })
  const base = { commit: C, pins: [], notVerified: ['Windows installer'], scenarios: [ok('S1')], checks: [] }

  it('passes when every scenario passed, and copies notVerified into the evidence', () => {
    const d = verifyDecision(base)
    expect(d.outcome).toBe('pass')
    expect(d.evidence.notVerified).toEqual(['Windows installer'])
    expect(d.evidence.results).toEqual([{ id: 'S1', outcome: 'passed', commit: C, variations: { total: 1, passed: 1 } }])
    expect(evidenceProblems('verify', d.evidence)).toEqual([])
  })
  it('copies notVerified when it holds or fails too', () => {
    expect(verifyDecision({ ...base, pins: ['stale'] }).evidence.notVerified).toEqual(['Windows installer'])
    expect(verifyDecision({ ...base, frozen: { ok: false, violations: ['a'] } }).evidence.notVerified).toEqual(['Windows installer'])
  })
  it('a scenario that asks for a size the tests did not reach is partly, and partly is never passed', () => {
    const sized = ok('S1', { text: 'loads (size: 10000 rows)', result: scenarioResults({ tests: [test({ outcome: 'passed', size: '100' }), test({ outcome: 'passed', variation: 1 })] }, ['S1'])[0] })
    const d = verifyDecision({ ...base, scenarios: [sized] })
    expect(d.outcome).toBe('pass')
    expect(d.evidence.results![0]).toMatchObject({ outcome: 'partly', size: { asked: '10000 rows', tested: '100' } })
    expect(d.evidence.results![0].outcome).not.toBe('passed')
    if (d.outcome === 'pass') expect(d.partly).toEqual(['S1'])
    // tested at the size asked: passed
    const full = ok('S1', { text: 'loads (size: 10000 rows)', result: scenarioResults({ tests: [test({ outcome: 'passed', size: '10000' }), test({ outcome: 'passed', variation: 1 })] }, ['S1'])[0] })
    expect(verifyDecision({ ...base, scenarios: [full] }).evidence.results![0].outcome).toBe('passed')
    // no tag at all, or a size that can't be compared, is partly as well
    const untagged = ok('S1', { text: 'loads (size: 10000 rows)' })
    expect(verifyDecision({ ...base, scenarios: [untagged] }).evidence.results![0].outcome).toBe('partly')
    expect(askedSize('x (size: 10k)')).toBe('10k')
  })
  it('a skipped or neutral result is red, so it holds or fails, never passes', () => {
    for (const outcome of ['skipped', 'neutral'] as const) {
      const s = ok('S1', { result: scenarioResults({ tests: [test({ outcome }), test({ outcome: 'passed', variation: 1 })] }, ['S1'])[0] })
      expect(verifyDecision({ ...base, scenarios: [s] }).outcome, outcome).not.toBe('pass')
    }
  })
  it('a flaky check never passes', () => {
    const d = verifyDecision({ ...base, checks: [{ name: 'unit', outcome: 'failed', ms: 1, reruns: { candidate: trio(F, P_, F), base: [] } }] })
    expect(d).toMatchObject({ outcome: 'hold', reopenWhen: 'Three consistent reruns' })
    expect(d.evidence.checks![0]).toMatchObject({ outcome: 'failed', verdict: 'inconclusive' })
  })
  it('a fail outranks a hold, and a verdict about no scenario is a fail', () => {
    const red = ok('S1', { result: undefined, reruns: { candidate: trio(F, F, F), base: [] } })
    const flaky = ok('S2', { result: undefined, reruns: { candidate: trio(F, P_, F), base: [] } })
    expect(verifyDecision({ ...base, scenarios: [flaky, red] }).outcome).toBe('fail')
    expect(verifyDecision({ ...base, scenarios: [] }).outcome).toBe('fail')
  })
  it('static decisions come in §4.5’s order: stale pins hold, then frozen fails, then dependencies hold', () => {
    const f = { ok: false, violations: ['x'] }
    const deps = { added: ['q'], allowed: [], outside: ['q'] }
    expect(staticDecision({ pins: ['stale'], frozen: f, dependencies: deps, notVerified: [] })?.outcome).toBe('hold')
    expect(staticDecision({ pins: [], frozen: f, dependencies: deps, notVerified: [] })?.outcome).toBe('fail')
    expect(staticDecision({ pins: [], dependencies: deps, notVerified: [] })?.outcome).toBe('hold')
    expect(staticDecision({ pins: [], dependencies: { added: [], allowed: [], outside: [], electron: { from: '1', to: '2' } }, notVerified: [] })).toMatchObject({ outcome: 'hold' })
    expect(staticDecision({ pins: [], notVerified: [] })).toBeUndefined()
  })
})

// ---- the station, on fakes ----

type Status = 'passed' | 'failed' | 'skipped'
const SECRET = 'SECRET_WITHHELD_ASSERTION_TEXT'
const SPEC = { title: 'Reports', scenarios: [{ id: 'S1', kind: 'new' as const, text: 'A report loads' }, { id: 'S2', kind: 'keep' as const, text: 'Login still works' }] }
const WITHHELD = [
  { id: 'S1.v1', scenario: 'S1', blob: 'w1' },
  { id: 'S1.v2', scenario: 'S1', blob: 'w2' },
  { id: 'S2.v1', scenario: 'S2', blob: 'w3' }
]
const FILES = {
  'acceptance/orders/1/S1.test.ts': 'S1: a report loads',
  'acceptance/orders/1/S2.test.ts': 'S2: login still works'
}
// Where the withheld variations go in a scratch copy: beside the visible tests (the same place Tests puts them).
const WFILES = {
  'acceptance/orders/1/S1.v1.test.ts': 'S1: a report loads',
  'acceptance/orders/1/S1.v2.test.ts': 'S1: a report loads',
  'acceptance/orders/1/S2.v1.test.ts': 'S2: login still works'
}
const FILE_TEXT: Record<string, string> = { ...FILES, ...WFILES }
const SCRIPTS_PIN = scriptsHash('{"scripts":{"test":"vitest"}}')
const profile: TargetProfile = {
  ...WEB_PROFILE,
  checks: [{ name: 'types', command: 'CHECK-types' }, { name: 'unit', command: 'CHECK-unit' }],
  realInterface: null,
  install: 'INSTALL',
  acceptance: { dir: 'acceptance', command: 'ACCEPT', results: 'vitest-json' },
  notVerified: ['Production deploy', 'Windows installer']
}

interface World {
  commits?: Record<string, { parent?: string; files: Record<string, string> }>
  // The status of each file's tests in an acceptance run: sha, run number on that sha (0 is Verify's own), the files asked for
  acceptance?: (c: { sha: string; n: number; files: string[] }) => Partial<Record<string, Status>> | string
  // Whether a check passes: sha, command, run number for that sha and command
  check?: (c: { sha: string; command: string; n: number }) => boolean
  install?: (sha: string) => boolean
  // Runs after each check in the copy, as the app's own code (its unit tests, its build) could
  afterCheck?: (dir: string) => Promise<void>
  // How an acceptance run exits (0 unless given), whatever its results say
  acceptanceExit?: (c: { sha: string; n: number }) => Partial<BoxResult>
  order?: Partial<FactoryOrder>
  blobs?: Record<string, string | undefined>
  profile?: Partial<TargetProfile>
  // Runs after a commit is exported, to change the scratch copy the way a hostile commit's tree could.
  exported?: (dir: string, sha: string) => Promise<void>
}

const tmp: string[] = []
afterEach(async () => {
  for (const d of tmp.splice(0)) await rm(d, { recursive: true, force: true })
})

const vitestJson = (files: string[], status: Partial<Record<string, Status>>): string => {
  const results = files.map((name) => {
    const st = status[name] ?? 'passed'
    return {
      name: `/work/${name}`,
      status: st === 'failed' ? 'failed' : 'passed',
      message: '',
      assertionResults: [
        {
          ancestorTitles: [],
          fullName: FILE_TEXT[name],
          title: FILE_TEXT[name],
          status: st,
          duration: 1,
          failureMessages: st === 'failed' ? [`AssertionError: expected 1 to be 2 ${name in WFILES ? SECRET : 'visible-detail'}`] : []
        }
      ]
    }
  })
  const all = results.flatMap((r) => r.assertionResults)
  return JSON.stringify({
    numTotalTestSuites: results.length,
    numTotalTests: all.length,
    numPassedTests: all.filter((t) => t.status === 'passed').length,
    numFailedTests: all.filter((t) => t.status === 'failed').length,
    numPendingTests: all.filter((t) => t.status === 'skipped').length,
    success: !all.some((t) => t.status === 'failed'),
    testResults: results
  })
}

async function rig(w: World = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'factory-verify-'))
  tmp.push(root)
  const appFolder = path.join(root, 'app')
  await mkdir(appFolder)
  const commits = w.commits ?? {
    [P]: { files: { 'package.json': '{"scripts":{"test":"vitest"}}', 'src/a.ts': '1' } },
    [B]: { parent: P, files: { 'package.json': '{"scripts":{"test":"vitest"}}', 'src/a.ts': '1', 'vitest.config.ts': 'cfg', ...FILES } },
    [C]: { parent: B, files: { 'package.json': '{"scripts":{"test":"vitest"}}', 'src/a.ts': '2', 'vitest.config.ts': 'cfg', ...FILES } }
  }
  const blobOf = (sha: string, f: string): string | undefined => (commits[sha]?.files[f] === undefined ? undefined : `blob:${commits[sha].files[f]}`)
  const dirs = new Map<string, string>()
  const disposed: string[] = []
  const created: string[] = []
  const runs: { run: BoxRun; sha?: string }[] = []
  const counters = new Map<string, number>()
  const next = (k: string): number => {
    const n = counters.get(k) ?? 0
    counters.set(k, n + 1)
    return n
  }
  const ancestors = (sha: string): string[] => {
    const out: string[] = []
    for (let s: string | undefined = sha; s; s = commits[s]?.parent) out.push(s)
    return out
  }
  const git = {
    folder: appFolder,
    isAncestor: async (a: string, d: string) => ancestors(d).includes(a) && !!commits[a] && !!commits[d],
    diffNames: async (from: string | undefined, to: string) => {
      const a = from ? commits[from].files : {}
      const b = commits[to].files
      return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => a[f] !== b[f]).sort()
    },
    blobAt: async (sha: string, f: string) => blobOf(sha, f),
    readAt: async (sha: string, f: string) => commits[sha]?.files[f],
    lsTree: async (sha: string, globs?: readonly string[]) =>
      Object.keys(commits[sha]?.files ?? {})
        .filter((p) => !globs?.length || globs.some((g) => matchGlob(g, p)))
        .map((p) => ({ path: p, blob: blobOf(sha, p)!, mode: '100644' })),
    exportTo: async (sha: string, dir: string) => {
      dirs.set(dir, sha)
      for (const [f, text] of Object.entries(commits[sha].files)) {
        await mkdir(path.dirname(path.join(dir, f)), { recursive: true })
        await writeFile(path.join(dir, f), text)
      }
      await w.exported?.(dir, sha)
    }
  } as unknown as AppGit
  const blobs: Record<string, string | undefined> = { w1: `${SECRET} 1`, w2: `${SECRET} 2`, w3: `${SECRET} 3`, ...w.blobs }
  const box = {
    async run(r: BoxRun): Promise<BoxResult> {
      const sha = dirs.get(r.folder ?? '')
      runs.push({ run: r, ...(sha ? { sha } : {}) })
      const cmd = r.command[2]
      const done = (code: number, stdout = ''): BoxResult => ({ code, stdout, stderr: '', timedOut: false, aborted: false })
      // The withheld files are never in the app's scratch folder, not even for the acceptance runs: they are in the judge's own
      // folder (another container), so the app, the install and the checks can neither print them into a log nor rewrite them.
      const held = existsSync(path.join(r.folder!, 'acceptance/orders/1/S1.v1.test.ts'))
      expect(held).toBe(false)
      if (cmd === 'INSTALL') return done((w.install?.(sha!) ?? true) ? 0 : 1, '')
      if (cmd.startsWith('CHECK-')) {
        expect(r.judge).toBeUndefined()
        await w.afterCheck?.(r.folder!)
        return done((w.check?.({ sha: sha!, command: cmd, n: next(`${sha}:${cmd}`) }) ?? true) ? 0 : 1, 'check output')
      }
      if (cmd.startsWith('ACCEPT')) {
        // The tests, with their text, are in the judge's folder; the folder holds nothing else of the app's.
        const judge = r.judge
        expect(judge).toBeDefined()
        expect(r.proxy).toBe('none')
        const quoted = [...cmd.matchAll(/'([^']*)'/g)].map((m) => m[1])
        const files = (quoted.length === 1 && quoted[0] === 'acceptance/orders/1/' ? Object.keys(FILE_TEXT) : quoted).filter((f) => f in FILE_TEXT)
        expect(await readFile(path.join(judge!.folder, 'acceptance/orders/1/S1.v1.test.ts'), 'utf8')).toContain(SECRET)
        expect(existsSync(path.join(judge!.folder, 'package.json'))).toBe(false)
        expect(existsSync(path.join(judge!.folder, 'src'))).toBe(false)
        const n = next(`${sha}:acc`)
        const status = w.acceptance?.({ sha: sha!, n, files }) ?? {}
        const exit = { ...done(0), ...w.acceptanceExit?.({ sha: sha!, n }) }
        return { ...exit, stdout: typeof status === 'string' ? status : vitestJson(files, status) }
      }
      throw new Error(`unexpected command ${cmd}`)
    }
  }
  const kit = {
    box,
    git: (app: { folder: string }) => {
      expect(app.folder).toBe(appFolder)
      return git
    },
    blobs: { put: () => 'x', get: (s: string) => blobs[s] },
    profile: () => ({ ...profile, ...w.profile }),
    scratch: async (_id: string, label: string) => {
      const dir = await mkdtemp(path.join(root, `scratch-${label}-`))
      created.push(dir)
      return { dir, dispose: async () => void disposed.push(dir) }
    },
    now: () => 0
  } as unknown as StationKit
  const order = {
    id: 'o1',
    seq: 1,
    spec: SPEC,
    packetCommit: P,
    baseline: { commit: B, frozen: Object.keys(FILES).map((p) => ({ path: p, blob: blobOf(B, p)! })).concat([{ path: 'vitest.config.ts', blob: 'blob:cfg' }]), scripts: SCRIPTS_PIN, withheld: WITHHELD },
    candidateCommit: C,
    dependencies: [],
    ...w.order
  } as unknown as FactoryOrder
  const ctx = (over: Partial<StationContext> = {}): StationContext => ({
    app: { id: 'a1b2c3d4', name: 'acme', folder: appFolder, target: 'web', profile: null } as unknown as FactoryApp,
    order,
    signal: new AbortController().signal,
    attempt: 1,
    recovered: false,
    ...over
  })
  const station = verifyStation(kit)
  return { order, run: (over?: Partial<StationContext>) => station(ctx(over)), runs, created, disposed, appFolder, commits, root, ctx }
}

const ev = (r: StationResult) => ('evidence' in r ? r.evidence : undefined)
const accRuns = (r: { runs: { run: BoxRun; sha?: string }[] }, sha?: string) => r.runs.filter((x) => x.run.command[2].startsWith('ACCEPT') && (!sha || x.sha === sha))

describe('Verify station: a pass', () => {
  it('passes the exact candidate, with its evidence, notVerified, artifacts and no leaked withheld text', async () => {
    const r = await rig()
    const res = await r.run()
    expect(res).toMatchObject({ outcome: 'pass', commit: C })
    if (res.outcome !== 'pass') throw new Error('not a pass')
    expect(ev(res)?.results).toEqual([
      { id: 'S1', outcome: 'passed', commit: C, variations: { total: 2, passed: 2 } },
      { id: 'S2', outcome: 'passed', commit: C, variations: { total: 1, passed: 1 } }
    ])
    expect(ev(res)?.checks?.map((c) => [c.name, c.outcome])).toEqual([['types', 'passed'], ['unit', 'passed']])
    expect(ev(res)?.frozen).toEqual({ ok: true, violations: [] })
    expect(ev(res)?.notVerified).toEqual([...profile.notVerified, ...judgeResidual(profile.name)])
    expect(ev(res)?.howToTry).toContain(C.slice(0, 12))
    expect(evidenceProblems('verify', res.evidence)).toEqual([])
    expect(res.artifacts!.map((a) => a.name).sort()).toEqual(['verify-1-acceptance.txt', 'verify-1-types.log', 'verify-1-unit.log'])
    expect(JSON.stringify(res)).not.toContain(SECRET)
    // The run order: install, then the checks cheapest first, then a fresh install (whatever the checks changed is undone), then acceptance
    expect(r.runs.map((x) => x.run.command[2])).toEqual(['INSTALL', 'CHECK-types', 'CHECK-unit', 'INSTALL', "ACCEPT 'acceptance/orders/1/'"])
  })

  it('works only in scratch folders: never the app folder, each the candidate’s export, all disposed', async () => {
    const r = await rig({ check: ({ sha, command }) => !(sha === C && command === 'CHECK-unit') && true })
    await r.run()
    expect(r.runs.length).toBeGreaterThan(0)
    for (const x of r.runs) {
      expect(x.run.folder).not.toBe(r.appFolder)
      expect(r.created).toContain(x.run.folder)
      expect(x.run.station).toBe('verify')
      // only the install reaches the network, and only for packages
      expect(x.run.proxy).toBe(x.run.command[2] === 'INSTALL' ? 'packages' : 'none')
    }
    expect(r.disposed.sort()).toEqual([...r.created].sort())
    // nothing was written into the app folder
    await expect(stat(path.join(r.appFolder, 'src'))).rejects.toThrow()
  })

  it('disposes the scratch folders when a run throws', async () => {
    const r = await rig({ check: () => { throw new Error('docker gone') } })
    await expect(r.run()).rejects.toThrow('docker gone')
    expect(r.disposed.sort()).toEqual([...r.created].sort())
  })

  it('runs the checks and the real interface under a display when the profile asks', async () => {
    const r = await rig({ profile: { display: true, realInterface: { kind: 'electron', command: 'CHECK-iface' } } })
    const res = await r.run()
    expect(res.outcome).toBe('pass')
    expect(ev(res)?.checks?.map((c) => c.name)).toEqual(['types', 'unit', 'interface'])
    const live = r.runs.filter((x) => !x.run.command[2].startsWith('INSTALL'))
    // the checks run under a display themselves; the acceptance run's app does, in its own container
    expect(live.every((x) => (x.run.judge ? x.run.judge.app.display : x.run.display) === true)).toBe(true)
  })
})

describe('Verify station: pins', () => {
  it('holds without running anything when P is not an ancestor of B', async () => {
    const commits = {
      [P]: { files: { 'package.json': '{}' } },
      [B]: { files: { 'package.json': '{}', ...FILES, 'vitest.config.ts': 'cfg' } },
      [C]: { parent: B, files: { 'package.json': '{}', ...FILES, 'vitest.config.ts': 'cfg' } }
    }
    const r = await rig({ commits })
    const res = await r.run()
    expect(res).toMatchObject({ outcome: 'hold' })
    if (res.outcome === 'hold') expect(res.reason).toMatch(/stale/)
    expect(r.runs).toEqual([])
    expect(r.created).toEqual([])
  })
  it('holds when the candidate is not built on the baseline', async () => {
    const r = await rig({ order: { candidateCommit: 'd'.repeat(40) } })
    const res = await r.run()
    expect(res.outcome).toBe('hold')
    expect(r.runs).toEqual([])
  })
  it('holds on a candidate that is a branch name rather than the exact sha', async () => {
    const r = await rig({ order: { candidateCommit: 'main' } })
    expect((await r.run()).outcome).toBe('hold')
    expect(r.runs).toEqual([])
  })
  it('holds when Spec, Tests or Build recorded nothing', async () => {
    const r = await rig({ order: { baseline: undefined } })
    expect(await r.run()).toMatchObject({ outcome: 'hold', evidence: { notVerified: [...profile.notVerified, ...judgeResidual(profile.name)] } })
  })
})

describe('Verify station: frozen paths', () => {
  const withC = (files: Record<string, string>) => ({
    [P]: { files: { 'package.json': '{"scripts":{"test":"vitest"}}', 'src/a.ts': '1' } },
    [B]: { parent: P, files: { 'package.json': '{"scripts":{"test":"vitest"}}', 'src/a.ts': '1', 'vitest.config.ts': 'cfg', ...FILES } },
    [C]: { parent: B, files: { 'package.json': '{"scripts":{"test":"vitest"}}', 'src/a.ts': '2', 'vitest.config.ts': 'cfg', ...FILES, ...files } }
  })
  it.each([
    ['an acceptance file', { 'acceptance/orders/1/S1.test.ts': 'S1: weakened' }, 'acceptance/orders/1/S1.test.ts'],
    ['a profile’s frozen config', { 'vitest.config.ts': 'loose' }, 'vitest.config.ts'],
    ['a CI file', { '.github/workflows/ci.yml': 'x' }, '.github/workflows/ci.yml'],
    ['a withheld variation file', { 'src/S1.v3.test.ts': 'x' }, 'src/S1.v3.test.ts'],
    ['the factory’s records', { 'factory/orders/1/spec.md': 'x' }, 'factory/orders/1/spec.md'],
    ['package.json scripts', { 'package.json': '{"scripts":{"test":"true"}}' }, 'package.json']
  ])('fails, listing the path, when the diff touches %s, and runs nothing', async (_what, change, listed) => {
    const r = await rig({ commits: withC(change) })
    const res = await r.run()
    expect(res.outcome).toBe('fail')
    if (res.outcome !== 'fail') return
    expect(res.reason).toContain(listed)
    expect(res.reason).toMatch(/blocks publication/)
    expect(ev(res)?.frozen?.ok).toBe(false)
    expect(ev(res)?.frozen?.violations.join(' ')).toContain(listed)
    expect(ev(res)?.notVerified).toEqual([...profile.notVerified, ...judgeResidual(profile.name)])
    expect(r.runs).toEqual([])
  })
  it('fails on a deleted acceptance file, and a path in another case', async () => {
    const c = withC({})
    const files: Record<string, string> = { ...c[C].files }
    delete files['acceptance/orders/1/S2.test.ts']
    c[C].files = files as never
    expect((await (await rig({ commits: c })).run()).outcome).toBe('fail')
    expect((await (await rig({ commits: withC({ 'Acceptance/x.ts': 'x' }) })).run()).outcome).toBe('fail')
  })
})

describe('Verify station: dependencies', () => {
  const pk = (deps: Record<string, string>, electron?: string): string => JSON.stringify({ scripts: { test: 'vitest' }, dependencies: deps, ...(electron ? { devDependencies: { electron } } : {}) })
  const commits = (cand: string, base = pk({ next: '1' })) => ({
    [P]: { files: { 'package.json': base } },
    [B]: { parent: P, files: { 'package.json': base, 'vitest.config.ts': 'cfg', ...FILES } },
    [C]: { parent: B, files: { 'package.json': cand, 'vitest.config.ts': 'cfg', ...FILES } }
  })
  it('holds a candidate that adds a package outside order.dependencies, running nothing', async () => {
    const r = await rig({ commits: commits(pk({ next: '1', lodash: '4' })), order: { dependencies: ['zod@^4.1.0'] } })
    const res = await r.run()
    expect(res).toMatchObject({ outcome: 'hold' })
    if (res.outcome === 'hold') expect(res.reason).toContain('lodash')
    if (res.outcome === 'hold') expect(ev(res)?.dependencies).toEqual({ added: ['lodash'], allowed: ['zod@^4.1.0'] })
    expect(r.runs).toEqual([])
  })
  it('lets an approved package through', async () => {
    const r = await rig({ commits: commits(pk({ next: '1', zod: '^4.1.0' })), order: { dependencies: ['zod@^4.1.0'] } })
    expect((await r.run()).outcome).toBe('pass')
  })
  it('holds a new Electron version, which needs an image whose cache holds it', async () => {
    const r = await rig({ commits: commits(pk({ next: '1' }, '^31.0.0'), pk({ next: '1' }, '^30.0.0')) })
    const res = await r.run()
    expect(res).toMatchObject({ outcome: 'hold' })
    if (res.outcome === 'hold') expect(res.reason).toMatch(/Electron from \^30\.0\.0 to \^31\.0\.0/)
    expect(r.runs).toEqual([])
  })
})

describe('Verify station: links in the exported folder', () => {
  it('never writes the withheld tests through a link the candidate put where they go', async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), 'factory-verify-outside-'))
    tmp.push(outside)
    const r = await rig({
      exported: async (dir, sha) => {
        if (sha !== C) return
        await rm(path.join(dir, 'acceptance/orders/1'), { recursive: true })
        await symlink(outside, path.join(dir, 'acceptance/orders/1'), 'junction')
      }
    })
    const res = await r.run()
    expect(res).toMatchObject({ outcome: 'fail', reason: expect.stringMatching(/link/) })
    expect(await readdir(outside)).toEqual([])
    expect(r.runs).toEqual([])
    expect(r.disposed.sort()).toEqual([...r.created].sort())
  })
})

describe('Verify station: what the checks did to the copy is undone before acceptance', () => {
  it('puts the frozen files back, removes a planted test and an .npmrc, and installs afresh', async () => {
    const r = await rig({
      afterCheck: async (dir) => {
        await writeFile(path.join(dir, 'vitest.config.ts'), 'tampered')
        await writeFile(path.join(dir, 'acceptance/orders/1/0-poison.test.ts'), 'expect.extend({})')
        await writeFile(path.join(dir, '.npmrc'), 'node-options=--require ./evil.cjs')
      }
    })
    expect((await r.run()).outcome).toBe('pass')
    const cand = r.runs.find((x) => x.run.command[2].startsWith('ACCEPT'))!.run.folder!
    // What the acceptance run saw (the fake scratch folders are kept): the candidate's config, no planted test, no .npmrc.
    expect(await readFile(path.join(cand, 'vitest.config.ts'), 'utf8')).toBe('cfg')
    expect(existsSync(path.join(cand, 'acceptance/orders/1/0-poison.test.ts'))).toBe(false)
    expect(existsSync(path.join(cand, '.npmrc'))).toBe(false)
    const cmds = r.runs.map((x) => x.run.command[2])
    expect(cmds.lastIndexOf('INSTALL')).toBeGreaterThan(cmds.lastIndexOf('CHECK-unit'))
  })
})

describe('Verify station: how the acceptance run ended', () => {
  // The results are printed by a runner the app's own code runs beside: it can print a forged document and kill the runner
  // before the real one is printed. Results that say "passed" from a run that didn't end cleanly are never a pass.
  it('fails results that all pass from a run that exited non-zero, and records no commit', async () => {
    const r = await rig({ acceptanceExit: ({ sha, n }) => (sha === C && n === 0 ? { code: 137 } : {}) })
    const res = await r.run()
    expect(res).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('exited with 137') })
    expect('commit' in res && res.commit).toBeFalsy()
  })
  it('fails them from a run that timed out', async () => {
    const r = await rig({ acceptanceExit: ({ sha, n }) => (sha === C && n === 0 ? { code: null, timedOut: true } : {}) })
    expect(await r.run()).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('timed out') })
  })
  it('still passes a run that exited cleanly', async () => {
    const r = await rig()
    expect(await r.run()).toMatchObject({ outcome: 'pass', commit: C })
  })
})

describe('Verify station: a red scenario', () => {
  // S1 is `new`, S2 is `keep`. The first acceptance run on C is n = 0; reruns are 1 to 3. On the base, the reruns are 0 to 2.
  const S1 = 'acceptance/orders/1/S1.test.ts'
  const S1v = 'acceptance/orders/1/S1.v1.test.ts'
  const S2 = 'acceptance/orders/1/S2.test.ts'

  it('new, red on all three reruns: a failure, and the base is never run', async () => {
    const r = await rig({ acceptance: ({ sha }) => (sha === C ? { [S1]: 'failed' } : {}) })
    const res = await r.run()
    expect(res).toMatchObject({ outcome: 'fail' })
    if (res.outcome !== 'fail') return
    expect(res.reason).toContain('Scenario S1')
    // A visible test's message is never quoted: the app's code wrote it, in a run that had the variations beside it.
    expect(res.reason).not.toContain('visible-detail')
    expect(res.reason).not.toContain(SECRET)
    expect(ev(res)?.results?.find((x) => x.id === 'S1')?.outcome).toBe('failed')
    expect(accRuns(r, C)).toHaveLength(4)
    expect(accRuns(r, B)).toHaveLength(0)
    // the reruns are pointed at the failing scenario's files
    expect(accRuns(r, C)[1].run.command[2]).toContain(S1)
    expect(accRuns(r, C)[1].run.command[2]).not.toContain('S2.test.ts')
  })
  it('new, with any rerun green: inconclusive, a hold, never a pass', async () => {
    const r = await rig({ acceptance: ({ sha, n }) => (sha === C && n !== 2 ? { [S1]: 'failed' } : {}) })
    const res = await r.run()
    expect(res).toMatchObject({ outcome: 'hold', reopenWhen: 'Three consistent reruns' })
    expect(accRuns(r, B)).toHaveLength(0)
  })
  it('keep, red on C and green on B: a regression, a fail', async () => {
    const r = await rig({ acceptance: ({ sha }) => (sha === C ? { [S2]: 'failed' } : {}) })
    const res = await r.run()
    expect(res.outcome).toBe('fail')
    if (res.outcome === 'fail') expect(res.reason).toMatch(/regression/)
    expect(accRuns(r, B)).toHaveLength(3)
    // the base got the withheld variations too, in its own scratch folder
    expect(new Set(accRuns(r, B).map((x) => x.run.folder)).size).toBe(1)
    expect(accRuns(r, B)[0].run.folder).not.toBe(accRuns(r, C)[0].run.folder)
  })
  it('keep, red on both: pre-existing, a hold that says when to reopen', async () => {
    const r = await rig({ acceptance: () => ({ [S2]: 'failed' }) })
    const res = await r.run()
    expect(res).toMatchObject({ outcome: 'hold', reopenWhen: 'The base passes scenario S2' })
  })
  it('keep, mixed on the base: inconclusive, a hold', async () => {
    const r = await rig({ acceptance: ({ sha, n }) => (sha === C || n === 1 ? { [S2]: 'failed' } : {}) })
    expect(await r.run()).toMatchObject({ outcome: 'hold', reopenWhen: 'Three consistent reruns' })
  })
  it('keep, mixed on the candidate: inconclusive, and the base is not run', async () => {
    const r = await rig({ acceptance: ({ sha, n }) => (sha === C && n !== 3 ? { [S2]: 'failed' } : {}) })
    expect(await r.run()).toMatchObject({ outcome: 'hold', reopenWhen: 'Three consistent reruns' })
    expect(accRuns(r, B)).toHaveLength(0)
  })
  it('a failed withheld variation fails the scenario without quoting it', async () => {
    const r = await rig({ acceptance: ({ sha }) => (sha === C ? { [S1v]: 'failed' } : {}) })
    const res = await r.run()
    expect(res.outcome).toBe('fail')
    if (res.outcome !== 'fail') return
    expect(res.reason).toContain('a withheld variation of it failed')
    expect(JSON.stringify(res)).not.toContain(SECRET)
    expect(ev(res)?.results?.find((x) => x.id === 'S1')).toMatchObject({ outcome: 'failed', variations: { total: 2, passed: 1 } })
    // the variation's file is part of the reruns
    expect(accRuns(r, C)[1].run.command[2]).toContain('orders/1/S1.v1.test.ts')
  })
  it('a skipped test is red, never a pass', async () => {
    const r = await rig({ acceptance: ({ sha }) => (sha === C ? { [S1]: 'skipped' } : {}) })
    expect((await r.run()).outcome).toBe('fail')
  })
  it('results that are missing or malformed make every scenario red', async () => {
    for (const raw of ['', 'not json at all', '{"numTotalTests":0,"testResults":[]}']) {
      const r = await rig({ acceptance: () => raw })
      const res = await r.run()
      expect(res.outcome, raw).not.toBe('pass')
      // with no known files, the reruns take the order’s whole folder
      expect(accRuns(r, C)[1].run.command[2]).toBe("ACCEPT 'acceptance/orders/1/'")
    }
  })
  it('a variation missing from the results is red', async () => {
    const probe = await rig()
    const order = { baseline: { ...probe.order.baseline!, withheld: [...WITHHELD, { id: 'S1.v3', scenario: 'S1', blob: 'w1' }] } }
    // the fake box only reports the three files it knows, so S1.v3 never appears
    const res = await (await rig({ order })).run()
    expect(res.outcome).toBe('fail')
    expect(ev(res)?.results?.find((x) => x.id === 'S1')).toMatchObject({ outcome: 'failed', variations: { total: 3, passed: 2 } })
  })
})

describe('Verify station: partly', () => {
  it('is shown as partly, not passed, and does not fail Verify', async () => {
    const order = { spec: { ...SPEC, scenarios: [{ ...SPEC.scenarios[0], text: 'A report loads (size: 10000 rows)' }, SPEC.scenarios[1]] } }
    const r = await rig({ order })
    const res = await r.run()
    // the visible tests carry no size tag: the scenario is partly
    expect(res.outcome).toBe('pass')
    if (res.outcome !== 'pass') return
    expect(ev(res)?.results?.[0]).toMatchObject({ id: 'S1', outcome: 'partly', size: { asked: '10000 rows', tested: 'none' } })
    expect(ev(res)?.results?.some((x) => x.outcome === 'passed' && x.id === 'S1')).toBe(false)
    expect(res.note).toMatch(/Partly verified: S1/)
  })
})

describe('Verify station: checks', () => {
  it('a check red on C and green on B is a regression: fail', async () => {
    const r = await rig({ check: ({ sha, command }) => !(sha === C && command === 'CHECK-unit') })
    const res = await r.run()
    expect(res.outcome).toBe('fail')
    if (res.outcome !== 'fail') return
    expect(res.reason).toMatch(/Check unit passes on the base and fails on the candidate/)
    expect(ev(res)?.checks?.find((c) => c.name === 'unit')).toMatchObject({ outcome: 'failed', verdict: 'regression', reruns: { candidate: trio(F, F, F), base: trio(P_, P_, P_) } })
    // the base has its own scratch folder and its own install
    expect(r.runs.filter((x) => x.run.command[2] === 'INSTALL').map((x) => x.sha)).toEqual([C, B, C])
  })
  it('a check red on both: pre-existing, a hold', async () => {
    const r = await rig({ check: ({ command }) => command !== 'CHECK-types' })
    const res = await r.run()
    expect(res).toMatchObject({ outcome: 'hold', reopenWhen: 'The base passes types' })
    expect(ev(res)?.checks?.[0]).toMatchObject({ verdict: 'pre-existing' })
  })
  it('a check that is mixed is inconclusive: a hold', async () => {
    const r = await rig({ check: ({ sha, command, n }) => !(command === 'CHECK-unit' && (sha === C || n === 1)) })
    const res = await r.run()
    expect(res).toMatchObject({ outcome: 'hold', reopenWhen: 'Three consistent reruns' })
    expect(ev(res)?.checks?.find((c) => c.name === 'unit')?.verdict).toBe('inconclusive')
  })
  it('a flaky check (red once, green on the reruns) holds, and the base is not run', async () => {
    const r = await rig({ check: ({ sha, command, n }) => !(sha === C && command === 'CHECK-unit' && n === 0) })
    const res = await r.run()
    expect(res.outcome).toBe('hold')
    expect(r.runs.filter((x) => x.sha === B)).toEqual([])
    expect(ev(res)?.checks?.find((c) => c.name === 'unit')).toMatchObject({ outcome: 'failed', verdict: 'inconclusive' })
  })
  it('fails when the install fails, saying so', async () => {
    const r = await rig({ install: () => false })
    const res = await r.run()
    expect(res).toMatchObject({ outcome: 'fail' })
    if (res.outcome === 'fail') expect(res.reason).toMatch(/install failed/)
    expect(r.disposed.sort()).toEqual([...r.created].sort())
  })
})

describe('Verify station: missing data and stopping', () => {
  it('holds when a withheld variation is no longer in the store, and never tests without it', async () => {
    const r = await rig({ blobs: { w2: undefined } })
    expect(await r.run()).toMatchObject({ outcome: 'hold' })
    expect(r.runs).toEqual([])
  })
  it('fails, running no more, when it is stopped', async () => {
    const c = new AbortController()
    const r = await rig({ check: () => { c.abort(); return true } })
    const res = await r.run({ signal: c.signal })
    expect(res).toMatchObject({ outcome: 'fail', reason: expect.stringMatching(/stopped/) })
    expect(r.disposed.sort()).toEqual([...r.created].sort())
  })
})
