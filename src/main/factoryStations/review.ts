// The Review station (docs/research/software-factory-impl-2.md §4.6, D35). A read-only agent reads the spec, the diff from
// the baseline B to the candidate C and Verify's evidence, never the builder's own message, and reports findings. It can
// only hold the change back: its best answer is a pass that carries C, and a pass is possible only when Verify's evidence is
// clean, the diff was seen whole and no finding is above low. It can't turn a Verify fail into a pass.
import type { StationRunner } from '../factory'
import type { Evidence, FactoryEvent } from '../../shared/factory'
import type { AppGit, StationKit } from './kit'
import { FACTORY_MODELS } from './kit'
import { PERSONAS, REPO_PERSONA, STATION_LIMITS, buildPrompt, type DataBlock } from './prompts'
import { repoChecklist, checklistFindings, CHECKLIST_FORMAT } from './reviewRepo'
import { repoProfileOf } from './profile'
import { repoRules } from './shapeRepo'

type Finding = NonNullable<Evidence['findings']>[number]
const SEVERITIES: readonly Finding['severity'][] = ['high', 'medium', 'low', 'info']
const BLOCKING: readonly Finding['severity'][] = ['high', 'medium']

export const DIFF_CAP_BYTES = 200 * 1024
const MAX_FINDINGS = 50
const MAX_TEXT = 2000

const RETURN_FORMAT =
  'End your final message with one fenced json block and nothing after it: { "findings": [ { "severity": "high" | "medium" | "low" | "info", ' +
  '"file": "path (optional)", "line": 12 (optional), "text": "what is wrong and why" } ] }. Use an empty list when you found nothing. ' +
  'Severity above low holds the change back; use it only for a real defect, a requirement of the specification that is not met, or a way ' +
  'the tests were weakened or special-cased.'

const TASK =
  'Review one change for the software factory. The folder is a read-only copy of the candidate. The data blocks hold the ' +
  'specification, the scenarios, the diff from the tested baseline to the candidate and the evidence the verifier recorded. ' +
  'Check that the change does what the specification asks, that it does not special-case or weaken the tests, and that it ' +
  'breaks nothing it touches. You cannot approve anything: you only report findings. Do not edit any file. ' +
  RETURN_FORMAT

/** A line diff of one file: common start and end trimmed, the middle shown as removed then added. */
function fileDiff(path: string, before: string | undefined, after: string | undefined): string {
  if (before?.includes('\0') || after?.includes('\0')) return `--- ${path}\nBinary file changed.\n`
  const a = before === undefined ? [] : before.split('\n')
  const b = after === undefined ? [] : after.split('\n')
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const head = `--- ${before === undefined ? '/dev/null' : `a/${path}`}\n+++ ${after === undefined ? '/dev/null' : `b/${path}`}\n@@ line ${start + 1} @@\n`
  return head + a.slice(start, endA).map((l) => `-${l}`).concat(b.slice(start, endB).map((l) => `+${l}`)).join('\n') + '\n'
}

/** `diff B..C`, capped. `complete` is false when files were left out. */
export async function diffBetween(git: Pick<AppGit, 'diffNames' | 'readAt'>, base: string, candidate: string): Promise<{ text: string; complete: boolean }> {
  const names = (await git.diffNames(base, candidate)).slice().sort()
  let text = ''
  const left: string[] = []
  for (const name of names) {
    const part = fileDiff(name, await git.readAt(base, name), await git.readAt(candidate, name))
    if (Buffer.byteLength(text) + Buffer.byteLength(part) > DIFF_CAP_BYTES) left.push(name)
    else text += part
  }
  if (left.length) text += `\n[The diff is capped at ${DIFF_CAP_BYTES} bytes. Not shown: ${left.join(', ')}]\n`
  return { text: text || '(no changes)\n', complete: left.length === 0 }
}

