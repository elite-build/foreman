// What Baseline records about an adopted repository's base branch (docs/research/software-factory-adopt.md §2.3), and how it
// is judged: green when every check passed and nothing red is left that the owner hasn't set aside. Pure.
import type { CheckRun } from './factory'

export interface RedTest {
  file: string
  // The full title, or '(the file)' for a file that failed to run.
  name: string
}
export interface BaselineReport {
  commit: string
  // What the report was made from: the commit's lockfile hash and the confirmed profile.
  lock: string
  profile: string
  at: string
  checks: CheckRun[]
  // Red once and green on a rerun.
  flaky: RedTest[]
  // Red on every rerun.
  red: RedTest[]
  installMs: number
  suiteMs: number
  environment: string
}
/** A test the owner set aside: it still runs, but it can't fail a work order, and every pull request lists it. */
export interface Quarantined {
  // A test file, or `file > test name`.
  test: string
  reopenWhen: string
  at: string
}

export const redId = (t: RedTest): string => `${t.file} > ${t.name}`
export const setAside = (t: RedTest, quarantine: readonly Quarantined[]): boolean => quarantine.some((q) => q.test === t.file || q.test === redId(t))

export function baselineVerdict(report: Pick<BaselineReport, 'checks' | 'red'>, quarantine: readonly Quarantined[]): { green: boolean; reason: string; quarantined: RedTest[] } {
  const failed = report.checks.filter((c) => c.outcome !== 'passed').map((c) => c.name)
  const quarantined = report.red.filter((t) => setAside(t, quarantine))
  const red = report.red.filter((t) => !setAside(t, quarantine))
  const parts = [
    ...(failed.length ? [`these checks fail on it: ${failed.join(', ')}`] : []),
    ...(red.length ? [`${red.length} red on main: ${red.slice(0, 10).map(redId).join('; ')}${red.length > 10 ? ` and ${red.length - 10} more` : ''}`] : [])
  ]
  return { green: !parts.length, reason: parts.length ? `Main is not green: ${parts.join('; ')}.` : 'Main is green.', quarantined }
}

/** A word for `sh -c`: single-quoted, and never read as an option. */
export function shellWord(text: string): string {
  const safe = text.startsWith('-') ? `./${text}` : text
  return `'${safe.replaceAll("'", "'\\''")}'`
}

// A command line has a length limit on Windows, so long file lists run in parts.
const MAX_FILES_CHARS = 8000
/** The command with `{files}` filled, once per part of the list; nothing for an empty list. */
export function fillFiles(command: string, files: readonly string[], perPart = 100): string[] {
  const parts: string[][] = []
  let length = 0
  for (const file of files) {
    const word = shellWord(file)
    const last = parts.at(-1)
    if (!last || last.length >= perPart || length + word.length > MAX_FILES_CHARS) {
      parts.push([word])
      length = word.length
    } else {
      last.push(word)
      length += word.length + 1
    }
  }
  return parts.map((p) => command.replaceAll('{files}', () => p.join(' ')))
}
