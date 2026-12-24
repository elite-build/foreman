// The WSL runner's distro (decision 2026-12-24): the names and argument lists every call to wsl.exe is built from, the doctor that
// checks the distro, and `foreman factory runner wsl-setup`, which creates it. Every wsl.exe call is an argument list run without a
// shell, and wsl.exe itself is asked for `--exec`, so nothing, a Windows path included, passes through a shell on either side.
// The distro is `foreman-factory`: another distro with a similar name (this computer may have one called `factory`) is never matched
// by prefix or substring, and no other distro is touched.
import { appendFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import type { DoctorItem } from '../cli/protocol'
import { judgePins, type RunnerExec } from './factoryHostChecks'
import { agentCommand } from './factoryStations/agent'
import { dockerfileArgs } from './factoryImage'
import type { SetupStep } from './factoryRunners'
import { listWslDistros } from './shells'

export const WSL_DISTRO = 'foreman-factory'
export const WSL_BASE_DISTRO = 'Ubuntu-24.04'
export const WSL_FACTORY_USER = 'factory'
export const WSL_FACTORY_UID = 1998
export const WSL_JUDGE_USER = 'factory-judge'
export const WSL_JUDGE_UID = Number(dockerfileArgs().JUDGE_UID)
export const WSL_WORK_ROOT = '/work'
// The program the agent station runs (agentCommand's first word), checked at its pin.
const CLAUDE_CODE_COMMAND = agentCommand({ model: 'm', maxTurns: 1, persona: '', tools: 'read' }).slice(0, 1)
export const WSL_BROWSERS = '/opt/ms-playwright'
export const WSL_JUDGE_DIR = '/opt/factory-judge'

/** What /etc/wsl.conf says in the distro: the Windows drives stay unmounted, Windows programs can't be run and its PATH is off. */
export const WSL_CONF = `[automount]
enabled=false
mountFsTab=false

[interop]
enabled=false
appendWindowsPath=false

[user]
default=${WSL_FACTORY_USER}
`

/** `wsl.exe` arguments to run `argv` as `user` in `cwd` (a path in the distro), with no shell in between. */
export function wslRunArgs(user: string, cwd: string, argv: readonly string[]): string[] {
  return ['-d', WSL_DISTRO, '-u', user, '--cd', cwd, '--exec', ...argv]
}
/** The same as root, in the distro's own default directory. */
export const wslRootArgs = (argv: readonly string[]): string[] => ['-d', WSL_DISTRO, '-u', 'root', '--exec', ...argv]

/** A Windows folder path safe to hand to `mount`: absolute, a drive letter (not a UNC share), and no control character. */
export function mountablePath(winPath: string): string {
  if (!/^[A-Za-z]:[\\/]/.test(winPath) || /[\u0000-\u001f"<>|?*]/.test(winPath.slice(2))) throw new Error(`“${winPath}” is not a folder the WSL runner can mount (it needs a drive-letter path with no control characters).`)
  return winPath
}
export const mountDir = (runId: string): string => {
  if (!/^[a-f0-9]{6,32}$/.test(runId)) throw new Error('A WSL run id is lowercase hex.')
  return `${WSL_WORK_ROOT}/${runId}`
}

/** mkdir then drvfs mount of exactly one Windows folder: the user's id owns it, nobody else can read it, and `ro` for the judge's. */
export function mountArgs(winPath: string, runId: string, o: { uid: number; readOnly?: boolean; suffix?: string }): { mkdir: string[]; mount: string[]; dir: string } {
  const dir = `${mountDir(runId)}${o.suffix ?? ''}`
  const options = ['metadata', `uid=${o.uid}`, `gid=${o.uid}`, 'umask=077', ...(o.readOnly ? ['ro'] : [])].join(',')
  return { dir, mkdir: wslRootArgs(['mkdir', '-p', dir]), mount: wslRootArgs(['mount', '-t', 'drvfs', mountablePath(winPath), dir, '-o', options]) }
}
export const unmountArgs = (dir: string, lazy = false): string[] => wslRootArgs(['umount', ...(lazy ? ['-l'] : []), dir])
export const rmdirArgs = (dir: string): string[] => wslRootArgs(['rmdir', dir])

/** Kills every process of a run: each carries FACTORY_RUN=<id> in its environment, which its children inherit. `$1` is the id. */
export const KILL_RUN_SCRIPT = 'for p in /proc/[0-9]*; do if tr "\\0" "\\n" < "$p/environ" 2>/dev/null | grep -qx "FACTORY_RUN=$1"; then kill -9 "${p#/proc/}" 2>/dev/null; fi; done; true'
export const killRunArgs = (runId: string): string[] => {
  mountDir(runId)
  return wslRootArgs(['sh', '-c', KILL_RUN_SCRIPT, 'sh', runId])
}

/**
 * Ends every process of the run's two users, `factory` and `factory-judge`, whatever its environment says: a process that dropped
 * FACTORY_RUN from its environment is caught too. Safe because only one WSL run is in the distro at a time (wslRunner's queue).
 */
export const KILL_USERS_SCRIPT = `for p in /proc/[0-9]*; do u=$(awk '/^Uid:/{print $2}' "$p/status" 2>/dev/null); if [ "$u" = "${WSL_FACTORY_UID}" ] || [ "$u" = "${WSL_JUDGE_UID}" ]; then kill -9 "\${p#/proc/}" 2>/dev/null; fi; done; true`
export const killUsersArgs = (): string[] => wslRootArgs(['sh', '-c', KILL_USERS_SCRIPT])

/** A run's own home and temporary folder, made empty for it and removed after it: nothing an earlier run left there is read. */
export const homeDir = (runId: string): string => `${mountDir(runId)}-home`
export const homeArgs = (runId: string): { make: string[]; remove: string[]; dir: string } => {
  const dir = homeDir(runId)
  return {
    dir,
    make: wslRootArgs(['sh', '-c', 'install -d -o "$2" -g "$2" -m 0700 "$1" "$1/tmp"', 'sh', dir, WSL_FACTORY_USER]),
    // --one-file-system: never into a mount, should one be under it.
    remove: wslRootArgs(['rm', '-rf', '--one-file-system', dir])
  }
}

/** A free port inside the distro, asked of its own Node: the app and the judge both run there and meet on the loopback address. */
export const FREE_PORT_ARGV = ['node', '-e', "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})"]

/**
 * The environment of a `wsl.exe` call: the owner's own, less Foreman's variables, with WSLENV naming exactly the variables to
 * hand to Linux (`/u`: Windows to Linux only). A secret travels in the process environment of wsl.exe, never on a command line.
 */
export function wslEnv(base: Record<string, string>, pass: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) {
    const key = k.toUpperCase()
    if (key.startsWith('FOREMAN_') || key === 'WSLENV' || key === 'GH_TOKEN' || key === 'GITHUB_TOKEN' || key === 'GITLAB_TOKEN') continue
    env[k] = v
  }
  const names = Object.keys(pass).filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && k.toUpperCase() !== 'PATH')
  for (const k of names) env[k] = pass[k]
  return { ...env, WSL_UTF8: '1', WSLENV: names.map((k) => `${k}/u`).join(':') }
}

// ---- the doctor ----

export interface WslConf {
  [section: string]: Record<string, string>
}
export function parseWslConf(text: string): WslConf {
  const out: WslConf = {}
  let section = ''
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/[#;].*$/, '').trim()
    if (!line) continue
    const head = /^\[([^\]]+)\]$/.exec(line)
    if (head) {
      section = head[1].trim().toLowerCase()
      out[section] ??= {}
      continue
    }
    const eq = line.indexOf('=')
    if (eq > 0 && section) out[section][line.slice(0, eq).trim().toLowerCase()] = line.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1').toLowerCase()
  }
  return out
}

