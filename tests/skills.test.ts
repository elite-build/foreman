// An AI employee's skills (shared/skills.ts, main/skillService.ts, main/employeeSkills.ts, docs/ai-employees.md §5.5):
// the SKILL.md format, who wrote each from its first commit, an employee only proposing its own skills, a proposal kept
// with the person's edits in one commit, the template's starting skills, and the copies a run is given in its workspace.
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ForemanDb } from '../src/main/db'
import { clearSkills, placeSkills } from '../src/main/employeeSkills'
import { gitOut } from '../src/main/git'
import { MemoryService } from '../src/main/memory'
import { createMemoryRepository } from '../src/main/organizations'
import { SkillService } from '../src/main/skillService'
import { EmployeeService } from '../src/main/employees'
import { defaultEmployee } from '../src/shared/employees'
import { defaultSettings, type PersistedState } from '../src/main/store'
import { capabilitiesOf } from '../src/main/agents/capabilities'
import { EMPLOYEE_TOOLS, memoryWriteDecision } from '../src/shared/employeeTools'
import { checkSkill, copiedSkillFolder, parseSkill, proposedSkill, skillFrom, skillOfPath, skillPath, skillsTouched, skillText, templateSkillFiles, TEMPLATE_SKILLS } from '../src/shared/skills'
import { jobPrompt, type JobPromptId } from '../src/shared/employeePrompts'
import type { Repo } from '../src/shared/types'
import { commit, makeRepo, tempDir } from './helpers'

const SKILL = { name: 'pick-one-gate', description: 'When drawing mocks for a decision, give 3–4 options and mark one suggested.', body: '1. Draw 3–4 options.\n2. Mark one Suggested and say why.' }

