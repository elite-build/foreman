// The Spec station (docs/research/software-factory-impl-2.md §4.4, O1). The product persona writes
// factory/orders/<n>/{spec.md,scenarios.md}; Foreman checks the diff (D18), parses the scenarios, commits the two files and
// passes the spec, the files (by blob), the dependencies Spec lists (D33) and the commit that pins the packet (P).
import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { orderSpecProblems, type FactoryOrder, type FactoryScenario, type OrderSpec } from '../../shared/factory'
import { outOfScope } from '../../shared/factoryPaths'
import { parseFeatures, parseScenarios } from '../../shared/factoryShape'
import type { StationContext, StationResult, StationRunner } from '../factory'
import { FACTORY_MODELS, type StationKit } from './kit'
import { PERSONAS, STATION_LIMITS, buildPrompt, type DataBlock } from './prompts'
import { changedSince } from './scope'
import { specRepo } from './specRepo'
import { commitTrailer } from './trailer'

const TRAILER_KEY = 'Foreman-Factory-Spec'
const MAX_FILE_BYTES = 512 * 1024
const PACKAGE_SPEC = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:@[^\s,]+)?$/i
const DEPENDENCIES_LINE = /^\s*(?:[-*+]\s*)?(?:\*\*|__)?\s*dependenc(?:y|ies)\s*(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.*)$/i

/** The two files Spec writes, and the only paths it may touch. */
export function specPaths(seq: number): { dir: string; spec: string; scenarios: string } {
  const dir = `factory/orders/${seq}`
  return { dir, spec: `${dir}/spec.md`, scenarios: `${dir}/scenarios.md` }
}

/** The `Dependencies: zod@^4.1.0, …` line of spec.md: the packages Spec asks the owner to approve with the packet. */
function parseDependencies(spec: string): { dependencies: string[]; problems: string[] } {
  const dependencies: string[] = []
  const problems: string[] = []
  for (const line of spec.split(/\r?\n/)) {
    const m = DEPENDENCIES_LINE.exec(line)
    if (!m) continue
    const value = m[1].replace(/\*\*|__/g, '').trim()
    if (!value || /^(none|n\/a|no|-|—|–)\.?$/i.test(value)) continue
    for (const raw of value.split(/[,;]|\s+and\s+|\s{2,}/)) {
      const dep = raw.trim().replace(/^`|`$/g, '').replace(/\.$/, '')
      if (!dep) continue
      if (PACKAGE_SPEC.test(dep)) dependencies.push(dep)
      else problems.push(`The dependency "${dep.slice(0, 60)}" is not a package name like zod@^4.1.0.`)
    }
  }
  return { dependencies: [...new Set(dependencies)], problems }
}

const plainScenario = ({ id, kind, text }: FactoryScenario): FactoryScenario => ({ id, kind, text })

interface Checked {
  spec?: OrderSpec
  dependencies: string[]
  problems: string[]
}

function check(order: FactoryOrder, specText: string, scenariosText: string): Checked {
  const problems: string[] = []
  if (!specText.trim()) problems.push(`${specPaths(order.seq).spec} is empty.`)
  const parsed = parseScenarios(scenariosText)
  problems.push(...parsed.problems)
  const spec: OrderSpec = { title: order.spec.title, scenarios: parsed.scenarios.map(plainScenario) }
  if (parsed.problems.length === 0) problems.push(...orderSpecProblems(spec))
  const deps = parseDependencies(specText)
  problems.push(...deps.problems)
  return { spec: problems.length ? undefined : spec, dependencies: deps.dependencies, problems }
}

/** A file the agent wrote, only when it is a plain file of a sane size: a link is never followed. */
async function readText(folder: string, file: string): Promise<string | undefined> {
  const full = path.join(folder, ...file.split('/'))
  try {
    const st = await lstat(full)
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return undefined
    return await readFile(full, 'utf8')
  } catch {
    return undefined
  }
}

