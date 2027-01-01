// @vitest-environment jsdom
// Spaces in the window (docs/ai-employees.md §3 and §10): the rail's switcher always there (Personal until an
// organization exists), + under it opening Add to Foreman (a repository, or an organization) and New organization… in the
// sidebar's New list, the New organization dialog (one
// name and the repositories to bring, the one in view ticked; its memory repository is never shown), and Settings →
// Spaces, where the memory is linked to GitHub.
import './domShims'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Organization } from '../src/shared/organizations'
import type { RepoIcon } from '../src/shared/types'
import { SpaceTiles } from '../src/renderer/src/components/spaces/SpaceTiles'
import { CreateOrganizationDialog } from '../src/renderer/src/components/spaces/CreateOrganizationDialog'
import { AddToForemanDialog, CloneRepoDialog, QuickStartDialog } from '../src/renderer/src/components/AddRepository'
import { NewList } from '../src/renderer/src/components/Overlays'
import { SpacesPage } from '../src/renderer/src/components/settings/SpacesPage'
import { fakeApi, fakeState, resetFake, storeModule } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)
// What waits in each space (the shared needs-you count), set per test.
const waits = vi.hoisted(() => new Map<string | null, number>())
vi.mock('../src/renderer/src/needsYou', async (original) => ({ ...(await original<object>()), useNeedsYou: () => ({ items: [], triaged: [], counts: { bySpace: waits } }) }))

const spy = (name: string) => storeModule[name] as ReturnType<typeof vi.fn>
const original = fakeState.snapshot
const PARENT = 'C:\\code'

const repo = (id: string, spaceId?: string, icon?: RepoIcon) => ({ id, name: id, rootPath: `${PARENT}\\${id}`, defaultBranch: 'main', ...(spaceId ? { spaceId } : {}), ...(icon ? { icon } : {}) })
const org = (id: string, name: string, memoryRepoId?: string): Organization => ({ id, name, ...(memoryRepoId ? { memoryRepoId } : {}), createdAt: '2026-11-05T00:00:00.000Z' })

function setSnapshot(organizations: Organization[], repos = [repo('blog'), repo('dotfiles'), repo('site', 'o1'), repo('foreman-memory', 'o1')]) {
  fakeState.snapshot = {
    ...original,
    repos,
    organizations,
    workspaces: [
      { id: 'w1', repoId: 'blog', state: 'ready' },
      { id: 'w2', repoId: 'blog', state: 'ready' },
      { id: 'w3', repoId: 'blog', state: 'archived' }
    ],
    recentRepos: [],
    homeDir: 'C:\\Users\\me',
    settings: { ...original.settings, cloneDirectory: PARENT }
  }
}

beforeEach(() => {
  resetFake()
  for (const name of ['setSpace', 'openCreateOrganization', 'openSettingsPage']) spy(name).mockReset()
  fakeState.space = null
  fakeState.sidebarView = { repo: null }
  waits.clear()
})
afterEach(() => {
  cleanup()
  fakeState.snapshot = original
  delete fakeState.space
  delete fakeState.sidebarView
})

