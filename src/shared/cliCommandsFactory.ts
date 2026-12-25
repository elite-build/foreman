// `foreman factory …` (docs/research/software-factory-impl.md §3.5): the experimental software factory, CLI only, behind the
// Flows switch. Its own file, not inside AUTOMATION_COMMANDS, whose set a test pins.
import { TARGET_CHOICES } from './factoryProfiles'
import type { CommandSpec } from './cliCommands'
import { FACTORY_ADOPT_COMMANDS } from './cliCommandsFactoryAdopt'
import { FACTORY_CONTROL_COMMANDS } from './cliCommandsFactoryControl'
import { FACTORY_PUBLISHING_COMMANDS } from './cliCommandsFactoryPublishing'
import { FACTORY_RUNNER_COMMANDS } from './cliCommandsFactoryRunner'
import { FACTORY_RECORDS_COMMANDS } from './cliCommandsFactoryRecords'
import { APP_REF, FACTORY_OFF_NOTE, STDIN_SECRET, TARGET_REF } from './cliCommandsFactoryKit'

const NEW_DETAILS = `The folder must be missing (its parent must exist), empty, or hold only the plan; anything else is refused and nothing
is written. The plan is read as data, never as instructions, and never changed: the factory keeps a copy of it with its
sha256. The app goes Shape, your approval, Setup, then each work order goes through the seven stations (Spec, your
approval, Tests, Build, Verify, Review, Pull request). With --json the id is at the top level, for jq: id=$(foreman factory new ./acme --plan plan.md --json | jq -r .id)
--turns is the app's budget in model calls when the factory uses a Claude subscription (each work order gets 300 of them); --limit is the budget in dollars when it uses an API key.
From an agent turn this needs the repository's “Let agents start workspaces and queue messages”.
${FACTORY_OFF_NOTE}`

const APPROVE_DETAILS = `Approves exactly the packet \`foreman factory show <target> --packet\` printed: give its hash (12 characters or more). If
the packet changed since, nothing is approved and the command exits 7. Never from an agent turn.
${FACTORY_OFF_NOTE}`

const WAIT_DETAILS = `--until needs-you returns when the app waits for you (an approval, or a blocked, paused or stopped work order) or is done.
--until done waits through approvals someone else gives. Exit codes: 0 reached or done, 1 the app was stopped, 2 timed out.
${FACTORY_OFF_NOTE}`

const KEY_DETAILS = `The default is your Claude subscription: run \`claude setup-token\` once and pipe what it prints (sk-ant-oat01-…) to this command with --stdin. The factory's budget is then model calls, not dollars (300 per work order and 1500 per app unless --turns says otherwise), and a run that reaches the plan's usage limit pauses and resumes by itself when it resets. --api keeps the other mode: an API key (sk-ant-api…) with --cap, a monthly limit in dollars; set the same limit on the key in the Anthropic Console, since Foreman counts only what goes through its proxy.
The token or key is read from standard input (a pipe, or typed without echo), never from an argument. It is kept encrypted with this computer's keychain and is never printed, logged or put in a container's environment: only the factory's proxy holds it, and agents in the container see a placeholder. An admin key, or the wrong kind of credential for the mode, is refused.
${FACTORY_OFF_NOTE}`

const DOCTOR_DETAILS = `Starts a sealed container exactly as a work order would be, on a throwaway internal network and an empty folder, and checks from inside it: not root, no capabilities, no sudo, a read-only root, only the app folder mounted from this computer, no docker.sock, no home or keyring folders of this computer, no route out, no internet, no outside DNS, and neither this computer's gateway nor its loopback reachable. It then starts the factory's proxy on its own networks and checks through it: a host off the list, this computer and the model API by tunnel are refused, npm is reached, and the model route replaces the key the container sends and refuses batches, files and web tools. It removes the container, network and folder afterwards.
Work orders do not start until this has passed on the current Docker daemon since Foreman started: run it once after each start. The first run builds the sandbox image, which takes minutes and fetches from the network. Docker must be running on this computer (a remote daemon is refused).
Each app's runner is checked (foreman factory runner): docker as above; host: claude found and logged in, node, npm and git present, and on Windows Git's sh, plus Foreman's own copy of the acceptance judge's runner (installed here with npm ci, once); wsl: the foreman-factory distro, its /etc/wsl.conf, the pinned node, claude and judge versions and the factory user. No work order starts on a runner that hasn't passed.
Exit codes: 0 every check passed, 1 a check failed or Docker isn't usable. With --json: { items: [{ name, status, detail, fix? }], text }.
${FACTORY_OFF_NOTE}`

