import { randomBytes } from 'node:crypto'
import { cutResult, cutResultGone, readCutSlice } from '../shared/cutResults'

/** At most this many characters are kept for one chat, and for all chats together; the oldest results go first. */
const CHAT_CHARS = 4_000_000
const ALL_CHARS = 16_000_000

interface Kept { sessionId: string; text: string }

/**
 * The whole text of results Foreman's tools cut (shared/cutResults.ts), each kept for the chat it was given in, in
 * memory only: a restart loses them, and read_cut_result then says to call the tool again. An id is random, so one
 * kept before a restart never names a later result.
 */
export class CutResults {
  private kept = new Map<string, Kept>()

  /** What the agent is given for `text` in `sessionId`'s chat: `text` itself, or its start and end with a note. */
  give(sessionId: string, text: string): string {
    const id = `cut-${randomBytes(4).toString('hex')}`
    const given = cutResult(text, id)
    if (given === text) return text
    this.kept.set(id, { sessionId, text })
    this.trim(sessionId)
    return given
  }

  read(sessionId: string, args: { id: string; offset?: number; length?: number }): { text: string; isError?: boolean } {
    const kept = this.kept.get(args.id)
    if (!kept || kept.sessionId !== sessionId) return { text: cutResultGone(args.id), isError: true }
    return { text: readCutSlice(kept.text, args.id, args.offset, args.length) }
  }

  private trim(sessionId: string): void {
    let chat = 0
    let all = 0
    // Newest first, so the newest results stay.
    for (const [id, k] of [...this.kept].reverse()) {
      const mine = k.sessionId === sessionId
      if (all + k.text.length > ALL_CHARS || (mine && chat + k.text.length > CHAT_CHARS)) {
        this.kept.delete(id)
        continue
      }
      all += k.text.length
      if (mine) chat += k.text.length
    }
  }
}
