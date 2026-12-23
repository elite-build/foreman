// The Electron and API starters in the real factory image (docs/research/software-factory-impl-2.md K2): each starter's files, as
// the factory writes them, are installed with the profile's install command and put through the profile's checks, its real
// interface and its acceptance sample. Electron runs under xvfb-run with Playwright's `_electron`, as D24 says.
//
// Opt-in, so `npm test` never starts containers: set FOREMAN_DOCKER_TESTS=1 (PowerShell:
// $env:FOREMAN_DOCKER_TESTS='1'; npx vitest run tests/factoryStarterMore.integration.test.ts). Skipped when `docker version`
// doesn't answer or out/main/factoryProxy.js is missing (`npm run build`). The first run builds the factory image if the daemon
// doesn't have it (minutes). Each profile runs in the sealed box as the stations run it: the profile's own memory, pids and tmpfs
// limits, a read-only root, and the app's internal network, where npm is reached only through the egress proxy's allowlist. The
// containers and networks are removed afterwards.
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { dockerBinary, dockerCli } from '../src/main/cloud/dockerProvider'
import { ensureEgressNetwork, launchProxy, readFactoryProxyBundle } from '../src/main/factoryEgress'
import { ensureFactoryImage } from '../src/main/factoryImage'
import { WORK_PROXY_ENV, ensureInternalNetwork, hostUser, realAppFolder, workOrderRunArgs } from '../src/main/factorySandbox'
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

const bundle = readFactoryProxyBundle(path.join(__dirname, '..', 'out', 'main'))
const skip = process.env.FOREMAN_DOCKER_TESTS !== '1' ? 'set FOREMAN_DOCKER_TESTS=1' : !daemonUp() ? 'docker version didn’t answer: start Docker Desktop' : bundle ? false : 'out/main/factoryProxy.js is missing: run npm run build'

const docker = (args: string[], timeout = 15 * 60_000): string =>
  execFileSync(dockerBinary() as string, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, timeout }).trim()

const PREFIX = 'foreman-factory-it-starter-more'
const folders: string[] = []
const networks: string[] = []
// Of the proxy's variables, the ones a package-registry run gets (as stations/box.ts gives them).
const NETWORK_ENV = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy']

afterAll(async () => {
  for (const name of docker(['ps', '-a', '--filter', `name=${PREFIX}`, '--format', '{{.Names}}'], 60_000).split(/\r?\n/).filter(Boolean)) docker(['rm', '-f', name], 60_000)
  for (const name of networks) {
    try {
      docker(['network', 'rm', name], 60_000)
    } catch {
      // already gone
    }
  }
  for (const f of folders) await rm(f, { recursive: true, force: true })
}, 180_000)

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
  const appId = `it-starter-more-${p.name}`
  const nonce = Math.random().toString(16).slice(2, 8)
  const internal = `${PREFIX}-${p.name}-${nonce}`
  const egress = `${internal}-out`
  networks.push(egress, internal)
  await ensureInternalNetwork(dockerCli, internal, appId)
  await ensureEgressNetwork(dockerCli, egress, appId)
  const runId = 'r-bbbbbbbbbbbb'
  // The registry only: the model host is for the agent's runs, not for an install.
  await launchProxy(dockerCli, { name: `${internal}-proxy`, runId, appId, image: tag, egress, internal }, { v: 1, runId, connectAllow: p.network.allow.filter((h) => h !== 'api.anthropic.com'), modelHosts: ['api.anthropic.com'], model: { upstream: 'echo', key: null, allowPrivateUpstream: false }, budgetMicros: 0 }, bundle as string)
  const proxyEnv = Object.fromEntries(NETWORK_ENV.map((k) => [k, WORK_PROXY_ENV[k]]))
  const args = workOrderRunArgs({
    name: `${internal}-work`,
    image: tag,
    appFolder: await realAppFolder(dir),
    network: internal,
    user: hostUser(),
    limits: p.container,
    env: { ...p.env, ...proxyEnv },
    labels: { 'foreman.factory.app': appId },
    command: ['bash', '-c', `( ${script(p)} ) 2>&1`],
    mode: 'once'
  })
  const done = await dockerCli.run(args)
  const out = done.stdout.toString('utf8') + done.stderr
  expect(done.code, `${p.name}:
${out.slice(-4000)}`).toBe(0)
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
