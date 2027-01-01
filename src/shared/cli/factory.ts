// What the `foreman factory` methods answer (main/cli/factory.ts) and the command prints. Every result has `text`,
// which the command prints without --json.
import type { DoctorItem } from '../../cli/protocol'
import type { PublishPlan } from '../factoryPublish'
import type { AppPacket, AppPhase, AppStation, LineStatus, OrderPacket, OrderStation } from '../factory'

export interface FactoryOrderRow {
  id: string
  seq: number
  // 'acme/1'
  ref: string
  title: string
  station: OrderStation
  status: LineStatus
  tries: Partial<Record<OrderStation, number>>
  spentUsd: number
  turnLimit?: number
  turnsUsed?: number
  scenarios: { new: number; keep: number }
  packetHash?: string
  reason?: string
  needsYou?: string
}
export interface FactoryAppRow {
  id: string
  // Where the app's work runs, when it isn't the sealed docker box (decision 2026-12-24); absent means docker.
  runner?: 'wsl' | 'host'
  name: string
  folder: string
  phase: AppPhase
  station: AppStation
  status: LineStatus
  target: string
  profile: { name: string; version: number } | null
  limitUsd: number
  spentUsd: number
  // Subscription mode's budget, in model calls (absent on an app that counts none)
  turnLimit?: number
  turnsUsed?: number
  plan: { path: string; sha256: string }
  orders: { total: number; done: number }
  // The current order's ref
  current?: string
  needsYou?: string
  createdAt: string
  updatedAt: string
}
// Absolute paths.
export interface FactoryNewParams {
  folder: string
  plan: string
  target?: string
  limitUsd?: number
  // Subscription mode's budget, in model calls
  turns?: number
  line?: string
}
export interface FactoryNewResult {
  id: string
  app: FactoryAppRow
  text: string
}
export interface FactoryStatusResult {
  apps?: FactoryAppRow[]
  app?: FactoryAppRow
  orders?: FactoryOrderRow[]
  text: string
}
export interface FactoryEventRow {
  seq: number
  order: string | null
  kind: string
  data: Record<string, unknown>
  at: string
}
export interface FactoryShowResult {
  kind: 'app' | 'order'
  app: FactoryAppRow
  order?: FactoryOrderRow
  packet?: { hash: string; text: string; value: AppPacket | OrderPacket }
  events?: FactoryEventRow[]
  text: string
}
export type FactoryWaitOutcome = 'needs-you' | 'done' | 'stopped' | 'timeout'
export interface FactoryWaitResult {
  app: FactoryAppRow
  outcome: FactoryWaitOutcome
  text: string
}
export const FACTORY_WAIT_EXIT: Record<FactoryWaitOutcome, number> = { 'needs-you': 0, done: 0, stopped: 1, timeout: 2 }
export interface FactoryApproveResult {
  app: FactoryAppRow
  order?: FactoryOrderRow
  text: string
}
/** `foreman factory doctor`: the sandbox's self-test, one item per check. Any `problem` makes the command exit 1. */
export interface FactoryDoctorResult {
  items: DoctorItem[]
  text: string
}
export interface FactoryStopResult {
  app: FactoryAppRow
  order?: FactoryOrderRow
  text: string
}
/** `foreman factory key set|status|clear`. The key or token itself is never in a result: `hint` is its last four characters. */
export interface FactoryKeyResult {
  saved: boolean
  // 'subscription': a Claude subscription token, budgeted in model calls; 'api': an API key with a monthly cap
  mode?: 'subscription' | 'api'
  hint?: string
  monthlyCapUsd?: number
  spentThisMonthUsd: number
  setAt?: string
  text: string
}
/**
 * `foreman factory publish`: with --dry-run, what would be pushed and opened, or why it can't be (nothing is sent). Without
 * it, the same plan is pushed and opened as a draft pull request when its hash is the one given with --plan.
 */
export interface FactoryPublishResult {
  dryRun: boolean
  // The files the commit changes, when there is a plan.
  files?: string[]
  plan?: PublishPlan
  // sha256 of the plan's canonical text; present with a plan
  hash?: string
  blockers: string[]
  // Present after a real publish: the draft pull request and the exact commit pushed.
  published?: { url: string; head: string }
  text: string
}
/** `foreman factory runner`: the default and each app's runner, or the one just set. */
export interface FactoryRunnerResult {
  default: string
  apps: { app: string; runner: string; own: boolean }[]
  text: string
  // `wsl-setup`: each step and whether it worked.
  steps?: { name: string; status: 'ok' | 'problem'; detail: string }[]
}

/** `foreman factory publishing on|off|status`. */
export interface FactoryPublishingResult {
  app: string
  // Whether the app has an opt-in at all, and whether it can publish now (opted in, not halted, no halt since).
  optedIn: boolean
  armed: boolean
  repo?: string
  account?: string
  text: string
}
/** `foreman factory ci-receipt <order>`. */
export interface FactoryCiReceiptResult {
  head: string
  mergeSha?: string
  state?: string
  url?: string
  runs: { id: number; job: string; conclusion: string }[]
  text: string
}
export const PUBLISH_NEEDS_PLAN = 'Publishing for real needs the plan it was shown: run with --dry-run, read the plan, then give its hash with --plan <hash>.'
