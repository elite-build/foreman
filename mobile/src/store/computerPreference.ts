// The computer the conversation list shows when more than one is paired, kept on the phone only: the computers never see
// it. Same shape as scopePreference.ts. Null is none chosen yet, and the home screen then offers the computers to pick
// from; an id that is no longer paired reads the same way (app/index.tsx).
import { useSyncExternalStore } from 'react'
import { storage } from './storage'

const KEY = 'foreman.computer'
const listeners = new Set<() => void>()
let current: string | null = null

function apply(id: string | null): void {
  current = id
  for (const listener of listeners) listener()
}

/** Reads the saved choice. Called once, as the app starts. */
export async function loadComputer(): Promise<void> {
  try {
    const saved = await storage.get(KEY)
    if (saved) apply(saved)
  } catch { /* an unreadable entry leaves the computers to pick from */ }
}

/** Shows this computer's conversations, or, with null, the computers to pick from. */
export async function setComputer(id: string | null): Promise<void> {
  if (id === current) return
  apply(id)
  try {
    if (id) await storage.set(KEY, id)
    else await storage.remove(KEY)
  } catch { /* it holds until the app closes */ }
}

export function useComputer(): string | null {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => current,
    () => current
  )
}
