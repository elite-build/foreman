// The workspace's Lineage tab (docs/loops-and-graphs.md, "Recovering graphs from what happened"), behind Settings →
// Experimental → Flows: the work done here through one of four lenses (Run · Context · Memory · Data), as a preview card
// that opens the graph full screen (a side panel is too narrow to draw one), the outline as its accessible equivalent
// (each entry opening the turn or check run it stands for, tagged in words with what was recorded or wasn't), what this
// history didn't record, and "Make a flow from this…", which drafts a flow file to read, copy or save as a personal
// flow. Nothing here runs anything.
import { GitBranch } from 'lucide-react'
import { useEffect, useState } from 'react'
import { LENS_WORD } from '../../../shared/flowGraph'
import type { ChatHandOff } from '../../../shared/chatHandOff'
import { LINEAGE_LENSES, leftOutText, type LineageGap, type LineageLens, type LineageOutlineEntry, type WorkspaceLineage } from '../../../shared/lineage'
import type { PlainKey } from '../../../shared/i18n'
import { useT, type RendererT } from '../i18n'
import { api, attempt, openFlowDraft, openTurn, showChecksPanel, useStore } from '../store'
import { Button, Callout, Card, CardButton, Segmented, Spinner, Tag } from '../ui'
import { FlowGraphDialog, FlowGraphPreview } from './FlowDiagram'
import { HandOffDialog } from './HandOffRecord'
import './flowRun.css'

const GAP_WORD: Record<LineageGap, PlainKey> = {
  'Session.handedOffFrom': 'lineage.gap.handOff',
  'Workspace.startedBy': 'lineage.gap.delegation',
  MessageOrigin: 'lineage.gap.origin',
  'turn-end.usage': 'lineage.gap.usage',
  'turn-end.memoryWrites': 'lineage.gap.memory',
  'turn-end.tree': 'lineage.gap.tree',
  'WorkspaceChecks.startedBy': 'lineage.gap.checks'
}

// An outline entry's tags say in words what was recorded and what wasn't, not the field it is stored in.
const NEEDS_WORD: Record<LineageGap, PlainKey> = {
  'Session.handedOffFrom': 'lineage.needs.handOff',
  'Workspace.startedBy': 'lineage.needs.delegation',
  MessageOrigin: 'lineage.needs.origin',
  'turn-end.usage': 'lineage.needs.usage',
  'turn-end.memoryWrites': 'lineage.needs.memory',
  'turn-end.tree': 'lineage.needs.tree',
  'WorkspaceChecks.startedBy': 'lineage.needs.checks'
}
const RECORDED_WORD: Partial<Record<string, PlainKey>> = {
  'ChatItem.turnId': 'lineage.recorded.turn',
  'ChatItem.added': 'lineage.recorded.message',
  'ChatItem.noteRevision': 'lineage.recorded.note',
  'ChatItem.switched.handOff': 'lineage.recorded.handOff',
  'Session.handedOffFrom': 'lineage.recorded.handOff',
  'Session.forkedFrom': 'lineage.recorded.fork',
  MessageOrigin: 'lineage.recorded.origin',
  'Workspace.startedBy': 'lineage.recorded.delegation',
  'EmployeeTask.parentId': 'lineage.recorded.delegation',
  'Workspace.scheduled': 'lineage.recorded.delegation',
  'Workspace.compareId': 'lineage.recorded.compare',
  'Workspace.prInfo': 'lineage.recorded.pr',
  'Workspace.baseBranch': 'lineage.recorded.branch',
  'WorkspaceChecks.startedBy': 'lineage.recorded.checks',
  'AgentReport.turnId': 'lineage.recorded.review',
  'AutoReview.workerTurnId': 'lineage.recorded.review',
  'FlowRun.steps': 'lineage.recorded.flowRun',
  'turn-end.usage': 'lineage.recorded.usage',
  'turn-end.memoryWrites': 'lineage.recorded.memory',
  'turn-end.tree': 'lineage.recorded.tree'
}

