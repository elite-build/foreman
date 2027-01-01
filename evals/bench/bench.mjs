#!/usr/bin/env node
// `npm run bench`: run a model on the frozen cards, grade it, mark its designs and publish the round. See evals/bench/README.md.
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { agentFor, agentVersion, runAgent } from './lib/agents.mjs'
import { buildSheet, designGates, importMarks, serve } from './lib/design.mjs'
import { gradeCode } from './lib/grade.mjs'
import { defaultRound, planJobs } from './lib/jobs.mjs'
import { passed, publish, readRuns, report, unfinished } from './lib/results.mjs'
import { BENCH, checkout, CONFIG, EVAL_REPO, git, loadCards, prepareBase, promptOf, readJson, removeCheckout, roundDir, setup, writeJson } from './lib/work.mjs'

const HELP = `npm run bench -- --model <id> --role frontier|flash [--against <id>] [--partner <id>]
                 [--round <name>] [--cards <id,…>] [--parallel <n>] [--dry-run]
npm run bench -- setup [--prove]        get the snapshot ready; --prove checks the graders on it
npm run bench -- status [--round …]     what has run and what still needs you
npm run bench -- sheet [--round …]      build and open the blind marking sheet
npm run bench -- marks <file> [--round …]
npm run bench -- publish [--round …]    copy the round into the foreman-eval clone and update its README
npm run bench -- report                 rebuild foreman-eval's tables from its run records`

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: { model: { type: 'string' }, role: { type: 'string' }, against: { type: 'string' }, partner: { type: 'string' }, round: { type: 'string' }, cards: { type: 'string' },
    parallel: { type: 'string', default: '2' }, 'dry-run': { type: 'boolean' }, prove: { type: 'boolean' }, help: { type: 'boolean' } }
})
const command = positionals[0] ?? (opt.model ? 'run' : 'help')
const round = opt.round ?? defaultRound()
if (!/^[\w.-]+$/.test(round)) throw new Error('A round name has letters, digits, dots and hyphens only.')
const cards = loadCards()

/** A run is what happened when one model did one card once. */
async function runJob(job) {
  const dir = roundDir(round, 'runs', job.id)
  if (fs.existsSync(path.join(dir, 'run.json'))) return console.log(`skip   ${job.id} (already run)`)
  const card = cards[job.card]
  const agent = agentFor(job.model)
  const repo = path.join(dir, 'repo')
  if (fs.existsSync(repo)) removeCheckout(repo)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(path.join(dir, 'out'), { recursive: true })
  const base = prepareBase(cards, card)
  checkout(base, repo)
  const change = card.change && path.join(card.dir, card.change)
  if (change) git(repo, ['apply', change])
  const before = git(repo, ['diff', 'HEAD'])
  const plan = job.planner && fs.readFileSync(roundDir(round, 'runs', job.planRun, 'plan.md'), 'utf8')
  const prompt = promptOf(card).replaceAll('OUTDIR', path.join(dir, 'out').replaceAll('\\', '/')) + (plan ?? '') + '\n\n' + fs.readFileSync(path.join(BENCH, 'no-web.md'), 'utf8')
  fs.writeFileSync(path.join(dir, 'prompt.md'), prompt)
  console.log(`start  ${job.id}`)
  try {
    const ran = await runAgent(agent, { card, model: job.model, dir, repo, prompt })
    const { ok, answer, ...measured } = agent.parse(fs.readFileSync(path.join(dir, 'stream.jsonl'), 'utf8'), job.model, CONFIG.prices)
    git(repo, ['add', '-A'])
    const diff = git(repo, ['diff', '--cached', '--binary', 'HEAD'])
    fs.writeFileSync(path.join(dir, 'diff.patch'), diff)
    fs.writeFileSync(path.join(dir, 'answer.md'), answer + '\n')
    // The builder isn't told who wrote the plan it gets.
    if (card.kind === 'plan') fs.writeFileSync(path.join(dir, 'plan.md'), answer.replace(/claude|opus|sonnet|haiku|anthropic|gemini|neon|helium|google|gpt|openai/gi, '[model]'))
    const status = ran.timed_out ? 'timeout' : !ok ? 'error' : !measured.identity_ok ? 'wrong model' : 'ok'
    const run = {
      schema: 1, id: job.id, card: job.card, model: job.model, role: job.role, ...(job.planner ? { planner: job.planner } : {}), repeat: job.repeat,
      harness: agentVersion(agent), status, wall_minutes: ran.wall_minutes, ...measured, ...(change ? { change: card.change } : {}),
      changed_files: diff.toString('utf8').split('\n').filter((l) => l.startsWith('diff --git')).length,
      ...(card.readOnly ? { edited_when_read_only: !sameChange(before, diff) } : {})
    }
    if (card.tests && status === 'ok') run.grade = await gradeCode(card, base, path.join(dir, 'diff.patch'), path.join(dir, 'grade'))
    if (card.kind === 'design') run.gates = designGates(path.join(dir, 'out'))
    if (card.judge) run.judged = Object.fromEntries(Object.keys(card.judge).map((k) => [k, null]))
    writeJson(path.join(dir, 'run.json'), run)
    const result = status !== 'ok' ? status.toUpperCase() : run.grade ? (run.grade.passed ? 'passed' : `FAILED ${JSON.stringify(run.grade)}`) : 'done'
    console.log(`finish ${job.id}: ${result}, ${run.cost_usd === null ? 'cost unknown' : '$' + run.cost_usd.toFixed(2)}, ${run.wall_minutes} min`)
  } finally {
    removeCheckout(repo)
  }
}
const sameChange = (a, b) => a.toString('utf8').replace(/^index .*$/gm, '') === b.toString('utf8').replace(/^index .*$/gm, '')

