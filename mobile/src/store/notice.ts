// The one line at the bottom of the screen about what just happened ("Archived search-rewrite · Undo"). It lives above
// the screens, so it stays when the screen that caused it closes (archiving from inside a workspace goes back to the list).
import { useSyncExternalStore } from 'react'
import type { LucideIcon } from 'lucide-react-native'

export interface Notice {
  id: number
  text: string
  icon?: LucideIcon
  action?: { label: string; onPress(): void }
}

const listeners = new Set<() => void>()
let current: Notice | null = null
let next = 1

function apply(notice: Notice | null): void {
  current = notice
  for (const listener of listeners) listener()
}

export function showNotice(notice: Omit<Notice, 'id'>): void {
  apply({ ...notice, id: next++ })
}

/** Clears the notice, if it is still the one given (a newer one stays). */
export function clearNotice(id?: number): void {
  if (id === undefined || current?.id === id) apply(null)
}

export function useNotice(): Notice | null {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => current,
    () => current
  )
}