export const specStation = (kit: StationKit): StationRunner =>
  async function spec(ctx: StationContext): Promise<StationResult> {
    const { app, order } = ctx
    if (!order) return { outcome: 'fail', reason: 'The Spec station needs a work order.' }
    if (ctx.signal.aborted) return { outcome: 'fail', reason: 'Spec was stopped before it started.' }
    if (app.source) return specRepo(kit, ctx, order)
    const paths = specPaths(order.seq)
    const own = [paths.spec, paths.scenarios]
    const git = kit.git(app)
    const head = await git.head()
    if (!head) return { outcome: 'fail', reason: 'The app folder has no commit: Setup has not committed the starter.' }

    // A crash after the commit and before the pass: HEAD is Spec's own commit for this order (by its trailer) and not the pin
    // already recorded. Pass again from what was committed; never a second commit. Files that merely sit at HEAD (left by
    // another order's builder, say) are never taken for Spec's work.
    if (order.packetCommit !== head && (await commitTrailer(app.folder, head, TRAILER_KEY, git.gitDir)) === order.id) {
      const [committedSpec, committedScenarios] = await Promise.all([git.readAt(head, paths.spec), git.readAt(head, paths.scenarios)])
      if (committedSpec !== undefined && committedScenarios !== undefined && (await git.status()).length === 0) {
        const done = check(order, committedSpec, committedScenarios)
        if (done.spec) return passed(kit, order, done, committedSpec, committedScenarios, head)
      }
    }

    // Re-run safety: delete only the two outputs, and only if untracked. Earlier committed copies stay for the agent to revise.
    await git.cleanPaths(own)

    const [previousSpec, previousScenarios] = await Promise.all([git.readAt(head, paths.spec), git.readAt(head, paths.scenarios)])
    const limits = STATION_LIMITS.spec
    const run = await kit.agent.run({
      station: 'spec',
      persona: PERSONAS.spec,
      prompt: promptFor(kit, ctx, order, paths, previousSpec, previousScenarios),
      tools: 'write',
      model: FACTORY_MODELS.spec,
      maxTurns: limits.turns,
      box: { app, order, station: 'spec', timeoutMs: limits.minutes * 60_000, signal: ctx.signal }
    })

    // D18: the diff decides what was allowed, not the flags. A stray path fails the station and is removed.
    const { stray, committed } = await removeStray(git, head, own)
    if (run.stop === 'usage-limit') return { outcome: 'usage-limit', ...(run.resetsAt ? { resetsAt: run.resetsAt } : {}) }
    if (run.stop === 'aborted') return { outcome: 'fail', reason: 'Spec was stopped.' }
    if (committed) return { outcome: 'fail', reason: 'Spec’s agent committed to the app folder, which only Foreman does.' }
    if (stray.length) return { outcome: 'fail', reason: `Spec wrote outside its two files: ${stray.slice(0, 8).join(', ')}. Only ${own.join(' and ')} may change. The extra paths were removed.` }
    if (run.stop === 'max-turns') return { outcome: 'fail', reason: `Spec ran out of turns (${limits.turns}) before it finished.` }
    if (run.stop === 'timeout') return { outcome: 'fail', reason: `Spec ran out of time (${limits.minutes} minutes) before it finished.` }
    if (run.stop === 'error') return { outcome: 'fail', reason: `Spec's agent failed: ${(run.error || run.finalText || 'no reason given').slice(0, 300)}` }

    const [specText, scenariosText] = await Promise.all([readText(app.folder, paths.spec), readText(app.folder, paths.scenarios)])
    const missing = own.filter((_, i) => (i === 0 ? specText : scenariosText) === undefined)
    if (missing.length) return { outcome: 'fail', reason: `Spec did not write ${missing.join(' and ')}.` }
    const checked = check(order, specText as string, scenariosText as string)
    if (!checked.spec) return { outcome: 'fail', reason: `Spec's files have problems: ${checked.problems.slice(0, 6).join(' ')}` }

    const sha = await git.commitAll(`Spec for work order ${order.seq}: ${order.spec.title}`.slice(0, 200), `${TRAILER_KEY}: ${order.id}`)
    return passed(kit, order, checked, specText as string, scenariosText as string, sha)
  }

