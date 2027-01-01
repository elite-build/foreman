// `foreman factory publishing on|off|status` and `ci-receipt` (P2, docs/research/software-factory-impl-2.md §6): the table, the
// tiers (the opt-in is admin and refused to an agent turn), the methods on a real service and database, and the runners.
import path from 'node:path'
import { writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { CliError } from '../src/cli/client'
import type { Context } from '../src/cli/command'
import { factoryRunners } from '../src/cli/commands/factory'
import { factoryPublishingRunners } from '../src/cli/commands/factoryPublishing'
import { renderCommandHelp } from '../src/cli/help'
import { ERROR_EXIT } from '../src/cli/protocol'
import { parseCommandArgs } from '../src/cli/registry'
import { FACTORY_METHODS, FACTORY_OFF } from '../src/main/cli/factory'
import { FACTORY_PUBLISHING_METHODS } from '../src/main/cli/factoryPublishing'
import type { CliContext } from '../src/main/cli/methods'
import { CliCodedError, tierCheck } from '../src/main/cliServer'
import { ForemanDb } from '../src/main/db'
import { FactoryService } from '../src/main/factory'
import { FactoryPublishing } from '../src/main/factoryPublishing'
import { defaultSettings } from '../src/main/store'
import type { FactoryCiReceiptResult, FactoryNewResult, FactoryPublishingResult } from '../src/shared/cli/factory'
import { COMMANDS, commandName, findCommand } from '../src/shared/cliCommands'
import { FACTORY_PUBLISHING_COMMANDS } from '../src/shared/cliCommandsFactoryPublishing'
import { stubHost } from './cliHost'
import { tempDir } from './helpers'

const dbs: ForemanDb[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
})

const ctxOf = (token?: string): CliContext => ({ request: { method: 'x' } as CliContext['request'], caller: token ? { sessionId: 's', turnId: 't', token } : undefined, signal: undefined, progress: () => undefined })

async function rig(over: { flows?: boolean; noPublishing?: boolean; exec?: ConstructorParameters<typeof FactoryPublishing>[0]['exec'] } = {}) {
  const base = await tempDir('foreman-cli-factory-publishing-')
  const db = new ForemanDb(path.join(base, 'foreman.db'))
  dbs.push(db)
  const factory = new FactoryService({ db: () => db, enabled: () => over.flows !== false })
  const publishing = new FactoryPublishing({ db: () => db, dataDir: base, ...(over.exec ? { exec: over.exec } : {}), githubEnv: async () => ({ GH_TOKEN: 't' }), activeAccount: async () => 'owner' })
  const settings = { ...defaultSettings(), flows: over.flows !== false }
  const host = stubHost({ state: () => ({ repos: [], workspaces: [], sessions: [], settings }), factory, ...(over.noPublishing ? {} : { factoryPublishing: publishing }) })
  const plan = path.join(base, 'plan.md')
  await writeFile(plan, '# Acme\n\nSay hello.\n')
  const call = async <T>(method: string, params?: unknown): Promise<T> => (await FACTORY_PUBLISHING_METHODS[method].handle(host, params, ctxOf())) as T
  const create = (name = 'acme') => FACTORY_METHODS['factory-new'].handle(host, { folder: path.join(base, name), plan }, ctxOf()) as Promise<FactoryNewResult>
  return { base, db, factory, host, publishing, call, create }
}

const failure = async (p: Promise<unknown>): Promise<CliCodedError> => {
  try {
    await p
  } catch (err) {
    return err as CliCodedError
  }
  throw new Error('expected a failure')
}

