// `foreman factory`: the command table, the policy tiers, the handlers on a real service and the runner's words and
// exit codes (src/shared/cliCommandsFactory.ts, src/main/cli/factory.ts, src/cli/commands/factory.ts).
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CliError } from '../src/cli/client'
import type { Context } from '../src/cli/command'
import { factoryRunners } from '../src/cli/commands/factory'
import { io } from '../src/cli/commands/input'
import { renderCommandHelp } from '../src/cli/help'
import { ERROR_EXIT } from '../src/cli/protocol'
import { parseCommandArgs } from '../src/cli/registry'
import { FACTORY_METHODS, FACTORY_OFF, appRefOf, appRow, findTarget, orderRow, wrap } from '../src/main/cli/factory'
import { FACTORY_CONTROL_METHODS } from '../src/main/cli/factoryControl'
import { FACTORY_PUBLISHING_METHODS } from '../src/main/cli/factoryPublishing'
import { FactoryPublishing } from '../src/main/factoryPublishing'
import type { CliContext } from '../src/main/cli/methods'
import { CliCodedError, tierCheck, type CliHost } from '../src/main/cliServer'
import { ForemanDb } from '../src/main/db'
import { FactoryService, STUB_STATIONS, type FactoryHost, type StationEvidence, type StationRunners } from '../src/main/factory'
import { defaultSettings } from '../src/main/store'
import type { DoctorItem } from '../src/cli/protocol'
import type { FactorySandbox } from '../src/main/factorySandbox'
import { FactoryKeyStore } from '../src/main/factoryEgress'
import type { FactoryDoctorResult, FactoryPublishResult, FactoryKeyResult, FactoryApproveResult, FactoryNewResult, FactoryShowResult, FactoryStatusResult, FactoryStopResult, FactoryWaitResult } from '../src/shared/cli/factory'
import { COMMANDS, commandName, findCommand } from '../src/shared/cliCommands'
import { git } from '../src/main/git'
import { appGitDir } from '../src/main/factoryStations/appGit'
import { publishPlanText, type PublishPlan } from '../src/shared/factoryPublish'
import { FACTORY_COMMANDS, FACTORY_CORE_COMMANDS } from '../src/shared/cliCommandsFactory'
import { FACTORY_CONTROL_COMMANDS } from '../src/shared/cliCommandsFactoryControl'
import { FACTORY_PUBLISHING_COMMANDS } from '../src/shared/cliCommandsFactoryPublishing'
import { FACTORY_RECORDS_COMMANDS } from '../src/shared/cliCommandsFactoryRecords'
import { FACTORY_RUNNER_COMMANDS } from '../src/shared/cliCommandsFactoryRunner'
import { FACTORY_ADOPT_COMMANDS } from '../src/shared/cliCommandsFactoryAdopt'
import { factoryControlRunners } from '../src/cli/commands/factoryControl'
import { factoryPublishingRunners } from '../src/cli/commands/factoryPublishing'
import { CLI_DEDICATED_TOOLS } from '../src/shared/foremanCli'
import type { Session, Workspace } from '../src/shared/types'
import { stubHost } from './cliHost'
import { tempDir, waitFor } from './helpers'

const dbs: ForemanDb[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
  vi.restoreAllMocks()
  process.exitCode = undefined
})

const ctxOf = (token?: string, extra: Partial<CliContext> = {}): CliContext => ({
  request: { method: 'x' } as CliContext['request'],
  caller: token ? { sessionId: 's', turnId: 't', token } : undefined,
  signal: undefined,
  progress: () => undefined,
  ...extra
})

async function rig(over: { flows?: boolean; stations?: StationRunners; noFactory?: boolean; noKeyStore?: boolean; sandbox?: Pick<FactorySandbox, 'doctor' | 'ready'>; host?: Partial<FactoryHost> } = {}) {
  const base = await tempDir('foreman-cli-factory-')
  const db = new ForemanDb(path.join(base, 'foreman.db'))
  dbs.push(db)
  const factory = new FactoryService({ db: () => db, enabled: () => over.flows !== false, ...(over.stations ? { stations: over.stations } : {}), ...(over.sandbox ? { sandboxReady: () => over.sandbox!.ready() } : {}), ...over.host })
  const settings = { ...defaultSettings(), flows: over.flows !== false }
  const vault = new Map<string, string>()
  const factoryKey = new FactoryKeyStore({ appSecret: (n) => vault.get(n), setAppSecret: (n, v) => void (v === null ? vault.delete(n) : vault.set(n, v)) })
  const publishing = new FactoryPublishing({ db: () => db, dataDir: base })
  const host = stubHost({ state: () => ({ repos: [], workspaces: [], sessions: [], settings }), factoryPublishing: publishing, factoryGitDir: (id: string) => appGitDir(base, id), ...(over.noFactory ? {} : { factory }), ...(over.noKeyStore ? {} : { factoryKey }), ...(over.sandbox ? { factorySandbox: over.sandbox as FactorySandbox } : {}) })
  const plan = path.join(base, 'plan.md')
  await writeFile(plan, '# Acme\n\nSay hello.\n')
  const call = async <T>(method: string, params?: unknown, ctx: CliContext = ctxOf()): Promise<T> => (await FACTORY_METHODS[method].handle(host, params, ctx)) as T
  const create = (name = 'acme') => call<FactoryNewResult>('factory-new', { folder: path.join(base, name), plan })
  return { base, db, factory, host, plan, call, create, vault, publishing }
}

const failure = async (p: Promise<unknown>): Promise<CliCodedError> => {
  try {
    await p
  } catch (err) {
    return err as CliCodedError
  }
  throw new Error('expected a failure')
}

const hangs = (): StationRunners => ({ ...STUB_STATIONS, app: { ...STUB_STATIONS.app, shape: () => new Promise<never>(() => undefined) } })

describe('the factory command table', () => {
  it('declares new, status, show, wait, approve and stop in the work group, each with help and examples that parse', () => {
    expect(FACTORY_CORE_COMMANDS.map(commandName)).toEqual(['factory new', 'factory status', 'factory show', 'factory wait', 'factory approve', 'factory stop', 'factory doctor', 'factory key set', 'factory key status', 'factory key clear', 'factory publish'])
    for (const spec of FACTORY_COMMANDS) {
      const name = commandName(spec)
      expect(COMMANDS, name).toContain(spec)
      expect(spec.group, name).toBe('work')
      expect(spec.usage.startsWith(`foreman ${name}`), name).toBe(true)
      expect(spec.examples?.length, name).toBeGreaterThan(0)
      const help = renderCommandHelp(spec)
      for (const option of Object.keys(spec.options)) expect(help, `${name} --${option}`).toContain(`--${option}`)
      // an example may pipe a value in (`printf %s "$KEY" | foreman …`): the command is what follows the pipe
      for (const example of spec.examples ?? []) expect(findCommand((example.split('| ').pop() as string).split(' ').slice(1), COMMANDS), example).toMatchObject({ spec })
      // A shell expands $2…, so help never shows an unquoted dollar amount.
      expect(help, name).not.toMatch(/--limit \$\d/)
    }
    expect(Object.keys(factoryRunners).sort()).toEqual(FACTORY_COMMANDS.map(commandName).sort())
  })

  it('has the tiers of the design: reads read, new and stop act, approve admin and not the assistant’s', () => {
    expect(Object.fromEntries(FACTORY_CORE_COMMANDS.map((c) => [commandName(c), c.tier]))).toEqual({
      'factory new': 'act',
      'factory status': 'read',
      'factory show': 'read',
      'factory wait': 'read',
      'factory approve': 'admin',
      'factory stop': 'act',
      'factory doctor': 'act',
      'factory key set': 'admin',
      'factory key status': 'read',
      'factory key clear': 'admin',
      'factory publish': 'admin'
    })
    expect(Object.fromEntries(Object.entries(FACTORY_METHODS).map(([m, d]) => [m, d.tier]))).toEqual({
      'factory-new': 'act',
      'factory-status': 'read',
      'factory-show': 'read',
      'factory-wait': 'read',
      'factory-approve': 'admin',
      'factory-stop': 'act',
      'factory-doctor': 'act',
      'factory-key-set': 'admin',
      'factory-key-status': 'read',
      'factory-key-clear': 'admin',
      'factory-publish': 'admin'
    })
    expect(FACTORY_CORE_COMMANDS.find((c) => commandName(c) === 'factory approve')?.noAssistant).toBe('a packet is approved by you, at a terminal')
    expect(FACTORY_CORE_COMMANDS.find((c) => commandName(c) === 'factory key set')?.noAssistant).toBe('reads a secret from the terminal')
    expect(FACTORY_CORE_COMMANDS.find((c) => commandName(c) === 'factory publish')?.noAssistant).toBe('publishing is yours to run')
    expect(FACTORY_CORE_COMMANDS.filter((c) => c.noAssistant).map(commandName)).toEqual(['factory approve', 'factory key set', 'factory publish'])
    expect(Object.keys(CLI_DEDICATED_TOOLS).filter((k) => k.startsWith('factory'))).toEqual([])
  })
})

