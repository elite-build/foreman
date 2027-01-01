// `foreman factory …`: the experimental software factory (docs/research/software-factory-impl.md). The app does the work;
// these send the words and print what comes back. Paths are made absolute here, against where the command was run.
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { parseLimitUsd, parseTurns } from '../../shared/factory'
import { TARGET_CHOICES } from '../../shared/factoryProfiles'
import { FACTORY_WAIT_EXIT, type FactoryDoctorResult, type FactoryKeyResult, type FactoryPublishResult, type FactoryWaitResult } from '../../shared/cli/factory'
import { CliError, usageError } from '../client'
import type { Run } from '../command'
import { noMoreWords, printText, str, wholeOption } from './automationKit'
import { factoryAdoptRunners } from './factoryAdopt'
import { factoryControlRunners } from './factoryControl'
import { factoryPublishingRunners } from './factoryPublishing'
import { factoryRunnerRunners } from './factoryRunner'
import { factoryRecordsRunners } from './factoryRecords'
import { readSecret } from './input'

const newApp: Run = async (ctx) => {
  noMoreWords(ctx, 1, `foreman factory new <folder> --plan <file> [--target ${TARGET_CHOICES.join('|')}] [--limit <usd>] [--turns <n>] [--line default]`)
  const [folder] = ctx.args
  if (!folder) throw usageError('Name the app’s folder: foreman factory new <folder> --plan <file>')
  const plan = str(ctx.opts.plan)
  if (!plan) throw usageError('Give the plan: foreman factory new <folder> --plan <file>')
  const planPath = path.resolve(ctx.cwd, plan)
  try {
    const found = await stat(planPath)
    if (!found.isFile()) throw usageError(`${plan} is not a file.`)
  } catch (err) {
    if (err instanceof CliError) throw err
    throw usageError(`Can’t read ${plan}: ${(err as NodeJS.ErrnoException).code === 'ENOENT' ? 'no such file' : (err as Error).message}`)
  }
  const target = str(ctx.opts.target)
  if (target !== undefined && !(TARGET_CHOICES as readonly string[]).includes(target)) throw usageError(`--target takes ${TARGET_CHOICES.join(' or ')}, not “${target}”.`)
  const line = str(ctx.opts.line)
  if (line !== undefined && line !== 'default') throw usageError(`--line takes default, not “${line}”.`)
  const limit = str(ctx.opts.limit)
  let limitUsd: number | undefined
  if (limit !== undefined) {
    const parsed = parseLimitUsd(limit)
    if ('problem' in parsed) throw usageError(`--limit: ${parsed.problem}`)
    limitUsd = parsed.cents / 100
  }
  const turns = str(ctx.opts.turns)
  let turnLimit: number | undefined
  if (turns !== undefined) {
    const parsed = parseTurns(turns)
    if ('problem' in parsed) throw usageError(`--turns: ${parsed.problem}`)
    turnLimit = parsed.turns
  }
  printText(
    ctx,
    await ctx.send<{ text: string }>('factory-new', {
      folder: path.resolve(ctx.cwd, folder),
      plan: planPath,
      ...(target ? { target } : {}),
      ...(limitUsd !== undefined ? { limitUsd } : {}),
      ...(turnLimit !== undefined ? { turns: turnLimit } : {}),
      ...(line ? { line } : {})
    })
  )
}

const status: Run = async (ctx) => {
  noMoreWords(ctx, 1, 'foreman factory status [<app>]')
  printText(ctx, await ctx.send<{ text: string }>('factory-status', ctx.args[0] ? { app: ctx.args[0] } : {}))
}

const show: Run = async (ctx) => {
  noMoreWords(ctx, 1, 'foreman factory show <target> [--packet] [--record]')
  if (!ctx.args[0]) throw usageError('Name an app or a work order: foreman factory show <app>[/<n>]')
  if (ctx.opts.packet && ctx.opts.record) throw usageError('Give --packet or --record, not both.')
  printText(ctx, await ctx.send<{ text: string }>('factory-show', { target: ctx.args[0], ...(ctx.opts.packet ? { packet: true } : {}), ...(ctx.opts.record ? { record: true } : {}) }))
}

const wait: Run = async (ctx) => {
  noMoreWords(ctx, 1, 'foreman factory wait <app> [--until needs-you|done] [--timeout <s>]')
  if (!ctx.args[0]) throw usageError('Name an app: foreman factory wait <app>')
  const timeoutSec = wholeOption(ctx.opts.timeout, '--timeout')
  // A lost connection is exit 5, from the client; the app is unaffected.
  const result = await ctx.send<FactoryWaitResult>(
    'factory-wait',
    { app: ctx.args[0], ...(str(ctx.opts.until) ? { until: str(ctx.opts.until) } : {}), ...(timeoutSec !== undefined ? { timeoutSec } : {}) },
    { waiting: true }
  )
  printText(ctx, result)
  const code = FACTORY_WAIT_EXIT[result.outcome]
  if (code !== 0) process.exitCode = code
}

