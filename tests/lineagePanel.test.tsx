// @vitest-environment jsdom
// The workspace's Lineage tab: the lens switch reads the lineage through another lens, the outline opens the turn or the
// checks it stands for and says what each entry is recorded from or needs, the gaps are listed, and "Make a flow from
// this…" shows the draft read-only with what it leaves out, saves it as a personal flow or copies it.
import './domShims'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { LineagePanel } from '../src/renderer/src/components/LineagePanel'
import { lineageGraph, lineageOutline, type WorkspaceLineage } from '../src/shared/lineage'
import { flowMermaid } from '../src/shared/flowGraph'
import { REVIEW_MESSAGE } from '../src/shared/handOff'
import type { Session, Workspace } from '../src/shared/types'
import { fakeApi, fakeState, resetFake, storeModule } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)

const mermaid = vi.hoisted(() => ({ sources: [] as string[] }))
vi.mock('../src/renderer/src/components/mermaidRender', () => ({
  readThemeTokens: () => ({ tokens: {}, dark: false }),
  cachedRender: () => undefined,
  renderMermaid: async (source: string) => {
    mermaid.sources.push(source)
    const title = /accTitle: (.*)/.exec(source)?.[1] ?? ''
    return { ok: true, svg: `<svg><title>${title}</title><g></g></svg>` }
  },
  svgElement: (svg: string) => {
    const template = document.createElement('template')
    template.innerHTML = svg
    return template.content.querySelector('svg')
  }
}))

const ws: Workspace = { id: 'w1', repoId: 'r1', name: 'lisbon', branch: 'fix', baseBranch: 'main', portBase: 50000, state: 'ready', createdAt: '2026-11-05T10:00:00.000Z', checks: { running: false, results: [{ name: 'test', command: 'npm test', status: 'passed', startedAt: '2026-11-05T10:10:00.000Z', logPath: '', fingerprint: { tree: '', command: '', source: 'local' } }] } }
const tab = (id: string, title: string): Session => ({ id, workspaceId: 'w1', agent: 'claude', model: 'claude-opus-5-5', fastMode: false, planMode: false, status: 'idle', queue: [], title, createdAt: '2026-11-05T10:00:00.000Z' }) as Session

/** What main answers for a lens: the real graph of a small history. */
function lineageFor(lens: 'run' | 'context' | 'memory' | 'data'): WorkspaceLineage {
  const graph = lineageGraph(
    {
      workspace: ws,
      sessions: [tab('s1', 'Login bug'), tab('s2', 'Code review')],
      chats: new Map([
        ['s1', [{ kind: 'user', id: 'user:t1', turnId: 't1', text: 'Fix it', at: '2026-11-05T10:00:00.000Z' }, { kind: 'turn-end', id: 'e1', turnId: 't1', outcome: 'completed', durationMs: 60_000 }]],
        ['s2', [{ kind: 'user', id: 'user:r1', turnId: 'r1', text: REVIEW_MESSAGE, at: '2026-11-05T10:05:00.000Z' }]]
      ])
    },
    lens
  )
  return { graph, outline: lineageOutline(graph), mermaid: flowMermaid(graph), gaps: graph.gaps }
}

const DRAFT = { toml: 'name = "From lisbon"\n\n[start]\nstep = "turn-1"\n\n[steps.turn-1]\nkind = "turn"\nprompt = "{{task}}"\n', leftOut: [{ kind: 'fork' as const, count: 2 }] }

const original = fakeState.snapshot
beforeEach(() => {
  resetFake()
  mermaid.sources = []
  for (const name of ['openTurn', 'showChecksPanel', 'showToast']) (storeModule[name] as Mock).mockClear()
  fakeState.snapshot = { ...original, settings: { ...original.settings, flows: true }, workspaces: [ws], sessions: [tab('s1', 'Login bug'), tab('s2', 'Code review')] }
  fakeApi.workspaceLineage = vi.fn(async (_id: string, lens: 'run' | 'context' | 'memory' | 'data') => lineageFor(lens))
  fakeApi.lineageFlowDraft = vi.fn(async () => DRAFT)
  fakeApi.savePersonalFlow = vi.fn(async () => ({ flow: { id: 'flow-9', name: 'From lisbon' } }))
})
afterEach(() => {
  cleanup()
  fakeState.snapshot = original
})

