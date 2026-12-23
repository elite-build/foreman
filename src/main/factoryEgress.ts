// The main side of the egress proxy (docs/research/software-factory-impl.md §5.3): how its container is built and
// started, how its ledger is read, and how a run's spend is settled. The proxy itself is src/main/factoryProxy/proxy.ts;
// this file imports only types from it, because a value import would make the bundler share a chunk with the app.
//
// The model API key goes into the container over stdin and nowhere else: not in an argument, an environment variable,
// a file or a log line.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { TargetProfile } from '../shared/factoryProfiles'
import { WEB_PROFILE } from '../shared/factoryProfiles'
import { bundleClosure, packageOf } from './agentHost/sandboxPackage'
import type { DockerCli, DockerChild } from './cloud/dockerProvider'
import { WORK_PROXY_ENV, ensureInternalNetwork } from './factorySandbox'
import type { LedgerLine, ProxyConfig, Usage } from './factoryProxy/proxy'

export type { LedgerLine, ProxyConfig, Usage }

/** The hosts the model API answers on. Reached only through the metered model route, never by CONNECT. */
export const MODEL_HOSTS = ['api.anthropic.com']

/** What a profile's network allowance becomes: hosts to tunnel to, and the model hosts taken out of that list. */
export function egressPolicy(p: TargetProfile): { connectAllow: string[]; modelHosts: string[] } {
  const modelHosts = [...MODEL_HOSTS]
  const covers = (entry: string, host: string): boolean => entry === host || (entry.startsWith('*.') && host.endsWith(entry.slice(1)))
  const connectAllow = p.network.allow.map((h) => h.toLowerCase()).filter((h) => !modelHosts.some((m) => covers(h, m)))
  return { connectAllow, modelHosts }
}

/**
 * `node --input-type=module -e <this>`: reads stdin to the end; the first line is the configuration, the rest is the
 * bundle. The bundle goes to /tmp (a tmpfs, the root is read-only), the configuration to globalThis, where the bundle's
 * entry takes it and deletes it. Nothing is in the arguments.
 */
export const PROXY_LOADER =
  "process.stdin.setEncoding('utf8');let d='';for await(const c of process.stdin)d+=c;const i=d.indexOf('\\n');globalThis.__foremanProxy=JSON.parse(d.slice(0,i));await(await import('node:fs/promises')).writeFile('/tmp/proxy.mjs',d.slice(i+1));await import('/tmp/proxy.mjs')"

export interface ProxyContainer {
  // /^foreman-factory-[a-z0-9-]{1,60}$/
  name: string
  // /^r-[0-9a-f]{12}$/
  runId: string
  appId: string
  // The image the doctor tested, by ID
  image: string
  // The proxy's own network, which has a way out
  egress: string
  // The app's internal network, where the work container is; the proxy is on it as `proxy`
  internal: string
  // The work order the run is for, when it is for one (a label, so a settled proxy is charged to the right order)
  orderId?: string
  // 'doctor' for the doctor's throwaway one (swept by that label); default 'proxy'
  role?: 'proxy' | 'doctor'
}

const NAME = /^foreman-factory-[a-z0-9-]{1,60}$/
const RUN_ID = /^r-[0-9a-f]{12}$/
const IMAGE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/
const NETWORK = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/

