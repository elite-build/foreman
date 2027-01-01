// @vitest-environment jsdom
// Home puts the work first, in lanes (docs/ai-employees.md §10): a Space row (Everything / Personal / each organization)
// with the links to every repository under it; a lane per repository, busiest first, whose tiles are everything that waits
// on the person (every kind, from the shared list), oldest first, with what runs and what is quiet; lanes with nothing
// for the person folded to a line each; Next in the header; Get started folded to one row under the work; and one
// primary New workspace (the sidebar's). The board's Needs you lane holds the same items.
import './domShims'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as store from '../src/renderer/src/store'
import { Home } from '../src/renderer/src/components/Home'
import { chooseHomeLayout } from '../src/renderer/src/components/HomeBoard'
import { announce } from '../src/renderer/src/announce'
import { fakeApi, fakeState, resetFake } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)
vi.mock('../src/renderer/src/announce', async (importOriginal) => ({ ...(await importOriginal<object>()), announce: vi.fn() }))

const spy = (name: string) => (store as unknown as Record<string, ReturnType<typeof vi.fn>>)[name]
const original = fakeState.snapshot

const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const repo = (id: string, spaceId?: string) => ({ id, name: id, rootPath: `/code/${id}`, defaultBranch: 'main', ...(spaceId ? { spaceId } : {}) })
const ws = (id: string, repoId: string, extra: Record<string, unknown> = {}) => ({ id, repoId, name: id, branch: id, baseBranch: 'main', path: `/w/${id}`, state: 'ready', createdAt: at(300), ...extra })
const person = (id: string, name: string, colour: string) => ({ id, path: `bots/${id}.toml`, name, role: 'Writer', colour, responsibilities: [], problems: [], state: 'active', changed: false })

function setSnapshot() {
  fakeState.snapshot = {
    ...original,
    platform: 'win32',
    repos: [repo('atlas'), repo('dotfiles'), repo('acme-memory', 'o1'), repo('site', 'o1')],
    organizations: [{ id: 'o1', name: 'Acme', memoryRepoId: 'acme-memory', createdAt: at(9000) }],
    workspaces: [
      ws('osaka', 'atlas'),
      ws('lisbon', 'atlas'),
      ws('build', 'site', { createdAt: at(15) }),
      ws('fish', 'dotfiles', { createdAt: at(10) }),
      ws('lima', 'site', { createdAt: at(30), startedBy: { via: 'employee', orgId: 'o1', employeeId: 'ada', runId: 'r3', taskId: 'date', title: 'Which day?' } }),
      ws('kyoto', 'site', { createdAt: at(70), startedBy: { via: 'employee', orgId: 'o1', employeeId: 'max', runId: 'r2', taskId: 'launch', title: 'Launch post' } })
    ],
    sessions: [
      { id: 's-osaka', workspaceId: 'osaka', title: 'Rate limit the API', agent: 'claude', model: 'm', status: 'idle', queue: [], createdAt: at(200), lastActivityAt: at(180), lastTurn: { outcome: 'error', endedAt: at(180) } },
      { id: 's-lisbon', workspaceId: 'lisbon', title: 'Fix login', agent: 'claude', model: 'm', status: 'idle', queue: [], createdAt: at(20), lastActivityAt: at(12) },
      { id: 's-build', workspaceId: 'build', title: 'Build the site', agent: 'claude', model: 'm', status: 'running', queue: [], createdAt: at(15), lastActivityAt: at(1), turnStartedAt: at(3) },
      { id: 's-fish', workspaceId: 'fish', title: 'Fish config', agent: 'claude', model: 'm', status: 'running', queue: [], createdAt: at(10), lastActivityAt: at(1), turnStartedAt: at(2) }
    ],
    employees: { o1: { head: 'h', employees: [person('ada', 'Ada', 'pink'), person('max', 'Max', 'orange')] } },
    employeeWork: {
      o1: {
        tasks: [{ id: 'date', orgId: 'o1', employeeId: 'ada', requestId: 'q', rootId: 'date', parentId: null, title: 'Which day?', body: '', from: 'person', targetRepoId: 'site', state: 'waiting', waitingOn: 'person', question: { id: 'q1', question: 'Which day does Atlas 2.4 launch?', options: ['Tuesday', 'Thursday'], runId: 'r3', askedAt: at(32) }, createdAt: at(32), updatedAt: at(32) }],
        runs: [],
        last: {},
        proposals: [{ id: 'p1', orgId: 'o1', path: 'memory/org/PROJECT.md', kind: 'append', text: '- 2.3 shipped on a Thursday.', employeeId: 'ada', runId: 'r3', createdAt: at(24) }],
        actions: [{ id: 'a1', orgId: 'o1', employeeId: 'max', taskId: 'launch', runId: 'r2', repoId: 'site', kind: 'push', payload: { kind: 'push', workspaceId: 'kyoto', branch: 'max/launch-2.4', base: 'main', head: 'abc', ahead: 1, commits: [], connection: 'gh' }, policy: 'held', state: 'held', key: 'k', createdAt: at(42), updatedAt: at(42) }],
        revision: 1
      }
    },
    schedules: [],
    occurrences: [],
    transfers: [],
    slackAsks: [],
    attentionHistory: { events: [] },
    integrations: { connections: [], suggestions: {} },
    settings: { ...original.settings, homeDoneDays: 7, onboarding: { milestones: { tiles: at(100) }, checklistHidden: false }, loadouts: [{ agent: 'claude', model: 'm' }] }
  }
}

