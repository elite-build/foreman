// @vitest-environment jsdom
// The paused chat's card offers "Continue with <agent>…" after the same agent's accounts, for agents that are signed in and
// have room, and opens the Continue dialog on that agent (never moving the chat itself). The dialog ticks the unfinished
// message as the task and lists the attachments it carries and the ones it can't.
import './domShims'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PausedCard } from '../src/renderer/src/components/LimitResume'
import { SecondOpinionDialog } from '../src/renderer/src/components/SecondOpinionDialog'
import { modelInfo } from '../src/shared/agents'
import type { AccountLimits } from '../src/shared/limits'
import type { ChatItem, HandOffPreview, Session } from '../src/shared/types'
import { fakeApi, fakeState, resetFake, storeModule } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)
vi.mock('../src/renderer/src/components/composer/AgentPicker', () => ({
  AgentIcon: () => null,
  ModelChooser: () => <div>chooser</div>,
  modelName: (model: { label: string }) => model.label
}))

const NOW = Date.parse('2026-12-23T12:00:00Z')
const min = (n: number) => new Date(NOW + n * 60_000).toISOString()
const spy = (name: string) => storeModule[name] as ReturnType<typeof vi.fn>
const codexRoom: AccountLimits = { agent: 'codex', windows: [{ kind: 'session', usedPercent: 30, state: 'ok', resetsAt: min(200) }], updatedAt: min(-1) }
const workRoom: AccountLimits = { agent: 'claude', instance: 'ai-work', windows: [{ kind: 'session', usedPercent: 22, state: 'ok', resetsAt: min(277) }], updatedAt: min(-1) }

