// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Tab, TabList, TabPanel, Tabs, type TabsVariant } from '../../src/renderer/src/ui/Tabs'
import { readCss, ruleBody } from './cssRule'

afterEach(cleanup)

function Demo({ variant, onChange, disabled, initial = 'general', children }: { variant?: TabsVariant; onChange?: (v: string) => void; disabled?: string; initial?: string; children?: ReactNode }) {
  const [value, setValue] = useState(initial)
  return (
    <Tabs value={value} onChange={(v) => (onChange?.(v), setValue(v))} variant={variant}>
      <TabList label="Repository settings">
        <Tab value="general">General</Tab>
        <Tab value="scripts" disabled={disabled === 'scripts'}>
          Scripts
        </Tab>
        <Tab value="actions" disabled={disabled === 'actions'}>
          Actions
        </Tab>
        {children}
      </TabList>
      <TabPanel value="general">General settings</TabPanel>
      <TabPanel value="scripts">Scripts settings</TabPanel>
      <TabPanel value="actions">Actions settings</TabPanel>
    </Tabs>
  )
}

const tab = (name: string) => screen.getByRole('tab', { name })

describe('Tabs', () => {
  it('names the tablist, marks the selected tab and links each tab to its panel', () => {
    render(<Demo />)
    expect(screen.getByRole('tablist', { name: 'Repository settings' })).toBeTruthy()
    expect(tab('General').getAttribute('aria-selected')).toBe('true')
    expect(tab('Scripts').getAttribute('aria-selected')).toBe('false')
    const panel = screen.getByRole('tabpanel', { name: 'General' })
    expect(panel.textContent).toBe('General settings')
    expect(tab('General').getAttribute('aria-controls')).toBe(panel.id)
    expect(panel.getAttribute('aria-labelledby')).toBe(tab('General').id)
  })

  it('hides the other panels and leaves them empty', () => {
    const { container } = render(<Demo />)
    const hidden = container.querySelectorAll('[role="tabpanel"][hidden]')
    expect(hidden).toHaveLength(2)
    for (const p of hidden) expect(p.textContent).toBe('')
    expect(screen.queryByText('Scripts settings')).toBeNull()
  })

  it('has one Tab stop on the selected tab', async () => {
    const user = userEvent.setup()
    render(
      <>
        <Demo initial="scripts" />
        <button>after</button>
      </>
    )
    await user.tab()
    expect(document.activeElement).toBe(tab('Scripts'))
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'after' }))
  })

  it('arrows move focus and select, wrapping at the ends', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Demo onChange={onChange} />)
    await user.tab()
    await user.keyboard('{ArrowRight}')
    expect(document.activeElement).toBe(tab('Scripts'))
    expect(screen.getByRole('tabpanel').textContent).toBe('Scripts settings')
    await user.keyboard('{ArrowLeft}{ArrowLeft}')
    expect(document.activeElement).toBe(tab('Actions'))
    await user.keyboard('{Home}')
    expect(document.activeElement).toBe(tab('General'))
    await user.keyboard('{End}')
    expect(document.activeElement).toBe(tab('Actions'))
    expect(onChange.mock.calls.map((c) => c[0])).toEqual(['scripts', 'general', 'actions', 'general', 'actions'])
  })

  it('ignores up and down, which are not horizontal tab keys', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Demo onChange={onChange} />)
    await user.tab()
    await user.keyboard('{ArrowDown}{ArrowUp}')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('vertical: says so, moves with up and down, and ignores left and right', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    function Rail() {
      const [value, setValue] = useState('one')
      return (
        <Tabs value={value} onChange={(v) => (onChange(v), setValue(v))}>
          <TabList label="Rail" orientation="vertical">
            <Tab value="one">One</Tab>
            <Tab value="two">Two</Tab>
          </TabList>
        </Tabs>
      )
    }
    render(<Rail />)
    expect(screen.getByRole('tablist', { name: 'Rail' }).getAttribute('aria-orientation')).toBe('vertical')
    await user.tab()
    await user.keyboard('{ArrowRight}{ArrowLeft}')
    expect(onChange).not.toHaveBeenCalled()
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(tab('Two'))
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(tab('One'))
    expect(onChange.mock.calls.map((c) => c[0])).toEqual(['two', 'one'])
  })

  it('a horizontal list says it is horizontal', () => {
    render(<Demo />)
    expect(screen.getByRole('tablist').getAttribute('aria-orientation')).toBe('horizontal')
  })

  it('skips a disabled tab', async () => {
    const user = userEvent.setup()
    render(<Demo disabled="scripts" />)
    await user.tab()
    await user.keyboard('{ArrowRight}')
    expect(document.activeElement).toBe(tab('Actions'))
  })

  it('makes the first enabled tab the Tab stop when the selected one is disabled', async () => {
    const user = userEvent.setup()
    render(<Demo initial="scripts" disabled="scripts" />)
    expect(tab('Scripts').tabIndex).toBe(-1)
    await user.tab()
    expect(document.activeElement).toBe(tab('General'))
  })

  it('selects on click, and a click on the selected tab changes nothing', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Demo onChange={onChange} />)
    await user.click(tab('General'))
    expect(onChange).not.toHaveBeenCalled()
    await user.click(tab('Actions'))
    expect(onChange).toHaveBeenCalledWith('actions')
    expect(tab('Actions').getAttribute('aria-selected')).toBe('true')
  })

  it('keeps hidden panels mounted when asked', () => {
    render(
      <Tabs value="a" onChange={() => {}}>
        <TabList label="x">
          <Tab value="a">A</Tab>
          <Tab value="b">B</Tab>
        </TabList>
        <TabPanel value="a">one</TabPanel>
        <TabPanel value="b" keepMounted>
          two
        </TabPanel>
      </Tabs>
    )
    expect(screen.getByText('two', { ignore: 'none' })).toBeTruthy()
  })

  it('only points aria-controls at panels that exist', () => {
    render(
      <Tabs value="a" onChange={() => {}} variant="chat">
        <TabList label="Chats">
          <Tab value="a">A</Tab>
        </TabList>
      </Tabs>
    )
    expect(tab('A').hasAttribute('aria-controls')).toBe(false)
  })

  it('throws when a part is used outside Tabs', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => render(<Tab value="x">X</Tab>)).toThrow(/inside <Tabs>/)
    expect(() => render(<TabList label="x">{null}</TabList>)).toThrow(/inside <Tabs>/)
    quiet.mockRestore()
  })

  describe('chat variant', () => {
    function Chats({ editing, onClose }: { editing?: string; onClose?: (id: string) => void }) {
      const [value, setValue] = useState('one')
      const close = (id: string) => (
        <button aria-label={`Close ${id}`} onClick={() => onClose?.(id)}>
          x
        </button>
      )
      return (
        <Tabs value={value} onChange={setValue} variant="chat">
          <TabList label="Chats">
            <Tab value="one" actions={close('one')}>
              Chat one
            </Tab>
            <Tab value="two" actions={close('two')} editor={editing === 'two' ? <input aria-label="Rename chat" defaultValue="Chat two" /> : undefined}>
              Chat two
            </Tab>
            <Tab value="three" actions={close('three')}>
              Chat three
            </Tab>
            <button aria-label="New chat">+</button>
          </TabList>
        </Tabs>
      )
    }

    it('keeps the close button beside the tab, not inside it, and out of the arrow keys', async () => {
      const user = userEvent.setup()
      const onClose = vi.fn()
      render(<Chats onClose={onClose} />)
      const one = tab('Chat one')
      expect(one.querySelector('button')).toBeNull()
      expect(screen.getByRole('button', { name: 'Close one' }).closest('[role="tab"]')).toBeNull()
      await user.tab()
      expect(document.activeElement).toBe(one)
      await user.keyboard('{ArrowRight}')
      expect(document.activeElement).toBe(tab('Chat two'))
      await user.click(screen.getByRole('button', { name: 'Close three' }))
      expect(onClose).toHaveBeenCalledWith('three')
      expect(tab('Chat two').getAttribute('aria-selected')).toBe('true')
    })

    it('does not treat keys in a close button as tab navigation', async () => {
      const user = userEvent.setup()
      render(<Chats />)
      screen.getByRole('button', { name: 'Close one' }).focus()
      await user.keyboard('{ArrowRight}')
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close one' }))
      expect(tab('Chat one').getAttribute('aria-selected')).toBe('true')
    })

    it('shows a rename field in place of the tab and leaves the hidden tab in the DOM', async () => {
      const user = userEvent.setup()
      render(<Chats editing="two" />)
      const input = screen.getByRole('textbox', { name: 'Rename chat' })
      expect(input.closest('[role="tab"]')).toBeNull()
      expect(screen.queryByRole('tab', { name: 'Chat two' })).toBeNull()
      const hiddenTab = screen.getAllByRole('tab', { hidden: true }).find((el) => el.getAttribute('data-tab-value') === 'two')
      expect(hiddenTab?.hidden).toBe(true)
      // Arrows typed in the field move its caret; they don't switch tabs. The hidden tab is skipped when arrowing.
      await user.click(input)
      await user.keyboard('{ArrowLeft}')
      expect(tab('Chat one').getAttribute('aria-selected')).toBe('true')
      await user.click(tab('Chat one'))
      await user.keyboard('{ArrowRight}')
      expect(document.activeElement).toBe(tab('Chat three'))
    })
  })
})