describe('skills: the file', () => {
  it('writes the description as a quoted string, so ": ", quotes, a leading dash or a newline keep the frontmatter valid and read back', () => {
    for (const description of ['Use when: the person picks', 'Say "done" or \'ok\'', '- starts with a dash', 'two\nlines', '# not a comment', 'ends with: ']) {
      const text = skillText({ ...SKILL, description })
      const line = text.split('\n')[2]
      expect(line.startsWith('description: "')).toBe(true)
      // The frontmatter is exactly three lines before its closing: a newline in the description can't add a key.
      expect(text.split('\n').indexOf('---', 1)).toBe(3)
      expect(JSON.parse(line.slice('description: '.length))).toBe(description.replace(/\s+/g, ' ').trim())
      expect(parseSkill(text, 'pick-one-gate').description).toBe(description.replace(/\s+/g, ' ').trim())
    }
    // Files written before the quoting still read.
    expect(parseSkill('---\nname: a\ndescription: Plain words\n---\n\nBody', 'a').description).toBe('Plain words')
  })

  it('writes and reads a SKILL.md with its name and what it’s for, and checks one in plain words', () => {
    const text = skillText(SKILL)
    expect(text).toBe('---\nname: pick-one-gate\ndescription: "When drawing mocks for a decision, give 3–4 options and mark one suggested."\n---\n\n1. Draw 3–4 options.\n2. Mark one Suggested and say why.\n')
    expect(parseSkill(text, 'pick-one-gate')).toEqual(SKILL)
    expect(parseSkill('Just steps.', 'loose')).toEqual({ name: 'loose', description: '', body: 'Just steps.' })
    expect(() => checkSkill({ ...SKILL, name: 'Pick One' })).toThrow('lower-case letters')
    expect(() => checkSkill({ ...SKILL, description: ' ' })).toThrow('what the skill is for')
    expect(skillOfPath('memory/bots/e-uma1/skills/pick-one-gate/SKILL.md')).toEqual({ employeeId: 'e-uma1', name: 'pick-one-gate' })
    expect(skillOfPath('memory/bots/e-uma1/skills/pick-one-gate/notes.md')).toBeNull()
  })

  it('an employee only proposes its own skills, whatever its task grants; its other own files it writes', () => {
    const grants = { scopes: [], readOnly: false, folders: ['memory/bots/e-uma1/'] }
    expect(memoryWriteDecision('e-uma1', 'memory/bots/e-uma1/skills/pick-one-gate/SKILL.md', grants).kind).toBe('propose')
    expect(memoryWriteDecision('e-uma1', 'memory/bots/e-uma1/MEMORY.md', grants).kind).toBe('write')
    expect(memoryWriteDecision('e-uma1', 'memory/bots/e-rav1/skills/x/SKILL.md', grants).kind).toBe('refuse')
    expect(Object.keys(EMPLOYEE_TOOLS)).toContain('propose_skill')
  })

  it('reads a proposal as a skill only when it writes the proposer’s own SKILL.md, so Needs you can name it', () => {
    const text = skillText(SKILL)
    const path = skillPath('e-uma1', 'pick-one-gate')
    expect(proposedSkill({ kind: 'write', path, text, employeeId: 'e-uma1' })).toEqual(SKILL)
    expect(proposedSkill({ kind: 'write', path, text, employeeId: 'e-rav1' })).toBeNull()
    expect(proposedSkill({ kind: 'append', path, text, employeeId: 'e-uma1' })).toBeNull()
    expect(proposedSkill({ kind: 'write', path: 'memory/org/PROJECT.md', text, employeeId: 'e-uma1' })).toBeNull()
  })

  it('says who wrote it from its first commit: kept from a proposal, made with the employee, or the person', () => {
    const c = (subject: string, trailers: { key: string; value: string }[] = []) => ({ date: '2026-12-20T10:00:00.000Z', subject, trailers })
    expect(skillFrom([c('Edit'), c('Keep e-uma1’s proposal for x', [{ key: 'Foreman-Proposed-By', value: 'e-uma1' }])])).toEqual({ from: 'employee', keptAt: '2026-12-20T10:00:00.000Z' })
    expect(skillFrom([c('Add AI employee Uma (bots/e-uma1.toml)')])).toEqual({ from: 'template' })
    expect(skillFrom([c('Add e-uma1’s skill x')])).toEqual({ from: 'person' })
  })

  it('templates ship one or two starting skills, only where their job prompt spells the steps out, written with the hire', () => {
    // The phrase from each job prompt whose procedure the skill is.
    const from: Record<string, string> = { 'ux-designer': 'index.html that links each', 'qa-engineer': 'One problem per finding' }
    for (const [job, skills] of Object.entries(TEMPLATE_SKILLS)) {
      expect(skills!.length).toBeGreaterThan(0)
      expect(skills!.length).toBeLessThanOrEqual(2)
      expect(jobPrompt(job as JobPromptId)).toContain(from[job])
      expect(skills!.map((s) => s.body).join('\n')).toContain(from[job])
    }
    expect(Object.keys(templateSkillFiles('e-uma1', 'ux-designer'))).toEqual(['memory/bots/e-uma1/skills/draw-mocks/SKILL.md'])
    expect(templateSkillFiles('e-x', undefined)).toEqual({})
  })

  it('counts a skill as used by a run only when its tool calls touched the copy (a Skill call, a read of the file)', () => {
    const calls = [{ input: { skill: copiedSkillFolder('e-uma1', 'pick-one-gate') } }, { input: { file_path: '/w/.claude/skills/foreman-e-uma1-draw-mocks/SKILL.md' } }, { input: { command: 'ls' } }]
    expect(skillsTouched('e-uma1', ['pick-one-gate', 'draw-mocks', 'other'], calls)).toEqual(['pick-one-gate', 'draw-mocks'])
  })

  it('the capability record names where each agent reads skills; one that names none is given none', () => {
    expect(capabilitiesOf('claude')?.skillFolders).toEqual(['.claude/skills'])
    expect(capabilitiesOf('codex')?.skillFolders).toEqual(['.agents/skills'])
    expect(capabilitiesOf('cursor')?.skillFolders).toBeUndefined()
  })
})

