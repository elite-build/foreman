// Tests for an adopted repository (docs/research/software-factory-adopt.md §2.5 and §4.3, D47): visible tests in the
// repository's own test tree are committed as B; withheld variations are written where git excludes them, kept as blobs and
// deleted. Both run on P in a scratch copy: a `new` scenario must fail as an assertion, a `keep` one must pass.
import { lstat, readdir, readFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import type { FactoryOrder } from '../../shared/factory'
import { fillFiles } from '../../shared/factoryBaseline'
import { outOfScope } from '../../shared/factoryPaths'
import type { RepoProfile } from '../../shared/factoryRepoProfile'
import { parseResults, redBaselineProblems, scenarioOf, scenarioResults, withAssertionErrors } from '../../shared/factoryResults'
import { orderTestDirs } from '../../shared/factoryScope'
import type { StationContext, StationResult } from '../factory'
import { relativeTest } from './baseline'
import { writeInside } from './fsSafe'
import { FACTORY_MODELS, type StationKit } from './kit'
import { scriptsHash } from './pins'
import { PERSONAS, REPO_PERSONA, STATION_LIMITS, buildPrompt, type DataBlock } from './prompts'
import { agentEnd, removeRecords, repoOrder, restoreCheckout, rulesFor } from './repoOrder'
import { installInto, lockKey, runIn, type RepoCommand } from './repoRun'
import { commitTrailer } from './trailer'
import { MIN_VARIATIONS, testsTrailer } from './tests'

const TRAILER_KEY = 'Foreman-Factory-Tests'
const MAX_FILE_BYTES = 512 * 1024
const TEST_FILE = /^S0*\d{1,3}(\.v\d+)?\.test\.tsx?$/
const fail = (reason: string): StationResult => ({ outcome: 'fail', reason })

interface Held {
  id: string
  scenario: string
  blob: string
  name: string
}
interface Marker {
  commit: string
  withheld: { id: string; scenario: string; blob: string; name: string }[]
}

async function testFiles(dir: string): Promise<{ name: string; text: string }[] | string> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const out: { name: string; text: string }[] = []
  for (const e of entries) {
    const file = path.join(dir, e.name)
    if (!e.isFile() || !TEST_FILE.test(e.name) || (await lstat(file)).size > MAX_FILE_BYTES) return `${e.name} is not a test file named S<k>.test.ts[x] or S<k>.v<j>.test.ts[x].`
    out.push({ name: e.name, text: await readFile(file, 'utf8') })
  }
  return out
}

function prompt(kit: StationKit, ctx: StationContext, order: FactoryOrder, profile: RepoProfile, rules: DataBlock[]): string {
  const dirs = orderTestDirs(profile, order.spec.title, order.seq)
  const a = profile.acceptance
  const data: DataBlock[] = []
  for (const [name, blob] of Object.entries(order.files ?? {})) {
    const text = kit.blobs.get(blob)
    if (text !== undefined) data.push({ label: name, text })
  }
  if (ctx.feedback) data.push({ label: 'feedback', text: ctx.feedback })
  return buildPrompt({
    task: [
      `Write the acceptance tests of work order ${order.seq}, "${order.spec.title}", from the scenarios and the spec. Nothing is built yet. Read the examples first: ${a.examples.join(', ') || 'the repository’s tests'}.`,
      `For each scenario S<k> write ${dirs.visible}/S<k>.test.ts (or .tsx). Every test is titled "S<k>: <what it checks>".`,
      `For each scenario also write ${MIN_VARIATIONS} or 3 variations in .factory/withheld/${order.seq}/S<k>.v<j>.test.ts[x]: the same behaviour with other values, so a hard-coded answer fails. Their relative imports are written as if they were in ${dirs.withheld}/, which is where they run.`,
      'A [new] scenario’s tests must fail by an assertion on the code as it is now, never by an error (no import of something that does not exist, no timeout). A [keep] scenario’s tests must pass now.',
      ...a.style,
      `Write only those files. The tests run with: ${a.command.replace('{files}', '<files>')}`
    ].join('\n'),
    rules,
    data
  })
}

