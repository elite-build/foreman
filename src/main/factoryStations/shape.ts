// The Shape station (docs/research/software-factory-impl-2.md Â§3.3). An agent with the write scope turns the owner's plan into
// four files under `factory/` (spec, features, target, changes). Foreman then reads them with the S1 parsers, checks that every
// plan feature is named, and returns the work orders, the target and `app.shape`. The plan is data: it goes only into the
// prompt, in a fenced block, and is never written into the container.
import { lstat, readdir, readFile, rm, rmdir } from 'node:fs/promises'
import path from 'node:path'
import { MAX_SCENARIOS, type FactoryApp, type FactoryQuestion, type OrderSpec } from '../../shared/factory'
import { outOfScope } from '../../shared/factoryPaths'
import { BUILT_IN_PROFILES } from '../../shared/factoryProfiles'
import { SHAPE_FILES, coverageProblems, parseShape, planCoverage, planOutline, type PlanOutline, type ShapeFileKey } from '../../shared/factoryShape'
import type { StationContext, StationResult, StationRunner } from '../factory'
import { FACTORY_MODELS, type StationKit } from './kit'
import { PERSONAS, STATION_LIMITS, buildPrompt } from './prompts'
import { shapeRepo } from './shapeRepo'

const DIR = 'factory'
const OUTPUTS = SHAPE_FILES.map((k) => `${DIR}/${k}.md`)
const MAX_FILE_BYTES = 256 * 1024
const MAX_LISTED = 5

type Fail = Extract<StationResult, { outcome: 'fail' }>
const fail = (reason: string): Fail => ({ outcome: 'fail', reason })
const list = (items: readonly string[]): string => items.slice(0, MAX_LISTED).join(', ') + (items.length > MAX_LISTED ? ` and ${items.length - MAX_LISTED} more` : '')

export interface Entry {
  kind: 'file' | 'dir' | 'link'
  // A change to a file shows in its size or time
  sig: string
}

/** Every file, folder and link under `root`, by forward-slash path. A link is recorded, never followed. */
export async function snapshot(root: string): Promise<Map<string, Entry>> {
  const out = new Map<string, Entry>()
  async function walk(rel: string): Promise<void> {
    let names: string[]
    try {
      names = await readdir(path.join(root, rel))
    } catch {
      return
    }
    for (const name of names) {
      const p = rel ? `${rel}/${name}` : name
      let s
      try {
        s = await lstat(path.join(root, p))
      } catch {
        continue
      }
      if (s.isSymbolicLink()) out.set(p, { kind: 'link', sig: '' })
      else if (s.isDirectory()) {
        out.set(p, { kind: 'dir', sig: '' })
        await walk(p)
      } else out.set(p, { kind: 'file', sig: `${s.size}:${s.mtimeMs}` })
    }
  }
  await walk('')
  return out
}

function outlineBlock(outline: PlanOutline): string {
  const lines: string[] = []
  if (outline.title) lines.push(`Title: ${outline.title}`)
  for (const s of outline.sections) lines.push(`${'#'.repeat(s.level)} ${s.title}${s.own && s.kind ? ` [${s.kind}]` : ''}`)
  lines.push('', 'Plan features (each must be named in spec.md or changes.md):')
  for (const f of outline.features) lines.push(`- ${f.name}`)
  if (outline.features.length === 0) lines.push('- (none found: read the plan and decide)')
  return lines.join('\n')
}

