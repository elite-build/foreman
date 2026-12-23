import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { ApiDispatcher } from '../src/main/api/dispatch'
import { TICKET_MAX_SECONDS, TICKET_SKEW_SECONDS, TicketGuard } from '../src/main/connect'
import { MobileService } from '../src/main/mobile'
import type { AppSnapshot } from '../src/shared/types'
import type { MobileDevice } from '../src/shared/mobile'
import type { SecretStore } from '../src/main/secrets'
import type { Store } from '../src/main/store'

const toBase64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')

/**
 * A ticket as the hub signs one (docs/connect.md §3; the hub lives in its own repository): a base64url JSON payload and
 * its Ed25519 signature, good for a minute, for `audience` and the account `uid`, with the device's tag and, for the phone
 * app, `via: 'app'`.
 */
async function signTicket(privateKey: string, audience: string, sub: string, extra: { uid: string; dev?: string; via?: 'app' }, nowMs: number = Date.now()): Promise<string> {
  const iat = Math.floor(nowMs / 1000)
  const payload = toBase64Url(Buffer.from(JSON.stringify({ v: 1, aud: audience, jti: toBase64Url(randomBytes(16)), iat, exp: iat + 60, sub, uid: extra.uid, ...(extra.dev ? { dev: extra.dev } : {}), ...(extra.via ? { via: extra.via } : {}) })))
  const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' })
  return `${payload}.${toBase64Url(sign(null, Buffer.from(payload), key))}`
}

// The hub's key: the private half for the hub, the raw public half for a computer.
function hubKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    privateKey,
    secret: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    pinned: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url')
  }
}

const AUDIENCE = 'https://desk.example.com'
/** The GitHub id of the account the tickets are for; another account's is OTHER. */
const UID = '583231'
const OTHER = '9001'
const TAG = 'AbCdEfGhIjKlMnOpQrStUv'
const OTHER_TAG = 'ZyXwVuTsRqPoNmLkJiHgFe'
const NOW = Date.parse('2026-12-07T12:00:00Z')

/** A ticket as the hub would sign it, but with any claims, to reach the checks a real hub never trips. */
function forge(keys: ReturnType<typeof hubKeys>, claims: Record<string, unknown>): string {
  const payload = toBase64Url(Buffer.from(JSON.stringify(claims)))
  return `${payload}.${toBase64Url(sign(null, Buffer.from(payload), keys.privateKey))}`
}
const claims = (over: Record<string, unknown> = {}) => {
  const iat = Math.floor(NOW / 1000)
  return { v: 1, aud: AUDIENCE, jti: 'abcdefgh12345678', iat, exp: iat + 60, sub: 'github:octocat', uid: UID, ...over }
}

