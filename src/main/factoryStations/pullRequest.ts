// The Pull request station (docs/research/software-factory-impl-2.md §4.7, O6). It assembles the pull request packet and its
// evidence for the exact verified commit and hands it to the kit's publisher, which is a dry run unless the app has opted in.
// The body comes from shared/factoryPublish.ts, which makes every agent-written word inert. Nothing here closes or
// edits a pull request, and nothing here reads the app folder's current head: the plan holds the verified sha and no other.
import type { FactoryEvent } from '../../shared/factory'
import { publishBlockers, publishPlan, publishPlanText } from '../../shared/factoryPublish'
import { linksIn } from '../../shared/factoryVerify'
import { sha256Hex, type StationResult, type StationRunner } from '../factory'
import { gatherPublishInputs, publishText, type HardenedGit } from '../factoryPublish'
import type { StationKit } from './kit'

/** Lesson 6, worded for GitHub's real behaviour: a draft may or may not start CI. */
export const CI_NOTE =
  "Whether CI runs on a draft depends on the repository's workflows: many skip drafts, and a `push` to the `factory/*` branch may start others. There is no CI receipt until the required checks have run on this head."
export const NOT_PUBLISHED_NOTE = 'Not published: publishing is off for this app.'
const REOPEN = 'Resume the work order once the cause is dealt with.'
const BASE = 'main'
// A dry run needs a plan, and the plan wants a repository and an account; when publishing is off there are none, so these
// stand in. They only show in the dry run's text, and the publisher is not called then.
const PLACEHOLDER = { repo: 'owner/app', account: 'factory' } as const

/** The commit the last pass of a station recorded in the order's events, or undefined. */
const passedCommit = (events: FactoryEvent[], station: string): string | undefined => {
  const pass = events.filter((e) => e.kind === 'pass' && e.data.station === station).pop()
  return typeof pass?.data.commit === 'string' ? pass.data.commit : undefined
}

const hold = (reason: string): StationResult => ({ outcome: 'hold', reason, reopenWhen: REOPEN })

export const pullRequestStation = (kit: StationKit): StationRunner => {
  return async (ctx) => {
    if (ctx.order === undefined) return { outcome: 'fail', reason: 'The Pull request station needs a work order.' }
    const { app, order } = ctx
    const halted = kit.halted()
    if (halted !== null) return hold(`The factory is halted${halted ? `: ${halted}` : ''}.`)

    // Verify's and Review's records, from the events. Nothing is published unless Review looked at the very commit Verify passed.
    const events = kit.events(app.id, order.id)
    const verified = order.verifiedCommit
    const reviewed = order.reviewedCommit
    if (!verified) return hold('Verify has not recorded a commit it passed for this work order.')
    if (!reviewed) return hold('Review has not passed this work order, so there is nothing reviewed to publish.')
    if (reviewed !== verified) return hold(`Review looked at ${reviewed.slice(0, 12)} but Verify passed ${verified.slice(0, 12)}. Any difference cancels the evidence.`)
    if (passedCommit(events, 'verify') !== verified || passedCommit(events, 'review') !== reviewed) {
      return hold('The recorded passes of Verify and Review do not both name the verified commit.')
    }

    // No link or submodule goes out, whatever the stations before let through (the same rule as Build's and Verify's).
    if (order.baseline?.commit && /^[0-9a-f]{40}$/.test(verified)) {
      const g = kit.git(app.folder)
      // A commit the folder doesn't have is the planner's to refuse, below.
      const links = linksIn(await g.lsTree(verified).catch(() => []), await g.diffNames(order.baseline.commit, verified).catch(() => []))
      if (links.length) return hold(`The verified commit holds a link or submodule (${links.slice(0, 5).join(', ')}), which can point outside any folder it is checked out into, so it is not published.`)
    }

    const publishing = kit.publishing(app.id)
    if (publishing.armed && (!publishing.repo || !publishing.account)) {
      return hold('Publishing is on for this app, but its repository or gh account is missing: run `factory publishing on` again.')
    }
    // The opt-in's repository and account when there is one (armed or not, so a dry run shows the real target).
    const optIn = publishing.repo && publishing.account ? { repo: publishing.repo, account: publishing.account } : PLACEHOLDER

    // Only the verified commit is looked at. The folder's own head is never read: a later commit isn't what was verified.
    const git = kit.git(app.folder)
    const folderGit = {
      commit: async (sha: string) => ((await git.isAncestor(sha, sha).catch(() => false)) ? { sha, tree: '', parents: 0, subject: '' } : undefined),
      changedFiles: (sha: string) => git.diffNames(order.baseline?.commit, sha).catch(() => [] as string[])
    } as unknown as HardenedGit
    const inputs = await gatherPublishInputs(
      app,
      order,
      events,
      { optIn, base: BASE },
      folderGit
    )
    const blockers = publishBlockers(inputs)
    if (blockers.length) return hold(`Nothing can be published yet: ${blockers.join(' ')}`)

    const plan = publishPlan(inputs)
    const hash = sha256Hex(publishPlanText(plan))
    const evidence = { ciReceipt: { head: plan.commit, runs: [], note: CI_NOTE } }
    const artifacts = [{ name: 'pull-request.md', text: publishText(plan, hash) }]
    const dry: StationResult = { outcome: 'pass', note: NOT_PUBLISHED_NOTE, evidence, order: { publish: { planHash: hash, dryRun: true } }, artifacts }

    if (!publishing.armed) return dry
    try {
      const done = await kit.publisher.publish(plan, hash, ctx.signal)
      if ('dryRun' in done) return dry
      return {
        outcome: 'pass',
        note: `Published as a draft pull request: ${done.url}`,
        evidence,
        order: { publish: { planHash: hash, url: done.url, head: done.head, dryRun: false } },
        artifacts
      }
    } catch (err) {
      return hold(`Publishing failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}
