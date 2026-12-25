// Build for an adopted repository (docs/research/software-factory-adopt.md §2.5): on host, in the checkout, with the lockfile's
// installed modules and the profile's environment. The cheap protected-path check runs here too, before Verify.
import type { FactoryOrder } from '../../shared/factory'
import type { RepoProfile } from '../../shared/factoryRepoProfile'
import { scopeCheck } from '../../shared/factoryScope'
import type { StationContext, StationResult } from '../factory'
import { FACTORY_MODELS, type StationKit } from './kit'
import { PERSONAS, REPO_PERSONA, STATION_LIMITS, buildPrompt, type DataBlock } from './prompts'
import { agentEnd, checkoutModules, repoOrder, restoreCheckout, rulesFor } from './repoOrder'

type Baseline = NonNullable<FactoryOrder['baseline']>
const fail = (reason: string): StationResult => ({ outcome: 'fail', reason })

function prompt(ctx: StationContext, order: FactoryOrder, profile: RepoProfile, rules: DataBlock[], testDir: string): string {
  const scenarios = order.spec.scenarios.map((s) => `${s.id} (${s.kind}): ${s.text}`).join('\n')
  const commands = [...profile.checks.filter((c) => !c.needs_git).map((c) => c.command), profile.acceptance.command.replace('{files}', testDir)]
  return buildPrompt({
    task: [
      `Make the acceptance tests of work order ${order.seq} pass, with the smallest coherent change. This is try ${ctx.attempt}. The tests are in ${testDir}/; read them first.`,
      `Run these to see where you stand: ${commands.join(' ; ')}.`,
      `The order may change: ${(order.spec.paths ?? []).join(', ')}.`,
      `Never change: ${profile.protected.never.join(', ')}; the listed package.json keys (${profile.protected.package_json.join(', ')}); or ${testDir}/. Never weaken, skip or delete a test.`,
      `Change only when the list above names the file itself: ${profile.protected.with_approval.join(', ')}.`,
      ...(profile.generated ?? []).map((g) => `${g.paths.join(', ')} is generated: run \`${g.command}\`, never edit it by hand.`),
      'Do not run the app, its dev server, its screenshot or packaging commands, or any test that needs a live service or a credential. Never commit, push or open a pull request: Foreman does that.',
      'Other tests of the same scenarios exist that you cannot see. Implement the behaviour the scenarios describe.',
      'Finish with a short message: what you changed and what still fails, if anything.'
    ].join('\n'),
    rules,
    data: [{ label: 'scenarios', text: scenarios }, ...(ctx.feedback ? [{ label: 'feedback-from-the-last-try', text: ctx.feedback }] : [])]
  })
}

export async function buildRepo(kit: StationKit, ctx: StationContext, order: FactoryOrder, baseline: Baseline): Promise<StationResult> {
  const { app, signal } = ctx
  const base = order.packetCommit!
  const r = await repoOrder(kit, ctx, order, 'build')
  try {
    const { git, profile } = r
    const head = (await git.orderRef(order.seq)) ?? baseline.commit
    await restoreCheckout(kit, app.id, git, order, head)
    const install = await checkoutModules({ kit, app, order, station: 'build', dir: app.folder, env: r.env, signal }, profile, git, baseline.commit)
    if (install) return install
    const baseFiles = new Set((await git.lsTree(base)).map((f) => f.path))
    const frozen = new Set(baseline.frozen.map((f) => f.path))
    const check = async (commit: string): Promise<string[]> => {
      const changed = await git.diffNames(baseline.commit, commit)
      const { violations } = scopeCheck({
        profile,
        paths: order.spec.paths ?? [],
        dependencies: order.dependencies ?? [],
        changed,
        baseFiles,
        basePackage: await git.readAt(base, 'package.json'),
        candidatePackage: await git.readAt(commit, 'package.json')
      })
      return [...new Set([...violations, ...changed.filter((p) => frozen.has(p))])]
    }
    // Before each try the tests are as B has them, and what an earlier try changed without leave is put back.
    const drift = (await check(head)).filter((p) => !p.startsWith('package.json#'))
    await git.restore(baseline.commit, [...new Set([...frozen, ...drift])])

    const testDir = baseline.frozen[0]?.path.split('/').slice(0, -1).join('/') ?? profile.acceptance.dir
    const limits = STATION_LIMITS.build
    const run = await kit.agent.run({
      station: 'build',
      persona: PERSONAS.build + REPO_PERSONA,
      prompt: prompt(ctx, order, profile, await rulesFor(r, base), testDir),
      tools: 'shell',
      model: FACTORY_MODELS.build,
      maxTurns: limits.turns,
      box: { app, order, station: 'build', env: r.env, timeoutMs: limits.minutes * 60_000, signal }
    })
    const ended = agentEnd('Build', run)
    if (ended) return ended
    // Foreman makes every commit: one the builder made is taken out, its files left for the next try.
    if ((await git.head()) !== head) {
      await git.rewindTo(head)
      return fail('The builder made a commit itself, which only Foreman does. It was taken out and the changes are kept for the next try.')
    }
    const commit = await git.commitAll(`Build for work order ${order.seq}`, `Foreman-Factory-Build: ${order.id}/${ctx.attempt}`)
    await git.setOrderRef(order.seq, commit)
    if (!(await git.diffNames(baseline.commit, commit)).length && head === baseline.commit) return fail('The builder made no change, so the new scenarios cannot pass.')
    const bad = await check(commit)
    if (bad.length) return fail(`The builder changed protected files (${bad.join(', ')}). They are not this order’s to change.`)
    return { outcome: 'pass', commit, order: { candidateCommit: commit }, note: `Built work order ${order.seq}.` }
  } finally {
    await r.scratch.dispose()
  }
}
