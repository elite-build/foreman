// One paired computer, live: the socket (docs/server.md §6), its snapshot and pending requests, and calls into the same
// API the window uses, under the scopes this phone was approved with. The demo computer (src/demo) has the same shape.
import type { View } from '@shared/api'
import { API_PROTOCOL, outdatedSide, type ProtocolRange } from '@shared/protocol'
import type { Api, AppSnapshot, ApprovalRequest, MainEvent } from '@shared/types'
import Constants from 'expo-constants'

/**
 * The protocols this app speaks (src/shared/protocol.ts): up to the desktop's newest when it was built, and down to the
 * oldest it still knows how to talk to. Raise `min` only when dropping support for desktops that old.
 */
export const APP_PROTOCOL: ProtocolRange = { min: 1, max: API_PROTOCOL }
/** The app's own version (app.json), independent of the desktop's. */
export const APP_VERSION = Constants.expoConfig?.version ?? '0.0.0'

/** computerOutdated / appOutdated: no protocol in common, and which side has to update. */
export type Status = 'connecting' | 'live' | 'reconnecting' | 'signedOut' | 'off' | 'computerOutdated' | 'appOutdated'
export type Scope = 'read' | 'operate' | 'admin'

/** A paired computer as this phone keeps it (src/store/computers.ts). The credential is `<deviceId>.<secret>`. */
export interface Computer {
  id: string
  name: string
  baseUrl: string
  credential: string
  pairedAt: string
  demo?: boolean
}

export interface CallError extends Error {
  code?: 'refused' | 'unavailable' | 'failed' | 'offline'
}

/** What every screen reads from a computer, live or demo. */
export interface ComputerLink {
  readonly computer: Computer
  readonly status: Status
  readonly snapshot: AppSnapshot | null
  readonly approvals: readonly ApprovalRequest[]
  readonly scopes: readonly Scope[]
  /** The computer's own name from its welcome (the desktop's), or the saved one until then. */
  readonly serverName: string
  readonly serverVersion: string | null
  /** When the snapshot was last current (ms), for "as of 18:05" while the computer can't be reached. */
  readonly updatedAt: number | null
  call<K extends keyof Api>(method: K, ...args: Parameters<Api[K]>): Promise<Awaited<ReturnType<Api[K]>>>
  /** Which chat (sessionId) or workspace's terminals (workspaceId) to receive events for; null for neither. */
  view(view: View | null): void
  /** Called after any change to status, snapshot, approvals or scopes. */
  subscribe(listener: () => void): () => void
  /** Every event as it arrives, for screens that follow a chat (chat-item, chat-append, chat-reset). */
  onEvent(listener: (event: MainEvent) => void): () => void
  /**
   * Try again now (the app came back to the foreground, or the person tapped Retry). A link that says it is live checks
   * that the computer still answers, and reconnects if it doesn't.
   */
  retry(): void
  close(): void
}

type ServerFrame =
  | { t: 'welcome'; ok: true; session: { id: string; name: string; kind: string; scopes: Scope[] }; version: string; platform: string; name: string; seq: number; protocol?: number }
  | { t: 'welcome'; ok: false; refused: 'protocol' | 'version' | 'credential' | 'scope'; protocol?: ProtocolRange }
  | { t: 'reply'; id: number; ok: true; value: unknown }
  | { t: 'reply'; id: number; ok: false; error: string; code?: 'refused' | 'unavailable' | 'failed' }
  | { t: 'event'; seq: number; event: MainEvent }
  | { t: 'bye'; reason: 'revoked' | 'slow' | 'shutdown' | 'off' }
  | { t: 'pong' }

// React Native's WebSocket takes headers as a third argument; the DOM typing doesn't know it.
type NativeSocket = new (url: string, protocols: string[] | null, options: { headers: Record<string, string> }) => WebSocket

