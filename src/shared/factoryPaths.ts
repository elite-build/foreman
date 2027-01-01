// Path rules shared by the factory's stations (docs/research/software-factory-impl-2.md §4.2): glob matching, the frozen set
// and the scope check. Pure: no file system, so Verify, Build and the app git all ask the same questions the same way.

/** What no agent may change, whatever the profile says (D32, §4.5): the acceptance tests, the factory's own records, CI. */
export const FACTORY_FROZEN: readonly string[] = ['acceptance/**', 'factory/**', '.github/**', '.factory/**']

/** A path as git prints it: forward slashes, no leading `./`. Returns undefined for a path that leaves the folder or is empty. */
export function normalizePath(p: string): string | undefined {
  const s = p.replace(/\\/g, '/').replace(/^(\.\/)+/, '')
  if (!s || s.startsWith('/') || /^[a-zA-Z]:/.test(s) || s.includes('\0')) return undefined
  const parts = s.split('/')
  if (parts.some((x) => x === '..' || x === '')) return undefined
  return parts.filter((x) => x !== '.').join('/') || undefined
}

const compiled = new Map<string, RegExp>()

function toRegExp(glob: string, ignoreCase: boolean): RegExp {
  const key = `${ignoreCase ? 'i' : 's'}:${glob}`
  const hit = compiled.get(key)
  if (hit) return hit
  const g = glob.replace(/\\/g, '/').replace(/^(\.\/)+/, '')
  let out = ''
  for (let i = 0; i < g.length; i++) {
    const c = g[i]
    if (c === '*') {
      if (g[i + 1] === '*') {
        // `**/` is any number of folders (none included); a trailing `**` is anything below.
        if (g[i + 2] === '/') {
          out += '(?:.*/)?'
          i += 2
        } else {
          out += '.*'
          i += 1
        }
      } else out += '[^/]*'
    } else if (c === '?') out += '[^/]'
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  const re = new RegExp(`^${out}$`, ignoreCase ? 'i' : '')
  compiled.set(key, re)
  return re
}

/**
 * Whether a path matches a glob: `*` and `?` stay inside one folder level, `**` crosses them, `dir/**` matches everything
 * below `dir` but not `dir` itself. A path that escapes the folder (`..`, absolute) matches nothing.
 */
export function matchGlob(glob: string, path: string, options: { ignoreCase?: boolean } = {}): boolean {
  const p = normalizePath(path)
  return p !== undefined && toRegExp(glob, options.ignoreCase === true).test(p)
}

/** The frozen globs for a profile: the factory's own, then the profile's, without repeats. */
export function frozenSet(profile?: { frozen?: readonly string[] } | null): string[] {
  return [...new Set([...FACTORY_FROZEN, ...(profile?.frozen ?? [])])]
}

/**
 * Whether a path is frozen. Folders on macOS and Windows ignore case, so `Acceptance/x.ts` is the frozen file there:
 * frozen matching ignores case, and a path that escapes the folder counts as frozen too.
 */
export function isFrozen(path: string, frozen: readonly string[]): boolean {
  if (normalizePath(path) === undefined) return true
  return frozen.some((g) => matchGlob(g, path, { ignoreCase: true }))
}

/** The changed paths that are frozen. */
export function frozenViolations(changed: readonly string[], frozen: readonly string[]): string[] {
  return changed.filter((p) => isFrozen(p, frozen))
}

/** The changed paths outside every allowed glob (an escaping path is always outside). An empty `allowed` allows nothing. */
export function outOfScope(changed: readonly string[], allowed: readonly string[]): string[] {
  return changed.filter((p) => !allowed.some((g) => matchGlob(g, p)))
}
