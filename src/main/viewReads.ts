// The window's reads of what it shows that run git: the diff, git status, branches, files, an organization's memory,
// employees and channels. While main answers one, its git calls go ahead of background work for a free slot
// (git.ts, forView), so opening the diff while agents work doesn't wait behind their checkpoints. Reads only: a method
// that starts work would carry the priority into everything that work does. Nor a read that waits for a writer to
// finish first (memoryStatus waits on the organization's memory writes, memory.ts `exclusive`): the lane would push
// that writer's git behind the window's other reads, and the read it was meant to speed up with it.
import type { Api } from '../shared/types'
import { forView } from './git'

export const VIEW_READS: ReadonlySet<keyof Api> = new Set<keyof Api>([
  'getDiff', 'diffSources', 'branchCommitCount', 'branchCommits', 'getAlertDiff', 'archivedDiff', 'archivePreview', 'gitStatus', 'checksStatus',
  'reviewThreads', 'listBranches', 'listRemotes', 'listWorktrees', 'listFiles', 'searchFiles', 'listDir', 'readFile', 'workspaceLineage',
  'memoryTree', 'memoryReadFile', 'memoryFileHistory', 'memorySearch', 'listEmployees', 'listEmployeeTasks', 'listEmployeeRuns', 'listChannels'
])

/** Answer a call from the window: in the view lane when it's one of VIEW_READS. */
export function answer<T>(method: keyof Api, fn: () => T): T {
  return VIEW_READS.has(method) ? forView(fn) : fn()
}
