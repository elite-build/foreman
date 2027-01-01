// What may be in an app's work tree before any host git or any station touches it (docs/research/software-factory-impl-2.md §4.2).
// The app's git directory is Foreman's, outside the folder, so the folder holds no `.git` at all: not as a folder, not as a `gitdir:`
// file, not in any case, and not under its Windows short name. Nor does it hold a link (a symlink or a junction, which can point at a
// network share) or a file git would block on. The walk is async, on lstat-style entries (`Dirent` from `readdir`, which report a link
// as a link and never follow it), so it doesn't hold Electron's main process, and it never opens a file.
import { readdir } from 'node:fs/promises'
import path from 'node:path'

/**
 * A name that is `.git` once the file system has read it: any case (Windows and macOS disks fold it), trailing dots and spaces
 * (Windows drops them), an NTFS stream suffix (`.git::$INDEX_ALLOCATION`), or the 8.3 short name `GIT~1`. Characters that HFS+ ignores
 * are removed first. `.gitignore` and `.github` are not it.
 */
const DOT_GIT = /^(?:\.git[. ]*(?::.*)?|git~\d+[. ]*)$/i
// The zero-width and bidirectional controls that HFS+ skips when it compares names.
const IGNORED_BY_HFS = /[‌-‏‪-‮⁪-⁯﻿]/g

export function isDotGitName(name: string): boolean {
  return DOT_GIT.test(name.replace(IGNORED_BY_HFS, ''))
}

/**
 * Directories that an app usually keeps out of git, and that are large. They are walked only when git doesn't ignore them or when
 * the index holds something under them; see `findTreeProblem`.
 */
const HEAVY = new Set(['node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'out', 'coverage', '.next', '.cache', 'target'])

export interface TreeProblem {
  /** The path below the folder, with `/`. */
  path: string
  kind: 'git' | 'link' | 'special'
}

export interface TreeCheckOptions {
  /**
   * Whether git leaves this directory (a path below the folder) alone: it is ignored by the folder's own ignore rules and the index
   * holds nothing under it. Asked only of a directory in `HEAVY`, and only once everything else has been walked and found clean.
   */
  skippable?: (rel: string) => Promise<boolean>
}

/**
 * The first thing in the work tree that host git must never run in, or undefined.
 *
 * Why a heavy directory may be skipped, and why only on git's word: git doesn't go into a directory its ignore rules exclude (status,
 * add and ls-files don't list it, and it never reads a `.git` inside it), so what is under such a directory is unreachable by host
 * git, and walking all of `node_modules` on every call would hold the main process for seconds. But the ignore rules are written by
 * the agent (a `!node_modules/` line makes git walk it), so a name alone is not enough: the directory is skipped only when `skippable`
 * (git's own `check-ignore`, and an index lookup) says git leaves it alone, and it is asked after the rest of the tree is clean, so
 * that nothing the question reads (an ignore file) is a link. A `.git` inside a skipped directory is therefore never read by host
 * git, and one in a directory git does walk is always found. The box can't use a skipped directory against the host either: no
 * host git, and no station, reads it.
 */
export async function findTreeProblem(folder: string, options: TreeCheckOptions = {}): Promise<TreeProblem | undefined> {
  const pending: string[] = ['']
  const heavy: string[] = []
  for (;;) {
    while (pending.length) {
      const rel = pending.pop() as string
      let entries
      try {
        entries = await readdir(rel ? path.join(folder, ...rel.split('/')) : folder, { withFileTypes: true })
      } catch (e) {
        // Gone while being read, or not a folder (the folder itself is not made yet).
        if ((e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ENOTDIR') continue
        throw e
      }
      for (const e of entries) {
        const child = rel ? `${rel}/${e.name}` : e.name
        if (isDotGitName(e.name)) return { path: child, kind: 'git' }
        if (e.isSymbolicLink()) return { path: child, kind: 'link' }
        if (e.isFIFO() || e.isSocket() || e.isCharacterDevice() || e.isBlockDevice()) return { path: child, kind: 'special' }
        if (!e.isDirectory()) continue
        if (options.skippable && HEAVY.has(e.name.toLowerCase())) heavy.push(child)
        else pending.push(child)
      }
    }
    const next = heavy.pop()
    if (next === undefined) return undefined
    if (!(await (options.skippable as (rel: string) => Promise<boolean>)(next))) pending.push(next)
  }
}

/** The sentence that says why a work tree can't be used, for a station's reason. */
export function treeProblemText(p: TreeProblem): string {
  if (p.kind === 'git') {
    return `The app folder holds a .git (${p.path}). Foreman keeps the app’s history in its own data folder, so the folder must hold none, in any case or under its short name; the factory won’t run until you remove it. To work in the folder with your own git, clone the app’s factory/ branch from its GitHub repository instead.`
  }
  if (p.kind === 'link') return `The app folder holds a link (${p.path}), which can point outside it, even to a network share. The factory won’t run until you remove it.`
  return `The app folder holds a file that isn’t a plain file (${p.path}), which git could block on. The factory won’t run until you remove it.`
}