/** The `docker create` arguments of a proxy container. Throws, listing every problem, when the list isn't what it should be. */
export function proxyRunArgs(p: ProxyContainer): string[] {
  const bad: string[] = []
  if (!NAME.test(p.name)) bad.push('name must be foreman-factory- and up to 60 lower-case letters, digits or dashes')
  if (!RUN_ID.test(p.runId)) bad.push('runId must look like r- and twelve hex digits')
  if (!IMAGE.test(p.image)) bad.push('image must be an image ID or tag, not starting with a dash')
  if (!NETWORK.test(p.egress) || ['host', 'none', 'bridge', 'default'].includes(p.egress)) bad.push('egress must be the proxy’s own network')
  if (!NETWORK.test(p.internal)) bad.push('internal must be a network name')
  if (!p.appId.trim() || /[\r\n\0]/.test(p.appId)) bad.push('appId must not be empty or contain a line break')
  if (bad.length) throw new Error(`Can’t build the proxy container:\n- ${bad.join('\n- ')}`)
  const options = [
    'create', '-i',
    '--name', p.name,
    '--pull', 'never',
    '--network', p.egress,
    '--user', '1000:1000',
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    '--read-only',
    '--tmpfs', '/tmp:rw,nosuid,nodev,size=64m',
    '--pids-limit', '128',
    '--memory', '256m',
    '--memory-swap', '256m',
    '--cpus', '1',
    // It is dual-homed: it must never route between the two networks.
    '--sysctl', 'net.ipv4.ip_forward=0',
    '--sysctl', 'net.ipv6.conf.all.forwarding=0',
    // No --rm: its log (the ledger) must outlive the process.
    '--log-driver', 'json-file',
    '--log-opt', 'max-size=20m',
    '--log-opt', 'max-file=5',
    '--label', `foreman.factory.role=${p.role ?? 'proxy'}`,
    '--label', `foreman.factory.app=${p.appId}`,
    '--label', `foreman.factory.run=${p.runId}`,
    ...(p.orderId ? ['--label', `foreman.factory.order=${p.orderId}`] : []),
    p.image
  ]
  const problems = proxyArgProblems(options)
  if (problems.length) throw new Error(`The proxy container isn’t as it should be:\n- ${problems.join('\n- ')}`)
  return [...options, 'node', '--input-type=module', '-e', PROXY_LOADER]
}

// The options a proxy container uses, and whether each takes a value.
const PROXY_OPTIONS: Record<string, boolean> = {
  '-i': false, '--read-only': false,
  '--name': true, '--pull': true, '--network': true, '--user': true, '--cap-drop': true, '--security-opt': true, '--tmpfs': true,
  '--pids-limit': true, '--memory': true, '--memory-swap': true, '--cpus': true, '--sysctl': true, '--log-driver': true, '--log-opt': true, '--label': true
}

/**
 * An independent check of a proxy's `docker create` options (up to and including the image, not the command after it,
 * which has the `-e` of node's own). One line per problem; empty means as designed.
 */
