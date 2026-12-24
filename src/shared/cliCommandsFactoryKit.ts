// What the factory's command groups share (docs/research/software-factory-impl-2.md §2.6): the note every command ends
// with, and the arguments and options several take. Its own file so the group files and `cliCommandsFactory.ts` can all
// import it without importing one another.
import type { ArgSpec, OptionSpec } from './cliCommands'

export const FACTORY_OFF_NOTE =
  'The software factory is experimental: every factory command answers “The factory is off” until Settings → Advanced → Experimental → Flows is on (`foreman settings set experimental.flows on`). Its stations run agents, by default, in a sealed Docker box (`foreman factory doctor` checks it first), with your Claude subscription token held by a proxy (`foreman factory runner` can choose a WSL distro or this computer for an app, which are not sealed that way); nothing is published unless you turn publishing on for an app and run `foreman factory publish` yourself.'
export const STDIN_SECRET: OptionSpec = { type: 'boolean', help: 'Read the value from standard input (one trailing newline is dropped); it is never echoed' }
export const APP_REF: ArgSpec = { name: 'app', required: true, help: 'An app’s id (or its first four characters or more), its name or its folder (`foreman factory status` lists them)' }
export const TARGET_REF: ArgSpec = { name: 'target', required: true, help: 'An app, or one of its work orders as <app>/<n> (acme/2)' }
