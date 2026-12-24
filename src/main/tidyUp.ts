// Employees learn from the person's corrections (docs/ai-employees.md §4, "Learning from your corrections";
// docs/decisions.md 2026-12-23). Once a night, after 03:00 on this computer's clock, and when the person presses Tidy now,
// each approved employee of an organization that turned it on gets a tidy-up of its MEMORY.md: one request with no tools
// (the same one-shot call Generate uses), reading only the person's own words to that employee since its last tidy-up
// (gate and send-back notes, answers to its questions, final-check notes, channel messages) and its replies, never tool
// output. Foreman checks the draft in code (shared/tidyUp.ts) and the memory service, the only writer of the memory
// repository, applies an accepted one as one commit. Nothing runs while privacy mode is on: it is a model call outside
// a chat. Off by default, per organization, until an eval shows learned memory beats memory-off.
import { askAnswersText } from '../shared/asks'
import { employeeMemoryFolder, type EmployeeSummary } from '../shared/employees'
import { taskAskItems } from '../shared/employeeWork'
import { ownerId, type Project } from '../shared/projects'
import {
  checkTidyDraft,
  KEEP_TIDY_RECORDS,
  keepTidyRecords,
  memoryLines,
  READD_GUARD_MS,
  retiredLines,
  tidyDue,
  tidyInputs,
  tidyPrompt,
  TIDY_SYSTEM_PROMPT,
  type LearnedView,
  type TidyRecord,
  type TidyWords
} from '../shared/tidyUp'
import type { ForemanDb } from './db'
import type { MemoryService } from './memory'
import type { PersistedState } from './store'

/** How far back a first tidy-up reads (later ones read what came after the last). */
const FIRST_LOOK_MS = 30 * 24 * 60 * 60_000

export interface TidyUpHost {
  state(): PersistedState
  db(): ForemanDb
  memory: Pick<MemoryService, 'read' | 'commitTidyUp' | 'undoTidyUp' | 'commitAsPerson'>
  // The organization's employees as the roster has them (approved ones are tidied).
  roster(orgId: string): Promise<EmployeeSummary[]>
  // One request with no tools to the person's default agent (Generate's), or null when none can answer.
  draft(request: { system: string; prompt: string }): Promise<{ text: string; agent: string; model: string } | null>
  // Write state.json soon, and tell the windows.
  changed(): void
  now?(): number
}

export const PRIVACY_TIDY = 'Privacy mode is on: the tidy-up is a model call outside a chat, so it doesn’t run.'
export const TIDY_OFF = 'Learning from your corrections is off for this organization. Turn it on first.'

type Words = Omit<TidyWords, 'id'>

export class TidyUpService {
  private running = new Set<string>()

  constructor(private host: TidyUpHost) {}

  private get state(): PersistedState {
    return this.host.state()
  }

  private now(): number {
    return this.host.now?.() ?? Date.now()
  }

  private records(): TidyRecord[] {
    return (this.state.tidyUps ??= [])
  }

  private org(orgId: string) {
    const org = (this.state.organizations ?? []).find((o) => o.id === orgId)
    if (!org) throw new Error('Organization not found')
    return org
  }

  /** On for this organization, and privacy mode off. */
  enabled(orgId: string): boolean {
    return Boolean((this.state.organizations ?? []).find((o) => o.id === orgId)?.learnsFromCorrections) && !this.state.settings.privacyMode
  }

  /** The lines retired for an employee in the last 14 days: by tidy-ups not taken back, and by the person's Forget. */
  retired(orgId: string, employeeId: string): { text: string; at: string }[] {
    const now = this.now()
    const forgot = (this.state.tidyForgotten ?? []).filter((f) => f.orgId === orgId && f.employeeId === employeeId && now - Date.parse(f.at) <= READD_GUARD_MS).map((f) => ({ text: f.text, at: f.at }))
    return [...retiredLines(this.records(), orgId, employeeId, now), ...forgot]
  }

  private record(r: TidyRecord): TidyRecord {
    const list = this.records()
    list.push(r)
    const mine = list.filter((x) => x.orgId === r.orgId && x.employeeId === r.employeeId).sort((a, b) => a.at.localeCompare(b.at))
    if (mine.length > KEEP_TIDY_RECORDS) {
      // The commit Undo takes back, and retirements still guarded, stay however many nothing-to-change records follow.
      const kept = new Set(keepTidyRecords(mine, this.now()))
      this.state.tidyUps = list.filter((x) => !mine.includes(x) || kept.has(x))
    }
    this.host.changed()
    return r
  }

