// `foreman factory runner …` (decision 2026-12-24): the runners that send the words and print what comes back.
import { usageError } from '../client'
import type { Run } from '../command'
import { noMoreWords, printText, str } from './automationKit'

const USAGE = 'foreman factory runner [<app> [docker|wsl|host]] [--default docker|wsl|host] [--i-accept-no-sandbox]'

const runner: Run = async (ctx) => {
  noMoreWords(ctx, 2, USAGE)
  const dflt = str(ctx.opts.default)
  const accept = ctx.opts['i-accept-no-sandbox'] === true
  const [app, value] = ctx.args
  if (dflt !== undefined) {
    if (app) throw usageError('Give an app or --default, not both.', USAGE)
    printText(ctx, await ctx.send<{ text: string }>('factory-runner-set', { runner: dflt, acceptNoSandbox: accept }, { waiting: true }))
    return
  }
  if (value === undefined) {
    printText(ctx, await ctx.send<{ text: string }>('factory-runner', app ? { app } : {}))
    return
  }
  printText(ctx, await ctx.send<{ text: string }>('factory-runner-set', { app, runner: value, acceptNoSandbox: accept }, { waiting: true }))
}

const wslSetup: Run = async (ctx) => {
  noMoreWords(ctx, 0, 'foreman factory runner wsl-setup')
  printText(ctx, await ctx.send<{ text: string }>('factory-runner-wsl-setup', {}, { waiting: true }))
}

export const factoryRunnerRunners: Record<string, Run> = {
  'factory runner': runner,
  'factory runner wsl-setup': wslSetup
}
