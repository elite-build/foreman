// The whole line, on fakes (docs/research/software-factory-impl-2.md §4.10, slice O7): every real station from a plan to a dry-run pull
import { existsSync, readdirSync } from 'node:fs'
// request, on a real git repository, with a fake agent that writes what each persona would and a fake box that runs the candidate's
// real code (tests/fixtures/factory-verifier/). Foreman is killed once at every station and started again, and the line must still
// finish without a duplicate commit; a usage-limit pause must resume by itself at the fake reset time.
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FACTORY_METHODS, orderRow } from '../src/main/cli/factory'
import { ForemanDb } from '../src/main/db'
import { FactoryService, type StationRunner, type StationRunners } from '../src/main/factory'
import { makeStations } from '../src/main/factoryStations'
import { appGitDir } from '../src/main/factoryStations/appGit'
import { FactoryPublishing } from '../src/main/factoryPublishing'
import { createStationKit, type StationKit } from '../src/main/factoryStations/kit'
import { defaultSettings } from '../src/main/store'
import type { FactoryPublishResult } from '../src/shared/cli/factory'
import type { FactoryApp, FactoryOrder } from '../src/shared/factory'
import { RESUME_BUFFER_MS } from '../src/shared/usageLimit'
import { stubHost } from './cliHost'
import { FIXTURE_PROFILE, createFakeBox, fixture, fixtureTree } from './fixtures/factory-verifier/rig'
import { tempDir, waitFor } from './helpers'

const opened: ForemanDb[] = []
const services: FactoryService[] = []
afterEach(() => {
  for (const s of services.splice(0)) s.close()
  for (const db of opened.splice(0)) {
    try {
      db.close()
    } catch {
      // closed by the test
    }
  }
})

const NEVER = new Promise<never>(() => undefined)
const STATIONS = ['shape', 'setup', 'spec', 'tests', 'build', 'verify', 'review', 'pull-request'] as const
type Station = (typeof STATIONS)[number]
// Where a kill lands: while the station is working (its agent or box has produced its work, the station has recorded nothing), or just
// after it, with all its work done and its result not yet recorded. The Pull request station has no agent or box to be killed inside.
type Mode = 'during' | 'after'

const WRITE = async (dir: string, files: Record<string, string>): Promise<void> => {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await writeFile(path.join(dir, name), text)
  }
}

interface Rig {
  root: string
  dataDir: string
  folder: string
  db: ForemanDb
  plan: string
  agentCalls: string[]
  box: ReturnType<typeof createFakeBox>
  // A usage limit for the next Build run, once.
  limit: { resetsAt?: string }
  clock: { now: number }
  timers: { run: () => void; ms: number; cancelled: boolean }[]
  killed: Set<Station>
  hung: Station[]
  kill: { mode?: Mode }
  service(): FactoryService
}