beforeEach(() => {
  resetFake()
  vi.clearAllMocks()
  fakeApi.agentStatus = vi.fn(async (agent: string) => ({ agent, installed: true, ready: true }))
  setSnapshot()
  Object.assign(fakeState, { attentionHistory: { events: [] }, space: null, homeScope: 'all', sidebarView: { repo: null, query: '', filter: 'all', showFinished: false }, unread: {}, unreadSessions: {}, approvals: [], checklistOpen: false, assistant: { gate: { state: 'ready', agent: 'claude' } } })
  chooseHomeLayout('list')
})
afterEach(() => {
  cleanup()
  fakeState.snapshot = original
  for (const key of ['space', 'homeScope', 'homeChannel', 'homeOnlyMine', 'homeLanesBy', 'checklistOpen']) delete fakeState[key]
  chooseHomeLayout(null)
})

const lanes = () => [...document.querySelectorAll<HTMLElement>('.home-lanes > section.home-lane')]
const laneNamed = (name: string) => lanes().find((l) => l.querySelector('h2')?.textContent?.trim() === name)!
const tiles = (lane: HTMLElement) => [...lane.querySelectorAll<HTMLElement>('.home-lane-row > .home-lane-cell')]
const pills = (lane: HTMLElement) => tiles(lane).map((x) => x.querySelector('.home-pill')?.textContent ?? null)

