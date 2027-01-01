// Schedule… on a template: when it runs, on what, and what a run is allowed to do. Saving is the
// approval. With Flows on, a schedule may start a flow instead (its picker, inputs and approval card, as Run… shows
// them). A schedule an outside agent proposed opens as what it proposes, with Approve (docs/agent-access.md §7). Also the
// Home card that lists running and upcoming schedules.
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { modelsFor } from '../../../shared/agents'
import { pickerModels, type HiddenModels } from '../../../shared/modelVisibility'
import type { Locale, PlainKey, TFunction } from '../../../shared/i18n'
import { scheduleFingerprintOfFlow } from '../../../shared/flows'
import { dateInZone, DEFAULT_MAX_MINUTES, formatRun, isProposedSchedule, MAX_DURATION_CHOICES, nextRuns, parseDate, previewRuns, scheduleName, specOf, specProblem, weekdayShort, weekdaysText } from '../../../shared/schedule'
import { t as storeT, useT } from '../i18n'
import { api, attempt, openScheduleDialog, selectWorkspace, timeAgo, uiLocale, useStore } from '../store'
import type { AfterRun, Occurrence, Schedule, ScheduleFingerprintView, ScheduleRequest } from '../../../shared/types'
import { Button, Callout, Card, Checkbox, ChipButton, Dialog, Disclosure, Field, LinkButton, RadioList, Segmented, Select, Tag, TextInput } from '../ui'
import { LimitResumeRows, useLimitResumes } from './LimitResume'
import { FlowApproval, FlowInputFields, FlowPicker, flowStartReady, flowTitle, useFlowPreview, useRunnableFlows } from './automations/FlowStartFields'

const NO_HIDDEN: HiddenModels = {}

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

/** Every IANA time zone this runtime knows, `current` first (it may be one this runtime doesn't list). */
export function zones(current: string): string[] {
  const list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? []
  const all = new Set([current, ...list])
  return [...all]
}

export const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]
export const REPEAT_OPTIONS: { value: Schedule['recurrence']; label: PlainKey }[] = [
  { value: 'once', label: 'scheduleDialog.repeat.once' }, { value: 'hourly', label: 'scheduleDialog.repeat.hourly' }, { value: 'daily', label: 'scheduleDialog.repeat.daily' },
  { value: 'weekly', label: 'scheduleDialog.repeat.weekly' }, { value: 'monthly', label: 'scheduleDialog.repeat.monthly' }
]

export function tomorrowInZone(zone: string): string {
  const today = dateInZone(Date.now(), zone)
  return new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
}

const ORDINAL_KEYS = { one: 'schedule.ordinal.one', two: 'schedule.ordinal.two', few: 'schedule.ordinal.few', other: 'schedule.ordinal.other' } as const

/** "1st", "22nd": the form comes from the language's ordinal rules. */
export function ordinal(day: number, t: TFunction, locale: Locale): string {
  const form = new Intl.PluralRules(locale, { type: 'ordinal' }).select(day)
  return t(form === 'one' || form === 'two' || form === 'few' ? ORDINAL_KEYS[form] : ORDINAL_KEYS.other, { day })
}

export function nextPill(at: number, zone: string, locale: Locale = uiLocale()): string {
  if (locale !== 'en') return new Intl.DateTimeFormat(locale, { timeZone: zone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(at))
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(at)).map((part) => [part.type, part.value]))
  return `${parts.day} ${parts.month} · ${parts.hour}:${parts.minute}`
}

