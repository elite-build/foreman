// The state as what changed (shared/statePatch.ts, main/windowState.ts): a patch applied to what was sent gives exactly
// the new state, unchanged parts keep their objects, and a window is sent the whole state first and after it took
// one itself.
import { describe, expect, it } from 'vitest'
import { applyStatePatch, diffState, MAX_DEPTH, StatePatchMismatch, type StatePatch, type StateShadow } from '../src/shared/statePatch'
import type { AppSnapshot, MainEvent } from '../src/shared/types'
import { WindowStates } from '../src/main/windowState'

const clone = <T>(value: T): T => structuredClone(value)

/** Send `states` one after another, as main does (the store's records change in place), and apply each patch. */
function play(states: object[]): { received: unknown; patches: (StatePatch | null)[] } {
  let shadow: StateShadow | null = null
  let received: unknown = null
  const patches: (StatePatch | null)[] = []
  for (const state of states) {
    const { patch, shadow: next } = diffState(shadow, state)
    // Through a structured clone, as IPC sends it.
    received = shadow === null ? clone(state) : patch ? applyStatePatch(received, clone(patch)) : received
    patches.push(patch)
    shadow = next
    expect(received).toEqual(state)
  }
  return { received, patches }
}

const base = () => ({
  workspaces: [
    { id: 'w1', name: 'one', diffStat: { additions: 1, deletions: 0 }, state: 'ready' },
    { id: 'w2', name: 'two', diffStat: { additions: 0, deletions: 0 }, state: 'ready' }
  ],
  sessions: [{ id: 's1', status: 'idle' }],
  employeeWork: { 'org-a': { revision: 1, tasks: [{ id: 't1', updatedAt: 'x' }], roots: { r1: { runsUsed: 1 } } }, 'org-b': { revision: 1, tasks: [] } },
  settings: { language: 'en', sound: 'chime' },
  platform: 'win32',
  tags: ['a', 'b']
})

describe('state patches', () => {
  it('sends nothing for an unchanged state', () => {
    const { patches } = play([base(), base()])
    expect(patches[1]).toBeNull()
  })

  it('sends a changed item of a list, and nothing of the rest', () => {
    const next = base()
    next.workspaces[1].diffStat = { additions: 3, deletions: 1 }
    const { patches } = play([base(), next])
    expect(patches[1]).toEqual({ o: { workspaces: { a: ['w1', 'w2'], u: { w2: { o: { diffStat: { o: { additions: { v: 3 }, deletions: { v: 1 } } } } } } } } })
  })

  it('follows an organization’s record down to one task', () => {
    const next = base()
    next.employeeWork['org-a'].revision = 2
    next.employeeWork['org-a'].tasks[0].updatedAt = 'y'
    const { patches } = play([base(), next])
    const sent = JSON.stringify(patches[1])
    expect(sent).not.toContain('org-b')
    expect(sent).not.toContain('runsUsed')
  })

  it('adds, removes and reorders items, adds and removes keys, and changes a value’s shape', () => {
    const a = base()
    const b = base()
    b.workspaces = [{ id: 'w3', name: 'three', diffStat: { additions: 0, deletions: 0 }, state: 'new' }, b.workspaces[1], b.workspaces[0]]
    delete (b.employeeWork as Record<string, unknown>)['org-b']
    ;(b.settings as Record<string, unknown>).theme = 'dark'
    ;(b as Record<string, unknown>).platform = { name: 'win32' }
    ;(b as Record<string, unknown>).tags = ['b']
    delete (b as Record<string, unknown>).sessions
    // Then back: every shape change the other way.
    play([a, b, base()])
  })

  it('takes a list without distinct ids whole', () => {
    const a = { items: [{ id: 'x', n: 1 }, { id: 'x', n: 2 }] }
    const b = { items: [{ id: 'x', n: 1 }, { id: 'x', n: 3 }] }
    const { patches } = play([a, b])
    expect(patches[1]).toEqual({ o: { items: { v: b.items } } })
  })

  it('stops at MAX_DEPTH: deeper changes go with their item', () => {
    const deep = (n: number) => ({ a: { b: { c: { d: { e: n } } } } })
    const { patches } = play([deep(1), deep(2)])
    let node = patches[1] as StatePatch
    let depth = 0
    while ('o' in node) {
      node = Object.values(node.o)[0]
      depth++
    }
    expect(depth).toBe(MAX_DEPTH)
    expect(node).toEqual({ v: { e: 2 } })
  })

  it('keeps the objects of everything that didn’t change', () => {
    const prev = base()
    const next = base()
    next.sessions[0].status = 'running'
    const { patch } = diffState(diffState(null, prev).shadow, next)
    const applied = applyStatePatch(prev, patch!)
    expect(applied.workspaces).toBe(prev.workspaces)
    expect(applied.employeeWork).toBe(prev.employeeWork)
    expect(applied.sessions).not.toBe(prev.sessions)
    expect(applied).toEqual(next)
  })

  it('keeps an id such as __proto__ an ordinary key', () => {
    const a = { records: { x: 1 } }
    const b = JSON.parse('{"records":{"x":1,"__proto__":{"polluted":true}}}')
    const { received } = play([a, b])
    expect(Object.getPrototypeOf((received as { records: object }).records)).toBe(Object.prototype)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('refuses a patch for a state the window doesn’t hold', () => {
    expect(() => applyStatePatch({ list: [{ id: 'a' }] }, { o: { list: { a: ['a', 'b'] } } })).toThrow(StatePatchMismatch)
    expect(() => applyStatePatch({ list: 'text' }, { o: { list: { o: {} } } })).toThrow(StatePatchMismatch)
  })
})

describe('WindowStates', () => {
  const state = (snapshot: object): MainEvent => ({ type: 'state', snapshot: clone(snapshot) as AppSnapshot })

  it('sends a window the whole state first, then patches naming the one before, and nothing for no change', () => {
    const windows = new WindowStates()
    const first = windows.event(1, state(base()))
    expect(first).toMatchObject({ type: 'state', seq: expect.any(Number) })
    const next = base()
    next.sessions[0].status = 'running'
    const second = windows.event(1, state(next))
    expect(second).toMatchObject({ type: 'state-patch', base: (first as { seq: number }).seq })
    expect(windows.event(1, state(next))).toBeNull()
    // Other events pass as they are.
    const tour: MainEvent = { type: 'tour' }
    expect(windows.event(1, tour)).toBe(tour)
  })

  it('keeps each window to its own, and starts a window again with the whole state once it took one itself', () => {
    const windows = new WindowStates()
    windows.event(1, state(base()))
    expect(windows.event(2, state(base()))).toMatchObject({ type: 'state' })
    const next = base()
    next.platform = 'darwin'
    windows.forget(1)
    expect(windows.event(1, state(next))).toMatchObject({ type: 'state' })
    expect(windows.event(2, state(next))).toMatchObject({ type: 'state-patch' })
  })
})