describe('Home’s lanes', () => {
  it('has a lane per repository, busiest first, whose tiles are every kind from the shared list, oldest first', () => {
    render(<Home />)
    expect(lanes().map((l) => l.querySelector('h2')?.textContent?.trim())).toEqual(['Acme / site', 'Personal / atlas', 'Acme / No repository'])
    // What waits comes first, oldest first; what runs follows.
    // The employees' items are decision cards (no pill); a failed turn and what runs are row-shaped tiles.
    expect(pills(laneNamed('Acme / site'))).toEqual([null, null, 'Working'])
    expect(pills(laneNamed('Personal / atlas'))).toEqual(['Turn failed'])
    expect(pills(laneNamed('Acme / No repository'))).toEqual([null])
    // lima's workspace is Ada's question: one tile, not two.
    expect(document.querySelectorAll('.home-lanes .home-lane-cell')).toHaveLength(4 + 1)
    expect([...document.querySelectorAll('.home-lanes .home-lane-cell')].filter((x) => x.textContent?.includes('Which day does Atlas 2.4 launch?'))).toHaveLength(1)
    // A lane says how many wait, how long the oldest has, and what runs there.
    const head = laneNamed('Acme / site').querySelector('.home-lane-count')!.textContent
    expect(head).toMatch(/^2 for you · 1 running · oldest /)
  })

  it('answers an employee’s question and decides its held action on the tile, with the Team page’s cards', async () => {
    render(<Home />)
    const [pushTile, askTile] = tiles(laneNamed('Acme / site'))
    expect(pushTile.textContent).toContain('max/launch-2.4')
    expect(within(pushTile).getAllByRole('button').length).toBeGreaterThan(0)
    expect(askTile.textContent).toContain('Which day does Atlas 2.4 launch?')
    expect(within(askTile).getByRole('radio', { name: 'Thursday' })).toBeTruthy()
    // Nothing on a tile opens the Team page unasked.
    expect(spy('openEmployees')).not.toHaveBeenCalled()
  })

  it('sends an answer typed on an employee’s question tile to the employee', async () => {
    fakeApi.answerEmployeeQuestion = vi.fn(async () => undefined)
    render(<Home />)
    const askTile = tiles(laneNamed('Acme / site'))[1]
    const user = userEvent.setup()
    await user.click(within(askTile).getByRole('radio', { name: 'Thursday' }))
    await user.click(within(askTile).getByRole('button', { name: /^(Answer|Send)/ }))
    expect(fakeApi.answerEmployeeQuestion).toHaveBeenCalled()
  })

  it('shows a tool approval on its workspace’s tile, with the chat’s buttons, and Allow answers it', async () => {
    fakeApi.respondApproval = vi.fn(async () => undefined)
    Object.assign(fakeState, { approvals: [{ id: 'ap1', sessionId: 's-lisbon', kind: 'tool', toolName: 'Bash', input: { command: 'npm test' } }] })
    render(<Home />)
    const tile = tiles(laneNamed('Personal / atlas')).find((x) => x.textContent?.includes('lisbon'))!
    expect(within(tile).getByRole('button', { name: 'lisbon' })).toBeTruthy()
    await userEvent.setup().click(within(tile).getByRole('button', { name: /^(Allow|Run)/ }))
    expect(fakeApi.respondApproval).toHaveBeenCalledWith('ap1', expect.objectContaining({ kind: 'tool', allow: true }))
  })

  it('folds a lane with nothing for you to one line under “Nothing needed here”, and a calm lane narrows Home when pressed', async () => {
    render(<Home />)
    expect(screen.getByRole('heading', { level: 2, name: 'Nothing needed here' })).toBeTruthy()
    const calm = document.querySelector('.home-lane-calm')!
    const line = within(calm).getByRole('button', { name: /dotfiles/ })
    expect(calm.textContent).toContain('Nothing for you · 1 running')
    await userEvent.setup().click(line)
    expect(spy('setHomeScope')).toHaveBeenCalledWith({ kind: 'repo', space: null, repoId: 'dotfiles' })
  })

  it('shows what runs in a lane beside its tiles, and says what is quiet in its stub', () => {
    render(<Home />)
    const site = laneNamed('Acme / site')
    expect(site.querySelector('.home-row-name')?.textContent).toBeTruthy()
    expect([...site.querySelectorAll('.home-row-name')].map((x) => x.textContent)).toContain('Build the site')
    const atlas = laneNamed('Personal / atlas')
    const stub = atlas.querySelector('.home-lane-stub')!
    expect(stub.textContent).toContain('Nothing running')
    expect(within(stub as HTMLElement).getByRole('button', { name: 'lisbon' })).toBeTruthy()
  })

  it('opens New workspace on the lane’s repository from its stub', async () => {
    render(<Home />)
    await userEvent.setup().click(within(laneNamed('Acme / site').querySelector('.home-lane-stub') as HTMLElement).getByRole('button', { name: 'New workspace' }))
    expect(spy('openNewWorkspace')).toHaveBeenCalledWith('site')
  })

  it('narrows Home to a repository by its lane’s name, or by its link under the Space row', async () => {
    render(<Home />)
    const user = userEvent.setup()
    await user.click(within(laneNamed('Acme / site')).getByRole('button', { name: 'Acme / site' }))
    expect(spy('setHomeScope')).toHaveBeenLastCalledWith({ kind: 'repo', space: 'o1', repoId: 'site' })
    const links = screen.getByRole('navigation', { name: 'Repositories and channels' })
    await user.click(within(links).getByRole('button', { name: /^atlas/ }))
    expect(spy('setHomeScope')).toHaveBeenLastCalledWith({ kind: 'repo', space: null, repoId: 'atlas' })
    await user.click(within(links).getByRole('button', { name: 'Acme' }))
    expect(spy('setHomeScope')).toHaveBeenLastCalledWith({ kind: 'space', space: 'o1' })
  })

  it('reaches the first tile with Tab from its lane’s name', async () => {
    render(<Home />)
    const user = userEvent.setup()
    const site = laneNamed('Acme / site')
    await user.click(document.body)
    within(site).getByRole('button', { name: 'Acme / site' }).focus()
    await user.tab()
    expect(document.activeElement?.closest('.home-lane-cell')).toBe(tiles(site)[0])
  })

  it('shows only what needs you when asked: no running tiles, no calm lanes, the stub says what is hidden', () => {
    Object.assign(fakeState, { homeOnlyMine: true })
    render(<Home />)
    expect(screen.queryByRole('heading', { level: 2, name: 'Nothing needed here' })).toBeNull()
    expect([...laneNamed('Acme / site').querySelectorAll('.home-row-name')].map((x) => x.textContent)).not.toContain('build')
    expect(laneNamed('Acme / site').querySelector('.home-lane-stub')?.textContent).toContain('1 running, hidden')
    expect(document.querySelector('.get-started')).not.toBeNull()
  })

  it('lets the header’s Show switch between everything and only what needs you', async () => {
    render(<Home />)
    const show = screen.getByRole('radiogroup', { name: 'Show' })
    expect(within(show).getAllByRole('radio').map((o) => o.textContent)).toEqual(['Everything', 'Only what needs me'])
    await userEvent.setup().click(within(show).getByRole('radio', { name: 'Only what needs me' }))
    expect(spy('setHomeOnlyMine')).toHaveBeenCalledWith(true)
  })
})