describe('rail variant', () => {
  function Rail() {
    const [value, setValue] = useState('work')
    return (
      <Tabs value={value} onChange={setValue} variant="rail">
        <TabList label="Modes" orientation="vertical">
          <Tab value="inbox">
            <svg aria-hidden />
            <span>Inbox</span>
          </Tab>
          <Tab value="work">
            <svg aria-hidden />
            <span>Work</span>
          </Tab>
          <Tab value="team">
            <svg aria-hidden />
            <span>Team</span>
          </Tab>
        </TabList>
      </Tabs>
    )
  }

  it('is a vertical tab list named by its words, moving with up and down', async () => {
    const user = userEvent.setup()
    const { container } = render(<Rail />)
    expect(container.querySelector('.ui-tabs--rail')).not.toBeNull()
    expect(screen.getByRole('tablist', { name: 'Modes' }).getAttribute('aria-orientation')).toBe('vertical')
    expect(tab('Work').getAttribute('aria-selected')).toBe('true')
    await user.tab()
    expect(document.activeElement).toBe(tab('Work'))
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(tab('Team'))
    expect(tab('Team').getAttribute('aria-selected')).toBe('true')
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(tab('Inbox').getAttribute('aria-selected')).toBe('true')
  })

  it('stacks the icon over the word and fills the selected tab, with a forced-colours outline', () => {
    const css = readCss('tabs')
    expect(ruleBody(css, '.ui-tabs--rail .ui-tab__button')).toMatch(/flex-direction:\s*column/)
    expect(ruleBody(css, ".ui-tabs--rail .ui-tab__button[aria-selected='true']")).toMatch(/background:\s*var\(--bg-selected\)/)
    expect(css).toMatch(/forced-colors: active[\s\S]*ui-tabs--rail[\s\S]*outline: 2px solid Highlight/)
  })
})

