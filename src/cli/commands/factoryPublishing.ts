// `foreman factory …`, the publishing group (docs/research/software-factory-impl-2.md §6): the runners that send the words
// and print what comes back. `publish` is in './factory'.
import { usageError } from '../client'
import type { Run } from '../command'
import { noMoreWords, printText, str } from './automationKit'

const on: Run = async (ctx) => {
  const usage = 'foreman factory publishing on <app> --repo <owner/name> --account <login>'
  noMoreWords(ctx, 1, usage)
  if (!ctx.args[0]) throw usageError(`Name an app: ${usage}`)
  const repo = str(ctx.opts.repo)
  if (!repo) throw usageError('Give the repository: --repo <owner/name>')
  const account = str(ctx.opts.account)
  if (!account) throw usageError('Give the gh account that pushes: --account <login>')
  printText(ctx, await ctx.send<{ text: string }>('factory-publishing-on', { app: ctx.args[0], repo, account }))
}

const off: Run = async (ctx) => {
  noMoreWords(ctx, 1, 'foreman factory publishing off <app>')
  if (!ctx.args[0]) throw usageError('Name an app: foreman factory publishing off <app>')
  printText(ctx, await ctx.send<{ text: string }>('factory-publishing-off', { app: ctx.args[0] }))
}

const status: Run = async (ctx) => {
  noMoreWords(ctx, 1, 'foreman factory publishing status [<app>]')
  printText(ctx, await ctx.send<{ text: string }>('factory-publishing-status', ctx.args[0] ? { app: ctx.args[0] } : {}))
}

const ciReceipt: Run = async (ctx) => {
  noMoreWords(ctx, 1, 'foreman factory ci-receipt <order>')
  if (!ctx.args[0]) throw usageError('Name a work order: foreman factory ci-receipt <app>/<n>')
  printText(ctx, await ctx.send<{ text: string }>('factory-ci-receipt', { order: ctx.args[0] }))
}

export const factoryPublishingRunners: Record<string, Run> = {
  'factory publishing on': on,
  'factory publishing off': off,
  'factory publishing status': status,
  'factory ci-receipt': ciReceipt
}
