// Baseline of an adopted repository (docs/research/software-factory-adopt.md §2.3): the verdict, the reruns that tell flaky from
// red, what setting tests aside does, and the install cache, with a box that answers from recorded vitest JSON.
import { existsSync } from 'node:fs'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { baselineStation, relativeTest } from '../src/main/factoryStations/baseline'
import { adoptedEnv, guardedLogins } from '../src/main/factoryStations/hostRunner'
import { checkoutModules } from '../src/main/factoryStations/repoOrder'
import type { BoxRun, StationKit } from '../src/main/factoryStations/kit'
import { profileFingerprint } from '../src/main/factoryStations/profile'
import { baselineSetting, evidenceProblems, quarantineSetting, type FactoryApp } from '../src/shared/factory'
import { baselineVerdict, fillFiles, shellWord } from '../src/shared/factoryBaseline'
import { parseRepoProfile, repoProfileToml } from '../src/shared/factoryRepoProfile'
import { tempDir } from './helpers'

const COMMIT = 'a'.repeat(40)
const PROFILE = parseRepoProfile(`
version = 1
[repo]
base = "main"
[env]
FOREMAN_DATA_DIR = "{scratch}/foreman-data"
[install]
commands = ["npm ci --ignore-scripts"]
cache = ["package-lock.json"]
timeout_minutes = 5
[[checks]]
name = "typecheck"
command = "npm run typecheck"
timeout_minutes = 5
[[checks]]
name = "boundary"
command = "node check.mjs {base}"
needs_git = true
timeout_minutes = 1
[tests]
runner = "vitest"
all = "npx vitest run --reporter=json"
all_timeout_minutes = 45
affected = "npx vitest related {files}"
timeout_minutes = 15
files = "npx vitest run --reporter=json {files}"
[acceptance]
mode = "in-repo"
dir = "tests/factory"
withheld_dir = "tests/factory-withheld"
command = "npx vitest run {files}"
timeout_minutes = 10
style = []
examples = []
[protected]
never = []
with_approval = []
package_json = []
`).profile!

const report = (dir: string, files: Record<string, Record<string, 'passed' | 'failed'>>): string => {
  const testResults = Object.entries(files).map(([file, tests]) => ({
    name: path.join(dir, file).replaceAll('\\', '/'),
    status: Object.values(tests).includes('failed') ? 'failed' : 'passed',
    assertionResults: Object.entries(tests).map(([title, status]) => ({ title, status, failureMessages: status === 'failed' ? ['AssertionError: expected 1 to be 2'] : [] }))
  }))
  const all = testResults.flatMap((f) => f.assertionResults)
  return JSON.stringify({ testResults, numTotalTests: all.length, numFailedTests: all.filter((a) => a.status === 'failed').length, success: all.every((a) => a.status !== 'failed') })
}

async function rig(rerun: (file: string, attempt: number) => 'passed' | 'failed', runner: 'host' | 'docker' = 'host') {
  const data = await tempDir('foreman-baseline-')
  const runs: BoxRun[] = []
  const attempts = new Map<string, number>()
  const settings = new Map<string, unknown>()
  const profile = { blob: 'p', fingerprint: profileFingerprint(PROFILE) }
  const app = { id: 'abc12345-x', name: 'shop', folder: path.join(data, 'app'), source: { kind: 'repo', url: 'u', base: 'main', baseCommit: COMMIT, profile } } as unknown as FactoryApp
  let scratches = 0
  const kit = {
    runner: () => runner,
    git: () => ({
      exportTo: async (_sha: string, dir: string) => {
        await mkdir(dir, { recursive: true })
      },
      blobAt: async () => 'b'.repeat(40)
    }),
    box: {
      run: async (r: BoxRun) => {
        runs.push(r)
        const command = r.command[2]
        const ok = (stdout = '', code = 0) => ({ code, stdout, stderr: '', timedOut: false, aborted: false })
        if (command.startsWith('npm ci')) {
          await mkdir(path.join(r.folder!, 'node_modules', 'x'), { recursive: true })
          await writeFile(path.join(r.folder!, 'node_modules', 'x', 'index.js'), '1')
        }
        if (command === 'npx vitest run --reporter=json') {
          return ok(report(r.folder!, { 'tests/a.test.ts': { one: 'passed' }, 'tests/flaky.test.ts': { sometimes: 'failed' }, 'tests/red.test.ts': { always: 'failed', fine: 'passed' } }), 1)
        }
        const file = /^npx vitest run --reporter=json '(.+)'$/.exec(command)?.[1]
        if (file) {
          const n = (attempts.get(file) ?? 0) + 1
          attempts.set(file, n)
          const test: Record<string, 'passed' | 'failed'> = file.includes('flaky') ? { sometimes: rerun(file, n) } : { always: rerun(file, n), fine: 'passed' }
          return ok(report(r.folder!, { [file]: test }))
        }
        return ok()
      }
    },
    blobs: { get: () => repoProfileToml(PROFILE), put: () => '' },
    records: { get: (k: string) => settings.get(k), put: (k: string, v: unknown) => void settings.set(k, v) },
    cacheDir: (_app: string, key: string) => path.join(data, 'cache', key),
    scratch: async () => {
      const dir = path.join(data, `scratch-${++scratches}`)
      await mkdir(dir, { recursive: true })
      return { dir, dispose: async () => undefined }
    },
    now: () => 1_000
  } as unknown as StationKit
  const run = () => baselineStation(kit)({ app, signal: new AbortController().signal, attempt: 1, recovered: false })
  return { data, runs, attempts, settings, app, run }
}