describe('the publishing command table', () => {
  it('declares on, off, status and ci-receipt, each with help and examples that parse', () => {
    expect(FACTORY_PUBLISHING_COMMANDS.map(commandName)).toEqual(['factory publishing on', 'factory publishing off', 'factory publishing status', 'factory ci-receipt'])
    for (const spec of FACTORY_PUBLISHING_COMMANDS) {
      const name = commandName(spec)
      expect(COMMANDS, name).toContain(spec)
      expect(spec.group, name).toBe('work')
      expect(spec.usage.startsWith(`foreman ${name}`), name).toBe(true)
      const help = renderCommandHelp(spec)
      for (const option of Object.keys(spec.options)) expect(help, `${name} --${option}`).toContain(`--${option}`)
      for (const example of spec.examples ?? []) expect(findCommand(example.split(' ').slice(1), COMMANDS), example).toMatchObject({ spec })
    }
    expect(Object.keys(factoryPublishingRunners).sort()).toEqual(FACTORY_PUBLISHING_COMMANDS.map(commandName).sort())
    for (const name of Object.keys(factoryPublishingRunners)) expect(factoryRunners[name], name).toBeTypeOf('function')
    expect(Object.keys(FACTORY_PUBLISHING_METHODS).sort()).toEqual(['factory-ci-receipt', 'factory-publishing-off', 'factory-publishing-on', 'factory-publishing-status'])
  })

  it('has the tiers of the design: on and off are admin and never an assistant’s, status and ci-receipt read', () => {
    expect(Object.fromEntries(FACTORY_PUBLISHING_COMMANDS.map((c) => [commandName(c), c.tier]))).toEqual({
      'factory publishing on': 'admin',
      'factory publishing off': 'admin',
      'factory publishing status': 'read',
      'factory ci-receipt': 'read'
    })
    expect(Object.fromEntries(Object.entries(FACTORY_PUBLISHING_METHODS).map(([m, d]) => [m, d.tier]))).toEqual({
      'factory-publishing-on': 'admin',
      'factory-publishing-off': 'admin',
      'factory-publishing-status': 'read',
      'factory-ci-receipt': 'read'
    })
    expect(FACTORY_PUBLISHING_COMMANDS.filter((c) => c.noAssistant).map(commandName)).toEqual(['factory publishing on', 'factory publishing off'])
  })

  it('refuses the opt-in to an agent turn, and serves the reads', () => {
    const caller = { sessionId: 's1', turnId: 't', token: 'k' }
    for (const method of ['factory-publishing-on', 'factory-publishing-off']) {
      expect(tierCheck(method, 'admin', { v: 2, method, caller, token: 'whatever' } as never, stubHost({ cliToken: () => 'whatever' })), method).toMatchObject({ code: 'refused' })
    }
    for (const method of ['factory-publishing-status', 'factory-ci-receipt']) expect(tierCheck(method, 'read', { v: 2, method, caller } as never, stubHost()), method).toBeNull()
  })

  it('says in the on command’s help what the owner gives up, and the kill switch', () => {
    const help = renderCommandHelp(FACTORY_PUBLISHING_COMMANDS[0])
    expect(help).toContain('GitHub can\'t stop Foreman from merging')
    expect(help).toContain('last pusher')
    expect(help).toContain('secrets')
    expect(help).toContain('unhalt')
  })
})

