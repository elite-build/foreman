// Text an adopted repository's stations read or are told (docs/research/software-factory-adopt.md §2.4, D48, D49): the guide
// sections of the base commit, the tree's outline, the request's sentences and an agent's "stop and ask" block. Pure.

export const MAX_GUIDE_BYTES = 200 * 1024
const MAX_ONE_GUIDE = 80 * 1024

/** `path` or `path#Heading`. */
export function guideRef(ref: string): { file: string; heading?: string } {
  const at = ref.indexOf('#')
  return at < 0 ? { file: ref } : { file: ref.slice(0, at), heading: ref.slice(at + 1) }
}

/** One section of a markdown file, with its sub-sections, or undefined when it has no such heading. */
export function markdownSection(text: string, heading: string): string | undefined {
  const lines = text.split(/\r?\n/)
  const want = heading.trim().toLowerCase()
  let level = 0
  let fence = false
  const out: string[] = []
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    const h = fence ? null : /^(#{1,6})\s+(.*?)\s*#*$/.exec(line)
    if (level) {
      if (h && h[1].length <= level) break
      out.push(line)
    } else if (h && h[2].trim().toLowerCase() === want) {
      level = h[1].length
      out.push(line)
    }
  }
  return level ? out.join('\n') : undefined
}

/** The guides as labelled blocks, cut to their caps; a missing file or heading is said, not skipped silently. */
export function guideBlocks(refs: readonly string[], read: (file: string) => string | undefined): { label: string; text: string }[] {
  let left = MAX_GUIDE_BYTES
  return refs.map((ref) => {
    const { file, heading } = guideRef(ref)
    const whole = read(file)
    const part = whole === undefined || heading === undefined ? whole : markdownSection(whole, heading)
    let text = part ?? '(not found on the base branch)'
    const cap = Math.min(MAX_ONE_GUIDE, left)
    if (text.length > cap) text = `${text.slice(0, cap)}\n(cut: the guide is longer)`
    left = Math.max(0, left - text.length)
    return { label: ref, text }
  })
}

/** The top two levels of the tree, with how many files each holds. */
export function treeOutline(paths: readonly string[]): string {
  const counts = new Map<string, number>()
  for (const p of paths) {
    const parts = p.split('/')
    const key = parts.length === 1 ? parts[0] : parts.length === 2 ? `${parts[0]}/` : `${parts[0]}/${parts[1]}/`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, n]) => (k.endsWith('/') ? `${k} (${n} files)` : k))
    .join('\n')
}

const flat = (s: string): string => s.toLowerCase().replace(/[*_`>#"“”‘’']/g, '').replace(/\s+/g, ' ').trim()

/** The request's sentences that none of the given texts quotes (Shape's coverage rule for a short request). */
export function missingSentences(request: string, texts: readonly string[]): string[] {
  const sentences = request
    .split(/(?<=[.!?])\s+|\n{2,}|\n(?=\s*[-*+]\s)/)
    .map((s) => s.replace(/^\s*(?:#+|[-*+]|\d+[.)])\s*/, '').trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s))
  const all = flat(texts.join('\n'))
  return sentences.filter((s) => !all.includes(flat(s).replace(/[.!?]+$/, '')))
}

export interface StopBlock {
  why: string
  ask: string
}

/** The fenced `{ "stop": { "why", "ask" } }` an agent ends with when a person must decide (D49). The last one counts. */
export function stopBlock(finalText: string): StopBlock | undefined {
  const fences = [...finalText.matchAll(/^[ \t]*```[\w-]*[ \t]*\r?\n([\s\S]*?)^[ \t]*```[ \t]*$/gm)].reverse()
  for (const [, body] of fences) {
    try {
      const stop = (JSON.parse(body) as { stop?: { why?: unknown; ask?: unknown } }).stop
      if (stop && typeof stop.why === 'string' && typeof stop.ask === 'string' && stop.why.trim() && stop.ask.trim()) {
        return { why: stop.why.trim().slice(0, 2000), ask: stop.ask.trim().slice(0, 2000) }
      }
    } catch {
      // Not the block.
    }
  }
  return undefined
}