/** Whether the Lineage tab is offered: only while Flows are on. */
export function useLineageOn(): boolean {
  return useStore((s) => Boolean(s.snapshot?.settings.flows))
}

/** What the lineage is read again on: a turn starting or ending in any of the workspace's chats, a check run, the PR. */
function useHistoryKey(workspaceId: string): string {
  return useStore((s) => {
    const snapshot = s.snapshot
    if (!snapshot) return ''
    const ws = snapshot.workspaces.find((w) => w.id === workspaceId)
    const tabs = snapshot.sessions.filter((x) => x.workspaceId === workspaceId).map((x) => `${x.id}:${x.turnId ?? ''}:${x.lastTurn?.endedAt ?? ''}:${x.closedAt ?? ''}`)
    return [...tabs, ws?.checks?.running ?? '', ws?.checks?.results.length ?? 0, ws?.checks?.results[0]?.startedAt ?? '', ws?.prInfo?.number ?? '', ws?.prInfo?.facts?.checks ?? ''].join('|')
  })
}

export function LineagePanel({ workspaceId }: { workspaceId: string }) {
  const t = useT()
  const [lens, setLens] = useState<LineageLens>('run')
  const history = useHistoryKey(workspaceId)
  const key = `${workspaceId}|${lens}|${history}`
  const [read, setRead] = useState<{ key: string; lineage?: WorkspaceLineage; failed?: string }>()
  // A switch edge opens the record of what the next agent received (the same dialog as the chat's notice).
  const [received, setReceived] = useState<ChatHandOff>()
  // The graph, full screen in a dialog, opened from the preview card.
  const [full, setFull] = useState(false)
  // "Make a flow from this…": the draft opens in the flow studio, with what it leaves out as notes; nothing is saved.
  const makeFlow = async () => {
    const draft = await attempt(() => api.lineageFlowDraft(workspaceId))
    if (draft) openFlowDraft({ toml: draft.toml, notes: draft.leftOut.map((item) => leftOutText(item, t)) })
  }
  useEffect(() => {
    let live = true
    api
      .workspaceLineage(workspaceId, lens)
      .then((lineage) => live && setRead({ key, lineage }))
      .catch((err: unknown) => live && setRead({ key, failed: err instanceof Error ? err.message : String(err) }))
    return () => {
      live = false
    }
    // `key` names everything the read depends on.
  }, [key])
  // The last read stays on screen while the next one (a lens switch, a turn ending) comes in.
  const lineage = read?.lineage
  const empty = lineage && !lineage.outline.some((e) => e.ref?.kind === 'turn')
  return (
    <div className="flow-run">
      <Segmented<LineageLens> small label={t('lineage.lensLabel')} value={lens} onChange={setLens} options={LINEAGE_LENSES.map((l) => ({ value: l, label: t(LENS_WORD[l]) }))} />
      {read?.failed ? (
        <Callout tone="error" role="status">
          {read.failed}
        </Callout>
      ) : !lineage ? (
        <Spinner label={t('lineage.loading')} />
      ) : empty ? (
        <p className="faint small">{t('lineage.empty')}</p>
      ) : (
        <>
          <FlowGraphPreview graph={lineage.graph} summary={outlineSummary(lineage.outline, t)} onOpen={() => setFull(true)} />
          {full && (
            <FlowGraphDialog
              graph={lineage.graph}
              direction="tall"
              titleFont="text"
              onClose={() => setFull(false)}
              onSelect={(id) => {
                const ref = lineage.outline.find((e) => e.id === id?.replace(/#\d+$/, ''))?.ref
                if (!ref || (ref.kind !== 'turn' && ref.kind !== 'checks' && ref.kind !== 'received')) return
                // What it opens is behind the dialog (a chat tab, the checks) or a dialog of its own.
                setFull(false)
                if (ref.kind === 'turn') void openTurn(ref.workspaceId, ref.sessionId, ref.turnId)
                else if (ref.kind === 'checks') showChecksPanel(ref.workspaceId)
                else setReceived(ref.handOff)
              }}
            />
          )}
          {lineage.gaps.length > 0 && (
            <Callout tone="info" role="note" title={t('lineage.gaps.title')}>
              <p>{t('lineage.gaps.intro')}</p>
              <ul>
                {lineage.gaps.map((gap) => (
                  <li key={gap}>{t(GAP_WORD[gap])}</li>
                ))}
              </ul>
            </Callout>
          )}
          <span>
            <Button size="sm" onClick={() => void makeFlow()}>
              <GitBranch size={12} aria-hidden /> {t('lineage.makeFlow')}
            </Button>
          </span>
          <ol className="flow-run-steps" aria-label={t('lineage.outline')}>
            {lineage.outline.map((entry) => (
              <li key={entry.id}>
                <OutlineEntry entry={entry} onReceived={setReceived} />
              </li>
            ))}
          </ol>
        </>
      )}
      {received && <HandOffDialog handOff={received} onClose={() => setReceived(undefined)} />}
    </div>
  )
}

/** "7 turns and a check run": what the preview card's graph holds, from the outline. */
function outlineSummary(outline: LineageOutlineEntry[], t: RendererT): string {
  const turns = t('lineage.preview.turns', { count: outline.filter((e) => e.ref?.kind === 'turn').length })
  const checks = outline.filter((e) => e.ref?.kind === 'checks').length
  return checks ? t('lineage.preview.turnsAndChecks', { turns, checks: t('lineage.preview.checks', { count: checks }) }) : turns
}

/** One node of the outline: what it is, what links it (inferred ones say so), and in words what was recorded or wasn't. */
function OutlineEntry({ entry, onReceived }: { entry: LineageOutlineEntry; onReceived: (handOff: ChatHandOff) => void }) {
  const t = useT()
  // Two records can come to the same words (a hand-off from either record): said once. A field with no words yet is
  // said as a record still.
  const recorded = [...new Set(entry.recorded.map((field) => (RECORDED_WORD[field] ? t(RECORDED_WORD[field]) : t('lineage.tag.recorded', { field }))))]
  const body = (
    <>
      <strong>{entry.label}</strong>
      {entry.sublabel?.split('\n').map((line, i) => (
        <span key={i} className="faint small">
          {line}
        </span>
      ))}
      {entry.edges.map((e, i) => {
        const words =
          e.direction === 'from'
            ? e.label
              ? t('lineage.edge.from', { label: e.label, other: e.other })
              : t('lineage.edge.fromPlain', { other: e.other })
            : e.label
              ? t('lineage.edge.to', { label: e.label, other: e.other })
              : t('lineage.edge.toPlain', { other: e.other })
        return (
          <span key={i} className="small">
            {e.reconstructed ? t('lineage.edge.inferred', { edge: words }) : words}
          </span>
        )
      })}
      {(recorded.length > 0 || entry.needs.length > 0) && (
        <span className="flow-lens-tags">
          {recorded.map((words) => (
            <Tag key={words} tone="ok">
              {words}
            </Tag>
          ))}
          {entry.needs.map((gap) => (
            <Tag key={gap} tone="warn">
              {t(NEEDS_WORD[gap])}
            </Tag>
          ))}
        </span>
      )}
    </>
  )
  const ref = entry.ref
  if (ref?.kind === 'turn')
    return (
      <CardButton className="flow-step" onClick={() => void openTurn(ref.workspaceId, ref.sessionId, ref.turnId)} title={t('lineage.open.turn')}>
        {body}
      </CardButton>
    )
  if (ref?.kind === 'received')
    return (
      <CardButton className="flow-step" onClick={() => onReceived(ref.handOff)} title={t('lineage.open.received')}>
        {body}
      </CardButton>
    )
  if (ref?.kind === 'checks')
    return (
      <CardButton className="flow-step" onClick={() => showChecksPanel(ref.workspaceId)} title={t('lineage.open.checks')}>
        {body}
      </CardButton>
    )
  return <Card className="flow-step">{body}</Card>
}
