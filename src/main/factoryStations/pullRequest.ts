// The Pull request station (docs/research/software-factory-impl-2.md §4.7, O6). It assembles the pull request packet and its
// evidence for the exact verified commit, stores the plan with its hash, and finishes the order at "ready to publish". It never
// pushes and never opens a pull request, whatever the app's publishing opt-in says (the owner's decision, 2026-12-23): only the
// owner's own `foreman factory publish <order> --plan <hash>` does, and the kit holds no publisher to call.
// The body comes from shared/factoryPublish.ts, which makes every agent-written word inert. Nothing here closes or
// edits a pull request, and nothing here reads the app folder's current head: the plan holds the verified sha and no other.
import { quarantineSetting, type FactoryApp, type FactoryEvent, type FactoryOrder } from '../../shared/factory'
import type { Quarantined } from '../../shared/factoryBaseline'
import { adoptedPublishInputs } from '../factoryRepoPublish'
import { profileFingerprint, repoProfileOf } from './profile'
import { publishBlockers, publishPlan, publishPlanText } from '../../shared/factoryPublish'
import { linksIn } from '../../shared/factoryVerify'
import { tokenRule } from '../../shared/factorySecrets'
import { sha256Hex, type StationResult, type StationRunner } from '../factory'
import { gatherPublishInputs, publishText, type HardenedGit } from '../factoryPublish'
import type { StationKit } from './kit'

/** Lesson 6, worded for GitHub's real behaviour: a draft may or may not start CI. */
export const CI_NOTE =
  "Whether CI runs on a draft depends on the repository's workflows: many skip drafts, and a `push` to the `factory/*` branch may start others. There is no CI receipt until the required checks have run on this head."
export const NOT_PUBLISHED_NOTE = 'Ready to publish: the factory never pushes by itself. Read the plan with `foreman factory publish <order> --dry-run`, then run it with `--plan <hash>`.'
const REOPEN = 'Resume the work order once the cause is dealt with.'
const BASE = 'main'
// A plan wants a repository and an account; when the app has not opted in there are none, so these stand in. The owner's
// `publish --plan` refuses a plan for any other target than the opt-in's.
const PLACEHOLDER = { repo: 'owner/app', account: 'factory' } as const

/** The commit the last pass of a station recorded in the order's events, or undefined. */
const passedCommit = (events: FactoryEvent[], station: string): string | undefined => {
  const pass = events.filter((e) => e.kind === 'pass' && e.data.station === station).pop()
  return typeof pass?.data.commit === 'string' ? pass.data.commit : undefined
}

const hold = (reason: string): StationResult => ({ outcome: 'hold', reason, reopenWhen: REOPEN })

async function adoptedInputs(kit: StationKit, app: FactoryApp, order: FactoryOrder, events: FactoryEvent[]) {
  const profile = repoProfileOf(app, kit.blobs.get)
  const account = app.source?.account
  return adoptedPublishInputs(
    {
      git: kit.git(app),
      profile,
      fingerprint: profileFingerprint(profile),
      quarantine: kit.records?.get<Quarantined[]>(quarantineSetting(app.id)) ?? [],
      events,
      ...(account && kit.sourceEnv ? { env: await kit.sourceEnv(account) } : {})
    },
    app,
    order
  )
}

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
      const g = kit.git(app)
      // A commit the folder doesn't have is the planner's to refuse, below.
      const links = linksIn(await g.lsTree(verified).catch(() => []), await g.diffNames(app.source ? order.packetCommit : order.baseline.commit, verified).catch(() => []))
      if (links.length) return hold(`The verified commit holds a link or submodule (${links.slice(0, 5).join(', ')}), which can point outside any folder it is checked out into, so it is not published.`)
    }

    const publishing = kit.publishing(app.id)
    // The opt-in's repository and account when there is one, so the plan shows the real target.
    const optIn = publishing.repo && publishing.account ? { repo: publishing.repo, account: publishing.account } : PLACEHOLDER

    // Only the verified commit is looked at. The folder's own head is never read: a later commit isn't what was verified.
    const git = kit.git(app)
    const folderGit = {
      commit: async (sha: string) => ((await git.isAncestor(sha, sha).catch(() => false)) ? { sha, tree: '', parents: 0, subject: '' } : undefined),
      changedFiles: (sha: string) => git.diffNames(order.baseline?.commit, sha).catch(() => [] as string[])
    } as unknown as HardenedGit
    const inputs = await gatherPublishInputs(
      app,
      order,
      // The app line's events too: they say whether Shape or Setup ran outside the box.
      [...kit.events(app.id, null), ...events],
      { optIn, base: app.source?.base ?? BASE, ...(app.source ? { adopted: await adoptedInputs(kit, app, order, events) } : {}) },
      folderGit
    )
    const blockers = publishBlockers(inputs)
    if (blockers.length) return hold(`Nothing can be published yet: ${blockers.join(' ')}`)

    const plan = publishPlan(inputs)
    if (tokenRule(plan.pr.title) || tokenRule(plan.pr.body)) return hold('The pull request’s title or body holds what looks like a secret (a token of a real shape), so it is not planned.')
    const hash = sha256Hex(publishPlanText(plan))
    const evidence = { ciReceipt: { head: plan.commit, runs: [], note: CI_NOTE } }
    const artifacts = [{ name: 'pull-request.md', text: publishText(plan, hash) }]
    return { outcome: 'pass', note: NOT_PUBLISHED_NOTE, evidence, order: { publish: { planHash: hash, dryRun: true } }, artifacts }
  }
}
