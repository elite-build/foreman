// One employee's page (docs/ai-employees.md §10): it leads with where the employee is (its hat, name, role and model, and
// one status line: "▲ Needs you: push max/launch-2.4", "Working on …"), then what of it waits for you as decision
// cards (components/DecisionCard.tsx), decided right here, then Ask <name> on one line, then its Overview, Tasks (▲ N while
// anything waits), Runs and Triggers. Pause or Resume, Edit and Remove from team… are in the header.
//
// A draft, or a definition changed since it was approved, has nothing to ask yet: its page is the plan (§5.3). Where Ask
// would be it says what the employee may do once approved, in plain words and only what is true for it (Can / Can't /
// Asks you first), when it runs, and its model; a changed one first lists each difference, old → new, wider ones tagged.
// "Approve <name>" is the header's main button; approving records the definition's fingerprint here at once.
//
// Edit is the precise form for every field: saving writes its file through the memory service, and a change to anything
// but its hat means approving it again.
import { Ban, Check, Hand } from 'lucide-react'
import { useState } from 'react'
import { quoteChanges } from '../../../../shared/diffSelection'
import { definitionChanges, planGroups } from '../../../../shared/employeeDecisions'
import { employeeMemoryFolder, employeeNameProblem, employeeProblems, employeePromptPath, employeeStatus, parseEmployee, type EmployeeDefinition, type EmployeeView } from '../../../../shared/employees'
import { formatDateTime, timeAgo } from '../../../../shared/i18n/time'
import { reposInSpace } from '../../../../shared/organizations'
import { employeeInstructions, jobPrompt } from '../../../../shared/employeePrompts'
import { useT } from '../../i18n'
import { api, attempt, openEmployees, openMemory, showToast, useStore } from '../../store'
import { markClean, useUnsaved } from '../../unsaved'
import { employeeActivity } from '../../../../shared/employeeWork'
import { Button, Callout, Card, Dialog, Disclosure, Field, HardHat, LinkButton, Status, Tab, TabList, TabPanel, Tabs, Tag, TextInput, type HardHatColour } from '../../ui'
import { AskEmployee, EmployeeRuns, EmployeeTasks } from './EmployeeWork'
import { DecisionCards, useDecisionItems } from './EmployeeDecisions'
import { Markdown } from '../Markdown'
import { ActionRules } from './HeldActions'
import { AccessFields, CanDo, HatPicker, InstructionsField, WordFields } from './EmployeeFields'
import { TriggersField, TriggersTab } from './EmployeeTriggers'
import { SkillsTab, useEmployeeSkills } from './EmployeeSkills'
import type { EmployeesData } from './EmployeesView'
import { LeavesGroup } from './LeavesGroup'
import { EmployeeLearned } from './EmployeeLearned'
import { changeText, colourName, decisionWhat, jobName, modelText, planModel, planText, planWhen, workStatus } from './words'

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** The organization's repository names (its memory repository left out), its memory repository's name, and its employees. */
function useOrganization(orgId: string) {
  const snapshot = useStore((s) => s.snapshot!)
  const organization = snapshot.organizations?.find((o) => o.id === orgId)
  const repos = reposInSpace(snapshot.repos, snapshot.organizations ?? [], orgId)
    .filter((r) => r.id !== organization?.memoryRepoId)
    .map((r) => r.name)
  const memory = snapshot.repos.find((r) => r.id === organization?.memoryRepoId)?.name ?? ''
  const roster = snapshot.employees?.[orgId]?.employees ?? []
  return { repos, memory, roster, organization: organization?.name ?? '' }
}

