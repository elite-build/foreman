import { describe, expect, it } from 'vitest'
import { failureKind, parseResults, redBaselineProblems, scenarioOf, scenarioResults, sizeNumber, sizeVerdict } from '../src/shared/factoryResults'

type Status = 'passed' | 'failed' | 'skipped' | 'pending' | 'todo'
const ASSERT = 'AssertionError: expected 3 to be 4 // Object.is equality\n    at /work/acceptance/orders/1/S1.test.ts:5:20'
const IMPORT = "Error: Failed to resolve import \"../../src/report\" from \"acceptance/orders/1/S2.test.ts\". Does the file exist?"

function vitest(files: { name: string; tests?: { title: string; status: Status; message?: string; ancestors?: string[] }[]; status?: string; message?: string }[], extra: Record<string, unknown> = {}): string {
  const all = files.flatMap((f) => f.tests ?? [])
  return JSON.stringify({
    numTotalTestSuites: files.length,
    numTotalTests: all.length,
    numPassedTests: all.filter((t) => t.status === 'passed').length,
    numFailedTests: all.filter((t) => t.status === 'failed').length,
    numPendingTests: all.filter((t) => t.status === 'skipped' || t.status === 'pending').length,
    success: !all.some((t) => t.status === 'failed') && !files.some((f) => f.status === 'failed'),
    testResults: files.map((f) => ({
      name: f.name,
      status: f.status ?? ((f.tests ?? []).some((t) => t.status === 'failed') ? 'failed' : 'passed'),
      message: f.message ?? '',
      assertionResults: (f.tests ?? []).map((t) => ({
        ancestorTitles: t.ancestors ?? [],
        fullName: [...(t.ancestors ?? []), t.title].join(' '),
        title: t.title,
        status: t.status,
        duration: 3,
        failureMessages: t.message ? [t.message] : t.status === 'failed' ? [ASSERT] : []
      }))
    })),
    ...extra
  })
}

const W = '/work/acceptance/orders/1/'