describe('the publishing methods', () => {
  it('on records the repository and account, derives armed, and prints what the owner takes on', async () => {
    const r = await rig()
    const made = await r.create()
    const out = await r.call<FactoryPublishingResult>('factory-publishing-on', { app: made.id, repo: 'acme/widgets', account: 'owner' })
    expect(out).toMatchObject({ app: 'acme', optedIn: true, armed: true, repo: 'acme/widgets', account: 'owner' })
    expect(out.text).toContain('Foreman never merges')
    expect(out.text).toContain('secrets')
    expect(r.publishing.record(made.id)).toMatchObject({ repo: 'acme/widgets', account: 'owner', armed: true })
    // Off keeps the repository and account, and turns it off.
    const off = await r.call<FactoryPublishingResult>('factory-publishing-off', { app: 'acme' })
    expect(off).toMatchObject({ optedIn: true, armed: false, repo: 'acme/widgets' })
    expect(off.text).toContain('turned off')
  })

  it('on refuses a repository or login that is not one, and an unknown app', async () => {
    const r = await rig()
    await r.create()
    expect(await failure(r.call('factory-publishing-on', { app: 'acme', repo: 'widgets', account: 'owner' }))).toMatchObject({ code: 'invalid' })
    expect(await failure(r.call('factory-publishing-on', { app: 'acme', repo: 'acme/widgets', account: 'bad login' }))).toMatchObject({ code: 'invalid' })
    expect(ERROR_EXIT[(await failure(r.call('factory-publishing-on', { app: 'nope', repo: 'acme/widgets', account: 'owner' }))).code]).toBe(8)
    expect(r.publishing.record(r.factory.apps()[0].id)).toBeUndefined()
  })

  it('status says off for an app that never opted in, and on after, for one app or all', async () => {
    const r = await rig()
    await r.create()
    expect((await r.call<FactoryPublishingResult>('factory-publishing-status', {})).text).toContain('acme: publishing is off')
    await r.call('factory-publishing-on', { app: 'acme', repo: 'acme/widgets', account: 'owner' })
    const one = await r.call<FactoryPublishingResult>('factory-publishing-status', { app: 'acme' })
    expect(one).toMatchObject({ armed: true, repo: 'acme/widgets' })
    expect(one.text).toContain('publishing is on')
    r.db.putFactorySetting('halted', { reason: 'stop', at: '2999-01-01T00:00:00.000Z' })
    expect((await r.call<FactoryPublishingResult>('factory-publishing-status', {})).text).toContain('halted: stop')
  })

  it('refuses while the factory is off, and where this Foreman cannot publish', async () => {
    const off = await rig({ flows: false })
    const err = await failure(off.call('factory-publishing-status', {}))
    expect(err).toMatchObject({ code: 'refused', message: FACTORY_OFF })
    expect(ERROR_EXIT[err.code]).toBe(7)
    const none = await rig({ noPublishing: true })
    expect(await failure(none.call('factory-publishing-status', {}))).toMatchObject({ code: 'not-supported' })
  })

  it('ci-receipt answers exit 8 for a work order that does not exist', async () => {
    const r = await rig()
    await r.create()
    const missing = await failure(r.call('factory-ci-receipt', { order: 'acme/9' }))
    expect(ERROR_EXIT[missing.code]).toBe(8)
    expect(await failure(r.call('factory-ci-receipt', { order: 'acme' }))).toMatchObject({ code: 'invalid' })
  })
})

describe('the publishing runners', () => {
  async function run(line: string[], answers: Record<string, unknown> = {}) {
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
      cwd: '/work',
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

  it('sends on with the repository and account, off and status with the app, and ci-receipt with the order', async () => {
    const on = await run(['factory', 'publishing', 'on', 'acme', '--repo', 'acme/widgets', '--account', 'owner'], { 'factory-publishing-on': { text: 'on' } })
    await on.done
    expect(on.sent).toEqual([['factory-publishing-on', { app: 'acme', repo: 'acme/widgets', account: 'owner' }]])
    expect(on.out).toEqual(['on'])
    const off = await run(['factory', 'publishing', 'off', 'acme'], { 'factory-publishing-off': { text: 'off' } })
    await off.done
    expect(off.sent).toEqual([['factory-publishing-off', { app: 'acme' }]])
    const all = await run(['factory', 'publishing', 'status'], { 'factory-publishing-status': { text: 's' } })
    await all.done
    expect(all.sent).toEqual([['factory-publishing-status', {}]])
    const one = await run(['factory', 'publishing', 'status', 'acme'], { 'factory-publishing-status': { text: 's' } })
    await one.done
    expect(one.sent).toEqual([['factory-publishing-status', { app: 'acme' }]])
    const receipt = await run(['factory', 'ci-receipt', 'acme/1'], { 'factory-ci-receipt': { text: 'r' } as FactoryCiReceiptResult })
    await receipt.done
    expect(receipt.sent).toEqual([['factory-ci-receipt', { order: 'acme/1' }]])
  })

  it('treats a missing app, repository or account as a usage error (exit 2) and sends nothing', async () => {
    for (const line of [
      ['factory', 'publishing', 'on', '--repo', 'a/b', '--account', 'c'],
      ['factory', 'publishing', 'on', 'acme', '--account', 'c'],
      ['factory', 'publishing', 'on', 'acme', '--repo', 'a/b'],
      ['factory', 'publishing', 'off'],
      ['factory', 'ci-receipt']
    ]) {
      const sent: unknown[] = []
      try {
        const r = await run(line)
        await r.done
        sent.push(...r.sent)
      } catch (err) {
        expect((err as CliError).exitCode, line.join(' ')).toBe(2)
      }
      expect(sent, line.join(' ')).toEqual([])
    }
  })
})