describe('the factory policy', () => {
  const tab = { id: 's1', workspaceId: 'ws1', agent: 'claude', status: 'idle', queue: [] } as unknown as Session
  const ws = { id: 'ws1', repoId: 'r1', name: 'lisbon', state: 'ready' } as Workspace
  const caller = { sessionId: 's1', turnId: 't', token: 'k' }
  const agent = (mayStart: boolean) => stubHost({ identifyCaller: () => ({ kind: 'turn', session: tab, ws, turnId: 't', live: true }), agentsMayStart: () => mayStart })

  it('never serves the key commands that change anything to an agent turn', () => {
    for (const method of ['factory-key-set', 'factory-key-clear']) {
      expect(tierCheck(method, 'admin', { v: 2, method, params: {}, caller, token: 'test-token' }, agent(true)), method).toMatchObject({ code: 'refused' })
      expect(tierCheck(method, 'admin', { v: 2, method, params: {}, token: 'test-token' }, stubHost()), method).toBeNull()
    }
    expect(tierCheck('factory-key-status', 'read', { v: 2, method: 'factory-key-status', caller }, agent(false))).toBeNull()
  })

  it('never serves approve to an agent turn, and serves it to the app token without a caller', () => {
    expect(tierCheck('factory-approve', 'admin', { v: 2, method: 'factory-approve', params: {}, caller, token: 'test-token' }, agent(true))).toMatchObject({ code: 'refused' })
    expect(tierCheck('factory-approve', 'admin', { v: 2, method: 'factory-approve', params: {}, token: 'test-token' }, stubHost())).toBeNull()
  })

  it('wants the repository’s opt-in before an agent starts an app, and serves the reads to a turn', () => {
    expect(tierCheck('factory-new', 'act', { v: 2, method: 'factory-new', params: {}, caller }, agent(false))).toMatchObject({ code: 'refused', error: expect.stringContaining('Let agents start workspaces and queue messages') })
    expect(tierCheck('factory-new', 'act', { v: 2, method: 'factory-new', params: {}, caller }, agent(true))).toBeNull()
    expect(tierCheck('factory-new', 'act', { v: 2, method: 'factory-new', params: {} }, stubHost())).toBeNull()
    for (const method of ['factory-status', 'factory-show', 'factory-wait']) expect(tierCheck(method, 'read', { v: 2, method, caller }, agent(false)), method).toBeNull()
  })

  it('refuses factory new from a capped turn', async () => {
    const r = await rig()
    const err = await failure(r.call('factory-new', { folder: path.join(r.base, 'acme'), plan: r.plan }, ctxOf('k', { cap: {} as never })))
    expect(err).toMatchObject({ code: 'refused', message: expect.stringContaining('can’t be started from this turn') })
    expect(r.db.factoryApps()).toEqual([])
  })
})

describe('when the factory is off or absent', () => {
  it('answers refused with the switch named, in every method (exit 7)', async () => {
    const r = await rig({ flows: false })
    for (const method of Object.keys(FACTORY_METHODS)) {
      const err = await failure(r.call(method, {}))
      expect(err, method).toMatchObject({ code: 'refused', message: FACTORY_OFF })
    }
    expect(ERROR_EXIT.refused).toBe(7)
  })

  it('answers not-supported when this Foreman has none', async () => {
    const r = await rig({ noFactory: true })
    for (const method of Object.keys(FACTORY_METHODS)) expect(await failure(r.call(method, {})), method).toMatchObject({ code: 'not-supported' })
  })
})