export function ScheduleDialog(props: { templateId: string } | { scheduleId: string }) {
  const t = useT()
  const uid = useId()
  const snapshot = useStore((s) => s.snapshot!)
  const existing = 'scheduleId' in props ? snapshot.schedules.find((s) => s.id === props.scheduleId) : undefined
  // M13: New schedule (from the Schedules tab) opens with no template: what runs is chosen here first.
  const choosing = !existing && 'templateId' in props && !props.templateId
  const [pickedTemplate, setPickedTemplate] = useState('')
  const templateId = existing?.templateId ?? ('templateId' in props ? props.templateId || pickedTemplate : '')
  const allTemplates = [...snapshot.settings.promptTemplates, ...Object.values(snapshot.repoTemplates).flat()]
  const template =
    snapshot.settings.promptTemplates.find((t) => t.id === templateId) ?? Object.values(snapshot.repoTemplates).flat().find((t) => t.id === templateId)
  // What it runs: the template, or (with Flows on) a flow with its inputs.
  const flowsOn = Boolean(snapshot.settings.flows)
  const [target, setTarget] = useState<'template' | 'flow'>(existing?.flow ? 'flow' : 'template')
  const runsFlow = flowsOn && target === 'flow'
  const fixedRepo = !runsFlow && template?.source === 'repo' ? template.repoId : undefined
  const [chosenRepo, setRepoId] = useState(existing?.repoId ?? fixedRepo ?? snapshot.repos[0]?.id ?? '')
  // A3: a repository's own template always runs in its repository, whatever was chosen while a flow was picked (or saved before).
  const repoId = fixedRepo ?? chosenRepo
  const repo = snapshot.repos.find((r) => r.id === repoId)
  const [base, setBase] = useState(existing?.baseBranch ?? repo?.defaultBranch ?? 'main')
  const flows = useRunnableFlows(repoId, runsFlow)
  const [flowId, setFlowId] = useState<string | undefined>(existing?.flow?.flowId)
  const [flowValues, setFlowValues] = useState<Record<string, string>>(existing?.flow?.inputs ?? {})
  const chosenFlow = runsFlow ? flows?.find((f) => f.id === flowId) : undefined
  const { preview: flowPreview, error: flowError } = useFlowPreview(chosenFlow?.id, repoId, base)
  const [timezone, setTimezone] = useState(existing?.timezone ?? localZone())
  const [startDate, setStartDate] = useState(existing?.state === 'finished' ? tomorrowInZone(timezone) : existing?.startDate ?? tomorrowInZone(timezone))
  const [recurrence, setRecurrence] = useState<Schedule['recurrence']>(existing?.recurrence ?? 'once')
  const [weekdays, setWeekdays] = useState<number[]>(existing?.weekdays ?? [new Date(`${startDate}T00:00:00Z`).getUTCDay()])
  const [dayOfMonth, setDayOfMonth] = useState(existing?.dayOfMonth ?? parseDate(startDate)?.d ?? 1)
  const [weekdaysEdited, setWeekdaysEdited] = useState(Boolean(existing))
  const [monthDayEdited, setMonthDayEdited] = useState(Boolean(existing?.dayOfMonth))
  const [time, setTime] = useState(existing?.time ?? '09:00')
  // G1 (O8): models hidden from the picker are left out here too; a schedule's saved model always stays.
  const hidden = snapshot.settings.hiddenModels ?? NO_HIDDEN
  const claude = pickerModels(modelsFor('claude'), hidden, existing?.model ? { agent: 'claude', model: existing.model } : undefined).shown
  const [model, setModel] = useState(existing?.model ?? claude.find((m) => m.id.includes('sonnet'))?.id ?? claude[0]?.id ?? '')
  const [maxMinutes, setMaxMinutes] = useState(existing?.maxMinutes ?? DEFAULT_MAX_MINUTES)
  const [afterRun, setAfterRun] = useState<AfterRun>(existing?.afterRun ?? 'keep')
  const [afterRunDeleteBranch, setAfterRunDeleteBranch] = useState(Boolean(existing?.afterRunDeleteBranch))
  const [busy, setBusy] = useState(false)
  // A proposal opens as what it proposes; "Change before approving" opens the form, where saving approves the changes.
  const proposal = existing && isProposedSchedule(existing) ? existing : undefined
  const [changing, setChanging] = useState(false)
  const close = () => openScheduleDialog(null)
  const changeStartDate = (value: string) => {
    setStartDate(value)
    const date = parseDate(value)
    if (!date) return
    if (!weekdaysEdited) setWeekdays([new Date(`${value}T00:00:00Z`).getUTCDay()])
    if (!monthDayEdited) setDayOfMonth(date.d)
  }
  const spec = { recurrence, startDate, weekdays, dayOfMonth, time, timezone }
  const specError = specProblem(spec, t)
  const problem = specError ?? (recurrence === 'once' && !nextRuns(spec, Date.now(), 1).length ? t('scheduleDialog.problem.pastOnce') : null)
  const preview = useMemo(() => (problem ? [] : previewRuns(spec, Date.now(), 3, t, t.locale)), [problem, recurrence, startDate, weekdays, dayOfMonth, time, timezone, t]) // eslint-disable-line react-hooks/exhaustive-deps
  const repeatHint = t(({
    once: 'scheduleDialog.hint.once',
    hourly: 'scheduleDialog.hint.hourly',
    daily: 'scheduleDialog.hint.daily',
    weekly: 'scheduleDialog.hint.weekly',
    monthly: 'scheduleDialog.hint.monthly'
  } as const satisfies Record<Schedule['recurrence'], PlainKey>)[recurrence])
  const placeholders = !runsFlow && template ? /\{\{[^}]+\}\}/.test(template.body) : false
  // A flow schedule while Flows are off: shown, not editable, saying where the switch is.
  if (existing?.flow && !flowsOn) return <FlowsOffScheduleDialog schedule={existing} onClose={close} />
  if (proposal && !changing) {
    // A flow's proposal is approved only once its run approval has loaded and could start, as saving a flow schedule
    // (flowStartReady), and always with the fingerprint shown, so nothing is approved unseen.
    const approvable = !proposal.flow || Boolean(chosenFlow && flowStartReady(flowPreview, flowValues))
    const approve = async () => {
      if (!approvable) return
      setBusy(true)
      const shown = proposal.flow ? scheduleFingerprintOfFlow(flowPreview!.fingerprint) : undefined
      const done = await attempt(async () => (await api.approveSchedule(proposal.id, shown), true))
      setBusy(false)
      if (done) close()
    }
    return (
      <ProposedScheduleDialog
        schedule={proposal}
        repoName={repo?.name}
        busy={busy}
        approvable={approvable}
        flowApproval={proposal.flow && chosenFlow ? <FlowApproval flow={chosenFlow} summary={flowPreview?.summary} error={flowError} /> : null}
        onApprove={() => void approve()}
        onChange={() => setChanging(true)}
        onClose={close}
      />
    )
  }
  if (!template && !runsFlow && !choosing) return null

  const changed = existing?.pausedKind === 'changed' || existing?.pausedKind === 'failures'
  const ready = !problem && Boolean(repo) && Boolean(base.trim()) && !busy && (runsFlow ? Boolean(chosenFlow) && flowStartReady(flowPreview, flowValues) : Boolean(template) && !placeholders && Boolean(model))
  const save = async () => {
    setBusy(true)
    const done = await attempt(async () => {
      const what = runsFlow && chosenFlow ? { flow: { flowId: chosenFlow.id, flowSource: chosenFlow.source, flowName: chosenFlow.name, inputs: flowValues } } : { templateId, templateName: template!.name }
      // A flow's own `[after]` says what follows a run, so the schedule keeps its workspaces; and saving approves exactly the
      // run approval shown, so a flow changed since the preview is refused rather than approved unseen.
      const after = runsFlow ? { afterRun: 'keep' as const, afterRunDeleteBranch: false } : { afterRun, afterRunDeleteBranch: afterRun !== 'keep' && afterRunDeleteBranch }
      const shown = runsFlow && flowPreview ? scheduleFingerprintOfFlow(flowPreview.fingerprint) : undefined
      await api.saveSchedule({ ...what, repoId, baseBranch: base, recurrence, startDate, weekdays, dayOfMonth, time, timezone, agent: 'claude', model: runsFlow ? '' : model, maxMinutes, ...after }, existing?.id, shown)
      return true
    })
    setBusy(false)
    if (done) close()
  }
  const name = runsFlow ? (chosenFlow ? flowTitle(chosenFlow, t) : existing?.flow?.flowName ?? t('newWorkspace.startWith.flow')) : (template?.name ?? t('scheduleDialog.newName'))

  const codex = pickerModels(modelsFor('codex'), hidden).shown
  const weekdayLabel = `${uid}-weekdays`
  return (
    <Dialog
      title={t('scheduleDialog.title', { name })}
      onClose={close}
      size="lg"
      className="dlg schedule-modal"
      headerExtra={<span className="faint small">{t('scheduleDialog.onlyWhileOpen')}</span>}
      footer={
        <>
          {existing && (
            <Button
              variant="danger"
              className="dlg-start"
              disabled={busy}
              onClick={() => void attempt(async () => (await api.deleteSchedule(existing.id), openScheduleDialog(null), true))}
            >
              {t('scheduleDialog.delete')}
            </Button>
          )}
          <Button onClick={close}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!ready} onClick={() => void save()}>
            {changed ? t('scheduleDialog.reapprove') : existing?.state === 'finished' ? t('scheduleDialog.scheduleAgain') : existing ? t('scheduleDialog.saveApprove') : t('scheduleDialog.approve')}
          </Button>
        </>
      }
    >
      {proposal ? (
        <Callout tone="warn" role="status">
          {t('scheduleDialog.proposal.notice', { name: proposal.proposedBy?.name ?? '' })}
        </Callout>
      ) : existing?.pausedReason && (
        <Callout tone="error" role="alert">
          {existing.pausedReason}
        </Callout>
      )}
      {placeholders && (
        <Callout tone="error" role="alert">
          {t('scheduleDialog.placeholders', { placeholders: '{{placeholders}}' })}
        </Callout>
      )}
      {flowsOn && (
        <Segmented
          label={t('scheduleDialog.target')}
          value={runsFlow ? 'flow' : 'template'}
          options={[
            { value: 'template', label: t('scheduleDialog.target.template'), disabled: !template && !choosing },
            { value: 'flow', label: t('scheduleDialog.target.flow') }
          ]}
          onChange={(next) => {
            setTarget(next)
            // A3: back on a repository's own template, its repository (and that one's base branch) comes back with it.
            const fixed = next === 'template' && template?.source === 'repo' ? template.repoId : undefined
            if (fixed && fixed !== chosenRepo) {
              setRepoId(fixed)
              setBase(snapshot.repos.find((r) => r.id === fixed)?.defaultBranch ?? 'main')
            }
          }}
        />
      )}
      {choosing && !runsFlow && (
        <Field label={t('scheduleDialog.pickTemplate')}>
          {(control) => (
            <Select
              {...control}
              className="dlg-fill"
              value={templateId}
              onChange={(id) => {
                setPickedTemplate(id)
                const tpl = allTemplates.find((x) => x.id === id)
                const fixed = tpl?.source === 'repo' ? tpl.repoId : undefined
                if (fixed) setBase(snapshot.repos.find((r) => r.id === fixed)?.defaultBranch ?? 'main')
              }}
              options={[
                { value: '', label: t('scheduleDialog.pickTemplateNone'), disabled: true },
                ...allTemplates.map((x) => ({ value: x.id, label: x.source === 'repo' ? `${x.name} · ${snapshot.repos.find((r) => r.id === x.repoId)?.name ?? ''}` : x.name }))
              ]}
            />
          )}
        </Field>
      )}
      <div className="schedule-row">
        <Field label={t('scheduleDialog.starts')}>{(control) => <TextInput {...control} type="date" width={165} value={startDate} onChange={(e) => changeStartDate(e.target.value)} />}</Field>
        <Field label={t('scheduleDialog.time')}>{(control) => <TextInput {...control} type="time" width={115} value={time} onChange={(e) => setTime(e.target.value)} />}</Field>
        <Field label={t('scheduleDialog.timezone')} className="schedule-grow">
          {(control) => <Select {...control} className="dlg-fill" value={timezone} onChange={setTimezone} options={zones(timezone).map((z) => ({ value: z, label: z }))} />}
        </Field>
      </div>
      <Field label={t('scheduleDialog.repeat')}>
        {(control) => <Select {...control} width={165} value={recurrence} onChange={setRecurrence} options={REPEAT_OPTIONS.map((option) => ({ value: option.value, label: t(option.label) }))} />}
      </Field>
      {recurrence === 'weekly' && (
        <div className="dlg-group" role="group" aria-labelledby={weekdayLabel}>
          <span id={weekdayLabel} className="dlg-label">
            {t('scheduleDialog.on')}
          </span>
          <div className="weekday-row">
            {DAY_ORDER.map((d) => (
              <ChipButton key={d} pressed={weekdays.includes(d)} onClick={() => (setWeekdaysEdited(true), setWeekdays((now) => (now.includes(d) ? now.filter((x) => x !== d) : [...now, d])))}>
                {weekdayShort(d, t.locale)}
              </ChipButton>
            ))}
          </div>
        </div>
      )}
      {recurrence === 'monthly' && (
        <Field label={t('scheduleDialog.onDay')}>
          {(control) => (
            <Select
              {...control}
              width={90}
              value={String(dayOfMonth)}
              onChange={(value) => (setMonthDayEdited(true), setDayOfMonth(Number(value)))}
              options={Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: ordinal(i + 1, t, t.locale) }))}
            />
          )}
        </Field>
      )}
      <div className="faint small schedule-cadence-hint">{repeatHint}</div>
      <div className="dlg-group">
        <span className="dlg-label">{recurrence === 'once' ? t('scheduleDialog.nextRun') : t('scheduleDialog.nextRuns')}</span>
        {problem ? (
          <div className="faint small">{problem}</div>
        ) : (
          <div className="cron-preview">
            {preview.map((p) => (
              <span key={p.at}>
                {p.label} {p.note && <span className="faint">{p.note}</span>}
              </span>
            ))}
          </div>
        )}
        {recurrence !== 'hourly' && recurrence !== 'once' && <small className="dlg-hint">{t('scheduleDialog.dstNote')}</small>}
      </div>
      <div className="schedule-row">
        <Field label={t('scheduleDialog.repoBase')} className="schedule-grow">
          {(control) => (
            <span className="schedule-pair">
              <Select
                {...control}
                value={repoId}
                disabled={Boolean(fixedRepo)}
                onChange={(id) => (setRepoId(id), setBase(snapshot.repos.find((r) => r.id === id)?.defaultBranch ?? 'main'))}
                options={snapshot.repos.map((r) => ({ value: r.id, label: r.name }))}
              />
              <TextInput value={base} aria-label={t('scheduleDialog.baseBranch')} onChange={(e) => setBase(e.target.value)} />
            </span>
          )}
        </Field>
        {!runsFlow && (
        <Field label={t('scheduleDialog.model')} className="schedule-grow">
          {(control) => (
            <Select
              {...control}
              className="dlg-fill"
              value={model}
              onChange={setModel}
              options={[
                ...claude.map((m) => ({ value: m.id, label: t('scheduleDialog.modelClaude', { model: m.label }) })),
                ...codex.map((m) => ({ value: m.id, label: t('scheduleDialog.modelNoApprovals', { model: m.label }), disabled: true }))
              ]}
            />
          )}
        </Field>
        )}
        {!runsFlow && (
        <Field label={t('scheduleDialog.maxDuration')}>
          {(control) => (
            <Select
              {...control}
              value={String(maxMinutes)}
              onChange={(value) => setMaxMinutes(Number(value))}
              options={[...new Set([...MAX_DURATION_CHOICES, maxMinutes])]
                .sort((a, b) => a - b)
                .map((m) => ({ value: String(m), label: m >= 60 ? t('scheduleDialog.durationHours', { hours: m / 60 }) : t('scheduleDialog.durationMinutes', { minutes: m }) }))}
            />
          )}
        </Field>
        )}
      </div>
      {runsFlow && (
        <div className="schedule-flow">
          {flows === null ? null : flows.length === 0 ? (
            <Callout tone="info" role="status">
              {t('newWorkspace.flow.none')}
            </Callout>
          ) : (
            <FlowPicker
              legend={t('newWorkspace.flow.label')}
              flows={flows}
              value={flowId}
              onChange={(id) => {
                setFlowId(id)
                setFlowValues({})
              }}
            />
          )}
          {chosenFlow && (
            <>
              <FlowInputFields preview={flowPreview} values={flowValues} onChange={setFlowValues} />
              <FlowApproval flow={chosenFlow} summary={flowPreview?.summary} error={flowError} />
              <Callout tone="info" role="note">
                {t('scheduleDialog.flow.limits')}
              </Callout>
            </>
          )}
        </div>
      )}
      {!runsFlow && (
      <div className="schedule-after">
        <RadioList<AfterRun>
          legend={t('scheduleDialog.afterRun')}
          value={afterRun}
          onChange={setAfterRun}
          options={[
            { value: 'keep', label: t('scheduleDialog.afterRun.keep'), description: t('scheduleDialog.afterRun.keepHint') },
            { value: 'archive', label: t('scheduleDialog.afterRun.archive'), description: t('scheduleDialog.afterRun.archiveHint') },
            { value: 'delete-unchanged', label: t('scheduleDialog.afterRun.deleteUnchanged'), description: t('scheduleDialog.afterRun.deleteUnchangedHint') }
          ]}
        />
        {afterRun !== 'keep' && (
          <Checkbox checked={afterRunDeleteBranch} onChange={(e) => setAfterRunDeleteBranch(e.target.checked)}>
            {t('scheduleDialog.afterRun.deleteBranch')}
          </Checkbox>
        )}
      </div>
      )}
      <Callout>
        <div>{t.rich('scheduleDialog.rules.run', { freshWorkspace: <b>{t('scheduleDialog.rules.freshWorkspace')}</b>, auto: <b>{t('scheduleDialog.rules.auto')}</b>, stopsTheRun: <b>{t('scheduleDialog.rules.stopsTheRun')}</b> })}</div>
        <div>{t('scheduleDialog.rules.limits')}</div>
        <div>{t('scheduleDialog.rules.pauses')}</div>
      </Callout>
      {!runsFlow && template && repo && (
        <TemplateApproval
          request={{ templateId, templateName: template.name, repoId, baseBranch: base, recurrence, startDate, weekdays, dayOfMonth, time, timezone, agent: 'claude', model, maxMinutes }}
        />
      )}
    </Dialog>
  )
}

