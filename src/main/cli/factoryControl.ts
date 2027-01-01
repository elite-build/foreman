// `foreman factory …`, the control group's methods (docs/research/software-factory-impl-2.md §6): answers, send-back, pause
// and resume, budgets, discard, new work orders, the kill switch and review notes. The rules are the service's
// (main/factory.ts); these find the target, check the words and say what happened. Shared helpers come from './factory'.
import type { FactoryApp, FactoryOrder } from '../../shared/factory'
import { usdText } from '../../shared/factory'
import type { FactoryAnswerResult, FactoryBudgetResult, FactoryControlResult, FactoryHaltResult, FactorySendBackResult } from '../../shared/cli/factoryControl'
import { FACTORY_OFF, appRefOf, appRow, findTarget, orderRow, wrap } from './factory'
import type { FactoryService } from '../factory'
import type { CliHost } from './host'
import { CliCodedError } from './host'
import { flagParam, invalid, numberParam, paramsObject, textParam, type MethodDef } from './kit'
import type { CliContext } from './methods'
import { refused } from './refs'

/** Every control refuses while the switch is off, and where this Foreman has no factory. */
async function factoryOn(host: CliHost): Promise<FactoryService> {
  if (!host.state().settings.flows) throw refused(FACTORY_OFF, '`foreman settings set experimental.flows on` does the same.')
  if (!host.factory) throw new CliCodedError('not-supported', 'This Foreman has no software factory.')
  await host.factory.start()
  return host.factory
}

/** The app's row, and the work order's when there is one, as they are now. */
function rowsOf(factory: FactoryService, appId: string, orderId?: string): { ref: string; app: FactoryApp; order?: FactoryOrder; result: Pick<FactoryControlResult, 'app' | 'order'> } {
  const apps = factory.apps()
  const app = apps.find((a) => a.id === appId)
  if (!app) throw new CliCodedError('not-found', 'That factory app is gone.')
  const orders = factory.orders(appId)
  const ref = appRefOf(app, apps)
  const order = orderId === undefined ? undefined : orders.find((o) => o.id === orderId)
  return {
    ref,
    app,
    ...(order ? { order } : {}),
    result: { app: appRow(app, orders, ref, factory), ...(order ? { order: orderRow(order, ref, factory.holdOfOrder(order.id)) } : {}) }
  }
}

/** A work order, by `<app>/<n>`: the commands that act on one refuse an app. */
function orderOf(factory: FactoryService, word: string): { app: FactoryApp; order: FactoryOrder } {
  const { app, order } = findTarget(factory, word)
  if (!order) throw invalid('Name a work order as <app>/<n>, for example acme/1.')
  return { app, order }
}

/** `answers` as the client sent it: an object of question id to text. */
function answersParam(p: Record<string, unknown>): Record<string, string> | undefined {
  const v = p.answers
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'object' || Array.isArray(v) || Object.values(v).some((x) => typeof x !== 'string')) throw invalid('answers must be an object of question id to text.')
  return v as Record<string, string>
}

/** Refused from a capped turn: a work order starts on its own, so adding one is the user's, as starting an app is. */
export const CAPPED_ORDER_REFUSAL =
  'A work order can’t be added from this turn: it was started through an outside agent’s access, and adding work to the factory is the user’s to approve. Ask the user to add it.'

/** Refused from a capped turn: a resumed line or work order starts agent work on its own. */
export const CAPPED_RESUME_REFUSAL =
  'This can’t be resumed from this turn: it was started through an outside agent’s access, and restarting factory work is the user’s to approve. Ask the user to resume it.'

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

const answer: MethodDef = {
  tier: 'act',
  async handle(host, params): Promise<FactoryAnswerResult> {
    const factory = await factoryOn(host)
    const p = paramsObject(params)
    const { app } = findTarget(factory, textParam(p, 'app'))
    const answers = answersParam(p)
    const done = await wrap(() => factory.answer(app.id, { acceptRecommended: flagParam(p, 'acceptRecommended'), ...(answers ? { answers } : {}) }))
    const { ref, result } = rowsOf(factory, app.id)
    const next = done.open.length
      ? `Still open: ${done.open.join(', ')}. \`foreman factory show ${ref} --packet\` lists the questions.`
      : `Every question is answered. The packet has a new hash: read it with \`foreman factory show ${ref} --packet\`, then approve it.`
    return { ...result, answered: done.answered, open: done.open, packetHash: done.hash, text: `Answered ${plural(done.answered.length, 'question', 'questions')} for ${result.app.name}${done.answered.length ? ` (${done.answered.join(', ')})` : ''}. ${next}` }
  }
}

