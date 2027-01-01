'use strict'
// Runs the acceptance test files of a scratch copy with plain Node and writes what Vitest's `--reporter=json` writes, so the
// factory's fake box (tests/factoryVerifier.test.ts) runs the real candidate code, not a script. A test file calls `test(title, fn)`,
// `test.skip`, `test.todo` or `test.fails`, and `expect(x).toBe(y)` / `.toEqual(y)`. It is an honest runner: a test that is skipped
// is reported skipped, and `test.fails` reports passed when the test throws, exactly as Vitest does.
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert')
const { createRequire } = require('node:module')

class ExpectError extends Error {
  constructor(message) {
    super(message)
    this.name = 'AssertionError'
  }
}
const show = (v) => JSON.stringify(v)
const expect = (actual) => ({
  toBe(expected) {
    if (!Object.is(actual, expected)) throw new ExpectError(`AssertionError: expected ${show(actual)} to be ${show(expected)}`)
  },
  toEqual(expected) {
    try {
      assert.deepStrictEqual(actual, expected)
    } catch {
      throw new ExpectError(`AssertionError: expected ${show(actual)} to equal ${show(expected)}`)
    }
  }
})

function collect(file) {
  const tests = []
  const test = (title, fn) => tests.push({ title, fn, mode: 'run' })
  test.skip = (title) => tests.push({ title, mode: 'skipped' })
  test.todo = (title) => tests.push({ title, mode: 'todo' })
  test.fails = (title, fn) => tests.push({ title, fn, mode: 'fails' })
  const source = fs.readFileSync(file, 'utf8')
  vm.compileFunction(source, ['require', 'test', 'expect'], { filename: file })(createRequire(file), test, expect)
  return tests
}

function runTest(t) {
  if (t.mode === 'skipped' || t.mode === 'todo') return { status: t.mode, failureMessages: [] }
  let threw
  try {
    t.fn()
  } catch (e) {
    threw = e
  }
  if (t.mode === 'fails') return threw ? { status: 'passed', failureMessages: [] } : { status: 'failed', failureMessages: ['AssertionError: expected the test to fail'] }
  return threw ? { status: 'failed', failureMessages: [String(threw && threw.message ? threw.message : threw)] } : { status: 'passed', failureMessages: [] }
}

/** The Vitest JSON for `files` (paths relative to `root`), run as the candidate wrote them. */
function runAcceptance(root, files) {
  // The scratch copy is run more than once: nothing from an earlier run may be remembered.
  for (const k of Object.keys(require.cache)) if (k.startsWith(root)) delete require.cache[k]
  const results = []
  for (const rel of files) {
    const file = path.join(root, rel)
    const name = `/work/${rel.replace(/\\/g, '/')}`
    let assertionResults = []
    try {
      assertionResults = collect(file).map((t) => ({ ancestorTitles: [], fullName: t.title, title: t.title, duration: 1, ...runTest(t) }))
    } catch (e) {
      results.push({ name, status: 'failed', message: String(e && e.message ? e.message : e), assertionResults: [] })
      continue
    }
    results.push({ name, status: assertionResults.some((a) => a.status === 'failed') ? 'failed' : 'passed', message: '', assertionResults })
  }
  const all = results.flatMap((r) => r.assertionResults)
  return {
    numTotalTestSuites: results.length,
    numTotalTests: all.length,
    numPassedTests: all.filter((a) => a.status === 'passed').length,
    numFailedTests: all.filter((a) => a.status === 'failed').length,
    numPendingTests: all.filter((a) => a.status !== 'passed' && a.status !== 'failed').length,
    success: !all.some((a) => a.status === 'failed') && !results.some((r) => r.status === 'failed'),
    testResults: results
  }
}

module.exports = { runAcceptance }
