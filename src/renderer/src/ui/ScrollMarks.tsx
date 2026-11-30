import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type HTMLAttributes, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'

// A scrollbar that is also a map: it stands in for the native scrollbar of `target` (a scroll container) and draws a
// mark where each `[data-scroll-mark]` element inside it sits, the visible part as a faint band, and optionally a
// stretch for content added since the reader stopped following (`newFrom`). Hovering near a mark shows `peek` for it;
// clicking a mark scrolls to it; dragging anywhere else scrolls. A `scrollbar` for keyboard and screen-reader users:
// ↑ ↓ go to the previous and next mark, Page Up and Page Down by a screen, Home and End to the ends. The parent must be
// `position: relative` and hold `target`; the rail sits over its right edge.

export type ScrollMark = {
  // Matches `data-scroll-mark` on the element inside `target` that the mark stands for.
  id: string
  // The mark in words, read as the scrollbar's value while it is the current one ("Prompt 6 of 8").
  label: string
}

export type ScrollMarksProps = Omit<HTMLAttributes<HTMLDivElement>, 'role' | 'children' | 'aria-label' | 'onKeyDown'> & {
  // The scroll container it stands in for. Its native scrollbar is hidden while the rail is mounted.
  target: RefObject<HTMLElement | null>
  // The accessible name ("Prompts in this chat").
  label: string
  // In document order.
  marks: ScrollMark[]
  // What to show beside a mark under the pointer, or the current one while the rail has focus.
  peek?: (id: string) => ReactNode
  // Pixels from the top of the content where new content starts; from there to the end is marked. null for none.
  newFrom?: number | null
  // Room left above a mark's element when it is scrolled to.
  inset?: number
  // After scrolling to a mark (a click or ↑ ↓).
  onJump?: (id: string) => void
}

type Geometry = { top: number; height: number; view: number; at: Record<string, number> }

// How near (in rail pixels) the pointer has to be to a mark to pick it.
const REACH = 8
const NONE: Geometry = { top: 0, height: 0, view: 0, at: {} }

