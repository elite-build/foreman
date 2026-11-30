// The state each window is sent: the whole snapshot the first time, then what changed since the one before it
// (shared/statePatch.ts). Each is numbered, and a patch names the one it applies to; a window holding another (it
// reloaded, or asked for the whole snapshot itself) asks again, and is sent the whole next time. Only the windows':
// the phone, a browser and the CLI hear the full events as before.
import { diffState, type StateShadow } from '../shared/statePatch'
import type { MainEvent } from '../shared/types'
import { perf } from './perf'

export class WindowStates {
  private sent = new Map<number, { seq: number; shadow: StateShadow }>()
  private seq = 0

  /** The event as window `id` is to get it: a state event becomes a patch on what it last got; null: nothing changed. */
  event(id: number, event: MainEvent): MainEvent | null {
    if (event.type !== 'state') return event
    const last = this.sent.get(id)
    const { patch, shadow } = perf.timed('state.patch', () => diffState(last?.shadow ?? null, event.snapshot))
    if (last && !patch) return null
    const seq = ++this.seq
    this.sent.set(id, { seq, shadow })
    if (!last || !patch) return { type: 'state', snapshot: event.snapshot, seq }
    perf.count('state.patched')
    return { type: 'state-patch', base: last.seq, seq, patch }
  }

  /** Window `id` holds a state of its own now (it fetched the snapshot, or is gone): it gets the whole one next. */
  forget(id: number): void {
    this.sent.delete(id)
  }
}
