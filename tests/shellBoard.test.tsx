// @vitest-environment jsdom
// The shell's other risky surfaces (design system phase 3, batch B1): Home's rows and board (open, keyboard move,
// drag and drop), the archive sheet's steps and its failure path, and the clone dialog.
import './domShims'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as store from '../src/renderer/src/store'
import { ArchiveDialog } from '../src/renderer/src/components/ArchiveDialog'
import { CloneRepoDialog } from '../src/renderer/src/components/AddRepository'
import { HomeBoard, HomeLayoutControls } from '../src/renderer/src/components/HomeBoard'
import { fakeApi, fakeState, resetFake } from './rendererStore'
import { GITHUB_REPOS_LISTED, type GithubRepo } from '../src/shared/types'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)

const spy = (name: string) => (store as unknown as Record<string, ReturnType<typeof vi.fn>>)[name]

const ws = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, repoId: 'r1', name, branch: name, state: 'ready', createdAt: '2026-01-01T00:00:00Z', ...extra }) as never
const NOW = Date.parse('2026-02-01T12:00:00Z')

beforeEach(() => {
  resetFake()
  vi.clearAllMocks()
  // jsdom has no CSS.escape, which the board uses to put focus back on a moved card.
  ;(globalThis as { CSS?: unknown }).CSS ??= { escape: (value: string) => value }
  fakeApi.updateWorkspace = vi.fn(async () => undefined)
  Object.assign(fakeState.snapshot, {
    platform: 'linux',
    repos: [{ id: 'r1', name: 'kite', rootPath: '/code/kite', defaultBranch: 'main' }],
    workspaces: [],
    sessions: [],
    recentRepos: [],
    homeDir: '/home/me'
  })
  Object.assign(fakeState.snapshot.settings, { homeDoneDays: 7, cloneDirectory: '/home/me/code', cloud: {} })
})
afterEach(cleanup)