describe('hub tickets', () => {
  it('accepts what the hub signs, once', async () => {
    const keys = hubKeys()
    const guard = new TicketGuard(() => NOW)
    const ticket = await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID }, NOW)
    expect(guard.verify(ticket, keys.pinned, AUDIENCE, UID)).toMatchObject({ aud: AUDIENCE, sub: 'github:octocat', v: 1 })
    expect(guard.verify(ticket, keys.pinned, AUDIENCE, UID)).toBeNull()
  })

  it('carries who is asking and which device, exactly as the hub signed them', async () => {
    const keys = hubKeys()
    const guard = new TicketGuard(() => NOW)
    const ticket = await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID, dev: TAG }, NOW)
    expect(guard.verify(ticket, keys.pinned, AUDIENCE, UID)).toMatchObject({ uid: UID, dev: TAG })
  })

  it('takes only its owner’s tickets: one hub signs for every account, and an address is public', async () => {
    const keys = hubKeys()
    const guard = new TicketGuard(() => NOW)
    const mine = await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID }, NOW)
    const theirs = await signTicket(keys.secret, AUDIENCE, 'github:mallory', { uid: OTHER }, NOW)
    // A signature from the right hub, for the right address, for the wrong account.
    expect(guard.verify(theirs, keys.pinned, AUDIENCE, UID)).toBeNull()
    expect(guard.verify(mine, keys.pinned, AUDIENCE, UID)).not.toBeNull()
    // A ticket that names no account is no use to a computer that knows its owner.
    const anonymous = forge(keys, { v: 1, aud: AUDIENCE, jti: 'noaccount123456', iat: Math.floor(NOW / 1000), exp: Math.floor(NOW / 1000) + 60, sub: 'github:octocat' })
    expect(new TicketGuard(() => NOW).verify(anonymous, keys.pinned, AUDIENCE, UID)).toBeNull()
  })

  it('takes no ticket at all from a computer that has no owner on record', async () => {
    const keys = hubKeys()
    // Its key was set by hand, or it joined before owners were recorded: whoever registered its address on the hub could walk in.
    for (const claimed of [UID, OTHER]) {
      const ticket = await signTicket(keys.secret, AUDIENCE, 'github:someone', { uid: claimed }, NOW)
      expect(new TicketGuard(() => NOW).verify(ticket, keys.pinned, AUDIENCE, undefined), claimed).toBeNull()
      expect(new TicketGuard(() => NOW).verify(ticket, keys.pinned, AUDIENCE, ''), claimed).toBeNull()
    }
  })

  it('refuses an account id or device tag that is not the shape the hub signs', () => {
    const keys = hubKeys()
    const guard = new TicketGuard(() => NOW)
    for (const bad of [{ uid: 'octocat' }, { uid: 583231 }, { uid: '' }, { dev: 'short' }, { dev: 'has spaces in the tag!!' }, { dev: 5 }]) {
      expect(guard.verify(forge(keys, claims(bad)), keys.pinned, AUDIENCE, UID), JSON.stringify(bad)).toBeNull()
    }
  })

  it('refuses a ticket for another computer, from another key, or with no key pinned', async () => {
    const keys = hubKeys()
    const guard = new TicketGuard(() => NOW)
    const ticket = await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID }, NOW)
    expect(guard.verify(ticket, keys.pinned, 'https://other.example.com', UID)).toBeNull()
    expect(guard.verify(ticket, hubKeys().pinned, AUDIENCE, UID)).toBeNull()
    expect(guard.verify(ticket, '', AUDIENCE, UID)).toBeNull()
    expect(guard.verify(ticket, 'not-a-key', AUDIENCE, UID)).toBeNull()
    // A refusal doesn't spend the ticket: the right computer can still take it.
    expect(guard.verify(ticket, keys.pinned, AUDIENCE, UID)).not.toBeNull()
  })

  it('refuses a ticket that was changed, malformed or too large', async () => {
    const keys = hubKeys()
    const guard = new TicketGuard(() => NOW)
    const ticket = await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID }, NOW)
    const [payload, signature] = ticket.split('.')
    const changed = toBase64Url(Buffer.from(JSON.stringify({ ...claims(), sub: 'github:someone-else' })))
    expect(guard.verify(`${changed}.${signature}`, keys.pinned, AUDIENCE, UID)).toBeNull()
    expect(guard.verify(payload, keys.pinned, AUDIENCE, UID)).toBeNull()
    expect(guard.verify(`${payload}.${signature}.x`, keys.pinned, AUDIENCE, UID)).toBeNull()
    expect(guard.verify('', keys.pinned, AUDIENCE, UID)).toBeNull()
    expect(guard.verify('a'.repeat(3000), keys.pinned, AUDIENCE, UID)).toBeNull()
  })

  it('refuses a ticket outside its time, and one made before this service started', () => {
    const keys = hubKeys()
    const guard = new TicketGuard(() => NOW, NOW)
    const iat = Math.floor(NOW / 1000)
    let n = 0
    const check = (over: Record<string, unknown>) => guard.verify(forge(keys, claims({ jti: `ticket-${n++}-xxxx`, ...over })), keys.pinned, AUDIENCE, UID)
    expect(check({})).not.toBeNull()
    expect(check({ iat: iat - 200, exp: iat - 100 })).toBeNull()
    expect(check({ exp: iat })).toBeNull()
    expect(check({ iat, exp: iat + TICKET_MAX_SECONDS + 1 })).toBeNull()
    expect(check({ iat: iat + TICKET_SKEW_SECONDS + 5, exp: iat + 60 + TICKET_SKEW_SECONDS + 5 })).toBeNull()
    // Minted well before this service began, though still unexpired by the clock: its jti was forgotten with the old process.
    expect(new TicketGuard(() => NOW, NOW + 40_000).verify(forge(keys, claims({ jti: 'beforestart0001' })), keys.pinned, AUDIENCE, UID)).toBeNull()
  })

  it('refuses claims that are not the shape the hub signs', () => {
    const keys = hubKeys()
    const guard = new TicketGuard(() => NOW)
    for (const bad of [{ v: 2 }, { sub: 'github:<script>' }, { sub: '' }, { sub: 'a'.repeat(61) }, { jti: 'short' }, { jti: 'has spaces in it' }, { iat: 'now' }, { aud: 5 }]) {
      expect(guard.verify(forge(keys, claims(bad)), keys.pinned, AUDIENCE, UID), JSON.stringify(bad)).toBeNull()
    }
  })

  it('forgets a ticket once it has expired, so the memory does not grow', () => {
    const keys = hubKeys()
    let now = NOW
    const guard = new TicketGuard(() => now, NOW)
    for (let i = 0; i < 5; i++) expect(guard.verify(forge(keys, claims({ jti: `ticket-number-${i}0` })), keys.pinned, AUDIENCE, UID)).not.toBeNull()
    now += 3_600_000
    const iat = Math.floor(now / 1000)
    expect(guard.verify(forge(keys, claims({ jti: 'ticket-number-90', iat, exp: iat + 60 })), keys.pinned, AUDIENCE, UID)).not.toBeNull()
    expect((guard as unknown as { seen: Map<string, number> }).seen.size).toBe(1)
  })
})

