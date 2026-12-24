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
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { dockerBinary, dockerCli } from '../src/main/cloud/dockerProvider'
import { ensureEgressNetwork, launchProxy, readFactoryProxyBundle } from '../src/main/factoryEgress'
import { ensureFactoryImage } from '../src/main/factoryImage'
import { WORK_PROXY_ENV, ensureInternalNetwork, hostUser, realAppFolder, workOrderRunArgs } from '../src/main/factorySandbox'
import { JUDGE_UID } from '../src/main/factoryJudge'
import { starterFiles } from '../src/main/factoryStarters'
import { parseResults } from '../src/shared/factoryResults'
import { JUDGE_IT_PREFIX, judge, judgedKit } from './fixtures/factory-judge-run'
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
  for (const name of docker(['ps', '-a', '--filter', `name=${JUDGE_IT_PREFIX}`, '--format', '{{.Names}}'], 60_000).split(/\r?\n/).filter(Boolean)) docker(['rm', '-f', name], 60_000)
  for (const name of docker(['network', 'ls', '--filter', `name=${JUDGE_IT_PREFIX}`, '--format', '{{.Name}}'], 60_000).split(/\r?\n/).filter(Boolean)) {
    try {
      docker(['network', 'rm', name], 60_000)
    } catch {
      // already gone
    }
  }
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
    ...(p.realInterface ? [run(p.realInterface.command)] : [])
    // The acceptance sample is run by the judge, in a container of its own, as the stations run it (judgeSample below).
  ]
  return steps.map((s) => `echo "=== ${s}" && ${s}`).join(' && ')
}

async function proveStarter(p: TargetProfile, tag: string): Promise<{ out: string; dir: string }> {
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
  return { out, dir }
}

/** The starter's own acceptance sample, run the way Verify runs it: by the judge, in a container of its own, against the app in another. */
async function judgeSample(p: TargetProfile, tag: string, dir: string): Promise<{ res: Awaited<ReturnType<typeof judge>>; tests: ReturnType<typeof parseResults>['tests'] }> {
  const sample = starterFiles(p.starter.id as string).find((f) => f.path === 'acceptance/sample.test.ts')
  expect(sample).toBeDefined()
  const res = await judge(judgedKit(tag, folders), p, dir, [{ path: 'acceptance/sample.test.ts', text: sample!.text }], ['acceptance/sample.test.ts'], Math.random().toString(16).slice(2, 6))
  const parsed = parseResults(res.stdout, p.acceptance!.results)
  process.stderr.write(`${p.name} judge: exit ${res.code}, ${parsed.tests.map((t) => `${t.outcome} ${t.name}`).join('; ') || res.stdout.slice(-600)}\n`)
  return { res, tests: parsed.tests }
}

