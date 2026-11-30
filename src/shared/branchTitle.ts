import type { GitStatus } from './types'

/**
 * What the side panel's title says: where the branch stands, in nouns, never an action. The button beside it keeps
 * its verb (primaryAction in src/main/github.ts picks that). In order: what isn't committed, what the remote has that
 * the branch doesn't, what isn't pushed, then the pull request (its state is `primary.label`, shown beside its number),
 * or that there is none yet.
 */
export type BranchTitle =
  | { kind: 'uncommitted' | 'behind' | 'unpushed'; count: number }
  | { kind: 'pr' | 'noPr' | 'committed' | 'clean' }

export function branchTitle(s: Omit<GitStatus, 'primary'>): BranchTitle {
  const pr = s.pr
  // Merged or closed: the pull request's state says it, whatever came after.
  if (pr && pr.state !== 'OPEN') return { kind: 'pr' }
  if (s.uncommitted > 0) return { kind: 'uncommitted', count: s.uncommitted }
  if (!pr && s.aheadBase === 0) return { kind: 'clean' }
  if (s.behind > 0) return { kind: 'behind', count: s.behind }
  // With no upstream nothing of the branch is on the remote yet: its commits since the base are what isn't pushed.
  const unpushed = s.upstream ? s.ahead : s.hasRemote ? s.aheadBase : 0
  if (unpushed > 0) return { kind: 'unpushed', count: unpushed }
  if (pr) return { kind: 'pr' }
  return s.hasRemote && !s.onBase ? { kind: 'noPr' } : { kind: 'committed' }
}
