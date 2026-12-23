// `foreman factory …`, the publishing to the app’s own repository group (docs/research/software-factory-impl-2.md §6). Empty until its slice adds the
// commands; `cliCommandsFactory.ts` already includes it. Import shared pieces from `cliCommandsFactoryKit.ts`.
import type { CommandSpec } from './cliCommands'

export const FACTORY_PUBLISHING_COMMANDS: CommandSpec[] = []
