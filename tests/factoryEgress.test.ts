// The main side of the egress proxy (src/main/factoryEgress.ts) against a stand-in for docker: how the container is
// built, that the key goes in by stdin only, how the ledger is read and settled, and what a sweep removes.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import type { DockerChild, DockerCli, DockerOutput } from '../src/main/cloud/dockerProvider'
import {
  FactoryEgress,
  FactoryKeyStore,
  PROXY_LOADER,
  egressPolicy,
  factoryKeyProblem,
  launchProxy,
  parseLedgerLine,
  proxyArgProblems,
  proxyRunArgs,
  readFactoryProxyBundle,
  type EgressRun,
  type FactoryEgressHost,
  type LedgerLine,
  type ProxyContainer
} from '../src/main/factoryEgress'
import { WORK_PROXY_ENV } from '../src/main/factorySandbox'
import { WEB_PROFILE } from '../src/shared/factoryProfiles'
import { tempDir, waitFor } from './helpers'

const KEY = 'sk-ant-api03-THE-REAL-KEY-for-the-proxy-only'
const TOKEN = 'sk-ant-oat01-REAL-SUBSCRIPTION-TOKEN-for-the-proxy-only'
const APP = '0f1e2d3c-aaaa-bbbb-cccc-111122223333'
const OTHER_APP = '99887766-aaaa-bbbb-cccc-111122223333'
const IMAGE = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

const container: ProxyContainer = {
  name: 'foreman-factory-proxy-0f1e2d3c-0123456789ab',
  runId: 'r-0123456789ab',
  appId: APP,
  image: IMAGE,
  egress: 'foreman-factory-out-0f1e2d3c',
  internal: 'foreman-factory-0f1e2d3c'
}

const line = (v: unknown): string => `LEDGER ${JSON.stringify(v)}`
const usage = { input: 10, output: 5, write5m: 0, write1h: 0, read: 0 }

describe('egressPolicy', () => {
  it('takes the model API out of the tunnel list and names it as a model host', () => {
    expect(egressPolicy(WEB_PROFILE)).toEqual({ connectAllow: ['registry.npmjs.org'], modelHosts: ['api.anthropic.com'] })
  })
  it('also drops a wildcard that would cover it', () => {
    const p = { ...WEB_PROFILE, network: { allow: ['*.anthropic.com', 'Registry.NPMJS.org', '*.example.org'] } }
    expect(egressPolicy(p).connectAllow).toEqual(['registry.npmjs.org', '*.example.org'])
  })
})

describe('proxyRunArgs', () => {
  const args = proxyRunArgs(container)
  const options = args.slice(0, args.indexOf(IMAGE) + 1)

  it('has every flag of the design, in order, and runs node with the loader', () => {
    expect(args).toEqual([
      'create', '-i', '--name', container.name, '--pull', 'never', '--network', container.egress, '--user', '1000:1000',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=64m',
      '--pids-limit', '128', '--memory', '256m', '--memory-swap', '256m', '--cpus', '1',
      '--sysctl', 'net.ipv4.ip_forward=0', '--sysctl', 'net.ipv6.conf.all.forwarding=0',
      '--log-driver', 'json-file', '--log-opt', 'max-size=20m', '--log-opt', 'max-file=5',
      '--label', 'foreman.factory.role=proxy', '--label', `foreman.factory.app=${APP}`, '--label', 'foreman.factory.run=r-0123456789ab',
      IMAGE, 'node', '--input-type=module', '-e', PROXY_LOADER
    ])
  })

  it('has no environment, volume, mount, published port or --rm, and the options pass their own check', () => {
    for (const bad of ['-e', '--env', '--env-file', '-v', '--mount', '-p', '--publish', '--privileged', '--cap-add', '--rm']) expect(options, bad).not.toContain(bad)
    expect(proxyArgProblems(options)).toEqual([])
  })

  it('labels the order when there is one, and marks a doctor proxy', () => {
    expect(proxyRunArgs({ ...container, orderId: 'ord-1' })).toContain('foreman.factory.order=ord-1')
    expect(proxyRunArgs({ ...container, role: 'doctor' })).toContain('foreman.factory.role=doctor')
  })

  it('refuses an input that would break the shape', () => {
    expect(() => proxyRunArgs({ ...container, name: 'bad name' })).toThrow(/name/)
    expect(() => proxyRunArgs({ ...container, image: '--privileged' })).toThrow(/image/)
    expect(() => proxyRunArgs({ ...container, egress: 'host' })).toThrow(/egress/)
    expect(() => proxyRunArgs({ ...container, runId: 'nope' })).toThrow(/runId/)
  })

  it.each([
    ['an environment variable', ['-e', 'KEY=x'], /-e or --env/],
    ['--env=', ['--env=KEY=x'], /-e or --env/],
    ['an env file', ['--env-file', '.env'], /env-file/],
    ['a volume', ['-v', '/:/host'], /volume/],
    ['a mount', ['--mount', 'type=bind,source=/,target=/h'], /--mount/],
    ['a published port', ['-p', '3128:3128'], /publish/],
    ['--publish-all', ['-P'], /publish/],
    ['--privileged', ['--privileged'], /--privileged/],
    ['--cap-add', ['--cap-add', 'NET_ADMIN'], /--cap-add/],
    ['--add-host', ['--add-host', 'x:1.2.3.4'], /--add-host/],
    ['--rm', ['--rm'], /--rm/],
    ['host networking', ['--network', 'host'], /host/],
    ['a second network', ['--network', 'other'], /exactly one/],
    ['host pid', ['--pid', 'host'], /--pid host/],
    ['the Docker socket', ['--label', 'x=/var/run/docker.sock'], /socket/],
    ['an unconfined profile', ['--security-opt', 'seccomp=unconfined'], /(unconfined|not allowed)/],
    ['a root user', ['--user', '0:0'], /never root/],
    ['an option nobody uses', ['--device', '/dev/x'], /--device/],
    ['another sysctl', ['--sysctl', 'net.ipv4.ip_forward=1'], /sysctl/]
  ])('names %s when it is appended', (_why, extra, re) => {
    expect(proxyArgProblems([...options, ...extra]).join('\n')).toMatch(re)
  })

  it('names what is missing', () => {
    const without = (flag: string, n = 1): string[] => {
      const i = options.indexOf(flag)
      return [...options.slice(0, i), ...options.slice(i + n)]
    }
    expect(proxyArgProblems(without('--read-only')).join()).toMatch(/--read-only/)
    expect(proxyArgProblems(without('--cap-drop', 2)).join()).toMatch(/cap-drop/)
    expect(proxyArgProblems(without('--security-opt', 2)).join()).toMatch(/no-new-privileges/)
    expect(proxyArgProblems(without('--sysctl', 2)).join()).toMatch(/ip_forward/)
    expect(proxyArgProblems(options.filter((a) => a !== 'foreman.factory.role=proxy')).join()).toMatch(/role label/)
  })

  it('the loader is short and carries no configuration or key', () => {
    expect(PROXY_LOADER.length).toBeLessThan(600)
    expect(PROXY_LOADER).not.toMatch(/sk-ant|key/i)
  })
})