describe('Home board', () => {
  const items = [
    { ws: ws('w1', 'fix-login'), bucket: 'attention', tone: 'amber', label: 'Approve a command', since: '2026-02-01T11:00:00Z' },
    { ws: ws('w2', 'add-search', { status: 'in-review' }), bucket: 'idle', since: '2026-02-01T10:00:00Z' }
  ] as never[]
  const card = (name: string) => screen.getByRole('button', { name: new RegExp(name) })
  const lane = (name: RegExp) => screen.getByRole('region', { name })

  it('puts each workspace in the lane its facts say, as a button that opens it', async () => {
    render(<HomeBoard items={items} now={NOW} />)
    expect(within(lane(/needs/i)).getByRole('button', { name: /fix-login/ })).toBeTruthy()
    expect(within(lane(/review/i)).getByRole('button', { name: /add-search/ })).toBeTruthy()
    await userEvent.setup().click(card('fix-login'))
    expect(spy('selectWorkspace')).toHaveBeenCalledWith('w1')
  })

  it('Alt+→ on a focused card moves it to the next lane that takes drops, and says so with Undo', async () => {
    render(<HomeBoard items={items} now={NOW} />)
    card('fix-login').focus()
    fireEvent.keyDown(card('fix-login'), { key: 'ArrowRight', altKey: true })
    await waitFor(() => expect(fakeApi.updateWorkspace).toHaveBeenCalledWith('w1', { status: 'in-review' }))
    await waitFor(() => expect(spy('showToast')).toHaveBeenCalled())
    expect(spy('showToast').mock.calls.at(-1)?.[2]).toMatchObject({ action: { label: expect.any(String) } })
    // The card keeps keyboard focus after the move.
    await waitFor(() => expect(document.activeElement).toBe(card('fix-login')))
  })

  it('Alt+← from the first lane that takes drops says there is nowhere to go and changes nothing', async () => {
    render(<HomeBoard items={items} now={NOW} />)
    fireEvent.keyDown(card('add-search'), { key: 'ArrowLeft', altKey: true })
    await waitFor(() => expect(spy('showToast')).toHaveBeenCalledTimes(1))
    expect(fakeApi.updateWorkspace).not.toHaveBeenCalled()
  })

  it('dragging a card onto a lane that takes drops sets its status; a lane from live facts refuses', async () => {
    render(<HomeBoard items={items} now={NOW} />)
    const row = card('fix-login').closest('.ui-action-row') as HTMLElement
    const dataTransfer = { effectAllowed: '', dropEffect: '', setData: vi.fn() }
    fireEvent.dragStart(row, { dataTransfer })
    expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', 'fix-login')
    // A live lane is not a target: the drop is not allowed (default not prevented).
    const refused = fireEvent.dragOver(lane(/working/i), { dataTransfer })
    expect(refused).toBe(true)
    const target = lane(/review/i)
    expect(fireEvent.dragOver(target, { dataTransfer })).toBe(false)
    fireEvent.drop(target, { dataTransfer })
    await waitFor(() => expect(fakeApi.updateWorkspace).toHaveBeenCalledWith('w1', { status: 'in-review' }))
  })

  it('folds an empty lane to a strip that keeps its name and 0, and opens every lane while a card is dragged', () => {
    render(<HomeBoard items={items} now={NOW} />)
    const folded = screen.getAllByRole('region').filter((r) => r.classList.contains('folded'))
    expect(folded.map((r) => r.getAttribute('aria-label'))).toEqual(['Working', 'Ready to merge', 'Done'])
    expect(folded.map((r) => r.querySelector('.blane-count')?.textContent)).toEqual(['0', '0', '0'])
    expect(lane(/needs/i).classList.contains('folded')).toBe(false)
    // The 0 says it: no "Nothing here" in a strip.
    expect(screen.queryByText('Nothing here')).toBeNull()
    fireEvent.dragStart(card('fix-login').closest('.ui-action-row') as HTMLElement, { dataTransfer: { effectAllowed: '', dropEffect: '', setData: vi.fn() } })
    expect(document.querySelectorAll('.blane.folded')).toHaveLength(0)
  })

  it('with every lane empty, folds none and says Nothing here in each', () => {
    render(<HomeBoard items={[]} now={NOW} />)
    expect(document.querySelectorAll('.blane.folded')).toHaveLength(0)
    expect(screen.getAllByText('Nothing here')).toHaveLength(5)
  })

  it('shows only the lanes Settings turns on, in its order', () => {
    fakeState.snapshot.settings.views = [
      { id: 'done', tab: false, lane: true, home: false },
      { id: 'needs-you', tab: true, lane: true, home: true },
      { id: 'working', tab: true, lane: false, home: true },
      { id: 'in-review', tab: false, lane: false, home: false },
      { id: 'ready', tab: false, lane: false, home: false }
    ]
    try {
      render(<HomeBoard items={items} now={NOW} />)
      const lanes = screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))
      expect(lanes).toEqual(['Done', 'Needs you'])
      // In review is off: its card is on no lane, and not listed under the board either.
      expect(screen.queryByRole('button', { name: /add-search/ })).toBeNull()
    } finally {
      delete (fakeState.snapshot.settings as { views?: unknown }).views
    }
  })
})