describe('Tabs overflow', () => {
  it('keeps every tab at its own size and wraps the list; the chat list scrolls in one row instead', () => {
    const css = readCss('tabs')
    expect(ruleBody(css, '.ui-tablist')).toMatch(/flex-wrap:\s*wrap/)
    expect(ruleBody(css, '.ui-tab')).toMatch(/flex:\s*none/)
    // Pill tabs fill the track but never shrink below their content.
    expect(ruleBody(css, '.ui-tabs--pill .ui-tab')).toMatch(/flex:\s*1 0 auto/)
    const chat = ruleBody(css, '.ui-tabs--chat > .ui-tablist') ?? ''
    expect(chat).toMatch(/flex-wrap:\s*nowrap/)
    expect(chat).toMatch(/overflow-x:\s*auto/)
    expect(ruleBody(css, '.ui-tabs--chat .ui-tab')).toMatch(/flex:\s*none/)
  })

  it('renders every tab of a long list in every variant', () => {
    for (const variant of ['underline', 'pill', 'chat', 'rail'] as const) {
      render(
        <Tabs value="t0" onChange={() => {}} variant={variant}>
          <TabList label="Many">
            {Array.from({ length: 11 }, (_, i) => (
              <Tab key={i} value={`t${i}`}>{`Tab ${i}`}</Tab>
            ))}
          </TabList>
        </Tabs>
      )
      expect(screen.getAllByRole('tab')).toHaveLength(11)
      cleanup()
    }
  })
})

