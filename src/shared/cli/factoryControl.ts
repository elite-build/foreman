// What the factory's control commands answer (main/cli/factoryControl.ts) and the commands print: answers, send-back,
// pause and resume, budgets, discard, new work orders, the kill switch and review notes. Every result has `text`, which
// the command prints without --json.
import type { FactoryAppRow, FactoryOrderRow } from './factory'

/** The app, and the work order when the command named one, as they are after the change. */
export interface FactoryControlResult {
  app: FactoryAppRow
  order?: FactoryOrderRow
  text: string
}
/** `factory answer`: what was answered now, what is still open, and the new hash the waiting approval needs. */
export interface FactoryAnswerParams {
  app: string
  acceptRecommended?: boolean
  // Question id to your answer
  answers?: Record<string, string>
}
export interface FactoryAnswerResult extends FactoryControlResult {
  answered: string[]
  open: string[]
  packetHash: string
}
export interface FactorySendBackResult extends FactoryControlResult {
  // The station it went back to
  to: string
  reopened: boolean
}
export interface FactoryBudgetResult extends FactoryControlResult {
  unit: 'turns' | 'usd'
  from: number
  to: number
}
/** `factory halt` and `factory unhalt`. */
export interface FactoryHaltResult {
  halted: boolean
  reason?: string
  // Stations stopped by this halt
  aborted?: number
  text: string
}
