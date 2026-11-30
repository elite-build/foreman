// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScrollMarks, type ScrollMarksProps } from '../../src/renderer/src/ui/ScrollMarks'

// jsdom has no layout, so the log is given one: 2000px of content in a 500px view, with four marks at these offsets.
// The rail is as tall as the view, so a mark sits at a quarter of its offset on the rail (0, 150, 300, 425).
const AT: Record<string, number> = { a: 0, b: 600, c: 1200, d: 1700 }
let height = 2000
let top = 0

beforeEach(() => {
  height = 2000
  top = 0
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.id === 'log' ? height : 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.id === 'log' ? 500 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'scrollTop', 'get').mockImplementation(function (this: HTMLElement) {
    return this.id === 'log' ? top : 0
  })
  vi.spyOn(HTMLElement.prototype, 'scrollTop', 'set').mockImplementation(function (this: HTMLElement, value: number) {
    if (this.id === 'log') top = value
  })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const mark = (this as HTMLElement).dataset?.scrollMark
    const y = mark ? AT[mark] - top : 0
    return { top: y, bottom: y, left: 0, right: 0, width: 0, height: 0, x: 0, y, toJSON: () => ({}) } as DOMRect
  })
  Element.prototype.scrollTo = vi.fn(function (this: Element, options?: ScrollToOptions | number) {
    if (typeof options === 'object') top = options.top ?? top
    this.dispatchEvent(new Event('scroll'))
  }) as Element['scrollTo']
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function Log(props: Partial<ScrollMarksProps>) {
  const log = useRef<HTMLDivElement>(null)
  return (
    <div style={{ position: 'relative' }}>
      <div id="log" ref={log}>
        {Object.keys(AT).map((id) => (
          <section key={id} data-scroll-mark={id}>
            {id}
          </section>
        ))}
      </div>
      <ScrollMarks
        target={log}
        label="Prompts in this chat"
        marks={Object.keys(AT).map((id, i) => ({ id, label: `Prompt ${i + 1} of 4` }))}
        peek={(id) => `Prompt ${id}`}
        {...props}
      />
    </div>
  )
}

const rail = () => screen.getByRole('scrollbar', { name: 'Prompts in this chat' })
const scrollLog = (to: number) =>
  act(() => {
    top = to
    document.getElementById('log')!.dispatchEvent(new Event('scroll'))
  })

describe('ScrollMarks', () => {
  it('is a focusable vertical scrollbar for its log, named, with the mark being read as its value', () => {
    render(<Log />)
    expect(rail().tabIndex).toBe(0)
    expect(rail().getAttribute('aria-controls')).toBe('log')
    expect(rail().getAttribute('aria-orientation')).toBe('vertical')
    expect(rail().getAttribute('aria-valuenow')).toBe('0')
    expect(rail().getAttribute('aria-valuetext')).toBe('Prompt 1 of 4')
    scrollLog(1100)
    // 1100 of the 1500 it can scroll; the third mark (1200) is in the top third of the view.
    expect(rail().getAttribute('aria-valuenow')).toBe('73')
    expect(rail().getAttribute('aria-valuetext')).toBe('Prompt 3 of 4')
  })

  it('draws a mark per marked element, placed in proportion, and the visible part as a band', () => {
    const { container } = render(<Log />)
    const marks = [...container.querySelectorAll<HTMLElement>('.ui-scroll-marks__mark')]
    expect(marks.map((m) => m.style.top)).toEqual(['0px', '150px', '300px', '425px'])
    expect(marks[0].hasAttribute('data-current')).toBe(true)
    const band = container.querySelector<HTMLElement>('.ui-scroll-marks__band')!
    expect(band.style.height).toBe('125px')
    scrollLog(600)
    expect(band.style.top).toBe('150px')
  })

  it('hides the log\'s native scrollbar while it is mounted', () => {
    const { unmount } = render(<Log />)
    const log = document.getElementById('log')!
    expect(log.hasAttribute('data-ui-scroll-marks')).toBe(true)
    unmount()
    expect(log.hasAttribute('data-ui-scroll-marks')).toBe(false)
  })

  it('goes to the next and previous mark with ↓ and ↑, leaving the inset above it', async () => {
    const user = userEvent.setup()
    const onJump = vi.fn()
    render(<Log onJump={onJump} inset={12} />)
    rail().focus()
    await user.keyboard('{ArrowDown}')
    expect(onJump).toHaveBeenLastCalledWith('b')
    expect(top).toBe(588)
    await user.keyboard('{ArrowDown}')
    expect(onJump).toHaveBeenLastCalledWith('c')
    expect(top).toBe(1188)
    await user.keyboard('{ArrowUp}')
    expect(onJump).toHaveBeenLastCalledWith('b')
  })

  it('pages with Page Up and Page Down, and goes to the ends with Home and End', async () => {
    const user = userEvent.setup()
    render(<Log />)
    rail().focus()
    await user.keyboard('{PageDown}')
    expect(top).toBe(450)
    await user.keyboard('{End}')
    expect(top).toBe(2000)
    await user.keyboard('{Home}')
    expect(top).toBe(0)
  })

  it('peeks at the mark under the pointer, and goes to it on a click', () => {
    const onJump = vi.fn()
    render(<Log onJump={onJump} />)
    fireEvent.pointerMove(rail(), { clientY: 153 })
    expect(screen.getByRole('tooltip').textContent).toBe('Prompt b')
    expect(rail().getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id)
    fireEvent.pointerDown(rail(), { button: 0, clientY: 153, pointerId: 1 })
    expect(onJump).toHaveBeenCalledWith('b')
    fireEvent.pointerLeave(rail())
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('peeks at the mark being read while it has focus', () => {
    render(<Log />)
    act(() => rail().focus())
    expect(screen.getByRole('tooltip').textContent).toBe('Prompt a')
    act(() => rail().blur())
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('scrolls to where it is pressed away from a mark, and follows a drag', () => {
    const onJump = vi.fn()
    render(<Log onJump={onJump} />)
    fireEvent.pointerDown(rail(), { button: 0, clientY: 250, pointerId: 1 })
    // 250 of 500 on the rail is the middle of the content, centred in the view.
    expect(top).toBe(750)
    fireEvent.pointerMove(rail(), { clientY: 350, pointerId: 1 })
    expect(top).toBe(1150)
    fireEvent.pointerUp(rail(), { pointerId: 1 })
    expect(onJump).not.toHaveBeenCalled()
  })

  it('marks new content from newFrom to the end, and nothing without it', () => {
    const { container, rerender } = render(<Log newFrom={null} />)
    expect(container.querySelector('.ui-scroll-marks__new')).toBeNull()
    rerender(<Log newFrom={1600} />)
    expect(container.querySelector<HTMLElement>('.ui-scroll-marks__new')!.style.top).toBe('400px')
  })

  it('is hidden, and out of the tab order, when the content fits', () => {
    height = 400
    render(<Log />)
    const bar = screen.getByRole('scrollbar', { hidden: true })
    expect(bar.hidden).toBe(true)
    expect(bar.tabIndex).toBe(-1)
  })
})
