// The plan reader and the parsers for Shape's four files (S1; pure, no I/O). See docs/research/software-factory-impl-2.md §3.1–3.2.
//
// `planOutline` reads the owner's plan as structured markdown and never fails: whatever it can't place is reported in
// `unplaced`, and stays as raw text in its section. The plan is data. Nothing here ever acts on what it says.
// `parseFeatures`, `parseQuestions`, `parseTarget` and `parseScenarios` read what Shape and Spec write; they are tolerant
// of case, spacing, `-`/`*`, `S01` for `S1` and `[New]`, and report what they couldn't read as `problems` (a station fails
// on those) instead of throwing.
import { orderSpecProblems, type FactoryQuestion, type FactoryScenario, type ScenarioKind } from './factory'

// ---- the plan outline ----

export type PlanKind = 'users' | 'problems' | 'features' | 'outOfScope' | 'constraints' | 'success'
export const PLAN_KINDS: readonly PlanKind[] = ['users', 'problems', 'features', 'outOfScope', 'constraints', 'success']

export interface PlanItem {
  text: string
  // 0 for the list's own level, more for nested items
  depth: number
  line: number
  // A bold lead ("**Export to CSV.** …"), which names the item
  lead?: string
}
export interface PlanTable {
  header: string[]
  rows: string[][]
  line: number
}
export interface PlanSection {
  // 0 for the root (text before the first heading), else 1–6
  level: number
  title: string
  // 1-based line of the heading (0 for the root)
  line: number
  // The conventional kind of this section, or of the nearest ancestor that has one
  kind?: PlanKind
  // True when the heading itself matched (not inherited)
  own?: boolean
  // The section's own lines, without its sub-sections
  text: string
  items: PlanItem[]
  tables: PlanTable[]
  children: PlanSection[]
}
export interface PlanFeature {
  title: string
  // What to look for in spec.md and changes.md: the bold lead, or the part before a dash or colon
  name: string
  // Headings above it, joined with " > "
  path: string
  source: 'heading' | 'item' | 'row'
  line: number
}
export interface PlanOutline {
  frontMatter: Record<string, string>
  title?: string
  root: PlanSection
  // Every section, in document order, not including the root
  sections: PlanSection[]
  // Sections whose own heading matched a conventional kind
  byKind: Record<PlanKind, PlanSection[]>
  features: PlanFeature[]
  // What could not be placed: sections outside every conventional section, and front matter or fences left open
  unplaced: { where: string; text: string; line: number }[]
}

const KIND_WORDS: [PlanKind, RegExp][] = [
  ['outOfScope', /\b(out of scope|non goals?|not (in|included)|won t (have|do|build)|will not|exclusions?|excluded|later|future|not doing|deferred|descoped)\b/],
  ['success', /\b(success|how we ll know|know it works|metrics?|kpis?|goals?|objectives?|okrs?|outcomes?|measures?|acceptance criteria|definition of done)\b/],
  ['constraints', /\b(constraints?|limitations?|assumptions?|non functional|nonfunctional|nfrs?|compliance|security|privacy|performance|tech(nical)? (stack|constraints?|requirements?)|dependencies|integrations?|platforms?|budget|timeline|risks?)\b/],
  ['users', /\b(users?|people|consumers?|personas?|audience|customers?|who (is )?(it |this )?(is |s )?for|stakeholders?|roles?|actors?|target (market|group))\b/],
  ['problems', /\b(problems?|pain points?|challenges?|needs?|opportunity|background|context|why|motivation|overview|summary|vision|purpose|jobs? to be done)\b/],
  ['features', /\b(what we (want|need)|features?|functionality|functions|capabilit(y|ies)|requirements?|scope|mvp|must haves?|should haves?|user stories|stories|epics?|modules?|screens?|use cases?|deliverables?|what (it|the app|the system) (does|will do)|release 1|first version|v1|phase 1)\b/]
]

