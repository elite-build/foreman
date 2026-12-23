// "What I've learned" on an employee's Overview (docs/ai-employees.md §4, "Learning from your corrections"): its
// MEMORY.md newest first, each line with where it came from; Undo on the lines last night's tidy-up wrote, Forget on
// older ones; a quiet line saying when the last tidy-up ran and what it did, with Undo last night; Tidy now; Edit…
// (the Memory view). The organization's switch is here too: off by default, and nothing runs in privacy mode.
import { useCallback, useEffect, useState } from 'react'
import { formatDateTime } from '../../../../shared/i18n/time'
import type { LearnedView } from '../../../../shared/tidyUp'
import { useT } from '../../i18n'
import { api, attempt, openMemory, showToast, useStore } from '../../store'
import { Button, Card, LinkButton, Tag } from '../../ui'
import { ToggleRow } from '../settings/controls'

/** Lines shown before Show all. */
const FIRST_LINES = 5

export function EmployeeLearned({ orgId, employeeId, name }: { orgId: string; employeeId: string; name: string }) {
  const t = useT()
  // Fetched again when the organization's memory moves (a run, a tidy-up, the person's edit) or the switches change.
  const head = useStore((s) => {
    const m = s.snapshot!.memory?.[orgId]
    return m && 'head' in m ? m.head : ''
  })
  const org = useStore((s) => s.snapshot!.organizations?.find((o) => o.id === orgId))
  const on = Boolean(org?.learnsFromCorrections)
  const privacy = useStore((s) => Boolean(s.snapshot!.settings.privacyMode))
  const [view, setView] = useState<LearnedView | null>(null)
  const [all, setAll] = useState(false)
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => {
    api.employeeLearned(orgId, employeeId).then(setView, () => setView(null))
  }, [orgId, employeeId])
  useEffect(() => load(), [load, head, on, privacy])

  const tidyNow = async () => {
    setBusy(true)
    const r = await attempt(() => api.tidyEmployeeMemory(orgId, employeeId))
    setBusy(false)
    if (!r) return
    showToast(r.error ? t('employees.learned.couldNot', { reason: r.error }) : r.rejects?.length ? t('employees.learned.refused', { name }) : r.commit ? t('employees.learned.tidied', { name }) : t('employees.learned.nothing', { name }))
    load()
  }
  const forget = async (line: string, undo: boolean) => {
    if (!view) return
    const ok = await attempt(async () => {
      await api.forgetLearnedLine(orgId, employeeId, line, view.blob)
      return true
    })
    if (ok) showToast(undo ? t('employees.learned.undoneLine') : t('employees.learned.forgotten'))
    load()
  }
  const undoNight = async () => {
    const ok = await attempt(async () => {
      await api.undoEmployeeTidyUp(orgId, employeeId)
      return true
    })
    if (ok) showToast(t('employees.learned.undone', { name }))
    load()
  }

  const lines = view?.lines ?? []
  const shown = all ? lines : lines.slice(0, FIRST_LINES)
  const last = view?.last
  const when = (at: string) => formatDateTime(at, t.locale, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
  const lastLine = last
    ? last.error
      ? t('employees.learned.lastError', { when: when(last.at), reason: last.error })
      : last.rejects?.length
        ? t('employees.learned.lastRefused', { when: when(last.at), reason: last.rejects[0].reason })
        : last.undoneAt
          ? t('employees.learned.lastUndone', { when: when(last.at) })
          : last.commit
            ? t('employees.learned.last', { when: when(last.at), added: last.fresh?.length ?? Math.max(0, last.added.length - last.merged - last.replaced), merged: last.merged + last.replaced })
            : t('employees.learned.lastNothing', { when: when(last.at) })
    : undefined
  const running = busy || Boolean(view?.running)

  return (
    <Card as="section" className="employee-section employee-learned" aria-labelledby={`employee-learned-${employeeId}`}>
      <div className="employee-learned-head">
        <h3 id={`employee-learned-${employeeId}`} className="employee-subheading">
          {t('employees.learned.heading')}
        </h3>
        {lines.length > 0 && <Tag>{t('employees.learned.count', { count: lines.length })}</Tag>}
        <span className="employee-learned-actions">
          <Button size="sm" variant="ghost" disabled={!on || privacy || running} title={privacy ? t('employees.learned.privacy') : !on ? t('employees.learned.offHint') : undefined} onClick={() => void tidyNow()}>
            {running ? t('employees.learned.tidying') : t('employees.learned.tidyNow')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => openMemory(orgId)}>
            {t('employees.learned.edit')}
          </Button>
        </span>
      </div>
      {privacy ? (
        <p className="employee-faint">{t('employees.learned.privacy')}</p>
      ) : (
        lastLine && (
          <p className="employee-faint">
            {lastLine}
            {last?.undoable && (
              <>
                {' · '}
                <LinkButton underline onClick={() => void undoNight()}>
                  {t('employees.learned.undoNight')}
                </LinkButton>
              </>
            )}
          </p>
        )
      )}
      {lines.length ? (
        <ul className="employee-learned-lines">
          {shown.map((l) => (
            <li key={`${l.index}:${l.raw}`} className="employee-learned-line">
              <span className="employee-learned-text">
                <span>{l.text}</span>
                <span className="employee-faint">
                  {l.last && <Tag tone="ok">{t('employees.learned.new')}</Tag>} {l.source ? t('employees.learned.from', { source: l.source }) : l.date ? t('employees.learned.on', { date: l.date }) : ''}
                </span>
              </span>
              {/* Undo only on a line last night only added; a merged or replaced one comes back whole with Undo last night. */}
              <Button size="sm" variant="ghost" aria-label={t(l.added ? 'employees.learned.undoLine' : 'employees.learned.forgetLine', { line: l.text })} onClick={() => void forget(l.raw, Boolean(l.added))}>
                {l.added ? t('employees.learned.undo') : t('employees.learned.forget')}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="employee-faint">{t('employees.learned.empty', { name })}</p>
      )}
      {lines.length > FIRST_LINES && (
        <LinkButton underline onClick={() => setAll(!all)}>
          {all ? t('employees.learned.showFewer') : t('employees.learned.showAll', { count: lines.length })}
        </LinkButton>
      )}
      <ToggleRow
        label={t('employees.learned.switch', { organization: org?.name ?? '' })}
        help={privacy ? t('employees.learned.privacy') : t('employees.learned.switchHelp')}
        checked={on}
        disabled={privacy}
        onChange={(next) => void attempt(() => api.setOrganizationLearning(orgId, next))}
      />
    </Card>
  )
}