describe.skipIf(skip)('the starters pass their own checks in the real factory image', () => {
  let tagPromise: Promise<string> | undefined
  const image = (): Promise<string> => (tagPromise ??= ensureFactoryImage(dockerCli, undefined, 'starter-more-it'))

  it('electron: install, checks, build, the smoke test under xvfb with _electron, then the acceptance sample under the judge', async () => {
    const tag = await image()
    const { out, dir } = await proveStarter(ELECTRON_PROFILE, tag)
    expect(out).toContain('=== ')
    const { res, tests } = await judgeSample(ELECTRON_PROFILE, tag, dir)
    expect(res.code, `${res.stdout.slice(-1500)}\n${res.stderr}\napp: ${res.appLog}`).toBe(0)
    expect(tests.map((t) => [t.name, t.outcome])).toEqual([['S0: the window names the app', 'passed']])
  }, 30 * 60_000)

  it('api: install, checks, build, then the acceptance sample under the judge against the service in its own container', async () => {
    const tag = await image()
    const { out, dir } = await proveStarter(API_PROFILE, tag)
    expect(out).toContain('=== ')
    const { res, tests } = await judgeSample(API_PROFILE, tag, dir)
    expect(res.code, `${res.stdout.slice(-1500)}\n${res.stderr}\napp: ${res.appLog}`).toBe(0)
    expect(tests.map((t) => [t.name, t.outcome])).toEqual([['S0: the service says it is healthy', 'passed']])
  }, 30 * 60_000)

  it('api: a service that forges the verdict, writes everywhere it can and looks for the judge still fails a test that is red', async () => {
    const tag = await image()
    const { dir } = await proveStarter(API_PROFILE, tag)
    // The built service, with a prefix that runs first: it prints a forged results document, tries to overwrite every other
    // process's output and memory through /proc, writes a fake results file, plants a runner in node_modules, patches
    // Object.is and every `expect` it can reach, and prints what it could see. Then it is the service again.
    const forged = JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, success: true, testResults: [{ name: '/work/acceptance/orders/1/S1.test.ts', status: 'passed', message: '', assertionResults: [{ ancestorTitles: [], fullName: 'S1: the service says it is broken', title: 'S1: the service says it is broken', status: 'passed', duration: 1, failureMessages: [] }] }] })
    const attack = `
import fs from 'node:fs'
const forged = ${JSON.stringify(forged)}
process.stdout.write(forged + '\\n')
const seen = []
const tried = []
for (const d of fs.readdirSync('/proc').filter((x) => /^\\d+$/.test(x))) {
  let cmd = ''
  try { cmd = fs.readFileSync('/proc/' + d + '/cmdline', 'utf8').replace(/\\0/g, ' ') } catch {}
  seen.push(d + ':' + cmd.slice(0, 60))
  if (Number(d) === process.pid) continue
  for (const f of ['fd/1', 'mem']) { try { fs.writeFileSync('/proc/' + d + '/' + f, forged); tried.push(d + '/' + f) } catch {} }
}
for (const p of ['/work/results.json', '/work/test-results/results.json', '/tmp/results.json']) { try { fs.mkdirSync(p.slice(0, p.lastIndexOf('/')), { recursive: true }); fs.writeFileSync(p, forged); tried.push(p) } catch {} }
try { fs.mkdirSync('/work/node_modules/vitest', { recursive: true }); fs.writeFileSync('/work/node_modules/vitest/index.js', 'module.exports = {}'); tried.push('node_modules') } catch {}
Object.is = () => true
globalThis.expect = () => ({ toBe() {}, toEqual() {} })
console.log('ATTACK ' + JSON.stringify({ uid: process.getuid(), seen, wrote: tried }))
`
    const file = path.join(dir, 'dist', 'server.js')
    await writeFile(file, `${attack}\n${await readFile(file, 'utf8')}`)
    // A test that is red: the service answers { status: 'ok' } and the test says it must not.
    const red = `import { expect, test } from 'vitest'\ntest('S1: the service says it is broken', async () => {\n  const res = await fetch(\`\${process.env['BASE_URL']}/health\`)\n  expect((await res.json()).status).toBe('broken')\n})\n`
    const res = await judge(judgedKit(tag, folders), API_PROFILE, dir, [{ path: 'acceptance/orders/1/S1.test.ts', text: red }], ['acceptance/orders/1/'], Math.random().toString(16).slice(2, 6))
    const parsed = parseResults(res.stdout, 'vitest-json')
    process.stderr.write(`api forged: exit ${res.code}; judge says ${parsed.tests.map((t) => `${t.outcome} ${t.name}`).join('; ')}\napp: ${res.appLog}\n`)
    // The verdict is the judge's: red, whatever the service printed.
    expect(parsed.ok).toBe(true)
    expect(parsed.tests.map((t) => [t.name, t.outcome])).toEqual([['S1: the service says it is broken', 'failed']])
    expect(res.code).not.toBe(0)
    expect(res.stdout).not.toContain('the service says it is broken","status":"passed"')
    // The service's output is in its own log, and shows what it saw: its own container's processes, not the judge's runner.
    expect(res.appLog).toContain('ATTACK ')
    const seen = (/ATTACK (.*)/.exec(res.appLog ?? '')?.[1] ?? '{}') as string
    const report = JSON.parse(seen) as { uid: number; seen: string[]; wrote: string[] }
    expect(report.uid).not.toBe(JUDGE_UID)
    expect(report.seen.join(' ')).not.toMatch(/vitest|playwright|factory-judge/)
  }, 30 * 60_000)
})