/** What /etc/wsl.conf must say, as problems (nothing when it says it). */
export function wslConfProblems(conf: WslConf): string[] {
  const want: [string, string, string][] = [
    ['automount', 'enabled', 'false'],
    ['interop', 'enabled', 'false'],
    ['interop', 'appendwindowspath', 'false']
  ]
  const out = want.filter(([s, k, v]) => conf[s]?.[k] !== v).map(([s, k, v]) => `[${s}] ${k} must be ${v}`)
  if (conf.user?.default !== WSL_FACTORY_USER) out.push(`[user] default must be ${WSL_FACTORY_USER}`)
  return out
}

const ok = (name: string, detail: string): DoctorItem => ({ name, status: 'ok', detail })
const problem = (name: string, detail: string, fix?: string): DoctorItem => ({ name, status: 'problem', detail, ...(fix ? { fix } : {}) })
const SETUP_FIX = 'Run `foreman factory runner wsl-setup`'
const firstLine = (s: string): string => s.trim().split(/\r?\n/)[0] ?? ''

export interface WslDeps {
  wslExe: string
  exec: RunnerExec
  // The distros wsl.exe lists, by exact name.
  distros(): Promise<string[]>
  env: Record<string, string>
}
export function realWslDeps(exec: RunnerExec, baseEnv: Record<string, string>, platform: string = process.platform): WslDeps {
  const wslExe = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wsl.exe')
  return { wslExe, exec, env: { ...baseEnv, WSL_UTF8: '1' }, distros: async () => (platform === 'win32' ? (await listWslDistros(wslExe)).distros : []) }
}

