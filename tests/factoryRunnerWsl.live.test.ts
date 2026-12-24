// The WSL runner on this computer's real WSL (decision 2026-12-24): `wsl-setup` as the code runs it, the doctor, and runs through
// wslRunner. Off unless FOREMAN_WSL_LIVE=1 on Windows: it creates (or repairs) the `foreman-factory` distro, which downloads several
// hundred megabytes, and it never names another distro. FOREMAN_WSL_LIVE_SETUP=0 skips the setup and uses the distro as it is.
// Nothing here uses Foreman's real data folder: each part has a temporary one.
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { realExec } from '../src/main/factoryHostChecks'
import { WSL_DISTRO, realWslDeps, setupWsl, wslChecks } from '../src/main/factoryWsl'
import { agentBaseEnv } from '../src/main/platform'
import { listWslDistros } from '../src/main/shells'
import { hostEnv } from '../src/main/factoryStations/hostRunner'
import type { BoxRun, StationDeps } from '../src/main/factoryStations/kit'
import { createWslRunner } from '../src/main/factoryStations/wslRunner'
import type { FactoryApp } from '../src/shared/factory'
import { tempDir } from './helpers'

const LIVE = process.env.FOREMAN_WSL_LIVE === '1' && process.platform === 'win32'
const say = (chunk: string): void => void process.stdout.write(chunk)
const deps = () => realWslDeps(realExec, hostEnv(agentBaseEnv()), 'win32')

async function liveRunner() {
  const data = await tempDir('wsl-live-data-')
  const folder = path.join(await tempDir('wsl live app '), "it's here")
  await mkdir(folder, { recursive: true })
  const app = { id: 'livewsl1', name: 'live', folder, profile: null } as unknown as FactoryApp
  const runner = createWslRunner({ dataDir: data, secrets: {} as StationDeps['secrets'] } as StationDeps)
  const run = (command: string[], extra: Partial<BoxRun> = {}) =>
    runner.run({ app, station: 'build', command, proxy: 'none', timeoutMs: 120_000, signal: new AbortController().signal, ...extra } as BoxRun)
  return { folder, run }
}

describe.runIf(LIVE)('the WSL runner on this computer', () => {
  it.runIf(process.env.FOREMAN_WSL_LIVE_SETUP !== '0')('sets up foreman-factory, step by step, and touches no other distro', async () => {
    const wsl = deps()
    const before = await listWslDistros(wsl.wslExe)
    const data = await tempDir('wsl-live-setup-')
    const steps = await setupWsl({ ...wsl, platform: 'win32', logFile: path.join(data, 'factory', 'wsl-setup.log'), onOutput: say })
    say(`\n${steps.map((s) => `${s.status} ${s.name} ${s.detail}`).join('\n')}\n`)
    const after = await listWslDistros(wsl.wslExe)
    expect(after.distros.filter((d) => d !== WSL_DISTRO).sort()).toEqual(before.distros.filter((d) => d !== WSL_DISTRO).sort())
    expect(after.default).toBe(before.default)
    expect(steps.filter((s) => s.status === 'problem')).toEqual([])
  }, 3_600_000)

  it('passes the doctor', async () => {
    const items = await wslChecks(deps())
    say(`${items.map((i) => `${i.status} ${i.name}: ${i.detail}`).join('\n')}\n`)
    expect(items.filter((i) => i.status === 'problem')).toEqual([])
  }, 300_000)

  it('runs a shell line on exactly the app folder, as factory, with a variable passed in WSLENV, and lets the folder go', async () => {
    const { folder, run } = await liveRunner()
    await writeFile(path.join(folder, 'hello.txt'), 'hi from windows\n')
    // A Windows program in the folder: with interop off it must not run from the distro.
    await copyFile(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'), path.join(folder, 'whoami.exe'))
    const line = [
      'id -un',
      'pwd',
      'cat hello.txt',
      'printf "%s\\n" "$LIVE_VAR"',
      'echo "home=$HOME tmp=$TMPDIR"',
      'echo made > out.txt',
      'mountpoint -q /mnt/c && echo C-MOUNTED || echo no-c',
      './whoami.exe >/dev/null 2>&1 && echo INTEROP-RAN || echo no-interop',
      'true'
    ].join('; ')
    const value = 'pass "me" $HOME \\ …'
    const r = await run(['sh', '-c', line], { env: { LIVE_VAR: value } })
    say(`code ${r.code}\n${r.stdout}\n${r.stderr}\n`)
    expect(r.code).toBe(0)
    const lines = r.stdout.trim().split('\n')
    expect(lines[0]).toBe('factory')
    expect(lines[1]).toMatch(/^\/work\/[0-9a-f]{12}$/)
    expect(lines[2]).toBe('hi from windows')
    expect(lines[3]).toBe(value)
    expect(lines[4]).toMatch(/^home=\/work\/[0-9a-f]{12}-home tmp=\/work\/[0-9a-f]{12}-home\/tmp$/)
    expect(r.stdout).toContain('no-c')
    expect(r.stdout).toContain('no-interop')
    expect(await readFile(path.join(folder, 'out.txt'), 'utf8')).toBe('made\n')
    // the argv reaches Linux whole: quotes, a backslash, a dollar and a newline in one argument
    const odd = 'a "b" \\c $d\ne …'
    const p = await run(['printf', '%s|', odd, 'two words'])
    expect(p.stdout).toBe(`${odd}|two words|`)
    // nothing is left mounted, and no run's home is left
    const left = await realExec(deps().wslExe, ['-d', WSL_DISTRO, '-u', 'root', '--exec', 'sh', '-c', 'grep -c " /work/" /proc/mounts; ls /work | wc -l'], { env: deps().env })
    expect(left.stdout.trim().split(/\s+/)).toEqual(['0', '0'])
  }, 300_000)

  it('kills a process that left the run and dropped its run id, when the run ends', async () => {
    const { run } = await liveRunner()
    const r = await run(['sh', '-c', 'env -u FACTORY_RUN setsid sleep 300 >/dev/null 2>&1 < /dev/null & echo started'])
    expect(r.stdout.trim()).toBe('started')
    const left = await realExec(deps().wslExe, ['-d', WSL_DISTRO, '-u', 'root', '--exec', 'sh', '-c', 'ps -u factory -o comm= | grep -c sleep || true'], { env: deps().env })
    expect(left.stdout.trim()).toBe('0')
  }, 300_000)

  it('runs claude --version as factory (no model call)', async () => {
    const { run } = await liveRunner()
    const r = await run(['claude', '--version'])
    say(`${r.stdout}${r.stderr}`)
    expect(r.code).toBe(0)
    expect(r.stdout).toMatch(/\d+\.\d+\.\d+/)
  }, 300_000)
})