describe('parseLedgerLine', () => {
  const run = 'r-0123456789ab'
  it('reads each kind', () => {
    expect(parseLedgerLine(line({ t: 'ready', run, ports: { connect: 3128, model: 8080 } }))).toEqual({ t: 'ready', run, ports: { connect: 3128, model: 8080 } })
    expect(parseLedgerLine(line({ t: 'reserve', run, n: 1, model: 'm', micros: 5 }))).toMatchObject({ t: 'reserve', n: 1 })
    expect(parseLedgerLine(line({ t: 'commit', run, n: 1, model: 'm', micros: 5, usage, status: 200, complete: true }))).toMatchObject({ t: 'commit', micros: 5 })
    expect(parseLedgerLine(line({ t: 'limit', run, spentMicros: 1, budgetMicros: 2 }))).toMatchObject({ t: 'limit' })
    expect(parseLedgerLine(line({ t: 'usage-limit', run, resetsAt: '2026-12-23T14:05:00.000Z' }))).toEqual({ t: 'usage-limit', run, resetsAt: '2026-12-23T14:05:00.000Z' })
    expect(parseLedgerLine(line({ t: 'usage-limit', run }))).toEqual({ t: 'usage-limit', run })
    expect(parseLedgerLine(line({ t: 'refused', run, kind: 'connect', what: 'x', why: 'y', n: 4 }))).toMatchObject({ n: 4 })
  })
  it('keeps the tokens of a commit, and reads a commit without them', () => {
    const tokens = { input: 9, output: 4, write5m: 1, write1h: 0, read: 2 }
    expect(parseLedgerLine(line({ t: 'commit', run, n: 1, model: 'm', micros: 0, usage: tokens, status: 200, complete: true, tokens }))).toMatchObject({ micros: 0, tokens })
    expect(parseLedgerLine(line({ t: 'commit', run, n: 1, model: 'm', micros: 0, usage: tokens, status: 200, complete: true }))).not.toHaveProperty('tokens')
    expect(parseLedgerLine(line({ t: 'commit', run, n: 1, model: 'm', micros: 0, usage: tokens, status: 200, complete: true, tokens: { input: 'x' } }))).not.toHaveProperty('tokens')
  })
  it('gives null for a usage-limit line with a reset time that is not a time', () => {
    expect(parseLedgerLine(line({ t: 'usage-limit', run, resetsAt: 'soon' }))).toBeNull()
    expect(parseLedgerLine(line({ t: 'usage-limit', run, resetsAt: 5 }))).toBeNull()
  })
  it('gives null for anything else', () => {
    for (const bad of ['', 'hello', 'LEDGER', 'LEDGER {', 'LEDGER []', 'LEDGER {"t":"commit"}', line({ t: 'reserve', run: 'nope', n: 1, model: 'm', micros: 5 }), line({ t: 'wat', run }), line({ t: 'commit', run, n: -1, model: 'm', micros: 5, usage, status: 200, complete: true }), line({ t: 'commit', run, n: 1, model: 'm', micros: 5, usage: {}, status: 200, complete: true }), ` x LEDGER ${JSON.stringify({ t: 'limit', run, spentMicros: 1, budgetMicros: 2 })}`]) {
      expect(parseLedgerLine(bad), bad).toBeNull()
    }
  })
  it('accepts a line with the trailing carriage return of a Windows pipe', () => {
    expect(parseLedgerLine(`${line({ t: 'limit', run, spentMicros: 1, budgetMicros: 2 })}\r`)).toMatchObject({ t: 'limit' })
  })
})