  /** The last tidy-up recorded for an employee (a nightly one with nothing new to read isn't recorded). */
  private last(orgId: string, employeeId: string): TidyRecord | undefined {
    return this.records()
      .filter((r) => r.orgId === orgId && r.employeeId === employeeId)
      .sort((a, b) => b.at.localeCompare(a.at))[0]
  }

  /**
   * The newest tidy-up that wrote a commit, whatever came after it (a nothing-to-change Tidy now, a refusal, a failure).
   * Undo takes this one back, and only while it hasn't been already.
   */
  private lastCommitted(orgId: string, employeeId: string): TidyRecord | undefined {
    return this.records()
      .filter((r) => r.orgId === orgId && r.employeeId === employeeId && r.commit)
      .sort((a, b) => b.at.localeCompare(a.at))[0]
  }

  /** Where the last tidy-up that read the person's words left off: after it, unless it was taken back or failed. */
  private since(orgId: string, employeeId: string): string {
    const done = this.records()
      .filter((r) => r.orgId === orgId && r.employeeId === employeeId && !r.undoneAt && !r.error && !r.rejects?.length)
      .sort((a, b) => b.at.localeCompare(a.at))[0]
    return done?.at ?? new Date(this.now() - FIRST_LOOK_MS).toISOString()
  }

  /**
   * What the person said to the employee since its last tidy-up (or, the first time, the last 30 days), and what it
   * answered: notes at its gates and send-backs, answers to its questions, the final check's notes and channel messages
   * for the program manager, `@Name` messages to it. Only the person's words and the employee's replies: never tool output.
   */
  words(orgId: string, employeeId: string): Words[] {
    const since = this.since(orgId, employeeId)
    const db = this.host.db()
    const projects = db.projects(orgId)
    const out: Words[] = projects.flatMap((p) => projectWords(p, employeeId, since))
    const channel = new Map(projects.map((p) => [p.id, `#${p.name ?? p.slug}`]))
    for (const task of db.employeeTasks(orgId, { employeeId })) {
      // A project's own questions are in its rounds (projectWords); these are the employee's ask_person questions.
      for (const q of db.employeeQuestions(task.id)) {
        if (q.state !== 'answered' || !q.answer || !q.answeredAt || q.answeredAt <= since) continue
        const items = q.items?.length ? q.items : taskAskItems(q)
        out.push({
          kind: 'answer',
          where: (task.project && channel.get(task.project.id)) ?? `“${task.title}”`,
          at: q.answeredAt,
          asked: items.map((i) => i.question).join(' / '),
          said: q.answers && items.length > 1 ? askAnswersText(items, q.answers) : q.answer,
          ...(task.state === 'closed' && task.result?.summary && task.result.runId !== q.runId ? { reply: task.result.summary } : {})
        })
      }
    }
    return out
  }

