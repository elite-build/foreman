// @vitest-environment jsdom
// The menu bar's page side (renderer/src/menuBar.ts): a clicked item runs as its key would, a command with no key runs
// from its table, and main hears which commands apply after the window changes.
import './domShims'

const bridge = vi.hoisted(() => {
  const invoke: Record<string, ReturnType<typeof vi.fn>> = {}
  const listeners: ((event: unknown) => void)[] = []
  const send = { setUnread: vi.fn(), showWindow: vi.fn(), setMenuState: vi.fn() }
  ;(window as unknown as { foreman: unknown }).foreman = {
    invoke: new Proxy(invoke, { get: (target, name: string) => (target[name] ??= vi.fn(async () => undefined)) }),
    onEvent: (listener: (event: unknown) => void) => {
      listeners.push(listener)
      return () => void listeners.splice(listeners.indexOf(listener), 1)
    },
    send,
    browser: { command: vi.fn(async () => undefined) }
  }
  return { invoke, listeners, send }
})

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { menuState, runMenuCommand, useMenuBar } from '../src/renderer/src/menuBar'
import type { ShortcutActions } from '../src/renderer/src/shortcuts'
import { flushStore, getState, initStore, selectWorkspace } from '../src/renderer/src/store'

const at = new Date().toISOString()
const workspace = (id: string, name: string, extra: object = {}) => ({ id, repoId: 'r1', name, branch: name, baseBranch: 'main', path: `/w/${name}`, state: 'ready', createdAt: at, ...extra })

function fakeActions(): ShortcutActions {
  return new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, { get: (target, name: string) => (target[name] ??= vi.fn()) }) as unknown as ShortcutActions
}

let actions: ShortcutActions

beforeAll(async () => {
  bridge.invoke.getSnapshot = vi.fn(async () => ({
    platform: 'win32',
    settings: { language: undefined, agentPrefs: {}, loadouts: [], notifications: true, sound: 'none', earcons: false },
    repos: [{ id: 'r1', name: 'repo', path: '/r' }],
    repoSettings: {},
    workspaces: [workspace('w1', 'one'), workspace('w2', 'two', { pullRequest: { repo: 'o/r', number: 4 } })],
    sessions: [{ id: 's2', workspaceId: 'w2', agent: 'claude', model: 'm', status: 'idle', queue: [], createdAt: at }],
    catalog: { agents: {} },
    agentKeys: {}
  }))
  bridge.invoke.pendingApprovals = vi.fn(async () => [])
  await initStore()
})

beforeEach(() => {
  actions = fakeActions()
  selectWorkspace(null)
  flushStore()
})

afterEach(() => {
  cleanup()
  bridge.send.setMenuState.mockClear()
})

describe('what the menus grey', () => {
  it('with nothing selected: what needs no workspace, and none of what does', () => {
    const s = menuState(actions)
    expect(s.enabled).toEqual(expect.arrayContaining(['workspace.new', 'settings.toggle', 'palette.toggle', 'repo.add', 'go.home', 'search.open']))
    for (const id of ['chat.new', 'chat.close', 'workspace.run', 'git.merge', 'file.save', 'workspace.archive', 'chat.secondOpinion']) expect(s.enabled).not.toContain(id)
    expect(s.workspaces.map((w) => w.name).sort()).toEqual(['one', 'two'])
    expect(s.selectedWorkspaceId).toBeNull()
  })

  it('in a workspace with a chat and a pull request: its commands, Merge among them', () => {
    selectWorkspace('w2')
    flushStore()
    const s = menuState(actions)
    expect(s.selectedWorkspaceId).toBe('w2')
    expect(s.enabled).toEqual(expect.arrayContaining(['chat.new', 'chat.close', 'workspace.run', 'git.merge', 'git.open-pr', 'workspace.archive', 'chat.secondOpinion', 'chat.find']))
    expect(s.enabled).not.toContain('git.create-pr')
  })

  it('in a workspace with no pull request yet: Create, not Merge or Open', () => {
    selectWorkspace('w1')
    flushStore()
    const s = menuState(actions)
    expect(s.enabled).toContain('git.create-pr')
    expect(s.enabled).not.toContain('git.merge')
    expect(s.enabled).not.toContain('git.open-pr')
    // No chat open there.
    expect(s.enabled).not.toContain('chat.close')
  })

  it('ticks the panels that show', () => {
    const s = menuState(actions, { ...getState(), leftPanelOpen: true, rightPanelOpen: false, bottomPanelOpen: true })
    expect(s.checked).toEqual(['panel.left', 'panel.bottom'])
  })

  it('greys everything while the tour has the window, as the keys do nothing then', () => {
    expect(menuState(actions, { ...getState(), tour: { steps: ['a'], index: 0 } }).enabled).toEqual([])
  })
})

