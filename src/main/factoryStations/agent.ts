// The agent runner: Claude Code headless in the box, through the proxy (docs/research/software-factory-impl-2.md §4.3).
// The prompt goes in on stdin. The container's model route and its placeholder key belong to the sandbox, so this file adds
// no credential to the command, the environment or the prompt. Claude Code's own cost figure is ignored.
import { claudeLimit, type RateLimitEventInfo } from '../../shared/usageLimit'
import type { AgentResult, AgentRun, BoxResult, BoxRun, StationDeps } from './kit'

type Scope = AgentRun['tools']

const SCOPE_FLAGS: Record<Scope, string[]> = {
  write: ['--allowedTools', 'Read,Glob,Grep,Write,Edit', '--disallowedTools', 'Bash,WebFetch,WebSearch,Task', '--permission-mode', 'acceptEdits'],
  read: ['--allowedTools', 'Read,Glob,Grep', '--disallowedTools', 'Bash,Write,Edit,WebFetch,WebSearch,Task'],
  shell: ['--permission-mode', 'bypassPermissions', '--disallowedTools', 'WebFetch,WebSearch']
}

const ISOLATION_FLAGS = ['--setting-sources', 'user', '--strict-mcp-config']

/** The command for one run. */
export function agentCommand(a: Pick<AgentRun, 'model' | 'maxTurns' | 'persona' | 'tools'>): string[] {
  return [
    'claude',
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    a.model,
    '--max-turns',
    String(a.maxTurns),
    '--append-system-prompt',
    a.persona,
    ...SCOPE_FLAGS[a.tools],
    // The folder is the agents' to write, so nothing in it is loaded: no project or local settings (their hooks run commands,
    // their permissions widen the scope) and no CLAUDE.md (an earlier agent's words, read as instructions outside any data
    // block), and no MCP server from a .mcp.json. Only the user settings, in HOME's empty tmpfs, are read.
    ...ISOLATION_FLAGS
  ]
}

export interface StreamOutcome {
  turns: number
  finalText: string
  // The result message, if one arrived.
  result?: { subtype?: string; isError: boolean; text: string; status?: number | null }
  rateLimit?: RateLimitEventInfo
}

/** Reads Claude Code's stream-json (one object per line). A line that isn't a JSON object is skipped. */
export function parseStreamJson(stdout: string): StreamOutcome {
  let assistant = 0
  let lastText = ''
  let reported: number | undefined
  let rateLimit: RateLimitEventInfo | undefined
  let result: StreamOutcome['result']
  for (const line of stdout.split('\n')) {
    const s = line.trim()
    if (!s.startsWith('{')) continue
    let m: Record<string, any>
    try {
      m = JSON.parse(s)
    } catch {
      continue
    }
    if (!m || typeof m !== 'object') continue
    if (m.type === 'assistant') {
      assistant++
      const content = m.message?.content
      if (Array.isArray(content)) {
        const text = content.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('')
        if (text) lastText = text
      }
    } else if (m.type === 'rate_limit_event') {
      if (m.rate_limit_info && typeof m.rate_limit_info === 'object') rateLimit = m.rate_limit_info
    } else if (m.type === 'result') {
      if (typeof m.num_turns === 'number') reported = m.num_turns
      const text = typeof m.result === 'string' ? m.result : Array.isArray(m.errors) ? m.errors.join('\n') : ''
      result = {
        subtype: typeof m.subtype === 'string' ? m.subtype : undefined,
        isError: m.is_error === true,
        text,
        status: typeof m.api_error_status === 'number' ? m.api_error_status : null
      }
    }
  }
  return { turns: reported ?? assistant, finalText: result?.text || lastText, ...(result ? { result } : {}), ...(rateLimit ? { rateLimit } : {}) }
}

const tail = (s: string, n = 400): string => s.trim().slice(-n)

/** What a finished box run means: the stop, the turns, the text and, at a usage limit, when it resets. */
export function resultOf(box: BoxResult, now: number, zone: string): AgentResult {
  const out = parseStreamJson(box.stdout)
  const base = { finalText: out.finalText, turns: out.turns }
  if (box.aborted) return { ...base, stop: 'aborted' }
  if (box.timedOut) return { ...base, stop: 'timeout' }
  const r = out.result
  const failed = !r || r.isError
  if (failed) {
    const limit = claudeLimit(`${r?.text ?? ''}\n${box.stderr}`, r?.status, out.rateLimit, now, zone)
    if (limit) return { ...base, stop: 'usage-limit', ...(limit.resetAt ? { resetsAt: limit.resetAt } : {}) }
  }
  if (r?.subtype === 'error_max_turns') return { ...base, stop: 'max-turns' }
  if (!r) return { ...base, stop: 'error', error: `Claude Code ended without a result (exit ${box.code ?? 'none'}).${box.stderr.trim() ? ` ${tail(box.stderr)}` : ''}` }
  if (r.isError) return { ...base, stop: 'error', error: r.text.trim() ? tail(r.text) : `Claude Code reported an error (${r.subtype ?? 'unknown'}).` }
  return { ...base, stop: 'done' }
}

export function createAgent(_deps: StationDeps, box: { run(r: BoxRun): Promise<BoxResult> }): { run(a: AgentRun): Promise<AgentResult> } {
  return {
    async run(a) {
      const run: BoxRun = { ...a.box, station: a.station, command: agentCommand(a), stdin: a.prompt, proxy: 'model' }
      // A box that throws (it can't start, say) rejects: that is the station's failure to report, not a model's stop.
      const res = await box.run(run)
      return resultOf(res, Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
    }
  }
}
