// The program manager's morning check (shared/morningCheck.ts, docs/ai-employees.md §15). On the schedule clock: at the
// organization's planned time, each project still going is looked at from what Foreman keeps, and Priya posts in each
// channel with something stuck or waiting. No run starts, so nothing here can write, push or use a tool; nothing here
// reads GitHub or GitLab afresh (the pull request is as last read) or wakes a sandbox.
import { nextFire } from '../shared/employeeTriggers'
import { dueAction } from '../shared/schedule'
import type { EmployeeSummary } from '../shared/employees'
import { localDay, morningFindings, MORNING_GRACE_MS, morningPatch, morningTiming, morningTrigger, morningView, type MorningCheckView, type MorningPost } from '../shared/morningCheck'
import type { ForemanDb } from './db'
import type { PersistedState } from './store'

export interface MorningCheckHost {
  state(): PersistedState
  db(): ForemanDb
  // The organization's employees as read now (her state: paused or retired checks nothing).
  roster(orgId: string): Promise<EmployeeSummary[] | undefined>
  post(projectId: string, post: MorningPost): Promise<void>
  zone(): string
  flush(): void
  changed(): void
}

const iso = (ms: number) => new Date(ms).toISOString()

export class MorningCheckService {
  constructor(private host: MorningCheckHost) {}

  private settings() {
    return (this.host.state().morningChecks ??= {})
  }

  /** Each organization with a program manager: its check as the Triggers tab shows it. */
  view(): Record<string, MorningCheckView> {
    const out: Record<string, MorningCheckView> = {}
    for (const org of this.host.state().organizations ?? []) if (org.programManagerId) out[org.id] = morningView(this.settings()[org.id], this.host.zone())
    return out
  }

  /** Turn it off or on here, or change its time and days (its next time is worked out again on the next tick). */
  set(orgId: string, patch: { off?: boolean; time?: string; days?: number[] }): MorningCheckView {
    const org = (this.host.state().organizations ?? []).find((o) => o.id === orgId)
    if (!org?.programManagerId) throw new Error('This organization has no program manager.')
    const clean = morningPatch(patch)
    const s = (this.settings()[orgId] ??= {})
    s.zone ??= this.host.zone()
    if (clean.off === true) s.off = true
    else if (clean.off === false) delete s.off
    if (clean.time) s.time = clean.time
    if (clean.days) s.days = clean.days
    delete s.timing
    delete s.nextAt
    this.host.flush()
    this.host.changed()
    return morningView(s, this.host.zone())
  }

  /** One tick of the schedule clock. */
  async tick(now: number): Promise<void> {
    let dirty = false
    for (const org of this.host.state().organizations ?? []) {
      if (!org.programManagerId) continue
      const s = (this.settings()[org.id] ??= {})
      // The zone it was first read in stays, so a trip abroad doesn't move 09:00.
      if (!s.zone) {
        s.zone = this.host.zone()
        dirty = true
      }
      const view = morningView(s, this.host.zone())
      if (view.off) {
        if (s.nextAt || s.timing) {
          delete s.nextAt
          delete s.timing
          dirty = true
        }
        continue
      }
      const trigger = morningTrigger(view)
      const timing = morningTiming(view)
      if (s.timing !== timing || !s.nextAt) {
        s.timing = timing
        const next = nextFire(trigger, now)
        if (next === undefined) delete s.nextAt
        else s.nextAt = iso(next)
        dirty = true
        continue
      }
      const planned = Date.parse(s.nextAt)
      const action = dueAction(planned, now, MORNING_GRACE_MS)
      if (action === 'wait') continue
      dirty = true
      const next = nextFire(trigger, Math.max(now, planned))
      if (next === undefined) delete s.nextAt
      else s.nextAt = iso(next)
      if (action === 'missed') {
        s.last = { at: iso(now), findings: 0, channels: 0, skipped: 'missed' }
        continue
      }
      const pm = (await this.host.roster(org.id).catch(() => undefined))?.find((e) => e.id === org.programManagerId)
      if (!pm || pm.state !== 'active') {
        s.last = { at: iso(now), findings: 0, channels: 0, skipped: 'paused' }
        continue
      }
      // One post a day: moving the time later on the day it posted, or a restart before the save, can't post again. It is
      // marked and saved before anything is posted.
      const day = localDay(now, view.zone)
      if (s.postedDay === day) continue
      s.postedDay = day
      this.host.flush()
      s.last = await this.check(org.id, now)
    }
    if (dirty) {
      this.host.flush()
      this.host.changed()
    }
  }

  /** Looks at every project of the organization still going; posts where there is something. */
  async check(orgId: string, now: number): Promise<{ at: string; findings: number; channels: number }> {
    const db = this.host.db()
    const at = iso(now)
    let findings = 0
    let channels = 0
    for (const project of db.projects(orgId)) {
      const taskIds = [...new Set(project.steps.map((s) => s.taskId))]
      const runs = taskIds.flatMap((taskId) => db.employeeRuns({ taskId }))
      const questions = taskIds.flatMap((taskId) => db.employeeQuestions(taskId))
      const ws = project.workspaceId ? this.host.state().workspaces.find((w) => w.id === project.workspaceId) : undefined
      const found = morningFindings(project, { now, runs, questions, ...(ws?.prInfo ? { pr: ws.prInfo } : {}) })
      if (!found.length) continue
      await this.host.post(project.id, { at, findings: found })
      findings += found.length
      channels++
    }
    return { at, findings, channels }
  }
}
