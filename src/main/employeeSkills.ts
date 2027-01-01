// An AI employee's skills in its run's workspace (shared/skills.ts, docs/ai-employees.md §5.5): before its turn, each
// skill goes into every skill folder its agent's capability record names (`.claude/skills`, `.agents/skills`), as
// `foreman-<employee id>-<name>/SKILL.md` with a marker file beside it; when the turn ends they are taken out, so the
// person's own chats in the workspace never load them. Only folders carrying the marker (the ones Foreman copied) are
// replaced or removed, and only that employee's (runs of a project share a workspace), plus any left behind longer than
// STALE_MS, which a crash mid-turn leaves. Nothing git tracks is touched, and exactly the folders copied are kept out of
// git through info/exclude, so the person's own `foreman-…` folders are neither hidden nor removed.
import { existsSync } from 'node:fs'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { copiedSkillFolder, copiedSkillText, type SkillText } from '../shared/skills'
import { gitOut } from './git'
import { excludeInGit } from './terminalAgents'

const prefix = (employeeId: string) => `foreman-${employeeId}-`
/** The file that says a folder is Foreman's copy. */
export const COPY_MARKER = '.foreman-copy'
/** A copy this old belongs to a turn that is long over (it crashed): any run's placement takes it out. */
export const STALE_MS = 12 * 60 * 60_000

/** The copied folders git tracks (never replaced or removed). */
async function tracked(worktree: string, folder: string): Promise<Set<string>> {
  const out = await gitOut(worktree, ['ls-files', '--', `${folder}/foreman-*`]).catch(() => '')
  return new Set(out.split('\n').filter(Boolean).map((f) => f.slice(folder.length + 1).split('/')[0]))
}

/** The folders Foreman copied there now (carrying its marker), with when each was copied. */
async function copied(dir: string): Promise<{ name: string; at: number }[]> {
  if (!existsSync(dir)) return []
  const out: { name: string; at: number }[] = []
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || !e.name.startsWith('foreman-')) continue
    const marker = await stat(path.join(dir, e.name, COPY_MARKER)).catch(() => undefined)
    if (marker) out.push({ name: e.name, at: marker.mtimeMs })
  }
  return out
}

/** Takes this employee's copied skills out of the workspace, and any copy left behind long ago. */
export async function clearSkills(worktree: string, folders: readonly string[], employeeId: string, now = Date.now()): Promise<void> {
  for (const folder of folders) {
    const dir = path.join(worktree, folder)
    const found = await copied(dir)
    if (!found.length) continue
    const keep = await tracked(worktree, folder)
    for (const c of found) {
      if (keep.has(c.name) || !(c.name.startsWith(prefix(employeeId)) || now - c.at > STALE_MS)) continue
      await rm(path.join(dir, c.name), { recursive: true, force: true })
    }
  }
}

/** Puts this employee's skills into the workspace for its turn: its earlier copies replaced, nothing tracked touched. */
export async function placeSkills(worktree: string, folders: readonly string[], employeeId: string, skills: readonly SkillText[], now = Date.now()): Promise<void> {
  if (!folders.length) return
  await clearSkills(worktree, folders, employeeId, now)
  if (!skills.length) return
  await excludeInGit(
    worktree,
    folders.flatMap((f) => skills.map((s) => `/${f}/${copiedSkillFolder(employeeId, s.name)}/`))
  )
  for (const folder of folders) {
    const keep = await tracked(worktree, folder)
    for (const skill of skills) {
      const name = copiedSkillFolder(employeeId, skill.name)
      if (keep.has(name)) continue
      const dir = path.join(worktree, folder, name)
      // A folder of the person's own with this name isn't ours to write into.
      if (existsSync(dir) && !existsSync(path.join(dir, COPY_MARKER))) continue
      await mkdir(dir, { recursive: true })
      await writeFile(path.join(dir, 'SKILL.md'), copiedSkillText(employeeId, skill), 'utf8')
      await writeFile(path.join(dir, COPY_MARKER), '', 'utf8')
    }
  }
}
