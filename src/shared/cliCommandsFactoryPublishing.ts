// `foreman factory …`, the publishing to the app's own repository group (docs/research/software-factory-impl-2.md §6): the opt-in
// (`publishing on|off|status`) and the CI receipt. `publish` itself is in `cliCommandsFactory.ts`. `cliCommandsFactory.ts`
// includes this group; the table test is tests/cliFactoryPublishing.test.ts.
import type { CommandSpec } from './cliCommands'
import { APP_REF, FACTORY_OFF_NOTE } from './cliCommandsFactoryKit'

const ON_DETAILS = `Turns publishing on for one app: after this, \`foreman factory publish\` may push that app's verified commits to <owner/name> as the gh account <login>, and open draft pull requests there. Nothing is read from the app folder: the repository and the account are the ones you give here, and Foreman stores them. Foreman uses that account's token only in its own process, never in a container, and refuses if gh's active account is another one. It pushes only to factory/* branches and never merges.
What you take on, compared with a separate factory account: GitHub can't stop Foreman from merging, since the account that pushes could (only Foreman's code stops it); your account is the last pusher, so a protected branch that needs a review from someone other than the last pusher will need a second reviewer; a same-repository branch runs workflows with the repository's secrets, so keep secrets out of workflows triggered by factory/* branches; and pushes appear as you.
Using the kill switch (\`foreman factory halt\`) turns publishing off for every app, and \`unhalt\` does not turn it back on: run this command again. Exit codes: 0 done, 2 a missing or unusable option, 7 the factory is off, 8 no such app. Never from an agent turn.
${FACTORY_OFF_NOTE}`

const OFF_DETAILS = `Turns publishing off for the app. The repository and account stay recorded, so a dry run still shows its plan; \`foreman factory publishing on\` turns it on again. Branches already pushed and pull requests already opened are not touched.
${FACTORY_OFF_NOTE}`

const STATUS_DETAILS = `Says, for one app or for every app, the repository and gh account publishing is set up for and whether it can publish now. It is off when the factory is halted, or was halted after publishing was turned on.
${FACTORY_OFF_NOTE}`

const RECEIPT_DETAILS = `Reads the draft pull request Foreman opened for a work order, with gh, and prints its head commit, state, merge commit and checks. It changes nothing on GitHub. For an adopted repository it also records the answer, which is what a work order that depends on this one waits for, and says for each required check whether it passed, failed or was not run. A draft pull request has CI only if the repository's workflows run on drafts: GitHub starts \`pull_request\` workflows for a draft unless the workflow skips it, and a push to the factory/* branch may start others, so there may be no checks to show.
Exit codes: 0 read, 7 nothing was published or gh could not read it, 8 no such work order.
${FACTORY_OFF_NOTE}`

export const FACTORY_PUBLISHING_COMMANDS: CommandSpec[] = [
  {
    path: ['factory', 'publishing', 'on'],
    group: 'work',
    summary: 'Let an app publish its verified work to a GitHub repository, as a gh account, as draft pull requests',
    usage: 'foreman factory publishing on <app> --repo <owner/name> --account <login>',
    args: [APP_REF],
    options: {
      repo: { type: 'string', value: '<owner/name>', help: 'The GitHub repository to push factory/* branches to and open draft pull requests in' },
      account: { type: 'string', value: '<login>', help: 'The gh account that pushes; it must be gh’s active account when publishing' }
    },
    examples: ['foreman factory publishing on acme --repo acme/widgets --account acme-owner'],
    exitCodes: { 2: 'A missing or unusable option', 7: 'The factory is off', 8: 'No such app' },
    details: ON_DETAILS,
    tier: 'admin',
    noAssistant: 'publishing is yours to turn on'
  },
  {
    path: ['factory', 'publishing', 'off'],
    group: 'work',
    summary: 'Turn publishing off for an app',
    usage: 'foreman factory publishing off <app>',
    args: [APP_REF],
    options: {},
    examples: ['foreman factory publishing off acme'],
    exitCodes: { 7: 'The factory is off', 8: 'No such app' },
    details: OFF_DETAILS,
    tier: 'admin',
    noAssistant: 'publishing is yours to turn off'
  },
  {
    path: ['factory', 'publishing', 'status'],
    group: 'work',
    summary: 'Show where each app publishes, and whether it can now',
    usage: 'foreman factory publishing status [<app>]',
    args: [{ name: 'app', required: false, help: 'An app (all apps when left out)' }],
    options: {},
    examples: ['foreman factory publishing status', 'foreman factory publishing status acme --json'],
    exitCodes: { 7: 'The factory is off', 8: 'No such app' },
    details: STATUS_DETAILS,
    tier: 'read'
  },
  {
    path: ['factory', 'ci-receipt'],
    group: 'work',
    summary: 'Read the checks of the draft pull request opened for a work order',
    usage: 'foreman factory ci-receipt <order>',
    args: [{ name: 'order', required: true, help: 'A work order as <app>/<n> (acme/2)' }],
    options: {},
    examples: ['foreman factory ci-receipt acme/1'],
    exitCodes: { 7: 'The factory is off, nothing was published, or gh could not read it', 8: 'No such work order' },
    details: RECEIPT_DETAILS,
    tier: 'read'
  }
]
