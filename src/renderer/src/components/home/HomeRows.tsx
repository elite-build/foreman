// The rows Home draws for one thing: a workspace (HomeRow) or an employee's item (EmployeeHomeRow), as a line in a list
// (the optional sections) or, with `tile`, as a card in a lane's row; and HomeCard, the list those sections sit in.
import { useId } from 'react'
import { workspacePurpose } from '../../../../shared/triage'
import { api, attempt, markWorkspaceUnread, openFixCi, openHandOffDialog, openResolveBase, selectWorkspace, sendUnseenReviews, timeWaited, useStore } from '../../store'
import type { Triage } from '../../triage'
import type { NeedsYouItem } from '../../../../shared/needsYou'
import { finishedWhileClosed } from '../../../../shared/agentHost'
import { clockTime } from '../../../../shared/usageLimit'
import { laterWhen, saveForLater, takeOutOfLater } from '../../later'
import { useT, type RendererT } from '../../i18n'
import { workspaceNarration } from '../../agentStatus'
import { useAutoFixText } from '../AutoFix'
import { PrGlyphView } from '../Attention'
import { CloudGlyph } from '../cloud/CloudBits'
import { AutoReviewRowActions, AutoReviewStaleTag, useAutoReviewRow } from '../AutoReview'
import { openTriaged } from '../Sidebar'
import { employeeOf, itemSub, itemTitle, kindTag, openEmployeeItem } from '../needsYouWords'
import { ActionRow, Button, LinkButton, Spinner, Tag, HardHat, type HardHatColour, type TagTone } from '../../ui'

/** "12h ago" → "12h" ("a moment" under a minute), in the UI language. */
export function waited(since: string): string {
  return since ? timeWaited(since) : ''
}

/** How long it has waited, for a sentence ("oldest 12m"); under a minute it says "just now", not "a moment". */
export function waitedWords(since: string, t: RendererT): string {
  const age = waited(since)
  return age === t('time.aMoment') ? t('time.justNow') : age
}

function actionLabel(t: Triage, tr: ReturnType<typeof useT>): string {
  if (t.bucket !== 'attention') return tr('common.open')
  if (t.tone === 'amber') return tr('home.action.respond')
  if (t.tone === 'green') return tr('home.action.review')
  return tr('common.open')
}

/** #2 "Worker asks for a review · Open…": the Code review dialog, filled in. Nothing runs until Start. */
function openReviewRequest(t: Triage): void {
  selectWorkspace(t.ws.id)
  if (t.sessionId) openHandOffDialog({ sourceId: t.sessionId, kind: 'review', prefill: t.reportText, reportId: t.reportId })
}

/** A row's pill says its state in shape as well as colour. */
const PILL_TONE: Record<string, TagTone> = { amber: 'warn', red: 'error', green: 'ok', blue: 'info', accent: 'info' }

/** A row's end: the space it belongs to (while Home shows every space) as plain text, then how long it has waited: "Acme · 42m". */
export function SpaceAge({ space, since }: { space?: string; since: string }) {
  return (
    <span className="home-row-age">
      {space && (
        <>
          <span className="home-row-space">{space}</span>
          {' · '}
        </>
      )}
      {waited(since)}
    </span>
  )
}

/** An employee's hat before a title or a line: identity only (the row's tag says the state). */
function Hat({ colour }: { colour: string }) {
  return (
    <span className="home-row-hat">
      <HardHat colour={colour as HardHatColour} size={16} />
    </span>
  )
}

