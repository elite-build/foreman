// @vitest-environment jsdom
// The workspace's bars: the side panel's strip holds only tabs, with the Changes source menu and refresh on the list's
// own first row; the chat strip holds only tabs, Open browser and New chat beside it; the panel's title says where the
// branch stands in nouns, never the button's verb; and the Open menu lists apps only (Copy path and Archive are the
// name menu's).
import './domShims'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceView } from '../src/renderer/src/components/WorkspaceView'
import type { GitStatus } from '../src/shared/types'
import { fakeApi, fakeState, resetFake } from './rendererStore'

const git = vi.hoisted(() => ({ status: null as GitStatus | null }))

vi.mock('../src/renderer/src/store', async () => {
  const base = (await import('./rendererStore')).storeModule as Record<string, unknown>
  const own: Record<string, unknown> = {
    activeSessionId: (s: { activeSession: Record<string, string> }, id: string) => s.activeSession[id],
    openSessions: (snapshot: { sessions: { workspaceId: string; closedAt?: string }[] }, id: string) => snapshot.sessions.filter((s) => s.workspaceId === id && !s.closedAt),
    timeAgo: () => 'now'
  }
  return new Proxy(base, { get: (target, name: string) => (name in own ? own[name] : target[name]), has: () => true })
})

vi.mock('../src/renderer/src/components/BottomPanel', () => ({ BottomPanel: () => null }))
vi.mock('../src/renderer/src/components/ChatView', () => ({ ChatView: () => null }))
vi.mock('../src/renderer/src/components/NoteBar', () => ({ NoteBar: () => null }))
vi.mock('../src/renderer/src/components/WorkspaceBrowser', () => ({ WorkspaceBrowser: () => null }))
// The list draws its first row with what the panel hands it.
vi.mock('../src/renderer/src/components/Changes', () => ({ ChangesList: ({ actions }: { actions?: ReactNode }) => <div data-testid="changes-head">0 of 3 viewed{actions}</div>, FileDiffView: () => null }))
vi.mock('../src/renderer/src/components/CommitsView', () => ({ CommitsView: () => null, CommitFileView: () => null }))
vi.mock('../src/renderer/src/components/DiffSourceMenu', () => ({ DiffSourceMenu: () => <button type="button">All changes</button> }))
vi.mock('../src/renderer/src/components/composer/AgentPicker', () => ({ AgentIcon: () => null }))
vi.mock('../src/renderer/src/components/agents/TerminalAgents', () => ({
  agentTabValue: () => '',
  showTerminalAgentTab: () => undefined,
  TerminalAgentBodies: () => null,
  TerminalAgentTabs: () => null,
  TerminalAgentLabel: () => null,
  useAgentTabs: () => ({ active: null }),
  useHasTerminalAgent: () => false
}))
vi.mock('../src/renderer/src/components/AutoReview', () => ({ AutoReviewBar: () => null, AutoReviewTabMark: () => null }))
vi.mock('../src/renderer/src/components/SetupHint', () => ({ SetupHint: () => null }))
vi.mock('../src/renderer/src/components/GitPanel', () => ({
  ChecksView: () => null,
  GitHeaderActions: () => <button type="button">Commit and push</button>,
  MergedStatus: () => null,
  PrStatus: ({ children }: { children: unknown }) => children,
  MergedProgress: () => null,
  useGitStatus: () => ({ status: git.status, refresh: async () => undefined })
}))
vi.mock('../src/renderer/src/components/FileViewer', () => ({ FileViewer: () => null }))
vi.mock('../src/renderer/src/components/FilesTree', () => ({ FilesTree: () => null }))
vi.mock('../src/renderer/src/components/ArchivedView', () => ({ ArchivedPanel: () => null }))
vi.mock('../src/renderer/src/components/HandOffDialogs', () => ({ TransferBanner: () => null }))
vi.mock('../src/renderer/src/components/OpenIn', async () => {
  const { MenuItem } = await import('../src/renderer/src/ui')
  return {
    AppIcon: () => null,
    DefaultAppMenu: () => null,
    OpenInMenuItems: () => <MenuItem onSelect={() => undefined}>Cursor</MenuItem>,
    openDefault: () => false,
    useDefaultLabel: () => ({ id: null, name: '' })
  }
})
vi.mock('../src/renderer/src/openIn', () => ({ refreshOpenInApps: async () => undefined }))
vi.mock('../src/renderer/src/components/cloud/CloudBits', () => ({ CloudBanner: () => null, CloudPill: () => null, CloudSub: () => null, cloudAction: () => undefined, useCloudStatusPoll: () => undefined, useWakeOnOpen: () => undefined }))

const original = fakeState.snapshot
const file = (path: string) => ({ path, status: 'modified', additions: 1, deletions: 1, hunks: [] })