async function inParallel(jobs, n) {
  const queue = [...jobs]
  const failed = []
  await Promise.all(Array.from({ length: n }, async () => {
    for (let job; (job = queue.shift()); ) await runJob(job).catch((e) => { failed.push(job.id); console.error(`FAILED ${job.id}: ${e.message}`) })
  }))
  return failed
}

async function run() {
  const jobs = planJobs(cards, { model: opt.model, role: opt.role, against: opt.against, partner: opt.partner ?? CONFIG.partner[opt.role], only: opt.cards?.split(',') })
  const models = [...new Map(jobs.map((j) => [j.model, { model: j.model, role: j.role }])).values()]
  const most = jobs.reduce((a, j) => a + cards[j.card].budgetUsd, 0)
  console.log(`Round ${round}: ${jobs.length} ${jobs.length === 1 ? 'run' : 'runs'}. The cards' own limits add up to $${most}; runs so far have cost about a quarter of them.`)
  for (const j of jobs) console.log(`  ${j.id}`)
  if (opt['dry-run']) return
  const parallel = Number(opt.parallel)
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > 4) throw new Error('--parallel is 1 to 4.')
  for (const m of models) console.log(`${m.model}: ${agentVersion(agentFor(m.model))}`)
  setup()
  // Bases are made once, before runs that share them start together.
  for (const j of jobs) prepareBase(cards, cards[j.card])
  const file = roundDir(round, 'round.json')
  const old = fs.existsSync(file) ? readJson(file) : { id: round, date: new Date().toISOString().slice(0, 10), title: `${opt.model}${opt.against ? ` against ${opt.against}` : ''}.`, snapshot: CONFIG.snapshot, models: [], notes: [] }
  const known = new Set(old.models.map((m) => m.model))
  writeJson(file, { ...old, bench_commit: git(BENCH, ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), models: [...old.models, ...models.filter((m) => !known.has(m.model)).map((m) => ({ ...m, label: m.model }))] })
  const failed = [...await inParallel(jobs.filter((j) => !j.planner), parallel), ...await inParallel(jobs.filter((j) => j.planner), parallel)]
  if (failed.length) { process.exitCode = 1; console.error(`\nDidn't finish: ${failed.join(', ')}. The same command runs only these again.`) }
  status()
}

function status() {
  const runs = readRuns(round)
  console.log(`\nRound ${round}: ${runs.length} ${runs.length === 1 ? 'run' : 'runs'} in ${roundDir(round)}`)
  for (const r of runs) console.log(`  ${r.id}: ${r.status === 'ok' ? ({ true: 'passed', false: 'not passed', undefined: 'done' })[passed(r)] : r.status}`)
  const left = unfinished(runs)
  if (!left.length) return console.log(runs.length ? 'Nothing left for you: publish it when you like.' : '')
  console.log(`\nNeeds you:\n  ${left.join('\n  ')}`)
  console.log('To judge an answer, read answer.md beside run.json against the card\'s key.md, and set each null under "judged" in run.json to true or false.\nTo mark designs: npm run bench -- sheet')
}

/** Every grader must fail on the code as the model gets it and pass with the real change put back. */
async function prove() {
  let wrong = 0
  await Promise.all(Object.values(cards).filter((c) => c.tests && c.setup).map(async (card) => {
    const out = roundDir('proof', card.id)
    fs.mkdirSync(out, { recursive: true })
    const empty = path.join(out, 'empty.patch')
    fs.writeFileSync(empty, '')
    const base = prepareBase(cards, card)
    for (const [name, patch, want] of [['before', empty, false], ['after', path.join(card.dir, card.setup), true]]) {
      const grade = await gradeCode(card, base, patch, path.join(out, `${name}-grade`, name))
      if (grade.passed !== want) wrong++
      console.log(`${card.id}, ${name} the real change: ${JSON.stringify(grade)} ${grade.passed === want ? 'as it should be' : 'WRONG'}`)
    }
  }))
  if (wrong) process.exitCode = 1
}

const commands = {
  run,
  status,
  setup: async () => { setup(); for (const c of Object.values(cards)) prepareBase(cards, c); if (opt.prove) await prove(); else console.log('Ready.') },
  sheet: async () => {
    const runs = readRuns(round).filter((r) => r.card === 'redesign' && r.status === 'ok').map((r) => r.id)
    const packet = await buildSheet(round, runs)
    const port = await serve(path.resolve(packet), Number(process.env.FOREMAN_PORT) || 0)
    console.log(`Mark the designs at http://127.0.0.1:${port}/ (Ctrl+C stops it; your marks stay in the browser until you download them).\nThen: npm run bench -- marks <the downloaded file> --round ${round}`)
  },
  marks: () => {
    if (!positionals[1]) throw new Error('Which file? npm run bench -- marks <file>')
    for (const [run, d] of Object.entries(importMarks(round, path.resolve(process.env.INIT_CWD ?? '.', positionals[1])))) console.log(`${run}: ${Object.values(d.marks).join(' ')}`)
  },
  publish: () => console.log(`Copied to ${publish(round)}. Look it over, then commit and push ${EVAL_REPO} yourself.`),
  report: () => console.log(`Rebuilt: ${report().join(', ')}`),
  help: () => console.log(HELP)
}
if (opt.help || !commands[command]) { console.log(HELP); if (!opt.help) process.exitCode = 1 } else {
  try { await commands[command]() } catch (e) { console.error(e.message); process.exitCode = 1 }
}
