// `foreman factory …`, the records group (docs/research/software-factory-impl-2.md §6): the runners that send the words
// and print what comes back. All read; the baseline file is read here, against where the command was run.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { FactoryLineShowResult, FactoryRecordsResult, FactoryScorecardResult, FactoryTargetShowResult, FactoryTargetsResult } from '../../shared/cli/factoryRecords'
import { usageError } from '../client'
import type { Run } from '../command'
import { noMoreWords, printText, str } from './automationKit'

const records: Run = async (ctx) => {
  noMoreWords(ctx, 1, 'foreman factory records <target>')
  if (!ctx.args[0]) throw usageError('Name an app or a work order: foreman factory records <app>[/<n>]')
  printText(ctx, await ctx.send<FactoryRecordsResult>('factory-records', { target: ctx.args[0] }))
}

const scorecard: Run = async (ctx) => {
  if (!ctx.args.length) throw usageError('Name at least one app: foreman factory scorecard <app…> [--baseline <file>]')
  const file = str(ctx.opts.baseline)
  let baseline: unknown
  if (file !== undefined) {
    const full = path.resolve(ctx.cwd, file)
    let text: string
    try {
      text = await readFile(full, 'utf8')
    } catch (err) {
      throw usageError(`Can’t read ${file}: ${(err as NodeJS.ErrnoException).code === 'ENOENT' ? 'no such file' : (err as Error).message}`)
    }
    try {
      baseline = JSON.parse(text)
    } catch {
      throw usageError(`${file} isn’t JSON.`)
    }
  }
  printText(ctx, await ctx.send<FactoryScorecardResult>('factory-scorecard', { app: ctx.args, ...(baseline !== undefined ? { baseline } : {}) }))
}

const targets: Run = async (ctx) => {
  noMoreWords(ctx, 0, 'foreman factory targets')
  printText(ctx, await ctx.send<FactoryTargetsResult>('factory-targets', {}))
}

const targetShow: Run = async (ctx) => {
  noMoreWords(ctx, 1, 'foreman factory targets show <profile>')
  if (!ctx.args[0]) throw usageError('Name a profile: foreman factory targets show <profile>')
  printText(ctx, await ctx.send<FactoryTargetShowResult>('factory-target-show', { profile: ctx.args[0] }))
}

const lineShow: Run = async (ctx) => {
  noMoreWords(ctx, 0, 'foreman factory line show')
  printText(ctx, await ctx.send<FactoryLineShowResult>('factory-line-show', {}))
}

export const factoryRecordsRunners: Record<string, Run> = {
  'factory records': records,
  'factory scorecard': scorecard,
  'factory targets': targets,
  'factory targets show': targetShow,
  'factory line show': lineShow
}
