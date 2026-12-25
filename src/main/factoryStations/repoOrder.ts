// What the order stations of an adopted repository share (docs/research/software-factory-adopt.md §2.5): one checkout restored
// to the order's own head (D43a), the profile's environment on a scratch folder outside it (D57), and the guides (D48).
import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import type { FactoryOrder } from '../../shared/factory'
import type { RepoProfile } from '../../shared/factoryRepoProfile'
import { stopBlock } from '../../shared/factoryRepoText'
import type { StationContext, StationResult } from '../factory'
import type { AppGit } from './appGit'
import type { AgentResult, StationKit } from './kit'
import { repoProfileOf } from './profile'
import { installInto, lockKey, profileEnv, type RepoCommand } from './repoRun'
import { repoRules } from './shapeRepo'

export interface RepoOrder {
  profile: RepoProfile
  git: AppGit
  // The run's own folder, outside the checkout, and the profile's environment on it.
  env: Record<string, string>
  scratch: { dir: string; dispose(): Promise<void> }
}

export async function repoOrder(kit: StationKit, ctx: StationContext, order: FactoryOrder, station: string): Promise<RepoOrder> {
  const profile = repoProfileOf(ctx.app, kit.blobs.get)
  const scratch = await kit.scratch(ctx.app.id, `${station}-${order.seq}`)
  const home = path.join(scratch.dir, 'run')
  await mkdir(home, { recursive: true })
  return { profile, git: kit.git(ctx.app), env: profileEnv(profile, home), scratch }
}

/**
 * The checkout at this order's head. When the checkout already is that order's (a retry of the same station), its uncommitted
 * work is kept; otherwise it is restored, and anything untracked but `node_modules` goes.
 */
export async function restoreCheckout(kit: StationKit, appId: string, git: AppGit, order: FactoryOrder, head: string): Promise<void> {
  const key = `checkout:${appId}`
  const same = kit.records?.get<string>(key) === order.id && (await git.head()) === head
  if (!same) {
    await git.checkoutAt(head)
    await git.cleanPaths()
    kit.records?.put(key, order.id)
  }
}

export const removeRecords = (folder: string): Promise<void> => rm(path.join(folder, '.factory'), { recursive: true, force: true })

/** The checkout's `node_modules` for this commit's lockfile: kept while it is the same, else copied from the cache or installed. */
export async function checkoutModules(c: RepoCommand, profile: RepoProfile, git: AppGit, commit: string): Promise<StationResult | undefined> {
  const key = await lockKey(git, profile, commit)
  const record = `modules:${c.app.id}`
  if (c.kit.records?.get<string>(record) === key) return undefined
  // Forgotten before the folder goes, so a failed install never leaves a record that says another lockfile's are there.
  c.kit.records?.put(record, null)
  await rm(path.join(c.dir, 'node_modules'), { recursive: true, force: true })
  const install = await installInto(c, profile, key)
  if (install.failed) return { outcome: 'fail', reason: `The install failed (${install.failed.command}): ${`${install.failed.result.stdout}${install.failed.result.stderr}`.slice(-600).trim()}` }
  c.kit.records?.put(record, key)
  return undefined
}

export const rulesFor = (r: RepoOrder, commit: string): Promise<{ label: string; text: string }[]> => repoRules(r.git, r.profile, commit)

/** How an agent's run ended, when that isn't a finished run: a pause, a fail, or a person's question (D49). */
export function agentEnd(station: string, run: AgentResult): StationResult | undefined {
  if (run.stop === 'usage-limit') return { outcome: 'usage-limit', ...(run.resetsAt ? { resetsAt: run.resetsAt } : {}) }
  if (run.stop !== 'done') return { outcome: 'fail', reason: run.stop === 'error' ? `${station} failed: ${run.error ?? 'the agent reported an error.'}` : `${station} did not finish (${run.stop}).` }
  const stop = stopBlock(run.finalText)
  return stop ? { outcome: 'hold', reason: stop.why, reopenWhen: stop.ask } : undefined
}
