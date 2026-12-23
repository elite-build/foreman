// A chat paused at a usage limit can go on with another agent (docs/agents.md 7.2): the Continue rule lets a limit-stopped turn
// through (never a run's), the paused card's choices are only ready agents with room that can work here, and the hand-off
// carries the unfinished message as the task.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerDriver } from '../src/main/agents/registry'
import { claudeDriver } from '../src/main/agents/claude'
import { codexDriver } from '../src/main/agents/codex'
import type { AgentDriver, TurnRequest } from '../src/main/agents/types'
import { HandOffService } from '../src/main/handOffs'
import { SessionService } from '../src/main/sessions'
import { Store } from '../src/main/store'
import { defaultModel } from '../src/shared/agents'
import { continueAgents, continueEligibility, LIMIT_CONTINUE_MESSAGE } from '../src/shared/handOff'
import type { AccountLimits } from '../src/shared/limits'
import type { ChatItem, HandOffPreview, HandOffRequest, Session, Workspace } from '../src/shared/types'
import { makeRepo, tempDir } from './helpers'

afterEach(() => {
  registerDriver(claudeDriver)
  registerDriver(codexDriver)
})

const user = (turnId: string, text: string): ChatItem => ({ kind: 'user', id: `user:${turnId}`, turnId, text, at: 'now' })
const answer = (turnId: string, text = 'the answer'): ChatItem => ({ kind: 'assistant', id: `a:${turnId}`, turnId, text })
const done = (turnId: string): ChatItem => ({ kind: 'turn-end', id: `turn-end:${turnId}`, turnId, outcome: 'completed' })
const atLimit = (turnId: string): ChatItem => ({ kind: 'turn-end', id: `turn-end:${turnId}`, turnId, outcome: 'error', limit: { resetAt: '2026-12-23T14:30:00Z' } })
type Paused = Pick<Session, 'status' | 'queue' | 'lastTurn'> & Partial<Pick<Session, 'limitHeld' | 'limitResume'>>
const paused = (extra: Partial<Paused> = {}): Paused => ({ status: 'idle', queue: [], lastTurn: { outcome: 'limit', turnId: 't2', endedAt: 'x' }, ...extra })
const chat = [user('t1', 'first'), answer('t1'), done('t1'), user('t2', 'Finish the migration'), atLimit('t2')]

describe('continue at a usage limit', () => {
  it('is offered for a turn stopped at its limit, even with no answer in that turn', () => {
    expect(continueEligibility(paused(), chat)).toEqual({ ok: true, turnId: 't2', limit: true })
  })

  it('is not offered for a run’s turn, which stays where its run put it', () => {
    expect(continueEligibility(paused({ limitHeld: { turnId: 't2', unattended: { occurrenceId: 'o1' } } }), chat)).toMatchObject({ ok: false })
    const resume = { turnId: 't2', resetAt: 'x', at: 'x', source: 's', text: 'go', armedAt: 'x', auto: true as const, unattended: { occurrenceId: 'o1' } }
    expect(continueEligibility(paused({ limitResume: resume }), chat)).toMatchObject({ ok: false })
  })

  it('stays refused for a plain failure, a limit on another turn, while working or with a queue', () => {
    // The same failed turn without the limit record is an ordinary error: Retry, not Continue.
    expect(continueEligibility(paused({ lastTurn: { outcome: 'error', turnId: 't2', endedAt: 'x' } }), chat).ok).toBe(false)
    expect(continueEligibility(paused({ lastTurn: { outcome: 'limit', turnId: 't1', endedAt: 'x' } }), chat).ok).toBe(false)
    expect(continueEligibility(paused({ status: 'running' }), chat).ok).toBe(false)
    expect(continueEligibility(paused({ queue: [{ id: 'q', text: 'later', attachments: [] }] }), chat).ok).toBe(false)
  })
})

describe('the agents a paused chat could go on with', () => {
  const NOW = Date.parse('2026-12-23T12:00:00Z')
  const room: AccountLimits = { agent: 'codex', windows: [{ kind: 'session', usedPercent: 40, state: 'ok', resetsAt: '2026-12-23T15:00:00Z' }], updatedAt: 'x' }
  const blocked: AccountLimits = { agent: 'codex', windows: [{ kind: 'session', usedPercent: 100, state: 'blocked', resetsAt: '2026-12-23T15:00:00Z' }], updatedAt: 'x' }
  const ready = [
    { id: 'claude', ready: true },
    { id: 'codex', ready: true },
    { id: 'cursor', ready: false }
  ]
  const anywhere = () => true

  it('offers every other ready agent, on its default model, and never the paused one', () => {
    expect(continueAgents('claude', ready, [], undefined, NOW, anywhere)).toEqual([{ agent: 'codex', model: defaultModel('codex'), fast: false }])
  })

  it('uses the person’s first loadout for that agent', () => {
    const loadout = { agent: 'codex' as const, model: 'gpt-6.1-sol', effort: 'high' as const, fast: true }
    expect(continueAgents('claude', ready, [loadout, { ...loadout, model: 'other' }], undefined, NOW, anywhere)).toEqual([loadout])
  })

  it('leaves out an agent whose account is at its limit too, and keeps one whose limits Foreman doesn’t know', () => {
    expect(continueAgents('claude', ready, [], [blocked], NOW, anywhere)).toEqual([])
    expect(continueAgents('claude', ready, [], [room], NOW, anywhere).map((m) => m.agent)).toEqual(['codex'])
    expect(continueAgents('claude', ready, [], [], NOW, anywhere).map((m) => m.agent)).toEqual(['codex'])
  })

  it('leaves out an agent the capability check refuses, and one that isn’t signed in or set up', () => {
    expect(continueAgents('claude', ready, [], undefined, NOW, () => false)).toEqual([])
    expect(continueAgents('claude', ready.map((c) => ({ ...c, ready: false })), [], undefined, NOW, anywhere)).toEqual([])
  })
})

