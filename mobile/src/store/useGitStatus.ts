// A workspace's git and pull request state as the computer works it out (the desktop's Git panel reads the same): its
// branch against the base, what isn't committed or pushed, the pull request and its CI, and the next step to take.
// It can reach GitHub, so it is read when the conversation opens, when the workspace's own state moves (a turn ends,
// the pull request's facts change) and after an action, never on a timer.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { GitStatus, Workspace } from '@shared/types'
import type { ComputerLink } from '../api/connection'
import { asleep, errorText } from './format'

export interface GitState {
  status: GitStatus | null
  error: string | null
  loading: boolean
  refresh(): Promise<void>
}

/** What, when it changes, makes the status worth reading again. */
function stamp(workspace: Workspace, turnEnded: string | undefined): string {
  const stat = workspace.diffStat
  const pr = workspace.prInfo
  return [workspace.statusAt, stat ? `${stat.files}:${stat.additions}:${stat.deletions}` : '', pr ? `${pr.number}:${pr.state}:${pr.facts?.readAt ?? ''}` : '', turnEnded ?? ''].join('|')
}

export function useGitStatus(link: ComputerLink, workspace: Workspace, turnEnded: string | undefined, enabled: boolean): GitState {
  const [status, setStatus] = useState<GitStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const latest = useRef(0)
  const live = link.status === 'live'
  const sleeping = asleep(workspace)
  const key = stamp(workspace, turnEnded)

  const read = useCallback(async () => {
    const token = ++latest.current
    setLoading(true)
    try {
      const next = await link.call('gitStatus', workspace.id)
      if (token === latest.current) { setStatus(next); setError(null) }
    } catch (err) {
      if (token === latest.current) setError(errorText(err, 'Could not read the branch.'))
    } finally {
      if (token === latest.current) setLoading(false)
    }
  }, [link, workspace.id])

  useEffect(() => {
    if (enabled && live && !sleeping) void read()
  }, [enabled, live, sleeping, key, read])

  return { status, error, loading, refresh: read }
}
