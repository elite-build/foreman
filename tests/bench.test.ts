// The pure parts of evals/bench: which runs a round has, reading each agent's output, the marks' key, the tables and what may
// be published. Nothing here calls a model; `npm run bench` does, by hand.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentFor } from '../evals/bench/lib/agents.mjs'
import { joinMarks, lightTheme } from '../evals/bench/lib/design.mjs'
import { defaultRound, planJobs } from '../evals/bench/lib/jobs.mjs'
import { csv, passed, privateTraces, sanitize, scorecard, unfinished, updateReadme, type Round, type Run } from '../evals/bench/lib/results.mjs'

const CARDS = path.join(__dirname, '../evals/bench/cards')
const cards = Object.fromEntries(readdirSync(CARDS).map((id) => [id, JSON.parse(readFileSync(path.join(CARDS, id, 'card.json'), 'utf8'))]))

describe('cards', () => {
  it('have every file they name, and a key for what a person judges', () => {
    for (const [id, card] of Object.entries(cards)) {
      expect(card.id).toBe(id)
      for (const f of [...card.prompt, card.setup, card.change, card.tests].filter(Boolean)) expect(existsSync(path.join(CARDS, id, f)), `${id}: ${f}`).toBe(true)
      if (card.setupFrom) expect(cards[card.setupFrom].setup).toBeTruthy()
      if (card.judge && id !== 'review-clean') expect(existsSync(path.join(CARDS, id, 'key.md')), id).toBe(true)
    }
  })
})

describe('a card that takes a real change out', () => {
  it('takes its release notes out too, or the model could read the answer in CHANGELOG.md', () => {
    const setups = Object.values(cards).filter((c) => c.setup)
    expect(setups.length).toBeGreaterThan(0)
    for (const c of setups) expect(readFileSync(path.join(CARDS, c.id, c.setup), 'utf8'), c.id).toMatch(/^diff --git a\/CHANGELOG\.md/m)
  })
})

describe('planJobs', () => {
  const ids = (o: Parameters<typeof planJobs>[1]) => planJobs(cards, o).map((j) => j.id)

  it('gives both models every card, and builds each frontier plan with the same partner', () => {
    const jobs = ids({ model: 'new', against: 'old', role: 'frontier', partner: 'flash' })
    expect(jobs).toHaveLength(18)
    expect(jobs).toEqual(expect.arrayContaining(['fix-new-2', 'fix-old-2', 'plan-new-1', 'planned-build-new--flash', 'planned-build-old--flash']))
  })
  it('has the partner plan once for two flash models', () => {
    const jobs = ids({ model: 'new', against: 'old', role: 'flash', partner: 'big' })
    expect(jobs.filter((j) => j.startsWith('plan-'))).toEqual(['plan-big-1'])
    expect(jobs).toEqual(expect.arrayContaining(['planned-build-big--new', 'planned-build-big--old']))
  })
  it('brings the plan a build needs, and refuses a card or role that does not exist', () => {
    expect(ids({ model: 'm', role: 'frontier', partner: 'f', only: ['planned-build'] })).toEqual(['plan-m-1', 'planned-build-m--f'])
    expect(() => ids({ model: 'm', role: 'frontier', only: ['nope'] })).toThrow('No card called nope')
    expect(() => ids({ model: 'm', role: 'big' })).toThrow('--role')
  })
  it('names a round after its month', () => expect(defaultRound(new Date('2027-03-09T10:00:00Z'))).toBe('2027-03'))
})