export async function wslChecks(d: WslDeps): Promise<DoctorItem[]> {
  const pins = judgePins()
  const items: DoctorItem[] = []
  const listed = await d.distros()
  // Exact name: a distro called `factory` (or `foreman-factory-2`) is not this one.
  if (!listed.includes(WSL_DISTRO)) return [problem('distro', `There is no WSL distro named ${WSL_DISTRO} (found: ${listed.length ? listed.join(', ') : 'none'})`, SETUP_FIX)]
  items.push(ok('distro', `${WSL_DISTRO} exists`))
  const as = async (user: string, argv: string[]) => d.exec(d.wslExe, ['-d', WSL_DISTRO, '-u', user, '--exec', ...argv], { env: d.env, timeoutMs: 60_000 })
  const conf = await as('root', ['cat', '/etc/wsl.conf'])
  if (conf.code !== 0) items.push(problem('wsl.conf', `/etc/wsl.conf could not be read: ${firstLine(conf.stderr) || `exit ${conf.code}`}`, SETUP_FIX))
  else {
    const bad = wslConfProblems(parseWslConf(conf.stdout))
    items.push(bad.length ? problem('wsl.conf', bad.join('; '), SETUP_FIX) : ok('wsl.conf', 'automount, interop and appendWindowsPath are off; the default user is factory'))
  }
  const ids: [string, number][] = [[WSL_FACTORY_USER, WSL_FACTORY_UID], [WSL_JUDGE_USER, WSL_JUDGE_UID]]
  for (const [user, uid] of ids) {
    const r = await as('root', ['id', '-u', user])
    items.push(r.code === 0 && r.stdout.trim() === String(uid) ? ok(`user ${user}`, `uid ${uid}`) : problem(`user ${user}`, r.code === 0 ? `its uid is ${r.stdout.trim()}, not ${uid}` : `there is no user ${user}`, SETUP_FIX))
  }
  const judgeBin = (tool: string): string[] => [`${WSL_JUDGE_DIR}/node_modules/.bin/${tool}`, '--version']
  // What is installed in the distro, each as the user that runs it: the program, and the version the factory image pins.
  const versions: { name: string; user: string; argv: string[]; want: string }[] = [
    { name: 'node', user: WSL_FACTORY_USER, argv: ['node', '--version'], want: `v${pins.node}` },
    { name: 'claude', user: WSL_FACTORY_USER, argv: [...CLAUDE_CODE_COMMAND, '--version'], want: pins.claude },
    { name: 'judge runner (vitest)', user: WSL_JUDGE_USER, argv: judgeBin('vitest'), want: pins.vitest },
    { name: 'judge runner (playwright)', user: WSL_JUDGE_USER, argv: judgeBin('playwright'), want: pins.playwright }
  ]
  for (const { name, user, argv, want } of versions) {
    const r = await as(user, argv)
    const got = /\d+\.\d+\.\d+/.exec(r.stdout)?.[0]
    const wanted = /\d+\.\d+\.\d+/.exec(want)?.[0]
    items.push(r.code === 0 && got === wanted ? ok(name, `${got}, as pinned`) : problem(name, r.code === 0 ? `${got ?? firstLine(r.stdout)} is installed, the factory image pins ${wanted}` : `it did not run: ${firstLine(r.stderr) || `exit ${r.code}`}`, SETUP_FIX))
  }
  return items
}

// ---- setup ----

