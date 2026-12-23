// The Electron and API starters in the real factory image (docs/research/software-factory-impl-2.md K2): each starter's files, as
// the factory writes them, are installed with the profile's install command and put through the profile's checks, its real
// interface and its acceptance sample. Electron runs under xvfb-run with Playwright's `_electron`, as D24 says.
//
// Opt-in, so `npm test` never starts containers: set FOREMAN_DOCKER_TESTS=1 (PowerShell:
// $env:FOREMAN_DOCKER_TESTS='1'; npx vitest run tests/factoryStarterMore.integration.test.ts). Skipped when `docker version`
// doesn't answer. The first run builds the factory image if the daemon doesn't have it (minutes). This is not the sealed box
// (the doctor tests that): the container has the network npm needs, and it is removed afterwards.
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { dockerBinary, dockerCli } from '../src/main/cloud/dockerProvider'
import { ensureFactoryImage } from '../src/main/factoryImage'
import { starterFiles } from '../src/main/factoryStarters'
import { API_PROFILE, ELECTRON_PROFILE, type TargetProfile } from '../src/shared/factoryProfiles'

function daemonUp(): boolean {
  const bin = dockerBinary()
  if (!bin) return false
  try {
    execFileSync(bin, ['version', '--format', '{{.Server.Version}}'], { stdio: 'pipe', timeout: 30_000, windowsHide: true })
    return true
  } catch {
    return false
  }
}

const skip = process.env.FOREMAN_DOCKER_TESTS !== '1' ? 'set FOREMAN_DOCKER_TESTS=1' : daemonUp() ? false : 'docker version didn’t answer: start Docker Desktop'

const docker = (args: string[], timeout = 15 * 60_000): string =>
  execFileSync(dockerBinary() as string, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, timeout }).trim()

const containers: string[] = []
const folders: string[] = []

afterAll(async () => {
  for (const name of containers) {
    try {
      docker(['rm', '-f', name], 60_000)
    } catch {
      // already gone
    }
  }
  for (const f of folders) await rm(f, { recursive: true, force: true })
})

/** The shell line that runs a profile's install, checks, real interface and acceptance, stopping at the first failure. */
function script(p: TargetProfile): string {
  const run = (command: string): string => (p.display ? `xvfb-run -a ${command}` : command)
  const steps = [
    ...(p.install ? [p.install] : []),
    // Electron's binary: install scripts are off, so Foreman runs this itself, from the image's cache.
    ...(p.name === 'electron' ? ['node node_modules/electron/install.js'] : []),
    ...p.checks.map((c) => c.command),
    ...(p.realInterface ? [run(p.realInterface.command)] : []),
    ...(p.acceptance ? [run(p.acceptance.command)] : [])
  ]
  return steps.map((s) => `echo "=== ${s}" && ${s}`).join(' && ')
}

async function proveStarter(p: TargetProfile, tag: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), `foreman-factory-starter-${p.name}-`))
  folders.push(dir)
  for (const f of starterFiles(p.starter.id as string)) {
    await mkdir(path.dirname(path.join(dir, f.path)), { recursive: true })
    await writeFile(path.join(dir, f.path), f.text)
  }
  const name = `foreman-factory-it-starter-${p.name}-${Math.random().toString(16).slice(2, 8)}`
  containers.push(name)
  // Not the real box: no read-only root, and the network is the default one. `docker cp` puts the files in without a bind mount.
  docker(['run', '-d', '--name', name, '--pull', 'never', '--user', '1000:1000', '--memory', `${p.container.memoryMb}m`, '--pids-limit', String(p.container.pids), ...Object.entries(p.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), tag, 'sleep', 'infinity'], 120_000)
  docker(['exec', '--user', '0', name, 'chown', '1000:1000', '/work'], 60_000)
  docker(['cp', `${dir}${path.sep}.`, `${name}:/work`], 120_000)
  docker(['exec', '--user', '0', name, 'chown', '-R', '1000:1000', '/work'], 60_000)
  const out = docker(['exec', '-w', '/work', name, 'bash', '-c', `( ${script(p)} ) 2>&1`])
  process.stderr.write(`${p.name} starter:\n${out.split(/\r?\n/).filter((l) => l.startsWith('===')).join('\n')}\n`)
  return out
}

describe.skipIf(skip)('the starters pass their own checks in the real factory image', () => {
  let tagPromise: Promise<string> | undefined
  const image = (): Promise<string> => (tagPromise ??= ensureFactoryImage(dockerCli, undefined, 'starter-more-it'))

  it('electron: install, checks, build, then the app under xvfb with _electron, and the acceptance sample', async () => {
    const out = await proveStarter(ELECTRON_PROFILE, await image())
    expect(out).toMatch(/1 passed/)
    expect(out).toMatch(/"status": "expected"/)
    expect(out).toContain('S0: the window names the app')
  }, 30 * 60_000)

  it('api: install, checks, build, then the service on 127.0.0.1 and the acceptance sample', async () => {
    const out = await proveStarter(API_PROFILE, await image())
    expect(out).toContain('"status":"passed"')
    expect(out).toContain('S0: the service says it is healthy')
  }, 30 * 60_000)
})
