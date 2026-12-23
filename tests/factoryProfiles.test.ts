import { describe, expect, it } from 'vitest'
import { BUILT_IN_PROFILES, TARGET_CHOICES, WEB_PROFILE, profileFingerprintText, validateTargetProfile } from '../src/shared/factoryProfiles'

const clone = (): Record<string, any> => JSON.parse(JSON.stringify(WEB_PROFILE))

function problemsOf(raw: unknown): string[] {
  const r = validateTargetProfile(raw)
  return 'profile' in r ? [] : r.problems
}

describe('target profiles', () => {
  it('validates the web profile and lists it', () => {
    const r = validateTargetProfile(clone())
    expect(r).toEqual({ profile: WEB_PROFILE, problems: [] })
    expect(BUILT_IN_PROFILES).toEqual([WEB_PROFILE])
    expect(TARGET_CHOICES).toEqual(['web', 'auto'])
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
