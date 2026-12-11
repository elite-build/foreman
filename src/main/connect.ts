// Sign-in tickets from the owner's hub (docs/connect.md §3). The hub signs one with its Ed25519 key; this computer holds
// the matching public key and turns a valid ticket into a sign-in. A ticket proves who asked and for which computer, for
// about a minute and once. It carries no access of its own: the redeem route in mobile.ts decides what the device may do.
import { createPublicKey, verify } from 'node:crypto'

/** What an Ed25519 public key's DER prefix is, so the 32 raw bytes the hub shows can be read without a library. */
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex')
const BASE64URL = /^[A-Za-z0-9_-]+$/
/** A ticket lives this long at most, whatever its `exp` says. */
export const TICKET_MAX_SECONDS = 120
/** How far this computer's clock may differ from the hub's. */
export const TICKET_SKEW_SECONDS = 30
const MAX_TICKET_CHARS = 2048

export interface ConnectTicket {
  v: 1
  /** The computer's origin, exactly its private address. */
  aud: string
  jti: string
  iat: number
  exp: number
  /** Who the hub says is asking, shown to the person approving ("github:octocat"). */
  sub: string
  /** The GitHub numeric id of who is asking. A computer that knows its owner refuses any other. Absent on older hubs. */
  uid?: string
  /** The asking device's tag, so the computer can report which devices it approved. */
  dev?: string
  /** Minted for the phone app, whose sign-in GitHub's device flow can be talked into (a code sent to the wrong person): always asked about. */
  via?: 'app'
}

const UID = /^\d{1,20}$/
const DEVICE_TAG = /^[A-Za-z0-9_-]{16,64}$/

function readKey(key: string) {
  if (!BASE64URL.test(key)) return null
  const raw = Buffer.from(key, 'base64url')
  if (raw.length !== 32) return null
  try { return createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: 'der', type: 'spki' }) } catch { return null }
}

function readPayload(text: string): ConnectTicket | null {
  let value: unknown
  try { value = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) } catch { return null }
  if (!value || typeof value !== 'object') return null
  const t = value as Record<string, unknown>
  if (t.v !== 1 || typeof t.aud !== 'string' || typeof t.jti !== 'string' || typeof t.sub !== 'string') return null
  if (!Number.isSafeInteger(t.iat) || !Number.isSafeInteger(t.exp)) return null
  if (t.jti.length < 8 || t.jti.length > 64 || !/^[\w-]+$/.test(t.jti)) return null
  // The name goes on a dialog: plain characters only, and not so long it hides the rest of the line.
  if (t.sub.length < 1 || t.sub.length > 60 || !/^[\w:.@-]+$/.test(t.sub)) return null
  // Optional claims are copied only when they are the right shape, so nothing odd reaches a device record or the dialog.
  if (t.uid !== undefined && !(typeof t.uid === 'string' && UID.test(t.uid))) return null
  if (t.dev !== undefined && !(typeof t.dev === 'string' && DEVICE_TAG.test(t.dev))) return null
  if (t.via !== undefined && t.via !== 'app') return null
  return { v: 1, aud: t.aud, jti: t.jti, iat: t.iat as number, exp: t.exp as number, sub: t.sub, ...(t.uid !== undefined ? { uid: t.uid as string } : {}), ...(t.dev !== undefined ? { dev: t.dev as string } : {}), ...(t.via === 'app' ? { via: 'app' as const } : {}) }
}

/** Checks tickets and remembers the ones it accepted, so a ticket works once. */
export class TicketGuard {
  private seen = new Map<string, number>()

  constructor(private now: () => number = Date.now, private startedAt: number = now()) {}

  /**
   * The ticket when every check holds, else null: the caller says one thing for all of them. `ownerId` is the GitHub id
   * this computer registered under, and only that account's tickets are taken: one hub signs for every account and an
   * address is public, so the audience alone doesn't say whose computer it is. A computer with no owner on record (its
   * key was set by hand, or it joined a hub that didn't say) takes no ticket at all; it signs in again to get one.
   */
  verify(ticket: string, hubKey: string, audience: string, ownerId: string | undefined): ConnectTicket | null {
    if (!hubKey || !audience || !ownerId || ticket.length > MAX_TICKET_CHARS) return null
    const parts = ticket.split('.')
    if (parts.length !== 2 || !BASE64URL.test(parts[0]) || !BASE64URL.test(parts[1])) return null
    const key = readKey(hubKey)
    const signature = Buffer.from(parts[1], 'base64url')
    if (!key || signature.length !== 64) return null
    let ok = false
    try { ok = verify(null, Buffer.from(parts[0]), key, signature) } catch { return null }
    if (!ok) return null
    const t = readPayload(parts[0])
    if (!t || t.aud !== audience) return null
    if (t.uid !== ownerId) return null
    const nowS = Math.floor(this.now() / 1000)
    if (t.exp <= nowS || t.exp - t.iat > TICKET_MAX_SECONDS || t.iat > nowS + TICKET_SKEW_SECONDS) return null
    // One made before this service started could have been redeemed already, and what was remembered is gone.
    if (t.iat < Math.floor(this.startedAt / 1000) - TICKET_SKEW_SECONDS) return null
    for (const [id, exp] of this.seen) if (exp <= nowS) this.seen.delete(id)
    if (this.seen.has(t.jti)) return null
    this.seen.set(t.jti, t.exp)
    return t
  }
}