const approve: Run = async (ctx) => {
  noMoreWords(ctx, 1, 'foreman factory approve <target> --packet <hash>')
  if (!ctx.args[0]) throw usageError('Name an app or a work order: foreman factory approve <app>[/<n>] --packet <hash>')
  const packet = str(ctx.opts.packet)
  if (!packet) throw usageError('Give the packet’s hash: foreman factory show <target> --packet prints it.')
  printText(ctx, await ctx.send<{ text: string }>('factory-approve', { target: ctx.args[0], packet }))
}

const stop: Run = async (ctx) => {
  noMoreWords(ctx, 1, 'foreman factory stop <target>')
  if (!ctx.args[0]) throw usageError('Name an app or a work order: foreman factory stop <app>[/<n>]')
  printText(ctx, await ctx.send<{ text: string }>('factory-stop', { target: ctx.args[0] }))
}

const doctor: Run = async (ctx) => {
  noMoreWords(ctx, 1, 'foreman factory doctor [<app>]')
  // The first run builds the sandbox image (minutes), so the call isn't cut short.
  const result = await ctx.send<FactoryDoctorResult>('factory-doctor', ctx.args[0] ? { app: ctx.args[0] } : {}, { waiting: true })
  printText(ctx, result)
  if (result.items.some((i) => i.status === 'problem')) process.exitCode = 1
}

const publish: Run = async (ctx) => {
  const usage = 'foreman factory publish <order> (--dry-run | --plan <hash>) [--base <branch>]'
  noMoreWords(ctx, 1, usage)
  if (!ctx.args[0]) throw usageError(`Name a work order: ${usage}`)
  const dryRun = ctx.opts['dry-run'] === true
  const plan = str(ctx.opts.plan)
  if (dryRun && plan) throw usageError('Give --dry-run or --plan <hash>, not both.')
  if (!dryRun && !plan) throw usageError('Give --dry-run to see the plan, or --plan <hash> to publish it.', usage)
  const base = str(ctx.opts.base)
  const result = await ctx.send<FactoryPublishResult>('factory-publish', { order: ctx.args[0], dryRun, ...(plan ? { plan } : {}), ...(base ? { base } : {}) })
  printText(ctx, result)
  // Blockers are listed in full, and the exit code says the plan can't be used.
  if (result.blockers.length) process.exitCode = 7
}

const keySet: Run = async (ctx) => {
  noMoreWords(ctx, 0, 'foreman factory key set [--api --cap <usd>] [--stdin]')
  const cap = str(ctx.opts.cap)
  if (ctx.opts.api !== true) {
    // Subscription mode (the default): the token comes from `claude setup-token`, on standard input.
    if (cap) throw usageError('--cap goes with --api: a subscription has no dollar cap.', 'Save an API key with: foreman factory key set --api --cap <usd>')
    const token = await readSecret('Claude subscription token from `claude setup-token` (not shown): ', { stdin: ctx.opts.stdin === true })
    printText(ctx, await ctx.send<FactoryKeyResult>('factory-key-set', { key: token }))
    return
  }
  if (!cap) throw usageError('Give the most the factory may spend in a month: foreman factory key set --api --cap <usd>')
  const parsed = parseLimitUsd(cap)
  if ('problem' in parsed) throw usageError(`--cap: ${parsed.problem}`)
  const key = await readSecret('Anthropic API key for the factory (not shown): ', { stdin: ctx.opts.stdin === true })
  printText(ctx, await ctx.send<FactoryKeyResult>('factory-key-set', { key, api: true, capUsd: parsed.cents / 100 }))
}

const keyStatus: Run = async (ctx) => {
  noMoreWords(ctx, 0, 'foreman factory key status')
  printText(ctx, await ctx.send<FactoryKeyResult>('factory-key-status', {}))
}

const keyClear: Run = async (ctx) => {
  noMoreWords(ctx, 0, 'foreman factory key clear')
  printText(ctx, await ctx.send<FactoryKeyResult>('factory-key-clear', {}))
}

const factoryCoreRunners: Record<string, Run> = {
  'factory new': newApp,
  'factory status': status,
  'factory show': show,
  'factory wait': wait,
  'factory approve': approve,
  'factory stop': stop,
  'factory doctor': doctor,
  'factory key set': keySet,
  'factory key status': keyStatus,
  'factory key clear': keyClear,
  'factory publish': publish
}

export const factoryRunners: Record<string, Run> = { ...factoryCoreRunners, ...factoryControlRunners, ...factoryRecordsRunners, ...factoryPublishingRunners, ...factoryRunnerRunners, ...factoryAdoptRunners }
