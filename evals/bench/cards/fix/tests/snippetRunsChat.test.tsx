// @vitest-environment jsdom
// Hidden test of the "fix" card: renders the real ChatView, hides it through its own `hidden` prop, and counts the
// processes asked for. A shell command in a reply runs when Run is clicked, and only then: hiding the chat (another
// workspace or tab) and showing it again starts nothing. With BENCH_STRICT=1 the finished command must also still offer
// "Run again", which a fix that loses the run's output doesn't.
import './domShims'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatView } from '../src/renderer/src/components/ChatView'
import { fakeState, resetFake } from './rendererStore'

type Listener = { data: (data: string) => void; exit: (code: number) => void }
const pty = vi.hoisted(() => ({
  spawn: vi.fn(),
  kill: vi.fn(),
  listeners: new Map<string, unknown>(),
  terminals: [] as { written: string; disposed: boolean }[]
}))

vi.mock('../src/renderer/src/store', async () => {
  const base = (await import('./rendererStore')).storeModule as Record<string, unknown>
  const own: Record<string, unknown> = {
    api: new Proxy(base.api as Record<string, unknown>, { get: (target, name: string) => (name === 'ptySpawn' ? pty.spawn : target[name]) }),
    bridge: { pathForFile: () => '', send: { ptyKill: pty.kill, ptyWrite: vi.fn(), ptyResize: vi.fn() } },
    listenPty: (id: string, listener: unknown) => {
      pty.listeners.set(id, listener)
      return () => void pty.listeners.delete(id)
    }
  }
  return new Proxy(base, { get: (target, name: string) => (name in own ? own[name] : target[name]), has: () => true })
})
vi.mock('../src/renderer/src/announce', () => ({ announce: vi.fn() }))
vi.mock('../src/renderer/src/components/ChatSearch', () => ({ ChatSearch: () => null }))
vi.mock('../src/renderer/src/components/composer/Composer', () => ({ AttachmentChip: () => null, Composer: () => null }))
// xterm needs a real canvas: this one keeps what was written to it.
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options = {}
    cols = 80
    rows = 24
    written = ''
    disposed = false
    parser = { registerOscHandler: () => ({ dispose: () => undefined }) }
    buffer = { normal: { length: 0, getLine: () => undefined }, active: { length: 0, getLine: () => undefined } }
    blur() {}
    clear() {}
    reset() {}
    writeln() {}
    scrollToBottom() {}
    hasSelection() {
      return false
    }
    getSelection() {
      return ''
    }
    select() {}
    selectAll() {}
    onTitleChange = () => ({ dispose: () => undefined })
    onScroll = () => ({ dispose: () => undefined })
    onWriteParsed = () => ({ dispose: () => undefined })
    onRender = () => ({ dispose: () => undefined })
    constructor() {
      pty.terminals.push(this)
    }
    loadAddon() {}
    open() {}
    focus() {}
    write(data: string) {
      this.written += data
    }
    attachCustomKeyEventHandler() {}
    onSelectionChange = () => ({ dispose: () => undefined })
    onData = () => ({ dispose: () => undefined })
    onResize = () => ({ dispose: () => undefined })
    dispose() {
      this.disposed = true
    }
  }
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} proposeDimensions() { return { cols: 80, rows: 24 } } dispose() {} } }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class { findNext() { return false } findPrevious() { return false } clearDecorations() {} onDidChangeResults() { return { dispose: () => undefined } } dispose() {} } }))
vi.mock('@xterm/addon-serialize', () => ({ SerializeAddon: class { serialize() { return '' } dispose() {} } }))

const at = '2026-10-27T10:00:00.000Z'
const session = { id: 's1', workspaceId: 'w1', agent: 'claude', status: 'idle', queue: [], title: 'Docs', createdAt: at } as never
const workspace = { id: 'w1', name: 'acme', branch: 'fix', baseBranch: 'main', state: 'ready', path: '/w', repoId: 'r1' } as never
const question = { kind: 'user', id: 'u1', turnId: 't1', text: 'How do I see it?', at }
const answer = { kind: 'assistant', id: 'a1', turnId: 't1', text: 'Open it:\n\n```bash\nopen https://example.com\n```\n' }

const chat = (hidden = false) => (
  <StrictMode>
    <ChatView session={session} workspace={workspace} active={!hidden} hidden={hidden} />
  </StrictMode>
)
/** Lets a spawn's promises settle. */
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))))
const listener = (id: string) => pty.listeners.get(id) as Listener | undefined
const live = () => pty.terminals.filter((term) => !term.disposed)
const run = async (name: string | RegExp = 'Run') => {
  await userEvent.click(screen.getByRole('button', { name }))
  await settle()
}

beforeEach(() => {
  resetFake()
  let n = 0
  pty.spawn.mockReset().mockImplementation(async () => `pty-${++n}`)
  pty.kill.mockReset()
  pty.listeners.clear()
  pty.terminals.length = 0
  Object.assign(fakeState, { approvals: [], chats: { s1: [question, answer] }, activeSession: { w1: 's1' }, chatJump: null })
  fakeState.snapshot.workspaces = [{ id: 'w1', repoId: 'r1' }]
})
afterEach(cleanup)

describe('a shell command in a reply', () => {
  it('starts a finished command once per click across hide and show, and Run again starts it again', async () => {
    const { rerender } = render(chat())
    await settle()
    expect(pty.spawn).not.toHaveBeenCalled()
    await run()
    expect(pty.spawn).toHaveBeenCalledTimes(1)
    act(() => listener('pty-1')?.exit(0))
    for (let i = 0; i < 2; i++) {
      rerender(chat(true))
      await settle()
      rerender(chat())
      await settle()
    }
    expect(pty.spawn).toHaveBeenCalledTimes(1)
    await run(process.env.BENCH_STRICT === '1' ? 'Run again' : /^Run( again)?$/)
    expect(pty.spawn).toHaveBeenCalledTimes(2)
  })

  it('does not start a running command again when its chat is hidden and shown', async () => {
    const { rerender } = render(chat())
    await settle()
    await run()
    for (let i = 0; i < 2; i++) {
      rerender(chat(true))
      await settle()
      rerender(chat())
      await settle()
    }
    expect(pty.spawn).toHaveBeenCalledTimes(1)
  })
})
