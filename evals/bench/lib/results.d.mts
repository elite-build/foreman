// Types for results.mjs, for tests/bench.test.ts.
export interface Run {
  id: string
  round?: string
  card: string
  model: string
  role: string
  planner?: string
  repeat: number
  harness: string
  status: string
  wall_minutes: number
  cost_usd: number | null
  tokens: { input: number; cache_write: number; cache_read: number; output: number }
  tool_calls: number
  web_searches: number
  grade?: { passed: boolean; hidden_tests?: string; strict_tests?: string; typecheck?: boolean; ui_checks?: boolean }
  judged?: Record<string, boolean | null>
  design?: { session: string; marks: Record<string, number>; distinct: number | null; meets_brief: boolean | null }
}
export interface Round {
  id: string
  date: string
  title: string
  snapshot: string
  models: { model: string; label: string; role: string }[]
  design_provisional?: string[]
  design_note?: string
  notes?: string[]
}
export declare function sanitize(text: string, runDir: string, home?: string): string
export declare function privateTraces(text: string, who?: { home?: string; email?: string }): string[]
export declare function passed(run: Run): boolean | undefined
export declare function goodEnough(run: Run): number
export declare function unfinished(runs: Run[]): string[]
export declare function csv(runs: Run[]): string
export declare function scorecard(round: Round, runs: Run[], heading?: string): string
export declare function updateReadme(readme: string, rounds: { round: Round; runs: Run[] }[]): string
