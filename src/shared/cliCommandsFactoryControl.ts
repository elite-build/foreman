// `foreman factory …`, the controls (docs/research/software-factory-impl-2.md §6): answers, send-back, pause and resume,
// budgets, discard, new work orders, the kill switch and review notes. `cliCommandsFactory.ts` includes it; the table
// test is tests/cliFactoryControl.test.ts. Shared pieces come from `cliCommandsFactoryKit.ts`.
import type { CommandSpec } from './cliCommands'
import { APP_REF, FACTORY_OFF_NOTE, TARGET_REF } from './cliCommandsFactoryKit'

const ORDER_REF = { name: 'order', required: true, help: 'A work order as <app>/<n> (acme/2; `foreman factory status <app>` lists them)' }

const ANSWER_DETAILS = `Answers the questions Shape asked, while the app waits at its approval. --accept-recommended answers every question that has no answer with the recommendation shown next to it; --file takes a JSON object of question id to answer text ({ "Q1": "Yes, with a CSV export" }); each --set Q2=<text> answers one question, and wins over the other two. An unknown question id is refused and nothing is saved.
Answering changes what the approval covers, so the packet gets a new hash: read it again with \`foreman factory show <app> --packet\` before approving. The app can't be approved while a question has no answer.
${FACTORY_OFF_NOTE}`

const SEND_BACK_DETAILS = `A person's way of saying "not like this". An app waiting at its approval goes back to Shape, and a work order waiting at its approval back to Spec; a work order that is done is reopened at Build. The note is what the station is told when it runs again. Any other state is refused: use \`stop\` or \`pause\` to hold work that is going.
${FACTORY_OFF_NOTE}`

const PAUSE_DETAILS = `Pausing an app pauses its line while that is going, and otherwise its current work order; a station that is running is stopped and runs again after \`resume\`. What it spent until then is still counted. A line the Claude plan's usage limit paused resumes by itself when the limit resets, and needs \`resume\` only when the reset time isn't known.
\`resume\` starts what is paused, blocked or stopped (a blocked line starts its tries over). On an app it resumes the app line and its current work order, or every work order after the whole app was stopped. A discarded work order is taken back.
${FACTORY_OFF_NOTE}`

const BUDGET_DETAILS = `A budget only goes up. --turns is the limit in model calls (an app's, or one work order's); --usd is an app's limit in dollars when the factory uses an API key. A line that paused at the old limit stays paused: run \`foreman factory resume\` once you have raised it. If the target waits for approval, its packet carries the budget and gets a new hash, so read it again with \`foreman factory show <target> --packet\`.
${FACTORY_OFF_NOTE}`

const DISCARD_DETAILS = `A discarded work order no longer holds the line: the ones after it go on. A plain \`stop\` still holds it. --reopen-when records, in your words, what would make it worth doing again. \`foreman factory resume <order>\` takes it back. A work order that is done can't be discarded.
${FACTORY_OFF_NOTE}`

const ORDER_ADD_DETAILS = `Adds a work order to an app whose line is done (Shape, your approval and Setup have finished). The requirement is its provisional spec, one new scenario; the Spec station writes the real one, and you approve that before anything is built. Needs the repository's “Let agents start workspaces and queue messages” from an agent turn.
${FACTORY_OFF_NOTE}`

const HALT_DETAILS = `The kill switch. Every running station is stopped now, nothing new starts (at any station, on any app), and publishing is switched off for every app: \`unhalt\` doesn't switch it back on. Records and branches are kept, and what was running runs its station again after \`unhalt\`. It is kept across restarts of Foreman. Anyone may halt, an agent too; only you may \`unhalt\`.
${FACTORY_OFF_NOTE}`

const REVIEW_NOTE_DETAILS = `Records how many minutes you spent on a work order's pull request and whether you changed it, which the scorecard reads. Give --edited or --no-edits.
${FACTORY_OFF_NOTE}`