const flakyOnce = (file: string, attempt: number) => (file.includes('flaky') && attempt === 1 ? ('passed' as const) : ('failed' as const))

describe('the Baseline station', () => {
  it('reruns red files alone: green once is flaky, red three times holds and names it', async () => {
    const r = await rig(flakyOnce)
    const result = await r.run()
    expect(result).toMatchObject({ outcome: 'hold', evidence: { flaky: ['tests/flaky.test.ts > sometimes'], quarantined: [] } })
    expect((result as { reason: string }).reason).toContain('tests/red.test.ts > always')
    expect((result as { reason: string }).reason).not.toContain('flaky.test')
    expect(r.attempts.get('tests/red.test.ts')).toBe(3)
    expect(r.attempts.get('tests/flaky.test.ts')).toBe(1)
    expect(evidenceProblems('baseline', (result as { evidence: unknown }).evidence)).toEqual([])
  })

  it('runs with the profile’s environment, its scratch folder outside the copy, and skips what needs two commits', async () => {
    const r = await rig(flakyOnce)
    await r.run()
    for (const run of r.runs) {
      expect(run.env?.FOREMAN_DATA_DIR).toMatch(/run\/foreman-data$/)
      expect(run.env!.FOREMAN_DATA_DIR.startsWith(run.folder!.replaceAll('\\', '/'))).toBe(false)
    }
    expect(r.runs.map((x) => x.command[2])).not.toContain(`node check.mjs ${COMMIT}`)
    expect(r.runs[0].proxy).toBe('packages')
  })

  it('passes once the red test is set aside, shows it, and runs nothing again', async () => {
    const r = await rig(flakyOnce)
    await r.run()
    const ran = r.runs.length
    r.settings.set(quarantineSetting(r.app.id), [{ test: 'tests/red.test.ts', reopenWhen: 'fixed', at: 'now' }])
    const result = await r.run()
    expect(result).toMatchObject({ outcome: 'pass', evidence: { quarantined: ['tests/red.test.ts > always'] } })
    expect(r.runs.length).toBe(ran)
  })

  it('keeps the install per lockfile and copies it into the next run', async () => {
    const r = await rig(flakyOnce)
    await r.run()
    r.settings.delete(baselineSetting(r.app.id))
    await r.run()
    expect(r.runs.filter((x) => x.command[2].startsWith('npm ci'))).toHaveLength(1)
    const second = r.runs.at(-1)!.folder!
    expect(existsSync(path.join(second, 'node_modules', 'x', 'index.js'))).toBe(true)
  })

  it('holds rather than run an adopted repository anywhere but on this computer', async () => {
    const r = await rig(flakyOnce, 'docker')
    expect(await r.run()).toMatchObject({ outcome: 'hold' })
    expect(r.runs).toEqual([])
  })
})

