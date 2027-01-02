// Types for agents.mjs, for tests/bench.test.ts.
export interface Measured {
  ok: boolean
  answer: string
  identity_ok: boolean
  cost_usd: number | null
  cost_basis: string
  tokens: { input: number; cache_write: number; cache_read: number; output: number }
  tool_calls: number
  web_searches: number
}
export declare function agentFor(model: string): { name: string; parse: (stream: string, model: string, prices: Record<string, unknown>) => Measured }