/** The script of each setup step: constants of Foreman's, with only the pinned versions (digits and dots) put in. */
export function setupScripts(): { name: string; script: string }[] {
  const pins = judgePins()
  const version = /^\d+\.\d+\.\d+$/
  for (const v of [pins.node, pins.claude, pins.playwright, pins.vitest]) if (!version.test(v)) throw new Error(`The factory image pins a version that isn’t plain digits: ${v}`)
  const libs =
    'ca-certificates curl git iproute2 netcat-openbsd procps unzip xz-utils xvfb xauth libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libcairo2 libcups2t64 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0t64 libgtk-3-0t64 libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 libxss1 libxtst6 fonts-liberation fonts-noto-color-emoji'
  return [
    {
      name: 'create the users factory and factory-judge',
      script: `set -e; id ${WSL_FACTORY_USER} >/dev/null 2>&1 || useradd --uid ${WSL_FACTORY_UID} --create-home --shell /bin/bash ${WSL_FACTORY_USER}; id ${WSL_JUDGE_USER} >/dev/null 2>&1 || useradd --uid ${WSL_JUDGE_UID} --create-home --shell /usr/sbin/nologin ${WSL_JUDGE_USER}; install -d -m 0755 ${WSL_WORK_ROOT}`
    },
    { name: 'install system packages', script: `set -e; export DEBIAN_FRONTEND=noninteractive; apt-get update --error-on=any; apt-get install -y --no-install-recommends ${libs}; rm -rf /var/lib/apt/lists/*` },
    {
      name: `install Node ${pins.node}`,
      script: `set -e; case "$(dpkg --print-architecture)" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) echo "No Node build for this CPU" >&2; exit 1 ;; esac; base="https://nodejs.org/dist/v${pins.node}"; curl -fsSL "$base/SHASUMS256.txt" | grep "linux-$arch.tar.xz$" > /tmp/node.sha; file="$(awk '{print $2}' /tmp/node.sha)"; curl -fsSL "$base/$file" -o "/tmp/$file"; (cd /tmp && sha256sum -c node.sha); tar -xJf "/tmp/$file" --strip-components=1 -C /usr/local --exclude=CHANGELOG.md --exclude=LICENSE --exclude=README.md; rm -f "/tmp/$file" /tmp/node.sha; node --version`
    },
    { name: `install Claude Code ${pins.claude}`, script: `set -e; npm install -g "@anthropic-ai/claude-code@${pins.claude}"; claude --version` },
    {
      name: `install the judge runner (Playwright ${pins.playwright}, vitest ${pins.vitest}) at ${WSL_JUDGE_DIR}`,
      script: `set -e; export PLAYWRIGHT_BROWSERS_PATH=${WSL_BROWSERS}; mkdir -p ${WSL_JUDGE_DIR} && cd ${WSL_JUDGE_DIR} && { test -f package.json || npm init -y >/dev/null; }; npm install --no-audit --no-fund --ignore-scripts "@playwright/test@${pins.playwright}" "vitest@${pins.vitest}"; ./node_modules/.bin/playwright install chromium; ln -sfn ${WSL_JUDGE_DIR}/node_modules /node_modules; chown -R root:root ${WSL_JUDGE_DIR}; chmod -R a+rX,go-w ${WSL_JUDGE_DIR} ${WSL_BROWSERS}; test "$(node -p "require('${WSL_JUDGE_DIR}/node_modules/vitest/package.json').version")" = "${pins.vitest}"`
    }
  ]
}

/** A TCP connection to Ubuntu's archive from the distro, with bash's own /dev/tcp (nothing is installed yet). */
export const REACH_SCRIPT = 'timeout 20 bash -c "exec 3<>/dev/tcp/archive.ubuntu.com/80"'
export const NO_INTERNET =
  'the WSL VM has no internet access (names resolve but connections time out), so nothing can be downloaded. WSL’s network often stops after the computer sleeps or changes network: `wsl --shutdown` (it stops every distro and Docker Desktop) and run wsl-setup again'

export interface WslSetupDeps extends WslDeps {
  logFile: string
  onOutput?: (chunk: string) => void
  platform?: string
}