/** The last fenced block's findings, or why they can't be read. */
export function parseFindings(text: string): { findings: Finding[] } | { problem: string } {
  const blocks = [...text.matchAll(/(`{3,})[ \t]*(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\1/gi)]
  const last = blocks.at(-1)
  if (!last) return { problem: 'The reviewer ended without a fenced findings block.' }
  let raw: unknown
  try {
    raw = JSON.parse(last[2])
  } catch {
    return { problem: 'The reviewer’s findings block is not valid JSON.' }
  }
  const list = (raw as { findings?: unknown } | null)?.findings
  if (!raw || typeof raw !== 'object' || !Array.isArray(list)) return { problem: 'The reviewer’s block has no findings list.' }
  if (list.length > MAX_FINDINGS) return { problem: `The reviewer reported more than ${MAX_FINDINGS} findings.` }
  const findings: Finding[] = []
  for (const f of list) {
    const o = f as Record<string, unknown> | null
    if (!o || typeof o !== 'object' || !SEVERITIES.includes(o.severity as Finding['severity']) || typeof o.text !== 'string' || !o.text.trim()) {
      return { problem: 'A finding has no readable severity or text.' }
    }
    findings.push({
      severity: o.severity as Finding['severity'],
      ...(typeof o.file === 'string' && o.file ? { file: o.file.slice(0, 300) } : {}),
      ...(typeof o.line === 'number' && Number.isInteger(o.line) && o.line > 0 ? { line: o.line } : {}),
      text: o.text.trim().slice(0, MAX_TEXT)
    })
  }
  return { findings }
}

/** Why Verify's evidence is not a clean pass, or undefined. Review can never lift this. */
function evidenceProblem(e: Evidence, candidate: string): string | undefined {
  if (!e.results?.length) return 'Verify’s evidence records no scenario results.'
  const other = e.results.filter((r) => r.commit !== candidate).map((r) => r.id)
  if (other.length) return `Verify’s evidence for ${other.join(', ')} is for another commit than the candidate.`
  const bad = (e.results ?? []).filter((r) => r.outcome === 'failed').map((r) => r.id)
  if (bad.length) return `Verify’s evidence shows failed scenarios (${bad.join(', ')}).`
  const red = (e.checks ?? []).filter((c) => c.outcome === 'failed').map((c) => c.name)
  if (red.length) return `Verify’s evidence shows failed checks (${red.join(', ')}).`
  if (e.frozen && !e.frozen.ok) return 'Verify’s evidence shows a frozen path was changed.'
  return undefined
}

const HOLD = (reason: string, reopenWhen: string) => ({ outcome: 'hold' as const, reason, reopenWhen })

/** What Verify's last pass recorded for the order, from the factory's events: its evidence keys and the commit it passed. */
export function verifyRecord(events: FactoryEvent[], orderId: string): { evidence: Evidence; commit?: string } | undefined {
  const pass = events.filter((e) => e.orderId === orderId && e.kind === 'pass' && e.data.station === 'verify').pop()
  if (!pass) return undefined
  const { station: _station, note: _note, commit, packet: _packet, ...rest } = pass.data
  return { evidence: rest as Evidence, ...(typeof commit === 'string' ? { commit } : {}) }
}

export const reviewStation =
  (kit: StationKit): StationRunner =>
  async (ctx) => {
    const { app, order } = ctx
    if (!order) return { outcome: 'fail', reason: 'The Review station needs a work order.' }
    const candidate = order.candidateCommit
    const base = order.baseline?.commit
    // No candidate or baseline: nothing was built, so there is nothing to review and nothing to pass.
    if (!candidate || !base) return HOLD('Review needs the baseline and the candidate commit, and this order has not both.', 'Build and Verify have recorded a candidate.')
    // Its pass counts only for the commit Verify passed.
    if (order.verifiedCommit !== candidate) return HOLD('The candidate is not the commit Verify passed.', 'Verify has passed the current candidate.')
    // Verify's own record, read from the events: Review can't be run on a Verify that left none.
    const verified = verifyRecord(kit.events(app.id, order.id), order.id)
    if (!verified) return HOLD('There is no record of Verify’s pass for this order.', 'Verify passes and records its evidence.')
    if (verified.commit !== candidate) return HOLD('Verify’s recorded pass is for a different commit than the candidate.', 'Verify has passed the current candidate.')
    const evidence = verified.evidence
    const blocked = evidenceProblem(evidence, candidate)
    if (blocked) return HOLD(`${blocked} Review can only hold work back, never promote it.`, 'Verify passes with a clean record.')

    const git = kit.git(app)
    if (!(await git.isAncestor(base, candidate))) return HOLD('The baseline is not an ancestor of the candidate.', 'A candidate built on the baseline.')

    const diff = await diffBetween(git, base, candidate)
    const data: DataBlock[] = []
    for (const [name, ref] of Object.entries(order.files ?? {})) {
      // The approved text first: the candidate's copy is the builder's to have touched (Verify fails that, but Review never relies on it).
      data.push({ label: name, text: kit.blobs.get(ref) ?? (await git.readAt(candidate, name)) ?? '' })
    }
    if (!data.length) data.push({ label: 'spec', text: `${order.spec.title}\n\n${JSON.stringify(order.spec.scenarios, null, 2)}` })
    data.push({ label: `diff ${base.slice(0, 8)}..${candidate.slice(0, 8)}`, text: diff.text })
    data.push({
      label: 'evidence.json',
      text: JSON.stringify(evidence, null, 2)
    })

    // An adopted repository adds its own rules and a checklist that has to be answered line by line.
    let rules: DataBlock[] = []
    let checklist: string[] = []
    if (app.source) {
      const profile = repoProfileOf(app, kit.blobs.get)
      rules = await repoRules(git, profile, order.packetCommit ?? base)
      checklist = repoChecklist(profile, await git.diffNames(base, candidate), evidence.scope)
      const moved = kit.records?.get<{ head: string; text: string } | null>(`rangeDiff:${order.id}`)
      if (moved?.head === candidate) data.push({ label: 'what-the-rebase-changed (git range-diff)', text: moved.text })
      data.push({ label: 'checklist', text: checklist.map((line, i) => `${i + 1}. ${line}`).join('\n') })
    }

    const scratch = await kit.scratch(app.id, `review-${order.seq}`)
    let res
    try {
      await git.exportTo(candidate, scratch.dir)
      res = await kit.agent.run({
        station: 'review',
        persona: app.source ? PERSONAS.review + REPO_PERSONA : PERSONAS.review,
        prompt: buildPrompt({ task: checklist.length ? `${TASK}\n${CHECKLIST_FORMAT}` : TASK, ...(rules.length ? { rules } : {}), data }),
        tools: 'read',
        model: FACTORY_MODELS.review,
        maxTurns: STATION_LIMITS.review.turns,
        box: { app, order, station: 'review', folder: scratch.dir, readOnly: true, timeoutMs: STATION_LIMITS.review.minutes * 60_000, signal: ctx.signal }
      })
    } finally {
      await scratch.dispose()
    }

    if (res.stop === 'usage-limit') return { outcome: 'usage-limit', ...(res.resetsAt ? { resetsAt: res.resetsAt } : {}) }
    if (res.stop !== 'done') {
      const why = res.stop === 'error' ? res.error || 'the agent failed' : res.stop
      return HOLD(`The review did not finish (${why}).`, 'The review runs again.')
    }
    const parsed = parseFindings(res.finalText)
    if ('problem' in parsed) return HOLD(parsed.problem, 'The review runs again.')

    const answered = checklistFindings(res.finalText, checklist)
    if ('problem' in answered) return HOLD(answered.problem, 'The review runs again.')
    const findings = [...parsed.findings, ...answered.findings]
    const blocking = findings.filter((f) => BLOCKING.includes(f.severity))
    if (blocking.length) {
      const lines = blocking.map((f) => `${f.severity}${f.file ? ` ${f.file}${f.line ? `:${f.line}` : ''}` : ''}: ${f.text}`)
      return { outcome: 'fail', reason: `The review held the change back:\n${lines.join('\n')}`, evidence: { findings } }
    }
    if (!diff.complete) return { outcome: 'hold', reason: 'The diff is too large to review whole, so the review cannot pass it.', reopenWhen: 'A smaller change.', evidence: { findings } }
    return { outcome: 'pass', commit: candidate, evidence: { findings } }
  }