const PUBLISH_DETAILS = `Plans pushing the work order's verified commit to the app's own GitHub repository, and the draft pull request that would follow. The repository and the gh account come from the app's opt-in (\`foreman factory publishing on\`), never from the app folder. With --dry-run it reads the one commit object from the app folder with a git that runs no hook and reads no config from that folder (and refuses a folder whose .git/config includes another file or names a network path), then prints: the exact git and gh arguments (the body goes to gh on standard input, with --body-file -), the title and body, and a last line "Plan: <hash>", the sha256 of the plan. It writes nothing and uses no network.
Without --dry-run it publishes the same plan, and only when --plan <hash> is that plan's hash: the exact verified commit is pushed from a mirror Foreman keeps in its data folder, as the opted-in gh account (it refuses when gh's active account is another one), to a factory/* branch only, and a draft pull request is opened with a body made from the records. It needs publishing to be on for the app and the factory not halted, and the kill switch is checked again just before the push. This is the only command that pushes: the Pull request station never does, so a finished work order waits for you to run it. Foreman never merges: the pull request is yours to review and merge. Whether CI runs on a draft depends on the repository's workflows.
Exit codes: 0 a plan with no blocker, or published; 2 a missing option; 7 refused (publishing is off, the plan changed, the factory is halted or off) or blockers (all listed); 8 no such work order. With --json: { dryRun, plan?, hash?, blockers, published?, text }. Never from an agent turn.
${FACTORY_OFF_NOTE}`

