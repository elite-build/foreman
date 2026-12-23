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

  it('shows each app with its turns as a labelled meter, and each work order under it', () => {
    render(<FactoryView />)
    const apps = screen.getByRole('region', { name: 'Apps' })
    expect(within(apps).getByRole('heading', { level: 3, name: 'acme' })).toBeTruthy()
    const meter = within(apps).getAllByRole('meter', { name: 'Turns of acme' })[0]
    expect(meter.getAttribute('aria-valuetext')).toBe('212 of 300 turns')
    expect(within(apps).getByRole('list', { name: 'Work orders of acme' }).textContent).toContain('Greet people by name')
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
