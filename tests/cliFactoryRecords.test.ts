// `foreman factory records|scorecard|targets|line` (src/shared/cliCommandsFactoryRecords.ts, src/main/cli/factoryRecords.ts,
// src/cli/commands/factoryRecords.ts): the table, the policy tier, the handlers on a real service, and the runners.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CliError } from '../src/cli/client'
import type { Context } from '../src/cli/command'
import { factoryRecordsRunners } from '../src/cli/commands/factoryRecords'
import { renderCommandHelp } from '../src/cli/help'
import { ERROR_EXIT } from '../src/cli/protocol'
import { parseCommandArgs } from '../src/cli/registry'
import { FACTORY_METHODS, FACTORY_OFF } from '../src/main/cli/factory'
import { FACTORY_RECORDS_METHODS } from '../src/main/cli/factoryRecords'
import { CliCodedError, tierCheck } from '../src/main/cliServer'
import type { CliContext } from '../src/main/cli/methods'
import { ForemanDb } from '../src/main/db'
import { FactoryService } from '../src/main/factory'
import { defaultSettings } from '../src/main/store'
import { COMMANDS, commandName, findCommand } from '../src/shared/cliCommands'
import { FACTORY_RECORDS_COMMANDS } from '../src/shared/cliCommandsFactoryRecords'
import type { FactoryEventKind, FactoryOrder } from '../src/shared/factory'
import type { FactoryLineShowResult, FactoryRecordsResult, FactoryScorecardResult, FactoryTargetShowResult, FactoryTargetsResult } from '../src/shared/cli/factoryRecords'
import type { FactoryNewResult, FactoryShowResult, FactoryStatusResult } from '../src/shared/cli/factory'
import { stubHost } from './cliHost'
import { tempDir, waitFor } from './helpers'

const dbs: ForemanDb[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
  process.exitCode = undefined
})

const ctxOf = (): CliContext => ({ request: { method: 'x' } as CliContext['request'], caller: undefined, signal: undefined, progress: () => undefined })

async function rig(over: { flows?: boolean; noFactory?: boolean } = {}) {
  const base = await tempDir('foreman-cli-factory-records-')
  const db = new ForemanDb(path.join(base, 'foreman.db'))
  dbs.push(db)
  const factory = new FactoryService({ db: () => db, enabled: () => over.flows !== false })
  const settings = { ...defaultSettings(), flows: over.flows !== false }
  const host = stubHost({ state: () => ({ repos: [], workspaces: [], sessions: [], settings }), ...(over.noFactory ? {} : { factory }) })
  const plan = path.join(base, 'plan.md')
  await writeFile(plan, '# Acme\n\nSay hello.\n')
  const call = async <T>(method: string, params?: unknown): Promise<T> => (await FACTORY_RECORDS_METHODS[method].handle(host, params, ctxOf())) as T
  const status = async (app: string) => (await FACTORY_METHODS_CALL(host, 'factory-status', { app })) as FactoryStatusResult
  /** An app taken through both approvals, so its one work order is done. */
  async function finished(name: string): Promise<FactoryNewResult> {
    const made = (await FACTORY_METHODS_CALL(host, 'factory-new', { folder: path.join(base, name), plan })) as FactoryNewResult
    await waitFor(async () => expect((await status(name)).app?.status).toBe('waiting'))
    const hash = ((await FACTORY_METHODS_CALL(host, 'factory-show', { target: name, packet: true })) as FactoryShowResult).packet?.hash as string
    await FACTORY_METHODS_CALL(host, 'factory-approve', { target: name, packet: hash })
    await waitFor(async () => expect((await status(name)).orders?.[0]?.status).toBe('waiting'))
    const orderHash = ((await FACTORY_METHODS_CALL(host, 'factory-show', { target: `${name}/1`, packet: true })) as FactoryShowResult).packet?.hash as string
    await FACTORY_METHODS_CALL(host, 'factory-approve', { target: `${name}/1`, packet: orderHash })
    await waitFor(async () => expect((await status(name)).app?.phase).toBe('done'))
    return made
  }
  const addEvent = (appId: string, orderId: string | null, kind: FactoryEventKind, data: Record<string, unknown>, at = new Date().toISOString()) =>
    db.appendFactoryEvent({ appId, orderId, kind, data, at })
  return { base, db, factory, host, plan, call, finished, addEvent }
}