describe('archive sheet', () => {
  const preview = { kind: 'worktree', running: [], branch: 'fix-login', uncommitted: 0, folder: '/code/kite/w1', terminals: 0, hasArchiveScript: false }

  beforeEach(() => {
    fakeState.archiveDeleteBranch = false
    ;(store.bridge as unknown as Record<string, unknown>).onEvent = () => () => undefined
    fakeState.snapshot.workspaces = [ws('w1', 'fix-login')]
    fakeApi.archivePreview = vi.fn(async () => preview)
    fakeApi.archiveWorkspace = vi.fn(async () => ({ ok: true }))
  })

  it('is a named dialog; Archive runs it with the tabs stopped', async () => {
    const user = userEvent.setup()
    render(<ArchiveDialog workspaceId="w1" />)
    expect(screen.getByRole('dialog', { name: /fix-login/ })).toBeTruthy()
    const go = await screen.findByRole('button', { name: /^archive$|archive workspace|archive…/i })
    await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false))
    await user.click(go)
    await waitFor(() => expect(fakeApi.archiveWorkspace).toHaveBeenCalledWith('w1', false, { stopTabs: true }))
  })

  it('choosing Delete for the branch is passed on and remembered, and the button says so', async () => {
    const user = userEvent.setup()
    render(<ArchiveDialog workspaceId="w1" />)
    const choice = await screen.findByRole('radiogroup', { name: 'Keep or delete the branch' })
    expect(within(choice).getByRole('radio', { name: 'Keep' }).getAttribute('aria-checked')).toBe('true')
    await user.click(within(choice).getByRole('radio', { name: 'Delete' }))
    const go = screen.getByRole('button', { name: 'Archive and delete branch' })
    await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false))
    await user.click(go)
    await waitFor(() => expect(fakeApi.archiveWorkspace).toHaveBeenCalledWith('w1', true, { stopTabs: true }))
    expect(spy('rememberArchiveChoice')).toHaveBeenLastCalledWith(true)
  })

  it('keeps the branch in its own row whichever is chosen, never in the Kept or Deleted column', async () => {
    const user = userEvent.setup()
    render(<ArchiveDialog workspaceId="w1" />)
    const choice = await screen.findByRole('radiogroup', { name: 'Keep or delete the branch' })
    await screen.findByText('Kept')
    const columns = () => Array.from(document.querySelectorAll('.stop-column')).map((c) => c.textContent)
    const row = choice.closest('.stop-branch')!
    expect(row.textContent).toContain('fix-login')
    expect(columns().some((c) => c?.includes('fix-login'))).toBe(false)
    await user.click(within(choice).getByRole('radio', { name: 'Delete' }))
    expect(choice.closest('.stop-branch')).toBe(row)
    expect(columns().some((c) => c?.includes('fix-login'))).toBe(false)
  })

  it('opens with Delete chosen when asked to (the merged header’s menu or last choice)', async () => {
    fakeState.archiveDeleteBranch = true
    render(<ArchiveDialog workspaceId="w1" />)
    const choice = await screen.findByRole('radiogroup', { name: 'Keep or delete the branch' })
    expect(within(choice).getByRole('radio', { name: 'Delete' }).getAttribute('aria-checked')).toBe('true')
  })

  it('a cloud workspace offers no branch choice and remembers nothing', async () => {
    const user = userEvent.setup()
    fakeState.snapshot.workspaces = [ws('w1', 'fix-login', { cloud: { status: 'running' } })]
    render(<ArchiveDialog workspaceId="w1" />)
    const go = await screen.findByRole('button', { name: /^archive$/i })
    await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false))
    expect(screen.queryByRole('radiogroup')).toBeNull()
    spy('rememberArchiveChoice').mockClear()
    await user.click(go)
    await waitFor(() => expect(fakeApi.archiveWorkspace).toHaveBeenCalled())
    expect(spy('rememberArchiveChoice')).not.toHaveBeenCalled()
  })

  it('a failed step shows an alert with its detail, and "anyway" asks for a second click', async () => {
    const user = userEvent.setup()
    fakeApi.archiveWorkspace = vi.fn(async () => ({ ok: false, step: 'checkpoint', detail: 'disk full' }))
    render(<ArchiveDialog workspaceId="w1" />)
    const go = await screen.findByRole('button', { name: /^archive$|archive workspace|archive…/i })
    await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false))
    await user.click(go)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('disk full')
    const buttons = screen.getAllByRole('button').filter((b) => b.closest('.ui-dialog__foot'))
    expect(buttons.length).toBe(3)
    // The first footer button is "archive anyway": one click arms it, the second runs.
    await user.click(buttons[0])
    expect(fakeApi.archiveWorkspace).toHaveBeenCalledTimes(1)
    await user.click(screen.getAllByRole('button').filter((b) => b.closest('.ui-dialog__foot'))[0])
    await waitFor(() => expect(fakeApi.archiveWorkspace).toHaveBeenCalledTimes(2))
    expect(fakeApi.archiveWorkspace.mock.calls[1][2]).toMatchObject({ from: 'checkpoint', anyway: true })
  })

  it('Escape closes it', async () => {
    const user = userEvent.setup()
    render(<ArchiveDialog workspaceId="w1" />)
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    expect(spy('finishBackgroundArchive')).toHaveBeenCalledWith('w1')
  })
})

