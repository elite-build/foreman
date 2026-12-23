// @vitest-environment jsdom
// The Factory mode's first screens (docs/research/software-factory-impl-2.md §5.2, mock 01 A): the sidebar's list of apps
// and work orders, and the page with what needs you. Read only: a command is copied, nothing changes state.
import './domShims'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FactoryList } from '../src/renderer/src/components/factory/FactoryList'
import { FactoryView } from '../src/renderer/src/components/factory/FactoryView'
import { sidebarModes } from '../src/renderer/src/sidebarModes'
import type { FactoryAppView, FactoryOrderView, FactoryOverview } from '../src/shared/factoryView'
import { countNeedsYou } from '../src/shared/factoryView'
import { fakeApi, fakeState, resetFake, storeModule } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)

const spy = (name: string) => storeModule[name] as ReturnType<typeof vi.fn>
const original = fakeState.snapshot

const order = (over: Partial<FactoryOrderView> = {}): FactoryOrderView => ({
  id: 'o1',
  seq: 1,
  ref: 'acme/1',
  title: 'Greet people by name',
  station: 'approve',
  status: 'waiting',
  tries: {},
  spentUsd: 0.4,
  scenarios: { new: 1, keep: 0 },
  discarded: false,
  withheld: 0,
  needsYou: 'Work order 1 is waiting at approve for you.',
  command: 'foreman factory show acme/1 --packet',
  ...over
})
const app = (over: Partial<FactoryAppView['app']> = {}, orders: FactoryOrderView[] = [order()]): FactoryAppView => ({
  app: {
    id: 'a1',
    name: 'acme',
    folder: '/work/acme',
    phase: 'building',
    station: 'setup',
    status: 'done',
    target: 'web',
    profile: null,
    limitUsd: 5,
    spentUsd: 1.2,
    turnLimit: 300,
    turnsUsed: 212,
    plan: { path: '/work/acme/plan.md', sha256: 'a'.repeat(64) },
    orders: { total: orders.length, done: 0 },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...over
  },
  orders
})
const overview = (apps: FactoryAppView[]): FactoryOverview => ({ enabled: true, apps, needsYou: countNeedsYou(apps) })

beforeEach(() => {
  resetFake()
  for (const name of ['openFactory', 'closeFactory']) spy(name).mockReset()
  fakeState.snapshot = { ...original, settings: { ...original.settings, flows: true } }
  fakeState.factory = overview([app()])
  fakeState.factoryView = null
})
afterEach(() => {
  cleanup()
  fakeState.snapshot = original
  delete fakeState.factory
  delete fakeState.factoryView
})

describe('the rail’s modes', () => {
  const org = { id: 'o1', name: 'Foreman', memoryRepoId: 'm', createdAt: '2026-11-05T00:00:00.000Z' }
  it('adds Factory in Personal and in an organization only while Flows is on', () => {
    expect(sidebarModes({ organizations: [] }, null)).toEqual(['work'])
    expect(sidebarModes({ organizations: [], settings: { flows: false } }, null)).toEqual(['work'])
    expect(sidebarModes({ organizations: [], settings: { flows: true } }, null)).toEqual(['factory', 'work'])
    expect(sidebarModes({ organizations: [org], settings: { flows: true } }, 'o1')).toEqual(['team', 'channels', 'factory', 'work'])
    expect(sidebarModes({ organizations: [org], settings: { flows: false } }, 'o1')).toEqual(['team', 'channels', 'work'])
  })
})

describe('the sidebar list', () => {
  it('lists each app with its work orders, each with its state in a word, and opens them', async () => {
    const user = userEvent.setup()
    render(<FactoryList />)
    const apps = screen.getByRole('list', { name: 'Factory apps' })
    expect(within(apps).getByText('acme')).toBeTruthy()
    const orders = screen.getByRole('list', { name: 'Work orders of acme' })
    // The state is in words as well as in shape.
    expect(within(orders).getByText('Greet people by name')).toBeTruthy()
    expect(orders.textContent).toContain('Needs you at Approve')
    await user.click(screen.getByRole('button', { name: /Greet people by name/ }))
    expect(spy('openFactory')).toHaveBeenCalledWith({ appId: 'a1', orderId: 'o1' })
    await user.click(screen.getByRole('button', { name: /acme/ }))
    expect(spy('openFactory')).toHaveBeenCalledWith({ appId: 'a1' })
  })

  it('says so when there is no app, and leaves a discarded order out', () => {
    fakeState.factory = overview([])
    render(<FactoryList />)
    expect(screen.getByText(/No apps yet/)).toBeTruthy()
    cleanup()
    fakeState.factory = overview([app({}, [order({ discarded: true, needsYou: undefined })])])
    render(<FactoryList />)
    expect(screen.queryByText('Greet people by name')).toBeNull()
  })
})

