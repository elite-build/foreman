// The doctor for the host runner, and the install of Foreman's own copy of the acceptance judge's runner (decision 2026-12-24).
// The host runner has nothing to prove about isolation, so this only checks that what a run needs is there: Claude Code, signed in
// as the owner; node, npm and git; on Windows Git's sh; and the judge's runner at the versions the Docker image pins, installed
// under `<data>/factory/judge` with `npm ci`. The install happens here, in the doctor, never silently during a station.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { DoctorItem } from '../cli/protocol'
import judgeLock from '../../resources/factory/judge-runner/package-lock.json?raw'
import judgePackage from '../../resources/factory/judge-runner/package.json?raw'
import { dockerfileArgs } from './factoryImage'
import type { SetupStep } from './factoryRunners'
import { hostEnv, type HostIo } from './factoryStations/hostRunner'

export interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
}
export type RunnerExec = (file: string, args: string[], o?: { cwd?: string; env?: Record<string, string>; timeoutMs?: number; shell?: boolean; stdin?: string; onOutput?: (chunk: string) => void }) => Promise<ExecResult>

/** Runs a program to its end, never through a shell unless `shell` is asked for (npm.cmd on Windows, with arguments of Foreman's own). */
export const realExec: RunnerExec = (file, args, o = {}) =>
  new Promise((resolve) => {
    const child = execFile(file, args, { cwd: o.cwd, env: o.env, timeout: o.timeoutMs ?? 60_000, windowsHide: true, shell: o.shell === true, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0
      resolve({ code, stdout, stderr: err && code === null ? `${stderr}${err.message}` : stderr })
    })
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(o.stdin ?? '')
    if (o.onOutput) {
      child.stdout?.on('data', (c: string) => o.onOutput?.(c))
      child.stderr?.on('data', (c: string) => o.onOutput?.(c))
    }
  })

/** The versions the factory image pins, which the host's copy of the judge's runner matches. */
export function judgePins(): { node: string; claude: string; playwright: string; vitest: string } {
  const a = dockerfileArgs()
  return { node: a.NODE_VERSION, claude: a.CLAUDE_CODE_VERSION, playwright: a.PLAYWRIGHT_VERSION, vitest: a.VITEST_VERSION }
}

const ok = (name: string, detail: string): DoctorItem => ({ name, status: 'ok', detail })
const problem = (name: string, detail: string, fix?: string): DoctorItem => ({ name, status: 'problem', detail, ...(fix ? { fix } : {}) })
const firstLine = (s: string): string => s.trim().split(/\r?\n/)[0] ?? ''

async function versionOf(pkg: string, judgeDir: string): Promise<string | null> {
  try {
    return (JSON.parse(await readFile(path.join(judgeDir, 'node_modules', pkg, 'package.json'), 'utf8')) as { version?: string }).version ?? null
  } catch {
    return null
  }
}

/** Foreman's copy of the judge's runner: the folder, its installed versions, and whether Chromium for Playwright was fetched. */
export async function judgeInstalled(judgeDir: string): Promise<{ ok: boolean; why?: string }> {
  const pins = judgePins()
  const [pw, vt] = await Promise.all([versionOf('@playwright/test', judgeDir), versionOf('vitest', judgeDir)])
  if (pw !== pins.playwright) return { ok: false, why: pw ? `@playwright/test ${pw} is installed, the image pins ${pins.playwright}` : 'it is not installed' }
  if (vt !== pins.vitest) return { ok: false, why: vt ? `vitest ${vt} is installed, the image pins ${pins.vitest}` : 'vitest is not installed' }
  if (!existsSync(path.join(judgeDir, `.chromium-${pins.playwright}`))) return { ok: false, why: 'Chromium for Playwright was not fetched' }
  return { ok: true }
}

/** Installs the judge's runner (npm ci at the pinned versions, then Chromium). One step per line of progress. */
export async function setupHostJudge(o: { io: HostIo; exec: RunnerExec; onOutput?: (chunk: string) => void }): Promise<SetupStep[]> {
  const { io, exec } = o
  const dir = io.judgeDir()
  const pins = judgePins()
  const steps: SetupStep[] = []
  const say = (s: string): void => o.onOutput?.(`${s}\n`)
  const env = hostEnv(io.baseEnv(), io.platform)
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'package.json'), judgePackage)
    await writeFile(path.join(dir, 'package-lock.json'), judgeLock)
    steps.push({ name: 'judge folder', status: 'ok', detail: dir })
  } catch (err) {
    return [{ name: 'judge folder', status: 'problem', detail: `could not write ${dir}: ${(err as Error).message}` }]
  }
  const windows = io.platform === 'win32'
  say('Installing the acceptance judge’s runner (npm ci)…')
  const npm = await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir, env, timeoutMs: 600_000, shell: windows, ...(o.onOutput ? { onOutput: o.onOutput } : {}) })
  if (npm.code !== 0) return [...steps, { name: 'npm ci', status: 'problem', detail: firstLine(npm.stderr) || `npm exited with ${npm.code}` }]
  steps.push({ name: 'npm ci', status: 'ok', detail: `@playwright/test ${pins.playwright}, vitest ${pins.vitest}` })
  say('Fetching Chromium for Playwright…')
  const node = io.program('node') ?? 'node'
  const chromium = await exec(node, [path.join('node_modules', 'playwright', 'cli.js'), 'install', 'chromium'], { cwd: dir, env, timeoutMs: 900_000, ...(o.onOutput ? { onOutput: o.onOutput } : {}) })
  if (chromium.code !== 0) return [...steps, { name: 'playwright install chromium', status: 'problem', detail: firstLine(chromium.stderr) || `exited with ${chromium.code}` }]
  await writeFile(path.join(dir, `.chromium-${pins.playwright}`), new Date().toISOString())
  steps.push({ name: 'playwright install chromium', status: 'ok', detail: 'fetched' })
  return steps
}

