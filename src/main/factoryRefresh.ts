// Refresh (docs/research/software-factory-adopt.md §4.1): an adopted repository's work order is rebased onto the base branch
// as it is now, in a scratch copy of Foreman's own with hooks off. Main is never merged in. A clean rebase reopens the order
// at Verify with the new pins; a conflict in the change sends it back to Build on a rebased B, and a conflict in the tests
// (or tests the rebase changed) back to Tests. The approval holds only while what was approved is unchanged: when main has
// changed a file the order names one by one, Spec writes the order again and the owner approves it. None counts a try.
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import type { FactoryApp, FactoryOrder } from '../shared/factory'
import { scriptsHash } from './factoryStations/pins'
import { treeRefusal } from './factoryAdopt'
import type { AppGit } from './factoryStations/appGit'
import { changedProfile } from './factoryStations/profile'

export interface Rebased {
  // Where the order goes on from: `spec` when the approval no longer holds.
  to: 'spec' | 'tests' | 'build' | 'verify'
  note: string
  // Its head there.
  head: string
  order: Pick<FactoryOrder, 'packetCommit' | 'baseline' | 'candidateCommit'>
  // What moved in the change itself, for Review.
  rangeDiff?: string
  // The pins that were rebased: the order must still have them when the result is recorded.
  from: Pick<FactoryOrder, 'packetCommit' | 'candidateCommit'>
}

/** The base branch holds another profile than the confirmed one: its text, to be confirmed. */
export class ProfileChanged extends Error {
  constructor(
    message: string,
    readonly text: string
  ) {
    super(message)
  }
}

export interface RefreshDeps {
  git: AppGit
  // A folder of the factory's data for the scratch copies.
  scratch: string
  env?: Record<string, string>
}

const RANGE_DIFF_CAP = 60_000

/** The rebase of one order, or why there is nothing to do. It moves no record: the caller does, with what this returns. */
export async function rebaseOntoMain(deps: RefreshDeps, app: FactoryApp, order: FactoryOrder): Promise<Rebased | { current: string }> {
  const { git } = deps
  const source = app.source!
  const { packetCommit: p, baseline, candidateCommit: c } = order
  if (!p || !baseline || !c) throw new Error('There is nothing to refresh until the work order has a candidate.')
  const m = await git.fetchRef(source.url, source.base, deps.env)
  if (m === p) return { current: `${source.base} has not moved since work order ${order.seq} was built.` }
  const changed = await changedProfile(git, m, source.profile?.fingerprint ?? '')
  if (changed !== undefined) throw new ProfileChanged(`The profile changed on ${source.base}. Confirm it first: \`foreman factory profile ${app.name}\`.`, changed)
  const bad = treeRefusal(await git.treeEntries(m))
  if (bad) throw new Error(bad)

  const from = { packetCommit: p, candidateCommit: c }
  const moved = `${source.base} moved to ${m.slice(0, 12)}`
  // What the owner approved by name (the Paths a with_approval file has to be named in): main changing one of them is new
  // code under the approval, so it doesn't carry over.
  const named = new Set((order.spec.paths ?? []).filter((x) => !/[*?[\]{}]/.test(x)).map((x) => x.toLowerCase()))
  const underApproval = (await git.diffNames(p, m)).filter((f) => named.has(f.toLowerCase()))
  if (underApproval.length) {
    return { from, to: 'spec', note: `${moved} and changes ${underApproval.join(', ')}, which the approved order names, so the approval doesn't hold on the new code: Spec writes the order again and you approve it.`, head: m, order: { packetCommit: m } }
  }
  await mkdir(deps.scratch, { recursive: true })
  const dir = await mkdtemp(path.join(deps.scratch, 'refresh-'))
  try {
    const index = (await git.commitsBetween(p, c)).indexOf(baseline.commit)
    if (index < 0) throw new Error('The tests’ commit is not part of the candidate.')
    const whole = await git.rebase(m, p, c, path.join(dir, 'whole'))
    const pinned = async (b: string): Promise<NonNullable<FactoryOrder['baseline']>> => ({ ...baseline, commit: b, scripts: scriptsHash(await git.readAt(b, 'package.json')) })
    // The acceptance tests as the rebase left them: a test gone or changed is no longer the one Tests wrote.
    const testsMoved = async (b: string): Promise<string[]> => {
      const out: string[] = []
      for (const f of baseline.frozen) if ((await git.blobAt(b, f.path)) !== f.blob) out.push(f.path)
      return out
    }
    const rewrite = (files: readonly string[]): Rebased => ({ from, to: 'tests', note: `${moved}, and the rebase changed the acceptance tests in ${files.join(', ')}. Write them again.`, head: m, order: { packetCommit: m } })
    if ('head' in whole) {
      const b = (await git.commitsBetween(m, whole.head))[index]
      const changedTests = await testsMoved(b)
      if (changedTests.length) return rewrite(changedTests)
      const rangeDiff = (await git.rangeDiff(p, c, m, whole.head)).slice(0, RANGE_DIFF_CAP)
      return { from, to: 'verify', note: `${moved}; the change was rebased onto it.`, head: whole.head, order: { packetCommit: m, baseline: await pinned(b), candidateCommit: whole.head }, rangeDiff }
    }
    const tests = await git.rebase(m, p, baseline.commit, path.join(dir, 'tests'))
    const files = whole.conflicts.join(', ')
    if ('head' in tests) {
      const changedTests = await testsMoved(tests.head)
      if (changedTests.length) return rewrite(changedTests)
      return { from, to: 'build', note: `${moved} and conflicts with the change in ${files}. Make the change again on the new code.`, head: tests.head, order: { packetCommit: m, baseline: await pinned(tests.head) } }
    }
    return { from, to: 'tests', note: `${moved} and conflicts with the acceptance tests in ${tests.conflicts.join(', ')}. Write them again.`, head: m, order: { packetCommit: m } }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
