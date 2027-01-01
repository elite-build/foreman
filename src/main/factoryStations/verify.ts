// The Verify station (docs/research/software-factory-impl-2.md §4.5): Foreman only, on the exact candidate commit, in a
// scratch folder it owns (D30). No agent runs here. It checks the pins, the frozen set and the dependencies on the diff, then
// runs the install, the checks, the acceptance tests with the withheld variations added, and the real interface in the box;
// `verifyDecision` (src/shared/factoryVerify.ts) says what the results mean. Nothing is ever run in the app's own folder.
import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { TestOutcome } from '../../shared/factory'
import { frozenSet } from '../../shared/factoryPaths'
import { parseResults, scenarioResults, type ParsedResults } from '../../shared/factoryResults'
import {
  RERUNS,
  RESULTS_BYTES,
  looksWithheld,
  acceptancePath,
  orderTarget,
  ownResults,
  withheldTestPath,
  dependencyFacts,
  frozenReport,
  howToTry,
  linksIn,
  lockfileProblems,
  pinProblems,
  scenarioOutcome,
  staticDecision,
  verifyDecision,
  type CheckFacts,
  type ScenarioFacts
} from '../../shared/factoryVerify'
import type { StationResult, StationRunner } from '../factory'
import { judgeResidual } from '../factoryJudge'
import { runAcceptance } from './acceptance'
import { UnsafePath, checkInside, filesInside, removeInside, writeInside } from './fsSafe'
import type { BoxResult, StationKit } from './kit'
import { scriptsHash } from './pins'
import { verifyRepo } from './verifyRepo'
import { buildStep, installSteps } from './profile'

const INSTALL_MS = 10 * 60_000
const CHECK_MS = 10 * 60_000
const ACCEPTANCE_MS = 15 * 60_000
const LOG_IN_EVIDENCE = 2000
const LOG_ARTIFACT = 64 * 1024

const tail = (s: string, n: number): string => (s.length > n ? s.slice(s.length - n) : s)
const outputOf = (r: BoxResult): string => [r.stdout, r.stderr].filter(Boolean).join(r.stdout && r.stderr ? '\n' : '')
const green = (r: BoxResult): TestOutcome => (r.code === 0 && !r.timedOut && !r.aborted ? 'passed' : 'failed')
const slug = (s: string): string => s.replace(/[^a-z0-9-]/gi, '-').toLowerCase().slice(0, 40)

