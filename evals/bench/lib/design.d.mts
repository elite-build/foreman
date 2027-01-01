// Types for design.mjs, for tests/bench.test.ts.
export declare function lightTheme(tokensCss: string): (html: string) => string
export declare function joinMarks(marks: unknown, keyText: string): Record<string, { session: string; marks: Record<string, number>; distinct: number | null; meets_brief: boolean | null }>
