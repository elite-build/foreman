// The web starter's checks in the real, sealed factory box (docs/research/software-factory-impl-2.md §3.5 and §3.6): the starter
// is written to a folder and the profile's install and checks run in a work container of foreman-factory-node exactly as the Setup
// station runs them: the profile's own memory, pids and tmpfs limits, a read-only root, and the app's internal network, where the
// only way to npm is the egress proxy's allowlist. Opt-in, so `npm test` never starts containers or downloads packages: set
// FOREMAN_DOCKER_TESTS=1 (PowerShell: $env:FOREMAN_DOCKER_TESTS='1'; npx vitest run tests/factoryStarter.integration.test.ts).
// Skipped when `docker version` doesn't answer or out/main/factoryProxy.js is missing (`npm run build`). The first run builds
// the image (minutes). It removes its containers and networks; the image is kept, as the doctor keeps it.
import { execFileSync } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { dockerBinary, dockerCli } from '../src/main/cloud/dockerProvider'
import { ensureEgressNetwork, launchProxy, readFactoryProxyBundle } from '../src/main/factoryEgress'
import { ensureFactoryImage } from '../src/main/factoryImage'
import { WORK_PROXY_ENV, ensureInternalNetwork, hostUser, realAppFolder, workOrderRunArgs } from '../src/main/factorySandbox'
import { starterFiles } from '../src/main/factoryStarters'
import { parseResults } from '../src/shared/factoryResults'
import { JUDGE_IT_PREFIX, judge, judgedKit } from './fixtures/factory-judge-run'
import { WEB_PROFILE } from '../src/shared/factoryProfiles'
import { tempDir } from './helpers'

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
const NAME_PREFIX = 'foreman-factory-it-starter'
const docker = (args: string[]): string => execFileSync(dockerBinary() as string, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 }).trim()
// Of the proxy's variables, the ones a package-registry run gets (as stations/box.ts gives them).
const NETWORK_ENV = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy']

describe.skipIf(skip)('the web starter in the sealed factory box', () => {
  const nonce = Math.random().toString(16).slice(2, 8)
  const appId = `it-starter-${nonce}`
  const internal = `${NAME_PREFIX}-${nonce}`
  const egress = `${internal}-out`
  const scratches: string[] = []

  afterAll(() => {
    for (const prefix of [NAME_PREFIX, JUDGE_IT_PREFIX]) for (const name of docker(['ps', '-a', '--filter', `name=${prefix}`, '--format', '{{.Names}}']).split(/\r?\n/).filter(Boolean)) docker(['rm', '-f', name])
    for (const name of [egress, internal, ...docker(['network', 'ls', '--filter', `name=${JUDGE_IT_PREFIX}`, '--format', '{{.Name}}']).split(/\r?\n/).filter(Boolean)]) {
      try {
        docker(['network', 'rm', name])
      } catch {
        // already gone
      }
    }
  }, 120_000)

  it('installs and passes every check under the profile’s real limits, with only the proxy to reach npm', async () => {
    const image = await ensureFactoryImage(dockerCli, (chunk) => process.stderr.write(chunk))
    const folder = await tempDir('factory-starter-')
    try {
      for (const f of starterFiles('web')) {
        const p = path.join(folder, ...f.path.split('/'))
        await mkdir(path.dirname(p), { recursive: true })
        await writeFile(p, f.text)
      }
      const real = await realAppFolder(folder)
      await ensureInternalNetwork(dockerCli, internal, appId)
      await ensureEgressNetwork(dockerCli, egress, appId)
      const runId = 'r-aaaaaaaaaaaa'
      // The registry only: the model host is for the agent's runs, not for an install.
      await launchProxy(dockerCli, { name: `${NAME_PREFIX}-${nonce}-proxy`, runId, appId, image, egress, internal }, { v: 1, runId, connectAllow: WEB_PROFILE.network.allow.filter((h) => h !== 'api.anthropic.com'), modelHosts: ['api.anthropic.com'], model: { upstream: 'echo', key: null, allowPrivateUpstream: false }, budgetMicros: 0 }, bundle as string)
      const proxyEnv = Object.fromEntries(NETWORK_ENV.map((k) => [k, WORK_PROXY_ENV[k]]))
      const steps = [{ name: 'install', command: WEB_PROFILE.install as string }, ...WEB_PROFILE.checks]
      let n = 0
      for (const step of steps) {
        const args = workOrderRunArgs({
          name: `${NAME_PREFIX}-${nonce}-${n++}`,
          image,
          appFolder: real,
          network: internal,
          user: hostUser(),
          limits: WEB_PROFILE.container,
          env: { ...WEB_PROFILE.env, ...proxyEnv },
          labels: { 'foreman.factory.app': appId },
          command: ['sh', '-c', step.command],
          mode: 'once'
        })
        const out = await dockerCli.run(args)
        expect(out.code, `${step.name}:\n${(out.stdout.toString('utf8') + out.stderr).slice(-4000)}`).toBe(0)
      }
      // The acceptance sample, run the way Verify runs it: the built app in its own container (as the app user), Playwright's browser in the
      // judge's (another user, the image's runner, a read-only folder of Foreman's files), meeting over the app's internal network.
      const sample = starterFiles('web').find((f) => f.path === 'acceptance/sample.test.ts')
      expect(sample).toBeDefined()
      const res = await judge(judgedKit(image, scratches), WEB_PROFILE, folder, [{ path: 'acceptance/sample.test.ts', text: sample!.text }], ['acceptance/sample.test.ts'], nonce)
      const parsed = parseResults(res.stdout, WEB_PROFILE.acceptance!.results)
      process.stderr.write(`web judge: exit ${res.code}, ${parsed.tests.map((x) => `${x.outcome} ${x.name}`).join('; ') || res.stdout.slice(-600)}\n`)
      expect(res.code, `${res.stdout.slice(-1500)}\n${res.stderr}\napp: ${res.appLog}`).toBe(0)
      expect(parsed.tests.map((x) => [x.name, x.outcome])).toEqual([['S0: the home page names the app', 'passed']])
    } finally {
      await rm(folder, { recursive: true, force: true }).catch(() => undefined)
      for (const s of scratches) await rm(s, { recursive: true, force: true }).catch(() => undefined)
    }
  }, 30 * 60_000)
})