describe('parseResults: Vitest JSON', () => {
  it('reads outcomes, scenarios, variations, sizes and failure kinds', () => {
    const r = parseResults(
      vitest([
        { name: `${W}S1.test.ts`, tests: [{ title: 'S1: report loads [size 10000]', status: 'passed' }] },
        { name: `${W}.withheld/S1.v1.test.ts`, tests: [{ title: 'S1: report loads', status: 'failed' }] },
        { name: `${W}S2.test.ts`, tests: [{ title: 'S2: keeps working', status: 'skipped' }, { title: 'S2: other', status: 'failed', message: 'TypeError: x is not a function' }] }
      ]),
      'vitest-json'
    )
    expect(r.problems).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.counts).toEqual({ passed: 1, failed: 2, skipped: 1, neutral: 0 })
    expect(r.tests.map((t) => [t.scenario, t.variation, t.outcome, t.failure, t.size])).toEqual([
      ['S1', undefined, 'passed', undefined, '10000'],
      ['S1', 1, 'failed', 'assertion', undefined],
      ['S2', undefined, 'skipped', undefined, undefined],
      ['S2', undefined, 'failed', 'error', undefined]
    ])
  })

  it('reads the scenario from a describe block, and S01 as S1', () => {
    const r = parseResults(vitest([{ name: `${W}S03.test.ts`, tests: [{ title: 'does it', status: 'passed', ancestors: ['S03: the report'] }] }]))
    expect(r.tests[0]).toMatchObject({ scenario: 'S3', name: 'S03: the report > does it' })
    expect(parseResults(vitest([{ name: 'a.test.ts', tests: [{ title: 'does it', status: 'passed', ancestors: ['s2 - the thing'] }] }])).tests[0].scenario).toBe('S2')
  })

  it('does not take a word that starts with S for a scenario', () => {
    const r = parseResults(vitest([{ name: 'a.test.ts', tests: [{ title: 'Sorting works', status: 'passed' }, { title: 'S works', status: 'passed' }] }]))
    expect(r.tests.map((t) => t.scenario)).toEqual([undefined, undefined])
  })

  it('counts a file that failed to run as a failed error, with its message', () => {
    const r = parseResults(vitest([{ name: `${W}S2.test.ts`, status: 'failed', message: IMPORT }]))
    expect(r.tests).toHaveLength(1)
    expect(r.tests[0]).toMatchObject({ outcome: 'failed', failure: 'error', suiteError: true, scenario: 'S2' })
    expect(r.tests[0].message).toContain('Failed to resolve import')
  })

  it.each([
    ['', 'empty or missing'],
    ['   \n', 'empty or missing'],
    ['not json at all', 'not valid JSON'],
    ['{"testResults": [', 'not valid JSON'],
    ['[1,2]', 'not a JSON object'],
    ['null', 'not a JSON object'],
    ['{}', 'not Vitest JSON'],
    ['{"testResults": "x"}', 'not Vitest JSON']
  ])('says %j is not a usable results file', (text, why) => {
    const r = parseResults(text, 'vitest-json')
    expect(r.ok).toBe(false)
    expect(r.tests).toEqual([])
    expect(r.problems.join(' ')).toContain(why)
  })

  it('does not take a missing file (undefined) for a pass', () => {
    expect(parseResults(undefined as unknown as string).ok).toBe(false)
  })

  it('is not ok when it passed with no tests at all', () => {
    const r = parseResults(vitest([{ name: 'a.test.ts', tests: [] }]))
    expect(r.ok).toBe(false)
    expect(r.problems[0]).toMatch(/lists no tests/)
  })

  it('is not ok when every test was skipped or todo', () => {
    const r = parseResults(vitest([{ name: 'a.test.ts', tests: [{ title: 'S1: a', status: 'skipped' }, { title: 'S2: b', status: 'todo' }] }]))
    expect(r.ok).toBe(false)
    expect(r.counts.skipped).toBe(2)
    expect(r.problems[0]).toMatch(/skipped or neutral/)
  })

  it('maps unknown statuses to neutral, which is never a pass', () => {
    const raw = JSON.parse(vitest([{ name: 'a.test.ts', tests: [{ title: 'S1: a', status: 'passed' }, { title: 'S2: b', status: 'passed' }] }]))
    raw.testResults[0].assertionResults[1].status = 'weird'
    const r = parseResults(JSON.stringify(raw))
    expect(r.counts).toEqual({ passed: 1, failed: 0, skipped: 0, neutral: 1 })
    expect(scenarioResults(r).find((s) => s.id === 'S2')?.outcome).toBe('failed')
  })

  it('rejects totals that disagree with the list, and success with a failure in it', () => {
    const raw = JSON.parse(vitest([{ name: 'a.test.ts', tests: [{ title: 'S1: a', status: 'passed' }] }]))
    raw.numTotalTests = 5
    expect(parseResults(JSON.stringify(raw)).problems[0]).toBe('The results file says 5 tests but lists 1.')
    const lying = JSON.parse(vitest([{ name: 'a.test.ts', tests: [{ title: 'S1: a', status: 'failed' }] }]))
    lying.success = true
    expect(parseResults(JSON.stringify(lying)).ok).toBe(false)
  })

  it('finds the JSON among other output', () => {
    const r = parseResults(`some logs\n${vitest([{ name: 'a.test.ts', tests: [{ title: 'S1: a', status: 'passed' }] }])}\nmore logs`)
    expect(r.ok).toBe(true)
  })

  it('cuts long messages', () => {
    const r = parseResults(vitest([{ name: 'a.test.ts', tests: [{ title: 'S1: a', status: 'failed', message: `AssertionError: ${'x'.repeat(5000)}` }] }]))
    expect(r.tests[0].message!.length).toBeLessThan(700)
  })
})

