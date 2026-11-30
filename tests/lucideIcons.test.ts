// @vitest-environment jsdom
// Lucide icons by name (renderer/src/lucideIcons.ts): the ones Foreman suggests and offers are there at once, and the
// whole set (about 1.4 MB) only loads, in a chunk of its own, for any other name or the icon picker's search.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { icons } from 'lucide-react'
import { describe, expect, it, vi } from 'vitest'
import { POPULAR_REPO_ICONS, SUGGESTED_REPO_ICONS } from '../src/shared/repoIcons'
import { RUN_SCRIPT_ICONS } from '../src/renderer/src/components/settings/RepoScriptsTab'

// A fresh copy of the module, without the whole set, as the window starts.
async function fresh() {
  vi.resetModules()
  return import('../src/renderer/src/lucideIcons')
}
const all = icons as unknown as Record<string, unknown>

describe('lucideIcons', () => {
  it('has every suggested, popular and run-script icon at once, without loading the whole set', async () => {
    const m = await fresh()
    for (const name of [...SUGGESTED_REPO_ICONS, ...POPULAR_REPO_ICONS, ...RUN_SCRIPT_ICONS]) expect(m.lucideIcon(name), name).toBe(all[name])
    expect(m.lucideIconsLoaded()).toBe(false)
  })

  it('takes kebab-case as well as PascalCase', async () => {
    const m = await fresh()
    expect(m.lucideIcon('square-terminal')).toBe(all.SquareTerminal)
    expect(m.lucideIcon('git-branch')).toBe(all.GitBranch)
  })

  it('gives any other icon once the whole set has loaded, and nothing for a name Lucide lacks', async () => {
    const m = await fresh()
    expect(m.lucideIcon('cat')).toBeUndefined()
    await m.loadLucideIcons()
    expect(m.lucideIconsLoaded()).toBe(true)
    expect(m.lucideIcon('cat')).toBe(all.Cat)
    expect(m.lucideIcon('Cat')).toBe(all.Cat)
    expect(m.lucideIcon('no-such-icon')).toBeUndefined()
  })

  it("doesn't take an object's own properties for icons", async () => {
    const m = await fresh()
    expect(m.lucideIcon('constructor')).toBeUndefined()
    await m.loadLucideIcons()
    expect(m.lucideIcon('constructor')).toBeUndefined()
    expect(m.lucideIcon('toString')).toBeUndefined()
  })

  it("keeps the whole set out of the startup bundle: only lucideIconSet.ts imports lucide-react's icons", () => {
    const found: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.tsx?$/.test(entry.name) && entry.name !== 'lucideIconSet.ts' && /import\s*\{[^}]*\bicons\b[^}]*\}\s*from\s*'lucide-react'/.test(readFileSync(full, 'utf8'))) found.push(full)
      }
    }
    walk(path.join(__dirname, '../src/renderer'))
    expect(found).toEqual([])
  })
})