export const FACTORY_CONTROL_COMMANDS: CommandSpec[] = [
  {
    path: ['factory', 'answer'],
    group: 'work',
    summary: 'Answer the questions Shape asked an app',
    usage: 'foreman factory answer <app> (--accept-recommended | --file <answers.json>) [--set Q2=<text>]…',
    args: [APP_REF],
    options: {
      'accept-recommended': { type: 'boolean', help: 'Answer every question that has no answer with Shape’s recommendation' },
      file: { type: 'string', value: '<answers.json>', help: 'A JSON object of question id to answer text' },
      set: { type: 'string', multiple: true, value: '<id=text>', help: 'Answer one question (repeatable); it wins over the other two' }
    },
    examples: ['foreman factory answer acme --accept-recommended', 'foreman factory answer acme --accept-recommended --set Q2="Postgres, not SQLite"', 'foreman factory answer acme --file answers.json'],
    exitCodes: { 2: 'No answer given, an answer is empty or a question id is unknown', 7: 'The app isn’t waiting for approval', 8: 'No such app' },
    details: ANSWER_DETAILS,
    tier: 'act'
  },
  {
    path: ['factory', 'send-back'],
    group: 'work',
    summary: 'Send an app or work order waiting for approval back, or reopen a done work order',
    usage: 'foreman factory send-back <target> --note <text>',
    args: [TARGET_REF],
    options: { note: { type: 'string', value: '<text>', help: 'What should change; the station reads it' } },
    examples: ['foreman factory send-back acme --note "The plan wants an admin page; none of the orders has one"', 'foreman factory send-back acme/2 --note "The empty state is missing"'],
    exitCodes: { 2: 'No note', 7: 'Nothing of the target waits for approval, and it isn’t a done work order', 8: 'No such app or work order' },
    details: SEND_BACK_DETAILS,
    tier: 'act'
  },
  {
    path: ['factory', 'pause'],
    group: 'work',
    summary: 'Pause an app or a work order',
    usage: 'foreman factory pause <target>',
    args: [TARGET_REF],
    options: {},
    examples: ['foreman factory pause acme', 'foreman factory pause acme/2'],
    exitCodes: { 7: 'Nothing of it is going', 8: 'No such app or work order' },
    details: PAUSE_DETAILS,
    tier: 'act'
  },
  {
    path: ['factory', 'resume'],
    group: 'work',
    summary: 'Resume what is paused, blocked or stopped, or take a discarded work order back',
    usage: 'foreman factory resume <target>',
    args: [TARGET_REF],
    options: {},
    examples: ['foreman factory resume acme', 'foreman factory resume acme/2'],
    exitCodes: { 7: 'Nothing of it is paused, blocked or stopped', 8: 'No such app or work order' },
    details: PAUSE_DETAILS,
    tier: 'act'
  },
  {
    path: ['factory', 'budget'],
    group: 'work',
    summary: 'Raise an app’s or a work order’s budget',
    usage: 'foreman factory budget <target> (--turns <n> | --usd <n>)',
    args: [TARGET_REF],
    options: {
      turns: { type: 'string', value: '<n>', help: 'The new limit in model calls (subscription mode)' },
      usd: { type: 'string', value: '<n>', help: 'The new limit in dollars, for an app (API-key mode)' }
    },
    examples: ['foreman factory budget acme --turns 3000', 'foreman factory budget acme/2 --turns 600', 'foreman factory budget acme --usd 80'],
    exitCodes: { 2: 'Not a number, not above the current limit, both or neither of --turns and --usd', 8: 'No such app or work order' },
    details: BUDGET_DETAILS,
    tier: 'admin',
    noAssistant: 'a budget is yours to raise, at a terminal'
  },
  {
    path: ['factory', 'discard'],
    group: 'work',
    summary: 'Take a work order off the line so the others go on',
    usage: 'foreman factory discard <order> --reopen-when <text>',
    args: [ORDER_REF],
    options: { 'reopen-when': { type: 'string', value: '<text>', help: 'What would make it worth doing again' } },
    examples: ['foreman factory discard acme/3 --reopen-when "When the payments provider is chosen"'],
    exitCodes: { 2: 'No --reopen-when, or the target isn’t a work order', 7: 'Already discarded, or done', 8: 'No such work order' },
    details: DISCARD_DETAILS,
    tier: 'act'
  },
  {
    path: ['factory', 'order', 'add'],
    group: 'work',
    summary: 'Add a work order to an app from a requirement',
    usage: 'foreman factory order add <app> "<requirement>"',
    args: [APP_REF, { name: 'requirement', required: true, rest: true, help: 'What the work order should build, in your words' }],
    options: {},
    examples: ['foreman factory order add acme "Let a signed-in user export their data as CSV"'],
    exitCodes: { 2: 'No requirement, or it is too long', 7: 'The app’s line isn’t done yet, the factory is off, or an agent called it without the repository’s opt-in', 8: 'No such app' },
    details: ORDER_ADD_DETAILS,
    tier: 'act'
  },
  {
    path: ['factory', 'halt'],
    group: 'work',
    summary: 'Stop the whole factory now: the kill switch',
    usage: 'foreman factory halt [--reason <text>]',
    args: [],
    options: { reason: { type: 'string', value: '<text>', help: 'Why, for the record and for what waits on it' } },
    examples: ['foreman factory halt --reason "Checking the bill"'],
    exitCodes: { 7: 'The factory is off' },
    details: HALT_DETAILS,
    tier: 'act'
  },
  {
    path: ['factory', 'unhalt'],
    group: 'work',
    summary: 'Let the factory go on after a halt',
    usage: 'foreman factory unhalt',
    args: [],
    options: {},
    examples: ['foreman factory unhalt'],
    exitCodes: { 7: 'The factory is off' },
    details: `What waited goes on; publishing stays off until you switch it on for each app. ${FACTORY_OFF_NOTE}`,
    tier: 'admin',
    noAssistant: 'letting the factory go on is yours to do, at a terminal'
  },
  {
    path: ['factory', 'review-note'],
    group: 'work',
    summary: 'Record the time you spent reviewing a work order’s pull request',
    usage: 'foreman factory review-note <order> --minutes <n> (--edited | --no-edits)',
    args: [ORDER_REF],
    options: {
      minutes: { type: 'string', value: '<n>', help: 'Whole minutes you spent on it' },
      edited: { type: 'boolean', help: 'You changed the pull request before accepting it' },
      'no-edits': { type: 'boolean', help: 'You accepted it as it was' }
    },
    examples: ['foreman factory review-note acme/1 --minutes 12 --no-edits', 'foreman factory review-note acme/2 --minutes 45 --edited'],
    exitCodes: { 2: 'No minutes, not a whole number, or neither or both of --edited and --no-edits', 8: 'No such work order' },
    details: REVIEW_NOTE_DETAILS,
    tier: 'admin',
    noAssistant: 'the review time is yours to report'
  }
]
