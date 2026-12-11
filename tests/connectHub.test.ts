import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectHub, hubOrigin, type ConnectHubDeps } from '../src/main/connectHub'
import { beginSignIn, HubSignedOut, listComputers, redeem, ticketFor, type HubSession } from '../src/shared/hubClient'
import type { SecretStore } from '../src/main/secrets'
import type { Store } from '../src/main/store'

// This computer's side of the hub (src/main/connectHub.ts) and the phone app's client (mobile/src/api/hub.ts), against a
// small fake hub that answers the hub's API as docs/connect.md describes it. The hub itself lives in its own repository,
// with its own tests.

const HUB = 'https://hub.test'
const DESK = 'https://desk.example.com'
/** The hub's public ticket key, as registration hands it to a computer: 32 bytes, base64url. */
const KEY = 'k'.repeat(43)
const TAG = 'AbCdEfGhIjKlMnOpQrStUv'
const CODE = 'FM-ABCDE-FGHJK'

interface Row { id: string; secret: string; origin: string; name: string; platform: string; devices?: unknown }

/** The hub, as far as a computer and the phone app can see it. */
class FakeHub {
  codes = new Set<string>([CODE])
  rows = new Map<string, Row>()
  beats: Array<Record<string, unknown>> = []
  appTokens = new Set<string>()
  tunnels = false
  private n = 0

  fetch = (async (url: string, init?: RequestInit) => {
    const u = new URL(String(url))
    const body = typeof init?.body === 'string' && init.body.startsWith('{') ? (JSON.parse(init.body) as Record<string, unknown>) : {}
    const auth = ((init?.headers as Record<string, string> | undefined)?.Authorization ?? '').replace(/^Bearer /, '')
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
    const registered = (origin: string) => {
      const id = `machine-${++this.n}`
      const row: Row = { id, secret: `secret-${this.n}`, origin, name: String(body.name), platform: String(body.platform) }
      this.rows.set(id, row)
      return json({ id, secret: row.secret, key: KEY, uid: '1', login: 'alice' })
    }
    switch (`${init?.method ?? 'GET'} ${u.pathname}`) {
      case 'GET /api/config': return json({ githubClientId: 'client-id', tunnels: this.tunnels })
      case 'POST /api/machines/register':
        if (!this.codes.delete(String(body.code))) return json({ error: 'That code is not valid or has expired. Make a new one with Add machine.' }, 400)
        return registered(String(body.origin))
      case 'POST /api/machines/register-github':
        if (body.githubToken !== 'gho_device_token') return json({ error: 'GitHub did not recognise that sign-in.' }, 401)
        return registered(String(body.origin))
      case 'POST /api/machines/heartbeat': {
        const row = [...this.rows.values()].find((r) => `${r.id}.${r.secret}` === auth)
        if (!row) return json({ error: 'Not a computer of this hub.' }, 401)
        this.beats.push(body)
        row.devices = body.devices
        return json({ ok: true })
      }
      case 'POST /api/machines/leave': {
        const row = [...this.rows.values()].find((r) => `${r.id}.${r.secret}` === auth)
        if (row) this.rows.delete(row.id)
        return json({ ok: true })
      }
      case 'POST /api/app/session': {
        if (body.githubToken !== 'gho_device_token') return json({ error: 'GitHub did not vouch for that sign-in. Start again.' }, 401)
        const token = `app-token.${++this.n}`
        this.appTokens.add(token)
        return json({ token, login: 'alice', expiresIn: 86_400 })
      }
      case 'GET /api/app/machines':
        if (!this.appTokens.has(auth)) return json({ error: 'Sign in first.' }, 401)
        return json({ machines: [...this.rows.values()].map((r) => ({ id: r.id, name: r.name, origin: r.origin, platform: 'Windows', online: true, checksIn: true, lastSeen: 1 })) })
      case 'POST /api/app/tickets': {
        if (!this.appTokens.has(auth)) return json({ error: 'Sign in first.' }, 401)
        const row = this.rows.get(String(body.machineId))
        if (!row) return json({ error: 'That computer is not on your list.' }, 404)
        return json({ origin: row.origin, ticket: `ticket-for.${body.tag}` })
      }
    }
    return json({ error: 'Not found.' }, 404)
  }) as unknown as typeof fetch
}