export function proxyArgProblems(args: readonly string[]): string[] {
  const out: string[] = []
  const pairs = (flag: string): string[] => args.flatMap((a, i) => (a === flag ? [args[i + 1] ?? ''] : a.startsWith(`${flag}=`) ? [a.slice(flag.length + 1)] : []))
  if (args[0] !== 'create') out.push('the first word must be create')
  const forbidden: [string, RegExp][] = [
    ['-e or --env (the key must not be in the environment)', /^(-e|--env)(=|$)/],
    ['--env-file', /^--env-file(=|$)/],
    ['-v or --volume', /^(-v|--volume)(=|$)/],
    ['--mount', /^--mount(=|$)/],
    ['-p or --publish (the proxy must not be reachable from outside)', /^(-p|--publish|-P|--publish-all)(=|$)/],
    ['--privileged', /^--privileged(=|$)/],
    ['--cap-add', /^--cap-add(=|$)/],
    ['--add-host', /^--add-host(=|$)/],
    ['--device', /^--device(=|$)/],
    ['--rm (the log must outlive the container)', /^--rm(=|$)/]
  ]
  for (const [label, re] of forbidden) if (args.some((a) => re.test(a))) out.push(`${label} is not allowed`)
  for (const n of pairs('--network')) if (['host', 'none', 'bridge', 'default'].includes(n.toLowerCase()) || /^container:/i.test(n)) out.push(`--network ${n} is not the proxy’s own network`)
  if (pairs('--network').length !== 1) out.push('the proxy needs exactly one --network at creation')
  for (const f of ['--pid', '--userns', '--ipc', '--uts']) for (const v of pairs(f)) if (v === 'host') out.push(`${f} host is not allowed`)
  if (args.some((a) => /docker\.sock/i.test(a))) out.push('the Docker socket must not be mounted')
  if (args.some((a) => /(seccomp|apparmor)=unconfined/i.test(a))) out.push('an unconfined profile is not allowed')
  if (!args.includes('--read-only')) out.push('missing --read-only')
  const sysctls = pairs('--sysctl')
  for (const s of ['net.ipv4.ip_forward=0', 'net.ipv6.conf.all.forwarding=0']) if (!sysctls.includes(s)) out.push(`missing --sysctl ${s}`)
  for (const s of sysctls) if (!['net.ipv4.ip_forward=0', 'net.ipv6.conf.all.forwarding=0'].includes(s)) out.push(`--sysctl ${s} is not allowed`)
  if (!pairs('--cap-drop').includes('ALL')) out.push('missing --cap-drop ALL')
  if (!pairs('--security-opt').some((v) => v === 'no-new-privileges' || v === 'no-new-privileges=true')) out.push('missing --security-opt no-new-privileges')
  for (const v of pairs('--security-opt')) if (v !== 'no-new-privileges' && v !== 'no-new-privileges=true') out.push(`--security-opt ${v} is not allowed`)
  const users = pairs('--user')
  if (!users.length) out.push('missing --user')
  for (const u of users) {
    const m = /^(\d+):(\d+)$/.exec(u)
    if (!m || Number(m[1]) < 1000) out.push(`--user ${u} must be uid:gid with uid 1000 or more, never root`)
  }
  if (!pairs('--label').some((l) => /^foreman\.factory\.role=(proxy|doctor)$/.test(l))) out.push('missing the foreman.factory.role label')
  if (!pairs('--pids-limit').length || !pairs('--memory').length) out.push('missing --pids-limit or --memory')
  args.forEach((a, i) => {
    if (!a.startsWith('-') || (i > 0 && PROXY_OPTIONS[args[i - 1]] === true)) return
    const eq = a.startsWith('--') ? a.indexOf('=') : -1
    const name = eq > 0 ? a.slice(0, eq) : a
    if (PROXY_OPTIONS[name] === undefined) out.push(`${a} is not an option a proxy uses`)
  })
  return out
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const usageOk = (u: unknown): u is Usage => {
  const x = u as Record<string, unknown> | null
  return !!x && typeof x === 'object' && ['input', 'output', 'write5m', 'write1h', 'read'].every((k) => num(x[k]))
}

/** One line of the proxy's output as a ledger entry: `LEDGER {…}` of a known shape, else null. */
export function parseLedgerLine(text: string): LedgerLine | null {
  const t = text.trim()
  if (!t.startsWith('LEDGER {')) return null
  let v: Record<string, unknown>
  try {
    v = JSON.parse(t.slice(7)) as Record<string, unknown>
  } catch {
    return null
  }
  if (!v || typeof v !== 'object' || typeof v.run !== 'string' || !RUN_ID.test(v.run)) return null
  const ports = v.ports as { connect?: unknown; model?: unknown } | undefined
  switch (v.t) {
    case 'ready':
      return num(ports?.connect) && num(ports?.model) ? { t: 'ready', run: v.run, ports: { connect: ports.connect, model: ports.model } } : null
    case 'reserve':
      return num(v.n) && typeof v.model === 'string' && num(v.micros) ? { t: 'reserve', run: v.run, n: v.n, model: v.model, micros: v.micros } : null
    case 'commit':
      return num(v.n) && typeof v.model === 'string' && num(v.micros) && usageOk(v.usage) && num(v.status) && typeof v.complete === 'boolean'
        ? { t: 'commit', run: v.run, n: v.n, model: v.model, micros: v.micros, usage: v.usage, status: v.status, complete: v.complete, ...(usageOk(v.tokens) ? { tokens: v.tokens } : {}) }
        : null
    case 'limit':
      return num(v.spentMicros) && num(v.budgetMicros) ? { t: 'limit', run: v.run, spentMicros: v.spentMicros, budgetMicros: v.budgetMicros } : null
    case 'usage-limit':
      return v.resetsAt === undefined ? { t: 'usage-limit', run: v.run } : typeof v.resetsAt === 'string' && Number.isFinite(Date.parse(v.resetsAt)) ? { t: 'usage-limit', run: v.run, resetsAt: v.resetsAt } : null
    case 'refused':
      return (v.kind === 'connect' || v.kind === 'model') && typeof v.what === 'string' && typeof v.why === 'string'
        ? { t: 'refused', run: v.run, kind: v.kind, what: v.what, why: v.why, ...(num(v.n) ? { n: v.n } : {}) }
        : null
    default:
      return null
  }
}

/** The proxy's bundle from a build's out/main; null when it hasn't been built, or isn't one file of Node built-ins only. */
export function readFactoryProxyBundle(outDir: string): string | null {
  const file = path.join(outDir, 'factoryProxy.js')
  if (!existsSync(file)) return null
  try {
    const closure = bundleClosure(outDir, 'factoryProxy.js')
    if (closure.files.length !== 1 || closure.packages.some((spec) => packageOf(spec) !== null)) return null
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

// ---- starting one ----

const READY_MS = 15_000

/** The egress network: a plain bridge of the proxy's own, labelled so a sweep can find it. Returns whether it made it. */
export async function ensureEgressNetwork(cli: DockerCli, name: string, appId: string, role: 'proxy' | 'doctor' = 'proxy'): Promise<boolean> {
  const found = await cli.run(['network', 'inspect', '--format', '{{.Internal}}', name])
  if (found.code === 0) {
    if (found.stdout.toString('utf8').trim() === 'true') throw new Error(`The Docker network ${name} is internal, so the proxy couldn’t reach npm through it. Remove it (docker network rm ${name}).`)
    return false
  }
  const made = await cli.run(['network', 'create', '--label', `foreman.factory.app=${appId}`, '--label', `foreman.factory.role=${role === 'doctor' ? 'doctor' : 'egress'}`, name])
  if (made.code !== 0 && !/already exists/i.test(made.stderr)) throw new Error(`Couldn’t create the Docker network ${name}: ${made.stderr.trim().split(/\r?\n/)[0] || `docker exited with code ${made.code}`}`)
  return made.code === 0
}

/** Reads a child's output a line at a time. */
function lines(child: DockerChild, onLine: (line: string) => void): void {
  let rest = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    rest += chunk
    const parts = rest.split('\n')
    rest = parts.pop() ?? ''
    for (const l of parts) onLine(l.replace(/\r$/, ''))
  })
  child.stdout.once('end', () => {
    if (rest) onLine(rest.replace(/\r$/, ''))
  })
}

/**
 * Creates the proxy container on its egress network, puts it on the app's internal network as `proxy`, starts it, and
 * gives it the configuration and the bundle over stdin. Returns once it says it is ready. The key is in no argument list.
 */
export async function launchProxy(cli: DockerCli, p: ProxyContainer, config: ProxyConfig, bundle: string): Promise<{ ports: { connect: number; model: number } }> {
  const role = p.role ?? 'proxy'
  await ensureInternalNetwork(cli, p.internal, p.appId, role)
  await ensureEgressNetwork(cli, p.egress, p.appId, role)
  const created = await cli.run(proxyRunArgs(p))
  if (created.code !== 0) throw new Error(`Couldn’t create the proxy container: ${created.stderr.trim().split(/\r?\n/)[0] || `docker exited with code ${created.code}`}`)
  try {
    const joined = await cli.run(['network', 'connect', '--alias', 'proxy', p.internal, p.name])
    if (joined.code !== 0) throw new Error(`Couldn’t put the proxy on the app’s network: ${joined.stderr.trim().split(/\r?\n/)[0] || `docker exited with code ${joined.code}`}`)
    const child = cli.start(['start', '-a', '-i', p.name])
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (c: string) => {
      stderr = (stderr + c).slice(-2000)
    })
    const ready = new Promise<{ connect: number; model: number }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`The proxy didn’t say it was ready within ${READY_MS / 1000} s${stderr ? `: ${stderr.trim().split(/\r?\n/).pop()}` : ''}`)), READY_MS)
      lines(child, (l) => {
        const parsed = parseLedgerLine(l)
        if (parsed?.t === 'ready') {
          clearTimeout(timer)
          resolve(parsed.ports)
        }
      })
      void child.exited.then((code) => {
        clearTimeout(timer)
        reject(new Error(`The proxy stopped with code ${code} before it was ready${stderr ? `: ${stderr.trim().split(/\r?\n/).pop()}` : ''}`))
      })
    })
    ready.catch(() => undefined)
    child.stdin.end(`${JSON.stringify(config)}\n${bundle}`)
    try {
      return { ports: await ready }
    } finally {
      // The container goes on without this client (its stdin is at its end already).
      child.kill()
    }
  } catch (err) {
    await cli.run(['rm', '-f', p.name]).catch(() => undefined)
    throw err
  }
}

