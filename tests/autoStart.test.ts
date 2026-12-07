import { describe, expect, it } from 'vitest'
import { createT } from '../src/shared/i18n'
import { autoLoadout, decideAuto, type AutoInput } from '../src/shared/router/auto'
import type { ChatItem, Session } from '../src/shared/types'
import { AutoStart, type AutoChecksRun, type AutoStartDeps } from '../src/main/autoStart'

const MODELS = [
  { id: 'claude-fable-5-2', label: 'Fable 5.2', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
  { id: 'claude-opus-5-5[1m]', label: 'Opus 5.5', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' }
] as const

const base: AutoInput = { prompt: 'Fix the failing test in usageReport.test.ts', plain: true, hasChecks: true, checksApproved: true, haikuOffered: true }

describe('the Auto rule', () => {
  it('starts on Haiku only for a mechanical request that approved checks can judge', () => {
    expect(decideAuto(base)).toEqual({ pick: 'haiku', reason: 'checks-cover' })
    expect(decideAuto({ ...base, prompt: 'Rename chooseStartLoadout to pickStartLoadout everywhere' }).pick).toBe('haiku')
  })

  it('sends everything else to Opus and says why, most telling reason first', () => {
    expect(decideAuto({ ...base, plain: false })).toEqual({ pick: 'opus', reason: 'not-plain' })
    expect(decideAuto({ ...base, prompt: '  ' })).toEqual({ pick: 'opus', reason: 'not-plain' })
    expect(decideAuto({ ...base, prompt: 'Fix the login redirect bug' }).reason).toBe('risk')
    expect(decideAuto({ ...base, prompt: 'Add a migration for the new column' }).reason).toBe('risk')
    expect(decideAuto({ ...base, prompt: 'Improve the sidebar' }).reason).toBe('looks')
    expect(decideAuto({ ...base, prompt: 'Fix the sidebar layout bug' }).reason).toBe('looks')
    expect(decideAuto({ ...base, prompt: 'Corrige el error en el informe de uso' }).reason).toBe('unsure')
    expect(decideAuto({ ...base, hasChecks: false }).reason).toBe('no-checks')
    expect(decideAuto({ ...base, checksApproved: false }).reason).toBe('checks-unapproved')
    expect(decideAuto({ ...base, haikuOffered: false }).reason).toBe('no-haiku')
  })

  it('takes the models from the sign-in’s own list, at medium effort', () => {
    expect(autoLoadout(MODELS, 'opus')).toEqual({ agent: 'claude', model: 'claude-opus-5-5[1m]', effort: 'medium', fast: false })
    expect(autoLoadout(MODELS, 'haiku')?.model).toBe('claude-haiku-5-5')
    expect(autoLoadout(MODELS.slice(0, 2), 'haiku')).toBeUndefined()
  })
})

// ---- the takeover, with every effect injected ----

// `checkpoint: null` is a message with nothing saved before it (an explicit undefined would take the default).
function user(turnId: string, text = 'Fix the failing test', checkpoint: string | null = 'cp-1'): ChatItem {
  return { kind: 'user', id: `u-${turnId}`, turnId, text, at: '2026-12-07T10:00:00Z', ...(checkpoint ? { checkpoint } : {}) } as ChatItem
}

function setup(over: { session?: Partial<Session>; items?: ChatItem[]; checks?: AutoChecksRun; restoreFails?: boolean } = {}) {
  const session = {
    id: 's1',
    workspaceId: 'w1',
    status: 'idle',
    queue: [],
    lastTurn: { outcome: 'completed', turnId: 't1', endedAt: '2026-12-07T10:05:00Z' },
    auto: { pick: 'haiku', reason: 'checks-cover', takeover: 'watching' },
    ...over.session
  } as unknown as Session
  const log: string[] = []
  const notices: string[] = []
  const sent: string[] = []
  const deps: AutoStartDeps = {
    session: (id) => (id === 's1' ? session : undefined),
    models: () => MODELS.map((m) => ({ ...m, agent: 'claude' })) as never,
    checks: () => ({ configured: 1, unapproved: 0 }),
    runChecks: async () => {
      log.push('checks')
      return over.checks ?? { kind: 'failed', names: ['typecheck', 'test'] }
    },
    readChat: async () => over.items ?? [user('t1')],
    restore: async (_id, turnId) => {
      log.push(`restore:${turnId}`)
      if (over.restoreFails) throw new Error('nope')
    },
    setModel: async (_id, loadout) => void log.push(`model:${loadout.model}:${loadout.effort}`),
    send: async (_id, text) => void sent.push(text),
    notice: (_id, text) => void notices.push(text),
    t: () => createT('en'),
    save: () => void log.push('save'),
    changed: () => undefined
  }
  return { auto: new AutoStart(deps), session, log, notices, sent }
}

describe('Opus takes over when the checks fail after Haiku', () => {
  it('rolls back, moves to Opus and sends the original message again with what failed', async () => {
    const t = setup()
    await t.auto.turnEnded('s1', 'completed')
    expect(t.log).toEqual(['checks', 'save', 'restore:t1', 'model:claude-opus-5-5[1m]:medium'])
    expect(t.session.auto?.takeover).toBe('took-over')
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0]).toMatch(/^Fix the failing test\n\n/)
    expect(t.sent[0]).toContain('typecheck, test')
    expect(t.notices[0]).toMatch(/Checks failed after Haiku 5\.5.*typecheck, test.*Opus 5\.5/s)
  })

  it('happens once: a second turn end changes nothing', async () => {
    const t = setup()
    await t.auto.turnEnded('s1', 'completed')
    t.log.length = 0
    await t.auto.turnEnded('s1', 'completed')
    expect(t.log).toEqual([])
    expect(t.sent).toHaveLength(1)
  })

  it('does nothing when the checks pass', async () => {
    const t = setup({ checks: { kind: 'passed' } })
    await t.auto.turnEnded('s1', 'completed')
    expect(t.session.auto?.takeover).toBe('not-needed')
    expect(t.log).not.toContain('restore:t1')
    expect(t.sent).toEqual([])
  })

  it('does nothing when the checks can’t run, and never rolls back', async () => {
    const t = setup({ checks: { kind: 'unavailable' } })
    await t.auto.turnEnded('s1', 'completed')
    expect(t.session.auto?.takeover).toBe('skipped')
    expect(t.log).toEqual(['checks', 'save'])
  })

  it('leaves a turn that was stopped, cut or failed to the person', async () => {
    for (const outcome of ['cancelled', 'interrupted', 'error'] as const) {
      const t = setup()
      await t.auto.turnEnded('s1', outcome)
      expect(t.session.auto?.takeover).toBe('skipped')
      expect(t.log).not.toContain('checks')
    }
  })

  it('leaves a chat the person has already added to', async () => {
    const twoMessages = setup({ items: [user('t1'), user('t2', 'and also this', null)] })
    await twoMessages.auto.turnEnded('s1', 'completed')
    expect(twoMessages.session.auto?.takeover).toBe('skipped')
    expect(twoMessages.log).not.toContain('checks')

    const queued = setup({ session: { queue: [{ id: 'q' } as never] } })
    await queued.auto.turnEnded('s1', 'completed')
    expect(queued.session.auto?.takeover).toBe('skipped')
  })

  it('does not roll back when there is no checkpoint before the message', async () => {
    const t = setup({ items: [user('t1', 'Fix the failing test', null)] })
    await t.auto.turnEnded('s1', 'completed')
    expect(t.session.auto?.takeover).toBe('skipped')
    expect(t.log).toEqual(['save'])
  })

  it('says so and sends nothing when the rollback fails', async () => {
    const t = setup({ restoreFails: true })
    await t.auto.turnEnded('s1', 'completed')
    expect(t.session.auto?.takeover).toBe('took-over')
    expect(t.sent).toEqual([])
    expect(t.notices[0]).toMatch(/couldn’t roll the chat back/)
  })

  it('ignores chats Auto didn’t put on Haiku', async () => {
    const opus = setup({ session: { auto: { pick: 'opus', reason: 'looks' } } })
    await opus.auto.turnEnded('s1', 'completed')
    const plain = setup({ session: { auto: undefined } })
    await plain.auto.turnEnded('s1', 'completed')
    expect(opus.log).toEqual([])
    expect(plain.log).toEqual([])
  })

  it('stops when the person sends something while the checks run', async () => {
    let reads = 0
    const t = setup()
    const first = [user('t1')]
    const later = [user('t1'), user('t2', 'wait, also', null)]
    ;(t.auto as unknown as { deps: AutoStartDeps }).deps.readChat = async () => (++reads === 1 ? first : later)
    await t.auto.turnEnded('s1', 'completed')
    expect(t.session.auto?.takeover).toBe('skipped')
    expect(t.log).not.toContain('restore:t1')
    expect(t.sent).toEqual([])
  })
})

