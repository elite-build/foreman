// This computer's side of the hub (docs/connect.md): it signs in with GitHub, or joins with a one-time code the
// hub showed, registers once, then checks in every minute so the hub can list it and say whether it is on. The hub gets a
// name, an address, a platform, which devices came in through it and a clock tick; it never gets a credential that opens
// this computer (signing in is a ticket, connect.ts).
//
// Signing in is GitHub's device flow: the computer asks GitHub for a code, shows it, and polls until the person has
// entered it at github.com/login/device. GitHub's answer is a token for the hub's own OAuth app, which the computer hands
// to the hub once, to register under that account, and keeps nowhere.
import type { ConnectDeviceReport, ConnectHubInfo, ConnectPhase, TunnelState } from '../shared/connectHub'
import type { SecretStore } from './secrets'
import type { Store } from './store'

const BEAT_MS = 60_000
const REQUEST_MS = 10_000
/** The check-in secret's name in the vault. It is never in state.json, Settings, a backup or an export. */
const SECRET = 'connect:machine'
/** The token the hub's tunnel runs with: also only in the vault. */
const TUNNEL_SECRET = 'connect:tunnel-token'
/** What the hub makes a tunnel's address of: twelve characters of the computer's id under its tunnel zone. */
const TUNNEL_HOST = /^[a-z0-9]{12}\.[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/
const CODE = /^FM-[A-Z0-9]{5}-[A-Z0-9]{5}$/
const NO_TUNNELS = 'This hub does not make tunnels, and this computer has no public address. Set devices.mobile-url to one and turn devices.mobile on, then sign in.'
const PRIVATE_FIRST = 'Turn on private access first: set devices.mobile-url to this computer’s public https address, then turn devices.mobile on.'
/** GitHub lets a person have 15 minutes to enter the code; a poll that fails this many times in a row is given up. */
const POLL_FAILURES = 3
/** How long the hub's answer to "do you make tunnels?" is kept before Settings asks again. */
const CONFIG_MS = 5 * 60_000

export interface ConnectHubDeps {
  store: Store
  secrets: SecretStore
  /** Its private address, the one the hub sends a browser to. */
  address(): string
  /** Private access is on, so there is something to reach. */
  enabled(): boolean
  /** The name the hub lists it by. */
  name(): string
  platform: string
  /** The hub a sign-in goes to (`devices.connect-hub-url`). */
  hubUrl(): string
  /** The devices that came in through the hub, for each check-in. */
  devices?(): ConnectDeviceReport[]
  /** Runs the hub's tunnel (src/main/tunnel/cloudflared.ts). Without it a computer needs an address of its own. */
  tunnel?: { start(token: string): void; stop(): void; info(): { state: TunnelState; error?: string } }
  /** Turns private access on at the tunnel's address, and off again when the tunnel goes. */
  adoptAddress?(url: string): Promise<void>
  releaseAddress?(url: string): Promise<void>
  /** Something Settings draws changed. */
  onChange?(): void
  fetch?: typeof fetch
  /** Waits; a test makes it instant. */
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

/** `https://hub.example.com`, or plain http on this computer for developing the hub; nothing after the host. */
export function hubOrigin(text: string): string {
  let url: URL
  try { url = new URL(text.trim()) } catch { throw new Error('Give the hub’s address, like https://app.example.com.') }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('Use the hub’s https address with no path, like https://app.example.com.')
  }
  return url.origin
}

/** One sign-in in progress. */
interface Flow {
  phase: 'waiting' | 'registering'
  code: string
  url: string
  expiresAt: number
  cancelled: boolean
}

export class ConnectHub {
  private timer: NodeJS.Timeout | null = null
  private flow: Flow | null = null
  private starting: Promise<ConnectHubInfo> | null = null
  private lastCheckIn: number | undefined
  private lastError: string | undefined
  /** The hub's last answer to whether it makes tunnels: for which hub, when, and what it said. */
  private hubConfig: { hub: string; at: number; tunnels: boolean } | undefined

  constructor(private deps: ConnectHubDeps) {}

  private get now(): number { return (this.deps.now ?? Date.now)() }
  private changed(): void { this.deps.onChange?.() }

  info(): ConnectHubInfo {
    const hub = this.deps.store.state.connectHub
    const registered = Boolean(hub && this.deps.secrets.appSecret(SECRET))
    let hubUrl = ''
    if (registered) hubUrl = hub!.url
    else { try { hubUrl = hubOrigin(this.deps.hubUrl()) } catch { hubUrl = this.deps.hubUrl() } }
    const phase: ConnectPhase = this.flow ? this.flow.phase : registered ? 'registered' : this.lastError ? 'failed' : 'idle'
    return {
      registered,
      phase,
      hubUrl,
      machineId: registered ? hub!.machineId : '',
      name: registered ? hub!.name : '',
      address: this.deps.address(),
      ...(registered && hub!.login ? { login: hub!.login } : {}),
      ...(registered && hub!.tunnel && this.deps.tunnel ? { tunnel: { hostname: hub!.tunnel.hostname, ...this.deps.tunnel.info() } } : {}),
      ...(this.flow && this.flow.phase === 'waiting' ? { signIn: { code: this.flow.code, url: this.flow.url, expiresAt: this.flow.expiresAt } } : {}),
      ...(!registered && this.hubConfig?.hub === hubUrl ? { hubMakesTunnels: this.hubConfig.tunnels } : {}),
      ...(this.lastCheckIn ? { lastCheckIn: this.lastCheckIn } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {})
    }
  }

  /**
   * What `info` says, having first asked the hub whether it makes tunnels when that matters: this computer isn't linked and
   * has no address of its own, so a sign-in depends on it. The answer is kept a few minutes; a hub that can't be reached
   * leaves it unknown.
   */
  async describe(): Promise<ConnectHubInfo> {
    const linked = this.deps.store.state.connectHub && this.deps.secrets.appSecret(SECRET)
    if (!linked && !this.deps.address() && this.deps.tunnel) {
      let hub = ''
      try { hub = hubOrigin(this.deps.hubUrl()) } catch { /* an address that isn't a hub's: info says so */ }
      if (hub && !(this.hubConfig?.hub === hub && this.now - this.hubConfig.at < CONFIG_MS)) {
        const config = await this.request(`${hub}/api/config`, { method: 'GET' }).catch(() => null)
        if (config?.status === 200) this.hubConfig = { hub, at: this.now, tunnels: config.body.tunnels === true }
      }
    }
    return this.info()
  }

  /**
   * Starts signing in with GitHub: asks for a code, and answers with it at once while polling goes on in the background.
   * Asking again while one is waiting shows that one.
   */
  signIn(): Promise<ConnectHubInfo> {
    if (this.flow) return Promise.resolve(this.info())
    // A second click while the first is still asking GitHub for its code shares that answer, instead of asking again.
    this.starting ??= this.beginSignIn().finally(() => void (this.starting = null))
    return this.starting
  }

  private async beginSignIn(): Promise<ConnectHubInfo> {
    const linked = this.deps.store.state.connectHub
    if (linked && this.deps.secrets.appSecret(SECRET)) throw new Error(`This computer is already linked to ${linked.url}. Leave it first with \`foreman connect leave\`.`)
    // No address of its own: the hub makes a tunnel (`address` stays empty, and registration asks for one).
    const address = this.checkAddress()
    const hub = hubOrigin(this.deps.hubUrl())
    const config = await this.request(`${hub}/api/config`, { method: 'GET' })
    const clientId = typeof config.body.githubClientId === 'string' ? config.body.githubClientId : ''
    if (config.status !== 200 || !clientId) throw new Error('That did not answer like a Foreman hub.')
    this.hubConfig = { hub, at: this.now, tunnels: config.body.tunnels === true }
    if (!address && config.body.tunnels !== true) throw new Error(NO_TUNNELS)
    const device = await this.githubForm('https://github.com/login/device/code', { client_id: clientId })
    if (device.error === 'device_flow_disabled') throw new Error('Device sign-in is off for the hub’s GitHub app. On github.com/settings/developers open the app and tick Enable Device Flow.')
    const { device_code: deviceCode, user_code: userCode, verification_uri: url } = device
    if (typeof deviceCode !== 'string' || typeof userCode !== 'string' || typeof url !== 'string') throw new Error(`GitHub did not give a code${typeof device.error === 'string' ? ` (${device.error})` : ''}.`)
    const flow: Flow = { phase: 'waiting', code: userCode, url, expiresAt: this.now + (typeof device.expires_in === 'number' ? device.expires_in : 900) * 1000, cancelled: false }
    this.flow = flow
    this.lastError = undefined
    this.changed()
    const interval = (typeof device.interval === 'number' && device.interval > 0 ? device.interval : 5) * 1000
    void this.poll(flow, hub, clientId, deviceCode, interval, address).finally(() => {
      if (this.flow === flow) this.flow = null
      this.changed()
    })
    return this.info()
  }

  /**
   * The address to register with, or '' when the hub should make a tunnel because this computer has none. An address that is
   * set but not turned on is the person's to sort out; it isn't replaced.
   */
  private checkAddress(): string {
    const address = this.deps.address()
    if (!address && this.deps.tunnel && this.deps.adoptAddress) return ''
    if (!this.deps.enabled() || !address) throw new Error(PRIVATE_FIRST)
    return address
  }

  /** Gives up a sign-in that is waiting for GitHub. */
  cancelSignIn(): ConnectHubInfo {
    if (this.flow) {
      this.flow.cancelled = true
      this.flow = null
      this.changed()
    }
    return this.info()
  }

  /** Waits for GitHub to say the code was entered, then registers. Ends by clearing `flow` (signIn's finally). */
  private async poll(flow: Flow, hub: string, clientId: string, deviceCode: string, startInterval: number, address: string): Promise<void> {
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref()))
    let interval = startInterval
    let failures = 0
    while (!flow.cancelled) {
      await sleep(interval)
      if (flow.cancelled) return
      if (this.now >= flow.expiresAt) return this.failSignIn(flow, 'The code ran out. Start again for a new one.')
      let answer: Record<string, unknown>
      try {
        answer = await this.githubForm('https://github.com/login/oauth/access_token', { client_id: clientId, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' })
        failures = 0
      } catch (err) {
        // A dropped connection isn't the end of the code's fifteen minutes; three in a row is.
        if (++failures < POLL_FAILURES) continue
        return this.failSignIn(flow, err instanceof Error ? err.message : String(err))
      }
      if (typeof answer.access_token === 'string') return this.registerWithToken(flow, hub, answer.access_token, address)
      switch (answer.error) {
        case 'authorization_pending': break
        // GitHub says to wait five seconds longer than before, and may say how long in all.
        case 'slow_down': interval = typeof answer.interval === 'number' && answer.interval * 1000 > interval ? answer.interval * 1000 : interval + 5000; break
        case 'expired_token': return this.failSignIn(flow, 'The code ran out. Start again for a new one.')
        case 'access_denied': return this.failSignIn(flow, 'The sign-in was declined on GitHub.')
        case 'device_flow_disabled': return this.failSignIn(flow, 'Device sign-in is off for the hub’s GitHub app. Tick Enable Device Flow in its settings on GitHub.')
        default: return this.failSignIn(flow, `GitHub answered ${typeof answer.error === 'string' ? answer.error : 'with something unexpected'}.`)
      }
    }
  }

  private failSignIn(flow: Flow, message: string): void {
    if (flow.cancelled) return
    this.lastError = message
  }

  /** The token GitHub gave goes to the hub once, to register under that account, and is kept nowhere. */
  private async registerWithToken(flow: Flow, hub: string, token: string, address: string): Promise<void> {
    flow.phase = 'registering'
    this.changed()
    try {
      const name = this.deps.name()
      const reply = await this.request(`${hub}/api/machines/register-github`, { method: 'POST', body: { githubToken: token, name, platform: this.deps.platform, ...(address ? { origin: address } : { managedTunnel: true }) } })
      if (flow.cancelled) return
      if (reply.status !== 200) throw new Error(typeof reply.body.error === 'string' ? reply.body.error : `The hub answered ${reply.status}.`)
      await this.save(hub, name, reply.body)
    } catch (err) {
      this.failSignIn(flow, err instanceof Error ? err.message : String(err))
    }
  }

  /** Joins with the one-time code the hub's Add machine showed, pins the hub's ticket key, and starts checking in. */
  async register(hubUrl: string, rawCode: string): Promise<ConnectHubInfo> {
    const hub = hubOrigin(hubUrl)
    const linked = this.deps.store.state.connectHub
    // Joining the same hub again takes over its own row; another hub, or a tunnel the hub made, would be left behind.
    if (linked && this.deps.secrets.appSecret(SECRET) && (linked.url !== hub || linked.tunnel)) throw new Error(`This computer is already linked to ${linked.url}. Leave it first with \`foreman connect leave\`.`)
    const code = rawCode.replace(/\s+/g, '').toUpperCase()
    if (!CODE.test(code)) throw new Error('The code looks like FM-XXXXX-XXXXX. Make a new one on the hub with Add machine.')
    const address = this.checkAddress()
    const name = this.deps.name()
    const reply = await this.request(`${hub}/api/machines/register`, { method: 'POST', body: { code, name, platform: this.deps.platform, ...(address ? { origin: address } : { managedTunnel: true }) } })
    if (reply.status !== 200) throw new Error(typeof reply.body.error === 'string' ? reply.body.error : `The hub answered ${reply.status}.`)
    await this.save(hub, name, reply.body)
    return this.info()
  }

  /** What a registration answers: kept in the vault and state, the hub's key and the owner pinned, check-ins started. */
  private async save(hub: string, name: string, body: Record<string, unknown>): Promise<void> {
    const { id, secret, key, uid, login, tunnel } = body
    if (typeof id !== 'string' || !id || typeof secret !== 'string' || !secret || typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error('That did not answer like a Foreman hub.')
    // Whose computer this is: from now on only that GitHub account's tickets are taken (src/main/connect.ts).
    const userId = typeof uid === 'string' && /^\d{1,20}$/.test(uid) ? uid : undefined
    if (!userId) throw new Error('That hub is older than this Foreman and can’t say whose computer this is. Update the hub, then sign in again.')
    let made: { hostname: string; token: string } | undefined
    if (tunnel !== undefined) {
      const { hostname, token } = (tunnel && typeof tunnel === 'object' ? tunnel : {}) as { hostname?: unknown; token?: unknown }
      if (typeof hostname !== 'string' || !TUNNEL_HOST.test(hostname) || typeof token !== 'string' || !token) throw new Error('The hub’s tunnel did not come in a form this Foreman understands.')
      made = { hostname, token }
    }
    const { store } = this.deps
    if (made) {
      // Private access goes on at the tunnel's address before anything is kept; if it can't (the port is taken), the hub is told to forget us.
      try {
        if (!this.deps.adoptAddress) throw new Error('This Foreman cannot run a tunnel.')
        await this.deps.adoptAddress(`https://${made.hostname}`)
      } catch (err) {
        await this.request(`${hub}/api/machines/leave`, { method: 'POST', body: {}, bearer: `${id}.${secret}` }).catch(() => undefined)
        throw err
      }
      this.deps.secrets.setAppSecret(TUNNEL_SECRET, made.token)
    }
    this.deps.secrets.setAppSecret(SECRET, secret)
    store.state.connectHub = { url: hub, machineId: id, name, userId, ...(typeof login === 'string' && login ? { login: login.slice(0, 60) } : {}), ...(made ? { tunnel: { hostname: made.hostname } } : {}) }
    // The hub's own public key, over its own TLS and with a sign-in only its owner could have made: the key tickets are checked against.
    store.state.settings.connectHubKey = key
    store.save()
    this.lastCheckIn = this.now
    this.lastError = undefined
    this.start(false)
    this.changed()
  }

  /** Tells the hub (if it will listen) and forgets it: no more check-ins, and its tickets stop being accepted. */
  async leave(): Promise<ConnectHubInfo> {
    const hub = this.deps.store.state.connectHub
    const secret = this.deps.secrets.appSecret(SECRET)
    if (hub && secret) await this.request(`${hub.url}/api/machines/leave`, { method: 'POST', body: {}, bearer: `${hub.machineId}.${secret}` }).catch(() => undefined)
    this.forget(undefined, true)
    return this.info()
  }

  /**
   * Begins the one-minute check-ins; it says nothing while this computer isn't registered. Safe to call again. At startup
   * the first one goes at once; right after registering there is nothing to add, the hub has just heard from this computer.
   */
  start(immediate = true): void {
    this.runTunnel()
    if (this.timer) return
    if (immediate) void this.beat()
    this.timer = setInterval(() => void this.beat(), BEAT_MS)
    this.timer.unref()
  }

  /** Runs the tunnel the hub made, if this computer has one; starting it again with the same token changes nothing. */
  private runTunnel(): void {
    const token = this.deps.store.state.connectHub?.tunnel ? this.deps.secrets.appSecret(TUNNEL_SECRET) : null
    if (!this.deps.tunnel) return
    // Only while private access is on and bound: with it off (its port was taken), the tunnel would hand the internet to whatever holds it.
    if (token && this.deps.enabled()) this.deps.tunnel.start(token)
    else this.deps.tunnel.stop()
  }

  close(): void {
    this.deps.tunnel?.stop()
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.flow) this.flow.cancelled = true
    this.flow = null
  }

  /** One check-in. Public so a test can drive it. A hub that no longer knows this computer ends the registration. */
  async beat(): Promise<void> {
    const hub = this.deps.store.state.connectHub
    const secret = this.deps.secrets.appSecret(SECRET)
    this.runTunnel()
    const address = this.deps.address()
    if (!hub || !secret || !address || !this.deps.enabled()) return
    try {
      const devices = this.deps.devices?.()
      const reply = await this.request(`${hub.url}/api/machines/heartbeat`, { method: 'POST', body: { origin: address, name: this.deps.name(), platform: this.deps.platform, ...(devices ? { devices } : {}) }, bearer: `${hub.machineId}.${secret}` })
      if (reply.status === 401) return this.forget('The hub no longer knows this computer. Sign in again from Settings, or run `foreman connect`.')
      if (reply.status !== 200) throw new Error(`The hub answered ${reply.status}.`)
      this.lastCheckIn = this.now
      if (this.lastError) {
        this.lastError = undefined
        this.changed()
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message !== this.lastError) {
        this.lastError = message
        this.changed()
      }
    }
  }

  private forget(error: string | undefined, clearKey = false): void {
    const { store } = this.deps
    const tunnel = store.state.connectHub?.tunnel
    if (tunnel) {
      // The tunnel is the hub's to take down; here it stops, and private access goes off if it was on only for this.
      this.deps.tunnel?.stop()
      this.deps.secrets.setAppSecret(TUNNEL_SECRET, null)
      const url = `https://${tunnel.hostname}`
      if (this.deps.address() === url) void this.deps.releaseAddress?.(url).catch((err: unknown) => console.error('Connect tunnel:', err))
    }
    delete store.state.connectHub
    this.deps.secrets.setAppSecret(SECRET, null)
    if (clearKey) store.state.settings.connectHubKey = ''
    store.save()
    this.lastCheckIn = undefined
    this.lastError = error
    this.changed()
  }

  /** A request to the hub: JSON in and out, no redirects, a timeout. A refusal is an answer, not an error. */
  private async request(url: string, options: { method: 'GET' | 'POST'; body?: Record<string, unknown>; form?: Record<string, string>; bearer?: string }): Promise<{ status: number; body: Record<string, unknown> }> {
    let response: Response
    const content = options.form ? new URLSearchParams(options.form).toString() : options.body ? JSON.stringify(options.body) : undefined
    try {
      response = await (this.deps.fetch ?? fetch)(url, {
        method: options.method,
        headers: { Accept: 'application/json', ...(options.form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.bearer ? { Authorization: `Bearer ${options.bearer}` } : {}) },
        ...(content !== undefined ? { body: content } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_MS)
      })
    } catch (err) {
      throw new Error(`Could not reach ${new URL(url).host}: ${err instanceof Error ? err.message : String(err)}`)
    }
    let value: unknown
    try { value = await response.json() } catch { value = {} }
    return { status: response.status, body: value && typeof value === 'object' ? (value as Record<string, unknown>) : {} }
  }

  /** GitHub's OAuth endpoints: form in, JSON out (they answer 200 with an `error` field for "not yet"). */
  private async githubForm(url: string, params: Record<string, string>): Promise<Record<string, unknown>> {
    return (await this.request(url, { method: 'POST', form: params })).body
  }
}
