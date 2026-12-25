// Verify for an adopted repository (docs/research/software-factory-adopt.md §4.2 to §4.5 and §9). No agent. The candidate is
// read from git first: protected files, weakened tests, migrations and secrets fail it before anything runs. Then, in scratch
// copies of Foreman's own: the hidden tests first, the variations removed, the checks, the tests that import the change and
// the generated files. A red result is rerun alone, and compared with P (checks, affected tests) or B (`keep` scenarios).
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Evidence, TestOutcome } from '../../shared/factory'
import { baselineSetting, quarantineSetting } from '../../shared/factory'
import { fillFiles, redId, setAside, type BaselineReport, type Quarantined, type RedTest } from '../../shared/factoryBaseline'
import { editedMigrations, isTestPath, weakenedTest } from '../../shared/factoryCandidate'
import { matchGlob } from '../../shared/factoryPaths'
import type { RepoProfile } from '../../shared/factoryRepoProfile'
import { parseResults, scenarioResults, withAssertionErrors, type ParsedResults } from '../../shared/factoryResults'
import { orderTestDirs, scopeCheck } from '../../shared/factoryScope'
import { RERUNS, dependencyFacts, lockfileProblems, pinProblems, scenarioOutcome, staticDecision, verifyDecision, type CheckFacts, type ScenarioFacts } from '../../shared/factoryVerify'
import type { StationContext, StationResult } from '../factory'
import { treeRefusal } from '../factoryAdopt'
import type { AppGit } from './appGit'
import { redOf, relativeTest } from './baseline'
import { filesInside, removeInside, writeInside } from './fsSafe'
import type { BoxResult, StationKit } from './kit'
import { repoProfileOf } from './profile'
import { installInto, lockKey, passed, profileEnv, runIn, type RepoCommand } from './repoRun'
import { builtinScan, findingLine, nameFindings, runGitleaks, unexempted, type SecretFinding } from './secretScan'

const LOG_IN_EVIDENCE = 2000
const PUBLICATION_PATHS = 'scripts/publication-paths.mjs'
const MIGRATIONS = 'src/main/db.ts'

const tail = (r: BoxResult, n = LOG_IN_EVIDENCE): string => `${r.stdout}${r.stderr}`.slice(-n)
const outcomeOf = (r: BoxResult): TestOutcome => (passed(r) ? 'passed' : 'failed')
const matches = (globs: readonly string[] | undefined, file: string): boolean => (globs ?? []).some((g) => matchGlob(g, file))

interface Marker {
  commit: string
  withheld: { id: string; name: string }[]
}
interface Copy {
  c: RepoCommand
  failed?: string
}
interface Test {
  path: string
  text: string
}

/**
 * The secrets of every commit after P, since publishing pushes each of them: by file, line, rule and fingerprint, never what
 * matched. Each file a commit changes is written as its bytes, outside the folders scanned, with P's gitleaks rules. Only a
 * fingerprint the owner exempted (when adopting, or in the confirmed profile's `[secrets] allow`) lets one finding through.
 */
async function secretFindings(kit: StationKit, git: AppGit, profile: RepoProfile, allowed: readonly string[], p: string, commits: readonly string[], work: string): Promise<{ findings: SecretFinding[]; scanner: string } | { noGitleaks: string }> {
  const rulesPath = profile.secrets?.gitleaks ?? '.gitleaks.toml'
  const rules = await git.readAt(p, rulesPath)
  // Outside the folders scanned, and from P: the candidate can't loosen the rules it is read with.
  const config = path.join(work, 'gitleaks.toml')
  if (rules !== undefined) await writeFile(config, rules)
  const found: SecretFinding[] = []
  let scanner = 'built-in'
  let before = p
  for (const [i, commit] of commits.entries()) {
    const dir = path.join(work, `secrets-${i}`)
    await mkdir(dir, { recursive: true })
    const entries: { path: string; size: number }[] = []
    for (const file of await git.diffNames(before, commit)) {
      const bytes = await git.bytesAt(commit, file)
      if (bytes === undefined) continue
      await writeInside(dir, file, bytes)
      entries.push({ path: file, size: bytes.byteLength })
    }
    before = commit
    if (!entries.length) continue
    let hits: SecretFinding[] | undefined
    if (rules !== undefined) {
      hits = await (kit.gitleaks ?? runGitleaks)({ dir, config, work })
      // The repository's own rules are the scan: Foreman's patterns don't know its allowlist, and would fail what it allows.
      if (hits === undefined) return { noGitleaks: rulesPath }
    }
    if (hits) {
      scanner = 'gitleaks'
      hits = [...hits, ...(await nameFindings(dir, entries.map((e) => e.path)))]
    }
    hits ??= await builtinScan(dir, entries, { unread: true })
    found.push(...hits)
  }
  return { findings: unexempted(found, allowed), scanner }
}

