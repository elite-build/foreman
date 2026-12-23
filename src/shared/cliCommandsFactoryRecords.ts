// `foreman factory …`, the records and the scorecard group (docs/research/software-factory-impl-2.md §4.9, §6). All of it
// reads: records are only ever folded from the events, never written. `cliCommandsFactory.ts` includes this group.
import type { CommandSpec } from './cliCommands'
import { APP_REF, FACTORY_OFF_NOTE, TARGET_REF } from './cliCommandsFactoryKit'

const RECORDS_DETAILS = `A work order's record is folded from its events: the commits it started and ended on (the packet's, the baseline's, each candidate, the verified, reviewed and published ones), the model, model calls, tokens and time of each station and how often it was tried, every time a person was needed (answers, approvals, send-backs, resumes, budget raises, halts) and how long they took, each usage-limit pause and how long it waited, when it could be worth reopening, and how many minutes the review took and whether the pull request was accepted without edits.
Scenarios that are only partly verified are listed as partly and never counted as passed. Give an app for all its work orders, or <app>/<n> for one.
${FACTORY_OFF_NOTE}`

const SCORECARD_DETAILS = `Adds up the records of each app: work orders that reached a pull request, were accepted without edits, were fully verified, how many tries, model calls, tokens and minutes they took, and how often a person was needed beyond the approvals. A partly verified scenario is never counted as passed in any total.
--baseline reads a JSON file of what the same plans took by hand and prints it beside the factory's numbers, per app:
{ "version": 1, "name": "owner's hand-built baseline", "plans": [ { "app": "acme", "orders": 5, "reachedPr": 5, "acceptedWithoutEdits": 5, "tries": 12, "turns": 400, "tokens": 9000000, "minutes": 600, "reviewMinutes": 90, "interventions": 6, "usd": 40 } ] }
Every field but "app" is optional; "app" is an app's name or its folder's name. A plan no app is named for is listed as not matched.
${FACTORY_OFF_NOTE}`

export const FACTORY_RECORDS_COMMANDS: CommandSpec[] = [
  {
    path: ['factory', 'records'],
    group: 'work',
    summary: 'Print each work order’s record: commits, models, tokens, time, tries and every time you were needed',
    usage: 'foreman factory records <target>',
    args: [TARGET_REF],
    options: {},
    examples: ['foreman factory records acme', 'foreman factory records acme/2 --json'],
    exitCodes: { 8: 'No such app or work order' },
    details: RECORDS_DETAILS,
    tier: 'read'
  },
  {
    path: ['factory', 'scorecard'],
    group: 'work',
    summary: 'Add up the records of one or more apps, optionally beside a hand-written baseline',
    usage: 'foreman factory scorecard <app…> [--baseline <file>]',
    args: [{ ...APP_REF, name: 'app', rest: true }],
    options: {
      baseline: { type: 'string', value: '<file>', help: 'A JSON file of what the same plans took by hand, to print beside the totals' }
    },
    examples: ['foreman factory scorecard acme tiny-habits', 'foreman factory scorecard acme --baseline baseline.json --json'],
    exitCodes: { 2: 'The baseline file can’t be read or isn’t in the expected shape', 8: 'No such app' },
    details: SCORECARD_DETAILS,
    tier: 'read'
  },
  {
    path: ['factory', 'targets'],
    group: 'work',
    summary: 'List the target profiles the factory can build for',
    usage: 'foreman factory targets',
    args: [],
    options: {},
    examples: ['foreman factory targets'],
    details: `\`foreman factory targets show <profile>\` prints one in full. ${FACTORY_OFF_NOTE}`,
    tier: 'read'
  },
  {
    path: ['factory', 'targets', 'show'],
    group: 'work',
    summary: 'Show one target profile: what it runs on, its checks and what it may reach',
    usage: 'foreman factory targets show <profile>',
    args: [{ name: 'profile', required: true, help: 'A profile’s name (`foreman factory targets` lists them)' }],
    options: {},
    examples: ['foreman factory targets show web'],
    exitCodes: { 8: 'No such profile' },
    details: FACTORY_OFF_NOTE,
    tier: 'read'
  },
  {
    path: ['factory', 'line', 'show'],
    group: 'work',
    summary: 'Show the line every work order follows: its stations, who does each and where a failure goes',
    usage: 'foreman factory line show',
    args: [],
    options: {},
    examples: ['foreman factory line show --json'],
    details: `The app's own line (Shape, your approval, Setup) is shown with the work orders' line. ${FACTORY_OFF_NOTE}`,
    tier: 'read'
  }
]