describe('the rail’s space switcher', () => {
  const switcher = (name: string | RegExp) => screen.getByRole('button', { name })

  it('is there before any organization exists: Personal, and + for a new organization', async () => {
    const user = userEvent.setup()
    setSnapshot([], [repo('blog'), repo('dotfiles')])
    render(<SpaceTiles />)
    expect(switcher('Space: Personal').getAttribute('aria-haspopup')).toBe('menu')
    // Its name is in the switcher as well, for the eye.
    expect(screen.getByRole('navigation', { name: 'Spaces' }).textContent).toContain('Personal')
    await user.click(screen.getByRole('button', { name: 'Add a repository or organization' }))
    expect(spy('openAddRepoDialog')).toHaveBeenCalledWith('add')
  })

  it('shows only the shown space, and opens every space, with Add and Manage spaces', async () => {
    const user = userEvent.setup()
    setSnapshot([org('o1', 'Foreman', 'foreman-memory'), org('o2', 'XYZ')])
    fakeState.space = 'o1'
    render(<SpaceTiles />)
    // The others are not on the rail: only the switcher names the shown one, and the memory repository is never named.
    const rail = screen.getByRole('navigation', { name: 'Spaces' })
    expect(rail.textContent).not.toContain('XYZ')
    expect(rail.textContent).not.toContain('memory')
    expect(document.querySelectorAll('.rail-space-card')).toHaveLength(1)
    // An organization shows its initial, never a repository's icon (even a repository of the same name).
    expect(switcher('Space: Foreman').querySelector('.rail-switch-face .rail-initial')?.textContent).toBe('F')
    await user.click(switcher('Space: Foreman'))
    const menu = await screen.findByRole('menu', { name: 'Spaces' })
    const spaces = within(menu).getAllByRole('menuitemradio')
    expect(spaces.map((i) => [i.querySelector('.ui-menu__label')?.textContent, i.getAttribute('aria-checked')])).toEqual([
      ['Personal', 'false'],
      ['Foreman', 'true'],
      ['XYZ', 'false']
    ])
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Add a repository or organization', 'Manage spaces…'])
    await user.click(spaces[2])
    expect(spy('setSpace')).toHaveBeenCalledWith('o2')
  })

  it('does not lend an organization the icon of its repository of the same name', () => {
    setSnapshot([org('o1', 'Foreman')], [repo('foreman', 'o1', { kind: 'emoji', value: '🛠' })])
    fakeState.space = 'o1'
    render(<SpaceTiles />)
    const face = switcher('Space: Foreman').querySelector('.rail-switch-face') as HTMLElement
    expect(face.querySelector('.rail-initial')?.textContent).toBe('F')
    expect(face.textContent).not.toContain('🛠')
  })

  it('says what waits in the other spaces, on the switcher and in its menu', async () => {
    const user = userEvent.setup()
    setSnapshot([org('o1', 'Foreman'), org('o2', 'XYZ')])
    fakeState.space = 'o1'
    waits.set('o1', 5)
    waits.set('o2', 2)
    waits.set(null, 1)
    render(<SpaceTiles />)
    // The shown space's own count is on its repositories; the switcher carries the other spaces'.
    const trigger = switcher(/^Space: Foreman · /)
    expect(trigger.textContent).toContain('3')
    await user.click(trigger)
    const menu = await screen.findByRole('menu', { name: 'Spaces' })
    expect(within(menu).getByRole('menuitemradio', { name: /XYZ/ }).textContent).toContain('2')
    expect(within(menu).getByRole('menuitemradio', { name: /Personal/ }).textContent).toContain('1')
  })

  it('offers Manage spaces on an organization’s switcher by right-click, never its memory', async () => {
    setSnapshot([org('o1', 'Foreman', 'foreman-memory')])
    fakeState.space = 'o1'
    render(<SpaceTiles />)
    switcher('Space: Foreman').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 10, clientY: 10 }))
    await waitFor(() => expect(screen.getByRole('menu', { name: 'Foreman' })).toBeTruthy())
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Manage spaces…'])
    screen.getByRole('menuitem', { name: 'Manage spaces…' }).click()
    expect(spy('openSettingsPage')).toHaveBeenCalledWith({ section: 'spaces' })
  })

  it('shows the organization chosen, and Personal when it is gone', () => {
    setSnapshot([org('o1', 'Foreman')])
    fakeState.space = 'o1'
    const { unmount } = render(<SpaceTiles />)
    expect(switcher('Space: Foreman')).toBeTruthy()
    unmount()
    fakeState.space = 'gone'
    render(<SpaceTiles />)
    expect(switcher('Space: Personal')).toBeTruthy()
  })

  it('holds the modes and repositories in the shown space’s card, switcher first', () => {
    setSnapshot([org('o1', 'Foreman'), org('o2', 'XYZ')])
    fakeState.space = 'o1'
    render(<SpaceTiles modes={['team', 'channels', 'work']} />)
    const card = screen.getByRole('button', { name: 'Team' }).closest('.rail-space-card') as HTMLElement
    expect(card).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Space: Foreman' })).toBeTruthy()
    expect(within(card).queryByRole('button', { name: /XYZ/ })).toBeNull()
    expect(document.querySelectorAll('.rail-space-card')).toHaveLength(1)
  })

  describe('the Factory tile', () => {
    afterEach(() => {
      delete fakeState.factory
    })

    it('stands alone in Personal, picks the mode from the keyboard, and shows what needs you', async () => {
      const user = userEvent.setup()
      setSnapshot([])
      fakeState.factory = { enabled: true, apps: [], needsYou: 2 }
      const onPickMode = vi.fn()
      render(<SpaceTiles modes={['factory', 'work']} mode="work" onPickMode={onPickMode} />)
      expect(screen.queryByRole('button', { name: 'Team' })).toBeNull()
      const tile = screen.getByRole('button', { name: 'Factory · 2 need you' })
      expect(tile.textContent).toContain('2')
      tile.focus()
      await user.keyboard('{Enter}')
      expect(onPickMode).toHaveBeenCalledWith('factory')
    })

    it('sits next to Channels in an organization, marked current when picked', () => {
      setSnapshot([org('o1', 'Foreman')])
      fakeState.space = 'o1'
      render(<SpaceTiles modes={['team', 'channels', 'factory', 'work']} mode="factory" />)
      const tile = screen.getByRole('button', { name: 'Factory' })
      expect(tile.getAttribute('aria-current')).toBe('page')
      expect(screen.getByRole('button', { name: 'Channels' }).getAttribute('aria-current')).toBeNull()
    })

    it('is not there while Flows is off (the modes leave it out)', () => {
      setSnapshot([])
      render(<SpaceTiles modes={['work']} />)
      expect(screen.queryByRole('button', { name: /Factory/ })).toBeNull()
    })
  })
})