/** Month 1's commands; the table test (tests/cliFactory.test.ts) pins these. Each later group has its own file and test. */
export const FACTORY_CORE_COMMANDS: CommandSpec[] = [
  {
    path: ['factory', 'new'],
    group: 'work',
    summary: 'Start a software factory app in a folder from a plan',
    usage: `foreman factory new <folder> --plan <file> [--target ${TARGET_CHOICES.join('|')}] [--limit <usd>] [--turns <n>] [--line default]`,
    args: [{ name: 'folder', required: true, help: 'The app’s folder: missing, empty, or holding only the plan' }],
    options: {
      plan: { type: 'string', value: '<file>', help: 'The plan, a text file; it is read as data and never changed' },
      target: { type: 'string', value: '<target>', choices: TARGET_CHOICES, help: 'What kind of app to build', default: 'web' },
      limit: { type: 'string', value: '<usd>', help: 'Spending limit for the whole app, in US dollars (API-key mode)', default: '25' },
      turns: { type: 'string', value: '<n>', help: 'Limit for the whole app, in model calls (subscription mode; the default is 1500)' },
      line: { type: 'string', value: '<name>', choices: ['default'], help: 'The line of stations each work order follows', default: 'default' }
    },
    examples: ['foreman factory new ./acme --plan acme-plan.md --limit 60', 'foreman factory new ./acme --plan plan.md --json'],
    exitCodes: {
      0: 'Started',
      2: 'The plan or an option isn’t usable',
      7: 'The factory is off, the folder isn’t empty or is already an app, or an agent called it without the repository’s opt-in'
    },
    details: NEW_DETAILS,
    tier: 'act'
  },
  {
    path: ['factory', 'status'],
    group: 'work',
    summary: 'List factory apps, or show one app and its work orders',
    usage: 'foreman factory status [<app>]',
    args: [{ ...APP_REF, required: false }],
    options: {},
    examples: ['foreman factory status', 'foreman factory status 1a2b3c4d --json'],
    exitCodes: { 8: 'No such app' },
    details: `Without an app: every app, newest first, with what needs you. With one: its phase, spending and work orders.
${FACTORY_OFF_NOTE}`,
    tier: 'read'
  },
  {
    path: ['factory', 'show'],
    group: 'work',
    summary: 'Show an app or a work order, its approval packet or its record',
    usage: 'foreman factory show <target> [--packet] [--record]',
    args: [TARGET_REF],
    options: {
      packet: { type: 'boolean', help: 'Print the packet an approval approves, and its hash' },
      record: { type: 'boolean', help: 'Print every event, oldest first' }
    },
    examples: ['foreman factory show acme --packet', 'foreman factory show acme/1 --record'],
    exitCodes: { 8: 'No such app or work order' },
    details: `Give --packet or --record, not both. ${FACTORY_OFF_NOTE}`,
    tier: 'read'
  },
  {
    path: ['factory', 'wait'],
    group: 'work',
    summary: 'Wait until an app needs you or is done',
    usage: 'foreman factory wait <app> [--until needs-you|done] [--timeout <s>]',
    args: [APP_REF],
    options: {
      until: { type: 'string', value: '<what>', choices: ['needs-you', 'done'], help: 'What to wait for', default: 'needs-you' },
      timeout: { type: 'string', value: '<s>', help: 'Stop waiting after s seconds' }
    },
    examples: ['foreman factory wait "$id" --until needs-you --timeout 600 --json'],
    exitCodes: {
      0: 'Reached (or done)',
      1: 'The app was stopped',
      2: 'Timed out',
      5: 'The connection to Foreman was lost (the app is unaffected)',
      8: 'No such app'
    },
    details: WAIT_DETAILS,
    tier: 'read'
  },
  {
    path: ['factory', 'approve'],
    group: 'work',
    summary: 'Approve the packet an app or a work order waits on',
    usage: 'foreman factory approve <target> --packet <hash>',
    args: [TARGET_REF],
    options: {
      packet: { type: 'string', value: '<hash>', help: 'The packet’s hash as `show --packet` printed it (12 characters or more)' }
    },
    examples: ['foreman factory approve acme --packet 3f9c0a1b2d4e'],
    exitCodes: { 7: 'Nothing waits for approval, or the packet changed', 8: 'No such app or work order' },
    details: APPROVE_DETAILS,
    tier: 'admin',
    noAssistant: 'a packet is approved by you, at a terminal'
  },
  {
    path: ['factory', 'stop'],
    group: 'work',
    summary: 'Stop an app (and its work orders) or one work order',
    usage: 'foreman factory stop <target>',
    args: [TARGET_REF],
    options: {},
    examples: ['foreman factory stop acme/1'],
    exitCodes: { 7: 'It has ended', 8: 'No such app or work order' },
    details: `Stopping an app stops every work order that hasn't ended. Stopping one work order leaves the others as they are; the line doesn't move on past it.
${FACTORY_OFF_NOTE}`,
    tier: 'act'
  },
  {
    path: ['factory', 'doctor'],
    group: 'work',
    summary: 'Prove the work-order sandbox is sealed, from inside a real container',
    usage: 'foreman factory doctor [<app>]',
    args: [{ name: 'app', required: false, help: 'Check only this app’s runner (every runner in use when left out)' }],
    options: {},
    examples: ['foreman factory doctor', 'foreman factory doctor --json'],
    exitCodes: { 1: 'A check failed, or Docker isn’t running on this computer', 7: 'The factory is off' },
    details: DOCTOR_DETAILS,
    tier: 'act'
  },
  {
    path: ['factory', 'key', 'set'],
    group: 'work',
    summary: 'Save the credential the factory’s proxy uses: a Claude subscription token, or an API key with --api',
    usage: 'foreman factory key set [--api --cap <usd>] [--stdin]',
    args: [],
    options: {
      api: { type: 'boolean', help: 'Save an API key instead of a subscription token (needs --cap)' },
      cap: { type: 'string', value: '<usd>', help: 'With --api: the most the factory may spend in a calendar month (UTC), in US dollars' },
      stdin: STDIN_SECRET
    },
    examples: ['claude setup-token | foreman factory key set --stdin', 'printf %s "$KEY" | foreman factory key set --api --cap 50 --stdin'],
    exitCodes: { 0: 'Saved', 2: 'No credential, no terminal to ask on (use --stdin), the wrong kind for the mode, --cap without --api, or --api without --cap', 7: 'The factory is off' },
    details: KEY_DETAILS,
    tier: 'admin',
    noAssistant: 'reads a secret from the terminal'
  },
  {
    path: ['factory', 'key', 'status'],
    group: 'work',
    summary: 'Show which credential the factory has (subscription or API key), and for an API key its cap and this month’s spend',
    usage: 'foreman factory key status',
    args: [],
    options: {},
    examples: ['foreman factory key status', 'foreman factory key status --json'],
    exitCodes: { 7: 'The factory is off' },
    details: `Shows only the last four characters of the token or key. ${FACTORY_OFF_NOTE}`,
    tier: 'read'
  },
  {
    path: ['factory', 'key', 'clear'],
    group: 'work',
    summary: 'Forget the factory’s saved credential',
    usage: 'foreman factory key clear',
    args: [],
    options: {},
    examples: ['foreman factory key clear'],
    exitCodes: { 7: 'The factory is off' },
    details: FACTORY_OFF_NOTE,
    tier: 'admin'
  },
  {
    path: ['factory', 'publish'],
    group: 'work',
    summary: 'Plan (--dry-run) or push a work order’s verified commit and open a draft pull request in the app’s repository',
    usage: 'foreman factory publish <order> (--dry-run | --plan <hash>) [--base <branch>]',
    args: [{ name: 'order', required: true, help: 'A work order as <app>/<n> (acme/2)' }],
    options: {
      'dry-run': { type: 'boolean', help: 'Print the plan and push nothing' },
      plan: { type: 'string', value: '<hash>', help: 'The hash of the plan --dry-run printed: publish exactly that' },
      base: { type: 'string', value: '<branch>', help: 'The branch the pull request targets', default: 'main' }
    },
    examples: ['foreman factory publish acme/1 --dry-run', 'foreman factory publish acme/1 --plan 3f9c…e1 --json'],
    exitCodes: {
      0: 'A plan with no blocker, or published',
      2: 'An option is missing or isn’t usable',
      7: 'Refused (publishing is off, the plan changed, the factory is halted or off), or the plan has blockers',
      8: 'No such work order'
    },
    details: PUBLISH_DETAILS,
    tier: 'admin',
    noAssistant: 'publishing is yours to run'
  }
]

export const FACTORY_COMMANDS: CommandSpec[] = [...FACTORY_CORE_COMMANDS, ...FACTORY_CONTROL_COMMANDS, ...FACTORY_RECORDS_COMMANDS, ...FACTORY_PUBLISHING_COMMANDS, ...FACTORY_RUNNER_COMMANDS, ...FACTORY_ADOPT_COMMANDS]
