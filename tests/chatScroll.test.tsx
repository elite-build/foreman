// @vitest-environment jsdom
// Scrolling a chat's log: its scrollbar is a rail with a mark per message the reader sent (ui/ScrollMarks), and scrolling
// up shows buttons back to the latest output (counting what arrived since) and to the latest message.
import './domShims'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatView } from '../src/renderer/src/components/ChatView'
import { announce } from '../src/renderer/src/announce'
import { fakeState, resetFake } from './rendererStore'

const listeners = vi.hoisted(() => new Set<() => void>())

// The fake store, but live: a component re-renders when what it selected changes, as with the real one.
vi.mock('../src/renderer/src/store', async () => {
  const base = (await import('./rendererStore')).storeModule as Record<string, unknown>
  const { fakeState: state } = await import('./rendererStore')
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }
  const own: Record<string, unknown> = {
    useStore: (selector: (s: typeof state) => unknown) => useSyncExternalStore(subscribe, () => selector(state))
  }
  return new Proxy(base, { get: (target, name: string) => (name in own ? own[name] : target[name]), has: () => true })
})
vi.mock('../src/renderer/src/announce', () => ({ announce: vi.fn() }))
vi.mock('../src/renderer/src/components/ChatSearch', () => ({ ChatSearch: () => null }))
vi.mock('../src/renderer/src/components/Markdown', () => ({ Markdown: ({ text }: { text: string }) => <div>{text}</div> }))
vi.mock('../src/renderer/src/components/composer/Composer', () => ({ AttachmentChip: () => null, Composer: () => null }))

const at = '2026-10-27T10:00:00.000Z'
const session = (over: Record<string, unknown> = {}) => ({ id: 's1', workspaceId: 'w1', agent: 'claude', status: 'idle', queue: [], title: 'Login bug', createdAt: at, ...over }) as never
const workspace = () => ({ id: 'w1', name: 'acme', branch: 'fix', baseBranch: 'main', state: 'ready', path: '/w', repoId: 'r1' }) as never
const user = (n: number) => ({ kind: 'user', id: `u${n}`, turnId: `t${n}`, text: `Question ${n}`, at })
const reply = (n: number, text: string, id = `a${n}`) => ({ kind: 'assistant', id, turnId: `t${n}`, text })
const end = (n: number) => ({ kind: 'turn-end', id: `e${n}`, turnId: `t${n}`, outcome: 'completed' })

const notify = () => act(() => listeners.forEach((l) => l()))

/** jsdom has no layout: give the log a height, a content height and a scroll offset of its own. */
function measure(el: HTMLElement) {
  const box = { top: 0, height: 1000, client: 300 }
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => box.top, set: (v: number) => (box.top = Math.max(0, Math.min(v, box.height - box.client))) })
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => box.height })
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => box.client })
  return box
}

function open(over: Record<string, unknown> = {}) {
  const view = render(<ChatView session={session(over)} workspace={workspace()} active />)
  const log = view.container.querySelector<HTMLElement>('.chat-scroll')!
  const box = measure(log)
  const scrollTo = (top: number) => {
    log.scrollTop = top
    fireEvent.scroll(log)
  }
  scrollTo(box.height)
  return { ...view, log, box, scrollTo }
}

beforeEach(() => {
  resetFake()
  vi.mocked(announce).mockClear()
  Object.assign(fakeState, { approvals: [], chats: { s1: [user(1), reply(1, 'First answer'), end(1), user(2), reply(2, 'Second answer'), end(2)] }, activeSession: { w1: 's1' }, chatJump: null })
  fakeState.snapshot.workspaces = [{ id: 'w1', repoId: 'r1' }]
})
afterEach(cleanup)

describe('the log\'s rail', () => {
  it('stands in for the scrollbar, with a mark at each message the reader sent', () => {
    const { container } = open()
    const rail = screen.getByRole('scrollbar', { name: 'Your messages in this chat' })
    expect(rail.getAttribute('aria-controls')).toBe(container.querySelector('.chat-scroll')!.id)
    expect([...container.querySelectorAll('[data-scroll-mark]')].map((el) => el.getAttribute('data-scroll-mark'))).toEqual(['u1', 'u2'])
    expect(container.querySelectorAll('.ui-scroll-marks__mark')).toHaveLength(2)
    expect(rail.getAttribute('aria-valuetext')).toMatch(/^Your message \d of 2$/)
  })
})

describe('scrolled up', () => {
  it('shows the buttons back while the reader is away from the bottom, and not at it', () => {
    const { scrollTo } = open()
    expect(screen.queryByRole('button', { name: 'Latest' })).toBeNull()
    scrollTo(100)
    expect(screen.getByRole('button', { name: 'Latest' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Your message' })).toBeTruthy()
    scrollTo(700)
    expect(screen.queryByRole('button', { name: 'Latest' })).toBeNull()
  })

  it('counts what arrived since, marks it on the rail, and says so once', () => {
    const { container, scrollTo, box } = open({ status: 'running', turnId: 't3' })
    scrollTo(100)
    expect(container.querySelector('.ui-scroll-marks__new')).toBeNull()
    fakeState.chats = { s1: [...fakeState.chats.s1, user(3), reply(3, 'Working on it')] }
    box.height = 1400
    notify()
    expect(screen.getByRole('button', { name: 'Latest · 2 new' })).toBeTruthy()
    expect(container.querySelector('.ui-scroll-marks__new')).not.toBeNull()
    fakeState.chats = { s1: [...fakeState.chats.s1, reply(3, 'Still working', 'a3b')] }
    notify()
    expect(screen.getByRole('button', { name: 'Latest · 3 new' })).toBeTruthy()
    expect(vi.mocked(announce).mock.calls.filter(([text]) => text === 'New messages below')).toHaveLength(1)
  })

  it('Latest goes back to the bottom and follows again', () => {
    const { log, box, scrollTo } = open({ status: 'running', turnId: 't3' })
    scrollTo(100)
    fakeState.chats = { s1: [...fakeState.chats.s1, user(3)] }
    notify()
    fireEvent.click(screen.getByRole('button', { name: 'Latest · 1 new' }))
    expect(log.scrollTop).toBe(box.height - box.client)
    expect(screen.queryByRole('button', { name: /^Latest/ })).toBeNull()
  })

  it('Your message goes to the latest turn and puts focus on its heading', () => {
    const { container, scrollTo } = open()
    const articles = container.querySelectorAll<HTMLElement>('[data-turn]')
    const scrolled = vi.fn()
    articles[1].scrollIntoView = scrolled
    scrollTo(100)
    fireEvent.click(screen.getByRole('button', { name: 'Your message' }))
    expect(scrolled).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }))
    expect(document.activeElement).toBe(articles[1].querySelector('[data-turn-heading]'))
  })
})