export function EmployeePage({ orgId, employee, edit, data }: { orgId: string; employee: EmployeeView; edit: boolean; data: EmployeesData }) {
  const t = useT()
  const { repos, memory, roster, organization } = useOrganization(orgId)
  // The lifecycle as the snapshot has it now (the fetched view can be a moment behind).
  const live = roster.find((e) => e.id === employee.id)
  const e = live ? { ...employee, state: live.state, changed: live.changed, approvedAt: live.approvedAt, pausedKind: live.pausedKind, pausedDetail: live.pausedDetail } : employee
  const [retireOpen, setRetireOpen] = useState(false)
  const [approving, setApproving] = useState(false)
  const [approveError, setApproveError] = useState('')
  const [tab, setTab] = useState('overview')
  const skills = useEmployeeSkills(orgId, employee.id)
  const work = useStore((s) => s.snapshot!.employeeWork?.[orgId])
  const activity = employeeActivity(work, employee.id)
  const items = useDecisionItems(orgId, employee.id)
  const d = e.definition
  const name = e.name || e.id
  const status = employeeStatus(e)
  const word = workStatus(status, activity)
  const others = roster.filter((o) => o.id !== e.id).map((o) => ({ id: o.id, name: o.name }))
  const names = (id: string) => roster.find((o) => o.id === id)?.name || id
  // A draft or a changed definition: its page is the plan, and Approve is the header's main button.
  const reviewing = Boolean(d && e.state !== 'retired' && !e.problems.length && (e.state === 'draft' || e.changed))

  if (edit && d && e.state !== 'retired') return <EmployeeEdit orgId={orgId} employee={e} definition={d} repos={repos} memory={memory} organization={organization} data={data} />

  const approve = async () => {
    if (!e.fingerprint) return
    setApproving(true)
    setApproveError('')
    try {
      await api.approveEmployee(orgId, e.id, e.fingerprint)
      showToast(t('employees.approve.done', { name }))
      data.reload()
    } catch (err) {
      setApproveError(message(err))
    } finally {
      setApproving(false)
    }
  }

  // One line that says where it is: what waits for you, else what it works on, else its state.
  const what = decisionWhat(work, e.id, t)
  const line =
    status === 'draft' ? (
      <Status tone="off" label={t('employees.state.draftReview')} />
    ) : status === 'changed' ? (
      <Status tone="warn" label={t('employees.state.changedReview')} />
    ) : items.length ? (
      <Status tone="warn" label={what ? t('employees.head.needs', { what }) : t('employees.needsYou.count', { count: items.length })} />
    ) : activity.running && activity.current ? (
      <Status tone="info" label={t('employees.state.workingOn', { title: activity.current.title })} />
    ) : (
      <Status tone={word.tone} label={t(word.label)} />
    )
  const lastRun = activity.last ? t('employees.head.last', { when: timeAgo(activity.last.updatedAt, t.locale) }) : undefined

  return (
    <div className="employee-page">
      <div className="employee-page-head">
        <HardHat colour={e.colour as HardHatColour} size={64} />
        <div className="employee-page-who">
          <h2 className="employee-name">{name}</h2>
          <span className="employee-faint">{[e.role, d ? modelText(d.model.agent, d.model.model, t) : ''].filter(Boolean).join(' · ')}</span>
          <span className="employee-page-status">
            {line}
            {lastRun && <span className="employee-faint">{lastRun}</span>}
          </span>
        </div>
        <div className="employee-card-actions">
          {reviewing && (
            <Button variant="primary" disabled={approving || !e.fingerprint} onClick={() => void approve()}>
              {approving ? t('employees.approve.working') : t('employees.approve.named', { name })}
            </Button>
          )}
          {e.state === 'active' && <Button onClick={() => void attempt(() => api.pauseEmployee(orgId, e.id))}>{t('employees.action.pause')}</Button>}
          {e.state === 'paused' && <Button onClick={() => void attempt(() => api.resumeEmployee(orgId, e.id))}>{t('employees.action.resume')}</Button>}
          {e.state === 'retired' && (
            <Button
              onClick={() =>
                void attempt(async () => {
                  await api.bringBackEmployee(orgId, e.id)
                  showToast(t('employees.bringBack.done', { name }))
                })
              }
            >
              {t('employees.bringBack.action', { name })}
            </Button>
          )}
          {d && e.state !== 'retired' && (
            <Button variant="ghost" onClick={() => openEmployees({ orgId, page: 'employee', id: e.id, edit: true })}>
              {t('common.edit')}
            </Button>
          )}
          {e.state !== 'retired' && (
            <Button variant="ghost" onClick={() => setRetireOpen(true)}>
              {t('employees.action.removeFromTeam')}
            </Button>
          )}
        </div>
      </div>

      {approveError && (
        <Callout tone="error" role="alert">
          {approveError}
        </Callout>
      )}
      {e.problems.length > 0 && (
        <Callout
          tone="error"
          role="alert"
          title={t('employees.employee.problemsTitle', { path: e.path })}
          actions={
            <Button size="sm" onClick={() => openMemory(orgId)}>
              {t('employees.employee.openMemory')}
            </Button>
          }
        >
          <ul className="employee-plan-bullets">
            {e.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <p>{t('employees.employee.problemsBody')}</p>
        </Callout>
      )}
      {e.changed && !e.problems.length && !d && (
        <Callout tone="warn" role="status" title={t('employees.employee.changedTitle')}>
          <p>{t('employees.employee.changedBody')}</p>
        </Callout>
      )}
      {e.state === 'retired' && <Callout tone="neutral">{t('employees.employee.retiredNote', { memory })}</Callout>}

      {items.length > 0 && (
        <section className="team-needs-you" aria-labelledby={`employee-needs-${e.id}`}>
          <h3 id={`employee-needs-${e.id}`} className="employee-subheading">
            {t('employees.needsYou.count', { count: items.length })}
          </h3>
          <DecisionCards orgId={orgId} items={items} label={t('employees.needsYou.of', { name })} />
        </section>
      )}

      {reviewing && d ? <EmployeeReview employee={e} definition={d} memory={memory} organization={organization} names={names} /> : d && e.state !== 'retired' && <AskEmployee orgId={orgId} employee={e} definition={d} />}

      <Tabs value={tab} onChange={setTab}>
        <TabList label={t('employees.tabs.label', { name })}>
          <Tab value="overview">{t('employees.tabs.overview')}</Tab>
          <Tab value="tasks">
            {t('employees.tabs.tasks')}
            {items.length > 0 && <Status className="employee-tab-mark" tone="warn" label={t('employees.tabs.waiting', { count: items.length })} />}
          </Tab>
          <Tab value="runs">{t('employees.tabs.runs')}</Tab>
          <Tab value="triggers">{t('employees.tabs.triggers')}</Tab>
          <Tab value="skills">{skills.skills?.length ? t('employees.tabs.skillsCount', { count: skills.skills.length }) : t('employees.tabs.skills')}</Tab>
        </TabList>
        <TabPanel value="skills" className="employee-tab">
          <SkillsTab orgId={orgId} employee={e} skills={skills.skills} reload={skills.reload} />
        </TabPanel>
        <TabPanel value="triggers" className="employee-tab">
          <TriggersTab orgId={orgId} employee={e} />
        </TabPanel>
        <TabPanel value="tasks" className="employee-tab">
          <EmployeeTasks orgId={orgId} employee={e} />
        </TabPanel>
        <TabPanel value="runs" className="employee-tab">
          <EmployeeRuns orgId={orgId} employee={e} />
        </TabPanel>
        <TabPanel value="overview" className="employee-tab">
          {d && (
            <div className="employee-sections">
              {d.description && <p className="employee-description">{d.description}</p>}
              <Card as="section" className="employee-section" aria-labelledby="employee-duties">
                <h3 id="employee-duties" className="employee-subheading">
                  {t('employees.field.responsibilities')}
                </h3>
                {d.responsibilities.length ? (
                  <ul className="employee-plan-bullets">
                    {d.responsibilities.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="employee-faint">{t('employees.employee.noResponsibilities')}</p>
                )}
                {d.personality && <p className="employee-faint">{t('employees.employee.personality', { personality: d.personality })}</p>}
                {d.ask_me_about && <p className="employee-faint">{t('employees.employee.askMeAbout', { topics: d.ask_me_about })}</p>}
              </Card>
              {/* A draft's plan is above, in plain words; an approved employee's is here, with each rule. */}
              {!reviewing && (
                <>
                  <Card as="section" className="employee-section" aria-labelledby="employee-can">
                    <h3 id="employee-can" className="employee-subheading">
                      {t('employees.can.heading', { name })}
                    </h3>
                    <CanDo value={d} repos={repos} others={others} heading={t('employees.can.heading', { name })} />
                  </Card>
                  <Card as="section" className="employee-section" aria-labelledby="employee-actions">
                    <h3 id="employee-actions" className="employee-subheading">
                      {t('employees.rules.heading')}
                    </h3>
                    <ActionRules definition={d} />
                  </Card>
                </>
              )}
              <Card as="section" className="employee-section" aria-labelledby="employee-approval">
                <h3 id="employee-approval" className="employee-subheading">
                  {t('employees.employee.approval')}
                </h3>
                <p>
                  {e.approvedAt && e.state !== 'draft'
                    ? t('employees.employee.approvedAt', { date: formatDateTime(e.approvedAt, t.locale, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) })
                    : t('employees.employee.notApproved')}
                </p>
                <p className="employee-faint">{t('employees.employee.model', { model: modelText(d.model.agent, d.model.model, t) })}</p>
                <p className="employee-faint">
                  {t.rich('employees.employee.notes', {
                    notes: (
                      <LinkButton key="notes" underline title={`${employeeMemoryFolder(e.id)}/`} onClick={() => openMemory(orgId)}>
                        {t('employees.employee.notesLink', { name })}
                      </LinkButton>
                    ),
                    memory
                  })}
                </p>
                <p className="employee-faint">{t('employees.employee.definitionIn', { name, memory })}</p>
              </Card>
              <Disclosure label={t('employees.field.instructions')}>
                <Told definition={d} name={name} organization={organization} />
              </Disclosure>
              {!reviewing && e.state !== 'draft' && <EmployeeLearned orgId={orgId} employeeId={e.id} name={name} />}
            </div>
          )}
        </TabPanel>
      </Tabs>

      {retireOpen && (
        <Dialog
          title={t('employees.retire.title', { name })}
          closeLabel={t('common.close')}
          onClose={() => setRetireOpen(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setRetireOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setRetireOpen(false)
                  void attempt(() => api.retireEmployee(orgId, e.id))
                }}
              >
                {t('employees.retire.confirm')}
              </Button>
            </>
          }
        >
          <p>{t('employees.retire.body', { name })}</p>
        </Dialog>
      )}
    </div>
  )
}

const GROUP_LABEL = { can: 'employees.plan.can', cant: 'employees.plan.cant', asks: 'employees.plan.asks' } as const
const GROUP_ICON = { can: Check, cant: Ban, asks: Hand }

/**
 * A draft's or a changed employee's page, where Ask would be (§5.3): what changed since it was approved, old → new, each
 * widening tagged "Wider" in words; then what it may do once approved, in three groups and only what is true for its
 * definition, and what it sends off this computer without asking, in a group of its own; when it runs and its limits; its model on one line; what it is told and what approval doesn't cover.
 */
export function EmployeeReview({ employee: e, definition: d, memory, organization, names }: { employee: EmployeeView; definition: EmployeeDefinition; memory: string; organization: string; names: (id: string) => string }) {
  const t = useT()
  const name = e.name || e.id
  const before = e.changed && e.approvedText !== undefined ? parseEmployee(e.approvedText, t, e.approvedPrompt ?? null).definition : undefined
  const changes = before ? definitionChanges(before, d) : []
  const groups = planText(planGroups(d), { memory, organization, names }, t)
  const when = planWhen(d, t)
  return (
    <>
      {e.changed && (
        <Card as="section" stripe="warn" className="employee-section employee-changed" aria-labelledby={`employee-changed-${e.id}`}>
          <h3 id={`employee-changed-${e.id}`} className="employee-subheading">
            {e.approvedAt ? t('employees.changed.heading', { date: formatDateTime(e.approvedAt, t.locale, { day: 'numeric', month: 'short' }) }) : t('employees.employee.changedTitle')}
          </h3>
          <p className="employee-faint">{t('employees.changed.body', { name })}</p>
          {changes.length > 0 ? (
            <dl className="employee-changes">
              {changes.map((c, i) => {
                const words = changeText(c, before!, d, { names }, t)
                return (
                  <div key={i} className="employee-change">
                    <dt>{words.label}</dt>
                    <dd>
                      {words.tag !== 'reworded' && (
                        <>
                          <span className="employee-change-old">{words.before}</span>
                          <span aria-hidden="true">→</span>
                          <span className="sr-only">{t('employees.changed.becomes')}</span>
                          <span>{words.after}</span>
                        </>
                      )}
                      {words.tag && <Tag tone={words.tag === 'wider' ? 'warn' : 'outline'}>{t(words.tag === 'wider' ? 'employees.changed.wider' : 'employees.changed.reworded')}</Tag>}
                    </dd>
                  </div>
                )
              })}
            </dl>
          ) : (
            !before && <p>{t('employees.employee.diffUnavailable')}</p>
          )}
          {e.approvedText !== undefined && e.text !== null && (
            <Disclosure quiet label={t('employees.changed.exact')}>
              {e.approvedText !== e.text && <DefinitionDiff before={e.approvedText} after={e.text} path={e.path} />}
              {e.approvedPrompt !== undefined && e.prompt !== null && e.approvedPrompt !== e.prompt && <DefinitionDiff before={e.approvedPrompt} after={e.prompt} path={employeePromptPath(e.id)} />}
            </Disclosure>
          )}
        </Card>
      )}
      <Card as="section" className="employee-section employee-review" aria-labelledby={`employee-plan-${e.id}`}>
        <h3 id={`employee-plan-${e.id}`} className="employee-subheading">
          {t('employees.plan.heading', { name })}
        </h3>
        <div className="employee-plan-groups">
          {(['can', 'cant', 'asks'] as const).map((group) => {
            const Icon = GROUP_ICON[group]
            return (
              <section key={group} className="employee-plan-group" aria-labelledby={`employee-plan-${e.id}-${group}`}>
                <h4 id={`employee-plan-${e.id}-${group}`} className="employee-plan-group-title">
                  <Icon size={14} aria-hidden /> {t(GROUP_LABEL[group])}
                </h4>
                <ul className="employee-plan-bullets">
                  {groups[group].map((line, i) => (
                    <li key={i}>
                      {line.text}
                      {line.detail && <span className="employee-faint"> {line.detail}</span>}
                    </li>
                  ))}
                </ul>
              </section>
            )
          })}
        </div>
        <LeavesGroup id={`employee-plan-${e.id}-leaves`} name={name} lines={groups.leaves} foot={t('employees.plan.leaves.edit', { name })} />
        <dl className="employee-plan-list">
          <dt>{t('employees.plan.when')}</dt>
          <dd>
            <span>{when.when}</span>
            <span className="employee-faint">{when.attended}</span>
          </dd>
          <dt>{t('employees.approve.model')}</dt>
          <dd>{planModel(d, t)}</dd>
        </dl>
        <Disclosure quiet label={t('employees.plan.told', { name })}>
          <Told definition={d} name={name} organization={organization} />
        </Disclosure>
        <Disclosure quiet label={t('employees.approve.notCovered')}>
          <ul className="employee-plan-bullets">
            <li>{d.triggers?.length ? t('employees.approve.notCovered1Triggers') : t('employees.approve.notCovered1')}</li>
            <li>{t('employees.approve.notCovered2')}</li>
            <li>{t('employees.approve.notCovered3')}</li>
            <li>{t('employees.approve.notCovered4')}</li>
            <li>{t('employees.approve.notCovered5')}</li>
          </ul>
        </Disclosure>
        <p className="employee-faint">{t('employees.approve.local')}</p>
      </Card>
    </>
  )
}

/**
 * What the employee is told under Foreman's own words, as a run is (shared/employeePrompts): a job's prompt, then what
 * the organization adds, saying so; or its own prompt.
 */
function Told({ definition: d, name, organization }: { definition: EmployeeDefinition; name: string; organization: string }) {
  const t = useT()
  const text = employeeInstructions(d, organization)
  return (
    <>
      {d.template && <p className="employee-faint">{t('employees.employee.fromJob', { name, job: jobName(d.template, t), organization })}</p>}
      {text ? (
        <div className="employee-instructions">
          <Markdown text={text} />
        </div>
      ) : (
        <p className="employee-faint">{t('employees.employee.noInstructions')}</p>
      )}
    </>
  )
}

/** What changed in the file since it was approved: changed lines with one line around each, the rest folded. */
export function DefinitionDiff({ before, after, path }: { before: string; after: string; path: string }) {
  const t = useT()
  const changes = quoteChanges(before.replace(/\n$/, '').split('\n'), after.replace(/\n$/, '').split('\n'), 1)
  const near = (i: number) => changes.slice(Math.max(0, i - 1), i + 2).some((c) => c.kind !== 'same')
  const rows: ({ kind: 'same' | 'add' | 'del'; text: string } | null)[] = []
  changes.forEach((c, i) => {
    if (c.kind !== 'same' || near(i)) rows.push(c)
    else if (rows[rows.length - 1] !== null) rows.push(null)
  })
  return (
    <ol className="employee-diff" aria-label={t('employees.employee.diff', { path })}>
      {rows.map((row, i) =>
        row === null ? (
          <li key={i} className="employee-diff-gap" aria-hidden>
            …
          </li>
        ) : (
          <li key={i} className="employee-diff-line mono">
            <span aria-hidden>{row.kind === 'add' ? '+ ' : row.kind === 'del' ? '− ' : '  '}</span>
            {row.kind !== 'same' && <span className="sr-only">{row.kind === 'add' ? t('employees.diff.added') : t('employees.diff.removed')} </span>}
            {row.text || ' '}
          </li>
        )
      )}
    </ol>
  )
}

/** The precise form for every field (§5.3: the step-by-step form survives as Edit). */
function EmployeeEdit({ orgId, employee, definition, repos, memory, organization, data }: { orgId: string; employee: EmployeeView; definition: EmployeeDefinition; repos: string[]; memory: string; organization: string; data: EmployeesData }) {
  const t = useT()
  const roster = useStore((s) => s.snapshot!.employees?.[orgId]?.employees ?? [])
  const [draft, setDraft] = useState<EmployeeDefinition>(definition)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const others = roster.filter((o) => o.id !== employee.id).map((o) => ({ id: o.id, name: o.name }))
  const worn = roster.filter((o) => o.id !== employee.id && o.state !== 'retired' && o.colour).map((o) => ({ colour: o.colour, name: o.name || o.id }))
  const nameProblem = employeeNameProblem(draft.name, others, employee.id)
  const nameError = nameProblem === 'empty' ? t('employees.name.empty') : nameProblem === 'long' ? t('employees.name.long') : nameProblem === 'taken' ? t('employees.name.taken') : undefined
  const problems = employeeProblems({ ...draft, name: draft.name.trim() || draft.id }, t)
  const approved = employee.state === 'active' || employee.state === 'paused'
  const close = () => openEmployees({ orgId, page: 'employee', id: employee.id })
  const unsavedId = `employee-edit:${orgId}:${employee.id}`
  // `over`: H23 "Save mine over it": written over the version saved meanwhile, read again just now. True once saved.
  const save = async (over = false): Promise<boolean> => {
    setSaving(true)
    setError('')
    try {
      const now = over ? (await api.listEmployees(orgId)).employees.find((x) => x.id === employee.id) : undefined
      if (over && !now) throw new Error(t('employees.edit.gone'))
      const result = await api.updateEmployee(orgId, employee.id, draft, now?.blob ?? employee.blob, now ? now.promptBlob : employee.promptBlob)
      if (!result.ok) {
        setConflict(true)
        return false
      }
      setConflict(false)
      showToast(t('employees.edit.saved', { path: employee.path }))
      data.reload()
      markClean(unsavedId)
      close()
      return true
    } catch (err) {
      setError(message(err))
      return false
    } finally {
      setSaving(false)
    }
  }
  // H9: words typed here ask before X, Back, a crumb or a sidebar row leaves them.
  const dirty = JSON.stringify(draft) !== JSON.stringify(definition)
  useUnsaved(unsavedId, { scope: 'page', label: t('employees.edit.title', { name: employee.name || employee.id }), dirty: dirty && !conflict, save: () => save() })
  return (
    <div className="employee-page">
      <h2 className="employee-name">{t('employees.edit.title', { name: employee.name || employee.id })}</h2>
      {approved && <Callout tone="info">{t('employees.edit.reapprove')}</Callout>}
      {error && (
        <Callout tone="error" role="alert">
          {error}
        </Callout>
      )}
      {conflict && (
        <Callout
          tone="warn"
          role="alert"
          title={t('employees.edit.conflictTitle')}
          actions={
            <>
              <Button size="sm" variant="primary" disabled={saving || Boolean(nameProblem) || problems.length > 0} onClick={() => void save(true)}>
                {t('employees.edit.saveOver')}
              </Button>
              <Button
                size="sm"
                disabled={saving}
                onClick={() => {
                  setConflict(false)
                  markClean(unsavedId)
                  data.reload()
                  close()
                }}
              >
                {t('employees.edit.takeSaved')}
              </Button>
            </>
          }
        >
          {t('employees.edit.conflict', { path: employee.path })}
        </Callout>
      )}
      <Card as="section" className="employee-section" aria-labelledby="employee-edit-who">
        <h3 id="employee-edit-who" className="employee-subheading">
          {t('employees.edit.sectionWho')}
        </h3>
        <WordFields value={draft} onChange={setDraft} nameError={nameError} />
        <Disclosure label={t('employees.draft.hat', { colour: colourName(draft.look.colour, t) })}>
          <HatPicker legend={t('employees.hat.legend')} value={draft.look.colour} onChange={(colour) => setDraft({ ...draft, look: { family: 'hardhat', colour } })} worn={worn} />
        </Disclosure>
      </Card>
      <Card as="section" className="employee-section" aria-labelledby="employee-edit-instructions">
        <h3 id="employee-edit-instructions" className="employee-subheading">
          {t('employees.field.instructions')}
        </h3>
        {draft.template ? (
          <>
            <Disclosure quiet label={t('employees.field.jobPrompt', { job: jobName(draft.template, t) })}>
              <div className="employee-instructions">
                <Markdown text={jobPrompt(draft.template)} />
              </div>
            </Disclosure>
            <InstructionsField
              label={t('employees.field.additions', { organization })}
              description={t('employees.field.additionsHint', { name: employee.name || employee.id, job: jobName(draft.template, t) })}
              value={draft.instructions}
              onChange={(instructions) => setDraft({ ...draft, instructions })}
            />
          </>
        ) : (
          <InstructionsField value={draft.instructions} onChange={(instructions) => setDraft({ ...draft, instructions })} />
        )}
        <Field label={t('employees.field.persona')} description={t('employees.field.personaHint')}>
          {(c) => (
            <TextInput
              {...c}
              mono
              value={draft.persona ?? ''}
              onChange={(ev) => {
                const { persona: _persona, ...rest } = draft
                setDraft(ev.target.value ? { ...rest, persona: ev.target.value } : rest)
              }}
            />
          )}
        </Field>
      </Card>
      <Card as="section" className="employee-section" aria-labelledby="employee-edit-access">
        <h3 id="employee-edit-access" className="employee-subheading">
          {t('employees.edit.sectionAccess')}
        </h3>
        <AccessFields value={draft} onChange={setDraft} sections={['model', 'repos', 'memory', 'profile', 'actions']} repos={repos} others={others} />
      </Card>
      <Card as="section" className="employee-section" aria-labelledby="employee-edit-triggers">
        <h3 id="employee-edit-triggers" className="employee-subheading">
          {t('employees.tabs.triggers')}
        </h3>
        <TriggersField value={draft} onChange={setDraft} approved={approved} />
      </Card>
      {problems.length > 0 && (
        <Callout tone="warn" role="status" title={t('employees.new.problems')}>
          <ul className="employee-plan-bullets">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Callout>
      )}
      <div className="new-employee-footer">
        <span className="employee-faint">{t('employees.employee.definitionIn', { name: employee.name || employee.id, memory })}</span>
        <Button
          variant="ghost"
          disabled={saving}
          onClick={() => {
            // Cancel is the choice to drop the edits: it doesn't ask.
            markClean(unsavedId)
            close()
          }}
        >
          {t('common.cancel')}
        </Button>
        <Button variant="primary" disabled={saving || conflict || Boolean(nameProblem) || problems.length > 0} onClick={() => void save()}>
          {saving ? t('common.saving') : t('common.save')}
        </Button>
      </div>
    </div>
  )
}
