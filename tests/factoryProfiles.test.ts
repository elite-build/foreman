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
      ['limit too high', (p) => (p.container.tmpMb = 20000), /^container\.tmpMb: /]
    ]
    for (const [label, mutate, pattern] of cases) {
      const p = clone()
      mutate(p)
      const problems = problemsOf(p)
      expect(problems.length, label).toBeGreaterThan(0)
      expect(problems.some((line) => pattern.test(line)), `${label}: ${problems.join(' | ')}`).toBe(true)
    }
  })

  it('takes wildcard hosts', () => {
    const p = clone()
    p.network.allow = ['*.npmjs.org']
    expect(problemsOf(p)).toEqual([])
  })

  it('changes the fingerprint text when the version changes', () => {
    expect(profileFingerprintText({ ...WEB_PROFILE, version: 2 })).not.toBe(profileFingerprintText(WEB_PROFILE))
    expect(profileFingerprintText(WEB_PROFILE)).toBe(profileFingerprintText(clone() as typeof WEB_PROFILE))
  })
})
