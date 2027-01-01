// Spec for an adopted repository (docs/research/software-factory-adopt.md §2.5, D43 to D45, D55): from a fresh origin/<base>
// (P), it writes the order's spec, scenarios and pull request prose into `.factory/`, which git excludes. Foreman keeps them as
// blobs and deletes them, so the factory's records never enter the repository's history.
import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { MAX_TITLE, orderSpecProblems, type FactoryOrder, type OrderSpec } from '../../shared/factory'
import { REPO_PROFILE_PATH } from '../../shared/factoryRepoProfile'
import { parseFeatures, parseScenarios } from '../../shared/factoryShape'
import type { StationContext, StationResult } from '../factory'
import { treeRefusal } from '../factoryAdopt'
import { FACTORY_MODELS, type StationKit } from './kit'
import { changedProfile } from './profile'
import { PERSONAS, REPO_PERSONA, STATION_LIMITS, buildPrompt, type DataBlock } from './prompts'
import { agentEnd, removeRecords, repoOrder, restoreCheckout, rulesFor, type RepoOrder } from './repoOrder'

const MAX_FILE_BYTES = 256 * 1024
const PR_TITLE_MAX = 80

const specDir = (seq: number): string => `.factory/orders/${seq}`
const fail = (reason: string): StationResult => ({ outcome: 'fail', reason })

/** `pr.md`: the title, the summary, the Why, the release note lines and the paths the owner approves with the scenarios. */
export function parsePrProse(text: string): Pick<OrderSpec, 'summary' | 'why' | 'releaseNote' | 'paths'> & { title?: string; problems: string[] } {
  const found = new Map<string, string[]>()
  let key = ''
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(title|summary|why|release note|paths)\s*:\s*(.*)$/i.exec(line)
    if (m) {
      key = m[1].toLowerCase()
      found.set(key, [...(found.get(key) ?? []), m[2].trim()])
    } else if (key && line.trim() && /^\s{2,}/.test(line)) {
      const list = found.get(key) as string[]
      list[list.length - 1] = `${list.at(-1)} ${line.trim()}`.trim()
    }
  }
  const one = (k: string): string | undefined => found.get(k)?.join(' ').trim() || undefined
  const paths = (found.get('paths') ?? []).flatMap((v) => v.split(',')).map((p) => p.trim().replace(/^`+|`+$/g, '')).filter(Boolean)
  const problems: string[] = []
  const title = one('title')
  if (!title) problems.push('pr.md has no Title line.')
  else if (title.length > Math.min(PR_TITLE_MAX, MAX_TITLE)) problems.push(`The title is over ${PR_TITLE_MAX} characters.`)
  else if (title.endsWith('.')) problems.push('The title ends with a period.')
  if (!one('why')) problems.push('pr.md has no Why line.')
  if (!paths.length) problems.push('pr.md has no Paths line.')
  if (paths.some((p) => /^([/\\]|[A-Za-z]:)|(^|[/\\])\.\.([/\\]|$)|\s/.test(p))) problems.push('A path in pr.md is not a path inside the repository.')
  const releaseNote = (found.get('release note') ?? []).filter(Boolean)
  return {
    ...(title ? { title } : {}),
    ...(one('summary') ? { summary: one('summary') } : {}),
    ...(one('why') ? { why: one('why') } : {}),
    ...(releaseNote.length ? { releaseNote } : {}),
    paths,
    problems
  }
}

/** The work order that must merge before this one starts, when one hasn't (D43). */
function waitingFor(kit: StationKit, appId: string, order: FactoryOrder): number | undefined {
  const all = kit.orders?.(appId) ?? []
  for (const seq of order.spec.dependsOn ?? []) {
    const dep = all.find((o) => o.seq === seq)
    if (!dep) continue
    const merged = kit.events(appId, dep.id).some((e) => e.kind === 'ci-receipt' && typeof e.data.mergeSha === 'string')
    if (!merged) return seq
  }
  return undefined
}

async function readText(folder: string, rel: string): Promise<string | undefined> {
  const full = path.join(folder, ...rel.split('/'))
  const st = await lstat(full).catch(() => undefined)
  return st?.isFile() && st.size <= MAX_FILE_BYTES ? readFile(full, 'utf8') : undefined
}

function prompt(kit: StationKit, ctx: StationContext, order: FactoryOrder, rules: DataBlock[]): string {
  const { app } = ctx
  const seq = order.seq
  const dir = specDir(seq)
  const data: DataBlock[] = []
  for (const key of ['spec', 'changes'] as const) {
    const sha = app.shape?.files[key]
    const text = sha ? kit.blobs.get(sha) : undefined
    if (text) data.push({ label: key === 'spec' ? 'request.md' : 'changes.md', text })
  }
  data.push({ label: `work-order-${seq}`, text: [`Title: ${order.spec.title}`, ...(order.spec.paths ? [`Paths: ${order.spec.paths.join(', ')}`] : []), ...order.spec.scenarios.map((s) => `- ${s.id} [${s.kind}] ${s.text}`)].join('\n') })
  const features = app.shape ? kit.blobs.get(app.shape.files.features) : undefined
  const note = features ? parseFeatures(features).orders.find((o) => o.title === order.spec.title)?.releaseNote : undefined
  if (note) data.push({ label: 'release-note.txt', text: note.join('\n') })
  const answers = Object.entries(app.answers ?? {})
  if (answers.length) data.push({ label: 'answers', text: answers.map(([id, a]) => `${id}: ${a.text}`).join('\n') })
  if (ctx.feedback) data.push({ label: 'feedback', text: ctx.feedback })
  return buildPrompt({
    task: [
      `Write the specification of work order ${seq}, "${order.spec.title.replace(/[\r\n]+/g, ' ')}", for this repository. Read what it touches first.`,
      `Write exactly three files, and change nothing else: ${dir}/spec.md (what it delivers, in plain words), ${dir}/scenarios.md and ${dir}/pr.md.`,
      'In scenarios.md each scenario is one line: "- S1 [new] <what a person can do or see>" or [keep] for behaviour that must not change.',
      'pr.md has these lines, for the pull request: "Title: <the outcome, plain words, sentence case, under 80 characters, no period>", "Summary: <one to three sentences>", "Why: <one paragraph>", "Release note: Added: <what a user notices>" (one line each), "Paths: <every file or glob the order may change>".',
      'A protected file that exists already (an existing test, for instance) may be changed only when Paths names that file itself, not a glob.',
      'If the order needs a package the repository does not have, add "Dependencies: <name>@<range>" to spec.md.'
    ].join('\n'),
    rules,
    data
  })
}

