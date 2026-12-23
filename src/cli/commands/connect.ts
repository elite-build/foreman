// `foreman connect [status|join|leave|cancel]`: this computer's link to the hub (docs/connect.md). Each one sends
// a request and prints the answer's `text` (or the JSON with --json); the app does the checking and the wording. With no
// word it signs in with GitHub: it prints the code, then waits and says how it went.
import { usageError } from '../client'
import type { Run } from '../command'
import { declinedNote, noMoreWords, printText } from './automationKit'

/** How often a sign-in that is waiting is looked at, and how long it is given: GitHub's code lasts fifteen minutes. */
const POLL_MS = 2000
const GIVE_UP_MS = 16 * 60_000

type Status = { phase: string; registered: boolean; text: string }

const status: Run = async (ctx) => {
  noMoreWords(ctx, 0, 'foreman connect status')
  printText(ctx, await ctx.send<{ text: string }>('connect-status'))
}

const signIn: Run = async (ctx) => {
  if (ctx.args.length > 1 || (ctx.args[0] !== undefined && ctx.args[0] !== 'status')) throw usageError('foreman connect takes no words, or just “status”.', 'foreman connect [status]')
  if (ctx.args[0] === 'status') return printText(ctx, await ctx.send<{ text: string }>('connect-status'))
  const now = await ctx.send<Status>('connect-status')
  // Already linked, or a sign-in already waiting for someone else's attention: say how things stand; `leave` and `cancel` are the ways out.
  if (now.registered) return printText(ctx, now)
  const first = await ctx.send<{ text: string }>('connect-sign-in')
  if (!ctx.json) ctx.print(first, () => first.text)
  const stop = () => void ctx.send('connect-cancel').finally(() => process.exit(130))
  process.once('SIGINT', stop)
  try {
    const deadline = Date.now() + GIVE_UP_MS
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      const next = await ctx.send<Status>('connect-status')
      if (next.phase === 'waiting' || next.phase === 'registering') {
        if (Date.now() < deadline) continue
        await ctx.send('connect-cancel')
        throw usageError('GitHub was not answered in time. Run `foreman connect` for a new code.')
      }
      printText(ctx, next)
      if (!next.registered) process.exitCode = 1
      return
    }
  } finally {
    process.off('SIGINT', stop)
  }
}

const cancel: Run = async (ctx) => {
  noMoreWords(ctx, 0, 'foreman connect cancel')
  printText(ctx, await ctx.send<{ text: string }>('connect-cancel'))
}

const join: Run = async (ctx) => {
  noMoreWords(ctx, 2, 'foreman connect join <hub> <code>')
  const [hub, code] = ctx.args
  if (!hub || !code) throw usageError('Give the hub’s address and the one-time code its Add machine shows.', 'foreman connect join <hub> <code>')
  printText(ctx, await ctx.send<{ text: string }>('connect-join', { hub, code }))
}

const leave: Run = async (ctx) => {
  noMoreWords(ctx, 0, 'foreman connect leave')
  if (!(await ctx.confirm('Leave the hub? This computer stops checking in, and tickets from the hub are refused until you sign in again.'))) return declinedNote(ctx, 'Nothing changed.')
  printText(ctx, await ctx.send<{ text: string }>('connect-leave'))
}

export const connectRunners = {
  connect: signIn,
  'connect status': status,
  'connect join': join,
  'connect leave': leave,
  'connect cancel': cancel
}
