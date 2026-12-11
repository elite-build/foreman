import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '../src/cli/command'
import { connectRunners } from '../src/cli/commands/connect'
import { renderCommandHelp } from '../src/cli/help'
import { CliCodedError } from '../src/main/cli/host'
import { CONNECT_METHODS } from '../src/main/cli/connect'
import type { CliContext } from '../src/main/cli/methods'
import { METHODS, tierCheck } from '../src/main/cliServer'
import { commandName, findCommand } from '../src/shared/cliCommands'
import { CONNECT_COMMANDS } from '../src/shared/cliCommandsSettings'
import type { ConnectHubInfo } from '../src/shared/connectHub'
import { fakeApi, stubHost } from './cliHost'

const ctx = { request: { method: 'x' }, caller: undefined, signal: undefined, progress: () => undefined } as CliContext

const base: ConnectHubInfo = { registered: false, phase: 'idle', hubUrl: 'https://app.foremanapp.dev', machineId: '', name: '', address: 'https://desk.example.com' }
const waiting: ConnectHubInfo = { ...base, phase: 'waiting', signIn: { code: 'WDJB-MJHT', url: 'https://github.com/login/device', expiresAt: Date.now() + 900_000 } }
const linked: ConnectHubInfo = { ...base, registered: true, phase: 'registered', machineId: 'm-1', name: 'Desktop', login: 'octocat', lastCheckIn: Date.now() - 20_000 }

/** The calls main would make, over one ConnectHubInfo the test changes. */
function hubLink(start: ConnectHubInfo = base) {
  let info = start
  const calls: string[] = []
  const api = fakeApi({
    connectHubInfo: async () => structuredClone(info),
    connectHubSignIn: async () => {
      calls.push('signIn')
      if (info.registered) throw new Error('This computer is already linked to https://app.foremanapp.dev. Leave it first with `foreman connect leave`.')
      if (!info.address) throw new Error('Turn on private access first: set devices.mobile-url …')
      info = structuredClone(waiting)
      return structuredClone(info)
    },
    connectHubCancelSignIn: async () => {
      calls.push('cancel')
      const { signIn: _gone, ...rest } = info
      info = { ...rest, phase: 'idle' }
      return structuredClone(info)
    },
    connectHubRegister: async (hub, code) => {
      calls.push(`register ${hub} ${code}`)
      info = structuredClone(linked)
      return structuredClone(info)
    },
    connectHubLeave: async () => {
      calls.push('leave')
      info = { ...base }
      return structuredClone(info)
    }
  })
  const host = stubHost({ api })
  const call = <T>(method: string, params?: unknown) => CONNECT_METHODS[method].handle(host, params, ctx) as Promise<T>
  return { calls, call, set: (next: ConnectHubInfo) => void (info = next) }
}

async function failure(promise: Promise<unknown>): Promise<CliCodedError> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e
  )
  expect(err).toBeInstanceOf(CliCodedError)
  return err as CliCodedError
}