async function rig(): Promise<Rig> {
  const root = await tempDir('foreman-factory-line-')
  const dataDir = path.join(root, 'data')
  await mkdir(dataDir)
  const db = new ForemanDb(path.join(dataDir, 'foreman.db'))
  opened.push(db)
  const folder = path.join(root, 'acme')
  const plan = path.join(root, 'plan.md')
  await writeFile(plan, '# Acme\n\n## Features\n- **Report** - totals a list of numbers\n')
  const real = createStationKit({ db: () => db, cli: {} as never, sandbox: {} as never, egress: {} as never, secrets: {} as never, dataDir, demo: () => false })
  const fake = createFakeBox()
  const agentCalls: string[] = []
  const killed = new Set<Station>()
  const hung: Station[] = []
  const kill: { mode?: Mode } = {}
  const r = { limit: {} as { resetsAt?: string }, clock: { now: Date.now() }, timers: [] as Rig['timers'] }

  // The killing: a station that is to be killed hangs for ever, and says so; the test then starts Foreman again.
  const hang = async (station: Station): Promise<void> => {
    if (killed.has(station)) return
    killed.add(station)
    hung.push(station)
    await NEVER
  }
  const during = (station: string): Station | undefined => (kill.mode === 'during' && (STATIONS as readonly string[]).includes(station) ? (station as Station) : undefined)
  const AGENT_STATIONS = ['shape', 'spec', 'tests', 'build', 'review']

  const kit: StationKit = {
    ...real,
    profile: () => FIXTURE_PROFILE,
    starter: () => [
      ...Object.entries(fixtureTree('app'))
        .filter(([n]) => !n.startsWith('factory/') && !n.startsWith('.github/'))
        .map(([p, text]) => ({ path: p, text })),
      { path: 'acceptance/harness/setup.ts', text: 'export {}\n' }
    ],
    box: {
      async run(b) {
        const res = await fake.box.run(b)
        // Setup and Verify have no agent: their work is the box's.
        const s = during(b.station)
        if (s && !AGENT_STATIONS.includes(s)) await hang(s)
        return res
      }
    },
    agent: {
      async run(a) {
        agentCalls.push(a.station)
        const dir = a.box.app.folder
        const seq = a.box.order?.seq ?? 1
        if (a.station === 'shape') {
          await WRITE(dir, {
            'factory/spec.md': '# Acme\n\nA report totals a list of numbers.\n',
            'factory/features.md': '## WO-1: Report totals\n- S1 [new] A report totals a list of numbers\n',
            'factory/target.md': 'Target: web\n\nA browser app is enough.\n',
            'factory/changes.md': '## Changes\nNothing dropped.\n\n## Questions\n### Q1: Keep it in the browser?\nRecommended: Yes\n\nEstimate: 400 turns\n'
          })
        } else if (a.station === 'spec') {
          await WRITE(dir, { [`factory/orders/${seq}/spec.md`]: '# Report totals\n\nA report totals a list of numbers.\n', [`factory/orders/${seq}/scenarios.md`]: '- S1 [new] A report totals a list of numbers\n' })
        } else if (a.station === 'tests') {
          const d = `acceptance/orders/${seq}`
          await WRITE(dir, {
            [`${d}/S1.test.ts`]: fixture('acceptance/S1.test.ts'),
            [`${d}/.withheld/S1.v1.test.ts`]: fixture('withheld/S1.v1.test.ts'),
            [`${d}/.withheld/S1.v2.test.ts`]: fixture('withheld/S1.v2.test.ts')
          })
        } else if (a.station === 'build') {
          if (r.limit.resetsAt) {
            const resetsAt = r.limit.resetsAt
            r.limit = {}
            return { stop: 'usage-limit', turns: 1, finalText: '', resetsAt }
          }
          await WRITE(dir, { 'src/report.js': fixture('solution/src/report.js') })
        }
        const s = during(a.station)
        if (s && AGENT_STATIONS.includes(s)) await hang(s)
        if (a.station === 'review') return { stop: 'done', turns: 1, finalText: 'Nothing wrong.\n```json\n{ "findings": [] }\n```\n' }
        return { stop: 'done', turns: 2, finalText: 'done' }
      }
    }
  }

  // The "after" kill wraps each real station: it does all its work, and then Foreman goes away before the result is recorded.
  const wrapped = (runners: StationRunners): StationRunners => {
    const wrap = (name: Station, run: StationRunner): StationRunner =>
      async (ctx) => {
        const res = await run(ctx)
        if (kill.mode === 'after') await hang(name)
        return res
      }
    return {
      app: { shape: wrap('shape', runners.app.shape), setup: wrap('setup', runners.app.setup) },
      order: {
        spec: wrap('spec', runners.order.spec),
        tests: wrap('tests', runners.order.tests),
        build: wrap('build', runners.order.build),
        verify: wrap('verify', runners.order.verify),
        review: wrap('review', runners.order.review),
        'pull-request': wrap('pull-request', runners.order['pull-request'])
      }
    }
  }

  return {
    root,
    dataDir,
    folder,
    db,
    plan,
    agentCalls,
    box: fake,
    limit: r.limit,
    clock: r.clock,
    timers: r.timers,
    killed,
    hung,
    kill,
    service() {
      const svc = new FactoryService({
        db: () => db,
        enabled: () => true,
        now: () => r.clock.now,
        timer: (run, ms) => {
          const t = { run, ms, cancelled: false }
          r.timers.push(t)
          return () => void (t.cancelled = true)
        },
        stations: wrapped(makeStations(kit))
      })
      services.push(svc)
      return svc
    }
  } as Rig
}

/** What a person does at the two approvals, once the line waits for them. Idempotent: it looks, and acts only on what waits. */
async function pilot(svc: FactoryService, appId: string, answered: { done: boolean }): Promise<void> {
  const app = svc.app(appId) as FactoryApp
  if (app.position.status === 'waiting' && app.position.station === 'approve') {
    try {
      if (!answered.done) {
        await svc.answer(appId, { acceptRecommended: true })
        answered.done = true
      }
      await svc.approve({ appId }, svc.appPacket(appId).hash)
    } catch {
      // not yet, or already
    }
  }
  for (const o of svc.orders(appId)) {
    if (o.position.status === 'waiting' && o.position.station === 'approve') {
      try {
        await svc.approve({ appId, orderId: o.id }, svc.orderPacket(o.id).hash)
      } catch {
        // not yet, or already
      }
    }
  }
}

