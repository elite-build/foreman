// A small Markdown reader for what agents write: headings, paragraphs, lists (nested, numbered, tasks), code blocks,
// quotes, rules and tables, with bold, italic, struck, code and links inline. Pure, so the phone needs no library for it.
// It never fails: anything it doesn't know stays as the text it was.

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] }
  | { type: 'strike'; children: Inline[] }
  | { type: 'code'; text: string }
  | { type: 'link'; url: string; children: Inline[] }
  | { type: 'break' }

export interface ListItem {
  /** null when the item isn't a task; else whether it is ticked. */
  checked: boolean | null
  blocks: Block[]
}

export type Block =
  | { type: 'heading'; level: number; content: Inline[] }
  | { type: 'paragraph'; content: Inline[] }
  | { type: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'quote'; blocks: Block[] }
  | { type: 'rule' }
  | { type: 'table'; align: Array<'left' | 'center' | 'right'>; header: Inline[][]; rows: Inline[][][] }

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/
const BULLET = /^(\s*)([-*+])\s+(.*)$/
const ORDERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/
const QUOTE = /^ {0,3}>\s?(.*)$/
const TABLE_DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
/** Marks a hard line break inside a paragraph between joining its lines and reading them inline. */
const BREAK = '\u0000'

function blank(line: string): boolean {
  return line.trim() === ''
}

function indentOf(line: string): number {
  let n = 0
  for (const ch of line) {
    if (ch === ' ') n += 1
    else if (ch === '\t') n += 4
    else break
  }
  return n
}

/** Takes up to `n` columns of indent off a line (a tab counts as four). */
function dedent(line: string, n: number): string {
  let cols = 0
  let i = 0
  while (i < line.length && cols < n) {
    if (line[i] === ' ') cols += 1
    else if (line[i] === '\t') cols += 4
    else break
    i += 1
  }
  return line.slice(i)
}

function splitRow(line: string): string[] {
  let row = line.trim()
  if (row.startsWith('|')) row = row.slice(1)
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1)
  const cells: string[] = []
  let cell = ''
  let ticks = false
  for (let i = 0; i < row.length; i++) {
    const ch = row[i]
    if (ch === '\\' && row[i + 1] === '|') { cell += '|'; i++; continue }
    if (ch === '`') ticks = !ticks
    if (ch === '|' && !ticks) { cells.push(cell.trim()); cell = ''; continue }
    cell += ch
  }
  cells.push(cell.trim())
  return cells
}

function isTableStart(lines: string[], i: number): boolean {
  const next = lines[i + 1]
  return lines[i].includes('|') && next !== undefined && next.includes('-') && TABLE_DIVIDER.test(next)
}

/** Whether a line starts a block other than a paragraph, so a paragraph ends before it. */
function startsBlock(line: string): boolean {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || BULLET.test(line) || ORDERED.test(line)
}

export function parseMarkdown(source: string): Block[] {
  return parseBlocks(source.replace(/\r\n?/g, '\n').replaceAll(BREAK, '').split('\n'))
}

