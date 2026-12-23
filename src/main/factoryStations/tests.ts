// The Tests station (docs/research/software-factory-impl-2.md §4.4, O2). A test engineer agent writes the order's acceptance
// tests from its scenarios, plus 2-3 withheld variations per scenario. Foreman moves the variations into the blob store and
// deletes them: they never reach the app folder's history, so Build can't see them (Verify adds them back in a scratch
// folder). The visible tests and the variations are run against the baseline in a scratch copy; a `new` scenario must fail
// as an assertion, a `keep` scenario must pass. Then commit B, which freezes the tests.
//
// Crash-safe: B carries the trailer `Foreman-Factory-Tests: <orderId>` and a marker file that names the order and lists the
// withheld blobs. A re-run that finds the marker at HEAD makes no second commit; it rebuilds the pass from B.
import { createHash } from 'node:crypto'
import { copyFile, lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { FactoryOrder } from '../../shared/factory'
import { frozenSet, normalizePath, outOfScope } from '../../shared/factoryPaths'
import { parseResults, redBaselineProblems, scenarioOf, scenarioResults, type ParsedResults } from '../../shared/factoryResults'
import { STUB_STATIONS, type StationContext, type StationResult, type StationRunner } from '../factory'
import { buildPrompt, PERSONAS, STATION_LIMITS, type DataBlock } from './prompts'
import { FACTORY_MODELS, type AgentResult, type StationKit } from './kit'

/** Each scenario needs this many withheld variations (the design asks for 2-3). */
export const MIN_VARIATIONS = 2
const MAX_FILE_BYTES = 512 * 1024
const MAX_FILES = 200
const INSTALL_MS = 10 * 60_000
const RUN_MS = 15 * 60_000

export const testsTrailer = (orderId: string): string => `Foreman-Factory-Tests: ${orderId}`
export const ordersDir = (seq: number): string => `acceptance/orders/${seq}`
/** The record B carries: which order it is for and the withheld blobs, so a re-run can pass without a second commit. */
export const testsMarker = (seq: number): string => `${ordersDir(seq)}/.tests.json`
const withheldDir = (seq: number): string => `${ordersDir(seq)}/.withheld`

interface Marker {
  order: string
  withheld: { id: string; scenario: string; blob: string }[]
}

/** A hash of `package.json#scripts` (keys sorted), or of `{}` when there is none. Build may not change a script (§4.5). */
export function scriptsHash(packageJson: string | undefined): string {
  let scripts: Record<string, unknown> = {}
  try {
    const s = (JSON.parse(packageJson ?? '{}') as { scripts?: unknown }).scripts
    if (s && typeof s === 'object' && !Array.isArray(s)) scripts = s as Record<string, unknown>
  } catch {
    // not JSON: nothing to hash but the empty set
  }
  const sorted = Object.fromEntries(Object.keys(scripts).sort().map((k) => [k, scripts[k]]))
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex')
}

const tail = (s: string, n = 1500): string => (s.length > n ? `…${s.slice(-n)}` : s).trim()
const fail = (reason: string): StationResult => ({ outcome: 'fail', reason })

/** Every regular file below `dir` (relative, forward slashes). A link or anything else that is not a plain file throws. */
async function walk(root: string, rel = ''): Promise<string[]> {
  const out: string[] = []
  let entries
  try {
    entries = await readdir(path.join(root, rel), { withFileTypes: true })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return out
    throw e
  }
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) out.push(...(await walk(root, r)))
    else if (e.isFile()) out.push(r)
    else throw new Error(`${r} is not a plain file`)
  }
  return out
}

async function readPlain(file: string): Promise<string> {
  const st = await lstat(file)
  if (!st.isFile()) throw new Error('not a plain file')
  if (st.size > MAX_FILE_BYTES) throw new Error('too large')
  return readFile(file, 'utf8')
}

