// The rules of the Verify station (docs/research/software-factory-impl-2.md §4.5; pure). Verify is the station that decides,
// so it is strict: nothing here lets a skipped, neutral, flaky or inconclusive result count as a pass, and every doubt is a
// hold or a fail. The station (src/main/factoryStations/verify.ts) gathers the facts in a scratch folder; these functions
// decide what they mean.
import type { CheckRun, Evidence, ScenarioCheck, ScenarioKind, TestOutcome } from './factory'
import { countsAsPassed } from './factory'
import { isFrozen, normalizePath } from './factoryPaths'
import { sizeVerdict, type ScenarioResult } from './factoryResults'

/** How many times a red result is run again, on the candidate and (for `keep` and checks) on the base. */
export const RERUNS = 3

const SHA = /^[0-9a-f]{40}$/
const WITHHELD_FILE = /(?:^|\/)S0*\d{1,3}\.v0*\d+\.(?:test|spec)\.[cm]?[jt]sx?$/i

// ---- pins ----

export interface PinFacts {
  packet?: string
  baseline?: string
  candidate?: string
  // `git merge-base --is-ancestor` answers; undefined when it wasn't asked (a sha that isn't one)
  packetIsAncestorOfBaseline?: boolean
  baselineIsAncestorOfCandidate?: boolean
}

/** Why the pins don't hold, in plain words; empty when P is an ancestor of B and B of C, all three full commit ids. */
export function pinProblems(p: PinFacts): string[] {
  const out: string[] = []
  const named: [string, string | undefined][] = [
    ['Spec’s pinned commit', p.packet],
    ['Tests’ baseline commit', p.baseline],
    ['Build’s candidate commit', p.candidate]
  ]
  for (const [what, sha] of named) {
    if (!sha) out.push(`${what} is not recorded.`)
    // A branch name or a short id can move or be ambiguous: only the exact id is verified.
    else if (!SHA.test(sha)) out.push(`${what} is not a full commit id.`)
  }
  if (out.length) return out
  if (p.packetIsAncestorOfBaseline !== true) out.push('The baseline is not built on the commit Spec pinned: the pin is stale.')
  if (p.baselineIsAncestorOfCandidate !== true) out.push('The candidate is not built on the baseline Tests recorded: the pin is stale.')
  return out
}

// ---- package.json ----

function packageJson(text: string | undefined): { value?: Record<string, unknown>; problem?: string } {
  if (text === undefined) return {}
  try {
    const v: unknown = JSON.parse(text)
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? { value: v as Record<string, unknown> } : { problem: 'package.json is not an object.' }
  } catch {
    return { problem: 'package.json is not valid JSON.' }
  }
}

const DEP_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const
const INSTALL_SHAPING = ['overrides', 'workspaces', 'bundleDependencies', 'bundledDependencies'] as const

const REGISTRY = 'https://registry.npmjs.org/'

/**
 * Lockfile entries that don't install the package they name from the npm registry: a link (a workspace standing in for a
 * package), a file, git or other URL, a missing integrity, or a registry tarball of another name or version. `npm ci` installs
 * what the lockfile says, so one such entry could put a test runner that reports every test as passed where `vitest` or
 * `@playwright/test` goes, with package.json unchanged. Bundled entries come inside their parent's tarball and are skipped.
 */
export function lockfileProblems(text: string | undefined): string[] {
  if (text === undefined) return []
  let lock: unknown
  try {
    lock = JSON.parse(text)
  } catch {
    return ['package-lock.json is not valid JSON.']
  }
  const packages = (lock as { packages?: unknown } | null)?.packages
  if (typeof packages !== 'object' || packages === null || Array.isArray(packages)) return ['package-lock.json has no "packages" (lockfile version 2 or 3).']
  const out: string[] = []
  for (const [key, raw] of Object.entries(packages as Record<string, unknown>)) {
    if (key === '') continue
    const v = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
    if (v.inBundle === true) continue
    const at = key.lastIndexOf('node_modules/')
    if (at < 0) {
      out.push(`${key} (not a package folder)`)
      continue
    }
    if (v.link === true) {
      out.push(`${key} (a link to ${String(v.resolved ?? 'a folder')})`)
      continue
    }
    // An alias (`"x": "npm:y@1"`) names its real package in `name`.
    const name = typeof v.name === 'string' ? v.name : key.slice(at + 'node_modules/'.length)
    const version = typeof v.version === 'string' ? v.version : ''
    const base = name.slice(name.lastIndexOf('/') + 1)
    const want = `${REGISTRY}${name}/-/${base}-${version}.tgz`
    if (typeof v.resolved !== 'string' || v.resolved !== want) out.push(`${key} (resolved from ${typeof v.resolved === 'string' ? v.resolved.slice(0, 120) : 'nowhere'})`)
    else if (typeof v.integrity !== 'string' || !v.integrity) out.push(`${key} (no integrity)`)
  }
  return out
}

