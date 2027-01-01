// The Build station (docs/research/software-factory-impl-2.md §4.4). The developer persona makes the order's acceptance tests
// pass inside the sealed box, with tries. Before each try Foreman puts every frozen file back as the Tests station committed it
// (B); after it, Foreman commits the work (C) and checks the diff for frozen paths before Verify has to. The builder never sees
// the withheld variations: the prompt holds the scenarios and the last feedback, and the feedback is scrubbed of any withheld text.
import { createHash } from 'node:crypto'
import { frozenSet, frozenViolations, isFrozen } from '../../shared/factoryPaths'
import { type StationContext, type StationResult, type StationRunner } from '../factory'
import type { FactoryApp, FactoryOrder } from '../../shared/factory'
import type { AppGit } from './appGit'
import { FACTORY_MODELS, type StationKit } from './kit'
import { linksIn } from '../../shared/factoryVerify'
import { scriptsHash } from './pins'
import { PERSONAS, STATION_LIMITS, buildPrompt } from './prompts'
import { buildRepo } from './buildRepo'
import { changedSince } from './scope'

type Baseline = NonNullable<FactoryOrder['baseline']>

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

/** The feedback with every line of withheld test text taken out (it should never hold any; this is the second lock). */
function scrub(feedback: string, withheld: string[]): string {
  let out = feedback
  for (const text of withheld) {
    for (const line of text.split('\n')) {
      const t = line.trim()
      if (t.length >= 8) out = out.split(t).join('[withheld]')
    }
  }
  return out
}

/** The paths that differ from B and are frozen: changed in the folder, or in a commit since B. */
async function drifted(git: AppGit, baseline: Baseline, frozen: string[]): Promise<string[]> {
  const head = await git.head()
  const paths = new Set<string>()
  for (const e of await git.status()) paths.add(e.path)
  if (head && head !== baseline.commit) for (const p of await git.diffNames(baseline.commit, head)) paths.add(p)
  for (const f of baseline.frozen) if (head && (await git.blobAt(head, f.path)) !== f.blob) paths.add(f.path)
  return [...paths].filter((p) => isFrozen(p, frozen))
}

/** Frozen paths the candidate changed against B, and `package.json#scripts` when it differs. */
async function violationsIn(git: AppGit, baseline: Baseline, candidate: string, frozen: string[]): Promise<string[]> {
  const was = new Map(baseline.frozen.map((f) => [f.path, f.blob]))
  const bad: string[] = []
  for (const p of frozenViolations(await git.diffNames(baseline.commit, candidate), frozen)) {
    if ((await git.blobAt(candidate, p)) !== was.get(p)) bad.push(p)
  }
  // The one scripts pin Tests recorded in the baseline, the same hash Verify compares.
  if (scriptsHash(await git.readAt(candidate, 'package.json')) !== baseline.scripts && !bad.includes('package.json')) bad.push('package.json#scripts')
  // A link or submodule anywhere in what changed: it can point outside any folder the commit is checked out into.
  for (const p of linksIn(await git.lsTree(candidate), await git.diffNames(baseline.commit, candidate))) bad.push(`${p} (a link)`)
  return bad
}

function promptFor(order: FactoryOrder, ctx: StationContext, frozen: string[], commands: string[], feedback: string | undefined): string {
  const scenarios = order.spec.scenarios.map((s) => `${s.id} (${s.kind}): ${s.text}`).join('\n')
  const task = [
    `Make the acceptance tests of work order ${order.seq} pass, with the smallest coherent change to the app. This is try ${ctx.attempt}.`,
    `The tests are in acceptance/ and the order's files are in factory/orders/${order.seq}/. Read them first, then change the app's own code.`,
    commands.length ? `Run these to see where you stand: ${commands.join(' ; ')}.` : '',
    `You may not change these paths, and a change to one fails the try: ${frozen.join(', ')}, and the scripts in package.json. Never weaken, skip or delete a test.`,
    'Other tests of the same scenarios exist that you cannot see. Implement the behaviour the scenarios describe, never the particular values a visible test uses.',
    'Finish with a short message: what you changed and what still fails, if anything.'
  ]
    .filter(Boolean)
    .join('\n')
  return buildPrompt({
    task,
    data: [{ label: 'scenarios', text: scenarios }, ...(feedback ? [{ label: 'feedback-from-the-last-try', text: feedback }] : [])]
  })
}

