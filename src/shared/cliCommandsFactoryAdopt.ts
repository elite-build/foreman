// `foreman factory …`, the adopted-repository group (docs/research/software-factory-adopt.md §2): the software factory working
// on an existing repository. `cliCommandsFactory.ts` includes it; the table test is tests/cliFactoryAdopt.test.ts.
import type { CommandSpec } from './cliCommands'
import { APP_REF, FACTORY_OFF_NOTE } from './cliCommandsFactoryKit'

const ADOPT_DETAILS = `Copies one branch of an existing repository into Foreman's data folder and starts its line: Copy, Profile, your confirmation of the profile, Baseline, your request, Shape and your approval. Only that branch's commits come across, never the working tree: not uncommitted or untracked files, not .env or other ignored files, not other branches, stashes, hooks or git config. Nothing is written to the source.
Give a GitHub repository with --repo (and --account for a private one, naming the gh account) or a repository on this computer with --from. It is refused when the branch holds links, submodules, more than 50,000 files or 2 GB, or what looks like a secret: the repository's own .gitleaks.toml is used when gitleaks is installed, else Foreman's own patterns (which don't know the repository's allowlist: install gitleaks first when it has a .gitleaks.toml). The refusal lists each finding by file, line, rule and fingerprint, never what matched. --not-secret exempts findings by those fingerprints, one each, when they are a fixture's placeholders; a file is never exempted whole, so another token in it is still found.
Where the work runs is \`foreman factory runner\`'s to choose. Exit codes: 0 adopted, 2 a missing or unusable option, 7 refused, or the factory is off. Never from an agent turn.
${FACTORY_OFF_NOTE}`

const PROFILE_DETAILS = `An adopted repository is described by .foreman/factory.toml: how to install it, its checks and tests, what no work order may change, its guides and its pull request. It is read from the base branch's commit, never from a folder an agent writes, and the line runs on the version you confirm, by its hash, whether or not it is on the base branch yet. Commit it yourself when you want it there: \`foreman factory profile <app> > .foreman/factory.toml\` prints it as a file.
Without options it prints the proposed or confirmed profile, with the command that confirms it in its first line. --file replaces the proposal with your edited text, which is validated (problems are listed by key). --confirm <hash> pins it on the app. Exit codes: 0 done, 2 a missing or unusable option, 7 refused (the profile changed), 8 no such app. Setting or confirming is never from an agent turn.
${FACTORY_OFF_NOTE}`

const BASELINE_DETAILS = `Baseline installs the base commit, runs the profile's checks and its full test suite once, and reruns each red file alone: green once is flaky, red three times is red on main. It runs by itself after you confirm the profile; this shows what it last found. --run runs it again (a held one, or one whose line has no work order going). It can take as long as the suite does.
When main is not green, fix main, or set the red tests aside with \`foreman factory quarantine\`. Exit codes: 0 done, 7 refused, 8 no such app. --run is never from an agent turn.
${FACTORY_OFF_NOTE}`

const QUARANTINE_DETAILS = `Sets red tests of the last Baseline aside: by file, or by \`file > test name\`. They are recorded in Foreman, never in the repository; they still run but can't fail a work order, and every pull request lists them. When that leaves nothing red, a held Baseline passes without running again. Exit codes: 0 done, 2 a missing or unusable option, 7 refused, 8 no such app. Never from an agent turn.
${FACTORY_OFF_NOTE}`

const REQUEST_DETAILS = `Says what to build in an adopted repository. The text is read as data, never as instructions; Shape turns it into work orders that you approve. It is for a line that waits for a request, or one that is done with no work order going; the new orders are numbered after the earlier ones. One work order alone is \`foreman factory order add\`. From an agent turn this needs the repository's “Let agents start workspaces and queue messages”.
${FACTORY_OFF_NOTE}`

const REFRESH_DETAILS = `For when the base branch has moved where a work order's change is, or conflicts with it, before or after publishing. The base branch is fetched and the order's commits are rebased onto it in a copy of Foreman's own, with no hooks; it is never merged into the branch. A clean rebase goes on at Verify and Review. A conflict in the change goes back to Build, and one in the acceptance tests back to Tests; neither counts a try. Publish again afterwards: it replaces the branch only if nobody else pushed to it. From an agent turn this needs the repository's “Let agents start workspaces and queue messages”.
${FACTORY_OFF_NOTE}`

const TAKE_OVER_DETAILS = `Marks a published work order as taken over, so the factory never pushes its factory/ branch again and you can work on it in a workspace of your own, started with that branch as its base. Never from an agent turn.
${FACTORY_OFF_NOTE}`

