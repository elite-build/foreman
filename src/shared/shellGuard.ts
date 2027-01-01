// docs/ai-employees.md §15: what the publisher may not do from its shell on the pull request it follows. The command is
// read as words (quotes, separators, wrappers like `env`, `sh -c`), not matched as text, so a flag before the
// subcommand, an absolute path or a different spelling doesn't get past it.

/** The branches nobody pushes to from a followed pull request's run, whatever the repository calls its default. */
const ALWAYS_PROTECTED = ['main', 'master']

const SEPARATORS = new Set([';', '&', '|', '\n', '\r', '(', ')', '`'])

/** A command line as its simple commands, each a list of words with their quotes removed. Wrappers (`sh -c`, `cmd /c`, `eval`) and `$(…)` are commands of their own. */
export function commandWords(command: string, depth = 0): string[][] {
  const out: string[][] = []
  let words: string[] = []
  let word = ''
  let has = false
  let quote: '"' | "'" | '' = ''
  const endWord = () => {
    if (has) words.push(word)
    word = ''
    has = false
  }
  const endCommand = () => {
    endWord()
    if (words.length) out.push(words)
    words = []
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (quote === "'") {
      if (c === "'") quote = ''
      else word += c
      continue
    }
    if (quote === '"') {
      if (c === '\\' && (command[i + 1] === '"' || command[i + 1] === '\\')) word += command[++i]
      else if (c === '"') quote = ''
      else word += c
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      has = true
    } else if (c === ' ' || c === '\t') endWord()
    else if (SEPARATORS.has(c)) endCommand()
    else {
      word += c
      has = true
    }
  }
  endCommand()
  if (depth >= 4) return out
  // What a wrapper or a substitution runs is a command line too.
  const nested: string[][] = []
  for (const w of out) {
    const at = programAt(w)
    if (at < 0) continue
    const prog = programName(w[at])
    const rest = w.slice(at + 1)
    if (prog === 'eval') {
      if (rest.length) nested.push(...commandWords(rest.join(' '), depth + 1))
    } else if (/^(?:ba|z|da|k|a)?sh$/.test(prog)) {
      // `-c`, `-ec`, `-ce`, then an optional `--` before the command string.
      const i = rest.findIndex((a) => /^-[a-z]*c[a-z]*$/i.test(a))
      if (i >= 0) nested.push(...commandWords(rest.slice(rest[i + 1] === '--' ? i + 2 : i + 1).join(' '), depth + 1))
    } else if (prog === 'cmd') {
      const i = rest.findIndex((a) => /^\/[ck]$/i.test(a))
      if (i >= 0) nested.push(...commandWords(rest.slice(i + 1).join(' '), depth + 1))
    } else if (prog === 'powershell' || prog === 'pwsh') {
      // PowerShell takes any prefix of a parameter's name: -c, -com, -command.
      const i = rest.findIndex((a) => /^-c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?$/i.test(a))
      if (i >= 0) nested.push(...commandWords(rest.slice(i + 1).join(' '), depth + 1))
    } else if (prog === 'find') {
      // `find . -exec gh pr merge 42 \;`: what each -exec runs, up to its terminator.
      rest.forEach((a, i) => {
        if (!/^-(?:exec|execdir|ok|okdir)$/.test(a)) return
        const end = rest.findIndex((b, j) => j > i && (b === '+' || b === '\\' || b === ';'))
        nested.push(rest.slice(i + 1, end < 0 ? undefined : end))
      })
    }
  }
  // A substitution inside a quoted word: `echo "$(gh pr merge 5)"`.
  for (const m of command.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) nested.push(...commandWords(m[1] ?? m[2] ?? '', depth + 1))
  return [...out, ...nested]
}

const PREFIX_PROGRAMS = new Set(['env', 'sudo', 'command', 'exec', 'time', 'nohup', 'nice', 'builtin', 'call', 'start', 'doas', 'stdbuf', 'timeout', 'xargs', 'watch', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}'])

/** The index of the program a simple command runs, past assignments (`X=1`) and prefixes (`env`, `sudo`, `command`). -1: none. */
function programAt(words: string[]): number {
  let prefixed = false
  let first = -1
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (/^[A-Za-z_]\w*=/.test(w)) continue
    if (PREFIX_PROGRAMS.has(programName(w))) {
      prefixed = true
      continue
    }
    // The options of a prefix (`env -i`, `sudo -u root`, `nice -n 5`) aren't the program.
    if (i > 0 && (w.startsWith('-') || (/^\d+$/.test(w) && /^-n$/.test(words[i - 1])))) continue
    // `timeout 10s gh …`: its duration isn't the program either.
    if (i > 0 && /^\d+(?:\.\d+)?[smhd]?$/.test(w) && programName(words[i - 1]) === 'timeout') continue
    if (!prefixed) return i
    // After a prefix, an option's value (`sudo -u root`, `xargs -I {}`, `timeout -s KILL 10`) may look like the program:
    // a program the guard reads, further on, is the one it runs.
    if (first < 0) first = i
    if (GUARDED_PROGRAMS.test(programName(w))) return i
  }
  return first
}

