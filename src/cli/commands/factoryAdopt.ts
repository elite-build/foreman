// `foreman factory adopt` and the other adopted-repository commands: the runners that send the words and print what comes back.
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

export const factoryAdoptRunners: Record<string, Run> = {
  'factory adopt': adopt
}