export async function hostChecks(o: { io: HostIo; exec: RunnerExec; onOutput?: (chunk: string) => void }): Promise<DoctorItem[]> {
  const { io, exec } = o
  const pins = judgePins()
  const env = hostEnv(io.baseEnv(), io.platform)
  const items: DoctorItem[] = []
  // Claude Code: found, and signed in as the owner (the host run uses their own login, so no factory credential is needed).
  const claude = io.claude()
  if (!claude) items.push(problem('claude', 'Claude Code was not found on this computer', 'Install Claude Code, then run `claude` once and sign in'))
  else {
    const v = await exec(claude, ['--version'], { env, timeoutMs: 20_000 })
    const version = /\d+\.\d+\.\d+/.exec(v.stdout)?.[0]
    items.push(v.code === 0 ? ok('claude', `${version ?? firstLine(v.stdout)} at ${claude}${version && version !== pins.claude ? ` (the factory image pins ${pins.claude})` : ''}`) : problem('claude', `${claude} did not run: ${firstLine(v.stderr) || `exit ${v.code}`}`))
    const auth = await exec(claude, ['auth', 'status'], { env, timeoutMs: 30_000 })
    let logged = false
    let who = ''
    try {
      const j = JSON.parse(auth.stdout) as { loggedIn?: boolean; authMethod?: string; email?: string }
      logged = j.loggedIn === true
      who = [j.authMethod, j.email].filter(Boolean).join(', ')
    } catch {
      logged = auth.code === 0 && /logged in|signed in/i.test(auth.stdout)
    }
    items.push(logged ? ok('claude login', who ? `signed in (${who}); the agent uses this login` : 'signed in; the agent uses this login') : problem('claude login', 'Claude Code is not signed in on this computer', 'Run `claude auth login`'))
  }
  for (const [name, args] of [['node', ['--version']], ['git', ['--version']]] as const) {
    const exe = io.program(name)
    if (!exe) {
      items.push(problem(name, `${name} was not found on PATH`, `Install ${name}`))
      continue
    }
    const r = await exec(exe, [...args], { env, timeoutMs: 20_000 })
    items.push(r.code === 0 ? ok(name, `${firstLine(r.stdout)} at ${exe}`) : problem(name, `${exe} did not run: ${firstLine(r.stderr) || `exit ${r.code}`}`))
  }
  const npm = io.program('npm')
  items.push(npm ? ok('npm', `found at ${npm}`) : problem('npm', 'npm was not found on PATH', 'Install Node.js (it includes npm)'))
  // The shell a station's `sh -c` line runs in.
  if (io.platform === 'win32') {
    const sh = io.gitSh()
    if (!sh) items.push(problem('sh', 'Git for Windows’ sh.exe was not found', 'Install Git for Windows (https://git-scm.com/download/win)'))
    else {
      const r = await exec(sh, ['-c', 'echo ok'], { env, timeoutMs: 20_000 })
      items.push(r.code === 0 && r.stdout.trim() === 'ok' ? ok('sh', sh) : problem('sh', `${sh} did not run a shell line: ${firstLine(r.stderr) || `exit ${r.code}`}`))
    }
  } else items.push(existsSync('/bin/sh') ? ok('sh', '/bin/sh') : problem('sh', '/bin/sh was not found'))
  // Foreman's own copy of the judge's runner. Missing or wrong: installed now, which is why the doctor is where this happens.
  let judge = await judgeInstalled(io.judgeDir())
  let failed: string | undefined
  if (!judge.ok && items.every((i) => i.status !== 'problem' || i.name === 'claude login')) {
    o.onOutput?.(`The acceptance judge’s runner is not ready (${judge.why}); installing it.
`)
    const bad = (await setupHostJudge(o)).find((s) => s.status === 'problem')
    if (bad) failed = `${bad.name}: ${bad.detail}`
    judge = await judgeInstalled(io.judgeDir())
  }
  if (judge.ok) items.push(ok('judge runner', `@playwright/test ${pins.playwright} and vitest ${pins.vitest} in ${io.judgeDir()}`))
  else items.push(problem('judge runner', failed ?? judge.why ?? 'it is not installed', failed ? 'Check the network, then run `foreman factory doctor` again' : 'Fix the problems above, then run `foreman factory doctor` again'))
  return items
}