  /** The window's view of what an employee learned: MEMORY.md newest first, the last tidy-up, and whether it can be undone. */
  async view(orgId: string, employeeId: string): Promise<LearnedView> {
    const org = this.org(orgId)
    let blob: string | null = null
    let text: string | null = null
    try {
      const read = await this.host.memory.read(orgId, `${employeeMemoryFolder(employeeId)}/MEMORY.md`)
      blob = read.blob
      text = read.text ?? null
    } catch {
      // No memory repository yet, or it can't be read now: the card says nothing was learned.
    }
    const last = this.last(orgId, employeeId)
    // What Undo would take back: the newest commit, even when later records (nothing to change, refused) came after it.
    const commit = this.lastCommitted(orgId, employeeId)
    const live = Boolean(commit && !commit.undoneAt)
    const lastLines = new Set(live ? commit!.added.map((l) => l.trim()) : [])
    const freshLines = new Set(live ? (commit!.fresh ?? []).map((l) => l.trim()) : [])
    const lines = memoryLines(text)
      .map((l) => (lastLines.has(l.raw.trim()) ? { ...l, last: true, ...(freshLines.has(l.raw.trim()) ? { added: true } : {}) } : l))
      .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.index - a.index)
    return {
      enabled: Boolean(org.learnsFromCorrections),
      privacy: Boolean(this.state.settings.privacyMode),
      lines,
      blob,
      // Undo last night only while the file is as that tidy-up left it (a run, an edit or a Forget since: line by line).
      ...(last ? { last: { ...last, undoable: live && (commit!.blob === undefined || commit!.blob === blob) } } : {}),
      running: this.running.has(`${orgId}/${employeeId}`)
    }
  }

  /** The person's Tidy now: refused while it is off or privacy mode is on. */
  async tidyNow(orgId: string, employeeId: string): Promise<TidyRecord> {
    this.org(orgId)
    if (this.state.settings.privacyMode) throw new Error(PRIVACY_TIDY)
    if (!this.enabled(orgId)) throw new Error(TIDY_OFF)
    const e = (await this.host.roster(orgId)).find((x) => x.id === employeeId)
    if (!e || e.state === 'retired') throw new Error('Employee not found')
    return this.tidy(orgId, e, 'person')
  }

  /**
   * The schedule clock's tick: once a night after TIDY_HOUR, every approved, unretired employee of each organization that
   * turned it on, while privacy mode is off. An employee the person said nothing to since its last tidy-up is left alone.
   */
  async tick(now = this.now()): Promise<void> {
    if (this.state.settings.privacyMode) return
    for (const org of this.state.organizations ?? []) {
      if (!org.learnsFromCorrections || !org.memoryRepoId) continue
      const nights = (this.state.tidyNights ??= {})
      const { due, night } = tidyDue(new Date(now), nights[org.id])
      if (!due) continue
      nights[org.id] = night
      this.host.changed()
      let roster: EmployeeSummary[]
      try {
        roster = await this.host.roster(org.id)
      } catch {
        continue
      }
      for (const e of roster) {
        if (e.state === 'draft' || e.state === 'retired' || e.changed || e.problems.length) continue
        if (!this.words(org.id, e.id).length) continue
        await this.tidy(org.id, e, 'night').catch((err: unknown) => console.error('Tidy-up:', err))
      }
    }
  }

  /** One tidy-up: read, ask, check, commit; every outcome recorded but a night with nothing new. */
  private async tidy(orgId: string, e: Pick<EmployeeSummary, 'id' | 'name' | 'role'>, by: TidyRecord['by']): Promise<TidyRecord> {
    const key = `${orgId}/${e.id}`
    if (this.running.has(key)) throw new Error(`${e.name}’s memory is being tidied already.`)
    this.running.add(key)
    this.host.changed()
    const at = new Date(this.now()).toISOString()
    const base: TidyRecord = { orgId, employeeId: e.id, at, by, commit: null, added: [], merged: 0, replaced: 0, retired: [], read: 0 }
    try {
      const words = tidyInputs(this.words(orgId, e.id))
      if (!words.length) return by === 'person' ? this.record(base) : base
      const file = `${employeeMemoryFolder(e.id)}/MEMORY.md`
      const before = await this.host.memory.read(orgId, file)
      const memory = before.text ?? ''
      const answer = await this.host.draft({ system: TIDY_SYSTEM_PROMPT, prompt: tidyPrompt({ name: e.name, role: e.role, memory: memoryLines(memory), words }) })
      const read = words.length
      if (!answer) return this.record({ ...base, read, error: 'No agent here could answer. Sign in to one in Settings → Agents & models.' })
      const current = await this.host.memory.read(orgId, file)
      const check = checkTidyDraft(memory, answer.text, { base: before.blob, current: current.blob, words, today: at.slice(0, 10), retired: this.retired(orgId, e.id), now: this.now() })
      if (!check.ok) return this.record({ ...base, read, rejects: check.rejects })
      if (check.same) return this.record({ ...base, read })
      const out = await this.host.memory.commitTidyUp(orgId, e.id, check.text, before.blob)
      if (!out.ok) return this.record({ ...base, read, rejects: [{ code: 'changed', reason: 'MEMORY.md changed while the tidy-up was being written; it runs again from the file as it is now.' }] })
      return this.record({ ...base, read, commit: out.commit, blob: out.blob, added: check.added, fresh: check.fresh, merged: check.merged, replaced: check.replaced, retired: check.retired.map((text) => ({ text, at })) })
    } catch (err) {
      return this.record({ ...base, error: err instanceof Error ? err.message : String(err) })
    } finally {
      this.running.delete(key)
      this.host.changed()
    }
  }

  /** Undo last night: the last tidy-up taken back whole, as a commit through the memory service. */
  async undo(orgId: string, employeeId: string): Promise<void> {
    const last = this.lastCommitted(orgId, employeeId)
    if (!last?.commit || last.undoneAt) throw new Error('There is no tidy-up to take back.')
    await this.host.memory.undoTidyUp(orgId, employeeId, last.commit)
    const stamp = new Date(this.now()).toISOString()
    last.undoneAt = stamp
    // The lines it wrote are the person's refusal of them: kept out of what runs and the next night write for 14 days (unless
    // their own words ask for them again), as a Forgotten line is.
    this.state.tidyForgotten = [...(this.state.tidyForgotten ?? []), ...last.added.map((text) => ({ orgId, employeeId, text: text.trim(), at: stamp }))].filter((f) => this.now() - Date.parse(f.at) <= READD_GUARD_MS)
    this.host.changed()
  }

  /**
   * Forget one line of MEMORY.md: the person's commit through the memory service, only while the file is the version the
   * window showed. The line is then kept out of what runs write for 14 days, as a line the tidy-up retired is.
   */
  async forget(orgId: string, employeeId: string, line: string, blob: string | null): Promise<void> {
    const file = `${employeeMemoryFolder(employeeId)}/MEMORY.md`
    const now = await this.host.memory.read(orgId, file)
    if (now.blob !== blob) throw new Error('MEMORY.md changed since you opened it. Look again.')
    const lines = (now.text ?? '').split(/\r?\n/)
    const at = lines.findIndex((l) => l.trim() === line.trim())
    if (at < 0) throw new Error('That line isn’t in MEMORY.md any more.')
    lines.splice(at, 1)
    const out = await this.host.memory.commitAsPerson(orgId, [{ kind: 'write', path: file, text: lines.join('\n'), expectedBlob: blob }], { subject: `Forget a line of ${employeeId}’s memory` })
    if (!out.ok) throw new Error('MEMORY.md changed since you opened it. Look again.')
    const stamp = new Date(this.now()).toISOString()
    this.state.tidyForgotten = [...(this.state.tidyForgotten ?? []), { orgId, employeeId, text: line.trim(), at: stamp }].filter((f) => this.now() - Date.parse(f.at) <= READD_GUARD_MS)
    this.host.changed()
  }

  /** Turn the nightly tidy-up on or off for an organization (on this computer). */
  setEnabled(orgId: string, on: boolean): void {
    const org = this.org(orgId)
    if (on) org.learnsFromCorrections = true
    else delete org.learnsFromCorrections
    this.host.changed()
  }
}

