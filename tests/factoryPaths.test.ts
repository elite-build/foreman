import { describe, expect, it } from 'vitest'
import { FACTORY_FROZEN, frozenSet, frozenViolations, isFrozen, matchGlob, normalizePath, outOfScope } from '../src/shared/factoryPaths'

describe('factory paths', () => {
  it('matches globs: * stays in a folder, ** crosses them, dir/** is everything below', () => {
    expect(matchGlob('acceptance/**', 'acceptance/a.spec.ts')).toBe(true)
    expect(matchGlob('acceptance/**', 'acceptance/deep/er/a.spec.ts')).toBe(true)
    expect(matchGlob('acceptance/**', 'acceptance')).toBe(false)
    expect(matchGlob('acceptance/**', 'src/acceptance/a.ts')).toBe(false)
    expect(matchGlob('src/*.ts', 'src/a.ts')).toBe(true)
    expect(matchGlob('src/*.ts', 'src/x/a.ts')).toBe(false)
    expect(matchGlob('**/*.test.ts', 'a.test.ts')).toBe(true)
    expect(matchGlob('**/*.test.ts', 'a/b/c.test.ts')).toBe(true)
    expect(matchGlob('a?.ts', 'ab.ts')).toBe(true)
    expect(matchGlob('a?.ts', 'a/.ts')).toBe(false)
    expect(matchGlob('package.json', 'package.json')).toBe(true)
    // Regex characters in a glob are literal.
    expect(matchGlob('a.b+c', 'aXb+c')).toBe(false)
    expect(matchGlob('a.b+c', 'a.b+c')).toBe(true)
  })

  it('normalises paths and refuses ones that leave the folder', () => {
    expect(normalizePath('.\\src\\a.ts')).toBe('src/a.ts')
    expect(normalizePath('./a/./b')).toBe('a/b')
    for (const bad of ['', '../x', 'a/../../x', '/etc/passwd', 'C:/x', 'a//b', 'a\0b']) expect(normalizePath(bad), bad).toBeUndefined()
    expect(matchGlob('**', '../x')).toBe(false)
  })

  it('builds the frozen set from the factory list and the profile, once each', () => {
    expect(frozenSet()).toEqual([...FACTORY_FROZEN])
    expect(frozenSet({ frozen: ['package-lock.json', '.github/**'] })).toEqual([...FACTORY_FROZEN, 'package-lock.json'])
    expect(FACTORY_FROZEN).toEqual(['acceptance/**', 'factory/**', '.github/**', '.factory/**'])
  })

  it('treats frozen paths case-insensitively and escaping paths as frozen', () => {
    const frozen = frozenSet()
    expect(isFrozen('acceptance/x.ts', frozen)).toBe(true)
    expect(isFrozen('Acceptance/x.ts', frozen)).toBe(true)
    expect(isFrozen('.GitHub/workflows/ci.yml', frozen)).toBe(true)
    expect(isFrozen('src/acceptance.ts', frozen)).toBe(false)
    expect(isFrozen('../acceptance/x.ts', frozen)).toBe(true)
    expect(frozenViolations(['src/a.ts', 'factory/spec.md', '.factory/x'], frozen)).toEqual(['factory/spec.md', '.factory/x'])
  })

  it('lists the changed paths outside the allowed globs', () => {
    expect(outOfScope(['src/a.ts', 'docs/x.md', '../y'], ['src/**'])).toEqual(['docs/x.md', '../y'])
    expect(outOfScope(['src/a.ts'], [])).toEqual(['src/a.ts'])
    expect(outOfScope([], ['src/**'])).toEqual([])
  })
})