describe('a clicked menu item', () => {
  it('runs the registry entry its key runs', () => {
    runMenuCommand('workspace.new', 'mod+KeyN', actions)
    expect(actions.newWorkspace).toHaveBeenCalledTimes(1)
    runMenuCommand('settings.toggle', undefined, actions)
    expect(actions.toggleSettings).toHaveBeenCalledTimes(1)
  })

  it('does nothing where its key would do nothing', () => {
    runMenuCommand('chat.new', 'mod+KeyT', actions)
    expect(actions.newChat).not.toHaveBeenCalled()
    selectWorkspace('w2')
    flushStore()
    runMenuCommand('chat.new', 'mod+KeyT', actions)
    expect(actions.newChat).toHaveBeenCalledWith('w2')
    runMenuCommand('chat.close', 'mod+KeyW', actions)
    expect(actions.closeChat).toHaveBeenCalledWith('w2', 's2')
  })

  it('switches to the workspace its ⌘ digit names, and takes no chord that isn’t the command’s', () => {
    const order = menuState(actions).workspaces
    runMenuCommand('workspace.switch', 'mod+Digit2', actions)
    expect(actions.selectWorkspace).toHaveBeenCalledWith(order[1].id)
    runMenuCommand('workspace.new', 'mod+KeyQ', actions)
    runMenuCommand('nothing.here', undefined, actions)
    expect(actions.newWorkspace).not.toHaveBeenCalled()
  })

  it('presses a key a component handles itself where focus is', () => {
    const keys: KeyboardEvent[] = []
    const listen = (e: KeyboardEvent) => void keys.push(e)
    window.addEventListener('keydown', listen)
    runMenuCommand('chat.find', 'mod+KeyF', actions)
    window.removeEventListener('keydown', listen)
    expect(keys.map((e) => [e.code, e.ctrlKey, e.metaKey, e.shiftKey])).toEqual([['KeyF', true, false, false]])
  })

  it('runs a command with no key from its table', () => {
    runMenuCommand('go.automations', undefined, actions)
    flushStore()
    expect(getState().automations).toBeTruthy()
    selectWorkspace('w1')
    flushStore()
    runMenuCommand('git.create-draft-pr', undefined, actions)
    expect(actions.runGit).toHaveBeenCalledWith('w1', 'create-draft-pr')
  })
})

describe('useMenuBar', () => {
  function Probe({ actions: a }: { actions: ShortcutActions }) {
    useMenuBar(a)
    return null
  }

  it('tells main what applies, again only when that changes, and runs a menu-command event', async () => {
    vi.useFakeTimers()
    try {
      render(<Probe actions={actions} />)
      await act(async () => void vi.advanceTimersByTime(100))
      expect(bridge.send.setMenuState).toHaveBeenCalledTimes(1)
      expect(bridge.send.setMenuState.mock.calls[0][0].enabled).toContain('workspace.new')
      // A change that leaves the menus as they were sends nothing.
      flushStore()
      await act(async () => void vi.advanceTimersByTime(100))
      expect(bridge.send.setMenuState).toHaveBeenCalledTimes(1)
      selectWorkspace('w2')
      flushStore()
      await act(async () => void vi.advanceTimersByTime(100))
      expect(bridge.send.setMenuState).toHaveBeenCalledTimes(2)
      expect(bridge.send.setMenuState.mock.calls[1][0].selectedWorkspaceId).toBe('w2')
      for (const listener of [...bridge.listeners]) listener({ type: 'menu-command', id: 'palette.toggle', chord: 'mod+KeyK' })
      expect(actions.openOverlay).toHaveBeenCalledWith('palette')
    } finally {
      vi.useRealTimers()
    }
  })
})