const still = () => {
  // The resolved Reduce Motion setting (theme.ts sets the attribute); before it exists, the OS preference.
  const resolved = document.documentElement.dataset.reduceMotion
  return resolved ? resolved === 'on' : typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function ScrollMarks({ target, label, marks, peek, newFrom = null, inset = 12, onJump, className, onFocus, onBlur, ...rest }: ScrollMarksProps) {
  const [geo, setGeo] = useState<Geometry>(NONE)
  const [hot, setHot] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const rail = useRef<HTMLDivElement>(null)
  const peekId = useId()
  const ids = marks.map((m) => m.id).join('\n')

  // Where each mark's element sits only changes when the content does; scrolling only moves the band.
  const measure = useCallback(() => {
    const el = target.current
    if (!el) return
    const box = el.getBoundingClientRect().top - el.scrollTop
    const at: Record<string, number> = {}
    for (const item of el.querySelectorAll<HTMLElement>('[data-scroll-mark]')) at[item.dataset.scrollMark!] = item.getBoundingClientRect().top - box
    setGeo({ top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight, at })
  }, [target])

  useLayoutEffect(() => {
    const el = target.current
    if (!el) return
    el.setAttribute('data-ui-scroll-marks', '')
    measure()
    const onScroll = () => setGeo((g) => (g.top === el.scrollTop && g.height === el.scrollHeight ? g : { ...g, top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight }))
    el.addEventListener('scroll', onScroll, { passive: true })
    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure)
      observer.observe(el)
      for (const child of el.children) observer.observe(child)
    }
    return () => {
      el.removeAttribute('data-ui-scroll-marks')
      el.removeEventListener('scroll', onScroll)
      observer?.disconnect()
    }
  }, [target, measure])

  // New marks, or marks gone: measure again.
  useLayoutEffect(measure, [ids, measure])

  const scrollable = geo.height > geo.view + 1
  const railHeight = () => rail.current?.clientHeight || geo.view
  const toRail = (y: number) => (geo.height ? (y / geo.height) * railHeight() : 0)
  const placed = marks.filter((m) => geo.at[m.id] !== undefined)
  // The mark being read: the last one that starts in the top third of the view.
  const current = placed.findLast((m) => geo.at[m.id] <= geo.top + geo.view / 3) ?? placed[0]
  const max = Math.max(1, geo.height - geo.view)

  const scrollTo = (top: number) => target.current?.scrollTo({ top, behavior: still() ? 'auto' : 'smooth' })
  const jump = (id: string) => {
    const at = geo.at[id]
    if (at === undefined) return
    scrollTo(Math.max(0, at - inset))
    onJump?.(id)
  }
  const nearest = (y: number) => {
    let best: string | null = null
    let distance = REACH
    for (const m of placed) {
      const d = Math.abs(toRail(geo.at[m.id]) - y)
      if (d < distance) [best, distance] = [m.id, d]
    }
    return best
  }
  const pointerY = (e: PointerEvent<HTMLDivElement>) => e.clientY - e.currentTarget.getBoundingClientRect().top
  const dragTo = (y: number) => {
    const el = target.current
    if (el) el.scrollTop = (y / railHeight()) * geo.height - geo.view / 2
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const line = geo.top + inset
    let next: ScrollMark | undefined
    if (e.key === 'ArrowDown') next = placed.find((m) => geo.at[m.id] > line + 1)
    else if (e.key === 'ArrowUp') next = placed.findLast((m) => geo.at[m.id] < line - 1)
    else if (e.key === 'PageDown' || e.key === 'PageUp') scrollTo(geo.top + (e.key === 'PageDown' ? 1 : -1) * geo.view * 0.9)
    else if (e.key === 'Home') scrollTo(0)
    else if (e.key === 'End') scrollTo(geo.height)
    else return
    e.preventDefault()
    if (next) {
      setHot(next.id)
      jump(next.id)
    }
  }

  const shown = hot !== null && peek && geo.at[hot] !== undefined ? hot : null
  const peekTop = shown ? Math.min(Math.max(toRail(geo.at[shown]), 24), railHeight() - 24) : 0

  return (
    <div
      {...rest}
      ref={rail}
      className={['ui-scroll-marks', className].filter(Boolean).join(' ')}
      hidden={!scrollable}
      data-dragging={dragging || undefined}
      role="scrollbar"
      aria-label={label}
      aria-controls={target.current?.id || undefined}
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round((Math.min(geo.top, max) / max) * 100)}
      aria-valuetext={current?.label}
      aria-describedby={shown ? peekId : undefined}
      tabIndex={scrollable ? 0 : -1}
      onKeyDown={onKeyDown}
      onFocus={(e) => {
        onFocus?.(e)
        if (current) setHot(current.id)
      }}
      onBlur={(e) => {
        onBlur?.(e)
        setHot(null)
      }}
      onPointerMove={(e) => {
        if (dragging) return dragTo(pointerY(e))
        setHot(nearest(pointerY(e)))
      }}
      onPointerLeave={() => !dragging && setHot(null)}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        const mark = nearest(pointerY(e))
        if (mark) return jump(mark)
        e.currentTarget.setPointerCapture?.(e.pointerId)
        setDragging(true)
        dragTo(pointerY(e))
      }}
      onPointerUp={() => setDragging(false)}
      onPointerCancel={() => setDragging(false)}
      onLostPointerCapture={() => setDragging(false)}
    >
      <div className="ui-scroll-marks__band" style={{ top: toRail(geo.top), height: Math.max(16, toRail(geo.view)) }} />
      {newFrom !== null && newFrom < geo.height && <div className="ui-scroll-marks__new" style={{ top: toRail(newFrom) }} />}
      {placed.map((m) => (
        <div key={m.id} className="ui-scroll-marks__mark" data-current={m.id === current?.id || undefined} data-hot={m.id === shown || undefined} style={{ top: toRail(geo.at[m.id]) }} />
      ))}
      {shown && (
        <div id={peekId} className="ui-scroll-marks__peek" role="tooltip" style={{ top: peekTop }}>
          {peek!(shown)}
        </div>
      )}
    </div>
  )
}
