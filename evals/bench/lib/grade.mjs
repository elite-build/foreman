// Grades a code change in a sealed copy the model never saw: hidden tests, the typecheck, and the design-system checks.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { checkout, git, readJson, removeCheckout, WORK } from './work.mjs'

const UI_CHECKS = ['tests/designSystem.test.ts', 'tests/i18nCatalogue.test.ts', 'tests/i18n.test.ts', 'tests/ui']

function node(cwd, args, log, env = {}) {
  return new Promise((resolve) => {
    const out = fs.createWriteStream(log)
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.pipe(out, { end: false })
    child.stderr.pipe(out, { end: false })
    child.on('close', (code) => out.end(() => resolve(code ?? 1)))
  })
}

async function vitest(repo, files, name, out, env) {
  const report = path.join(out, `${name}.json`)
  fs.rmSync(report, { force: true })
  const code = await node(repo, ['node_modules/vitest/vitest.mjs', 'run', ...files, '--reporter=json', `--outputFile=${report}`], path.join(out, `${name}.log`), env)
  const r = fs.existsSync(report) ? readJson(report) : undefined
  // The exit code decides: a test file that fails to load counts as no tests at all in the numbers.
  return { ok: code === 0, count: r ? `${r.numPassedTests}/${r.numTotalTests}` : '0/0' }
}

/** `patch` is the model's whole change as a file; an empty one grades the base itself. */
export async function gradeCode(card, base, patch, out) {
  fs.mkdirSync(out, { recursive: true })
  const repo = path.join(WORK, 'grading', `${path.basename(path.dirname(out))}-${process.pid}-${Date.now()}`)
  fs.mkdirSync(path.dirname(repo), { recursive: true })
  checkout(base, repo)
  try {
    if (fs.statSync(patch).size > 0) {
      try {
        git(repo, ['apply', '--whitespace=nowarn', patch], { stdio: 'pipe' })
      } catch (e) {
        return { passed: false, error: `The change doesn't apply: ${String(e.stderr).trim().split('\n')[0]}` }
      }
    }
    const tests = path.resolve(card.dir, card.tests)
    fs.cpSync(tests, path.join(repo, 'tests'), { recursive: true })
    const files = fs.readdirSync(tests, { recursive: true }).map((f) => `tests/${String(f).replaceAll('\\', '/')}`).filter((f) => /\.test\.tsx?$/.test(f))
    const hidden = await vitest(repo, files, 'hidden', out)
    const strict = card.strict ? await vitest(repo, files, 'strict', out, { BENCH_STRICT: '1' }) : undefined
    const [types, ui] = await Promise.all([node(repo, ['node_modules/typescript/bin/tsc', '--noEmit', '-p', 'tsconfig.json'], path.join(out, 'typecheck.log')), vitest(repo, UI_CHECKS, 'ui', out)])
    return { passed: hidden.ok && types === 0 && ui.ok, hidden_tests: hidden.count, typecheck: types === 0, ui_checks: ui.ok, ...(strict ? { strict_tests: strict.count } : {}) }
  } finally {
    removeCheckout(repo)
  }
}