export const verifyStation =
  (kit: StationKit): StationRunner =>
  async (ctx) => {
    const { app, order } = ctx
    if (app.source) return verifyRepo(kit, ctx)
    const profile = kit.profile(app)
    const notVerified = [...profile.notVerified, ...judgeResidual(profile.name)]
    const evidence = { notVerified }
    if (!order) return { outcome: 'fail', reason: 'Verify needs a work order.', evidence }
    const baseline = order.baseline
    const candidate = order.candidateCommit
    const packet = order.packetCommit
    // Facts Spec, Tests and Build should have recorded. Missing ones are the line's problem, not a verdict on the code.
    const missing = [packet ? '' : 'Spec’s pinned commit', baseline ? '' : 'Tests’ baseline', candidate ? '' : 'Build’s candidate'].filter(Boolean)
    if (!baseline || !candidate || !packet) {
      return { outcome: 'hold', reason: `Verify is missing ${missing.join(', ')}.`, reopenWhen: 'Spec, Tests and Build have each passed for this order', evidence }
    }

    const git = kit.git(app)
    const stopped = (): StationResult | undefined => (ctx.signal.aborted ? { outcome: 'fail', reason: 'Verify was stopped before it finished.', evidence } : undefined)

    // 1. Pins. The exact commit ids are asked about; a stale pin holds.
    const pinFacts = {
      packet,
      baseline: baseline.commit,
      candidate,
      ...(/^[0-9a-f]{40}$/.test(packet) && /^[0-9a-f]{40}$/.test(baseline.commit) ? { packetIsAncestorOfBaseline: await git.isAncestor(packet, baseline.commit) } : {}),
      ...(/^[0-9a-f]{40}$/.test(baseline.commit) && /^[0-9a-f]{40}$/.test(candidate) ? { baselineIsAncestorOfCandidate: await git.isAncestor(baseline.commit, candidate) } : {})
    }
    const pins = pinProblems(pinFacts)
    const pinned = staticDecision({ pins, notVerified })
    if (pinned) return decided(pinned)

    // 2 and 3. Frozen and dependencies, on the diff between the baseline and the candidate.
    const changed = await git.diffNames(baseline.commit, candidate)
    const blobAtCandidate: Record<string, string | undefined> = {}
    for (const f of baseline.frozen) blobAtCandidate[f.path] = await git.blobAt(candidate, f.path)
    for (const p of changed) if (!(p in blobAtCandidate)) blobAtCandidate[p] = await git.blobAt(candidate, p)
    const basePkg = await git.readAt(baseline.commit, 'package.json')
    const candPkg = await git.readAt(candidate, 'package.json')
    const frozen = frozenReport({
      changed,
      frozen: frozenSet(profile),
      baselineFrozen: baseline.frozen,
      blobAtCandidate,
      // The one scripts pin Tests recorded in the baseline (the same hash Build compares).
      scriptsChanged: scriptsHash(candPkg) !== baseline.scripts,
      // A link or submodule the candidate adds or changes: it can point outside any folder the commit is checked out into.
      links: linksIn(await git.lsTree(candidate), changed)
    })
    const deps = dependencyFacts(basePkg, candPkg, order.dependencies ?? [])
    // Lockfile entries that install something other than the registry's package of that name and version, which the base didn't have.
    const wasOdd = new Set(lockfileProblems(await git.readAt(baseline.commit, 'package-lock.json')))
    const lockOdd = lockfileProblems(await git.readAt(candidate, 'package-lock.json')).filter((x) => !wasOdd.has(x))
    const dependencies = lockOdd.length && !deps.problem ? { ...deps, problem: `The candidate’s package-lock.json installs packages from somewhere other than the npm registry, or under another name: ${lockOdd.slice(0, 5).join(', ')}${lockOdd.length > 5 ? ` and ${lockOdd.length - 5} more` : ''}.` } : deps
    const trial = howToTry(profile, candidate)
    const facts = { commit: candidate, notVerified, scenarios: [] as ScenarioFacts[], checks: [] as CheckFacts[], pins, frozen, dependencies, howToTry: trial }
    const early = staticDecision(facts)
    if (early) return decided(early)

    // Everything that runs does so in scratch folders (D30), disposed whatever happens.
    const folders: { dispose(): Promise<void> }[] = []
    try {
      const withheld = baseline.withheld.map((w) => ({ ...w, file: withheldTestPath(order.seq, w.id), text: kit.blobs.get(w.blob) }))
      const odd = withheld.filter((w) => !/^S\d{1,3}\.v\d{1,3}$/.test(w.id))
      if (odd.length) return { outcome: 'hold', reason: `The baseline names a withheld variation Verify can’t place (${odd[0].id.slice(0, 40)}).`, reopenWhen: 'Tests runs again and records its variations', evidence: { ...evidence, frozen, dependencies, howToTry: trial } }
      const lost = withheld.filter((w) => w.text === undefined)
      if (lost.length) {
        return {
          outcome: 'hold',
          reason: `${lost.length} withheld variation${lost.length === 1 ? ' is' : 's are'} missing from Foreman’s store, so the candidate can’t be tested against all of them.`,
          reopenWhen: 'Tests runs again and records its variations',
          evidence: { ...evidence, frozen, dependencies, howToTry: trial }
        }
      }

      // A copy of a commit, made runnable the way Setup and Tests make theirs. It is the app and nothing else: the acceptance tests
      // and the withheld variations never enter it. They go to the judge, in a folder of Foreman's own and a container of its own
      // (`judged`), so nothing the app or its checks run can read them, rewrite them or change what runs them.
      const prepare = async (sha: string, label: string): Promise<{ dir: string; failed?: BoxResult }> => {
        const s = await kit.scratch(app.id, `verify-${order.seq}-${label}`)
        folders.push(s)
        await git.exportTo(sha, s.dir)
        // A commit that holds a link where the tests go is refused before anything runs in its copy (and again at the write).
        for (const w of withheld) await checkInside(s.dir, w.file)
        for (const step of installSteps(profile)) {
          const r = await exec(s.dir, step.command, 'packages', INSTALL_MS)
          if (green(r) !== 'passed') return { dir: s.dir, failed: r }
        }
        return { dir: s.dir }
      }
      const exec = (dir: string, command: string, proxy: 'packages' | 'none', timeoutMs: number, display = false, maxOutputBytes?: number): Promise<BoxResult> =>
        kit.box.run({
          app,
          order,
          station: 'verify',
          folder: dir,
          command: ['sh', '-c', command],
          proxy,
          timeoutMs,
          signal: ctx.signal,
          ...(display ? { display: true } : {}),
          ...(maxOutputBytes ? { maxOutputBytes } : {})
        })

      // 4. Run, on the candidate: install, the checks cheapest first and the real interface (and their reruns), then acceptance.
      const cand = await prepare(candidate, 'candidate')
      if (cand.failed) {
        return { outcome: 'fail', reason: `The install failed on the candidate: ${tail(outputOf(cand.failed), 600).trim() || `exit ${cand.failed.code ?? 'none'}`}`, evidence: { ...evidence, frozen, dependencies, howToTry: trial } }
      }
      const gone = stopped()
      if (gone) return gone

      const logs: { name: string; text: string }[] = []
      const commands = [...profile.checks.map((c) => ({ name: c.name, command: c.command, display: profile.display })), ...(profile.realInterface ? [{ name: 'interface', command: profile.realInterface.command, display: profile.display }] : [])]
      const checks: CheckFacts[] = []
      for (const c of commands) {
        const started = kit.now()
        const r = await exec(cand.dir, c.command, 'none', CHECK_MS, c.display)
        const fact: CheckFacts = { name: c.name, outcome: green(r), ms: Math.max(0, kit.now() - started), log: tail(outputOf(r), LOG_IN_EVIDENCE) }
        logs.push({ name: `verify-${order.seq}-${slug(c.name)}.log`, text: tail(outputOf(r), LOG_ARTIFACT) })
        checks.push(fact)
        const stop = stopped()
        if (stop) return stop
      }

      // 5. Classify. Each red result runs 3 times on the candidate; `keep` scenarios and checks also 3 times on the base. The
      // checks' reruns come first, while no variation is in either copy.
      let base: { dir: string; failed?: BoxResult } | undefined
      const onBase = async (): Promise<{ dir: string; failed?: BoxResult }> => (base ??= await prepare(baseline.commit, 'base'))

      for (const c of checks) {
        if (c.outcome === 'passed') continue
        const command = commands.find((x) => x.name === c.name)!
        const candidateRuns: TestOutcome[] = []
        for (let i = 0; i < RERUNS; i++) candidateRuns.push(green(await exec(cand.dir, command.command, 'none', CHECK_MS, command.display)))
        const baseRuns: TestOutcome[] = []
        // Only a check that stayed red on every rerun needs the base: anything else is inconclusive already.
        if (candidateRuns.every((o) => o !== 'passed')) {
          const b = await onBase()
          if (b.failed) baseRuns.push(...Array<TestOutcome>(RERUNS).fill('failed'))
          else for (let i = 0; i < RERUNS; i++) baseRuns.push(green(await exec(b.dir, command.command, 'none', CHECK_MS, command.display)))
        }
        c.reruns = { candidate: candidateRuns, base: baseRuns }
        const stop = stopped()
        if (stop) return stop
      }

      // The judge no longer runs from this copy (it has its own folder, container and user), but the app under test does, and the
      // checks ran the app's own code in it (its unit tests, its build, its interface), which could have rewritten the files that
      // start it and the packages it loads. So before the app starts: the frozen files (the harness, the configs), package.json and its lockfile
      // go back to the candidate's, a file under acceptance/ the candidate doesn't have goes, an .npmrc it doesn't have goes (npm's
      // node-options would load code into the runner), and the packages are installed afresh (npm ci starts from an empty
      // node_modules). The build's output, the app under test, stays.
      if (profile.acceptance) {
        const kept = await git.lsTree(candidate, [...frozenSet(profile), 'package.json', 'package-lock.json'])
        for (const f of kept) {
          if (await sameBlob(cand.dir, f.path, f.blob)) continue
          const text = await git.readAt(candidate, f.path)
          if (text !== undefined) await writeInside(cand.dir, f.path, text)
        }
        const tracked = new Set(kept.map((f) => f.path))
        for (const p of await filesInside(cand.dir, 'acceptance')) if (!tracked.has(p)) await removeInside(cand.dir, p)
        if ((await git.readAt(candidate, '.npmrc')) === undefined) await removeInside(cand.dir, '.npmrc')
        for (const step of installSteps(profile)) {
          const r = await exec(cand.dir, step.command, 'packages', INSTALL_MS)
          if (green(r) !== 'passed') return { outcome: 'fail', reason: `The install failed on the candidate: ${tail(outputOf(r), 600).trim() || `exit ${r.code ?? 'none'}`}`, evidence: { ...evidence, frozen, dependencies, howToTry: trial } }
        }
        const stop = stopped()
        if (stop) return stop
      }

      // Acceptance: this order's folder only. The visible tests come from the baseline commit's git objects (frozen, so the
      // candidate's are the same) and the variations from the blob store, never from a folder the app ran in. The judge runs them in
      // a container of its own against the copy the checks built, which runs as the app in another.
      const orderDir = orderTarget(order.seq)
      const tests: { path: string; text: string }[] = []
      for (const f of await git.lsTree(baseline.commit, [`${orderDir}**`])) {
        const rel = f.path.slice(orderDir.length)
        // The marker, the withheld folder and anything named like a variation are Tests' own, not visible tests.
        if (rel.split('/').some((s) => s.startsWith('.')) || looksWithheld(rel)) continue
        const text = await git.readAt(baseline.commit, f.path)
        if (text !== undefined) tests.push({ path: f.path, text })
      }
      for (const w of withheld) tests.push({ path: w.file, text: w.text ?? '' })
      const judged = (dir: string, targets: readonly string[]): Promise<BoxResult> =>
        runAcceptance(kit, { app, order, station: 'verify', profile, appFolder: dir, tests, targets, timeoutMs: ACCEPTANCE_MS, signal: ctx.signal, maxOutputBytes: RESULTS_BYTES })
      const scenarios: ScenarioFacts[] = order.spec.scenarios.map((s) => ({
        id: s.id,
        kind: s.kind,
        text: s.text,
        expectedVariations: baseline.withheld.filter((w) => w.scenario === s.id).length
      }))
      let parsed: ParsedResults | undefined
      // How the first acceptance run on the candidate ended. Its results are printed by a process the app's own code runs beside,
      // so "every test passed" from a run that crashed, timed out or exited non-zero is never taken for a pass.
      let acceptanceRun: BoxResult | undefined
      const acc = profile.acceptance
      const expected = scenarios.map((s) => s.id)
      const ownParsed = (p: ParsedResults): ParsedResults => ownResults(p, order.seq)
      const roll = (p: ParsedResults | undefined) => new Map(scenarioResults(p?.ok ? p : { tests: [] }, expected).map((r) => [r.id, r]))
      if (acc) {
        const r = await judged(cand.dir, [orderDir])
        acceptanceRun = r
        parsed = ownParsed(parseResults(r.stdout, acc.results))
        const stop = stopped()
        if (stop) return stop
        const byId = roll(parsed)
        for (const s of scenarios) s.result = byId.get(s.id)
      }
      // No acceptance command, or no results: every scenario stays without a result, and so red.

      const red = scenarios.filter((s) => scenarioOutcome(s.result, s.expectedVariations) !== 'passed')
      if (acc && red.length) {
        const target = rerunTarget(red, withheld, orderDir, parsed)
        const rerun = async (dir: string, which: ScenarioFacts[]): Promise<Map<string, TestOutcome>> => {
          const r = await judged(dir, target)
          const byId = roll(ownParsed(parseResults(r.stdout, acc.results)))
          return new Map(which.map((s) => [s.id, scenarioOutcome(byId.get(s.id), s.expectedVariations)]))
        }
        for (const s of red) s.reruns = { candidate: [], base: [] }
        for (let i = 0; i < RERUNS; i++) {
          const got = await rerun(cand.dir, red)
          for (const s of red) s.reruns!.candidate.push(got.get(s.id) ?? 'failed')
          const stop = stopped()
          if (stop) return stop
        }
        // `new` scenarios are red on the base by construction: they get candidate reruns only.
        const keepRed = red.filter((s) => s.kind === 'keep' && s.reruns!.candidate.every((o) => o !== 'passed'))
        if (keepRed.length) {
          const b = await onBase()
          // The harness runs the built app, so the base is built too, as the candidate's checks built it: unbuilt, a regression
          // would read as pre-existing.
          const step = b.failed ? undefined : buildStep(profile)
          const ready = !b.failed && (!step || green(await exec(b.dir, step.command, 'none', CHECK_MS, profile.display)) === 'passed')
          for (let i = 0; i < RERUNS; i++) {
            if (!ready) for (const s of keepRed) s.reruns!.base.push('failed')
            else {
              const got = await rerun(b.dir, keepRed)
              for (const s of keepRed) s.reruns!.base.push(got.get(s.id) ?? 'failed')
            }
            const stop = stopped()
            if (stop) return stop
          }
        }
      }

      // 6 and 7. Partly, and the verdict.
      const decision = verifyDecision({ ...facts, scenarios, checks })
      if (decision.outcome !== 'pass') return decided(decision)
      if (!acceptanceRun || green(acceptanceRun) !== 'passed') {
        const how = !acceptanceRun ? 'did not run' : acceptanceRun.timedOut ? 'timed out' : acceptanceRun.aborted ? 'was stopped' : `exited with ${acceptanceRun.code ?? 'no code'}`
        return {
          outcome: 'fail',
          reason: `The acceptance run ${how}, though its results say every test passed. Results that disagree with how the run ended can’t be trusted, so the candidate is not verified.`,
          evidence: decision.evidence
        }
      }
      const summary = scenarios.map((s) => `${s.id}: ${scenarioLine(s, decision.evidence.results?.find((r) => r.id === s.id)?.outcome)}`).join('\n')
      logs.push({ name: `verify-${order.seq}-acceptance.txt`, text: `${summary}\n` })
      return {
        outcome: 'pass',
        commit: candidate,
        evidence: decision.evidence,
        artifacts: logs,
        ...(decision.partly.length ? { note: `Partly verified: ${decision.partly.join(', ')} (the tests ran smaller than the scenario asks).` } : {})
      }
    } catch (e) {
      // The candidate holds a link where Verify puts the withheld tests: nothing was written through it, and nothing more runs.
      if (e instanceof UnsafePath) return { outcome: 'fail', reason: `The candidate can’t be verified: ${e.message}. A link where the acceptance tests go would let a write land outside the scratch copy.`, evidence: { ...evidence, frozen, dependencies, howToTry: trial } }
      throw e
    } finally {
      for (const f of folders) await f.dispose().catch(() => undefined)
    }
  }

