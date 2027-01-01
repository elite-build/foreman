/// <reference types="vite/client" />
// The starter files of a target profile (docs/research/software-factory-impl-2.md §3.5, D26). They ship as text inside the main
// bundle, through a raw glob import, so no packaging target has to carry them.

const FILES = import.meta.glob(['../../resources/factory/starters/**', '!**/node_modules/**', '!**/.next/**'], {
  query: '?raw',
  import: 'default',
  eager: true
}) as Record<string, string>

const ROOT = '../../resources/factory/starters/'

// A starter stores these under a name no tool treats specially (a `.gitignore` would be read by this repository's git).
const RENAMED: Record<string, string> = { _gitignore: '.gitignore', _npmrc: '.npmrc' }

/** The ids of the starters that are built in. */
export function starterIds(): string[] {
  const ids = new Set<string>()
  for (const key of Object.keys(FILES)) ids.add(key.slice(ROOT.length).split('/')[0] ?? '')
  return [...ids].filter(Boolean).sort()
}

/** A starter's files, with paths relative to the new app's root and sorted, as text. */
export function starterFiles(id: string): { path: string; text: string }[] {
  const prefix = `${ROOT}${id}/`
  const files = Object.entries(FILES)
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, text]) => {
      const parts = key.slice(prefix.length).split('/')
      const last = parts.length - 1
      const name = parts[last] ?? ''
      // A stylesheet is stored as `<name>.css.txt`: Vite blanks a `.css` file even when it is imported as raw text under a test.
      parts[last] = RENAMED[name] ?? (name.endsWith('.css.txt') ? name.slice(0, -'.txt'.length) : name)
      return { path: parts.join('/'), text }
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  if (!files.length) throw new Error(`There is no starter called ${id}.`)
  return files
}