describe('baseline helpers', () => {
  it('quotes file names for sh, never as options, and splits long lists', () => {
    expect(shellWord("a b's $(x) & %y")).toBe("'a b'\\''s $(x) & %y'")
    expect(shellWord('-rf')).toBe("'./-rf'")
    const files = Array.from({ length: 250 }, (_, i) => `tests/${i}.test.ts`)
    const parts = fillFiles('run {files}', files)
    expect(parts).toHaveLength(3)
    expect(fillFiles('run {files}', [])).toEqual([])
    expect(fillFiles('run {files}', ['$&'])).toEqual(["run '$&'"])
  })

  it('judges green only with every check passed and nothing red left', () => {
    const red = [{ file: 't', name: 'n' }]
    expect(baselineVerdict({ checks: [], red }, []).green).toBe(false)
    expect(baselineVerdict({ checks: [], red }, [{ test: 't > n', reopenWhen: 'x', at: '' }]).green).toBe(true)
    expect(baselineVerdict({ checks: [{ name: 'b', outcome: 'failed', ms: 1 }], red: [] }, []).green).toBe(false)
  })

  it('takes a result file’s path relative to the copy', () => {
    expect(relativeTest('C:\\tmp\\x\\tests\\a.test.ts', 'C:\\tmp\\x')).toBe('tests/a.test.ts')
  })

  it('forgets the checkout’s installed modules before an install that then fails, so no later order skips its own', async () => {
    const dir = await tempDir()
    const records = new Map<string, unknown>([['modules:a1', 'another-lockfile']])
    const kit = {
      records: { get: (k: string) => records.get(k), put: (k: string, v: unknown) => void records.set(k, v) },
      box: { run: async () => ({ code: 1, stdout: '', stderr: 'npm ERR!', timedOut: false, aborted: false }) }
    } as unknown as StationKit
    const c = { kit, app: { id: 'a1' } as FactoryApp, station: 'build', dir, env: {}, signal: new AbortController().signal }
    const result = await checkoutModules(c, PROFILE, { blobAt: async () => 'b'.repeat(40) } as never, COMMIT)
    expect(result).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('The install failed') })
    expect(records.get('modules:a1')).toBeNull()
  })

  it('gives a run an empty gh config, git identity and no credential helper', async () => {
    const dir = await tempDir()
    const env = await guardedLogins(dir)
    expect(env.GH_CONFIG_DIR.startsWith(dir)).toBe(true)
    expect(env.GIT_CONFIG_GLOBAL.startsWith(dir)).toBe(true)
    expect(env).toMatchObject({ GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '' })
    expect(env.FOREMAN_DATA_DIR.startsWith(dir)).toBe(true)
  })

  it('keeps the guards over the profile’s environment, and a data folder only where it reaches no real data', async () => {
    const dir = await tempDir()
    const guards = await guardedLogins(dir)
    const data = path.resolve('/data/foreman')
    const folder = path.resolve('/data/foreman/factory/repos/x')
    const at = { folders: [folder], dataDir: data }
    const run = (env: Record<string, string>) => adoptedEnv(env, guards, at)
    // The profile can't point gh or git at the owner's logins.
    expect(run({ GH_CONFIG_DIR: '/home/me/.config/gh', GIT_CONFIG_GLOBAL: '/home/me/.gitconfig' })).toMatchObject({ GH_CONFIG_DIR: guards.GH_CONFIG_DIR, GIT_CONFIG_GLOBAL: guards.GIT_CONFIG_GLOBAL })
    // With none set, or one that is the real data folder, above it, inside it, in the checkout or relative, the run's scratch one.
    for (const bad of [undefined, data, path.dirname(data), path.join(data, 'factory'), path.join(folder, 'data'), 'rel/data']) {
      expect(run(bad === undefined ? {} : { FOREMAN_DATA_DIR: bad }).FOREMAN_DATA_DIR, String(bad)).toBe(guards.FOREMAN_DATA_DIR)
    }
    // The station's own scratch folder stands (D57).
    const own = path.join(data, 'factory-scratch', 'verify-1', 'run', 'foreman-data')
    expect(run({ FOREMAN_DATA_DIR: own }).FOREMAN_DATA_DIR).toBe(own)
  })

  it('reads a data folder reached through another name for the checkout as inside it', async () => {
    // A Windows 8.3 alias (C:\Users\RUNNER~1) or a link names the same folder differently; the check goes by what the OS resolves.
    const dir = await tempDir()
    const guards = await guardedLogins(dir)
    const folder = path.join(await tempDir('checkout-'), 'repo')
    await mkdir(folder)
    const alias = path.join(await tempDir('alias-'), 'link')
    await symlink(folder, alias, 'junction')
    const at = { folders: [folder], dataDir: path.join(await tempDir('data-'), 'foreman') }
    expect(adoptedEnv({ FOREMAN_DATA_DIR: path.join(alias, 'data') }, guards, at).FOREMAN_DATA_DIR).toBe(guards.FOREMAN_DATA_DIR)
  })
})