function parseBlocks(lines: string[]): Block[] {
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (blank(line)) { i++; continue }

    const fence = FENCE.exec(line)
    if (fence) {
      const mark = fence[1]
      const closing = new RegExp(`^ {0,3}${mark[0] === '`' ? '`' : '~'}{${mark.length},}\\s*$`)
      const indent = indentOf(line)
      const body: string[] = []
      i++
      while (i < lines.length && !closing.test(lines[i])) {
        body.push(dedent(lines[i], indent))
        i++
      }
      i++ // the closing fence, or past the end while the agent is still writing
      blocks.push({ type: 'code', lang: fence[2] ?? '', text: body.join('\n') })
      continue
    }

    const heading = HEADING.exec(line)
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, content: parseInline(heading[2] ?? '') })
      i++
      continue
    }

    if (RULE.test(line)) {
      blocks.push({ type: 'rule' })
      i++
      continue
    }

    if (QUOTE.test(line)) {
      const inner: string[] = []
      while (i < lines.length && !blank(lines[i])) {
        const quoted = QUOTE.exec(lines[i])
        inner.push(quoted ? quoted[1] : lines[i])
        i++
      }
      blocks.push({ type: 'quote', blocks: parseBlocks(inner) })
      continue
    }

    if (BULLET.test(line) || ORDERED.test(line)) {
      const parsed = parseList(lines, i)
      blocks.push(parsed.block)
      i = parsed.next
      continue
    }

    if (isTableStart(lines, i)) {
      const header = splitRow(line)
      const align = splitRow(lines[i + 1]).map((cell): 'left' | 'center' | 'right' => {
        if (cell.startsWith(':') && cell.endsWith(':')) return 'center'
        if (cell.endsWith(':')) return 'right'
        return 'left'
      })
      i += 2
      const rows: Inline[][][] = []
      while (i < lines.length && !blank(lines[i]) && lines[i].includes('|')) {
        const cells = splitRow(lines[i])
        rows.push(header.map((_, c) => parseInline(cells[c] ?? '')))
        i++
      }
      blocks.push({ type: 'table', align: header.map((_, c) => align[c] ?? 'left'), header: header.map((cell) => parseInline(cell)), rows })
      continue
    }

    const para: string[] = []
    while (i < lines.length && !blank(lines[i]) && (para.length === 0 || (!startsBlock(lines[i]) && !isTableStart(lines, i)))) {
      para.push(lines[i])
      i++
    }
    blocks.push({ type: 'paragraph', content: parseInline(joinLines(para)) })
  }
  return blocks
}

/** A paragraph's lines as one: two trailing spaces or a backslash keep the line break, else it is a space. */
function joinLines(lines: string[]): string {
  return lines.map((l, n) => {
    const trimmed = l.trim()
    if (n === lines.length - 1) return trimmed
    if (/ {2,}$/.test(l)) return `${trimmed}${BREAK}`
    if (trimmed.endsWith('\\')) return `${trimmed.slice(0, -1)}${BREAK}`
    return `${trimmed} `
  }).join('')
}

function parseList(lines: string[], from: number): { block: Block; next: number } {
  const ordered = !BULLET.test(lines[from])
  const marker = ordered ? ORDERED : BULLET
  const head = marker.exec(lines[from])!
  const base = head[1].length
  const start = ordered ? Number(head[2]) : 1
  const sibling = (line: string): RegExpExecArray | null => {
    const m = marker.exec(line)
    return m && m[1].length >= base && m[1].length <= base + 1 ? m : null
  }
  const items: ListItem[] = []
  let current: string[] | null = null
  let contentIndent = 0
  const close = () => {
    if (!current) return
    let checked: boolean | null = null
    const task = /^\[([ xX])\]\s+/.exec(current[0] ?? '')
    if (task) {
      checked = task[1] !== ' '
      current[0] = current[0].slice(task[0].length)
    }
    items.push({ checked, blocks: parseBlocks(current) })
    current = null
  }

  let i = from
  while (i < lines.length) {
    const line = lines[i]
    const item = sibling(line)
    if (item) {
      close()
      current = [item[3]]
      contentIndent = item[1].length + item[2].length + 1
      i++
      continue
    }
    if (blank(line)) {
      // A blank line ends the list unless what follows carries on an item (indented) or is another of its items.
      const next = lines[i + 1]
      if (next !== undefined && current && (sibling(next) || indentOf(next) > base)) {
        current.push('')
        i++
        continue
      }
      break
    }
    if (current && indentOf(line) > base) {
      current.push(dedent(line, Math.min(indentOf(line), contentIndent)))
      i++
      continue
    }
    // An unindented line straight after an item's text carries it on (a lazy line), unless it starts a block.
    if (current && current[current.length - 1] !== '' && !startsBlock(line)) {
      current.push(line.trim())
      i++
      continue
    }
    break
  }
  close()
  return { block: { type: 'list', ordered, start, items }, next: i }
}

// Inline

const ESCAPABLE = '\\`*_{}[]()#+-.!|~<>'

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{L}\p{N}]/u.test(ch)
}

function backtickRun(text: string, at: number): string {
  let end = at
  while (text[end] === '`') end++
  return text.slice(at, end)
}

function findClosing(text: string, from: number, delim: string): number {
  let i = from
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\') { i += 2; continue }
    if (ch === '`') {
      const run = backtickRun(text, i)
      const end = text.indexOf(run, i + run.length)
      i = end === -1 ? i + run.length : end + run.length
      continue
    }
    if (text.startsWith(delim, i) && i > from && !/\s/.test(text[i - 1])) {
      // A single * or _ isn't closed by the first of a double one; a closing _ can't sit inside a word.
      if (delim.length === 1 && text[i + 1] === delim) { i += 2; continue }
      if (delim[0] === '_' && isWordChar(text[i + delim.length])) { i++; continue }
      return i
    }
    i++
  }
  return -1
}