// The core methods, to drive a real line through the CLI the way a person does.
async function FACTORY_METHODS_CALL(host: ReturnType<typeof stubHost>, method: string, params: unknown): Promise<unknown> {
  return FACTORY_METHODS[method].handle(host, params, ctxOf())
}

const failure = async (p: Promise<unknown>): Promise<CliCodedError> => {
  try {
    await p
  } catch (err) {
    if (err instanceof CliCodedError) return err
    throw err
  }
  throw new Error('expected a failure')
}

describe('the records command table', () => {
  it('has five read commands in the work group, each with help and examples that parse', () => {
    expect(FACTORY_RECORDS_COMMANDS.map(commandName)).toEqual(['factory records', 'factory scorecard', 'factory targets', 'factory targets show', 'factory line show'])
    for (const spec of FACTORY_RECORDS_COMMANDS) {
      const name = commandName(spec)
      expect(COMMANDS, name).toContain(spec)
      expect(spec.group, name).toBe('work')
      expect(spec.tier, name).toBe('read')
      expect(spec.noAssistant, name).toBeUndefined()
      expect(spec.usage.startsWith(`foreman ${name}`), name).toBe(true)
      const help = renderCommandHelp(spec)
      for (const option of Object.keys(spec.options)) expect(help, `${name} --${option}`).toContain(`--${option}`)
      for (const example of spec.examples ?? []) expect(findCommand(example.split(' ').slice(1), COMMANDS), example).toMatchObject({ spec })
    }
    expect(Object.keys(factoryRecordsRunners).sort()).toEqual(FACTORY_RECORDS_COMMANDS.map(commandName).sort())
    expect(Object.fromEntries(Object.entries(FACTORY_RECORDS_METHODS).map(([m, d]) => [m, d.tier]))).toEqual({
      'factory-records': 'read',
      'factory-scorecard': 'read',
      'factory-targets': 'read',
      'factory-target-show': 'read',
      'factory-line-show': 'read'
    })
  })

  it('serves every one to an agent turn, which can only read', () => {
    const caller = { sessionId: 's1', turnId: 't', token: 'k' }
    for (const method of Object.keys(FACTORY_RECORDS_METHODS)) expect(tierCheck(method, 'read', { v: 2, method, caller }, stubHost()), method).toBeNull()
  })

  it('finds `targets show` before `targets`', () => {
    expect(findCommand(['factory', 'targets', 'show', 'web'], COMMANDS)).toMatchObject({ spec: { path: ['factory', 'targets', 'show'] }, rest: ['web'] })
    expect(findCommand(['factory', 'targets'], COMMANDS)).toMatchObject({ spec: { path: ['factory', 'targets'] } })
  })
})

describe('when the factory is off or absent', () => {
  it('answers refused with the switch named, and not-supported without a factory', async () => {
    const off = await rig({ flows: false })
    for (const method of Object.keys(FACTORY_RECORDS_METHODS)) expect(await failure(off.call(method, { target: 'x', app: ['x'], profile: 'web' })), method).toMatchObject({ code: 'refused', message: FACTORY_OFF })
    const none = await rig({ noFactory: true })
    for (const method of Object.keys(FACTORY_RECORDS_METHODS)) expect(await failure(none.call(method, { target: 'x', app: ['x'], profile: 'web' })), method).toMatchObject({ code: 'not-supported' })
  })
})

