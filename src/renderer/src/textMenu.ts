// The text right-click menu's pure parts (TextContextMenu draws it): what an item puts in a field or sends on.

/** Selected words as Markdown code: inline backticks on one line (longer ones when the words hold a backtick), a fence for several lines. */
export function formatAsCode(text: string): string {
  if (text.includes('\n')) {
    const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length))
    const fence = '`'.repeat(longest + 1)
    return `${fence}\n${text.replace(/\n$/, '')}\n${fence}`
  }
  const runs = [...text.matchAll(/`+/g)].map((m) => m[0].length)
  if (!runs.length) return `\`${text}\``
  const ticks = '`'.repeat(Math.max(...runs) + 1)
  return `${ticks} ${text} ${ticks}`
}

/** Each line of `text` with Markdown's "> " in front. */
export function quoteLines(text: string): string {
  return text
    .replace(/\s+$/, '')
    .split(/\r?\n/)
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n')
}

/**
 * The selection in a Markdown field as a quote: a quote has to start on its own line and end one, so a line break goes
 * in before it when text comes before it on that line, and after it when text follows on the same line.
 */
export function formatAsQuote(before: string, selected: string, after: string): string {
  const lead = before && !before.endsWith('\n') ? '\n' : ''
  const trail = after && !after.startsWith('\n') ? '\n' : ''
  return `${lead}${quoteLines(selected)}${trail}`
}

/** Text for a one-line field (Ask Foreman, the find bar): whitespace runs collapsed, cut at `max` characters with an ellipsis. */
export function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}