const sendBack: MethodDef = {
  tier: 'act',
  async handle(host, params, ctx): Promise<FactorySendBackResult> {
    const factory = await factoryOn(host)
    const p = paramsObject(params)
    const { app, order } = findTarget(factory, textParam(p, 'target'))
    const done = await wrap(() => factory.sendBack({ appId: app.id, ...(order ? { orderId: order.id } : {}) }, textParam(p, 'note'), ctx.window ? 'window' : 'cli'))
    const { result } = rowsOf(factory, app.id, order?.id)
    const name = order ? `${result.app.name}/${order.seq}` : result.app.name
    return { ...result, to: done.to, reopened: done.reopened, text: done.reopened ? `Reopened ${name} at ${done.to}, with your note.` : `Sent ${name} back to ${done.to}, with your note.` }
  }
}

const pause: MethodDef = {
  tier: 'act',
  async handle(host, params, ctx): Promise<FactoryControlResult> {
    const factory = await factoryOn(host)
    const { app, order } = findTarget(factory, textParam(paramsObject(params), 'target'))
    const done = await wrap(() => factory.pause({ appId: app.id, ...(order ? { orderId: order.id } : {}) }, ctx.window ? 'window' : 'cli'))
    const { result, order: paused } = rowsOf(factory, app.id, done.orderId)
    const name = paused ? `${result.app.name}/${paused.seq}` : result.app.name
    return { ...result, text: `Paused ${name}. \`foreman factory resume ${name}\` starts it again.` }
  }
}

const resume: MethodDef = {
  tier: 'act',
  async handle(host, params, ctx: CliContext): Promise<FactoryControlResult> {
    const factory = await factoryOn(host)
    // Resuming restarts agent work on its own, as adding a work order does (policy.ts): not from a capped turn.
    if (ctx.cap) throw refused(CAPPED_RESUME_REFUSAL)
    const { app, order } = findTarget(factory, textParam(paramsObject(params), 'target'))
    const done = await wrap(() => factory.resume({ appId: app.id, ...(order ? { orderId: order.id } : {}) }, ctx.window ? 'window' : 'cli'))
    const { result, order: first } = rowsOf(factory, app.id, done.orderIds[0])
    const name = order && first ? `${result.app.name}/${first.seq}` : result.app.name
    const what = [...(done.line ? ['its line'] : []), ...(done.orderIds.length ? [plural(done.orderIds.length, 'work order', 'work orders')] : [])]
    return { ...result, text: `Resumed ${name} (${what.join(' and ')}).` }
  }
}

const budget: MethodDef = {
  tier: 'admin',
  async handle(host, params): Promise<FactoryBudgetResult> {
    const factory = await factoryOn(host)
    const p = paramsObject(params)
    const turns = numberParam(p, 'turns')
    const usd = numberParam(p, 'usd')
    const { app, order } = findTarget(factory, textParam(p, 'target'))
    const done = await wrap(() => factory.budget({ appId: app.id, ...(order ? { orderId: order.id } : {}) }, { ...(turns !== undefined ? { turns } : {}), ...(usd !== undefined ? { cents: Math.round(usd * 100) } : {}) }))
    const { result } = rowsOf(factory, app.id, order?.id)
    const name = order ? `${result.app.name}/${order.seq}` : result.app.name
    const unit = done.unit === 'turns' ? ('turns' as const) : ('usd' as const)
    const was = unit === 'turns' ? `${done.from} model calls` : usdText(done.from)
    const now = unit === 'turns' ? `${done.to} model calls` : usdText(done.to)
    const paused = (order ? result.order?.status : result.app.status) === 'paused'
    return { ...result, unit, from: unit === 'turns' ? done.from : done.from / 100, to: unit === 'turns' ? done.to : done.to / 100, text: `Raised ${name}’s budget from ${was} to ${now}.${paused ? ` It is paused: \`foreman factory resume ${name}\` starts it again.` : ''}` }
  }
}

const discard: MethodDef = {
  tier: 'act',
  async handle(host, params): Promise<FactoryControlResult> {
    const factory = await factoryOn(host)
    const p = paramsObject(params)
    const { app, order } = orderOf(factory, textParam(p, 'order'))
    await wrap(() => factory.discard({ appId: app.id, orderId: order.id }, textParam(p, 'reopenWhen')))
    const { result } = rowsOf(factory, app.id, order.id)
    const name = `${result.app.name}/${order.seq}`
    return { ...result, text: `Discarded ${name}: it no longer holds the line. \`foreman factory resume ${name}\` takes it back.` }
  }
}