const BACKOFF_S = [1, 3, 5, 10, 20, 40, 60]
const PING_MS = 25_000
// No frame this long after a ping: the connection is gone without a close (the phone was locked, or changed networks).
// Shorter when the app comes back to the foreground, where someone is looking; longer on the regular ping, where a big
// frame still arriving on a slow network must not count as silence.
const PONG_MS = 15_000
const WAKE_PONG_MS = 5_000
// A try younger than this is left to finish when the app comes back; an older one is likely stuck on a network that was off.
const FRESH_TRY_MS = 3_000
const OFF_RETRY_MS = 60_000
const PROBE_MS = 8_000
// The first tries after a drop show "Connecting…", not "isn't reachable": after a phone is unlocked its Wi-Fi or Tailscale
// can take a few seconds to come back.
const QUIET_TRIES = 3
// A link that was up this long and then closed is tried again at once; one that closes sooner backs off, so a computer
// that drops the phone straight after its welcome isn't hammered.
const STEADY_MS = 10_000

export function originOf(baseUrl: string): string {
  return new URL(baseUrl).origin
}

function failure(message: string, code?: CallError['code']): CallError {
  const error: CallError = new Error(message)
  error.code = code
  return error
}

export class LiveLink implements ComputerLink {
  status: Status = 'connecting'
  snapshot: AppSnapshot | null = null
  approvals: ApprovalRequest[] = []
  scopes: Scope[] = []
  serverName: string
  serverVersion: string | null = null
  updatedAt: number | null = null

  private ws: WebSocket | null = null
  private nextId = 1
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  private listeners = new Set<() => void>()
  private eventListeners = new Set<(event: MainEvent) => void>()
  private currentView: View | null = null
  private attempt = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private pinger: ReturnType<typeof setInterval> | null = null
  // Armed by a ping, cleared by any frame from the computer.
  private deadline: ReturnType<typeof setTimeout> | null = null
  private closed = false
  private welcomed = false
  private liveSince = 0
  private openedAt = 0
  // While the first snapshot is being fetched, events that arrive are kept so the fetch can't overwrite newer ones.
  private syncing: { sawState: boolean; approvalEvents: MainEvent[] } | null = null

  constructor(readonly computer: Computer, private readonly deviceName: string, private readonly onRenamed?: (name: string) => void) {
    this.serverName = computer.name
  }

  start(): void {
    this.closed = false
    this.open()
  }

  close(): void {
    this.closed = true
    this.clearTimers()
    this.ws?.close()
    this.ws = null
    this.rejectAll('This computer was removed.')
  }

