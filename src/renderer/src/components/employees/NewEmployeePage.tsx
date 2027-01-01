// The New employee page (docs/ai-employees.md §5.3): two ways, switched at the top. Pick a job (the default, PickJob.tsx)
// adds one of Foreman's job templates, approved at once. Write your own: describe the employee, optionally pick a
// personality and a hat, then Generate with AI (one request) or Use my words. The draft is words to read and edit in
// place, with Refine; what it can do starts at a new employee's settings whatever the words say (it writes, pushes and
// opens pull requests in the organization's repositories), and what the draft suggests is listed switched off: the AI
// drafts, it never grants. Create saves `bots/<id>.toml` and the employee's memory folder in one commit, as a draft, and
// opens the draft's page, which is its plan: approving happens there. Nothing is written before Create. Switching only
// hides a way, so what was entered in each stays while the page is open.
import { Check, RotateCcw, Wand2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  draftTextOf,
  employeeNameProblem,
  employeeProblems,
  freeHatColour,
  MAX_DRAFT_DESCRIPTION,
  MAX_REFINE_REQUEST,
  newEmployee,
  newEmployeeId,
  PERSONALITY_TRAITS,
  saveAsIsText,
  withDraftText,
  type EmployeeDefinition,
  type EmployeeDraftText,
  type EmployeeSuggestion,
  type PersonalityTrait
} from '../../../../shared/employees'
import { reposInSpace } from '../../../../shared/organizations'
import { useT } from '../../i18n'
import { api, openEmployees, showToast, useStore } from '../../store'
import { markClean, useUnsaved } from '../../unsaved'
import { Button, Callout, Card, ChipButton, Disclosure, Field, HardHat, LinkButton, Segmented, Spinner, Status, Switch, Tag, TextArea, TextInput, type HardHatColour } from '../../ui'
import { CanDo, HatPicker, InstructionsField, WordFields, type Wearers } from './EmployeeFields'
import type { EmployeesData } from './EmployeesView'
import { PickJob } from './PickJob'
import { agentLabel, colourName, modelText, TRAIT_LABEL } from './words'

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

type Way = 'pick' | 'write'

export function NewEmployeePage({ orgId, data }: { orgId: string; data: EmployeesData }) {
  const t = useT()
  const orgName = useStore((s) => s.snapshot!.organizations?.find((o) => o.id === orgId)?.name ?? '')
  const [way, setWay] = useState<Way>('pick')
  const ways = useRef<HTMLDivElement>(null)
  // "None of these fits? Write your own" moves focus to the switch, now on Write your own.
  const focusWays = useRef(false)
  useEffect(() => {
    if (!focusWays.current) return
    focusWays.current = false
    ways.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
  }, [way])

  return (
    <div className="new-employee">
      <p className="employee-faint">{t('employees.add.intro', { organization: orgName })}</p>
      <div className="new-employee-ways">
        <Segmented
          ref={ways}
          label={t('employees.add.how')}
          value={way}
          onChange={setWay}
          options={[
            { value: 'pick', label: t('employees.add.pick') },
            { value: 'write', label: t('employees.add.write') }
          ]}
        />
      </div>
      <div hidden={way !== 'pick'}>
        <PickJob
          orgId={orgId}
          data={data}
          onWrite={() => {
            focusWays.current = true
            setWay('write')
          }}
        />
      </div>
      <div hidden={way !== 'write'}>
        <WriteYourOwn orgId={orgId} data={data} />
      </div>
    </div>
  )
}

/** Write your own: today's describe → Generate or Use my words → draft → Create, unchanged. */
const UNSAVED_NEW = 'employee-new'