function setUp() {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1320 })
  Object.assign(fakeState, {
    approvals: [],
    chats: {},
    activeSession: { w1: 's1' },
    browserTabs: {},
    unread: {},
    unreadSessions: {},
    rightPanelOpen: true,
    leftPanelOpen: true,
    narrowList: false,
    panelSheet: false,
    panelSheetOpen: false,
    bottomPanelOpen: false,
    workspaceFocus: {},
    tileZoom: null,
    fileRequest: null,
    chatRequest: null,
    checksPanelRequest: null,
    editorView: 'workspaces'
  })
  fakeState.snapshot = {
    ...original,
    workspaces: [{ id: 'w1', repoId: 'r1', name: 'lisbon', branch: 'fix-login-redirect', baseBranch: 'main', state: 'ready', path: '/w' }],
    sessions: [
      { id: 's1', workspaceId: 'w1', agent: 'claude', status: 'idle', queue: [], title: 'Rate limit the API' },
      { id: 's2', workspaceId: 'w1', agent: 'claude', status: 'idle', queue: [], title: 'Review' }
    ],
    settings: { ...original.settings, windowLayout: 'panes', terminalPlacement: 'panel-bottom', sidebarSide: 'left', sidePanelSide: 'right' }
  }
  fakeApi.getDiff = vi.fn(async () => ({ scope: 'all', files: [file('a.ts'), file('b.ts'), file('c.ts')] }))
}

const status = (over: Partial<GitStatus>): GitStatus => ({
  branch: 'fix-login-redirect',
  baseRef: 'origin/main',
  upstream: 'origin/fix-login-redirect',
  hasRemote: true,
  ahead: 0,
  behind: 0,
  aheadBase: 2,
  behindBase: 0,
  uncommitted: 0,
  conflicted: false,
  onBase: false,
  ghAvailable: true,
  primary: { action: null, label: '' },
  ...over
})

beforeEach(() => {
  resetFake()
  vi.clearAllMocks()
  git.status = null
})
afterEach(() => {
  cleanup()
  fakeState.snapshot = original
})

const sidePanel = () => document.querySelector<HTMLElement>('aside.side-panel')!
const panelTitle = () => sidePanel().querySelector('.panel-header .panel-status')?.textContent

describe('the side panel strip', () => {
  it('holds only tabs; the source menu and refresh are at the end of the Changes list’s first row', async () => {
    setUp()
    render(<WorkspaceView workspaceId="w1" hidden={false} />)
    const strip = within(sidePanel()).getByRole('tablist', { name: 'Side panel' })
    expect(Array.from(strip.querySelectorAll('button')).every((b) => b.getAttribute('role') === 'tab')).toBe(true)
    const head = await within(sidePanel()).findByTestId('changes-head')
    expect(within(head).getByRole('button', { name: 'All changes' })).toBeTruthy()
    expect(within(head).getByRole('button', { name: 'Refresh' })).toBeTruthy()
  })
})

describe('the chat strip', () => {
  it('holds only tabs; Open browser and New chat sit beside it, outside the tablist', () => {
    setUp()
    render(<WorkspaceView workspaceId="w1" hidden={false} />)
    const strip = screen.getByRole('tablist', { name: 'Chats' })
    expect(within(strip).getAllByRole('tab')).toHaveLength(2)
    expect(Array.from(strip.querySelectorAll('button')).every((b) => b.getAttribute('role') === 'tab' || b.closest('.ui-tab__actions'))).toBe(true)
    const newChat = screen.getByRole('button', { name: /^New chat/ })
    expect(strip.contains(newChat)).toBe(false)
    expect(strip.parentElement!.contains(newChat)).toBe(true)
    expect(strip.contains(screen.getByRole('button', { name: 'Open browser' }))).toBe(false)
  })
})

describe('the side panel’s title', () => {
  const says = (over: Partial<GitStatus>) => {
    git.status = status(over)
    setUp()
    render(<WorkspaceView workspaceId="w1" hidden={false} />)
    const words = panelTitle()
    cleanup()
    return words
  }

  it('says where the branch stands in nouns, never the button’s verb', () => {
    expect(says({ uncommitted: 3, hasRemote: false, upstream: undefined, primary: { action: 'commit-and-push', label: 'Commit changes' } })).toBe('3 not committed')
    expect(says({ uncommitted: 3, primary: { action: 'commit-and-push', label: 'Commit and push' } })).toBe('3 not committed')
    expect(says({ behind: 3, primary: { action: 'pull', label: '3 behind remote' } })).toBe('3 behind remote')
    expect(says({ ahead: 2, primary: { action: 'push', label: 'Unpushed commits' } })).toBe('2 not pushed')
    expect(says({ upstream: undefined, primary: { action: 'create-pr', label: 'Create PR' } })).toBe('2 not pushed')
    expect(says({ primary: { action: 'create-pr', label: 'Create PR' } })).toBe('No pull request')
    expect(says({ aheadBase: 0, primary: { action: null, label: 'No changes' } })).toBe('No changes')
  })

  it('is blank while git loads, rather than "Loading changes…"', () => {
    setUp()
    render(<WorkspaceView workspaceId="w1" hidden={false} />)
    expect(panelTitle()).toBe('')
  })
})

describe('the Open menu', () => {
  it('lists apps only: Copy path and Archive are in the menu the workspace’s name opens', async () => {
    const user = userEvent.setup()
    setUp()
    render(<WorkspaceView workspaceId="w1" hidden={false} />)
    await user.click(screen.getByRole('button', { name: 'More open options' }))
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual(['Cursor'])
  })
})
