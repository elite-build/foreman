// `foreman factory …`, the publishing group (docs/research/software-factory-impl-2.md §6): the runners that send the words
// and print what comes back. Empty until its slice adds them; `factory.ts` already includes it.
import type { Run } from '../command'

export const factoryPublishingRunners: Record<string, Run> = {}
