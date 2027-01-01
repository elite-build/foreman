// The pull request of an adopted repository (docs/research/software-factory-adopt.md §4.7): the repository's own template,
// filled from the factory's records. Text an agent wrote is made harmless: no link, image or HTML, and a mention or issue
// number only as code. A section with nothing to say is left out. Also the CI receipt's verdict on the required checks. Pure.
import type { PublishInputs } from './factoryPublish'

export interface AdoptedPublish {
  // P, the commit of the base branch the change was built and verified on, and the branch's commit now.
  verifiedBase: string
  mainAt: string
  ahead: number
  // The profile's fingerprint.
  profile: string
  template?: string
  summary?: string
  why?: string
  releaseNote: string[]
  // Every file of P..C.
  changed: string[]
  checks: { name: string; outcome: string; ms: number }[]
  hidden: { visible: number; variations: number }
  affected?: { files: number; flaky: string[] }
  // Red tests the owner set aside: listed on every pull request.
  quarantined: string[]
  scope?: { outside: string[]; sensitive: string[]; changedTests: string[] }
  // Why main as it is now stops this publish.
  blockers: string[]
}

const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g

/** Agent-written prose for the body, on one line. */
export function prose(text: string): string {
  const line = text.replace(/<!--[\s\S]*?(-->|$)/g, ' ').replace(/\s+/g, ' ').replace(HIDDEN, '').trim()
  // Code spans stay as they are; an unpaired backtick is taken out, so nothing after it escapes the rules below.
  return line
    .split(/(`[^`]*`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replaceAll('`', '')
            .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, '$1')
            .replace(/\b(?:https?|ftp):\/\/\S+|\bwww\.\S+/gi, (url) => `\`${url}\``)
            .replace(/(?<![\w`/])(@[A-Za-z0-9][\w/-]*|(?:[\w.-]+\/[\w.-]+)?#\d+|GH-\d+)/g, '`$1`')
            .replaceAll('<', '&lt;')
    )
    .join('')
    .replace(/^#+\s*/, '')
    .trim()
}

const code = (s: string): string => `\`${s.replace(HIDDEN, '').replace(/[`\r\n]/g, ' ').trim() || '(empty)'}\``
const list = (items: readonly string[]): string => items.map(code).join(', ')

interface Section {
  heading: string
  lines: string[]
}

/** The template's headings in order. Without a template, the usual ones. */
function headings(template: string | undefined): string[] {
  const found = (template ?? '').replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/).flatMap((l) => /^##\s+(.+?)\s*$/.exec(l)?.[1] ?? [])
  return found.length ? found : ['Why', 'What changed', 'UI', 'Verification', 'Compatibility', 'Release note']
}

/** Changed files under the folder they share: two levels of `src/`, else the first. */
function byArea(files: readonly string[]): string[] {
  const areas = new Map<string, string[]>()
  for (const f of files) {
    const parts = f.split('/')
    const area = parts.length === 1 ? 'the root' : parts.slice(0, Math.min(parts[0] === 'src' ? 3 : 1, parts.length - 1)).join('/')
    areas.set(area, [...(areas.get(area) ?? []), f])
  }
  return [...areas].sort(([a], [b]) => a.localeCompare(b)).map(([area, f]) => `- ${code(area)}: ${list(f.sort())}`)
}

const COMPATIBILITY: { what: string; test: RegExp }[] = [
  { what: 'persisted data or settings', test: /^src\/(main\/db\.ts|shared\/settingsSchema\.ts|shared\/types\.ts)$/ },
  { what: 'the CLI', test: /^src\/(cli\/|main\/cli\/|shared\/cliCommands)/ },
  { what: 'IPC between the app’s processes', test: /^src\/preload\// },
  { what: 'dependencies', test: /^package(-lock)?\.json$/ }
]

export function repoPrBody(i: PublishInputs, a: AdoptedPublish, sha: string): string {
  const o = i.order
  const sections: Record<string, string[]> = {}
  sections.why = a.why ? [prose(a.why)] : []

  const changed: string[] = []
  if (a.scope?.outside.length) changed.push(`Read these yourself first, they are outside what the order named: ${list(a.scope.outside)}.`)
  if (a.scope?.sensitive.length) changed.push(`Sensitive paths, read these yourself: ${list(a.scope.sensitive)}.`)
  if (a.scope?.changedTests.length) changed.push(`Existing tests changed: ${list(a.scope.changedTests)}.`)
  sections['what changed'] = [...changed, ...(changed.length && a.changed.length ? [''] : []), ...byArea(a.changed)]

  sections.ui = a.changed.some((f) => f.startsWith('src/renderer/'))
    ? ['Before-and-after screens were not taken: the factory doesn’t run the app. Run `npm run pr:screens -- capture --only <screens>`.']
    : []

  const verification: string[] = []
  // What the runner couldn't seal comes first.
  const sealed = i.notVerified.filter((n) => /^(Not sealed|Partly sealed)/.test(n))
  for (const n of sealed) verification.push(`- ${prose(n)}`)
  for (const c of a.checks) verification.push(`- ${code(c.name)}: ${c.outcome} (${Math.round(c.ms / 1000)} s)`)
  const passed = i.results.filter((r) => r.outcome === 'passed').length
  const partly = i.results.filter((r) => r.outcome === 'partly')
  verification.push(`- Acceptance tests: ${passed} of ${o.scenarios.length} scenarios passed (${a.hidden.visible} committed test files, ${a.hidden.variations} hidden variations the builder never saw).`)
  for (const r of partly) verification.push(`- Partly verified, ${code(r.id)}: ${prose(r.detail ?? '')}`)
  if (a.affected) verification.push(`- Tests that import the change: ${a.affected.files} test files.`)
  if (a.affected?.flaky.length) verification.push(`- Flaky on main, red once and not counted: ${list(a.affected.flaky)}.`)
  if (a.quarantined.length) verification.push(`- Red on main and set aside by the owner, so they can’t fail this: ${list(a.quarantined)}.`)
  for (const f of i.unresolvedFindings) verification.push(`- Review, ${prose(f.severity)}: ${prose(f.text)}`)
  for (const n of i.notVerified) if (!sealed.includes(n)) verification.push(`- Not verified: ${prose(n)}`)
  verification.push('- The full suite is CI’s to run on this pull request.')
  sections.verification = verification

  const touched = COMPATIBILITY.filter((c) => a.changed.some((f) => c.test.test(f))).map((c) => c.what)
  sections.compatibility = touched.length ? [`This changes ${touched.join(', ')}.`, 'Not checked: updating an existing install, or going back a version.'] : []

  sections['release note'] = a.releaseNote.map(prose).filter(Boolean)

  const lead = a.summary ? prose(a.summary) : prose(o.title)
  const shown: Section[] = headings(a.template).map((heading) => ({ heading, lines: sections[heading.toLowerCase()] ?? [] }))
  const out = [lead, '']
  for (const s of shown) if (s.lines.length) out.push(`## ${s.heading}`, '', ...s.lines, '')
  out.push(
    '## Factory record',
    '',
    `- Verified commit: ${sha}`,
    `- Built and verified on ${a.verifiedBase}${a.ahead ? `; ${i.base} is ${a.ahead} commit${a.ahead === 1 ? '' : 's'} ahead (${a.mainAt}), and CI checks the merge` : ''}.`,
    `- Approved packet: ${code(o.approvedPacket ?? '')}`,
    `- Tries per station: ${Object.keys(o.tries).sort().map((k) => `${k} ${o.tries[k]}`).join(', ') || 'none recorded'}`,
    `- Profile: ${code(a.profile.slice(0, 16))}`,
    '',
    'Opened as a draft by Foreman’s software factory, with your gh account. Foreman never merges.'
  )
  return out.join('\n')
}

export type RequiredResult = 'passed' | 'failed' | 'not run'

/** Each required check of the CI receipt: absent, skipped or neutral is "not run", never passed. */
export function requiredChecks(runs: readonly { job: string; conclusion: string }[], required: readonly string[]): { name: string; result: RequiredResult }[] {
  return required.map((name) => {
    const found = runs.filter((r) => r.job === name).map((r) => r.conclusion.toLowerCase())
    const ran = found.filter((c) => c !== 'skipped' && c !== 'neutral')
    const result: RequiredResult = !ran.length ? 'not run' : ran.every((c) => c === 'success') ? 'passed' : ran.some((c) => /fail|cancel|timed_out|error|action_required/.test(c)) ? 'failed' : 'not run'
    return { name, result }
  })
}