export async function verifyRepo(kit: StationKit, ctx: StationContext): Promise<StationResult> {
  const { app, order, signal } = ctx
  const notVerified = [
    'Not run: the app itself, its screens, and any test that needs a live service or a credential.',
    'The full test suite: the repository’s CI runs it on the pull request.',
    'Main as it is when the pull request is merged: CI checks the merge.',
    // D46: in-repo acceptance.
    'The hidden tests run in the same process as the change, so code written to detect them could pass them; Review reads the diff for that.'
  ]
  if (!order) return { outcome: 'fail', reason: 'Verify needs a work order.', evidence: { notVerified } }
  const { packetCommit: p, baseline, candidateCommit: candidate } = order
  if (!p || !baseline || !candidate) {
    const missing = [p ? '' : 'Spec’s pinned commit', baseline ? '' : 'Tests’ baseline', candidate ? '' : 'Build’s candidate'].filter(Boolean)
    return { outcome: 'hold', reason: `Verify is missing ${missing.join(', ')}.`, reopenWhen: 'Spec, Tests and Build have each passed for this order', evidence: { notVerified } }
  }
  const profile = repoProfileOf(app, kit.blobs.get)
  const git = kit.git(app)
  const howToTry = `Check out ${candidate.slice(0, 12)}, run \`${profile.install.commands.join(' && ')}\`, then try it as the repository’s guides say.`
  const stopped: StationResult = { outcome: 'fail', reason: 'Verify was stopped before it finished.', evidence: { notVerified } }

  // ---- read from git: nothing of the candidate has run yet ----
  const pins = pinProblems({
    packet: p,
    baseline: baseline.commit,
    candidate,
    packetIsAncestorOfBaseline: await git.isAncestor(p, baseline.commit),
    baselineIsAncestorOfCandidate: await git.isAncestor(baseline.commit, candidate)
  })
  const pinned = staticDecision({ pins, notVerified })
  if (pinned) return decided(pinned, {})

  const commits = await git.commitsBetween(p, candidate)
  const changed = await git.diffNames(p, candidate)
  const built = await git.diffNames(baseline.commit, candidate)
  const baseFiles = new Set((await git.lsTree(p)).map((f) => f.path))
  const basePackage = await git.readAt(p, 'package.json')
  const candidatePackage = await git.readAt(candidate, 'package.json')
  // The visible tests' folder as Tests wrote it, and its variations' beside it.
  const fallback = orderTestDirs(profile, order.spec.title, order.seq)
  const visibleDir = baseline.frozen[0]?.path.split('/').slice(0, -1).join('/') ?? fallback.visible
  const withheldDir = `${profile.acceptance.withheld_dir}/${path.posix.basename(visibleDir)}`

  const scope = scopeCheck({ profile, paths: order.spec.paths ?? [], dependencies: order.dependencies ?? [], changed: built, baseFiles, basePackage, candidatePackage })
  const violations = [...scope.violations]
  for (const f of baseline.frozen) if ((await git.blobAt(candidate, f.path)) !== f.blob) violations.push(f.path)
  const problems: string[] = []
  const changedTests: string[] = []
  for (const file of changed) {
    if (file.toLowerCase().startsWith(`${profile.acceptance.withheld_dir}/`.toLowerCase())) violations.push(file)
    if (!isTestPath(file)) continue
    const before = baseFiles.has(file) ? await git.readAt(p, file) : undefined
    if (before !== undefined) changedTests.push(file)
    const weak = weakenedTest(file, before, await git.readAt(candidate, file))
    if (weak) problems.push(weak)
  }
  if (changed.includes(MIGRATIONS)) {
    const edited = editedMigrations(await git.readAt(p, MIGRATIONS), await git.readAt(candidate, MIGRATIONS))
    if (edited) problems.push(edited)
  }
  const tree = treeRefusal(await git.treeEntries(candidate))
  if (tree) problems.push(tree)

  const work = await kit.scratch(app.id, `verify-${order.seq}`)
  const folders: { dispose(): Promise<void> }[] = [work]
  try {
    const home = path.join(work.dir, 'run')
    await mkdir(home, { recursive: true })
    const env = profileEnv(profile, home)
    const command = (dir: string): RepoCommand => ({ kit, app, order, station: 'verify', dir, env, signal })

    const secrets = await secretFindings(kit, git, profile, [...(app.source?.notSecrets ?? []), ...(profile.secrets?.allow ?? [])], p, commits, work.dir)
    if ('noGitleaks' in secrets) {
      return { outcome: 'hold', reason: `The repository has its own secret-scan rules (${secrets.noGitleaks} on the base) and gitleaks isn’t installed on this computer, so the change can’t be scanned by them.`, reopenWhen: 'gitleaks is installed (the version the rules ask for, or later)', evidence: { notVerified } }
    }
    if (secrets.findings.length) {
      const listed = secrets.findings.slice(0, 10).map(findingLine).join(', ')
      problems.push(`these hold what look like secrets, in a commit of the change (file:line, rule, fingerprint): ${listed}. A real one comes out of every commit; a fixture's placeholder is exempted by its fingerprint in [secrets] allow of the profile, which you confirm`)
    }

    // The repository's own list of paths that must never be published, as it is on P, over every file any commit adds.
    const guard = await git.readAt(p, PUBLICATION_PATHS)
    if (guard !== undefined) {
      const files = new Set<string>()
      let before = p
      for (const commit of commits) {
        for (const f of await git.diffNames(before, commit)) if ((await git.blobAt(commit, f)) !== undefined) files.add(f)
        before = commit
      }
      const dir = path.join(work.dir, 'publication')
      await mkdir(dir, { recursive: true })
      await writeFile(path.join(dir, 'publication-paths.mjs'), guard)
      await writeFile(path.join(dir, 'files.json'), JSON.stringify([...files]))
      await writeFile(path.join(dir, 'run.mjs'), "import { readFileSync } from 'node:fs'\nimport { forbiddenPath } from './publication-paths.mjs'\nconsole.log(JSON.stringify(JSON.parse(readFileSync('files.json', 'utf8')).filter((f) => forbiddenPath(f))))\n")
      const r = await runIn(command(dir), 'node run.mjs', 2)
      let forbidden: string[]
      try {
        forbidden = JSON.parse(r.stdout.trim()) as string[]
      } catch {
        return { outcome: 'hold', reason: `The repository’s ${PUBLICATION_PATHS} could not be run: ${tail(r, 400).trim()}`, reopenWhen: 'It runs on main', evidence: { notVerified } }
      }
      if (forbidden.length) problems.push(`these paths may never be published: ${forbidden.slice(0, 10).join(', ')}`)
    }

    const deps = dependencyFacts(basePackage, candidatePackage, order.dependencies ?? [])
    const wasOdd = new Set(lockfileProblems(await git.readAt(p, 'package-lock.json')))
    const lockOdd = lockfileProblems(await git.readAt(candidate, 'package-lock.json')).filter((x) => !wasOdd.has(x))
    const dependencies = lockOdd.length && !deps.problem ? { ...deps, problem: `The candidate’s package-lock.json installs packages from somewhere other than the npm registry, or under another name: ${lockOdd.slice(0, 5).join(', ')}.` } : deps
    const frozen = { ok: violations.length === 0, violations: [...new Set(violations)].sort() }
    const extra: Evidence = {
      scope: { outside: scope.outside, sensitive: scope.sensitive, changedTests },
      secrets: { commits: commits.length, scanner: secrets.scanner }
    }
    const facts = { commit: candidate, notVerified, frozen, dependencies, howToTry, pins }
    if (problems.length || !frozen.ok) {
      return {
        outcome: 'fail',
        reason: `The candidate can’t be verified: ${[...(frozen.ok ? [] : [`it changes protected files (${frozen.violations.join(', ')})`]), ...problems].join('; ')}.`,
        evidence: { frozen, dependencies: { added: dependencies.added, allowed: dependencies.allowed }, notVerified, howToTry, ...extra }
      }
    }
    const early = staticDecision(facts)
    if (early) return decided(early, extra)

    // ---- run ----
    const marker = kit.records?.get<Marker>(`tests:${order.id}`)
    const withheld: Test[] = []
    for (const w of baseline.withheld) {
      const name = marker?.commit === baseline.commit ? marker.withheld.find((x) => x.id === w.id)?.name : undefined
      const text = kit.blobs.get(w.blob)
      if (!name || text === undefined) return { outcome: 'hold', reason: `The withheld variation ${w.id} is missing from Foreman’s records.`, reopenWhen: 'Tests runs again and records its variations', evidence: { notVerified } }
      withheld.push({ path: `${withheldDir}/${name}`, text })
    }
    const visible: Test[] = []
    for (const f of baseline.frozen) visible.push({ path: f.path, text: (await git.readAt(baseline.commit, f.path)) ?? '' })

    // A scratch copy of a commit with its installed packages. `repo` keeps the history, for a check that compares commits.
    let copies = 0
    const fresh = async (sha: string, repo = false): Promise<Copy> => {
      const s = await kit.scratch(app.id, `verify-${order.seq}-${++copies}`)
      folders.push(s)
      const dir = path.join(s.dir, 'tree')
      if (repo) await git.cloneTo(sha, dir)
      else await git.exportTo(sha, dir)
      const c = command(dir)
      const install = await installInto(c, profile, await lockKey(git, profile, sha))
      if (install.failed) return { c, failed: `${install.failed.command}: ${tail(install.failed.result, 600).trim()}` }
      // Installing ran the commit's own code: what it may have put where the tests are is taken out again.
      const tracked = new Set((await git.lsTree(sha)).map((f) => f.path))
      for (const folder of [visibleDir, profile.acceptance.withheld_dir]) {
        for (const file of await filesInside(dir, folder)) if (!tracked.has(file)) await removeInside(dir, file)
      }
      return { c }
    }
    const place = async (copy: Copy, tests: readonly Test[]): Promise<void> => {
      for (const t of tests) await writeInside(copy.c.dir, t.path, t.text)
    }
    const hidden = [...visible, ...withheld]
    const paths = hidden.map((t) => t.path)

    const cand = await fresh(candidate)
    if (cand.failed) return { outcome: 'fail', reason: `The install failed on the candidate (${cand.failed})`, evidence: { ...extra, notVerified, frozen } }

    const results = (r: BoxResult, dir: string): ParsedResults => withAssertionErrors(parseResults(r.stdout, 'vitest-json'), profile.tests.assertion_errors ?? [])
    const scenarios: ScenarioFacts[] = order.spec.scenarios.map((s) => ({ id: s.id, kind: s.kind, text: s.text, expectedVariations: baseline.withheld.filter((w) => w.scenario === s.id).length }))
    const acceptance = async (copy: Copy, files: readonly string[]) => {
      const [line] = fillFiles(profile.acceptance.command, files, files.length)
      const r = await runIn(copy.c, line, profile.acceptance.timeout_minutes)
      const all = results(r, copy.c.dir)
      // Only this order's files count.
      const own = { ...all, tests: all.tests.filter((t) => t.file && files.includes(relativeTest(t.file, copy.c.dir))) }
      return { r, byId: new Map(scenarioResults(own.ok ? own : { tests: [] }, scenarios.map((s) => s.id)).map((x) => [x.id, x])) }
    }
    await place(cand, hidden)
    const first = await acceptance(cand, paths)
    if (signal.aborted) return stopped
    for (const s of scenarios) s.result = first.byId.get(s.id)

    const red = scenarios.filter((s) => scenarioOutcome(s.result, s.expectedVariations) !== 'passed')
    if (red.length) {
      for (const s of red) s.reruns = { candidate: [], base: [] }
      const again = await fresh(candidate)
      await place(again, hidden)
      for (let i = 0; i < RERUNS; i++) {
        const got = await acceptance(again, paths)
        for (const s of red) s.reruns!.candidate.push(scenarioOutcome(got.byId.get(s.id), s.expectedVariations))
        if (signal.aborted) return stopped
      }
      // A `new` scenario is red on B by construction: only `keep` ones are compared with it.
      const keep = red.filter((s) => s.kind === 'keep' && s.reruns!.candidate.every((o) => o !== 'passed'))
      if (keep.length) {
        const b = await fresh(baseline.commit)
        await place(b, hidden)
        for (let i = 0; i < RERUNS; i++) {
          const got = b.failed ? undefined : await acceptance(b, paths)
          for (const s of keep) s.reruns!.base.push(got ? scenarioOutcome(got.byId.get(s.id), s.expectedVariations) : 'failed')
          if (signal.aborted) return stopped
        }
      }
    }
    // The hidden tests ran the candidate's code in that copy, which could have rewritten a guard test or node_modules there, and
    // read the variations: the checks and the tests that import the change run in a new copy of the candidate, which never had them.
    const judged = await fresh(candidate, true)
    if (judged.failed) return { outcome: 'fail', reason: `The install failed on the candidate (${judged.failed})`, evidence: { ...extra, notVerified, frozen } }

    let reference: Promise<Copy> | undefined
    const onP = (): Promise<Copy> => (reference ??= fresh(p, true))
    const checks: CheckFacts[] = []

    const listed = profile.checks.filter((k) => !k.when || changed.some((f) => matches(k.when, f))).map((k) => ({ name: k.name, command: k.command, minutes: k.timeout_minutes, needsGit: !!k.needs_git }))
    for (const also of profile.tests.also_when ?? []) {
      if (!changed.some((f) => matches(also.changed, f)) || listed.some((k) => k.command === also.run)) continue
      listed.push({ name: also.run, command: also.run, minutes: profile.tests.timeout_minutes, needsGit: false })
    }
    for (const k of listed) {
      const line = k.command.replaceAll('{base}', p)
      const started = kit.now()
      const r = await runIn(judged.c, line, k.minutes)
      const fact: CheckFacts = { name: k.name, outcome: outcomeOf(r), ms: Math.max(0, kit.now() - started), log: tail(r) }
      checks.push(fact)
      if (signal.aborted) return stopped
      if (passed(r)) continue
      const reruns: NonNullable<CheckFacts['reruns']> = { candidate: [], base: [] }
      for (let i = 0; i < RERUNS; i++) reruns.candidate.push(outcomeOf(await runIn(judged.c, line, k.minutes)))
      if (reruns.candidate.every((o) => o !== 'passed')) {
        // A check that compares two commits has nothing to say about P alone.
        if (k.needsGit) reruns.base.push(...Array<TestOutcome>(RERUNS).fill('passed'))
        else {
          const b = await onP()
          for (let i = 0; i < RERUNS; i++) reruns.base.push(b.failed ? 'failed' : outcomeOf(await runIn(b.c, line, k.minutes)))
        }
      }
      fact.reruns = reruns
    }

    // The tests that import what changed. A test Baseline found flaky is reported and never decides; one set aside can't fail.
    const sources = changed.filter((f) => !matches(profile.tests.affected_ignore, f))
    const present: string[] = []
    for (const f of sources) if ((await git.blobAt(candidate, f)) !== undefined) present.push(f)
    const report = kit.records?.get<BaselineReport | null>(baselineSetting(app.id))
    const knownFlaky = new Set((report?.flaky ?? []).map(redId))
    const quarantine = kit.records?.get<Quarantined[]>(quarantineSetting(app.id)) ?? []
    const affected = { files: 0, flaky: [] as string[], quarantined: [] as string[] }
    const redFiles = new Map<string, RedTest[]>()
    for (const line of fillFiles(profile.tests.affected, present)) {
      const r = await runIn(judged.c, line, profile.tests.timeout_minutes)
      if (signal.aborted) return stopped
      const got = results(r, judged.c.dir)
      affected.files += new Set(got.tests.map((t) => t.file)).size
      const failed = redOf(got, judged.c.dir)
      for (const t of failed) {
        if (setAside(t, quarantine)) affected.quarantined.push(redId(t))
        else redFiles.set(t.file, [...(redFiles.get(t.file) ?? []), t])
      }
      if (!passed(r) && !failed.length) {
        // Red with nothing that says which test: the command itself is what is rerun.
        const reruns: NonNullable<CheckFacts['reruns']> = { candidate: [], base: [] }
        for (let i = 0; i < RERUNS; i++) reruns.candidate.push(outcomeOf(await runIn(judged.c, line, profile.tests.timeout_minutes)))
        if (reruns.candidate.every((o) => o !== 'passed')) {
          const b = await onP()
          for (let i = 0; i < RERUNS; i++) reruns.base.push(b.failed ? 'failed' : outcomeOf(await runIn(b.c, line, profile.tests.timeout_minutes)))
        }
        checks.push({ name: 'affected tests', outcome: 'failed', ms: 0, log: tail(r), reruns })
      }
    }
    for (const [file, tests] of redFiles) {
      const line = fillFiles(profile.tests.files, [file])[0]
      const ids = tests.map(redId)
      // Whether the tests that were red in this file pass when it runs alone.
      const alone = async (copy: Copy): Promise<TestOutcome> => {
        if (copy.failed) return 'failed'
        const r = await runIn(copy.c, line, profile.tests.timeout_minutes)
        const got = results(r, copy.c.dir)
        const now = new Set(redOf(got, copy.c.dir).map(redId))
        return got.tests.length && !ids.some((id) => now.has(id)) ? 'passed' : 'failed'
      }
      const reruns: NonNullable<CheckFacts['reruns']> = { candidate: [], base: [] }
      for (let i = 0; i < RERUNS; i++) reruns.candidate.push(await alone(judged))
      if (signal.aborted) return stopped
      if (ids.every((id) => knownFlaky.has(id)) && reruns.candidate.includes('passed')) {
        affected.flaky.push(...ids)
        continue
      }
      if (reruns.candidate.every((o) => o !== 'passed')) {
        // A file P doesn't have is the change's own: it has to pass.
        if (!baseFiles.has(file)) reruns.base.push(...Array<TestOutcome>(RERUNS).fill('passed'))
        else {
          const b = await onP()
          for (let i = 0; i < RERUNS; i++) reruns.base.push(await alone(b))
        }
      }
      checks.push({ name: `affected: ${file}`, outcome: 'failed', ms: 0, log: ids.slice(0, 10).join('\n'), reruns })
    }
    extra.affected = affected

    // Generated files are made again by their command and compared with what was committed (D54).
    const generated: string[] = []
    const stale: string[] = []
    for (const g of profile.generated ?? []) {
      if (!changed.some((f) => matches(g.inputs, f) || matches(g.paths, f))) continue
      const copy = await fresh(candidate)
      const r = copy.failed ? undefined : await runIn(copy.c, g.command, profile.tests.timeout_minutes)
      if (!r || !passed(r)) {
        stale.push(`\`${g.command}\` fails: ${r ? tail(r, 400).trim() : copy.failed}`)
        continue
      }
      for (const file of await git.lsTree(candidate, g.paths)) {
        const made = await readFile(path.join(copy.c.dir, ...file.path.split('/')), 'utf8').catch(() => undefined)
        const lines = (s: string | undefined): string | undefined => s?.replaceAll('\r\n', '\n')
        if (lines(made) !== lines(await git.readAt(candidate, file.path))) stale.push(`${file.path} is generated and differs from what \`${g.command}\` makes`)
      }
      generated.push(g.command)
    }
    if (generated.length) extra.generated = generated

    const decision = verifyDecision({ ...facts, scenarios, checks })
    const evidence = { ...decision.evidence, ...extra }
    if (stale.length) return { outcome: 'fail', reason: `${stale.join('; ')}. Run the command and commit what it makes.`, evidence }
    if (decision.outcome !== 'pass') return decided(decision, extra)
    // Results that say every test passed, from a run that didn't end well, are not a pass.
    if (!passed(first.r)) return { outcome: 'fail', reason: `The acceptance run exited with ${first.r.code ?? 'no code'}${first.r.timedOut ? ' (timed out)' : ''}, though its results say every test passed.`, evidence }
    return { outcome: 'pass', commit: candidate, evidence, ...(decision.partly.length ? { note: `Partly verified: ${decision.partly.join(', ')}.` } : {}) }
  } finally {
    for (const f of folders) await f.dispose().catch(() => undefined)
  }
}

function decided(d: ReturnType<typeof verifyDecision>, extra: Evidence): StationResult {
  const evidence = { ...d.evidence, ...extra }
  if (d.outcome === 'pass') return { outcome: 'pass', evidence }
  if (d.outcome === 'fail') return { outcome: 'fail', reason: d.reason, evidence }
  return { outcome: 'hold', reason: d.reason, reopenWhen: d.reopenWhen, evidence }
}