const FORMATS = [
  'Write exactly four files, in the folder `factory/`, and nothing else anywhere:',
  '',
  'factory/spec.md - the product in plain words: who it is for, what it does, what it does not do. Name every plan feature you keep, change or drop; give the reason for each drop.',
  '',
  'factory/features.md - 5 to 10 work orders, in build order, each in this format:',
  '  ## WO-1: <title>',
  '  Dependencies: zod@^4.1.0        (optional; package names with versions)',
  '  - S1 [new] <one scenario a non-programmer can check> (size: 10000 rows)   (the size clause is optional)',
  '  - S2 [keep] <a scenario kept from the plan>',
  '',
  'factory/target.md - the first line is `Target: web`, `Target: electron` or `Target: api` (exactly one), then the reasons and what the target needs. A desktop app is usually electron.',
  '',
  'factory/changes.md - free text under `## Changes`, `## Gaps` and `## Risks`, then:',
  '  ## Questions',
  '  ### Q1: <question>',
  '  Recommended: <answer>',
  '  Options: <a> | <b>              (optional)',
  '  Why: <text>                     (optional)',
  '  Estimate: 400 turns             (anywhere in the file; or a dollar range such as $12-$20 in API mode)',
  'Ask only what you cannot decide conservatively yourself, and always give a recommended answer.',
  'Improve the plan; do not reinvent it. Every feature of the plan is kept, changed or dropped on purpose, and named.'
].join('\n')

function promptOf(app: FactoryApp, planText: string, outline: PlanOutline): string {
  const profiles = BUILT_IN_PROFILES.map((p) => `- ${p.name}: ${p.summary}`).join('\n')
  const budget =
    app.turnLimit !== undefined ? `The whole app has a budget of ${app.turnLimit} model turns.` : `The whole app has a budget of ${(app.limitCents / 100).toFixed(2)} dollars.`
  const target = app.target === 'auto' ? 'The target is open: choose it.' : `The owner chose the target "${app.target}": write it in target.md.`
  return buildPrompt({
    task: [
      `Shape the app "${app.name}" from the owner's plan.`,
      FORMATS,
      `The targets Foreman can build:\n${profiles}`,
      target,
      budget + ' Give an Estimate for the whole build that fits inside it, or say in changes.md that it does not.',
      'Finish with a short message that says which choices you made without asking.'
    ].join('\n\n'),
    data: [
      { label: 'plan.md', text: planText },
      { label: 'outline', text: outlineBlock(outline) }
    ]
  })
}

/** The four files as written, read from the folder (a link or an oversize file is a problem, never followed). */
async function readOutputs(folder: string): Promise<{ files: Record<ShapeFileKey, string>; problems: string[] }> {
  const files = { spec: '', features: '', target: '', changes: '' }
  const problems: string[] = []
  // `factory/` itself, as it is after the run: the agent can have put a link in its place (the snapshot sees a folder that was
  // there before and is there after, not that it became a link), and an lstat of a file below a link goes through the link.
  const dir = await lstat(path.join(folder, DIR)).catch(() => undefined)
  if (!dir) return { files, problems: SHAPE_FILES.map((key) => `${DIR}/${key}.md was not written.`) }
  if (!dir.isDirectory()) return { files, problems: [`${DIR} is not a folder (a link is never followed).`] }
  for (const key of SHAPE_FILES) {
    const rel = `${DIR}/${key}.md`
    const full = path.join(folder, DIR, `${key}.md`)
    let s
    try {
      s = await lstat(full)
    } catch {
      problems.push(`${rel} was not written.`)
      continue
    }
    if (!s.isFile()) problems.push(`${rel} is not a plain file.`)
    else if (s.size > MAX_FILE_BYTES) problems.push(`${rel} is larger than ${MAX_FILE_BYTES / 1024} KB.`)
    else files[key] = await readFile(full, 'utf8')
  }
  return { files, problems }
}