/**
 * An outside agent's proposal (docs/agent-access.md §7), as it would run: when, on what, the model, the time limit and what
 * happens after a run (a flow: its inputs and what each run approves). Approve is the ordinary approval, which records the
 * fingerprint; nothing ran before it.
 */
function ProposedScheduleDialog({ schedule: s, repoName, busy, approvable, flowApproval, onApprove, onChange, onClose }: {
  schedule: Schedule
  repoName: string | undefined
  busy: boolean
  // False until a flow's run approval has loaded and could start.
  approvable: boolean
  flowApproval: ReactNode
  onApprove: () => void
  onChange: () => void
  onClose: () => void
}) {
  const t = useT()
  const runs = previewRuns(specOf(s), Date.now(), 3, t, t.locale)
  const model = modelsFor('claude').find((m) => m.id === s.model)?.label ?? s.model
  const duration = s.maxMinutes >= 60 ? t('scheduleDialog.durationHours', { hours: s.maxMinutes / 60 }) : t('scheduleDialog.durationMinutes', { minutes: s.maxMinutes })
  const after = t(s.afterRun === 'archive' ? 'scheduleDialog.afterRun.archive' : s.afterRun === 'delete-unchanged' ? 'scheduleDialog.afterRun.deleteUnchanged' : 'scheduleDialog.afterRun.keep')
  const inputs = Object.entries(s.flow?.inputs ?? {})
  return (
    <Dialog
      title={t('scheduleDialog.title', { name: scheduleName(s) })}
      onClose={onClose}
      size="lg"
      className="dlg schedule-modal"
      headerExtra={<span className="faint small">{t('scheduleDialog.onlyWhileOpen')}</span>}
      footer={
        <>
          <Button variant="danger" className="dlg-start" disabled={busy} onClick={() => void attempt(async () => (await api.deleteSchedule(s.id), openScheduleDialog(null), true))}>
            {t('scheduleDialog.delete')}
          </Button>
          <Button disabled={busy} onClick={onChange}>
            {t('scheduleDialog.proposal.change')}
          </Button>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={busy || !approvable} onClick={onApprove}>
            {t('scheduleDialog.approve')}
          </Button>
        </>
      }
    >
      <Callout tone="warn" role="status">
        {t('scheduleDialog.proposal.notice', { name: s.proposedBy?.name ?? '' })}
      </Callout>
      <Card className="flow-run-summary">
        <dl className="flow-run-facts">
          <dt className="faint">{t('scheduleDialog.proposal.when')}</dt>
          <dd>{`${cadenceText(s, t, t.locale)} · ${s.timezone}`}</dd>
          <dt className="faint">{s.recurrence === 'once' ? t('scheduleDialog.nextRun') : t('scheduleDialog.nextRuns')}</dt>
          <dd>{runs.length ? runs.map((r) => r.label).join('; ') : t('scheduleDialog.problem.pastOnce')}</dd>
          <dt className="faint">{t('scheduleDialog.repoBase')}</dt>
          <dd>{`${repoName ?? t('automations.schedule.repoRemoved')} / ${s.baseBranch}`}</dd>
          {s.flow ? (
            <>
              <dt className="faint">{t('automations.schedule.flow')}</dt>
              <dd>{s.flow.flowName}</dd>
              {inputs.length > 0 && (
                <>
                  <dt className="faint">{t('scheduleDialog.proposal.inputs')}</dt>
                  <dd>{inputs.map(([name, value]) => `${name}: ${value}`).join(' · ')}</dd>
                </>
              )}
            </>
          ) : (
            <>
              <dt className="faint">{t('automations.schedule.template')}</dt>
              <dd>{scheduleName(s)}</dd>
              <dt className="faint">{t('scheduleDialog.model')}</dt>
              <dd>{t('scheduleDialog.modelClaude', { model })}</dd>
              <dt className="faint">{t('scheduleDialog.maxDuration')}</dt>
              <dd>{duration}</dd>
              <dt className="faint">{t('scheduleDialog.afterRun')}</dt>
              <dd>{s.afterRunDeleteBranch ? `${after} · ${t('scheduleDialog.afterRun.deleteBranch')}` : after}</dd>
            </>
          )}
        </dl>
      </Card>
      {s.flow ? (
        <>
          {flowApproval}
          <Callout tone="info" role="note">
            {t('scheduleDialog.flow.limits')}
          </Callout>
        </>
      ) : (
        <Callout>
          <div>{t.rich('scheduleDialog.rules.run', { freshWorkspace: <b>{t('scheduleDialog.rules.freshWorkspace')}</b>, auto: <b>{t('scheduleDialog.rules.auto')}</b>, stopsTheRun: <b>{t('scheduleDialog.rules.stopsTheRun')}</b> })}</div>
          <div>{t('scheduleDialog.rules.limits')}</div>
          <div>{t('scheduleDialog.rules.pauses')}</div>
        </Callout>
      )}
    </Dialog>
  )
}