const secretStore = (map: Map<string, string>) => ({ appSecret: (k: string) => map.get(k), setAppSecret: (k: string, v: string | null) => (v === null ? map.delete(k) : map.set(k, v)) }) as unknown as SecretStore

let hub: FakeHub
const made: ConnectHub[] = []

function machine(over: Partial<ConnectHubDeps> = {}) {
  const st: { settings: { mobileUrl: string; mobileEnabled: boolean; connectHubKey: string }; connectHub?: { url: string; machineId: string; name: string; userId: string; login?: string } } = { settings: { mobileUrl: DESK, mobileEnabled: true, connectHubKey: '' } }
  const map = new Map<string, string>()
  const computer = new ConnectHub({ store: { state: st, save: () => undefined } as unknown as Store, secrets: secretStore(map), address: () => st.settings.mobileUrl, enabled: () => st.settings.mobileEnabled, name: () => 'Desktop', platform: 'win32', hubUrl: () => HUB, fetch: hub.fetch, ...over })
  made.push(computer)
  return { st, map, computer }
}

beforeEach(() => { hub = new FakeHub() })
// Registering starts the one-minute check-in loop; none of it outlives its test.
afterEach(() => {
  for (const computer of made.splice(0)) computer.close()
  vi.unstubAllGlobals()
})

describe('the hub’s address', () => {
  it('is read strictly: https and nothing after the host, or plain http on this computer', () => {
    expect(hubOrigin('https://app.example.com')).toBe('https://app.example.com')
    expect(hubOrigin(' https://app.example.com/ ')).toBe('https://app.example.com')
    expect(hubOrigin('http://localhost:8787')).toBe('http://localhost:8787')
    for (const bad of ['http://app.example.com', 'https://app.example.com/path', 'https://a@app.example.com', 'https://app.example.com/?x=1', 'nonsense']) expect(() => hubOrigin(bad), bad).toThrow()
  })
})

describe('joining with a one-time code', () => {
  it('registers, keeps the secret only in the vault, pins the hub’s key and the owner, and says who it is under', async () => {
    const { st, map, computer } = machine()
    const info = await computer.register(HUB, ' fm-abcde-fghjk ')
    expect(info).toMatchObject({ registered: true, phase: 'registered', hubUrl: HUB, name: 'Desktop', address: DESK, login: 'alice' })
    expect(hub.rows.get('machine-1')).toMatchObject({ origin: DESK, name: 'Desktop', platform: 'win32' })
    expect(map.get('connect:machine')).toBe('secret-1')
    expect(JSON.stringify(st)).not.toContain('secret-1')
    expect(st.connectHub).toEqual({ url: HUB, machineId: 'machine-1', name: 'Desktop', userId: '1', login: 'alice' })
    expect(st.settings.connectHubKey).toBe(KEY)
  })

  it('checks the code’s shape before asking, and passes on the hub’s own words when it refuses', async () => {
    const { computer } = machine()
    const asked = vi.spyOn(hub, 'fetch')
    await expect(computer.register(HUB, 'FM-123')).rejects.toThrow('FM-XXXXX-XXXXX')
    expect(asked).not.toHaveBeenCalled()
    await expect(computer.register(HUB, 'FM-ZZZZZ-ZZZZZ')).rejects.toThrow('not valid or has expired')
  })

  it('needs private access on, and refuses a hub that does not say whose computer this is', async () => {
    const off = machine()
    off.st.settings.mobileEnabled = false
    await expect(off.computer.register(HUB, CODE)).rejects.toThrow('private access')
    const oldHub = (async () => new Response(JSON.stringify({ id: 'x', secret: 's', key: KEY }))) as unknown as typeof fetch
    const old = machine({ fetch: oldHub })
    await expect(old.computer.register(HUB, CODE)).rejects.toThrow('older than this Foreman')
    expect(old.map.size).toBe(0)
    expect(old.st.connectHub).toBeUndefined()
    expect(old.st.settings.connectHubKey).toBe('')
  })

  it('joins the same hub again over its own registration, and refuses another hub while linked', async () => {
    const { computer } = machine()
    await computer.register(HUB, CODE)
    hub.codes.add('FM-BBBBB-CCCCC')
    await computer.register(HUB, 'FM-BBBBB-CCCCC')
    await expect(computer.register('https://other.test', 'FM-DDDDD-EEEEE')).rejects.toThrow('already linked to https://hub.test')
  })
})

