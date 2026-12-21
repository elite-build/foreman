// @vitest-environment jsdom
// Top label filter chip bar, inline Popover manager, 4×4 icon grid and compact row marks (components/labels.tsx).
import './domShims'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LabelDialogs, LabelFilterBar, LabelMarks, LabelTags } from '../src/renderer/src/components/labels'
import type { Label } from '../src/shared/labels'
import { fakeApi, fakeState, resetFake, storeModule } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)

const LABELS: Label[] = [
  { id: 'lb-important', name: 'Important', icon: 'flag' },
  { id: 'lb-someday', name: 'Someday', icon: 'sunrise' },
  { id: 'lb-docs', name: 'Docs', icon: 'book' },
  { id: 'lb-bugs', name: 'Bugs', icon: 'bug' }
]

beforeEach(() => {
  resetFake()
  ;(storeModule.setSidebarLabel as ReturnType<typeof vi.fn>).mockClear?.()
  fakeState.sidebarView = { repo: null, filter: 'all', query: '', showFinished: false, groupBy: 'repository' }
  fakeState.snapshot.labels = LABELS
  fakeState.snapshot.workspaces = [
    { id: 'w1', repoId: 'r1', name: 'one', state: 'ready', labels: ['lb-important'] },
    { id: 'w2', repoId: 'r1', name: 'two', state: 'ready', labels: ['lb-important', 'lb-docs'] },
    { id: 'w3', repoId: 'r2', name: 'three', state: 'archived', labels: ['lb-important'] }
  ]
})

afterEach(cleanup)