/** A flow schedule while Flows are off: what it is and when it runs, read-only, and where to turn Flows back on. */
function FlowsOffScheduleDialog({ schedule, onClose }: { schedule: Schedule; onClose: () => void }) {
  const t = useT()
  return (
    <Dialog title={t('scheduleDialog.title', { name: scheduleName(schedule) })} onClose={onClose} className="dlg schedule-modal" footer={<Button onClick={onClose}>{t('common.close')}</Button>}>
      <Callout tone="info" role="status">
        {t('scheduleDialog.flowsOff')}
      </Callout>
      <div className="faint small">{cadenceText(schedule, t, t.locale)}</div>
    </Dialog>
  )
}

const ACTIVE = ['starting', 'running']

function runningFor(schedule: Schedule, occurrences: Occurrence[]): Occurrence | undefined {
  return occurrences.find((o) => o.scheduleId === schedule.id && ACTIVE.includes(o.state))
}

/** The newest finished run that still needs a look: stopped for you, timed out, uncertain, or failed. */
function attentionFor(schedule: Schedule, occurrences: Occurrence[]): Occurrence | undefined {
  const last = [...occurrences].reverse().find((o) => o.scheduleId === schedule.id && o.state !== 'skipped')
  return last && ['needs-you', 'uncertain', 'failed', 'timed-out'].includes(last.state) && last.workspaceId ? last : undefined
}