const services: MobileService[] = []
afterEach(async () => { await Promise.all(services.splice(0).map((s) => s.close())) })

async function computer(settings: { connectHubKey: string; connectRequireApproval?: boolean }, owner: string | null = UID) {
  const credentials = new Map<string, string>()
  const signedIn = vi.fn()
  const state = { settings: { mobileEnabled: false, mobileUrl: '', ...settings }, mobileDevices: [] as MobileDevice[], ...(owner ? { connectHub: { url: 'https://hub.test', machineId: 'm1', name: 'Desktop', userId: owner } } : {}) }
  const store = { state, save: vi.fn() } as unknown as Store
  const secrets = {
    appSecret: (key: string) => credentials.get(key),
    setAppSecret: (key: string, value: string | null) => value === null ? credentials.delete(key) : credentials.set(key, value)
  } as unknown as SecretStore
  const snapshot = { repos: [], workspaces: [], sessions: [], settings: { ...state.settings, promptTemplates: [] } } as unknown as AppSnapshot
  const service = new MobileService({
    store, secrets, snapshot: () => snapshot, approvals: () => [], consentNeeded: () => [],
    dispatcher: new ApiDispatcher({ api: {} as unknown as Record<string, (...args: unknown[]) => unknown>, signals: {} }),
    onEvent: () => () => undefined, version: '1.2.3', platform: 'test', name: () => 'Desk',
    appPath: process.cwd(), onChanged: vi.fn(), onEnabledChange: vi.fn(), onDeviceSignedIn: signedIn
  }, 0)
  services.push(service)
  const info = await service.configure(true, AUDIENCE)
  const base = `http://127.0.0.1:${info.port}`
  const redeem = (ticket: string, extra: Record<string, unknown> = {}, origin: string | null = AUDIENCE) => fetch(base + '/api/connect/redeem', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify({ ticket, name: 'Chrome on Windows', kind: 'browser', ...extra })
  })
  return { service, state, base, redeem, credentials, signedIn }
}

