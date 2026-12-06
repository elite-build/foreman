// @vitest-environment jsdom
// The composer's model picker: agents in a list on the left, the chosen agent's models on the right. A model of the
// chat's own agent switches at once; a model of another agent, in a chat with messages, opens "Continue here or open a
// new chat" under its row while effort and Fast stay where they are.
import '../domShims'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentPicker } from '../../src/renderer/src/components/composer/AgentPicker'
import { setModelCatalog } from '../../src/shared/agents'
import type { Session } from '../../src/shared/types'
import { fakeApi, fakeState, resetFake } from '../rendererStore'

vi.mock('../../src/renderer/src/store', async () => (await import('../rendererStore')).storeModule)

const session = (over: Partial<Session> = {}): Session =>
  ({ id: 's1', workspaceId: 'w1', agent: 'claude', model: 'm1', agentSessionId: 'conv', fastMode: false, planMode: false, status: 'idle', queue: [], ...over }) as Session

const original = fakeState.snapshot
beforeEach(() => {
  resetFake()
  fakeApi.updateSession = vi.fn(async () => {})
  fakeState.snapshot = { ...original, platform: 'win32', workspaces: [{ id: 'w1', repoId: 'r1', name: 'lisbon', state: 'ready' }] }
  setModelCatalog({
    claude: [
      { id: 'm1', label: 'Model 1', agent: 'claude', efforts: [], supportsFast: false },
      { id: 'm2', label: 'Model 2', agent: 'claude', efforts: [], supportsFast: false }
    ],
    codex: [{ id: 'c1', label: 'Codex 1', agent: 'codex', efforts: [], supportsFast: false }]
  } as never)
  fakeState.snapshot.catalog = { agents: { claude: { fetchedAt: 'now' }, codex: { fetchedAt: 'now' } }, outputStyles: [] }
})
afterEach(() => {
  cleanup()
  setModelCatalog({})
  fakeState.snapshot = original
})

const agentsList = () => screen.getByRole('group', { name: 'Agents' })
const models = () => screen.getByRole('group', { name: 'Models of Claude Code' })

describe('the picker’s columns', () => {
  it('opens on the chat’s agent, says what now, and switches a model of that agent at once', async () => {
    const user = userEvent.setup()
    render(<AgentPicker session={session()} hasHistory open onOpenChange={() => undefined} />)
    expect(screen.getByText('Model 1', { selector: 'b' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Models of Claude Code' })).toBeTruthy()
    expect(screen.getByText('Switches right away.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /Model 2/ }))
    expect(fakeApi.updateSession).toHaveBeenCalledWith('s1', expect.objectContaining({ agent: 'claude', model: 'm2' }))
  })

  it('shows another agent’s models without changing the chat, and asks under the row when the chat has messages', async () => {
    const user = userEvent.setup()
    render(<AgentPicker session={session()} hasHistory open onOpenChange={() => undefined} />)
    await user.click(within(agentsList()).getByRole('button', { name: /Codex/ }))
    expect(fakeApi.updateSession).not.toHaveBeenCalled()
    expect(screen.getByRole('group', { name: 'Models of Codex' })).toBeTruthy()
    expect(screen.getByText('Another agent: asks first.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /Codex 1/ }))
    const choice = screen.getByRole('group', { name: 'Continue here or open a new chat' })
    // Under its row, in the models column, with effort and Fast still shown.
    expect(screen.getByRole('group', { name: 'Models of Codex' }).contains(choice)).toBe(true)
    expect(screen.getByRole('switch', { name: 'Fast' })).toBeTruthy()
    expect(fakeApi.updateSession).not.toHaveBeenCalled()
    await user.click(within(choice).getByRole('button', { name: /Continue this chat with/ }))
    expect(fakeApi.updateSession).toHaveBeenCalledWith('s1', expect.objectContaining({ agent: 'codex', model: 'c1' }))
  })

  it('switches at once to another agent in a chat without messages', async () => {
    const user = userEvent.setup()
    render(<AgentPicker session={session({ agentSessionId: undefined })} hasHistory={false} open onOpenChange={() => undefined} />)
    await user.click(within(agentsList()).getByRole('button', { name: /Codex/ }))
    expect(screen.getByText('Switches right away.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /Codex 1/ }))
    expect(fakeApi.updateSession).toHaveBeenCalledWith('s1', expect.objectContaining({ agent: 'codex', model: 'c1' }))
  })

  it('searches every agent in one list under each agent’s heading', async () => {
    const user = userEvent.setup()
    render(<AgentPicker session={session()} hasHistory open onOpenChange={() => undefined} />)
    await user.type(screen.getByRole('textbox', { name: 'Search models' }), 'model')
    expect(screen.queryByRole('group', { name: 'Agents' })).toBeNull()
    expect(within(screen.getByRole('group', { name: 'Claude Code' })).getAllByRole('button')).toHaveLength(2)
    await user.clear(screen.getByRole('textbox', { name: 'Search models' }))
    await user.type(screen.getByRole('textbox', { name: 'Search models' }), 'codex')
    const codex = screen.getByRole('group', { name: 'Codex' })
    expect(within(codex).getByRole('button', { name: /Codex 1/ })).toBeTruthy()
    expect(within(codex).getByText('· Another agent: asks first.')).toBeTruthy()
  })

  it('moves between the columns with the arrow keys', async () => {
    const user = userEvent.setup()
    render(<AgentPicker session={session()} hasHistory open onOpenChange={() => undefined} />)
    within(agentsList()).getByRole('button', { name: /Claude Code/ }).focus()
    await user.keyboard('{ArrowRight}')
    expect(document.activeElement).toBe(within(models()).getByRole('button', { name: /Model 1/ }))
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(within(models()).getByRole('button', { name: /Model 2/ }))
    await user.keyboard('{ArrowLeft}')
    expect(document.activeElement).toBe(within(agentsList()).getByRole('button', { name: /Claude Code/ }))
  })
})
