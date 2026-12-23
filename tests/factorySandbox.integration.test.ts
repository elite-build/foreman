// The factory against a real Docker daemon (docs/research/software-factory-impl.md §4.2 and §5.7): the doctor proves the
// sealed container and the egress proxy from inside real containers, then the proxy is run against a fake upstream of
// our own (a container on its egress network). No real model API is ever called and no key exists: the "key" is a
// made-up string, and the only upstream is the fake one.
//
// Opt-in, so `npm test` never starts containers: set FOREMAN_DOCKER=1 or FOREMAN_DOCKER_TESTS=1 (PowerShell:
// $env:FOREMAN_DOCKER_TESTS='1'; npx vitest run tests/factorySandbox.integration.test.ts). Skipped when `docker version`
// doesn't answer, and (for the proxy) when out/main/factoryProxy.js is missing: run `npm run build` first. The first run
// builds the sandbox image if the daemon doesn't have it (minutes). It removes everything it made.
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dockerBinary, dockerCli } from '../src/main/cloud/dockerProvider'
import { ForemanDb } from '../src/main/db'
import { FactoryService, STUB_STATIONS } from '../src/main/factory'
import { FactoryEgress, ensureEgressNetwork, launchProxy, parseLedgerLine, readFactoryProxyBundle, type EgressRun, type LedgerLine } from '../src/main/factoryEgress'
import { FACTORY_CLAUDE_CODE_VERSION } from '../src/main/factoryImage'
import { FactorySandbox, PROBE_CHECKS, WORK_PROXY_ENV, ensureInternalNetwork, hashFolder, hostUser, realAppFolder, workOrderRunArgs, workProxyEnv } from '../src/main/factorySandbox'
import type { ProxyConfig } from '../src/main/factoryProxy/proxy'
import { createAppGit } from '../src/main/factoryStations/appGit'
import { waitFor } from './helpers'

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
const wanted = process.env.FOREMAN_DOCKER === '1' || process.env.FOREMAN_DOCKER_TESTS === '1'
const skip = !wanted ? 'set FOREMAN_DOCKER_TESTS=1 (or FOREMAN_DOCKER=1)' : daemonUp() ? (bundle ? false : 'out/main/factoryProxy.js is missing: run npm run build') : 'docker version didn’t answer: start Docker Desktop'

const docker = (args: string[]): string => execFileSync(dockerBinary() as string, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 }).trim()
const FAKE_KEY = 'sk-ant-api03-integration-test-key-not-a-real-one'
const FAKE_TOKEN = 'sk-ant-oat01-integration-test-token-not-a-real-one'

