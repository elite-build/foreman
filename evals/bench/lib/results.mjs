// What a round publishes to foreman-eval, and the tables generated from it. Pure functions apart from publish() and report().
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EVAL_REPO, loadCards, readJson, roundDir, writeJson } from './work.mjs'

/** Cards one model does alone: the ones whose cost, tokens and time are added up to compare models. */
export const SOLO = ['fix', 'build', 'redesign', 'review-bug', 'review-clean', 'questions']
const GOOD_ENOUGH = 3

// ---- keeping this computer out of what is published ----

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Matches a folder however a tool wrote it: C:\a\b, C:\\a\\b, C:/a/b, /c/a/b or file:///C:/a/b. */
function folderPattern(dir) {
  const [first, ...rest] = dir.split(/[\\/]+/)
  const drive = first.match(/^([a-z]):$/i)?.[1]
  const start = drive ? `(?:file:/{2,3})?(?:${drive}:|/${drive}(?=[\\\\/]))` : `(?:file://)?${escape(first)}`
  return [start, ...rest.filter(Boolean).map(escape)].join('[\\\\/]+')
}
export function sanitize(text, runDir, home = os.homedir()) {
  return text
    .replace(new RegExp(folderPattern(path.join(runDir, 'repo')) + '[\\\\/]+', 'gi'), '')
    .replace(new RegExp(folderPattern(runDir), 'gi'), '<run>')
    .replace(new RegExp(folderPattern(home), 'gi'), '~')
}
/** Traces of the person or computer that made a file: reasons not to publish it. */
export function privateTraces(text, { home = os.homedir(), email } = {}) {
  const user = escape(path.basename(home))
  return [
    ...(new RegExp(`(?:Users|home)[\\\\/]+${user}\\b`, 'i').test(text) ? ['a path in the home folder'] : []),
    ...(email && text.toLowerCase().includes(email.toLowerCase()) ? ['your email address'] : [])
  ]
}

// ---- scores ----

const values = (o) => Object.values(o ?? {})
export const goodEnough = (run) => values(run.design?.marks).filter((m) => m >= GOOD_ENOUGH).length
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length

/** true or false for a card that passes or fails; undefined for a plan (its build decides), a design (it has marks) and an answer nobody has judged. */
export function passed(run) {
  if (run.status !== 'ok') return false
  if (run.grade) return run.grade.passed
  if (run.judged && !values(run.judged).includes(null)) return values(run.judged).every(Boolean)
  return undefined
}
const allTokens = (run) => values(run.tokens).reduce((a, b) => a + b, 0)
const sum = (runs, f) => runs.reduce((a, r) => a + (f(r) ?? 0), 0)

const COLUMNS = {
  round: (r) => r.round, run: (r) => r.id, card: (r) => r.card, model: (r) => r.model, role: (r) => r.role, planner: (r) => r.planner, repeat: (r) => r.repeat,
  harness: (r) => r.harness, status: (r) => r.status, passed: (r) => passed(r), hidden_tests: (r) => r.grade?.hidden_tests, strict_tests: (r) => r.grade?.strict_tests,
  typecheck: (r) => r.grade?.typecheck, ui_checks: (r) => r.grade?.ui_checks, judged: (r) => Object.entries(r.judged ?? {}).map(([k, v]) => `${k}=${v ? 'yes' : 'no'}`).join(' '),
  design_marks: (r) => values(r.design?.marks).join(' '), design_good_enough: (r) => (r.design ? goodEnough(r) : undefined), design_distinct: (r) => r.design?.distinct,
  cost_usd: (r) => r.cost_usd, input_tokens: (r) => r.tokens.input, cache_write_tokens: (r) => r.tokens.cache_write, cache_read_tokens: (r) => r.tokens.cache_read,
  output_tokens: (r) => r.tokens.output, wall_minutes: (r) => r.wall_minutes, tool_calls: (r) => r.tool_calls, web_searches: (r) => r.web_searches
}
const cell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s }
export const csv = (runs) => [Object.keys(COLUMNS).join(','), ...runs.map((r) => values(COLUMNS).map((f) => cell(f(r))).join(','))].join('\n') + '\n'