describe('agents', () => {
  const stream = (...events: unknown[]) => events.map((e) => JSON.stringify(e)).join('\n')

  it('reads Claude Code: its side calls to Haiku are not the model under test', () => {
    const usage = { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 300, cacheCreationInputTokens: 40, costUSD: 1.5 }
    const out = agentFor('claude-opus-5-6').parse(stream(
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: {} }] } },
      { type: 'result', is_error: false, result: 'Done', modelUsage: { 'claude-opus-5-6': usage, 'claude-haiku-5-5': { ...usage, costUSD: 9 } } }), 'claude-opus-5-6', {})
    expect(out).toMatchObject({ ok: true, answer: 'Done', identity_ok: true, cost_usd: 1.5, tool_calls: 1, tokens: { input: 10, cache_write: 40, cache_read: 300, output: 20 } })
  })
  it('notices when another model answered, or nothing did', () => {
    const other = stream({ type: 'result', is_error: false, modelUsage: { 'claude-opus-5-5': { costUSD: 1 } } })
    expect(agentFor('claude-opus-5-6').parse(other, 'claude-opus-5-6', {}).identity_ok).toBe(false)
    expect(agentFor('claude-opus-5-6').parse('', 'claude-opus-5-6', {})).toMatchObject({ ok: false, identity_ok: false })
  })
  it('reads the Antigravity CLI: cost from tokens, searches counted, no price means an unknown cost', () => {
    const text = stream({ event: 'init', init: { model: 'gemini-x-high' } }, { event: 'step_update', step_update: { step_type: 'tool', state: 'DONE', tool_name: 'search_web' } },
      { event: 'result', result: { status: 'SUCCESS', response: 'Hi', usage: { input_tokens: 1e6, cache_read_tokens: 2e6, output_tokens: 1e5 } } })
    const gemini = agentFor('gemini-x-high')
    expect(gemini.parse(text, 'gemini-x-high', { note: 'n', 'gemini-x': { input: 3, output: 15, cacheRead: 0.15 } })).toMatchObject({ ok: true, identity_ok: true, cost_usd: 4.8, web_searches: 1 })
    expect(gemini.parse(text, 'gemini-x-high', {}).cost_usd).toBeNull()
  })
  it('says what to do about a provider it has no runner for', () => expect(() => agentFor('gpt-6.2')).toThrow('agents.mjs'))
})

describe('designs', () => {
  it('recolours the dark theme to light: tokens, their raw values and nearby dark neutrals', () => {
    const light = lightTheme(':root {\n --bg: #101010;\n --text: #f0f0f0;\n}\n@media (prefers-color-scheme: light) { :root { --bg: #ffffff; --text: #111111; } }')
    expect(light('--bg: #101010; color: #f0f0f0; background: #121212; border: #ff0000')).toBe('--bg: #ffffff; color: #111111; background: #ffffff; border: #ff0000')
  })

  const key = JSON.stringify({ session: 's', items: [{ id: 'a', run: 'r', direction: 'd1' }, { id: 'b', run: 'r', direction: 'd2' }], sets: [{ id: 'x', run: 'r', items: ['a', 'b'] }] })
  const marks = { session: 's', key_sha256: createHash('sha256').update(key).digest('hex'), directions: { a: { mark: 3 }, b: { mark: 0 } }, sets: { x: { distinct: 2, meets_brief: true } } }
  it('joins marks to the models only with the key they were made against, and only when complete', () => {
    expect(joinMarks(marks, key)).toEqual({ r: { session: 's', marks: { d1: 3, d2: 0 }, distinct: 2, meets_brief: true } })
    expect(() => joinMarks(marks, key + ' ')).toThrow('key has changed')
    expect(() => joinMarks({ ...marks, directions: { a: { mark: 3 } } }, key)).toThrow('1 design(s) have no mark')
  })
})