describe('readFactoryProxyBundle', () => {
  it('is null when it is not built, and the file text when it is one file of Node built-ins', async () => {
    const dir = await tempDir('foreman-bundle-')
    expect(readFactoryProxyBundle(dir)).toBeNull()
    await writeFile(path.join(dir, 'factoryProxy.js'), 'import { connect } from "node:net";\nimport fs from "fs";\nconnect()\n')
    expect(readFactoryProxyBundle(dir)).toContain('node:net')
  })
  it('is null when it imports a package or a chunk', async () => {
    const dir = await tempDir('foreman-bundle-')
    await writeFile(path.join(dir, 'factoryProxy.js'), 'import zod from "zod";\n')
    expect(readFactoryProxyBundle(dir)).toBeNull()
    await mkdir(path.join(dir, 'chunks'))
    await writeFile(path.join(dir, 'chunks', 'x.js'), 'export const x = 1\n')
    await writeFile(path.join(dir, 'factoryProxy.js'), 'import { x } from "./chunks/x.js";\n')
    expect(readFactoryProxyBundle(dir)).toBeNull()
  })
})

// ---- a stand-in for docker ----

interface FakeContainer {
  name: string
  labels: Record<string, string>
  args: string[]
  logs: string
  running: boolean
  follower?: PassThrough
}