// ---- the service's view ----

export interface EgressBudget {
  turns?: number
  micros?: number
  month?: number
}
export interface EgressRun {
  appId: string
  orderId: string | null
}
export interface ProxyHandle {
  name: string
  runId: string
  // The work container's environment for this proxy (WORK_PROXY_ENV)
  env: Record<string, string>
}
export interface FactoryEgressHost {
  cli: DockerCli
  // The image the doctor tested (its ID), or null when it hasn't passed
  image(): string | null
  // The proxy's bundle, or null when it isn't built
  bundle(): string | null
  modelKey(): string | null
  // What this run could be given. Subscription mode: `turns`, the model calls left, the least of the work order's and the
  // app's (no monthly term). API mode: `micros`, what is left of the app's limit, and `month`, of this month's cap.
  budget(run: EgressRun): EgressBudget
  // Where the profile's allowance comes from; the web profile when absent
  profile?(run: EgressRun): TargetProfile
  // Awaited before a container is removed: the lines must be recorded first
  record(run: EgressRun, lines: LedgerLine[]): void | Promise<void>
  // True in the dev demo: no proxy is started and nothing is swept.
  demo?(): boolean
}

interface Live {
  name: string
  run: EgressRun
  runId: string
  appId: string
  internal: string
  egress: string
  granted: number
  grantedTurns: number
  follower: DockerChild | null
}