describe('checking in', () => {
  it('sends its address, name, platform and the devices that came in through the hub, with its own secret', async () => {
    const devices = [{ tag: TAG, name: 'Chrome on Windows', kind: 'browser' as const, lastSeen: '2026-12-11T10:00:00Z' }]
    const { computer } = machine({ devices: () => devices })
    await computer.register(HUB, CODE)
    await computer.beat()
    expect(hub.beats.at(-1)).toEqual({ origin: DESK, name: 'Desktop', platform: 'win32', devices })
    expect(computer.info().lastCheckIn).toBeGreaterThan(0)
  })

  it('says nothing while private access is off, and keeps its registration when the hub can’t be reached', async () => {
    const { st, map, computer } = machine()
    await computer.register(HUB, CODE)
    st.settings.mobileEnabled = false
    await computer.beat()
    expect(hub.beats).toEqual([])
    st.settings.mobileEnabled = true
    const down = new ConnectHub({ store: { state: st, save: () => undefined } as unknown as Store, secrets: secretStore(map), address: () => DESK, enabled: () => true, name: () => 'Desktop', platform: 'win32', hubUrl: () => HUB, fetch: (() => Promise.reject(new Error('offline'))) as unknown as typeof fetch })
    made.push(down)
    await down.beat()
    expect(down.info()).toMatchObject({ registered: true, lastError: expect.stringContaining('Could not reach hub.test') })
  })

  it('ends its registration when the hub no longer knows it, and says why', async () => {
    const { map, computer } = machine()
    await computer.register(HUB, CODE)
    hub.rows.clear()
    await computer.beat()
    expect(computer.info()).toMatchObject({ registered: false, lastError: expect.stringContaining('no longer knows this computer') })
    expect(map.has('connect:machine')).toBe(false)
  })
})

describe('leaving', () => {
  it('tells the hub, and forgets the secret and the key, so tickets stop being accepted', async () => {
    const { st, map, computer } = machine()
    await computer.register(HUB, CODE)
    await computer.leave()
    expect(hub.rows.size).toBe(0)
    expect(computer.info().registered).toBe(false)
    expect(map.size).toBe(0)
    expect(st.connectHub).toBeUndefined()
    expect(st.settings.connectHubKey).toBe('')
  })
})