function depsOf(pkg: Record<string, unknown> | undefined): Map<string, string> {
  const out = new Map<string, string>()
  for (const s of DEP_SECTIONS) {
    const section = pkg?.[s]
    if (typeof section !== 'object' || section === null || Array.isArray(section)) continue
    for (const [name, spec] of Object.entries(section)) out.set(name, typeof spec === 'string' ? spec : '')
  }
  return out
}

/** The package name of a dependency entry: `zod@^4.1.0` is `zod`, `@scope/pkg@1` is `@scope/pkg`, a bare name stays. */
export function packageName(entry: string): string {
  const s = entry.trim()
  const at = s.indexOf('@', 1)
  return at > 0 ? s.slice(0, at) : s
}

/** `package.json#scripts` as one canonical text (keys sorted), so two commits' scripts compare as text. */
export function scriptsText(packageJsonText: string | undefined): string {
  const p = packageJson(packageJsonText)
  // A package.json that can't be read is never equal to one that can.
  if (p.problem) return `\0${p.problem}`
  const scripts = p.value?.scripts
  if (typeof scripts !== 'object' || scripts === null || Array.isArray(scripts)) return '{}'
  return JSON.stringify(Object.entries(scripts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

export interface DependencyFacts {
  // Packages the candidate added to package.json (any section), by name
  added: string[]
  // `order.dependencies`, as Spec listed them
  allowed: string[]
  // Added or changed (and `overrides`, when it changed) and not allowed
  outside: string[]
  // Packages the base had whose spec the candidate changed (Electron aside), by name
  changed?: string[]
  // Electron's version in the candidate when it differs from the base's
  electron?: { from: string; to: string }
  problem?: string
}

/** What the candidate's package.json adds to the base's, against the dependencies the order's packet approved (D33). */
export function dependencyFacts(base: string | undefined, candidate: string | undefined, allowed: readonly string[] = []): DependencyFacts {
  const b = packageJson(base)
  const c = packageJson(candidate)
  const allowedList = [...allowed]
  if (c.problem) return { added: [], allowed: allowedList, outside: [], problem: `The candidate’s ${c.problem}` }
  const before = depsOf(b.value)
  const after = depsOf(c.value)
  const added = [...after.keys()].filter((n) => !before.has(n)).sort()
  const ok = new Set(allowedList.map(packageName))
  // A package already there that now points elsewhere (another version, `npm:other@…`, a git or file source) or that an
  // `overrides` entry now replaces is a dependency change too (D33): left unasked, it could swap the test runner itself for a
  // package that reports every test as passed. Electron's own version change has its own hold below.
  const changed = [...after.keys()].filter((n) => before.has(n) && before.get(n) !== after.get(n) && n !== 'electron').sort()
  // The fields that decide which package a name installs as: an override, a workspace of the same name, a bundled copy.
  const overridden = INSTALL_SHAPING.filter((k) => JSON.stringify(b.value?.[k] ?? null) !== JSON.stringify(c.value?.[k] ?? null))
  const outside = [...new Set([...added, ...changed].filter((n) => !ok.has(n)).concat(overridden))].sort()
  const out: DependencyFacts = { added, allowed: allowedList, outside, ...(changed.length ? { changed } : {}) }
  const from = before.get('electron')
  const to = after.get('electron')
  if (from !== undefined && to !== undefined && from !== to) out.electron = { from, to }
  return out
}

// ---- frozen ----

export interface FrozenFacts {
  // `git diff --name-only B C`
  changed: readonly string[]
  // frozenSet(profile)
  frozen: readonly string[]
  // The baseline's frozen files, and the blob each has in the candidate (undefined when it's gone)
  baselineFrozen: readonly { path: string; blob: string }[]
  blobAtCandidate: Readonly<Record<string, string | undefined>>
  scriptsChanged: boolean
  // Changed paths that the candidate holds as a link or a submodule (`linksIn`)
  links?: readonly string[]
}

/**
 * The changed paths a commit holds as a symbolic link (git mode 120000) or a submodule (160000). Neither is app code: a link can
 * point anywhere on the computer that checks the commit out (Verify's copy, a reviewer's clone, CI), and a submodule brings in
 * a tree no station looked at. Build, Verify and Pull request all refuse one, so none reaches a published commit.
 */
export function linksIn(tree: readonly { path: string; mode: string }[], changed: readonly string[]): string[] {
  const touched = new Set(changed)
  return tree.filter((e) => (e.mode === '120000' || e.mode === '160000') && touched.has(e.path)).map((e) => e.path).sort()
}

/**
 * The frozen check, on the diff (D18, lesson 1). A violation is a changed path in the frozen set that does not keep its
 * baseline blob, a baseline frozen file that is gone or different, a changed withheld-variation file anywhere, or changed
 * `package.json#scripts`. Any of them fails Verify and blocks publication.
 */
export function frozenReport(f: FrozenFacts): { ok: boolean; violations: string[] } {
  const violations = new Set<string>()
  const kept = new Map(f.baselineFrozen.map((b) => [b.path, b.blob]))
  for (const p of f.changed) {
    if (isFrozen(p, f.frozen)) {
      // A file changed against B can't keep the blob B recorded; the blob check is what clears a path that is the same
      // in both (a rename's other half, say).
      const blob = kept.get(p)
      if (blob === undefined || f.blobAtCandidate[p] !== blob) violations.add(`${p} (frozen path changed)`)
    } else if (WITHHELD_FILE.test(p) || p.split('/').includes('.withheld')) violations.add(`${p} (a withheld variation)`)
    // npm's own config: its `node-options` would load the candidate's code into the test runner, which then reports what it likes.
    else if (p.split('/').pop() === '.npmrc') violations.add(`${p} (npm's config, which can load code into the test runner)`)
  }
  for (const { path, blob } of f.baselineFrozen) {
    const now = f.blobAtCandidate[path]
    if (now === undefined) violations.add(`${path} (frozen file is gone)`)
    else if (now !== blob) violations.add(`${path} (frozen file differs from the baseline)`)
  }
  if (f.scriptsChanged) violations.add('package.json (scripts changed)')
  for (const p of f.links ?? []) violations.add(`${p} (a link or submodule, which can point outside the folder)`)
  const list = [...violations].sort()
  return { ok: list.length === 0, violations: list }
}

// ---- scenarios ----

/** The size a scenario asks for: `(size: 10000 rows)` in its text. */
export function askedSize(text: string): string | undefined {
  const m = /\(\s*size\s*:\s*([^)]+?)\s*\)/i.exec(text)
  return m ? m[1] : undefined
}

/**
 * Whether one run of a scenario's tests is green. Strict: it needs a visible test, every visible test passed, no test passed
 * only on a retry (flaky), no file that failed to run, and every withheld variation the order has passed. A variation that
 * is missing from the results is as red as one that failed.
 */
export function scenarioOutcome(result: ScenarioResult | undefined, expectedVariations: number): TestOutcome {
  if (!result || result.outcome !== 'passed') return 'failed'
  const all = [...result.visible, ...result.variations]
  if (all.some((t) => t.flaky || t.suiteError || !countsAsPassed(t.outcome))) return 'failed'
  if (result.variationsTotal < expectedVariations || result.variationsPassed !== result.variationsTotal) return 'failed'
  return 'passed'
}

export type RerunVerdict = 'failure' | 'regression' | 'pre-existing' | 'inconclusive'

const allRed = (r: readonly TestOutcome[] | undefined): boolean => !!r && r.length === RERUNS && r.every((o) => !countsAsPassed(o))
const allGreen = (r: readonly TestOutcome[] | undefined): boolean => !!r && r.length === RERUNS && r.every(countsAsPassed)

/**
 * The §4.5 table. `new`: red on every candidate rerun is a failure, anything else inconclusive (the base is red by
 * construction and is not asked). `keep` and `check`: red on the candidate and green on the base is a regression, red on both
 * is pre-existing, anything else, including a rerun that is green or a base that is mixed, is inconclusive. Fewer than three
 * reruns is inconclusive too.
 */
export function rerunVerdict(kind: ScenarioKind | 'check', candidate: readonly TestOutcome[], base?: readonly TestOutcome[]): RerunVerdict {
  if (!allRed(candidate)) return 'inconclusive'
  if (kind === 'new') return 'failure'
  if (allGreen(base)) return 'regression'
  if (allRed(base)) return 'pre-existing'
  return 'inconclusive'
}

export interface ScenarioFacts {
  id: string
  kind: ScenarioKind
  // The scenario's text, for its `(size: X)`
  text: string
  // `order.baseline.withheld` entries for this scenario
  expectedVariations: number
  // The first run's results for it (undefined: no test result at all)
  result?: ScenarioResult
  // The reruns of the red scenario, one outcome per run
  reruns?: { candidate: TestOutcome[]; base: TestOutcome[] }
}

export interface CheckFacts {
  name: string
  outcome: TestOutcome
  ms: number
  log?: string
  reruns?: { candidate: TestOutcome[]; base: TestOutcome[] }
}

export interface Verdicts {
  fails: string[]
  holds: { reason: string; reopenWhen: string }[]
}

/**
 * What a red scenario says in words for Build. A withheld variation is named, never quoted: its assertion stays secret. Nor is a
 * visible test's failure message quoted: the run that produced it had the variations in its folder, and the app's own code runs
 * in it and chooses what the message holds (the "received" value), so it could carry a variation's text, encoded past any scrub,
 * into Build's next prompt. The builder has the visible tests and a shell, and sees their messages by running them itself.
 */
function redWords(f: ScenarioFacts): string {
  const r = f.result
  if (!r || r.outcome === 'missing') return `Scenario ${f.id} has no passing test result (a missing, malformed, skipped or neutral result counts as failed).`
  const visible = r.visible.find((t) => !countsAsPassed(t.outcome))
  if (visible) return `Scenario ${f.id} fails its visible test${visible.outcome === 'failed' ? '' : ` (it was ${visible.outcome}, which counts as failed)`}; run it to see why.`
  if (r.visible.some((t) => t.flaky)) return `Scenario ${f.id} passed only on a retry.`
  if (r.variationsTotal < f.expectedVariations) return `Scenario ${f.id}: a withheld variation produced no result.`
  return `Scenario ${f.id}: a withheld variation of it failed.`
}

function scenarioCheck(f: ScenarioFacts, commit: string, verdicts: Verdicts): ScenarioCheck {
  const r = f.result
  const total = Math.max(r?.variationsTotal ?? 0, f.expectedVariations)
  const passedVariations = Math.min(r?.variationsPassed ?? 0, total)
  const ask = askedSize(f.text)
  const base = { id: f.id, commit, variations: { total, passed: passedVariations } }
  const tested = r?.sizes ?? []
  const size = ask !== undefined ? { size: { asked: ask, tested: tested.length ? tested.join(', ') : 'none' } } : {}

  if (scenarioOutcome(r, f.expectedVariations) === 'passed') {
    const v = sizeVerdict(ask, tested)
    // Tests at a smaller size than asked, or at a size that can't be compared, are not "passed" (D32, fix 6).
    if (v !== 'enough') {
      const detail = v === 'unknown' ? `Asks for size “${ask}”, which the tests’ sizes can’t be compared with: partly verified.` : `Asks for size “${ask}”, but the tests ran at ${tested.length ? tested.join(', ') : 'no tagged size'}: partly verified.`
      return { ...base, ...size, outcome: 'partly', detail }
    }
    return { ...base, ...size, outcome: 'passed' }
  }

  const words = redWords(f)
  const verdict = rerunVerdict(f.kind, f.reruns?.candidate ?? [], f.reruns?.base)
  if (verdict === 'failure') verdicts.fails.push(`${words} It failed on all ${RERUNS} reruns.`)
  else if (verdict === 'regression') verdicts.fails.push(`${words} It passes on the base and fails on the candidate: a regression.`)
  else if (verdict === 'pre-existing') verdicts.holds.push({ reason: `${words} It fails on the base too: pre-existing.`, reopenWhen: `The base passes scenario ${f.id}` })
  else verdicts.holds.push({ reason: `${words} Its reruns disagree, so it can’t be called a failure or a pass.`, reopenWhen: 'Three consistent reruns' })
  return { ...base, ...size, outcome: 'failed', detail: verdict === 'inconclusive' ? 'inconclusive' : verdict }
}

function checkRun(c: CheckFacts, verdicts: Verdicts): CheckRun {
  const run: CheckRun = { name: c.name, outcome: c.outcome, ms: c.ms, ...(c.log ? { log: c.log } : {}) }
  if (countsAsPassed(c.outcome)) return run
  const reruns = c.reruns ?? { candidate: [], base: [] }
  const verdict = rerunVerdict('check', reruns.candidate, reruns.base)
  const v = verdict === 'failure' ? 'regression' : verdict
  if (verdict === 'regression') verdicts.fails.push(`Check ${c.name} passes on the base and fails on the candidate: a regression.`)
  else if (verdict === 'pre-existing') verdicts.holds.push({ reason: `Check ${c.name} fails on the base too: pre-existing.`, reopenWhen: `The base passes ${c.name}` })
  else verdicts.holds.push({ reason: `Check ${c.name} failed and its reruns disagree, so it can’t be called a failure or a pass.`, reopenWhen: 'Three consistent reruns' })
  return { ...run, reruns: { candidate: [...reruns.candidate], base: [...reruns.base] }, verdict: v as NonNullable<CheckRun['verdict']> }
}

// ---- the decision ----

export interface VerifyFacts {
  // The candidate Verify was asked about
  commit: string
  pins: string[]
  frozen?: { ok: boolean; violations: string[] }
  dependencies?: DependencyFacts
  // The profile's `notVerified`, copied into the evidence whatever the outcome
  notVerified: readonly string[]
  howToTry?: string
  scenarios: ScenarioFacts[]
  checks: CheckFacts[]
}

export type VerifyDecision =
  | { outcome: 'pass'; evidence: Evidence; partly: string[] }
  | { outcome: 'fail'; reason: string; evidence: Evidence }
  | { outcome: 'hold'; reason: string; reopenWhen: string; evidence: Evidence }

function baseEvidence(f: Pick<VerifyFacts, 'frozen' | 'dependencies' | 'notVerified' | 'howToTry'>): Evidence {
  return {
    ...(f.frozen ? { frozen: { ok: f.frozen.ok, violations: [...f.frozen.violations] } } : {}),
    ...(f.dependencies ? { dependencies: { added: [...f.dependencies.added], allowed: [...f.dependencies.allowed] } } : {}),
    ...(f.howToTry ? { howToTry: f.howToTry } : {}),
    notVerified: [...f.notVerified]
  }
}

/**
 * What can be decided before anything runs, in the order §4.5 gives: stale pins hold, a frozen violation fails, a dependency
 * outside the approved list (or an Electron the image doesn't cache) holds. Undefined when the run may go on.
 */
export function staticDecision(f: Pick<VerifyFacts, 'pins' | 'frozen' | 'dependencies' | 'notVerified' | 'howToTry'>): VerifyDecision | undefined {
  const evidence = baseEvidence(f)
  if (f.pins.length) return { outcome: 'hold', reason: f.pins.join(' '), reopenWhen: 'Tests and Build run again on the current pins', evidence }
  if (f.frozen && !f.frozen.ok) {
    return { outcome: 'fail', reason: `The candidate changes what is frozen: ${f.frozen.violations.join(', ')}. This blocks publication.`, evidence }
  }
  const d = f.dependencies
  if (d?.problem) return { outcome: 'fail', reason: d.problem, evidence }
  if (d && d.outside.length) {
    return {
      outcome: 'hold',
      reason: `The candidate ${d.outside.some((n) => (INSTALL_SHAPING as readonly string[]).includes(n) || d.changed?.includes(n)) ? 'adds or changes' : 'adds'} packages the order’s packet did not approve: ${d.outside.join(', ')}.`,
      reopenWhen: `The order’s dependencies list ${d.outside.join(', ')}, or the candidate drops ${d.outside.length === 1 ? 'it' : 'them'}`,
      evidence
    }
  }
  if (d?.electron) {
    return {
      outcome: 'hold',
      reason: `The candidate changes Electron from ${d.electron.from} to ${d.electron.to}, and the factory image’s Electron cache holds only the starter’s version.`,
      reopenWhen: `The factory image is rebuilt with Electron ${d.electron.to}`,
      evidence
    }
  }
  return undefined
}

/**
 * Verify's decision (§4.5 steps 5 to 7). Every scenario has to be passed or partly, every check green, the frozen set clean
 * and the dependencies allowed. A red result is judged by its reruns; a fail outranks a hold, because Build can fix a fail.
 * `partly` never counts as passed, and `skipped`, `neutral` and flaky results are red.
 */
export function verifyDecision(f: VerifyFacts): VerifyDecision {
  const early = staticDecision(f)
  if (early) return early
  const verdicts: Verdicts = { fails: [], holds: [] }
  const results = f.scenarios.map((s) => scenarioCheck(s, f.commit, verdicts))
  const checks = f.checks.map((c) => checkRun(c, verdicts))
  const evidence: Evidence = { results, ...(checks.length ? { checks } : {}), ...baseEvidence(f) }
  // A verdict about nothing is not a pass.
  if (f.scenarios.length === 0) return { outcome: 'fail', reason: 'The order has no scenario to verify.', evidence }
  if (verdicts.fails.length) return { outcome: 'fail', reason: verdicts.fails.join(' '), evidence }
  if (verdicts.holds.length) {
    const when = [...new Set(verdicts.holds.map((h) => h.reopenWhen))]
    return { outcome: 'hold', reason: verdicts.holds.map((h) => h.reason).join(' '), reopenWhen: when.join('; '), evidence }
  }
  return { outcome: 'pass', evidence, partly: results.filter((r) => r.outcome === 'partly').map((r) => r.id) }
}

/** A line telling a person how to see the candidate for themselves. */
export function howToTry(p: { tryIt: string; install: string | null; realInterface: { command: string } | null }, commit: string): string {
  const steps = [`check out ${commit.slice(0, 12)}`, ...(p.install ? [`run \`${p.install}\``] : [])]
  steps.push(p.realInterface ? `run \`${p.realInterface.command}\`` : 'run its checks')
  return `${steps.join(', then ')} (it is tried as: ${p.tryIt}).`
}

/** Whether a path in a results file is one of the order's acceptance files, made relative to the folder (`acceptance/…`). */
export function acceptancePath(file: string | undefined): string | undefined {
  if (!file) return undefined
  const norm = file.replace(/\\/g, '/')
  const at = norm.search(/(?:^|\/)acceptance\//)
  if (at < 0) return undefined
  return normalizePath(norm.slice(norm.startsWith('acceptance/') ? 0 : at + 1))
}

// ---- what Tests (O2) and Verify (O4) both do, written once so the two can't drift apart ----

/** The folder of an order's acceptance tests. */
export const acceptanceOrderDir = (seq: number): string => `acceptance/orders/${seq}`

/** The scripts pin: `package.json#scripts` as one canonical text, keys sorted. Tests hashes it into `baseline.scripts`; Build and Verify compare it. A package.json that can't be read never equals one that can. */
export function scriptsPinText(packageJsonText: string | undefined): string {
  if (packageJsonText === undefined) return '{}'
  let scripts: Record<string, unknown> = {}
  try {
    const v: unknown = JSON.parse(packageJsonText)
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return '\0not an object'
    const s = (v as { scripts?: unknown }).scripts
    if (s && typeof s === 'object' && !Array.isArray(s)) scripts = s as Record<string, unknown>
  } catch {
    return '\0not json'
  }
  return JSON.stringify(Object.fromEntries(Object.keys(scripts).sort().map((k) => [k, scripts[k]])))
}

/** Where a withheld variation goes in a scratch copy, in both stations: beside the order's visible tests, as `S<k>.v<j>.test.ts`. */
export const withheldTestPath = (seq: number, id: string): string => `${acceptanceOrderDir(seq)}/${id}.test.ts`

/** Whether a visible test of an order is named like a withheld variation (it would be overwritten by one, so Tests refuses it). */
export const looksWithheld = (file: string): boolean => WITHHELD_FILE.test(file)

const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/** The acceptance command, in both stations: the profile's command and the files or folders it is pointed at (a folder ends in `/`, so order 1 never matches order 10). */
export const acceptanceCommand = (command: string, targets: readonly string[]): string => `${command} ${targets.map(shellQuote).join(' ')}`
export const orderTarget = (seq: number): string => `${acceptanceOrderDir(seq)}/`

/** How much of the results file the box keeps: one JSON document, which a tail that dropped its start would not parse. */
export const RESULTS_BYTES = 32 * 1024 * 1024

/** The results of one order only: the tests whose file is under its folder (a result with no file can't be placed, so it stays and is counted). */
export function ownResults<T extends { tests: { file?: string }[] }>(parsed: T, seq: number): T {
  const dir = `${acceptanceOrderDir(seq)}/`
  return {
    ...parsed,
    tests: parsed.tests.filter((t) => {
      if (!t.file) return true
      const f = t.file.replace(/\\/g, '/')
      return f.startsWith(dir) || f.includes(`/${dir}`)
    })
  }
}
