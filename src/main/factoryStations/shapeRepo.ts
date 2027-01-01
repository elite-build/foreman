// Shape for an adopted repository (docs/research/software-factory-adopt.md §2.4): the request, the repository's guides from the
// base commit and an outline of its tree go to the agent on a read-only scratch copy, where it may write only `.factory/shape/`.
// There is no target.md: the target is the repository.
import { lstat, mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { MAX_SCENARIOS, baselineSetting, type FactoryQuestion, type OrderSpec } from '../../shared/factory'
import { redId, type BaselineReport } from '../../shared/factoryBaseline'
import { outOfScope } from '../../shared/factoryPaths'
import type { RepoProfile } from '../../shared/factoryRepoProfile'
import { guideBlocks, guideRef, missingSentences, stopBlock, treeOutline } from '../../shared/factoryRepoText'
import { parseFeatures, parseQuestions } from '../../shared/factoryShape'
import { REQUEST_ARTIFACT, type StationContext, type StationResult } from '../factory'
import type { AppGit } from './appGit'
import { FACTORY_MODELS, type StationKit } from './kit'
import { repoProfileOf } from './profile'
import { PERSONAS, REPO_PERSONA, STATION_LIMITS, buildPrompt } from './prompts'
import { profileEnv } from './repoRun'
import { snapshot } from './shape'

const DIR = '.factory/shape'
const OUTPUTS = ['request.md', 'features.md', 'changes.md'].map((f) => `${DIR}/${f}`)
const MAX_FILE_BYTES = 256 * 1024

const fail = (reason: string): StationResult => ({ outcome: 'fail', reason })

/** The guides of the base commit, read by git (never the checkout). */
export async function repoRules(git: Pick<AppGit, 'readAt'>, profile: RepoProfile, commit: string): Promise<{ label: string; text: string }[]> {
  const refs = profile.guides?.files ?? []
  const texts = new Map<string, string | undefined>()
  for (const ref of refs) {
    const { file } = guideRef(ref)
    if (!texts.has(file)) texts.set(file, await git.readAt(commit, file))
  }
  return guideBlocks(refs, (file) => texts.get(file))
}

const TASK = [
  'Shape the owner’s request into work orders for this existing repository. The current folder is a read-only copy of its base branch:',
  'read what the request touches before you decide anything, and reuse what is there.',
  '',
  `Write exactly these files, and nothing else anywhere:`,
  `${DIR}/request.md - the request restated in the repository’s terms, naming what already exists that it extends.`,
  `${DIR}/features.md - the work orders in build order, each in this format:`,
  '  ## WO-1: <title>',
  '  Paths: src/a.ts, src/components/b/**, tests/**      (every file the order may change)',
  '  Release note: Added: <what a user notices>',
  '  Depends on: WO-1          (only when this order needs an earlier one merged)',
  '  Dependencies: zod@^4.1.0  (only when a new package is needed)',
  '  - S1 [new] <one scenario a non-programmer can check>',
  '  - S2 [keep] <behaviour that must not change>',
  `${DIR}/changes.md - gaps and risks, then, only if there are any, "## Questions" (### Q1: <question>, Recommended: <answer>), and "Estimate: <n> turns".`,
  'For each order, say in changes.md whether it extends something that already exists, and why not when it doesn’t.',
  'Quote every sentence of the request word for word in request.md or changes.md.',
  'Keep the number of orders as small as the request allows.'
].join('\n')

export async function shapeRepo(kit: StationKit, { app, signal, feedback }: StationContext): Promise<StationResult> {
  const commit = app.source?.baseCommit
  const request = kit.artifact?.(app.id, REQUEST_ARTIFACT)
  if (!commit) return fail('This app has no commit to read.')
  if (!request?.trim()) return fail('There is no request to shape.')
  const profile = repoProfileOf(app, kit.blobs.get)
  const git = kit.git(app)
  const paths = (await git.treeEntries(commit)).map((e) => e.path)
  const rules = await repoRules(git, profile, commit)
  const flaky = kit.records?.get<BaselineReport | null>(baselineSetting(app.id))?.flaky ?? []

  const scratch = await kit.scratch(app.id, 'shape')
  try {
    const dir = path.join(scratch.dir, 'tree')
    await git.exportTo(commit, dir)
    const home = path.join(scratch.dir, 'run')
    await mkdir(home, { recursive: true })
    await mkdir(path.join(dir, ...DIR.split('/')), { recursive: true })
    for (const rel of OUTPUTS) await rm(path.join(dir, rel), { force: true })
    const before = await snapshot(dir)

    const limits = STATION_LIMITS.shape
    const result = await kit.agent.run({
      station: 'shape',
      persona: PERSONAS.shape + REPO_PERSONA,
      prompt: buildPrompt({
        task: [TASK, feedback ? 'The owner sent an earlier shaping back; his note is below.' : ''].filter(Boolean).join('\n\n'),
        rules,
        data: [
          { label: 'request.md', text: request },
          ...(feedback ? [{ label: 'note', text: feedback }] : []),
          { label: 'protected.txt', text: ['Never changed:', ...profile.protected.never, '', 'Changed only when the order’s Paths name it:', ...profile.protected.with_approval].join('\n') },
          ...(flaky.length ? [{ label: 'flaky.txt', text: flaky.map(redId).join('\n') }] : []),
          { label: 'tree.txt', text: treeOutline(paths) }
        ]
      }),
      tools: 'write',
      model: FACTORY_MODELS.shape,
      maxTurns: limits.turns,
      box: { app, station: 'shape', folder: dir, env: profileEnv(profile, home), timeoutMs: limits.minutes * 60_000, signal }
    })

    if (result.stop === 'usage-limit') return { outcome: 'usage-limit', ...(result.resetsAt ? { resetsAt: result.resetsAt } : {}) }
    if (result.stop !== 'done') return fail(result.stop === 'error' ? `Shape failed: ${result.error ?? 'the agent reported an error.'}` : `Shape did not finish (${result.stop}).`)

    const after = await snapshot(dir)
    const written = [...after].filter(([p, e]) => e.kind !== 'dir' && before.get(p)?.sig !== e.sig).map(([p]) => p)
    const strays = outOfScope(written, OUTPUTS)
    if (strays.length) return fail(`Shape wrote outside ${DIR}: ${strays.slice(0, 5).join(', ')}. It may write only ${OUTPUTS.join(', ')}.`)

    const stop = stopBlock(result.finalText)
    if (stop) return { outcome: 'hold', reason: stop.why, reopenWhen: stop.ask }

    const files: string[] = []
    for (const rel of OUTPUTS) {
      const full = path.join(dir, rel)
      const s = await lstat(full).catch(() => undefined)
      if (!s?.isFile() || s.size > MAX_FILE_BYTES) return fail(`Shape did not write ${rel}, or it is over ${MAX_FILE_BYTES / 1024} KB.`)
      files.push(await readFile(full, 'utf8'))
    }
    const [restated, features, changes] = files

    const parsed = parseFeatures(features)
    const questions = parseQuestions(changes)
    const problems = [...parsed.problems, ...questions.problems]
    for (const o of parsed.orders) if (!o.paths?.length) problems.push(`WO-${o.seq} has no Paths line.`)
    for (const s of missingSentences(request, [restated, changes])) problems.push(`The request's sentence "${s.slice(0, 120)}" is named nowhere.`)
    if (problems.length) return fail(`Shape's files have problems: ${[...new Set(problems)].slice(0, 8).join(' ')}`)

    const orders: OrderSpec[] = parsed.orders.map((o) => ({
      title: o.title,
      scenarios: o.scenarios.slice(0, MAX_SCENARIOS).map(({ id, kind, text }) => ({ id, kind, text })),
      paths: o.paths,
      ...(o.releaseNote ? { releaseNote: o.releaseNote } : {}),
      ...(o.dependsOn ? { dependsOn: o.dependsOn } : {})
    }))
    const shape = {
      files: { spec: kit.blobs.put(restated), features: kit.blobs.put(features), target: kit.blobs.put(''), changes: kit.blobs.put(changes) },
      questions: questions.questions.map(({ id, text, recommended }): FactoryQuestion => ({ id, text, recommended })),
      ...(questions.estimate ? { estimate: questions.estimate } : {}),
      planCoverage: []
    }
    return { outcome: 'pass', orders, app: { shape } }
  } finally {
    await scratch.dispose()
  }
}