describe('Home’s scope', () => {
  it('shows every space by default, with a Space row whose options say how much waits in each', async () => {
    render(<Home />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Everything')
    expect(document.querySelector('.home-head-sub')?.textContent).toMatch(/^4 expected of you · oldest waited .+ · 2 running$/)
    const filter = screen.getByRole('radiogroup', { name: 'Space' })
    const options = within(filter).getAllByRole('radio')
    expect(options.map((o) => o.textContent)).toEqual(['Everything4Everything, 4 need you', 'Personal1Personal, 1 needs you', 'Acme3Acme, 3 need you'])
    expect(options[0].querySelectorAll('[data-glyph="warn"]')).toHaveLength(1)
    expect(options[0].getAttribute('aria-checked')).toBe('true')
    const user = userEvent.setup()
    await user.click(options[2])
    expect(spy('setHomeScope')).toHaveBeenLastCalledWith({ kind: 'space', space: 'o1' })
    await user.click(options[1])
    expect(spy('setHomeScope')).toHaveBeenLastCalledWith({ kind: 'space', space: null })
  })

  it('goes back to everything from the Space row', async () => {
    Object.assign(fakeState, { homeScope: 'space', space: 'o1' })
    render(<Home />)
    const everything = within(screen.getByRole('radiogroup', { name: 'Space' })).getAllByRole('radio')[0]
    await userEvent.setup().click(everything)
    expect(spy('setHomeScope')).toHaveBeenCalledWith({ kind: 'all' })
  })

  it('narrowed to one space, lists only its lanes, untagged, and the header says so', () => {
    Object.assign(fakeState, { homeScope: 'space', space: 'o1' })
    render(<Home />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Acme')
    expect(lanes().map((l) => l.querySelector('h2')?.textContent?.trim())).toEqual(['site', 'No repository'])
    expect(document.querySelector('.home-head-sub')?.textContent).toMatch(/^3 expected of you · /)
    // One row of links, for that space; the picked space lights its Space option.
    expect(within(screen.getByRole('navigation', { name: 'Repositories and channels' })).queryByRole('button', { name: 'Acme' })).toBeNull()
    expect(within(screen.getByRole('radiogroup', { name: 'Space' })).getAllByRole('radio')[2].getAttribute('aria-checked')).toBe('true')
  })

  it('narrowed to a repository, shows its lane in full and its path, and marks its link as the current page', () => {
    Object.assign(fakeState.sidebarView, { repo: 'dotfiles' })
    render(<Home />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('dotfiles')
    expect(screen.getByText('/code/dotfiles')).toBeTruthy()
    // One repository is shown in full, not as a lane among others.
    expect(lanes()).toEqual([])
    expect(screen.getByRole('heading', { level: 2, name: 'Expected of you' })).toBeTruthy()
    const links = screen.getByRole('navigation', { name: 'Repositories and channels' })
    expect(within(links).getByRole('button', { name: /^dotfiles/ }).getAttribute('aria-current')).toBe('page')
  })

  it('names a space with no repository, with the way to add one', async () => {
    Object.assign(fakeState.snapshot, { repos: [repo('atlas'), repo('acme-memory', 'o1')], workspaces: [], employeeWork: undefined })
    Object.assign(fakeState, { homeScope: 'space', space: 'o1' })
    render(<Home />)
    expect(screen.getByText('No repositories in Acme yet.')).toBeTruthy()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add repository' }))
    expect(spy('openAddRepoDialog')).toHaveBeenCalledWith('add')
  })
})

describe('Next', () => {
  it('opens the oldest, and its shortcut is the platform’s', async () => {
    render(<Home />)
    const next = screen.getByRole('button', { name: /^Next/ })
    expect(next.getAttribute('title')).toBe('Next needing attention (Ctrl+Alt+L)')
    await userEvent.setup().click(next)
    expect(spy('selectWorkspace')).toHaveBeenCalledWith('osaka')
  })
})

describe('what Home says aloud', () => {
  const said = () => vi.mocked(announce).mock.calls.filter(([, key]) => key === 'home:needs-you')
  const live = () => [...document.querySelectorAll('[role="status"], [role="alert"], [aria-live]')].filter((el) => !el.closest('.announcer'))

  afterEach(() => {
    vi.useRealTimers()
  })

  it('has no live region of its own: the lanes are plain lists under headings', () => {
    render(<Home />)
    expect(live().filter((el) => el.querySelector('button'))).toEqual([])
    expect(document.querySelector('.home-lanes')!.closest('[role="status"], [aria-live]')).toBeNull()
    for (const lane of lanes()) expect(lane.getAttribute('aria-labelledby')).toBe(lane.querySelector('h2')!.id)
  })

  it('says nothing when it opens or as the ages tick, and a change in the count once', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const { rerender } = render(<Home />)
    act(() => {
      vi.advanceTimersByTime(5 * 60_000)
    })
    rerender(<Home />)
    expect(said()).toEqual([])
    // Ada's proposal is decided: 4 → 3, said once, however often Home renders after.
    fakeState.snapshot = { ...fakeState.snapshot, employeeWork: { o1: { ...fakeState.snapshot.employeeWork.o1, proposals: [] } } }
    rerender(<Home />)
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    rerender(<Home />)
    expect(said()).toEqual([['Needs you: 3, was 4', 'home:needs-you']])
  })

  it('says nothing when the person narrows Home to one space', () => {
    const { rerender } = render(<Home />)
    Object.assign(fakeState, { homeScope: 'space', space: 'o1' })
    rerender(<Home />)
    expect(document.querySelectorAll('.home-lanes .home-lane-cell')).toHaveLength(3 + 1)
    expect(said()).toEqual([])
  })
})

describe('the rest of Home', () => {
  it('says all clear with nothing waiting, as a note, and no Space row while spaces are off', () => {
    Object.assign(fakeState.snapshot, { organizations: [], employeeWork: undefined, workspaces: [ws('lisbon', 'atlas')] })
    render(<Home />)
    expect(document.querySelectorAll('.home-lanes .home-lane-cell')).toHaveLength(0)
    expect(document.querySelector('.home-banner')?.getAttribute('role')).toBe('note')
    expect(screen.queryByRole('radiogroup', { name: 'Space' })).toBeNull()
    expect(screen.getByText('Nothing expected of you · 0 running', { exact: false })).toBeTruthy()
    // The links under the header are the repositories alone, with no space's name before them.
    const links = within(screen.getByRole('navigation', { name: 'Repositories and channels' })).getAllByRole('button')
    expect(links.map((b) => b.textContent)).toEqual(['atlas', 'dotfiles', 'acme-memory', 'site'])
  })

  it('folds Get started to one row under the lanes', () => {
    render(<Home />)
    const getStarted = document.querySelector('.get-started') as HTMLElement
    expect(within(getStarted).getByRole('button', { name: 'Get started' }).getAttribute('aria-expanded')).toBe('false')
    expect(within(getStarted).getByRole('meter', { name: 'Get started progress' })).toBeTruthy()
    expect(document.querySelector('.home-lanes')!.compareDocumentPosition(getStarted) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('leaves New workspace and Import to the sidebar’s New: no primary New workspace and neither of them in the header', () => {
    render(<Home />)
    expect(screen.queryByRole('button', { name: 'Import' })).toBeNull()
    expect(document.querySelector('.home-head')!.querySelector('.ui-btn--primary')).toBeNull()
    expect([...document.querySelectorAll('.home .ui-btn--primary')].filter((b) => /New workspace|Import/.test(b.textContent ?? ''))).toEqual([])
  })

  it('puts an employee’s decisions on the board’s Needs you lane with the workspaces', () => {
    Object.assign(fakeState.snapshot.settings, { homeBoard: true })
    chooseHomeLayout('board')
    render(<Home />)
    const lane = screen.getByRole('region', { name: 'Needs you' })
    expect(lane.querySelector('.blane-count')?.textContent).toBe('4')
    expect(lane.querySelectorAll('.needs-card')).toHaveLength(2)
    expect(within(lane).getByText('Max wants to push max/launch-2.4')).toBeTruthy()
    // The Space row and the repository links stay; Show and the lanes are the lanes' own.
    expect(screen.getByRole('radiogroup', { name: 'Space' })).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: 'Show' })).toBeNull()
    // Get started sits under the lanes.
    const board = document.querySelector('.board')!
    expect(board.compareDocumentPosition(document.querySelector('.get-started')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

// Channels stand for teams: the organization's own and one per project. Lanes can be grouped by them, and Home narrowed to one.
describe('Home’s channels', () => {
  const sso = {
    id: 'sso',
    orgId: 'o1',
    slug: 'sso',
    name: 'single-sign-on',
    title: 'Single sign-on',
    requirement: '',
    repoId: 'site',
    pmId: 'ada',
    phase: 'working',
    plans: [],
    parts: {},
    replans: 0,
    artifacts: {},
    steps: [
      { kind: 'part', partId: 'a', round: 1, taskId: 'date', employeeId: 'ada', state: 'done', startedAt: at(500) },
      { kind: 'part', partId: 'a', round: 1, taskId: 'launch', employeeId: 'max', state: 'done', startedAt: at(500) }
    ],
    waits: [{ id: 'w1', kind: 'plan', since: at(300) }],
    createdAt: at(900),
    updatedAt: at(5)
  }
  const withChannels = () => Object.assign(fakeState.snapshot, { projects: { o1: [sso] } })
  const laneTitles = () => lanes().map((l) => l.querySelector('h2')?.textContent?.trim())

  it('lists each organization’s channels under its repositories, with how much waits in each, and none for Personal', async () => {
    withChannels()
    render(<Home />)
    const links = screen.getByRole('navigation', { name: 'Repositories and channels' })
    const rows = [...links.querySelectorAll('.home-links-row')]
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).not.toContain('Channels')
    const acme = within(rows[1] as HTMLElement)
    expect(acme.getAllByRole('button').map((b) => b.textContent)).toEqual(expect.arrayContaining(['Acme', '#acme', expect.stringMatching(/^#single-sign-on/)]))
    await userEvent.setup().click(acme.getByRole('button', { name: /^#single-sign-on/ }))
    expect(spy('setHomeScope')).toHaveBeenLastCalledWith({ kind: 'channel', space: 'o1', channel: 'sso' })
  })

  it('says “No channels” for an organization without a memory repository', () => {
    withChannels()
    Object.assign(fakeState.snapshot, { organizations: [...fakeState.snapshot.organizations, { id: 'o2', name: 'Lumen', createdAt: at(9000) }] })
    render(<Home />)
    const links = screen.getByRole('navigation', { name: 'Repositories and channels' })
    const lumen = [...links.querySelectorAll('.home-links-row')].find((r) => r.textContent?.includes('Lumen')) as HTMLElement
    expect(within(lumen).getByText('No channels')).toBeTruthy()
  })

  it('offers Lanes by while a space has channels, and the choice is saved', async () => {
    withChannels()
    render(<Home />)
    const by = screen.getByRole('radiogroup', { name: 'Lanes by' })
    expect(within(by).getAllByRole('radio').map((o) => o.textContent)).toEqual(['Repository', 'Channel'])
    await userEvent.setup().click(within(by).getByRole('radio', { name: 'Channel' }))
    expect(spy('setHomeLanesBy')).toHaveBeenCalledWith('channel')
  })

  it('has no Lanes by while no space has channels', () => {
    Object.assign(fakeState.snapshot, { organizations: [{ id: 'o1', name: 'Acme', createdAt: at(9000) }] })
    render(<Home />)
    expect(screen.queryByRole('radiogroup', { name: 'Lanes by' })).toBeNull()
  })

  it('has no Lanes by and no channel links on the board', () => {
    withChannels()
    Object.assign(fakeState.snapshot.settings, { homeBoard: true })
    chooseHomeLayout('board')
    render(<Home />)
    expect(screen.queryByRole('radiogroup', { name: 'Lanes by' })).toBeNull()
    expect(within(screen.getByRole('navigation', { name: 'Repositories and channels' })).queryByText('Channels')).toBeNull()
  })

  it('groups the lanes by channel: a project’s, the organization’s, the asks outside channels, and Agents', () => {
    withChannels()
    Object.assign(fakeState, { homeLanesBy: 'channel' })
    render(<Home />)
    expect(laneTitles()).toEqual(['Acme / #single-sign-on', 'Personal / Agents', 'Acme / Outside channels'])
    expect(within(laneNamed('Acme / #single-sign-on')).getByRole('button', { name: /Open #single-sign-on/ })).toBeTruthy()
    // The organization’s own channel has nothing for you: a calm line.
    expect(within(document.querySelector('.home-lane-calm') as HTMLElement).getByRole('button', { name: /#acme/ })).toBeTruthy()
  })

  it('says Personal has no channels, with the way back to lanes by repository', async () => {
    withChannels()
    Object.assign(fakeState, { homeLanesBy: 'channel', homeScope: 'space', space: null })
    render(<Home />)
    expect(screen.getByText('Personal has no channels, so its agents are in one lane.')).toBeTruthy()
    expect(laneTitles()).toEqual(['Agents'])
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show lanes by repository' }))
    expect(spy('setHomeLanesBy')).toHaveBeenCalledWith('repo')
  })

  it('narrowed to a channel, shows its people and what is expected of you, and a project’s wait opens the project', async () => {
    withChannels()
    Object.assign(fakeState, { homeChannel: { orgId: 'o1', channel: 'sso' }, homeScope: 'space', space: 'o1' })
    render(<Home />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('#single-sign-on')
    const people = screen.getByRole('list', { name: 'People in #single-sign-on' })
    expect(within(people).getByText('Ada')).toBeTruthy()
    expect(within(people).getByText('Max')).toBeTruthy()
    expect(within(people).getByRole('button', { name: 'Open #single-sign-on' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Expected of you' })).toBeTruthy()
    const links = screen.getByRole('navigation', { name: 'Repositories and channels' })
    expect(within(links).getByRole('button', { name: /^#single-sign-on/ }).getAttribute('aria-current')).toBe('page')
    const grid = screen.getByRole('list', { name: 'Expected of you' })
    await userEvent.setup().click(within(grid).getByRole('button', { name: 'Review' }))
    expect(spy('openEmployees')).toHaveBeenCalledWith({ orgId: 'o1', page: 'project', id: 'sso' })
  })

  it('shows each person’s state in words, from their own work, not from the channel’s count', () => {
    withChannels()
    Object.assign(fakeState, { homeChannel: { orgId: 'o1', channel: 'sso' }, homeScope: 'space', space: 'o1' })
    render(<Home />)
    const ada = within(screen.getByRole('list', { name: 'People in #single-sign-on' })).getByText('Ada').closest('li')!
    // Ada has a question waiting on you: the word says it, and the line under it agrees.
    expect(ada.querySelector('.ui-status--compact')).toBeNull()
    expect(ada.querySelector('.ui-status__label')?.textContent).toMatch(/needs you/i)
    expect(ada.textContent).toMatch(/Needs you/)
  })

  it('has no second # on a channel lane’s name', () => {
    withChannels()
    Object.assign(fakeState, { homeScope: 'space', space: 'o1', homeLanesBy: 'channel' })
    render(<Home />)
    for (const h of document.querySelectorAll('.home-lane h2')) expect(h.textContent).not.toMatch(/##/)
    expect(document.querySelector('.home-lane h2 .lucide-hash')).toBeNull()
  })

  it('on the board, a channel picked earlier shows its space, and the scope bar comes first', () => {
    withChannels()
    Object.assign(fakeState.snapshot.settings, { homeBoard: true })
    chooseHomeLayout('board')
    Object.assign(fakeState, { homeChannel: { orgId: 'o1', channel: 'sso' }, homeScope: 'space', space: 'o1' })
    render(<Home />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Acme')
    const nav = screen.getByRole('navigation', { name: 'Repositories and channels' })
    expect(nav.compareDocumentPosition(screen.getByRole('heading', { level: 1 })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('names a closed channel Home was narrowed to, not an empty name', () => {
    Object.assign(fakeState.snapshot, { projects: { o1: [{ ...sso, phase: 'closed', steps: [], waits: [] }] } })
    Object.assign(fakeState, { homeChannel: { orgId: 'o1', channel: 'sso' }, homeScope: 'space', space: 'o1' })
    render(<Home />)
    expect(screen.getByText('Nothing in #single-sign-on is waiting on you.')).toBeTruthy()
  })

  it('narrowed to a repository, shows its pull requests and workspaces and starts a workspace there', async () => {
    Object.assign(fakeState.sidebarView, { repo: 'site' })
    render(<Home />)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('site')
    expect(screen.getByText('Open pull requests')).toBeTruthy()
    expect(screen.getByText('None')).toBeTruthy()
    expect(screen.getByText(/^\d+ working · \d+ idle$/)).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Running' })).toBeTruthy()
    await userEvent.setup().click(screen.getAllByRole('button', { name: 'New workspace here' })[0])
    expect(spy('openNewWorkspace')).toHaveBeenCalledWith('site')
  })

  it('says so when nothing in a repository waits on you, and hides what runs under Only what needs me', () => {
    Object.assign(fakeState.sidebarView, { repo: 'dotfiles' })
    Object.assign(fakeState, { homeOnlyMine: true })
    render(<Home />)
    expect(screen.getByText('Nothing in dotfiles is waiting on you.')).toBeTruthy()
    expect(screen.queryByRole('heading', { level: 2, name: 'Running' })).toBeNull()
  })
})
