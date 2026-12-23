// An AI employee's Skills tab (shared/skills.ts, docs/ai-employees.md §5.5): each skill with what it's for, who wrote it
// and the runs that used it, Edit, and ⋯ to remove; New skill… opens the same editor, whose how-to is the instructions'
// field. The editor also keeps an employee's proposed skill with the person's edits (MemoryProposals.tsx).
// All composed from ui/; feature CSS is layout only.
import { MoreHorizontal, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { EmployeeView } from '../../../../shared/employees'
import { formatDateTime, timeAgo } from '../../../../shared/i18n/time'
import { MAX_SKILL_DESCRIPTION, MAX_SKILL_NAME, skillNameProblem, skillSlug, type EmployeeSkill, type SkillText } from '../../../../shared/skills'
import { useT } from '../../i18n'
import { api, attempt, showToast, useStore } from '../../store'
import { Button, Callout, Card, Dialog, Field, MenuButton, MenuItem, TextInput } from '../../ui'
import { InstructionsField } from './EmployeeFields'
import { jobName } from './words'
import './employees.css'

/** The employee's skills, loaded again when its memory moves. */
export function useEmployeeSkills(orgId: string, employeeId: string): { skills: EmployeeSkill[] | null; reload: () => void } {
  const head = useStore((s) => {
    const m = s.snapshot!.memory?.[orgId]
    return m && 'head' in m ? m.head : ''
  })
  const [skills, setSkills] = useState<EmployeeSkill[] | null>(null)
  const reload = useCallback(() => {
    api.employeeSkills(orgId, employeeId).then(setSkills, () => setSkills(null))
  }, [orgId, employeeId])
  useEffect(() => reload(), [reload, head])
  return { skills, reload }
}

export function SkillsTab({ orgId, employee, skills, reload }: { orgId: string; employee: EmployeeView; skills: EmployeeSkill[] | null; reload: () => void }) {
  const t = useT()
  const name = employee.name || employee.id
  const [editing, setEditing] = useState<EmployeeSkill | 'new' | null>(null)
  const template = employee.definition?.template
  const from = (s: EmployeeSkill) =>
    s.from === 'employee'
      ? t('employees.skills.fromEmployee', { name, date: s.keptAt ? formatDateTime(s.keptAt, t.locale, { day: 'numeric', month: 'short' }) : '' })
      : s.from === 'template'
        ? template
          ? t('employees.skills.fromTemplate', { job: jobName(template, t) })
          : t('employees.skills.fromTemplatePlain')
        : t('employees.skills.fromPerson')
  const used = (s: EmployeeSkill) => (s.uses ? (s.lastUsed ? t('employees.skills.usedLast', { count: s.uses, when: timeAgo(s.lastUsed, t.locale) }) : t('employees.skills.used', { count: s.uses })) : t('employees.skills.notUsed'))
  const remove = (s: EmployeeSkill) =>
    void attempt(async () => {
      await api.removeEmployeeSkill(orgId, employee.id, s.name, s.blob)
      showToast(t('employees.skills.removed', { skill: s.name }))
      reload()
    })
  return (
    <div className="employee-skills">
      <div className="employee-skills-head">
        <h3 className="employee-subheading">{t('employees.skills.heading')}</h3>
        <Button size="sm" onClick={() => setEditing('new')} disabled={employee.state === 'retired'}>
          {t('employees.skills.new')}
        </Button>
      </div>
      {skills && !skills.length && <p className="employee-faint">{t('employees.skills.none', { name })}</p>}
      {skills && skills.length > 0 && (
        <ul className="employee-skill-list" aria-label={t('employees.skills.label', { name })}>
          {skills.map((s) => (
            <Card as="li" key={s.name} className="employee-skill">
              <span className="employee-skill-text">
                <span className="employee-subheading">{s.name}</span>
                <span>{s.description}</span>
                <span className="employee-faint">{[from(s), used(s)].join(' · ')}</span>
              </span>
              <Button size="sm" onClick={() => setEditing(s)}>
                {t('common.edit')}
              </Button>
              <MenuButton look="icon" label={t('employees.skills.more', { skill: s.name })} trigger={<MoreHorizontal size={14} />} placement="bottom-end" portal>
                <MenuItem variant="danger" icon={<Trash2 size={14} />} onSelect={() => remove(s)}>
                  {t('employees.skills.remove')}
                </MenuItem>
              </MenuButton>
            </Card>
          ))}
        </ul>
      )}
      <p className="employee-faint">{t('employees.skills.copied', { name })}</p>
      {editing && (
        <SkillEditor
          title={editing === 'new' ? t('employees.skills.titleNew', { name }) : t('employees.skills.titleEdit', { skill: editing.name })}
          initial={editing === 'new' ? { name: '', description: '', body: '' } : editing}
          onClose={() => setEditing(null)}
          onSave={async (skill) => {
            await api.saveEmployeeSkill(orgId, employee.id, skill, editing === 'new' ? null : editing.blob, editing === 'new' ? undefined : editing.name)
            showToast(t('employees.skills.saved', { skill: skill.name }))
            reload()
          }}
        />
      )}
    </div>
  )
}

/** A skill's editor: its name, what it's for, and the how-to in the instructions' own field. */
export function SkillEditor({ title, initial, onClose, onSave, saveLabel }: { title: string; initial: SkillText; onClose: () => void; onSave: (skill: SkillText) => Promise<void>; saveLabel?: string }) {
  const t = useT()
  const [skill, setSkill] = useState<SkillText>(initial)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setError('')
    const name = skillSlug(skill.name) || skill.name.trim()
    const problem = skillNameProblem(name)
    const say = problem === 'empty' ? t('employees.skills.errName') : problem ? t('employees.skills.errNameChars', { max: MAX_SKILL_NAME }) : !skill.description.trim() ? t('employees.skills.errDescription') : !skill.body.trim() ? t('employees.skills.errBody') : ''
    if (say) {
      setError(say)
      return
    }
    const checked: SkillText = { name, description: skill.description.trim(), body: skill.body.trim() }
    setBusy(true)
    try {
      await onSave(checked)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            {saveLabel ?? t('common.save')}
          </Button>
        </>
      }
    >
      <div className="employee-skill-editor">
        <Field label={t('employees.skills.name')} description={t('employees.skills.nameHint')}>
          {(c) => <TextInput {...c} value={skill.name} maxLength={MAX_SKILL_NAME} autoFocus onChange={(e) => setSkill({ ...skill, name: e.target.value })} onBlur={() => setSkill((s) => ({ ...s, name: skillSlug(s.name) || s.name }))} />}
        </Field>
        <Field label={t('employees.skills.description')} description={t('employees.skills.descriptionHint')}>
          {(c) => <TextInput {...c} value={skill.description} maxLength={MAX_SKILL_DESCRIPTION} onChange={(e) => setSkill({ ...skill, description: e.target.value })} />}
        </Field>
        <InstructionsField label={t('employees.skills.body')} description={t('employees.skills.bodyHint')} rows={10} value={skill.body} onChange={(body) => setSkill({ ...skill, body })} />
        {error && (
          <Callout tone="warn" role="alert">
            {error}
          </Callout>
        )}
      </div>
    </Dialog>
  )
}
