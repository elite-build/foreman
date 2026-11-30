// The person a generated workspace name comes from (shared/workspacePeople.ts), for the divider at the top of a chat.
// The list is about 670 KB, so it comes in a chunk of its own: fetched while the window is idle after its first paint
// (main.tsx), or the first time a chat needs it, whichever is sooner.
import { useSyncExternalStore } from 'react'
import type { Workspace } from '../../shared/types'
import type { WorkspacePerson } from '../../shared/workspacePeople'

type Lookup = (workspace: Pick<Workspace, 'namesake' | 'name' | 'branch' | 'placeholderBranch'>) => WorkspacePerson | undefined

let lookup: Lookup | null = null
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

/** Bring in the list (once; later calls share the first). A failed load may be tried again. */
export function loadWorkspacePeople(): Promise<void> {
  loading ??= import('../../shared/workspacePeople').then(
    (m) => {
      lookup = m.workspacePerson
      for (const listener of listeners) listener()
    },
    (err: unknown) => {
      loading = null
      console.error('Could not load the workspace names:', err)
    }
  )
  return loading
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The workspace's namesake; undefined until the list has loaded (this starts it), then drawn again. */
export function useWorkspacePerson(workspace: Pick<Workspace, 'namesake' | 'name' | 'branch' | 'placeholderBranch'>): WorkspacePerson | undefined {
  const found = useSyncExternalStore(subscribe, () => lookup)
  if (!found) void loadWorkspacePeople()
  return found?.(workspace)
}