export const shapeStation = (kit: StationKit): StationRunner =>
  async function shape(ctx: StationContext): Promise<StationResult> {
    const { app, signal } = ctx
    // An adopted repository shapes a request against its own rules, on a scratch copy of its base commit.
    if (app.source) return shapeRepo(kit, ctx)
    const folder = app.folder
    const planText = kit.planText(app.id)
    if (!planText.trim()) return fail('The app has no plan to shape.')
    const outline = planOutline(planText)

    // 1. Re-run safety: only Shape's own four outputs are deleted, and `factory/` itself must be a real folder.
    try {
      const dir = await lstat(path.join(folder, DIR)).catch(() => undefined)
      if (dir && !dir.isDirectory()) return fail('`factory` in the app folder is not a folder, so Shape cannot write there.')
      for (const rel of OUTPUTS) await rm(path.join(folder, rel), { force: true })
    } catch (err) {
      return fail(`Shape could not clear its earlier files: ${err instanceof Error ? err.message : String(err)}`)
    }
    const before = await snapshot(folder)

    // 2. The agent.
    const limits = STATION_LIMITS.shape
    const result = await kit.agent.run({
      station: 'shape',
      persona: PERSONAS.shape,
      prompt: promptOf(app, planText, outline),
      tools: 'write',
      model: FACTORY_MODELS.shape,
      maxTurns: limits.turns,
      box: { app, station: 'shape', timeoutMs: limits.minutes * 60_000, signal }
    })

    // 3. Scope: a new path outside the four files is removed and fails the station, a changed old one fails it too.
    const after = await snapshot(folder)
    const added = [...after.keys()].filter((p) => !before.has(p))
    const strays = outOfScope(
      added.filter((p) => after.get(p)?.kind !== 'dir'),
      OUTPUTS
    )
    const changed = [...before].filter(([p, e]) => e.kind === 'file' && after.get(p)?.sig !== e.sig).map(([p]) => p)
    for (const p of strays) await rm(path.join(folder, p), { force: true })
    // New folders left empty go too, deepest first (`factory/` stays: it is where the outputs belong).
    for (const p of added.filter((p) => after.get(p)?.kind === 'dir' && p !== DIR).sort((a, b) => b.length - a.length)) {
      await rmdir(path.join(folder, p)).catch(() => undefined)
    }
    if (strays.length || changed.length) {
      const parts = [
        ...(strays.length ? [`wrote outside its four files (removed: ${list(strays)})`] : []),
        ...(changed.length ? [`changed existing files (${list(changed)}), which Foreman cannot undo`] : [])
      ]
      return fail(`Shape ${parts.join(' and ')}. It may write only ${OUTPUTS.join(', ')}.`)
    }

    // The agent's own stop: nothing to parse when it never finished. A usage limit is no failure: the line pauses.
    if (result.stop === 'usage-limit') return { outcome: 'usage-limit', ...(result.resetsAt ? { resetsAt: result.resetsAt } : {}) }
    if (result.stop === 'aborted') return fail('Shape was stopped.')
    if (result.stop === 'timeout') return fail(`Shape ran out of time (${limits.minutes} minutes).`)
    if (result.stop === 'max-turns') return fail(`Shape used all ${limits.turns} turns without finishing.`)
    if (result.stop === 'error') return fail(`Shape failed: ${result.error ?? 'the agent reported an error.'}`)

    // 4. Parse: missing files, parse problems and a coverage miss are a fail.
    const read = await readOutputs(folder)
    if (read.problems.length) return fail(`Shape's output is incomplete: ${read.problems.join(' ')}`)
    const parsed = parseShape(read.files)
    const problems = [...parsed.problems]
    const orders: OrderSpec[] = parsed.features.orders.map((o) => ({
      title: o.title,
      scenarios: o.scenarios.slice(0, MAX_SCENARIOS).map(({ id, kind, text }) => ({ id, kind, text }))
    }))
    const coverage = planCoverage(outline, { spec: read.files.spec, changes: read.files.changes })
    problems.push(...coverageProblems(coverage))
    if (problems.length) return fail(`Shape's files have problems: ${[...new Set(problems)].slice(0, 8).join(' ')}`)

    // 5. Pass.
    const files = Object.fromEntries(SHAPE_FILES.map((k) => [k, kit.blobs.put(read.files[k])])) as Record<ShapeFileKey, string>
    const questions: FactoryQuestion[] = parsed.questions.questions.map(({ id, text, recommended, why }) => ({ id, text, recommended, ...(why ? { why } : {}) }))
    return {
      outcome: 'pass',
      orders,
      ...(parsed.target.target ? { target: parsed.target.target } : {}),
      app: {
        shape: {
          files,
          questions,
          ...(parsed.questions.estimate ? { estimate: parsed.questions.estimate } : {}),
          planCoverage: coverage
        }
      },
      ...(parsed.features.warnings.length ? { note: parsed.features.warnings.join(' ') } : {})
    }
  }