describe('Auto’s decision for a chat', () => {
  it('records Haiku with the takeover watching, or Opus with none', () => {
    const t = setup()
    const deps = (t.auto as unknown as { deps: AutoStartDeps }).deps
    expect(t.auto.decide('w1', 'Fix the failing test', true)?.auto).toEqual({ pick: 'haiku', reason: 'checks-cover', takeover: 'watching' })
    expect(t.auto.decide('w1', 'Improve the sidebar', true)?.auto).toEqual({ pick: 'opus', reason: 'looks' })
    deps.models = () => MODELS.slice(0, 1).map((m) => ({ ...m, agent: 'claude' })) as never
    expect(t.auto.decide('w1', 'Fix the failing test', true)).toBeUndefined()
  })

  it('announces in the person’s language, with both model names', () => {
    const t = setup()
    const haiku = t.auto.decide('w1', 'Fix the failing test', true)!
    t.auto.announce('s1', haiku)
    const opus = t.auto.decide('w1', 'Improve the sidebar', true)!
    t.auto.announce('s1', opus)
    expect(t.notices[0]).toBe('Auto chose Haiku 5.5: your checks cover this, so a miss is caught. If they fail, Opus 5.5 takes over.')
    expect(t.notices[1]).toMatch(/^Auto chose Opus 5\.5: the request is judged by how it looks/)
  })
})