export async function testsRepo(kit: StationKit, ctx: StationContext, order: FactoryOrder): Promise<StationResult> {
  const { app, signal } = ctx
  const base = order.packetCommit!
  const r = await repoOrder(kit, ctx, order, 'tests')
  try {
    const { git, profile } = r
    const seq = order.seq
    const dirs = orderTestDirs(profile, order.spec.title, seq)
    const record = `tests:${order.id}`
    // B is already this order's head (killed after the commit, before the pass): pass again, commit nothing.
    const head = await git.orderRef(seq)
    const marker = kit.records?.get<Marker>(record)
    if (head && marker?.commit === head && (await commitTrailer(app.folder, head, TRAILER_KEY, git.gitDir)) === order.id) {
      return passFrom(git, profile, order, marker)
    }
    // Always from P: an earlier try's tests are written again.
    kit.records?.put(`checkout:${app.id}`, null)
    await restoreCheckout(kit, app.id, git, order, base)
    await removeRecords(app.folder)
    await mkdir(path.join(app.folder, '.factory', 'withheld', String(seq)), { recursive: true })

    const limits = STATION_LIMITS.tests
    const run = await kit.agent.run({
      station: 'tests',
      persona: PERSONAS.tests + REPO_PERSONA,
      prompt: prompt(kit, ctx, order, profile, await rulesFor(r, base)),
      tools: 'write',
      model: FACTORY_MODELS.tests,
      maxTurns: limits.turns,
      box: { app, order, station: 'tests', env: r.env, timeoutMs: limits.minutes * 60_000, signal }
    })
    const strays = outOfScope((await git.status()).map((e) => e.path), [`${dirs.visible}/**`])
    const moved = (await git.head()) !== base

    // The variations leave the folder before anything else happens, whatever the run did.
    const read = await testFiles(path.join(app.folder, '.factory', 'withheld', String(seq)))
    await removeRecords(app.folder)
    const reset = (): void => kit.records?.put(`checkout:${app.id}`, null)
    if (moved || strays.length) {
      reset()
      return fail(moved ? 'The test writer committed to the checkout, which only Foreman does.' : `The test writer changed files outside ${dirs.visible}/: ${strays.slice(0, 8).join(', ')}.`)
    }
    const ended = agentEnd('Tests', run)
    if (ended) {
      reset()
      return ended
    }
    const visible = await testFiles(path.join(app.folder, ...dirs.visible.split('/')))
    reset()
    if (typeof read === 'string' || typeof visible === 'string') return fail(typeof read === 'string' ? read : (visible as string))

    const scenarios = order.spec.scenarios
    const problems: string[] = []
    const known = new Set(scenarios.map((s) => s.id))
    const withheld: Held[] = []
    for (const f of read) {
      const s = scenarioOf({ file: f.name, titles: [] })
      if (!s.scenario || s.variation === undefined || !known.has(s.scenario)) problems.push(`${f.name} is not a variation of one of the scenarios.`)
      else withheld.push({ id: `${s.scenario}.v${s.variation}`, scenario: s.scenario, blob: kit.blobs.put(f.text), name: f.name })
    }
    for (const s of scenarios) {
      const n = withheld.filter((w) => w.scenario === s.id).length
      if (n < MIN_VARIATIONS) problems.push(`Scenario ${s.id} has ${n} withheld variations; it needs at least ${MIN_VARIATIONS}.`)
    }
    if (visible.some((f) => scenarioOf({ file: f.name, titles: [] }).variation !== undefined)) problems.push('A visible test is named like a withheld variation.')
    if (problems.length) return fail(problems.join(' '))

    // The baseline run: P with the tests where they will run, in a scratch copy of its own.
    const dir = path.join(r.scratch.dir, 'tree')
    await git.exportTo(base, dir)
    const command: RepoCommand = { kit, app, order, station: 'tests', dir, env: r.env, signal }
    const install = await installInto(command, profile, await lockKey(git, profile, base))
    if (install.failed) return fail(`The install failed (${install.failed.command}).`)
    const files: string[] = []
    for (const [folder, list] of [[dirs.visible, visible], [dirs.withheld, read]] as const) {
      for (const f of list) {
        await writeInside(dir, `${folder}/${f.name}`, f.text)
        files.push(`${folder}/${f.name}`)
      }
    }
    const [line] = fillFiles(profile.acceptance.command, files, files.length)
    const result = await runIn(command, line, profile.acceptance.timeout_minutes)
    if (result.aborted) return fail('The test run was stopped.')
    if (result.timedOut) return fail('The tests did not finish on the base in time.')
    const parsed = withAssertionErrors(parseResults(result.stdout, 'vitest-json'), profile.tests.assertion_errors ?? [])
    const own = { ...parsed, tests: parsed.tests.filter((t) => !t.file || files.includes(relativeTest(t.file, dir))) }
    const red = redBaselineProblems(own, scenarios.map((s) => ({ id: s.id, kind: s.kind })))
    for (const s of scenarios.filter((x) => own.ok && x.kind === 'keep')) {
      const rolled = scenarioResults(own, [s.id]).find((x) => x.id === s.id)
      if (rolled && rolled.variationsPassed < rolled.variationsTotal) red.push(`Scenario ${s.id} is "keep" but some of its variations do not pass on the base.`)
    }
    if (red.length) return fail(red.join(' '))

    // Commit B: the visible tests alone. The withheld list is Foreman's record, never a file.
    const b = await git.commitAll(`Acceptance tests for work order ${seq}`, testsTrailer(order.id))
    const done: Marker = { commit: b, withheld: withheld.sort((x, y) => x.id.localeCompare(y.id)) }
    kit.records?.put(record, done)
    await git.setOrderRef(seq, b)
    kit.records?.put(`checkout:${app.id}`, order.id)
    return passFrom(git, profile, order, done)
  } finally {
    await r.scratch.dispose()
  }
}

async function passFrom(git: Awaited<ReturnType<typeof repoOrder>>['git'], profile: RepoProfile, order: FactoryOrder, marker: Marker): Promise<StationResult> {
  const dirs = orderTestDirs(profile, order.spec.title, order.seq)
  const frozen = (await git.lsTree(marker.commit, [`${dirs.visible}/**`])).map((f) => ({ path: f.path, blob: f.blob }))
  const scripts = scriptsHash(await git.readAt(marker.commit, 'package.json'))
  return {
    outcome: 'pass',
    commit: marker.commit,
    note: `Tests written and committed; ${marker.withheld.length} variations withheld.`,
    order: { baseline: { commit: marker.commit, frozen, scripts, withheld: marker.withheld.map(({ id, scenario, blob }) => ({ id, scenario, blob })) } }
  }
}