const orderAdd: MethodDef = {
  tier: 'act',
  async handle(host, params, ctx: CliContext): Promise<FactoryControlResult> {
    const factory = await factoryOn(host)
    // Adding work starts it on its own, as a new app does (policy.ts): not from a capped turn.
    if (ctx.cap) throw refused(CAPPED_ORDER_REFUSAL)
    const p = paramsObject(params)
    const { app } = findTarget(factory, textParam(p, 'app'))
    const order = await wrap(() => factory.addOrder(app.id, textParam(p, 'requirement')))
    const { result } = rowsOf(factory, app.id, order.id)
    const name = `${result.app.name}/${order.seq}`
    return { ...result, text: `Added work order ${name}: “${order.spec.title}”. It goes to Spec first; follow it with: foreman factory wait ${result.app.name}` }
  }
}

const halt: MethodDef = {
  tier: 'act',
  async handle(host, params): Promise<FactoryHaltResult> {
    const factory = await factoryOn(host)
    const reason = textParam(paramsObject(params), 'reason', { optional: true }) ?? ''
    const done = await wrap(() => factory.halt(reason))
    return {
      halted: true,
      reason: done.reason,
      aborted: done.aborted,
      text: `Halted the factory${done.reason ? `: ${done.reason}` : ''}. ${plural(done.aborted, 'running station was', 'running stations were')} stopped, nothing new starts, and publishing is off for every app. \`foreman factory unhalt\` lets it go on.`
    }
  }
}

const unhalt: MethodDef = {
  tier: 'admin',
  async handle(host): Promise<FactoryHaltResult> {
    const factory = await factoryOn(host)
    const was = await wrap(() => factory.unhalt())
    return { halted: false, text: was ? 'The factory is let go: what waited looks again. Publishing stays off until you switch it on for each app.' : 'The factory wasn’t halted.' }
  }
}

const reviewNote: MethodDef = {
  tier: 'admin',
  async handle(host, params): Promise<FactoryControlResult> {
    const factory = await factoryOn(host)
    const p = paramsObject(params)
    const edited = flagParam(p, 'edited')
    if (edited === flagParam(p, 'noEdits')) throw invalid('Give --edited or --no-edits, one of them.')
    const minutes = numberParam(p, 'minutes')
    if (minutes === undefined) throw invalid('Missing minutes.')
    const { app, order } = orderOf(factory, textParam(p, 'order'))
    await wrap(() => factory.reviewNote({ appId: app.id, orderId: order.id }, { minutes, edited }))
    const { result } = rowsOf(factory, app.id, order.id)
    return { ...result, text: `Noted ${result.app.name}/${order.seq}: ${plural(minutes, 'minute', 'minutes')}, ${edited ? 'edited' : 'accepted without edits'}.` }
  }
}

export const FACTORY_CONTROL_METHODS: Record<string, MethodDef> = {
  'factory-answer': answer,
  'factory-send-back': sendBack,
  'factory-pause': pause,
  'factory-resume': resume,
  'factory-budget': budget,
  'factory-discard': discard,
  'factory-order-add': orderAdd,
  'factory-halt': halt,
  'factory-unhalt': unhalt,
  'factory-review-note': reviewNote
}