describe('the connect methods', () => {
  it('reads in read and changes the link only in admin, the same as the command table says', () => {
    const tiers = { 'connect-status': 'read', 'connect-sign-in': 'admin', 'connect-cancel': 'admin', 'connect-join': 'admin', 'connect-leave': 'admin' }
    expect(Object.fromEntries(Object.entries(CONNECT_METHODS).map(([m, d]) => [m, d.tier]))).toEqual(tiers)
    // Registered with the server, under those tiers.
    for (const [m, tier] of Object.entries(tiers)) expect(METHODS[m]?.tier, m).toBe(tier)
    expect(Object.fromEntries(CONNECT_COMMANDS.map((c) => [commandName(c), c.tier]))).toEqual({ connect: 'admin', 'connect status': 'read', 'connect cancel': 'admin', 'connect join': 'admin', 'connect leave': 'admin' })
  })

  it('refuses every admin one from inside an agent turn, and serves the reads there', () => {
    const host = stubHost()
    const caller = { sessionId: 's', turnId: 't', token: 'turn-token' }
    for (const [method, def] of Object.entries(CONNECT_METHODS)) {
      const refusal = tierCheck(method, def.tier, { v: 2, method, params: {}, caller, token: 'test-token' }, host)
      if (def.tier === 'admin') expect(refusal, method).toMatchObject({ code: 'refused', error: expect.stringContaining('inside an agent turn') })
      else expect(refusal, method).toBeNull()
    }
  })

  it('says how things stand in each phase, and never prints the GitHub code from a read', async () => {
    const { call, set } = hubLink()
    expect((await call<{ text: string }>('connect-status')).text).toContain('not linked')
    set(waiting)
    const waitingStatus = await call<{ text: string; signIn?: unknown }>('connect-status')
    expect(waitingStatus.text).toContain('Waiting for you to enter the code')
    expect(JSON.stringify(waitingStatus)).not.toContain('WDJB-MJHT')
    expect(waitingStatus.signIn).toBeUndefined()
    set({ ...base, phase: 'registering' })
    expect((await call<{ text: string }>('connect-status')).text).toContain('GitHub said yes')
    set(linked)
    expect((await call<{ text: string }>('connect-status')).text).toMatch(/Linked to https:\/\/app\.foremanapp\.dev as octocat, listed as “Desktop”.*\nLast check-in: .* ago\./)
    set({ ...base, phase: 'failed', lastError: 'The sign-in was declined on GitHub.' })
    expect((await call<{ text: string }>('connect-status')).text).toContain('declined on GitHub')
  })

  it('sign-in answers with the code and where to enter it, and the status after it does not', async () => {
    const { call } = hubLink()
    const answer = await call<{ text: string; signIn: { code: string } }>('connect-sign-in')
    expect(answer.text.split('\n')).toEqual(['Sign in with GitHub to add this computer to your list.', 'Open https://github.com/login/device on any device and enter: WDJB-MJHT', 'Waiting…'])
    expect(answer.signIn.code).toBe('WDJB-MJHT')
    expect(JSON.stringify(await call('connect-status'))).not.toContain('WDJB-MJHT')
  })

  it('turns what main refuses into words with a next step, and only suggests the address when that is the problem', async () => {
    const linkedAlready = hubLink(linked)
    const already = await failure(linkedAlready.call('connect-sign-in'))
    expect(already.message).toContain('already linked')
    expect(already.hint ?? '').not.toContain('devices.mobile-url')
    const noAddress = hubLink({ ...base, address: '' })
    const missing = await failure(noAddress.call('connect-sign-in'))
    expect(missing.hint).toContain('devices.mobile-url')
  })

  it('cancel, join and leave call what they name', async () => {
    const { call, calls, set } = hubLink()
    set(waiting)
    expect((await call<{ text: string }>('connect-cancel')).text).toContain('Stopped waiting')
    const joined = await call<{ text: string }>('connect-join', { hub: 'https://app.example.com', code: 'FM-AAAAA-BBBBB' })
    expect(joined.text).toContain('Linked to https://app.foremanapp.dev as “Desktop”')
    expect((await call<{ text: string }>('connect-leave')).text).toContain('Left https://app.foremanapp.dev')
    expect((await call<{ text: string }>('connect-leave')).text).toContain('was not linked')
    expect(calls).toEqual(['cancel', 'register https://app.example.com FM-AAAAA-BBBBB', 'leave', 'leave'])
  })
})

