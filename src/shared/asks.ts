// A question an AI employee asks the person (docs/ai-employees.md §6.4, §15): Priya's project_questions and every
// employee's ask_person. Each question may carry options, each a label with an optional line of what it means, one of
// them marked as the asker's recommendation with one line of why, and may take several picks. Older runs and stored
// rounds gave options as plain strings: every reader goes through askOptions/askItem, which take both. Nothing here
// picks an answer for the person: the recommendation is shown, never preselected. Pure.

/** One option: what it is, and what picking it means (one line). */
export interface AskOption {
  label: string
  detail?: string
}

/** One question, as it is stored and shown. */
export interface AskItem {
  question: string
  // Why it is asked: what would otherwise be guessed.
  why?: string
  options: AskOption[]
  // The option the asker would pick (an index into options), and why, in one line.
  recommended?: number
  whyRecommended?: string
  // Several options may be picked.
  multi?: boolean
}

export const MAX_ASK_ITEMS = 10
export const MAX_ASK_OPTIONS = 6
export const MAX_ASK_LABEL = 200
export const MAX_ASK_DETAIL = 300
export const MAX_ASK_QUESTION = 2_000
export const MAX_ASK_WHY = 500

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

/**
 * Options as a tool gave them or a record kept them: plain strings (as before) or {label, detail?}. Empty labels are
 * dropped, and so is a label given twice (the first kept). At most `max` (one more than allowed, so a check can say so).
 */
export function askOptions(raw: unknown, max = MAX_ASK_OPTIONS): AskOption[] {
  if (!Array.isArray(raw)) return []
  const out: AskOption[] = []
  const seen = new Set<string>()
  for (const o of raw) {
    const label = typeof o === 'string' ? str(o, MAX_ASK_LABEL) : o && typeof o === 'object' ? str((o as Record<string, unknown>).label, MAX_ASK_LABEL) : ''
    if (!label || seen.has(label.toLocaleLowerCase())) continue
    seen.add(label.toLocaleLowerCase())
    const detail = o && typeof o === 'object' ? str((o as Record<string, unknown>).detail, MAX_ASK_DETAIL) : ''
    out.push(detail ? { label, detail } : { label })
    if (out.length >= max) break
  }
  return out
}

/** A recommendation that names an option the question has, or undefined. */
const recommendedIndex = (v: unknown, options: readonly AskOption[]): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < options.length ? v : undefined)

/**
 * One question as a record keeps it (or a tool gave it, already checked): its text, why, options, and the
 * recommendation only when it names an option the question has. Accepts the tool's snake_case and the record's
 * camelCase, and a record from before options had details.
 */
export function askItem(raw: unknown): AskItem {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const options = askOptions(r.options)
  const recommended = recommendedIndex(r.recommended, options)
  const why = str(r.why, MAX_ASK_WHY)
  const whyRecommended = recommended === undefined ? '' : str(r.whyRecommended ?? r.why_recommended, MAX_ASK_WHY)
  return {
    question: typeof r.question === 'string' ? r.question.trim().slice(0, MAX_ASK_QUESTION) : '',
    ...(why ? { why } : {}),
    options,
    ...(recommended !== undefined ? { recommended } : {}),
    ...(whyRecommended ? { whyRecommended } : {}),
    ...(r.multi === true && options.length > 1 ? { multi: true } : {})
  }
}

/** The option the asker recommends, or undefined. */
export function recommendedOption(item: Pick<AskItem, 'options' | 'recommended'>): AskOption | undefined {
  return item.recommended === undefined ? undefined : item.options[item.recommended]
}

/**
 * What is wrong with a question as a tool gave it, in words the model reads (empty when nothing is): too many options,
 * a recommendation that names no option, or one without its reason. `n` is its number in the round, from 1.
 */
export function askItemProblems(raw: unknown, n: number): string[] {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const problems: string[] = []
  const options = askOptions(r.options, MAX_ASK_OPTIONS + 1)
  if (options.length > MAX_ASK_OPTIONS) problems.push(`Question ${n} has more than ${MAX_ASK_OPTIONS} options.`)
  if (r.recommended !== undefined) {
    if (recommendedIndex(r.recommended, options.slice(0, MAX_ASK_OPTIONS)) === undefined)
      problems.push(`Question ${n} recommends option ${String(r.recommended)}, but its options are numbered 0 to ${Math.max(0, options.length - 1)}${options.length ? '' : ' (it has none)'}. Recommend one of them, or leave recommended out.`)
    else if (!str(r.why_recommended ?? r.whyRecommended, MAX_ASK_WHY)) problems.push(`Question ${n} recommends an option without why_recommended: say in one line why you would pick it, or leave recommended out.`)
  }
  if (r.multi === true && options.length < 2) problems.push(`Question ${n} takes several picks but has fewer than two options.`)
  return problems
}

/** One answer from what was picked (option indexes as strings, and 'own' for the person's words) and their words. */
export function answerFrom(item: Pick<AskItem, 'options'>, picked: readonly string[], own: string): string {
  const labels = picked.filter((p) => p !== 'own').map((p) => item.options[Number(p)]?.label).filter((l): l is string => Boolean(l))
  const words = picked.includes('own') || !item.options.length ? own.trim() : ''
  return [...labels, ...(words ? [words] : [])].join(', ')
}

/**
 * "Use <name>'s picks for the rest": for each question nobody answered yet, its recommended option, if it has one.
 * What was answered stays as it is. Returns the new picks, by question index.
 */
export function fillRecommended(items: readonly Pick<AskItem, 'options' | 'recommended'>[], picks: Readonly<Record<number, readonly string[]>>, answered: (i: number) => boolean): Record<number, string[]> {
  const out: Record<number, string[]> = Object.fromEntries(Object.entries(picks).map(([k, v]) => [Number(k), [...v]]))
  items.forEach((item, i) => {
    if (answered(i) || item.recommended === undefined || !item.options[item.recommended]) return
    out[i] = [String(item.recommended)]
  })
  return out
}

/** Whether any question still unanswered has a recommendation to take. */
export const canFillRecommended = (items: readonly Pick<AskItem, 'options' | 'recommended'>[], answered: (i: number) => boolean): boolean =>
  items.some((item, i) => !answered(i) && item.recommended !== undefined && Boolean(item.options[item.recommended]))

/** The questions and answers of one ask, as the next run reads them (English: the agent reads it). */
export function askAnswersText(items: readonly Pick<AskItem, 'question'>[], answers: readonly string[]): string {
  if (items.length === 1) return `You asked: ${items[0].question.trim()}\nThe answer: ${(answers[0] ?? '').trim() || '(not answered)'}`
  return items.map((q, i) => `${i + 1}. You asked: ${q.question.trim()}\n   The answer: ${(answers[i] ?? '').trim() || '(not answered)'}`).join('\n')
}

/** One line that stands for an ask with several questions (Needs you, a notification, the chat's report). */
export function askHeadline(items: readonly Pick<AskItem, 'question'>[]): string {
  if (items.length <= 1) return items[0]?.question.trim() ?? ''
  return items.map((q, i) => `${i + 1}. ${q.question.trim()}`).join('\n')
}