/** Creates and sets up the distro, step by step; stops at the first step that fails and says which. */
export async function setupWsl(d: WslSetupDeps): Promise<SetupStep[]> {
  const steps: SetupStep[] = []
  await mkdir(path.dirname(d.logFile), { recursive: true }).catch(() => undefined)
  const say = (text: string): void => {
    d.onOutput?.(text)
    void appendFile(d.logFile, text).catch(() => undefined)
  }
  const done = (s: SetupStep): SetupStep[] => {
    say(`${s.status === 'ok' ? 'ok' : 'PROBLEM'}: ${s.name}${s.detail ? ` (${s.detail})` : ''}\n`)
    steps.push(s)
    return steps
  }
  const run = (name: string, argv: string[], timeoutMs: number) => {
    say(`\n== ${name}\n`)
    return d.exec(d.wslExe, argv, { env: d.env, timeoutMs, onOutput: say })
  }
  if ((d.platform ?? process.platform) !== 'win32') return done({ name: 'wsl', status: 'problem', detail: 'The wsl runner needs Windows with WSL.' })
  say(`Setting up the ${WSL_DISTRO} distro. This can take several minutes; the log is ${d.logFile}\n`)

  // 1. The distro. Another distro of the same base is left alone: the new one has its own name.
  let listed = await d.distros()
  if (listed.includes(WSL_DISTRO)) done({ name: 'distro', status: 'ok', detail: `${WSL_DISTRO} already exists` })
  else {
    const r = await run(`create the distro ${WSL_DISTRO}`, ['--install', WSL_BASE_DISTRO, '--name', WSL_DISTRO, '--no-launch'], 1_800_000)
    listed = await d.distros()
    if (r.code !== 0 && !listed.includes(WSL_DISTRO)) return done({ name: 'create the distro', status: 'problem', detail: firstLine(r.stderr || r.stdout) || `wsl --install exited with ${r.code}` })
    if (!listed.includes(WSL_DISTRO)) return done({ name: 'create the distro', status: 'problem', detail: `wsl --install finished but ${WSL_DISTRO} is not listed` })
    done({ name: 'create the distro', status: 'ok', detail: `${WSL_BASE_DISTRO} as ${WSL_DISTRO}` })
  }

  const script = async (step: { name: string; script: string }): Promise<boolean> => {
    const r = await run(step.name, wslRootArgs(['sh', '-c', step.script]), 1_800_000)
    done(r.code !== 0 ? { name: step.name, status: 'problem', detail: firstLine(r.stderr) || `exited with ${r.code}` } : { name: step.name, status: 'ok', detail: '' })
    return r.code === 0
  }
  const terminate = async (): Promise<boolean> => {
    const stop = await d.exec(d.wslExe, ['--terminate', WSL_DISTRO], { env: d.env, timeoutMs: 60_000 })
    done({ name: 'wsl --terminate', status: stop.code === 0 ? 'ok' : 'problem', detail: stop.code === 0 ? 'stopped; it starts again on the next run' : firstLine(stop.stderr) || `exited with ${stop.code}` })
    return stop.code === 0
  }
  const [users, ...installs] = setupScripts()

  // 2. The users, as root: nothing is downloaded yet.
  if (!(await script(users))) return steps

  // 3. /etc/wsl.conf (its default user is one of them), then a stop so the next start reads it: what is downloaded and installed
  // after this runs with the Windows drives unmounted and Windows programs not runnable.
  const conf = await d.exec(d.wslExe, wslRootArgs(['sh', '-c', 'cat > /etc/wsl.conf']), { env: d.env, timeoutMs: 60_000, stdin: WSL_CONF })
  if (conf.code !== 0) return done({ name: 'write /etc/wsl.conf', status: 'problem', detail: firstLine(conf.stderr) || `exited with ${conf.code}` })
  done({ name: 'write /etc/wsl.conf', status: 'ok', detail: 'Windows drives not mounted, Windows programs not runnable, Windows PATH off, default user factory' })
  if (!(await terminate())) return steps

  // 4. The internet, from inside the VM: names can resolve (WSL forwards DNS on its own) while connections go nowhere.
  const reach = await d.exec(d.wslExe, wslRootArgs(['bash', '-c', REACH_SCRIPT]), { env: d.env, timeoutMs: 60_000 })
  if (reach.code !== 0) return done({ name: 'internet access', status: 'problem', detail: NO_INTERNET })
  done({ name: 'internet access', status: 'ok', detail: 'the distro reaches archive.ubuntu.com' })

  // 5. Packages, Node, Claude Code and the judge's runner, as root.
  for (const step of installs) if (!(await script(step))) return steps

  // 6. Stopped again, so it is not left running.
  await terminate()
  return steps
}
