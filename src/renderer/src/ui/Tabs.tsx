import { ChevronDown } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from 'react'
import { nextIndex } from './keys'
import { MenuButton, MenuLabel, MenuRadioItem } from './Menu'

export type TabsVariant = 'underline' | 'pill' | 'chat' | 'rail'

type TabsContextValue = {
  base: string
  value: string
  onChange: (value: string) => void
  // Values that have a TabPanel, so a tab only points at a panel that exists.
  panels: ReadonlySet<string>
  registerPanel: (value: string) => () => void
}

const TabsContext = createContext<TabsContextValue | null>(null)

function useTabs(part: string): TabsContextValue {
  const ctx = useContext(TabsContext)
  if (!ctx) throw new Error(`<${part}> must be rendered inside <Tabs>`)
  return ctx
}

// Values become part of DOM ids, and aria-controls is a space-separated list.
const slug = (value: string) => encodeURIComponent(value).replace(/%/g, '_')
const tabDomId = (base: string, value: string) => `${base}-tab-${slug(value)}`
const panelDomId = (base: string, value: string) => `${base}-panel-${slug(value)}`

const join = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' ')

export type TabsProps = Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> & {
  value: string
  onChange: (value: string) => void
  // underline: settings pages; pill: filters in a bordered track; chat: closable, browser-style tabs; rail: a narrow
  // column of modes, each an icon over its name (the sidebar's rail; use with a vertical TabList).
  variant?: TabsVariant
  ref?: Ref<HTMLDivElement>
}

export function Tabs({ value, onChange, variant = 'underline', className, children, ref, ...rest }: TabsProps) {
  const base = useId()
  const [panels, setPanels] = useState<ReadonlySet<string>>(() => new Set())
  const registerPanel = useCallback((panel: string) => {
    setPanels((prev) => new Set(prev).add(panel))
    return () =>
      setPanels((prev) => {
        const next = new Set(prev)
        next.delete(panel)
        return next
      })
  }, [])
  return (
    <TabsContext value={{ base, value, onChange, panels, registerPanel }}>
      <div {...rest} ref={ref} className={join('ui-tabs', `ui-tabs--${variant}`, className)}>
        {children}
      </div>
    </TabsContext>
  )
}

// The tabs a person can reach: not one hidden behind its rename field, and not one folded into the overflow menu.
const tabsIn = (list: HTMLElement) => Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]')).filter((el) => !el.hidden && !el.closest('[data-folded]'))
const isOff = (el: HTMLElement) => (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true'

export type TabListOverflow = {
  // The menu's name and heading ("All chats").
  label: string
  // The trigger's accessible name, given how many tabs are out of the strip ("All chats, 1 not shown").
  count: (folded: number) => string
  // The second line of a tab that is out of the strip, in the menu ("Not in the strip").
  notShown?: string
}

export type TabListProps = Omit<HTMLAttributes<HTMLDivElement>, 'role' | 'aria-label' | 'aria-orientation'> & {
  // The tab strip's accessible name.
  label: string
  // vertical: the tabs stack in a column (a side rail) and ↑ ↓ move between them instead of ← →.
  orientation?: 'horizontal' | 'vertical'
  // Horizontal only: one row of whole tabs. Tabs that don't fit leave the strip (the selected one never does), and a
  // "+N" menu button after the list lists every tab, so none is out of sight unannounced.
  overflow?: TabListOverflow
  // Controls after the tabs (New chat, Open browser): rendered beside the tablist, not inside it, so the list owns
  // only tabs, and they stay in place whatever the tabs do.
  end?: ReactNode
  ref?: Ref<HTMLDivElement>
}

type Folded = { value: string; label: string; detail?: string; disabled: boolean; out: boolean }[]

// Hides (data-folded) the tabs after the last one that fits whole, keeping the selected one, and says what each tab is
// for the menu. Measured with every tab shown, so it works from their natural widths.
function fold(list: HTMLElement): Folded {
  const kids = Array.from(list.children) as HTMLElement[]
  const tabs = kids.filter((el) => el.classList.contains('ui-tab'))
  for (const el of tabs) el.removeAttribute('data-folded')
  const style = getComputedStyle(list)
  const gap = parseFloat(style.columnGap) || 0
  const room = list.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
  const width = (el: HTMLElement) => el.getBoundingClientRect().width
  const widths = tabs.map(width)
  let used = kids.filter((el) => !tabs.includes(el)).reduce((sum, el) => sum + width(el) + gap, 0)
  const all = used + widths.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, tabs.length - 1)
  if (all > room + 0.5) {
    const selected = tabs.findIndex((el) => el.hasAttribute('data-selected'))
    const shown = new Set<number>()
    if (selected >= 0) {
      shown.add(selected)
      used += widths[selected]
    }
    for (let i = 0; i < tabs.length; i++) {
      if (i === selected) continue
      const need = widths[i] + (shown.size ? gap : 0)
      if (used + need > room + 0.5) break
      used += need
      shown.add(i)
    }
    tabs.forEach((el, i) => {
      if (!shown.has(i)) el.setAttribute('data-folded', '')
    })
  }
  return tabs.flatMap((el) => {
    const button = el.querySelector<HTMLButtonElement>('[role="tab"]')
    const value = button?.dataset.tabValue
    if (!button || value === undefined) return []
    return [{ value, label: button.dataset.menuLabel ?? button.textContent ?? '', detail: button.dataset.menuDetail, disabled: button.disabled, out: el.hasAttribute('data-folded') }]
  })
}