describe('results', () => {
  const run = (card: string, model: string, more: Partial<Run> = {}): Run => ({
    id: `${card}-${model}`, round: 'r', card, model, role: 'frontier', repeat: 1, harness: 'h', status: 'ok', wall_minutes: 2, cost_usd: 1,
    tokens: { input: 1e6, cache_write: 0, cache_read: 0, output: 0 }, tool_calls: 1, web_searches: 0, ...more
  })
  const round: Round = { id: '2027-01', date: '2027-01-01', title: 'A round.', snapshot: 'abc', models: [{ model: 'm', label: 'Model M', role: 'frontier' }, { model: 'f', label: 'Model F', role: 'flash' }] }
  const good = { grade: { passed: true, hidden_tests: '2/2' } }
  const runs = [
    run('fix', 'm', good), run('redesign', 'm', { design: { session: 's', marks: { d1: 4, d2: 3, d3: 2, d4: 1, d5: 0 }, distinct: 4, meets_brief: true } }),
    run('plan', 'm', { cost_usd: 2 }), run('planned-build', 'f', { ...good, role: 'flash', planner: 'm', cost_usd: 0.5 })
  ]

  it('fails a run that stopped, whatever its grade says', () => {
    expect(passed(run('fix', 'm', good))).toBe(true)
    expect(passed(run('fix', 'm', { ...good, status: 'timeout' }))).toBe(false)
    expect(passed(run('questions', 'm', { judged: { q1: true, q2: false } }))).toBe(false)
    expect(passed(run('plan', 'm'))).toBeUndefined()
    expect(passed(run('questions', 'm', { judged: { q1: true, q2: null } }))).toBeUndefined()
  })
  it('lists answers nobody judged and designs nobody marked', () => {
    expect(unfinished([run('questions', 'm', { judged: { q1: null } }), run('redesign', 'm'), ...runs])).toEqual(['questions-m: judge its answer', 'redesign-m: mark its designs'])
  })
  it('compares models on the cards each does alone, and adds a plan to the build made from it', () => {
    const text = scorecard(round, runs)
    expect(text).toContain('| Designs good enough | 2/5, average 2.0 |')
    expect(text).toContain('| Cost | $2.00 |')
    expect(text).toContain('| Model M | Model F | yes | $2.00 | $0.50 | $2.50 |')
  })
  it('marks totals that do not compare, and scores that are provisional', () => {
    const text = scorecard({ ...round, design_provisional: ['m'], design_note: 'Marked later.' }, [...runs, run('fix', 'f', good)])
    expect(text).toContain('| Cost | $2.00 | $1.00 † |')
    expect(text).toContain('average 2.0 *')
    expect(text).toContain('\\* Marked later.')
  })
  it('writes one CSV row per run', () => {
    const [head, first, ...rest] = csv(runs).trim().split('\n')
    expect(head.split(',')).toHaveLength(first.split(',').length)
    expect(rest).toHaveLength(3)
  })
  it('replaces only the generated part of the README, and the same way twice', () => {
    const readme = 'Mine\n<!-- scores:start (generated by `npm run bench -- report` in elite-build/foreman; do not edit) -->\nold\n<!-- scores:end -->\nAlso mine\n'
    const once = updateReadme(readme, [{ round, runs }])
    expect(once).toMatch(/^Mine\n[^]*Latest round: 2027-01[^]*Also mine\n$/)
    expect(once).not.toContain('\nold\n')
    expect(updateReadme(once, [{ round, runs }])).toBe(once)
    expect(() => updateReadme('No markers', [{ round, runs }])).toThrow('markers')
  })

  const dir = String.raw`C:\bench\rounds\r\runs\fix-m-1`
  const home = String.raw`C:\Users\sam`
  it('takes this computer out of an answer, however a path was written', () => {
    for (const p of [String.raw`C:\bench\rounds\r\runs\fix-m-1\repo\src\a.ts`, 'file:///C:/bench/rounds/r/runs/fix-m-1/repo/src/a.ts', '/c/bench/rounds/r/runs/fix-m-1/repo/src/a.ts']) {
      expect(sanitize(`see ${p}`, dir, home).replaceAll('\\', '/')).toBe('see src/a.ts')
    }
    expect(sanitize('C:/Users/sam/.npmrc', dir, home)).toBe('~/.npmrc')
  })
  it('finds what names a person, and not a word that only looks like their name', () => {
    expect(privateTraces('D=/c/Users/Sam/AppData', { home })).toHaveLength(1)
    expect(privateTraces('by sam@example.com', { home, email: 'Sam@example.com' })).toHaveLength(1)
    expect(privateTraces('branch sam/fix, /c/Users/samantha', { home })).toEqual([])
  })
})