describe('factory records', () => {
  it('folds a finished work order’s events into its record, and prints it', async () => {
    const r = await rig()
    const made = await r.finished('acme')
    const order = r.db.factoryOrders(made.id)[0] as FactoryOrder
    // What a real station would have recorded, beside the line's own events.
    r.addEvent(made.id, order.id, 'spend', { run: 'r', n: 1, model: 'claude-opus-5-5', micros: 0, usage: {}, tokens: { input: 1200, output: 300, write5m: 0, write1h: 0, read: 0 }, complete: true })
    r.addEvent(made.id, order.id, 'review-note', { minutes: 15, edited: false })
    const result = await r.call<FactoryRecordsResult>('factory-records', { target: 'acme' })
    expect(result.app).toBe('acme')
    expect(result.records).toHaveLength(1)
    const rec = result.records[0]
    expect(rec).toMatchObject({ seq: 1, outcome: 'dry-run', review: { acceptedWithoutEdits: true, reviewMinutes: 15 }, totals: { turns: 1 } })
    expect(rec.counts.approvals).toBe(1)
    expect(rec.stations.map((s) => s.station)).toContain('spec')
    expect(result.text).toContain('acme/1')
    expect(result.text).toContain('Review: 15 min · accepted without edits')
    // A spend written after the line ended belongs to the last station that started.
    expect(rec.stations.find((x) => x.station === 'pull-request')).toMatchObject({ model: 'claude-opus-5-5', turns: 1 })
    // `<app>/<n>` gives that work order alone.
    const one = await r.call<FactoryRecordsResult>('factory-records', { target: 'acme/1' })
    expect(one.records.map((x) => x.orderId)).toEqual([order.id])
    expect(await failure(r.call('factory-records', { target: 'acme/9' }))).toMatchObject({ code: 'not-found' })
    expect(ERROR_EXIT[(await failure(r.call('factory-records', { target: 'nope' }))).code]).toBe(8)
  })

  it('writes nothing: the events are the same after reading', async () => {
    const r = await rig()
    const made = await r.finished('acme')
    const before = r.db.factoryEvents(made.id)
    await r.call('factory-records', { target: 'acme' })
    await r.call('factory-scorecard', { app: ['acme'] })
    expect(r.db.factoryEvents(made.id)).toEqual(before)
  })
})

describe('factory scorecard', () => {
  it('adds up several apps, never counts a partly verified order as verified, and keeps their cards apart', async () => {
    const r = await rig()
    const a = await r.finished('acme')
    const b = await r.finished('beta')
    const orderA = r.db.factoryOrders(a.id)[0]
    const orderB = r.db.factoryOrders(b.id)[0]
    r.addEvent(a.id, orderA.id, 'pass', { station: 'verify', results: [{ id: 'S1', outcome: 'passed' }] })
    r.addEvent(b.id, orderB.id, 'pass', { station: 'verify', results: [{ id: 'S1', outcome: 'partly' }] })
    const result = await r.call<FactoryScorecardResult>('factory-scorecard', { app: ['acme', 'beta', 'acme'] })
    expect(result.apps.map((c) => c.name)).toEqual(['acme', 'beta'])
    expect(result.apps[0].card).toMatchObject({ verified: 1, partlyVerified: 0, scenarios: { passed: 1, partly: 0 } })
    expect(result.apps[1].card).toMatchObject({ verified: 0, partlyVerified: 1, scenarios: { passed: 0, partly: 1 } })
    expect(result.total).toMatchObject({ orders: 2, reachedPr: 2, verified: 1, partlyVerified: 1, scenarios: { passed: 1, partly: 1, failed: 0 } })
    expect(result.text).toContain('Partly verified (never counted as passed)')
    expect(result.text).toContain('All apps')
    expect(await failure(r.call('factory-scorecard', { app: [] }))).toMatchObject({ code: 'invalid' })
    expect(await failure(r.call('factory-scorecard', { app: ['acme', 'nope'] }))).toMatchObject({ code: 'not-found' })
  })

  it('prints a baseline beside the numbers, lists a plan no app matched, and refuses one in the wrong shape', async () => {
    const r = await rig()
    await r.finished('acme')
    const baseline = { version: 1, name: 'by hand', plans: [{ app: 'acme', orders: 3, minutes: 300 }, { app: 'ghost', orders: 1 }] }
    const result = await r.call<FactoryScorecardResult>('factory-scorecard', { app: ['acme'], baseline })
    expect(result.baseline?.name).toBe('by hand')
    expect(result.baseline?.plans[0]).toMatchObject({ app: 'acme', matched: 'acme', measures: [{ measure: 'orders', factory: 1, baseline: 3, delta: -2 }, { measure: 'minutes', baseline: 300 }] })
    expect(result.baseline?.plans[1]).toEqual({ app: 'ghost', matched: null, measures: [] })
    expect(result.text).toContain('Baseline: by hand')
    expect(result.text).toContain('ghost: not matched')
    const bad = await failure(r.call('factory-scorecard', { app: ['acme'], baseline: { version: 1, plans: [{ app: 'acme', orders: 'many' }] } }))
    expect(bad).toMatchObject({ code: 'invalid', message: expect.stringContaining('plans.0.orders') })
  })
})