const short = (id: string): string => id.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 8) || 'app'
const zero = (): Usage => ({ input: 0, output: 0, write5m: 0, write1h: 0, read: 0 })

export class FactoryEgress {
  private readonly live = new Map<string, Live>()
  private chain: Promise<unknown> = Promise.resolve()
  // `commit` and `limit` lines already recorded, per container name
  private readonly recorded = new Map<string, Set<string>>()

  constructor(private readonly host: FactoryEgressHost) {}

  /** One start, stop or sweep at a time. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn)
    this.chain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /** `credential: false` starts a proxy that holds no model credential (a station that only reaches the package registry). */
  start(run: EgressRun, opts: { credential: boolean } = { credential: true }): Promise<ProxyHandle> {
    if (this.host.demo?.()) return Promise.reject(new Error('The demo never starts an egress proxy.'))
    return this.serial(() => this.startNow(run, opts))
  }

  stop(h: ProxyHandle): Promise<void> {
    return this.serial(() => this.settle(h.name))
  }

  async restart(h: ProxyHandle, run: EgressRun, opts: { credential: boolean } = { credential: true }): Promise<ProxyHandle> {
    if (this.host.demo?.()) throw new Error('The demo never starts an egress proxy.')
    return this.serial(async () => {
      await this.settle(h.name)
      return this.startNow(run, opts)
    })
  }

  sweep(): Promise<void> {
    if (this.host.demo?.()) return Promise.resolve()
    return this.serial(() => this.sweepNow())
  }

