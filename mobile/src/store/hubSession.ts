// The hub sign-in and this phone's tag, kept where the computers' credentials are (src/store/computers.ts): the Keychain on iOS,
// the Keystore on Android. The hub's token lasts a day; the tag is how a computer knows this phone again after it signs in a second
// time, so it renews the phone it approved instead of listing it twice. The tag is a name, not a secret.
import type { HubSession } from '../api/hub'
import { storage } from './storage'

const SESSION = 'foreman.hub.session'
const TAG = 'foreman.hub.tag'
const TAG_PATTERN = /^[A-Za-z0-9_-]{16,64}$/

export async function loadHubSession(now: number = Date.now()): Promise<HubSession | null> {
  try {
    const value = JSON.parse((await storage.get(SESSION)) ?? 'null') as Partial<HubSession> | null
    if (value && typeof value.hubUrl === 'string' && typeof value.token === 'string' && typeof value.login === 'string' && typeof value.expiresAt === 'number' && value.expiresAt > now) return value as HubSession
  } catch { /* a damaged entry means signed out */ }
  return null
}

export const saveHubSession = (session: HubSession): Promise<void> => storage.set(SESSION, JSON.stringify(session))
export const forgetHubSession = (): Promise<void> => storage.remove(SESSION)

/** 22 characters from the platform's random source when it has one. */
function randomTag(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'
  const bytes = new Uint8Array(22)
  const source = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto
  if (source?.getRandomValues) source.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  return Array.from(bytes, (b) => alphabet[b % 64]).join('')
}

/** This phone's tag: made once, kept for good (it survives signing out of the hub). */
export async function deviceTag(): Promise<string> {
  const saved = await storage.get(TAG)
  if (saved && TAG_PATTERN.test(saved)) return saved
  const tag = randomTag()
  await storage.set(TAG, tag)
  return tag
}
