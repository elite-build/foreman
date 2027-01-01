// @vitest-environment jsdom
// Bench hidden test (B2, neutral variant): stt is mocked partially, so an implementation may import its other exports.
// The right-click menu for text (TextContextMenu): which items a field, a chat selection and a link get, what they do, and that
// anything with a menu of its own keeps it.
import './domShims'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeState } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)
vi.mock('../src/renderer/src/stt', async (importOriginal) => ({ ...(await importOriginal<object>()), openAskWith: vi.fn(async () => true) }))

const store = await import('../src/renderer/src/store')
const stt = await import('../src/renderer/src/stt')
const { TextContextMenu } = await import('../src/renderer/src/components/TextContextMenu')

const names = () => screen.queryAllByRole('menuitem').map((item) => item.textContent?.replace(/Ctrl\+.$/, ''))
const off = (name: string) => {
  const item = screen.getByRole('menuitem', { name: new RegExp(`^${name}(?! link)`) })
  return (item as HTMLButtonElement).disabled || item.getAttribute('aria-disabled') === 'true'
}

/** Select `words` inside `el`'s text, as a drag would. */
function select(el: Element, words: string) {
  const node = el.firstChild as Text
  const at = node.data.indexOf(words)
  const range = document.createRange()
  range.setStart(node, at)
  range.setEnd(node, at + words.length)
  getSelection()!.removeAllRanges()
  getSelection()!.addRange(range)
}

let exec: ReturnType<typeof vi.fn>

beforeEach(() => {
  exec = vi.fn(() => true)
  document.execCommand = exec as unknown as typeof document.execCommand
  fakeState.snapshot.settings.assistantEnabled = true
})

afterEach(() => {
  cleanup()
  getSelection()?.removeAllRanges()
  vi.clearAllMocks()
})

describe('TextContextMenu', () => {
  it('gives a text field Cut, Copy, Paste and Select all, with Cut and Copy off when nothing is selected', () => {
    render(
      <>
        <TextContextMenu />
        <textarea aria-label="Notes" defaultValue="hello world" />
      </>
    )
    const field = screen.getByRole('textbox', { name: 'Notes' }) as HTMLTextAreaElement
    field.setSelectionRange(3, 3)
    fireEvent.contextMenu(field)
    expect(names()).toEqual(['Cut', 'Copy', 'Paste', 'Select all'])
    expect(off('Cut')).toBe(true)
    expect(off('Copy')).toBe(true)
    expect(off('Paste')).toBe(false)
  })

  it('offers Format as code in a Markdown field and types it over the selection, so undo can take it back', () => {
    render(
      <>
        <TextContextMenu />
        <textarea aria-label="Message" data-markdown="" defaultValue="Wrap withRetry in a timeout" />
      </>
    )
    const field = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement
    field.setSelectionRange(5, 14)
    fireEvent.contextMenu(field)
    expect(names()).toEqual(['Cut', 'Copy', 'Paste', 'Format as code', 'Format as quote', 'Select all'])
    // The menu has focus now; the field's selection is put back before typing.
    field.setSelectionRange(0, 0)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Format as code' }))
    expect([field.selectionStart, field.selectionEnd]).toEqual([5, 14])
    expect(exec).toHaveBeenCalledWith('insertText', false, '`withRetry`')
  })

  it('gives no Copy or Cut in a password field', () => {
    render(
      <>
        <TextContextMenu />
        <input type="password" aria-label="Token" defaultValue="secret" />
      </>
    )
    const field = screen.getByLabelText('Token') as HTMLInputElement
    field.setSelectionRange(0, 6)
    fireEvent.contextMenu(field)
    expect(off('Cut')).toBe(true)
    expect(off('Copy')).toBe(true)
  })

  it('gives words selected in a chat Copy, Quote in reply, Ask about this and Find in chat', () => {
    render(
      <>
        <TextContextMenu />
        <div data-chat-workspace="w1" data-chat-session="s1">
          <div className="chat-scroll">
            <p>Done. It keeps the previous token now.</p>
          </div>
        </div>
      </>
    )
    const text = screen.getByText(/keeps the previous token/)
    select(text, 'keeps the previous token')
    fireEvent.contextMenu(text)
    expect(names()).toEqual(['Copy', 'Quote in reply', 'Ask about this', 'Find in chat'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Quote in reply' }))
    expect(store.fillComposer).toHaveBeenCalledWith('w1', 's1', '> keeps the previous token\n\n')

    select(text, 'keeps the previous token')
    fireEvent.contextMenu(text)
    fireEvent.click(screen.getByRole('menuitem', { name: /^Find in chat/ }))
    expect(store.sendUiCommand).toHaveBeenCalledWith('find-in-chat', 'w1', 'keeps the previous token')

    select(text, 'keeps the previous token')
    fireEvent.contextMenu(text)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ask about this' }))
    expect(stt.openAskWith).toHaveBeenCalledWith('About “keeps the previous token”: ')
  })

  it('says why Ask about this is off when Ask Foreman is turned off', () => {
    fakeState.snapshot.settings.assistantEnabled = false
    render(
      <>
        <TextContextMenu />
        <div data-chat-workspace="w1" data-chat-session="s1">
          <div className="chat-scroll">
            <p>Some reply text.</p>
          </div>
        </div>
      </>
    )
    const text = screen.getByText('Some reply text.')
    select(text, 'reply')
    fireEvent.contextMenu(text)
    expect(off('Ask about this')).toBe(true)
    expect(screen.getByText('Ask Foreman is off in Settings')).toBeTruthy()
  })

  it('gives a link Open link and Copy link, and opens it as a click would', () => {
    render(
      <>
        <TextContextMenu />
        <p>
          See <a href="https://example.com/guide">the guide</a>.
        </p>
      </>
    )
    const link = screen.getByRole('link', { name: 'the guide' })
    const clicked = vi.fn((e: Event) => e.preventDefault())
    link.addEventListener('click', clicked)
    fireEvent.contextMenu(link)
    expect(names()).toEqual(['Open link', 'Copy link', 'Copy'])
    expect(off('Copy')).toBe(true)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open link' }))
    expect(clicked).toHaveBeenCalledTimes(1)
  })

  it('shows nothing on plain text with nothing selected', () => {
    render(
      <>
        <TextContextMenu />
        <p>Plain words</p>
      </>
    )
    const event = fireEvent.contextMenu(screen.getByText('Plain words'))
    expect(event).toBe(true)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('leaves alone anything that shows a menu of its own', () => {
    render(
      <>
        <TextContextMenu />
        <textarea aria-label="Owned" defaultValue="text" onContextMenu={(e) => e.preventDefault()} />
      </>
    )
    act(() => void fireEvent.contextMenu(screen.getByRole('textbox', { name: 'Owned' })))
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
