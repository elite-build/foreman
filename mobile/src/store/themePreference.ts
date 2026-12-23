// The theme this phone shows: the phone's own light or dark (the default), or Light or Dark always. Kept on the phone
// only; the computers never see it. Read by useTheme() in theme.ts.
import { useSyncExternalStore } from 'react'
import { Appearance } from 'react-native'
import { storage } from './storage'

export type ThemePreference = 'system' | 'light' | 'dark'

const KEY = 'foreman.theme'
const listeners = new Set<() => void>()
let current: ThemePreference = 'system'

const isPreference = (value: unknown): value is ThemePreference => value === 'system' || value === 'light' || value === 'dark'

function apply(preference: ThemePreference): void {
  current = preference
  // Also tells Android, so its own dialogs and the keyboard follow the choice. Not every platform has it (the web build).
  try { Appearance.setColorScheme(preference === 'system' ? 'unspecified' : preference) } catch { /* the app's own colours still follow */ }
  for (const listener of listeners) listener()
}

/** Reads the saved choice. Called once, as the app starts. */
export async function loadThemePreference(): Promise<void> {
  try {
    const saved = await storage.get(KEY)
    if (isPreference(saved)) apply(saved)
  } catch { /* an unreadable entry leaves the phone's own theme */ }
}

export async function setThemePreference(preference: ThemePreference): Promise<void> {
  apply(preference)
  try { await storage.set(KEY, preference) } catch { /* it holds until the app closes */ }
}

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => current,
    () => current
  )
}
