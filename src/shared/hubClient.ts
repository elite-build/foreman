// The phone app's client for the hub (docs/connect.md). It is pure and import-free, so it lives here: the app runs it
// (mobile/src/api/hub.ts re-exports it) and the desktop's tests cover it. Sign in once with GitHub and every computer of that
// account is on the phone's list, with no QR code to scan. Signing in is GitHub's device flow, as a computer does it: the phone
// shows a code, the person enters it at github.com/login/device, and GitHub's token goes to the hub once, which answers with
// its own token for this phone (good for a day, kept in the keychain). A computer is then opened with a ticket the hub signs,
// which the computer redeems like a pairing (src/main/mobile.ts, /api/connect/redeem): it asks its person to approve this
// phone, and answers with the phone's credential.

/** The hub a fresh app signs in to; the same as the desktop's `DEFAULT_HUB_URL` (src/shared/connectHub.ts), copied to stay import-free. */
export const DEFAULT_HUB_URL = 'https://app.foremanapp.dev'

export interface HubSession {
  hubUrl: string
  token: string
  login: string
  /** ms since the epoch; the hub's token lasts a day. */
  expiresAt: number
}

/** A computer on the account's list. `online` is the hub's word: it checked in within the last few minutes. */
export interface HubComputer {
  id: string
  name: string
  origin: string
  platform: string
  online: boolean
  checksIn: boolean
}

/** Where the person goes and what they type. */
export interface DeviceCode {
  code: string
  url: string
  expiresAt: number
}

/** What a computer answers when this phone redeems a ticket: a credential at once (approval is off), or a request to approve. */
export type Redeemed = { state: 'approved'; credential: string } | { state: 'waiting'; id: string; code: string; expiresAt: number }

const REQUEST_MS = 12_000
const POLL_FAILURES = 3

async function call(url: string, init: RequestInit = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  // React Native has no AbortSignal.timeout, so the timer is by hand.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_MS)
  try {
    let response: Response
    try {
      response = await fetch(url, { ...init, signal: controller.signal })
    } catch {
      throw new Error(`Can't reach ${new URL(url).host}. Check this phone is online.`)
    }
    let value: unknown
    try { value = await response.json() } catch { value = {} }
    return { status: response.status, body: value && typeof value === 'object' ? (value as Record<string, unknown>) : {} }
  } finally {
    clearTimeout(timer)
  }
}

const said = (body: Record<string, unknown>, fallback: string): string => (typeof body.error === 'string' ? body.error : fallback)

/** `https://hub.example.com` and nothing after the host. Plain http only for a hub being developed on this network. */
export function hubOrigin(text: string): string {
  let url: URL
  try { url = new URL(text.trim()) } catch { throw new Error('Give the hub’s address, like https://app.example.com.') }
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username || url.password) throw new Error('Use the hub’s https address with no path.')
  return url.origin
}

const form = (params: Record<string, string>) => ({
  method: 'POST',
  headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(params).toString()
})

export interface SignIn {
  device: DeviceCode
  /** Waits for the person to enter the code, then trades GitHub's token for the hub's. Stops quietly when `cancelled` says so. */
  finish(cancelled: () => boolean): Promise<HubSession | null>
}