function findBracketEnd(text: string, from: number): number {
  let depth = 0
  for (let i = from; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') { i++; continue }
    if (ch === '[') depth++
    else if (ch === ']') { depth--; if (depth === 0) return i }
  }
  return -1
}

export function parseInline(text: string): Inline[] {
  const out: Inline[] = []
  let buffer = ''
  const flush = () => {
    if (buffer) { out.push({ type: 'text', text: buffer }); buffer = '' }
  }
  let i = 0
  while (i < text.length) {
    const ch = text[i]

    if (ch === BREAK) { flush(); out.push({ type: 'break' }); i++; continue }

    if (ch === '\\' && i + 1 < text.length && ESCAPABLE.includes(text[i + 1])) {
      buffer += text[i + 1]
      i += 2
      continue
    }

    if (ch === '`') {
      const run = backtickRun(text, i)
      const end = text.indexOf(run, i + run.length)
      if (end !== -1) {
        flush()
        let code = text.slice(i + run.length, end)
        if (code.length > 1 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1)
        out.push({ type: 'code', text: code })
        i = end + run.length
        continue
      }
      buffer += run
      i += run.length
      continue
    }

    if (ch === '[') {
      const close = findBracketEnd(text, i)
      if (close !== -1 && text[close + 1] === '(') {
        const end = text.indexOf(')', close + 2)
        if (end !== -1) {
          const url = text.slice(close + 2, end).trim().split(/\s+/)[0].replace(/^<|>$/g, '')
          flush()
          out.push({ type: 'link', url, children: parseInline(text.slice(i + 1, close)) })
          i = end + 1
          continue
        }
      }
    }

    if (ch === '<') {
      const auto = /^<(https?:\/\/[^\s>]+)>/.exec(text.slice(i))
      if (auto) {
        flush()
        out.push({ type: 'link', url: auto[1], children: [{ type: 'text', text: auto[1] }] })
        i += auto[0].length
        continue
      }
    }

    if ((ch === 'h' || ch === 'w') && !isWordChar(text[i - 1])) {
      const bare = /^(?:https?:\/\/|www\.)[^\s<]+/.exec(text.slice(i))
      if (bare) {
        // Trailing punctuation belongs to the sentence, not the address; so does a ) that opened before it.
        let url = bare[0].replace(/[.,:;!?'"*_]+$/, '')
        if (url.endsWith(')') && (url.match(/\(/g) ?? []).length < (url.match(/\)/g) ?? []).length) url = url.slice(0, -1)
        flush()
        out.push({ type: 'link', url: url.startsWith('www.') ? `https://${url}` : url, children: [{ type: 'text', text: url }] })
        i += url.length
        continue
      }
    }

    if (ch === '~' && text[i + 1] === '~') {
      const end = findClosing(text, i + 2, '~~')
      if (end !== -1) {
        flush()
        out.push({ type: 'strike', children: parseInline(text.slice(i + 2, end)) })
        i = end + 2
        continue
      }
    }

    if (ch === '*' || ch === '_') {
      const delim = text[i + 1] === ch ? ch + ch : ch
      const opens = !/\s/.test(text[i + delim.length] ?? ' ') && (ch === '*' || !isWordChar(text[i - 1]))
      if (opens) {
        const end = findClosing(text, i + delim.length, delim)
        if (end !== -1) {
          flush()
          const children = parseInline(text.slice(i + delim.length, end))
          out.push(delim.length === 2 ? { type: 'strong', children } : { type: 'em', children })
          i = end + delim.length
          continue
        }
      }
      buffer += delim
      i += delim.length
      continue
    }

    buffer += ch
    i++
  }
  flush()
  return out
}

/** The words of some inline content without its marks, for measuring a table's columns. */
export function plainText(content: Inline[]): string {
  return content.map((node) => {
    switch (node.type) {
      case 'text':
      case 'code': return node.text
      case 'break': return ' '
      default: return plainText(node.children)
    }
  }).join('')
}