describe('skills: in a run’s workspace', () => {
  it('copies this employee’s skills for its turn, replaces its own earlier copies only, keeps them out of git, and takes them out', async () => {
    const repo = await makeRepo()
    const folders = ['.claude/skills', '.agents/skills']
    // A skill the repository tracks under the same name stays as it is.
    await mkdir(path.join(repo, '.claude/skills/foreman-e-uma1-tracked'), { recursive: true })
    await writeFile(path.join(repo, '.claude/skills/foreman-e-uma1-tracked/SKILL.md'), 'mine, in git')
    await gitOut(repo, ['add', '-A'])
    await commit(repo, 'a tracked skill')
    // Another employee's copy (a project's runs share the workspace), and an old copy of this one's.
    await mkdir(path.join(repo, '.claude/skills/foreman-e-rav1-release'), { recursive: true })
    await writeFile(path.join(repo, '.claude/skills/foreman-e-rav1-release/SKILL.md'), 'x')
    await writeFile(path.join(repo, '.claude/skills/foreman-e-rav1-release/.foreman-copy'), '')
    await mkdir(path.join(repo, '.claude/skills/foreman-e-uma1-old'), { recursive: true })
    await writeFile(path.join(repo, '.claude/skills/foreman-e-uma1-old/.foreman-copy'), '')
    await placeSkills(repo, folders, 'e-uma1', [SKILL, { ...SKILL, name: 'tracked' }])
    const copy = path.join(repo, '.claude/skills/foreman-e-uma1-pick-one-gate/SKILL.md')
    expect(readFileSync(copy, 'utf8')).toContain('name: foreman-e-uma1-pick-one-gate')
    expect(existsSync(path.join(repo, '.agents/skills/foreman-e-uma1-pick-one-gate/SKILL.md'))).toBe(true)
    expect(existsSync(path.join(repo, '.claude/skills/foreman-e-uma1-old'))).toBe(false)
    expect(readFileSync(path.join(repo, '.claude/skills/foreman-e-uma1-tracked/SKILL.md'), 'utf8')).toBe('mine, in git')
    expect((await gitOut(repo, ['status', '--porcelain'])).trim()).toBe('?? .claude/skills/foreman-e-rav1-release/')
    await clearSkills(repo, folders, 'e-uma1')
    expect(existsSync(copy)).toBe(false)
    expect(existsSync(path.join(repo, '.claude/skills/foreman-e-rav1-release/SKILL.md'))).toBe(true)
    expect(existsSync(path.join(repo, '.claude/skills/foreman-e-uma1-tracked/SKILL.md'))).toBe(true)
  })

  it('hides and removes only the folders Foreman copied: the person’s own foreman-… folders stay, and a copy a crash left behind is cleaned up', async () => {
    const repo = await makeRepo()
    const folders = ['.claude/skills']
    // The person's own, untracked, with the same prefix (even this employee's): not Foreman's.
    for (const mine of ['foreman-notes', 'foreman-e-uma1-mine']) {
      await mkdir(path.join(repo, '.claude/skills', mine), { recursive: true })
      await writeFile(path.join(repo, '.claude/skills', mine, 'SKILL.md'), 'mine')
    }
    // Another employee's copy from a turn that crashed days ago.
    const crashed = path.join(repo, '.claude/skills/foreman-e-rav1-release')
    await mkdir(crashed, { recursive: true })
    await writeFile(path.join(crashed, 'SKILL.md'), 'x')
    await writeFile(path.join(crashed, '.foreman-copy'), '')
    const old = new Date(Date.now() - 3 * 24 * 3600_000)
    await utimes(path.join(crashed, '.foreman-copy'), old, old)
    // And a fresh one of another employee's, whose turn may be running now.
    const live = path.join(repo, '.claude/skills/foreman-e-lin1-live')
    await mkdir(live, { recursive: true })
    await writeFile(path.join(live, '.foreman-copy'), '')
    await placeSkills(repo, folders, 'e-uma1', [SKILL])
    expect(existsSync(crashed)).toBe(false)
    expect(existsSync(live)).toBe(true)
    await clearSkills(repo, folders, 'e-uma1')
    expect(existsSync(path.join(repo, '.claude/skills/foreman-e-uma1-mine/SKILL.md'))).toBe(true)
    expect(existsSync(path.join(repo, '.claude/skills/foreman-notes/SKILL.md'))).toBe(true)
    // Git still shows the person's folders, and not the copy.
    await placeSkills(repo, folders, 'e-uma1', [SKILL])
    const status = await gitOut(repo, ['status', '--porcelain', '-uall'])
    expect(status).toContain('foreman-notes/SKILL.md')
    expect(status).toContain('foreman-e-uma1-mine/SKILL.md')
    expect(status).not.toContain('pick-one-gate')
  })
})

const opened: ForemanDb[] = []
afterEach(() => {
  for (const db of opened.splice(0)) db.close()
})

async function rig() {
  const root = await createMemoryRepository(await tempDir('foreman-skills-'), 'acme-memory', 'Acme')
  const db = new ForemanDb(path.join(await tempDir('foreman-skills-db-'), 'foreman.db'))
  opened.push(db)
  const repo = { id: 'mem', name: 'acme-memory', rootPath: root, defaultBranch: 'main', remote: 'origin', hasOrigin: false, local: {}, createdAt: '2026-11-01T00:00:00.000Z', spaceId: 'o1' } as unknown as Repo
  const state = { repos: [repo], organizations: [{ id: 'o1', name: 'Acme', memoryRepoId: 'mem', createdAt: '2026-11-05T00:00:00.000Z' }], settings: defaultSettings() } as unknown as PersistedState
  const memory = new MemoryService({ state: () => state, db: () => db, sensitivePaths: () => [], changed: () => undefined })
  return { root, db, memory, state, skills: new SkillService({ db: () => db, memory, changed: () => undefined }) }
}