describe('the connect command', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    process.exitCode = undefined
  })

  /** A context whose `send` answers from a script: each method a list of answers, the last one repeated. */
  function scripted(script: Record<string, Array<Record<string, unknown>>>, args: string[] = [], over: Partial<Context> = {}) {
    const sent: string[] = []
    const out: string[] = []
    const notes: string[] = []
    const position: Record<string, number> = {}
    const context: Context = {
      args,
      opts: {},
      json: false,
      quiet: false,
      yes: false,
      cwd: '/work',
      send: (async (method: string) => {
        sent.push(method)
        const answers = script[method] ?? [{ text: `${method} ok` }]
        const at = Math.min(position[method] ?? 0, answers.length - 1)
        position[method] = at + 1
        return answers[at]
      }) as Context['send'],
      print: (_value, text) => void out.push(typeof text === 'function' ? text() : text),
      confirm: async () => true,
      note: (text) => void notes.push(text),
      progress: () => undefined,
      ...over
    }
    return { context, sent, out, notes }
  }

  it('prints the code, waits for GitHub to be answered, and then says how it went', async () => {
    const { context, sent, out } = scripted({
      'connect-status': [{ registered: false, phase: 'idle', text: 'not linked' }, { registered: false, phase: 'waiting', text: 'waiting' }, { registered: false, phase: 'registering', text: 'registering' }, { registered: true, phase: 'registered', text: 'Linked to https://app.foremanapp.dev as octocat.' }],
      'connect-sign-in': [{ text: 'Open https://github.com/login/device on any device and enter: WDJB-MJHT' }]
    })
    const run = connectRunners.connect(context)
    await vi.advanceTimersByTimeAsync(10_000)
    await run
    expect(sent).toEqual(['connect-status', 'connect-sign-in', 'connect-status', 'connect-status', 'connect-status'])
    expect(out).toEqual(['Open https://github.com/login/device on any device and enter: WDJB-MJHT', 'Linked to https://app.foremanapp.dev as octocat.'])
    expect(process.exitCode).toBeUndefined()
  })

  it('says how it failed, and exits with an error, when GitHub is declined', async () => {
    const { context, out } = scripted({
      'connect-status': [{ registered: false, phase: 'idle', text: '' }, { registered: false, phase: 'failed', text: 'That did not work: The sign-in was declined on GitHub.' }],
      'connect-sign-in': [{ text: 'code' }]
    })
    const run = connectRunners.connect(context)
    await vi.advanceTimersByTimeAsync(5000)
    await run
    expect(out.at(-1)).toContain('declined on GitHub')
    expect(process.exitCode).toBe(1)
  })

  it('shows how things stand, without signing in again, when already linked; and `status` never signs in', async () => {
    const linkedOnce = scripted({ 'connect-status': [{ registered: true, phase: 'registered', text: 'Linked to https://app.foremanapp.dev.' }] })
    await connectRunners.connect(linkedOnce.context)
    expect(linkedOnce.sent).toEqual(['connect-status'])
    const statusOnly = scripted({ 'connect-status': [{ registered: false, phase: 'idle', text: 'not linked' }] }, ['status'])
    await connectRunners.connect(statusOnly.context)
    expect(statusOnly.sent).toEqual(['connect-status'])
  })

  it('gives up and cancels when GitHub is never answered', async () => {
    const { context, sent } = scripted({ 'connect-status': [{ registered: false, phase: 'idle', text: '' }, { registered: false, phase: 'waiting', text: 'waiting' }], 'connect-sign-in': [{ text: 'code' }] })
    const run = connectRunners.connect(context).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(17 * 60_000)
    expect(String(await run)).toContain('was not answered in time')
    expect(sent.at(-1)).toBe('connect-cancel')
  })

  it('under --json prints only the final answer, and refuses words it does not know', async () => {
    const json = scripted({ 'connect-status': [{ registered: false, phase: 'idle', text: '' }, { registered: true, phase: 'registered', text: 'done' }], 'connect-sign-in': [{ text: 'code' }] }, [], { json: true })
    const run = connectRunners.connect(json.context)
    await vi.advanceTimersByTimeAsync(5000)
    await run
    expect(json.out).toEqual(['done'])
    await expect(connectRunners.connect(scripted({}, ['leave']).context)).rejects.toThrow('takes no words')
  })

  it('leave asks first, and a no leaves it', async () => {
    const { context, sent, notes } = scripted({}, [], { confirm: async () => false })
    await connectRunners['connect leave'](context)
    expect(sent).toEqual([])
    expect(notes).toEqual(['Nothing changed.'])
    expect(process.exitCode).toBe(1)
  })

  it('has a runner, an example and a help page for every command, and resolves each path', () => {
    expect(Object.keys(connectRunners).sort()).toEqual(CONNECT_COMMANDS.map(commandName).sort())
    for (const spec of CONNECT_COMMANDS) {
      expect(renderCommandHelp(spec)).toContain(spec.usage)
      for (const example of spec.examples ?? []) expect(findCommand(example.replace(/^foreman /, '').split(' ')), example).toMatchObject({ spec: { path: spec.path } })
    }
    expect(findCommand(['connect', 'join', 'https://app.example.com', 'FM-AAAAA-BBBBB'])).toMatchObject({ spec: { path: ['connect', 'join'] }, rest: ['https://app.example.com', 'FM-AAAAA-BBBBB'] })
  })
})
