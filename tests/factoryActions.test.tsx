// @vitest-environment jsdom
// What the Factory screen does when a button is pressed (decision 2026-12-25): each flow sends the one action the command
// line would, after the questions it asks, and shows a refusal in place. Main's checks are in factoryWindow.test.ts.
import './domShims'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FactoryView } from '../src/renderer/src/components/factory/FactoryView'
import { ExperimentalPage } from '../src/renderer/src/components/settings/ExperimentalPage'
import type { FactoryAction, FactoryActionResult, FactoryPublishView, FactorySetupStatus } from '../src/shared/factoryActions'
import type { FactoryAppPageView, FactoryAppView, FactoryDetail, FactoryOrderDetail, FactoryOrderView, FactoryOverview } from '../src/shared/factoryView'
import { countNeedsYou } from '../src/shared/factoryView'
import { fakeApi, fakeState, resetFake, storeModule } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)
// A terminal needs a real window; the token is pasted beside it.
vi.mock('../src/renderer/src/components/settings/LoginTerminal', () => ({ LoginTerminal: ({ commandLabel }: { commandLabel: string }) => <p>{commandLabel}</p> }))

const spy = (name: string) => storeModule[name] as ReturnType<typeof vi.fn>
const original = fakeState.snapshot
const HASH = 'b'.repeat(64)
const NEXT = 'c'.repeat(64)

