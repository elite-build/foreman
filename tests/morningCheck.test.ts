// The program manager's morning check (shared/morningCheck.ts, main/morningCheck.ts, docs/ai-employees.md §15): what
// it finds in a project from what Foreman keeps (stuck parts, failing or stale pull requests, what waits for the
// person), a quiet morning that posts nothing, its setting with defaults and edits, and when the clock runs it.
import { describe, expect, it, vi } from 'vitest'
import type { ForemanDb } from '../src/main/db'
import { MorningCheckService, type MorningCheckHost } from '../src/main/morningCheck'
import type { PersistedState } from '../src/main/store'
import type { EmployeeSummary } from '../src/shared/employees'
import type { EmployeeQuestion, EmployeeRun } from '../src/shared/employeeWork'
import { morningFindings, morningPatch, morningTrigger, morningView, parseMorningChecks, type MorningContext } from '../src/shared/morningCheck'
import type { Project } from '../src/shared/projects'
import { nextFire } from '../src/shared/employeeTriggers'

const NOW = Date.parse('2026-12-23T09:00:00.000Z')
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString()

function project(patch: Partial<Project> = {}): Project {
  return {
    id: 'p1', orgId: 'o1', slug: 'dark-mode', title: 'Dark mode', requirement: 'Dark mode', repoId: 'site', pmId: 'e-pri1', phase: 'working', plans: [], replans: 0,
    parts: { build: { state: 'running', round: 1, taskId: 't-build' } },
    steps: [{ kind: 'part', partId: 'build', round: 1, taskId: 't-build', employeeId: 'e-rav1', state: 'running', startedAt: ago(15) }],
    artifacts: {}, waits: [], decisions: [], notes: [], createdAt: ago(48), updatedAt: ago(1), workspaceId: 'ws-1', ...patch
  }
}
const run = (patch: Partial<EmployeeRun> = {}): EmployeeRun => ({ id: 'r1', taskId: 't-build', employeeId: 'e-rav1', orgId: 'o1', attempt: 1, state: 'running', started: true, turnIds: [], workspaceId: 'ws-1', sessionId: 's1', createdAt: ago(15), updatedAt: ago(15), ...patch }) as EmployeeRun
const ctx = (patch: Partial<MorningContext> = {}): MorningContext => ({ now: NOW, runs: [run()], questions: [], ...patch })
const facts = (patch: object = {}) => ({ readAt: ago(1), provider: 'github' as const, checks: 'passed' as const, checksPassed: 6, checksTotal: 6, requiredOnly: false, review: 'unknown' as const, mergeable: 'yes' as const, draft: false, ...patch })

