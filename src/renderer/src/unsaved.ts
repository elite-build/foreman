// Unsaved work, and the one question asked before leaving it (mock 1, "Nothing typed is lost"): Keep editing, Discard
// changes or Save. A view with words not yet saved registers them here (useUnsaved); a way out of that view asks
// guardLeave first. With nothing unsaved in scope the way out runs at once, synchronously, so callers that chain
// navigation keep working; otherwise it waits for the answer and runs only after Discard, or after every Save succeeded.
import { useEffect, useRef, useSyncExternalStore } from 'react'

/**
 * Where the words are lost from. `page`: a page the main area swaps out (Flow Studio, an employee's editor, a Memory
 * edit), lost by any navigation. `file:<workspace id>`: an editor in a workspace, which stays mounted while hidden, so
 * only that workspace's own tab changes lose it.
 */
export type UnsavedScope = 'page' | `file:${string}`

interface Entry {
  scope: UnsavedScope
  // What is unsaved, in the question's list: "notes.md", "Ravi's profile".
  label: string
  dirty: boolean
  // Resolves false when the save failed (the view says why); the person stays where they are.
  save: () => Promise<boolean>
  discard?: () => void
}

const entries = new Map<string, { current: Entry }>()

export interface LeaveAsk {
  labels: string[]
  saving: boolean
}

let ask: (LeaveAsk & { inScope: (scope: UnsavedScope) => boolean; run: () => void }) | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

const pagesOnly = (scope: UnsavedScope) => scope === 'page'
const openIn = (inScope: (scope: UnsavedScope) => boolean) => [...entries.values()].filter((e) => e.current.dirty && inScope(e.current.scope))

/** Keep `id`'s unsaved words known while the view is mounted. Reads the latest values on every render. */
export function useUnsaved(id: string, entry: Entry): void {
  const latest = useRef(entry)
  latest.current = entry
  useEffect(() => {
    entries.set(id, latest)
    return () => {
      if (entries.get(id) === latest) entries.delete(id)
    }
  }, [id])
}

/** The view saved (or dropped) its words and leaves straight away, before it renders clean: don't ask about them. */
export function markClean(id: string): void {
  const entry = entries.get(id)
  if (entry) entry.current = { ...entry.current, dirty: false }
}

/** Whether anything in scope holds unsaved words (pages, by default). */
export function hasUnsaved(inScope: (scope: UnsavedScope) => boolean = pagesOnly): boolean {
  return openIn(inScope).length > 0
}

/**
 * Run `leave` now when nothing in scope is unsaved; otherwise ask, and run it after Discard or a successful Save. While a
 * question is open another way out does nothing (the open one answers first).
 */
export function guardLeave(leave: () => void, inScope: (scope: UnsavedScope) => boolean = pagesOnly): void {
  const open = openIn(inScope)
  if (!open.length) return leave()
  if (ask) return
  ask = { labels: open.map((e) => e.current.label), saving: false, inScope, run: leave }
  emit()
}

/** The question's answer. Keep editing closes it; Discard drops the words and leaves; Save saves each, then leaves. */
export async function answerLeave(choice: 'keep' | 'discard' | 'save'): Promise<void> {
  const asked = ask
  if (!asked || asked.saving) return
  const open = openIn(asked.inScope)
  if (choice === 'save') {
    ask = { ...asked, saving: true }
    emit()
    for (const e of open) {
      const saved = await e.current.save().catch(() => false)
      if (!saved) {
        ask = null
        emit()
        return
      }
      e.current = { ...e.current, dirty: false }
    }
  } else if (choice === 'discard') {
    for (const e of open) {
      e.current.discard?.()
      e.current = { ...e.current, dirty: false }
    }
  }
  ask = null
  emit()
  if (choice !== 'keep') asked.run()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The open question, for the one dialog that draws it (LeaveDialog). */
export function useLeaveAsk(): LeaveAsk | null {
  return useSyncExternalStore(subscribe, () => ask)
}