function promptOf(kit: StationKit, ctx: StationContext, order: FactoryOrder, command: string): string {
  const seq = order.seq
  const data: DataBlock[] = []
  for (const [name, blob] of Object.entries(order.files ?? {})) {
    const text = kit.blobs.get(blob)
    if (text !== undefined) data.push({ label: name, text })
  }
  data.push({ label: 'scenarios', text: order.spec.scenarios.map((s) => `${s.id} (${s.kind}): ${s.text}`).join('\n\n') })
  if (ctx.feedback) data.push({ label: 'feedback', text: ctx.feedback })
  const task = [
    `Write the acceptance tests for work order ${seq}, "${order.spec.title}". Work from the scenarios and the specification only; nothing is built yet.`,
    `For each scenario S<k> write a visible test file ${ordersDir(seq)}/S<k>.test.ts. Every test is titled "S<k>: <what it checks>"; add "[size <x>]" to the title where a scenario asks for a size.`,
    `For each scenario also write ${MIN_VARIATIONS} or 3 variations in ${withheldDir(seq)}/S<k>.v<j>.test.ts (j = 1, 2, ...): the same behaviour with different values, so a hard-coded answer fails. They are held back from the developer.`,
    `A scenario marked "new" describes behaviour that does not exist yet: its tests must fail by an assertion, never by an error (no missing imports, no syntax errors, no timeouts). A scenario marked "keep" describes behaviour that already works: its tests must pass now.`,
    `Follow the existing harness in the acceptance folder. The tests run with: ${command}`,
    `Write only under ${ordersDir(seq)}/. Do not edit any other file.`
  ].join('\n')
  return buildPrompt({ task, data })
}

function agentFail(r: AgentResult): StationResult {
  switch (r.stop) {
    case 'max-turns':
      return fail('The test writer ran out of turns before it finished.')
    case 'timeout':
      return fail('The test writer ran out of time before it finished.')
    case 'aborted':
      return fail('The test writer was stopped.')
    default:
      return fail(`The test writer failed: ${r.error ?? 'no result'}`)
  }
}

