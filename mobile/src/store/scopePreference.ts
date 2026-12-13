// The space and repository the conversation list is narrowed to, kept on the phone only: the computers never see it.
// Same shape as themePreference.ts. What the keys mean, and what becomes of one that no longer exists: scope.ts.
import { useSyncExternalStore } from 'react'
import { EVERYTHING, type Scope } from './scope'
import { storage } from './storage'

const KEY = 'foreman.scope'
const listeners = new Set<() => void>()
let current: Scope = EVERYTHING

const key = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)

function apply(scope: Scope): void {
  current = scope
  for (const listener of listeners) listener()
}

/** Reads the saved choice. Called once, as the app starts. */
export async function loadScope(): Promise<void> {
  try {
    const saved = await storage.get(KEY)
    if (!saved) return
    const parsed = JSON.parse(saved) as Partial<Scope>
    apply({ space: key(parsed.space), repo: key(parsed.repo) })
  } catch { /* an unreadable entry leaves everything showing */ }
}

export async function setScope(scope: Scope): Promise<void> {
  apply(scope)
  try { await storage.set(KEY, JSON.stringify(scope)) } catch { /* it holds until the app closes */ }
}

export function useScope(): Scope {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => current,
    () => current
  )
}
