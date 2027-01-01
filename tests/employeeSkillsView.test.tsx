// @vitest-environment jsdom
// An AI employee's Skills tab and a skill it proposes (components/employees/EmployeeSkills.tsx, MemoryProposals.tsx,
// docs/ai-employees.md §5.5): each skill with what it's for, who wrote it and the runs that used it, Edit and ⋯ Remove,
// New skill…'s editor checking what it saves; a proposed skill in Needs you with Keep, Edit… (kept with the edits) and
// Decline.
import './domShims'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultEmployee, serializeEmployee, type EmployeeView } from '../src/shared/employees'
import type { MemoryProposal } from '../src/shared/memory'
import { skillText, type EmployeeSkill } from '../src/shared/skills'
import { SkillsTab } from '../src/renderer/src/components/employees/EmployeeSkills'
import { ProposalDecision } from '../src/renderer/src/components/employees/MemoryProposals'
import { fakeApi, fakeState, resetFake, storeModule } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)

const original = fakeState.snapshot
const NOW = Date.now()
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()
const d = { ...defaultEmployee({ id: 'e-uma1', colour: 'purple', repos: ['site'], loadouts: [{ agent: 'claude', model: 'claude-opus-5-5' }], text: { name: 'Uma', role: 'Product designer', responsibilities: ['Draw mocks'] } }), template: 'ux-designer' as const }
const uma: EmployeeView = { id: 'e-uma1', path: 'bots/e-uma1.toml', name: 'Uma', role: 'Product designer', colour: 'purple', responsibilities: [], problems: [], state: 'active', changed: false, blob: 'b', text: serializeEmployee(d), promptBlob: 'p', prompt: '', definition: d, fingerprint: 'f' }
const skill = (patch: Partial<EmployeeSkill>): EmployeeSkill => ({ name: 'x', description: 'd', body: 'b', path: 'p', blob: 'b1', from: 'person', uses: 0, ...patch })
const SKILLS: EmployeeSkill[] = [
  skill({ name: 'app-look', description: 'Use the app’s tokens and screenshots; one page per option.', from: 'person', uses: 6, lastUsed: ago(30), blob: 'b-look' }),
  skill({ name: 'pick-one-gate', description: 'Always 3–4 options with one suggested.', from: 'employee', keptAt: '2026-12-20T10:00:00.000Z', uses: 4 }),
  skill({ name: 'draw-mocks', description: 'Draw it as HTML mocks.', from: 'template' })
]

beforeEach(() => {
  resetFake()
  fakeState.snapshot = {
    ...original,
    organizations: [{ id: 'o1', name: 'Acme', memoryRepoId: 'mem', createdAt: ago(9000) }],
    repos: [{ id: 'mem', name: 'acme-memory', rootPath: 'C:\\code\\acme-memory', defaultBranch: 'main', spaceId: 'o1' }],
    employees: { o1: { head: 'h1', employees: [uma] } },
    employeeWork: { o1: { tasks: [], runs: [], last: {}, proposals: [], revision: 1 } }
  }
})
afterEach(() => {
  cleanup()
  fakeState.snapshot = original
})