describe('the Continue hand-off from a paused chat', () => {
  async function setup() {
    const root = await tempDir('foreman-limit-continue-')
    const store = new Store(root)
    await store.load()
    vi.spyOn(store, 'save').mockImplementation(() => {})
    const dir = await makeRepo()
    const ws: Workspace = { id: 'ws', repoId: 'repo', name: 'ws', branch: 'b', baseBranch: 'main', path: dir, portBase: 50040, state: 'ready', createdAt: new Date().toISOString() }
    const workspaces = { workspace: () => ws, env: () => ({}), settingsFor: () => ({ prompts: { general: '', codeReview: '', renameBranch: '' } }), agentContext: () => '' }
    const sessions = new SessionService(store, { forAgent: () => ({}) } as never, workspaces as never, {
      changed() {}, item() {}, reset() {}, approval() {}, approvalResolved() {}, notify() {}, turnEnded() {}
    })
    const continued = vi.fn()
    const handOffs = new HandOffService(store, sessions, workspaces as never, { continuedAtLimit: continued })
    const source = sessions.createSession(ws.id, { agent: 'claude', title: 'work' })
    for (const item of chat) await store.appendChat(source.id, item)
    source.lastTurn = { outcome: 'limit', turnId: 't2', endedAt: new Date().toISOString() }
    return { store, handOffs, source, continued }
  }

  function install(seen: TurnRequest[] = []): void {
    const fake: AgentDriver = {
      ...codexDriver,
      createTurn: (req, cb) => {
        seen.push(req)
        return { run: async () => cb.finished({ ok: true }), stop: async () => {}, steer: () => false, setPlanMode: async () => {}, setModel: async () => {} }
      }
    }
    registerDriver(fake)
  }

  const requestFrom = (preview: HandOffPreview): HandOffRequest => {
    const task = preview.tasks.find((t) => t.turnId === preview.defaultTaskTurnId)!
    return { kind: 'continue', model: { agent: 'codex', model: 'gpt-6.1-sol', fast: false }, message: preview.message, taskTurnId: task.turnId, answer: false, diff: false, expect: { task: task.hash } }
  }

  it('previews the unfinished message as the task, says the limit stopped it, and isn’t blocked', async () => {
    const { handOffs, source } = await setup()
    const preview = await handOffs.prepare(source.id, 'continue')
    expect(preview.blocked).toBeUndefined()
    expect(preview.stoppedAtLimit).toBe(true)
    expect(preview.defaultTaskTurnId).toBe('t2')
    expect(preview.message).toBe(LIMIT_CONTINUE_MESSAGE)
    expect(preview.followUp).toBeUndefined()
  })

  it('starts the other agent with that message in its first turn, and says so once, so the paused chat’s resume is cancelled', async () => {
    const seen: TurnRequest[] = []
    install(seen)
    const { handOffs, source, continued } = await setup()
    const result = await handOffs.start(source.id, requestFrom(await handOffs.prepare(source.id, 'continue')))
    if (!('session' in result)) throw new Error(`not started: ${result.stale}`)
    expect(result.session.agent).toBe('codex')
    expect(continued).toHaveBeenCalledTimes(1)
    expect(continued).toHaveBeenCalledWith(source.id, result.session)
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    expect(seen[0].prompt).toContain(LIMIT_CONTINUE_MESSAGE)
    expect(seen[0].prompt).toContain('## Task\n\nFinish the migration')
  })

  it('says nothing of the limit when the start is stale, or for a chat that wasn’t stopped at one', async () => {
    install()
    const { handOffs, source, store, continued } = await setup()
    const req = requestFrom(await handOffs.prepare(source.id, 'continue'))
    await store.replaceChat(source.id, [...chat.slice(0, 3), user('t2', 'Finish the migration, and the docs'), atLimit('t2')])
    expect(await handOffs.start(source.id, req)).toMatchObject({ stale: expect.any(String) })
    expect(continued).not.toHaveBeenCalled()
    // An ordinary Continue from a completed turn.
    await store.replaceChat(source.id, [user('t1', 'first'), answer('t1'), done('t1')])
    source.lastTurn = { outcome: 'completed', turnId: 't1', endedAt: new Date().toISOString() }
    const plain = await handOffs.prepare(source.id, 'continue')
    expect(plain.stoppedAtLimit).toBeUndefined()
    expect('session' in (await handOffs.start(source.id, requestFrom(plain)))).toBe(true)
    expect(continued).not.toHaveBeenCalled()
  })
})