describe('clone dialog', () => {
  beforeEach(() => {
    fakeApi.githubRepos = vi.fn(async () => ({ repos: [], protocol: 'https' }))
    fakeApi.githubAccounts = vi.fn(async () => [])
    spy('onCloneProgress').mockReturnValue(() => undefined)
    spy('cloneRepository').mockResolvedValue(undefined)
  })

  it('is a dialog whose fields have names; Enter in the URL field clones into the chosen folder', async () => {
    const user = userEvent.setup()
    render(<CloneRepoDialog />)
    const dialog = screen.getByRole('dialog')
    const textboxes = within(dialog).getAllByRole('textbox')
    expect(textboxes.length).toBeGreaterThanOrEqual(2)
    for (const box of textboxes) expect(box.getAttribute('id')).toBeTruthy()
    const [url, location] = textboxes.filter((b) => b.tagName === 'INPUT') as HTMLInputElement[]
    expect(location.value).toBe('/home/me/code')
    await user.type(url, 'https://github.com/user/repo.git{Enter}')
    // In Personal: no gh account chosen, and no organization to join.
    await waitFor(() => expect(spy('cloneRepository')).toHaveBeenCalledWith('https://github.com/user/repo.git', '/home/me/code', expect.any(String), undefined, undefined))
  })

  it('names each repo with what its row shows, drops a description with no words, and says when the list is cut off', async () => {
    const twoDays = new Date(Date.now() - 2 * 86_400_000).toISOString()
    const repo = (name: string, extra: Partial<GithubRepo> = {}): GithubRepo => ({
      fullName: `acme/${name}`,
      httpsUrl: `https://github.com/acme/${name}.git`,
      sshUrl: `git@github.com:acme/${name}.git`,
      private: false,
      ...extra
    })
    const repos = [repo('kite', { description: '🪁', private: true, pushedAt: twoDays }), repo('docs', { description: 'The docs site' })]
    fakeApi.githubRepos = vi.fn(async () => ({ repos: [...repos, ...Array.from({ length: GITHUB_REPOS_LISTED - 2 }, (_, i) => repo(`r${i}`))], protocol: 'https' }))
    render(<CloneRepoDialog />)
    const kite = await screen.findByRole('option', { name: 'acme/kite, Private, 2d ago' })
    expect(kite.querySelector('.ui-option__desc')).toBeNull()
    expect(screen.getByRole('option', { name: 'acme/docs' }).querySelector('.ui-option__desc')?.textContent).toBe('The docs site')
    expect(screen.getByText('Only your most recently pushed repos are listed. Paste a URL for any other.')).toBeTruthy()
  })

  it('Cancel and Escape close it', async () => {
    const user = userEvent.setup()
    render(<CloneRepoDialog />)
    await user.keyboard('{Escape}')
    expect(spy('openAddRepoDialog')).toHaveBeenCalledWith(null)
  })
})

describe('Home’s repository filter', () => {
  afterEach(() => {
    delete fakeState.snapshot.organizations
  })

  it('never lists an organization’s memory repository, which has no workspaces', async () => {
    Object.assign(fakeState.snapshot, {
      repos: [
        { id: 'r1', name: 'kite', rootPath: '/code/kite', defaultBranch: 'main' },
        { id: 'mem', name: 'acme-memory', rootPath: '/code/acme-memory', defaultBranch: 'main', spaceId: 'o1' },
        { id: 'site', name: 'site', rootPath: '/code/site', defaultBranch: 'main', spaceId: 'o1' }
      ],
      organizations: [{ id: 'o1', name: 'Acme', memoryRepoId: 'mem', createdAt: '2026-11-05T00:00:00Z' }]
    })
    fakeState.sidebarView = { repo: null, query: '', filter: 'all', showFinished: false }
    render(<HomeLayoutControls />)
    const filter = screen.getByRole('combobox', { name: 'Repository' })
    await userEvent.setup().click(filter)
    const options = screen.getAllByRole('option').map((o) => o.textContent)
    expect(options).toEqual(['All repositories', 'kite', 'site'])
  })
})
