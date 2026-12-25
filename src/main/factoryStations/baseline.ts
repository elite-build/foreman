// The Baseline station of an adopted repository (docs/research/software-factory-adopt.md §2.3): no agent. The base commit is
// installed, checked and put through its full suite once, on a scratch copy. A red file is rerun alone: green once is flaky,
// red every time is red on main. It holds until main is green or the owner sets the red tests aside.
import { realpathSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { StationRunner } from '../factory'
import type { CheckRun, Evidence } from '../../shared/factory'
import { baselineVerdict, fillFiles, redId, type BaselineReport, type Quarantined, type RedTest } from '../../shared/factoryBaseline'
import { parseResults, type ParsedResults } from '../../shared/factoryResults'
import { baselineSetting, quarantineSetting } from '../../shared/factory'
import type { BoxResult, StationKit } from './kit'
import { profileFingerprint, repoProfileOf } from './profile'
import { installInto, lockKey, passed, profileEnv, runIn, type RepoCommand } from './repoRun'

export const RERUNS = 3
// More red files than this is a broken main, not a few flaky tests: they aren't rerun one by one.
const MAX_RERUN_FILES = 25
const LOG_TAIL = 8000

const tail = (r: BoxResult): string => `${r.stdout}${r.stderr}`.slice(-LOG_TAIL)

/** A results file's path as a path of the copy, with forward slashes. */
export function relativeTest(file: string | undefined, dir: string): string {
  if (!file) return '(run)'
  let root = dir
  try {
    root = realpathSync.native(dir)
  } catch {
    // Gone or unreadable: the given path is compared.
  }
  const norm = (p: string): string => p.replaceAll('\\', '/')
  for (const base of [dir, root]) {
    const prefix = `${norm(base)}/`
    if (norm(file).toLowerCase().startsWith(prefix.toLowerCase())) return norm(file).slice(prefix.length)
  }
  return norm(file)
}

export const redOf = (results: ParsedResults, dir: string): RedTest[] =>
  results.tests.filter((t) => t.outcome === 'failed').map((t) => ({ file: relativeTest(t.file, dir), name: t.suiteError ? '(the file)' : t.name }))

export const baselineStation =
  (kit: StationKit): StationRunner =>
  async ({ app, signal }) => {
    const commit = app.source?.baseCommit
    if (!commit) return { outcome: 'hold', reason: 'This app has no commit to check.', reopenWhen: 'The repository is adopted again.' }
    const runner = kit.runner?.(app.id) ?? 'docker'
    if (runner !== 'host') {
      return {
        outcome: 'hold',
        reason: 'An adopted repository runs on this computer only for now; a Docker image for it isn’t built yet.',
        reopenWhen: `You run \`foreman factory runner ${app.name} host --i-accept-no-sandbox\`, then \`foreman factory baseline ${app.name}\`.`
      }
    }
    const profile = repoProfileOf(app, kit.blobs.get)
    const git = kit.git(app)
    const lock = await lockKey(git, profile, commit)
    const fingerprint = profileFingerprint(profile)
    const quarantine = kit.records?.get<Quarantined[]>(quarantineSetting(app.id)) ?? []

    const judge = (report: BaselineReport): ReturnType<StationRunner> => {
      const verdict = baselineVerdict(report, quarantine)
      const evidence: Evidence = {
        checks: report.checks,
        flaky: report.flaky.map(redId),
        quarantined: verdict.quarantined.map(redId)
      }
      const note = `Baseline of ${commit.slice(0, 12)}: ${verdict.reason} flaky: ${report.flaky.length}; set aside: ${verdict.quarantined.length}; install ${Math.round(report.installMs / 1000)} s, suite ${Math.round(report.suiteMs / 1000)} s; ${report.environment}.`
      return Promise.resolve(
        verdict.green
          ? { outcome: 'pass' as const, note, evidence }
          : { outcome: 'hold' as const, reason: verdict.reason, reopenWhen: `Main passes, or you set the red tests aside: \`foreman factory quarantine ${app.name} <test> --reopen-when <text>\`.`, evidence }
      )
    }

    // Setting tests aside changes the judgement, not the run: when that is all it takes, the last report stands.
    const last = kit.records?.get<BaselineReport | null>(baselineSetting(app.id))
    if (last && last.commit === commit && last.lock === lock && last.profile === fingerprint && baselineVerdict(last, quarantine).green) return judge(last)

    const scratch = await kit.scratch(app.id, 'baseline')
    try {
      const dir = path.join(scratch.dir, 'tree')
      await git.exportTo(commit, dir)
      const home = path.join(scratch.dir, 'run')
      await mkdir(home, { recursive: true })
      const c: RepoCommand = { kit, app, station: 'baseline', dir, env: profileEnv(profile, home), signal }

      const started = kit.now()
      const install = await installInto(c, profile, lock)
      const installMs = kit.now() - started
      if (install.failed) {
        return { outcome: 'hold', reason: `The install fails on main (${install.failed.command}): ${tail(install.failed.result).slice(-600).trim()}`, reopenWhen: `It installs on main; then \`foreman factory baseline ${app.name}\`.` }
      }

      const checks: CheckRun[] = []
      // A check that compares two commits, or runs only for some paths, has nothing to judge on the base itself.
      for (const check of profile.checks.filter((k) => !k.needs_git && !k.when)) {
        const at = kit.now()
        const r = await runIn(c, check.command.replaceAll('{base}', commit), check.timeout_minutes)
        checks.push({ name: check.name, outcome: passed(r) ? 'passed' : 'failed', ms: Math.max(0, kit.now() - at), ...(passed(r) ? {} : { log: tail(r) }) })
        if (signal.aborted) return { outcome: 'fail', reason: 'Stopped.' }
      }

      const suiteAt = kit.now()
      const suite = await runIn(c, profile.tests.all, profile.tests.all_timeout_minutes)
      const suiteMs = Math.max(0, kit.now() - suiteAt)
      const results = parseResults(suite.stdout, 'vitest-json')
      // Without results nothing is known about the suite, which is not the same as green.
      if (suite.timedOut || !results.tests.length) {
        return { outcome: 'fail', reason: suite.timedOut ? `The full suite ran over ${profile.tests.all_timeout_minutes} minutes.` : `The full suite gave no results that can be read: ${results.problems.join(' ')} ${tail(suite).slice(-600)}`.trim(), evidence: { checks } }
      }
      const redFiles = [...new Set(redOf(results, dir).map((t) => t.file))].sort()
      const flaky: RedTest[] = []
      const red: RedTest[] = []
      for (const [i, file] of redFiles.entries()) {
        const firstly = redOf(results, dir).filter((t) => t.file === file)
        if (i >= MAX_RERUN_FILES || file === '(run)') {
          red.push(...firstly)
          continue
        }
        // Red in the suite; each rerun says which of those tests stays red.
        let stillRed = firstly
        const seen = new Map<string, RedTest>(firstly.map((t) => [redId(t), t]))
        for (let n = 0; n < RERUNS && stillRed.length; n++) {
          const r = await runIn(c, fillFiles(profile.tests.files, [file])[0], profile.tests.timeout_minutes)
          if (signal.aborted) return { outcome: 'fail', reason: 'Stopped.' }
          const again = parseResults(r.stdout, 'vitest-json')
          if (!again.tests.length) continue
          const now = new Set(redOf(again, dir).map(redId))
          stillRed = stillRed.filter((t) => now.has(redId(t)))
        }
        red.push(...stillRed)
        for (const [id, t] of seen) if (!stillRed.some((s) => redId(s) === id)) flaky.push(t)
      }
      const report: BaselineReport = {
        commit,
        lock,
        profile: fingerprint,
        at: new Date(kit.now()).toISOString(),
        checks,
        flaky,
        red,
        installMs,
        suiteMs,
        environment: `${os.type()} ${os.release()}, Node ${process.versions.node}, ${os.cpus().length} cores`
      }
      kit.records?.put(baselineSetting(app.id), report)
      return judge(report)
    } finally {
      await scratch.dispose()
    }
  }
