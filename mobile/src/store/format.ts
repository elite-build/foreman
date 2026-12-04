// Words for what the screens show, in one place: a computer's connection, this phone's access, and times.
import type { ComputerLink, Scope } from '../api/connection'

export type Mark = 'needs-you' | 'working' | 'done' | 'failed' | 'idle' | 'asleep' | 'offline'

export interface LinkState {
  /** For a StatusMark next to the computer's name. */
  mark: Mark
  word: string
  /** A line to show above the content while the computer isn't live; null when it is. */
  line: { text: string; tone: 'info' | 'warn' | 'error' } | null
  /** What the person can do about it, if anything. */
  action: 'retry' | 'pair-again' | null
}

export function clock(ms: number): string {
  const d = new Date(ms)
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function linkState(link: ComputerLink): LinkState {
  const name = link.serverName
  const asOf = link.updatedAt ? ` Showing what it said at ${clock(link.updatedAt)}.` : ''
  switch (link.status) {
    case 'live': return { mark: 'done', word: 'Online', line: null, action: null }
    case 'connecting': return { mark: 'working', word: 'Connecting', line: { text: `Connecting to ${name}…`, tone: 'info' }, action: null }
    case 'reconnecting': return { mark: 'offline', word: "Can't reach", line: { text: `Can't reach ${name}. It may be asleep or off this network.${asOf}`, tone: 'warn' }, action: 'retry' }
    case 'off': return { mark: 'asleep', word: 'Phone access off', line: { text: `Phone access is off on ${name}. Turn it on there to see it here.${asOf}`, tone: 'warn' }, action: 'retry' }
    case 'signedOut': return { mark: 'failed', word: 'Signed out', line: { text: `${name} signed this phone out. Pair again to see it.`, tone: 'error' }, action: 'pair-again' }
    case 'computerOutdated': return { mark: 'failed', word: 'Update Foreman', line: { text: `Foreman on ${name} is too old for this app. Update Foreman there to use it from this phone.`, tone: 'error' }, action: null }
    case 'appOutdated': return { mark: 'failed', word: 'Update this app', line: { text: `Foreman on ${name} is newer than this app understands. Update this app to keep using it.`, tone: 'error' }, action: null }
  }
}

export function accessName(scopes: readonly Scope[]): string {
  if (scopes.includes('admin')) return 'Full control'
  if (scopes.includes('operate')) return 'Operate'
  return 'Watch'
}

export function canOperate(link: ComputerLink): boolean {
  return link.status === 'live' && link.scopes.includes('operate')
}

/** "now", "4m", "2h", "Tue", "12 Nov": how long ago, short. */
export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return ''
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return ''
  const minutes = Math.round((now - then) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)}h`
  const d = new Date(then)
  if (minutes < 7 * 24 * 60) return d.toLocaleDateString('en', { weekday: 'short' })
  return d.toLocaleDateString('en', { day: 'numeric', month: 'short' })
}