const STATE_LABEL: Partial<Record<Occurrence['state'], PlainKey>> = { 'needs-you': 'scheduledCard.state.needsYou', uncertain: 'scheduledCard.state.uncertain', failed: 'scheduledCard.state.failed', 'timed-out': 'scheduledCard.state.timedOut' }

/** "Every day at 09:00"; components pass useT()'s t and t.locale. */
export function cadenceText(s: Pick<Schedule, 'recurrence' | 'startDate' | 'time' | 'weekdays' | 'dayOfMonth'>, t: TFunction = storeT, locale: Locale = uiLocale()): string {
  switch (s.recurrence) {
    case 'once': return t('schedule.cadence.once', { date: s.startDate, time: s.time })
    case 'hourly': return t('schedule.cadence.hourly', { minute: s.time.slice(3) })
    case 'daily': return t('schedule.cadence.daily', { time: s.time })
    case 'weekly': {
      if (s.weekdays.length === 7) return t('schedule.cadence.daily', { time: s.time })
      if (s.weekdays.length === 5 && s.weekdays.every((d) => d >= 1 && d <= 5)) return t('schedule.cadence.weekdays', { time: s.time })
      return t('schedule.cadence.weekly', { days: weekdaysText(s.weekdays, t, locale), time: s.time })
    }
    case 'monthly': return t((s.dayOfMonth ?? 1) > 28 ? 'schedule.cadence.monthlyLate' : 'schedule.cadence.monthly', { day: ordinal(s.dayOfMonth ?? 1, t, locale), time: s.time })
  }
}