describe('signing in with a hub ticket', () => {
  it('has no route until a hub key is set', async () => {
    const keys = hubKeys()
    const { redeem, state } = await computer({ connectHubKey: '' })
    expect((await redeem(await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID }))).status).toBe(404)
    expect(state.mobileDevices).toEqual([])
  })

  it('asks the person at the computer first, naming who the hub says is asking', async () => {
    const keys = hubKeys()
    const { service, state, base, redeem } = await computer({ connectHubKey: keys.pinned })
    const ticket = await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID })
    const response = await redeem(ticket)
    expect(response.status).toBe(200)
    const request = await response.json() as { id: string; code: string }
    expect(service.info().pending).toMatchObject({ name: 'Chrome on Windows (github:octocat)', kind: 'browser', code: request.code })
    expect(state.mobileDevices).toEqual([])
    expect((await fetch(base + '/api/pair/status?id=' + request.id)).headers.get('set-cookie')).toBeNull()

    service.approve(request.id, true)
    const cookie = (await fetch(base + '/api/pair/status?id=' + request.id)).headers.get('set-cookie')!
    expect(cookie).toContain('HttpOnly; Secure; SameSite=Strict')
    expect((await fetch(base + '/api/state', { headers: { Cookie: cookie.split(';')[0] } })).status).toBe(200)
    // The same ticket is spent.
    expect((await redeem(ticket)).status).toBe(403)
  })

  it('signs in at once, with Operate and no more, when approval is switched off', async () => {
    const keys = hubKeys()
    const { state, base, redeem } = await computer({ connectHubKey: keys.pinned, connectRequireApproval: false })
    const response = await redeem(await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ state: 'approved' })
    expect(state.mobileDevices).toHaveLength(1)
    expect(state.mobileDevices[0]).toMatchObject({ name: 'Chrome on Windows (github:octocat)', kind: 'browser', scopes: ['read', 'operate'], transport: 'private' })
    const cookie = response.headers.get('set-cookie')!
    expect(cookie).toContain('foreman_mobile=' + state.mobileDevices[0].id + '.')
    expect((await fetch(base + '/api/state', { headers: { Cookie: cookie.split(';')[0] } })).status).toBe(200)
  })

  it('refuses another account’s ticket for this computer, and takes its owner’s', async () => {
    const keys = hubKeys()
    const { state, base, redeem } = await computer({ connectHubKey: keys.pinned, connectRequireApproval: false }, UID)
    const theirs = await signTicket(keys.secret, AUDIENCE, 'github:mallory', { uid: OTHER })
    const response = await redeem(theirs)
    expect(response.status).toBe(403)
    expect(state.mobileDevices).toEqual([])
    const mine = await redeem(await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID }))
    expect(mine.status).toBe(200)
    expect(state.mobileDevices).toHaveLength(1)
    expect((await fetch(base + '/api/state', { headers: { Cookie: mine.headers.get('set-cookie')!.split(';')[0] } })).status).toBe(200)
  })

  it('records how a device came in: who the hub said, and the tag it gave that browser, through approval and without', async () => {
    const keys = hubKeys()
    const asking = await computer({ connectHubKey: keys.pinned }, UID)
    const request = (await (await asking.redeem(await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID, dev: TAG }))).json()) as { id: string }
    asking.service.approve(request.id, true)
    expect(asking.state.mobileDevices[0].connect).toEqual({ user: 'github:octocat', tag: TAG })
    const trusting = await computer({ connectHubKey: keys.pinned, connectRequireApproval: false }, UID)
    await trusting.redeem(await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID, dev: OTHER_TAG }))
    expect(trusting.state.mobileDevices[0].connect).toEqual({ user: 'github:octocat', tag: OTHER_TAG })
    // A hub that names no device (an older one) still records who.
    const older = await computer({ connectHubKey: keys.pinned, connectRequireApproval: false })
    await older.redeem(await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID }))
    expect(older.state.mobileDevices[0].connect).toEqual({ user: 'github:octocat' })
  })

  it('asks again about a device it has seen, because the tag is the hub’s word; approving renews that record instead of adding another', async () => {
    const keys = hubKeys()
    const { service, state, base, redeem } = await computer({ connectHubKey: keys.pinned }, UID)
    const ticket = () => signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID, dev: TAG })
    const first = (await (await redeem(await ticket())).json()) as { id: string }
    service.approve(first.id, true)
    const cookie1 = (await fetch(base + '/api/pair/status?id=' + first.id)).headers.get('set-cookie')!.split(';')[0]
    expect((await fetch(base + '/api/state', { headers: { Cookie: cookie1 } })).status).toBe(200)

    // A ticket carrying that very tag still gets a code to approve: a hub that was taken over could say any tag it had stored.
    const again = (await (await redeem(await ticket())).json()) as { id: string; code: string; state?: string }
    expect(again.state).toBeUndefined()
    expect(again.code).toMatch(/^\d{6}$/)
    expect(service.info().pending).toMatchObject({ code: again.code })
    // Nothing is signed in, and the earlier credential is untouched, until the person says yes.
    expect((await fetch(base + '/api/pair/status?id=' + again.id)).headers.get('set-cookie')).toBeNull()
    expect((await fetch(base + '/api/state', { headers: { Cookie: cookie1 } })).status).toBe(200)

    // Yes: the same record, a new credential that ends the old one, and the access chosen now.
    service.approve(again.id, true, 'read')
    expect(state.mobileDevices).toHaveLength(1)
    expect(state.mobileDevices[0].scopes).toEqual(['read'])
    const cookie2 = (await fetch(base + '/api/pair/status?id=' + again.id)).headers.get('set-cookie')!.split(';')[0]
    expect(cookie2).toContain(`foreman_mobile=${state.mobileDevices[0].id}.`)
    expect((await fetch(base + '/api/state', { headers: { Cookie: cookie2 } })).status).toBe(200)
    expect((await fetch(base + '/api/state', { headers: { Cookie: cookie1 } })).status).toBe(401)
  })

  it('does not renew anything when the person says no to a device it has seen', async () => {
    const keys = hubKeys()
    const { service, state, base, redeem } = await computer({ connectHubKey: keys.pinned }, UID)
    const ticket = () => signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID, dev: TAG })
    const first = (await (await redeem(await ticket())).json()) as { id: string }
    service.approve(first.id, true)
    const cookie1 = (await fetch(base + '/api/pair/status?id=' + first.id)).headers.get('set-cookie')!.split(';')[0]
    const again = (await (await redeem(await ticket())).json()) as { id: string }
    service.approve(again.id, false)
    expect(state.mobileDevices).toHaveLength(1)
    expect((await fetch(base + '/api/state', { headers: { Cookie: cookie1 } })).status).toBe(200)
  })

  it('with approval off, renews a device it has seen in place: the ticket is the approval, and there is still one record', async () => {
    const keys = hubKeys()
    const { state, base, redeem } = await computer({ connectHubKey: keys.pinned, connectRequireApproval: false }, UID)
    const ticket = () => signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID, dev: TAG })
    const first = await redeem(await ticket())
    const cookie1 = first.headers.get('set-cookie')!.split(';')[0]
    const second = await redeem(await ticket())
    expect(await second.json()).toEqual({ state: 'approved' })
    expect(state.mobileDevices).toHaveLength(1)
    const cookie2 = second.headers.get('set-cookie')!.split(';')[0]
    expect((await fetch(base + '/api/state', { headers: { Cookie: cookie2 } })).status).toBe(200)
    expect((await fetch(base + '/api/state', { headers: { Cookie: cookie1 } })).status).toBe(401)
  })

  it('gives the app its credential once the person approves a device it has seen', async () => {
    const keys = hubKeys()
    const { service, state, base, redeem } = await computer({ connectHubKey: keys.pinned }, UID)
    const ticket = () => signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID, dev: TAG })
    const first = (await (await redeem(await ticket(), { kind: 'phone', client: 'app' })).json()) as { id: string }
    service.approve(first.id, true)
    const again = (await (await redeem(await ticket(), { kind: 'phone', client: 'app' })).json()) as { id: string; code?: string }
    expect(again.code).toMatch(/^\d{6}$/)
    service.approve(again.id, true)
    const status = (await (await fetch(base + '/api/pair/status?id=' + again.id)).json()) as { state: string; credential: string }
    expect(status.state).toBe('approved')
    expect(status.credential.startsWith(state.mobileDevices[0].id + '.')).toBe(true)
    expect(state.mobileDevices).toHaveLength(1)
  })

  it('still asks for a device with another tag, one paired with a QR code, and one it has never seen', async () => {
    const keys = hubKeys()
    const { service, state, redeem } = await computer({ connectHubKey: keys.pinned }, UID)
    const first = (await (await redeem(await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID, dev: TAG }))).json()) as { id: string }
    service.approve(first.id, true)
    // A phone paired the ordinary way: no hub tag, so the hub's tag never matches it.
    state.mobileDevices.push({ id: 'qr-phone', name: 'iPhone', kind: 'phone', pairedAt: '2026-12-01T00:00:00Z', scopes: ['read', 'operate'], transport: 'private' })
    for (const dev of [OTHER_TAG, undefined]) {
      const response = await redeem(await signTicket(keys.secret, AUDIENCE, 'github:octocat', dev ? { uid: UID, dev } : { uid: UID }))
      const body = (await response.json()) as { id?: string; code?: string; state?: string }
      expect(body.state, String(dev)).toBeUndefined()
      expect(body.code).toMatch(/^\d{6}$/)
      service.approve(body.id!, false)
    }
    expect(state.mobileDevices.map((d) => d.id)).toHaveLength(2)
  })

  it('signs nobody in while it has no owner on record, whoever the ticket is for', async () => {
    const keys = hubKeys()
    const { state, redeem } = await computer({ connectHubKey: keys.pinned, connectRequireApproval: false }, null)
    for (const uid of [UID, OTHER]) expect((await redeem(await signTicket(keys.secret, AUDIENCE, 'github:someone', { uid }))).status, uid).toBe(403)
    expect(state.mobileDevices).toEqual([])
  })

  it('answers every refusal the same way and signs nobody in', async () => {
    const keys = hubKeys()
    const { state, redeem } = await computer({ connectHubKey: keys.pinned, connectRequireApproval: false })
    const other = await signTicket(keys.secret, 'https://other.example.com', 'github:octocat', { uid: UID })
    const forged = await signTicket(hubKeys().secret, AUDIENCE, 'github:octocat', { uid: UID })
    const refusals = await Promise.all([redeem(other), redeem(forged), redeem('nonsense')])
    expect(refusals.map((r) => r.status)).toEqual([403, 403, 403])
    expect(await Promise.all(refusals.map((r) => r.json()))).toEqual(Array(3).fill({ error: 'That sign-in link is not valid.' }))
    // From a page on another site, the ticket is never even looked at.
    expect((await redeem(await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID }), {}, 'https://evil.example.com')).status).toBe(403)
    expect((await redeem(await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID }), {}, null)).status).toBe(403)
    expect(state.mobileDevices).toEqual([])
  })
})