/** The programs `refuses` reads, and the wrappers whose command it reads. */
const GUARDED_PROGRAMS = /^(?:gh|glab|hub|git|curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|xh|xhs|aria2c|(?:ba|z|da|k|a)?sh|cmd|powershell|pwsh|eval|find)$/

/** A program as typed or by its path: `/usr/bin/git`, `C:\Program Files\Git\cmd\git.exe` → `git`. */
function programName(word: string): string {
  return word.replace(/^.*[\\/]/, '').replace(/\.(?:exe|cmd|bat|ps1)$/i, '').toLowerCase()
}

/** A CLI's words as its non-flag words and its flags, with the value of those that take one. */
function readArgs(args: readonly string[], valueFlags: ReadonlySet<string>): { positional: string[]; flags: { name: string; value?: string }[] } {
  const positional: string[] = []
  const flags: { name: string; value?: string }[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') {
      positional.push(...args.slice(i + 1))
      break
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      if (eq > 0) flags.push({ name: a.slice(0, eq), value: a.slice(eq + 1) })
      else if (valueFlags.has(a)) flags.push({ name: a, value: args[++i] ?? '' })
      else flags.push({ name: a })
    } else if (a.startsWith('-') && a.length > 1) {
      const short = a.slice(0, 2)
      if (a.length > 2 && valueFlags.has(short)) flags.push({ name: short, value: a.slice(2).replace(/^=/, '') })
      else if (valueFlags.has(a)) flags.push({ name: a, value: args[++i] ?? '' })
      else flags.push({ name: a })
    } else positional.push(a)
  }
  return { positional, flags }
}