describe('the Lineage tab', () => {
  it('opens the record of what the next agent received from a switch edge, in the same dialog as the chat’s notice', async () => {
    const user = userEvent.setup()
    const handOff = { turnId: 'b1', from: { agent: 'claude' as const, model: 'claude-opus-5-5' }, to: { agent: 'codex' as const, model: 'gpt-6.1-sol' }, strategy: 'prompt-full' as const, budgetTokens: 16_000, usedTokens: 900, full: ['a1'], condensed: [], omitted: [], turns: [{ id: 'a1', n: 1, agent: 'claude' as const, request: 'Fix it', tokens: 900 }] }
    const graph = lineageGraph({ workspace: ws, sessions: [tab('s1', 'Login bug')], chats: new Map([['s1', [
      { kind: 'user', id: 'user:a1', turnId: 'a1', text: 'Fix it', at: '2026-11-05T10:00:00.000Z' }, { kind: 'turn-end', id: 'e1', turnId: 'a1', outcome: 'completed', durationMs: 60_000 },
      { kind: 'notice', id: 'sw', level: 'info', text: 'Switched', switched: { from: 'claude', to: 'codex', model: 'gpt-6.1-sol', carried: 'history', handOff } },
      { kind: 'user', id: 'user:b1', turnId: 'b1', text: 'Now test it', at: '2026-11-05T10:05:00.000Z' }, { kind: 'turn-end', id: 'e2', turnId: 'b1', outcome: 'completed', durationMs: 60_000 }
    ]]]) }, 'run')
    fakeApi.workspaceLineage = vi.fn(async () => ({ graph, outline: lineageOutline(graph), mermaid: flowMermaid(graph), gaps: graph.gaps }))
    render(<LineagePanel workspaceId="w1" />)
    const outline = await screen.findByRole('list', { name: 'What happened, in order' })
    await user.click(within(outline).getByRole('button', { name: /^What Codex received/ }))
    const dialog = await screen.findByRole('dialog', { name: 'What Codex received' })
    expect(within(dialog).getByText('prompt-full')).toBeTruthy()
    // Closing it leaves the tab as it was.
    await user.click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1)!)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('lists the outline with its tags in words, opens what an entry stands for, and says in words what wasn’t recorded', async () => {
    const user = userEvent.setup()
    render(<LineagePanel workspaceId="w1" />)
    const outline = await screen.findByRole('list', { name: 'What happened, in order' })
    expect(fakeApi.workspaceLineage).toHaveBeenCalledWith('w1', 'run')
    const review = within(outline).getByRole('button', { name: /^Code review · T1/ })
    expect(review.textContent).toContain('handed off (review) from Login bug · T1 (inferred)')
    // The tags say what was recorded or wasn't, never the field it is stored in.
    expect(review.textContent).toContain('Hand-off source not recorded')
    expect(review.textContent).not.toMatch(/Session\.|ChatItem\.|needs:|recorded:/)
    expect(within(outline).getAllByText('Turn recorded').length).toBeGreaterThan(0)
    expect(outline.querySelector('.ui-tag--mono')).toBeNull()
    await user.click(review)
    expect(storeModule.openTurn).toHaveBeenCalledWith('w1', 's2', 'r1')
    await user.click(within(outline).getByRole('button', { name: /^checks · 1 of 1 passed/ }))
    expect(storeModule.showChecksPanel).toHaveBeenCalledWith('w1')
    // The records this history lacks, in plain words.
    expect(screen.getByText('What wasn’t recorded')).toBeTruthy()
    expect(screen.getByText('Where each handed-off chat came from')).toBeTruthy()
    expect(document.body.textContent).not.toContain('Session.handedOffFrom')
  })

  it('shows a preview card, not the graph, that opens the graph full screen, where a node opens what it stands for', async () => {
    const user = userEvent.setup()
    render(<LineagePanel workspaceId="w1" />)
    await screen.findByRole('list', { name: 'What happened, in order' })
    // A side panel can't hold the lineage's chats side by side: the outline is its equivalent.
    expect(screen.queryByRole('group', { name: 'lisbon · Run' })).toBeNull()
    const card = screen.getByRole('button', { name: /^Open graph/ })
    expect(card.textContent).toMatch(/\d+ turns? and a check run/)
    await user.click(card)
    const dialog = await screen.findByRole('dialog', { name: 'lisbon · Run' })
    const graph = within(dialog).getByRole('group', { name: 'lisbon · Run' })
    // Chat names are sentences: in the UI font, wrapping.
    expect(graph.closest<HTMLElement>('.ui-graph')!.dataset.titleFont).toBe('text')
    // How the steps connect, in words, for a screen reader.
    expect(within(dialog).getByRole('list', { name: 'How the steps connect' })).toBeTruthy()
    await user.click(within(graph).getByRole('button', { name: /^Code review · T1/ }))
    expect(storeModule.openTurn).toHaveBeenCalledWith('w1', 's2', 'r1')
    // What it opens is behind the dialog, so the dialog closes.
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('the lens switch reads the lineage through another lens', async () => {
    const user = userEvent.setup()
    render(<LineagePanel workspaceId="w1" />)
    await screen.findByRole('list', { name: 'What happened, in order' })
    await user.click(screen.getByRole('radio', { name: 'Data' }))
    await waitFor(() => expect(fakeApi.workspaceLineage).toHaveBeenLastCalledWith('w1', 'data'))
    await user.click(await screen.findByRole('button', { name: /^Open graph/ }))
    expect(await screen.findByRole('dialog', { name: 'lisbon · Data' })).toBeTruthy()
  })

  it('Make a flow from this… opens the draft in the flow studio with what it leaves out, saving nothing', async () => {
    const user = userEvent.setup()
    render(<LineagePanel workspaceId="w1" />)
    await user.click(await screen.findByRole('button', { name: 'Make a flow from this…' }))
    await waitFor(() => expect(storeModule.openFlowDraft).toHaveBeenCalledWith({ toml: DRAFT.toml, notes: expect.arrayContaining(['2 forks of chats (a flow doesn’t fork a tab)']) }))
    expect(fakeApi.savePersonalFlow).not.toHaveBeenCalled()
  })
})
