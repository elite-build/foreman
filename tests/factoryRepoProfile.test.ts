// `.foreman/factory.toml` (docs/research/software-factory-adopt.md §3): the schema, the fingerprint and the detector, on a
// copy of Foreman's own files (tests/fixtures/factory-adopt/).
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  detectRepoProfile,
  detectorReads,
  parseRepoProfile,
  protectionOf,
  repoProfileFingerprintText,
  repoProfileToml,
  unprotectedGuards,
  type RepoProfile
} from '../src/shared/factoryRepoProfile'
import { matchGlob } from '../src/shared/factoryPaths'
import { isSecretFileName, secretRule, tokenRule } from '../src/shared/factorySecrets'

const fixtures = path.join(__dirname, 'fixtures', 'factory-adopt')
const read = (file: string): string => readFileSync(path.join(fixtures, file), 'utf8')
const own = read('foreman.factory.toml')
const parsed = (): RepoProfile => {
  const r = parseRepoProfile(own)
  if (!r.profile) throw new Error(r.problems.join('\n'))
  return r.profile
}

const PATHS = [
  'package.json', 'package-lock.json', 'AGENTS.md', 'CLAUDE.md', 'docs/map.md', 'docs/cli.md', 'vitest.config.ts', 'tsconfig.json', '.gitleaks.toml',
  '.github/workflows/ci.yml', '.github/pull_request_template.md', '.claude/skills/create-pr/SKILL.md', 'tests/setup.ts', 'tests/globalSetup.ts',
  'scripts/check-new-components.mjs', 'CHANGELOG.md', 'LICENSE', 'build/icon.png', 'src/renderer/src/App.tsx',
  ...['de', 'en', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN', 'index', 'types', 'all', 'time'].map((l) => `src/shared/i18n/${l}.ts`)
]
const FILES = Object.fromEntries(
  ['package.json', 'AGENTS.md', 'CLAUDE.md', 'vitest.config.ts', '.github/workflows/ci.yml', '.github/pull_request_template.md'].map((f) => [f, read(`foreman/${f}`)])
)
const locales = ['de', 'en', 'es', 'fr', 'ja', 'ko', 'pt-BR', 'zh-CN'].map((l) => `src/shared/i18n/${l}.ts`)

describe('parseRepoProfile', () => {
  it('accepts Foreman’s own file', () => {
    expect(parsed().tests.affected_ignore).toEqual(locales)
    expect(parsed().protected.never).toContain('.gitleaks.toml')
    expect(parsed().protected.with_approval).toContain('tests/**')
  })

  it('has no key that nothing reads: affected_limit is refused, and a secret exemption is a fingerprint, never a path', () => {
    const toml = readFileSync(path.join(__dirname, 'fixtures', 'factory-adopt', 'foreman.factory.toml'), 'utf8')
    expect(parseRepoProfile(toml.replace(/\[tests\]\r?\n/, '[tests]\naffected_limit = 200\n')).problems.join('; ')).toContain('affected_limit')
    expect(parseRepoProfile(toml.replace('allow = []', 'allow = ["tests/fixture.ts"]')).problems.join('; ')).toContain('fingerprint')
    expect(parseRepoProfile(toml.replace('allow = []', 'allow = ["0123456789abcdef"]')).problems).toEqual([])
  })

  it('goes round: TOML to profile to TOML', () => {
    const profile = parsed()
    const again = parseRepoProfile(repoProfileToml(profile))
    expect(again.profile).toEqual(profile)
  })

  it('has one fingerprint whatever the comments, key order and line endings', () => {
    const profile = parsed()
    const reordered = parseRepoProfile(`# a comment\r\n${own.replace(/\r?\n/g, '\r\n').replace('timeout_minutes = 15\r\n\r\n[[checks]]', 'timeout_minutes = 15 # more\r\n\r\n[[checks]]')}`)
    expect(repoProfileFingerprintText(reordered.profile as RepoProfile)).toBe(repoProfileFingerprintText(profile))
  })

  it.each([
    ['version = 1', 'version = 2', /^version: /],
    ['base = "main"', 'base = "-x"', /^repo\.base: /],
    ['timeout_minutes = 15\n\n[[checks]]', 'timeout_minutes = 0\n\n[[checks]]', /^install\.timeout_minutes: /],
    ['npm ci --ignore-scripts --no-audit --no-fund', 'npm install', /^install\.commands: /],
    ['name = "check:ui"', 'name = "typecheck"', /^checks: two checks share a name/],
    ['{files}"\n# test-changed', '"\n# test-changed', /^tests\.affected: must hold/],
    ['dir = "tests/factory"', 'dir = "../up"', /^acceptance\.dir: /],
    ['CI = "1"', `CI = "ghp_${'a'.repeat(36)}"`, /^env\.CI: looks like a token/],
    ['[ci]', '[ci]\nsurprise = true', /^ci: /]
  ])('says the key of a bad value (%s)', (from, to, message) => {
    const text = own.replace(/\r\n/g, '\n')
    expect(text).toContain(from)
    const r = parseRepoProfile(text.replace(from, to))
    expect(r.problems.join('\n')).toMatch(message)
  })

  it('reports a TOML syntax error as a problem', () => {
    expect(parseRepoProfile('version = ').problems[0]).toMatch(/^toml: /)
  })
})

describe('detectRepoProfile on Foreman’s files', () => {
  const { profile, found } = detectRepoProfile(PATHS, FILES)
  const want = parsed()

  it('proposes a valid profile', () => {
    expect(parseRepoProfile(repoProfileToml(profile)).problems).toEqual([])
  })

  it('proposes §3.2’s install, checks and test commands', () => {
    expect(profile.install).toEqual(want.install)
    expect(profile.checks.map((c) => c.command)).toEqual(want.checks.map((c) => c.command))
    expect(profile.checks.at(-1)).toMatchObject({ needs_git: true })
    const { also_when, ...tests } = profile.tests
    expect(tests).toEqual({ ...want.tests, also_when: undefined, affected_ignore: locales })
    expect(also_when).toEqual(want.tests.also_when?.map((a) => ({ ...a, changed: ['src/renderer/**', 'src/shared/i18n/**'] })))
  })

  it('proposes the CI names, the template, the guides and the locales', () => {
    expect(profile.ci).toEqual(want.ci)
    expect(profile.pr?.template).toBe(want.pr?.template)
    expect(profile.pr?.sections).toEqual(want.pr?.sections)
    expect(profile.guides?.files).toEqual(['AGENTS.md', 'docs/map.md'])
    expect(profile.together?.[0].paths).toEqual(locales)
    expect(profile.env).toMatchObject({ CI: '1', FOREMAN_DATA_DIR: '{scratch}/foreman-data' })
    expect(profile.runner).toEqual({ default: 'host' })
    expect(profile.secrets?.gitleaks).toBe('.gitleaks.toml')
    expect(found.map((f) => f.key)).toEqual(expect.arrayContaining(['install', 'checks', 'guides', 'pr', 'ci']))
  })

  it('protects the rules, the lockfile, the harness and the profile', () => {
    expect(profile.protected.never).toEqual(expect.arrayContaining(['.foreman/factory.toml', 'AGENTS.md', 'package-lock.json', 'tests/setup.ts', 'vitest.config.ts', '**/.npmrc', '**/.gitattributes']))
    expect(profile.protected.with_approval).toEqual(['tests/**'])
  })

  // On this repository's own tracked files, not the short list above: every guard the reviewed profile has, at its tier.
  it('protects each of Foreman’s files as much as the reviewed profile does', () => {
    const root = path.join(__dirname, '..')
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
    const files = Object.fromEntries(tracked.filter(detectorReads).map((f) => [f, readFileSync(path.join(root, f), 'utf8')]))
    const detected = detectRepoProfile(tracked, files).profile
    const weaker = tracked.filter((f) => protectionOf(detected, f) < protectionOf(want, f))
    expect(weaker).toEqual([])
    const stronger = tracked.filter((f) => protectionOf(detected, f) > protectionOf(want, f))
    expect(stronger).toEqual([])
    expect(detected.review?.sensitive).toEqual(expect.arrayContaining((want.review?.sensitive ?? []).filter((g) => tracked.some((f) => matchGlob(g, f)))))
    expect(unprotectedGuards(want, detected, tracked)).toEqual([])
    expect(parseRepoProfile(repoProfileToml(detected)).problems).toEqual([])
  })

  it('names each guard a profile leaves open, and one that is only protected with approval', () => {
    const tree = [...PATHS, 'src/renderer/src/ui/Button.tsx', 'src/shared/phoneContract.ts', 'src/main/cli/factory.ts', 'tests/designSystem.test.ts', 'tests/other.test.ts']
    const detected = detectRepoProfile(tree, FILES).profile
    expect(unprotectedGuards(detected, detected, tree)).toEqual([])
    const open = {
      protected: {
        ...detected.protected,
        never: detected.protected.never.filter((g) => !['src/renderer/src/ui/**', 'src/shared/phoneContract.ts', 'src/main/cli/factory*.ts', 'tests/designSystem*', 'tests/designSystem.test.ts'].includes(g))
      }
    }
    // `tests/**` with approval still covers the guard test, which is weaker than never.
    expect(protectionOf(open, 'tests/designSystem.test.ts')).toBe(1)
    expect(unprotectedGuards(open, detected, tree)).toEqual(['tests/designSystem*', 'src/renderer/src/ui/**', 'src/shared/phoneContract.ts', 'src/main/cli/factory*.ts'])
  })

  it('reads only the files it needs', () => {
    expect(PATHS.filter(detectorReads)).toEqual(expect.arrayContaining(Object.keys(FILES)))
    expect(detectorReads('src/shared/types.ts')).toBe(false)
  })
})

describe('factorySecrets', () => {
  it('flags credential files by name, but not example env files or public keys', () => {
    for (const f of ['.env', 'a/.env.local', 'key.pem', 'id_rsa', 'deploy/credentials.json', 'service-account-prod.json', '.netrc']) expect(isSecretFileName(f), f).toBe(true)
    for (const f of ['.env.example', '.env.sample', 'id_rsa.pub', 'src/secrets.ts', 'CredentialsRequest.ts']) expect(isSecretFileName(f), f).toBe(false)
  })

  it('matches tokens by their real shape, never a bare prefix', () => {
    // Built at run time, so no scanner takes this file for a leak.
    const gh = `ghp_${'A1'.repeat(18)}`
    expect(tokenRule(`token: "${gh}"`)).toBe('github-token')
    expect(tokenRule('ghp_your_token_here sk- and sk-ant- in a placeholder')).toBeUndefined()
    expect(secretRule('.npmrc', '//registry.npmjs.org/:_authToken=x')).toBe('registry-token')
    expect(secretRule('a.ts', `const k = 'sk-ant-${'x'.repeat(24)}'`)).toBe('anthropic-key')
  })
})
