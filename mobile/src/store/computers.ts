// Paired computers, kept in the Keychain (iOS) or Keystore (Android), see storage.ts. Each computer is its own entry,
// since an entry should stay small, and an index lists their ids.
import type { Computer } from '../api/connection'
import { storage } from './storage'

const INDEX = 'foreman.computers'
const entry = (id: string) => `foreman.computer.${id}`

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