describe('LabelFilterBar and Popover manager', () => {
  it('shows used labels as toggle chips and keeps unused ones inside the popover trigger', async () => {
    const user = userEvent.setup()
    render(<LabelFilterBar counts={{ 'lb-important': 2, 'lb-someday': 0, 'lb-docs': 1, 'lb-bugs': 0 }} active={null} />)

    const important = screen.getByRole('button', { name: 'Important, 2 workspaces' })
    const docs = screen.getByRole('button', { name: 'Docs, 1 workspace' })
    expect(important.getAttribute('aria-pressed')).toBe('false')
    expect(docs.getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('button', { name: /Someday/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'All labels and manage' }).textContent).toContain('+2')

    await user.click(important)
    expect(storeModule.setSidebarLabel).toHaveBeenCalledWith('lb-important')
  })

  it('keeps an active filter visible as a pressed chip even when it has 0 workspaces', async () => {
    const user = userEvent.setup()
    render(<LabelFilterBar counts={{ 'lb-important': 2, 'lb-someday': 0, 'lb-docs': 1, 'lb-bugs': 0 }} active="lb-someday" />)

    const activeChip = screen.getByRole('button', { name: 'Someday, 0 workspaces' })
    expect(activeChip.getAttribute('aria-pressed')).toBe('true')
    await user.click(activeChip)
    expect(storeModule.setSidebarLabel).toHaveBeenCalledWith(null)
  })

  it('adds, reorders, edits inline (with 4×4 icon grid) and deletes labels from the popover', async () => {
    const user = userEvent.setup()
    fakeApi.saveLabel = vi.fn(async (input) => ({ id: input.id ?? 'lb-new', name: input.name, icon: input.icon }))
    fakeApi.moveLabel = vi.fn(async () => undefined)
    fakeApi.removeLabel = vi.fn(async () => undefined)

    render(
      <>
        <LabelDialogs />
        <LabelFilterBar counts={{ 'lb-important': 2, 'lb-someday': 0, 'lb-docs': 1, 'lb-bugs': 0 }} active="lb-important" />
      </>
    )

    await user.click(screen.getByRole('button', { name: 'All labels and manage' }))
    const pop = await screen.findByRole('dialog', { name: 'Labels' })
    expect(within(pop).getByText('4 of 16')).toBeTruthy()
    expect(within(pop).getAllByRole('listitem')).toHaveLength(4)

    // Total across Foreman (including archived) is surfaced on the row title when it exceeds this space's count.
    expect(within(pop).getByRole('button', { name: 'Important, 2 workspaces' }).getAttribute('title')).toBe('2 here · 3 across Foreman')

    // Reorder keeps the popover open.
    await user.click(within(pop).getByRole('button', { name: 'Move Someday up' }))
    expect(fakeApi.moveLabel).toHaveBeenCalledWith('lb-someday', 'up')
    expect(screen.getByRole('dialog', { name: 'Labels' })).toBeTruthy()

    // Inline add with auto-suggested icon from the name ("Release" -> rocket).
    const addInput = within(pop).getByPlaceholderText('New label…')
    await user.type(addInput, 'Release')
    await user.click(within(pop).getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(fakeApi.saveLabel).toHaveBeenCalledWith({ name: 'Release', icon: 'rocket' }))

    // Inline edit opens inside the row; 4×4 icon grid marks taken icons disabled with their owner.
    await user.click(within(pop).getByRole('button', { name: 'Edit Docs' }))
    const editInput = within(pop).getByDisplayValue('Docs')
    const iconTriggers = within(pop).getAllByRole('button', { name: 'Change' })
    await user.click(iconTriggers[0]!)
    const iconGrid = await screen.findByRole('dialog', { name: 'Icon' })
    expect((within(iconGrid).getByRole('button', { name: 'Flag (used by Important)' }) as HTMLButtonElement).disabled).toBe(true)
    await user.click(within(iconGrid).getByRole('button', { name: 'Star' }))

    await user.clear(editInput)
    await user.type(editInput, 'Guides')
    await user.click(within(pop).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(fakeApi.saveLabel).toHaveBeenCalledWith({ id: 'lb-docs', name: 'Guides', icon: 'star' }))

    // Delete closes the popover and opens the confirmation dialog with total affected count.
    await user.click(within(pop).getByRole('button', { name: 'Delete Important' }))
    const confirm = await screen.findByRole('dialog', { name: 'Delete “Important”?' })
    expect(within(confirm).getByText('It is on 3 workspaces. It comes off all of them, and they stay.')).toBeTruthy()
    await user.click(within(confirm).getByRole('button', { name: 'Delete label' }))
    await waitFor(() => expect(fakeApi.removeLabel).toHaveBeenCalledWith('lb-important'))
  })

  it('cancels inline edit on Escape without closing the popover', async () => {
    const user = userEvent.setup()
    render(<LabelFilterBar counts={{ 'lb-important': 1 }} active={null} />)

    await user.click(screen.getByRole('button', { name: 'All labels and manage' }))
    const pop = await screen.findByRole('dialog', { name: 'Labels' })
    await user.click(within(pop).getByRole('button', { name: 'Edit Important' }))
    const editInput = within(pop).getByDisplayValue('Important')
    await user.type(editInput, 'ish{Escape}')

    expect(screen.getByRole('dialog', { name: 'Labels' })).toBeTruthy()
    expect(within(pop).queryByDisplayValue('Importantish')).toBeNull()
  })
})

describe('LabelMarks and LabelTags', () => {
  it('renders at most two compact icon marks with titles on rows, plus +N, and full named tags in hover cards', () => {
    const { container } = render(
      <>
        <LabelMarks ids={['lb-important', 'lb-someday', 'lb-docs']} />
        <div data-testid="card">
          <LabelTags ids={['lb-important', 'lb-someday', 'lb-docs']} />
        </div>
      </>
    )
    const marks = container.querySelectorAll('.label-mark')
    expect(marks).toHaveLength(2)
    expect(marks[0]!.getAttribute('title')).toBe('Important')
    expect(marks[1]!.getAttribute('title')).toBe('Someday')
    expect(marks[0]!.textContent).toBe('')
    expect(container.querySelector('.label-marks')!.textContent).toBe('+1')

    const card = screen.getByTestId('card')
    expect(card.textContent).toContain('Important')
    expect(card.textContent).toContain('Someday')
    expect(card.textContent).toContain('Docs')
  })
})