export function HomeRow({ t, repoName, space, tile }: { t: Triage; repoName?: string; space?: string; tile?: boolean }) {
  const tr = useT()
  // #5: the CI-failed reason gains auto-fix's line ("Foreman sent a fix at 14:02 · 1 of 2"), never "fixed".
  const autoFix = useAutoFixText(t.ws)
  // #2: an agent's report reads as its own words ("Tab 2 says it's stuck: …") rather than the sidebar's short detail.
  // #17: an auto review's row is worded here, in the user's language ("3 findings · Opus 5.5, read-only · reviewed a41c9e0 at 14:20").
  const autoReview = useAutoReviewRow(t)
  // #11 (via #3): a tab waiting out its usage limit: "Limit reached", then its chat and "resumes at 14:30".
  const limit = t.limitResume
  const limitChat = useStore((s) => (limit ? s.snapshot!.sessions.find((x) => x.id === limit.sessionId)?.title : undefined))
  // The row's label already says "Waiting · resumes at 14:20" (triage); the line under it names the chat and why.
  const detail = limit ? [limitChat, tr('attention.limit.usageLimit')].filter(Boolean).join(' · ') : t.detail
  // G3 · O10: a kept turn that finished while Foreman was closed says so on its row, until Home's line is dismissed.
  const closedEnd = useStore((s) => finishedWhileClosed(s.snapshot?.reconnected, s.snapshot!.sessions, t.ws.id))
  const closedNote = closedEnd ? tr('keepRunning.home.rowFinished', { time: clockTime(Date.parse(closedEnd), tr.locale) }) : null
  // docs/ai-employees.md §10: an employee's run says whose it is.
  const snapshot = useStore((s) => s.snapshot!)
  const by = t.ws.startedBy?.via === 'employee' ? t.ws.startedBy : undefined
  const employee = by ? employeeOf(snapshot, by) : undefined
  const runOf = employee && by && t.bucket !== 'attention' ? tr('sidebar.row.employeeRun', { name: employee.name, title: by.title }) : null
  const sub = autoReview
    ? [autoReview.sub, repoName].filter(Boolean).join(' · ')
    : [runOf, t.summary ?? detail, closedNote, t.action?.kind === 'fix-ci' ? autoFix : null, ...(t.facts ?? []), repoName].filter(Boolean).join(' · ')
  const review = t.action?.kind === 'open-review'
  // E4: the narrator's sentence (what is waiting, or how the last turn ended) as the row's description.
  const describedBy = useId()
  const sessions = useStore((s) => s.snapshot!.sessions)
  const approvals = useStore((s) => s.approvals)
  const narration = workspaceNarration(tr, t.ws, sessions, approvals)
  return (
    <ActionRow
      role={tile ? undefined : 'listitem'}
      divided={!tile}
      card={tile}
      className={tile ? 'home-line home-tile' : 'home-line'}
      onPress={() => openTriaged(t)}
      primaryProps={{ className: 'home-row-flow', 'aria-describedby': narration ? describedBy : undefined }}
      actions={
        <div className="home-row-actions">
          {/* #3: the PR's own glyph, apart from the pill that says what needs you. It is a button of its own, so it sits beside the row's main button. */}
          <PrGlyphView ws={t.ws} number />
          {review && t.reportId && (
            <LinkButton size="sm" onClick={() => void attempt(() => api.closeAgentReport(t.ws.id, t.reportId!, 'dismissed'))}>
              {tr('reports.dismiss')}
            </LinkButton>
          )}
          {t.action && (
            <Button
              size="sm"
              onClick={() => {
                if (t.action?.kind === 'open-review') return openReviewRequest(t)
                if (t.action?.kind === 'resolve-archive') return openTriaged(t)
                selectWorkspace(t.ws.id)
                if (t.action?.kind === 'fix-ci') openFixCi(t.ws.id)
                else if (t.action?.kind === 'resolve-base') openResolveBase(t.ws.id)
                else void sendUnseenReviews(t.ws.id)
              }}
            >
              {t.action.label}
            </Button>
          )}
          {t.tone === 'green' && t.bucket === 'attention' && (
            <LinkButton size="sm" onClick={() => markWorkspaceUnread(t.ws.id, false)}>
              {tr('home.row.markRead')}
            </LinkButton>
          )}
          {autoReview && t.bucket === 'attention' && <AutoReviewRowActions review={autoReview.review} />}
          {/* Back from Later: take it out, or put it away for another day. */}
          {t.laterBack && (
            <>
              <LinkButton size="sm" onClick={() => void takeOutOfLater(t.ws, tr)}>
                {tr('later.dismiss')}
              </LinkButton>
              <Button size="sm" onClick={() => void saveForLater(t.ws, 'tomorrow', tr)}>
                {tr('later.again')}
              </Button>
            </>
          )}
          {/* A stopped archive's one way forward is its dialog, which Resolve… opens; Open would only repeat it. */}
          {!review && t.action?.kind !== 'resolve-archive' && (
            <Button size="sm" onClick={() => openTriaged(t)}>
              {actionLabel(t, tr)}
            </Button>
          )}
        </div>
      }
    >
      {narration && (
        <span id={describedBy} hidden>
          {narration}
        </span>
      )}
      <span className="home-row-main">
        <span className="home-row-title">
          <CloudGlyph ws={t.ws} size={12} />
          {/* M24: what it is for, as the sidebar calls it; the generated name is in the title. */}
          <span className="home-row-name" title={workspacePurpose(t.ws, sessions) ? t.ws.name : undefined}>
            {workspacePurpose(t.ws, sessions)?.text ?? t.ws.name}
          </span>
          <span className="home-row-branch">{t.ws.branch}</span>
          {t.says && (
            <Tag tone="outline" className="says" title={tr('reports.saysTitle')}>
              {tr('reports.says')}
            </Tag>
          )}
          {autoReview?.stale && <AutoReviewStaleTag />}
        </span>
        {/* The state tag leads the detail line, under the name, so every name starts at the row's edge. */}
        <span className="home-row-detail">
          <Tag tone={PILL_TONE[t.tone ?? ''] ?? 'neutral'} className="home-pill">
            {t.spinning && <Spinner size={11} />}
            {autoReview?.label ?? t.label ?? tr('home.row.idle')}
          </Tag>
          {sub && (
            <span className="home-row-sub">
              {employee && runOf && <Hat colour={employee.colour} />}
              {sub}
            </span>
          )}
        </span>
      </span>
      <span className="home-row-meta">
        {t.extra ? (
          <span className="home-row-age" title={tr('home.row.moreTitle')}>
            {tr('home.row.more', { count: t.extra })}
          </span>
        ) : null}
        <SpaceAge space={space} since={t.since} />
      </span>
    </ActionRow>
  )
}