  retry(): void {
    if (this.closed || this.status === 'signedOut' || this.status === 'computerOutdated' || this.status === 'appOutdated') return
    // After the phone was locked a link can still say live while its connection is long gone: ask, and reconnect on silence.
    if (this.welcomed) return this.ping(WAKE_PONG_MS)
    // A try just started is left to finish; one started while the phone was locked may be stuck, so it starts over.
    if (this.ws && Date.now() - this.openedAt < FRESH_TRY_MS) return
    this.clearTimers()
    this.attempt = 0
    this.open()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  onEvent(listener: (event: MainEvent) => void): () => void {
    this.eventListeners.add(listener)
    return () => this.eventListeners.delete(listener)
  }

  view(view: View | null): void {
    this.currentView = view
    if (this.welcomed) this.send({ t: 'view', view: view ?? {} })
  }

  call<K extends keyof Api>(method: K, ...args: Parameters<Api[K]>): Promise<Awaited<ReturnType<Api[K]>>> {
    if (!this.ws || !this.welcomed) return Promise.reject(failure(`${this.serverName} isn't connected right now.`, 'offline'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      this.send({ t: 'call', id, method, args })
    })
  }

  private open(): void {
    this.clearTimers()
    // A socket still connecting (Retry tapped mid-attempt) is let go first, so the computer isn't left holding two.
    this.drop(`${this.serverName} disconnected.`)
    this.setStatus(this.waitingStatus())
    const url = this.computer.baseUrl.replace(/^http/, 'ws').replace(/\/$/, '') + '/api/ws'
    const Socket = WebSocket as unknown as NativeSocket
    const ws = new Socket(url, null, { headers: { Authorization: `Bearer ${this.computer.credential}`, Origin: originOf(this.computer.baseUrl) } })
    this.ws = ws
    this.welcomed = false
    this.openedAt = Date.now()
    ws.onopen = () => {
      if (this.ws !== ws) return
      this.send({ t: 'hello', protocol: APP_PROTOCOL.max, minProtocol: APP_PROTOCOL.min, version: APP_VERSION, client: { kind: 'phone', name: this.deviceName }, view: this.currentView ?? undefined })
    }
    ws.onmessage = (message) => {
      if (this.ws !== ws) return
      this.heard()
      let frame: ServerFrame
      try { frame = JSON.parse(String(message.data)) as ServerFrame } catch { return }
      this.receive(frame)
    }
    ws.onclose = () => {
      if (this.ws !== ws) return
      const wasWelcomed = this.welcomed
      this.ws = null
      this.welcomed = false
      this.clearTimers()
      this.rejectAll(`${this.serverName} disconnected.`)
      if (this.closed || this.status === 'signedOut' || this.status === 'computerOutdated' || this.status === 'appOutdated') return
      if (this.status === 'off') { this.later(OFF_RETRY_MS); return }
      // Refused before the welcome: React Native doesn't say why, so ask the routes whether this phone is still paired.
      if (!wasWelcomed) void this.probe()
      // A link that had been up dropped (the computer restarted, the phone woke): try again now, quietly.
      else if (Date.now() - this.liveSince >= STEADY_MS) { this.attempt = 0; this.open() }
      else this.backoff()
    }
    ws.onerror = () => undefined
  }

  private async probe(): Promise<void> {
    // A fetch to an address that isn't up yet (Tailscale still waking) can hang for minutes; the backoff mustn't wait on it.
    const abort = new AbortController()
    const cut = setTimeout(() => abort.abort(), PROBE_MS)
    try {
      const res = await fetch(this.computer.baseUrl.replace(/\/$/, '') + '/api/session', { headers: { Authorization: `Bearer ${this.computer.credential}` }, signal: abort.signal })
      if (res.status === 401) { this.setStatus('signedOut'); return }
    } catch { /* unreachable: try again on the backoff */ } finally { clearTimeout(cut) }
    if (this.closed || this.ws) return
    this.backoff()
  }

  private backoff(): void {
    this.later(BACKOFF_S[Math.min(this.attempt, BACKOFF_S.length - 1)] * 1000)
    this.attempt++
    this.setStatus(this.waitingStatus())
  }

  /** "Connecting…" for the first tries, "isn't reachable" once they have failed. */
  private waitingStatus(): Status {
    return this.attempt < QUIET_TRIES ? 'connecting' : 'reconnecting'
  }

  private ping(within = PONG_MS): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
    this.send({ t: 'ping' })
    // A shorter wait replaces a longer one already running.
    if (this.deadline) clearTimeout(this.deadline)
    this.deadline = setTimeout(() => { this.deadline = null; this.silent() }, within)
  }

  private heard(): void {
    if (this.deadline) clearTimeout(this.deadline)
    this.deadline = null
  }

  /** The computer stopped answering without the connection closing: let it go and connect again now. */
  private silent(): void {
    if (this.closed || !this.ws) return
    this.attempt = 0
    this.open()
  }

  /** Lets go of the current socket, if any, without its close starting another reconnect. */
  private drop(reason: string): void {
    const ws = this.ws
    if (!ws) return
    this.ws = null
    this.welcomed = false
    this.rejectAll(reason)
    ws.close()
  }