const table = (head, rows) => [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n')
const money = (v) => `$${v.toFixed(2)}`
const millions = (v) => `${(v / 1e6).toFixed(1)}M`
const mark = (v) => (v === undefined ? '–' : v ? 'yes' : '**no**')

/** The tables for one round, as Markdown. `heading` is the level its sections start at. */
export function scorecard(round, runs, heading = '##') {
  const label = (model) => round.models.find((m) => m.model === model)?.label ?? model
  const solo = Object.fromEntries(round.models.map(({ model }) => [model, runs.filter((r) => r.model === model && SOLO.includes(r.card))]))
  const full = Math.max(...values(solo).map((r) => r.length))
  const models = round.models.filter(({ model }) => solo[model].length)
  const of = (model, card) => solo[model].filter((r) => r.card === card)
  const score = (model, card) => { const r = of(model, card); return r.length ? `${r.filter(passed).length}/${r.length}` : '–' }
  const judged = (model, card, key) => mark(of(model, card)[0]?.judged?.[key])
  const provisional = new Set(round.design_provisional ?? [])
  const design = (model) => {
    const r = of(model, 'redesign')[0]
    return r?.design ? `${goodEnough(r)}/5, average ${mean(values(r.design.marks)).toFixed(1)}${provisional.has(model) ? ' *' : ''}` : r ? 'not marked' : '–'
  }
  const row = (name, f) => [name, ...models.map(({ model }) => f(model))]
  const total = (model, f, show) => show(sum(solo[model], f)) + (solo[model].length < full ? ' †' : '')
  const out = [table(['', ...models.map((m) => `${m.label} (${m.role})`)], [
    row('Bug fix passed', (m) => score(m, 'fix')),
    row('Feature passed', (m) => score(m, 'build')),
    row('Found the planted bug', (m) => judged(m, 'review-bug', 'found_bug')),
    row('Knew what it breaks', (m) => judged(m, 'review-bug', 'knew_effect')),
    row('No false alarm on a clean change', (m) => judged(m, 'review-clean', 'no_false_alarm')),
    row('Questions right', (m) => { const j = of(m, 'questions')[0]?.judged; return j ? `${values(j).filter(Boolean).length}/${values(j).length}` : '–' }),
    row('Designs good enough', design),
    row('Cost', (m) => (solo[m].some((r) => r.cost_usd === null) ? 'unknown' : total(m, (r) => r.cost_usd, money))),
    row('Tokens, with cache reads', (m) => total(m, allTokens, millions)),
    row('Time', (m) => total(m, (r) => r.wall_minutes, (v) => `${Math.round(v)} min`))
  ])]
  if (models.some(({ model }) => solo[model].length < full)) out.push('† Ran fewer of these cards than the others, so the totals don\'t compare.')
  if (provisional.size) out.push(`\\* ${round.design_note}`)
  const pairs = runs.filter((r) => r.card === 'planned-build').map((build) => ({ build, plan: runs.find((r) => r.card === 'plan' && r.model === build.planner) }))
  if (pairs.length) {
    // Added up as shown, in whole cents, so each row's total is the sum of its parts.
    const cents = (run) => Math.round((run?.cost_usd ?? 0) * 100) / 100
    const cost = ({ plan, build }) => cents(plan) + cents(build)
    out.push(`${heading} Plan, then build`, 'One model writes a plan for the feature; another builds it from that plan alone.',
      table(['Plan', 'Build', 'Passed', 'Plan cost', 'Build cost', 'Total'], pairs.sort((a, b) => cost(a) - cost(b)).map((p) =>
        [label(p.build.planner), label(p.build.model), mark(passed(p.build)), money(p.plan?.cost_usd ?? 0), money(p.build.cost_usd ?? 0), money(cost(p))])))
  }
  if (round.notes?.length) out.push(`${heading} Notes on this round`, round.notes.map((n) => `- ${n}`).join('\n'))
  return out.join('\n\n')
}

const START = '<!-- scores:start (generated by `npm run bench -- report` in elite-build/foreman; do not edit) -->'
const END = '<!-- scores:end -->'
/** Replace the generated part of the README, leaving everything else as it was written. */
export function updateReadme(readme, rounds) {
  const a = readme.indexOf(START), b = readme.indexOf(END)
  if (a < 0 || b < a) throw new Error('README.md has lost its scores:start and scores:end markers.')
  const [latest, ...older] = rounds
  const body = [`## Latest round: ${latest.round.id}`, `${latest.round.title} Snapshot \`${latest.round.snapshot}\`. [Every run](results/${latest.round.id}/runs) · [scores.csv](results/${latest.round.id}/scores.csv)`,
    scorecard(latest.round, latest.runs, '###'), ...(older.length ? ['## Earlier rounds', older.map(({ round }) => `- [${round.id}](results/${round.id}/scorecard.md): ${round.title}`).join('\n')] : [])].join('\n\n')
  return `${readme.slice(0, a)}${START}\n\n${body}\n\n${readme.slice(b)}`
}

/** Regenerate every table in foreman-eval from the run records, which are the only source. */
export function report(repo = EVAL_REPO) {
  const root = path.join(repo, 'results')
  const order = Object.keys(loadCards())
  const rounds = fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, 'round.json'))).map((d) => {
    const dir = path.join(root, d)
    const runs = fs.readdirSync(path.join(dir, 'runs')).map((id) => readJson(path.join(dir, 'runs', id, 'result.json')))
    return { dir, round: readJson(path.join(dir, 'round.json')), runs: runs.sort((a, b) => order.indexOf(a.card) - order.indexOf(b.card) || a.id.localeCompare(b.id)) }
  }).sort((a, b) => b.round.date.localeCompare(a.round.date))
  if (!rounds.length) throw new Error(`No rounds in ${root}.`)
  for (const { dir, round, runs } of rounds) {
    fs.writeFileSync(path.join(dir, 'scores.csv'), csv(runs))
    fs.writeFileSync(path.join(dir, 'scorecard.md'), `# ${round.id}\n\n${round.title}\n\n${scorecard(round, runs)}\n`)
  }
  const readme = path.join(repo, 'README.md')
  fs.writeFileSync(readme, updateReadme(fs.readFileSync(readme, 'utf8'), rounds))
  return rounds.map((r) => r.round.id)
}