describe('TabList overflow menu', () => {
  // jsdom has no layout: each tab is 100px wide and the list has `room` px.
  function measure(room: number) {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
      return this.getAttribute('role') === 'tablist' ? room : 0
    })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const width = this.classList.contains('ui-tab') ? 100 : 0
      return { x: 0, y: 0, top: 0, left: 0, right: width, bottom: 0, width, height: 0, toJSON: () => ({}) } as DOMRect
    })
  }
  afterEach(() => vi.restoreAllMocks())

  const names = ['One', 'Two', 'Three', 'Four']
  function Strip({ onChange, end }: { onChange?: (v: string) => void; end?: ReactNode }) {
    const [value, setValue] = useState('one')
    return (
      <Tabs value={value} onChange={(v) => (onChange?.(v), setValue(v))} variant="chat">
        <TabList label="Chats" overflow={{ label: 'All chats', count: (n) => `All chats, ${n} not shown`, notShown: 'Not in the strip' }} end={end}>
          {names.map((name) => (
            <Tab key={name} value={name.toLowerCase()} menuLabel={`${name} chat`} menuDetail="Opus">
              {name}
            </Tab>
          ))}
        </TabList>
      </Tabs>
    )
  }
  const folded = () => names.filter((name) => tab(name).closest('.ui-tab')!.hasAttribute('data-folded'))

  it('shows only the tabs that fit whole and says how many are out of the strip, outside the tablist', () => {
    measure(250)
    render(<Strip end={<button type="button">New chat</button>} />)
    expect(folded()).toEqual(['Three', 'Four'])
    const more = screen.getByRole('button', { name: 'All chats, 2 not shown' })
    expect(more.textContent).toBe('+2')
    expect(more.getAttribute('aria-haspopup')).toBe('menu')
    // The tablist owns only tabs: the menu button and the end controls are its siblings.
    const list = screen.getByRole('tablist', { name: 'Chats' })
    expect(list.contains(more)).toBe(false)
    expect(list.contains(screen.getByRole('button', { name: 'New chat' }))).toBe(false)
    expect(Array.from(list.querySelectorAll('button')).every((b) => b.getAttribute('role') === 'tab')).toBe(true)
  })

  it('has no menu when every tab fits', () => {
    measure(1000)
    render(<Strip />)
    expect(folded()).toEqual([])
    expect(screen.queryByRole('button', { name: /not shown/ })).toBeNull()
  })

  it('moves with the arrow keys over the tabs in the strip only', async () => {
    measure(250)
    render(<Strip />)
    tab('One').focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(document.activeElement).toBe(tab('Two'))
    await userEvent.keyboard('{ArrowRight}')
    expect(document.activeElement).toBe(tab('One'))
  })

  it('lists every tab in its menu, the current one checked, and picking one brings it into the strip with focus', async () => {
    measure(250)
    const onChange = vi.fn()
    render(<Strip onChange={onChange} />)
    const more = screen.getByRole('button', { name: 'All chats, 2 not shown' })
    more.focus()
    await userEvent.keyboard('{ArrowDown}')
    const menu = screen.getByRole('menu', { name: 'All chats' })
    const items = screen.getAllByRole('menuitemradio')
    expect(items.map((item) => item.querySelector('.ui-menu__label')?.textContent)).toEqual(['One chat', 'Two chat', 'Three chat', 'Four chat'])
    expect(items[0].getAttribute('aria-checked')).toBe('true')
    expect(items[1].textContent).toContain('Opus')
    expect(items[1].textContent).not.toContain('Not in the strip')
    expect(items[3].textContent).toContain('Opus · Not in the strip')
    expect(menu).toBeTruthy()
    await userEvent.click(items[3])
    expect(onChange).toHaveBeenCalledWith('four')
    // The selected tab is never folded: Four and the first that fits beside it.
    expect(folded()).toEqual(['Two', 'Three'])
    expect(document.activeElement).toBe(tab('Four'))
  })

  it('keeps a tab out of the strip out of the tab order', () => {
    const css = readCss('tabs')
    expect(ruleBody(css, '.ui-tab[data-folded]')).toMatch(/display:\s*none/)
    expect(ruleBody(css, '.ui-tabstrip--overflow > .ui-tablist')).toMatch(/flex-wrap:\s*nowrap/)
  })
})
