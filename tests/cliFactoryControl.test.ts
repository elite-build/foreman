// `foreman factory` controls: the command table and tiers (src/shared/cliCommandsFactoryControl.ts), the policy, the
// handlers on a real service (src/main/cli/factoryControl.ts) and the runners' words (src/cli/commands/factoryControl.ts).
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CliError } from '../src/cli/client'
import type { Context } from '../src/cli/command'
import { factoryControlRunners } from '../src/cli/commands/factoryControl'
import { renderCommandHelp } from '../src/cli/help'
import { ERROR_EXIT } from '../src/cli/protocol'
import { parseCommandArgs } from '../src/cli/registry'
import { FACTORY_CONTROL_METHODS } from '../src/main/cli/factoryControl'
import type { CliContext } from '../src/main/cli/methods'
import { CliCodedError, tierCheck } from '../src/main/cliServer'
import { ForemanDb } from '../src/main/db'
import { FactoryService, STUB_STATIONS, type StationRunners } from '../src/main/factory'
import { defaultSettings } from '../src/main/store'
import { COMMANDS, commandName, findCommand } from '../src/shared/cliCommands'
import { FACTORY_CONTROL_COMMANDS } from '../src/shared/cliCommandsFactoryControl'
import { FACTORY_COMMANDS } from '../src/shared/cliCommandsFactory'
import type { FactoryApp, FactoryOrder } from '../src/shared/factory'
import type { Session, Workspace } from '../src/shared/types'
import { FACTORY_METHODS } from '../src/main/cli/factory'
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

const questions = [
  { id: 'Q1', text: 'Who?', recommended: 'Anyone' },
  { id: 'Q2', text: 'Where?', recommended: 'SQLite' }
]
const asking: StationRunners = {
  app: {
    ...STUB_STATIONS.app,
    shape: async () => ({
      outcome: 'pass',
      target: 'web',
      orders: [{ title: 'One', scenarios: [{ id: 'S1', kind: 'new', text: 'works' }] }],
      app: { shape: { files: { spec: 'a'.repeat(64), features: 'b'.repeat(64), target: 'c'.repeat(64), changes: 'd'.repeat(64) }, questions, planCoverage: [] } }
    })
  },
  order: { ...STUB_STATIONS.order }
}

async function rig(over: { flows?: boolean; noFactory?: boolean; stations?: StationRunners } = {}) {
  const base = await tempDir('foreman-cli-factory-control-')
  const db = new ForemanDb(path.join(base, 'foreman.db'))
  dbs.push(db)
  const factory = new FactoryService({ db: () => db, enabled: () => over.flows !== false, ...(over.stations ? { stations: over.stations } : {}) })
  const settings = { ...defaultSettings(), flows: over.flows !== false }
  const host = stubHost({ state: () => ({ repos: [], workspaces: [], sessions: [], settings }), ...(over.noFactory ? {} : { factory }) })
  const plan = path.join(base, 'plan.md')
  await writeFile(plan, '# Acme\n\nSay hello.\n')
  const call = async <T>(method: string, params?: unknown, ctx: CliContext = ctxOf()): Promise<T> => {
    const def = FACTORY_CONTROL_METHODS[method] ?? FACTORY_METHODS[method]
    return (await def.handle(host, params, ctx)) as T
  }
  const create = async (name = 'acme', turns?: number) => {
    await mkdir(path.join(base, name), { recursive: true }).catch(() => undefined)
    return call<{ id: string }>('factory-new', { folder: path.join(base, name, 'app'), plan, ...(turns ? { turns } : {}) })
  }
  return { base, db, factory, host, plan, call, create }
}

const failure = async (p: Promise<unknown>): Promise<CliCodedError> => {
  try {
    await p
  } catch (err) {
    return err as CliCodedError
  }
  throw new Error('expected a failure')
}
const waiting = (r: Awaited<ReturnType<typeof rig>>, app: FactoryApp, seq?: number) =>
  waitFor(() => {
    const position = seq === undefined ? r.factory.app(app.id)?.position : r.factory.orders(app.id).find((o) => o.seq === seq)?.position
    expect(position).toMatchObject({ status: 'waiting', station: 'approve' })
  })