  private async startNow(run: EgressRun, opts: { credential: boolean }): Promise<ProxyHandle> {
    const image = this.host.image()
    if (!image) throw new Error('Run `foreman factory doctor` first: the proxy runs from the image the doctor tested.')
    const bundle = this.host.bundle()
    if (!bundle) throw new Error('The factory’s proxy isn’t built here (out/main/factoryProxy.js is missing): run `npm run build`.')
    // A crashed run's reservations are settled before the budget is read.
    await this.drainApp(run.appId)
    const budget = this.host.budget(run)
    const subscription = budget.turns !== undefined
    let appLeft = budget.micros ?? 0
    // Subscription mode has no monthly term (D20); a missing monthly cap in API mode is a month of 0.
    let monthLeft = budget.month ?? (subscription ? Infinity : 0)
    let turnsLeft = budget.turns ?? 0
    // A run that is still going has been granted its whole budget, and counts as spent until it is settled.
    for (const l of this.live.values()) {
      monthLeft -= l.granted
      if (l.appId === run.appId) {
        appLeft -= l.granted
        turnsLeft -= l.grantedTurns
      }
    }
    const budgetMicros = subscription ? 0 : Math.max(0, Math.floor(Math.min(appLeft, monthLeft)))
    const budgetTurns = Math.max(0, Math.floor(turnsLeft))
    const runId = `r-${randomBytes(6).toString('hex')}`
    const key = opts.credential ? this.host.modelKey() : null
    const container: ProxyContainer = {
      name: `foreman-factory-proxy-${short(run.appId)}-${runId.slice(2)}`,
      runId,
      appId: run.appId,
      image,
      egress: `foreman-factory-out-${short(run.appId)}`,
      internal: `foreman-factory-${short(run.appId)}`,
      ...(run.orderId ? { orderId: run.orderId } : {})
    }
    const config: ProxyConfig = {
      v: 1,
      runId,
      ...egressPolicy(this.host.profile?.(run) ?? WEB_PROFILE),
      // allowPrivateUpstream is for the integration test's fake upstream, which builds its own config; never here
      model: { upstream: 'https://api.anthropic.com', key, allowPrivateUpstream: false },
      budgetMicros,
      ...(subscription ? { auth: 'subscription' as const, budgetTurns } : {})
    }
    await launchProxy(this.host.cli, container, config, bundle)
    const live: Live = { name: container.name, run, runId, appId: run.appId, internal: container.internal, egress: container.egress, granted: budgetMicros, grantedTurns: subscription ? budgetTurns : 0, follower: null }
    this.live.set(container.name, live)
    this.follow(live)
    return { name: container.name, runId, env: { ...WORK_PROXY_ENV } }
  }

  /** Follows the container's log from its start, recording each commit and limit as it comes. */
  private follow(l: Live): void {
    const child = this.host.cli.start(['logs', '--follow', l.name])
    l.follower = child
    child.stderr.resume()
    lines(child, (text) => {
      const line = parseLedgerLine(text)
      if (!line || line.run !== l.runId) return
      if (line.t === 'commit' || line.t === 'limit' || line.t === 'usage-limit') void this.recordNew(l.name, l.run, [line]).catch((err: unknown) => console.error('Factory proxy:', err))
    })
  }

  private async recordNew(name: string, run: EgressRun, batch: LedgerLine[]): Promise<void> {
    const done = this.recorded.get(name) ?? new Set<string>()
    this.recorded.set(name, done)
    const fresh = batch.filter((x) => !done.has(keyOf(x)))
    if (!fresh.length) return
    // Marked before the record call returns so two readers can't send one line twice; undone if the record fails.
    for (const x of fresh) done.add(keyOf(x))
    try {
      await this.host.record(run, fresh)
    } catch (err) {
      for (const x of fresh) done.delete(keyOf(x))
      throw err
    }
  }

  /** Every proxy container labelled for this app is settled and removed. */
  private async drainApp(appId: string): Promise<void> {
    for (const c of await this.containers(`label=foreman.factory.role=proxy`, `label=foreman.factory.app=${appId}`)) await this.settle(c.name, c)
  }