describe('the morning check: what it finds', () => {
  it('a part running with nothing new for many hours is stuck, with its run to open; its failed last run is said', () => {
    expect(morningFindings(project(), ctx())).toEqual([{ kind: 'stuck', partId: 'build', employeeId: 'e-rav1', hours: 15, workspaceId: 'ws-1', sessionId: 's1' }])
    expect(morningFindings(project(), ctx({ runs: [run({ state: 'failed', endedAt: ago(14), updatedAt: ago(14) })] }))[0]).toMatchObject({ kind: 'stuck', hours: 14, failed: true })
    // Recent work, or a question waiting for the person, isn't stuck.
    expect(morningFindings(project(), ctx({ runs: [run({ updatedAt: ago(2) })] }))).toEqual([])
    const asked = { id: 'q1', taskId: 't-build', employeeId: 'e-rav1', state: 'open', askedAt: ago(0.5) } as EmployeeQuestion
    expect(morningFindings(project(), ctx({ questions: [asked] }))).toEqual([])
  })

  it('a part that couldn’t finish is said once, as in Needs you already', () => {
    const p = project({ parts: { build: { state: 'stuck', round: 1 } }, steps: [{ ...project().steps[0], state: 'stuck', endedAt: ago(10) }], waits: [{ id: 'w1', kind: 'stuck', partId: 'build', since: ago(10) }] })
    expect(morningFindings(p, ctx())).toEqual([{ kind: 'stuck', partId: 'build', employeeId: 'e-rav1', hours: 10, failed: true, waiting: true, workspaceId: 'ws-1', sessionId: 's1' }])
  })

  it('a failing pull request, saying when its publisher follows it; a conflict; a stale one', () => {
    const quiet = project({ parts: {}, steps: [] })
    const pr = (f: object) => ({ number: 42, state: 'OPEN', url: 'u', facts: facts(f) })
    expect(morningFindings(quiet, ctx({ pr: pr({ checks: 'failing', checksFailing: 2 }) }))).toEqual([{ kind: 'ci', number: 42, url: 'u', failing: 2 }])
    const following = { workspaceId: 'ws-1', employeeId: 'e-rav1', number: 42, url: 'u', state: 'following' as const, rounds: 1, seen: [], log: [{ at: ago(3), kind: 'round' as const, round: 1, checks: ['lint'] }] }
    expect(morningFindings({ ...quiet, follow: following }, ctx({ pr: pr({ checks: 'failing' }) }))).toEqual([{ kind: 'ci', number: 42, url: 'u', failing: 1, checks: ['lint'], following: { employeeId: 'e-rav1', round: 1 } }])
    expect(morningFindings(quiet, ctx({ pr: pr({ mergeable: 'conflicts' }) }))).toEqual([{ kind: 'ci', number: 42, url: 'u', failing: 0, conflict: true }])
    // Green, and nothing has happened in the project for 4 days (it was made 2 days ago: not stale yet).
    expect(morningFindings(quiet, ctx({ pr: pr({}) }))).toEqual([])
    expect(morningFindings({ ...quiet, createdAt: ago(96) }, ctx({ pr: pr({}) }))).toEqual([{ kind: 'stale-pr', number: 42, url: 'u', days: 4 }])
    // Merged, or read with an error: nothing.
    expect(morningFindings(quiet, ctx({ pr: { ...pr({ checks: 'failing' }), state: 'MERGED' } }))).toEqual([])
    expect(morningFindings(quiet, ctx({ pr: pr({ checks: 'failing', unreadable: true }) }))).toEqual([])
  })

  it('what waits for the person, once it has waited an hour: the plan, a gate, her questions, an employee’s question', () => {
    const p = project({ parts: {}, steps: [], waits: [{ id: 'w1', kind: 'gate', partId: 'design', since: ago(15) }, { id: 'w2', kind: 'plan', since: ago(0.2) }] })
    const q = { id: 'q1', taskId: 't-x', employeeId: 'e-uma1', state: 'open', askedAt: ago(3) } as EmployeeQuestion
    expect(morningFindings(p, ctx({ questions: [q] }))).toEqual([
      { kind: 'waiting', wait: 'gate', since: ago(15), partId: 'design' },
      { kind: 'waiting', wait: 'question', since: ago(3), employeeId: 'e-uma1' }
    ])
  })

  it('a quiet morning, a closed or an archived project: nothing', () => {
    expect(morningFindings(project({ parts: {}, steps: [] }), ctx())).toEqual([])
    expect(morningFindings(project({ phase: 'closed' }), ctx())).toEqual([])
    expect(morningFindings(project({ archivedAt: ago(1) }), ctx())).toEqual([])
  })
})

describe('the morning check: its setting', () => {
  it('is on at 09:00 on weekdays in the zone first read, until changed; a change is checked', () => {
    expect(morningView(undefined, 'Europe/London')).toEqual({ off: false, time: '09:00', days: [1, 2, 3, 4, 5], zone: 'Europe/London' })
    expect(morningView({ off: true, time: '07:30', days: [6, 1], zone: 'Asia/Kolkata' }, 'UTC')).toMatchObject({ off: true, time: '07:30', days: [1, 6], zone: 'Asia/Kolkata' })
    expect(() => morningPatch({ time: '9am' })).toThrow('HH:MM')
    expect(() => morningPatch({ days: [] })).toThrow('at least one day')
    expect(morningPatch({ off: false, days: [5, 1, 1] })).toEqual({ off: false, days: [1, 5] })
    expect(parseMorningChecks({ o1: { off: true, time: 'x', days: [9], last: { at: 'a', findings: 2, channels: 1, skipped: 'nope' } }, o2: 'junk' })).toEqual({ o1: { off: true, last: { at: 'a', findings: 2, channels: 1 } } })
  })

  it('plans the next morning in its zone, on its days', () => {
    const trigger = morningTrigger(morningView({ zone: 'Asia/Kolkata' }, 'UTC'))
    // Wednesday 23 December 2026, 10:00 in Kolkata: the next is Thursday 09:00 there (03:30 UTC).
    expect(new Date(nextFire(trigger, Date.parse('2026-12-23T04:30:00.000Z'))!).toISOString()).toBe('2026-12-24T03:30:00.000Z')
    // Friday after 09:00: Monday.
    expect(new Date(nextFire(trigger, Date.parse('2026-12-25T04:00:00.000Z'))!).toISOString()).toBe('2026-12-28T03:30:00.000Z')
  })
})