/** The button an employee's item offers: Answer a question, Review an action or a proposal, else Open. */
function employeeAction(item: NeedsYouItem, t: RendererT): string {
  if (item.task?.question) return t('needsYou.answer')
  if (item.kind === 'action' || item.kind === 'proposal' || item.kind === 'project') return t('home.action.review')
  return t('common.open')
}

/**
 * An employee's item in Home's block (docs/ai-employees.md §10): its kind as a tag, the employee's hat with what it asks
 * or wants ("Max wants to push max/launch-2.4"), how to answer or that it leaves this computer, its space and how long it
 * has waited. It opens the Team page, where it is decided (a pause, the employee's page).
 */
export function EmployeeHomeRow({ item, repoName, space, tile }: { item: NeedsYouItem; repoName?: string; space?: string; tile?: boolean }) {
  const t = useT()
  const snapshot = useStore((s) => s.snapshot!)
  const tag = kindTag(item, t)
  const employee = employeeOf(snapshot, item)
  const sub = [...itemSub(item, t), repoName].filter(Boolean).join(' · ')
  const open = () => openEmployeeItem(item)
  return (
    <ActionRow
      role={tile ? undefined : 'listitem'}
      divided={!tile}
      card={tile}
      className={tile ? 'home-line home-tile' : 'home-line'}
      onPress={open}
      primaryProps={{ className: 'home-row-flow' }}
      actions={
        <div className="home-row-actions">
          <Button size="sm" onClick={open}>
            {employeeAction(item, t)}
          </Button>
        </div>
      }
    >
      <span className="home-row-main">
        <span className="home-row-title">
          {employee && <Hat colour={employee.colour} />}
          <span className="home-row-name">{itemTitle(item, snapshot, t)}</span>
        </span>
        <span className="home-row-detail">
          <Tag tone={tag?.tone ?? 'warn'} className="home-pill">
            {tag?.label}
          </Tag>
          {sub && <span className="home-row-sub">{sub}</span>}
        </span>
      </span>
      <span className="home-row-meta">
        <SpaceAge space={space} since={item.since} />
      </span>
    </ActionRow>
  )
}

export function HomeCard({ title, hint, items, repoNames, spaceOf }: { title: string; hint?: string; items: Triage[]; repoNames?: Map<string, string>; spaceOf?: (repoId: string) => string | undefined }) {
  if (!items.length) return null
  return (
    <section className="home-card">
      <header className="home-card-head">
        <span className="home-card-title">{title}</span>
        <span className="home-card-hint">{hint ?? items.length}</span>
      </header>
      <div role="list">
        {items.map((t) => (
          <HomeRow key={t.ws.id} t={t} repoName={repoNames?.get(t.ws.repoId)} space={spaceOf?.(t.ws.repoId)} />
        ))}
      </div>
    </section>
  )
}