describe('factory targets and line show', () => {
  it('lists the profiles, shows one, and says which are there when one is not', async () => {
    const r = await rig()
    const list = await r.call<FactoryTargetsResult>('factory-targets')
    expect(list.targets.map((t) => t.name)).toEqual(['web', 'electron', 'api'])
    expect(list.text).toContain('TARGET')
    const web = await r.call<FactoryTargetShowResult>('factory-target-show', { profile: 'web' })
    expect(web.target.name).toBe('web')
    expect(web.text).toContain('npm run typecheck')
    expect(web.text).toContain('api.anthropic.com')
    const missing = await failure(r.call('factory-target-show', { profile: 'ios' }))
    expect(missing).toMatchObject({ code: 'not-found', hint: expect.stringContaining('web') })
  })

  it('shows both lines with who does each station and where a failure goes', async () => {
    const r = await rig()
    const result = await r.call<FactoryLineShowResult>('factory-line-show')
    expect(result.lines.map((l) => l.kind)).toEqual(['app', 'order'])
    expect(result.text).toContain('Work-order line: default v1')
    expect(result.text).toMatch(/verify\s+foreman\s+build/)
    expect(result.text).toMatch(/approve\s+person\s+spec/)
    expect(result.text).toContain('Reopen a finished line at: build, spec')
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
  return { done: factoryRecordsRunners[commandName(found.spec)](context), sent, out }
}

const usageFailure = async (line: string[], cwd?: string) => {
  try {
    await (await runLine(line, {}, cwd)).done
  } catch (err) {
    return err as CliError
  }
  throw new Error(`expected a usage error for ${line.join(' ')}`)
}

describe('the records runners', () => {
  it('send the words and print the text', async () => {
    const records = await runLine(['factory', 'records', 'acme/2'], { 'factory-records': { text: 'the record' } })
    await records.done
    expect(records.sent).toEqual([['factory-records', { target: 'acme/2' }]])
    expect(records.out).toEqual(['the record'])
    const targets = await runLine(['factory', 'targets'], { 'factory-targets': { text: 'web' } })
    await targets.done
    expect(targets.sent).toEqual([['factory-targets', {}]])
    const show = await runLine(['factory', 'targets', 'show', 'web'], { 'factory-target-show': { text: 'web in full' } })
    await show.done
    expect(show.sent).toEqual([['factory-target-show', { profile: 'web' }]])
    const line = await runLine(['factory', 'line', 'show', '--json'], { 'factory-line-show': { lines: [], text: 'x' } })
    await line.done
    expect(JSON.parse(line.out[0])).toEqual({ lines: [], text: 'x' })
  })

  it('scorecard sends every app, and the baseline file read against the working folder', async () => {
    const base = await tempDir('foreman-cli-factory-records-cwd-')
    await mkdir(path.join(base, 'sub'))
    await writeFile(path.join(base, 'sub', 'baseline.json'), JSON.stringify({ version: 1, plans: [{ app: 'acme', orders: 2 }] }))
    const r = await runLine(['factory', 'scorecard', 'acme', 'beta', '--baseline', 'sub/baseline.json'], { 'factory-scorecard': { text: 'card' } }, base)
    await r.done
    expect(r.sent).toEqual([['factory-scorecard', { app: ['acme', 'beta'], baseline: { version: 1, plans: [{ app: 'acme', orders: 2 }] } }]])
    const plain = await runLine(['factory', 'scorecard', 'acme'], { 'factory-scorecard': { text: 'card' } })
    await plain.done
    expect(plain.sent).toEqual([['factory-scorecard', { app: ['acme'] }]])
  })

  it('treat missing words, a missing or unreadable baseline and too many words as usage errors, and send nothing', async () => {
    const base = await tempDir('foreman-cli-factory-records-cwd-')
    await writeFile(path.join(base, 'bad.json'), '{ nope')
    const cases: [string[], string][] = [
      [['factory', 'records'], 'Name an app'],
      [['factory', 'records', 'a', 'b'], 'Too many words'],
      [['factory', 'scorecard'], 'Name at least one app'],
      [['factory', 'scorecard', 'acme', '--baseline', 'gone.json'], 'no such file'],
      [['factory', 'scorecard', 'acme', '--baseline', 'bad.json'], 'isn’t JSON'],
      [['factory', 'targets', 'web'], 'Too many words'],
      [['factory', 'targets', 'show'], 'Name a profile']
    ]
    for (const [line, message] of cases) {
      const err = await usageFailure(line, base)
      expect(err.exitCode, line.join(' ')).toBe(2)
      expect(err.message, line.join(' ')).toContain(message)
    }
  })
})
