// Labels: words a person puts on a workspace to find it again. One list for all of Foreman, kept on this computer
// (state.json); a workspace holds the ids of its labels. A label only marks: nothing Foreman does depends on one, and
// agents and the CLI never see them. The phone app shows them and marks workspaces with them, but makes none
// (docs/decisions.md, 2026-12-07 and its 2026-12-13 change). Pure, so main and the renderer read the same rules.

/** The icons a label may wear, each by at most one label. Lucide names; the renderer draws them (components/labels.tsx). */
export const LABEL_ICONS = ['flag', 'sunrise', 'tag', 'star', 'bookmark', 'book', 'bug', 'flask', 'rocket', 'lightbulb', 'wrench', 'users', 'heart', 'shield', 'globe', 'package'] as const
export type LabelIcon = (typeof LABEL_ICONS)[number]

export interface Label {
  id: string
  name: string
  icon: LabelIcon
}

/** What the Labels dialog and menus send: a new label has no id; an id renames it or changes its icon. */
export interface LabelInput {
  id?: string
  name: string
  // Absent: chosen from the name (suggestLabelIcon).
  icon?: LabelIcon
}

export const MAX_LABEL_NAME = 30
/** One label per icon. */
export const MAX_LABELS = LABEL_ICONS.length

/** What a first run, and a computer that never had labels, starts with. */
export function defaultLabels(): Label[] {
  return [
    { id: 'lb-important', name: 'Important', icon: 'flag' },
    { id: 'lb-someday', name: 'Someday', icon: 'sunrise' }
  ]
}

export const isLabelIcon = (value: unknown): value is LabelIcon => typeof value === 'string' && (LABEL_ICONS as readonly string[]).includes(value)

export const sameLabelName = (a: string, b: string): boolean => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase()

/** The name as it is saved, or why it can't be: empty, too long, or holding a control character. */
export function checkLabelName(name: unknown): { ok: true; name: string } | { ok: false; reason: 'empty' | 'long' | 'characters' } {
  const text = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : ''
  if (!text) return { ok: false, reason: 'empty' }
  if (text.length > MAX_LABEL_NAME) return { ok: false, reason: 'long' }
  if (/[\0-\x1f\x7f]/.test(text)) return { ok: false, reason: 'characters' }
  return { ok: true, name: text }
}

// Words that say what a label is about, in the order they are tried; the first whose icon is free wins.
const HINTS: readonly (readonly [RegExp, LabelIcon])[] = [
  [/\b(important|urgent|priority|asap|critical|first)\b/i, 'flag'],
  [/\b(someday|later|maybe|eventually|backlog|parked?)\b/i, 'sunrise'],
  [/\b(docs?|documentation|guides?|readme|writing|blog)\b/i, 'book'],
  [/\b(bugs?|defects?|broken|crash(es)?|regressions?)\b/i, 'bug'],
  [/\b(tests?|testing|experiments?|spikes?|prototypes?|try(-?out)?)\b/i, 'flask'],
  [/\b(release|ship|shipping|launch|deploy(ment)?)\b/i, 'rocket'],
  [/\b(ideas?|research|explore|exploring|learn(ing)?)\b/i, 'lightbulb'],
  [/\b(fix(es)?|chores?|maintenance|refactor(ing)?|cleanup|tools?)\b/i, 'wrench'],
  [/\b(people|team|customers?|users?|hiring|review(s)?)\b/i, 'users'],
  [/\b(security|secure|privacy|auth)\b/i, 'shield'],
  [/\b(favou?rites?|best|stars?)\b/i, 'star'],
  [/\b(love|nice|polish|delight)\b/i, 'heart'],
  [/\b(web|site|website|online|i18n|translation|locali[sz]ation)\b/i, 'globe'],
  [/\b(packages?|dependenc(y|ies)|bundle|build)\b/i, 'package'],
  [/\b(reading|saved?|bookmarks?|reference)\b/i, 'bookmark']
]
const FALLBACK: readonly LabelIcon[] = ['tag', 'star', 'bookmark', 'lightbulb', 'wrench', 'users', 'heart', 'shield', 'globe', 'package', 'book', 'bug', 'flask', 'rocket', 'flag', 'sunrise']