function WriteYourOwn({ orgId, data }: { orgId: string; data: EmployeesData }) {
  const t = useT()
  const snapshot = useStore((s) => s.snapshot!)
  const organization = snapshot.organizations?.find((o) => o.id === orgId)
  const orgName = organization?.name ?? ''
  const memory = snapshot.repos.find((r) => r.id === organization?.memoryRepoId)?.name ?? ''
  const roster = snapshot.employees?.[orgId]?.employees ?? []
  const privacy = Boolean(snapshot.settings.privacyMode)
  const repos = useMemo(
    () => reposInSpace(snapshot.repos, snapshot.organizations ?? [], orgId).filter((r) => r.id !== organization?.memoryRepoId).map((r) => r.name),
    [snapshot.repos, snapshot.organizations, orgId, organization?.memoryRepoId]
  )
  const worn: Wearers = roster.filter((e) => e.state !== 'retired' && e.colour).map((e) => ({ colour: e.colour, name: e.name || e.id }))
  const others = roster.map((e) => ({ id: e.id, name: e.name }))

  const [description, setDescription] = useState('')
  const [traits, setTraits] = useState<PersonalityTrait[]>([])
  const [otherOn, setOtherOn] = useState(false)
  const [other, setOther] = useState('')
  const [hat, setHat] = useState<string | undefined>(undefined)
  const [draft, setDraft] = useState<EmployeeDefinition | null>(null)
  // What drafted it; null: the person's own words (Use my words).
  const [source, setSource] = useState<{ agent: string; model: string } | null>(null)
  const [suggested, setSuggested] = useState<EmployeeSuggestion[]>([])
  const [working, setWorking] = useState<'generate' | 'refine' | 'create' | null>(null)
  const [error, setError] = useState('')
  const [editingWords, setEditingWords] = useState(false)
  const [request, setRequest] = useState('')
  const [undo, setUndo] = useState<{ text: EmployeeDraftText; suggested: EmployeeSuggestion[] } | null>(null)
  const [refined, setRefined] = useState('')

  // Write to a repository isn't something to suggest: a new employee writes every repository it can (attended, it runs
  // read-only), so only schedules and events are listed.
  const shown = suggested.filter((s) => s.kind !== 'repo-write')
  const personalityWords = () => [...traits.map((tr) => t(TRAIT_LABEL[tr])), ...(otherOn && other.trim() ? [other.trim()] : [])].join(', ')
  const newDraft = (text: EmployeeDraftText, colour: string) => newEmployee({ id: newEmployeeId(others.map((o) => o.id)), colour, repos, loadouts: snapshot.settings.loadouts, text })

  const generate = async () => {
    setWorking('generate')
    setError('')
    try {
      const result = await api.generateEmployeeDraft(orgId, { description, traits, ...(otherOn && other.trim() ? { otherTrait: other.trim() } : {}), ...(hat ? { colour: hat } : {}) })
      const colour = hat ?? result.colour ?? freeHatColour(worn.map((w) => w.colour))
      // Generate again keeps the id and every setting the person chose; only the words and the hat are new.
      setDraft((before) => (before ? { ...withDraftText(before, result.text), look: { family: 'hardhat', colour } } : newDraft(result.text, colour)))
      setSuggested(result.suggested)
      setSource({ agent: result.agent, model: result.model })
      setEditingWords(false)
      setUndo(null)
      setRefined('')
    } catch (err) {
      setError(message(err))
    } finally {
      setWorking(null)
    }
  }

  const saveAsIs = () => {
    setError('')
    const text = saveAsIsText(description, personalityWords())
    setDraft((before) => (before ? withDraftText(before, { ...text, name: before.name, role: before.role }) : newDraft(text, hat ?? freeHatColour(worn.map((w) => w.colour)))))
    setSource(null)
    setSuggested([])
    setEditingWords(false)
    setUndo(null)
    setRefined('')
  }

  const refine = async () => {
    if (!draft) return
    setWorking('refine')
    setError('')
    const before = { text: draftTextOf(draft), suggested }
    try {
      const result = await api.refineEmployeeDraft(orgId, before.text, request)
      setDraft((d) => (d ? withDraftText(d, result.text) : d))
      setSuggested(result.suggested)
      setSource({ agent: result.agent, model: result.model })
      setUndo(before)
      setRefined(request.trim())
      setRequest('')
    } catch (err) {
      setError(message(err))
    } finally {
      setWorking(null)
    }
  }

  const startOver = () => {
    setDescription('')
    setTraits([])
    setOtherOn(false)
    setOther('')
    setHat(undefined)
    setDraft(null)
    setSource(null)
    setSuggested([])
    setError('')
    setRequest('')
    setUndo(null)
    setRefined('')
  }

  // Saved as a draft, then its own page: the plan, with Approve <name> in its header (§5.3).
  const create = async (): Promise<boolean> => {
    if (!draft) return false
    setWorking('create')
    setError('')
    try {
      const created = await api.createEmployee(orgId, draft, {})
      showToast(t('employees.new.created', { name: created.name }))
      data.reload()
      markClean(UNSAVED_NEW)
      openEmployees({ orgId, page: 'employee', id: created.id })
      return true
    } catch (err) {
      setError(message(err))
      setWorking(null)
      return false
    }
  }

  const nameProblem = draft ? employeeNameProblem(draft.name, others) : null
  const nameError = nameProblem === 'empty' ? t('employees.name.empty') : nameProblem === 'long' ? t('employees.name.long') : nameProblem === 'taken' ? t('employees.name.taken') : undefined
  // The name has its own error under its field; every other problem the file would have is listed above Create.
  const problems = draft ? employeeProblems({ ...draft, name: draft.name.trim() || draft.id }, t) : []
  const canCreate = Boolean(draft) && !nameProblem && !problems.length && working === null
  const describing = !draft || editingWords
  const busy = working !== null
  // H9: what is typed here asks before X, Back, a crumb or a sidebar row leaves it. Save keeps it as a draft employee,
  // once there is one to keep (before that, the question's Save says to write it first).
  const typed = Boolean(description.trim() || other.trim() || traits.length || draft)
  useUnsaved(UNSAVED_NEW, {
    scope: 'page',
    label: draft?.name.trim() ? draft.name : t('employees.new.unsavedLabel'),
    dirty: typed && working !== 'create',
    save: async () => {
      if (canCreate) return create()
      setError(draft ? (nameError ?? problems[0] ?? t('employees.new.saveNeedsDraft')) : t('employees.new.saveNeedsDraft'))
      return false
    }
  })

  return (
    <div className="new-employee">
      <p className="employee-faint">{t('employees.new.intro')}</p>
      {error && (
        <Callout tone="error" role="alert" title={t('employees.new.failed')}>
          {error}
        </Callout>
      )}
      {describing ? (
        <Card as="section" className="new-employee-card" aria-label={t('employees.new.describe')}>
          <Field label={t('employees.new.describe')}>
            {(c) => <TextArea {...c} rows={4} value={description} maxLength={MAX_DRAFT_DESCRIPTION} placeholder={t('employees.new.describePlaceholder')} onChange={(e) => setDescription(e.target.value)} />}
          </Field>
          <div className="new-employee-group" role="group" aria-labelledby="new-employee-personality">
            <span id="new-employee-personality" className="employee-subheading">
              {t('employees.new.personality')}
            </span>
            <span className="employee-faint">{t('employees.new.personalityHint')}</span>
            <div className="new-employee-chips">
              {PERSONALITY_TRAITS.map((trait) => {
                const pressed = traits.includes(trait)
                return (
                  <ChipButton key={trait} pill pressed={pressed} onClick={() => setTraits(pressed ? traits.filter((x) => x !== trait) : [...traits, trait])}>
                    {pressed && <Check size={12} aria-hidden />}
                    {t(TRAIT_LABEL[trait])}
                  </ChipButton>
                )
              })}
              <ChipButton pill pressed={otherOn} onClick={() => setOtherOn(!otherOn)}>
                {otherOn && <Check size={12} aria-hidden />}
                {t('employees.trait.other')}
              </ChipButton>
            </div>
            {otherOn && <TextInput aria-label={t('employees.trait.otherLabel')} value={other} maxLength={100} onChange={(e) => setOther(e.target.value)} />}
          </div>
          <Disclosure label={hat ? t('employees.new.hatPicked', { colour: colourName(hat, t) }) : t('employees.new.hat')}>
            <p className="employee-faint">{t('employees.new.hatHint', { organization: orgName })}</p>
            <HatPicker legend={t('employees.hat.legend')} value={hat} onChange={setHat} worn={worn} />
          </Disclosure>
          <div className="new-employee-actions">
            <Button variant="primary" icon={working === 'generate' ? <Spinner size={13} /> : <Wand2 size={14} />} disabled={busy || privacy || !description.trim()} title={privacy ? t('employees.new.privacy') : undefined} onClick={() => void generate()}>
              {working === 'generate' ? t('employees.new.generating') : t('employees.new.generate')}
            </Button>
            <Button disabled={busy || !description.trim()} onClick={saveAsIs}>
              {t('employees.new.saveAsIs')}
            </Button>
          </div>
          {/* What each button sends, in one quiet line; then the one consequence, in body text with the held push's tag. */}
          {privacy && (
            <Callout tone="info" role="status">
              {t('employees.new.privacy')}
            </Callout>
          )}
          <p className="employee-faint">{privacy ? t('employees.new.saveAsIsHint') : `${t('employees.new.sends', { organization: orgName })} ${t('employees.new.saveAsIsHint')}`}</p>
          <p className="employee-leaves-lede">
            <Tag tone="warn">{t('decision.leaves')}</Tag> {t('employees.new.consequence')}
          </p>
          {!draft && (
            <Disclosure quiet label={t('employees.new.nextLabel')} className="new-employee-next">
              <ol>
                <li>{t('employees.new.next1')}</li>
                <li>{t('employees.new.next2')}</li>
                <li>{t('employees.new.next3', { memory })}</li>
              </ol>
            </Disclosure>
          )}
        </Card>
      ) : (
        <Card as="section" className="new-employee-card" aria-label={t('employees.draft.yourWords')}>
          <div className="new-employee-folded">
            <span className="employee-subheading">{t('employees.draft.yourWords')}</span>
            <LinkButton size="sm" onClick={() => setEditingWords(true)}>
              {t('employees.draft.editWords')}
            </LinkButton>
          </div>
          <p className="new-employee-quote">{description}</p>
          {(traits.length > 0 || (otherOn && other.trim())) && (
            <div className="new-employee-chips">
              {traits.map((tr) => (
                <Tag key={tr} tone="outline">
                  {t(TRAIT_LABEL[tr])}
                </Tag>
              ))}
              {otherOn && other.trim() && <Tag tone="outline">{other.trim()}</Tag>}
            </div>
          )}
        </Card>
      )}

      {draft && (
        <>
          <Card as="section" className="new-employee-card" aria-labelledby="new-employee-draft">
            <div className="new-employee-draft-head">
              <HardHat colour={draft.look.colour as HardHatColour} size={48} />
              <div className="new-employee-draft-title">
                <h2 id="new-employee-draft" className="employee-subheading">
                  {t('employees.draft.heading')}
                </h2>
                <span className="employee-faint">{source ? (source.model ? t('employees.draft.byModel', { model: modelText(source.agent, source.model, t) }) : t('employees.draft.by', { agent: agentLabel(source.agent) })) : t('employees.draft.yours')}</span>
              </div>
            </div>
            <Disclosure label={t('employees.draft.hat', { colour: colourName(draft.look.colour, t) })}>
              <HatPicker legend={t('employees.hat.legend')} value={draft.look.colour} onChange={(colour) => setDraft({ ...draft, look: { family: 'hardhat', colour } })} worn={worn} />
            </Disclosure>
            <WordFields value={draft} onChange={setDraft} nameError={nameError} />
            <Disclosure label={t('employees.field.showInstructions')}>
              <InstructionsField value={draft.instructions} onChange={(instructions) => setDraft({ ...draft, instructions })} />
            </Disclosure>
            {!privacy && (
              <div className="new-employee-refine">
                <Field label={t('employees.refine.label')} description={t('employees.refine.keeps')}>
                  {(c) => (
                    <TextInput
                      {...c}
                      value={request}
                      maxLength={MAX_REFINE_REQUEST}
                      placeholder={t('employees.refine.placeholder')}
                      onChange={(e) => setRequest(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && request.trim() && !busy) void refine()
                      }}
                    />
                  )}
                </Field>
                <div className="new-employee-actions">
                  <Button icon={working === 'refine' ? <Spinner size={13} /> : <RotateCcw size={13} />} disabled={busy || !request.trim()} onClick={() => void refine()}>
                    {working === 'refine' ? t('employees.refine.working') : t('employees.refine.regenerate')}
                  </Button>
                  {refined && <Status tone="ok" label={t('employees.refine.done', { request: refined })} />}
                  {undo && (
                    <LinkButton
                      size="sm"
                      onClick={() => {
                        setDraft((d) => (d ? withDraftText(d, undo.text) : d))
                        setSuggested(undo.suggested)
                        setUndo(null)
                        setRefined('')
                      }}
                    >
                      {t('employees.refine.undo')}
                    </LinkButton>
                  )}
                </div>
              </div>
            )}
          </Card>

          <Card as="section" className="new-employee-card" aria-labelledby="new-employee-can">
            <h2 id="new-employee-can" className="employee-subheading">
              {draft.name.trim() ? t('employees.can.heading', { name: draft.name.trim() }) : t('employees.can.headingUnnamed')}
            </h2>
            <p className="employee-faint">{t('employees.can.safest')}</p>
            <CanDo value={draft} onChange={setDraft} repos={repos} others={others} heading={t('employees.can.headingUnnamed')} />
          </Card>

          {shown.length > 0 && (
            <Card as="section" className="new-employee-card" aria-labelledby="new-employee-suggested">
              <h2 id="new-employee-suggested" className="employee-subheading">
                {t('employees.suggest.heading')}
              </h2>
              <p className="employee-faint">{t('employees.suggest.intro')}</p>
              <ul className="new-employee-suggestions">
                {shown.map((s, i) => {
                  const label = s.kind === 'repo-write' ? t('employees.suggest.repoWrite', { repo: s.detail }) : s.kind === 'schedule' ? t('employees.suggest.schedule', { detail: s.detail }) : t('employees.suggest.event', { detail: s.detail })
                  const on = s.kind === 'repo-write' && draft.access.repos[s.detail] === 'write'
                  const id = `new-employee-suggestion-${i}`
                  return (
                    <li key={`${s.kind}:${s.detail}`} className="new-employee-suggestion">
                      <Switch
                        aria-labelledby={id}
                        checked={on}
                        disabled={s.kind !== 'repo-write'}
                        onChange={(checked) => setDraft({ ...draft, access: { ...draft.access, repos: { ...draft.access.repos, [s.detail]: checked ? 'write' : 'read' } } })}
                      />
                      <span className="new-employee-suggestion-text">
                        <span id={id}>{label}</span>
                        <span className="employee-faint">{s.reason}</span>
                        {s.kind !== 'repo-write' && <span className="employee-faint">{s.kind === 'schedule' ? t('employees.suggest.scheduleLater') : t('employees.suggest.eventLater')}</span>}
                      </span>
                      {on && <Tag tone="outline">{t('employees.suggest.on')}</Tag>}
                    </li>
                  )
                })}
              </ul>
              <Callout tone="neutral">{t('employees.suggest.never')}</Callout>
            </Card>
          )}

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
            <span className="employee-faint">{t('employees.new.targetDraft', { memory })}</span>
            <Button variant="ghost" disabled={busy} onClick={startOver}>
              {t('employees.new.startOver')}
            </Button>
            <Button variant="primary" disabled={!canCreate} onClick={() => void create()}>
              {working === 'create' ? t('employees.new.creating') : t('employees.new.create')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