export const buildStation =
  (kit: StationKit): StationRunner =>
  async (ctx: StationContext): Promise<StationResult> => {
    const { app, order } = ctx
    const baseline = order?.baseline
    if (!order) return { outcome: 'fail', reason: 'The Build station needs a work order.' }
    // With no baseline there are no frozen tests to hold the builder to, and nothing to build against: hold, never pass.
    if (!baseline) return { outcome: 'hold', reason: 'Build needs the baseline Tests committed, and this order has none.', reopenWhen: 'Tests has passed for this order.' }

    if (app.source) return buildRepo(kit, ctx, order, baseline)
    const git = kit.git(app)
    const profile = kit.profile(app as FactoryApp)
    const frozen = frozenSet(profile)

    const head = await git.head()
    if (!head || !(await git.isAncestor(baseline.commit, head))) {
      return { outcome: 'fail', reason: 'The app folder no longer holds the commit the tests were written on, so there is nothing to build on.' }
    }

    // A recovery after the commit and before the pass: the work is committed once, and only the pass is left.
    const marker = (sha: string): string => `build-commit ${order.id}/${ctx.attempt} ${sha}`
    if (ctx.recovered && head !== baseline.commit && (await git.status()).length === 0 && kit.blobs.get(sha256(marker(head))) !== undefined) {
      return await finish(git, baseline, head, frozen, order)
    }

    // 1. Frozen files back as B has them.
    const drift = await drifted(git, baseline, frozen)
    if (drift.length) await git.restore(baseline.commit, drift)

    // 2. The developer, in the app folder.
    const withheld = baseline.withheld.map((w) => kit.blobs.get(w.blob)).filter((t): t is string => typeof t === 'string')
    const feedback = ctx.feedback ? scrub(ctx.feedback, withheld) : undefined
    const commands = [profile.acceptance?.command, ...profile.checks.map((c) => c.command)].filter((c): c is string => !!c)
    const limits = STATION_LIMITS.build
    const run = await kit.agent.run({
      station: 'build',
      persona: PERSONAS.build,
      prompt: promptFor(order, ctx, frozen, commands, feedback),
      tools: 'shell',
      model: FACTORY_MODELS.build,
      maxTurns: limits.turns,
      box: { app, order, station: 'build', timeoutMs: limits.minutes * 60_000, signal: ctx.signal }
    })

    // 5. A usage limit pauses and counts no try; running out of turns or time is a failed try.
    if (run.stop === 'usage-limit') return { outcome: 'usage-limit', ...(run.resetsAt ? { resetsAt: run.resetsAt } : {}) }
    if (run.stop === 'aborted') return { outcome: 'fail', reason: 'The build was stopped before it finished.' }
    if (run.stop === 'max-turns') return { outcome: 'fail', reason: `The builder used all ${limits.turns} turns without finishing. Its changes are kept for the next try.` }
    if (run.stop === 'timeout') return { outcome: 'fail', reason: `The builder ran past ${limits.minutes} minutes without finishing. Its changes are kept for the next try.` }
    if (run.stop === 'error') return { outcome: 'fail', reason: `The builder stopped with an error: ${run.error ?? 'unknown'}` }

    // The builder has a shell and can commit itself, so the folder's status alone says nothing: a history that no longer builds on
    // the head before the run can't be built on. What it changed is judged below on the diff from B to the candidate, which
    // holds every commit it made as well as its uncommitted work (a frozen path that is not B's blob fails, however it got there).
    const changed = await changedSince(git, head)
    // Foreman makes every commit. A head that moved during the run (the builder ran `git commit`, or rewrote the history) is put
    // back where it was, the builder's files left as they are for the next try, and the try fails: the builder's commit is never
    // the candidate, nor in its history.
    if (changed.rewritten || changed.moved) {
      // What its commits changed is still judged, so the reason names a frozen file it touched.
      const bad = !changed.rewritten && changed.moved ? await violationsIn(git, baseline, changed.moved, frozen) : []
      await git.rewindTo(head).catch(() => undefined)
      if (changed.rewritten) return { outcome: 'fail', reason: 'The builder rewrote the app’s history, so there is no candidate to verify. Foreman commits; the builder only changes files.' }
      const own = 'It also made a commit itself, which only Foreman does: its commit was taken out and its changes are kept, uncommitted, for the next try.'
      if (bad.length) return { outcome: 'fail', reason: `${frozenReason(bad)} ${own}` }
      return { outcome: 'fail', reason: 'The builder made a commit itself, which only Foreman does. Its commit was taken out and its changes are kept, uncommitted, for the next try: change files, never commit.' }
    }
    // 3. Commit what it did, once.
    const commit = await git.commitAll(`Build for work order ${order.seq}`, `Foreman-Factory-Build: ${order.id}/${ctx.attempt}`)
    kit.blobs.put(marker(commit))
    return await finish(git, baseline, commit, frozen, order)
  }

const frozenReason = (bad: string[]): string => `The builder changed frozen files (${bad.join(', ')}). They are put back for the next try; the tests and the package scripts are not yours to change.`

// 4. The cheap frozen check, then the pass.
async function finish(git: AppGit, baseline: Baseline, commit: string, frozen: string[], order: FactoryOrder): Promise<StationResult> {
  const bad = await violationsIn(git, baseline, commit, frozen)
  if (bad.length) {
    return { outcome: 'fail', reason: frozenReason(bad) }
  }
  if ((await git.diffNames(baseline.commit, commit)).length === 0) {
    return { outcome: 'fail', reason: 'The builder made no change to the app, so the new scenarios cannot pass.' }
  }
  return { outcome: 'pass', commit, order: { candidateCommit: commit }, note: `Built work order ${order.seq}.` }
}