/**
 * The person's words in a project to one employee, after `since`: notes at the gates of parts it owns (with what it did
 * next as its reply), and for its program manager the plan's and final check's notes, her questions' answers and the
 * channel's messages for her; `@Name` messages to it.
 */
export function projectWords(project: Project, employeeId: string, since: string): Words[] {
  const where = `#${project.name ?? project.slug}`
  const pm = project.pmId === employeeId
  const owner = (partId: string | undefined): string | undefined => {
    if (!partId) return undefined
    for (const plan of [project.plan, ...[...project.plans].reverse()]) {
      const part = plan?.parts.find((p) => p.id === partId)
      if (plan && part) return ownerId(plan, part.owner)
    }
    return undefined
  }
  const reply = (after: string) => project.steps.find((s) => s.employeeId === employeeId && s.startedAt >= after && s.summary)?.summary
  const out: Words[] = []
  for (const d of project.decisions) {
    if (!d.note?.trim() || d.at <= since || d.undoneAt) continue
    const to = d.waitKind === 'gate' || d.waitKind === 'stuck' ? owner(d.partId) : project.pmId
    if (to !== employeeId) continue
    const kind = d.waitKind === 'final' ? 'final-check' : d.decision === 'send-back' ? 'send-back' : 'gate-note'
    const r = reply(d.at)
    out.push({ kind, where, at: d.at, said: d.note, ...(r ? { reply: r } : {}) })
  }
  if (pm) {
    for (const round of project.asks ?? []) {
      if (!round.answers?.length || !round.answeredAt || round.answeredAt <= since) continue
      const given = round.questions.map((q, i) => ({ question: q.question, answer: round.answers?.[i] ?? '' })).filter((x) => x.answer.trim())
      if (!given.length) continue
      out.push({
        kind: 'answer',
        where,
        at: round.answeredAt,
        asked: given.map((x) => x.question).join(' / '),
        said: askAnswersText(
          given.map((x) => ({ question: x.question, options: [] })),
          given.map((x) => x.answer)
        )
      })
    }
  }
  for (const n of project.notes) {
    if (n.at <= since || !n.text.trim()) continue
    if (n.to ? n.to !== employeeId : !pm) continue
    out.push({ kind: 'message', where, at: n.at, said: n.text })
  }
  return out
}
