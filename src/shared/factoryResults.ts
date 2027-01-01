// The results parser (S1; pure). Reads the JSON a test run leaves (Vitest's `--reporter=json`, Playwright's `json` reporter)
// into outcomes per test and per scenario, for Tests (the red-baseline rule) and Verify (§4.4–4.5).
//
// It never throws and never trusts a file: a missing, malformed or empty file is `ok: false` with the reason in
// `problems`, and a caller counts that as `failed` (§4.10). `skipped` and `neutral` never count as passed (lesson 5).
// Scenario tests are titled `S<k>: …` (and may be tagged `[size <x>]`); withheld variations live in `S<k>.v<j>.test.ts`.
import { countsAsPassed, type TestOutcome } from './factory'

export type ResultsFormat = 'vitest-json' | 'playwright-json'

/** An assertion that failed (the test ran and its expectation was false), or an error that stopped it (import, syntax, timeout…). */
export type FailureKind = 'assertion' | 'error'

export interface ParsedTest {
  // File (when known) and the full title, for telling two tests with one title apart
  id: string
  file?: string
  // The full title, ancestors first, joined with " > "
  name: string
  outcome: TestOutcome
  failure?: FailureKind
  // The first failure message, cut short
  message?: string
  // `S3` from the title (or the file name), when there is one
  scenario?: string
  // `2` for `S3.v2.test.ts`; absent for a visible test
  variation?: number
  // `[size 10000]` in the title
  size?: string
  // Passed only on a retry (Playwright); counted as failed here, and Verify decides by rerunning
  flaky?: boolean
  // A whole file that failed to run, with no test inside it
  suiteError?: boolean
  ms?: number
}

export interface ParsedResults {
  format: ResultsFormat
  // False for anything that can't be trusted as a pass: not JSON, not this format, no tests, counts that disagree
  ok: boolean
  problems: string[]
  tests: ParsedTest[]
  counts: Record<TestOutcome, number>
}

const MESSAGE_LIMIT = 600
const cut = (s: string): string => (s.length > MESSAGE_LIMIT ? `${s.slice(0, MESSAGE_LIMIT)}…` : s)

