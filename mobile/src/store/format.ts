// Words for what the screens show, in one place: a computer's connection, this phone's access, agents, and times.
import type { AppSnapshot, Workspace } from '@shared/types'
import type { ComputerLink, Scope } from '../api/connection'

export type Mark = 'needs-you' | 'working' | 'ready' | 'done' | 'failed' | 'idle' | 'asleep' | 'offline'

export interface LinkState {
  /** For a StatusMark next to the computer's name. */
  mark: Mark
  word: string
  /** A notice to show above the content while the computer isn't live; null when it is. */
  line: { title: string; text: string; tone: 'info' | 'warn' | 'error' } | null
  /** What the person can do about it, if anything. */
  action: 'retry' | 'pair-again' | null
}

export function clock(ms: number): string {
  const d = new Date(ms)
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function linkState(link: ComputerLink): LinkState {
  const name = link.serverName
  const asOf = link.updatedAt ? ` Last seen ${clock(link.updatedAt)}.` : ''
  switch (link.status) {
    case 'live': return { mark: 'ready', word: 'Online', line: null, action: null }
    case 'connecting': return { mark: 'working', word: 'Connecting', line: { title: `Connecting to ${name}…`, text: link.updatedAt ? `Showing what it said at ${clock(link.updatedAt)}.` : '', tone: 'info' }, action: null }
    case 'reconnecting': return { mark: 'offline', word: "Can't reach", line: { title: `${name} isn't reachable`, text: `${asOf} It may be asleep or off this network. On Tailscale, check it is on, on this phone.`.trim(), tone: 'warn' }, action: 'retry' }
    case 'off': return { mark: 'asleep', word: 'Phone access off', line: { title: `Phone access is off on ${name}`, text: `Turn it on there to see it here.${asOf}`, tone: 'warn' }, action: 'retry' }
    case 'signedOut': return { mark: 'failed', word: 'Signed out', line: { title: `${name} signed this phone out`, text: 'Pair again to see it.', tone: 'error' }, action: 'pair-again' }
    case 'computerOutdated': return { mark: 'failed', word: 'Update Foreman', line: { title: `Foreman on ${name} is too old for this app`, text: 'Update Foreman there to use it from this phone.', tone: 'error' }, action: null }
    case 'appOutdated': return { mark: 'failed', word: 'Update this app', line: { title: `Foreman on ${name} is newer than this app understands`, text: 'Update this app to keep using it.', tone: 'error' }, action: null }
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

/** "just now", "2 min", "3 h", "Tue", "12 Nov": how long ago, as a conversation shows it. */
export function agoWords(iso: string | undefined, now = Date.now()): string {
  if (!iso) return ''
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return ''
  const minutes = Math.round((now - then) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min`
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h`
  return ago(iso, now)
}

/** "6 min", "1 h 5 min": how long a turn has been running. */
export function elapsed(iso: string | undefined, now = Date.now()): string {
  if (!iso) return ''
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return ''
  const minutes = Math.max(0, Math.floor((now - then) / 60_000))
  if (minutes < 1) return 'under a minute'
  if (minutes < 60) return `${minutes} min`
  const m = minutes % 60
  return m === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${m} min`
}

/** "Claude", "Codex": an agent's name. */
export function agentName(agent: string): string {
  return agent.charAt(0).toUpperCase() + agent.slice(1)
}

function modelName(model: string): string {
  if (/^gpt/i.test(model)) return model.toUpperCase()
  return model.charAt(0).toUpperCase() + model.slice(1)
}

/** "Claude (Opus)", "Codex (GPT-6)": who you are talking to. */
export function agentLabel(agent: string, model?: string): string {
  return model ? `${agentName(agent)} (${modelName(model)})` : agentName(agent)
}

/** "Codex (GPT-6 mini)": who a chat is with, in the model's own name when the computer's catalog has one. */
export function chatAgentLabel(snapshot: AppSnapshot | null, agent: string, model: string): string {
  const models = (snapshot?.catalog?.agents as Record<string, { models: { id: string; label: string; aliases?: string[] }[] } | undefined> | undefined)?.[agent]?.models ?? []
  const named = models.find((m) => m.id === model || (m.aliases ?? []).includes(model))
  return named ? `${agentName(agent)} (${named.label})` : agentLabel(agent, model)
}

/** What a failed call says, or the fallback when it says nothing. */
export function errorText(err: unknown, fallback = 'The computer did not take that.'): string {
  return err instanceof Error && err.message !== '' ? err.message : fallback
}

/**
 * A cloud workspace whose sandbox isn't running. Reads that would wake it (git status, checks, what archiving does) are
 * left for when the person opens it on the computer: a look from the phone must not start a sandbox.
 */
export function asleep(workspace: Workspace): boolean {
  return Boolean(workspace.cloud) && workspace.cloud?.status !== 'running'
}
