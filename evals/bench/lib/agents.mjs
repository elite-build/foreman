// How each agent's command line is started with the same limits, and how its output becomes the same numbers.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const lines = (text) => text.split(/\r?\n/).filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } })

const claude = {
  command: () => process.env.FOREMAN_BENCH_CLAUDE || 'claude',
  args: (card, model) => ['-p', '--model', model, '--effort', 'high', '--setting-sources', '', '--strict-mcp-config', '--settings', '{"advisorModel":"off"}',
    '--tools', card.tools, '--permission-mode', 'bypassPermissions', '--max-budget-usd', String(card.budgetUsd), '--output-format', 'stream-json', '--verbose'],
  env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
  stdin: true,
  parse(text, model) {
    const events = lines(text)
    const result = events.filter((e) => e.type === 'result').pop()
    // Claude Code uses a small Haiku on the side (titles and the like): not the model under test.
    const usage = Object.entries(result?.modelUsage ?? {}).filter(([m]) => m.startsWith(model) || !m.includes('haiku'))
    const sum = (key) => usage.reduce((a, [, v]) => a + (v[key] ?? 0), 0)
    const calls = events.flatMap((e) => (e.type === 'assistant' ? e.message?.content ?? [] : [])).filter((c) => c.type === 'tool_use')
    return {
      ok: result?.is_error === false,
      answer: result?.result ?? '',
      identity_ok: usage.length > 0 && usage.every(([m]) => m.startsWith(model)),
      cost_usd: Number(sum('costUSD').toFixed(4)),
      cost_basis: 'reported by Claude Code (list price)',
      tokens: { input: sum('inputTokens'), cache_write: sum('cacheCreationInputTokens'), cache_read: sum('cacheReadInputTokens'), output: sum('outputTokens') },
      tool_calls: calls.length,
      web_searches: calls.filter((c) => /^Web/.test(c.name)).length
    }
  }
}

const gemini = {
  command: () => process.env.FOREMAN_BENCH_AGY || (process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe') : 'agy'),
  // Read-only cards can't write files, and the plan card can't run commands either. agy can't switch web search off, so
  // the prompt asks for none and every search is counted.
  args(card, model, dir, prompt) {
    const deny = ['read_url(*)', 'mcp(*)', ...(card.readOnly ? ['write_file(*)'] : []), ...(card.kind === 'plan' ? ['command(*)'] : [])]
    const settings = path.join(dir, 'agy-settings.json')
    fs.writeFileSync(settings, JSON.stringify({ permissions: { deny } }))
    return ['-p', prompt, '--model', model, '--settings', settings, '--output-format', 'stream-json', '--disable-slash-commands',
      '--print-timeout', `${card.capMinutes}m`, ...(card.kind === 'design' ? ['--add-dir', path.join(dir, 'out')] : [])]
  },
  env: {},
  stdin: false,
  parse(text, model, prices) {
    const events = lines(text)
    const result = events.find((e) => e.event === 'result')?.result
    const seen = events.find((e) => e.event === 'init')?.init?.model
    const calls = events.map((e) => e.step_update).filter((u) => u?.step_type === 'tool' && u.state !== 'ACTIVE')
    const u = result?.usage ?? {}
    const tokens = { input: u.input_tokens ?? 0, cache_write: 0, cache_read: u.cache_read_tokens ?? 0, output: u.output_tokens ?? 0 }
    const price = prices[Object.keys(prices).find((p) => p !== 'note' && model.startsWith(p))]
    return {
      ok: result?.status === 'SUCCESS',
      answer: result?.response ?? '',
      identity_ok: seen === model,
      cost_usd: price ? Number(((tokens.input * price.input + tokens.cache_read * price.cacheRead + tokens.output * price.output) / 1e6).toFixed(4)) : null,
      cost_basis: price ? 'computed from tokens at list price' : 'unknown: no price in config.json',
      tokens,
      tool_calls: calls.length,
      web_searches: calls.filter((c) => c.tool_name === 'search_web').length
    }
  }
}

export function agentFor(model) {
  if (model.startsWith('claude-')) return { name: 'Claude Code', ...claude }
  if (model.startsWith('gemini-')) return { name: 'Antigravity CLI', ...gemini }
  throw new Error(`No runner for "${model}" yet: add one to evals/bench/lib/agents.mjs (claude-* and gemini-* work today).`)
}

export function agentVersion(agent) {
  try {
    return `${agent.name} ${execFileSync(agent.command(), ['--version'], { encoding: 'utf8' }).match(/\d+\.\d+\.\d+/)?.[0] ?? '?'}`
  } catch {
    throw new Error(`Can't start ${agent.name} ("${agent.command()}"). Install it, or set FOREMAN_BENCH_CLAUDE or FOREMAN_BENCH_AGY to its path.`)
  }
}

/** Run a model on a card in `repo`; its raw output goes to <dir>/stream.jsonl, which is never published. */
export function runAgent(agent, { card, model, dir, repo, prompt }) {
  return new Promise((resolve, reject) => {
    // A run started from a Foreman workspace must not see that workspace's ports, tokens or paths.
    const env = Object.fromEntries(Object.entries({ ...process.env, ...agent.env }).filter(([k]) => !/^(FOREMAN|SWITCHYARD)_/.test(k)))
    const started = Date.now()
    const child = spawn(agent.command(), agent.args(card, model, dir, prompt), { cwd: repo, env, stdio: [agent.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
    child.stdout.pipe(fs.createWriteStream(path.join(dir, 'stream.jsonl')))
    child.stderr.pipe(fs.createWriteStream(path.join(dir, 'stderr.txt')))
    if (agent.stdin) child.stdin.end(prompt)
    let timedOut = false
    const kill = setTimeout(() => { timedOut = true; child.kill() }, card.capMinutes * 60_000)
    child.on('error', (e) => { clearTimeout(kill); reject(e) })
    child.on('close', () => { clearTimeout(kill); resolve({ wall_minutes: Number(((Date.now() - started) / 60_000).toFixed(1)), timed_out: timedOut }) })
  })
}

