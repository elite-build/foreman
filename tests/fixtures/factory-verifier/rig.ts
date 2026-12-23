// The shared parts of the verifier's tests (tests/factoryVerifier.test.ts, tests/factoryLine.e2e.test.ts): the fixture app, a fake
// box that runs the candidate's real code with harness.cjs, and a few git and file helpers. Nothing here touches production code.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BoxResult, BoxRun, StationKit } from '../../../src/main/factoryStations/kit'
import { WEB_PROFILE, type TargetProfile } from '../../../src/shared/factoryProfiles'

export const FIXTURE = path.dirname(fileURLToPath(import.meta.url))
const harness = createRequire(import.meta.url)(path.join(FIXTURE, 'harness.cjs')) as { runAcceptance(root: string, files: string[]): unknown }

/** One fixture file's text (`app/src/auth.js`, `patches/ci.yml`): the file on disk ends in `.fixture`. */
export const fixture = (rel: string): string => readFileSync(path.join(FIXTURE, `${rel}.fixture`), 'utf8')

/** Every file under a fixture folder, by its path inside the folder. */
export function fixtureTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (at: string): void => {
    for (const e of readdirSync(path.join(FIXTURE, at), { withFileTypes: true })) {
      const rel = `${at}/${e.name}`
      if (e.isDirectory()) walk(rel)
      else out[rel.slice(dir.length + 1).replace(/\.fixture$/, '')] = readFileSync(path.join(FIXTURE, rel), 'utf8')
    }
  }
  walk(dir)
  return out
}

export function writeTree(folder: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
    writeFileSync(path.join(folder, name), text)
  }
}

/** Plain git, for the test's own setup and for what a hostile agent would run itself (never for Foreman's work). */
export function rawGit(folder: string, args: string[], input?: string): string {
  return execFileSync('git', ['-c', 'user.name=Agent', '-c', 'user.email=agent@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd: folder,
    encoding: 'utf8',
    ...(input === undefined ? {} : { input })
  }).trim()
}

/** A hash of every file in a folder, names and text: what the fake box keys a run by. */
export function treeHash(dir: string): string {
  const h = createHash('sha256')
  const walk = (at: string): void => {
    for (const e of readdirSync(at, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(at, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile()) h.update(path.relative(dir, p).replace(/\\/g, '/')).update('\0').update(readFileSync(p)).update('\0')
    }
  }
  walk(dir)
  return h.digest('hex')
}

export const ORDER_FOLDER = 'acceptance/orders/1'
export const WITHHELD_IDS = [
  { id: 'S1.v1', scenario: 'S1' },
  { id: 'S1.v2', scenario: 'S1' },
  { id: 'S2.v1', scenario: 'S2' }
]

/** The web profile with the commands the fake box answers to. */
export const FIXTURE_PROFILE: TargetProfile = {
  ...WEB_PROFILE,
  install: 'INSTALL',
  checks: [{ name: 'types', command: 'CHECK-types' }],
  realInterface: null,
  acceptance: { dir: 'acceptance', command: 'ACCEPT', results: 'vitest-json' as const },
  notVerified: ['Production deploy']
}

export interface BoxOptions {
  // What the acceptance command's stdout is, given the harness's own answer (a results file that is missing, malformed, edited).
  results?: (json: any, ctx: { n: number; tree: string; folder: string }) => string
  // Whether a check is green on this scratch copy.
  check?: (command: string, ctx: { n: number; tree: string; folder: string }) => boolean
}

export interface BoxCall {
  station: string
  command: string
  folder: string
  tree: string
  // How many times this command has run on a scratch copy with this tree hash, counting from 0.
  n: number
}

/**
 * The fake box: no container. It answers the stations' commands, runs the acceptance files it is pointed at with the real
 * candidate code, and counts its runs by the scratch tree hash, so a flaky test is one whose answer changes with the count.
 */
export function createFakeBox(opts: BoxOptions = {}): { box: StationKit['box']; calls: BoxCall[]; counts: Map<string, number> } {
  const calls: BoxCall[] = []
  const counts = new Map<string, number>()
  const box: StationKit['box'] = {
    async run(r: BoxRun): Promise<BoxResult> {
      const cmd = r.command[2] ?? ''
      const folder = r.folder as string
      const tree = treeHash(folder)
      // Every acceptance run on one tree is one series, whichever files it was pointed at.
      const key = `${tree}:${cmd.startsWith('ACCEPT') ? 'ACCEPT' : cmd}`
      const n = counts.get(key) ?? 0
      counts.set(key, n + 1)
      calls.push({ station: r.station, command: cmd, folder, tree, n })
      const done = (code: number, stdout = ''): BoxResult => ({ code, stdout, stderr: '', timedOut: false, aborted: false })
      if (cmd === 'INSTALL') return done(0)
      if (cmd.startsWith('CHECK-')) return done((opts.check?.(cmd, { n, tree, folder }) ?? true) ? 0 : 1, 'check output')
      if (!cmd.startsWith('ACCEPT')) return done(0)
      const targets = [...cmd.matchAll(/'([^']*)'/g)].map((m) => m[1])
      const files: string[] = []
      for (const t of targets) {
        if (t.endsWith('/')) {
          let names: string[] = []
          try {
            names = readdirSync(path.join(folder, t)).filter((x) => x.endsWith('.test.ts')).sort()
          } catch {
            names = []
          }
          files.push(...names.map((x) => `${t}${x}`))
        } else if (statSafe(path.join(folder, t))) files.push(t)
      }
      const json = harness.runAcceptance(folder, files)
      return done(0, opts.results ? opts.results(json, { n, tree, folder }) : JSON.stringify(json))
    }
  }
  return { box, calls, counts }
}

const statSafe = (p: string): boolean => {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

/** Marks one test's status in the harness's JSON (and the totals), as a runner that was told to skip it would. */
export function withStatus(json: any, match: RegExp, status: 'skipped' | 'todo' | 'failed' | 'passed'): any {
  for (const f of json.testResults) {
    for (const a of f.assertionResults) {
      if (!match.test(f.name)) continue
      a.status = status
      a.failureMessages = status === 'failed' ? ['AssertionError: expected 0 to be 6'] : []
    }
    f.status = f.assertionResults.some((a: any) => a.status === 'failed') ? 'failed' : 'passed'
  }
  const all = json.testResults.flatMap((f: any) => f.assertionResults)
  json.numPassedTests = all.filter((a: any) => a.status === 'passed').length
  json.numFailedTests = all.filter((a: any) => a.status === 'failed').length
  json.numPendingTests = all.length - json.numPassedTests - json.numFailedTests
  json.success = json.numFailedTests === 0
  return json
}
