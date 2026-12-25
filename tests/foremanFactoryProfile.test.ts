// Foreman's own factory profile (.foreman/factory.toml): the reviewed file the adoption tests run on, valid, and holding the
// repository's guards out of every work order's reach (docs/research/software-factory-adopt.md §3).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseRepoProfile, protectionOf, REPO_PROFILE_PATH } from '../src/shared/factoryRepoProfile'

const root = path.join(__dirname, '..')
const own = readFileSync(path.join(root, REPO_PROFILE_PATH), 'utf8')

describe('Foreman’s factory profile', () => {
  it('is the reviewed profile the adoption tests use', () => {
    const reviewed = readFileSync(path.join(__dirname, 'fixtures', 'factory-adopt', 'foreman.factory.toml'), 'utf8')
    expect(own.replace(/\r\n/g, '\n')).toBe(reviewed.replace(/\r\n/g, '\n'))
  })

  it('parses with no problems', () => {
    expect(parseRepoProfile(own).problems).toEqual([])
  })

  it('lets no work order change the profile, the guards, ui/ or the factory’s own command line', () => {
    const profile = parseRepoProfile(own).profile
    if (!profile) throw new Error('no profile')
    for (const file of [
      REPO_PROFILE_PATH, 'AGENTS.md', '.github/workflows/ci.yml', 'tests/designSystem.test.ts', 'tests/contrast.test.ts',
      'src/renderer/src/ui/Button.tsx', 'src/shared/phoneContract.ts', 'src/shared/cliCommandsFactory.ts',
      'src/main/cli/factory.ts', '.gitleaks.toml', '.npmrc', 'scripts/check-new-components.mjs'
    ]) {
      expect(protectionOf(profile, file), file).toBe(2)
    }
    // A migration or a decision only when the approved work order names it.
    expect(protectionOf(profile, 'src/main/db.ts')).toBeGreaterThanOrEqual(1)
    expect(protectionOf(profile, 'docs/decisions.md')).toBeGreaterThanOrEqual(1)
  })
})
