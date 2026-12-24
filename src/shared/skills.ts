// An AI employee's skills (docs/ai-employees.md §5.5): short how-tos it follows every time, each a SKILL.md in its own
// memory folder (memory/bots/<id>/skills/<name>/SKILL.md), written only through main/memory.ts: by the person (the
// Skills tab), kept from the employee's proposal (propose_skill, or a memory_write there, which is always a proposal),
// or seeded from its job template when it is hired. Foreman copies them into each of its runs, into the skill folders
// its agent's capability record names, as `foreman-<employee id>-<name>`, and takes them out when the turn ends.
import type { JobPromptId } from './employeePrompts'

export const MAX_SKILL_NAME = 40
export const MAX_SKILL_DESCRIPTION = 300
export const MAX_SKILL_BODY = 8000
// The most skills an employee has; past this, New skill and propose_skill say so.
export const MAX_SKILLS = 20

export interface SkillText {
  name: string
  description: string
  body: string
}

/** A skill as the Skills tab lists it. */
export interface EmployeeSkill extends SkillText {
  path: string
  blob: string
  // Who wrote it: the person, kept from the employee's proposal (when), or from its job template at hire.
  from: 'person' | 'employee' | 'template'
  keptAt?: string
  // The runs whose tool calls touched it (a Skill call or a read of its file), and the last of them.
  uses: number
  lastUsed?: string
}

const NAME = /^[a-z0-9][a-z0-9-]*$/

/** Why a skill's name can't be used, or null. */
export function skillNameProblem(name: string): 'empty' | 'long' | 'chars' | null {
  if (!name) return 'empty'
  if (name.length > MAX_SKILL_NAME) return 'long'
  return NAME.test(name) ? null : 'chars'
}

/** A name from words: "Pick-one gate" → "pick-one-gate". */
export function skillSlug(words: string): string {
  return words
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SKILL_NAME)
    .replace(/-+$/, '')
}

export const skillsFolder = (employeeId: string): string => `memory/bots/${employeeId}/skills/`
export const skillPath = (employeeId: string, name: string): string => `${skillsFolder(employeeId)}${name}/SKILL.md`

