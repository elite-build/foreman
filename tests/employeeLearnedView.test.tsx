// @vitest-environment jsdom
// "What I've learned" on an employee's Overview (docs/ai-employees.md §4): its memory newest first with each line's source,
// Undo on last night's lines and Forget on older ones, the last tidy-up with Undo last night, Tidy now only while the
// organization has it on and privacy mode is off (which the card says), and the organization's switch.
import './domShims'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memoryLines, type LearnedView } from '../src/shared/tidyUp'
import { EmployeeLearned } from '../src/renderer/src/components/employees/EmployeeLearned'
import { fakeApi, fakeState, resetFake } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)

const original = fakeState.snapshot
const NEW = '- 2026-12-23: UI work gets mocks drawn and approved before any build part starts. · from #settings-dark-mode (send-back, 2026-12-21)'
const OLD = '- 2026-12-03: You review every pull request yourself. · from #onboarding-email (answer, 2026-12-03)'

function learned(patch: Partial<LearnedView> = {}): LearnedView {
  const lines = memoryLines(`${OLD}\n${NEW}\n`)
    .map((l) => (l.raw === NEW ? { ...l, last: true, added: true } : l))
    .reverse()
  return {
    enabled: true,
    privacy: false,
    lines,
    blob: 'b1',
    last: { orgId: 'o1', employeeId: 'e-pm', at: '2026-12-23T03:12:00.000Z', by: 'night', commit: 'abc1234', added: [NEW], fresh: [NEW], merged: 0, replaced: 0, retired: [], read: 3, undoable: true },
    running: false,
    ...patch
  }
}

function setup(on: boolean, privacy = false, view = learned()) {
  fakeState.snapshot = {
    ...original,
    settings: { ...original.settings, privacyMode: privacy },
    organizations: [{ id: 'o1', name: 'Acme', createdAt: 'x', ...(on ? { learnsFromCorrections: true } : {}) }],
    memory: { o1: { state: 'ok', head: 'h1' } }
  }
  fakeApi.employeeLearned = vi.fn(async () => view)
}

beforeEach(() => resetFake())
afterEach(() => {
  cleanup()
  fakeState.snapshot = original
})

describe('What I’ve learned', () => {
  it('lists the lines newest first with where each came from; Undo on last night’s, Forget on older; Undo last night', async () => {
    const user = userEvent.setup()
    setup(true)
    render(<EmployeeLearned orgId="o1" employeeId="e-pm" name="Priya" />)
    await screen.findByText('UI work gets mocks drawn and approved before any build part starts.')
    expect(screen.getByText('2 lines')).toBeTruthy()
    expect(screen.getByText(/from #settings-dark-mode \(send-back, 2026-12-21\)/)).toBeTruthy()
    expect(screen.getByText(/Last tidy-up: .* · 1 added, 0 merged or replaced/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Undo “UI work gets mocks drawn and approved before any build part starts.”' }))
    expect(fakeApi.forgetLearnedLine).toHaveBeenCalledWith('o1', 'e-pm', NEW, 'b1')
    await user.click(screen.getByRole('button', { name: 'Forget “You review every pull request yourself.”' }))
    expect(fakeApi.forgetLearnedLine).toHaveBeenLastCalledWith('o1', 'e-pm', OLD, 'b1')
    await user.click(screen.getByRole('button', { name: 'Undo last night' }))
    expect(fakeApi.undoEmployeeTidyUp).toHaveBeenCalledWith('o1', 'e-pm')
    await user.click(screen.getByRole('button', { name: 'Tidy now' }))
    await waitFor(() => expect(fakeApi.tidyEmployeeMemory).toHaveBeenCalledWith('o1', 'e-pm'))
  })

  it('is off until the organization turns it on, and says why it doesn’t run in privacy mode', async () => {
    const user = userEvent.setup()
    setup(false)
    const view = render(<EmployeeLearned orgId="o1" employeeId="e-pm" name="Priya" />)
    await screen.findByText('UI work gets mocks drawn and approved before any build part starts.')
    expect(screen.getByRole('button', { name: 'Tidy now' }).hasAttribute('disabled')).toBe(true)
    const toggle = screen.getByRole('switch', { name: /Learn from my corrections at night \(Acme\)/ })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    await user.click(toggle)
    expect(fakeApi.setOrganizationLearning).toHaveBeenCalledWith('o1', true)
    view.unmount()
    setup(true, true, learned({ privacy: true }))
    render(<EmployeeLearned orgId="o1" employeeId="e-pm" name="Priya" />)
    await screen.findByText('UI work gets mocks drawn and approved before any build part starts.')
    expect(screen.getAllByText(/Privacy mode is on, so the nightly tidy-up doesn’t run/).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Tidy now' }).hasAttribute('disabled')).toBe(true)
  })

  it('says when nothing was learned yet', async () => {
    setup(true, false, learned({ lines: [], last: undefined }))
    render(<EmployeeLearned orgId="o1" employeeId="e-pm" name="Priya" />)
    expect(await screen.findByText('Priya hasn’t written anything to remember yet.')).toBeTruthy()
  })
})