describe('devices that came in through the hub, and who may try', () => {
  const day = 86_400_000
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

  it('signs a device out after a month unused and after a year however used, and leaves QR-paired ones alone', async () => {
    const keys = hubKeys()
    const { state, base, credentials, redeem } = await computer({ connectHubKey: keys.pinned, connectRequireApproval: false }, UID)
    const cookie = (await redeem(await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID, dev: TAG }))).headers.get('set-cookie')!.split(';')[0]
    const status = async () => (await fetch(base + '/api/state', { headers: { Cookie: cookie } })).status
    const device = state.mobileDevices[0]
    expect(await status()).toBe(200)
    device.lastSeen = ago(29 * day)
    expect(await status()).toBe(200)
    device.lastSeen = ago(31 * day)
    expect(await status()).toBe(401)
    device.lastSeen = ago(1000)
    device.pairedAt = ago(366 * day)
    expect(await status()).toBe(401)
    // A phone paired with a QR code is the person's own, and is not on this clock.
    state.mobileDevices.push({ id: 'qr', name: 'iPhone', kind: 'phone', pairedAt: ago(400 * day), lastSeen: ago(60 * day), scopes: ['read', 'operate'], transport: 'private' })
    credentials.set('mobile:qr', 'secret')
    expect((await fetch(base + '/api/state', { headers: { Cookie: 'foreman_mobile=qr.secret' } })).status).toBe(200)
  })

  it('starts the clocks again when the person says yes to a device that had run out', async () => {
    const keys = hubKeys()
    const { service, state, base, redeem } = await computer({ connectHubKey: keys.pinned }, UID)
    const ticket = () => signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID, dev: TAG })
    const first = (await (await redeem(await ticket())).json()) as { id: string }
    service.approve(first.id, true)
    state.mobileDevices[0].pairedAt = ago(400 * day)
    const again = (await (await redeem(await ticket())).json()) as { id: string }
    service.approve(again.id, true)
    const cookie = (await fetch(base + '/api/pair/status?id=' + again.id)).headers.get('set-cookie')!.split(';')[0]
    expect((await fetch(base + '/api/state', { headers: { Cookie: cookie } })).status).toBe(200)
    expect(Date.now() - Date.parse(state.mobileDevices[0].pairedAt)).toBeLessThan(60_000)
  })

  it('limits tries at the sign-in routes per client, and not one client for another’s', async () => {
    const keys = hubKeys()
    const { base } = await computer({ connectHubKey: keys.pinned }, UID)
    const post = (path: string, ip: string, body: unknown) => fetch(base + path, { method: 'POST', headers: { Origin: AUDIENCE, 'Content-Type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify(body) })
    const redeems: number[] = []
    for (let i = 0; i < 12; i++) redeems.push((await post('/api/connect/redeem', '198.51.100.1', { ticket: 'nonsense' })).status)
    expect(redeems).toEqual([...Array(10).fill(403), 429, 429])
    expect((await post('/api/connect/redeem', '198.51.100.2', { ticket: 'nonsense' })).status).toBe(403)
    const refused = await post('/api/connect/redeem', '198.51.100.1', { ticket: 'nonsense' })
    expect(((await refused.json()) as { error: string }).error).toContain('Too many tries')
    const pairs: number[] = []
    for (let i = 0; i < 22; i++) pairs.push((await post('/api/pair/start', '198.51.100.3', { token: 'wrong' })).status)
    expect(pairs.slice(0, 20).every((s) => s === 410)).toBe(true)
    expect(pairs.slice(20)).toEqual([429, 429])
  })

  it('always asks about a ticket made for the phone app, even with approval off', async () => {
    const keys = hubKeys()
    const { redeem, state, service, signedIn } = await computer({ connectHubKey: keys.pinned, connectRequireApproval: false }, UID)
    const response = await redeem(await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID, dev: TAG, via: 'app' }))
    const body = (await response.json()) as { id?: string; code?: string; state?: string }
    expect(body.state).toBeUndefined()
    expect(body).toMatchObject({ id: expect.any(String), code: expect.stringMatching(/^\d{6}$/) })
    expect(state.mobileDevices).toHaveLength(0)
    expect(signedIn).not.toHaveBeenCalled()
    service.approve(body.id!, true)
    expect(state.mobileDevices).toHaveLength(1)
  })

  it('tells the person when a device got in with no one asked, and not when they were', async () => {
    const keys = hubKeys()
    const trusting = await computer({ connectHubKey: keys.pinned, connectRequireApproval: false }, UID)
    await trusting.redeem(await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID, dev: TAG }))
    expect(trusting.signedIn).toHaveBeenCalledTimes(1)
    expect(trusting.signedIn).toHaveBeenCalledWith({ name: 'Chrome on Windows (github:octocat)', user: 'github:octocat' })
    const asking = await computer({ connectHubKey: keys.pinned }, UID)
    const request = (await (await asking.redeem(await signTicket(keys.secret, AUDIENCE, 'github:octocat', { uid: UID, dev: TAG }))).json()) as { id: string }
    asking.service.approve(request.id, true)
    expect(asking.signedIn).not.toHaveBeenCalled()
  })
})