/** Home's Scheduled card: what is running, what is next, and what is paused and why. */
export function ScheduledCard({ repoId }: { repoId?: string }) {
  const t = useT()
  const { schedules, occurrences, workspaces, repos, flowRuns } = useStore((s) => s.snapshot!)
  const repoNames = useMemo(() => new Map(repos.map((r) => [r.id, r.name])), [repos])
  const mine = schedules.filter((s) => !repoId || s.repoId === repoId)
  // #11: armed usage-limit resumes are listed here too, first.
  const resumes = useLimitResumes(repoId)
  if (!mine.length && !resumes.length) return null
  return (
    <section className="home-card">
      <header className="home-card-head">
        <span className="home-card-title">{t('scheduledCard.title')}</span>
        <span className="home-card-hint">{t('scheduledCard.hint')}</span>
      </header>
      <LimitResumeRows sessions={resumes} />
      {mine.map((s) => {
        const run = runningFor(s, occurrences)
        const attention = attentionFor(s, occurrences)
        const last = [...occurrences].reverse().find((o) => o.scheduleId === s.id)
        const ageOccurrence = attention ?? (s.state === 'finished' ? last : undefined)
        // A flow schedule's run makes its workspace as its first step does: the run says which.
        const runWs = run?.flowRunId ? flowRuns?.find((r) => r.id === run.flowRunId)?.workspaceId : undefined
        const ws = workspaces.find((w) => w.id === (runWs ?? (run ?? attention)?.workspaceId))
        const nextAt = s.nextRunAt ? Date.parse(s.nextRunAt) : undefined
        const next = nextAt === undefined ? s.state === 'finished' ? t('scheduledCard.finished') : t('scheduledCard.paused') : nextPill(nextAt, s.timezone, t.locale)
        const lastLabel = STATE_LABEL[last?.state ?? 'completed']
        const finishedStatus = last?.state === 'skipped' ? t('scheduledCard.state.missed') : last?.state === 'completed' ? t('scheduledCard.state.completed') : last?.state === 'cancelled' ? t('scheduledCard.state.stopped') : lastLabel ? t(lastLabel) : t('scheduledCard.state.finished')
        const sub = [repoNames.get(s.repoId), cadenceText(s, t, t.locale), s.timezone, t('scheduledCard.upTo', { minutes: s.maxMinutes })].filter(Boolean).join(' · ')
        const attentionLabel = attention ? STATE_LABEL[attention.state] : undefined
        return (
          <div key={s.id} className="home-row">
            <Tag
              className="card-row-tag"
              tone={run ? 'info' : attention || (s.state === 'finished' && last?.state === 'skipped') ? 'warn' : 'neutral'}
              title={nextAt === undefined || run || attention ? undefined : formatRun(nextAt, s.timezone, t.locale)}
            >
              {run ? t('scheduledCard.state.running') : attention ? attentionLabel && t(attentionLabel) : s.state === 'finished' ? finishedStatus : next}
            </Tag>
            <div className="home-row-main">
              <div className="home-row-title">
                <span className="home-row-name">{scheduleName(s)}</span>
                {s.flow && <Tag>{t('scheduledCard.flow')}</Tag>}
                {ws && <span className="home-row-branch">{ws.name}</span>}
              </div>
              <div className="home-row-sub">
                {run
                  ? t('scheduledCard.runningFor', { minutes: Math.max(0, Math.round((Date.now() - Date.parse(run.startedAt ?? run.plannedAt)) / 60_000)), max: s.maxMinutes })
                  : attention
                    ? attention.reason
                    : isProposedSchedule(s)
                      ? t('automations.schedule.proposedBy', { name: s.proposedBy?.name ?? '' })
                      : s.state === 'paused'
                      ? s.pausedReason
                      : s.state === 'finished'
                        ? `${last?.reason ?? finishedStatus} · ${sub}`
                      : sub}
              </div>
            </div>
            <span className="home-row-age">{run ? t('scheduledCard.now') : s.state === 'paused' ? t('scheduledCard.paused') : ageOccurrence?.endedAt ? timeAgo(ageOccurrence.endedAt) : ''}</span>
            <div className="home-row-actions">
              {run ? (
                <Button size="sm" onClick={() => void attempt(() => api.stopScheduledRun(run.id))}>
                  {t('common.stop')}
                </Button>
              ) : (
                <>
                  {attention?.workspaceId && (
                    <Button size="sm" onClick={() => selectWorkspace(attention.workspaceId!)}>
                      {t('scheduledCard.review')}
                    </Button>
                  )}
                  {s.state === 'paused' ? (
                    <Button size="sm" onClick={() => openScheduleDialog({ scheduleId: s.id })}>
                      {t('scheduledCard.reviewEllipsis')}
                    </Button>
                  ) : (
                    <>
                      <LinkButton size="sm" onClick={() => openScheduleDialog({ scheduleId: s.id })}>
                        {s.state === 'finished' ? t('scheduleDialog.scheduleAgain') : t('common.edit')}
                      </LinkButton>
                      {s.state === 'finished' ? (
                        <LinkButton size="sm" onClick={() => void attempt(() => api.deleteSchedule(s.id))}>
                          {t('common.delete')}
                        </LinkButton>
                      ) : (
                        <LinkButton size="sm" onClick={() => void attempt(() => api.pauseSchedule(s.id))}>
                          {t('scheduledCard.pause')}
                        </LinkButton>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        )
      })}
    </section>
  )
}

/**
 * M14: what approving a template schedule lets each run do, shown before it is approved: the repository's setup script, its
 * check commands, the MCP servers it proposes and the integration accounts a run gets (as main fingerprints them).
 */
function TemplateApproval({ request }: { request: ScheduleRequest }) {
  const t = useT()
  const [view, setView] = useState<ScheduleFingerprintView | null>(null)
  const [error, setError] = useState('')
  const key = `${request.templateId}:${request.repoId}:${request.baseBranch}`
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      api.scheduleFingerprint(request).then(
        (next) => {
          if (!live) return
          setView(next)
          setError('')
        },
        (err: unknown) => live && setError(err instanceof Error ? err.message : String(err))
      )
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
    // Asked again when what runs, or where, changes; the times don't change what a run may do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  const s = view?.summary
  const none = <span className="faint">{t('scheduleDialog.approves.none')}</span>
  return (
    <Disclosure label={t('scheduleDialog.approves.title')}>
      {error ? (
        <Callout tone="error" role="alert">
          {error}
        </Callout>
      ) : !s ? (
        <p className="faint small">{t('settings.usage.reading')}</p>
      ) : (
        <dl className="schedule-approves">
          <dt>{t('scheduleDialog.approves.setup')}</dt>
          <dd>{s.setupScript.trim() ? <pre className="mono small">{s.setupScript}</pre> : none}</dd>
          <dt>{t('scheduleDialog.approves.checks')}</dt>
          <dd>
            {s.checks.length
              ? s.checks.map((c) => (
                  <div key={c.name}>
                    {c.name}: <code>{c.command}</code>
                  </div>
                ))
              : none}
          </dd>
          <dt>{t('scheduleDialog.approves.mcp')}</dt>
          <dd>{s.mcpServers.length ? s.mcpServers.join(', ') : none}</dd>
          <dt>{t('scheduleDialog.approves.integrations')}</dt>
          <dd>{s.integrations.length ? s.integrations.join(', ') : none}</dd>
        </dl>
      )}
    </Disclosure>
  )
}
