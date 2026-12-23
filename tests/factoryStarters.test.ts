import { describe, expect, it } from 'vitest'
import { starterFiles, starterIds } from '../src/main/factoryStarters'
import { BUILT_IN_PROFILES, WEB_PROFILE } from '../src/shared/factoryProfiles'

const byPath = (id: string) => new Map(starterFiles(id).map((f) => [f.path, f.text]))
const json = (id: string, path: string) => JSON.parse(byPath(id).get(path) ?? 'null') as Record<string, any>

describe('starters', () => {
  it('has a starter for every built-in profile that names one', () => {
    const named = BUILT_IN_PROFILES.map((p) => p.starter.id).filter((id): id is string => !!id)
    expect(named).toEqual(['web'])
    for (const id of named) expect(starterIds()).toContain(id)
  })

  it('throws for a starter that does not exist', () => {
    expect(() => starterFiles('nope')).toThrow(/no starter called nope/)
    expect(() => starterFiles('')).toThrow()
    expect(() => starterFiles('we')).toThrow()
  })

  it('lists plain relative paths, sorted, with the dotfile renamed', () => {
    const files = starterFiles('web')
    const paths = files.map((f) => f.path)
    expect(paths).toEqual([...paths].sort())
    expect(new Set(paths).size).toBe(paths.length)
    for (const f of files) {
      expect(f.path, f.path).not.toMatch(/^\/|\\|(^|\/)\.\.(\/|$)|node_modules|(^|\/)\.next(\/|$)/)
      expect(f.text.length, f.path).toBeGreaterThan(0)
    }
    expect(paths).toContain('.gitignore')
    expect(paths).not.toContain('_gitignore')
    expect(paths).toContain('src/app/globals.css')
    expect(paths.filter((p) => p.endsWith('.txt'))).toEqual([])
    expect(byPath('web').get('src/app/globals.css')).toContain('tailwindcss')
    expect(byPath('web').get('.gitignore')).toContain('node_modules/')
  })

  it("has every script its profile's checks run", () => {
    const scripts = json('web', 'package.json').scripts as Record<string, string>
    for (const c of WEB_PROFILE.checks) {
      const m = /^npm (?:run )?(\w+)$/.exec(c.command)
      expect(m, c.command).not.toBeNull()
      expect(scripts[m![1]!], c.command).toBeTruthy()
    }
  })

  it('pins every dependency to an exact version and ships a lockfile that agrees', () => {
    const pkg = json('web', 'package.json')
    const lock = json('web', 'package-lock.json')
    const all: Record<string, string> = { ...pkg.dependencies, ...pkg.devDependencies }
    expect(Object.keys(all).length).toBeGreaterThan(0)
    for (const [name, version] of Object.entries(all)) {
      expect(version, name).toMatch(/^\d+\.\d+\.\d+$/)
      expect(lock.packages[`node_modules/${name}`]?.version, name).toBe(version)
    }
    expect(lock.lockfileVersion).toBeGreaterThanOrEqual(3)
    expect(lock.packages[''].devDependencies).toEqual(pkg.devDependencies)
    expect(lock.packages[''].dependencies).toEqual(pkg.dependencies)
    for (const entry of Object.values(lock.packages) as { resolved?: string }[]) {
      if (entry.resolved) expect(entry.resolved).toMatch(/^https:\/\/registry\.npmjs\.org\//)
    }
  })

  it('installs without scripts and has no install-time hooks of its own', () => {
    expect(WEB_PROFILE.install).toBe('npm ci --ignore-scripts --no-audit --no-fund')
    const scripts = json('web', 'package.json').scripts as Record<string, string>
    for (const name of ['preinstall', 'install', 'postinstall', 'prepare']) expect(scripts[name]).toBeUndefined()
  })

  it('has the acceptance harness, a sample, a unit test and a smoke test the profile points at', () => {
    const paths = new Set(starterFiles('web').map((f) => f.path))
    for (const p of ['acceptance/harness/playwright.config.ts', 'acceptance/harness/server.ts', 'acceptance/sample.test.ts', 'e2e/smoke.spec.ts', 'tests/unit/notes.test.ts']) {
      expect(paths.has(p), p).toBe(true)
    }
    expect(WEB_PROFILE.acceptance?.command).toContain('acceptance/harness/playwright.config.ts')
    expect(WEB_PROFILE.acceptance?.results).toBe('playwright-json')
  })

  it('has every path the profile freezes', () => {
    const paths = new Set(starterFiles('web').map((f) => f.path))
    for (const p of WEB_PROFILE.frozen) expect(paths.has(p), p).toBe(true)
  })

  it('is strict TypeScript and carries no secret', () => {
    expect(json('web', 'tsconfig.json').compilerOptions.strict).toBe(true)
    for (const f of starterFiles('web')) expect(f.text, f.path).not.toMatch(/sk-ant-|BEGIN [A-Z ]*PRIVATE KEY|ghp_/)
  })
})