describe('the page', () => {
  it('puts what needs you first, and copies its command without calling any Api', async () => {
    const user = userEvent.setup()
    render(<FactoryView />)
    const needs = screen.getByRole('region', { name: 'Needs you' })
    expect(needs.textContent).toContain('acme/1')
    expect(needs.textContent).toContain('Work order 1 is waiting at approve for you.')
    await user.click(within(needs).getByRole('button', { name: 'Copy the command for acme/1' }))
    expect(await navigator.clipboard.readText()).toBe('foreman factory show acme/1 --packet')
    expect(await screen.findByText('Copied')).toBeTruthy()
    expect(Object.keys(fakeApi)).toEqual([])
  })

  it('says nothing needs you when nothing does, and the factory is off without Flows', () => {
    fakeState.factory = overview([app({}, [order({ needsYou: undefined, command: undefined, status: 'running' })])])
    render(<FactoryView />)
    expect(screen.getByText('Nothing needs you.')).toBeTruthy()
    cleanup()
    fakeState.snapshot = { ...original, settings: { ...original.settings, flows: false } }
    render(<FactoryView />)
    expect(screen.getByText(/The factory is off/)).toBeTruthy()
  })

  it('closes from its header', async () => {
    const user = userEvent.setup()
    render(<FactoryView />)
    await user.click(screen.getByRole('button', { name: 'Close the factory' }))
    expect(spy('closeFactory')).toHaveBeenCalled()
  })
})

describe('the board', () => {
  const STATIONS = ['Spec', 'Approve', 'Tests', 'Build', 'Verify', 'Review', 'Pull request']
  const build = order({ id: 'o2', seq: 2, ref: 'acme/2', title: 'Filter by date', station: 'build', status: 'running', needsYou: undefined, command: undefined, turnLimit: 100, turnsUsed: 40, tries: { build: 2 }, reason: 'Writing the code.' })
  const column = (name: string) => screen.getByRole('region', { name: new RegExp(`^${name}, \\d+$`) })

  it('has seven labelled columns in line order, each work order in its station’s column', () => {
    fakeState.factory = overview([app({}, [build, order()])])
    render(<FactoryView />)
    const heads = STATIONS.map((s) => document.getElementById(column(s).getAttribute('aria-labelledby') as string)?.textContent)
    expect(heads).toEqual(['Spec, 0', 'Approve, 1', 'Tests, 0', 'Build, 1', 'Verify, 0', 'Review, 0', 'Pull request, 0'])
    expect(within(column('Approve')).getByText('Greet people by name')).toBeTruthy()
    expect(within(column('Build')).getByText('Filter by date')).toBeTruthy()
    expect(within(column('Build')).queryByText('Greet people by name')).toBeNull()
    // The meter, the tries and the reason ride on the card.
    expect(within(column('Build')).getByRole('meter', { name: 'Turns of acme/2' }).getAttribute('aria-valuetext')).toBe('40 of 100 turns')
    expect(within(column('Build')).getByText('2 of 3 tries used')).toBeTruthy()
    expect(within(column('Build')).getByText('Writing the code.')).toBeTruthy()
  })

  it('says in words that a card needs you, and says so in an empty column', () => {
    fakeState.factory = overview([app({}, [build, order()])])
    render(<FactoryView />)
    expect(within(column('Approve')).getByText('Needs you')).toBeTruthy()
    expect(within(column('Build')).queryByText('Needs you')).toBeNull()
    expect(within(column('Review')).getByText('Nothing at Review')).toBeTruthy()
    expect(within(column('Spec')).getByText('Nothing at Spec')).toBeTruthy()
  })

  it('leaves a discarded work order off the board', () => {
    fakeState.factory = overview([app({}, [order({ discarded: true, needsYou: undefined })])])
    render(<FactoryView />)
    expect(screen.queryByText('Greet people by name')).toBeNull()
    expect(column('Approve').textContent).toContain('Nothing at Approve')
  })

  it('tabs column by column, the title then Copy on each card', async () => {
    const user = userEvent.setup()
    // The Build order comes first in the data, but Approve is the earlier column.
    fakeState.factory = overview([app({}, [build, order()])])
    render(<FactoryView />)
    within(column('Approve')).getByRole('button', { name: /Greet people by name/ }).focus()
    const seen: string[] = []
    for (let i = 0; i < 2; i++) {
      await user.tab()
      seen.push((document.activeElement as HTMLElement).textContent ?? '')
    }
    expect(seen[0]).toContain('Copy command')
    expect(seen[1]).toContain('Filter by date')
  })

  it('opens a work order and switches app through the store, never the Api', async () => {
    const user = userEvent.setup()
    fakeState.factory = overview([app({}, [order()]), app({ id: 'a2', name: 'tiny' }, [])])
    render(<FactoryView />)
    await user.click(within(column('Approve')).getByRole('button', { name: /Greet people by name/ }))
    expect(spy('openFactory')).toHaveBeenCalledWith({ appId: 'a1', orderId: 'o1' })
    await user.selectOptions(screen.getByRole('combobox', { name: 'App' }), 'a2')
    expect(spy('openFactory')).toHaveBeenCalledWith({ appId: 'a2' })
    expect(Object.keys(fakeApi)).toEqual([])
  })

  it('copies a card’s command', async () => {
    const user = userEvent.setup()
    render(<FactoryView />)
    await user.click(within(column('Approve')).getByRole('button', { name: 'Copy the command for acme/1' }))
    expect(await navigator.clipboard.readText()).toBe('foreman factory show acme/1 --packet')
    expect(Object.keys(fakeApi)).toEqual([])
  })
})