const appOf = (r: Awaited<ReturnType<typeof rig>>, id: string): FactoryApp => r.factory.app(id) as FactoryApp
const orderOf = (r: Awaited<ReturnType<typeof rig>>, id: string, seq: number): FactoryOrder => r.factory.orders(id).find((o) => o.seq === seq) as FactoryOrder

describe('the factory control command table', () => {
  it('declares the ten controls, each with help and examples that parse, in the work group', () => {
    expect(FACTORY_CONTROL_COMMANDS.map(commandName)).toEqual([
      'factory answer',
      'factory send-back',
      'factory pause',
      'factory resume',
      'factory budget',
      'factory discard',
      'factory order add',
      'factory halt',
      'factory unhalt',
      'factory review-note'
    ])
    for (const spec of FACTORY_CONTROL_COMMANDS) {
      const name = commandName(spec)
      expect(COMMANDS, name).toContain(spec)
      expect(FACTORY_COMMANDS, name).toContain(spec)
      expect(spec.group, name).toBe('work')
      expect(spec.usage.startsWith(`foreman ${name}`), name).toBe(true)
      expect(spec.examples?.length, name).toBeGreaterThan(0)
      const help = renderCommandHelp(spec)
      for (const option of Object.keys(spec.options)) expect(help, `${name} --${option}`).toContain(`--${option}`)
      for (const example of spec.examples ?? []) expect(findCommand(example.split(' ').slice(1), COMMANDS), example).toMatchObject({ spec })
    }
    expect(Object.keys(factoryControlRunners).sort()).toEqual(FACTORY_CONTROL_COMMANDS.map(commandName).sort())
    expect(Object.keys(FACTORY_CONTROL_METHODS).sort()).toEqual(FACTORY_CONTROL_COMMANDS.map((c) => commandName(c).replace(/ /g, '-')).sort())
  })

  it('has the tiers of the design; halt is open to everyone, and what approves, spends or lets go is yours', () => {
    const tiers = Object.fromEntries(FACTORY_CONTROL_COMMANDS.map((c) => [commandName(c), c.tier]))
    expect(tiers).toEqual({
      'factory answer': 'act',
      'factory send-back': 'act',
      'factory pause': 'act',
      'factory resume': 'act',
      'factory budget': 'admin',
      'factory discard': 'act',
      'factory order add': 'act',
      'factory halt': 'act',
      'factory unhalt': 'admin',
      'factory review-note': 'admin'
    })
    expect(Object.fromEntries(Object.entries(FACTORY_CONTROL_METHODS).map(([m, d]) => [m, d.tier]))).toEqual(
      Object.fromEntries(Object.entries(tiers).map(([n, t]) => [n.replace(/ /g, '-'), t]))
    )
    expect(FACTORY_CONTROL_COMMANDS.filter((c) => c.noAssistant).map(commandName)).toEqual(['factory budget', 'factory unhalt', 'factory review-note'])
    expect(FACTORY_CONTROL_COMMANDS.find((c) => commandName(c) === 'factory halt')?.noAssistant).toBeUndefined()
  })
})