/** The employee and skill a memory path is, when it is a SKILL.md in an employee's skills folder. */
export function skillOfPath(path: string): { employeeId: string; name: string } | null {
  const m = /^memory\/bots\/([a-z0-9][a-z0-9-]*)\/skills\/([a-z0-9][a-z0-9-]*)\/SKILL\.md$/.exec(path)
  return m ? { employeeId: m[1], name: m[2] } : null
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

/** A SKILL.md: frontmatter with its name and what it's for, then the how-to. */
export function skillText(skill: SkillText): string {
  return `---\nname: ${skill.name}\ndescription: ${JSON.stringify(oneLine(skill.description))}\n---\n\n${skill.body.trim()}\n`
}

/** A SKILL.md read back; a file without frontmatter is all body, named by its folder. */
export function parseSkill(text: string, folderName: string): SkillText {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (!m) return { name: folderName, description: '', body: text.trim() }
  const field = (k: string) => new RegExp(`^${k}:[ \\t]*(.*)$`, 'm').exec(m[1])?.[1]?.trim() ?? ''
  // The description is written as a JSON string (valid YAML, whatever it holds); older files have it bare.
  const unquote = (v: string) => {
    if (!v.startsWith('"')) return v
    try {
      const s: unknown = JSON.parse(v)
      return typeof s === 'string' ? s : v
    } catch {
      return v
    }
  }
  return { name: field('name') || folderName, description: unquote(field('description')), body: m[2].trim() }
}

/** A proposal that writes the proposer's own SKILL.md, read as the skill it would keep; null for any other proposal. */
export function proposedSkill(p: { kind: 'append' | 'write'; path: string; text: string; employeeId: string }): SkillText | null {
  const at = p.kind === 'write' ? skillOfPath(p.path) : null
  return at && at.employeeId === p.employeeId ? parseSkill(p.text, at.name) : null
}

/** Checks a skill from the person or an employee; throws in plain words. */
export function checkSkill(skill: SkillText): SkillText {
  const name = typeof skill.name === 'string' ? skill.name.trim() : ''
  const problem = skillNameProblem(name)
  if (problem === 'empty') throw new Error('Give the skill a name.')
  if (problem === 'long') throw new Error(`A skill’s name is at most ${MAX_SKILL_NAME} characters.`)
  if (problem === 'chars') throw new Error('A skill’s name uses lower-case letters, digits and dashes, such as pick-one-gate.')
  const description = oneLine(typeof skill.description === 'string' ? skill.description : '')
  if (!description) throw new Error('Say what the skill is for, in one line: its agent reads that to decide when to use it.')
  if (description.length > MAX_SKILL_DESCRIPTION) throw new Error(`What it’s for is at most ${MAX_SKILL_DESCRIPTION} characters.`)
  const body = typeof skill.body === 'string' ? skill.body.trim() : ''
  if (!body) throw new Error('Write the how-to itself.')
  if (body.length > MAX_SKILL_BODY) throw new Error(`A skill is at most ${MAX_SKILL_BODY} characters.`)
  return { name, description, body }
}

/** The folder a run is given a skill in: the employee's id in it, so runs sharing a workspace don't take each other's. */
export const copiedSkillFolder = (employeeId: string, name: string): string => `foreman-${employeeId}-${name}`

/** The SKILL.md a run is given: named as its folder, as its agent expects. */
export function copiedSkillText(employeeId: string, skill: SkillText): string {
  return skillText({ ...skill, name: copiedSkillFolder(employeeId, skill.name) })
}

/** The skills a turn's tool calls touched: a call whose input names a skill's copied folder (a Skill call, a read of it). */
export function skillsTouched(employeeId: string, names: readonly string[], calls: readonly { input: unknown }[]): string[] {
  const inputs = calls.map((c) => {
    try {
      return JSON.stringify(c.input) ?? ''
    } catch {
      return ''
    }
  })
  return names.filter((n) => inputs.some((i) => i.includes(copiedSkillFolder(employeeId, n))))
}

/**
 * Who wrote a skill, from its file's history (newest first, as main/memory.ts gives it) by its first commit: kept from an
 * employee's proposal; added with the employee itself (its hire's commit), from its template; else the person.
 */
export function skillFrom(history: readonly { date: string; subject: string; trailers: readonly { key: string; value: string }[] }[]): { from: EmployeeSkill['from']; keptAt?: string } {
  const first = history.at(-1)
  if (!first) return { from: 'person' }
  if (first.trailers.some((t) => t.key === 'Foreman-Proposed-By')) return { from: 'employee', keptAt: first.date }
  if (/^Add (AI employee|the team)\b/.test(first.subject)) return { from: 'template' }
  return { from: 'person' }
}

/**
 * Starting skills a job template ships (§16), only where its job prompt already spells out the procedure: the same
 * steps, as a skill its runs are given. Written into the hire's own commit; they don't follow the template afterwards.
 */
export const TEMPLATE_SKILLS: Partial<Record<JobPromptId, SkillText[]>> = {
  'ux-designer': [
    {
      name: 'draw-mocks',
      description: 'When a task proposes a change to a screen: draw it as HTML mocks the person opens in a browser, two options per problem.',
      body: [
        '1. For each screen or problem worth fixing, draw two options (a and b, such as 1-checkout-a.html and 1-checkout-b.html), with today’s screen beside them when you change one.',
        '2. Each is one self-contained file under 60,000 characters that opens offline: inline CSS from the product’s own tokens, its real components, words and data shapes, no scripts and nothing loaded from elsewhere.',
        '3. Add an index.html that links each, says what it solves and which option you suggest.',
        '4. Write them with memory_write in the mocks folder your task names, else in your own memory folder under mocks/<yyyy-mm-dd>-<topic>/, and name each in finish_task’s artifacts.',
        '5. A review that proposes no change needs none.'
      ].join('\n')
    }
  ],
  'qa-engineer': [
    {
      name: 'write-a-finding',
      description: 'When reporting a problem found in review or testing: write it so someone can act without asking.',
      body: [
        '1. Where: the file and line.',
        '2. What happens, what should happen, and what says so (the ask, the requirement, the spec).',
        '3. How to show it: steps or an input. Call it reproduced only when a recorded run shows it, and name that run; otherwise label the steps a proposed reproduction.',
        '4. What a fix would be.',
        '5. One problem per finding; reports of one cause are one finding; the worst first. A regression and a defect that was already there are both findings, labelled apart.'
      ].join('\n')
    }
  ]
}

/** The SKILL.md files a new employee hired from a template starts with. */
export function templateSkillFiles(employeeId: string, template: JobPromptId | undefined): Record<string, string> {
  return Object.fromEntries((template ? (TEMPLATE_SKILLS[template] ?? []) : []).map((s) => [skillPath(employeeId, s.name), skillText(s)]))
}