beforeEach(() => {
  resetFake()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  spy('openHandOffDialog').mockClear()
  // Claude and Codex both installed and signed in; nothing else installed.
  fakeApi.agentStatus = vi.fn(async (agent: string) => ({ agent, installed: agent === 'claude' || agent === 'codex', ready: agent === 'claude' || agent === 'codex', method: 'account' }))
  fakeState.snapshot.settings.agentInstances = [{ id: 'ai-work', agent: 'claude', label: 'Work', auth: 'cli' }]
  fakeState.snapshot.settings.loadouts = []
  fakeState.snapshot.limits = [workRoom, codexRoom]
  fakeState.snapshot.workspaces = [{ id: 'w1', name: 'ws' }]
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const session = (patch: Partial<Session> = {}): Session =>
  ({ id: 's1', workspaceId: 'w1', agent: 'claude', model: 'm', fastMode: false, planMode: false, status: 'idle', queue: [], createdAt: min(-100), lastTurn: { outcome: 'limit', turnId: 't1', endedAt: min(-1), resetAt: min(112) }, ...patch }) as Session
const end: Extract<ChatItem, { kind: 'turn-end' }> = { kind: 'turn-end', id: 'e1', turnId: 't1', outcome: 'error', limit: { resetAt: min(112), source: 'five_hour', from: 'event' } }

describe('the paused card’s other agents', () => {
  it('offers Continue with Codex after the same agent’s account, and opens the Continue dialog on it', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    render(<PausedCard item={end} session={session()} canAct />)
    const codex = await screen.findByRole('button', { name: 'Continue with Codex…' })
    const names = within(screen.getByRole('status')).getAllByRole('button').map((b) => b.textContent)
    expect(names.slice(0, 3)).toEqual(['Resume now', 'Continue on account Work', 'Continue with Codex…'])
    // Never the agent that is at its limit.
    expect(screen.queryByRole('button', { name: /Continue with Claude/ })).toBeNull()
    await user.click(codex)
    expect(spy('openHandOffDialog')).toHaveBeenCalledWith({ sourceId: 's1', kind: 'continue', model: expect.objectContaining({ agent: 'codex', fast: false }) })
    // Opening the dialog moves nothing.
    expect(fakeApi.startHandOff).toBeUndefined()
    expect(fakeApi.continueOnAccount).toBeUndefined()
  })

  it('offers no agent whose account is at its limit too, nor one that isn’t signed in', async () => {
    fakeState.snapshot.limits = [workRoom, { ...codexRoom, windows: [{ kind: 'session', usedPercent: 100, state: 'blocked', resetsAt: min(200) }] }]
    const { unmount } = render(<PausedCard item={end} session={session()} canAct />)
    await waitFor(() => expect(fakeApi.agentStatus).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: /Continue with/ })).toBeNull()
    unmount()
    fakeState.snapshot.limits = [workRoom, codexRoom]
    // Codex installed but signed out.
    fakeApi.agentStatus = vi.fn(async (agent: string) => ({ agent, installed: agent === 'claude' || agent === 'codex', ready: agent === 'claude' }))
    render(<PausedCard item={end} session={session()} canAct />)
    await waitFor(() => expect(fakeApi.agentStatus).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByRole('button', { name: /Continue with/ })).toBeNull())
  })

  it('asks an agent judged by being installed for its own status, and offers it only when that says installed', async () => {
    // The picker's shared answer for these says installed; their own statuses differ.
    fakeState.installedAgents = { opencode: true }
    fakeApi.agentStatus = vi.fn(async (agent: string) => ({ agent, installed: agent !== 'antigravity', ready: agent !== 'antigravity' }))
    try {
      render(<PausedCard item={end} session={session()} canAct />)
      expect(await screen.findByRole('button', { name: 'Continue with OpenCode…' })).toBeTruthy()
      await waitFor(() => expect(fakeApi.agentStatus).toHaveBeenCalledWith('antigravity'))
      expect(screen.queryByRole('button', { name: /Continue with Antigravity/ })).toBeNull()
    } finally {
      fakeState.installedAgents = {}
    }
  })

  it('offers none for a run’s turn, or when the chat can’t act', () => {
    const resume = { turnId: 't1', resetAt: min(112), at: min(113), source: 'five_hour', from: 'event' as const, text: 'Continue where you left off.', armedAt: min(-1), auto: true as const }
    const { unmount } = render(<PausedCard item={end} session={session({ limitResume: { ...resume, unattended: { occurrenceId: 'o1' } } })} canAct />)
    expect(screen.queryByRole('button', { name: /Continue with/ })).toBeNull()
    unmount()
    render(<PausedCard item={end} session={session()} canAct={false} />)
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('the Continue dialog from a paused chat', () => {
  const codex = { agent: 'codex' as const, model: 'gpt-6.1-sol', fast: false }
  const preview: HandOffPreview = {
    kind: 'continue',
    sourceId: 's1',
    tasks: [
      { turnId: 't0', label: 'First thing', bytes: 11, hash: 'h0' },
      {
        turnId: 't1',
        label: 'Make the button match the mock',
        bytes: 30,
        hash: 'h1',
        files: [
          { name: 'mock.png', kind: 'image', bytes: 2048 },
          { name: 'old.png', kind: 'image', notCarried: 'missing' }
        ]
      }
    ],
    defaultTaskTurnId: 't1',
    message: 'The previous agent hit a usage limit before it finished this task. Continue from this context:',
    model: { agent: 'claude', model: 'claude-opus-5-5', fast: false },
    stoppedAtLimit: true
  }

  beforeEach(() => {
    fakeState.snapshot.sessions = [session()]
    storeModule.openSessions = () => []
    fakeApi.prepareHandOff = vi.fn(async () => preview)
    fakeApi.startHandOff = vi.fn(async () => ({ session: { id: 's2' } }))
  })

  it('starts on the chosen agent with the unfinished message ticked, listing what is carried and what isn’t', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    render(<SecondOpinionDialog sourceId="s1" kind="continue" model={codex} />)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(modelInfo('codex', 'gpt-6.1-sol').label)).toBeTruthy()
    expect((within(dialog).getByRole('checkbox', { name: 'Task:' }) as HTMLInputElement).checked).toBe(true)
    expect(within(dialog).getByText('Its attachment goes too: mock.png (2.0 KB)')).toBeTruthy()
    // The one that can't go is named with why, in words and a tag, not dropped.
    expect(within(dialog).getByText('Not carried')).toBeTruthy()
    expect(within(dialog).getByText(/old\.png: the file is gone from the workspace\./)).toBeTruthy()
    expect(within(dialog).getByText(/stopped at a usage limit/)).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: /Start/ }))
    await waitFor(() => expect(fakeApi.startHandOff).toHaveBeenCalled())
    expect(fakeApi.startHandOff.mock.calls[0][1]).toMatchObject({ kind: 'continue', model: codex, taskTurnId: 't1', expect: { task: 'h1' } })
  })

  it('drops the file list when the task isn’t sent', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    render(<SecondOpinionDialog sourceId="s1" kind="continue" model={codex} />)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByTestId('handoff-files')).toBeTruthy()
    await user.click(within(dialog).getByRole('checkbox', { name: 'Task:' }))
    expect(within(dialog).queryByTestId('handoff-files')).toBeNull()
  })
})