const headingWords = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/&/g, ' and ')
    .replace(/['’]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

/** Keyword table with one edit of tolerance on single words of six letters or more ("Feautres", "Constrants"). */
const TYPO_WORDS: [PlanKind, string][] = [
  ['features', 'features'],
  ['constraints', 'constraints'],
  ['problems', 'problems'],
  ['users', 'personas'],
  ['success', 'objectives']
]
function withinOne(a: string, b: string): boolean {
  if (a === b) return true
  if (a.length === b.length) {
    const at = [...a].findIndex((c, i) => c !== b[i])
    // Two letters swapped: "feautres"
    if (at >= 0 && a[at] === b[at + 1] && a[at + 1] === b[at] && a.slice(at + 2) === b.slice(at + 2)) return true
  }
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  let j = 0
  let edits = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++
      j++
      continue
    }
    if (++edits > 1) return false
    if (a.length > b.length) i++
    else if (a.length < b.length) j++
    else {
      i++
      j++
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1
}

/** The conventional kind a heading names, by fuzzy match; undefined for none. */
export function planKindOf(heading: string): PlanKind | undefined {
  const words = headingWords(heading)
  if (!words) return undefined
  // "out of scope" wins over "features"; the table is in priority order
  for (const [kind, re] of KIND_WORDS) if (re.test(words)) return kind
  for (const w of words.split(' ')) {
    if (w.length < 6) continue
    for (const [kind, word] of TYPO_WORDS) if (withinOne(w, word)) return kind
  }
  return undefined
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/
const ATX = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/
const ATX_EMPTY = /^ {0,3}(#{1,6})\s*$/
const SETEXT = /^ {0,3}(=+|-+)\s*$/
const LIST_ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/
const TABLE_RULE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/

const cleanInline = (s: string): string =>
  s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[(?: |x|X)\]\s*/, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(^|\W)[*_](\S[^*_]*)[*_](?=\W|$)/g, '$1$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()

const splitRow = (line: string): string[] => {
  let t = line.trim()
  if (t.startsWith('|')) t = t.slice(1)
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1)
  return t.split(/(?<!\\)\|/).map((c) => cleanInline(c.replace(/\\\|/g, '|')))
}
const isRow = (line: string): boolean => line.includes('|') && line.trim().length > 1

function newSection(level: number, title: string, line: number): PlanSection {
  return { level, title, line, text: '', items: [], tables: [], children: [] }
}

/** Reads the plan as data. Never throws, whatever the text is. */
export function planOutline(input: string): PlanOutline {
  const text = typeof input === 'string' ? input : ''
  const lines = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n')
  const unplaced: PlanOutline['unplaced'] = []
  const frontMatter: Record<string, string> = {}
  let start = 0

  // Front matter: `---` on the first line, key: value lines, `---` (or `...`) to close.
  if (lines[0]?.trim() === '---') {
    let end = -1
    for (let i = 1; i < Math.min(lines.length, 200); i++) {
      if (/^(---|\.\.\.)\s*$/.test(lines[i])) {
        end = i
        break
      }
    }
    if (end > 0) {
      for (let i = 1; i < end; i++) {
        const m = /^\s*([A-Za-z0-9_.-][\w .-]*?)\s*:\s*(.*)$/.exec(lines[i])
        if (m) frontMatter[m[1].trim().toLowerCase()] = m[2].trim().replace(/^(["'])(.*)\1$/, '$2')
        else if (lines[i].trim() && !/^\s*(#|-\s)/.test(lines[i])) unplaced.push({ where: 'front matter', text: lines[i].trim(), line: i + 1 })
        else if (/^\s*-\s/.test(lines[i])) unplaced.push({ where: 'front matter', text: lines[i].trim(), line: i + 1 })
      }
      start = end + 1
    }
  }

  const root = newSection(0, '', 0)
  const all: PlanSection[] = []
  const stack: PlanSection[] = [root]
  let current = root
  const body: string[] = []
  const flush = (): void => {
    current.text = body.join('\n').replace(/\n{3,}/g, '\n\n').trim()
    body.length = 0
  }
  const open = (level: number, title: string, line: number): void => {
    flush()
    const s = newSection(level, cleanInline(title), line)
    while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop()
    stack[stack.length - 1].children.push(s)
    stack.push(s)
    all.push(s)
    current = s
  }

  let fence: { marker: string; line: number } | null = null
  const rawItems: { section: PlanSection; indent: number; item: PlanItem }[] = []
  let lastItem: { item: PlanItem; indent: number } | null = null
  for (let i = start; i < lines.length; i++) {
    const line = lines[i]
    const n = i + 1
    const f = FENCE.exec(line)
    if (fence) {
      body.push(line)
      if (f && f[1][0] === fence.marker[0] && f[1].length >= fence.marker.length && /^\s{0,3}[`~]+\s*$/.test(line)) fence = null
      continue
    }
    if (f) {
      fence = { marker: f[1], line: n }
      body.push(line)
      lastItem = null
      continue
    }
    const atx = ATX.exec(line)
    const atxEmpty = !atx && ATX_EMPTY.exec(line)
    if (atx || atxEmpty) {
      open(atx ? atx[1].length : (atxEmpty as RegExpExecArray)[1].length, atx ? atx[2] : '', n)
      lastItem = null
      continue
    }
    // Setext: a plain text line underlined with === or ---
    const next = lines[i + 1]
    if (
      next !== undefined &&
      SETEXT.test(next) &&
      line.trim() &&
      !LIST_ITEM.test(line) &&
      !isRow(line) &&
      !/^\s*>/.test(line) &&
      !/^\s{4,}/.test(line) &&
      (i === start || !lines[i - 1].trim())
    ) {
      open(next.trim()[0] === '=' ? 1 : 2, line, n)
      i++
      lastItem = null
      continue
    }
    // A pipe table: a row, then a rule row
    if (isRow(line) && next !== undefined && TABLE_RULE.test(next) && next.includes('-')) {
      const header = splitRow(line)
      const rows: string[][] = []
      let j = i + 2
      while (j < lines.length && isRow(lines[j]) && lines[j].trim()) {
        rows.push(splitRow(lines[j]))
        j++
      }
      current.tables.push({ header, rows, line: n })
      for (let k = i; k < j; k++) body.push(lines[k])
      i = j - 1
      lastItem = null
      continue
    }
    const li = LIST_ITEM.exec(line)
    if (li) {
      const lead = /^(?:\*\*|__)(.{2,80}?)(?:\*\*|__)/.exec(li[3])?.[1]
      const item: PlanItem = { text: cleanInline(li[3]), depth: 0, line: n, ...(lead ? { lead: cleanInline(lead).replace(/[.:;,\s]+$/, '') } : {}) }
      rawItems.push({ section: current, indent: li[1].replace(/\t/g, '    ').length, item })
      lastItem = { item, indent: li[1].length }
      body.push(line)
      continue
    }
    if (lastItem && line.trim() && /^\s{2,}\S/.test(line) && !/^\s{4,}\S/.test(line)) {
      // A wrapped list item: indented text right under it
      lastItem.item.text = cleanInline(`${lastItem.item.text} ${line.trim()}`)
    } else if (line.trim()) {
      lastItem = null
    }
    body.push(line)
  }
  if (fence) unplaced.push({ where: 'fenced block', text: 'A fenced block was never closed; the rest of the plan is raw text inside it.', line: fence.line })
  flush()

  // List depth is relative to the shallowest item of each section
  const minIndent = new Map<PlanSection, number>()
  for (const r of rawItems) minIndent.set(r.section, Math.min(minIndent.get(r.section) ?? Infinity, r.indent))
  for (const r of rawItems) {
    r.item.depth = r.indent <= (minIndent.get(r.section) ?? 0) ? 0 : 1 + Math.floor((r.indent - (minIndent.get(r.section) ?? 0) - 1) / 4)
    r.section.items.push(r.item)
  }

  const byKind: Record<PlanKind, PlanSection[]> = { users: [], problems: [], features: [], outOfScope: [], constraints: [], success: [] }
  const hasKindBelow = (s: PlanSection): boolean => s.children.some((c) => planKindOf(c.title) !== undefined || hasKindBelow(c))
  const mark = (s: PlanSection, inherited?: PlanKind): void => {
    let own = s.level > 0 ? planKindOf(s.title) : undefined
    // A level-1 heading that holds other conventional sections is the document's title, not a section ("Plan for the first version")
    if (own && s === all.find((x) => x.level === 1) && hasKindBelow(s)) own = undefined
    // A sub-heading of "Out of scope" stays out of scope even if its own words say "features"
    const kind = inherited === 'outOfScope' ? 'outOfScope' : (own ?? inherited)
    if (kind) s.kind = kind
    if (own && kind === own) {
      s.own = true
      byKind[own].push(s)
    }
    for (const c of s.children) mark(c, kind)
  }
  mark(root)

  // The title: front matter, else the only or first level-1 heading
  const h1 = all.find((s) => s.level === 1)
  const title = frontMatter.title || h1?.title || undefined

  // Unplaced: a heading with no conventional kind, itself or inherited, that has content
  const pathOf = (s: PlanSection): string => {
    const parts: string[] = []
    const walk = (node: PlanSection, trail: string[]): boolean => {
      if (node === s) {
        parts.push(...trail, node.title)
        return true
      }
      return node.children.some((c) => walk(c, node.level > 0 ? [...trail, node.title] : trail))
    }
    walk(root, [])
    return parts.join(' > ')
  }
  for (const s of all) {
    if (s.kind) continue
    if (!s.text) continue
    unplaced.push({ where: pathOf(s), text: s.text.slice(0, 200), line: s.line })
  }
  if (root.text && all.length > 0 && !(root.text.length < 3)) unplaced.push({ where: '(before the first heading)', text: root.text.slice(0, 200), line: 1 })

  const features: PlanFeature[] = []
  const seenFeature = new Set<string>()
  const addFeature = (f: Omit<PlanFeature, 'name'> & { lead?: string }): void => {
    const key = f.title.toLowerCase()
    if (!f.title || seenFeature.has(key)) return
    seenFeature.add(key)
    const { lead, ...rest } = f
    features.push({ ...rest, name: lead || featureName(f.title) })
  }
  const collect = (s: PlanSection, trail: string[]): void => {
    const here = [...trail, s.title]
    const path = here.join(' > ')
    for (const it of s.items) if (it.depth === 0) addFeature({ title: it.text, lead: it.lead, path, source: 'item', line: it.line })
    for (const t of s.tables) {
      const col = featureColumn(t.header)
      for (const r of t.rows) addFeature({ title: r[col] ?? '', path, source: 'row', line: t.line })
    }
    for (const c of s.children) {
      if (planKindOf(c.title) === 'outOfScope' || c.kind === 'outOfScope') continue
      const group = c.items.length > 0 || c.children.length > 0 || c.tables.length > 0
      if (group) collect(c, here)
      else addFeature({ title: c.title, path, source: 'heading', line: c.line })
    }
  }
  for (const s of byKind.features) if (s.kind === 'features') collect(s, parentTrail(root, s))

  return { frontMatter, title, root, sections: all, byKind, features, unplaced }
}

function parentTrail(root: PlanSection, target: PlanSection): string[] {
  const walk = (node: PlanSection, trail: string[]): string[] | null => {
    for (const c of node.children) {
      if (c === target) return trail
      const r = walk(c, [...trail, c.title])
      if (r) return r
    }
    return null
  }
  return walk(root, []) ?? []
}

/** The column of a features table that names the feature: "Feature", "Name", "Title", else the first. */
function featureColumn(header: string[]): number {
  const i = header.findIndex((h) => /\b(feature|name|title|capability|story|requirement|item)\b/i.test(h))
  return i >= 0 ? i : 0
}

// ---- coverage: every plan feature is named in spec.md or changes.md ----

export type PlanCoverage = { heading: string; where: 'spec' | 'changes' | 'missing' }

const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'for', 'in', 'on', 'with', 'by', 'as', 'is', 'be', 'can', 'user', 'users', 'ability'])
const norm = (s: string): string =>
  ` ${s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `
const stem = (w: string): string => (w.length > 3 ? w.replace(/(ies)$/, 'y').replace(/(es|s)$/, '') : w)
const tokensOf = (s: string): string[] =>
  norm(s)
    .split(' ')
    .filter((w) => w && !STOP.has(w))
    .map(stem)

/** The name of a plan feature: the bold lead or the part before a dash or colon, else the whole text. */
export function featureName(title: string): string {
  const t = title.trim()
  const lead = /^(.{2,80}?)\s+(?:—|–|-{1,2}|:)\s+\S/.exec(t) ?? /^(.{2,60}?):\s+\S/.exec(t)
  return (lead ? lead[1] : t).replace(/[.:;]+$/, '').trim()
}

function mentions(haystack: string, name: string): boolean {
  const n = norm(name)
  if (n.trim().length < 2) return true
  if (norm(haystack).includes(n)) return true
  const want = tokensOf(name)
  if (want.length === 0) return true
  if (want.length === 1) return norm(haystack).split(' ').map(stem).includes(want[0])
  // Several words: most of them in one line (or one table row)
  for (const line of haystack.split('\n')) {
    const have = new Set(tokensOf(line))
    const hit = want.filter((w) => have.has(w)).length
    if (hit / want.length >= 0.8) return true
  }
  return false
}

export function planCoverage(outline: PlanOutline, files: { spec: string; changes: string }): PlanCoverage[] {
  return outline.features.map((f) => {
    const name = f.name
    const where = mentions(files.spec, name) ? 'spec' : mentions(files.changes, name) ? 'changes' : 'missing'
    return { heading: name, where }
  })
}

/** One problem per feature Shape dropped without a word. */
export function coverageProblems(coverage: readonly PlanCoverage[]): string[] {
  return coverage.filter((c) => c.where === 'missing').map((c) => `Shape dropped plan feature '${c.heading}' without saying why.`)
}

// ---- Shape's four files ----

const MAX_PROBLEM_TEXT = 120
const quote = (s: string): string => (s.length > MAX_PROBLEM_TEXT ? `${s.slice(0, MAX_PROBLEM_TEXT)}…` : s)
const eachLine = (text: string): string[] => (typeof text === 'string' ? text : '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n')

/** Lines outside fenced blocks, with their 1-based numbers. */
function proseLines(text: string): { line: string; n: number }[] {
  const out: { line: string; n: number }[] = []
  let fence: string | null = null
  eachLine(text).forEach((line, i) => {
    const f = FENCE.exec(line)
    if (fence) {
      if (f && f[1][0] === fence[0] && /^\s{0,3}[`~]+\s*$/.test(line)) fence = null
      return
    }
    if (f) {
      fence = f[1]
      return
    }
    out.push({ line, n: i + 1 })
  })
  return out
}

export interface ParsedScenario extends FactoryScenario {
  // The `(size: …)` clause, if the scenario asks for one; it also stays in `text`
  size?: string
}
export interface ParsedScenarios {
  scenarios: ParsedScenario[]
  problems: string[]
}

const normId = (digits: string): string => `S${Number(digits)}`
const KIND_TAG = /[[(]\s*(new|keep)\s*[\])]/i
const SCENARIO_LINE = /^\s*(?:[-*+]|\d{1,3}[.)])?\s*(?:\*\*|__)?\s*S\s*0*(\d{1,3})\s*(?:\*\*|__)?\s*(?:[:.)\-–—]\s*)?(.*)$/i

/** `- S1 [new] <scenario> (size: 10000 rows)` lines. Lines that aren't scenarios are ignored; a scenario line missing its kind is a problem. */
export function parseScenarios(text: string): ParsedScenarios {
  const scenarios: ParsedScenario[] = []
  const problems: string[] = []
  const seen = new Set<string>()
  let last: ParsedScenario | null = null
  for (const { line } of proseLines(text)) {
    if (!line.trim() || ATX.test(line)) {
      last = null
      continue
    }
    const m = SCENARIO_LINE.exec(line)
    // "S" alone as a word ("Shipping") must not match: the id needs digits, and `SCENARIO_LINE` demands them
    if (!m || !/^\s*(?:[-*+]|\d{1,3}[.)])?\s*(?:\*\*|__)?\s*S\s*0*\d/i.test(line)) {
      // A wrapped continuation of the last scenario
      if (last && /^\s{2,}\S/.test(line) && !LIST_ITEM.test(line)) last.text = `${last.text} ${cleanInline(line)}`.trim()
      continue
    }
    const id = normId(m[1])
    let rest = m[2]
    const tag = KIND_TAG.exec(rest) ?? /^\s*(new|keep)\b\s*[:\-–—]?\s*/i.exec(rest)
    if (!tag) {
      problems.push(`Scenario ${id} has no [new] or [keep] tag: "${quote(cleanInline(rest))}".`)
      last = null
      continue
    }
    const kind = tag[1].toLowerCase() as ScenarioKind
    rest = rest.replace(tag[0], ' ')
    const body = cleanInline(rest).replace(/^[:\-–—.\s]+/, '')
    if (seen.has(id)) {
      problems.push(`Scenario id ${id} is used twice.`)
      last = null
      continue
    }
    seen.add(id)
    const size = /\(\s*size\s*[:=]\s*([^)]+?)\s*\)/i.exec(body)?.[1]
    last = { id, kind, text: body, ...(size ? { size } : {}) }
    scenarios.push(last)
  }
  return { scenarios, problems }
}

export interface ParsedOrder {
  // The number in the heading ("WO-3" is 3); orders are also read in the order they appear
  seq: number
  title: string
  // Package specs Spec may add, like `zod@^4.1.0` (D33)
  dependencies: string[]
  scenarios: ParsedScenario[]
  problems: string[]
  // An adopted repository's orders only, and left out when absent: the paths it may change, its release note and the
  // work order (by WO number) that must merge first.
  paths?: string[]
  releaseNote?: string[]
  dependsOn?: number[]
}
export interface ParsedFeatures {
  orders: ParsedOrder[]
  problems: string[]
  // Not problems: Shape was asked for 5–10 orders
  warnings: string[]
}

const WO_HEADING = /^ {0,3}#{1,6}\s*(?:\*\*|__)?\s*(?:WO|work[\s-]*orders?)[\s\-_#]*0*(\d{1,3})\s*(?:\*\*|__)?\s*(?:[:.)\-–—]\s*)?(.*?)(?:\s+#+)?\s*$/i
const DEPENDENCIES = /^\s*(?:[-*+]\s*)?(?:\*\*|__)?\s*dependenc(?:y|ies)\s*(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.*)$/i
const PACKAGE_SPEC = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:@[^\s,]+)?$/i

const EXTRA_LINE = /^\s*(?:[-*+]\s*)?(?:\*\*|__)?\s*(paths|release note|depends on)\s*(?:\*\*|__)?\s*:(?:\*\*|__)?\s*(.*)$/i
const PATH_GLOB = /^(?![/\\])(?![A-Za-z]:)(?!(.*\/)?\.\.(\/|$))[^\s,]+$/

function repoLines(lines: readonly string[], label: string, problems: string[]): Pick<ParsedOrder, 'paths' | 'releaseNote' | 'dependsOn'> {
  const out: Pick<ParsedOrder, 'paths' | 'releaseNote' | 'dependsOn'> = {}
  for (const line of lines) {
    const m = EXTRA_LINE.exec(line)
    if (!m) continue
    const key = m[1].toLowerCase()
    // Markdown isn't stripped from paths: `**` is part of a glob.
    const value = key === 'paths' ? m[2].trim() : cleanInline(m[2])
    if (!value || /^(none|n\/a|-|—|–)\.?$/i.test(value)) continue
    if (key === 'paths') {
      for (const raw of value.split(',')) {
        const glob = raw.trim().replace(/^`+|`+$/g, '')
        if (!glob) continue
        if (PATH_GLOB.test(glob)) out.paths = [...(out.paths ?? []), glob]
        else problems.push(`${label}: "${quote(glob)}" is not a path or glob inside the repository.`)
      }
    } else if (key === 'release note') out.releaseNote = [...(out.releaseNote ?? []), value]
    else {
      for (const [, n] of value.matchAll(/WO[\s_-]*0*(\d{1,3})/gi)) out.dependsOn = [...(out.dependsOn ?? []), Number(n)]
    }
  }
  return out
}

export function parseFeatures(text: string): ParsedFeatures {
  const problems: string[] = []
  const warnings: string[] = []
  const blocks: { seq: number; title: string; lines: string[]; n: number }[] = []
  let cur: (typeof blocks)[number] | null = null
  for (const { line, n } of proseLines(text)) {
    const h = WO_HEADING.exec(line)
    if (h) {
      cur = { seq: Number(h[1]), title: cleanInline(h[2]), lines: [], n }
      blocks.push(cur)
    } else if (ATX.test(line) && cur) {
      // Any other heading ends the work order's body
      cur = null
    } else if (cur) cur.lines.push(line)
  }
  if (blocks.length === 0) problems.push('features.md has no work orders: each starts with a "## WO-1: <title>" heading.')
  const orders: ParsedOrder[] = []
  const seqs = new Set<number>()
  let previous = 0
  for (const b of blocks) {
    const op: string[] = []
    const label = `WO-${b.seq}`
    if (!b.title) op.push(`${label} has no title.`)
    if (seqs.has(b.seq)) op.push(`${label} is numbered twice.`)
    else if (b.seq < previous) op.push(`${label} comes after WO-${previous}: work orders must be in order.`)
    seqs.add(b.seq)
    previous = Math.max(previous, b.seq)
    const dependencies: string[] = []
    for (const line of b.lines) {
      const d = DEPENDENCIES.exec(line)
      if (!d) continue
      const value = cleanInline(d[1])
      if (!value || /^(none|n\/a|no|-|—|–)\.?$/i.test(value)) continue
      for (const raw of value.split(/[,;]|\s+and\s+|\s{2,}/)) {
        const spec = raw.trim().replace(/^`|`$/g, '').replace(/\.$/, '')
        if (!spec) continue
        if (PACKAGE_SPEC.test(spec)) dependencies.push(spec)
        else op.push(`${label}: dependency "${quote(spec)}" is not a package name like zod@^4.1.0.`)
      }
    }
    const extra = repoLines(b.lines, label, op)
    // Not scenarios' wrapped lines: the three lines are read on their own.
    const parsed = parseScenarios(b.lines.filter((l) => !EXTRA_LINE.test(l)).join('\n'))
    for (const p of parsed.problems) op.push(`${label}: ${p}`)
    const order: ParsedOrder = { seq: b.seq, title: b.title, dependencies: [...new Set(dependencies)], scenarios: parsed.scenarios, problems: op, ...extra }
    if (b.title) {
      for (const p of orderSpecProblems({ title: b.title, scenarios: parsed.scenarios })) op.push(`${label}: ${p}`)
    }
    orders.push(order)
  }
  for (const o of orders) problems.push(...o.problems)
  if (orders.length > 0 && (orders.length < 5 || orders.length > 10)) warnings.push(`features.md has ${orders.length} work orders; 5 to 10 were asked for.`)
  return { orders, problems, warnings }
}

export type FactoryTargetChoice = 'web' | 'electron' | 'api'
export interface ParsedTarget {
  target?: FactoryTargetChoice
  // Everything after the Target line: the reasons and what the target needs
  notes: string
  problems: string[]
}
const TARGET_LINE = /^\s*(?:[-*+>]\s*)*(?:#{1,6}\s*)?(?:\*\*|__)?\s*target\s*(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.*)$/i

/** `Target: web|electron|api`, the first such line. Anything after it is the reasons and the needs. */
export function parseTarget(text: string): ParsedTarget {
  const all = proseLines(text)
  const at = all.findIndex(({ line }) => TARGET_LINE.test(line))
  if (at < 0) return { notes: all.map((l) => l.line).join('\n').trim(), problems: ['target.md has no "Target: web", "Target: electron" or "Target: api" line.'] }
  const value = cleanInline(TARGET_LINE.exec(all[at].line)![1]).toLowerCase()
  const found = new Set<FactoryTargetChoice>()
  for (const w of value.split(/[^a-z]+/)) {
    if (w === 'web' || w === 'website' || w === 'webapp') found.add('web')
    else if (w === 'electron' || w === 'desktop') found.add('electron')
    else if (w === 'api' || w === 'backend' || w === 'rest' || w === 'service') found.add('api')
  }
  const notes = all
    .filter((_, i) => i !== at)
    .map((l) => l.line)
    .join('\n')
    .trim()
  // "web|electron|api" copied from the template, or two named at once: not an answer
  if (found.size !== 1 || /[|/]/.test(value)) {
    return { notes, problems: [`target.md names ${found.size === 0 ? 'no target' : 'more than one target'} ("${quote(value)}"); it must be exactly one of web, electron or api.`] }
  }
  return { target: [...found][0], notes, problems: [] }
}

export interface ParsedQuestion extends FactoryQuestion {
  options?: string[]
  why?: string
}
export interface ParsedQuestions {
  questions: ParsedQuestion[]
  // `Estimate:` anywhere in the file: model calls, or dollars as cents
  estimate?: { turns?: number; cents?: number }
  problems: string[]
}

const Q_START = /^\s*(?:[-*+]\s+)?(?:#{1,6}\s*)?(?:\*\*|__)?\s*(?:Q|question)\s*0*(\d{1,3})\s*(?:\*\*|__)?\s*(?:[:.)\-–—]\s*)?(?:\*\*|__)?\s*(.*)$/i
const Q_FIELD = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?\s*(recommended(?:\s+answer)?|options?|why|estimate)\s*(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.*)$/i
const QUESTIONS_HEADING = /^ {0,3}#{1,6}\s*(?:open\s+)?questions?\b/i

/** The `Estimate:` value: "400 turns", "~1,200 turns", "$12–$20" (the upper end is used, so the budget isn't undershot). */
export function parseEstimate(value: string): { turns?: number; cents?: number } | undefined {
  const v = value.replace(/,/g, '').replace(/\*\*|__|`/g, '')
  const out: { turns?: number; cents?: number } = {}
  const money = [...v.matchAll(/\$\s*(\d+(?:\.\d+)?)\s*([kK])?/g)].map((m) => Number(m[1]) * (m[2] ? 1000 : 1))
  if (money.length > 0) out.cents = Math.round(Math.max(...money) * 100)
  const turns = /(\d+(?:\.\d+)?)\s*([kK])?\s*(?:[-–—]|to)?\s*(\d+(?:\.\d+)?)?\s*([kK])?\s*(?:model\s+calls?|turns?|calls?)\b/i.exec(v)
  if (turns) {
    const a = Number(turns[1]) * (turns[2] ? 1000 : 1)
    const b = turns[3] ? Number(turns[3]) * ((turns[4] ?? turns[2]) ? 1000 : 1) : a
    out.turns = Math.round(Math.max(a, b))
  }
  return out.turns !== undefined || out.cents !== undefined ? out : undefined
}

/** `### Q1: <question>` with Recommended, Options, Why and Estimate lines. Every question needs a recommended answer. */
export function parseQuestions(text: string): ParsedQuestions {
  const problems: string[] = []
  const questions: ParsedQuestion[] = []
  let estimate: ParsedQuestions['estimate']
  let inQuestions = false
  let level = 0
  type Field = 'text' | 'recommended' | 'options' | 'why'
  let q: { id: string; text: string; recommended: string; options: string; why: string; seen: Set<Field> } | null = null
  let field: Field = 'text'
  const ids = new Set<string>()
  const close = (): void => {
    if (!q) return
    const id = q.id
    const t = cleanInline(q.text)
    const rec = cleanInline(q.recommended)
    if (!t) problems.push(`Question ${id} has no text.`)
    if (!rec) problems.push(`Question ${id} has no "Recommended:" answer.`)
    const options = q.options
      ? q.options
          .split(/\s*\|\s*|\s*;\s*|\s+\/\s+/)
          .map((o) => cleanInline(o))
          .filter(Boolean)
      : []
    questions.push({ id, text: t, recommended: rec, ...(options.length ? { options } : {}), ...(q.why.trim() ? { why: cleanInline(q.why) } : {}) })
    q = null
  }
  for (const { line } of proseLines(text)) {
    const h = ATX.exec(line)
    if (h) {
      const isQ = Q_START.test(line)
      if (!isQ) {
        const lv = h[1].length
        if (QUESTIONS_HEADING.test(line)) {
          close()
          inQuestions = true
          level = lv
        } else if (inQuestions && lv <= level) {
          close()
          inQuestions = false
        } else if (q) {
          // A sub-heading inside a question: the question is done
          close()
        }
        continue
      }
    }
    const f = Q_FIELD.exec(line)
    const est = f && /^estimate$/i.test(f[1]) ? f[2] : (/^\s*(?:[-*+]\s+)?(?:\*\*|__)?\s*estimate\b[^:\n]{0,20}:/i.exec(line) ? line.slice(line.indexOf(':') + 1) : undefined)
    if (est !== undefined) {
      const e = parseEstimate(est)
      if (e && !estimate) estimate = e
      else if (!e && !estimate && est.trim()) problems.push(`The estimate "${quote(cleanInline(est))}" has no number of turns or dollars.`)
      continue
    }
    const start = (h || inQuestions) && !f ? Q_START.exec(line) : null
    if (start) {
      close()
      const id = `Q${Number(start[1])}`
      if (ids.has(id)) problems.push(`Question id ${id} is used twice.`)
      ids.add(id)
      q = { id, text: start[2], recommended: '', options: '', why: '', seen: new Set() }
      field = 'text'
      continue
    }
    if (!q) continue
    if (f) {
      const name = f[1].toLowerCase()
      field = name.startsWith('recommended') ? 'recommended' : name.startsWith('option') ? 'options' : 'why'
      if (q.seen.has(field) && field === 'recommended') problems.push(`Question ${q.id} has two "Recommended:" lines.`)
      q.seen.add(field)
      q[field] = f[2]
      continue
    }
    if (!line.trim()) continue
    // A wrapped line (or a list item under Options:) belongs to the field above
    const extra = line.trim().replace(/^[-*+]\s+/, '')
    q[field] = `${q[field]}${field === 'options' && LIST_ITEM.test(line) ? ' | ' : ' '}${extra}`
  }
  close()
  // Questions can't be opened without ids when the file only numbers them in a list under "## Questions"; say so.
  if (questions.length === 0 && inQuestions) problems.push('"## Questions" has no "### Q1: <question>" entries.')
  return { questions, estimate, problems }
}

/** Where the files can be told apart, as they are written to `factory/`. */
export const SHAPE_FILES = ['spec', 'features', 'target', 'changes'] as const
export type ShapeFileKey = (typeof SHAPE_FILES)[number]
export interface ParsedShape {
  features: ParsedFeatures
  target: ParsedTarget
  questions: ParsedQuestions
  problems: string[]
}

/** All of Shape's files at once; `problems` is every file's problems, each saying which file. */
export function parseShape(files: Record<ShapeFileKey, string>): ParsedShape {
  const features = parseFeatures(files.features ?? '')
  const target = parseTarget(files.target ?? '')
  const questions = parseQuestions(files.changes ?? '')
  const problems = [
    ...features.problems.map((p) => `features.md: ${p}`),
    ...target.problems.map((p) => `target.md: ${p}`),
    ...questions.problems.map((p) => `changes.md: ${p}`)
  ]
  if (!(files.spec ?? '').trim()) problems.push('spec.md is empty.')
  return { features, target, questions, problems }
}
