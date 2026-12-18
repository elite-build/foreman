// One thing that waits on the person, as a tile in a lane's row. Where it can, the tile is the decision itself: an agent's
// approval, question, plan, gate or pick (the chat's own card), an AI employee's question, held action, proposal, stuck task
// or pause (the Team page's card), answered in place. What can't be answered here (a project's wait, a failed CI run, a
// review to read) is a row-shaped tile whose button opens where it is dealt with.
import { useStore } from '../../store'
import type { NeedsYouItem } from '../../../../shared/needsYou'
import type { DecisionItem } from '../employees/EmployeeDecisions'
import { EmployeeDecision, EmployeeRunDecision } from '../employees/EmployeeDecisions'
import type { AppSnapshot } from '../../../../shared/types'
import { openTriaged } from '../Sidebar'
import { firstRequest, RequestPanel } from '../ApprovalPanel'
import { isEmployeeItem } from '../needsYouWords'
import { EmployeeHomeRow, HomeRow } from './HomeRows'
import { LinkButton } from '../../ui'

/**
 * An employee's item as the decision the Team page draws (shared/employeeDecisions: the same ids), or null for one that is
 * not decided on a card (a project's wait, a workspace). A pause takes its employee from the organization's roster.
 */
export function decisionOf(item: NeedsYouItem, snapshot: Pick<AppSnapshot, 'employees'>): DecisionItem | null {
  if (!item.employeeId) return null
  if (item.kind === 'question' && item.task) return { kind: 'question', id: `question:${item.task.id}`, employeeId: item.employeeId, at: item.task.question?.askedAt ?? item.since, task: item.task }
  if (item.kind === 'task' && item.task) return { kind: 'task', id: `task:${item.task.id}`, employeeId: item.employeeId, at: item.task.updatedAt, task: item.task }
  if (item.kind === 'action' && item.action) return { kind: 'action', id: `action:${item.action.id}`, employeeId: item.employeeId, at: item.action.createdAt, action: item.action }
  if (item.kind === 'proposal' && item.proposal) return { kind: 'proposal', id: `proposal:${item.proposal.id}`, employeeId: item.employeeId, at: item.proposal.createdAt, proposal: item.proposal }
  if (item.kind === 'paused' && item.orgId) {
    const employee = snapshot.employees?.[item.orgId]?.employees.find((e) => e.id === item.employeeId)
    return employee ? { kind: 'paused', id: `paused:${employee.id}`, employeeId: employee.id, at: item.since, employee } : null
  }
  return null
}

/** A tile for an item in a lane's row; `repoName` says which repository, when the lane isn't one. */
export function HomeTile({ item, repoName }: { item: NeedsYouItem; repoName?: string }) {
  const snapshot = useStore((s) => s.snapshot!)
  const approvals = useStore((s) => s.approvals)
  const triage = item.triage
  // 1. A workspace with a request pending in one of its chats: the chat's card.
  const requests = triage ? approvals.filter((a) => snapshot.sessions.find((s) => s.id === a.sessionId)?.workspaceId === triage.ws.id) : []
  const request = triage && !item.task?.question ? firstRequest(requests) : undefined
  if (triage && request) {
    return (
      <div className="home-tile-decision">
        <div className="home-tile-where small muted">
          <LinkButton size="sm" onClick={() => openTriaged(triage)}>
            {triage.ws.name}
          </LinkButton>
          {repoName && <span>· {repoName}</span>}
        </div>
        <RequestPanel request={request} workspace={triage.ws} />
      </div>
    )
  }
  // 2. An employee's run waiting on a question: its card, from the run's workspace.
  if (triage && item.task?.question) {
    return (
      <div className="home-tile-decision">
        <EmployeeRunDecision ws={triage.ws} active={false} docked={false} />
      </div>
    )
  }
  // 3. An employee's own item.
  if (item.kind !== 'workspace') {
    const decision = decisionOf(item, snapshot)
    if (decision && item.orgId) {
      return (
        <div className="home-tile-decision">
          <EmployeeDecision orgId={item.orgId} item={decision} place={{ form: 'card' }} />
        </div>
      )
    }
    // 4. A project's wait (and an item that can't be decided here): a row-shaped tile that opens its channel.
    return <EmployeeHomeRow tile item={item} repoName={repoName} />
  }
  // 5. Any other workspace item.
  if (triage && !isEmployeeItem(item)) return <HomeRow tile t={triage} repoName={repoName} />
  return <EmployeeHomeRow tile item={item} repoName={repoName} />
}