export const FACTORY_ADOPT_COMMANDS: CommandSpec[] = [
  {
    path: ['factory', 'adopt'],
    group: 'work',
    summary: 'Start the software factory on an existing repository',
    usage: 'foreman factory adopt <name> (--repo <owner/name> | --from <folder>) [--base <branch>] [--account <gh account>] [--not-secret <fingerprints>] [--limit <usd>] [--turns <n>]',
    args: [{ name: 'name', required: true, help: 'What to call the app' }],
    options: {
      repo: { type: 'string', value: '<owner/name>', help: 'A GitHub repository' },
      from: { type: 'string', value: '<folder>', help: 'A repository on this computer' },
      base: { type: 'string', value: '<branch>', help: 'The branch work starts from and pull requests target', default: 'main' },
      account: { type: 'string', value: '<account>', help: 'The gh account a private GitHub repository is read with' },
      'not-secret': { type: 'string', value: '<fingerprints>', help: 'Comma-separated fingerprints of findings the refusal listed that are not secrets' },
      limit: { type: 'string', value: '<usd>', help: 'Spending limit for the whole app, in US dollars (API-key mode)', default: '25' },
      turns: { type: 'string', value: '<n>', help: 'Limit for the whole app, in model calls (subscription mode; the default is 1500)' }
    },
    examples: ['foreman factory adopt foreman --repo elite-build/foreman --account me', 'foreman factory adopt shop --from ~/code/shop --base main'],
    exitCodes: { 2: 'A missing or unusable option', 7: 'Refused (the reason is printed), or the factory is off' },
    details: ADOPT_DETAILS,
    tier: 'admin',
    noAssistant: 'it copies a repository of yours into the factory, which is yours to decide'
  },
  {
    path: ['factory', 'profile'],
    group: 'work',
    summary: 'Show, edit or confirm an adopted repository’s factory profile',
    usage: 'foreman factory profile <app> [--file <toml>] [--confirm <hash>]',
    args: [APP_REF],
    options: {
      file: { type: 'string', value: '<toml>', help: 'Replace the proposal with this file' },
      confirm: { type: 'string', value: '<hash>', help: 'Confirm the profile with this hash (12 characters or more)' }
    },
    examples: ['foreman factory profile foreman', 'foreman factory profile foreman --file factory.toml', 'foreman factory profile foreman --confirm 1a2b3c4d5e6f'],
    exitCodes: { 2: 'A missing or unusable option', 7: 'Refused (the profile changed, or nothing waits), or the factory is off', 8: 'No such app' },
    details: PROFILE_DETAILS,
    tier: 'admin',
    noAssistant: 'the profile says what the factory runs on your computer and may change, which is yours to decide'
  },
  {
    path: ['factory', 'baseline'],
    group: 'work',
    summary: 'Show what Baseline found on an adopted repository’s base branch, or run it again',
    usage: 'foreman factory baseline <app> [--run]',
    args: [APP_REF],
    options: { run: { type: 'boolean', help: 'Run it again' } },
    examples: ['foreman factory baseline foreman', 'foreman factory baseline foreman --run'],
    exitCodes: { 7: 'Refused, or the factory is off', 8: 'No such app' },
    details: BASELINE_DETAILS,
    tier: 'admin',
    noAssistant: 'it runs the repository’s code on your computer'
  },
  {
    path: ['factory', 'quarantine'],
    group: 'work',
    summary: 'Set aside tests that are red on an adopted repository’s base branch',
    usage: 'foreman factory quarantine <app> <test…> --reopen-when <text>',
    args: [APP_REF, { name: 'test', required: true, rest: true, help: 'A test file, or `file > test name`, as Baseline listed it' }],
    options: { 'reopen-when': { type: 'string', value: '<text>', help: 'When the tests should be looked at again' } },
    examples: ['foreman factory quarantine foreman tests/flaky.test.ts --reopen-when "the fix is on main"'],
    exitCodes: { 2: 'A missing or unusable option', 7: 'Refused, or the factory is off', 8: 'No such app' },
    details: QUARANTINE_DETAILS,
    tier: 'admin',
    noAssistant: 'deciding which tests may fail is yours'
  },
  {
    path: ['factory', 'refresh'],
    group: 'work',
    summary: 'Rebase an adopted repository’s work order onto its base branch as it is now',
    usage: 'foreman factory refresh <app>/<n>',
    args: [{ name: 'order', required: true, help: 'The work order, as <app>/<n>' }],
    options: {},
    examples: ['foreman factory refresh foreman/1'],
    exitCodes: { 2: 'No work order named', 7: 'Refused, or the factory is off', 8: 'No such work order' },
    details: REFRESH_DETAILS,
    tier: 'act'
  },
  {
    path: ['factory', 'take-over'],
    group: 'work',
    summary: 'Go on with a published work order by hand',
    usage: 'foreman factory take-over <app>/<n>',
    args: [{ name: 'order', required: true, help: 'The work order, as <app>/<n>' }],
    options: {},
    examples: ['foreman factory take-over foreman/1'],
    exitCodes: { 2: 'No work order named', 7: 'Refused, or the factory is off', 8: 'No such work order' },
    details: TAKE_OVER_DETAILS,
    tier: 'admin',
    noAssistant: 'taking a pull request over is yours'
  },
  {
    path: ['factory', 'request'],
    group: 'work',
    summary: 'Ask an adopted repository’s factory for something to build',
    usage: 'foreman factory request <app> --file <file>',
    args: [APP_REF],
    options: { file: { type: 'string', value: '<file>', help: 'What to build, a text file' } },
    examples: ['foreman factory request foreman --file request.md'],
    exitCodes: { 2: 'A missing or unreadable file', 7: 'Refused, or the factory is off', 8: 'No such app' },
    details: REQUEST_DETAILS,
    tier: 'act'
  }
]
