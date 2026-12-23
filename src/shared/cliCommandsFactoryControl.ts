// `foreman factory …`, the controls: answers, send-back, pause and resume, budgets, discard, halt group (docs/research/software-factory-impl-2.md §6). Empty until its slice adds the
// commands; `cliCommandsFactory.ts` already includes it. Import shared pieces from `cliCommandsFactoryKit.ts`.
import type { CommandSpec } from './cliCommands'

export const FACTORY_CONTROL_COMMANDS: CommandSpec[] = []