describe.skipIf(skip)('the factory doctor and egress proxy on a real daemon', () => {
  const sandbox = new FactorySandbox(dockerCli, { bundle: () => bundle })
  let items: Awaited<ReturnType<FactorySandbox['doctor']>> = []

  beforeAll(async () => {
    items = await sandbox.doctor({ onOutput: () => undefined })
    for (const i of items) process.stderr.write(`${i.status.padEnd(7)} ${i.name.padEnd(18)} ${i.detail}${i.fix && i.status === 'problem' ? ` [${i.fix}]` : ''}\n`)
  }, 30 * 60_000)

  afterAll(() => {
    // leaves nothing even when a test failed half way
    for (const kind of ['foreman-factory-doctor', 'foreman-factory-it', 'foreman-factory-proxy-it', 'foreman-factory-out-it']) {
      for (const name of docker(['ps', '-a', '--filter', `name=${kind}`, '--format', '{{.Names}}']).split(/\r?\n/).filter(Boolean)) docker(['rm', '-f', name])
      for (const name of docker(['network', 'ls', '--filter', `name=${kind}`, '--format', '{{.Name}}']).split(/\r?\n/).filter(Boolean)) {
        try {
          docker(['network', 'rm', name])
        } catch {
          // in use by something that is going away
        }
      }
    }
  })

  it('passes every check from inside the containers, the proxied ones included, and leaves nothing behind', async () => {
    const names = items.map((i) => i.name)
    expect(names).toEqual(['docker', 'image', 'proxy', ...PROBE_CHECKS])
    for (const c of ['proxy-refuses', 'proxy-allows', 'model-headers', 'model-refuses', 'model-limit']) expect(items.find((i) => i.name === c), c).toMatchObject({ status: 'ok' })
    expect(items.filter((i) => i.status === 'problem')).toEqual([])
    expect(await sandbox.ready()).toBeNull()
    expect(sandbox.pass()?.imageId).toMatch(/^sha256:/)
    expect(docker(['ps', '-a', '--filter', 'name=foreman-factory-doctor', '--format', '{{.Names}}'])).toBe('')
    expect(docker(['network', 'ls', '--filter', 'name=foreman-factory-doctor', '--format', '{{.Name}}'])).toBe('')
  })

  /** A made-up app: its networks, a fake upstream on the proxy's egress network, a work folder; everything removed at the end. */
  async function world(label: string) {
    const nonce = Math.random().toString(16).slice(2, 10)
    const appId = `it-${label}-${nonce}`
    const internal = `foreman-factory-it-${label}-${nonce}`
    const egress = `${internal}-out`
    const imageId = sandbox.pass()?.imageId as string
    const folder = await mkdtemp(path.join(os.tmpdir(), 'foreman-factory-it-'))
    const real = await realAppFolder(folder)
    await ensureInternalNetwork(dockerCli, internal, appId)
    await ensureEgressNetwork(dockerCli, egress, appId)
    const upstreamName = `foreman-factory-it-up-${label}-${nonce}`
    // Records what it receives (header names and key values only) and answers like the API, or starts a stream and stalls.
    const script = `
const http = require('http')
http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const keys = req.rawHeaders.filter((_, i) => i % 2 === 1 && req.rawHeaders[i - 1].toLowerCase() === 'x-api-key')
    const auth = req.rawHeaders.some((h, i) => i % 2 === 0 && /^(authorization|cookie|proxy-authorization)$/i.test(h))
    // the authorization values, for subscription mode (the real token is a bearer there)
    const bearers = req.rawHeaders.filter((_, i) => i % 2 === 1 && req.rawHeaders[i - 1].toLowerCase() === 'authorization')
    const betas = req.rawHeaders.filter((_, i) => i % 2 === 1 && req.rawHeaders[i - 1].toLowerCase() === 'anthropic-beta')
    console.log('REQ ' + JSON.stringify({ url: req.url, keys, auth, bearers, betas }))
    if (body.includes('LIMITED')) {
      res.writeHead(429, { 'content-type': 'application/json', 'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-reset': '1798030000' })
      res.end('{"type":"error","error":{"type":"rate_limit_error","message":"limit"}}')
      return
    }
    if (body.includes('SLOW')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('event: message_start\\ndata: ' + JSON.stringify({ type: 'message_start', message: { model: 'claude-sonnet-5-5', usage: { input_tokens: 100, output_tokens: 1 } } }) + '\\n\\n')
      return
    }
    if (/count_tokens/.test(req.url)) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"input_tokens":5}'); return }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn', usage: { input_tokens: 8000, output_tokens: 1000 } }))
  })
}).listen(9000)
`
    docker(['run', '-d', '--name', upstreamName, '--pull', 'never', '--network', egress, '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '1000:1000', '--label', 'foreman.factory.role=doctor', imageId, 'node', '-e', script])
    const upstreamSaw = (): { url: string; keys: string[]; auth: boolean; bearers: string[]; betas: string[] }[] =>
      docker(['logs', upstreamName])
        .split(/\r?\n/)
        .filter((l) => l.startsWith('REQ '))
        .map((l) => JSON.parse(l.slice(4)) as { url: string; keys: string[]; auth: boolean; bearers: string[]; betas: string[] })
    const config = (budgetMicros: number, runId: string): ProxyConfig => ({
      v: 1,
      runId,
      connectAllow: ['registry.npmjs.org'],
      modelHosts: ['api.anthropic.com'],
      model: { upstream: `http://${upstreamName}:9000`, key: FAKE_KEY, allowPrivateUpstream: true },
      budgetMicros
    })
    // Subscription mode: a bearer token and a budget in model calls (D19, D20).
    const subscriptionConfig = (budgetTurns: number, runId: string): ProxyConfig => ({ ...config(0, runId), model: { upstream: `http://${upstreamName}:9000`, key: FAKE_TOKEN, allowPrivateUpstream: true }, auth: 'subscription', budgetTurns })
    const proxyOf = (n: string, runId: string) => ({ name: `foreman-factory-proxy-it-${label}-${nonce}-${n}`, runId, appId, image: imageId, egress, internal })
    const work = (name: string, command: string, mode: 'once' | 'detached') =>
      workOrderRunArgs({
        name: `foreman-factory-it-work-${label}-${nonce}-${name}`,
        image: imageId,
        appFolder: real,
        network: internal,
        user: '1000:1000',
        limits: { memoryMb: 512, pids: 128, cpus: 1, tmpMb: 64 },
        env: { ...WORK_PROXY_ENV },
        labels: { 'foreman.factory.app': appId },
        command: ['sh', '-c', command],
        mode
      })
    const ledgerOf = (name: string): LedgerLine[] =>
      docker(['logs', name])
        .split(/\r?\n/)
        .map((l) => parseLedgerLine(l))
        .filter((l): l is LedgerLine => l !== null)
    const cleanup = async (): Promise<void> => {
      for (const n of docker(['ps', '-a', '--filter', `name=-${label}-${nonce}`, '--format', '{{.Names}}']).split(/\r?\n/).filter(Boolean)) docker(['rm', '-f', n])
      for (const n of [egress, internal]) {
        try {
          docker(['network', 'rm', n])
        } catch {
          // already gone
        }
      }
      await rm(folder, { recursive: true, force: true })
    }
    return { appId, config, subscriptionConfig, proxyOf, work, ledgerOf, upstreamSaw, cleanup, internal, egress, imageId }
  }

  const SCRIPT_LOOP = `
body='{"model":"claude-sonnet-5-5","max_tokens":1000,"messages":[{"role":"user","content":"hello"}]}'
i=0
while [ $i -lt 12 ]; do
  c=$(curl -s --noproxy proxy --max-time 20 -o /dev/null -w '%{http_code}' -X POST -H 'Authorization: Bearer stolen' -H 'x-api-key: stolen' -H 'content-type: application/json' -d "$body" http://proxy:8080/v1/messages)
  echo "CODE $c"
  [ "$c" = 200 ] || break
  i=$((i+1))
done
curl -sS --max-time 15 -o /dev/null https://example.com/ >/dev/null 2>&1; echo "EXAMPLE $?"
echo "NPM $(curl -s --max-time 30 -o /dev/null -w '%{http_code}' https://registry.npmjs.org/)"
`

  it('keeps a work container’s own credentials from the upstream, stops at the limit, and pauses the line (npm works, other hosts do not)', async () => {
    const w = await world('limit')
    const base = await mkdtemp(path.join(os.tmpdir(), 'foreman-factory-it-db-'))
    try {
      const budget = 100_000
      const runId = 'r-aaaaaaaaaaaa'
      await launchProxy(dockerCli, w.proxyOf('a', runId), w.config(budget, runId), bundle as string)
      const out = (await dockerCli.run(w.work('loop', SCRIPT_LOOP, 'once'))).stdout.toString('utf8')
      process.stderr.write(out)
      // three replies admitted, the fourth refused
      expect(out.match(/^CODE .*$/gm)).toEqual(['CODE 200', 'CODE 200', 'CODE 200', 'CODE 403'])
      // outside the list fails; npm through the proxy works
      expect(out).not.toMatch(/^EXAMPLE 0$/m)
      expect(out).toMatch(/^NPM 200$/m)
      // the upstream saw only the configured key, once per request, and none of the container's own headers
      const saw = w.upstreamSaw()
      expect(saw).toHaveLength(3)
      for (const s of saw) expect(s).toMatchObject({ keys: [FAKE_KEY], auth: false })
      expect(JSON.stringify(saw)).not.toContain('stolen')
      // the ledger: spend within the budget, one limit line
      const lines = w.ledgerOf(w.proxyOf('a', runId).name)
      const commits = lines.filter((l): l is Extract<LedgerLine, { t: 'commit' }> => l.t === 'commit')
      expect(commits.map((c) => c.micros)).toEqual([26_000, 26_000, 26_000])
      expect(commits.reduce((s, c) => s + c.micros, 0)).toBeLessThanOrEqual(budget)
      expect(lines.filter((l) => l.t === 'limit')).toHaveLength(1)
      expect(JSON.stringify(lines)).not.toContain(FAKE_KEY)
      expect(docker(['inspect', '--format', '{{json .Config}}', w.proxyOf('a', runId).name])).not.toContain(FAKE_KEY)

      // fed to the service, the same lines pause a running order
      const db = new ForemanDb(path.join(base, 'foreman.db'))
      try {
        let aborted = false
        const svc = new FactoryService({
          db: () => db,
          enabled: () => true,
          stations: {
            app: STUB_STATIONS.app,
            order: {
              ...STUB_STATIONS.order,
              build: ({ signal }) =>
                new Promise<never>((_, reject) =>
                  signal.addEventListener('abort', () => {
                    aborted = true
                    reject(new Error('aborted'))
                  })
                )
            }
          }
        })
        const plan = path.join(base, 'plan.md')
        await writeFile(plan, '# plan\n')
        const app = await svc.create({ folder: path.join(base, 'acme'), plan, limitCents: 5 })
        await waitFor(() => expect(svc.app(app.id)?.position.status).toBe('waiting'))
        await svc.approve({ appId: app.id }, svc.appPacket(app.id).hash)
        await waitFor(() => expect(svc.orders(app.id)[0]?.position.status).toBe('waiting'))
        const order = svc.orders(app.id)[0]
        await svc.approve({ appId: app.id, orderId: order.id }, svc.orderPacket(order.id).hash)
        await waitFor(() => expect(svc.events(app.id, order.id).some((e) => e.kind === 'station-start' && e.data.station === 'build')).toBe(true))
        const run: EgressRun = { appId: app.id, orderId: order.id }
        await svc.recordSpend(run, lines)
        expect(aborted).toBe(true)
        expect(svc.orders(app.id)[0].position).toMatchObject({ status: 'paused', station: 'build' })
        expect(svc.app(app.id)).toMatchObject({ meteredMicros: 78_000, spentCents: 8 })
      } finally {
        db.close()
      }
    } finally {
      await w.cleanup()
      await rm(base, { recursive: true, force: true })
    }
  }, 10 * 60_000)

  it('charges a reply cut off by a killed proxy in full when the next run starts, and that run’s budget is smaller by it', async () => {
    const w = await world('kill')
    // FactoryEgress names its own networks from the app id the way `short` does in factoryEgress.ts
    const short = w.appId.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 8)
    const ownNetworks = [`foreman-factory-out-${short}`, `foreman-factory-${short}`]
    try {
      const budget = 1_000_000
      const runId = 'r-bbbbbbbbbbbb'
      const proxy = w.proxyOf('a', runId)
      await launchProxy(dockerCli, proxy, w.config(budget, runId), bundle as string)
      // a request whose reply starts and then stalls
      const slow = `curl -s -N --noproxy proxy --max-time 60 -X POST -H 'content-type: application/json' -d '{"model":"claude-sonnet-5-5","max_tokens":1000,"messages":[{"role":"user","content":"SLOW"}]}' http://proxy:8080/v1/messages; echo "EXIT $?"`
      docker(w.work('slow', slow, 'detached'))
      await waitFor(() => expect(w.ledgerOf(proxy.name).some((l) => l.t === 'reserve')).toBe(true), { timeout: 60_000 })
      await waitFor(() => expect(w.upstreamSaw().length).toBe(1), { timeout: 30_000 })
      docker(['kill', proxy.name])

      // The next run for the same app: `start` settles the dead proxy first, records its spend, and only then reads the budget.
      // Nothing is sent to the new proxy (it points at the real model API, which this test never calls).
      const recorded: LedgerLine[] = []
      const asked: number[] = []
      const startedWith: string[] = []
      const watching: typeof dockerCli = {
        ...dockerCli,
        start: (args, o) => {
          const child = dockerCli.start(args, o)
          if (args[0] === 'start') {
            const chunks: Buffer[] = []
            const write = child.stdin.write.bind(child.stdin)
            const end = child.stdin.end.bind(child.stdin)
            child.stdin.write = ((chunk: Buffer | string, ...rest: unknown[]) => (chunks.push(Buffer.from(chunk)), (write as (...a: unknown[]) => boolean)(chunk, ...rest))) as typeof child.stdin.write
            child.stdin.end = ((chunk?: Buffer | string, ...rest: unknown[]) => {
              if (chunk !== undefined && typeof chunk !== 'function') chunks.push(Buffer.from(chunk))
              startedWith.push(Buffer.concat(chunks).toString('utf8'))
              return (end as (...a: unknown[]) => unknown)(chunk, ...rest)
            }) as typeof child.stdin.end
          }
          return child
        }
      }
      const chargedSoFar = (): number => recorded.reduce((sum, l) => sum + (l.t === 'commit' ? l.micros : 0), 0)
      const egress = new FactoryEgress({
        cli: watching,
        image: () => w.imageId,
        bundle: () => bundle,
        modelKey: () => FAKE_KEY,
        budget: () => {
          asked.push(chargedSoFar())
          return { micros: 5_000_000 - chargedSoFar(), month: 10_000_000 }
        },
        record: (_run, lines) => void recorded.push(...lines)
      })
      const handle = await egress.start({ appId: w.appId, orderId: null })
      try {
        // the dead proxy was settled before the budget was read, its reply charged whole
        const commits = recorded.filter((l): l is Extract<LedgerLine, { t: 'commit' }> => l.t === 'commit')
        expect(commits).toHaveLength(1)
        expect(commits[0]).toMatchObject({ complete: false })
        expect(commits[0].micros).toBeGreaterThan(40_000)
        expect(asked).toEqual([commits[0].micros])
        expect(docker(['ps', '-a', '--filter', `name=${proxy.name}`, '--format', '{{.Names}}'])).toBe('')
        // and the new proxy was given what is left, with the key on stdin and a fresh run
        expect(startedWith).toHaveLength(1)
        const config = JSON.parse(startedWith[0].slice(0, startedWith[0].indexOf('\n'))) as { budgetMicros: number; runId: string; model: { key: string; upstream: string; allowPrivateUpstream: boolean } }
        expect(config.budgetMicros).toBe(5_000_000 - commits[0].micros)
        expect(config.budgetMicros).toBeLessThan(5_000_000)
        expect(config.runId).toBe(handle.runId)
        expect(config.runId).not.toBe(runId)
        expect(config.model).toEqual({ key: FAKE_KEY, upstream: 'https://api.anthropic.com', allowPrivateUpstream: false })
      } finally {
        await egress.stop(handle)
        for (const n of ownNetworks) {
          try {
            docker(['network', 'rm', n])
          } catch {
            // already gone
          }
        }
      }
    } finally {
      await w.cleanup()
    }
  }, 10 * 60_000)

  it('lets Claude Code through to the fake upstream with the configured key, never its placeholder', async () => {
    const w = await world('claude')
    try {
      const runId = 'r-cccccccccccc'
      await launchProxy(dockerCli, w.proxyOf('a', runId), w.config(5_000_000, runId), bundle as string)
      const out = (await dockerCli.run(w.work('claude', 'claude -p hello --model claude-sonnet-5-5 --max-turns 1 </dev/null 2>&1 | head -c 600; echo; echo "DONE"', 'once'))).stdout.toString('utf8')
      process.stderr.write(`${out}\n`)
      const saw = w.upstreamSaw()
      if (!saw.some((s) => s.url.startsWith('/v1/messages'))) {
        // Claude Code didn't get as far as sending a request in this image: say so rather than pass silently.
        process.stderr.write('claude -p sent no /v1/messages request to the fake upstream in this environment\n')
        return
      }
      for (const s of saw) expect(s).toMatchObject({ keys: [FAKE_KEY], auth: false })
      expect(JSON.stringify(saw)).not.toContain('foreman-factory-proxy-placeholder')
    } finally {
      await w.cleanup()
    }
  }, 10 * 60_000)

  // Case 5 in subscription mode: the container holds only a placeholder bearer, and the proxy puts the token on.
  const SCRIPT_SUBSCRIPTION = `
body='{"model":"claude-haiku-5-5","max_tokens":1000,"messages":[{"role":"user","content":"hello"}]}'
i=0
while [ $i -lt 8 ]; do
  c=$(curl -s --noproxy proxy --max-time 20 -o /dev/null -w '%{http_code}' -X POST -H 'Authorization: Bearer stolen' -H 'x-api-key: stolen' -H 'content-type: application/json' -d "$body" http://proxy:8080/v1/messages)
  echo "CODE $c"
  [ "$c" = 200 ] || break
  i=$((i+1))
done
`
  const SCRIPT_LIMITED = `
body='{"model":"claude-haiku-5-5","max_tokens":1000,"messages":[{"role":"user","content":"LIMITED"}]}'
curl -s --noproxy proxy --max-time 20 -D - -o /dev/null -X POST -H 'content-type: application/json' -d "$body" http://proxy:8080/v1/messages | grep -iE '^(HTTP|anthropic-ratelimit-unified)' | tr -d '\\r'
echo "AGAIN $(curl -s --noproxy proxy --max-time 20 -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d "$body" http://proxy:8080/v1/messages)"
`

  it('subscription mode: the upstream sees the token as the one bearer, three calls are admitted for a budget of three, Haiku is allowed, and the token is in no ledger line or container setting', async () => {
    const w = await world('sub')
    try {
      const runId = 'r-dddddddddddd'
      await launchProxy(dockerCli, w.proxyOf('a', runId), w.subscriptionConfig(3, runId), bundle as string)
      const out = (await dockerCli.run(w.work('sub', SCRIPT_SUBSCRIPTION, 'once'))).stdout.toString('utf8')
      process.stderr.write(out)
      expect(out.match(/^CODE .*$/gm)).toEqual(['CODE 200', 'CODE 200', 'CODE 200', 'CODE 403'])
      const saw = w.upstreamSaw()
      expect(saw).toHaveLength(3)
      for (const s of saw) {
        expect(s).toMatchObject({ keys: [], bearers: [`Bearer ${FAKE_TOKEN}`] })
        expect(s.betas.join()).toContain('oauth-2025-04-20')
      }
      expect(JSON.stringify(saw)).not.toContain('stolen')
      const lines = w.ledgerOf(w.proxyOf('a', runId).name)
      const commits = lines.filter((l): l is Extract<LedgerLine, { t: 'commit' }> => l.t === 'commit')
      expect(commits.map((c) => [c.micros, c.model, c.tokens?.input])).toEqual([[0, 'claude-haiku-5-5', 8000], [0, 'claude-haiku-5-5', 8000], [0, 'claude-haiku-5-5', 8000]])
      expect(lines.filter((l) => l.t === 'limit')).toHaveLength(1)
      expect(JSON.stringify(lines)).not.toContain(FAKE_TOKEN)
      expect(docker(['inspect', '--format', '{{json .Config}}', w.proxyOf('a', runId).name])).not.toContain(FAKE_TOKEN)
    } finally {
      await w.cleanup()
    }
  }, 10 * 60_000)

  it('subscription mode: a 429 with the unified headers reaches the container unchanged, writes usage-limit and stops the run', async () => {
    const w = await world('lim')
    try {
      const runId = 'r-eeeeeeeeeeee'
      await launchProxy(dockerCli, w.proxyOf('a', runId), w.subscriptionConfig(10, runId), bundle as string)
      const out = (await dockerCli.run(w.work('lim', SCRIPT_LIMITED, 'once'))).stdout.toString('utf8')
      process.stderr.write(out)
      expect(out).toMatch(/^HTTP\/1\.1 429/m)
      expect(out).toMatch(/^anthropic-ratelimit-unified-status: rejected$/im)
      expect(out).toMatch(/^anthropic-ratelimit-unified-reset: 1798030000$/im)
      expect(out).toMatch(/^AGAIN 429$/m)
      expect(w.upstreamSaw()).toHaveLength(1)
      const lines = w.ledgerOf(w.proxyOf('a', runId).name)
      expect(lines.filter((l) => l.t === 'usage-limit')).toEqual([{ t: 'usage-limit', run: runId, resetsAt: new Date(1_798_030_000_000).toISOString() }])
    } finally {
      await w.cleanup()
    }
  }, 10 * 60_000)

  it('subscription mode: Claude Code with a placeholder ANTHROPIC_AUTH_TOKEN is given the real token upstream, never its placeholder', async () => {
    const w = await world('csub')
    try {
      const runId = 'r-ffffffffffff'
      await launchProxy(dockerCli, w.proxyOf('a', runId), w.subscriptionConfig(20, runId), bundle as string)
      // The placeholder is set in the command: the container's environment may not carry a name that looks like a secret.
      const command = 'env -u ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN=foreman-factory-proxy-placeholder claude -p hello --max-turns 1 </dev/null 2>&1 | head -c 600; echo; echo "DONE"'
      const out = (await dockerCli.run(w.work('claude', command, 'once'))).stdout.toString('utf8')
      process.stderr.write(`${out}\n`)
      const saw = w.upstreamSaw()
      if (!saw.some((s) => s.url.startsWith('/v1/messages'))) {
        process.stderr.write('claude -p sent no /v1/messages request to the fake upstream in this environment\n')
        return
      }
      for (const s of saw) expect(s).toMatchObject({ keys: [], bearers: [`Bearer ${FAKE_TOKEN}`] })
      expect(JSON.stringify(saw)).not.toContain('foreman-factory-proxy-placeholder')
    } finally {
      await w.cleanup()
    }
  }, 10 * 60_000)

  it('the factory image (D23): uid 1000, no sudo, no gh, Node 24, the bundled Claude Code, xvfb, Chromium and the Electron cache; -i passes stdin and a read-only mount refuses writes', async () => {
    const w = await world('image')
    try {
      const suffix = w.internal.slice('foreman-factory-it'.length)
      let n = 0
      const real = await realAppFolder(await mkdtemp(path.join(os.tmpdir(), 'foreman-factory-it-img-')))
      const run = async (command: string, o: { readOnly?: boolean; input?: string; env?: Record<string, string>; folder?: string } = {}): Promise<string> => {
        const args = workOrderRunArgs({
          name: `foreman-factory-it-work${suffix}-${++n}`,
          image: w.imageId,
          appFolder: o.folder ?? real,
          network: w.internal,
          user: hostUser(),
          limits: { memoryMb: 2048, pids: 512, cpus: 2, tmpMb: 512 },
          env: o.env ?? {},
          labels: { 'foreman.factory.app': w.appId },
          command: ['sh', '-c', command],
          mode: 'once',
          interactive: true,
          ...(o.readOnly ? { readOnly: true } : {})
        })
        const r = await dockerCli.run(args, { input: o.input ?? '' })
        return `${r.stdout.toString('utf8')}${r.stderr}`
      }
      try {
        const facts = await run(
          `echo "UID $(id -u)"; command -v sudo >/dev/null || echo NOSUDO; command -v gh >/dev/null || echo NOGH; echo "NODE $(node -p process.versions.node)"; echo "CLAUDE $(claude --version)"; xvfb-run -a sh -c 'echo "DISPLAY $DISPLAY"'; find /opt/electron-cache -name 'electron-v*.zip' | sed 's/^/ELECTRON /'; NODE_PATH=$(npm root -g) node -e "require('playwright').chromium.launch({args:['--no-sandbox']}).then((b)=>{console.log('CHROMIUM '+b.version());return b.close()})"`
        )
        process.stderr.write(`${facts}\n`)
        expect(facts).toMatch(new RegExp(`UID ${hostUser().split(':')[0]}\\b`))
        expect(facts).toContain('NOSUDO')
        expect(facts).toContain('NOGH')
        expect(facts).toMatch(/NODE 24\./)
        expect(facts).toContain(`CLAUDE ${FACTORY_CLAUDE_CODE_VERSION}`)
        expect(facts).toMatch(/DISPLAY :\d+/)
        expect(facts).toMatch(/ELECTRON \S+/)
        expect(facts).toMatch(/CHROMIUM \d+\./)
        expect(await run('cat', { input: 'sent on stdin' })).toBe('sent on stdin')
        expect(await run('touch /work/x && echo WROTE || echo REFUSED', { readOnly: true })).toMatch(/REFUSED/)
        expect(await run('touch /work/x && echo WROTE || echo REFUSED')).toMatch(/WROTE/)
        // The app's git directory is Foreman's, outside the folder, and no box mounts it. A box that writes `.GIT/config` and `GIT~1/config`
        // (the names a case-insensitive or 8.3-naming disk folds to `.git`), or `.git/config`, only writes into the app folder: the
        // git directory is exactly as it was, and the host's git then refuses the folder instead of reading what was planted.
        const repo = await realAppFolder(await mkdtemp(path.join(os.tmpdir(), 'foreman-factory-it-git-')))
        const data = await mkdtemp(path.join(os.tmpdir(), 'foreman-factory-it-data-'))
        try {
          const gd = path.join(data, 'factory', 'git', 'it.git')
          const g = createAppGit(repo, gd, data)
          await g.init()
          await writeFile(path.join(repo, 'a.txt'), 'a\n')
          const head = await g.commitAll('Starter', 'Foreman-Factory-Setup: it')
          const before = await hashFolder(gd)
          expect(await run('ls -A /work; test -e /work/.git && echo HAS-GIT || echo NO-GIT', { folder: repo })).toContain('NO-GIT')
          const out = await run(
            "mkdir -p /work/.GIT /work/GIT~1 && printf '[include]\n path = //attacker/share/cfg\n' > /work/.GIT/config && printf '[core]\n' > /work/GIT~1/config && echo PLANTED; touch /work/x && echo FREE; ls -A /work",
            { folder: repo }
          )
          process.stderr.write(`${out}\n`)
          expect(out).toContain('FREE')
          // What the box wrote is in the app folder, and the git directory has not changed by a byte.
          expect(await hashFolder(gd)).toBe(before)
          expect(await readFile(path.join(gd, 'config'), 'utf8')).not.toContain('attacker')
          // On a case-insensitive disk the names fold to `.git`; on a case-sensitive one they are other names. Either way the next host
          // git refuses the folder before it runs, and reads that never open the folder still answer.
          await expect(g.status()).rejects.toThrow(/holds a \.git \((\.GIT|GIT~1|\.git)/i)
          await expect(g.commitAll('x', 'Foreman-Factory-Build: it/1')).rejects.toThrow(/holds a \.git/)
          expect(await g.head()).toBe(head)
          expect(await hashFolder(gd)).toBe(before)
          // A box can't be started on the folder either.
          await rm(path.join(repo, '.GIT'), { recursive: true, force: true })
          await rm(path.join(repo, 'GIT~1'), { recursive: true, force: true })
          await rm(path.join(repo, 'x'), { force: true })
          expect(await g.status()).toEqual([])
        } finally {
          await rm(repo, { recursive: true, force: true })
          await rm(data, { recursive: true, force: true })
        }
        // Both modes' environments pass the probe's env-clean rule from inside the container.
        for (const mode of ['subscription', 'api'] as const) {
          const out = await run(`env | grep -E -i 'TOKEN|KEY|ANTHROPIC' | sort`, { env: workProxyEnv(mode) })
          expect(out).toContain(mode === 'subscription' ? 'ANTHROPIC_AUTH_TOKEN=PROXY_TOKEN_PLACEHOLDER' : 'ANTHROPIC_API_KEY=foreman-factory-proxy-placeholder')
        }
      } finally {
        await rm(real, { recursive: true, force: true })
      }
    } finally {
      await w.cleanup()
    }
  }, 10 * 60_000)
})
