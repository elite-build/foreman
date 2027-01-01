// M4: what is typed in a chat's composer, kept in localStorage so it survives a restart. One map for every chat,
// the most recently typed first, capped so closed chats don't grow it for ever.
const KEY = 'foreman.composerDrafts'
const MAX = 50

function readAll(): [string, string][] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown
    return Array.isArray(raw) ? raw.filter((e): e is [string, string] => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string') : []
  } catch {
    return []
  }
}

/** The draft kept for this chat, or ''. */
export function readDraft(sessionId: string): string {
  return readAll().find(([id]) => id === sessionId)?.[1] ?? ''
}

/** Keep (or, with no text, forget) this chat's draft. */
export function writeDraft(sessionId: string, text: string): void {
  const rest = readAll().filter(([id]) => id !== sessionId)
  const next = text.trim() ? [[sessionId, text] as [string, string], ...rest].slice(0, MAX) : rest
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Storage full or unavailable: the draft still lives in the box until the app closes.
  }
}