describe('parseResults: a malformed file', () => {
  it('is ok:false whatever field has the wrong type, and never throws', () => {
    const inputs = [
      '{"testResults":[{"assertionResults":[{"status":"passed","ancestorTitles":5,"title":7}]}]}',
      '{"testResults":[{"assertionResults":[{"status":"passed","ancestorTitles":[],"title":"S1: a"}, 5]}]}',
      '{"testResults":[{"assertionResults":[{"status":7,"ancestorTitles":[],"title":"S1: a"}]}]}',
      '{"testResults":[null,1,{"assertionResults":null,"status":"failed"}]}',
      '{"testResults":[{"name":"a.test.ts","assertionResults":{"0":{"status":"passed","title":"S1: a"}}}]}',
      '{"testResults":5}',
      '{"suites":[{"specs":[{"title":"S1: a","tests":[{"results":5,"status":"expected"}]}],"suites":5}]}',
      '{"suites":[{"specs":[{"title":"S1: a","tests":[{"results":[{"status":"passed"}],"status":7}]}]}]}',
      '{"suites":[{"specs":[{"title":"S1: a","tests":{"status":"expected"}}]}]}',
      '{"suites":[],"errors":[5,{"message":7}],"stats":{"expected":"x"}}',
      '[]',
      'null',
      '"x"',
      ''
    ]
    for (const text of inputs) expect(parseResults(text).ok, text).toBe(false)
  })
})

describe('parseResults: Playwright JSON', () => {
  const spec = (title: string, status: string, results: { status: string; error?: { message: string } }[], file = 'S1.spec.ts') => ({ title, ok: status === 'expected', file, tests: [{ projectName: 'electron', status, results }] })
  const report = (specs: unknown[], stats = { expected: 1, unexpected: 0, flaky: 0, skipped: 0 }) => JSON.stringify({ suites: [{ title: 'S1.spec.ts', file: 'S1.spec.ts', specs, suites: [] }], stats })

  it('reads passed, failed, skipped and nested suites', () => {
    const text = JSON.stringify({
      suites: [
        {
          title: 'orders/1/S1.spec.ts',
          file: 'orders/1/S1.spec.ts',
          specs: [spec('S1: opens the window [size 500]', 'expected', [{ status: 'passed' }])],
          suites: [{ title: 'inner', specs: [spec('S2: shows totals', 'unexpected', [{ status: 'failed', error: { message: 'Error: expect(locator).toHaveText(expected) failed\nTimeout: 5000ms' } }], 'orders/1/S2.spec.ts'), spec('S3: skip me', 'skipped', [{ status: 'skipped' }], 'S3.spec.ts')] }]
        }
      ],
      stats: { expected: 1, unexpected: 1, flaky: 0, skipped: 1 }
    })
    const r = parseResults(text, 'playwright-json')
    expect(r.problems).toEqual([])
    expect(r.tests.map((t) => [t.scenario, t.outcome, t.failure, t.size])).toEqual([
      ['S1', 'passed', undefined, '500'],
      ['S2', 'failed', 'assertion', undefined],
      ['S3', 'skipped', undefined, undefined]
    ])
    expect(r.tests[1].name).toBe('inner > S2: shows totals')
  })

  it('counts a flaky test as failed and says so', () => {
    const r = parseResults(report([spec('S1: a', 'flaky', [{ status: 'failed', error: { message: 'Error: expect(x).toBe(y)' } }, { status: 'passed' }])], { expected: 0, unexpected: 0, flaky: 1, skipped: 0 }), 'playwright-json')
    expect(r.tests[0]).toMatchObject({ outcome: 'failed', flaky: true })
  })

  it('never counts a test declared to fail (test.fail()) as passed, though Playwright calls it expected', () => {
    const declared = { title: 'S1: a', ok: true, file: 'S1.spec.ts', tests: [{ projectName: 'web', status: 'expected', expectedStatus: 'failed', results: [{ status: 'failed', error: { message: 'Error: expect(x).toBe(y)' } }] }] }
    const kept = { title: 'S2: b', ok: true, file: 'S2.spec.ts', tests: [{ projectName: 'web', status: 'expected', expectedStatus: 'passed', results: [{ status: 'passed' }] }] }
    const r = parseResults(report([declared, kept], { expected: 2, unexpected: 0, flaky: 0, skipped: 0 }), 'playwright-json')
    expect(r.tests.map((t) => [t.scenario, t.outcome])).toEqual([['S1', 'neutral'], ['S2', 'passed']])
    expect(scenarioResults(r, ['S1']).find((s) => s.id === 'S1')?.outcome).toBe('failed')
  })

  it('treats a timeout of the whole test as an error, not an assertion', () => {
    const r = parseResults(report([spec('S1: a', 'unexpected', [{ status: 'timedOut', error: { message: 'Test timeout of 30000ms exceeded.' } }])], { expected: 0, unexpected: 1, flaky: 0, skipped: 0 }), 'playwright-json')
    expect(r.tests[0]).toMatchObject({ outcome: 'failed', failure: 'error' })
  })

  it('reports a run that could not start', () => {
    const r = parseResults(JSON.stringify({ suites: [], errors: [{ message: 'Error: Cannot find module "./playwright.config"' }] }), 'playwright-json')
    expect(r.ok).toBe(false)
    expect(r.tests[0]).toMatchObject({ suiteError: true, failure: 'error' })
  })

  it('rejects totals that do not match', () => {
    const r = parseResults(report([spec('S1: a', 'expected', [{ status: 'passed' }])], { expected: 4, unexpected: 0, flaky: 0, skipped: 0 }), 'playwright-json')
    expect(r.ok).toBe(false)
  })

  it('tells the two formats apart by shape, and never takes one for the other', () => {
    expect(parseResults(report([spec('S1: a', 'expected', [{ status: 'passed' }])])).format).toBe('playwright-json')
    expect(parseResults(vitest([{ name: 'a.test.ts', tests: [{ title: 'S1: a', status: 'passed' }] }])).format).toBe('vitest-json')
    const wrong = parseResults(vitest([{ name: 'a.test.ts', tests: [{ title: 'S1: a', status: 'passed' }] }]), 'playwright-json')
    expect(wrong.ok).toBe(false)
    expect(wrong.problems[0]).toMatch(/not Playwright JSON/)
  })
})

