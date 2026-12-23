import { describe, expect, it } from 'vitest'
import { frozenSet, isFrozen } from '../src/shared/factoryPaths'
import { API_PROFILE, BUILT_IN_PROFILES, ELECTRON_PROFILE, TARGET_CHOICES, WEB_PROFILE, profileFingerprintText, validateTargetProfile } from '../src/shared/factoryProfiles'

const clone = (): Record<string, any> => JSON.parse(JSON.stringify(WEB_PROFILE))

function problemsOf(raw: unknown): string[] {
  const r = validateTargetProfile(raw)
  return 'profile' in r ? [] : r.problems
}

describe('target profiles', () => {
  it('validates the web profile and lists it with the others', () => {
    const r = validateTargetProfile(clone())
    expect(r).toEqual({ profile: WEB_PROFILE, problems: [] })
    expect(BUILT_IN_PROFILES).toEqual([WEB_PROFILE, ELECTRON_PROFILE, API_PROFILE])
    expect(TARGET_CHOICES).toEqual(['web', 'electron', 'api', 'auto'])
    expect(JSON.stringify(BUILT_IN_PROFILES) + TARGET_CHOICES.join()).not.toMatch(/ios|xcuitest|mac-runner/i)
  })

  it('validates every built-in profile, and each one is named by a target choice', () => {
    for (const p of BUILT_IN_PROFILES) {
      expect(validateTargetProfile(JSON.parse(JSON.stringify(p))), p.name).toEqual({ profile: p, problems: [] })
      expect(TARGET_CHOICES as readonly string[]).toContain(p.name)
      expect(p.starter.id).toBe(p.name)
      expect(p.runsOn).toBe('linux-container')
      expect(p.container.image).toBe('node')
      expect(p.install).toBe('npm ci --ignore-scripts --no-audit --no-fund')
      expect(p.checks.map((c) => c.name)).toEqual(['types', 'lint', 'unit', 'build'])
      expect(p.network.allow).toEqual(['api.anthropic.com', 'registry.npmjs.org'])
    }
    expect(new Set(BUILT_IN_PROFILES.map((p) => p.name)).size).toBe(BUILT_IN_PROFILES.length)
  })

  it('has the electron profile run under xvfb with _electron, and list what the container cannot check (D24)', () => {
    expect(ELECTRON_PROFILE).toMatchObject({ name: 'electron', version: 1, display: true, tryIt: 'recording', realInterface: { kind: 'electron' } })
    expect(ELECTRON_PROFILE.acceptance?.results).toBe('playwright-json')
    const listed = ELECTRON_PROFILE.notVerified.join('\n')
    for (const word of ['installer', 'signing', 'update', 'native modules', 'paths', 'GPU', 'tray']) expect(listed, word).toMatch(new RegExp(word, 'i'))
    // The factory never packages: no check or command builds an installer.
    expect(JSON.stringify(ELECTRON_PROFILE.checks) + ELECTRON_PROFILE.realInterface?.command + ELECTRON_PROFILE.acceptance?.command).not.toMatch(/electron-builder|electron-packager|dist/i)
  })

  it('has the api profile check the service over http, with no display', () => {
    expect(API_PROFILE).toMatchObject({ name: 'api', version: 1, display: false, tryIt: 'url', realInterface: { kind: 'http' } })
    expect(API_PROFILE.acceptance?.results).toBe('vitest-json')
    expect(API_PROFILE.notVerified).toEqual(['Production deploy'])
  })

  it('reports each kind of problem as <path>: <message>', () => {
    const cases: [string, (p: Record<string, any>) => void, RegExp][] = [
      ['unknown key', (p) => (p.extra = 1), /^profile: .*extra/],
      ['missing field', (p) => delete p.summary, /^summary: /],
      ['bad name', (p) => (p.name = 'Web App'), /^name: /],
      ['fractional version', (p) => (p.version = 1.5), /^version: /],
      ['empty checks', (p) => (p.checks = []), /^checks: /],
      ['host with a scheme', (p) => (p.network.allow = ['https://api.anthropic.com']), /^network\.allow\.0: /],
      ['host with a port', (p) => (p.network.allow = ['example.com:443']), /^network\.allow\.0: /],
      ['limit too low', (p) => (p.container.memoryMb = 10), /^container\.memoryMb: /],
      ['limit too high', (p) => (p.container.tmpMb = 20000), /^container\.tmpMb: /],
      ['mac runner', (p) => (p.runsOn = 'mac-runner'), /^runsOn: /],
      ['xcuitest', (p) => (p.realInterface.kind = 'xcuitest'), /^realInterface\.kind: /],
      ['unknown image', (p) => (p.container.image = 'ubuntu'), /^container\.image: /],
      ['missing starter id', (p) => delete p.starter.id, /^starter\.id: /],
      ['bad starter id', (p) => (p.starter.id = '../web'), /^starter\.id: /],
      ['missing install', (p) => delete p.install, /^install: /],
      ['non-boolean display', (p) => (p.display = 'yes'), /^display: /],
      ['bad env name', (p) => (p.env = { 'NOT OK': '1' }), /^env/],
      ['non-string env value', (p) => (p.env = { CI: 1 }), /^env\.CI: /],
      ['acceptance in another folder', (p) => (p.acceptance.dir = 'tests'), /^acceptance\.dir: /],
      ['unknown results format', (p) => (p.acceptance.results = 'junit'), /^acceptance\.results: /],
      ['frozen path outside the app', (p) => (p.frozen = ['../x']), /^frozen\.0: /],
      ['absolute frozen path', (p) => (p.frozen = ['/etc/passwd']), /^frozen\.0: /],
      ['empty notVerified entry', (p) => (p.notVerified = ['']), /^notVerified\.0: /]
    ]
    for (const [label, mutate, pattern] of cases) {
      const p = clone()
      mutate(p)
      const problems = problemsOf(p)
      expect(problems.length, label).toBeGreaterThan(0)
      expect(problems.some((line) => pattern.test(line)), `${label}: ${problems.join(' | ')}`).toBe(true)
    }
  })

  it('is version 2, so month 1 packets pinned to version 1 stay as they were', () => {
    expect(WEB_PROFILE.version).toBe(2)
    expect(WEB_PROFILE.starter.id).toBe('web')
    expect(WEB_PROFILE.container.image).toBe('node')
    // A month 1 profile (none of the new fields) is no longer valid; nothing reads one from disk.
    const p = clone()
    for (const key of ['install', 'display', 'env', 'acceptance', 'frozen', 'notVerified']) delete p[key]
    delete p.starter.id
    p.version = 1
    expect(problemsOf(p).length).toBeGreaterThan(0)
  })

  it('takes a profile without a starter, an install, an acceptance run or an env', () => {
    const p = clone()
    p.starter.id = null
    p.install = null
    p.acceptance = null
    p.env = {}
    p.frozen = []
    p.notVerified = []
    p.realInterface = { kind: 'electron', command: 'xvfb-run npx playwright test' }
    expect(problemsOf(p)).toEqual([])
  })

  it('freezes every config file the builder could use to change how checks or acceptance run, in each profile', () => {
    const files = [
      ...['next.config', 'electron.vite.config', 'vite.config', 'vitest.config', 'playwright.config', 'eslint.config'].flatMap((n) => ['js', 'mjs', 'cjs', 'ts'].map((x) => `${n}.${x}`)),
      'tsconfig.json',
      'tsconfig.build.json',
      'e2e/home.spec.ts',
      'e2e/deep/a/b.ts',
      'acceptance/harness/playwright.config.ts',
      'acceptance/harness/vitest.config.ts',
      'acceptance/scenarios/S1.spec.ts'
    ]
    for (const profile of BUILT_IN_PROFILES) {
      const frozen = frozenSet(profile)
      for (const f of files) expect(isFrozen(f, frozen), `${profile.name}: ${f}`).toBe(true)
      expect(isFrozen('src/app.ts', frozen)).toBe(false)
    }
  })

  it('takes wildcard hosts', () => {
    const p = clone()
    p.network.allow = ['*.npmjs.org']
    expect(problemsOf(p)).toEqual([])
  })

  it('changes the fingerprint text when the version changes', () => {
    expect(profileFingerprintText({ ...WEB_PROFILE, version: WEB_PROFILE.version + 1 })).not.toBe(profileFingerprintText(WEB_PROFILE))
    expect(profileFingerprintText(WEB_PROFILE)).toBe(profileFingerprintText(clone() as typeof WEB_PROFILE))
  })
})