describe('skills: the Skills tab’s service, through the memory service', () => {
  it('adds, renames and removes the person’s skills, one commit each, refusing a stale version', async () => {
    const { root, skills } = await rig()
    const [made] = await skills.save('o1', 'e-uma1', SKILL, null)
    expect(made).toMatchObject({ name: 'pick-one-gate', from: 'person', uses: 0, path: skillPath('e-uma1', 'pick-one-gate') })
    expect(await gitOut(root, ['log', '-1', '--format=%B'])).toMatch(/Foreman-Edited-By: person/)
    await expect(skills.save('o1', 'e-uma1', SKILL, null)).rejects.toThrow('already a skill called pick-one-gate')
    const [renamed] = await skills.save('o1', 'e-uma1', { ...SKILL, name: 'options-gate' }, made.blob, 'pick-one-gate')
    expect(renamed.name).toBe('options-gate')
    expect((await skills.list('o1', 'e-uma1')).map((s) => s.name)).toEqual(['options-gate'])
    await expect(skills.remove('o1', 'e-uma1', 'options-gate', made.blob)).rejects.toThrow('changed since you opened it')
    expect(await skills.remove('o1', 'e-uma1', 'options-gate', renamed.blob)).toEqual([])
  })

  it('says a template hire’s starting skill came from the template, hired alone or with the team', async () => {
    const { memory, state, skills } = await rig()
    const employees = new EmployeeService({ state: () => state, memory, changed: () => undefined })
    const hire = (id: string, name: string, template: JobPromptId) => ({ ...defaultEmployee({ id, colour: 'purple', repos: [], loadouts: [{ agent: 'claude', model: 'claude-opus-5-5' }], text: { name, role: name } }), template })
    await employees.create('o1', hire('e-uma1', 'Uma', 'ux-designer'))
    await employees.createTeam('o1', [hire('e-qui2', 'Quinn', 'qa-engineer'), hire('e-ivy3', 'Ivy', 'ux-designer')])
    for (const [id, name] of [['e-uma1', 'draw-mocks'], ['e-qui2', 'write-a-finding'], ['e-ivy3', 'draw-mocks']]) {
      expect((await skills.list('o1', id)).map((s) => [s.name, s.from])).toEqual([[name, 'template']])
    }
  })

  it('keeps a proposed new skill under the name the person gave it in Edit…', async () => {
    const { memory } = await rig()
    const proposed = await memory.propose('o1', 'run-1', { kind: 'write', path: skillPath('e-uma1', 'pick-one-gate'), text: skillText(SKILL), expectedBlob: null }, { employeeId: 'e-uma1', taskId: 't1', why: 'Again.' })
    if (!proposed.ok) throw new Error('not proposed')
    const kept = await memory.keepProposal('o1', proposed.id, skillText({ ...SKILL, name: 'choose-one-gate' }))
    expect(kept.ok).toBe(true)
    expect((await memory.read('o1', skillPath('e-uma1', 'choose-one-gate'))).text).toContain('name: choose-one-gate')
    expect((await memory.read('o1', skillPath('e-uma1', 'pick-one-gate'))).text).toBeUndefined()
  })

  it('keeps an employee’s proposed skill with the person’s edits in the one commit that keeps it, and says who proposed it', async () => {
    const { root, db, memory, skills } = await rig()
    const proposed = await memory.propose('o1', 'run-1', { kind: 'write', path: skillPath('e-uma1', 'pick-one-gate'), text: skillText(SKILL), expectedBlob: null }, { employeeId: 'e-uma1', taskId: 't1', why: 'You picked from options 4 times.' })
    if (!proposed.ok) throw new Error('not proposed')
    const kept = await memory.keepProposal('o1', proposed.id, skillText({ ...SKILL, body: '1. Draw 4 options.' }))
    expect(kept.ok).toBe(true)
    expect(await gitOut(root, ['log', '-1', '--format=%B'])).toMatch(/Foreman-Proposed-By: e-uma1[\s\S]*Foreman-Kept-By: person[\s\S]*Foreman-Edited-By: person/)
    expect(db.memoryMutations('o1', ['proposed'])).toEqual([])
    db.putEmployeeRun({ id: 'r9', taskId: 't9', employeeId: 'e-uma1', orgId: 'o1', attempt: 1, state: 'completed', started: true, turnIds: [], skills: ['pick-one-gate'], skillsUsed: ['pick-one-gate'], createdAt: '2026-12-22T10:00:00.000Z', updatedAt: '2026-12-22T10:30:00.000Z', endedAt: '2026-12-22T10:30:00.000Z' } as never)
    const [s] = await skills.list('o1', 'e-uma1')
    expect(s).toMatchObject({ from: 'employee', body: '1. Draw 4 options.', uses: 1, lastUsed: '2026-12-22T10:30:00.000Z' })
    expect(s.keptAt).toBeTruthy()
  })
})
