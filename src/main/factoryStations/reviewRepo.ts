// What Review adds for an adopted repository (docs/research/software-factory-adopt.md §2.5): the profile's checklist, what
// travels with a changed path, and security lines when a sensitive path changed. Every line has to be answered; a line the
// reviewer skips holds the change, and one it says is not met is a finding.
import type { Evidence } from '../../shared/factory'
import { matchGlob } from '../../shared/factoryPaths'
import type { RepoProfile } from '../../shared/factoryRepoProfile'

type Finding = NonNullable<Evidence['findings']>[number]

const SECURITY = [
  'No agent station, command or test in this change can push, open or merge a pull request, or publish anything, without the owner’s own action.',
  'No approval, read-only rule, path protection or token check is loosened or bypassed.',
  'No secret or credential reaches a log, snapshot, prompt, renderer or a process that did not have it before.',
  'Untrusted text (from a repository, an agent or the network) is never run as a command, a path outside its folder or markup.'
]

export const CHECKLIST_FORMAT =
  'The "checklist" data block is answered line by line: add to the same json block "checklist": [ { "item": 1, "ok": true | false, ' +
  '"note": "what you saw" } ], with one entry for every numbered line. "ok" is true when the change meets the line or does not touch what it is about.'

export function repoChecklist(profile: RepoProfile, changed: readonly string[], scope?: Evidence['scope']): string[] {
  const lines = [...(profile.review?.checklist ?? [])]
  for (const t of profile.together ?? []) if (changed.some((f) => matchGlob(t.when, f))) lines.push(t.why)
  if (scope?.outside.length) lines.push(`These files are outside the order’s Paths, and each belongs to the change: ${scope.outside.join(', ')}.`)
  if (scope?.changedTests.length) lines.push(`These existing tests changed, and none is weakened: ${scope.changedTests.join(', ')}.`)
  if (scope?.sensitive.length) lines.push(...SECURITY.map((l) => `(Security, for ${scope.sensitive.join(', ')}) ${l}`))
  return lines
}

export function checklistFindings(text: string, lines: readonly string[]): { findings: Finding[] } | { problem: string } {
  if (!lines.length) return { findings: [] }
  const last = [...text.matchAll(/(`{3,})[ \t]*(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\1/gi)].at(-1)
  let entries: unknown
  try {
    entries = (JSON.parse(last?.[2] ?? '') as { checklist?: unknown }).checklist
  } catch {
    entries = undefined
  }
  const answers = new Map<number, { ok: boolean; note: string }>()
  for (const e of Array.isArray(entries) ? (entries as ({ item?: unknown; ok?: unknown; note?: unknown } | null)[]) : []) {
    if (e && typeof e.item === 'number' && typeof e.ok === 'boolean') answers.set(e.item, { ok: e.ok, note: typeof e.note === 'string' ? e.note.slice(0, 1000) : '' })
  }
  const missing = lines.flatMap((_, i) => (answers.has(i + 1) ? [] : [i + 1]))
  if (missing.length) return { problem: `The review did not answer checklist line${missing.length === 1 ? '' : 's'} ${missing.join(', ')}.` }
  return {
    findings: lines.flatMap((line, i): Finding[] => {
      const a = answers.get(i + 1)!
      return a.ok ? [] : [{ severity: 'medium', text: `Checklist ${i + 1} not met: ${line}${a.note ? ` (${a.note})` : ''}`.slice(0, 2000) }]
    })
  }
}
