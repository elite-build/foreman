// `foreman factory …`, the control group (docs/research/software-factory-impl-2.md §6): the runners that send the words
// and print what comes back. Files are read here, against where the command was run; the app does the rest.
import { parseLimitUsd, parseTurns } from '../../shared/factory'
import { usageError } from '../client'
import type { Run } from '../command'
import { noMoreWords, printText, str, wholeOption } from './automationKit'
import { io } from './input'

const need = (word: string | undefined, what: string, usage: string): string => {
  if (!word) throw usageError(`Name ${what}: ${usage}`)
  return word
}

/** `Q2=Postgres, not SQLite` as [id, text]; the text may hold more equals signs. */
function setPair(raw: string): [string, string] {
  const at = raw.indexOf('=')
  const id = at < 0 ? '' : raw.slice(0, at).trim()
  const text = at < 0 ? '' : raw.slice(at + 1).trim()
  if (!id || !text) throw usageError(`--set takes a question id and its answer, like Q2="Postgres": not “${raw}”.`)
  return [id, text]
}

/** The answers file: a JSON object of question id to answer text. */
async function answersFile(file: string, cwd: string): Promise<Record<string, string>> {
  let text: string
  try {
    text = await io.readFile(file, cwd)
  } catch (err) {
    throw usageError(`Can’t read ${file}: ${(err as NodeJS.ErrnoException).code === 'ENOENT' ? 'no such file' : (err as Error).message}`)
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw usageError(`${file} isn’t JSON. It should be an object of question id to answer, like { "Q1": "Yes" }.`)
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value) || Object.values(value).some((v) => typeof v !== 'string')) {
    throw usageError(`${file} should be an object of question id to answer text, like { "Q1": "Yes" }.`)
  }
  return value as Record<string, string>
}

const answer: Run = async (ctx) => {
  const usage = 'foreman factory answer <app> (--accept-recommended | --file <answers.json>) [--set Q2=<text>]…'
  noMoreWords(ctx, 1, usage)
  const app = need(ctx.args[0], 'an app', usage)
  const accept = ctx.opts['accept-recommended'] === true
  const file = str(ctx.opts.file)
  const sets = Array.isArray(ctx.opts.set) ? (ctx.opts.set as string[]) : []
  if (!accept && file === undefined && sets.length === 0) throw usageError('Give --accept-recommended, --file <answers.json> or --set Q2=<text>.', usage)
  // The file first, then each --set over it.
  const answers = { ...(file !== undefined ? await answersFile(file, ctx.cwd) : {}), ...Object.fromEntries(sets.map(setPair)) }
  printText(ctx, await ctx.send<{ text: string }>('factory-answer', { app, ...(accept ? { acceptRecommended: true } : {}), ...(Object.keys(answers).length ? { answers } : {}) }))
}

const sendBack: Run = async (ctx) => {
  const usage = 'foreman factory send-back <target> --note <text>'
  noMoreWords(ctx, 1, usage)
  const target = need(ctx.args[0], 'an app or a work order', usage)
  const note = str(ctx.opts.note)
  if (!note?.trim()) throw usageError('Give a note: what should change. --note <text>')
  printText(ctx, await ctx.send<{ text: string }>('factory-send-back', { target, note }))
}

const pause: Run = async (ctx) => {
  noMoreWords(ctx, 1, 'foreman factory pause <target>')
  printText(ctx, await ctx.send<{ text: string }>('factory-pause', { target: need(ctx.args[0], 'an app or a work order', 'foreman factory pause <app>[/<n>]') }))
}

const resume: Run = async (ctx) => {
  noMoreWords(ctx, 1, 'foreman factory resume <target>')
  printText(ctx, await ctx.send<{ text: string }>('factory-resume', { target: need(ctx.args[0], 'an app or a work order', 'foreman factory resume <app>[/<n>]') }))
}

const budget: Run = async (ctx) => {
  const usage = 'foreman factory budget <target> (--turns <n> | --usd <n>)'
  noMoreWords(ctx, 1, usage)
  const target = need(ctx.args[0], 'an app or a work order', usage)
  const turns = str(ctx.opts.turns)
  const usd = str(ctx.opts.usd)
  if ((turns === undefined) === (usd === undefined)) throw usageError('Give --turns <n> (model calls) or --usd <n> (dollars), one of them.', usage)
  let params: Record<string, unknown>
  if (turns !== undefined) {
    const parsed = parseTurns(turns)
    if ('problem' in parsed) throw usageError(`--turns: ${parsed.problem}`)
    params = { turns: parsed.turns }
  } else {
    const parsed = parseLimitUsd(usd as string)
    if ('problem' in parsed) throw usageError(`--usd: ${parsed.problem}`)
    params = { usd: parsed.cents / 100 }
  }
  printText(ctx, await ctx.send<{ text: string }>('factory-budget', { target, ...params }))
}

const discard: Run = async (ctx) => {
  const usage = 'foreman factory discard <order> --reopen-when <text>'
  noMoreWords(ctx, 1, usage)
  const order = need(ctx.args[0], 'a work order', usage)
  const reopenWhen = str(ctx.opts['reopen-when'])
  if (!reopenWhen?.trim()) throw usageError('Say when it could be worth reopening: --reopen-when <text>')
  printText(ctx, await ctx.send<{ text: string }>('factory-discard', { order, reopenWhen }))
}

const orderAdd: Run = async (ctx) => {
  const usage = 'foreman factory order add <app> "<requirement>"'
  const app = need(ctx.args[0], 'an app', usage)
  // Unquoted words are the one requirement.
  const requirement = ctx.args.slice(1).join(' ').trim()
  if (!requirement) throw usageError('Give the requirement, in quotes: what the work order should build.', usage)
  printText(ctx, await ctx.send<{ text: string }>('factory-order-add', { app, requirement }))
}

const halt: Run = async (ctx) => {
  noMoreWords(ctx, 0, 'foreman factory halt [--reason <text>]')
  const reason = str(ctx.opts.reason)
  printText(ctx, await ctx.send<{ text: string }>('factory-halt', reason ? { reason } : {}))
}

const unhalt: Run = async (ctx) => {
  noMoreWords(ctx, 0, 'foreman factory unhalt')
  printText(ctx, await ctx.send<{ text: string }>('factory-unhalt', {}))
}

const reviewNote: Run = async (ctx) => {
  const usage = 'foreman factory review-note <order> --minutes <n> (--edited | --no-edits)'
  noMoreWords(ctx, 1, usage)
  const order = need(ctx.args[0], 'a work order', usage)
  const edited = ctx.opts.edited === true
  if (edited === (ctx.opts['no-edits'] === true)) throw usageError('Give --edited or --no-edits, one of them.', usage)
  const minutes = wholeOption(ctx.opts.minutes, '--minutes', 0)
  if (minutes === undefined) throw usageError('Give the minutes you spent: --minutes <n>', usage)
  printText(ctx, await ctx.send<{ text: string }>('factory-review-note', { order, minutes, ...(edited ? { edited: true } : { noEdits: true }) }))
}

export const factoryControlRunners: Record<string, Run> = {
  'factory answer': answer,
  'factory send-back': sendBack,
  'factory pause': pause,
  'factory resume': resume,
  'factory budget': budget,
  'factory discard': discard,
  'factory order add': orderAdd,
  'factory halt': halt,
  'factory unhalt': unhalt,
  'factory review-note': reviewNote
}