const finished = (svc: FactoryService, appId: string): boolean => {
  const orders = svc.orders(appId)
  return svc.app(appId)?.position.status === 'done' && orders.length > 0 && orders.every((o) => o.position.status === 'done')
}

/** Runs the line to its end, starting Foreman again each time a station is killed. Returns the services it went through. */
async function runToEnd(r: Rig, mode: Mode | undefined, onCreated?: (appId: string) => void): Promise<{ appId: string; restarts: number }> {
  r.kill.mode = mode
  let svc = r.service()
  const created = await svc.create({ folder: r.folder, plan: r.plan })
  onCreated?.(created.id)
  const answered = { done: false }
  let restarts = 0
  const deadline = Date.now() + 100_000
  let seen = r.hung.length
  while (!finished(svc, created.id)) {
    if (Date.now() > deadline) throw new Error(`The line did not finish: ${JSON.stringify(svc.app(created.id)?.position)} ${JSON.stringify(svc.orders(created.id).map((o) => o.position))}`)
    if (r.hung.length > seen) {
      // Killed: the old process is gone (its station never returns); a new one reads the same database.
      seen = r.hung.length
      svc.close()
      svc = r.service()
      await svc.start()
      restarts++
    }
    await pilot(svc, created.id, answered)
    await new Promise((res) => setTimeout(res, 25))
  }
  return { appId: created.id, restarts }
}

/** The app's git directory: the only one under the data folder (the history is Foreman's, not in the app folder). */
const gitDirIn = (r: { dataDir: string; folder: string }): string => {
  expect(existsSync(path.join(r.folder, '.git'))).toBe(false)
  const dir = path.join(r.dataDir, 'factory', 'git')
  return path.join(dir, readdirSync(dir).filter((n) => n.endsWith('.git'))[0])
}

const history = (r: { dataDir: string; folder: string }): { subject: string; author: string; trailer: string }[] =>
  execFileSync('git', [`--git-dir=${gitDirIn(r)}`, 'log', '--reverse', '--format=%an%x1f%s%x1f%(trailers:key=Foreman-Factory-Build,key=Foreman-Factory-Spec,key=Foreman-Factory-Tests,key=Foreman-Factory-Setup,valueonly,separator=%x2c)%x1e'], { cwd: r.folder, encoding: 'utf8' })
    .split('\x1e')
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const [author, subject, trailer] = x.split('\x1f')
      return { author, subject, trailer: (trailer ?? '').trim() }
    })

