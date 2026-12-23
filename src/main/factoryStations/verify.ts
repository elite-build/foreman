// The Verify station (docs/research/software-factory-impl-2.md §4.5): Foreman only, on the exact candidate commit, in a
// scratch folder it owns (D30). No agent runs here. It checks the pins, the frozen set and the dependencies on the diff, then
// runs the install, the checks, the acceptance tests with the withheld variations added, and the real interface in the box;
// `verifyDecision` (src/shared/factoryVerify.ts) says what the results mean. Nothing is ever run in the app's own folder.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { TestOutcome } from '../../shared/factory'
import { frozenSet } from '../../shared/factoryPaths'
import { parseResults, scenarioResults, type ParsedResults } from '../../shared/factoryResults'
import {
  RERUNS,
  acceptancePath,
  dependencyFacts,
  frozenReport,
  howToTry,
  pinProblems,
  scenarioOutcome,
  scriptsText,
  staticDecision,
  verifyDecision,
  type CheckFacts,
  type ScenarioFacts
} from '../../shared/factoryVerify'
import type { StationResult, StationRunner } from '../factory'
import type { BoxResult, StationKit } from './kit'

const INSTALL_MS = 10 * 60_000
const CHECK_MS = 10 * 60_000
const ACCEPTANCE_MS = 15 * 60_000
// A results file is one JSON document: a tail that dropped its start would not parse, so the box keeps a lot of it.
const RESULTS_BYTES = 32 * 1024 * 1024
const LOG_IN_EVIDENCE = 2000
const LOG_ARTIFACT = 64 * 1024