function fakeDocker(over: { down?: boolean; readyDelayMs?: number; neverReady?: boolean } = {}) {
  const calls: string[][] = []
  const containers = new Map<string, FakeContainer>()
  const networks = new Map<string, { internal: boolean; labels: Record<string, string> }>()
  const stdin: Record<string, string> = {}
  const out = (stdout: string, code = 0, stderr = ''): DockerOutput => ({ code, stdout: Buffer.from(stdout), stderr })
  const labelsOf = (args: string[]): Record<string, string> => {
    const labels: Record<string, string> = {}
    args.forEach((a, i) => {
      if (a === '--label') {
        const [k, ...v] = args[i + 1].split('=')
        labels[k] = v.join('=')
      }
    })
    return labels
  }
  const filterLabels = (args: string[]): [string, string][] =>
    args.flatMap((a, i) => (a === '--filter' && args[i + 1].startsWith('label=') ? [args[i + 1].slice(6).split('=') as [string, string]] : []))

  const cli: DockerCli = {
    async run(args) {
      calls.push(args)
      if (over.down) throw new Error('Docker isn’t running')
      const [a, b] = args
      if (a === 'network' && b === 'inspect') {
        const n = networks.get(args[args.length - 1])
        return n ? out(`${n.internal}\n`) : out('', 1, 'Error: No such network')
      }
      if (a === 'network' && b === 'create') {
        networks.set(args[args.length - 1], { internal: args.includes('--internal'), labels: labelsOf(args) })
        return out('id\n')
      }
      if (a === 'network' && b === 'rm') {
        networks.delete(args[2])
        return out('')
      }
      if (a === 'network' && b === 'ls') {
        const wanted = filterLabels(args)
        return out([...networks].filter(([, n]) => wanted.every(([k, v]) => n.labels[k] === v)).map(([name]) => name).join('\n'))
      }
      if (a === 'network' && b === 'connect') return containers.has(args[args.length - 1]) ? out('') : out('', 1, 'No such container')
      if (a === 'create') {
        const name = args[args.indexOf('--name') + 1]
        containers.set(name, { name, labels: labelsOf(args), args, logs: '', running: false })
        return out('cid\n')
      }
      if (a === 'stop') {
        const c = containers.get(args[args.length - 1])
        if (c) c.running = false
        return out('')
      }
      if (a === 'logs') {
        const c = containers.get(args[args.length - 1])
        return c ? out(c.logs) : out('', 1, `Error response from daemon: No such container: ${args[args.length - 1]}`)
      }
      if (a === 'rm') {
        const name = args[args.length - 1]
        containers.delete(name)
        return out('')
      }
      if (a === 'ps') {
        const wanted = filterLabels(args)
        const names = args.flatMap((x, i) => (x === '--filter' && args[i + 1].startsWith('name=') ? [args[i + 1].slice(5).replace(/^\^\//, '').replace(/\$$/, '')] : []))
        const rows = [...containers.values()]
          .filter((c) => wanted.every(([k, v]) => c.labels[k] === v) && names.every((n) => c.name === n))
          .map((c) => `${c.name}|${c.labels['foreman.factory.run'] ?? ''}|${c.labels['foreman.factory.app'] ?? ''}|${c.labels['foreman.factory.order'] ?? ''}`)
        return out(rows.join('\n'))
      }
      return out('', 1, `unexpected ${args.join(' ')}`)
    },
    start(args): DockerChild {
      calls.push(args)
      const name = args[args.length - 1]
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      let text = ''
      let resolveExit: (n: number) => void = () => undefined
      const exited = new Promise<number>((r) => (resolveExit = r))
      const input = new Writable({
        write(chunk, _enc, cb) {
          text += chunk.toString('utf8')
          cb()
        }
      })
      const child: DockerChild = { stdin: input, stdout, stderr, exited, kill: () => (stdout.end(), stderr.end(), resolveExit(137)) }
      if (args[0] === 'start') {
        input.on('finish', () => {
          stdin[name] = text
          if (over.neverReady) return
          const c = containers.get(name)
          const run = c?.labels['foreman.factory.run']
          if (!c || !run) return resolveExit(1)
          c.running = true
          const ready = `${line({ t: 'ready', run, ports: { connect: 3128, model: 8080 } })}\n`
          c.logs += ready
          setTimeout(() => stdout.write(ready), over.readyDelayMs ?? 0)
        })
      } else if (args[0] === 'logs') {
        const c = containers.get(name)
        if (c) {
          c.follower = stdout
          stdout.write(c.logs)
        }
      }
      return child
    },
    pty: async () => {
      throw new Error('not used')
    }
  }
  /** The proxy writes a ledger line: into the log, and to whoever follows it. */
  const emit = (name: string, v: unknown): void => {
    const c = containers.get(name)
    if (!c) throw new Error(`no container ${name}`)
    const text = `${line(v)}\n`
    c.logs += text
    c.follower?.write(text)
  }
  /** A container a crashed Foreman left behind. */
  const leftover = (name: string, appId: string, runId: string, logs: string[], orderId?: string): void => {
    containers.set(name, {
      name,
      labels: { 'foreman.factory.role': 'proxy', 'foreman.factory.app': appId, 'foreman.factory.run': runId, ...(orderId ? { 'foreman.factory.order': orderId } : {}) },
      args: [],
      logs: logs.map((l) => `${l}\n`).join(''),
      running: true
    })
  }
  return { cli, calls, containers, networks, stdin, emit, leftover }
}

function host(docker: ReturnType<typeof fakeDocker>, over: Partial<FactoryEgressHost> = {}) {
  const recorded: { run: EgressRun; lines: LedgerLine[] }[] = []
  const events: string[] = []
  const h: FactoryEgressHost = {
    cli: docker.cli,
    image: () => IMAGE,
    bundle: () => 'export {}\n// the proxy bundle\n',
    modelKey: () => KEY,
    budget: () => {
      events.push('budget')
      return { micros: 5_000_000, month: 20_000_000 }
    },
    record: (run, lines) => {
      events.push(`record:${lines.map((l) => l.t).join('+')}`)
      recorded.push({ run, lines })
    },
    ...over
  }
  return { h, recorded, events, egress: new FactoryEgress(h) }
}

const runOf = (appId = APP, orderId: string | null = 'order-1'): EgressRun => ({ appId, orderId })
const commit = (run: string, n: number, micros: number): LedgerLine => ({ t: 'commit', run, n, model: 'claude-sonnet-5-5', micros, usage, status: 200, complete: true })
const configSentTo = (docker: ReturnType<typeof fakeDocker>, name: string): { config: Record<string, unknown>; bundle: string } => {
  const text = docker.stdin[name]
  const nl = text.indexOf('\n')
  return { config: JSON.parse(text.slice(0, nl)) as Record<string, unknown>, bundle: text.slice(nl + 1) }
}

describe('FactoryEgress.start', () => {
  it('puts the key and the bundle on stdin only: it is in no argument list of any call', async () => {
    const docker = fakeDocker()
    const { egress } = host(docker)
    const handle = await egress.start(runOf())
    for (const call of docker.calls) expect(call.join(' '), call.join(' ')).not.toContain('THE-REAL-KEY')
    const { config, bundle } = configSentTo(docker, handle.name)
    expect(config).toMatchObject({ v: 1, runId: handle.runId, connectAllow: ['registry.npmjs.org'], modelHosts: ['api.anthropic.com'], model: { upstream: 'https://api.anthropic.com', key: KEY } })
    expect(bundle).toBe('export {}\n// the proxy bundle\n')
    // the container as docker was told to make it
    const made = docker.containers.get(handle.name)?.args as string[]
    expect(made.join(' ')).not.toContain('THE-REAL-KEY')
    expect(made).toContain(IMAGE)
    expect(handle.env).toEqual({ ...WORK_PROXY_ENV })
    await egress.stop(handle)
  })

  it('never lets the proxy reach a private upstream', async () => {
    const docker = fakeDocker()
    const { egress } = host(docker)
    const handle = await egress.start(runOf())
    expect(configSentTo(docker, handle.name).config.model).toMatchObject({ allowPrivateUpstream: false })
    await egress.stop(handle)
  })

  it('creates the egress bridge (not internal) and the internal network, and gives the proxy the alias proxy on it', async () => {
    const docker = fakeDocker()
    const { egress } = host(docker)
    const handle = await egress.start(runOf())
    expect(docker.networks.get('foreman-factory-out-0f1e2d3c')).toMatchObject({ internal: false })
    expect(docker.networks.get('foreman-factory-0f1e2d3c')).toMatchObject({ internal: true })
    expect(docker.calls).toContainEqual(['network', 'connect', '--alias', 'proxy', 'foreman-factory-0f1e2d3c', handle.name])
    expect(docker.calls.find((c) => c[0] === 'create')).toContain('foreman.factory.order=order-1')
    await egress.stop(handle)
  })

  it('refuses without the doctor’s image ID, and without the built bundle', async () => {
    const docker = fakeDocker()
    await expect(host(docker, { image: () => null }).egress.start(runOf())).rejects.toThrow(/foreman factory doctor/)
    await expect(host(docker, { bundle: () => null }).egress.start(runOf())).rejects.toThrow(/npm run build/)
    expect(docker.calls.some((c) => c[0] === 'create')).toBe(false)
  })

  it('grants the smaller of the app’s and the month’s allowance, less every live run’s grant', async () => {
    const docker = fakeDocker()
    const { egress } = host(docker, { budget: () => ({ micros: 8_000_000, month: 10_000_000 }) })
    const a = await egress.start(runOf(APP, 'o1'))
    expect(configSentTo(docker, a.name).config.budgetMicros).toBe(8_000_000)
    // another app: the month has 10 − 8 left, whatever the app's own limit
    const b = await egress.start(runOf(OTHER_APP, 'o2'))
    expect(configSentTo(docker, b.name).config.budgetMicros).toBe(2_000_000)
    // the same app again settles its earlier proxy first (that run is over), so only the other app's grant is held back
    const again = await egress.start(runOf(APP, 'o3'))
    expect(docker.containers.has(a.name)).toBe(false)
    expect(configSentTo(docker, again.name).config.budgetMicros).toBe(8_000_000)
    // and a third app sees both grants against the month
    const c = await egress.start(runOf('77777777-aaaa-bbbb-cccc-111122223333', null))
    expect(configSentTo(docker, c.name).config.budgetMicros).toBe(0)
  })

  it('in subscription mode grants model calls, no dollars, and the token is on stdin only, never in an argument or the container’s environment', async () => {
    const docker = fakeDocker()
    const { egress } = host(docker, { modelKey: () => TOKEN, budget: () => ({ turns: 40 }) })
    const handle = await egress.start(runOf())
    const { config } = configSentTo(docker, handle.name)
    expect(config).toMatchObject({ auth: 'subscription', budgetTurns: 40, budgetMicros: 0, model: { key: TOKEN } })
    for (const call of docker.calls) expect(call.join(' '), call.join(' ')).not.toContain('REAL-SUBSCRIPTION-TOKEN')
    expect(JSON.stringify(docker.containers.get(handle.name)?.args)).not.toContain('REAL-SUBSCRIPTION-TOKEN')
    // what the work container is told: a placeholder, never the token
    expect(JSON.stringify(handle.env)).not.toContain('REAL-SUBSCRIPTION-TOKEN')
    await egress.stop(handle)
    // an app with no calls left gets a proxy that admits none
    const none = await host(docker, { modelKey: () => TOKEN, budget: () => ({ turns: 0 }) }).egress.start(runOf())
    expect(configSentTo(docker, none.name).config).toMatchObject({ auth: 'subscription', budgetTurns: 0 })
  })

  it('in subscription mode a station that needs no model still has the budget but no credential', async () => {
    const docker = fakeDocker()
    const { egress } = host(docker, { modelKey: () => TOKEN, budget: () => ({ turns: 5 }) })
    const handle = await egress.start(runOf(), { credential: false })
    const { config, bundle } = configSentTo(docker, handle.name)
    expect(config).toMatchObject({ auth: 'subscription', model: { key: null } })
    expect(JSON.stringify(config) + bundle).not.toContain('REAL-SUBSCRIPTION-TOKEN')
    await egress.stop(handle)
  })

  it('records a usage-limit line once, as it comes and again at settle, and counts an unanswered call as one turn', async () => {
    const docker = fakeDocker()
    const { egress, recorded } = host(docker, { modelKey: () => TOKEN, budget: () => ({ turns: 10 }) })
    const handle = await egress.start(runOf())
    docker.emit(handle.name, { t: 'reserve', run: handle.runId, n: 1, model: 'claude-haiku-5-5', micros: 0 })
    docker.emit(handle.name, { t: 'usage-limit', run: handle.runId, resetsAt: '2026-12-23T14:05:00.000Z' })
    await waitFor(() => expect(recorded.flatMap((r) => r.lines).filter((l) => l.t === 'usage-limit')).toHaveLength(1))
    docker.emit(handle.name, { t: 'usage-limit', run: handle.runId, resetsAt: '2026-12-23T14:05:00.000Z' })
    await egress.stop(handle)
    const all = recorded.flatMap((r) => r.lines)
    expect(all.filter((l) => l.t === 'usage-limit')).toEqual([{ t: 'usage-limit', run: handle.runId, resetsAt: '2026-12-23T14:05:00.000Z' }])
    // the cut-off call has no commit: it is settled as one, of no dollars
    expect(all.filter((l): l is Extract<LedgerLine, { t: 'commit' }> => l.t === 'commit').map((c) => [c.n, c.micros, c.complete])).toEqual([[1, 0, false]])
  })

  it('settles a leftover proxy of the same app, and records it, before it reads the budget (a restart mid-order)', async () => {
    const docker = fakeDocker()
    const left = 'r-aaaaaaaaaaaa'
    docker.leftover('foreman-factory-proxy-0f1e2d3c-aaaaaaaaaaaa', APP, left, [
      line({ t: 'ready', run: left, ports: { connect: 3128, model: 8080 } }),
      line({ t: 'reserve', run: left, n: 1, model: 'claude-sonnet-5-5', micros: 40_000 }),
      line({ t: 'commit', run: left, n: 1, model: 'claude-sonnet-5-5', micros: 26_000, usage, status: 200, complete: true }),
      line({ t: 'reserve', run: left, n: 2, model: 'claude-sonnet-5-5', micros: 40_000 })
    ], 'order-1')
    const { egress, events, recorded } = host(docker)
    const handle = await egress.start(runOf())
    expect(events.indexOf('budget')).toBeGreaterThan(events.findIndex((e) => e.startsWith('record:')))
    expect(recorded[0].run).toEqual({ appId: APP, orderId: 'order-1' })
    const commits = recorded[0].lines.filter((l): l is Extract<LedgerLine, { t: 'commit' }> => l.t === 'commit')
    expect(commits.map((c) => [c.n, c.micros, c.complete])).toEqual([[1, 26_000, true], [2, 40_000, false]])
    expect(docker.containers.has('foreman-factory-proxy-0f1e2d3c-aaaaaaaaaaaa')).toBe(false)
    await egress.stop(handle)
  })
})

describe('FactoryEgress.stop and the ledger', () => {
  it('stops, reads the log, records, and only then removes; a reservation without a commit is charged in full', async () => {
    const docker = fakeDocker()
    const { egress, recorded } = host(docker)
    const handle = await egress.start(runOf())
    docker.emit(handle.name, { t: 'reserve', run: handle.runId, n: 1, model: 'claude-sonnet-5-5', micros: 30_000 })
    docker.emit(handle.name, { t: 'refused', run: handle.runId, kind: 'connect', what: 'CONNECT example.com:443', why: 'no', n: 4 })
    docker.emit(handle.name, { t: 'refused', run: handle.runId, kind: 'connect', what: 'CONNECT example.com:443', why: 'no', n: 8 })
    docker.emit(handle.name, { t: 'refused', run: handle.runId, kind: 'model', what: 'POST /v1/files', why: 'no', n: 1 })
    docker.emit(handle.name, { t: 'reserve', run: handle.runId, n: 2, model: 'claude-sonnet-5-5', micros: 50_000 })
    docker.emit(handle.name, commit(handle.runId, 1, 12_000))
    await egress.stop(handle)
    const calls = docker.calls.map((c) => c[0])
    expect(calls.lastIndexOf('stop')).toBeLessThan(calls.lastIndexOf('logs'))
    expect(calls.indexOf('rm')).toBeGreaterThan(calls.lastIndexOf('logs'))
    expect(docker.containers.has(handle.name)).toBe(false)
    const all = recorded.flatMap((r) => r.lines)
    const commits = all.filter((l): l is Extract<LedgerLine, { t: 'commit' }> => l.t === 'commit')
    expect(commits.map((c) => [c.n, c.micros, c.complete])).toEqual([[1, 12_000, true], [2, 50_000, false]])
    expect(all.find((l) => l.t === 'ended')).toMatchObject({ refused: 9, top: [{ what: 'CONNECT example.com:443', n: 8 }, { what: 'POST /v1/files', n: 1 }] })
  })

  it('records a commit once however many times it appears (the follower and the final read both see it)', async () => {
    const docker = fakeDocker()
    const { egress, recorded } = host(docker)
    const handle = await egress.start(runOf())
    docker.emit(handle.name, commit(handle.runId, 1, 7_000))
    await waitFor(() => expect(recorded.flatMap((r) => r.lines).filter((l) => l.t === 'commit')).toHaveLength(1))
    docker.emit(handle.name, commit(handle.runId, 1, 7_000))
    await egress.stop(handle)
    const commits = recorded.flatMap((r) => r.lines).filter((l) => l.t === 'commit')
    expect(commits).toHaveLength(1)
  })

  it('does not remove the container when recording failed, so the log is still there to settle later', async () => {
    const docker = fakeDocker()
    let fail = true
    const { egress, recorded } = host(docker, {
      record: (run, lines) => {
        if (fail) throw new Error('the database is locked')
        recorded2.push({ run, lines })
      }
    })
    const recorded2: { run: EgressRun; lines: LedgerLine[] }[] = []
    void recorded
    const handle = await egress.start(runOf())
    docker.emit(handle.name, { t: 'reserve', run: handle.runId, n: 1, model: 'claude-sonnet-5-5', micros: 9_000 })
    await expect(egress.stop(handle)).rejects.toThrow(/locked/)
    expect(docker.containers.has(handle.name)).toBe(true)
    fail = false
    await egress.stop(handle)
    expect(docker.containers.has(handle.name)).toBe(false)
    expect(recorded2.flatMap((r) => r.lines).filter((l) => l.t === 'commit')).toHaveLength(1)
  })

  it('restart settles the old proxy and starts a new one with a fresh run id and the budget as it stands', async () => {
    const docker = fakeDocker()
    let app = 5_000_000
    const { egress } = host(docker, { budget: () => ({ micros: app, month: 100_000_000 }) })
    const first = await egress.start(runOf())
    expect(configSentTo(docker, first.name).config.budgetMicros).toBe(5_000_000)
    docker.emit(first.name, { t: 'reserve', run: first.runId, n: 1, model: 'claude-sonnet-5-5', micros: 40_000 })
    app = 4_000_000
    const second = await egress.restart(first, runOf())
    expect(second.name).not.toBe(first.name)
    expect(second.runId).not.toBe(first.runId)
    expect(docker.containers.has(first.name)).toBe(false)
    expect(configSentTo(docker, second.name).config.budgetMicros).toBe(4_000_000)
    await egress.stop(second)
  })
})

describe('FactoryEgress.sweep', () => {
  it('drains every proxy, removes the doctor’s containers and networks, and leaves the rest', async () => {
    const docker = fakeDocker()
    const r1 = 'r-111111111111'
    docker.leftover('foreman-factory-proxy-0f1e2d3c-111111111111', APP, r1, [
      line({ t: 'reserve', run: r1, n: 1, model: 'claude-sonnet-5-5', micros: 11_000 })
    ])
    docker.containers.set('foreman-factory-doctor-abc', { name: 'foreman-factory-doctor-abc', labels: { 'foreman.factory.role': 'doctor' }, args: [], logs: '', running: true })
    docker.containers.set('foreman-factory-doctor-abc-proxy', { name: 'foreman-factory-doctor-abc-proxy', labels: { 'foreman.factory.role': 'doctor' }, args: [], logs: '', running: true })
    docker.containers.set('unrelated', { name: 'unrelated', labels: {}, args: [], logs: '', running: true })
    docker.networks.set('foreman-factory-doctor-abc', { internal: true, labels: { 'foreman.factory.role': 'doctor' } })
    docker.networks.set('foreman-factory-doctor-abc-out', { internal: false, labels: { 'foreman.factory.role': 'doctor' } })
    docker.networks.set('foreman-factory-0f1e2d3c', { internal: true, labels: { 'foreman.factory.app': APP } })
    const { egress, recorded } = host(docker)
    await egress.sweep()
    expect([...docker.containers.keys()]).toEqual(['unrelated'])
    expect([...docker.networks.keys()]).toEqual(['foreman-factory-0f1e2d3c'])
    expect(recorded[0].lines.find((l) => l.t === 'commit')).toMatchObject({ n: 1, micros: 11_000, complete: false })
  })

  it('removes the work containers an earlier Foreman left running, before any proxy is drained', async () => {
    const docker = fakeDocker()
    const r1 = 'r-222222222222'
    docker.leftover('foreman-factory-proxy-0f1e2d3c-222222222222', APP, r1, [])
    for (const n of ['foreman-factory-0f1e2d3c-aaaa1111', 'foreman-factory-0f1e2d3c-bbbb2222-app']) {
      docker.containers.set(n, { name: n, labels: { 'foreman.factory.role': 'work', 'foreman.factory.app': APP }, args: [], logs: '', running: true })
    }
    docker.containers.set('unrelated', { name: 'unrelated', labels: {}, args: [], logs: '', running: true })
    const { egress } = host(docker)
    await egress.sweep()
    expect([...docker.containers.keys()]).toEqual(['unrelated'])
    // The writers go first: no agent is still writing an app folder while anything else is put right.
    const removed = docker.calls.filter((c) => c[0] === 'rm' || c[0] === 'stop').map((c) => c[c.length - 1])
    expect(removed.slice(0, 2).sort()).toEqual(['foreman-factory-0f1e2d3c-aaaa1111', 'foreman-factory-0f1e2d3c-bbbb2222-app'])
  })

  it('does nothing, and says nothing, when Docker is missing or down', async () => {
    const docker = fakeDocker({ down: true })
    await expect(host(docker).egress.sweep()).resolves.toBeUndefined()
  })
})

describe('launchProxy', () => {
  it('removes the container it made when the proxy stops before it is ready', async () => {
    const docker = fakeDocker({ neverReady: true })
    const cli = docker.cli
    const dying: DockerCli = {
      ...cli,
      start: (args, o) => {
        const child = cli.start(args, o)
        if (args[0] === 'start') setTimeout(() => child.kill(), 20)
        return child
      }
    }
    await expect(launchProxy(dying, container, { v: 1, runId: container.runId, connectAllow: [], modelHosts: [], model: { upstream: 'echo', key: 'k', allowPrivateUpstream: false }, budgetMicros: 0 }, 'bundle')).rejects.toThrow(/before it was ready/)
    expect(docker.containers.size).toBe(0)
  })
})

describe('the model key', () => {
  it('keeps the key, the cap and the time in one app secret, and clears it', () => {
    const vault = new Map<string, string>()
    const store = new FactoryKeyStore({ appSecret: (n) => vault.get(n), setAppSecret: (n, v) => void (v === null ? vault.delete(n) : vault.set(n, v)) })
    expect(store.get()).toBeNull()
    store.set(KEY, 5000, new Date('2026-12-23T10:00:00Z'))
    expect([...vault.keys()]).toEqual(['factory:model-key'])
    expect(store.get()).toEqual({ key: KEY, monthlyCapCents: 5000, setAt: '2026-12-23T10:00:00.000Z' })
    store.clear()
    expect(store.get()).toBeNull()
    expect(vault.size).toBe(0)
  })
  it('reads a damaged secret as no key', () => {
    expect(new FactoryKeyStore({ appSecret: () => '{not json', setAppSecret: () => undefined }).get()).toBeNull()
    expect(new FactoryKeyStore({ appSecret: () => JSON.stringify({ key: '', monthlyCapCents: 1, setAt: 'x' }), setAppSecret: () => undefined }).get()).toBeNull()
  })
  it('keeps a subscription token with its mode and no cap, and an API key as month 1 stored it', () => {
    const vault = new Map<string, string>()
    const store = new FactoryKeyStore({ appSecret: (n) => vault.get(n), setAppSecret: (n, v) => void (v === null ? vault.delete(n) : vault.set(n, v)) })
    store.setSubscription(TOKEN, new Date('2026-12-23T10:00:00Z'))
    expect(store.get()).toEqual({ key: TOKEN, monthlyCapCents: 0, mode: 'subscription', setAt: '2026-12-23T10:00:00.000Z' })
    store.set(KEY, 5000)
    expect(store.get()?.mode).toBeUndefined()
    expect(new FactoryKeyStore({ appSecret: () => JSON.stringify({ key: TOKEN, monthlyCapCents: 0, mode: 'other', setAt: 'x' }), setAppSecret: () => undefined }).get()).toBeNull()
  })
  it('accepts an API key in API mode and refuses a login token, an admin key, a space and a wrong length', () => {
    expect(factoryKeyProblem('api', KEY)).toBeNull()
    expect(factoryKeyProblem('api', 'sk-ant-oat01-aaaaaaaaaaaaaaaaaaaaaaaaaaaa')).toMatch(/subscription token/)
    expect(factoryKeyProblem('api', 'sk-ant-admin01-aaaaaaaaaaaaaaaaaaaaaaaaaaaa')).toMatch(/admin key/)
    expect(factoryKeyProblem('api', 'sk-ant-api03-has a space in it aaaaaaaa')).not.toBeNull()
    expect(factoryKeyProblem('api', 'sk-ant-api03')).not.toBeNull()
    expect(factoryKeyProblem('api', 'sk-ant-api03-aaaaaaaaaaaaaaaa\u0001aaaa')).toMatch(/letters, digits/)
    expect(factoryKeyProblem('api', 'sk-ant-api03-aaaaaaaaaaaaaaaaé')).toMatch(/letters, digits/)
    expect(factoryKeyProblem('api', `sk-ant-api03-${'a'.repeat(300)}`)).not.toBeNull()
    expect(factoryKeyProblem('api', '')).not.toBeNull()
  })
  it('accepts a subscription token in subscription mode and refuses an API key, an admin key and a malformed one', () => {
    expect(factoryKeyProblem('subscription', TOKEN)).toBeNull()
    expect(factoryKeyProblem('subscription', KEY)).toMatch(/--api/)
    expect(factoryKeyProblem('subscription', 'sk-ant-admin01-aaaaaaaaaaaaaaaaaaaaaaaaaaaa')).toMatch(/isn’t a Claude subscription token/)
    expect(factoryKeyProblem('subscription', 'sk-ant-oat01-has a space in it aaaaaaaa')).toMatch(/no spaces/)
    expect(factoryKeyProblem('subscription', 'sk-ant-oat01-aaaaaaaaaaaaaaaa\u0001aaaa')).toMatch(/letters, digits/)
    expect(factoryKeyProblem('subscription', 'sk-ant-oat01-short')).toMatch(/20 to 300/)
    expect(factoryKeyProblem('subscription', '')).not.toBeNull()
  })
})