describe('the whole line on fakes', () => {
  it('runs from a plan to a dry-run pull request, every real station once, every commit Foreman’s', async () => {
    const r = await rig()
    const { appId, restarts } = await runToEnd(r, undefined)
    expect(restarts).toBe(0)
    const order = r.db.factoryOrders(appId)[0] as FactoryOrder
    expect(order.verifiedCommit).toMatch(/^[0-9a-f]{40}$/)
    expect(order.reviewedCommit).toBe(order.verifiedCommit)
    expect(order.candidateCommit).toBe(order.verifiedCommit)
    expect(order.publish).toMatchObject({ dryRun: true })
    expect(r.agentCalls).toEqual(['shape', 'spec', 'tests', 'build', 'review'])
    const log = history(r)
    expect(log.every((l) => l.author === 'Foreman Factory')).toBe(true)
    // The real candidate code was run by the box, with the withheld variations beside the visible tests.
    expect(r.box.calls.some((c) => c.station === 'verify' && c.command.startsWith('ACCEPT'))).toBe(true)
    expect(new Set(log.map((l) => l.subject)).size).toBe(log.length)
  }, 120_000)

  it('with publishing on, the line ends needing the owner, and nothing is pushed until `publish --plan` runs', async () => {
    const r = await rig()
    const calls: { command: string; args: string[] }[] = []
    const publishing = new FactoryPublishing({
      db: () => r.db,
      dataDir: r.dataDir,
      githubEnv: async () => ({ GH_TOKEN: 'token' }),
      activeAccount: async () => 'owner',
      exec: async (command, args) => {
        calls.push({ command, args })
        return { code: 0, stdout: command === 'gh' ? 'https://github.com/acme/widgets/pull/7\n' : '', stderr: '' }
      }
    })
    const { appId } = await runToEnd(r, undefined, (id) => void publishing.optIn({ id } as FactoryApp, 'acme/widgets', 'owner'))
    expect(publishing.armedNow(appId)).toEqual({ armed: true })
    // Armed, and still the line ended without a push or a pull request: the order is done, at "ready to publish".
    const order = r.db.factoryOrders(appId)[0] as FactoryOrder
    expect(order.position.status).toBe('done')
    expect(order.publish).toMatchObject({ dryRun: true })
    expect(order.publish?.url).toBeUndefined()
    expect(calls).toEqual([])
    const hash = order.publish?.planHash as string
    const needs = orderRow(order, 'acme').needsYou
    expect(needs).toContain('foreman factory publish acme/1 --dry-run')
    expect(needs).toContain(`foreman factory publish acme/1 --plan ${hash}`)

    const svc = r.service()
    const host = stubHost({ state: () => ({ repos: [], workspaces: [], sessions: [], settings: { ...defaultSettings(), flows: true } }), factory: svc, factoryPublishing: publishing, factoryGitDir: (id: string) => appGitDir(r.dataDir, id) })
    const call = async (params: object): Promise<FactoryPublishResult> => (await FACTORY_METHODS['factory-publish'].handle(host, params, { request: { method: 'x' }, caller: undefined, signal: undefined, progress: () => undefined } as never)) as FactoryPublishResult
    // Reading the plan pushes nothing, and it is the plan the station stored.
    expect(await call({ order: 'acme/1', dryRun: true })).toMatchObject({ hash })
    expect(calls).toEqual([])
    // Only the owner's command with that exact hash pushes, once, and then the order no longer waits.
    const done = await call({ order: 'acme/1', plan: hash })
    expect(done.published?.url).toBe('https://github.com/acme/widgets/pull/7')
    expect(calls.map((c) => c.command)).toEqual(['git', 'gh'])
    expect(calls[0].args).toContain('push')
    const after = r.db.factoryOrders(appId)[0] as FactoryOrder
    expect(after.publish).toMatchObject({ dryRun: false, url: 'https://github.com/acme/widgets/pull/7', planHash: hash })
    expect(orderRow(after, 'acme').needsYou).toBeUndefined()
  }, 120_000)

  describe.each(['during', 'after'] as const)('a kill at every station (%s its work is recorded), then a restart', (mode) => {
    it('completes the same line, with no duplicate commit and no second candidate', async () => {
      const clean = await rig()
      await runToEnd(clean, undefined)
      const want = history(clean)

      const r = await rig()
      const { appId, restarts } = await runToEnd(r, mode)
      // Every station that can be killed in this mode was killed once, and each kill was followed by a restart.
      const stations = STATIONS.filter((s) => !(mode === 'during' && s === 'pull-request'))
      expect([...r.hung].sort()).toEqual([...stations].sort())
      expect(restarts).toBe(stations.length)

      const order = r.db.factoryOrders(appId)[0] as FactoryOrder
      expect(r.db.factoryApp(appId)?.position.status).toBe('done')
      expect(order.position.status).toBe('done')
      expect(order.verifiedCommit).toMatch(/^[0-9a-f]{40}$/)
      expect(order.reviewedCommit).toBe(order.verifiedCommit)
      expect(order.candidateCommit).toBe(order.verifiedCommit)
      expect(order.publish).toMatchObject({ dryRun: true })

      const got = history(r)
      // No duplicate commit: the same commits as a line that was never killed, in the same order, each once.
      expect(got.map((l) => l.subject)).toEqual(want.map((l) => l.subject))
      expect(new Set(got.map((l) => l.subject)).size).toBe(got.length)
      expect(got.every((l) => l.author === 'Foreman Factory')).toBe(true)
      // And the same two shas that matter: only one candidate was ever committed on top of the baseline.
      const builds = execFileSync('git', [`--git-dir=${gitDirIn(r)}`, 'log', '--format=%H', '--grep=^Foreman-Factory-Build:', '--all'], { cwd: r.folder, encoding: 'utf8' }).trim().split('\n').filter(Boolean)
      expect(builds).toEqual([order.candidateCommit])
      // Every station passed exactly once for the order, whatever was killed.
      const passes = r.db.factoryEvents(appId, { orderId: order.id }).filter((e) => e.kind === 'pass').map((e) => e.data.station)
      expect(passes.sort()).toEqual(['build', 'pull-request', 'review', 'spec', 'tests', 'verify'].sort())
      const recovered = r.db.factoryEvents(appId, {}).filter((e) => e.kind === 'recovered').map((e) => e.data.station)
      expect(new Set(recovered)).toEqual(new Set(stations))
      // The order still carries one baseline whose withheld variations are in the store and in no commit.
      expect(order.baseline?.withheld.map((w) => w.id).sort()).toEqual(['S1.v1', 'S1.v2'])
      expect(execFileSync('git', [`--git-dir=${gitDirIn(r)}`, 'ls-tree', '-r', '--name-only', order.verifiedCommit as string], { cwd: r.folder, encoding: 'utf8' })).not.toMatch(/S1\.v\d/)
      expect(order.baseline?.commit).toMatch(/^[0-9a-f]{40}$/)
    }, 300_000)
  })
})