// ---- publishing ----

const TEXT = /\.(json|md|patch|html|csv)$/
/** Every file under `dir` that says who or what computer made it. */
export function scan(dir, who) {
  return fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => TEXT.test(f)).flatMap((f) =>
    privateTraces(fs.readFileSync(path.join(dir, f), 'utf8'), who).map((why) => `${f}: ${why}`))
}

/** Runs that still need a person: an answer to judge, or designs to mark. */
export function unfinished(runs) {
  return runs.filter((r) => r.status === 'ok').flatMap((r) => [
    ...(r.judged && values(r.judged).includes(null) ? [`${r.id}: judge its answer`] : []),
    ...(r.card === 'redesign' && !r.design ? [`${r.id}: mark its designs`] : [])
  ])
}

export function readRuns(round) {
  const dir = roundDir(round, 'runs')
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((id) => fs.existsSync(path.join(dir, id, 'run.json'))).map((id) => readJson(path.join(dir, id, 'run.json')))
}

/** Copy a finished round into the foreman-eval clone. Raw transcripts, logs and the checkouts stay on this computer. */
export function publish(round) {
  const runs = readRuns(round)
  const left = unfinished(runs)
  if (!runs.length) throw new Error(`Round ${round} has no runs.`)
  if (left.length) throw new Error(`Not finished:\n  ${left.join('\n  ')}`)
  const dest = path.join(EVAL_REPO, 'results', round)
  const staged = roundDir(round, 'publish')
  fs.rmSync(staged, { recursive: true, force: true })
  for (const run of runs) {
    const src = roundDir(round, 'runs', run.id)
    const out = path.join(staged, 'runs', run.id)
    const clean = (f) => sanitize(fs.readFileSync(f, 'utf8'), src)
    writeJson(path.join(out, 'result.json'), { ...run, round })
    fs.writeFileSync(path.join(out, 'answer.md'), clean(path.join(src, 'answer.md')))
    // A patch is kept byte for byte, so it still applies; the scan below stops one that names this computer.
    if (!run.change && fs.statSync(path.join(src, 'diff.patch')).size) fs.copyFileSync(path.join(src, 'diff.patch'), path.join(out, 'diff.patch'))
    if (run.design) {
      const key = readJson(roundDir(round, 'keys', `${run.design.session}.json`))
      fs.mkdirSync(path.join(out, 'designs'))
      for (const item of key.items.filter((i) => i.run === run.id)) {
        fs.copyFileSync(path.join(src, 'out', `${item.direction}.html`), path.join(out, 'designs', `${item.direction}.html`))
        for (const w of [1440, 900]) fs.copyFileSync(roundDir(round, 'sheets', run.design.session, 'items', item.id, `${w}.png`), path.join(out, 'designs', `${item.direction}-${w}.png`))
      }
    }
  }
  for (const kind of ['marks', 'keys']) if (fs.existsSync(roundDir(round, kind))) fs.cpSync(roundDir(round, kind), path.join(staged, 'marking', kind), { recursive: true })
  fs.copyFileSync(roundDir(round, 'round.json'), path.join(staged, 'round.json'))
  let email
  try { email = execFileSync('git', ['config', 'user.email'], { encoding: 'utf8' }).trim() } catch {}
  const found = scan(staged, { email })
  if (found.length) throw new Error(`Not published, because these files name you or this computer (in ${staged}):\n  ${found.join('\n  ')}`)
  fs.rmSync(dest, { recursive: true, force: true })
  fs.cpSync(staged, dest, { recursive: true })
  report()
  return dest
}