describe('the factory methods', () => {
  it('starts an app, lists it and shows its packet with a hash that approves it', async () => {
    const r = await rig()
    const started = await r.create()
    expect(started.id).toBe(started.app.id)
    expect(started.text).toContain(`Started acme (${started.id.slice(0, 8)})`)
    expect(started.text).toContain(`foreman factory wait ${started.id.slice(0, 8)}`)
    await waitFor(async () => expect((await r.call<FactoryStatusResult>('factory-status', { app: 'acme' })).app?.status).toBe('waiting'))
    const listed = await r.call<FactoryStatusResult>('factory-status')
    expect(listed.apps).toHaveLength(1)
    expect(listed.text).toContain('NEEDS YOU')
    expect(listed.text).toContain('foreman factory show acme --packet')
    const shown = await r.call<FactoryShowResult>('factory-show', { target: 'acme', packet: true })
    expect(shown.packet?.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(shown.text.endsWith(`Packet: ${shown.packet?.hash}`)).toBe(true)
    const approved = await r.call<FactoryApproveResult>('factory-approve', { target: 'acme', packet: shown.packet?.hash.slice(0, 12) }, ctxOf())
    expect(approved.text).toBe('Approved acme: it goes on to setup.')
  })

  it('refuses a packet that is not the waiting one with exit 7, and an unknown one with 8', async () => {
    const r = await rig()
    await r.create()
    await waitFor(async () => expect((await r.call<FactoryStatusResult>('factory-status', { app: 'acme' })).app?.status).toBe('waiting'))
    const stale = await failure(r.call('factory-approve', { target: 'acme', packet: 'f'.repeat(12) }))
    expect(stale).toMatchObject({ code: 'refused', message: expect.stringContaining('has changed') })
    expect(ERROR_EXIT[stale.code]).toBe(7)
    const none = await failure(r.call('factory-status', { app: 'nope' }))
    expect(ERROR_EXIT[none.code]).toBe(8)
    const noOrder = await failure(r.call('factory-show', { target: 'acme/9' }))
    expect(noOrder).toMatchObject({ code: 'not-found', message: expect.stringContaining('No work order 9') })
    expect(ERROR_EXIT[noOrder.code]).toBe(8)
    expect(await failure(r.call('factory-show', { target: 'acme', packet: true, record: true }))).toMatchObject({ code: 'invalid' })
  })

  it('names an order as <app>/<n>, and a folder (even one that ends in /2) as an app', async () => {
    const r = await rig()
    await mkdir(path.join(r.base, 'team'))
    const folder = path.join(r.base, 'team', '2')
    const made = await r.call<FactoryNewResult>('factory-new', { folder, plan: r.plan })
    const byFolder = await r.call<FactoryStatusResult>('factory-status', { app: folder })
    expect(byFolder.app?.id).toBe(made.id)
    await waitFor(async () => expect((await r.call<FactoryStatusResult>('factory-status', { app: made.id.slice(0, 8) })).orders).toHaveLength(1))
    const order = await r.call<FactoryShowResult>('factory-show', { target: `${made.id.slice(0, 8)}/1`, record: true })
    expect(order.kind).toBe('order')
    expect(order.order?.ref).toBe(`${made.app.name}/1`)
  })

  it('shows the record, one line per event, oldest first', async () => {
    const r = await rig()
    const made = await r.create()
    await waitFor(async () => expect((await r.call<FactoryStatusResult>('factory-status', { app: 'acme' })).app?.status).toBe('waiting'))
    const record = await r.call<FactoryShowResult>('factory-show', { target: 'acme', record: true })
    expect(record.events?.map((e) => e.kind)).toEqual(['app-created', 'start', 'station-start', 'orders-created', 'pass'])
    expect(record.text.split('\n')[0]).toMatch(/^#1 {2}\d{4}-.*-  app-created/)
    expect(made.id).toBeTruthy()
  })

  it('waits: needs-you, done, stopped and timeout, with the outcomes the command exits on', async () => {
    const r = await rig()
    const made = await r.create()
    const needs = await r.call<FactoryWaitResult>('factory-wait', { app: made.id })
    expect(needs.outcome).toBe('needs-you')
    expect(needs.text).toContain('is waiting at approve for you')
    const hash = (await r.call<FactoryShowResult>('factory-show', { target: 'acme', packet: true })).packet?.hash as string
    await r.call('factory-approve', { target: 'acme', packet: hash })
    await waitFor(async () => expect((await r.call<FactoryStatusResult>('factory-status', { app: 'acme' })).orders?.[0]?.status).toBe('waiting'))
    const orderHash = (await r.call<FactoryShowResult>('factory-show', { target: 'acme/1', packet: true })).packet?.hash as string
    await r.call('factory-approve', { target: 'acme/1', packet: orderHash })
    expect((await r.call<FactoryWaitResult>('factory-wait', { app: 'acme', until: 'done', timeoutSec: 20 })).outcome).toBe('done')
    expect((await r.call<FactoryWaitResult>('factory-wait', { app: 'acme' })).outcome).toBe('done')

    const other = await r.call<FactoryNewResult>('factory-new', { folder: path.join(r.base, 'beta'), plan: r.plan })
    await r.call<FactoryWaitResult>('factory-wait', { app: other.id })
    await r.call<FactoryStopResult>('factory-stop', { target: 'beta' })
    expect((await r.call<FactoryWaitResult>('factory-wait', { app: 'beta' })).outcome).toBe('stopped')
    // An order that has ended can't be stopped: exit 7.
    const ended = await failure(r.call('factory-stop', { target: 'acme/1' }))
    expect(ended).toMatchObject({ code: 'refused' })
    expect(ERROR_EXIT[ended.code]).toBe(7)

    const slow = await rig({ stations: hangs() })
    const hung = await slow.create()
    const timeout = await slow.call<FactoryWaitResult>('factory-wait', { app: hung.id, timeoutSec: 0.2 })
    expect(timeout.outcome).toBe('timeout')
    expect(await failure(slow.call('factory-wait', { app: hung.id, timeoutSec: 0 }))).toMatchObject({ code: 'invalid' })
  })
})

type Answers = Record<string, unknown>

async function runLine(line: string[], answers: Answers = {}, cwd = '/work') {
  const found = findCommand(line, COMMANDS)
  if ('error' in found) throw new Error(found.error)
  const { opts, positionals } = parseCommandArgs(found.spec, found.rest)
  const sent: [string, Record<string, unknown>][] = []
  const out: string[] = []
  const context: Context = {
    args: positionals,
    opts,
    json: Boolean(opts.json),
    quiet: true,
    yes: false,
    cwd,
    send: (async (method: string, params?: unknown) => {
      sent.push([method, (params ?? {}) as Record<string, unknown>])
      return answers[method]
    }) as Context['send'],
    print: (value, text) => void out.push(opts.json ? JSON.stringify(value) : typeof text === 'function' ? text() : text),
    confirm: async () => true,
    note: () => undefined,
    progress: () => undefined
  }
  return { done: factoryRunners[commandName(found.spec)](context), sent, out }
}

const usageFailure = async (line: string[], cwd?: string) => {
  const sent: unknown[] = []
  try {
    const r = await runLine(line, {}, cwd)
    await r.done
    sent.push(...r.sent)
  } catch (err) {
    return { err: err as CliError, sent }
  }
  throw new Error(`expected a usage error for ${line.join(' ')}`)
}

describe('the factory runners', () => {
  it('factory new resolves the folder and the plan against the working folder and sends dollars', async () => {
    const base = await tempDir('foreman-cli-factory-cwd-')
    await writeFile(path.join(base, 'plan.md'), 'plan')
    const r = await runLine(['factory', 'new', 'acme', '--plan', 'plan.md', '--limit', '60', '--target', 'auto'], { 'factory-new': { id: 'abc', text: 'Started.' } }, base)
    await r.done
    expect(r.sent).toEqual([['factory-new', { folder: path.join(base, 'acme'), plan: path.join(base, 'plan.md'), target: 'auto', limitUsd: 60 }]])
    expect(r.out).toEqual(['Started.'])
  })

  it('factory new takes the electron and api targets, and says which targets exist when given another', async () => {
    const base = await tempDir('foreman-cli-factory-cwd-')
    await writeFile(path.join(base, 'plan.md'), 'plan')
    for (const target of ['electron', 'api', 'web']) {
      const r = await runLine(['factory', 'new', 'acme', '--plan', 'plan.md', '--target', target], { 'factory-new': { id: 'abc', text: 'Started.' } }, base)
      await r.done
      expect(r.sent).toEqual([['factory-new', { folder: path.join(base, 'acme'), plan: path.join(base, 'plan.md'), target }]])
    }
    const { err, sent } = await usageFailure(['factory', 'new', 'acme', '--plan', 'plan.md', '--target', 'ios'], base)
    expect(err.message).toContain('web or electron or api or auto')
    expect(sent).toEqual([])
  })

  it('factory new with --json prints the result with its id at the top level', async () => {
    const base = await tempDir('foreman-cli-factory-cwd-')
    await writeFile(path.join(base, 'plan.md'), 'plan')
    const r = await runLine(['factory', 'new', 'acme', '--plan', 'plan.md', '--json'], { 'factory-new': { id: 'abc', app: {}, text: 'Started.' } }, base)
    await r.done
    expect(JSON.parse(r.out[0]).id).toBe('abc')
  })

  it('treats a missing plan, a bad limit and an unknown target as usage errors, and sends nothing', async () => {
    const base = await tempDir('foreman-cli-factory-cwd-')
    await writeFile(path.join(base, 'plan.md'), 'plan')
    const cases: [string[], string][] = [
      [['factory', 'new', 'acme', '--plan', 'nope.md'], 'no such file'],
      [['factory', 'new', 'acme', '--plan', 'plan.md', '--limit', 'abc'], '--limit'],
      [['factory', 'new', 'acme', '--plan', 'plan.md', '--limit', '0'], 'more than zero'],
      [['factory', 'new', 'acme'], 'Give the plan'],
      [['factory', 'new', '--plan', 'plan.md'], 'Name the app’s folder']
    ]
    for (const [line, text] of cases) {
      const { err, sent } = await usageFailure(line, base)
      expect(err, line.join(' ')).toBeInstanceOf(CliError)
      expect(err.exitCode, line.join(' ')).toBe(2)
      expect(err.message).toContain(text)
      expect(sent).toEqual([])
    }
    const { err, sent } = await usageFailure(['factory', 'new', 'acme', '--plan', 'plan.md', '--target', 'ios'], base)
    expect(err.message).toContain('ios')
    expect(sent).toEqual([])
  })

  it('approve needs --packet, and show refuses --packet with --record', async () => {
    const approve = await usageFailure(['factory', 'approve', 'acme'])
    expect(approve.err.exitCode).toBe(2)
    expect(approve.err.message).toContain('Give the packet’s hash: foreman factory show <target> --packet prints it.')
    const show = await usageFailure(['factory', 'show', 'acme', '--packet', '--record'])
    expect(show.err.message).toContain('Give --packet or --record, not both.')
    expect(show.sent).toEqual([])
  })

  it('sends the words for status, show, approve and stop', async () => {
    const r1 = await runLine(['factory', 'status'], { 'factory-status': { text: 'none' } })
    await r1.done
    const r2 = await runLine(['factory', 'show', 'acme/1', '--record'], { 'factory-show': { text: 'x' } })
    await r2.done
    const r3 = await runLine(['factory', 'approve', 'acme', '--packet', '3f9c0a1b2d4e'], { 'factory-approve': { text: 'ok' } })
    await r3.done
    const r4 = await runLine(['factory', 'stop', 'acme/1'], { 'factory-stop': { text: 'ok' } })
    await r4.done
    expect([r1.sent[0], r2.sent[0], r3.sent[0], r4.sent[0]]).toEqual([
      ['factory-status', {}],
      ['factory-show', { target: 'acme/1', record: true }],
      ['factory-approve', { target: 'acme', packet: '3f9c0a1b2d4e' }],
      ['factory-stop', { target: 'acme/1' }]
    ])
  })

  it('wait sends seconds and exits 0 when it is reached, 1 when stopped and 2 when it timed out', async () => {
    const run = async (outcome: string) => {
      process.exitCode = undefined
      const r = await runLine(['factory', 'wait', 'acme', '--until', 'done', '--timeout', '30'], { 'factory-wait': { outcome, text: outcome } })
      await r.done
      expect(r.sent[0]).toEqual(['factory-wait', { app: 'acme', until: 'done', timeoutSec: 30 }])
      return process.exitCode
    }
    expect(await run('needs-you')).toBeUndefined()
    expect(await run('done')).toBeUndefined()
    expect(await run('stopped')).toBe(1)
    expect(await run('timeout')).toBe(2)
  })
})

// ---- doctor ----

const OK_ITEMS: DoctorItem[] = [
  { name: 'docker', status: 'ok', detail: 'Docker 29 on this computer' },
  { name: 'no-internet', status: 'ok', detail: 'no outside connection' }
]
const BAD_ITEMS: DoctorItem[] = [
  OK_ITEMS[0],
  { name: 'no-internet', status: 'problem', detail: 'reached tcp:1.1.1.1:443', fix: 'The work-order container is not sealed here; no order may start until this passes' }
]

// A sandbox that answers with the items it is given, and gates on them like the real one.
function fakeSandbox(items: DoctorItem[]) {
  let passed = false
  let ran = 0
  return {
    get ran() {
      return ran
    },
    async doctor() {
      ran++
      passed = items.every((i) => i.status !== 'problem')
      return items
    },
    async ready() {
      return passed ? null : 'the doctor has not passed'
    }
  }
}

describe('factory doctor', () => {
  it('answers { items, text }', async () => {
    const sandbox = fakeSandbox(OK_ITEMS)
    const r = await rig({ sandbox })
    const result = await r.call<FactoryDoctorResult>('factory-doctor')
    expect(Object.keys(result).sort()).toEqual(['items', 'text'])
    expect(result.items).toEqual(OK_ITEMS)
    expect(result.text).toContain('every check passed')
    expect(result.text).toContain('no-internet')
    expect(sandbox.ran).toBe(1)
  })

  it('lists each problem with its fix and says orders will not start', async () => {
    const r = await rig({ sandbox: fakeSandbox(BAD_ITEMS) })
    const result = await r.call<FactoryDoctorResult>('factory-doctor')
    expect(result.items.filter((i) => i.status === 'problem')).toHaveLength(1)
    expect(result.text).toContain('1 problem; work orders will not start until this passes')
    expect(result.text).toContain('no-internet: reached tcp:1.1.1.1:443. The work-order container is not sealed here')
  })

  it('is refused while the factory is off, and where this Foreman has no sandbox', async () => {
    const off = await rig({ flows: false, sandbox: fakeSandbox(OK_ITEMS) })
    expect((await failure(off.call('factory-doctor'))).message).toContain(FACTORY_OFF)
    const none = await rig()
    expect(await failure(none.call('factory-doctor'))).toMatchObject({ code: 'not-supported' })
  })

  it('holds an app until it passes: status says to run the doctor, and a pass lets it start', async () => {
    const sandbox = fakeSandbox(OK_ITEMS)
    const r = await rig({ sandbox })
    const made = await r.create()
    const status = () => r.call<FactoryStatusResult>('factory-status', { app: 'acme' })
    // The app line is gated too: Shape does not start, and the app says what to do.
    await waitFor(async () => expect((await status()).app?.needsYou).toContain('Run `foreman factory doctor`: the doctor has not passed.'))
    const held = await status()
    expect(held.app).toMatchObject({ status: 'running', station: 'shape' })
    const listed = await r.call<FactoryStatusResult>('factory-status', {})
    expect(listed.apps?.[0].needsYou).toContain('foreman factory doctor')
    // wait --until needs-you stops here, with the instruction.
    const waited = await r.call<FactoryWaitResult>('factory-wait', { app: 'acme', timeoutSec: 5 })
    expect(waited.outcome).toBe('needs-you')
    expect(waited.text).toContain('foreman factory doctor')

    await r.call('factory-doctor')
    await waitFor(async () => expect((await status()).app?.status).toBe('waiting'))
    await r.call<FactoryApproveResult>('factory-approve', { target: 'acme', packet: r.factory.appPacket(made.id).hash.slice(0, 12) })
    await waitFor(async () => expect((await status()).orders?.[0]).toMatchObject({ station: 'approve', status: 'waiting' }))
  })

  it('keeps the app held, with the reasons, after a failing doctor', async () => {
    const r = await rig({ sandbox: fakeSandbox(BAD_ITEMS) })
    const made = await r.create()
    const status = () => r.call<FactoryStatusResult>('factory-status', { app: 'acme' })
    await waitFor(async () => expect((await status()).app?.needsYou).toContain('foreman factory doctor'))
    await r.call('factory-doctor')
    await r.factory.idle(made.id)
    const after = await status()
    expect(after.app).toMatchObject({ status: 'running', station: 'shape' })
    expect(after.app?.needsYou).toContain('foreman factory doctor')
  })
})

describe('the other gates, said as what to do', () => {
  it('a halted factory says so and how to let it go on; a missing credential says how to save one', async () => {
    let halted: string | null = 'maintenance'
    let model: string | null = null
    const r = await rig({ host: { halted: () => halted, modelReady: () => model } })
    const made = await r.create()
    const status = () => r.call<FactoryStatusResult>('factory-status', { app: 'acme' })
    await waitFor(async () => expect((await status()).app?.needsYou).toBe('The factory is halted: maintenance. Run `foreman factory unhalt` to let it go on.'))
    halted = null
    model = 'Save the factory’s Claude token: `claude setup-token`, then `foreman factory key set --stdin`'
    r.factory.recheck()
    await waitFor(async () => expect((await status()).app?.needsYou).toBe(model))
    expect((await status()).app).toMatchObject({ status: 'running', station: 'shape' })
    model = null
    r.factory.recheck()
    await waitFor(async () => expect((await status()).app?.status).toBe('waiting'))
    await r.factory.idle(made.id)
  })

  it('saving a key looks again at what waited for a credential', async () => {
    const r = await rig({ host: { modelReady: () => (r.vault.size ? null : 'Save the key.') } })
    const made = await r.create()
    await waitFor(async () => expect((await r.call<FactoryStatusResult>('factory-status', { app: 'acme' })).app?.needsYou).toBe('Save the key.'))
    await r.call('factory-key-set', { key: `sk-ant-api03-${'a'.repeat(30)}`, api: true, capUsd: 50 })
    await waitFor(async () => expect((await r.call<FactoryStatusResult>('factory-status', { app: 'acme' })).app?.status).toBe('waiting'))
    expect(r.factory.app(made.id)?.position.station).toBe('approve')
  })
})

describe('the shared helpers the group files use', () => {
  it('exports findTarget, appRow, orderRow, appRefOf and wrap, and a held app line shows in appRow', async () => {
    const r = await rig({ host: { halted: () => 'maintenance' } })
    const made = await r.create()
    await waitFor(() => expect(r.factory.holdOfApp(made.id)).toBeDefined())
    const app = r.factory.app(made.id)!
    expect(findTarget(r.factory, 'acme').app.id).toBe(app.id)
    expect(appRefOf(app, r.factory.apps())).toBe('acme')
    const row = appRow(app, r.factory.orders(app.id), 'acme', r.factory)
    expect(row.needsYou).toBe('The factory is halted: maintenance. Run `foreman factory unhalt` to let it go on.')
    expect(row).toMatchObject({ phase: 'shape', status: 'running' })
    expect(await wrap(async () => 1)).toBe(1)
    await expect(wrap(async () => r.factory.approve({ appId: 'gone' }, 'abcdef123456'))).rejects.toMatchObject({ code: 'not-found' })
    // A work order's row takes the hold that keeps it queued.
    const order = { id: 'o', appId: app.id, seq: 1, spec: { title: 'T', scenarios: [] }, position: { station: 'spec', status: 'queued', tries: {} }, spentCents: 0, createdAt: '', updatedAt: '' } as never
    expect(orderRow(order, 'acme', { gate: 'halted', reason: '' }).needsYou).toBe('The factory is halted. Run `foreman factory unhalt` to let it go on.')
    expect(orderRow(order, 'acme').needsYou).toBeUndefined()
  })

  it('shows turns on the rows of an app that counts them', async () => {
    const r = await rig({ host: { budgetMode: () => 'subscription' } })
    const made = await r.create()
    await waitFor(async () => expect((await r.call<FactoryStatusResult>('factory-status', { app: 'acme' })).app?.status).toBe('waiting'))
    const shown = await r.call<FactoryStatusResult>('factory-status', { app: 'acme' })
    expect(shown.app).toMatchObject({ turnLimit: 1500, turnsUsed: 0 })
    expect(shown.orders?.[0]).toMatchObject({ turnLimit: 300, turnsUsed: 0 })
    expect(shown.text.split('\n')[0]).toContain('0 of 1500 model calls')
    expect(made.app.turnLimit).toBe(1500)
  })
})

describe('factory new --turns', () => {
  it('sends the turn limit, and the app keeps it', async () => {
    const r = await rig({ host: { budgetMode: () => 'subscription' } })
    const made = await r.call<FactoryNewResult>('factory-new', { folder: path.join(r.base, 'acme'), plan: r.plan, turns: 40 })
    expect(made.app).toMatchObject({ turnLimit: 40, turnsUsed: 0 })
    expect(r.factory.app(made.id)?.turnLimit).toBe(40)
    const bad = await failure(r.call('factory-new', { folder: path.join(r.base, 'two'), plan: r.plan, turns: 0 }))
    expect(bad.code).toBe('invalid')
  })

  it('the command takes --turns, checks it, and sends it as a number', async () => {
    const base = await tempDir('foreman-cli-factory-cwd-')
    await writeFile(path.join(base, 'plan.md'), 'plan')
    const r = await runLine(['factory', 'new', 'acme', '--plan', 'plan.md', '--turns', '120'], { 'factory-new': { text: 'Started' } }, base)
    await r.done
    expect(r.sent[0][1]).toMatchObject({ turns: 120 })
    for (const bad of ['0', '1.5', 'many']) {
      const { err, sent } = await usageFailure(['factory', 'new', 'acme', '--plan', 'plan.md', '--turns', bad], base)
      expect(err.exitCode, bad).toBe(2)
      expect(err.message).toContain('--turns')
      expect(sent).toEqual([])
    }
    expect(findCommand(['factory', 'new'], COMMANDS)).toMatchObject({ spec: { options: { turns: { type: 'string' } } } })
  })
})

describe('the command groups', () => {
  it('are in the registries: the core table and the whole one agree', () => {
    // The control, records and publishing groups have their own table tests (tests/cliFactoryControl.test.ts, cliFactoryRecords.test.ts, cliFactoryPublishing.test.ts).
    expect(FACTORY_PUBLISHING_COMMANDS.length).toBeGreaterThan(0)
    expect(FACTORY_COMMANDS).toEqual([...FACTORY_CORE_COMMANDS, ...FACTORY_CONTROL_COMMANDS, ...FACTORY_RECORDS_COMMANDS, ...FACTORY_PUBLISHING_COMMANDS, ...FACTORY_RUNNER_COMMANDS, ...FACTORY_ADOPT_COMMANDS])
    for (const group of [FACTORY_PUBLISHING_METHODS, factoryPublishingRunners]) expect(Object.keys(group).length).toBeGreaterThan(0)
    // Every core command has a runner and a method, so a group added later changes nothing about them.
    for (const c of FACTORY_CORE_COMMANDS) {
      expect(factoryRunners[commandName(c)], commandName(c)).toBeTypeOf('function')
    }
  })
})

describe('the factory doctor runner', () => {
  it('prints the text, exits 0 when every item is ok, and sends nothing but the method', async () => {
    const r = await runLine(['factory', 'doctor'], { 'factory-doctor': { items: OK_ITEMS, text: 'all good' } })
    await r.done
    expect(r.sent).toEqual([['factory-doctor', {}]])
    expect(r.out).toEqual(['all good'])
    expect(process.exitCode).toBeUndefined()
  })

  it('exits 1 on any problem', async () => {
    const r = await runLine(['factory', 'doctor'], { 'factory-doctor': { items: BAD_ITEMS, text: 'bad' } })
    await r.done
    expect(process.exitCode).toBe(1)
  })

  it('--json prints { items, text } and still exits 1 on a problem', async () => {
    const r = await runLine(['factory', 'doctor', '--json'], { 'factory-doctor': { items: BAD_ITEMS, text: 'bad' } })
    await r.done
    const json = JSON.parse(r.out[0])
    expect(Object.keys(json).sort()).toEqual(['items', 'text'])
    expect(json.items[1]).toMatchObject({ name: 'no-internet', status: 'problem', fix: expect.any(String) })
    expect(process.exitCode).toBe(1)
  })

  it('takes one app at most', async () => {
    const { err, sent } = await usageFailure(['factory', 'doctor', 'acme', 'beta'])
    expect(err.exitCode).toBe(2)
    expect(sent).toEqual([])
  })
})

// ---- the model key ----

const KEY = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ-wxyz'

describe('factory key', () => {
  it('saves a key with a monthly cap, and answers with its last four characters only', async () => {
    const r = await rig()
    const saved = await r.call<FactoryKeyResult>('factory-key-set', { key: KEY, api: true, capUsd: 50 })
    expect(saved).toMatchObject({ saved: true, mode: 'api', hint: 'wxyz', monthlyCapUsd: 50, spentThisMonthUsd: 0 })
    expect(saved.text).toBe('Saved the factory’s API key (…wxyz), with a monthly cap of $50.00. Set the same limit on the key in the Anthropic Console: Foreman counts only what goes through its proxy.')
    expect(JSON.stringify(saved)).not.toContain(KEY)
    expect(JSON.stringify(saved)).not.toContain('ABCDEFG')
    // kept as one app secret
    expect([...r.vault.keys()]).toEqual(['factory:model-key'])
    const status = await r.call<FactoryKeyResult>('factory-key-status')
    expect(status).toMatchObject({ saved: true, hint: 'wxyz', monthlyCapUsd: 50 })
    expect(status.text).toBe('The factory’s API key (…wxyz) is saved, with a monthly cap of $50.00; $0.00 spent this month (UTC).')
    expect(JSON.stringify(status)).not.toContain(KEY)
  })

  it('says there is no key when there is none, and after it is cleared', async () => {
    const r = await rig()
    const none = await r.call<FactoryKeyResult>('factory-key-status')
    expect(none).toMatchObject({ saved: false, spentThisMonthUsd: 0 })
    expect(none.hint).toBeUndefined()
    expect(none.text).toBe('No credential is saved for the factory. `claude setup-token`, then `foreman factory key set --stdin` saves a Claude subscription token; `foreman factory key set --api --cap <usd>` saves an API key.')
    await r.call('factory-key-set', { key: KEY, api: true, capUsd: 10 })
    const cleared = await r.call<FactoryKeyResult>('factory-key-clear')
    expect(cleared).toMatchObject({ saved: false, text: 'Removed the factory’s saved credential.' })
    expect(r.vault.size).toBe(0)
    expect((await r.call<FactoryKeyResult>('factory-key-status')).saved).toBe(false)
  })

  it('counts this month’s metered spend in the status', async () => {
    const r = await rig()
    const made = await r.create()
    await r.call('factory-key-set', { key: KEY, api: true, capUsd: 50 })
    await r.factory.recordSpend({ appId: made.id, orderId: null }, [{ t: 'commit', run: 'r-0123456789ab', n: 1, model: 'claude-sonnet-5-5', micros: 1_230_000, usage: { input: 1, output: 1, write5m: 0, write1h: 0, read: 0 }, status: 200, complete: true }])
    const status = await r.call<FactoryKeyResult>('factory-key-status')
    expect(status.spentThisMonthUsd).toBe(1.23)
    expect(status.text).toContain('$1.23 spent this month')
  })

  it.each([
    ['a Claude subscription token', 'sk-ant-oat01-ABCDEFGHIJKLMNOPQRSTUVWXYZ-wxyz', /subscription token/],
    ['an admin key', 'sk-ant-admin01-ABCDEFGHIJKLMNOPQRSTUVWXYZ-wxyz', /admin key/],
    ['a key with a space in it', 'sk-ant-api03-ABCDEFGHIJKL MNOPQRSTUVWXYZ', /spaces/],
    ['a key that is too short', 'sk-ant-api03', /20 to 300/],
    ['something that is not a key', 'hunter2hunter2hunter2hunter2', /isn’t an API key/]
  ])('refuses %s with exit 2 and saves nothing', async (_why, key, message) => {
    const r = await rig()
    const err = await failure(r.call('factory-key-set', { key, api: true, capUsd: 50 }))
    expect(err).toMatchObject({ code: 'invalid', message: expect.stringMatching(message) })
    expect(ERROR_EXIT[err.code]).toBe(2)
    expect(err.message).not.toContain(key)
    expect(r.vault.size).toBe(0)
  })

  it('refuses a missing, zero, negative or enormous cap', async () => {
    const r = await rig()
    for (const params of [{ key: KEY, api: true }, { key: KEY, api: true, capUsd: 0 }, { key: KEY, api: true, capUsd: -5 }, { key: KEY, api: true, capUsd: 1_000_000 }]) {
      expect(await failure(r.call('factory-key-set', params)), JSON.stringify(params)).toMatchObject({ code: 'invalid' })
    }
    expect(r.vault.size).toBe(0)
  })

  it('is refused while the factory is off, and where there is nowhere to keep a key', async () => {
    const off = await rig({ flows: false })
    for (const m of ['factory-key-set', 'factory-key-status', 'factory-key-clear']) expect(await failure(off.call(m, { key: KEY, api: true, capUsd: 5 })), m).toMatchObject({ code: 'refused', message: FACTORY_OFF })
    const none = await rig({ noKeyStore: true })
    for (const m of ['factory-key-set', 'factory-key-status', 'factory-key-clear']) expect(await failure(none.call(m, { key: KEY, api: true, capUsd: 5 })), m).toMatchObject({ code: 'not-supported' })
  })

  it('the key is in no result, text or stored event of anything the factory does', async () => {
    const r = await rig()
    const made = await r.create()
    const results = [
      await r.call('factory-key-set', { key: KEY, api: true, capUsd: 50 }),
      await r.call('factory-key-status'),
      await r.call('factory-status'),
      await r.call('factory-show', { target: 'acme', record: true })
    ]
    await r.factory.recordSpend({ appId: made.id, orderId: null }, [{ t: 'commit', run: 'r-0123456789ab', n: 1, model: 'claude-sonnet-5-5', micros: 5000, usage: { input: 1, output: 1, write5m: 0, write1h: 0, read: 0 }, status: 200, complete: true }])
    const events = r.db.factoryEvents(made.id)
    expect(events.some((e) => e.kind === 'spend')).toBe(true)
    const text = JSON.stringify([results, events, r.db.factoryApps(), r.db.factoryOrders(made.id)])
    expect(text).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWXYZ')
    expect(text).not.toContain('sk-ant')
  })
})

describe('the factory key runners', () => {
  it('key set --api reads the key from standard input with --stdin, sends dollars, and never echoes it', async () => {
    vi.spyOn(io, 'stdinIsTTY').mockReturnValue(false)
    vi.spyOn(io, 'readStdin').mockResolvedValue(`${KEY}\n`)
    const r = await runLine(['factory', 'key', 'set', '--api', '--cap', '50', '--stdin'], { 'factory-key-set': { saved: true, text: 'Saved.' } })
    await r.done
    expect(r.sent).toEqual([['factory-key-set', { key: KEY, api: true, capUsd: 50 }]])
    expect(r.out).toEqual(['Saved.'])
    expect(r.out.join()).not.toContain(KEY)
  })

  it('key set --api with a terminal asks without echo', async () => {
    vi.spyOn(io, 'stdinIsTTY').mockReturnValue(true)
    const ask = vi.spyOn(io, 'promptSecret').mockResolvedValue(KEY)
    const r = await runLine(['factory', 'key', 'set', '--api', '--cap', '12.5'], { 'factory-key-set': { saved: true, text: 'Saved.' } })
    await r.done
    expect(ask).toHaveBeenCalledWith('Anthropic API key for the factory (not shown): ')
    expect(r.sent[0]).toEqual(['factory-key-set', { key: KEY, api: true, capUsd: 12.5 }])
  })

  it('exits 2 with --api and no --cap, a bad cap, or no terminal and no --stdin, and sends nothing', async () => {
    vi.spyOn(io, 'stdinIsTTY').mockReturnValue(false)
    const none = await usageFailure(['factory', 'key', 'set', '--api'])
    expect(none.err.exitCode).toBe(2)
    expect(none.err.message).toContain('--cap')
    expect(none.sent).toEqual([])
    const bad = await usageFailure(['factory', 'key', 'set', '--api', '--cap', 'lots'])
    expect(bad.err.message).toContain('--cap')
    const zero = await usageFailure(['factory', 'key', 'set', '--api', '--cap', '0'])
    expect(zero.err.message).toContain('more than zero')
    const noTerminal = await usageFailure(['factory', 'key', 'set', '--api', '--cap', '50'])
    expect(noTerminal.err.exitCode).toBe(2)
    expect(noTerminal.err.message).toContain('--stdin')
    expect(noTerminal.sent).toEqual([])
  })

  it('status and clear send their words and take none', async () => {
    const a = await runLine(['factory', 'key', 'status', '--json'], { 'factory-key-status': { saved: true, hint: 'wxyz', text: 'x' } })
    await a.done
    expect(a.sent).toEqual([['factory-key-status', {}]])
    expect(JSON.parse(a.out[0])).toMatchObject({ saved: true, hint: 'wxyz' })
    const b = await runLine(['factory', 'key', 'clear'], { 'factory-key-clear': { saved: false, text: 'Removed.' } })
    await b.done
    expect(b.sent).toEqual([['factory-key-clear', {}]])
    expect((await usageFailure(['factory', 'key', 'status', 'extra'])).err.exitCode).toBe(2)
  })
})

const TOKEN = 'sk-ant-oat01-ABCDEFGHIJKLMNOPQRSTUVWXYZ-0123456789-tokn'

describe('factory key in subscription mode', () => {
  it('saves a subscription token with no cap, and answers with its last four characters only', async () => {
    const r = await rig()
    const saved = await r.call<FactoryKeyResult>('factory-key-set', { key: TOKEN })
    expect(saved).toMatchObject({ saved: true, mode: 'subscription', hint: 'tokn', spentThisMonthUsd: 0 })
    expect(saved).not.toHaveProperty('monthlyCapUsd')
    expect(saved.text).toBe('Saved the factory’s Claude subscription token (…tokn). Work orders use it through the proxy, which holds it; the container never sees it. Each work order may make 300 model calls and each app 1500, and a run that reaches the plan’s usage limit pauses until it resets.')
    expect(JSON.stringify(saved)).not.toContain(TOKEN)
    expect(r.host.factoryKey?.get()).toMatchObject({ key: TOKEN, mode: 'subscription', monthlyCapCents: 0 })
    expect([...r.vault.keys()]).toEqual(['factory:model-key'])
    const status = await r.call<FactoryKeyResult>('factory-key-status')
    expect(status).toMatchObject({ saved: true, mode: 'subscription', hint: 'tokn' })
    expect(status.text).toBe('The factory uses a Claude subscription token (…tokn). Its budget is model calls (300 per work order and 1500 per app by default), not dollars.')
    expect(JSON.stringify(status)).not.toContain(TOKEN)
  })

  it('refuses a cap with a subscription, an API key without --api, and anything that is not a subscription token', async () => {
    const r = await rig()
    expect(await failure(r.call('factory-key-set', { key: TOKEN, capUsd: 50 }))).toMatchObject({ code: 'invalid', message: expect.stringMatching(/--cap goes with --api/) })
    expect(await failure(r.call('factory-key-set', { key: KEY }))).toMatchObject({ code: 'invalid', message: expect.stringMatching(/--api/) })
    expect(await failure(r.call('factory-key-set', { key: KEY, capUsd: 50 }))).toMatchObject({ code: 'invalid' })
    for (const key of ['sk-ant-admin01-ABCDEFGHIJKLMNOPQRSTUVWXYZ-wxyz', 'sk-ant-oat01-short', 'sk-ant-oat01-ABCDEFGHIJKL MNOPQRSTUVWXYZ', 'hunter2hunter2hunter2hunter2']) {
      const err = await failure(r.call('factory-key-set', { key }))
      expect(err, key).toMatchObject({ code: 'invalid' })
      expect(err.message).not.toContain(key)
    }
    expect(r.vault.size).toBe(0)
  })

  it('replaces an API key with a token and the other way round, and the stored mode follows', async () => {
    const r = await rig()
    await r.call('factory-key-set', { key: KEY, api: true, capUsd: 50 })
    expect(r.host.factoryKey?.get()?.mode ?? 'api').toBe('api')
    await r.call('factory-key-set', { key: TOKEN })
    expect(r.host.factoryKey?.get()).toMatchObject({ mode: 'subscription', monthlyCapCents: 0 })
    await r.call('factory-key-set', { key: KEY, api: true, capUsd: 20 })
    expect(r.host.factoryKey?.get()).toMatchObject({ key: KEY, monthlyCapCents: 2000 })
    expect(r.host.factoryKey?.get()?.mode ?? 'api').toBe('api')
  })

  it('looks again at what waited for a credential, as an API key does', async () => {
    const r = await rig({ host: { modelReady: () => (r.vault.size ? null : 'Save the token.') } })
    const made = await r.create()
    await waitFor(async () => expect((await r.call<FactoryStatusResult>('factory-status', { app: 'acme' })).app?.needsYou).toBe('Save the token.'))
    await r.call('factory-key-set', { key: TOKEN })
    await waitFor(async () => expect((await r.call<FactoryStatusResult>('factory-status', { app: 'acme' })).app?.status).toBe('waiting'))
    expect(r.factory.app(made.id)?.position.station).toBe('approve')
  })

  it('the token is in no result, text or stored event of anything the factory does', async () => {
    const r = await rig({ host: { budgetMode: () => 'subscription' } })
    const made = await r.create()
    const results = [await r.call('factory-key-set', { key: TOKEN }), await r.call('factory-key-status'), await r.call('factory-status'), await r.call('factory-show', { target: 'acme', record: true })]
    const tokens = { input: 700, output: 30, write5m: 0, write1h: 0, read: 5 }
    await r.factory.recordSpend({ appId: made.id, orderId: null }, [
      { t: 'commit', run: 'r-0123456789ab', n: 1, model: 'claude-haiku-5-5', micros: 0, usage: tokens, status: 200, complete: true, tokens },
      { t: 'usage-limit', run: 'r-0123456789ab' }
    ])
    const events = r.db.factoryEvents(made.id)
    expect(events.some((e) => e.kind === 'spend')).toBe(true)
    const text = JSON.stringify([results, events, r.db.factoryApps(), r.db.factoryOrders(made.id)])
    expect(text).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWXYZ')
    expect(text).not.toContain('sk-ant')
  })
})

describe('the factory key runners in subscription mode', () => {
  it('key set reads the token from standard input with --stdin and sends nothing else with it', async () => {
    vi.spyOn(io, 'stdinIsTTY').mockReturnValue(false)
    vi.spyOn(io, 'readStdin').mockResolvedValue(`${TOKEN}\n`)
    const r = await runLine(['factory', 'key', 'set', '--stdin'], { 'factory-key-set': { saved: true, text: 'Saved.' } })
    await r.done
    expect(r.sent).toEqual([['factory-key-set', { key: TOKEN }]])
    expect(r.out).toEqual(['Saved.'])
    expect(r.out.join()).not.toContain(TOKEN)
  })

  it('key set with a terminal asks without echo, and never takes the token as an argument', async () => {
    vi.spyOn(io, 'stdinIsTTY').mockReturnValue(true)
    const ask = vi.spyOn(io, 'promptSecret').mockResolvedValue(TOKEN)
    const r = await runLine(['factory', 'key', 'set'], { 'factory-key-set': { saved: true, text: 'Saved.' } })
    await r.done
    expect(ask).toHaveBeenCalledWith('Claude subscription token from `claude setup-token` (not shown): ')
    expect(r.sent[0]).toEqual(['factory-key-set', { key: TOKEN }])
    expect((await usageFailure(['factory', 'key', 'set', TOKEN])).err.exitCode).toBe(2)
  })

  it('exits 2 with no terminal and no --stdin, or with --cap and no --api, and sends nothing', async () => {
    vi.spyOn(io, 'stdinIsTTY').mockReturnValue(false)
    const noTerminal = await usageFailure(['factory', 'key', 'set'])
    expect(noTerminal.err.exitCode).toBe(2)
    expect(noTerminal.err.message).toContain('--stdin')
    expect(noTerminal.sent).toEqual([])
    const cap = await usageFailure(['factory', 'key', 'set', '--cap', '50', '--stdin'])
    expect(cap.err.exitCode).toBe(2)
    expect(cap.err.message).toContain('--api')
    expect(cap.sent).toEqual([])
  })

  it('the command is described as admin, never for an assistant, with --stdin and --api in its help', () => {
    const spec = FACTORY_COMMANDS.find((c) => commandName(c) === 'factory key set')
    expect(spec).toMatchObject({ tier: 'admin', noAssistant: 'reads a secret from the terminal' })
    expect(Object.keys(spec?.options ?? {}).sort()).toEqual(['api', 'cap', 'stdin'])
    expect(spec?.usage).toBe('foreman factory key set [--api --cap <usd>] [--stdin]')
  })
})

describe('factory publish (the plan, and the real push’s refusals)', () => {
  // The app's opt-in: its repository and gh account come from here, never from the command's words.
  const optIn = (r: Awaited<ReturnType<typeof rig>>): void => void r.publishing.optIn(r.factory.apps()[0], 'acme/widgets', 'acme-owner')

  /** An app whose work order passes every station, Verify and Review recording the commit `verifyCommit` gives once the repository exists. */
  async function published(over: { verifyCommit?: () => string | undefined; reviewCommit?: () => string | undefined } = {}) {
    const verifyCommit = over.verifyCommit ?? (() => undefined)
    const reviewCommit = over.reviewCommit ?? verifyCommit
    const stations: StationRunners = {
      ...STUB_STATIONS,
      order: {
        ...STUB_STATIONS.order,
        verify: async (ctx) => {
          const commit = verifyCommit()
          if (!commit) return { outcome: 'pass' }
          return {
            outcome: 'pass',
            commit,
            evidence: {
              results: (ctx.order?.spec.scenarios ?? []).map((s) => ({ id: s.id, outcome: 'passed' as const, commit, variations: { total: 1, passed: 1 } })),
              howToTry: 'npm install, then npm start, then open http://localhost:3000',
              notVerified: ['Load behaviour above 100 users']
            }
          }
        },
        review: async () => {
          const commit = reviewCommit()
          return { outcome: 'pass', ...(commit ? { commit } : {}), evidence: { findings: [{ severity: 'low', text: 'Naming could be clearer' }] } }
        }
      }
    }
    const r = await rig({ stations })
    const made = await r.create()
    await r.call('factory-wait', { app: made.id })
    return { r, made, folder: path.join(r.base, 'acme'), gitDir: appGitDir(r.base, made.id) }
  }

  async function finishLine(r: Awaited<ReturnType<typeof rig>>): Promise<void> {
    const hash = (await r.call<FactoryShowResult>('factory-show', { target: 'acme', packet: true })).packet?.hash as string
    await r.call('factory-approve', { target: 'acme', packet: hash })
    await waitFor(async () => expect((await r.call<FactoryStatusResult>('factory-status', { app: 'acme' })).orders?.[0]?.status).toBe('waiting'))
    const orderHash = (await r.call<FactoryShowResult>('factory-show', { target: 'acme/1', packet: true })).packet?.hash as string
    await r.call('factory-approve', { target: 'acme/1', packet: orderHash })
    expect((await r.call<FactoryWaitResult>('factory-wait', { app: 'acme', until: 'done', timeoutSec: 20 })).outcome).toBe('done')
  }

  /** Commits two files into the app's git directory (Foreman's, outside the folder, as `factory publish` reads it), the folder as the work tree. */
  async function repoAt(folder: string, gd: string): Promise<string> {
    await mkdir(path.join(folder, 'src'), { recursive: true })
    await git(folder, ['init', '-q', '--bare', '-b', 'main', gd])
    const g = (args: string[]) => git(folder, [`--git-dir=${gd}`, `--work-tree=${folder}`, '-c', 'core.bare=false', ...args])
    await writeFile(path.join(folder, 'README.md'), 'hello\n')
    await writeFile(path.join(folder, 'src', 'index.ts'), 'export {}\n')
    await g(['add', '-A'])
    await g(['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'First'])
    // A second commit, so the plan names only what it changed against its parent.
    await writeFile(path.join(folder, 'src', 'auth.ts'), 'export {}\n')
    await g(['add', '-A'])
    await g(['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Add the thing'])
    return (await g(['rev-parse', 'HEAD'])).stdout.trim()
  }

  const eventCount = (r: Awaited<ReturnType<typeof rig>>): number => r.db.factoryEvents(r.factory.apps()[0].id, {}).length

  it('refuses a real publish without the plan’s hash, with exit 7, before it looks at anything', async () => {
    const r = await rig()
    const err = await failure(r.call('factory-publish', { order: 'nothing/9' }))
    expect(err).toMatchObject({ code: 'refused', message: 'Publishing for real needs the plan it was shown: run with --dry-run, read the plan, then give its hash with --plan <hash>.' })
    expect(ERROR_EXIT[err.code]).toBe(7)
    expect(await failure(r.call('factory-publish', { order: 'nothing/9', dryRun: false }))).toMatchObject({ code: 'refused' })
  })

  it('answers exit 8 for no such order or app, 2 for a missing option or an app without a work order, and 7 while the factory is off', async () => {
    const r = await rig()
    await r.create()
    const unknown = await failure(r.call('factory-publish', { order: 'acme/9', dryRun: true }))
    expect(ERROR_EXIT[unknown.code]).toBe(8)
    expect(ERROR_EXIT[(await failure(r.call('factory-publish', { order: 'zzz/1', dryRun: true }))).code]).toBe(8)
    expect(ERROR_EXIT[(await failure(r.call('factory-publish', { order: 'acme', dryRun: true }))).code]).toBe(2)
    const off = await rig({ flows: false })
    expect(ERROR_EXIT[(await failure(off.call('factory-publish', { order: 'acme/1', dryRun: true }))).code]).toBe(7)
  })

  it('lists every blocker for a stub order, which has no verified commit, and writes nothing', async () => {
    const { r } = await published()
    await finishLine(r)
    optIn(r)
    const before = eventCount(r)
    const out = await r.call<FactoryPublishResult>('factory-publish', { order: 'acme/1', dryRun: true })
    expect(out.dryRun).toBe(true)
    expect(out.plan).toBeUndefined()
    expect(out.hash).toBeUndefined()
    expect(out.blockers.join('\n')).toContain('no verified commit')
    expect(out.blockers.join('\n')).toContain('no record of how to try')
    expect(out.blockers.length).toBeGreaterThan(2)
    for (const b of out.blockers) expect(out.text).toContain(b)
    expect(eventCount(r)).toBe(before)
  })

  it('blocks while the app has not opted in, and on a bad base, without a plan', async () => {
    const { r } = await published()
    await finishLine(r)
    const none = await r.call<FactoryPublishResult>('factory-publish', { order: 'acme/1', dryRun: true })
    expect(none.blockers.join('\n')).toContain('Publishing is not turned on for this app')
    optIn(r)
    const base = await r.call<FactoryPublishResult>('factory-publish', { order: 'acme/1', dryRun: true, base: '--force' })
    expect(base.blockers.join('\n')).toContain('not a usable base branch')
  })

  it('refuses a real publish for a plan that is not the one named, and while publishing is off or the factory halted', async () => {
    let sha = ''
    const { r, folder, gitDir } = await published({ verifyCommit: () => sha })
    sha = await repoAt(folder, gitDir)
    await finishLine(r)
    optIn(r)
    const plan = await r.call<FactoryPublishResult>('factory-publish', { order: 'acme/1', dryRun: true })
    const wrong = await failure(r.call('factory-publish', { order: 'acme/1', plan: 'f'.repeat(64) }))
    expect(wrong).toMatchObject({ code: 'refused', message: 'The plan has changed since the one you named.' })
    r.publishing.optOut(r.factory.apps()[0])
    expect(await failure(r.call('factory-publish', { order: 'acme/1', plan: plan.hash }))).toMatchObject({ code: 'refused', message: expect.stringContaining('turned off') })
    optIn(r)
    await r.factory.halt('stop')
    expect(await failure(r.call('factory-publish', { order: 'acme/1', plan: plan.hash }))).toMatchObject({ code: 'refused', message: expect.stringContaining('halted') })
  })

  it('refuses a real publish while a station of the app is running, in plain words, and a dry run still reads the plan', async () => {
    let sha = ''
    const { r, folder, gitDir } = await published({ verifyCommit: () => sha })
    sha = await repoAt(folder, gitDir)
    await finishLine(r)
    optIn(r)
    const plan = await r.call<FactoryPublishResult>('factory-publish', { order: 'acme/1', dryRun: true })
    const publish = vi.spyOn(r.publishing, 'publish').mockResolvedValue({ url: 'https://github.com/acme/widgets/pull/3', head: sha })
    const running = vi.spyOn(r.factory, 'stationRunning').mockReturnValue(true)
    const refused = await failure(r.call('factory-publish', { order: 'acme/1', plan: plan.hash }))
    expect(refused).toMatchObject({ code: 'refused', message: 'A station is running for acme; publish when it finishes.' })
    expect(publish).not.toHaveBeenCalled()
    expect(await r.call<FactoryPublishResult>('factory-publish', { order: 'acme/1', dryRun: true })).toMatchObject({ plan: { commit: sha } })
    running.mockReturnValue(false)
    expect(await r.call<FactoryPublishResult>('factory-publish', { order: 'acme/1', plan: plan.hash })).toMatchObject({ published: { head: sha } })
  })

  it('reads the commit from the app’s git directory, never the folder: a folder with a .git of its own is not read', async () => {
    let sha = ''
    const { r, folder, gitDir } = await published({ verifyCommit: () => sha })
    sha = await repoAt(folder, gitDir)
    await finishLine(r)
    optIn(r)
    // What a box could plant in the folder: a repository of its own with other commits. The plan never looks there.
    await git(folder, ['init', '-q', '-b', 'main'])
    const out = await r.call<FactoryPublishResult>('factory-publish', { order: 'acme/1', dryRun: true })
    expect(out.blockers).toEqual([])
    expect(out.plan?.commit).toBe(sha)
  })

  it('publishes the named plan through the service and prints the draft pull request', async () => {
    let sha = ''
    const { r, folder, gitDir } = await published({ verifyCommit: () => sha })
    sha = await repoAt(folder, gitDir)
    await finishLine(r)
    optIn(r)
    const plan = await r.call<FactoryPublishResult>('factory-publish', { order: 'acme/1', dryRun: true })
    const seen: PublishPlan[] = []
    vi.spyOn(r.publishing, 'publish').mockImplementation(async (p) => {
      seen.push(p)
      return { url: 'https://github.com/acme/widgets/pull/3', head: p.commit }
    })
    const done = await r.call<FactoryPublishResult>('factory-publish', { order: 'acme/1', plan: plan.hash })
    expect(done).toMatchObject({ dryRun: false, published: { url: 'https://github.com/acme/widgets/pull/3', head: sha } })
    expect(done.text).toContain('Foreman never merges')
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ repo: 'acme/widgets', account: 'acme-owner', branch: 'factory/acme-1' })
  })

  it('keeps the verified and reviewed commit on the order and in the pass events, and plans a push from them', async () => {
    let sha = ''
    const { r, folder, gitDir } = await published({ verifyCommit: () => sha })
    sha = await repoAt(folder, gitDir)
    await finishLine(r)
    const app = r.factory.apps()[0]
    const order = r.factory.orders(app.id)[0]
    expect(order).toMatchObject({ verifiedCommit: sha, reviewedCommit: sha })
    const events = r.factory.events(app.id, order.id)
    expect(events.find((e) => e.kind === 'pass' && e.data.station === 'verify')?.data).toMatchObject({ commit: sha, howToTry: expect.any(String) })
    expect(events.find((e) => e.kind === 'pass' && e.data.station === 'review')?.data).toMatchObject({ commit: sha })
    optIn(r)
    const before = eventCount(r)

    const out = await r.call<FactoryPublishResult>('factory-publish', { order: 'acme/1', dryRun: true })
    expect(out.blockers).toEqual([])
    expect(out.plan).toMatchObject({ commit: sha, repo: 'acme/widgets', account: 'acme-owner', branch: 'factory/acme-1', remoteUrl: 'https://github.com/acme/widgets.git' })
    expect(out.hash).toBe(createHash('sha256').update(publishPlanText(out.plan as PublishPlan)).digest('hex'))
    expect(out.plan?.pr.base).toBe('main')
    expect(out.plan?.pr.body).toContain('src/auth.ts')
    expect(out.plan?.pr.body).toContain('Naming could be clearer')
    expect(out.text).toContain(`Push ${sha.slice(0, 12)} to https://github.com/acme/widgets.git as factory/acme-1`)
    expect(out.text).toContain('git push --no-verify --porcelain')
    expect(out.text).toContain('gh pr create --repo acme/widgets --base main --head factory/acme-1 --title')
    expect(out.text).toContain('--body-file -')
    expect(out.text).not.toMatch(/--body(?!-file)/)
    // The gh line printed is the plan's own arguments, the ones the hash covers.
    const quote = (a: string): string => (/^[\w@%+=:,./^{}-]+$/.test(a) ? a : JSON.stringify(a))
    expect(out.text).toContain(`gh ${(out.plan as PublishPlan).pr.args.map(quote).join(' ')}   (the body below goes in on standard input)`)
    expect(out.text.trim().split('\n').pop()).toBe(`Plan: ${out.hash}`)
    expect(out.hash).toMatch(/^[0-9a-f]{64}$/)
    // The same inputs give the same hash, and another base gives another. Nothing was written.
    expect((await r.call<FactoryPublishResult>('factory-publish', { order: 'acme/1', dryRun: true })).hash).toBe(out.hash)
    expect((await r.call<FactoryPublishResult>('factory-publish', { order: 'acme/1', dryRun: true, base: 'develop' })).hash).not.toBe(out.hash)
    expect(Object.keys(out).sort()).toEqual(['blockers', 'dryRun', 'hash', 'plan', 'text'])
    expect(eventCount(r)).toBe(before)
  })

  it('blocks when Review looked at another commit, or the commit is not in the app folder', async () => {
    let sha = ''
    const other = 'f'.repeat(40)
    const drift = await published({ verifyCommit: () => sha, reviewCommit: () => other })
    sha = await repoAt(drift.folder, drift.gitDir)
    await finishLine(drift.r)
    optIn(drift.r)
    const a = await drift.r.call<FactoryPublishResult>('factory-publish', { order: 'acme/1', dryRun: true })
    expect(a.plan).toBeUndefined()
    expect(a.blockers.join('\n')).toContain("The evidence doesn't match")

    const missing = await published({ verifyCommit: () => other })
    await finishLine(missing.r)
    optIn(missing.r)
    const b = await missing.r.call<FactoryPublishResult>('factory-publish', { order: 'acme/1', dryRun: true })
    expect(b.blockers.join('\n')).toContain(`The verified commit ${other.slice(0, 12)} isn't in the app folder.`)
  })

  it('stores only the station’s own evidence fields, and fails a station whose evidence could stand in for the event’s station, packet or commit', async () => {
    let sha = ''
    const other = 'f'.repeat(40)
    let bad = true
    const stations: StationRunners = {
      ...STUB_STATIONS,
      order: {
        ...STUB_STATIONS.order,
        // A runner's evidence is checked at run time, whatever its type says: the first Verify gives evidence it may not,
        // the second gives its own.
        verify: async (ctx) => {
          if (bad) {
            bad = false
            return {
              outcome: 'pass',
              commit: sha,
              evidence: { station: 'review', packet: 'p'.repeat(64), commit: other, findings: [{ severity: 'high', text: 'Verify does not record findings' }], howToTry: 'npm start' } as unknown as StationEvidence
            }
          }
          return {
            outcome: 'pass',
            commit: sha,
            evidence: {
              results: (ctx.order?.spec.scenarios ?? []).map((s) => ({ id: s.id, outcome: 'passed' as const, commit: sha, variations: { total: 1, passed: 1 } })),
              howToTry: 'npm start',
              notVerified: ['Load']
            }
          }
        },
        review: async () => ({ outcome: 'pass', commit: sha, evidence: { findings: [{ severity: 'low', text: 'ok' }] } })
      }
    }
    const r = await rig({ stations })
    const made = await r.create()
    await r.call('factory-wait', { app: made.id })
    sha = await repoAt(path.join(r.base, 'acme'), appGitDir(r.base, r.factory.apps()[0].id))
    await finishLine(r)
    const app = r.factory.apps()[0]
    const order = r.factory.orders(app.id)[0]
    const events = r.factory.events(app.id, order.id)
    const passes = events.filter((e) => e.kind === 'pass')
    const verify = passes.filter((e) => e.data.station === 'verify')
    const review = passes.filter((e) => e.data.station === 'review')
    // The bad evidence failed Verify once (nothing of it was stored), and the second run passed.
    const fail = events.find((e) => e.kind === 'fail')
    expect(fail?.data.reason).toMatch(/verify station gave evidence that can’t be used.*“station”.*“packet”.*“commit”.*“findings”/)
    expect(verify).toHaveLength(1)
    expect(review).toHaveLength(1)
    expect(Object.keys(verify[0].data).sort()).toEqual(['commit', 'howToTry', 'notVerified', 'results', 'station'])
    expect(verify[0].data).toMatchObject({ station: 'verify', commit: sha, notVerified: ['Load'] })
    expect((verify[0].data.results as unknown[]).length).toBe(order.spec.scenarios.length)
    expect(Object.keys(review[0].data).sort()).toEqual(['commit', 'findings', 'station'])
    expect(review[0].data).toMatchObject({ station: 'review', commit: sha, findings: [{ severity: 'low', text: 'ok' }] })
    expect(order).toMatchObject({ verifiedCommit: sha, reviewedCommit: sha })
  })

  it('runs the command: sends the options, prints the text, and exits 7 on blockers and 0 on a plan', async () => {
    const answer = (blockers: string[]) => ({ 'factory-publish': { dryRun: true, blockers, text: blockers.length ? 'Nothing can be published yet:\n- x' : 'Plan: abc', ...(blockers.length ? {} : { hash: 'abc' }) } })
    const ok = await runLine(['factory', 'publish', 'acme/1', '--dry-run'], answer([]))
    await ok.done
    expect(ok.sent).toEqual([['factory-publish', { order: 'acme/1', dryRun: true }]])
    expect(ok.out).toEqual(['Plan: abc'])
    expect(process.exitCode).toBeUndefined()
    const blocked = await runLine(['factory', 'publish', 'acme/1', '--dry-run', '--base', 'develop', '--json'], answer(['x']))
    await blocked.done
    expect(blocked.sent[0][1]).toMatchObject({ base: 'develop' })
    expect(JSON.parse(blocked.out[0])).toMatchObject({ dryRun: true, blockers: ['x'] })
    expect(process.exitCode).toBe(7)
    process.exitCode = undefined
    // A real publish sends the plan's hash, and nothing else about where.
    const real = await runLine(['factory', 'publish', 'acme/1', '--plan', 'abc'], answer([]))
    await real.done
    expect(real.sent).toEqual([['factory-publish', { order: 'acme/1', dryRun: false, plan: 'abc' }]])
  })

  it('treats a missing order, a missing --dry-run or --plan, and both together as a usage error (exit 2) and sends nothing', async () => {
    for (const line of [
      ['factory', 'publish', '--dry-run'],
      ['factory', 'publish', 'acme/1'],
      ['factory', 'publish', 'acme/1', '--dry-run', '--plan', 'abc']
    ]) {
      const { err, sent } = await usageFailure(line)
      expect(err.exitCode, line.join(' ')).toBe(2)
      expect(sent).toEqual([])
    }
    // The fork options are gone.
    const gone = await usageFailure(['factory', 'publish', 'acme/1', '--dry-run', '--fork-owner', 'c'])
    expect(gone.err.exitCode).toBe(2)
  })
})