// ← → (↑ ↓ when vertical) Home End move between the tabs and select (focus follows selection). Other focusable
// children of the list (a "new tab" button) keep their own Tab stops and their own keys.
export function TabList({ label, orientation = 'horizontal', overflow, end, className, children, onKeyDown, ref, ...rest }: TabListProps) {
  const ctx = useTabs('TabList')
  const local = useRef<HTMLDivElement | null>(null)
  const folding = Boolean(overflow) && orientation === 'horizontal'
  const [folded, setFolded] = useState<Folded>([])
  // Picking a tab in the menu puts focus on it once it is back in the strip.
  const focusPicked = useRef(false)

  const refold = useCallback(() => {
    const list = local.current
    if (!list) return
    const next = fold(list)
    setFolded((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
  }, [])

  // Again when the strip or a tab changes size (the window, the panel, a renamed chat).
  const sizes = useRef<ResizeObserver | null>(null)
  useEffect(() => {
    const list = local.current
    if (!folding || !list || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => refold())
    sizes.current = observer
    observer.observe(list)
    for (const el of Array.from(list.children)) observer.observe(el)
    return () => {
      observer.disconnect()
      sizes.current = null
    }
  }, [folding, refold])
  // After every render (the tabs render on their own), and before paint, so a tab never shows cut and then goes.
  useLayoutEffect(() => {
    const list = local.current
    if (!folding || !list) return
    for (const el of Array.from(list.children)) sizes.current?.observe(el)
    refold()
    if (focusPicked.current) {
      focusPicked.current = false
      list.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus()
    }
  })
  // Leaving overflow puts every tab back.
  useLayoutEffect(() => {
    if (folding) return
    for (const el of Array.from(local.current?.querySelectorAll('[data-folded]') ?? [])) el.removeAttribute('data-folded')
    setFolded((prev) => (prev.length ? [] : prev))
  }, [folding])

  // One Tab stop: the selected tab, or the first enabled one when the selected is disabled or absent.
  // Done on the DOM after every render because the tabs render independently of the list.
  useLayoutEffect(() => {
    const list = local.current
    if (!list) return
    const tabs = tabsIn(list)
    const stop = tabs.find((el) => el.getAttribute('aria-selected') === 'true' && !isOff(el)) ?? tabs.find((el) => !isOff(el))
    for (const el of tabs) el.tabIndex = el === stop ? 0 : -1
  })

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(e)
    if (e.defaultPrevented) return
    const target = e.target as HTMLElement
    // Keys typed in a rename field or on a close button aren't tab navigation.
    if (target.getAttribute('role') !== 'tab') return
    const tabs = tabsIn(e.currentTarget)
    const next = nextIndex(e.key, tabs.indexOf(target as HTMLButtonElement), tabs.length, { orientation, wrap: true, disabled: (i) => isOff(tabs[i]) })
    if (next === undefined || isOff(tabs[next])) return
    e.preventDefault()
    const value = tabs[next].dataset.tabValue
    if (value !== undefined && value !== ctx.value) ctx.onChange(value)
    tabs[next].focus()
  }

  const list = (
    <div
      {...rest}
      ref={(node) => {
        local.current = node
        if (typeof ref === 'function') ref(node)
        else if (ref) ref.current = node
      }}
      className={join('ui-tablist', className)}
      role="tablist"
      aria-label={label}
      aria-orientation={orientation}
      onKeyDown={handleKeyDown}
    >
      {children}
    </div>
  )
  if (!folding && !end) return list
  const out = folding ? folded.filter((tab) => tab.out).length : 0
  return (
    <div className={join('ui-tabstrip', folding && 'ui-tabstrip--overflow')}>
      {list}
      {overflow && out > 0 && (
        <MenuButton
          className="ui-tabstrip__more"
          look="ghost"
          small
          portal
          label={overflow.label}
          aria-label={overflow.count(out)}
          title={overflow.count(out)}
          trigger={
            <>
              +{out}
              <ChevronDown size={12} aria-hidden="true" />
            </>
          }
        >
          <MenuLabel>{overflow.label}</MenuLabel>
          {folded.map((tab) => (
            <MenuRadioItem
              key={tab.value}
              checked={tab.value === ctx.value}
              disabled={tab.disabled}
              description={[tab.detail, tab.out && overflow.notShown].filter(Boolean).join(' · ') || undefined}
              onSelect={() => {
                focusPicked.current = true
                if (tab.value !== ctx.value) ctx.onChange(tab.value)
              }}
            >
              {tab.label}
            </MenuRadioItem>
          ))}
        </MenuButton>
      )}
      {end && <span className="ui-tabstrip__end">{end}</span>}
    </div>
  )
}

export type TabProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'role' | 'id' | 'aria-selected' | 'aria-controls' | 'children' | 'value'> & {
  value: string
  children: ReactNode
  // Controls beside the tab (a close button), kept as siblings of the tab button, never inside it.
  actions?: ReactNode
  // While set (a rename field), it takes the tab's place and the tab button stays in the DOM, hidden, so its panel keeps its name.
  editor?: ReactNode
  // What the TabList's overflow menu calls this tab (default: its text), and a quieter second line (a chat's model).
  menuLabel?: string
  menuDetail?: string
  ref?: Ref<HTMLButtonElement>
}

export function Tab({ value, children, actions, editor, menuLabel, menuDetail, disabled, className, onClick, ref, ...rest }: TabProps) {
  const ctx = useTabs('Tab')
  const selected = ctx.value === value
  return (
    <span className={join('ui-tab', className)} data-selected={selected || undefined} data-editing={editor ? '' : undefined}>
      <button
        {...rest}
        ref={ref}
        type="button"
        role="tab"
        id={tabDomId(ctx.base, value)}
        data-tab-value={value}
        data-menu-label={menuLabel}
        data-menu-detail={menuDetail}
        aria-selected={selected}
        aria-controls={ctx.panels.has(value) ? panelDomId(ctx.base, value) : undefined}
        tabIndex={selected && !disabled ? 0 : -1}
        disabled={disabled}
        hidden={editor ? true : undefined}
        className="ui-tab__button"
        onClick={(e: MouseEvent<HTMLButtonElement>) => {
          onClick?.(e)
          if (!e.defaultPrevented && !selected) ctx.onChange(value)
        }}
      >
        {children}
      </button>
      {editor}
      {actions && <span className="ui-tab__actions">{actions}</span>}
    </span>
  )
}

export type TabPanelProps = Omit<HTMLAttributes<HTMLDivElement>, 'role' | 'id' | 'aria-labelledby'> & {
  value: string
  // Keep the content mounted (hidden) while another tab is selected.
  keepMounted?: boolean
  ref?: Ref<HTMLDivElement>
}

export function TabPanel({ value, keepMounted, className, children, ref, ...rest }: TabPanelProps) {
  const ctx = useTabs('TabPanel')
  const { registerPanel } = ctx
  useLayoutEffect(() => registerPanel(value), [registerPanel, value])
  const selected = ctx.value === value
  return (
    <div {...rest} ref={ref} className={join('ui-tabpanel', className)} role="tabpanel" id={panelDomId(ctx.base, value)} aria-labelledby={tabDomId(ctx.base, value)} hidden={!selected}>
      {selected || keepMounted ? children : null}
    </div>
  )
}