  private later(ms: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.timer = null; if (!this.closed) this.open() }, ms)
  }

  private receive(frame: ServerFrame): void {
    switch (frame.t) {
      case 'welcome':
        if (!frame.ok) {
          // A refusal without the server's range comes from a desktop older than ranges: that side is behind.
          if (frame.refused === 'credential' || frame.refused === 'scope') this.setStatus('signedOut')
          else this.setStatus(frame.protocol && outdatedSide(frame.protocol, APP_PROTOCOL) === 'client' ? 'appOutdated' : 'computerOutdated')
          this.ws?.close()
          return
        }
        this.welcomed = true
        this.attempt = 0
        this.scopes = frame.session.scopes
        this.serverVersion = frame.version
        if (frame.name && frame.name !== this.serverName) {
          this.serverName = frame.name
          this.onRenamed?.(frame.name)
        }
        this.liveSince = Date.now()
        if (this.pinger) clearInterval(this.pinger)
        this.pinger = setInterval(() => this.ping(), PING_MS)
        void this.sync()
        return
      case 'reply': {
        const waiter = this.pending.get(frame.id)
        if (!waiter) return
        this.pending.delete(frame.id)
        if (frame.ok) waiter.resolve(frame.value)
        else waiter.reject(failure(frame.error, frame.code))
        return
      }
      case 'event':
        this.apply(frame.event)
        return
      case 'bye':
        if (frame.reason === 'revoked') this.setStatus('signedOut')
        else if (frame.reason === 'off') this.setStatus('off')
        // 'slow' or 'shutdown': the close that follows reconnects, and says "isn't reachable" only if that fails.
        return
      case 'pong':
        return
    }
  }

  /** After every welcome: a fresh snapshot and the pending requests, without losing events that came meanwhile. */
  private async sync(): Promise<void> {
    // A failure closes only this socket: by the time it lands, a reconnect may already have opened a newer one.
    const ws = this.ws
    this.syncing = { sawState: false, approvalEvents: [] }
    try {
      const [snapshot, approvals] = await Promise.all([this.call('getSnapshot'), this.call('pendingApprovals')])
      const meanwhile = this.syncing
      this.syncing = null
      if (!meanwhile?.sawState) this.snapshot = snapshot
      this.approvals = approvals
      for (const event of meanwhile?.approvalEvents ?? []) this.applyApproval(event)
      this.updatedAt = Date.now()
      this.setStatus('live')
    } catch {
      if (this.ws !== ws) return
      this.syncing = null
      ws?.close()
    }
  }

  private apply(event: MainEvent): void {
    if (event.type === 'state') {
      this.snapshot = event.snapshot
      this.updatedAt = Date.now()
      if (this.syncing) this.syncing.sawState = true
      this.changed()
    } else if (event.type === 'approval' || event.type === 'approval-resolved') {
      if (this.syncing) this.syncing.approvalEvents.push(event)
      this.applyApproval(event)
      this.changed()
    }
    for (const listener of this.eventListeners) listener(event)
  }

  private applyApproval(event: MainEvent): void {
    if (event.type === 'approval' && !this.approvals.some((a) => a.id === event.request.id)) this.approvals = [...this.approvals, event.request]
    else if (event.type === 'approval-resolved') this.approvals = this.approvals.filter((a) => a.id !== event.id)
  }

  private send(frame: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(frame))
  }

  private setStatus(status: Status): void {
    if (this.status === status) return
    this.status = status
    this.changed()
  }

  private changed(): void {
    for (const listener of this.listeners) listener()
  }

  private clearTimers(): void {
    if (this.timer) clearTimeout(this.timer)
    if (this.pinger) clearInterval(this.pinger)
    if (this.deadline) clearTimeout(this.deadline)
    this.timer = null
    this.pinger = null
    this.deadline = null
  }

  private rejectAll(message: string): void {
    for (const waiter of this.pending.values()) waiter.reject(failure(message, 'offline'))
    this.pending.clear()
  }
}
