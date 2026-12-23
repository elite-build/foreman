// The window's read-only view of the factory (docs/research/software-factory-impl-2.md §5.2): the CLI's own rows
// (cli/factory.ts), projected for the renderer. Empty while Flows is off. It never reads a withheld variation's text:
// the only thing it takes from the baseline is how many there are.
import {
  EMPTY_FACTORY_DETAIL,
  EMPTY_FACTORY_OVERVIEW,
  countNeedsYou,
  nextCommand,
  type FactoryAppView,
  type FactoryDetail,
  type FactoryOrderView,
  type FactoryOverview
} from '../shared/factoryView'
import type { FactoryApp, FactoryOrder } from '../shared/factory'
import { appRefOf, appRow, orderRow } from './cli/factory'
import type { FactoryService } from './factory'

type Source = Pick<FactoryService, 'apps' | 'orders' | 'holdOfApp' | 'holdOfOrder' | 'orderPacket'>

function orderView(order: FactoryOrder, ref: string, factory: Source): FactoryOrderView {
  const row = orderRow(order, ref, factory.holdOfOrder(order.id))
  const discarded = Boolean(order.discarded)
  const command = discarded ? undefined : nextCommand(row.ref, row)
  return {
    ...row,
    discarded,
    withheld: order.baseline?.withheld.length ?? 0,
    ...(command ? { command } : {}),
    ...(order.reopenWhen ? { reopenWhen: order.reopenWhen } : {}),
    ...(order.pausedFor ? { pausedFor: order.pausedFor.resetsAt ? { resetsAt: order.pausedFor.resetsAt } : {} } : {})
  }
}

function appView(app: FactoryApp, apps: FactoryApp[], factory: Source): FactoryAppView {
  const orders = factory.orders(app.id)
  const ref = appRefOf(app, apps)
  const row = appRow(app, orders, ref, factory)
  const command = nextCommand(ref, row)
  const questions = app.shape?.questions.map((q) => ({ id: q.id, text: q.text, recommended: q.recommended, ...(app.answers?.[q.id] ? { answer: app.answers[q.id].text } : {}) }))
  return { app: row, orders: orders.map((o) => orderView(o, ref, factory)), ...(questions?.length ? { questions } : {}), ...(command ? { command } : {}) }
}

/** Every app with its work orders, or nothing while the switch is off. */
export function factoryOverview(factory: Source, enabled: boolean): FactoryOverview {
  if (!enabled) return EMPTY_FACTORY_OVERVIEW
  const apps = factory.apps()
  const views = apps.map((a) => appView(a, apps, factory))
  return { enabled: true, apps: views, needsYou: countNeedsYou(views) }
}

/** One app, and one of its work orders with its scenarios when `orderId` names it. */
export function factoryDetail(factory: Source, enabled: boolean, input: { appId: string; orderId?: string }): FactoryDetail {
  if (!enabled) return EMPTY_FACTORY_DETAIL
  const apps = factory.apps()
  const app = apps.find((a) => a.id === input.appId)
  if (!app) return { enabled: true, app: null, detail: null }
  const view = appView(app, apps, factory)
  const order = input.orderId ? factory.orders(app.id).find((o) => o.id === input.orderId) : undefined
  const shown = order ? view.orders.find((o) => o.id === order.id) : undefined
  if (!order || !shown) return { enabled: true, app: view, detail: null }
  // The hash `show --packet` prints, from the same function.
  const { packet, hash } = factory.orderPacket(order.id)
  const approved = order.approvedPacket
  return {
    enabled: true,
    app: view,
    detail: {
      order: shown,
      scenarios: order.spec.scenarios.map((s) => ({ id: s.id, kind: s.kind, text: s.text })),
      packet: {
        hash,
        files: Object.keys(packet.files ?? {}).sort(),
        dependencies: packet.dependencies ?? [],
        ...(packet.turnLimit !== undefined ? { turnLimit: packet.turnLimit } : {}),
        ...(approved ? { approved } : {})
      }
    }
  }
}
