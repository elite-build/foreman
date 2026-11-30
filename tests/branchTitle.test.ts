import { describe, expect, it } from 'vitest'
import { branchTitle } from '../src/shared/branchTitle'
import type { GitStatus, PullRequestInfo } from '../src/shared/types'

const status = (over: Partial<GitStatus>): Omit<GitStatus, 'primary'> => ({
  branch: 'b',
  baseRef: 'origin/main',
  upstream: 'origin/b',
  hasRemote: true,
  ahead: 0,
  behind: 0,
  aheadBase: 2,
  behindBase: 0,
  uncommitted: 0,
  conflicted: false,
  onBase: false,
  ghAvailable: true,
  ...over
})
const pr = (state: PullRequestInfo['state']) => ({ number: 12, state, checks: [] }) as unknown as PullRequestInfo

describe('branchTitle', () => {
  it('counts what is not committed first, with or without a remote', () => {
    expect(branchTitle(status({ uncommitted: 3, hasRemote: false, upstream: undefined }))).toEqual({ kind: 'uncommitted', count: 3 })
    expect(branchTitle(status({ uncommitted: 3, pr: pr('OPEN') }))).toEqual({ kind: 'uncommitted', count: 3 })
  })

  it('then what the remote has, then what is not pushed (all of the branch when it has no upstream yet)', () => {
    expect(branchTitle(status({ behind: 3, ahead: 1 }))).toEqual({ kind: 'behind', count: 3 })
    expect(branchTitle(status({ ahead: 2 }))).toEqual({ kind: 'unpushed', count: 2 })
    expect(branchTitle(status({ upstream: undefined, aheadBase: 4 }))).toEqual({ kind: 'unpushed', count: 4 })
  })

  it('then the pull request, or that there is none', () => {
    expect(branchTitle(status({ pr: pr('OPEN') }))).toEqual({ kind: 'pr' })
    expect(branchTitle(status({}))).toEqual({ kind: 'noPr' })
    // No remote, or straight on the base branch: there is no pull request to have.
    expect(branchTitle(status({ hasRemote: false, upstream: undefined }))).toEqual({ kind: 'committed' })
    expect(branchTitle(status({ onBase: true }))).toEqual({ kind: 'committed' })
  })

  it('says a merged or closed pull request whatever came after, and no changes when there are none', () => {
    expect(branchTitle(status({ pr: pr('MERGED'), uncommitted: 1 }))).toEqual({ kind: 'pr' })
    expect(branchTitle(status({ pr: pr('CLOSED') }))).toEqual({ kind: 'pr' })
    expect(branchTitle(status({ aheadBase: 0 }))).toEqual({ kind: 'clean' })
  })
})