const order = (over: Partial<FactoryOrderView> = {}): FactoryOrderView => ({
  id: 'o1',
  seq: 1,
  ref: 'acme/1',
  title: 'Greet people by name',
  station: 'approve',
  status: 'waiting',
  tries: {},
  spentUsd: 0.4,
  turnLimit: 100,
  turnsUsed: 10,
  scenarios: { new: 1, keep: 0 },
  discarded: false,
  withheld: 0,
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
const overview = (apps: FactoryAppView[], over: Partial<FactoryOverview> = {}): FactoryOverview => ({ enabled: true, apps, targets: [], needsYou: countNeedsYou(apps), ...over })
const setup = (over: Partial<FactorySetupStatus> = {}): FactorySetupStatus => ({
  flows: true,
  demo: false,
  done: true,
  defaultRunner: 'docker',
  check: { running: false, runners: ['docker'], items: [], passed: false },
  wsl: { running: false, steps: [] },
  ...over
})

/** Every action sent, and what main answers. */
let sent: FactoryAction[]
let answer: (action: FactoryAction) => FactoryActionResult

beforeEach(() => {
  resetFake()
  sent = []
  answer = () => ({ ok: true, text: '' })
  fakeApi.factoryAct = vi.fn(async (a: FactoryAction) => {
    sent.push(a)
    return answer(a)
  })
  fakeApi.factorySetup = vi.fn(async () => setup())
  for (const name of ['openFactory', 'closeFactory', 'showToast']) spy(name).mockReset()
  fakeState.snapshot = { ...original, settings: { ...original.settings, flows: true } }
  fakeState.factory = overview([app()])
  fakeState.factoryView = null
})
afterEach(() => {
  cleanup()
  fakeState.snapshot = original
  delete fakeState.factory
  delete fakeState.factoryView
  delete fakeState.computers
})

const start = () => {
  const user = userEvent.setup()
  render(<FactoryView />)
  return user
}
const button = (name: string | RegExp, within_: HTMLElement = document.body) => within(within_).getByRole('button', { name }) as HTMLButtonElement
const dialog = (name: string | RegExp) => screen.findByRole('dialog', { name })

describe('setup and doctor', () => {
  const fresh = (over: Partial<FactorySetupStatus> = {}) => {
    fakeApi.factorySetup = vi.fn(async () => setup({ done: false, ...over }))
    fakeState.factory = overview([])
    return start()
  }

  it('is the page until it has passed once, runs the check and shows each result in words', async () => {
    const user = fresh({
      check: { running: false, runners: ['docker'], passed: false, items: [{ name: 'docker', status: 'ok', detail: 'running' }, { name: 'seal', status: 'problem', detail: 'open network', fix: 'Restart Docker' }] }
    })
    expect(await screen.findByRole('heading', { name: 'Set up the software factory' })).toBeTruthy()
    expect(screen.queryByRole('tab', { name: 'Floor' })).toBeNull()
    expect(screen.getByText('Passed')).toBeTruthy()
    expect(screen.getByText('Failed')).toBeTruthy()
    expect(screen.getByText('open network. Restart Docker')).toBeTruthy()
    await user.click(button('Check again'))
    expect(sent).toEqual([{ kind: 'check' }])
  })

  it('saves a pasted token only after its confirmation, from a field that hides it', async () => {
    const user = fresh()
    const field = (await screen.findByLabelText(/token/i, { selector: 'input[type="password"]' })) as HTMLInputElement
    expect(screen.getByText('claude setup-token')).toBeTruthy()
    await user.type(field, 'sk-ant-oat01-secret')
    await user.click(button('Save token…'))
    const asked = await dialog('Give this token to the factory?')
    expect(sent).toEqual([])
    expect(asked.textContent).not.toContain('secret')
    await user.click(button('Save token', asked))
    expect(sent).toEqual([{ kind: 'key-set', key: 'sk-ant-oat01-secret' }])
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(field.value).toBe('')
  })

  it('asks before removing the token', async () => {
    const user = fresh({ key: { mode: 'subscription', setAt: '2026-12-20T10:00:00.000Z' } })
    await user.click(await screen.findByRole('button', { name: 'Remove…' }))
    await user.click(button('Remove…', await dialog('Remove the factory’s token?')))
    expect(sent).toEqual([{ kind: 'key-clear' }])
  })

  it('takes this computer as the default only with the box ticked', async () => {
    const user = fresh()
    await user.click(await screen.findByRole('radio', { name: /This computer/ }))
    const asked = await dialog('Run agents on this computer, not sealed?')
    const confirm = button('Use This computer (not sealed)', asked)
    expect(confirm.disabled).toBe(true)
    await user.click(within(asked).getByRole('checkbox'))
    await user.click(confirm)
    expect(sent).toEqual([{ kind: 'runner', runner: 'host', acceptNoSandbox: true }])
  })

  it('asks for no token on this computer, where the agent uses your own login', async () => {
    fresh({ defaultRunner: 'host', check: { running: false, runners: ['host'], items: [], passed: false } })
    expect(await screen.findByText('Not needed')).toBeTruthy()
    expect(screen.queryByLabelText(/token/i, { selector: 'input[type="password"]' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save token…' })).toBeNull()
  })

  it('offers Done where the steps end once the check has passed, and it opens the Floor', async () => {
    const user = fresh({ done: true, defaultRunner: 'host', check: { running: false, runners: ['host'], items: [{ name: 'host: claude', status: 'ok', detail: 'found' }], passed: true } })
    fakeState.factoryView = { appId: null, setup: true }
    const dones = await screen.findAllByRole('button', { name: 'Done' })
    expect(dones.length).toBe(2)
    await user.click(dones[dones.length - 1])
    expect(spy('openFactory')).toHaveBeenCalledWith({ appId: null })
  })
})

describe('starting an app', () => {
  const inspected = (folder: 'empty' | 'refused') =>
    vi.fn(async () => ({
      folder: folder === 'empty' ? { state: 'empty' } : { state: 'refused', message: 'not empty', entries: ['a.txt'] },
      plan: { ok: true, bytes: 40, lines: 2, head: '# Ledger\nRecord sales.' }
    }))
  const fill = async () => {
    const user = start()
    await user.click(await screen.findByRole('button', { name: 'New app' }))
    const asked = await dialog('Start')
    expect(button('Start Shape', asked).disabled).toBe(true)
    await user.type(within(asked).getByRole('textbox', { name: 'Folder for the app' }), '/apps/ledger')
    await user.type(within(asked).getByRole('textbox', { name: 'Plan file' }), '/apps/plan.md')
    return { user, asked }
  }

  it('keeps Start off for a folder that is not empty, and says what is in it', async () => {
    fakeApi.factoryInspect = inspected('refused')
    const { asked } = await fill()
    expect(await within(asked).findByText(/This folder isn’t empty: 1 in it \(a\.txt\)/)).toBeTruthy()
    expect(button('Start Shape', asked).disabled).toBe(true)
    expect(sent).toEqual([])
  })

  it('starts with what was checked, and shows main’s refusal in the dialog', async () => {
    fakeApi.factoryInspect = inspected('empty')
    answer = () => ({ ok: false, refusal: 'refused', message: 'That plan is not a text file.' })
    const { user, asked } = await fill()
    await waitFor(() => expect(button('Start Shape', asked).disabled).toBe(false))
    await user.click(button('Start Shape', asked))
    expect(await within(asked).findByText('That plan is not a text file.')).toBeTruthy()
    expect(sent).toEqual([{ kind: 'create', folder: '/apps/ledger', plan: '/apps/plan.md', target: 'web', turns: expect.any(Number) }])
  })

  it('asks for the ticked box before starting on this computer', async () => {
    fakeApi.factoryInspect = inspected('empty')
    const { user, asked } = await fill()
    await user.selectOptions(within(asked).getByRole('combobox', { name: 'Where agents run' }), 'host')
    await waitFor(() => expect(button('Start Shape', asked).disabled).toBe(false))
    await user.click(button('Start Shape', asked))
    const host = await dialog('Run agents on this computer, not sealed?')
    expect(button('Start Shape', host).disabled).toBe(true)
    await user.click(within(host).getByRole('checkbox'))
    await user.click(button('Start Shape', host))
    expect(sent[0]).toMatchObject({ kind: 'create', runner: 'host', acceptNoSandbox: true })
  })
})

describe('answers and approval', () => {
  const page = (over: Partial<FactoryAppPageView> = {}): FactoryAppPageView => ({
    folder: '/work/acme',
    plan: { path: '/work/acme/plan.md', sha256: 'a'.repeat(64), bytes: 400 },
    target: 'web',
    runner: 'docker',
    shape: { files: [], coverage: [] },
    open: 0,
    packet: { hash: HASH, turnLimit: 1500, orders: [{ seq: 1, ref: 'acme/1', title: 'Greet', scenarios: [{ id: 'S1', kind: 'new', text: 'Greets.' }] }], answers: [] },
    verifies: ['types'],
    notVerified: [],
    ...over
  })
  const openApp = async (view: FactoryAppView, p: FactoryAppPageView) => {
    fakeApi.factoryDetail = vi.fn(async () => ({ enabled: true, app: view, detail: null, page: p }) as FactoryDetail)
    fakeState.factory = overview([view])
    const user = start()
    await user.click(screen.getByRole('tab', { name: 'App' }))
    return user
  }

  it('sends the answers: the typed ones, and the recommendation for the rest', async () => {
    const view: FactoryAppView = { ...app({ station: 'approve', status: 'waiting' }, []), questions: [{ id: 'Q1', text: 'Which database?', recommended: 'SQLite' }, { id: 'Q2', text: 'History?', recommended: 'Yes' }] }
    const user = await openApp(view, page({ open: 2 }))
    await user.click(within(await screen.findByRole('group', { name: /Q2/ })).getByRole('radio', { name: 'Another answer' }))
    await user.type(screen.getByRole('textbox', { name: 'Your answer to Q2' }), '30 days')
    await user.click(button('Send answers'))
    expect(sent).toEqual([{ kind: 'answer', appId: 'a1', answers: { Q2: '30 days' } }])
  })

  const waiting = app({ station: 'approve', status: 'waiting' }, [])

  it('says no budget of model calls in the approval when the packet has none (an API key’s dollars)', async () => {
    const base = page()
    const user = await openApp(waiting, page({ packet: { ...base.packet, turnLimit: undefined } }))
    const bar = await screen.findByRole('region', { name: 'Decide on acme' })
    expect(bar.textContent).not.toContain('model calls')
    await user.click(button('Approve…'))
    const asked = await dialog('Approve acme?')
    expect(asked.textContent).not.toContain('model calls')
    expect(asked.textContent).toContain('Runs on')
  })

  it('approves the app only after a confirmation that shows the whole hash', async () => {
    const user = await openApp(waiting, page())
    await user.click(await screen.findByRole('button', { name: 'Approve…' }))
    const asked = await dialog('Approve acme?')
    expect(within(asked).getByText(HASH)).toBeTruthy()
    expect(sent).toEqual([])
    await user.click(button(`Approve ${HASH.slice(0, 12)}`, asked))
    expect(sent).toEqual([{ kind: 'approve', appId: 'a1', hash: HASH }])
  })

  const detail = (hash: string): FactoryDetail => {
    const o = order()
    return { enabled: true, app: app({}, [o]), detail: { order: o, scenarios: [{ id: 'S1', kind: 'new', text: 'Greets.' }], packet: { hash, files: [], dependencies: [] } as FactoryOrderDetail['packet'] } }
  }

  it('keeps the hash it asked about when the packet changes underneath, and says nothing was approved', async () => {
    let hash = HASH
    fakeApi.factoryDetail = vi.fn(async () => detail(hash))
    fakeState.factoryView = { appId: 'a1', orderId: 'o1' }
    answer = () => ({ ok: false, refusal: 'packet-changed', message: 'changed', hash: NEXT })
    const user = userEvent.setup()
    const view = render(<FactoryView />)
    await user.click(await screen.findByRole('button', { name: 'Approve…' }))
    const asked = await dialog('Approve the packet for acme/1?')
    // The factory changes while the question is open: the page reads the new packet.
    hash = NEXT
    fakeState.factory = overview([app()])
    view.rerender(<FactoryView />)
    await waitFor(() => expect(screen.getByRole('region', { name: 'Decide on acme/1' }).textContent).toContain(NEXT.slice(0, 12)))
    await user.click(button(`Approve ${HASH.slice(0, 12)}`, asked))
    expect(sent).toEqual([{ kind: 'approve', appId: 'a1', orderId: 'o1', hash: HASH }])
    const refused = await dialog('Approve the packet for acme/1?')
    expect(within(refused).getByRole('alert').textContent).toContain('Nothing was approved')
    await user.click(button('Show the new packet', refused))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('sends a work order back only with a note', async () => {
    fakeApi.factoryDetail = vi.fn(async () => detail(HASH))
    fakeState.factoryView = { appId: 'a1', orderId: 'o1' }
    const user = start()
    await user.click(await screen.findByRole('button', { name: 'Send back…' }))
    const asked = await dialog('Send back acme/1?')
    const confirm = button(/^Send back to/, asked)
    expect(confirm.disabled).toBe(true)
    await user.type(within(asked).getByRole('textbox', { name: 'What should change' }), 'Greet in French too')
    await user.click(confirm)
    expect(sent).toEqual([{ kind: 'send-back', appId: 'a1', orderId: 'o1', note: 'Greet in French too' }])
  })

  it('has no buttons on a window that is showing another computer', async () => {
    fakeState.computers = { viewing: 'laptop' }
    fakeApi.factoryDetail = vi.fn(async () => detail(HASH))
    fakeState.factoryView = { appId: 'a1', orderId: 'o1' }
    start()
    const bar = await screen.findByRole('region', { name: 'Decide on acme/1' })
    expect(within(bar).getByText(/^Approve on your computer/)).toBeTruthy()
    for (const name of ['Approve…', 'Send back…', 'Halt…']) expect(screen.queryByRole('button', { name })).toBeNull()
    expect(fakeApi.factorySetup).not.toHaveBeenCalled()
  })
})

describe('publishing', () => {
  const PLAN = 'd'.repeat(64)
  const view = (over: Partial<FactoryPublishView> = {}): FactoryPublishView => ({
    publishing: { on: true, repo: 'ada/acme', account: 'ada' },
    accounts: [{ login: 'ada', active: true }, { login: 'bob', active: false }],
    plan: { hash: PLAN, repo: 'ada/acme', account: 'ada', branch: 'factory/1-greet', commit: 'e'.repeat(40), base: 'main', title: 'Greet', body: 'body', files: ['src/a.ts'], isNew: true },
    blockers: [],
    stationRunning: false,
    ...over
  })
  const openPr = (published: FactoryPublishView) => {
    const o = order({ station: 'pull-request', status: 'waiting' })
    const pullRequest = { howToTry: '', target: 'web', results: [], checks: [], findings: [], notVerified: [], verified: 'e'.repeat(40), reviewed: 'e'.repeat(40), pullRequest: {}, commands: { dryRun: 'x' } }
    fakeApi.factoryDetail = vi.fn(async () => ({ enabled: true, app: app({}, [o]), detail: { order: o, scenarios: [], packet: { hash: HASH, files: [], dependencies: [] }, pullRequest } }) as unknown as FactoryDetail)
    fakeApi.factoryPublishView = vi.fn(async () => published)
    fakeState.factoryView = { appId: 'a1', orderId: 'o1' }
    fakeState.factory = overview([app({}, [o])])
    return start()
  }

  it('pushes exactly the plan read, after a confirmation', async () => {
    const user = openPr(view())
    await user.click(await screen.findByRole('button', { name: 'Push and open draft PR…' }))
    const asked = await dialog('Push and open a draft pull request?')
    expect(asked.textContent).toContain('factory/1-greet')
    expect(sent).toEqual([])
    await user.click(button('Push and open draft PR', asked))
    expect(sent).toEqual([{ kind: 'publish', appId: 'a1', orderId: 'o1', planHash: PLAN }])
  })

  it('says nothing was pushed when the plan changed', async () => {
    answer = () => ({ ok: false, refusal: 'plan-changed', message: 'changed' })
    const user = openPr(view())
    await user.click(await screen.findByRole('button', { name: 'Push and open draft PR…' }))
    await user.click(button('Push and open draft PR', await dialog('Push and open a draft pull request?')))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The plan changed since you read it')
    expect(alert.textContent).toContain('Nothing was pushed')
  })

  it('says the branch was pushed when only the pull request failed', async () => {
    answer = () => ({ ok: false, refusal: 'pushed', message: 'The branch factory/1-greet was pushed, but the draft pull request could not be opened: HTTP 502. Publish again to retry.' })
    const user = openPr(view())
    await user.click(await screen.findByRole('button', { name: 'Push and open draft PR…' }))
    await user.click(button('Push and open draft PR', await dialog('Push and open a draft pull request?')))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The branch was pushed, but no draft pull request was opened')
    expect(alert.textContent).toContain('Publish again to retry')
    expect(alert.textContent).not.toContain('Nothing was pushed')
  })

  it('shows the draft pull request for what was pushed, and the plan again once another commit is verified', async () => {
    const published = { url: 'https://github.com/ada/acme/pull/7', head: 'e'.repeat(40), at: '2026-12-25T10:00:00.000Z' }
    openPr(view({ published }))
    expect(await screen.findByText(published.url)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Push and open draft PR…' })).toBeNull()
    cleanup()
    // Sent back, built again and verified as another commit: the same branch, updated by the next push.
    const user = openPr(view({ published, plan: { ...view().plan!, commit: '9'.repeat(40), isNew: false } }))
    await user.click(await screen.findByRole('button', { name: 'Push and open draft PR…' }))
    await user.click(button('Push and open draft PR', await dialog('Push and open a draft pull request?')))
    expect(sent).toEqual([{ kind: 'publish', appId: 'a1', orderId: 'o1', planHash: PLAN }])
  })

  it('offers no Take it off the line for a work order that is done, which main refuses', async () => {
    const o = order({ station: 'pull-request', status: 'done' })
    const pullRequest = { howToTry: '', target: 'web', results: [], checks: [], findings: [], notVerified: [], verified: 'e'.repeat(40), reviewed: 'e'.repeat(40), pullRequest: {}, commands: { dryRun: 'x' } }
    fakeApi.factoryDetail = vi.fn(async () => ({ enabled: true, app: app({}, [o]), detail: { order: o, scenarios: [], packet: { hash: HASH, files: [], dependencies: [] }, pullRequest } }) as unknown as FactoryDetail)
    fakeApi.factoryPublishView = vi.fn(async () => view())
    fakeState.factoryView = { appId: 'a1', orderId: 'o1' }
    fakeState.factory = overview([app({}, [o])])
    start()
    expect(await screen.findByRole('button', { name: 'Push and open draft PR…' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Send back…' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Take it off the line…' })).toBeNull()
  })

  it('says why the dry run could not be read instead of loading for ever', async () => {
    openPr(view())
    fakeApi.factoryPublishView = vi.fn(async () => {
      throw new Error('The app’s git directory could not be read.')
    })
    cleanup()
    start()
    expect((await screen.findByRole('alert')).textContent).toContain('could not be read')
    expect(screen.queryByRole('status', { name: 'Reading the publishing state…' })).toBeNull()
  })

  it('keeps Push off while a station runs, and lists why nothing can be published', async () => {
    openPr(view({ plan: undefined, blockers: ['Review is not done.'], stationRunning: true }))
    expect(await screen.findByText('Review is not done.')).toBeTruthy()
    expect(button('Push and open draft PR…').disabled).toBe(true)
  })

  it('turns publishing on after a confirmation, and switches gh’s account only after its own', async () => {
    const user = openPr(view({ publishing: { on: false }, plan: undefined, firstCommit: 'f'.repeat(40) }))
    await user.type(await screen.findByRole('textbox', { name: 'Owner and name' }), 'bob/acme')
    await user.selectOptions(screen.getByRole('combobox', { name: 'GitHub account' }), 'bob')
    await user.click(button('Switch gh to bob'))
    await user.click(button('Switch gh to bob', await dialog('Switch gh’s account to bob?')))
    expect(sent).toEqual([{ kind: 'gh-switch', account: 'bob' }])
    await user.click(await screen.findByRole('button', { name: 'Turn on publishing…' }))
    await user.click(button('Turn on publishing', await dialog('Turn on publishing for acme?')))
    expect(sent[1]).toEqual({ kind: 'publishing-on', appId: 'a1', repo: 'bob/acme', account: 'bob' })
  })
})

describe('finding setup, creating a repository and opening what needs you', () => {
  it('turns Flows on from Settings and opens the setup page', async () => {
    const user = userEvent.setup()
    fakeState.snapshot = { ...original, settings: { ...original.settings, flows: false } }
    render(<ExperimentalPage />)
    await user.click(screen.getByRole('button', { name: 'Set up the software factory' }))
    await waitFor(() => expect(spy('openFactory')).toHaveBeenCalledWith({ appId: null, setup: true }))
    expect(fakeApi.updateSettings).toHaveBeenCalledWith({ flows: true })
  })

  it('creates a private repository only after its confirmation', async () => {
    const o = order({ station: 'pull-request', status: 'waiting' })
    const pullRequest = { howToTry: '', target: 'web', results: [], checks: [], findings: [], notVerified: [], verified: 'e'.repeat(40), reviewed: 'e'.repeat(40), pullRequest: {}, commands: { dryRun: 'x' } }
    fakeApi.factoryDetail = vi.fn(async () => ({ enabled: true, app: app({}, [o]), detail: { order: o, scenarios: [], packet: { hash: HASH, files: [], dependencies: [] }, pullRequest } }) as unknown as FactoryDetail)
    fakeApi.factoryPublishView = vi.fn(async () => ({ publishing: { on: false }, accounts: [{ login: 'ada', active: true }], firstCommit: 'f'.repeat(40), blockers: [], stationRunning: false }) as FactoryPublishView)
    fakeState.factoryView = { appId: 'a1', orderId: 'o1' }
    fakeState.factory = overview([app({}, [o])])
    const user = start()
    await user.click(await screen.findByRole('radio', { name: 'Create a new private repository' }))
    await user.type(screen.getByRole('textbox', { name: 'Owner and name' }), 'ada/acme')
    await user.click(button('Turn on publishing…'))
    const asked = await dialog('Turn on publishing for acme?')
    expect(sent).toEqual([])
    await user.click(button('Create repository and turn on', asked))
    expect(sent).toEqual([{ kind: 'publishing-on', appId: 'a1', repo: 'ada/acme', account: 'ada', create: true }])
  })

  const sentence = 'Work order 1 is waiting at approve for you: read it with `foreman factory show acme/1 --packet`, then run `foreman factory approve acme/1 --packet <hash>`.'

  it('says what needs you in the screen’s words, and opens the work order it is about', async () => {
    fakeState.factory = overview([app({ needsYou: sentence }, [order({ needsYou: sentence })])])
    const user = start()
    expect(screen.queryByText(/foreman factory show/)).toBeNull()
    expect(screen.getAllByText(/^Waiting for your approval/).length).toBeGreaterThan(0)
    await user.click(button('Open acme'))
    expect(spy('openFactory')).toHaveBeenCalledWith({ appId: 'a1', orderId: 'o1' })
  })

  it('puts the keyboard on the App tab when Open goes to an app’s page', async () => {
    fakeState.factory = overview([app({ station: 'approve', status: 'waiting', needsYou: 'The app is waiting.' }, [])])
    const user = start()
    await user.click(button('Open acme'))
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'App' }))
  })
})

describe('the floor', () => {
  const menu = async (user: ReturnType<typeof userEvent.setup>, item: string) => {
    await user.click(await screen.findByRole('button', { name: 'Actions for acme/1' }))
    await user.click(await screen.findByRole('menuitem', { name: new RegExp(`^${item}`) }))
  }

  it('halts only with a reason', async () => {
    const user = start()
    await user.click(await screen.findByRole('button', { name: 'Halt…' }))
    const asked = await dialog('Halt the factory?')
    expect(button('Halt the factory', asked).disabled).toBe(true)
    await user.type(within(asked).getByRole('textbox', { name: 'Reason' }), 'Something is off')
    await user.click(button('Halt the factory', asked))
    expect(sent).toEqual([{ kind: 'halt', reason: 'Something is off' }])
  })

  it('says it is halted in words, and unhalts after a confirmation', async () => {
    fakeState.factory = overview([app()], { halted: { reason: 'Something is off' } })
    const user = start()
    expect(await screen.findByText('The factory is halted')).toBeTruthy()
    await user.click(screen.getAllByRole('button', { name: 'Unhalt…' })[0])
    await user.click(button('Unhalt', await dialog('Unhalt the factory?')))
    expect(sent).toEqual([{ kind: 'unhalt' }])
  })

  it('pauses at once with an Undo, and resumes a paused order', async () => {
    fakeState.factory = overview([app({}, [order({ station: 'build', status: 'running' })])])
    const user = start()
    await menu(user, 'Pause')
    expect(sent).toEqual([{ kind: 'pause', appId: 'a1', orderId: 'o1' }])
    expect(screen.queryByRole('dialog')).toBeNull()
    const [, , options] = spy('showToast').mock.calls[0]
    options.action.run()
    expect(sent[1]).toEqual({ kind: 'resume', appId: 'a1', orderId: 'o1' })
    cleanup()
    fakeState.factory = overview([app({}, [order({ station: 'build', status: 'paused' })])])
    await menu(start(), 'Resume')
    expect(sent[2]).toEqual({ kind: 'resume', appId: 'a1', orderId: 'o1' })
  })

  it('pauses and resumes the app’s current work order from the app’s own menu once its line is past Setup', async () => {
    // The app's line is done after Setup; its work orders run on: main pauses and resumes the current one.
    fakeState.factory = overview([app({ station: 'setup', status: 'done' }, [order({ seq: 1, station: 'build', status: 'running' }), order({ id: 'o2', seq: 2, ref: 'acme/2', station: 'spec', status: 'queued' })])])
    const user = start()
    await user.click(await screen.findByRole('button', { name: 'Actions for acme' }))
    expect(screen.getByRole('menuitem', { name: /^Resume/ }).getAttribute('aria-disabled')).toBe('true')
    await user.click(screen.getByRole('menuitem', { name: /^Pause/ }))
    expect(sent).toEqual([{ kind: 'pause', appId: 'a1' }])
    cleanup()
    fakeState.factory = overview([app({ station: 'setup', status: 'done' }, [order({ seq: 1, station: 'build', status: 'paused' })])])
    const again = start()
    await again.click(await screen.findByRole('button', { name: 'Actions for acme' }))
    await again.click(screen.getByRole('menuitem', { name: /^Resume/ }))
    expect(sent[1]).toEqual({ kind: 'resume', appId: 'a1' })
  })

  it('takes a work order off the line only with when to look again', async () => {
    const user = start()
    await menu(user, 'Take it off the line')
    const asked = await dialog('Take acme/1 off the line?')
    expect(button('Take it off the line', asked).disabled).toBe(true)
    await user.type(within(asked).getByRole('textbox', { name: 'When to look again' }), 'After the launch')
    await user.click(button('Take it off the line', asked))
    expect(sent).toEqual([{ kind: 'discard', appId: 'a1', orderId: 'o1', reopenWhen: 'After the launch' }])
  })

  it('moves an app to this computer only with the box ticked', async () => {
    const user = start()
    await user.click(await screen.findByRole('button', { name: /Where acme runs$/ }))
    await user.click(await screen.findByRole('menuitemradio', { name: /This computer/ }))
    const asked = await dialog('Run acme on this computer, not sealed?')
    expect(button('Use This computer (not sealed)', asked).disabled).toBe(true)
    await user.click(within(asked).getByRole('checkbox'))
    await user.click(button('Use This computer (not sealed)', asked))
    expect(sent).toEqual([{ kind: 'runner', appId: 'a1', runner: 'host', acceptNoSandbox: true }])
  })

  it('files a new work order with the keyboard', async () => {
    const user = start()
    await user.click(await screen.findByRole('button', { name: 'New work order' }))
    const asked = await dialog('New work order')
    await user.type(within(asked).getByRole('textbox', { name: 'Requirement' }), 'Add dark mode')
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(sent).toEqual([{ kind: 'order-add', appId: 'a1', requirement: 'Add dark mode' }])
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})

describe('an adopted repository', () => {
  const repo = (over: Partial<NonNullable<FactoryAppPageView['repo']>> = {}): NonNullable<FactoryAppPageView['repo']> => ({
    url: 'https://github.com/example/shop.git',
    base: 'main',
    commit: 'a'.repeat(40),
    files: 3,
    bytes: 2048,
    profile: 'version = 1',
    canRunBaseline: false,
    canRequest: false,
    ...over
  })
  const openApp = async (view: FactoryAppView, r: NonNullable<FactoryAppPageView['repo']>) => {
    const page: FactoryAppPageView = { repo: r, folder: '/data/shop', plan: { path: r.url, sha256: 'a'.repeat(64), bytes: 1 }, target: 'web', runner: 'host', open: 0, packet: { hash: HASH, orders: [], answers: [] }, verifies: [], notVerified: [] }
    fakeApi.factoryDetail = vi.fn(async () => ({ enabled: true, app: view, detail: null, page }) as FactoryDetail)
    fakeState.factory = overview([view])
    const user = start()
    await user.click(screen.getByRole('tab', { name: 'App' }))
    return user
  }

  it('confirms the profile text with the hash shown, and warns of an unprotected guard', async () => {
    fakeApi.factoryProfileCheck = vi.fn(async () => ({ hash: NEXT, problems: [], unprotected: ['src/renderer/src/ui/**'] }))
    const user = await openApp(app({ station: 'confirm', status: 'waiting' }, []), repo())
    expect(await screen.findByText(NEXT)).toBeTruthy()
    expect(screen.getByText('A work order could change the repository’s own guards')).toBeTruthy()
    expect(screen.getByText('src/renderer/src/ui/**')).toBeTruthy()
    await user.click(button('Confirm this profile'))
    expect(sent).toEqual([{ kind: 'profile-confirm', appId: 'a1', toml: 'version = 1', hash: NEXT }])
  })

  it('keeps Confirm off while the text has problems', async () => {
    fakeApi.factoryProfileCheck = vi.fn(async () => ({ problems: ['version: must be 1'], unprotected: [] }))
    await openApp(app({ station: 'confirm', status: 'waiting' }, []), repo())
    expect(await screen.findByText('version: must be 1')).toBeTruthy()
    expect(button('Confirm this profile').disabled).toBe(true)
  })

  it('sets the ticked red tests aside, with when to look again', async () => {
    const baseline = { commit: 'a'.repeat(40), at: '2026-12-25T10:00:00.000Z', environment: 'Windows', green: false, checks: [{ name: 'typecheck', outcome: 'passed' as const, ms: 4000 }], red: [{ id: 'tests/a.test.ts > adds' }], flaky: [] }
    const user = await openApp(app({ station: 'baseline', status: 'blocked' }, []), repo({ baseline, canRunBaseline: true }))
    await user.click(await screen.findByRole('checkbox', { name: 'tests/a.test.ts > adds' }))
    await user.click(button('Set aside…'))
    const asked = await dialog('Set tests aside')
    await user.type(within(asked).getByRole('textbox', { name: 'Look at them again when' }), 'the clock is fixed')
    await user.click(button('Set aside', asked))
    expect(sent).toEqual([{ kind: 'quarantine', appId: 'a1', tests: ['tests/a.test.ts > adds'], reopenWhen: 'the clock is fixed' }])
  })

  it('does not call a newer profile text confirmed, and asks to confirm it', async () => {
    fakeApi.factoryProfileCheck = vi.fn(async () => ({ hash: NEXT, problems: [], unprotected: [] }))
    await openApp(app({ station: 'approve', status: 'done' }, []), repo({ confirmed: HASH, pending: true }))
    expect(await screen.findByText('New text, not confirmed')).toBeTruthy()
    expect(screen.queryByText('Confirmed')).toBeNull()
    await waitFor(() => expect(button('Confirm this profile').disabled).toBe(false))
  })

  it('only reads in a window on another computer', async () => {
    fakeState.computers = { viewing: 'desk' }
    await openApp(app({ station: 'confirm', status: 'waiting' }, []), repo({ canRequest: true }))
    expect(await screen.findByText('Factory profile')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Confirm this profile' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Start Shape' })).toBeNull()
  })

  it('adopts from the Start dialog with gh’s active account, on this computer once accepted', async () => {
    fakeApi.githubAccounts = vi.fn(async () => [{ login: 'other', active: false }, { login: 'ada', active: true }])
    const user = start()
    await user.click(await screen.findByRole('button', { name: 'New app' }))
    const asked = await dialog('Start')
    await user.click(within(asked).getByRole('radio', { name: 'Existing repository' }))
    await user.type(within(asked).getByRole('textbox', { name: 'Owner and name' }), 'example/shop')
    await waitFor(() => expect((within(asked).getByRole('combobox', { name: 'GitHub account' }) as HTMLSelectElement).value).toBe('ada'))
    await user.click(button('Copy and read it', asked))
    const host = await dialog('Run agents on this computer, not sealed?')
    await user.click(within(host).getByRole('checkbox'))
    await user.click(button('Copy and read it', host))
    expect(sent).toEqual([{ kind: 'adopt', name: 'shop', repo: 'example/shop', account: 'ada', base: 'main', runner: 'host', acceptNoSandbox: true }])
  })
})
