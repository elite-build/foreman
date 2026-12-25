// What Verify reads from an adopted repository's candidate without running it (docs/research/software-factory-adopt.md §9):
// tests weakened in files that exist on the base, and shipped database migrations edited. Pure.

const TEST_PATH = /(^|\/)(tests?|__tests__)\/.*\.[cm]?[jt]sx?$|\.(test|spec)\.[cm]?[jt]sx?$/
const TURNED_OFF = /\b(?:it|test|describe|suite)(?:\.\w+)*\.(?:skip|todo|only|skipIf|runIf|fails)\b|\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(|[{,]\s*(?:skip|todo|only|fails)\s*:\s*(?:true\b|!)/g
const CASE = /\b(?:it|test)(?:\.\w+)*\s*[(`]/g

export const isTestPath = (file: string): boolean => TEST_PATH.test(file)

// Comments out, so a test commented out no longer counts and a `.skip` in a comment isn't one. A `//` after a colon or a quote
// is part of a URL or a string, not a comment.
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
const count = (text: string, re: RegExp): number => code(text).match(re)?.length ?? 0

/** Why a change to a test file is refused, or undefined. `before` is undefined for a new file, `after` for a deleted one. */
export function weakenedTest(file: string, before: string | undefined, after: string | undefined): string | undefined {
  if (!isTestPath(file)) return undefined
  if (after === undefined) return before === undefined ? undefined : `${file} is deleted`
  if (count(after, TURNED_OFF) > count(before ?? '', TURNED_OFF)) return `${file} turns a test off (.skip, .todo, .only or the like)`
  if (before !== undefined && count(after, CASE) < count(before, CASE)) return `${file} has fewer tests than on the base`
  return undefined
}

/** The entries of `const SCHEMA: string[] = [ … ]`, or undefined when the file has no such list. */
export function migrationList(source: string): string[] | undefined {
  const start = source.indexOf('const SCHEMA: string[] = [')
  if (start < 0) return undefined
  const end = source.indexOf('\n]', start)
  if (end < 0) return undefined
  // Comment lines between entries may hold backticks of their own.
  const body = source.slice(start, end).replaceAll('\r\n', '\n').replace(/^\s*\/\/.*$/gm, '')
  return body.match(/`(?:[^`\\]|\\.)*`/g) ?? []
}

/** Why the candidate's migrations are refused: the base's list has to be the start of the candidate's, unchanged. */
export function editedMigrations(base: string | undefined, candidate: string | undefined): string | undefined {
  const before = base === undefined ? undefined : migrationList(base)
  if (!before) return undefined
  const after = candidate === undefined ? undefined : migrationList(candidate)
  if (!after) return 'the list of database migrations is gone or can’t be read'
  const at = before.findIndex((entry, i) => after[i] !== entry)
  return at < 0 ? undefined : `database migration ${at + 1} has shipped and is edited, moved or removed`
}