export async function specRepo(kit: StationKit, ctx: StationContext, order: FactoryOrder): Promise<StationResult> {
  const { app } = ctx
  const source = app.source!
  const waits = waitingFor(kit, app.id, order)
  if (waits !== undefined) return { outcome: 'hold', reason: `Waits for: #${waits} to merge.`, reopenWhen: `Work order ${waits} is merged; then \`foreman factory ci-receipt ${app.name}/${waits}\` and \`foreman factory resume ${app.name}/${order.seq}\`.` }
  const r: RepoOrder = await repoOrder(kit, ctx, order, 'spec')
  try {
    const { git, profile } = r
    const env = source.account ? await kit.sourceEnv?.(source.account) : undefined
    const base = await git.fetchRef(source.url, source.base, env ?? {})
    const refused = treeRefusal(await git.treeEntries(base))
    if (refused) return { outcome: 'hold', reason: refused, reopenWhen: `${source.base} can be copied again.` }
    const changed = await changedProfile(git, base, source.profile!.fingerprint)
    if (changed !== undefined) {
      return {
        outcome: 'hold',
        reason: `The repository’s ${REPO_PROFILE_PATH} changed on ${source.base}; confirm it again.`,
        reopenWhen: `You confirm it (\`foreman factory profile ${app.name}\`), then \`foreman factory resume ${app.name}/${order.seq}\`.`,
        artifacts: [{ name: REPO_PROFILE_PATH, text: changed }]
      }
    }
    // Spec starts from P alone: an earlier try's uncommitted work isn't kept.
    kit.records?.put(`checkout:${app.id}`, null)
    await restoreCheckout(kit, app.id, git, order, base)
    await removeRecords(app.folder)
    const limits = STATION_LIMITS.spec
    const run = await kit.agent.run({
      station: 'spec',
      persona: PERSONAS.spec + REPO_PERSONA,
      prompt: prompt(kit, ctx, order, await rulesFor(r, base)),
      tools: 'write',
      model: FACTORY_MODELS.spec,
      maxTurns: limits.turns,
      box: { app, order, station: 'spec', env: r.env, timeoutMs: limits.minutes * 60_000, signal: ctx.signal }
    })
    // Everything it may write is excluded from git, so anything git sees is a stray (D18).
    const strays = (await git.status()).map((e) => e.path)
    const moved = (await git.head()) !== base
    if (strays.length || moved) {
      kit.records?.put(`checkout:${app.id}`, null)
      return fail(`Spec ${moved ? 'committed to the checkout' : `wrote outside its files (${strays.slice(0, 8).join(', ')})`}; only ${specDir(order.seq)}/ may change.`)
    }
    const ended = agentEnd('Spec', run)
    if (ended) return ended
    const [specText, scenariosText, prText] = await Promise.all(['spec.md', 'scenarios.md', 'pr.md'].map((f) => readText(app.folder, `${specDir(order.seq)}/${f}`)))
    if (!specText?.trim() || !scenariosText || !prText) return fail('Spec did not write spec.md, scenarios.md and pr.md.')
    const scenarios = parseScenarios(scenariosText)
    const prose = parsePrProse(prText)
    const problems = [...scenarios.problems, ...prose.problems]
    const spec: OrderSpec = {
      title: prose.title ?? order.spec.title,
      scenarios: scenarios.scenarios.map(({ id, kind, text }) => ({ id, kind, text })),
      paths: prose.paths,
      ...(prose.summary ? { summary: prose.summary } : {}),
      ...(prose.why ? { why: prose.why } : {}),
      ...(prose.releaseNote ? { releaseNote: prose.releaseNote } : {}),
      ...(order.spec.dependsOn ? { dependsOn: order.spec.dependsOn } : {})
    }
    if (!problems.length) problems.push(...orderSpecProblems(spec))
    if (profile.pr?.release_note === 'required' && !spec.releaseNote) problems.push('pr.md has no Release note line.')
    if (problems.length) return fail(`Spec's files have problems: ${problems.slice(0, 6).join(' ')}`)
    const dependencies = [...specText.matchAll(/^\s*dependenc(?:y|ies)\s*:\s*(.+)$/gim)].flatMap((m) => m[1].split(/[,;]/)).map((d) => d.trim().replace(/^`|`$/g, '')).filter((d) => d && !/^none\.?$/i.test(d))
    const files = Object.fromEntries(Object.entries({ 'spec.md': specText, 'scenarios.md': scenariosText, 'pr.md': prText }).map(([f, t]) => [`${specDir(order.seq)}/${f}`, kit.blobs.put(t)]))
    await removeRecords(app.folder)
    await git.setOrderRef(order.seq, base)
    return { outcome: 'pass', commit: base, spec, order: { files, dependencies, packetCommit: base } }
  } finally {
    await r.scratch.dispose()
  }
}