describe('the factory control policy', () => {
  const tab = { id: 's1', workspaceId: 'ws1', agent: 'claude', status: 'idle', queue: [] } as unknown as Session
  const ws = { id: 'ws1', repoId: 'r1', name: 'lisbon', state: 'ready' } as Workspace
  const caller = { sessionId: 's1', turnId: 't', token: 'k' }
  const agent = (mayStart: boolean) => stubHost({ identifyCaller: () => ({ kind: 'turn', session: tab, ws, turnId: 't', live: true }), agentsMayStart: () => mayStart })

  it('never serves budget, unhalt or review-note to an agent turn, and serves them to the app token', () => {
    for (const method of ['factory-budget', 'factory-unhalt', 'factory-review-note']) {
      expect(tierCheck(method, 'admin', { v: 2, method, params: {}, caller, token: 'test-token' }, agent(true)), method).toMatchObject({ code: 'refused' })
      expect(tierCheck(method, 'admin', { v: 2, method, params: {}, token: 'test-token' }, stubHost()), method).toBeNull()
    }
  })

  it('serves halt to an agent turn, with no opt-in, and the other controls under the act tier', () => {
    expect(tierCheck('factory-halt', 'act', { v: 2, method: 'factory-halt', params: {}, caller }, agent(false))).toBeNull()
    for (const method of ['factory-answer', 'factory-send-back', 'factory-pause', 'factory-discard']) expect(tierCheck(method, 'act', { v: 2, method, params: {}, caller }, agent(false)), method).toBeNull()
  })

  it('wants the repository’s opt-in before an agent resumes the line or a work order, and refuses a capped turn', async () => {
    expect(tierCheck('factory-resume', 'act', { v: 2, method: 'factory-resume', params: {}, caller }, agent(false))).toMatchObject({ code: 'refused', error: expect.stringContaining('Let agents start workspaces and queue messages') })
    expect(tierCheck('factory-resume', 'act', { v: 2, method: 'factory-resume', params: {}, caller }, agent(true))).toBeNull()
    expect(tierCheck('factory-resume', 'act', { v: 2, method: 'factory-resume', params: {} }, stubHost())).toBeNull()
    const r = await rig()
    expect(await failure(r.call('factory-resume', { target: 'x' }, ctxOf('k', { cap: {} as never })))).toMatchObject({ code: 'refused', message: expect.stringContaining('can’t be resumed from this turn') })
  })

  it('wants the repository’s opt-in before an agent adds a work order', async () => {
    expect(tierCheck('factory-order-add', 'act', { v: 2, method: 'factory-order-add', params: {}, caller }, agent(false))).toMatchObject({ code: 'refused', error: expect.stringContaining('Let agents start workspaces and queue messages') })
    expect(tierCheck('factory-order-add', 'act', { v: 2, method: 'factory-order-add', params: {}, caller }, agent(true))).toBeNull()
    const r = await rig()
    expect(await failure(r.call('factory-order-add', { app: 'x', requirement: 'y' }, ctxOf('k', { cap: {} as never })))).toMatchObject({ code: 'refused', message: expect.stringContaining('can’t be added from this turn') })
  })
})

describe('when the factory is off or absent', () => {
  it('answers refused with the switch named, in every control', async () => {
    const r = await rig({ flows: false })
    for (const method of Object.keys(FACTORY_CONTROL_METHODS)) expect(await failure(r.call(method, {})), method).toMatchObject({ code: 'refused', message: expect.stringContaining('The factory is off') })
  })

  it('answers not-supported when this Foreman has none', async () => {
    const r = await rig({ noFactory: true })
    for (const method of Object.keys(FACTORY_CONTROL_METHODS)) expect(await failure(r.call(method, {})), method).toMatchObject({ code: 'not-supported' })
  })
})

