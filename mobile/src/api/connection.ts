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
  /** Try again now (the app came back to the foreground, or the person tapped Retry). */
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

const BACKOFF_S = [2, 5, 10, 20, 40, 60]
const PING_MS = 25_000
const OFF_RETRY_MS = 60_000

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
  private closed = false
  private welcomed = false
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
    if (this.closed || this.status === 'live' || this.status === 'signedOut' || this.status === 'computerOutdated' || this.status === 'appOutdated') return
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
    this.setStatus(this.attempt === 0 && !this.snapshot ? 'connecting' : 'reconnecting')
    const url = this.computer.baseUrl.replace(/^http/, 'ws').replace(/\/$/, '') + '/api/ws'
    const Socket = WebSocket as unknown as NativeSocket
    const ws = new Socket(url, null, { headers: { Authorization: `Bearer ${this.computer.credential}`, Origin: originOf(this.computer.baseUrl) } })
    this.ws = ws
    this.welcomed = false
    ws.onopen = () => {
      this.send({ t: 'hello', protocol: APP_PROTOCOL.max, minProtocol: APP_PROTOCOL.min, version: APP_VERSION, client: { kind: 'phone', name: this.deviceName }, view: this.currentView ?? undefined })
    }
    ws.onmessage = (message) => {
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
      else this.backoff()
    }
    ws.onerror = () => undefined
  }

  private async probe(): Promise<void> {
    try {
      const res = await fetch(this.computer.baseUrl.replace(/\/$/, '') + '/api/session', { headers: { Authorization: `Bearer ${this.computer.credential}` } })
      if (res.status === 401) { this.setStatus('signedOut'); return }
    } catch { /* unreachable: try again on the backoff */ }
    this.backoff()
  }

  private backoff(): void {
    this.setStatus('reconnecting')
    this.later(BACKOFF_S[Math.min(this.attempt, BACKOFF_S.length - 1)] * 1000)
    this.attempt++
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
        this.pinger = setInterval(() => this.send({ t: 'ping' }), PING_MS)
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
        else this.setStatus('reconnecting')
        return
      case 'pong':
        return
    }
  }

  /** After every welcome: a fresh snapshot and the pending requests, without losing events that came meanwhile. */
  private async sync(): Promise<void> {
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
      this.syncing = null
      this.ws?.close()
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
    this.timer = null
    this.pinger = null
  }

  private rejectAll(message: string): void {
    for (const waiter of this.pending.values()) waiter.reject(failure(message, 'offline'))
    this.pending.clear()
  }
}