  private async containers(...filters: string[]): Promise<{ name: string; run: string; app: string; order: string }[]> {
    const r = await this.host.cli.run(['ps', '-a', ...filters.flatMap((f) => ['--filter', f]), '--format', '{{.Names}}|{{.Label "foreman.factory.run"}}|{{.Label "foreman.factory.app"}}|{{.Label "foreman.factory.order"}}'])
    if (r.code !== 0) return []
    return r.stdout
      .toString('utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [name, run, app, order] = l.split('|')
        return { name, run: run ?? '', app: app ?? '', order: order ?? '' }
      })
  }

  /**
   * Stops the container, reads its log to the end, records whatever wasn't recorded, charges every reservation that has
   * no commit in full, and only then removes it.
   */
  private async settle(name: string, found?: { run: string; app: string; order: string }): Promise<void> {
    const cli = this.host.cli
    const live = this.live.get(name)
    live?.follower?.kill()
    await cli.run(['stop', '-t', '5', name]).catch(() => undefined)
    const logs = await cli.run(['logs', name])
    if (logs.code !== 0) {
      // Already gone: nothing is left to settle.
      if (/no such container/i.test(logs.stderr)) {
        this.live.delete(name)
        this.recorded.delete(name)
        return
      }
      throw new Error(`Couldn’t read the proxy’s ledger: ${logs.stderr.trim().split(/\r?\n/)[0] || `docker exited with code ${logs.code}`}`)
    }
    const info = live ? { run: live.runId, app: live.appId, order: live.run.orderId ?? '' } : (found ?? (await this.containers(`name=^/${name}$`))[0])
    if (!info) return
    const run: EgressRun = live?.run ?? { appId: info.app, orderId: info.order || null }
    const all = logs.stdout
      .toString('utf8')
      .split(/\r?\n/)
      .map((t) => parseLedgerLine(t))
      .filter((x): x is LedgerLine => x !== null && x.run === info.run)
    const committed = new Set(all.filter((x) => x.t === 'commit').map((x) => (x as { n: number }).n))
    const batch: LedgerLine[] = all.filter((x) => x.t === 'commit' || x.t === 'limit' || x.t === 'usage-limit')
    // A reservation with no commit: the request was cut off with the proxy. It is charged in full.
    for (const x of all) {
      if (x.t === 'reserve' && !committed.has(x.n)) {
        committed.add(x.n)
        batch.push({ t: 'commit', run: x.run, n: x.n, model: x.model, micros: x.micros, usage: zero(), status: 0, complete: false })
      }
    }
    const refused = new Map<string, { kind: 'connect' | 'model'; what: string; n: number }>()
    for (const x of all) {
      if (x.t !== 'refused') continue
      const k = `${x.kind} ${x.what}`
      refused.set(k, { kind: x.kind, what: x.what, n: Math.max(refused.get(k)?.n ?? 0, x.n ?? 1) })
    }
    const top = [...refused.values()].sort((a, b) => b.n - a.n).slice(0, 20)
    batch.push({ t: 'ended', run: info.run, refused: [...refused.values()].reduce((s, x) => s + x.n, 0), top })
    await this.recordNew(name, run, batch)
    // Recorded: now it can go.
    await cli.run(['rm', name])
    this.live.delete(name)
    this.recorded.delete(name)
    if (live) await cli.run(['network', 'rm', live.egress]).catch(() => undefined)
  }

  private async sweepNow(): Promise<void> {
    try {
      // First the work containers an earlier Foreman left running (it quit or crashed during a station): one still mounts an app
      // folder writable, and the agent in it would go on writing while the history moves and the next station's host git runs,
      // after `checkTree` has looked. Nothing of this Foreman runs yet: the sweep comes before any station.
      for (const c of await this.containers('label=foreman.factory.role=work')) await this.host.cli.run(['rm', '-f', c.name]).catch(() => undefined)
      for (const c of await this.containers('label=foreman.factory.role=proxy')) {
        try {
          await this.settle(c.name, c)
        } catch (err) {
          console.error(`Factory proxy ${c.name}:`, err)
        }
      }
      for (const c of await this.containers('label=foreman.factory.role=doctor')) await this.host.cli.run(['rm', '-f', c.name]).catch(() => undefined)
      const nets = await this.host.cli.run(['network', 'ls', '--filter', 'label=foreman.factory.role=doctor', '--format', '{{.Name}}'])
      if (nets.code === 0) {
        for (const n of nets.stdout.toString('utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) await this.host.cli.run(['network', 'rm', n]).catch(() => undefined)
      }
    } catch {
      // Docker missing or down: nothing to sweep.
    }
  }
}

const keyOf = (x: LedgerLine): string => (x.t === 'commit' ? `commit:${x.run}:${x.n}` : x.t === 'limit' ? `limit:${x.run}` : x.t === 'usage-limit' ? `usage-limit:${x.run}` : x.t === 'ended' ? `ended:${x.run}` : `${x.t}`)

// ---- the model key ----

/** The app secret that holds the factory's model key: read by `launchProxy`'s caller only, never by Environment. */
export const FACTORY_KEY_SECRET = 'factory:model-key'
export interface FactoryKeyData {
  key: string
  monthlyCapCents: number
  // 'subscription': a Claude subscription token, and the budget is model calls; absent or 'api': an API key (D19).
  mode?: 'subscription' | 'api'
  setAt: string
}
export interface SecretAccess {
  appSecret(name: string): string | undefined
  setAppSecret(name: string, value: string | null): void
}

/**
 * Why this text can't be the factory's credential, in plain words, or null. Subscription mode takes the token that
 * `claude setup-token` prints (sk-ant-oat01-…); API mode takes an API key (sk-ant-api…). Neither takes the other's.
 */
export function factoryKeyProblem(mode: 'subscription' | 'api', key: string): string | null {
  const what = mode === 'subscription' ? 'a Claude subscription token' : 'an API key'
  if (!key || /\s/.test(key) || key.length < 20 || key.length > 300) return `That isn’t ${what}: it must be 20 to 300 characters with no spaces.`
  if (mode === 'subscription') {
    if (!key.startsWith('sk-ant-oat01-')) {
      return key.startsWith('sk-ant-api')
        ? 'That is an API key. Save it with `foreman factory key set --api --cap <usd>`, or run `claude setup-token` and pipe the token in for a subscription.'
        : 'That isn’t a Claude subscription token (sk-ant-oat01-…). Run `claude setup-token` and pipe what it prints to `foreman factory key set --stdin`. An admin key (sk-ant-admin…) can’t be used.'
    }
  } else if (!key.startsWith('sk-ant-api')) {
    return key.startsWith('sk-ant-oat')
      ? 'That is a Claude subscription token. Save it without --api: `foreman factory key set --stdin`.'
      : 'That isn’t an API key. An admin key (sk-ant-admin…) can’t be used: create an API key with a monthly limit in the Anthropic Console.'
  }
  // It goes into an HTTP header: a character a header can't carry would fail every request after its reservation.
  if (!/^[A-Za-z0-9_-]+$/.test(key)) return `That isn’t ${what}: it may hold only letters, digits, dashes and underscores.`
  return null
}

export class FactoryKeyStore {
  constructor(private readonly secrets: SecretAccess) {}

  get(): FactoryKeyData | null {
    const raw = this.secrets.appSecret(FACTORY_KEY_SECRET)
    if (!raw) return null
    try {
      const v = JSON.parse(raw) as Partial<FactoryKeyData>
      if (v.mode !== undefined && v.mode !== 'subscription' && v.mode !== 'api') return null
      return typeof v.key === 'string' && v.key && Number.isInteger(v.monthlyCapCents) && typeof v.setAt === 'string' ? (v as FactoryKeyData) : null
    } catch {
      return null
    }
  }

  /** An API key with a monthly cap (month 1's mode; no stored mode reads as API). */
  set(key: string, monthlyCapCents: number, now: Date = new Date()): FactoryKeyData {
    const data: FactoryKeyData = { key, monthlyCapCents, setAt: now.toISOString() }
    this.secrets.setAppSecret(FACTORY_KEY_SECRET, JSON.stringify(data))
    return data
  }

  /** A subscription token. Its budget is model calls, so there is no monthly cap (0). */
  setSubscription(token: string, now: Date = new Date()): FactoryKeyData {
    const data: FactoryKeyData = { key: token, monthlyCapCents: 0, mode: 'subscription', setAt: now.toISOString() }
    this.secrets.setAppSecret(FACTORY_KEY_SECRET, JSON.stringify(data))
    return data
  }

  clear(): void {
    this.secrets.setAppSecret(FACTORY_KEY_SECRET, null)
  }
}
