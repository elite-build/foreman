// What the `foreman factory records|scorecard|targets|line` methods answer (main/cli/factoryRecords.ts) and the commands print.
// Every result has `text`, which is what a person sees; with --json the rest is there for a script.
import type { LineDef } from '../factory'
import type { TargetProfile } from '../factoryProfiles'
import type { AppScorecard, OrderRecord, PlanComparison, Scorecard } from '../factoryRecords'

/** `foreman factory records <target>`: one record per work order (one record for `<app>/<n>`). */
export interface FactoryRecordsResult {
  app: string
  records: OrderRecord[]
  text: string
}

/** `foreman factory scorecard <app…>`: a card per app, their sum, and the baseline beside them when one was given. */
export interface FactoryScorecardResult {
  apps: AppScorecard[]
  total: Scorecard
  baseline?: { name?: string; plans: PlanComparison[] }
  text: string
}

export interface FactoryTargetsResult {
  targets: Pick<TargetProfile, 'name' | 'version' | 'summary' | 'runsOn'>[]
  text: string
}
export interface FactoryTargetShowResult {
  target: TargetProfile
  text: string
}

export interface FactoryLineShowResult {
  lines: { kind: 'app' | 'order'; line: LineDef<string> }[]
  text: string
}