describe('the control methods', () => {
  it('answers Shape’s questions, then approves with the new packet', async () => {
    const r = await rig({ stations: asking })
    const made = await r.create()
    const app = appOf(r, made.id)
    await waiting(r, app)
    const refusal = await failure(r.call('factory-approve', { target: 'app', packet: r.factory.appPacket(app.id).hash }))
    expect(refusal).toMatchObject({ code: 'refused', message: expect.stringContaining('Answer Shape’s questions first') })
    expect(ERROR_EXIT[refusal.code]).toBe(7)
    const set = await r.call<{ answered: string[]; open: string[]; text: string; packetHash: string }>('factory-answer', { app: 'app', answers: { Q2: 'Postgres' } })
    expect(set).toMatchObject({ answered: ['Q2'], open: ['Q1'] })
    expect(set.text).toContain('Still open: Q1')
    const all = await r.call<{ answered: string[]; open: string[]; text: string; packetHash: string }>('factory-answer', { app: 'app', acceptRecommended: true })
    expect(all.open).toEqual([])
    expect(all.text).toContain('Every question is answered')
    expect(all.packetHash).toBe(r.factory.appPacket(app.id).hash)
    expect(appOf(r, app.id).answers).toMatchObject({ Q1: { recommended: true }, Q2: { text: 'Postgres', recommended: false } })
    expect(ERROR_EXIT.invalid).toBe(2)
    expect(await failure(r.call('factory-answer', { app: 'app', answers: { Q9: 'x' } }))).toMatchObject({ code: 'invalid' })
    expect(await failure(r.call('factory-answer', { app: 'nope', acceptRecommended: true }))).toMatchObject({ code: 'not-found' })
    expect(await failure(r.call('factory-answer', { app: 'app', answers: { Q1: 4 } }))).toMatchObject({ code: 'invalid' })
    await r.call('factory-approve', { target: 'app', packet: all.packetHash.slice(0, 12) })
    expect(await failure(r.call('factory-answer', { app: 'app', acceptRecommended: true }))).toMatchObject({ code: 'refused' })
  })

  it('pauses, resumes, sends back, discards, adds an order and writes a review note', async () => {
    const r = await rig()
    const made = await r.create()
    const app = appOf(r, made.id)
    await waiting(r, app)
    await r.call('factory-approve', { target: 'app', packet: r.factory.appPacket(app.id).hash })
    await waiting(r, app, 1)
    const paused = await r.call<{ text: string; order?: { status: string } }>('factory-pause', { target: 'app' })
    expect(paused.order?.status).toBe('paused')
    expect(paused.text).toContain('Paused app/1')
    const resumed = await r.call<{ text: string; order?: { status: string } }>('factory-resume', { target: 'app/1' })
    expect(resumed.text).toContain('Resumed app/1')
    await waiting(r, app, 1)
    const back = await r.call<{ to: string; text: string }>('factory-send-back', { target: 'app/1', note: 'Be clearer' })
    expect(back).toMatchObject({ to: 'spec', reopened: false })
    expect(back.text).toBe('Sent app/1 back to spec, with your note.')
    await waiting(r, app, 1)
    const added = await r.call<{ text: string; order?: { ref: string; title: string } }>('factory-order-add', { app: 'app', requirement: 'Export as CSV' })
    expect(added.text).toContain('Added work order')
    const discarded = await r.call<{ text: string }>('factory-discard', { order: 'app/1', reopenWhen: 'Next quarter' })
    expect(discarded.text).toContain('Discarded app/1')
    expect(orderOf(r, app.id, 1).discarded).toBe(true)
    expect(await failure(r.call('factory-discard', { order: 'app', reopenWhen: 'x' }))).toMatchObject({ code: 'invalid' })
    expect(await failure(r.call('factory-discard', { order: 'app/9', reopenWhen: 'x' }))).toMatchObject({ code: 'not-found' })
    const note = await r.call<{ text: string }>('factory-review-note', { order: 'app/1', minutes: 12, noEdits: true })
    expect(note.text).toBe('Noted app/1: 12 minutes, accepted without edits.')
    expect(orderOf(r, app.id, 1).review).toEqual({ minutes: 12, acceptedWithoutEdits: true })
    expect(await failure(r.call('factory-review-note', { order: 'app/1', minutes: 3 }))).toMatchObject({ code: 'invalid' })
    expect(await failure(r.call('factory-review-note', { order: 'app/1', minutes: 3, edited: true, noEdits: true }))).toMatchObject({ code: 'invalid' })
    expect(await failure(r.call('factory-review-note', { order: 'app/1', edited: true }))).toMatchObject({ code: 'invalid' })
  })

  it('raises budgets in turns or dollars and refuses the rest', async () => {
    const r = await rig()
    const made = await r.create('acme', 100)
    const app = appOf(r, made.id)
    await waiting(r, app)
    const up = await r.call<{ unit: string; from: number; to: number; text: string }>('factory-budget', { target: 'app', turns: 250 })
    expect(up).toMatchObject({ unit: 'turns', from: 100, to: 250 })
    expect(up.text).toBe('Raised app’s budget from 100 model calls to 250 model calls.')
    const usd = await r.call<{ unit: string; from: number; to: number; text: string }>('factory-budget', { target: 'app', usd: 40 })
    expect(usd).toMatchObject({ unit: 'usd', from: 25, to: 40 })
    expect(usd.text).toContain('$25.00 to $40.00')
    expect(await failure(r.call('factory-budget', { target: 'app', turns: 250 }))).toMatchObject({ code: 'invalid' })
    expect(await failure(r.call('factory-budget', { target: 'app' }))).toMatchObject({ code: 'invalid' })
  })

  it('halts and unhalts, saying what it did', async () => {
    const r = await rig()
    await r.create()
    const halted = await r.call<{ halted: boolean; reason: string; text: string }>('factory-halt', { reason: 'Bill check' })
    expect(halted).toMatchObject({ halted: true, reason: 'Bill check' })
    expect(halted.text).toContain('Halted the factory: Bill check.')
    expect(r.factory.halted()).toBe('Bill check')
    expect(await r.call<{ halted: boolean; text: string }>('factory-unhalt', {})).toMatchObject({ halted: false, text: expect.stringContaining('is let go') })
    expect((await r.call<{ text: string }>('factory-unhalt', {})).text).toBe('The factory wasn’t halted.')
    expect((await r.call<{ text: string }>('factory-halt', {})).text).toMatch(/^Halted the factory\. /)
  })
})

