// Pairing with a computer (docs/server.md §3): the link from the QR code Foreman shows, a six-digit code both screens
// show, the person at the computer approves, and this app is handed its credential once (`client: 'app'`).
import { originOf } from './connection'

export interface PairingLink {
  /** The computer's address as the link gave it, e.g. https://desk.tailnet.ts.net or http://192.168.1.20:47633 */
  baseUrl: string
  token: string
  /** Same Wi-Fi (plain HTTP on the local network) or private (HTTPS through Tailscale). */
  transport: 'lan' | 'private'
}

export interface PairingRequest {
  id: string
  code: string
  expiresAt: number
}

export type PairingState = { state: 'waiting' } | { state: 'denied' } | { state: 'approved'; credential: string }

/**
 * Whether plain HTTP may go to this host: only a private network address (same Wi-Fi: 10/8, 172.16/12, 192.168/16, a
 * Tailscale 100.64/10 address, link-local) or a .local name. The Android build allows plain HTTP, and Android can't limit
 * that to address ranges, so the app does.
 */
export function isLocalHost(host: string): boolean {
  if (/\.local$/i.test(host)) return true
  const parts = host.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  const [a, b] = parts
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
}

/**
 * Reads the link in Foreman's pairing QR code: `<address>/#pair=<secret>` (the secret in the fragment, which a browser never
 * sends), or `?pair=` from a Foreman before that. Null when it isn't one.
 */
export function parsePairingLink(text: string): PairingLink | null {
  let url: URL
  try { url = new URL(text.trim()) } catch { return null }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.protocol === 'http:' && !isLocalHost(url.hostname)) return null
  const token = new URLSearchParams(url.hash.slice(1)).get('pair') ?? url.searchParams.get('pair')
  if (!token) return null
  return { baseUrl: url.origin, token, transport: url.protocol === 'https:' ? 'private' : 'lan' }
}

async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const body = await res.json() as { error?: unknown }
    return typeof body.error === 'string' ? body.error : fallback
  } catch { return fallback }
}

/** Asks the computer to pair. Throws with the computer's own words when it refuses (an expired link says so). */
export async function startPairing(link: PairingLink, deviceName: string): Promise<PairingRequest> {
  let res: Response
  try {
    res = await fetch(link.baseUrl + '/api/pair/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: originOf(link.baseUrl) },
      body: JSON.stringify({ token: link.token, name: deviceName, kind: 'phone', client: 'app' })
    })
  } catch {
    throw new Error(link.transport === 'lan'
      ? "Can't reach the computer. Check this phone is on the same Wi-Fi as it."
      : "Can't reach the computer. Check Tailscale is on, on this phone and on the computer.")
  }
  if (!res.ok) throw new Error(await errorText(res, 'The computer refused to pair. Show a new QR code in Foreman and try again.'))
  return await res.json() as PairingRequest
}

/** One look at the request: still waiting, denied, or approved with this phone's credential (given only once). */
export async function pairingState(link: PairingLink, id: string): Promise<PairingState> {
  const res = await fetch(link.baseUrl + '/api/pair/status?id=' + encodeURIComponent(id))
  if (res.status === 410) throw new Error('The pairing request expired. Show a new QR code in Foreman and try again.')
  if (!res.ok) throw new Error(await errorText(res, 'The computer could not answer. Try again.'))
  const body = await res.json() as { state: string; credential?: string }
  if (body.state === 'approved' && body.credential) return { state: 'approved', credential: body.credential }
  // A Foreman from before the app answers with a browser cookie only, which this app can't read.
  if (body.state === 'approved') throw new Error('Foreman on this computer is too old to pair with the app. Update it, then pair again (and remove the phone it just added, under Phone).')
  if (body.state === 'denied') return { state: 'denied' }
  return { state: 'waiting' }
}