const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`
const tail = (s: string, n: number): string => (s.length > n ? s.slice(s.length - n) : s)
const outputOf = (r: BoxResult): string => [r.stdout, r.stderr].filter(Boolean).join(r.stdout && r.stderr ? '\n' : '')
const green = (r: BoxResult): TestOutcome => (r.code === 0 && !r.timedOut && !r.aborted ? 'passed' : 'failed')
const slug = (s: string): string => s.replace(/[^a-z0-9-]/gi, '-').toLowerCase().slice(0, 40)

export const verifyStation =
  (kit: StationKit): StationRunner =>
  async (ctx) => {
    const { app, order } = ctx
    const profile = kit.profile(app)
    const notVerified = [...profile.notVerified]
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

    const git = kit.git(app.folder)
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
      // Compared as text against B itself, the trusted pin: a hash recorded elsewhere can only add false alarms.
      scriptsChanged: scriptsText(basePkg) !== scriptsText(candPkg)
    })
    const dependencies = dependencyFacts(basePkg, candPkg, order.dependencies ?? [])
    const trial = howToTry(profile, candidate)
    const facts = { commit: candidate, notVerified, scenarios: [] as ScenarioFacts[], checks: [] as CheckFacts[], pins, frozen, dependencies, howToTry: trial }
    const early = staticDecision(facts)
    if (early) return decided(early)

    // Everything that runs does so in scratch folders (D30), disposed whatever happens.
    const folders: { dispose(): Promise<void> }[] = []
    try {
      const withheld = baseline.withheld.map((w, i) => ({ ...w, file: withheldFile(order.seq, w, baseline.withheld, i), text: kit.blobs.get(w.blob) }))
      const lost = withheld.filter((w) => w.text === undefined)
      if (lost.length) {
        return {
          outcome: 'hold',
          reason: `${lost.length} withheld variation${lost.length === 1 ? ' is' : 's are'} missing from Foreman’s store, so the candidate can’t be tested against all of them.`,
          reopenWhen: 'Tests runs again and records its variations',
          evidence: { ...evidence, frozen, dependencies, howToTry: trial }
        }
      }

      const prepare = async (sha: string, label: string): Promise<{ dir: string; failed?: BoxResult }> => {
        const s = await kit.scratch(app.id, `verify-${order.seq}-${label}`)
        folders.push(s)
        await git.exportTo(sha, s.dir)
        await writeWithheld(s.dir, withheld)
        const failed = profile.install ? await exec(s.dir, profile.install, 'packages', INSTALL_MS) : undefined
        return { dir: s.dir, ...(failed && green(failed) !== 'passed' ? { failed } : {}) }
      }
      const writeWithheld = async (dir: string, files: { file: string; text?: string }[]): Promise<void> => {
        for (const w of files) {
          const at = path.join(dir, ...w.file.split('/'))
          await mkdir(path.dirname(at), { recursive: true })
          await writeFile(at, w.text ?? '')
        }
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

      // 4. Run, on the candidate: install, the checks cheapest first, acceptance, then the real interface.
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

      // Acceptance: this order's folder only, the visible tests and the withheld variations beside them.
      const scenarios: ScenarioFacts[] = order.spec.scenarios.map((s) => ({
        id: s.id,
        kind: s.kind,
        text: s.text,
        expectedVariations: baseline.withheld.filter((w) => w.scenario === s.id).length
      }))
      const orderDir = `acceptance/orders/${order.seq}`
      let parsed: ParsedResults | undefined
      const acc = profile.acceptance
      const expected = scenarios.map((s) => s.id)
      const roll = (p: ParsedResults | undefined) => new Map(scenarioResults(p?.ok ? p : { tests: [] }, expected).map((r) => [r.id, r]))
      if (acc) {
        const r = await exec(cand.dir, `${acc.command} ${quote(orderDir)}`, 'none', ACCEPTANCE_MS, profile.display, RESULTS_BYTES)
        parsed = parseResults(r.stdout, acc.results)
        const stop = stopped()
        if (stop) return stop
        const byId = roll(parsed)
        for (const s of scenarios) s.result = byId.get(s.id)
      }
      // No acceptance command, or no results: every scenario stays without a result, and so red.

      // 5. Classify. Each red result runs 3 times on the candidate; `keep` scenarios and checks also 3 times on the base.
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

      const red = scenarios.filter((s) => scenarioOutcome(s.result, s.expectedVariations) !== 'passed')
      if (acc && red.length) {
        const target = rerunTarget(red, withheld, orderDir, parsed)
        const rerun = async (dir: string, which: ScenarioFacts[]): Promise<Map<string, TestOutcome>> => {
          const r = await exec(dir, `${acc.command} ${target}`, 'none', ACCEPTANCE_MS, profile.display, RESULTS_BYTES)
          const byId = roll(parseResults(r.stdout, acc.results))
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
          for (let i = 0; i < RERUNS; i++) {
            if (b.failed) for (const s of keepRed) s.reruns!.base.push('failed')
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
      const summary = scenarios.map((s) => `${s.id}: ${scenarioLine(s, decision.evidence.results?.find((r) => r.id === s.id)?.outcome)}`).join('\n')
      logs.push({ name: `verify-${order.seq}-acceptance.txt`, text: `${summary}\n` })
      return {
        outcome: 'pass',
        commit: candidate,
        evidence: decision.evidence,
        artifacts: logs,
        ...(decision.partly.length ? { note: `Partly verified: ${decision.partly.join(', ')} (the tests ran smaller than the scenario asks).` } : {})
      }
    } finally {
      for (const f of folders) await f.dispose().catch(() => undefined)
    }
  }

const scenarioLine = (s: ScenarioFacts, outcome: string | undefined): string => `${outcome ?? 'failed'}, ${s.result?.variationsPassed ?? 0}/${Math.max(s.result?.variationsTotal ?? 0, s.expectedVariations)} variations`

function decided(d: ReturnType<typeof verifyDecision>): StationResult {
  if (d.outcome === 'pass') return { outcome: 'pass', evidence: d.evidence }
  if (d.outcome === 'fail') return { outcome: 'fail', reason: d.reason, evidence: d.evidence }
  return { outcome: 'hold', reason: d.reason, reopenWhen: d.reopenWhen, evidence: d.evidence }
}

/** Where a withheld variation goes in the scratch folder: beside the visible tests, in `.withheld/`, named `S<k>.v<j>.test.ts`. */
function withheldFile(seq: number, w: { id: string; scenario: string }, all: { id: string; scenario: string }[], index: number): string {
  const name = /^S\d{1,3}\.v\d{1,3}$/.test(w.id) ? w.id : `${w.scenario}.v${all.slice(0, index).filter((x) => x.scenario === w.scenario).length + 1}`
  return `acceptance/orders/${seq}/.withheld/${name}.test.ts`
}

/** What a rerun is pointed at: the red scenarios' files when every one is known, else the order's whole folder. */
function rerunTarget(red: ScenarioFacts[], withheld: { scenario: string; file: string }[], orderDir: string, parsed: ParsedResults | undefined): string {
  const files = new Set<string>()
  for (const s of red) {
    const tests = [...(s.result?.visible ?? []), ...(s.result?.variations ?? [])]
    if (!parsed?.ok || tests.length === 0) return quote(orderDir)
    for (const t of tests) {
      const f = acceptancePath(t.file)
      if (!f) return quote(orderDir)
      files.add(f)
    }
    for (const w of withheld) if (w.scenario === s.id) files.add(w.file)
  }
  return [...files].map(quote).join(' ')
}
