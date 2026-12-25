// `foreman factory adopt` and the other adopted-repository commands: the runners that send the words and print what comes back.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { parseLimitUsd, parseTurns } from '../../shared/factory'
import { usageError } from '../client'
import type { Run } from '../command'
import { noMoreWords, printText, str } from './automationKit'

const ADOPT_USAGE = 'foreman factory adopt <name> (--repo <owner/name> | --from <folder>) [--base <branch>]'

const adopt: Run = async (ctx) => {
  noMoreWords(ctx, 1, ADOPT_USAGE)
  const [name] = ctx.args
  if (!name) throw usageError(`Name the app: ${ADOPT_USAGE}`)
  const repo = str(ctx.opts.repo)
  const from = str(ctx.opts.from)
  if (!repo === !from) throw usageError(`Give --repo or --from: ${ADOPT_USAGE}`)
  const limit = str(ctx.opts.limit)
  const turns = str(ctx.opts.turns)
  let limitUsd: number | undefined
  let turnLimit: number | undefined
  if (limit !== undefined) {
    const parsed = parseLimitUsd(limit)
    if ('problem' in parsed) throw usageError(`--limit: ${parsed.problem}`)
    limitUsd = parsed.cents / 100
  }
  if (turns !== undefined) {
    const parsed = parseTurns(turns)
    if ('problem' in parsed) throw usageError(`--turns: ${parsed.problem}`)
    turnLimit = parsed.turns
  }
  const base = str(ctx.opts.base)
  const account = str(ctx.opts.account)
  const notSecret = str(ctx.opts['not-secret'])
  printText(
    ctx,
    await ctx.send<{ text: string }>(
      'factory-adopt',
      {
        name,
        ...(repo ? { repo } : { from: path.resolve(ctx.cwd, from as string) }),
        ...(base ? { base } : {}),
        ...(account ? { account } : {}),
        ...(notSecret ? { notSecret } : {}),
        ...(limitUsd !== undefined ? { limitUsd } : {}),
        ...(turnLimit !== undefined ? { turns: turnLimit } : {})
      },
      { waiting: true }
    )
  )
}

const PROFILE_USAGE = 'foreman factory profile <app> [--file <toml>] [--confirm <hash>]'

const profile: Run = async (ctx) => {
  noMoreWords(ctx, 1, PROFILE_USAGE)
  const [app] = ctx.args
  if (!app) throw usageError(`Name the app: ${PROFILE_USAGE}`)
  const file = str(ctx.opts.file)
  const confirm = str(ctx.opts.confirm)
  let toml: string | undefined
  if (file !== undefined) {
    toml = await readFile(path.resolve(ctx.cwd, file), 'utf8').catch(() => {
      throw usageError(`Can’t read ${file}.`)
    })
  }
  printText(ctx, await ctx.send<{ text: string }>('factory-profile', { app, ...(toml !== undefined ? { toml } : {}), ...(confirm ? { confirm } : {}) }))
}

const baseline: Run = async (ctx) => {
  noMoreWords(ctx, 1, 'foreman factory baseline <app> [--run]')
  const [app] = ctx.args
  if (!app) throw usageError('Name the app: foreman factory baseline <app> [--run]')
  printText(ctx, await ctx.send<{ text: string }>('factory-baseline', { app, ...(ctx.opts.run ? { run: true } : {}) }))
}

const quarantine: Run = async (ctx) => {
  const usage = 'foreman factory quarantine <app> <test…> --reopen-when <text>'
  const [app, ...tests] = ctx.args
  const reopenWhen = str(ctx.opts['reopen-when'])
  if (!app || !tests.length || !reopenWhen) throw usageError(`Name the app, the tests and when to look again: ${usage}`)
  printText(ctx, await ctx.send<{ text: string }>('factory-quarantine', { app, tests, reopenWhen }))
}

const request: Run = async (ctx) => {
  const usage = 'foreman factory request <app> --file <file>'
  noMoreWords(ctx, 1, usage)
  const [app] = ctx.args
  const file = str(ctx.opts.file)
  if (!app || !file) throw usageError(`Name the app and the file: ${usage}`)
  const text = await readFile(path.resolve(ctx.cwd, file), 'utf8').catch(() => {
    throw usageError(`Can’t read ${file}.`)
  })
  printText(ctx, await ctx.send<{ text: string }>('factory-request', { app, request: text }))
}

const orderCommand = (method: 'factory-refresh' | 'factory-take-over', usage: string): Run => async (ctx) => {
  noMoreWords(ctx, 1, usage)
  const [order] = ctx.args
  if (!order) throw usageError(`Name the work order: ${usage}`)
  printText(ctx, await ctx.send<{ text: string }>(method, { order }))
}
const refresh = orderCommand('factory-refresh', 'foreman factory refresh <app>/<n>')
const takeOver = orderCommand('factory-take-over', 'foreman factory take-over <app>/<n>')

export const factoryAdoptRunners: Record<string, Run> = {
  'factory refresh': refresh,
  'factory take-over': takeOver,
  'factory request': request,
  'factory baseline': baseline,
  'factory quarantine': quarantine,
  'factory adopt': adopt,
  'factory profile': profile
}