describe('failureKind', () => {
  it.each([
    ['AssertionError: expected 3 to be 4', 'assertion'],
    ['Error: expect(received).toEqual(expected)\n\nExpected: 4\nReceived: 3', 'assertion'],
    ['TypeError: Cannot read properties of undefined (reading "total")', 'error'],
    ['ReferenceError: exportCsv is not defined', 'error'],
    ['Error: Failed to resolve import "./x"', 'error'],
    ['Error: Test timed out in 5000ms.', 'error'],
    ['', 'error'],
    [undefined, 'error']
  ])('%j is %s', (m, kind) => {
    expect(failureKind(m)).toBe(kind)
  })
})

describe('scenarioOf', () => {
  it('prefers the file name, and reads the variation from it', () => {
    expect(scenarioOf({ file: 'C:\\w\\acceptance\\S12.v3.test.ts', titles: ['S1: x'] })).toEqual({ scenario: 'S12', variation: 3 })
    expect(scenarioOf({ titles: ['S4: x [size: 1k rows]'] })).toEqual({ scenario: 'S4', size: '1k rows' })
    expect(scenarioOf({ titles: ['plain'] })).toEqual({})
  })
})

describe('scenarioResults', () => {
  const tests = parseResults(
    vitest([
      { name: `${W}S1.test.ts`, tests: [{ title: 'S1: a [size 100]', status: 'passed' }] },
      { name: `${W}.withheld/S1.v1.test.ts`, tests: [{ title: 'S1: a', status: 'passed' }] },
      { name: `${W}.withheld/S1.v2.test.ts`, tests: [{ title: 'S1: a', status: 'failed' }] },
      { name: `${W}S2.test.ts`, tests: [{ title: 'S2: b', status: 'failed' }] }
    ])
  )

  it('rolls tests up by scenario, in order, with variations kept apart', () => {
    const r = scenarioResults(tests, ['S3'])
    expect(r.map((s) => [s.id, s.outcome, s.variationsPassed, s.variationsTotal, s.failedAs])).toEqual([
      ['S1', 'passed', 1, 2, 'assertion'],
      ['S2', 'failed', 0, 0, 'assertion'],
      ['S3', 'missing', 0, 0, undefined]
    ])
    expect(r[0].sizes).toEqual(['100'])
  })

  it('does not call a scenario that only has variations passed', () => {
    const r = parseResults(vitest([{ name: `${W}.withheld/S1.v1.test.ts`, tests: [{ title: 'S1: a', status: 'passed' }] }]))
    expect(scenarioResults(r)[0].outcome).toBe('missing')
  })
})