export const testsStation = (kit: StationKit): StationRunner => {
  // An order Spec never pinned (no packetCommit: a month-1 order, or one the stub Spec passed) behaves as the month-1 stub.
  const stub = STUB_STATIONS.order.tests
  return async (ctx) => {
    const { app, order } = ctx
    if (!order?.packetCommit || !order.spec?.scenarios) return stub(ctx)
    const seq = order.seq
    const git = kit.git(app.folder)
    const profile = kit.profile(app)
    const dir = ordersDir(seq)
    const trailer = testsTrailer(order.id)
    const marker = testsMarker(seq)
    const acceptance = profile.acceptance
    if (!acceptance) return fail(`The ${profile.name} profile has no acceptance tests to run.`)
    const head = await git.head()
    if (!head) return fail('The app has no commit to put the tests on.')

    // Commit B for this order is already at HEAD (killed after the commit, before the pass): pass again, commit nothing.
    const done = await git.readAt(head, marker)
    if (done !== undefined) {
      let m: Marker | undefined
      try {
        m = JSON.parse(done) as Marker
      } catch {
        m = undefined
      }
      if (m?.order === order.id && Array.isArray(m.withheld)) return passFrom(kit, git, profile, head, m.withheld)
    }

    await git.cleanPaths([`${dir}/**`])
    const scratch: { dir: string; dispose(): Promise<void> }[] = []
    try {
      const scenarios = order.spec.scenarios
      if (scenarios.length === 0) return fail('The order has no scenarios to write tests for.')
      const agent = await kit.agent.run({
        station: 'tests',
        persona: PERSONAS.tests,
        prompt: promptOf(kit, ctx, order, acceptance.command),
        tools: 'write',
        model: FACTORY_MODELS.tests,
        maxTurns: STATION_LIMITS.tests.turns,
        box: { app, order, station: 'tests', ...(profile.env && Object.keys(profile.env).length ? { env: profile.env } : {}), timeoutMs: STATION_LIMITS.tests.minutes * 60_000, signal: ctx.signal }
      })
      if (agent.stop === 'usage-limit') return { outcome: 'usage-limit', ...(agent.resetsAt ? { resetsAt: agent.resetsAt } : {}) }
      if (agent.stop !== 'done') return agentFail(agent)

      // D18: the diff, not the permissions. Anything outside this order's folder is removed, and the station fails.
      const changed = (await git.status()).map((e) => e.path)
      const strays = outOfScope(changed, [`${dir}/**`])
      if (strays.length) {
        await git.restore(head, strays)
        return fail(`The test writer changed files outside ${dir}/: ${strays.slice(0, 8).join(', ')}. They were removed.`)
      }

      // The withheld variations: read, checked, stored and deleted before anything else can see them.
      const root = path.join(app.folder, withheldDir(seq))
      let held: string[]
      let visible: string[]
      try {
        held = await walk(root)
        visible = (await walk(path.join(app.folder, dir))).filter((f) => !f.startsWith('.withheld/') && f !== '.tests.json')
      } catch (e) {
        await rm(root, { recursive: true, force: true })
        await git.cleanPaths([`${dir}/**`])
        return fail(`The test writer left something that is not a plain file in ${dir}/ (${e instanceof Error ? e.message : String(e)}).`)
      }
      if (held.length + visible.length > MAX_FILES) {
        await rm(root, { recursive: true, force: true })
        await git.cleanPaths([`${dir}/**`])
        return fail('The test writer left too many files.')
      }
      const withheld: { id: string; scenario: string; blob: string; name: string }[] = []
      const problems: string[] = []
      const known = new Set(scenarios.map((s) => s.id))
      for (const name of held) {
        const s = scenarioOf({ file: name, titles: [] })
        if (name.includes('/') || s.scenario === undefined || s.variation === undefined) {
          problems.push(`A file in ${withheldDir(seq)}/ is not named S<k>.v<j>.test.ts.`)
          continue
        }
        if (!known.has(s.scenario)) {
          problems.push(`${name} is for a scenario this order does not have.`)
          continue
        }
        try {
          const text = await readPlain(path.join(root, name))
          withheld.push({ id: `${s.scenario}.v${s.variation}`, scenario: s.scenario, blob: kit.blobs.put(text), name })
        } catch {
          problems.push(`${name} could not be read as a test file.`)
        }
      }
      // Never committed, never left in the folder (also when something above failed).
      await rm(root, { recursive: true, force: true })
      for (const sc of scenarios) {
        const n = withheld.filter((w) => w.scenario === sc.id).length
        if (n < MIN_VARIATIONS) problems.push(`Scenario ${sc.id} has ${n} withheld variation${n === 1 ? '' : 's'}; it needs at least ${MIN_VARIATIONS}.`)
      }
      if (problems.length) {
        await git.cleanPaths([`${dir}/**`])
        return fail(problems.join(' '))
      }
      const ids = new Set(withheld.map((w) => w.id))
      if (ids.size !== withheld.length) {
        await git.cleanPaths([`${dir}/**`])
        return fail('Two withheld variations have the same name.')
      }

      // The baseline run: HEAD, the visible tests and the variations in a scratch folder that Foreman owns.
      const sc = await kit.scratch(app.id, `tests-${seq}`)
      scratch.push(sc)
      await git.exportTo(head, sc.dir)
      for (const f of visible) {
        const to = path.join(sc.dir, dir, f)
        await mkdir(path.dirname(to), { recursive: true })
        await copyFile(path.join(app.folder, dir, f), to)
      }
      for (const w of withheld) {
        const text = kit.blobs.get(w.blob)
        if (text === undefined) return fail('A withheld variation could not be stored.')
        await mkdir(path.join(sc.dir, dir), { recursive: true })
        await writeFile(path.join(sc.dir, dir, w.name), text)
      }
      const base = { app, order, station: 'tests', folder: sc.dir, ...(profile.display ? { display: true } : {}), env: profile.env, signal: ctx.signal }
      if (profile.install) {
        const inst = await kit.box.run({ ...base, command: ['sh', '-c', profile.install], proxy: 'packages', timeoutMs: INSTALL_MS })
        if (inst.aborted) return fail('The test run was stopped.')
        if (inst.timedOut || inst.code !== 0) return fail(`Installing the app's packages failed: ${tail(`${inst.stderr}\n${inst.stdout}`)}`)
      }
      const run = await kit.box.run({ ...base, command: ['sh', '-c', `${acceptance.command} ${dir}/`], proxy: 'none', timeoutMs: RUN_MS, maxOutputBytes: 16 * 1024 * 1024 })
      if (run.aborted) return fail('The test run was stopped.')
      if (run.timedOut) return fail('The tests did not finish on the baseline in time.')
      // A red baseline exits non-zero, so the exit code says nothing: the results file does.
      const parsed = parseResults(run.stdout, acceptance.results)
      const prefix = `${dir}/`
      const own: ParsedResults = { ...parsed, tests: parsed.tests.filter((t) => !t.file || `${t.file.replace(/\\/g, '/')}`.includes(`/${prefix}`) || t.file.replace(/\\/g, '/').startsWith(prefix)) }
      const red = redBaselineProblems(own, scenarios.map((s) => ({ id: s.id, kind: s.kind })))
      // A "keep" scenario's variations must pass too (redBaselineProblems checks only its visible tests).
      if (own.ok) {
        const keep = new Set(scenarios.filter((s) => s.kind === 'keep').map((s) => s.id))
        for (const r of scenarioResults(own, [...keep])) {
          if (keep.has(r.id) && r.variationsPassed < r.variationsTotal) red.push(`Scenario ${r.id} is "keep" but ${r.variationsTotal - r.variationsPassed} of its variations do not pass on the baseline.`)
        }
        for (const s of scenarios) {
          const r = scenarioResults(own, [s.id]).find((x) => x.id === s.id)
          if (r && r.variationsTotal < MIN_VARIATIONS) red.push(`Scenario ${s.id}'s variations did not all run (${r.variationsTotal} of at least ${MIN_VARIATIONS}).`)
        }
      }
      if (red.length) {
        await git.cleanPaths([`${dir}/**`])
        return fail(red.join(' '))
      }

      // Commit B: the visible tests and the marker, never the variations.
      const record: Marker = { order: order.id, withheld: withheld.map(({ id, scenario, blob }) => ({ id, scenario, blob })).sort((a, b) => a.id.localeCompare(b.id)) }
      await writeFile(path.join(app.folder, marker), `${JSON.stringify(record, null, 2)}\n`)
      const b = await git.commitAll(`Acceptance tests for work order ${seq}`, trailer)
      return passFrom(kit, git, profile, b, record.withheld)
    } finally {
      for (const s of scratch) await s.dispose().catch(() => undefined)
    }
  }
}

/** The pass for commit B: its frozen blobs, the scripts hash and the withheld ids (the blobs themselves stay in the store). */
async function passFrom(kit: StationKit, git: ReturnType<StationKit['git']>, profile: ReturnType<StationKit['profile']>, b: string, withheld: Marker['withheld']): Promise<StationResult> {
  for (const w of withheld) if (kit.blobs.get(w.blob) === undefined) return fail(`The withheld variation ${w.id} is missing from the store.`)
  const frozen = (await git.lsTree(b, frozenSet(profile))).map((f) => ({ path: normalizePath(f.path) ?? f.path, blob: f.blob }))
  const scripts = scriptsHash(await git.readAt(b, 'package.json'))
  return {
    outcome: 'pass',
    commit: b,
    note: `Tests written and committed; ${withheld.length} variation${withheld.length === 1 ? '' : 's'} withheld.`,
    order: { baseline: { commit: b, frozen, scripts, withheld: withheld.map((w) => ({ id: w.id, scenario: w.scenario, blob: w.blob })) } }
  }
}
