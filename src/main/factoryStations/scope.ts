// What an agent changed in the app folder, by the diff and not by the folder's status alone (D18). A shell agent can run
// `git commit` itself, which leaves the folder clean while the history moved; so a station that lets an agent write looks at the
// commits between the head before the run and the head after it as well as at the uncommitted changes.
import type { AppGit } from './appGit'

export interface Changed {
  // Uncommitted paths, and paths of the commits the run added.
  paths: string[]
  // The head after the run, when it is not the head before.
  moved?: string
  // The head moved to something that does not build on the head before (history rewritten, or another root).
  rewritten: boolean
}

export async function changedSince(git: AppGit, before: string): Promise<Changed> {
  const paths = new Set((await git.status()).map((e) => e.path))
  const after = await git.head()
  if (!after || after === before) return { paths: [...paths], rewritten: !after }
  // A head in a repository that no longer has `before` (a new root, say) makes git fail: that is a rewrite too.
  const builds = await git.isAncestor(before, after).catch(() => false)
  if (builds) for (const p of await git.diffNames(before, after)) paths.add(p)
  return { paths: [...paths], moved: after, rewritten: !builds }
}
