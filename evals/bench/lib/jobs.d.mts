// Types for jobs.mjs, for tests/bench.test.ts.
export interface Job { id: string; card: string; model: string; role: 'frontier' | 'flash'; repeat: number; planner?: string; planRun?: string }
export declare function defaultRound(now?: Date): string
export declare function planJobs(cards: Record<string, { id: string; repeats: number }>, options: { model?: string; role?: string; against?: string; partner?: string; only?: string[] }): Job[]