const ASSERTION = /AssertionError|\bexpect\(|\bExpected\b[:\s]|\bReceived\b[:\s]|to(?:Be|Equal|StrictEqual|Match|Contain|Have|Throw|Be[A-Z])\w*\(|expected .{0,200}? to |expected .{0,200}? (?:be|equal|include|match|have|contain)/i
const BROKEN = /SyntaxError|ReferenceError|TypeError|RangeError|Cannot find (?:module|package|name)|Failed to (?:resolve|load|parse)|ERR_MODULE_NOT_FOUND|ERR_\w+|is not defined|is not a function|Unexpected token|Transform failed|timed out|Timeout of|ECONN\w+|ENOENT|No test suite found|Hook timed out/i

/** Whether a failure message is an assertion (the test ran and its expectation was false) or an error that kept it from running. */
export function failureKind(message: string | undefined): FailureKind {
  const m = message ?? ''
  if (ASSERTION.test(m) && !/Test timeout of|Hook timed out|No test suite found/i.test(m)) return 'assertion'
  if (BROKEN.test(m)) return 'error'
  // A failure that says nothing is not shown to be an assertion
  return 'error'
}

const ID = /(?:^|[\\/\s>])S\s*0*(\d{1,3})(?=\s*[:.\-–—]|\s*\[|\s*$|\s+\S)/
const TITLE_ID = /^\s*S\s*0*(\d{1,3})\s*(?:[:.\-–—]|\s)/i
const FILE_ID = /(?:^|[\\/])S0*(\d{1,3})(?:\.v0*(\d+))?\.(?:test|spec)\.[cm]?[jt]sx?$/i
const SIZE = /\[\s*size\s*[:=]?\s*([^\]]+?)\s*\]/i

/** The scenario, variation and size a test says it belongs to. Exported for the Tests station's own checks. */
export function scenarioOf(parts: { file?: string; titles: string[] }): { scenario?: string; variation?: number; size?: string } {
  const out: { scenario?: string; variation?: number; size?: string } = {}
  const f = parts.file ? FILE_ID.exec(parts.file) : null
  if (f) {
    out.scenario = `S${Number(f[1])}`
    if (f[2] !== undefined) out.variation = Number(f[2])
  }
  // The innermost title that starts with S<k> wins, as describe('S1: …') > it('works') or it('S1: …')
  for (const t of [...parts.titles].reverse()) {
    const m = TITLE_ID.exec(t)
    if (m) {
      const id = `S${Number(m[1])}`
      // A file name and a title that disagree: the file name is what Foreman wrote, so it wins
      if (!out.scenario) out.scenario = id
      break
    }
  }
  for (const t of [...parts.titles].reverse()) {
    const s = SIZE.exec(t)
    if (s) {
      out.size = s[1].trim()
      break
    }
  }
  return out
}

function outcomeOf(status: unknown): TestOutcome {
  switch (typeof status === 'string' ? status.toLowerCase() : '') {
    case 'passed':
    case 'pass':
    case 'expected':
    case 'ok':
      return 'passed'
    case 'failed':
    case 'fail':
    case 'unexpected':
    case 'timedout':
    case 'interrupted':
    case 'error':
      return 'failed'
    case 'skipped':
    case 'pending':
    case 'todo':
    case 'disabled':
    case 'only':
      return 'skipped'
    default:
      return 'neutral'
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

const emptyCounts = (): Record<TestOutcome, number> => ({ passed: 0, failed: 0, skipped: 0, neutral: 0 })

function finish(format: ResultsFormat, tests: ParsedTest[], problems: string[]): ParsedResults {
  const counts = emptyCounts()
  for (const t of tests) counts[t.outcome]++
  if (tests.length === 0 && problems.length === 0) problems.push('The results file lists no tests: a run that ran nothing proves nothing.')
  if (tests.length > 0 && counts.passed === 0 && counts.failed === 0 && problems.length === 0) problems.push('Every test in the results file was skipped or neutral: nothing was shown to pass.')
  return { format, ok: problems.length === 0, problems, tests, counts }
}

function readJson(text: string): { value?: unknown; problem?: string } {
  const t = (typeof text === 'string' ? text : '').replace(/^﻿/, '').trim()
  if (!t) return { problem: 'The results file is empty or missing.' }
  try {
    return { value: JSON.parse(t) }
  } catch {
    // A reporter that was printed among other output: the outermost braces
    const a = t.indexOf('{')
    const b = t.lastIndexOf('}')
    if (a >= 0 && b > a) {
      try {
        return { value: JSON.parse(t.slice(a, b + 1)) }
      } catch {
        /* fall through */
      }
    }
    return { problem: 'The results file is not valid JSON.' }
  }
}

function fromVitest(root: Record<string, unknown>): ParsedResults {
  const problems: string[] = []
  const tests: ParsedTest[] = []
  const files = arr(root.testResults)
  if (!Array.isArray(root.testResults)) problems.push('The results file has no "testResults" list: it is not Vitest JSON.')
  // A field of the wrong type means the file wasn’t written by the reporter (or was edited): it is not read as a result.
  const shape = (what: string): void => void (problems.includes(what) || problems.push(what))
  for (const f of files) {
    if (!isObj(f)) {
      shape('The results file lists a test file that is not an object.')
      continue
    }
    const file = str(f.name)
    if (f.assertionResults !== undefined && !Array.isArray(f.assertionResults)) shape('A test file’s "assertionResults" is not a list.')
    if (arr(f.assertionResults).some((r) => !isObj(r))) shape('A test in the results file is not an object.')
    const results = arr(f.assertionResults).filter(isObj)
    for (const r of results) {
      if (r.ancestorTitles !== undefined && !(Array.isArray(r.ancestorTitles) && r.ancestorTitles.every((x) => typeof x === 'string'))) shape('A test’s "ancestorTitles" is not a list of texts.')
      if (typeof r.title !== 'string' && typeof r.fullName !== 'string') shape('A test in the results file has no title.')
      if (typeof r.status !== 'string') shape('A test in the results file has no status.')
      const titles = [...arr(r.ancestorTitles).filter((x): x is string => typeof x === 'string'), str(r.title) ?? str(r.fullName) ?? '']
      const name = titles.filter(Boolean).join(' > ') || str(r.fullName) || '(unnamed test)'
      const outcome = outcomeOf(r.status)
      const message = outcome === 'failed' ? cut(arr(r.failureMessages).filter((x): x is string => typeof x === 'string').join('\n')) : ''
      tests.push({
        id: `${file ?? ''}::${name}`,
        ...(file ? { file } : {}),
        name,
        outcome,
        ...(outcome === 'failed' ? { failure: failureKind(message), ...(message ? { message } : {}) } : {}),
        ...scenarioOf({ file, titles }),
        ...(num(r.duration) !== undefined ? { ms: Math.round(num(r.duration) as number) } : {})
      })
    }
    // A file that failed to run has no tests inside it: the run's message is all there is (an import or syntax error)
    if (results.length === 0 && outcomeOf(f.status) === 'failed') {
      const message = cut(str(f.message) ?? 'The test file failed to run.')
      tests.push({ id: `${file ?? ''}::`, ...(file ? { file } : {}), name: file ?? '(test file)', outcome: 'failed', failure: failureKind(message), message, suiteError: true, ...scenarioOf({ file, titles: [] }) })
    }
  }
  // The totals must agree with the details, or the file was cut off or edited
  const total = num(root.numTotalTests)
  const real = tests.filter((t) => !t.suiteError).length
  if (total !== undefined && total !== real) problems.push(`The results file says ${total} tests but lists ${real}.`)
  const failedClaimed = num(root.numFailedTests)
  if (failedClaimed !== undefined && failedClaimed !== tests.filter((t) => t.outcome === 'failed' && !t.suiteError).length) problems.push('The results file\'s failed count does not match its list.')
  if (root.success === true && tests.some((t) => t.outcome === 'failed')) problems.push('The results file says success but lists a failed test.')
  return finish('vitest-json', tests, problems)
}

function fromPlaywright(root: Record<string, unknown>): ParsedResults {
  const problems: string[] = []
  const tests: ParsedTest[] = []
  const shape = (what: string): void => void (problems.includes(what) || problems.push(what))
  if (!Array.isArray(root.suites)) problems.push('The results file has no "suites" list: it is not Playwright JSON.')
  const walk = (suite: Record<string, unknown>, titles: string[], file: string | undefined): void => {
    // A file's own suite is titled with its path; that is not part of the test's name
    const here = str(suite.title) && !(str(suite.file) && /\.[cm]?[jt]sx?$/.test(suite.title as string)) ? [...titles, suite.title as string] : titles
    const f = str(suite.file) ?? file
    if (suite.specs !== undefined && !Array.isArray(suite.specs)) shape('A suite’s "specs" is not a list.')
    if (suite.suites !== undefined && !Array.isArray(suite.suites)) shape('A suite’s "suites" is not a list.')
    for (const spec of arr(suite.specs).filter(isObj)) {
      const specTitles = [...here, str(spec.title) ?? '']
      const sf = str(spec.file) ?? f
      if (!Array.isArray(spec.tests)) shape('A spec’s "tests" is not a list.')
      for (const t of arr(spec.tests).filter(isObj)) {
        if (t.results !== undefined && !Array.isArray(t.results)) shape('A test’s "results" is not a list.')
        if (t.status !== undefined && typeof t.status !== 'string') shape('A test’s status is not a text.')
        const results = arr(t.results).filter(isObj)
        const project = str(t.projectName)
        const status = str(t.status) ?? ''
        const last = results[results.length - 1]
        let outcome = outcomeOf(status || str(last?.status))
        const flaky = status === 'flaky'
        if (flaky) outcome = 'failed'
        // `expected` means the test did what it was declared to do. Declared to fail (`test.fail()`) or be skipped, that is no
        // pass of the behaviour it names.
        const declared = str(t.expectedStatus)
        if (outcome === 'passed' && declared !== undefined && declared !== 'passed') outcome = 'neutral'
        const err = results.map((r) => str(isObj(r.error) ? r.error.message : undefined) ?? arr(r.errors).filter(isObj).map((e) => str(e.message) ?? '').join('\n')).find(Boolean)
        const message = outcome === 'failed' ? cut(err ?? (flaky ? 'The test failed and then passed on a retry.' : '')) : ''
        const name = specTitles.filter(Boolean).join(' > ') || '(unnamed test)'
        const ms = results.reduce((n, r) => n + (num(r.duration) ?? 0), 0)
        tests.push({
          id: `${sf ?? ''}::${name}${project ? `::${project}` : ''}`,
          ...(sf ? { file: sf } : {}),
          name,
          outcome,
          ...(outcome === 'failed' ? { failure: failureKind(message), ...(message ? { message } : {}) } : {}),
          ...(flaky ? { flaky: true } : {}),
          ...scenarioOf({ file: sf, titles: specTitles }),
          ...(ms ? { ms: Math.round(ms) } : {})
        })
      }
    }
    for (const s of arr(suite.suites).filter(isObj)) walk(s, here, f)
  }
  for (const s of arr(root.suites).filter(isObj)) walk(s, [], undefined)
  // A run that couldn't start (a config or import error) is reported under `errors`, with no tests
  const errors = arr(root.errors).filter(isObj)
  for (const e of errors) {
    const message = cut(str(e.message) ?? 'The run reported an error.')
    problems.push(`The run reported an error: ${message.slice(0, 200)}`)
    tests.push({ id: `::${message.slice(0, 40)}`, name: '(run error)', outcome: 'failed', failure: 'error', message, suiteError: true })
  }
  const stats = isObj(root.stats) ? root.stats : undefined
  if (stats) {
    const real = tests.filter((t) => !t.suiteError)
    const expected = num(stats.expected)
    const unexpected = num(stats.unexpected)
    if (expected !== undefined && unexpected !== undefined && expected + unexpected + (num(stats.flaky) ?? 0) + (num(stats.skipped) ?? 0) !== real.length) {
      problems.push('The results file\'s totals do not match its list of tests.')
    }
  }
  return finish('playwright-json', tests, problems)
}

/** Reads one results file. `format` is the profile's `acceptance.results`; `auto` tells the two apart by shape. Never throws. */
export function parseResults(text: string, format: ResultsFormat | 'auto' = 'auto'): ParsedResults {
  const guess: ResultsFormat = format === 'auto' ? 'vitest-json' : format
  const read = readJson(text)
  if (read.problem) return { format: guess, ok: false, problems: [read.problem], tests: [], counts: emptyCounts() }
  if (!isObj(read.value)) return { format: guess, ok: false, problems: ['The results file is not a JSON object.'], tests: [], counts: emptyCounts() }
  const root = read.value
  const f: ResultsFormat = format === 'auto' ? (Array.isArray(root.testResults) ? 'vitest-json' : Array.isArray(root.suites) ? 'playwright-json' : 'vitest-json') : format
  try {
    return f === 'vitest-json' ? fromVitest(root) : fromPlaywright(root)
  } catch (e) {
    return { format: f, ok: false, problems: [`The results file could not be read: ${e instanceof Error ? e.message : String(e)}`], tests: [], counts: emptyCounts() }
  }
}

/** A failure named by one of a profile's assertion errors (Testing Library's, say) counts as an assertion. */
export function withAssertionErrors(results: ParsedResults, names: readonly string[]): ParsedResults {
  if (!names.length) return results
  return {
    ...results,
    tests: results.tests.map((t) => (t.failure === 'error' && !t.suiteError && names.some((n) => t.message?.includes(n)) ? { ...t, failure: 'assertion' as const } : t))
  }
}

// ---- per scenario ----

export interface ScenarioResult {
  id: string
  // The scenario's visible tests (not variations)
  visible: ParsedTest[]
  variations: ParsedTest[]
  // `passed`: it has visible tests and all passed; `failed`: one did not; `missing`: no visible test (a scenario without a test is never a pass)
  outcome: 'passed' | 'failed' | 'missing'
  // Why the red ones are red; `mixed` when some failed as assertions and some as errors
  failedAs?: FailureKind | 'mixed'
  variationsTotal: number
  variationsPassed: number
  // `[size …]` tags found on its visible tests
  sizes: string[]
}

const failedAs = (tests: ParsedTest[]): FailureKind | 'mixed' | undefined => {
  const kinds = new Set(tests.filter((t) => t.outcome === 'failed').map((t) => t.failure ?? 'error'))
  return kinds.size === 0 ? undefined : kinds.size > 1 ? 'mixed' : [...kinds][0]
}

/** Groups tests by scenario. `expected` lists the ids the order has, so a scenario with no test shows up as `missing`. */
export function scenarioResults(results: Pick<ParsedResults, 'tests'>, expected: readonly string[] = []): ScenarioResult[] {
  const by = new Map<string, ParsedTest[]>()
  for (const id of expected) by.set(id, [])
  for (const t of results.tests) {
    if (!t.scenario) continue
    if (!by.has(t.scenario)) by.set(t.scenario, [])
    by.get(t.scenario)!.push(t)
  }
  const order = (id: string): number => Number(id.slice(1))
  return [...by.entries()]
    .sort(([a], [b]) => order(a) - order(b))
    .map(([id, tests]) => {
      const visible = tests.filter((t) => t.variation === undefined)
      const variations = tests.filter((t) => t.variation !== undefined)
      const outcome: ScenarioResult['outcome'] = visible.length === 0 ? 'missing' : visible.every((t) => countsAsPassed(t.outcome)) ? 'passed' : 'failed'
      const fa = failedAs([...visible, ...variations])
      return {
        id,
        visible,
        variations,
        outcome,
        ...(fa ? { failedAs: fa } : {}),
        variationsTotal: variations.length,
        variationsPassed: variations.filter((t) => countsAsPassed(t.outcome)).length,
        sizes: [...new Set(visible.map((t) => t.size).filter((s): s is string => !!s))]
      }
    })
}

/** The first number in a size ("10000 rows", "10k", "1,000", "1.5M"), or undefined. */
export function sizeNumber(size: string | undefined): number | undefined {
  const m = /(\d[\d,_]*(?:\.\d+)?)\s*([kKmMbB])?\b/.exec(size ?? '')
  if (!m) return undefined
  const n = Number(m[1].replace(/[,_]/g, ''))
  if (!Number.isFinite(n)) return undefined
  const unit = m[2]?.toLowerCase()
  return n * (unit === 'k' ? 1e3 : unit === 'm' ? 1e6 : unit === 'b' ? 1e9 : 1)
}

/**
 * Whether the tests ran at the size a scenario asks for (D32). `enough`: the largest tested size is at least the asked one.
 * `partly`: tests exist but only at a smaller size, or at none. `unknown`: a size that has no number to compare.
 */
export function sizeVerdict(asked: string | undefined, tested: readonly string[]): 'enough' | 'partly' | 'unknown' {
  const want = sizeNumber(asked)
  if (want === undefined) return asked && asked.trim() ? 'unknown' : 'enough'
  const have = tested.map((s) => sizeNumber(s)).filter((n): n is number => n !== undefined)
  if (have.length === 0) return tested.length > 0 ? 'unknown' : 'partly'
  return Math.max(...have) >= want ? 'enough' : 'partly'
}

/**
 * The red-baseline rule (§4.4): every scenario has a visible test; a `new` scenario's tests and variations fail as assertions;
 * a `keep` scenario's tests pass. Returns problems in plain words; empty when the baseline is right.
 */
export function redBaselineProblems(results: ParsedResults, scenarios: readonly { id: string; kind: 'new' | 'keep' }[]): string[] {
  if (!results.ok) return results.problems.map((p) => `Test results: ${p}`)
  const problems: string[] = []
  const rolled = new Map(scenarioResults(results, scenarios.map((s) => s.id)).map((r) => [r.id, r]))
  for (const s of scenarios) {
    const r = rolled.get(s.id)
    if (!r || r.outcome === 'missing') {
      problems.push(`Scenario ${s.id} has no test.`)
      continue
    }
    if (s.kind === 'keep') {
      if (r.outcome !== 'passed') problems.push(`Scenario ${s.id} is "keep" but its test does not pass on the baseline.`)
      continue
    }
    const all = [...r.visible, ...r.variations]
    const green = all.filter((t) => t.outcome !== 'failed')
    if (green.length > 0) problems.push(`Scenario ${s.id} is "new" but ${green.length === all.length ? 'its tests pass' : `${green.length} of its ${all.length} tests do not fail`} on the baseline: a test that can't fail proves nothing.`)
    else if (r.failedAs !== 'assertion') problems.push(`Scenario ${s.id} fails for a reason that is not an assertion (an error, an import or a timeout); the test must fail by asserting.`)
  }
  return problems
}
