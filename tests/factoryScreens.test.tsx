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
import type { FactoryAppPageView, FactoryAppView, FactoryDetail, FactoryLineView, FactoryOrderDetail, FactoryOrderView, FactoryOverview, FactoryPullRequestView, FactoryTargetView } from '../src/shared/factoryView'
import type { OrderRecord, Scorecard } from '../src/shared/factoryRecords'
import { countNeedsYou } from '../src/shared/factoryView'
import { fakeApi, fakeState, resetFake, storeModule } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)

const spy = (name: string) => storeModule[name] as ReturnType<typeof vi.fn>
const TARGETS: FactoryTargetView[] = [
  { name: 'web', version: 1, stack: ['TypeScript', 'Next.js'], checks: ['types', 'lint'], realInterface: 'playwright', tryIt: 'preview-url', notVerified: ['Production deploy'] },
  { name: 'electron', version: 1, stack: ['TypeScript', 'Electron'], checks: ['types', 'lint'], realInterface: 'electron', tryIt: 'recording', notVerified: ['The Windows installer (NSIS or Squirrel)', 'Code signing'] },
  { name: 'api', version: 1, stack: ['TypeScript', 'Hono'], checks: ['types', 'lint'], realInterface: 'http', tryIt: 'url', notVerified: ['Production deploy'] }
]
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
const overview = (apps: FactoryAppView[]): FactoryOverview => ({ enabled: true, apps, targets: TARGETS, needsYou: countNeedsYou(apps) })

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

  it('puts a finished order that waits to be published in what needs you, with the dry run to copy', async () => {
    const user = userEvent.setup()
    const ready = 'Work order 1 is ready to publish: read `foreman factory publish acme/1 --dry-run`, then run `foreman factory publish acme/1 --plan abc`.'
    fakeState.factory = overview([app({}, [order({ station: 'pull-request', status: 'done', needsYou: ready, command: 'foreman factory publish acme/1 --dry-run' })])])
    render(<FactoryView />)
    const needs = screen.getByRole('region', { name: 'Needs you' })
    expect(needs.textContent).toContain('is ready to publish')
    await user.click(within(needs).getByRole('button', { name: 'Copy the command for acme/1' }))
    expect(await navigator.clipboard.readText()).toBe('foreman factory publish acme/1 --dry-run')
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

  it('tags a card with where the app runs when that is not the sealed box, and only then', () => {
    fakeState.factory = overview([app({}, [build, order()])])
    const first = render(<FactoryView />)
    expect(within(column('Build')).queryByText('On host')).toBeNull()
    expect(within(column('Build')).queryByText('On WSL')).toBeNull()
    first.unmount()
    fakeState.factory = overview([app({ runner: 'host' }, [build, order()])])
    const second = render(<FactoryView />)
    expect(within(column('Build')).getByText('On host')).toBeTruthy()
    expect(within(column('Approve')).getByText('On host')).toBeTruthy()
    second.unmount()
    fakeState.factory = overview([app({ runner: 'wsl' }, [build])])
    render(<FactoryView />)
    expect(within(column('Build')).getByText('On WSL')).toBeTruthy()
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

describe('a work order’s page', () => {
  const HASH = 'b'.repeat(64)
  const detail = (over: Partial<FactoryOrderView> = {}, packet: Partial<FactoryOrderDetail['packet']> = {}, appOver: Partial<FactoryAppView> = {}): FactoryDetail => {
    const o = order(over)
    return {
      enabled: true,
      app: { ...app({}, [o]), ...appOver },
      detail: {
        order: o,
        scenarios: [
          { id: 'S1', kind: 'new', text: 'It greets Ada by name.' },
          { id: 'S2', kind: 'keep', text: 'Anonymous visitors see the old page.' }
        ],
        packet: { hash: HASH, files: ['factory/spec.md'], dependencies: ['left-pad'], ...packet }
      }
    }
  }
  const open = (d: FactoryDetail) => {
    fakeApi.factoryDetail = vi.fn(async () => d)
    fakeState.factoryView = { appId: 'a1', orderId: 'o1' }
    fakeState.factory = overview(d.app ? [d.app] : [])
    return render(<FactoryView />)
  }
  const station = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })

  it('shows the packet in tabs that move with the arrow keys, Home and End', async () => {
    const user = userEvent.setup()
    open(detail())
    const scenarios = await screen.findByRole('tab', { name: 'Scenarios' })
    expect(scenarios.getAttribute('aria-selected')).toBe('true')
    const panel = screen.getByRole('tabpanel', { name: 'Scenarios' })
    // Each scenario says in a word whether it is new or kept.
    expect(within(panel).getByText('It greets Ada by name.')).toBeTruthy()
    expect(within(panel).getByText('New')).toBeTruthy()
    expect(within(panel).getByText('Keep')).toBeTruthy()
    scenarios.focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Files and dependencies' }).getAttribute('aria-selected')).toBe('true')
    const files = screen.getByRole('tabpanel', { name: 'Files and dependencies' })
    expect(within(files).getByText('factory/spec.md')).toBeTruthy()
    expect(within(files).getByText('left-pad')).toBeTruthy()
    await user.keyboard('{End}')
    expect(screen.getByRole('tab', { name: 'Record' }).getAttribute('aria-selected')).toBe('true')
    await user.keyboard('{Home}')
    expect(screen.getByRole('tab', { name: 'Scenarios' }).getAttribute('aria-selected')).toBe('true')
  })

  it('shows the packet hash the CLI prints and an approve command that carries it, copied and never run', async () => {
    const user = userEvent.setup()
    open(detail())
    expect((await screen.findByTestId('packet-hash')).textContent).toBe(HASH)
    expect(screen.getByText(`foreman factory approve acme/1 --packet ${HASH}`)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Copy the command for acme/1 approval' }))
    expect(await navigator.clipboard.readText()).toBe(`foreman factory approve acme/1 --packet ${HASH}`)
    await user.click(screen.getByRole('button', { name: 'Copy the command for acme/1 send back' }))
    expect(await navigator.clipboard.readText()).toBe('foreman factory send-back acme/1 --note "…"')
    // The only Api asked is the read.
    expect(Object.keys(fakeApi)).toEqual(['factoryDetail'])
  })

  it('shows Shape’s answers, and says what changed since the last approval', async () => {
    const user = userEvent.setup()
    open(detail({}, { approved: 'c'.repeat(64) }, { questions: [{ id: 'Q1', text: 'Which database?', recommended: 'SQLite', answer: 'Postgres' }, { id: 'Q2', text: 'Keep a history?', recommended: 'Yes' }] }))
    await user.click(await screen.findByRole('tab', { name: 'Answers' }))
    const answers = screen.getByRole('tabpanel', { name: 'Answers' })
    expect(within(answers).getByText('Postgres')).toBeTruthy()
    expect(within(answers).getByText('Not answered yet. Recommended: Yes')).toBeTruthy()
    expect(screen.getAllByText(/changed since the one you last approved/).length).toBeGreaterThan(0)
    await user.click(screen.getByRole('tab', { name: 'Record' }))
    expect(within(screen.getByRole('tabpanel', { name: 'Record' })).getByText('c'.repeat(64))).toBeTruthy()
  })

  it('offers no approve command for an order that is not waiting for approval, and shows only the count of withheld variations', async () => {
    open(detail({ station: 'build', status: 'running', needsYou: undefined, command: undefined, withheld: 3 }))
    expect(await screen.findByText('This work order isn’t waiting for approval.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Copy the command/ })).toBeNull()
    expect(screen.queryByText(/foreman factory approve/)).toBeNull()
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Record' }))
    expect(screen.getByText('3 variations')).toBeTruthy()
  })

  it('draws the stations in order with the current one selected and every state in words', async () => {
    const user = userEvent.setup()
    open(detail({ station: 'build', status: 'running', needsYou: undefined, command: undefined, tries: { build: 2 } }))
    const strip = await screen.findByRole('list', { name: 'Stations of acme/1' })
    const names = within(strip).getAllByRole('button').map((b) => b.querySelector('strong')?.textContent)
    expect(names).toEqual(['Spec', 'Approve', 'Tests', 'Build', 'Verify', 'Review', 'Pull request'])
    expect(station('Build').getAttribute('aria-pressed')).toBe('true')
    expect(station('Build').getAttribute('aria-current')).toBe('step')
    expect(station('Spec').getAttribute('aria-pressed')).toBe('false')
    expect(station('Spec').textContent).toContain('Done')
    expect(station('Build').textContent).toContain('Running')
    expect(station('Build').textContent).toContain('2 of 3 tries used')
    expect(station('Verify').textContent).toContain('To come')
    expect(screen.getByRole('heading', { name: 'Running at Build' })).toBeTruthy()
    // Choosing another station shows it, and the current one stays marked.
    await user.click(station('Spec'))
    expect(station('Spec').getAttribute('aria-pressed')).toBe('true')
    expect(station('Build').getAttribute('aria-current')).toBe('step')
    expect(screen.getByRole('heading', { name: 'Done at Spec' })).toBeTruthy()
    expect(Object.keys(fakeApi)).toEqual(['factoryDetail'])
  })

  it('says what holds a blocked order and when it could be reopened', async () => {
    open(detail({ station: 'build', status: 'blocked', needsYou: 'Work order 1 is blocked at build.', command: 'foreman factory status acme/1', reason: 'The lock-out test still fails.', reopenWhen: 'The login limiter is shared between workers' }))
    expect(await screen.findByText('The lock-out test still fails.')).toBeTruthy()
    expect(screen.getAllByText('Blocked at Build').length).toBeGreaterThan(0)
    expect(screen.getByText('Worth reopening when: The login limiter is shared between workers')).toBeTruthy()
    expect(station('Build').textContent).toContain('Blocked')
  })

  it('says a usage-limit pause is not a failure, and when it resumes', async () => {
    open(detail({ station: 'review', status: 'paused', needsYou: undefined, command: undefined, pausedFor: { resetsAt: '2026-12-21T14:05:00.000Z' } }))
    expect(await screen.findByText('Paused for the usage limit')).toBeTruthy()
    expect(screen.getByText(/It resumes by itself at .*\. Nothing is lost\./)).toBeTruthy()
    expect(station('Review').textContent).toContain('Paused')
    cleanup()
    open(detail({ station: 'review', status: 'paused', needsYou: 'The app is paused.', pausedFor: {} }))
    expect(await screen.findByText(/When the limit resets isn’t known/)).toBeTruthy()
  })

  it('goes back to the floor, and says so when the work order is gone', async () => {
    const user = userEvent.setup()
    open(detail())
    await user.click(await screen.findByRole('button', { name: 'Back to the floor' }))
    expect(spy('openFactory')).toHaveBeenCalledWith({ appId: 'a1' })
    cleanup()
    open({ enabled: true, app: app(), detail: null })
    expect(await screen.findByText('This work order is no longer there.')).toBeTruthy()
  })
})

describe('approval 2: the pull request document', () => {
  const sha = 'a'.repeat(40)
  const record = (over: Partial<OrderRecord> = {}): OrderRecord => ({
    orderId: 'o1',
    seq: 1,
    title: 'Greet people by name',
    outcome: 'dry-run',
    at: { station: 'pull-request', status: 'waiting' },
    commits: { packet: 'b'.repeat(40), baseline: 'c'.repeat(40), candidates: [sha], verified: sha, reviewed: sha },
    stations: [
      { station: 'build', who: 'agent', model: 'claude-sonnet-5-5', runs: 2, fails: 1, holds: 0, turns: 40, tokens: { input: 1000, output: 500, write5m: 0, write1h: 0, read: 0 }, micros: 0, cents: 12, ms: 600_000, waitedMs: 0 },
      { station: 'approve', who: 'person', runs: 1, fails: 0, holds: 0, turns: 0, tokens: { input: 0, output: 0, write5m: 0, write1h: 0, read: 0 }, micros: 0, cents: 0, ms: 0, waitedMs: 120_000 }
    ],
    totals: { turns: 40, tokens: { input: 1000, output: 500, write5m: 0, write1h: 0, read: 0 }, micros: 0, cents: 12, runMs: 600_000, runs: 3, fails: 1 },
    wallMs: 7_500_000,
    interventions: [{ at: '2026-12-23T10:00:00.000Z', kind: 'approve', station: 'approve', afterMs: 120_000 }],
    counts: { answers: 0, approvals: 1, sendBacks: 0, resumes: 0, pauses: 0, budgetRaises: 0, halts: 0, reopens: 0, discards: 0, needed: 1, extraAsks: 0 },
    usageLimitPauses: [],
    scenarios: { passed: 1, partly: 1, failed: 0, recorded: true },
    notVerified: [],
    review: {},
    ...over
  })
  const ELECTRON_LIST = ['The Windows installer (NSIS or Squirrel)', 'Code signing', 'Auto-update']
  const pr = (over: Partial<FactoryPullRequestView> = {}): FactoryPullRequestView => ({
    howToTry: 'Run npm start, then choose Export CSV.',
    target: 'electron',
    results: [
      { id: 'S1', text: 'It greets Ada by name.', outcome: 'passed', variations: { passed: 3, total: 3 } },
      { id: 'S2', text: 'A 50,000-row report exports.', outcome: 'partly', variations: { passed: 2, total: 2 }, size: { asked: '50,000 rows', tested: '10,000 rows' } },
      { id: 'S3', text: 'Quotes are escaped.', outcome: 'failed', variations: { passed: 0, total: 2 } }
    ],
    checks: [
      { name: 'types', outcome: 'passed' },
      { name: 'e2e', outcome: 'skipped' }
    ],
    findings: [{ severity: 'medium', file: 'src/export.ts', line: 41, text: 'The file name uses the title as it is.' }],
    notVerified: ELECTRON_LIST,
    verified: sha,
    reviewed: sha,
    pullRequest: { dryRun: true },
    commands: { dryRun: 'foreman factory publish acme/1 --dry-run', publish: `foreman factory publish acme/1 --plan ${'d'.repeat(64)}` },
    ...over
  })
  const open = (p: FactoryPullRequestView | undefined) => {
    const o = order({ station: 'pull-request', status: 'waiting', needsYou: undefined, command: undefined, turnLimit: 100, turnsUsed: 40 })
    const d: FactoryDetail = {
      enabled: true,
      app: app({}, [o]),
      detail: { order: o, scenarios: [], packet: { hash: 'b'.repeat(64), files: [], dependencies: ['csv-stringify'] }, ...(p ? { pullRequest: p } : {}), record: record() }
    }
    fakeApi.factoryDetail = vi.fn(async () => d)
    fakeState.factoryView = { appId: 'a1', orderId: 'o1' }
    fakeState.factory = overview([d.app as FactoryAppView])
    return render(<FactoryView />)
  }
  const result = (id: string) => screen.getByText(id, { selector: '.mono' }).closest('li') as HTMLElement

  it('shows a partly verified scenario as partly, never as passed', async () => {
    open(pr())
    const doc = await screen.findByRole('region', { name: 'Pull request for acme/1' })
    const s2 = result('S2')
    expect(within(s2).getByText('Partly verified')).toBeTruthy()
    expect(within(s2).queryByText('Passed')).toBeNull()
    expect(within(s2).getByText('Asked for 50,000 rows; tested at 10,000 rows')).toBeTruthy()
    expect(within(s2).getByText('Partly verified is not counted as passed.')).toBeTruthy()
    expect(within(result('S1')).getByText('Passed')).toBeTruthy()
    expect(within(result('S3')).getByText('Failed')).toBeTruthy()
    // A skipped check is not a pass either.
    expect(within(doc).getByText('Skipped, not counted as passed')).toBeTruthy()
  })

  it('lists what was not verified for Electron, and says how to try it and what to read', async () => {
    open(pr())
    const doc = await screen.findByRole('region', { name: 'Pull request for acme/1' })
    expect(within(doc).getByText('Nobody checked these for the electron target. Try them yourself before you rely on them.')).toBeTruthy()
    for (const item of ELECTRON_LIST) expect(within(doc).getByText(item)).toBeTruthy()
    expect(within(doc).getByText('Run npm start, then choose Export CSV.')).toBeTruthy()
    expect(within(doc).getByText('The file name uses the title as it is.')).toBeTruthy()
    expect(within(doc).getByText('src/export.ts:41, pointed out by the review')).toBeTruthy()
    expect(within(doc).getByText('Dependency csv-stringify')).toBeTruthy()
    expect(within(doc).getByRole('meter', { name: 'Turns of acme/1' }).getAttribute('aria-valuetext')).toBe('40 of 100 turns')
    // The record: the verified commit is the short sha.
    expect(within(doc).getAllByText('aaaaaaa').length).toBeGreaterThan(0)
  })

  it('shows the dry run and publish commands to copy, and calls no Api that changes anything', async () => {
    const user = userEvent.setup()
    open(pr())
    await screen.findByRole('region', { name: 'Pull request for acme/1' })
    expect(screen.getByText('Dry run only: nothing was pushed')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Copy the command for acme/1 dry run' }))
    expect(await navigator.clipboard.readText()).toBe('foreman factory publish acme/1 --dry-run')
    await user.click(screen.getByRole('button', { name: 'Copy the command for acme/1 publish' }))
    expect(await navigator.clipboard.readText()).toBe(`foreman factory publish acme/1 --plan ${'d'.repeat(64)}`)
    expect(Object.keys(fakeApi)).toEqual(['factoryDetail'])
  })

  it('offers only the dry run until a plan exists, and shows nothing before Verify recorded evidence', async () => {
    open(pr({ commands: { dryRun: 'foreman factory publish acme/1 --dry-run' } }))
    await screen.findByRole('region', { name: 'Pull request for acme/1' })
    expect(screen.getByText(/Run the dry run first/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Copy the command for acme/1 publish' })).toBeNull()
    cleanup()
    open(undefined)
    expect(await screen.findByRole('list', { name: 'Stations of acme/1' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: /Pull request for/ })).toBeNull()
  })

  it('says so when Verify recorded no scenario results, and counts none as passed', async () => {
    open(pr({ results: [], notVerified: [] }))
    expect(await screen.findByText('Verify recorded no scenario results. Nothing here counts as passed.')).toBeTruthy()
    expect(screen.getByText('Nothing was recorded as skipped.')).toBeTruthy()
  })
})

describe('the line and its crew', () => {
  const line = (): FactoryLineView => ({
    name: 'default',
    version: 1,
    frozen: ['acceptance/**'],
    stations: [
      { station: 'spec', who: 'agent', model: 'claude-sonnet-5-5', access: 'write', turns: 30, minutes: 15, tries: 3, sealed: true },
      { station: 'approve', who: 'person', sealed: false },
      { station: 'build', who: 'agent', model: 'claude-sonnet-5-5', access: 'shell', turns: 150, minutes: 60, tries: 3, sealed: true },
      { station: 'verify', who: 'foreman', tries: 3, sealed: true },
      { station: 'review', who: 'agent', model: 'claude-opus-5-5', access: 'read', turns: 30, minutes: 15, tries: 3, sealed: true }
    ]
  })
  it('is a table with a caption and headers: station, who, model, what it may do, limits, sealed box', async () => {
    const user = userEvent.setup()
    fakeApi.factoryDetail = vi.fn(async () => ({ enabled: true, app: app({}, [order()]), detail: null, line: line() }) as FactoryDetail)
    render(<FactoryView />)
    await user.click(screen.getByRole('tab', { name: 'Line and crew' }))
    const table = await screen.findByRole('table', { name: /The line default, version 1/ })
    const heads = within(table).getAllByRole('columnheader').map((h) => h.textContent)
    expect(heads).toEqual(['Station', 'Who works it', 'Model', 'What it may do', 'Limits', 'Sealed box'])
    const rows = within(table).getAllByRole('row')
    expect(rows).toHaveLength(6)
    const build = rows.find((r) => within(r).queryByRole('rowheader', { name: 'Build' })) as HTMLElement
    expect(build.textContent).toContain('Software engineer')
    expect(build.textContent).toContain('claude-sonnet-5-5')
    expect(build.textContent).toContain('Writes files and runs commands')
    expect(build.textContent).toContain('150 model calls, 60 min, 3 tries')
    const approve = rows.find((r) => within(r).queryByRole('rowheader', { name: 'Approve' })) as HTMLElement
    expect(approve.textContent).toContain('You')
    expect(approve.textContent).toContain('No, runs outside the box')
    expect(screen.getByText(/The line is fixed in this version/)).toBeTruthy()
    expect(Object.keys(fakeApi)).toEqual(['factoryDetail'])
  })
})

describe('records and the scorecard', () => {
  const rec = (over: Partial<OrderRecord> = {}): OrderRecord => ({
    orderId: 'o1',
    seq: 1,
    title: 'Greet people by name',
    outcome: 'dry-run',
    at: { station: 'pull-request', status: 'waiting' },
    commits: { candidates: [] },
    stations: [],
    totals: { turns: 40, tokens: { input: 1000, output: 500, write5m: 0, write1h: 0, read: 0 }, micros: 0, cents: 120, runMs: 600_000, runs: 3, fails: 1 },
    wallMs: 7_500_000,
    interventions: [],
    counts: { answers: 0, approvals: 1, sendBacks: 0, resumes: 0, pauses: 0, budgetRaises: 0, halts: 0, reopens: 0, discards: 0, needed: 1, extraAsks: 0 },
    usageLimitPauses: [],
    scenarios: { passed: 1, partly: 1, failed: 0, recorded: true },
    notVerified: [],
    review: {},
    ...over
  })
  const card = (over: Partial<Scorecard> = {}): Scorecard => ({
    orders: 3,
    discarded: 0,
    reachedPr: 2,
    published: 0,
    merged: 0,
    acceptedWithoutEdits: 0,
    edited: 0,
    acceptanceUnknown: 2,
    verified: 1,
    partlyVerified: 1,
    scenarios: { passed: 4, partly: 2, failed: 0 },
    tries: 5,
    failedTries: 1,
    turns: 80,
    tokens: 3000,
    cents: 250,
    runMs: 1_200_000,
    interventions: { answers: 0, approvals: 2, sendBacks: 0, resumes: 0, budgetRaises: 0, halts: 0, reopens: 0, discards: 0, needed: 2, extraAsks: 0 },
    usageLimit: { pauses: 0, waitedMs: 0 },
    review: { minutes: 0, orders: 0 },
    ...over
  })
  const openRecords = async (scorecard = card()) => {
    const user = userEvent.setup()
    const second = rec({ orderId: 'o2', seq: 2, title: 'Filter by date', outcome: 'running', scenarios: { passed: 0, partly: 0, failed: 0, recorded: false } })
    fakeApi.factoryDetail = vi.fn(async () => ({ enabled: true, app: app({}, [order()]), detail: null, records: [rec(), second], scorecard }) as FactoryDetail)
    render(<FactoryView />)
    await user.click(screen.getByRole('tab', { name: 'Records' }))
    return user
  }

  it('lists each work order in a table with a caption and headers, partly said as partly', async () => {
    await openRecords()
    const table = await screen.findByRole('table', { name: /Work orders of acme/ })
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Work order', 'Outcome', 'Scenarios', 'Tokens', 'Time', 'Times you were needed'])
    const first = within(table).getByRole('rowheader', { name: /Greet people by name/ }).closest('tr') as HTMLElement
    expect(first.textContent).toContain('1 passed, 1 partly verified, 0 failed')
    expect(first.textContent).toContain('Dry run, nothing pushed')
    const second = within(table).getByRole('rowheader', { name: /Filter by date/ }).closest('tr') as HTMLElement
    expect(second.textContent).toContain('None recorded')
  })

  it('keeps partly verified out of fully verified and out of passed in the scorecard', async () => {
    const user = await openRecords()
    await user.click(await screen.findByRole('tab', { name: 'Scorecard' }))
    const table = await screen.findByRole('table', { name: /Scorecard of acme/ })
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Measure', 'Value'])
    const value = (label: string): string => (within(table).getByRole('rowheader', { name: label }).closest('tr') as HTMLElement).querySelector('td')?.textContent ?? ''
    // One order fully verified of three; the partly verified one is its own row, not added to it.
    expect(value('Fully verified')).toBe('1 of 3')
    expect(value('Partly verified (never counted as passed)')).toBe('1')
    expect(value('Scenarios')).toBe('4 passed, 2 partly verified, 0 failed')
    expect(screen.getByText(/never counted as passed or as fully verified/)).toBeTruthy()
    expect(Object.keys(fakeApi)).toEqual(['factoryDetail'])
  })

  it('opens an order’s record with the times you were needed, and the order from it', async () => {
    const user = await openRecords()
    await user.click(await screen.findByRole('button', { name: /1 Greet people by name: stations/ }))
    expect(await screen.findAllByText('You were needed 1 times')).toBeTruthy()
    await user.click(screen.getAllByRole('button', { name: 'Open the work order' })[0])
    expect(spy('openFactory')).toHaveBeenCalledWith({ appId: 'a1', orderId: 'o1' })
  })
})

describe('the app pages (mocks 09 to 13)', () => {
  const HASH = 'd'.repeat(64)
  const page = (over: Partial<FactoryAppPageView> = {}): FactoryAppPageView => ({
    folder: 'C:\\apps\\ledger',
    plan: { path: 'C:\\apps\\ledger\\plan.md', sha256: 'a'.repeat(64), bytes: 400 },
    target: 'electron',
    runner: 'docker',
    shape: {
      files: [
        { name: 'spec', path: 'factory/spec.md', text: '# ledger: product spec', changed: false },
        { name: 'target', path: 'factory/target.md', changed: true },
        { name: 'changes', path: 'factory/changes.md', text: '# What Shape changed', changed: false }
      ],
      coverage: [{ heading: 'How we will know it works', where: 'missing' }],
      estimate: { turns: 900 }
    },
    open: 0,
    packet: {
      hash: HASH,
      turnLimit: 1500,
      orders: [{ seq: 1, ref: 'ledger/1', title: 'Record a sale', scenarios: [{ id: 'S1', kind: 'new', text: 'An entry is saved.' }, { id: 'S2', kind: 'keep', text: 'Old entries stay.' }] }],
      answers: [{ id: 'Q1', question: 'Where is the data kept?', text: 'In a file', recommended: true }]
    },
    verifies: ['types', 'lint', 'electron'],
    notVerified: ['The Windows installer (NSIS or Squirrel)', 'Code signing'],
    ...over
  })
  const open = (view: FactoryAppView, p: FactoryAppPageView) => {
    fakeApi.factoryDetail = vi.fn(async () => ({ enabled: true, app: view, detail: null, page: p }) as FactoryDetail)
    fakeState.factory = overview([view])
    return userEvent.setup()
  }
  const appTab = async (user: ReturnType<typeof userEvent.setup>) => {
    render(<FactoryView />)
    await user.click(screen.getByRole('tab', { name: 'App' }))
  }

  it('builds the new-app command from the form and copies it, creating nothing', async () => {
    const user = userEvent.setup()
    render(<FactoryView />)
    await user.click(screen.getByRole('tab', { name: 'New app' }))
    expect(screen.getByText('Fill in the folder and the plan to see the command.')).toBeTruthy()
    await user.type(screen.getByRole('textbox', { name: 'Folder for the app' }), 'C:\\apps\\ledger desk')
    await user.type(screen.getByRole('textbox', { name: 'Plan file' }), 'C:\\apps\\plan.md')
    await user.click(screen.getByRole('radio', { name: /Electron desktop/ }))
    await user.type(screen.getByRole('textbox', { name: /Model calls/ }), '900')
    const command = 'foreman factory new "C:\\apps\\ledger desk" --plan C:\\apps\\plan.md --target electron --turns 900'
    expect(screen.getByText(command)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Copy the command for the new app command' }))
    expect(await navigator.clipboard.readText()).toBe(command)
    expect(Object.keys(fakeApi)).toEqual([])
  })

  it('says what each target checks and, for Electron, that the Windows installer is not', async () => {
    const user = userEvent.setup()
    render(<FactoryView />)
    await user.click(screen.getByRole('tab', { name: 'New app' }))
    const electron = screen.getByRole('radio', { name: /Electron desktop/ }).closest('label') as HTMLElement
    expect(electron.textContent).toContain('Not checked: The Windows installer')
    expect(screen.getByRole('radio', { name: /Let Shape recommend/ })).toBeTruthy()
    await user.type(screen.getByRole('textbox', { name: /Model calls/ }), 'x')
    expect(screen.getByText('Enter a whole number above zero.')).toBeTruthy()
  })

  it('shows Shape’s questions first, then its files, and never the text of a file changed since', async () => {
    const view: FactoryAppView = { ...app({ station: 'approve', status: 'waiting' }, []), questions: [{ id: 'Q1', text: 'Where is the data kept?', recommended: 'In a file' }] }
    const user = open(view, page({ open: 1 }))
    await appTab(user)
    expect(await screen.findByRole('heading', { name: 'Shape’s result for acme' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Questions for acme' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /factory\/spec\.md/ }))
    expect(screen.getByText('# ledger: product spec')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /factory\/target\.md/ }))
    expect(screen.getByText(/changed since Shape wrote it/)).toBeTruthy()
    expect(screen.getByText('How we will know it works')).toBeTruthy()
    expect(screen.getByText('Missing')).toBeTruthy()
  })

  it('never shows the full folder or plan path: the plan relative to the folder, the folder from ~', async () => {
    fakeState.snapshot = { ...fakeState.snapshot!, homeDir: 'C:\\Users\\yatin' }
    const done = app({ station: 'setup', status: 'done' }, [])
    const where = { folder: 'c:\\users\\yatin\\AppData\\Local\\Temp\\factory\\ledger', plan: { path: 'c:\\users\\yatin\\AppData\\Local\\Temp\\factory\\ledger\\plan.md', sha256: 'a'.repeat(64), bytes: 400 } }
    const user = open({ app: done.app, orders: [] }, page({ ...where, setup: { commit: '5e0b1d7c3a94', checks: [{ name: 'types', outcome: 'passed', ms: 11000 }] } }))
    await appTab(user)
    expect(await screen.findByText(/Shape read your plan \(plan\.md, never changed\) and wrote its files in ~\\AppData\\Local\\Temp\\factory\\ledger\./)).toBeTruthy()
    expect(screen.getByText('~\\AppData\\Local\\Temp\\factory\\ledger')).toBeTruthy()
    expect(document.body.textContent?.toLowerCase()).not.toContain('users\\yatin')
  })

  it('says where the app runs on its page, and warns in words when that is not the sealed box', async () => {
    const waiting = app({ station: 'approve', status: 'waiting' }, [])
    let user = open({ app: waiting.app, orders: [] }, page())
    const first = render(<FactoryView />)
    await user.click(screen.getByRole('tab', { name: 'App' }))
    expect(await screen.findByText('Docker (sealed)')).toBeTruthy()
    expect(screen.queryByText(/^Not sealed:/)).toBeNull()
    first.unmount()
    const host = app({ station: 'approve', status: 'waiting', runner: 'host' }, [])
    user = open({ app: host.app, orders: [] }, page({ runner: 'host', notVerified: ['Not sealed: agent code ran as you, with your files and logins, and the app could have answered the judge itself.', 'Code signing'] }))
    render(<FactoryView />)
    await user.click(screen.getByRole('tab', { name: 'App' }))
    expect(await screen.findByText('This computer (not sealed)')).toBeTruthy()
    expect(screen.getByText(/^Not sealed: the agent and the code it writes run on this computer as you/)).toBeTruthy()
    expect(screen.getByText(/^Not sealed: agent code ran as you/)).toBeTruthy()
  })

  it('shows the app packet hash exactly and an approve command that carries it, only while waiting and answered', async () => {
    const waiting = app({ station: 'approve', status: 'waiting', needsYou: 'acme is waiting at approve for you.' }, [])
    const user = open({ app: waiting.app, orders: [] }, page())
    await appTab(user)
    expect((await screen.findByTestId('app-packet-hash')).textContent).toBe(HASH)
    expect(screen.getByText(`foreman factory approve acme --packet ${HASH}`)).toBeTruthy()
    expect(screen.getByText('foreman factory send-back acme --note "…"')).toBeTruthy()
    expect(screen.getByText('The Windows installer (NSIS or Squirrel)')).toBeTruthy()
    cleanup()
    const user2 = open({ app: waiting.app, orders: [] }, page({ open: 2 }))
    await appTab(user2)
    expect(await screen.findByText(/2 questions are still open/)).toBeTruthy()
    expect(screen.queryByText(`foreman factory approve acme --packet ${HASH}`)).toBeNull()
  })

  it('lists what Setup ran and, for Electron, what the box verifies and what it cannot', async () => {
    const done = app({ station: 'setup', status: 'done' }, [])
    const user = open({ app: done.app, orders: [] }, page({ setup: { commit: '5e0b1d7c3a94', checks: [{ name: 'types', outcome: 'passed', ms: 11000 }, { name: 'unit', outcome: 'failed', ms: 9000 }] } }))
    await appTab(user)
    const table = await screen.findByRole('table', { name: /Checks run on the first commit 5e0b1d7/ })
    expect(within(table).getByRole('columnheader', { name: 'Result' })).toBeTruthy()
    expect(within(table).getByText('11 s')).toBeTruthy()
    expect(within(table).getByText('Failed')).toBeTruthy()
    expect(screen.getAllByRole('heading', { name: 'Verified in the box' }).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Code signing').length).toBeGreaterThan(0)
    expect(screen.getByText(/cannot build or test the Windows installer/)).toBeTruthy()
  })

  it('shows which work orders wait for the usage limit, when they resume and their budget in turns, as paused and not failed', async () => {
    const paused = order({ id: 'o9', seq: 2, ref: 'acme/2', title: 'Bulk delete', station: 'build', status: 'paused', needsYou: undefined, command: undefined, turnLimit: 300, turnsUsed: 47, pausedFor: { resetsAt: '2026-12-21T14:05:00.000Z' } })
    const unknown = order({ id: 'o10', seq: 3, ref: 'acme/3', title: 'Dark mode', station: 'spec', status: 'paused', needsYou: 'Work order 3 is paused.', command: 'foreman factory resume acme/3', pausedFor: {} })
    fakeState.factory = overview([app({}, [paused, unknown])])
    render(<FactoryView />)
    const limit = screen.getByRole('region', { name: 'Usage limit' })
    expect(within(limit).getByText('Waiting for the usage limit to reset')).toBeTruthy()
    const table = within(limit).getByRole('table')
    expect(within(table).getByText('Bulk delete', { exact: false })).toBeTruthy()
    expect(within(table).getByRole('meter', { name: 'Turns of acme/2' }).getAttribute('aria-valuetext')).toBe('47 of 300 turns')
    expect(within(table).getByText('when you resume it')).toBeTruthy()
    expect(within(table).getAllByText('Paused').length).toBe(2)
    await userEvent.setup().click(within(table).getByRole('button', { name: 'Copy the command for acme/3' }))
    expect(await navigator.clipboard.readText()).toBe('foreman factory resume acme/3')
    expect(Object.keys(fakeApi)).toEqual([])
  })

  it('shows no usage-limit section when nothing is paused for it', () => {
    render(<FactoryView />)
    expect(screen.queryByRole('region', { name: 'Usage limit' })).toBeNull()
  })
})
