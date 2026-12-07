// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MenuButton, MenuCheckboxItem, MenuItem, MenuSeparator } from '../../src/renderer/src/ui/Menu'

afterEach(cleanup)

function Demo({ onLabel = () => {}, onRename = () => {} }: { onLabel?: (on: boolean) => void; onRename?: () => void }) {
  return (
    <>
      <button>before</button>
      <MenuButton label="Workspace actions" trigger="Actions">
        <MenuItem onSelect={onRename}>Rename</MenuItem>
        <MenuItem
          hint="Important"
          submenuLabel="Labels"
          submenu={
            <>
              <MenuCheckboxItem checked onCheckedChange={onLabel}>
                Important
              </MenuCheckboxItem>
              <MenuCheckboxItem checked={false} onCheckedChange={onLabel}>
                Someday
              </MenuCheckboxItem>
              <MenuSeparator />
              <MenuItem>New label…</MenuItem>
            </>
          }
        >
          Labels
        </MenuItem>
        <MenuItem>Archive</MenuItem>
      </MenuButton>
    </>
  )
}

const open = async () => userEvent.click(screen.getByRole('button', { name: 'Actions' }))
const labels = () => screen.getByRole('menuitem', { name: /^Labels/ })

describe('MenuItem submenu', () => {
  it('is a menu item that says it opens a menu and what is set inside', async () => {
    render(<Demo />)
    await open()
    expect(labels().getAttribute('aria-haspopup')).toBe('menu')
    expect(labels().getAttribute('aria-expanded')).toBe('false')
    expect(labels().textContent).toContain('Important')
    expect(screen.queryByRole('menu', { name: 'Labels' })).toBeNull()
  })

  it('opens on click with focus on its first item, and the parent keeps its own stops', async () => {
    render(<Demo />)
    await open()
    await userEvent.click(labels())
    expect(labels().getAttribute('aria-expanded')).toBe('true')
    const sub = screen.getByRole('menu', { name: 'Labels' })
    expect(sub.contains(document.activeElement)).toBe(true)
    expect(document.activeElement?.textContent).toBe('Important')
    // the submenu's items are not the parent's stops: two menus, each with its own items
    expect(screen.getAllByRole('menu')).toHaveLength(2)
  })

  it('opens with → and closes with ← or Escape, returning to its item without closing the menu', async () => {
    render(<Demo />)
    await open()
    labels().focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(screen.getByRole('menu', { name: 'Labels' })).toBeTruthy()
    await userEvent.keyboard('{ArrowDown}')
    expect(document.activeElement?.textContent).toBe('Someday')
    await userEvent.keyboard('{ArrowLeft}')
    expect(screen.queryByRole('menu', { name: 'Labels' })).toBeNull()
    expect(document.activeElement).toBe(labels())

    await userEvent.keyboard('{ArrowRight}')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu', { name: 'Labels' })).toBeNull()
    expect(screen.getByRole('menu', { name: 'Workspace actions' })).toBeTruthy()
    expect(document.activeElement).toBe(labels())

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('keys inside the submenu stay in it: ↓ wraps within its items, never into the parent', async () => {
    render(<Demo />)
    await open()
    labels().focus()
    await userEvent.keyboard('{ArrowRight}{ArrowDown}{ArrowDown}')
    expect(document.activeElement?.textContent).toBe('New label…')
    await userEvent.keyboard('{ArrowDown}')
    expect(document.activeElement?.textContent).toBe('Important')
  })

  it('choosing an item in it runs its action and closes the whole menu', async () => {
    const onLabel = vi.fn()
    render(<Demo onLabel={onLabel} />)
    await open()
    await userEvent.click(labels())
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Someday' }))
    expect(onLabel).toHaveBeenCalledWith(true)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a click in the submenu is not outside the menu, a click elsewhere closes both', async () => {
    render(<Demo />)
    await open()
    await userEvent.click(labels())
    await userEvent.click(screen.getByRole('menu', { name: 'Labels' }))
    expect(screen.getByRole('menu', { name: 'Workspace actions' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'before' }))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('hover opens it without moving focus, and moving onto another item closes it', async () => {
    render(<Demo />)
    await open()
    const rename = screen.getByRole('menuitem', { name: 'Rename' })
    await userEvent.hover(labels())
    expect(screen.getByRole('menu', { name: 'Labels' })).toBeTruthy()
    expect(document.activeElement).not.toBe(screen.getByRole('menuitemcheckbox', { name: 'Important' }))
    await userEvent.hover(rename)
    expect(screen.queryByRole('menu', { name: 'Labels' })).toBeNull()
  })

  it('Tab closes the whole menu like any other', async () => {
    render(<Demo />)
    await open()
    await userEvent.click(labels())
    await userEvent.keyboard('{Tab}')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a disabled submenu item does not open', async () => {
    render(
      <MenuButton label="A" trigger="Actions">
        <MenuItem disabled submenuLabel="Sub" submenu={<MenuItem>One</MenuItem>}>
          Group
        </MenuItem>
      </MenuButton>
    )
    await open()
    await userEvent.hover(screen.getByRole('menuitem', { name: 'Group' }))
    expect(screen.queryByRole('menu', { name: 'Sub' })).toBeNull()
  })
})