describe('a usage-limit pause', () => {
  const RESET_IN_MS = 10 * 60_000

  async function pauseAtBuild() {
    const r = await rig()
    r.limit.resetsAt = new Date(r.clock.now + RESET_IN_MS).toISOString()
    const svc = r.service()
    const created = await svc.create({ folder: r.folder, plan: r.plan })
    const answered = { done: false }
    const deadline = Date.now() + 60_000
    while (svc.orders(created.id)[0]?.position.status !== 'paused') {
      if (Date.now() > deadline) throw new Error(`Never paused: ${JSON.stringify(svc.orders(created.id).map((o) => o.position))}`)
      await pilot(svc, created.id, answered)
      await new Promise((res) => setTimeout(res, 25))
    }
    return { r, svc, appId: created.id }
  }

  it('pauses without counting a try, and resumes by itself when the clock passes the reset, with no person acting', async () => {
    const { r, svc, appId } = await pauseAtBuild()
    const paused = svc.orders(appId)[0]
    expect(paused.position).toMatchObject({ station: 'build', status: 'paused' })
    expect(paused.position.tries.build ?? 0).toBe(0)
    expect(paused.pausedFor?.resetsAt).toBe(new Date(r.clock.now + RESET_IN_MS).toISOString())
    // One timer, armed for the reset and the buffer chats use; nothing else will wake the line.
    const live = r.timers.filter((t) => !t.cancelled)
    expect(live).toHaveLength(1)
    expect(live[0].ms).toBe(RESET_IN_MS + RESUME_BUFFER_MS)
    expect(r.agentCalls.filter((s) => s === 'build')).toHaveLength(1)
    // Before the reset the timer firing early changes nothing: it looks at the clock and arms again.
    r.clock.now += RESET_IN_MS - 1
    live[0].run()
    await svc.idle(appId)
    expect(svc.orders(appId)[0].position.status).toBe('paused')
    expect(r.agentCalls.filter((s) => s === 'build')).toHaveLength(1)
    const again = r.timers.filter((t) => !t.cancelled).at(-1) as Rig['timers'][number]
    // At the fake reset time (plus the buffer) the timer fires and the line goes on by itself.
    r.clock.now += RESUME_BUFFER_MS + 1
    again.run()
    const answered = { done: true }
    await waitFor(async () => {
      await pilot(svc, appId, answered)
      expect(finished(svc, appId)).toBe(true)
    }, { timeout: 30_000 })
    expect(r.agentCalls.filter((s) => s === 'build')).toHaveLength(2)
    const order = svc.orders(appId)[0]
    expect(order.position.tries.build ?? 0).toBe(0)
    expect(order.pausedFor).toBeUndefined()
    expect(order.publish).toMatchObject({ dryRun: true })
    const resumed = r.db.factoryEvents(appId, { orderId: order.id }).filter((e) => e.kind === 'resume')
    expect(resumed.map((e) => e.data.via)).toEqual(['usage-limit'])
    expect(history(r).every((l) => l.author === 'Foreman Factory')).toBe(true)
  }, 120_000)

  it('also resumes when Foreman was restarted during the pause: the timer is armed again from the row', async () => {
    const { r, svc, appId } = await pauseAtBuild()
    svc.close()
    expect(r.timers.filter((t) => !t.cancelled)).toHaveLength(0)
    const next = r.service()
    await next.start()
    const live = r.timers.filter((t) => !t.cancelled)
    expect(live).toHaveLength(1)
    expect(live[0].ms).toBe(RESET_IN_MS + RESUME_BUFFER_MS)
    r.clock.now += RESET_IN_MS + RESUME_BUFFER_MS
    live[0].run()
    const answered = { done: true }
    await waitFor(async () => {
      await pilot(next, appId, answered)
      expect(finished(next, appId)).toBe(true)
    }, { timeout: 30_000 })
    expect(r.agentCalls.filter((s) => s === 'build')).toHaveLength(2)
    expect(next.orders(appId)[0].position.tries.build ?? 0).toBe(0)
  }, 120_000)
})
