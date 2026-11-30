// @vitest-environment jsdom
// The window's store and the state as patches (main/windowState.ts → store.ts): patches made by main bring the store
// to exactly main's state; a patch for a state it doesn't hold makes it fetch the whole one, and a whole state that
// comes meanwhile is kept over the older answer.

// The bridge to the main process, in place before the store module reads `window.foreman`.
const bridge = vi.hoisted(() => {
  const invoke: Record<string, ReturnType<typeof vi.fn>> = {}
  const events: { handler?: (event: unknown) => void } = {}
  ;(window as unknown as { foreman: unknown }).foreman = {
    invoke: new Proxy(invoke, { get: (target, name: string) => (target[name] ??= vi.fn(async () => undefined)) }),
    onEvent: (handler: (event: unknown) => void) => {
      events.handler = handler
      return () => undefined
    },
    send: { setUnread: vi.fn() },
    browser: { command: vi.fn(async () => undefined) }
  }
  return { invoke, events }
})

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WindowStates } from '../src/main/windowState'
import type { AppSnapshot, MainEvent } from '../src/shared/types'
import { flushStore, getState, initStore } from '../src/renderer/src/store'

const at = new Date().toISOString()
const snapshot = (status: string, name = 'one'): AppSnapshot =>
  ({
    platform: 'win32',
    settings: { language: 'en', agentPrefs: {}, loadouts: [] },
    repos: [],
    repoSettings: {},
    workspaces: [{ id: 'w1', repoId: 'r1', name, branch: 'one', baseBranch: 'main', path: '/w/one', state: 'ready' }],
    sessions: [{ id: 's1', workspaceId: 'w1', agent: 'claude', model: 'm', status, queue: [], createdAt: at }],
    catalog: { agents: {} },
    agentKeys: {}
  }) as unknown as AppSnapshot

const emit = (event: MainEvent | null) => {
  if (event) bridge.events.handler!(structuredClone(event))
  flushStore()
}
const tick = () => new Promise((r) => setTimeout(r, 0))

let main: WindowStates
beforeEach(async () => {
  main = new WindowStates()
  bridge.invoke.getSnapshot = vi.fn(async () => {
    // Main hears the window take the whole state (index.ts).
    main.forget(1)
    return snapshot('idle')
  })
  bridge.invoke.pendingApprovals = vi.fn(async () => [])
  await initStore()
})

describe('the store and state patches', () => {
  it('follows main through the whole state and then patches', () => {
    emit(main.event(1, { type: 'state', snapshot: snapshot('running') }))
    expect(getState().snapshot?.sessions[0].status).toBe('running')
    const workspaces = getState().snapshot!.workspaces
    const patch = main.event(1, { type: 'state', snapshot: snapshot('idle') })
    expect(patch?.type).toBe('state-patch')
    emit(patch)
    expect(getState().snapshot).toEqual(snapshot('idle'))
    // What didn't change keeps its objects.
    expect(getState().snapshot!.workspaces).toBe(workspaces)
  })

  it('fetches the whole state for a patch it can’t apply, and then takes the next whole one', async () => {
    emit(main.event(1, { type: 'state', snapshot: snapshot('running') }))
    // A patch the window never got.
    main.event(1, { type: 'state', snapshot: snapshot('idle') })
    const calls = bridge.invoke.getSnapshot.mock.calls.length
    emit(main.event(1, { type: 'state', snapshot: snapshot('idle', 'renamed') }))
    expect(bridge.invoke.getSnapshot.mock.calls.length).toBe(calls + 1)
    await tick()
    flushStore()
    // Main forgot the window when it asked: the next state is whole.
    const next = main.event(1, { type: 'state', snapshot: snapshot('running', 'renamed') })
    expect(next?.type).toBe('state')
    emit(next)
    expect(getState().snapshot).toEqual(snapshot('running', 'renamed'))
    emit(main.event(1, { type: 'state', snapshot: snapshot('idle', 'again') }))
    expect(getState().snapshot!.workspaces[0].name).toBe('again')
  })

  it('keeps a whole state that comes while it fetches one, over the older answer', async () => {
    emit(main.event(1, { type: 'state', snapshot: snapshot('running') }))
    let answer!: (s: AppSnapshot) => void
    bridge.invoke.getSnapshot = vi.fn(
      () =>
        new Promise<AppSnapshot>((resolve) => {
          main.forget(1)
          answer = resolve
        })
    )
    emit({ type: 'state-patch', base: -1, seq: 999, patch: { o: {} } })
    expect(bridge.invoke.getSnapshot).toHaveBeenCalledTimes(1)
    // Newer, and whole (main forgot the window), before the answer.
    emit(main.event(1, { type: 'state', snapshot: snapshot('running', 'newer') }))
    answer(snapshot('idle', 'older'))
    await tick()
    flushStore()
    expect(getState().snapshot!.workspaces[0].name).toBe('newer')
    // And the patches after it apply.
    emit(main.event(1, { type: 'state', snapshot: snapshot('idle', 'newest') }))
    expect(getState().snapshot!.workspaces[0].name).toBe('newest')
  })
})