describe('signing in with GitHub, the device flow', () => {
  type Answer = Record<string, unknown> | 'drop'
  /** GitHub and the hub as a computer sees them. `answers` is what GitHub says to each poll in turn; `gate` holds the wait. */
  function world(answers: Answer[], over: { expiresIn?: number; deviceError?: string; interval?: number; gate?: Promise<void> } = {}) {
    const requests: Array<{ url: string; form: Record<string, string> }> = []
    const sleeps: number[] = []
    let clock = 1_000_000
    let polls = 0
    const routed = (async (url: string, init?: RequestInit) => {
      if (String(url).startsWith(HUB)) return hub.fetch(url, init)
      const form = Object.fromEntries(new URLSearchParams(String(init?.body ?? '')))
      requests.push({ url: String(url), form })
      if (String(url).endsWith('/login/device/code')) {
        if (over.deviceError) return new Response(JSON.stringify({ error: over.deviceError }))
        return new Response(JSON.stringify({ device_code: 'dc-1234', user_code: 'WDJB-MJHT', verification_uri: 'https://github.com/login/device', expires_in: over.expiresIn ?? 900, interval: over.interval ?? 5 }))
      }
      const answer = answers[Math.min(polls++, answers.length - 1)]
      if (answer === 'drop') throw new Error('connection reset')
      return new Response(JSON.stringify(answer))
    }) as unknown as typeof fetch
    const changes = { n: 0 }
    const m = machine({ fetch: routed, sleep: async (ms) => { sleeps.push(ms); clock += ms; await over.gate }, now: () => clock, onChange: () => { changes.n++ } })
    return { ...m, requests, sleeps, changes }
  }
  const done = (computer: ConnectHub) => vi.waitFor(() => expect(computer.info().phase).not.toMatch(/waiting|registering/))

  it('asks for a code, shows it at once, polls at GitHub’s pace, and registers under the account that entered it', async () => {
    const w = world([{ error: 'authorization_pending' }, { error: 'slow_down' }, { error: 'authorization_pending' }, { access_token: 'gho_device_token', token_type: 'bearer' }])
    const started = await w.computer.signIn()
    expect(started).toMatchObject({ phase: 'waiting', registered: false, hubUrl: HUB, signIn: { code: 'WDJB-MJHT', url: 'https://github.com/login/device' } })
    // Asking again while one is waiting shows that one; it doesn't ask GitHub for another code.
    expect((await w.computer.signIn()).signIn!.code).toBe('WDJB-MJHT')
    await done(w.computer)
    expect(w.computer.info()).toMatchObject({ phase: 'registered', registered: true, login: 'alice', name: 'Desktop' })
    expect(w.computer.info().signIn).toBeUndefined()
    // GitHub's own pace: its interval, then five seconds longer after slow_down.
    expect(w.sleeps).toEqual([5000, 5000, 10_000, 10_000])
    expect(w.requests[0]).toEqual({ url: 'https://github.com/login/device/code', form: { client_id: 'client-id' } })
    expect(w.requests[1].form).toEqual({ client_id: 'client-id', device_code: 'dc-1234', grant_type: 'urn:ietf:params:oauth:grant-type:device_code' })
    expect(w.st.connectHub).toMatchObject({ userId: '1', login: 'alice' })
    expect(w.st.settings.connectHubKey).toBe(KEY)
    // GitHub's token went to the hub once and is kept nowhere.
    expect(JSON.stringify(w.st) + JSON.stringify([...w.map.values()])).not.toContain('gho_device_token')
    expect(w.changes.n).toBeGreaterThanOrEqual(3)
  })

  it('says what went wrong in words the person can act on, and lets them start again', async () => {
    const cases: Array<[Answer, string]> = [
      [{ error: 'expired_token' }, 'ran out'],
      [{ error: 'access_denied' }, 'declined on GitHub'],
      [{ error: 'device_flow_disabled' }, 'Enable Device Flow'],
      [{ error: 'incorrect_client_credentials' }, 'incorrect_client_credentials']
    ]
    for (const [answer, words] of cases) {
      const w = world([answer])
      await w.computer.signIn()
      await done(w.computer)
      expect(w.computer.info(), words).toMatchObject({ phase: 'failed', registered: false, lastError: expect.stringContaining(words) })
      expect(w.computer.info().signIn).toBeUndefined()
      // Not stuck: asking again gives a new code.
      expect((await w.computer.signIn()).phase).toBe('waiting')
    }
  })

  it('says so before showing a code when the hub’s GitHub app has device sign-in off', async () => {
    const w = world([], { deviceError: 'device_flow_disabled' })
    await expect(w.computer.signIn()).rejects.toThrow('Enable Device Flow')
    expect(w.computer.info().phase).toBe('idle')
  })

  it('gives up when the code’s fifteen minutes are gone', async () => {
    const w = world([{ error: 'authorization_pending' }], { expiresIn: 12, interval: 5 })
    await w.computer.signIn()
    await done(w.computer)
    expect(w.computer.info()).toMatchObject({ phase: 'failed', lastError: expect.stringContaining('ran out') })
  })

  it('stops when cancelled, and never registers after', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const w = world([{ access_token: 'gho_device_token' }], { gate })
    await w.computer.signIn()
    const info = w.computer.cancelSignIn()
    expect(info.phase).toBe('idle')
    expect(info.signIn).toBeUndefined()
    release()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(w.computer.info().registered).toBe(false)
    expect(w.requests.filter((r) => r.url.endsWith('/access_token'))).toEqual([])
    expect(hub.rows.size).toBe(0)
  })

  it('carries on through a dropped connection, and gives up after three in a row', async () => {
    const flaky = world(['drop', 'drop', { access_token: 'gho_device_token' }])
    await flaky.computer.signIn()
    await done(flaky.computer)
    expect(flaky.computer.info().phase).toBe('registered')
    const down = world(['drop'])
    await down.computer.signIn()
    await done(down.computer)
    expect(down.computer.info()).toMatchObject({ phase: 'failed', lastError: expect.stringContaining('Could not reach github.com') })
  })

  it('fails with the hub’s own words when the hub does not accept GitHub’s token', async () => {
    const w = world([{ access_token: 'gho_someone_elses_token' }])
    await w.computer.signIn()
    await done(w.computer)
    expect(w.computer.info()).toMatchObject({ phase: 'failed', registered: false, lastError: 'GitHub did not recognise that sign-in.' })
  })

  it('will not start while linked, without private access, or against something that is not a hub', async () => {
    const w = world([{ error: 'authorization_pending' }])
    w.st.settings.mobileEnabled = false
    await expect(w.computer.signIn()).rejects.toThrow('private access')
    const lost = machine({ fetch: (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch })
    await expect(lost.computer.signIn()).rejects.toThrow('did not answer like a Foreman hub')
    const linked = machine()
    await linked.computer.register(HUB, CODE)
    await expect(linked.computer.signIn()).rejects.toThrow('already linked')
  })

  it('starts one sign-in, not two, when the button is clicked twice', async () => {
    const w = world([{ error: 'authorization_pending' }])
    const [first, second] = await Promise.all([w.computer.signIn(), w.computer.signIn()])
    expect(first.signIn!.code).toBe('WDJB-MJHT')
    expect(second.signIn!.code).toBe('WDJB-MJHT')
    expect(w.requests.filter((r) => r.url.endsWith('/login/device/code'))).toHaveLength(1)
  })

  it('says a hub that makes no tunnels cannot help a computer with no address, before asking GitHub for anything', async () => {
    const asked: string[] = []
    const watched = (async (url: string, init?: RequestInit) => { asked.push(String(url)); return hub.fetch(url, init) }) as unknown as typeof fetch
    const bare = machine({ fetch: watched, tunnel: { start: vi.fn(), stop: vi.fn(), info: () => ({ state: 'off' as const }) }, adoptAddress: vi.fn() })
    bare.st.settings.mobileUrl = ''
    bare.st.settings.mobileEnabled = false
    await expect(bare.computer.signIn()).rejects.toThrow('does not make tunnels')
    expect(asked).toEqual([`${HUB}/api/config`])
  })
})