describe('sizes', () => {
  it('reads numbers with units', () => {
    expect(sizeNumber('10000 rows')).toBe(10000)
    expect(sizeNumber('10k')).toBe(10000)
    expect(sizeNumber('1,000')).toBe(1000)
    expect(sizeNumber('1.5M rows')).toBe(1500000)
    expect(sizeNumber('big')).toBeUndefined()
  })
  it('says whether the tests ran at the asked size', () => {
    expect(sizeVerdict('10000 rows', ['10000'])).toBe('enough')
    expect(sizeVerdict('10000 rows', ['100', '20000'])).toBe('enough')
    expect(sizeVerdict('10000 rows', ['100'])).toBe('partly')
    expect(sizeVerdict('10000 rows', [])).toBe('partly')
    expect(sizeVerdict(undefined, [])).toBe('enough')
    expect(sizeVerdict('huge', ['100'])).toBe('unknown')
  })
})

describe('redBaselineProblems', () => {
  const scenarios = [
    { id: 'S1', kind: 'new' as const },
    { id: 'S2', kind: 'keep' as const }
  ]
  const file = (n: string, tests: { title: string; status: Status; message?: string }[]) => ({ name: `${W}${n}`, tests })

  it('accepts new scenarios that fail as assertions and keep scenarios that pass', () => {
    const r = parseResults(vitest([file('S1.test.ts', [{ title: 'S1: a', status: 'failed' }]), file('.withheld/S1.v1.test.ts', [{ title: 'S1: a', status: 'failed' }]), file('S2.test.ts', [{ title: 'S2: b', status: 'passed' }])]))
    expect(redBaselineProblems(r, scenarios)).toEqual([])
  })

  it('refuses a new test that passes, one that errors, a keep that fails, and a scenario with no test', () => {
    const r = parseResults(
      vitest([file('S1.test.ts', [{ title: 'S1: a', status: 'passed' }]), file('.withheld/S1.v1.test.ts', [{ title: 'S1: a', status: 'failed' }]), file('S2.test.ts', [{ title: 'S2: b', status: 'failed' }])])
    )
    expect(redBaselineProblems(r, scenarios)).toEqual([
      'Scenario S1 is "new" but 1 of its 2 tests do not fail on the baseline: a test that can\'t fail proves nothing.',
      'Scenario S2 is "keep" but its test does not pass on the baseline.'
    ])
    const errored = parseResults(vitest([file('S1.test.ts', [{ title: 'S1: a', status: 'failed', message: IMPORT }]), file('S2.test.ts', [{ title: 'S2: b', status: 'passed' }])]))
    expect(redBaselineProblems(errored, scenarios)).toEqual(['Scenario S1 fails for a reason that is not an assertion (an error, an import or a timeout); the test must fail by asserting.'])
    const missing = parseResults(vitest([file('S2.test.ts', [{ title: 'S2: b', status: 'passed' }])]))
    expect(redBaselineProblems(missing, scenarios)).toEqual(['Scenario S1 has no test.'])
  })

  it('carries a bad results file through as a problem', () => {
    expect(redBaselineProblems(parseResults('nope'), scenarios)).toEqual(['Test results: The results file is not valid JSON.'])
  })
})