/** Asks GitHub for a code to show. Throws in words the person can act on. */
export async function beginSignIn(hubUrl: string, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)), now: () => number = Date.now): Promise<SignIn> {
  const hub = hubOrigin(hubUrl)
  const config = await call(`${hub}/api/config`)
  const clientId = typeof config.body.githubClientId === 'string' ? config.body.githubClientId : ''
  if (config.status !== 200 || !clientId) throw new Error('That did not answer like a Foreman hub.')
  const device = (await call('https://github.com/login/device/code', form({ client_id: clientId }))).body
  if (device.error === 'device_flow_disabled') throw new Error('Device sign-in is off for this hub’s GitHub app. Its owner has to tick Enable Device Flow.')
  const { device_code: deviceCode, user_code: code, verification_uri: url } = device
  if (typeof deviceCode !== 'string' || typeof code !== 'string' || typeof url !== 'string') throw new Error('GitHub did not give a code. Try again.')
  const expiresAt = now() + (typeof device.expires_in === 'number' ? device.expires_in : 900) * 1000
  let interval = (typeof device.interval === 'number' && device.interval > 0 ? device.interval : 5) * 1000

  const finish = async (cancelled: () => boolean): Promise<HubSession | null> => {
    let failures = 0
    while (!cancelled()) {
      await sleep(interval)
      if (cancelled()) return null
      if (now() >= expiresAt) throw new Error('The code ran out. Start again for a new one.')
      let answer: Record<string, unknown>
      try {
        answer = (await call('https://github.com/login/oauth/access_token', form({ client_id: clientId, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }))).body
        failures = 0
      } catch (err) {
        // A dropped connection isn't the end of the code's fifteen minutes; three in a row is.
        if (++failures < POLL_FAILURES) continue
        throw err
      }
      if (typeof answer.access_token === 'string') {
        if (cancelled()) return null
        const reply = await call(`${hub}/api/app/session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ githubToken: answer.access_token }) })
        if (reply.status !== 200 || typeof reply.body.token !== 'string' || typeof reply.body.login !== 'string') throw new Error(said(reply.body, `The hub answered ${reply.status}.`))
        const seconds = typeof reply.body.expiresIn === 'number' ? reply.body.expiresIn : 86_400
        return { hubUrl: hub, token: reply.body.token, login: reply.body.login, expiresAt: now() + seconds * 1000 }
      }
      switch (answer.error) {
        case 'authorization_pending': break
        // GitHub says to wait five seconds longer than before.
        case 'slow_down': interval = typeof answer.interval === 'number' && answer.interval * 1000 > interval ? answer.interval * 1000 : interval + 5000; break
        case 'expired_token': throw new Error('The code ran out. Start again for a new one.')
        case 'access_denied': throw new Error('The sign-in was declined on GitHub.')
        default: throw new Error(`GitHub answered ${typeof answer.error === 'string' ? answer.error : 'with something unexpected'}.`)
      }
    }
    return null
  }
  return { device: { code, url, expiresAt }, finish }
}

/** Thrown when the hub no longer takes the token: the day is over, or the account was taken off the list. */
export class HubSignedOut extends Error {
  constructor() { super('Your hub sign-in ran out. Sign in again.') }
}

const bearer = (session: HubSession) => ({ Authorization: `Bearer ${session.token}` })

export async function listComputers(session: HubSession): Promise<HubComputer[]> {
  const reply = await call(`${session.hubUrl}/api/app/machines`, { headers: bearer(session) })
  if (reply.status === 401) throw new HubSignedOut()
  if (reply.status !== 200 || !Array.isArray(reply.body.machines)) throw new Error(said(reply.body, `The hub answered ${reply.status}.`))
  return (reply.body.machines as Array<Record<string, unknown>>).flatMap((m) =>
    typeof m.id === 'string' && typeof m.name === 'string' && typeof m.origin === 'string'
      ? [{ id: m.id, name: m.name, origin: m.origin, platform: typeof m.platform === 'string' ? m.platform : '', online: m.online === true, checksIn: m.checksIn === true }]
      : [])
}

/** A ticket for one computer, for the tag this phone keeps (src/store/hubSession.ts). */
export async function ticketFor(session: HubSession, machineId: string, tag: string): Promise<{ origin: string; ticket: string }> {
  const reply = await call(`${session.hubUrl}/api/app/tickets`, { method: 'POST', headers: { ...bearer(session), 'Content-Type': 'application/json' }, body: JSON.stringify({ machineId, tag }) })
  if (reply.status === 401) throw new HubSignedOut()
  if (reply.status !== 200 || typeof reply.body.origin !== 'string' || typeof reply.body.ticket !== 'string') throw new Error(said(reply.body, `The hub answered ${reply.status}.`))
  return { origin: reply.body.origin, ticket: reply.body.ticket }
}

/** Hands the computer the hub's ticket. It asks its person to approve this phone, unless they turned that off. */
export async function redeem(origin: string, ticket: string, deviceName: string): Promise<Redeemed> {
  const reply = await call(`${origin}/api/connect/redeem`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: new URL(origin).origin },
    body: JSON.stringify({ ticket, name: deviceName, kind: 'phone', client: 'app' })
  })
  if (reply.status === 429) throw new Error('Too many tries. Wait a minute and try again.')
  if (reply.status !== 200) throw new Error(said(reply.body, reply.status === 403 ? 'The computer did not accept the hub’s sign-in. Open Foreman on it, and under Settings → Remote access check it is signed in to this hub with this GitHub account.' : `The computer answered ${reply.status}.`))
  if (reply.body.state === 'approved' && typeof reply.body.credential === 'string') return { state: 'approved', credential: reply.body.credential }
  if (typeof reply.body.id === 'string' && typeof reply.body.code === 'string') return { state: 'waiting', id: reply.body.id, code: reply.body.code, expiresAt: typeof reply.body.expiresAt === 'number' ? reply.body.expiresAt : Date.now() + 120_000 }
  throw new Error('The computer answered in a way this app does not understand. Update Foreman on it.')
}