describe('the sidebar’s New list', () => {
  it('offers New organization…, before any organization exists too', async () => {
    setSnapshot([])
    const user = userEvent.setup()
    render(<NewList />)
    const make = screen.getByRole('option', { name: /New organization…/ })
    expect(make.textContent).toContain('Repositories you work on with others, with AI employees and a memory they share')
    await user.click(make)
    expect(spy('openCreateOrganization')).toHaveBeenCalledWith(true)
  })
})

describe('New organization', () => {
  const create = () => screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement
  const next = () => screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement

  it('starts with you and Priya, both always', async () => {
    const user = userEvent.setup()
    setSnapshot([])
    fakeApi.createOrganization = vi.fn(async () => org('new', 'FRLK'))
    render(<CreateOrganizationDialog />)
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'FRLK')
    await user.click(next())
    const team = await screen.findByRole('group', { name: 'Your team' })
    for (const who of [/You/, /Priya/]) {
      const box = within(team).getByRole('checkbox', { name: who }) as HTMLInputElement
      expect(box.checked && box.disabled).toBe(true)
    }
    expect(within(team).getByText('2 members')).toBeTruthy()
    expect(within(team).getByText('Priya proposes employees as projects need them. Each one waits for your approval.')).toBeTruthy()
    expect(screen.getByText('Create approves Priya’s fixed definition on this computer.')).toBeTruthy()
    await user.click(create())
    await waitFor(() => expect(fakeApi.createOrganization).toHaveBeenCalled())
    expect((fakeApi.createOrganization as ReturnType<typeof vi.fn>).mock.calls[0][0]).not.toHaveProperty('team')
  })

  it('adds employees from the job chips: each joins the team, its count and the footer, and comes with Create', async () => {
    const user = userEvent.setup()
    setSnapshot([])
    fakeApi.createOrganization = vi.fn(async () => org('new', 'Acme'))
    render(<CreateOrganizationDialog />)
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Acme')
    await user.click(next())
    const team = await screen.findByRole('group', { name: 'Your team' })
    const chips = within(team).getByRole('group', { name: 'Add' })
    expect(within(chips).getAllByRole('button')).toHaveLength(15)
    const chip = (name: string) => within(chips).getByRole('button', { name })
    expect(chip('Software engineer').getAttribute('aria-pressed')).toBe('false')
    await user.click(chip('Software engineer'))
    await user.click(chip('UX designer'))
    expect(chip('Software engineer').getAttribute('aria-pressed')).toBe('true')
    expect((within(team).getByRole('checkbox', { name: /Ravi/ }) as HTMLInputElement).checked).toBe(true)
    expect(within(team).getByRole('checkbox', { name: /Uma/ })).toBeTruthy()
    expect(within(team).getByText('4 members')).toBeTruthy()
    expect(screen.getByText('Create approves Priya, Ravi, and Uma on this computer.')).toBeTruthy()
    // Unticking a row takes them out again, and their chip with it.
    await user.click(within(team).getByRole('checkbox', { name: /Ravi/ }))
    expect(within(team).queryByRole('checkbox', { name: /Ravi/ })).toBeNull()
    expect(chip('Software engineer').getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText('Create approves Priya and Uma on this computer.')).toBeTruthy()
    await user.click(create())
    await waitFor(() => expect(fakeApi.createOrganization).toHaveBeenCalled())
    expect((fakeApi.createOrganization as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({ name: 'Acme', templates: ['ux-designer'] })
  })

  it('takes two steps: name, repositories and folder, then People; Back keeps everything, and there is no Compare jobs', async () => {
    const user = userEvent.setup()
    setSnapshot([])
    fakeApi.createOrganization = vi.fn(async () => org('new', 'Acme'))
    render(<CreateOrganizationDialog />)
    const dialog = await screen.findByRole('dialog', { name: 'New organization' })
    // Step 1: the name, Bring in and the folder; the people wait for step 2, and Next needs a name.
    expect(within(dialog).getByText('Step 1 of 2')).toBeTruthy()
    expect(within(dialog).getByText('Next: who works there')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Your team' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Create' })).toBeNull()
    expect(next().disabled).toBe(true)
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Acme')
    await user.click(screen.getByRole('checkbox', { name: /blog/ }))
    await user.click(screen.getByRole('checkbox', { name: 'Keep its repositories in one folder' }))
    // Enter in the name goes on to People, with focus on its first job chip.
    await user.click(screen.getByRole('textbox', { name: 'Name' }))
    await user.keyboard('{Enter}')
    expect(within(dialog).getByText('Step 2 of 2')).toBeTruthy()
    expect(within(dialog).getByText('Who works in Acme. You can add people later on its Team page.')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Software engineer' }))
    // The chips' hover cards say what each job does, so there is no second view to compare them in.
    expect(screen.queryByRole('button', { name: /Compare jobs/ })).toBeNull()
    expect(within(dialog).queryByText(/Staff employee/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Software engineer' }))
    // Back: everything typed and ticked is still there, the name in focus.
    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Acme')
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name' }))
    expect((screen.getByRole('checkbox', { name: /blog/ }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('textbox', { name: 'Location' }) as HTMLInputElement).value).toBe(`${PARENT}\\acme`)
    await user.click(next())
    expect(screen.getByRole('button', { name: 'Software engineer' }).getAttribute('aria-pressed')).toBe('true')
    // Ctrl+Enter creates, with what both steps hold.
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() =>
      expect(fakeApi.createOrganization).toHaveBeenCalledWith({ name: 'Acme', memory: { kind: 'auto', parentDir: `${PARENT}\\acme` }, repoIds: ['blog'], folder: `${PARENT}\\acme`, templates: ['software-engineer'] })
    )
  })

  it('says so when its program manager couldn’t be made', async () => {
    const user = userEvent.setup()
    setSnapshot([])
    fakeApi.createOrganization = vi.fn(async () => ({ ...org('new', 'Solo'), teamProblem: 'git refused' }))
    render(<CreateOrganizationDialog />)
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Solo')
    await user.click(next())
    await user.click(create())
    await waitFor(() => expect(storeModule.showToast).toHaveBeenCalledWith('The organization was made, but its program manager wasn’t: git refused'))
  })

  it('needs only a name, and never shows its memory repository: main makes it beside the others', async () => {
    const user = userEvent.setup()
    setSnapshot([], [repo('blog'), repo('dotfiles')])
    fakeApi.createOrganization = vi.fn(async () => org('new', 'Foreman'))
    render(<CreateOrganizationDialog />)
    const dialog = await screen.findByRole('dialog', { name: 'New organization' })
    expect(next().disabled).toBe(true)
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Foreman')
    // Nothing about memory to read or decide: no line, no More options, no name or folder for it.
    expect(dialog.textContent).not.toMatch(/foreman-memory|memory repository/i)
    expect(screen.queryByRole('button', { name: 'More options' })).toBeNull()
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Repository name' })).toBeNull()
    await user.click(next())
    expect(dialog.textContent).not.toMatch(/foreman-memory|memory repository/i)
    await user.click(create())
    await waitFor(() => expect(fakeApi.createOrganization).toHaveBeenCalledWith({ name: 'Foreman', memory: { kind: 'auto', parentDir: PARENT }, repoIds: [] }))
    await waitFor(() => expect(spy('setSpace')).toHaveBeenCalledWith('new', { home: true }))
    expect(spy('openCreateOrganization')).toHaveBeenCalledWith(false)
  })

  it('ticks the repository in view, and brings the ones ticked', async () => {
    const user = userEvent.setup()
    setSnapshot([])
    fakeState.sidebarView = { repo: 'dotfiles' }
    fakeApi.createOrganization = vi.fn(async () => org('new', 'Acme'))
    render(<CreateOrganizationDialog />)
    const bring = await screen.findByRole('group', { name: 'Bring in' })
    expect((within(bring).getByRole('checkbox', { name: /dotfiles/ }) as HTMLInputElement).checked).toBe(true)
    expect((within(bring).getByRole('checkbox', { name: /blog/ }) as HTMLInputElement).checked).toBe(false)
    expect(within(bring).getByText('2 workspaces')).toBeTruthy()
    await user.click(within(bring).getByRole('checkbox', { name: /blog/ }))
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Acme')
    await user.click(next())
    await user.click(create())
    await waitFor(() => expect(fakeApi.createOrganization).toHaveBeenCalledWith({ name: 'Acme', memory: { kind: 'auto', parentDir: PARENT }, repoIds: ['blog', 'dotfiles'] }))
  })

  it('keeps its repositories in one folder when asked: named after it, its memory repository made there unseen', async () => {
    const user = userEvent.setup()
    setSnapshot([])
    fakeApi.createOrganization = vi.fn(async () => org('new', 'Acme'))
    render(<CreateOrganizationDialog />)
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Acme')
    const together = screen.getByRole('checkbox', { name: 'Keep its repositories in one folder' })
    expect((together as HTMLInputElement).checked).toBe(false)
    expect(together.getAttribute('aria-describedby')).toBeTruthy()
    expect(screen.getByText('Repositories you clone for Acme go in a folder of their own.')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Location' })).toBeNull()
    await user.click(together)
    expect((screen.getByRole('textbox', { name: 'Location' }) as HTMLInputElement).value).toBe(`${PARENT}\\acme`)
    await user.click(next())
    await user.click(create())
    await waitFor(() => expect(fakeApi.createOrganization).toHaveBeenCalledWith({ name: 'Acme', memory: { kind: 'auto', parentDir: `${PARENT}\\acme` }, repoIds: [], folder: `${PARENT}\\acme` }))
  })

  it('names the folder <name>-org when a repository already is <name>', async () => {
    const user = userEvent.setup()
    setSnapshot([])
    fakeApi.createOrganization = vi.fn(async () => org('new', 'Blog'))
    render(<CreateOrganizationDialog />)
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Blog')
    await user.click(screen.getByRole('checkbox', { name: 'Keep its repositories in one folder' }))
    const location = screen.getByRole('textbox', { name: 'Location' }) as HTMLInputElement
    expect(location.value).toBe(`${PARENT}\\blog-org`)
    await user.click(next())
    await user.click(create())
    await waitFor(() => expect(fakeApi.createOrganization).toHaveBeenCalledWith({ name: 'Blog', memory: { kind: 'auto', parentDir: `${PARENT}\\blog-org` }, repoIds: [], folder: `${PARENT}\\blog-org` }))
  })

  it('refuses a name another organization has', async () => {
    const user = userEvent.setup()
    setSnapshot([org('o1', 'Foreman', 'foreman-memory')])
    render(<CreateOrganizationDialog />)
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'foreman')
    expect(screen.getByText('There is already an organization with this name.')).toBeTruthy()
    expect(next().disabled).toBe(true)
    await user.type(screen.getByRole('textbox', { name: 'Name' }), ' two')
    expect(next().disabled).toBe(false)
  })

  it('shows a refusal as an alert', async () => {
    const user = userEvent.setup()
    setSnapshot([])
    fakeApi.createOrganization = vi.fn(async () => Promise.reject(new Error('There is already an organization with this name.')))
    render(<CreateOrganizationDialog />)
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Acme')
    await user.click(next())
    await user.click(create())
    await waitFor(() => expect(fakeApi.createOrganization).toHaveBeenCalledWith({ name: 'Acme', memory: { kind: 'auto', parentDir: PARENT }, repoIds: [] }))
    expect((await screen.findByRole('alert')).textContent).toContain('There is already an organization')
    expect(spy('setSpace')).not.toHaveBeenCalled()
  })
})

describe('the Spaces page', () => {
  it('shows a card per space with its memory and code repositories, never the memory repository, and moves one', async () => {
    const user = userEvent.setup()
    setSnapshot([org('o1', 'Foreman', 'foreman-memory'), org('o2', 'XYZ')])
    fakeApi.moveRepoToSpace = vi.fn(async () => undefined)
    render(<SpacesPage />)
    const personal = screen.getByRole('region', { name: 'Personal' })
    expect(within(personal).getByText('Personal has no memory repository.')).toBeTruthy()
    expect(within(personal).getAllByRole('listitem').map((li) => li.querySelector('.space-repo-name')?.textContent)).toEqual(['blog', 'dotfiles'])
    const foreman = screen.getByRole('region', { name: 'Foreman' })
    // Its memory says where it is kept; the memory repository's name and folder are nowhere.
    expect(within(foreman).getAllByRole('listitem').map((li) => li.querySelector('.space-repo-name')?.textContent)).toEqual(['site'])
    expect(within(foreman).getByText('Private to this computer. Link it to GitHub to keep a copy there.')).toBeTruthy()
    expect(foreman.textContent).not.toContain('foreman-memory')
    expect(within(foreman).getByRole('button', { name: 'Open memory' })).toBeTruthy()
    const xyz = screen.getByRole('region', { name: 'XYZ' })
    expect(within(xyz).getByText('No memory yet. AI employees need one.')).toBeTruthy()

    await user.click(within(personal).getByRole('button', { name: 'Actions for blog' }))
    const items = screen.getAllByRole('menuitemradio')
    expect(items.map((i) => [i.textContent, i.getAttribute('aria-checked')])).toEqual([
      ['Personal', 'true'],
      ['Foreman', 'false'],
      ['XYZ', 'false']
    ])
    await user.click(items[2])
    await waitFor(() => expect(fakeApi.moveRepoToSpace).toHaveBeenCalledWith('blog', 'o2'))
  })

  it('deletes an organization after saying its repositories go back to Personal', async () => {
    const user = userEvent.setup()
    setSnapshot([org('o1', 'Foreman', 'foreman-memory')])
    fakeApi.deleteOrganization = vi.fn(async () => undefined)
    render(<SpacesPage />)
    await user.click(within(screen.getByRole('region', { name: 'Foreman' })).getByRole('button', { name: 'Delete…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Delete Foreman?' })
    expect(dialog.textContent).toContain('Its 2 repositories, the memory repository too, move back to Personal')
    await user.click(within(dialog).getByRole('button', { name: 'Delete organization' }))
    await waitFor(() => expect(fakeApi.deleteOrganization).toHaveBeenCalledWith('o1'))
  })
})

describe('the Spaces page: an organization’s memory', () => {
  it('sets up memory for an organization that has none, unnamed, beside its repositories', async () => {
    const user = userEvent.setup()
    setSnapshot([org('o2', 'XYZ'), { ...org('o3', 'Acme'), folder: 'C:\\orgs\\acme' }])
    fakeApi.setOrganizationMemory = vi.fn(async () => org('o2', 'XYZ', 'xyz-memory'))
    render(<SpacesPage />)
    await user.click(within(screen.getByRole('region', { name: 'XYZ' })).getByRole('button', { name: 'Set up memory' }))
    await waitFor(() => expect(fakeApi.setOrganizationMemory).toHaveBeenCalledWith('o2', { kind: 'auto', parentDir: PARENT }))
    // An organization with a folder of its own keeps its memory there.
    await user.click(within(screen.getByRole('region', { name: 'Acme' })).getByRole('button', { name: 'Set up memory' }))
    await waitFor(() => expect(fakeApi.setOrganizationMemory).toHaveBeenCalledWith('o3', { kind: 'auto', parentDir: 'C:\\orgs\\acme' }))
  })

  it('links it to a new private GitHub repository named after the organization, or to a URL', async () => {
    const user = userEvent.setup()
    setSnapshot([org('o1', 'Foreman', 'foreman-memory')])
    fakeApi.githubAccounts = vi.fn(async () => [])
    fakeApi.linkOrganizationMemory = vi.fn(async () => org('o1', 'Foreman', 'foreman-memory'))
    render(<SpacesPage />)
    await user.click(within(screen.getByRole('region', { name: 'Foreman' })).getByRole('button', { name: 'Link to GitHub…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Link Foreman’s memory to GitHub' })
    expect(dialog.textContent).toContain('Keep the repository private.')
    expect((within(dialog).getByRole('radio', { name: /Create a private repository/ }) as HTMLInputElement).checked).toBe(true)
    expect((within(dialog).getByRole('textbox', { name: 'Repository name' }) as HTMLInputElement).value).toBe('foreman-memory')
    await user.click(within(dialog).getByRole('button', { name: 'Link' }))
    await waitFor(() => expect(fakeApi.linkOrganizationMemory).toHaveBeenCalledWith('o1', { kind: 'create', name: 'foreman-memory', account: undefined }))
    expect(storeModule.showToast).toHaveBeenCalledWith('Foreman’s memory is linked.')

    await user.click(within(screen.getByRole('region', { name: 'Foreman' })).getByRole('button', { name: 'Link to GitHub…' }))
    const again = await screen.findByRole('dialog', { name: 'Link Foreman’s memory to GitHub' })
    await user.click(within(again).getByRole('radio', { name: /Use a repository you have/ }))
    const link = within(again).getByRole('button', { name: 'Link' }) as HTMLButtonElement
    expect(link.disabled).toBe(true)
    await user.type(within(again).getByRole('textbox', { name: 'Repository URL' }), 'https://github.com/me/memory.git')
    await user.click(link)
    await waitFor(() => expect(fakeApi.linkOrganizationMemory).toHaveBeenLastCalledWith('o1', { kind: 'existing', remoteUrl: 'https://github.com/me/memory.git', account: undefined }))
  })

  it('keeps a refused link open, saying why', async () => {
    const user = userEvent.setup()
    setSnapshot([org('o1', 'Foreman', 'foreman-memory')])
    fakeApi.githubAccounts = vi.fn(async () => [])
    fakeApi.linkOrganizationMemory = vi.fn(async () => Promise.reject(new Error('The remote repository has commits the memory repository doesn’t.')))
    render(<SpacesPage />)
    await user.click(within(screen.getByRole('region', { name: 'Foreman' })).getByRole('button', { name: 'Link to GitHub…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Link Foreman’s memory to GitHub' })
    await user.click(within(dialog).getByRole('button', { name: 'Link' }))
    expect((await within(dialog).findByRole('alert')).textContent).toContain('has commits the memory repository doesn’t')
  })

  it('says where a linked memory is pushed, the last push or why it failed, and pushes or unlinks', async () => {
    const user = userEvent.setup()
    const linked: Organization = { ...org('o1', 'Foreman', 'foreman-memory'), memoryLink: { remoteUrl: 'https://github.com/me/foreman-memory', pushedAt: '2026-11-18T10:00:00.000Z', error: 'Authentication failed' } }
    setSnapshot([linked])
    fakeApi.pushOrganizationMemory = vi.fn(async () => linked)
    fakeApi.unlinkOrganizationMemory = vi.fn(async () => org('o1', 'Foreman', 'foreman-memory'))
    render(<SpacesPage />)
    const card = screen.getByRole('region', { name: 'Foreman' })
    expect(within(card).getByText('Pushed to https://github.com/me/foreman-memory after each change.')).toBeTruthy()
    expect(within(card).getByText(/^Last pushed /)).toBeTruthy()
    expect(within(card).getByRole('alert').textContent).toBe('The last push failed: Authentication failed')
    expect(within(card).queryByRole('button', { name: 'Link to GitHub…' })).toBeNull()
    await user.click(within(card).getByRole('button', { name: 'Push now' }))
    await waitFor(() => expect(fakeApi.pushOrganizationMemory).toHaveBeenCalledWith('o1'))
    expect(storeModule.showToast).toHaveBeenCalledWith('Memory pushed.')
    await user.click(within(card).getByRole('button', { name: 'Unlink' }))
    await waitFor(() => expect(fakeApi.unlinkOrganizationMemory).toHaveBeenCalledWith('o1'))
  })
})

describe('Add to Foreman, the rail’s +', () => {
  it('has a repository on the left (the space it joins, the three ways, recent folders) and an organization on the right', async () => {
    const user = userEvent.setup()
    setSnapshot([org('o1', 'Foreman', 'foreman-memory')])
    fakeState.snapshot.recentRepos = ['C:\\old\\one', 'C:\\old\\two']
    fakeState.snapshot.homeDir = 'C:\\old'
    fakeState.space = null
    render(<AddToForemanDialog />)
    expect(screen.getByRole('dialog', { name: 'Add to Foreman' })).toBeTruthy()
    expect(screen.getByRole('radiogroup', { name: 'Add to' })).toBeTruthy()
    // Picking Foreman, then a way: the dialog closes, Foreman is shown, and the way runs.
    await user.click(screen.getByRole('radio', { name: 'Foreman' }))
    await user.click(screen.getByRole('button', { name: /Open a folder/ }))
    expect(spy('openAddRepoDialog')).toHaveBeenLastCalledWith(null)
    expect(spy('setSpace')).toHaveBeenCalledWith('o1', { home: false })
    expect(spy('addRepository')).toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '~\\one' }))
    expect(spy('openRecentRepo')).toHaveBeenLastCalledWith('C:\\old\\one')
  })

  it('makes an organization from its right column', async () => {
    const user = userEvent.setup()
    setSnapshot([])
    render(<AddToForemanDialog />)
    expect(screen.getByRole('button', { name: 'New organization…' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'New organization…' }))
    expect(spy('openAddRepoDialog')).toHaveBeenCalledWith(null)
    expect(spy('openCreateOrganization')).toHaveBeenCalledWith(true)
  })
})

describe('Quick start and Clone while an organization with a folder of its own is showing', () => {
  const FOLDER = 'C:\\orgs\\foreman'
  const withFolder = (): Organization => ({ ...org('o1', 'Foreman', 'foreman-memory'), folder: FOLDER })

  it('start in its folder, say so, and make the repository in it', async () => {
    const user = userEvent.setup()
    setSnapshot([withFolder()])
    fakeState.space = 'o1'
    render(<QuickStartDialog />)
    const location = screen.getByRole('textbox', { name: 'Location' }) as HTMLInputElement
    expect(location.value).toBe(FOLDER)
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'site')
    expect(screen.getByText(`Creates ${FOLDER}/site, in Foreman`)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /Create project/ }))
    await waitFor(() => expect(spy('quickStartRepository')).toHaveBeenCalledWith(FOLDER, 'site', 'o1', undefined))
  })

  it('use the clone location, in Personal, for an organization without one', () => {
    setSnapshot([org('o1', 'Foreman', 'foreman-memory')])
    fakeState.space = 'o1'
    render(<CloneRepoDialog />)
    expect((screen.getByRole('textbox', { name: 'Location' }) as HTMLInputElement).value).toBe(PARENT)
  })
})