describe('a new work order', () => {
  it('composes `order add` for the chosen app and copies it, filing nothing', async () => {
    const user = userEvent.setup()
    render(<FactoryView />)
    await user.click(screen.getByRole('button', { name: 'New work order' }))
    const dialog = await screen.findByRole('dialog', { name: 'New work order' })
    const copy = within(dialog).getByRole('button', { name: /^Copy command/ })
    expect((copy as HTMLButtonElement).disabled).toBe(true)
    await user.type(within(dialog).getByRole('textbox', { name: 'Requirement' }), 'Let people export "reports" as CSV')
    await user.click(copy)
    expect(await navigator.clipboard.readText()).toBe('foreman factory order add acme "Let people export \\"reports\\" as CSV"')
    expect(Object.keys(fakeApi)).toEqual([])
  })

  it('copies with the keyboard shortcut, and Cancel closes it', async () => {
    const user = userEvent.setup()
    render(<FactoryView />)
    await user.click(screen.getByRole('button', { name: 'New work order' }))
    const dialog = await screen.findByRole('dialog', { name: 'New work order' })
    await user.type(within(dialog).getByRole('textbox', { name: 'Requirement' }), 'Add dark mode')
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(await navigator.clipboard.readText()).toBe('foreman factory order add acme "Add dark mode"')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('Shape’s questions', () => {
  const asked = (answered?: string): FactoryAppView => ({
    ...app({}, []),
    questions: [
      { id: 'Q1', text: 'Which database?', recommended: 'SQLite', ...(answered ? { answer: answered } : {}) },
      { id: 'Q2', text: 'Keep a history?', recommended: 'Yes' }
    ]
  })

  it('picks the recommendation for each question and copies `answer --accept-recommended`', async () => {
    const user = userEvent.setup()
    fakeState.factory = overview([asked()])
    render(<FactoryView />)
    const q1 = screen.getByRole('group', { name: /Q1 Which database\?/ })
    expect((within(q1).getByRole('radio', { name: /SQLite/ }) as HTMLInputElement).checked).toBe(true)
    expect(within(q1).getByText('Recommended')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Copy the command for acme answers' }))
    expect(await navigator.clipboard.readText()).toBe('foreman factory answer acme --accept-recommended')
    expect(Object.keys(fakeApi)).toEqual([])
  })

  it('adds a typed answer as --set, and waits for its text before offering the command', async () => {
    const user = userEvent.setup()
    fakeState.factory = overview([asked()])
    render(<FactoryView />)
    await user.click(within(screen.getByRole('group', { name: /Q2 Keep a history\?/ })).getByRole('radio', { name: 'Another answer' }))
    expect(screen.queryByRole('button', { name: 'Copy the command for acme answers' })).toBeNull()
    expect(screen.getByText('Write your answer to copy the command.')).toBeTruthy()
    await user.type(screen.getByRole('textbox', { name: 'Your answer to Q2' }), 'Yes, 30 days')
    await user.click(screen.getByRole('button', { name: 'Copy the command for acme answers' }))
    expect(await navigator.clipboard.readText()).toBe('foreman factory answer acme --accept-recommended --set "Q2=Yes, 30 days"')
  })

  it('leaves out a question that already has an answer', () => {
    fakeState.factory = overview([asked('Postgres')])
    render(<FactoryView />)
    expect(screen.queryByRole('group', { name: /Q1/ })).toBeNull()
    expect(screen.getByRole('group', { name: /Q2/ })).toBeTruthy()
  })
})