/** The icon a new label gets from its name: the one that says what it is about when free, otherwise the first free one. */
export function suggestLabelIcon(name: string, taken: readonly LabelIcon[]): LabelIcon | undefined {
  const free = (icon: LabelIcon) => !taken.includes(icon)
  for (const [pattern, icon] of HINTS) if (pattern.test(name) && free(icon)) return icon
  return FALLBACK.find(free)
}

/** Labels as loaded or restored: entries that are malformed, repeat an id, a name or an icon, or pass the limit are dropped. */
export function parseLabels(value: unknown): Label[] {
  if (!Array.isArray(value)) return defaultLabels()
  const out: Label[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const { id, name, icon } = entry as Record<string, unknown>
    const checked = checkLabelName(name)
    if (typeof id !== 'string' || !id || id.length > 64 || !checked.ok || !isLabelIcon(icon)) continue
    if (out.length >= MAX_LABELS || out.some((l) => l.id === id || l.icon === icon || sameLabelName(l.name, checked.name))) continue
    out.push({ id, name: checked.name, icon })
  }
  return out
}

/** A workspace's labels as saved: known ids only, each once, in the order of the list. */
export function labelIdsFor(ids: unknown, labels: readonly Label[]): string[] {
  if (!Array.isArray(ids)) return []
  const wanted = new Set(ids.filter((id): id is string => typeof id === 'string'))
  return labels.filter((l) => wanted.has(l.id)).map((l) => l.id)
}

/** The labels a workspace has, in the order the person keeps the list. */
export function labelsOf(ids: readonly string[] | undefined, labels: readonly Label[]): Label[] {
  if (!ids?.length) return []
  return labels.filter((l) => ids.includes(l.id))
}

/** A label the list can't take, with the reason as the person is told it (English: it also goes to logs). */
export class LabelError extends Error {}

/**
 * The list with one label made (no `id`) or changed (name and icon): the name checked, an icon chosen from it when none is
 * given, one name and one icon per label, at most MAX_LABELS. Pure; `newId` makes the id of a new label.
 */
export function changeLabel(labels: readonly Label[], input: LabelInput, newId: () => string): { labels: Label[]; label: Label } {
  const checked = checkLabelName(input?.name)
  if (!checked.ok) throw new LabelError(checked.reason === 'empty' ? 'Give the label a name.' : checked.reason === 'long' ? `A label’s name is at most ${MAX_LABEL_NAME} characters.` : 'A label name can’t hold control characters.')
  const found = input.id ? labels.find((l) => l.id === input.id) : undefined
  if (input.id && !found) throw new LabelError('That label no longer exists.')
  if (labels.some((l) => l.id !== found?.id && sameLabelName(l.name, checked.name))) throw new LabelError(`There is already a label called “${checked.name}”.`)
  if (!found && labels.length >= MAX_LABELS) throw new LabelError(`There can be at most ${MAX_LABELS} labels.`)
  if (input.icon !== undefined && !isLabelIcon(input.icon)) throw new LabelError('Unknown label icon.')
  const others = labels.filter((l) => l.id !== found?.id)
  const icon = input.icon ?? found?.icon ?? suggestLabelIcon(checked.name, others.map((l) => l.icon))
  if (!icon || others.some((l) => l.icon === icon)) throw new LabelError('Another label already has that icon.')
  const label: Label = { id: found?.id ?? newId(), name: checked.name, icon }
  return { labels: found ? labels.map((l) => (l.id === found.id ? label : l)) : [...labels, label], label }
}

/** The list with a label moved one place up or down; unchanged at either end or for an id it doesn't have. */
export function moveLabel(labels: readonly Label[], id: string, direction: 'up' | 'down'): Label[] {
  const at = labels.findIndex((l) => l.id === id)
  const to = direction === 'up' ? at - 1 : at + 1
  if (at < 0 || to < 0 || to >= labels.length) return labels.slice()
  const next = labels.slice()
  ;[next[at], next[to]] = [next[to]!, next[at]!]
  return next
}

/** What a workspace's labels are once `id` is deleted: without it; undefined when none is left. */
export function withoutLabel(ids: readonly string[] | undefined, id: string): string[] | undefined {
  const rest = (ids ?? []).filter((x) => x !== id)
  return rest.length ? rest : undefined
}