const GH_GLOBAL_VALUES: ReadonlySet<string> = new Set(['-R', '--repo', '--hostname'])
const GH_API_VALUES: ReadonlySet<string> = new Set(['-X', '--method', '-H', '--header', '-f', '--raw-field', '-F', '--field', '--input', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview'])
const FIELD_FLAGS = new Set(['-f', '-F', '--field', '--raw-field', '--input'])

// The API writes a publisher has a reason for: replying to a review comment, and commenting. Nothing else changes a pull request.
const GITHUB_WRITES: readonly { methods: readonly string[]; re: RegExp }[] = [
  { methods: ['POST'], re: /^repos\/[^/]+\/[^/]+\/pulls\/\d+\/comments(?:\/\d+\/replies)?$/ },
  { methods: ['POST'], re: /^repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/ }
]
const GITLAB_WRITES: readonly { methods: readonly string[]; re: RegExp }[] = [
  { methods: ['POST'], re: /^(?:api\/v4\/)?projects\/[^/]+\/merge_requests\/\d+\/(?:notes|discussions\/[^/]+\/notes)$/ },
  { methods: ['POST'], re: /^(?:api\/v4\/)?projects\/[^/]+\/merge_requests\/\d+\/discussions$/ },
  { methods: ['PUT'], re: /^(?:api\/v4\/)?projects\/[^/]+\/merge_requests\/\d+\/discussions\/[^/]+$/ }
]
const GRAPHQL_ALLOWED = new Set(['addPullRequestReviewThreadReply', 'addPullRequestReviewComment', 'addComment', 'resolveReviewThread', 'unresolveReviewThread'])

/** A GraphQL query the shell fills in: no `{` of its own, a substitution, or a `$name` it doesn't declare as a variable. */
function opaqueQuery(query: string): boolean {
  if (!query.includes('{') || /\$\(|`|\$\{/.test(query)) return true
  const declared = new Set([...query.matchAll(/\$([A-Za-z_]\w*)\s*:/g)].map((m) => m[1]))
  return [...query.matchAll(/\$([A-Za-z_]\w*)/g)].some((m) => !declared.has(m[1]))
}

function normalizeEndpoint(endpoint: string): string {
  return endpoint.replace(/^https?:\/\/[^/]+\/(?:api\/v3\/)?/i, '').replace(/^\/+/, '').replace(/[?#].*$/, '').replace(/\/+$/, '')
}

/** `gh api` / `glab api`: whether it writes to anything but the endpoints a publisher answers with. */
function apiWrites(args: readonly string[], gitlab: boolean): boolean {
  const { positional, flags } = readArgs(args, GH_API_VALUES)
  const endpoint = normalizeEndpoint(positional[0] ?? '')
  const explicit = flags.filter((f) => f.name === '-X' || f.name === '--method').pop()?.value?.toUpperCase()
  const fields = flags.filter((f) => FIELD_FLAGS.has(f.name))
  const graphql = !gitlab && endpoint.toLowerCase() === 'graphql'
  const method = explicit ?? (fields.length || graphql ? 'POST' : 'GET')
  if (graphql) {
    if (fields.some((f) => f.name === '--input' || /^query=@/.test(f.value ?? ''))) return true
    // A query the guard can't read as written (a shell variable or substitution fills it in) is taken as a write.
    const query = fields.map((f) => f.value ?? '').find((v) => v.startsWith('query='))
    if (query !== undefined && opaqueQuery(query.slice('query='.length))) return true
    const text = fields.map((f) => f.value ?? '').join('\n')
    if (!/\bmutation\b/i.test(text)) return false
    const calls = [...text.matchAll(/\b([A-Za-z]\w*)\s*\(\s*input\s*:/g)].map((m) => m[1])
    return !calls.length || calls.some((c) => !GRAPHQL_ALLOWED.has(c))
  }
  if (method === 'GET' || method === 'HEAD') return false
  return !(gitlab ? GITLAB_WRITES : GITHUB_WRITES).some((a) => a.methods.includes(method) && a.re.test(endpoint))
}

function forgeCli(args: readonly string[], gitlab: boolean): boolean {
  const { positional, flags } = readArgs(args, GH_GLOBAL_VALUES)
  const [group, verb] = positional
  if (group === 'api') return apiWrites(args.slice(args.indexOf('api') + 1), gitlab)
  const names = new Set(flags.map((f) => f.name))
  // A new alias or extension is a command the guard can't read afterwards (`gh alias set m 'pr merge'`, then `gh m 42`).
  if (group === 'alias' && ['set', 'import'].includes(verb)) return true
  if (['extension', 'extensions', 'ext'].includes(group) && ['install', 'exec'].includes(verb)) return true
  if (group === (gitlab ? 'mr' : 'pr') && verb) {
    if ((gitlab ? ['merge', 'close', 'approve', 'revoke', 'delete'] : ['merge', 'close', 'review']).includes(verb)) return true
    // Changing where the pull request merges to, or closing it by editing.
    if (['edit', 'update'].includes(verb) && ['--base', '-B', '--target-branch', '--state'].some((f) => names.has(f))) return true
  }
  return false
}

const HTTP_CLIENTS = new Set(['curl', 'wget', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod', 'http', 'https', 'xh', 'xhs', 'aria2c'])
const API_HOST = /api\.github\.com|api\.gitlab\.com|\/api\/v[34]\b|\/api\/graphql\b|gitlab[^\s/]*\/api\b/i

const PUSH_VALUE_FLAGS: ReadonlySet<string> = new Set(['--repo', '-o', '--push-option', '--receive-pack', '--exec', '--prefix', '-P'])
const GIT_GLOBAL_VALUES: ReadonlySet<string> = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env'])

function branchOf(ref: string): string {
  return ref.replace(/^\+/, '').replace(/^refs\/heads\//, '').replace(/^heads\//, '')
}

// Settings that change where a plain `git push` goes, or make a new git command (an alias): the guard reads the command
// line, so it can't follow them.
const PUSH_CONFIG = /^(?:alias\..+|remote\..+\.(?:push|pushurl|mirror)|remote\.pushdefault|push\.default|branch\..+\.(?:merge|remote|pushremote))$/i
const CHECKOUT_VALUES: ReadonlySet<string> = new Set(['-b', '-B', '-c', '-C', '--orphan', '-u', '--set-upstream-to', '-m', '-M', '--conflict', '--pathspec-from-file'])

function gitPushes(args: readonly string[], protectedBranches: readonly string[]): boolean {
  // Past git's own options (those that take their value apart, and the rest) to its command.
  let i = 0
  while (i < args.length && args[i].startsWith('-')) {
    const opt = args[i]
    const value = opt === '-c' || opt === '--config-env' ? args[i + 1] : opt.startsWith('--config-env=') ? opt.slice(opt.indexOf('=') + 1) : opt.startsWith('-c') && opt.length > 2 ? opt.slice(2) : undefined
    if (value !== undefined && PUSH_CONFIG.test(value.split('=')[0])) return true
    i += GIT_GLOBAL_VALUES.has(opt) ? 2 : 1
  }
  const protectedNames = new Set([...ALWAYS_PROTECTED, ...protectedBranches].filter(Boolean).map(branchOf))
  let sub = args[i]
  if (sub === 'subtree') sub = args[++i] === 'push' ? 'push' : ''
  const rest = args.slice(i + 1)
  if (sub === 'send-pack') return true
  if (sub === 'config') return rest.some((a) => PUSH_CONFIG.test(a))
  // On the default branch a plain `git push` goes to it, so the publisher stays off it (restoring a file from it, after `--`, is fine).
  if (sub === 'checkout' || sub === 'switch' || sub === 'branch' || sub === 'worktree' || sub === 'symbolic-ref') {
    // Listing branches (`git branch --merged main`, `--contains main`) moves nothing.
    if (sub === 'branch' && rest.some((a) => /^(?:--(?:no-)?merged|--(?:no-)?contains|--points-at|--list|-l|-a|-r|--all|--remotes|--show-current)(?:=|$)/.test(a))) return false
    const dash = rest.indexOf('--')
    const { positional, flags } = readArgs(dash >= 0 ? rest.slice(0, dash) : rest, CHECKOUT_VALUES)
    // `git checkout main -- file` restores a file and stays on the branch: only a new branch's name counts then.
    const restores = sub === 'checkout' && dash >= 0
    const names = [...(restores ? [] : positional), ...flags.map((f) => f.value ?? '')].filter(Boolean)
    if (names.some((n) => protectedNames.has(branchOf(n)))) return true
    // `--track origin/main` and `-u origin/main` name, or point, the local branch at the remote's.
    const tracks = flags.some((f) => ['-t', '--track', '-u', '--set-upstream-to'].includes(f.name))
    return tracks && names.some((n) => protectedNames.has(n.replace(/^(?:refs\/remotes\/)?[^/]+\//, '')))
  }
  if (sub !== 'push') return false
  const { positional, flags } = readArgs(rest, PUSH_VALUE_FLAGS)
  if (flags.some((f) => ['--mirror', '--all', '--delete', '-d', '--prune', '--branches'].includes(f.name))) return true
  // The remote (unless --repo names it), then refspecs: `src:dst`, `dst`, `:dst` (a delete), `+src:dst` (forced).
  const specs = flags.some((f) => f.name === '--repo') ? positional : positional.slice(1)
  return specs.some((spec) => {
    if (spec.startsWith('+:') || spec.startsWith(':') || spec.includes('*')) return true
    return protectedNames.has(branchOf(spec.includes(':') ? spec.slice(spec.indexOf(':') + 1) : spec))
  })
}

/** Whether one simple command (words, quotes removed) is one the publisher on a followed pull request may not run. */
function refuses(words: string[], protectedBranches: readonly string[]): boolean {
  const at = programAt(words)
  if (at < 0) return false
  const prog = programName(words[at])
  const args = words.slice(at + 1)
  if (prog === 'gh') return forgeCli(args, false)
  if (prog === 'hub') return args[0] === 'merge' || args[0] === 'push' || forgeCli(args, false)
  if (prog === 'glab') return forgeCli(args, true)
  if (prog === 'git') return gitPushes(args, protectedBranches)
  // A command PowerShell decodes first (-EncodedCommand, or any prefix of it) can't be read here.
  if ((prog === 'powershell' || prog === 'pwsh') && args.some((a) => /^-(?:e|ec|en(?:c(?:o(?:d(?:e(?:d(?:c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?)?)?)?)?)?)?)$/i.test(a))) return true
  if (HTTP_CLIENTS.has(prog)) return args.some((a) => API_HOST.test(a))
  return false
}

/**
 * Whether a shell call (Claude Code's Bash or PowerShell) does what the publisher may not on the pull request it follows
 * (shared/prFollow.ts): merge, close or approve it (gh pr, glab mr, hub), write through gh api or glab api beyond the few
 * replies it needs, reach GitHub's or GitLab's API with curl, wget or Invoke-WebRequest, or push to the default branch,
 * main or master, or with --mirror, --all or --delete. Pushing its own branch and reading are left alone.
 */
export function mergesFromShell(toolName: string, input: unknown, protectedBranches: readonly string[] = []): boolean {
  if (toolName !== 'Bash' && toolName !== 'PowerShell') return false
  const command = typeof input === 'object' && input !== null ? (input as Record<string, unknown>).command : undefined
  return typeof command === 'string' && commandWords(command).some((w) => refuses(w, protectedBranches))
}
