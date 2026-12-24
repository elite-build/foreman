// An AI employee's skills in its run's workspace (shared/skills.ts, docs/ai-employees.md §5.5): before its turn, each
// skill goes into every skill folder its agent's capability record names (`.claude/skills`, `.agents/skills`), as
// `foreman-<employee id>-<name>/SKILL.md`; when the turn ends they are taken out, so the person's own chats in the
// workspace never load them. Only that employee's folders are replaced or removed (runs of a project share a
// workspace), nothing git tracks is touched, and the folders are kept out of git through info/exclude.
import { existsSync } from 'node:fs'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { copiedSkillFolder, copiedSkillText, type SkillText } from '../shared/skills'
import { gitOut } from './git'
import { excludeInGit } from './terminalAgents'

const prefix = (employeeId: string) => `foreman-${employeeId}-`

/** The copied folders of this employee that git tracks (never replaced or removed). */
async function tracked(worktree: string, folder: string, employeeId: string): Promise<Set<string>> {
  const out = await gitOut(worktree, ['ls-files', '--', `${folder}/${prefix(employeeId)}*`]).catch(() => '')
  return new Set(out.split('\n').filter(Boolean).map((f) => f.slice(folder.length + 1).split('/')[0]))
}

/** Its copied folders there now. */
async function copied(dir: string, employeeId: string): Promise<string[]> {
  if (!existsSync(dir)) return []
  return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() && e.name.startsWith(prefix(employeeId))).map((e) => e.name)
}

/** Takes this employee's copied skills out of the workspace. */
export async function clearSkills(worktree: string, folders: readonly string[], employeeId: string): Promise<void> {
  for (const folder of folders) {
    const dir = path.join(worktree, folder)
    const keep = await tracked(worktree, folder, employeeId)
    for (const name of await copied(dir, employeeId)) if (!keep.has(name)) await rm(path.join(dir, name), { recursive: true, force: true })
  }
}

/** Puts this employee's skills into the workspace for its turn: its earlier copies replaced, nothing tracked touched. */
export async function placeSkills(worktree: string, folders: readonly string[], employeeId: string, skills: readonly SkillText[]): Promise<void> {
  if (!folders.length) return
  await clearSkills(worktree, folders, employeeId)
  if (!skills.length) return
  await excludeInGit(
    worktree,
    folders.map((f) => `/${f}/foreman-*/`)
  )
  for (const folder of folders) {
    const keep = await tracked(worktree, folder, employeeId)
    for (const skill of skills) {
      const name = copiedSkillFolder(employeeId, skill.name)
      if (keep.has(name)) continue
      const dir = path.join(worktree, folder, name)
      await mkdir(dir, { recursive: true })
      await writeFile(path.join(dir, 'SKILL.md'), copiedSkillText(employeeId, skill), 'utf8')
    }
  }
}