async function runLine(line: string[], answers: Record<string, unknown> = {}, cwd = '/work') {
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
      return answers[method] ?? { text: 'ok' }
    }) as Context['send'],
    print: (value, text) => void out.push(opts.json ? JSON.stringify(value) : typeof text === 'function' ? text() : text),
    confirm: async () => true,
    note: () => undefined,
    progress: () => undefined
  }
  return { done: factoryControlRunners[commandName(found.spec)](context), sent, out }
}
const sentBy = async (line: string[], cwd?: string) => {
  const r = await runLine(line, {}, cwd)
  await r.done
  return r.sent
}
const usageFailure = async (line: string[], cwd?: string): Promise<CliError> => {
  try {
    await (await runLine(line, {}, cwd)).done
  } catch (err) {
    return err as CliError
  }
  throw new Error(`expected a usage error for ${line.join(' ')}`)
}

describe('the factory control runners', () => {
  it('answer sends the flag, the file’s answers and each --set over them', async () => {
    const base = await tempDir('foreman-cli-factory-control-cwd-')
    await writeFile(path.join(base, 'answers.json'), JSON.stringify({ Q1: 'From file', Q2: 'From file too' }))
    expect(await sentBy(['factory', 'answer', 'acme', '--accept-recommended'])).toEqual([['factory-answer', { app: 'acme', acceptRecommended: true }]])
    expect(await sentBy(['factory', 'answer', 'acme', '--file', 'answers.json', '--set', 'Q2=Postgres, a=b', '--set', 'Q3=Yes'], base)).toEqual([
      ['factory-answer', { app: 'acme', answers: { Q1: 'From file', Q2: 'Postgres, a=b', Q3: 'Yes' } }]
    ])
    expect(await sentBy(['factory', 'answer', 'acme', '--accept-recommended', '--set', 'Q2=No'])).toEqual([['factory-answer', { app: 'acme', acceptRecommended: true, answers: { Q2: 'No' } }]])
  })

  it('answer refuses no answer, a bad --set and a bad file, before sending', async () => {
    const base = await tempDir('foreman-cli-factory-control-cwd-')
    await writeFile(path.join(base, 'bad.json'), '{ nope')
    await writeFile(path.join(base, 'list.json'), '["a"]')
    expect(await usageFailure(['factory', 'answer', 'acme'])).toMatchObject({ message: expect.stringContaining('--accept-recommended') })
    expect(await usageFailure(['factory', 'answer'])).toMatchObject({ message: expect.stringContaining('Name an app') })
    expect(await usageFailure(['factory', 'answer', 'acme', '--set', 'Q2'])).toMatchObject({ message: expect.stringContaining('--set takes') })
    expect(await usageFailure(['factory', 'answer', 'acme', '--set', '=x'])).toMatchObject({ message: expect.stringContaining('--set takes') })
    expect(await usageFailure(['factory', 'answer', 'acme', '--file', 'bad.json'], base)).toMatchObject({ message: expect.stringContaining('isn’t JSON') })
    expect(await usageFailure(['factory', 'answer', 'acme', '--file', 'list.json'], base)).toMatchObject({ message: expect.stringContaining('object of question id') })
    expect(await usageFailure(['factory', 'answer', 'acme', '--file', 'missing.json'], base)).toMatchObject({ message: expect.stringContaining('no such file') })
  })

  it('sends the words of the other controls', async () => {
    expect(await sentBy(['factory', 'send-back', 'acme/1', '--note', 'Too vague'])).toEqual([['factory-send-back', { target: 'acme/1', note: 'Too vague' }]])
    expect(await sentBy(['factory', 'pause', 'acme'])).toEqual([['factory-pause', { target: 'acme' }]])
    expect(await sentBy(['factory', 'resume', 'acme/2'])).toEqual([['factory-resume', { target: 'acme/2' }]])
    expect(await sentBy(['factory', 'budget', 'acme', '--turns', '3000'])).toEqual([['factory-budget', { target: 'acme', turns: 3000 }]])
    expect(await sentBy(['factory', 'budget', 'acme', '--usd', '80.5'])).toEqual([['factory-budget', { target: 'acme', usd: 80.5 }]])
    expect(await sentBy(['factory', 'discard', 'acme/3', '--reopen-when', 'Later'])).toEqual([['factory-discard', { order: 'acme/3', reopenWhen: 'Later' }]])
    expect(await sentBy(['factory', 'order', 'add', 'acme', 'Export', 'as', 'CSV'])).toEqual([['factory-order-add', { app: 'acme', requirement: 'Export as CSV' }]])
    expect(await sentBy(['factory', 'halt', '--reason', 'Bill'])).toEqual([['factory-halt', { reason: 'Bill' }]])
    expect(await sentBy(['factory', 'halt'])).toEqual([['factory-halt', {}]])
    expect(await sentBy(['factory', 'unhalt'])).toEqual([['factory-unhalt', {}]])
    expect(await sentBy(['factory', 'review-note', 'acme/1', '--minutes', '12', '--no-edits'])).toEqual([['factory-review-note', { order: 'acme/1', minutes: 12, noEdits: true }]])
    expect(await sentBy(['factory', 'review-note', 'acme/1', '--minutes', '0', '--edited'])).toEqual([['factory-review-note', { order: 'acme/1', minutes: 0, edited: true }]])
  })

  it('refuses missing or inconsistent words before sending anything', async () => {
    const cases: [string[], string][] = [
      [['factory', 'send-back', 'acme'], 'Give a note'],
      [['factory', 'send-back', 'acme', '--note', '  '], 'Give a note'],
      [['factory', 'pause'], 'Name an app'],
      [['factory', 'resume'], 'Name an app'],
      [['factory', 'budget', 'acme'], '--turns'],
      [['factory', 'budget', 'acme', '--turns', '5', '--usd', '5'], '--turns'],
      [['factory', 'budget', 'acme', '--turns', 'many'], '--turns:'],
      [['factory', 'budget', 'acme', '--usd', '0'], '--usd:'],
      [['factory', 'discard', 'acme/1'], 'reopen'],
      [['factory', 'order', 'add', 'acme'], 'requirement'],
      [['factory', 'halt', 'now'], 'Too many words'],
      [['factory', 'review-note', 'acme/1', '--minutes', '5'], '--edited or --no-edits'],
      [['factory', 'review-note', 'acme/1', '--minutes', '5', '--edited', '--no-edits'], '--edited or --no-edits'],
      [['factory', 'review-note', 'acme/1', '--no-edits'], '--minutes'],
      [['factory', 'review-note', 'acme/1', '--minutes', 'x', '--no-edits'], '--minutes takes']
    ]
    for (const [line, text] of cases) expect(await usageFailure(line), line.join(' ')).toMatchObject({ message: expect.stringContaining(text) })
  })
})