describe('the phone app’s client', () => {
  /** Everything the app talks to: GitHub (device flow), the hub, and a computer that answers `redeem` as given. */
  function internet(redeemAs: (init: RequestInit | undefined) => Response = () => new Response('{}', { status: 500 })) {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const u = String(url)
      if (u.startsWith(HUB)) return hub.fetch(u, init)
      if (u.endsWith('/login/device/code')) return new Response(JSON.stringify({ device_code: 'dc', user_code: 'WDJB-MJHT', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 }))
      if (u.endsWith('/login/oauth/access_token')) return new Response(JSON.stringify({ access_token: 'gho_device_token' }))
      if (u === `${DESK}/api/connect/redeem`) return redeemAs(init)
      return new Response('{}', { status: 404 })
    })
  }
  const signedIn = async (): Promise<HubSession> => {
    const session = await (await beginSignIn(HUB, async () => undefined)).finish(() => false)
    if (!session) throw new Error('not signed in')
    return session
  }

  it('signs in with GitHub’s device flow, lists the account’s computers, and asks for a ticket for this phone’s tag', async () => {
    internet()
    const { computer } = machine()
    await computer.register(HUB, CODE)
    const flow = await beginSignIn(HUB, async () => undefined)
    expect(flow.device).toMatchObject({ code: 'WDJB-MJHT', url: 'https://github.com/login/device' })
    const session = await flow.finish(() => false)
    expect(session).toMatchObject({ hubUrl: HUB, login: 'alice' })
    expect(session!.expiresAt).toBeGreaterThan(Date.now() + 80_000_000)
    const listed = await listComputers(session!)
    expect(listed).toEqual([expect.objectContaining({ id: 'machine-1', name: 'Desktop', origin: DESK, online: true, checksIn: true })])
    expect(await ticketFor(session!, listed[0].id, TAG)).toEqual({ origin: DESK, ticket: `ticket-for.${TAG}` })
  })

  it('stops quietly when the person walks away, and says in words what GitHub said when it went wrong', async () => {
    internet()
    expect(await (await beginSignIn(HUB, async () => undefined)).finish(() => true)).toBeNull()
    const cases: Array<[Record<string, unknown>, string]> = [[{ error: 'expired_token' }, 'ran out'], [{ error: 'access_denied' }, 'declined on GitHub'], [{ error: 'bad_verification_code' }, 'bad_verification_code']]
    for (const [answer, words] of cases) {
      vi.stubGlobal('fetch', async (url: string) => {
        if (String(url).startsWith(HUB)) return new Response(JSON.stringify({ githubClientId: 'client-id' }))
        if (String(url).endsWith('/login/device/code')) return new Response(JSON.stringify({ device_code: 'dc', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 }))
        return new Response(JSON.stringify(answer))
      })
      await expect((await beginSignIn(HUB, async () => undefined)).finish(() => false), words).rejects.toThrow(words)
    }
  })

  it('goes at GitHub’s pace, and gives up after three dropped connections in a row', async () => {
    const waits: number[] = []
    let polls = 0
    vi.stubGlobal('fetch', async (url: string) => {
      if (String(url).startsWith(HUB)) return new Response(JSON.stringify({ githubClientId: 'client-id' }))
      if (String(url).endsWith('/login/device/code')) return new Response(JSON.stringify({ device_code: 'dc', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 }))
      if (++polls === 1) return new Response(JSON.stringify({ error: 'slow_down' }))
      throw new Error('offline')
    })
    const flow = await beginSignIn(HUB, async (ms) => void waits.push(ms))
    await expect(flow.finish(() => false)).rejects.toThrow("Can't reach github.com")
    expect(waits).toEqual([5000, 10_000, 10_000, 10_000])
  })

  it('knows when the hub no longer takes its token, and when the hub is not a hub', async () => {
    internet()
    const session = await signedIn()
    await expect(listComputers({ ...session, token: 'garbage.token' })).rejects.toBeInstanceOf(HubSignedOut)
    await expect(ticketFor({ ...session, token: 'garbage.token' }, 'x', TAG)).rejects.toBeInstanceOf(HubSignedOut)
    vi.stubGlobal('fetch', async () => new Response('<html>nope</html>', { status: 200 }))
    await expect(beginSignIn('https://elsewhere.test', async () => undefined)).rejects.toThrow('did not answer like a Foreman hub')
    await expect(beginSignIn('http://elsewhere.test', async () => undefined)).rejects.toThrow('https')
  })

  it('hands the computer the ticket from the computer’s own origin, and reads a credential or a request to approve', async () => {
    let received: { body: Record<string, unknown>; origin?: string } | null = null
    internet((init) => {
      received = { body: JSON.parse(String(init?.body)), origin: (init?.headers as Record<string, string>).Origin }
      return new Response(JSON.stringify({ id: 'req-1', code: '123456', expiresAt: 1234 }))
    })
    expect(await redeem(DESK, 'the.ticket', 'Pixel')).toEqual({ state: 'waiting', id: 'req-1', code: '123456', expiresAt: 1234 })
    expect(received).toEqual({ body: { ticket: 'the.ticket', name: 'Pixel', kind: 'phone', client: 'app' }, origin: DESK })
    internet(() => new Response(JSON.stringify({ state: 'approved', credential: 'dev.secret' })))
    expect(await redeem(DESK, 'the.ticket', 'Pixel')).toEqual({ state: 'approved', credential: 'dev.secret' })
  })

  it('says what to do when the computer refuses, is too old, or is tried too often', async () => {
    internet(() => new Response(JSON.stringify({ error: 'That sign-in link is not valid.' }), { status: 403 }))
    await expect(redeem(DESK, 't', 'Pixel')).rejects.toThrow('That sign-in link is not valid.')
    internet(() => new Response('{}', { status: 403 }))
    await expect(redeem(DESK, 't', 'Pixel')).rejects.toThrow('Remote access')
    internet(() => new Response('{}', { status: 429 }))
    await expect(redeem(DESK, 't', 'Pixel')).rejects.toThrow('Too many tries')
    internet(() => new Response('{}', { status: 200 }))
    await expect(redeem(DESK, 't', 'Pixel')).rejects.toThrow('Update Foreman')
    vi.stubGlobal('fetch', async () => { throw new Error('offline') })
    await expect(redeem(DESK, 't', 'Pixel')).rejects.toThrow("Can't reach desk.example.com")
  })
})
