// Paired computers, kept in the Keychain (iOS) or Keystore (Android). Each computer is its own entry, since an entry
// should stay small, and an index lists their ids. The web build (only for screenshots) keeps them in localStorage.
import * as SecureStore from 'expo-secure-store'
import { Platform } from 'react-native'
import type { Computer } from '../api/connection'

const INDEX = 'foreman.computers'
const entry = (id: string) => `foreman.computer.${id}`

const storage = Platform.OS === 'web'
  ? {
      get: async (key: string) => globalThis.localStorage?.getItem(key) ?? null,
      set: async (key: string, value: string) => { globalThis.localStorage?.setItem(key, value) },
      remove: async (key: string) => { globalThis.localStorage?.removeItem(key) }
    }
  : {
      get: (key: string) => SecureStore.getItemAsync(key),
      set: (key: string, value: string) => SecureStore.setItemAsync(key, value, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }),
      remove: (key: string) => SecureStore.deleteItemAsync(key)
    }

async function ids(): Promise<string[]> {
  try {
    const value = JSON.parse((await storage.get(INDEX)) ?? '[]') as unknown
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
  } catch { return [] }
}

export async function loadComputers(): Promise<Computer[]> {
  const list: Computer[] = []
  for (const id of await ids()) {
    try {
      const value = JSON.parse((await storage.get(entry(id))) ?? 'null') as Computer | null
      if (value && value.id === id && value.baseUrl && value.credential) list.push(value)
    } catch { /* a damaged entry is skipped; pairing again replaces it */ }
  }
  return list
}

export async function saveComputer(computer: Computer): Promise<void> {
  await storage.set(entry(computer.id), JSON.stringify(computer))
  const list = await ids()
  if (!list.includes(computer.id)) await storage.set(INDEX, JSON.stringify([...list, computer.id]))
}

export async function removeComputer(id: string): Promise<void> {
  await storage.remove(entry(id))
  await storage.set(INDEX, JSON.stringify((await ids()).filter((v) => v !== id)))
}