describe('the morning check: on the clock', () => {
  function rig(projects: Project[] = [project()], pmState: EmployeeSummary['state'] = 'active') {
    const state = { organizations: [{ id: 'o1', name: 'Acme', memoryRepoId: 'mem', programManagerId: 'e-pri1', createdAt: ago(100) }, { id: 'o2', name: 'No PM', createdAt: ago(100) }], workspaces: [] } as unknown as PersistedState
    const posts: { projectId: string; findings: number }[] = []
    const host: MorningCheckHost = {
      state: () => state,
      db: () => ({ projects: () => projects, employeeRuns: () => [run()], employeeQuestions: () => [] }) as unknown as ForemanDb,
      roster: async () => [{ id: 'e-pri1', state: pmState } as EmployeeSummary],
      post: async (projectId, post) => void posts.push({ projectId, findings: post.findings.length }),
      zone: () => 'UTC',
      flush: vi.fn(),
      changed: vi.fn()
    }
    return { service: new MorningCheckService(host), state, posts }
  }
  const at = (iso: string) => Date.parse(iso)

  it('is on for an organization made before it, plans its first morning, posts where there is something, and says so', async () => {
    const { service, state, posts } = rig([project(), project({ id: 'p2', parts: {}, steps: [] })])
    await service.tick(at('2026-12-23T08:00:00.000Z'))
    expect(state.morningChecks?.o1).toMatchObject({ zone: 'UTC', nextAt: '2026-12-23T09:00:00.000Z' })
    expect(state.morningChecks?.o2).toBeUndefined()
    expect(service.view()).toEqual({ o1: { off: false, time: '09:00', days: [1, 2, 3, 4, 5], zone: 'UTC', nextAt: '2026-12-23T09:00:00.000Z' } })
    await service.tick(at('2026-12-23T09:00:30.000Z'))
    // One post, in the channel with something; the quiet one gets none.
    expect(posts).toEqual([{ projectId: 'p1', findings: 1 }])
    expect(state.morningChecks?.o1).toMatchObject({ nextAt: '2026-12-24T09:00:00.000Z', last: { at: '2026-12-23T09:00:30.000Z', findings: 1, channels: 1 } })
    // Not twice the same morning.
    await service.tick(at('2026-12-23T09:01:30.000Z'))
    expect(posts).toHaveLength(1)
  })

  it('posts once a day: moving its time later the same day, or a restart before the save, doesn’t post again', async () => {
    const { service, state, posts } = rig()
    await service.tick(at('2026-12-23T08:00:00.000Z'))
    await service.tick(at('2026-12-23T09:00:30.000Z'))
    expect(posts).toHaveLength(1)
    expect(state.morningChecks?.o1?.postedDay).toBe('2026-12-23')
    service.set('o1', { time: '10:15' })
    await service.tick(at('2026-12-23T09:30:00.000Z'))
    await service.tick(at('2026-12-23T10:16:00.000Z'))
    expect(posts).toHaveLength(1)
    // The next morning posts.
    service.set('o1', { time: '09:00' })
    await service.tick(at('2026-12-24T08:00:00.000Z'))
    await service.tick(at('2026-12-24T09:00:30.000Z'))
    expect(posts).toHaveLength(2)
    // It is marked and flushed before the post goes out.
    const order: string[] = []
    const r = rig()
    ;(r.service as unknown as { host: MorningCheckHost }).host.flush = () => void order.push(`flush:${r.state.morningChecks?.o1?.postedDay ?? ''}`)
    ;(r.service as unknown as { host: MorningCheckHost }).host.post = async () => void order.push('post')
    await r.service.tick(at('2026-12-23T08:00:00.000Z'))
    await r.service.tick(at('2026-12-23T09:00:30.000Z'))
    expect(order.indexOf('flush:2026-12-23')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('flush:2026-12-23')).toBeLessThan(order.indexOf('post'))
  })

  it('skips a morning the computer slept through, and one where she is paused', async () => {
    const slept = rig()
    await slept.service.tick(at('2026-12-23T08:00:00.000Z'))
    await slept.service.tick(at('2026-12-23T13:00:00.000Z'))
    expect(slept.posts).toEqual([])
    expect(slept.state.morningChecks?.o1?.last).toMatchObject({ skipped: 'missed' })
    const paused = rig([project()], 'paused')
    await paused.service.tick(at('2026-12-23T08:00:00.000Z'))
    await paused.service.tick(at('2026-12-23T09:00:00.000Z'))
    expect(paused.posts).toEqual([])
    expect(paused.state.morningChecks?.o1?.last).toMatchObject({ skipped: 'paused' })
  })

  it('turned off posts nothing; a new time is planned from the next tick', async () => {
    const { service, state, posts } = rig()
    service.set('o1', { off: true })
    await service.tick(at('2026-12-23T08:00:00.000Z'))
    await service.tick(at('2026-12-23T09:00:00.000Z'))
    expect(posts).toEqual([])
    expect(state.morningChecks?.o1?.nextAt).toBeUndefined()
    expect(service.set('o1', { off: false, time: '10:15', days: [3] })).toMatchObject({ off: false, time: '10:15', days: [3] })
    await service.tick(at('2026-12-23T09:30:00.000Z'))
    expect(state.morningChecks?.o1?.nextAt).toBe('2026-12-23T10:15:00.000Z')
    expect(() => service.set('o2', { off: true })).toThrow('no program manager')
  })
})
