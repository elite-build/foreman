// `foreman factory …`, the records group's methods (docs/research/software-factory-impl-2.md §6). Empty until its slice
// adds them; `methods.ts` already includes it. Shared helpers (findTarget, appRow, orderRow, appRefOf, wrap) come from './factory'.
import type { MethodDef } from './kit'

export const FACTORY_RECORDS_METHODS: Record<string, MethodDef> = {}