/** Whether the file at `rel` in `dir` is a plain file holding exactly the git blob `blob`. */
async function sameBlob(dir: string, rel: string, blob: string): Promise<boolean> {
  try {
    // A link in a folder above the file would be read through, so the whole path is checked first.
    await checkInside(dir, rel)
    const full = path.join(dir, ...rel.split('/'))
    if (!(await lstat(full)).isFile()) return false
    const bytes = await readFile(full)
    return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') === blob
  } catch {
    return false
  }
}

const scenarioLine = (s: ScenarioFacts, outcome: string | undefined): string => `${outcome ?? 'failed'}, ${s.result?.variationsPassed ?? 0}/${Math.max(s.result?.variationsTotal ?? 0, s.expectedVariations)} variations`

function decided(d: ReturnType<typeof verifyDecision>): StationResult {
  if (d.outcome === 'pass') return { outcome: 'pass', evidence: d.evidence }
  if (d.outcome === 'fail') return { outcome: 'fail', reason: d.reason, evidence: d.evidence }
  return { outcome: 'hold', reason: d.reason, reopenWhen: d.reopenWhen, evidence: d.evidence }
}

/** What a rerun is pointed at: the red scenarios' files when every one is known, else the order's whole folder. */
function rerunTarget(red: ScenarioFacts[], withheld: { scenario: string; file: string }[], orderDir: string, parsed: ParsedResults | undefined): string[] {
  const files = new Set<string>()
  for (const s of red) {
    const tests = [...(s.result?.visible ?? []), ...(s.result?.variations ?? [])]
    if (!parsed?.ok || tests.length === 0) return [orderDir]
    for (const t of tests) {
      const f = acceptancePath(t.file)
      if (!f) return [orderDir]
      files.add(f)
    }
    for (const w of withheld) if (w.scenario === s.id) files.add(w.file)
  }
  return [...files]
}