describe('the Skills tab', () => {
  it('lists each skill with what it’s for, who wrote it and the runs that used it; ⋯ removes one', async () => {
    const user = userEvent.setup()
    const reload = vi.fn()
    fakeApi.removeEmployeeSkill = vi.fn(async () => [])
    render(<SkillsTab orgId="o1" employee={uma} skills={SKILLS} reload={reload} />)
    const list = screen.getByRole('list', { name: 'Uma’s skills' })
    const [look, gate, mocks] = within(list).getAllByRole('listitem')
    expect(look.textContent).toMatch(/app-look.*Use the app’s tokens.*written by you · used in 6 runs, last /)
    expect(gate.textContent).toContain('proposed by Uma, kept by you')
    expect(gate.textContent).toContain('used in 4 runs')
    expect(mocks.textContent).toContain('from the template “UX designer” · not used yet')
    expect(screen.getByText(/Your own Claude Code skills stay out\./)).toBeTruthy()
    await user.click(within(look).getByRole('button', { name: 'More for app-look' }))
    await user.click(screen.getByRole('menuitem', { name: 'Remove skill' }))
    await waitFor(() => expect(fakeApi.removeEmployeeSkill).toHaveBeenCalledWith('o1', 'e-uma1', 'app-look', 'b-look'))
    expect(storeModule.showToast).toHaveBeenCalledWith('Removed app-look.')
  })

  it('New skill… opens the editor, which makes the name a slug and says what is missing before it saves', async () => {
    const user = userEvent.setup()
    fakeApi.saveEmployeeSkill = vi.fn(async () => [])
    render(<SkillsTab orgId="o1" employee={uma} skills={[]} reload={() => undefined} />)
    expect(screen.getByText(/Uma has no skills yet/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'New skill…' }))
    const dialog = screen.getByRole('dialog', { name: 'New skill for Uma' })
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Release Steps')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(within(dialog).getByRole('alert').textContent).toBe('Say what the skill is for, in one line.')
    await user.type(within(dialog).getByRole('textbox', { name: 'What it’s for' }), 'Before tagging a release.')
    await user.type(within(dialog).getByRole('textbox', { name: 'How-to' }), '1. Bump the version.')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(fakeApi.saveEmployeeSkill).toHaveBeenCalledWith('o1', 'e-uma1', { name: 'release-steps', description: 'Before tagging a release.', body: '1. Bump the version.' }, null, undefined))
  })
})

describe('a skill an employee proposes', () => {
  const proposal: MemoryProposal = {
    id: 'mp1', orgId: 'o1', path: 'memory/bots/e-uma1/skills/pick-one-gate/SKILL.md', kind: 'write', employeeId: 'e-uma1', runId: 'r1', why: 'You picked from options 4 times.', createdAt: ago(5),
    text: skillText({ name: 'pick-one-gate', description: 'When drawing mocks for a decision, give 3–4 options.', body: '1. Draw 3–4 options.' })
  }

  it('waits in Needs you with the SKILL.md and why; Keep keeps it, Decline declines it', async () => {
    const user = userEvent.setup()
    fakeApi.keepMemoryProposal = vi.fn(async () => ({ ok: true, commit: 'c' }))
    fakeApi.retireMemoryProposal = vi.fn(async () => undefined)
    render(<ProposalDecision proposal={proposal} place={{ form: 'card' }} who="Uma" />)
    expect(screen.getByText('Skill proposal')).toBeTruthy()
    expect(screen.getByText('New skill: pick-one-gate')).toBeTruthy()
    expect(screen.getByText(/You picked from options 4 times\./)).toBeTruthy()
    expect(screen.getByText(/Saved in acme-memory · given to Uma’s runs only/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /^Keep/ }))
    await waitFor(() => expect(fakeApi.keepMemoryProposal).toHaveBeenCalledWith('o1', 'mp1'))
    await user.click(screen.getByRole('button', { name: /^Decline/ }))
    await waitFor(() => expect(fakeApi.retireMemoryProposal).toHaveBeenCalledWith('o1', 'mp1'))
  })

  it('Edit… opens the editor with it, and saving keeps it with the edits in one call', async () => {
    const user = userEvent.setup()
    fakeApi.keepMemoryProposal = vi.fn(async () => ({ ok: true, commit: 'c' }))
    render(<ProposalDecision proposal={proposal} place={{ form: 'card' }} who="Uma" />)
    await user.click(screen.getByRole('button', { name: /^Edit…/ }))
    const dialog = screen.getByRole('dialog', { name: 'Edit Uma’s proposed skill pick-one-gate' })
    const body = within(dialog).getByRole('textbox', { name: 'How-to' })
    await user.clear(body)
    await user.type(body, '1. Draw 4 options.')
    await user.click(within(dialog).getByRole('button', { name: 'Keep' }))
    await waitFor(() =>
      expect(fakeApi.keepMemoryProposal).toHaveBeenCalledWith('o1', 'mp1', '---\nname: pick-one-gate\ndescription: "When drawing mocks for a decision, give 3–4 options."\n---\n\n1. Draw 4 options.\n')
    )
  })
})
