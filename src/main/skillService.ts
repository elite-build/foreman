// An AI employee's skills on its Skills tab (shared/skills.ts, docs/ai-employees.md §5.5): listed from its memory folder
// with who wrote each (its file's first commit) and the runs that used it; written and removed by the person, each as
// one commit through main/memory.ts (the only writer of the memory repository).
import { checkSkill, MAX_SKILLS, parseSkill, skillFrom, skillOfPath, skillPath, skillText, type EmployeeSkill, type SkillText } from '../shared/skills'
import type { ForemanDb } from './db'
import type { MemoryService } from './memory'

export interface SkillServiceHost {
  db(): ForemanDb
  memory: Pick<MemoryService, 'tree' | 'read' | 'history' | 'commitAsPerson'>
  changed(): void
}

export class SkillService {
  constructor(private host: SkillServiceHost) {}

  private async files(orgId: string, employeeId: string) {
    const tree = await this.host.memory.tree(orgId)
    return tree.entries.flatMap((e) => {
      const s = skillOfPath(e.path)
      return s && s.employeeId === employeeId ? [{ path: e.path, blob: e.blob, name: s.name }] : []
    })
  }

  /** Its skills, by name: what each is for, who wrote it, and the runs that used it. */
  async list(orgId: string, employeeId: string): Promise<EmployeeSkill[]> {
    const runs = this.host.db().employeeRuns({ orgId, employeeId })
    const out = await Promise.all(
      (await this.files(orgId, employeeId)).map(async (f): Promise<EmployeeSkill | undefined> => {
        const file = await this.host.memory.read(orgId, f.path)
        if (file.text === undefined || file.blob === null) return undefined
        const history = await this.host.memory.history(orgId, f.path, 50).catch(() => [])
        const used = runs.filter((r) => r.skillsUsed?.includes(f.name))
        const last = used.map((r) => r.endedAt ?? r.updatedAt).sort().at(-1)
        return { ...parseSkill(file.text, f.name), name: f.name, path: f.path, blob: file.blob, ...skillFrom(history), uses: used.length, ...(last ? { lastUsed: last } : {}) }
      })
    )
    return out.filter((s): s is EmployeeSkill => Boolean(s)).sort((a, b) => a.name.localeCompare(b.name))
  }

  /**
   * The person's skill, new or changed (renamed: the old file goes in the same commit). `expectedBlob` is the version they
   * opened (null: new); a different one now is a conflict, said in words.
   */
  async save(orgId: string, employeeId: string, input: SkillText, expectedBlob: string | null, previousName?: string): Promise<EmployeeSkill[]> {
    const skill = checkSkill(input)
    const files = await this.files(orgId, employeeId)
    const renamed = previousName && previousName !== skill.name ? files.find((f) => f.name === previousName) : undefined
    const existing = files.find((f) => f.name === skill.name)
    if (existing && (renamed || expectedBlob === null)) throw new Error(`There is already a skill called ${skill.name}.`)
    if (!existing && !renamed && files.length >= MAX_SKILLS) throw new Error(`An employee has at most ${MAX_SKILLS} skills.`)
    const changes = [
      ...(renamed ? [{ kind: 'delete' as const, path: renamed.path, expectedBlob }] : []),
      { kind: 'write' as const, path: skillPath(employeeId, skill.name), text: skillText(skill), expectedBlob: renamed ? null : expectedBlob }
    ]
    const out = await this.host.memory.commitAsPerson(orgId, changes, { subject: `${existing || renamed ? 'Edit' : 'Add'} ${employeeId}’s skill ${skill.name}` })
    if (!out.ok) throw new Error(`${out.path} changed since you opened it. Open it again to see it as it is now.`)
    this.host.changed()
    return this.list(orgId, employeeId)
  }

  /** Removes a skill: one commit, the file as the person last saw it. */
  async remove(orgId: string, employeeId: string, name: string, expectedBlob: string): Promise<EmployeeSkill[]> {
    const path = skillPath(employeeId, name)
    const out = await this.host.memory.commitAsPerson(orgId, [{ kind: 'delete', path, expectedBlob }], { subject: `Remove ${employeeId}’s skill ${name}` })
    if (!out.ok) throw new Error(`${out.path} changed since you opened it. Open it again to see it as it is now.`)
    this.host.changed()
    return this.list(orgId, employeeId)
  }
}