function passed(kit: StationKit, order: FactoryOrder, checked: Checked, specText: string, scenariosText: string, commit: string): StationResult {
  const paths = specPaths(order.seq)
  return {
    outcome: 'pass',
    commit,
    spec: checked.spec,
    order: {
      files: { [paths.spec]: kit.blobs.put(specText), [paths.scenarios]: kit.blobs.put(scenariosText) },
      dependencies: checked.dependencies,
      packetCommit: commit
    }
  }
}

/** Paths changed outside `own`, by the diff from `head` (commits the run added count too): untracked ones are deleted, tracked ones put back as they were at `head`. */
async function removeStray(git: ReturnType<StationKit['git']>, head: string, own: readonly string[]): Promise<{ stray: string[]; committed: boolean }> {
  const entries = await git.status()
  const changed = await changedSince(git, head)
  const stray = outOfScope(changed.paths, own)
  for (const p of stray) {
    const code = entries.find((e) => e.path === p)?.code ?? ''
    if (code === '??') await git.cleanPaths([p])
    else await git.restore(head, [p])
  }
  const committed = changed.moved !== undefined || changed.rewritten
  // Foreman makes every commit: one the agent made is taken out of the history (its files stay, and are judged as files).
  if (committed) await git.rewindTo(head).catch(() => undefined)
  return { stray, committed }
}

function promptFor(kit: StationKit, ctx: StationContext, order: FactoryOrder, paths: ReturnType<typeof specPaths>, prevSpec?: string, prevScenarios?: string): string {
  const { app } = ctx
  const data: DataBlock[] = []
  const shapeFile = (key: 'spec' | 'features' | 'changes'): string | undefined => {
    const sha = app.shape?.files[key]
    return sha ? kit.blobs.get(sha) : undefined
  }
  const appSpec = shapeFile('spec')
  if (appSpec) data.push({ label: 'app-spec.md', text: appSpec })
  const changes = shapeFile('changes')
  if (changes) data.push({ label: 'changes.md', text: changes })
  data.push({
    label: `work-order-${order.seq}`,
    text: [`Title: ${order.spec.title}`, ...order.spec.scenarios.map((s) => `- ${s.id} [${s.kind}] ${s.text}`)].join('\n')
  })
  const features = shapeFile('features')
  const given = features ? (parseFeatures(features).orders.find((o) => o.seq === order.seq)?.dependencies ?? []) : []
  const answers = Object.entries(app.answers ?? {})
  if (answers.length) data.push({ label: 'answers', text: answers.map(([id, a]) => `${id}: ${a.text}`).join('\n') })
  if (prevSpec !== undefined) data.push({ label: 'previous-spec.md', text: prevSpec })
  if (prevScenarios !== undefined) data.push({ label: 'previous-scenarios.md', text: prevScenarios })
  if (ctx.feedback) data.push({ label: 'feedback', text: ctx.feedback })
  const task = [
    `Write the specification for work order ${order.seq}, "${order.spec.title.replace(/[\r\n]+/g, ' ')}".`,
    `Write exactly two files and change nothing else: ${paths.spec} (what the order delivers, in plain words, and nothing about how to build it) and ${paths.scenarios}.`,
    'In scenarios.md every scenario is one line: "- S1 [new] <what a person can do or see> (size: 10000 rows)". The size clause is optional. Use [new] for behaviour the order adds and [keep] for behaviour that must not change. Keep the ids of the scenarios in the work-order block.',
    `If the order needs a package that the app does not have, add one line to spec.md: "Dependencies: <name>@<range>, …". ${given.length ? `Shape named: ${given.join(', ')}.` : 'Shape named none.'} Otherwise leave the line out.`,
    ctx.feedback ? 'The feedback block says why the last attempt did not pass; fix that.' : '',
    prevSpec !== undefined ? 'The previous files are given as data; revise them rather than starting over.' : '',
    'End with a short final message that says which choices you made.'
  ]
    .filter(Boolean)
    .join('\n')
  return buildPrompt({ task, data })
}
