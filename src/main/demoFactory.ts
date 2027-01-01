// Dev-only demo (main/demo.ts), the `factory` part (shared/scenarios.ts): the software factory's apps and work orders in
// every state, for screenshots of the real `foreman factory`. Acme Reports has five work orders, a git repository and a
// finished first order that `foreman factory publish --dry-run` plans in full; Tiny Habits waits for its approval.
//
// Nothing is written to a row directly. A FactoryService of the seed's own runs the line with scripted stations (the
// same `apply` and `lineStep` a real run goes through, with the append-only events the rows fold back from), a clock
// that walks the story through three days, and the person's approvals given as the CLI gives them. One thing a real
// line can't do is work two orders at once: it holds the later ones while an earlier one waits. So Acme's third and
// fourth orders are stepped through `apply` directly, in the same events, once the first two are where the line leaves them.
//
// The demo itself never moves them: the line is frozen there (FactoryHost.frozen), the doctor answers with a recording
// (FactorySandbox's `demo`) and no Docker command or egress proxy starts (core.demoMode, set by index.ts).
import type { RepoProfile } from '../shared/factoryRepoProfile'
import { REPO_GUARDS_ARTIFACT, REPO_PROFILE_PATH, detectedGuards, repoProfileToml } from '../shared/factoryRepoProfile'
import { redId, type BaselineReport } from '../shared/factoryBaseline'
import { profileFingerprint } from './factoryStations/profile'
import path from 'node:path'
import { appPhase, baselineSetting, type FactoryApp, type FactoryOrder, type FactoryQuestion, type LineEvent, type OrderSpec } from '../shared/factory'
import type { ForemanDb } from './db'
import { FactoryService, sha256Hex, usageLimitReason, type StationEvidence, type StationResult, type StationRunners } from './factory'
import { publishingKey } from './factoryPublishing'
import { appGitDir, createAppGit } from './factoryStations/appGit'
import { gitOut } from './git'
import type { OrganizationSeed } from './screensOrganization'

/** The folder the demo keeps its factory apps in, beside its repositories. */
export const demoFactoryRoot = (seed: Pick<OrganizationSeed, 'repos'>): string => path.join(path.dirname(seed.repos), 'factory')

export const ACME_NAME = 'acme-reports'
export const TINY_NAME = 'tiny-habits'
/** An Electron app past Setup, with a work order paused for the plan's usage limit. */
export const LEDGER_NAME = 'ledger-desk'
/** An API app whose Shape has asked questions nobody has answered. */
export const SHELF_NAME = 'shelf-api'
/** The app's budget, in turns (model calls) on the owner's Claude subscription: a little under what five work orders take, so work order 4 meets it. */
export const ACME_TURN_LIMIT = 400
// An adopted repository (docs/research/software-factory-adopt.md): Foreman itself, never fetched or run in the demo.
export const FOREMAN_NAME = 'foreman'
// Two more adopted repositories, stopped where the owner is needed: one at its profile, with two guards left open, and one
// held by its Baseline.
export const PROMPT_KIT_NAME = 'prompt-kit'
export const FIELD_NOTES_NAME = 'field-notes'

const n = (id: string, text: string) => ({ id, kind: 'new' as const, text })
const k = (id: string, text: string) => ({ id, kind: 'keep' as const, text })

const ACME_ORDERS: OrderSpec[] = [
  {
    title: 'Export a report as CSV',
    scenarios: [
      n('S1', 'Choosing Export CSV on a report downloads a file named after the report and the date, such as sales-by-region-2026-12-20.csv.'),
      n('S2', 'The first row holds the column names, in the order the report shows them on screen.'),
      n('S3', 'A report of 50,000 rows exports without freezing the page, and the file has every row.'),
      n('S4', 'A value that holds a comma, a quote or a line break is quoted, so a spreadsheet reads it as one cell.'),
      k('S5', 'Viewing a report on screen looks and works as it did before.')
    ]
  },
  {
    title: 'Filter reports by date',
    scenarios: [
      n('S1', 'A report has From and To date fields; setting them shows only the rows inside that range, both days included.'),
      n('S2', 'A range with no rows says “No rows between these dates” instead of an empty table.'),
      n('S3', 'The range is kept in the address, so reloading the page or sending the link shows the same rows.'),
      k('S4', 'With no dates set, a report shows every row.')
    ]
  },
  {
    title: 'Rate-limit the login form',
    scenarios: [
      n('S1', 'The fifth wrong password for one account in a minute locks that account’s sign-in for five minutes.'),
      n('S2', 'While it is locked, even the right password is refused, and the page says how many minutes are left.'),
      n('S3', 'Another account on the same computer is not locked.'),
      k('S4', 'The right password signs a person in as before when they have not failed five times.')
    ]
  },
  {
    title: 'Bulk delete with undo',
    scenarios: [
      n('S1', 'Selecting several reports and choosing Delete removes them from the list at once.'),
      n('S2', 'A bar at the bottom offers Undo for ten seconds, and choosing it brings every one of them back, in place.'),
      n('S3', 'After ten seconds the reports are gone for good and the bar disappears.'),
      k('S4', 'Deleting a single report works as it did before.')
    ]
  },
  {
    title: 'Dark mode for the print view',
    scenarios: [
      n('S1', 'Printing a report while the screen is in dark mode prints dark text on a white page.'),
      n('S2', 'The print preview shows a light page whatever the screen’s theme.'),
      k('S3', 'The print layout’s page breaks stay where they were.')
    ]
  }
]

const TINY_ORDERS: OrderSpec[] = [
  {
    title: 'Add a habit',
    scenarios: [
      n('S1', 'A person types a habit’s name and presses Add, and it appears at the top of today’s list.'),
      n('S2', 'An empty or duplicate name is refused with a message beside the field.'),
      n('S3', 'Habits are still there after the page is closed and opened again.')
    ]
  },
  {
    title: 'Tick a habit off for today',
    scenarios: [
      n('S1', 'Choosing a habit’s checkbox marks it done for today and moves it to the bottom of the list.'),
      n('S2', 'Choosing it again undoes the tick.'),
      k('S3', 'Adding a habit still works.')
    ]
  },
  {
    title: 'See a streak',
    scenarios: [
      n('S1', 'Each habit shows how many days in a row it has been done, counting today only once it is ticked.'),
      n('S2', 'Missing a day starts the count again from zero.')
    ]
  },
  {
    title: 'Pause a habit on holiday',
    scenarios: [
      n('S1', 'A paused habit leaves today’s list and keeps its streak for up to fourteen days.'),
      n('S2', 'Resuming it puts it back in the list with its streak as it was.')
    ]
  }
]

const ACME_PLAN = `# Acme Reports

A small web app that lets the finance team at Acme look at the weekly reports the billing service produces, without asking
an engineer to run a query.

## Who it is for

Finance analysts and account managers. They are comfortable with spreadsheets, not with a command line. About forty people,
all signed in with their Acme address.

## What it must do

1. Show the list of reports, newest first, and open one as a table.
2. Let a person export what they see as a CSV file for a spreadsheet.
3. Let a person narrow a report to a range of dates.
4. Keep the sign-in form safe from guessing: lock it after repeated wrong passwords.
5. Let a person delete several reports at once, with a way to take it back.
6. Print a report cleanly, whatever theme the screen is in.

## Not in the first version

- Editing a report’s numbers.
- Charts. A table is enough.
- Anything for phones.

## How it should be built

A web app: a small Node server and plain pages, no front-end framework. Reports come from the billing service’s JSON export,
read from a folder; there is no database of its own yet. It runs on one computer behind the company’s sign-in.

## How we will know it works

A person can open last week’s sales report, narrow it to Monday to Wednesday, export it, and open the file in a spreadsheet
with the right columns and the right rows. Nothing in the app takes more than two seconds to answer on the biggest report
(about 50,000 rows).
`

const TINY_PLAN = `# Tiny Habits

A very small web app for building a habit one day at a time: a list for today, a tick, and a streak.

## Who it is for

One person, on their own computer. No accounts, nothing shared.

## What it must do

- Add a habit by name.
- Tick a habit off for today, and take the tick back.
- Show how many days in a row each habit has been done.
- Pause a habit for a holiday without losing its streak.

## Not in the first version

Reminders, sync between devices, sharing, charts.

## How it should be built

A web page that keeps its data in the browser. It needs no server of its own beyond one that hands out the page.

## How we will know it works

Add three habits, tick two, close the browser, open it again the next morning: the two ticks are gone, the streaks say 1,
and the third habit is first in the list.
`

const LEDGER_ORDERS: OrderSpec[] = [
  {
    title: 'Record a sale or an expense',
    scenarios: [
      n('S1', 'A person enters a date, an amount and a note, presses Save, and the entry appears at the top of the day’s list.'),
      n('S2', 'An entry without an amount is refused with a message beside the field.'),
      n('S3', 'Entries are still there after the app is closed and opened again.')
    ]
  },
  {
    title: 'See the day’s total',
    scenarios: [n('S1', 'The day’s total shows sales, expenses and what is left, and changes as entries are added.'), n('S2', 'A day with no entries shows zero, not a blank.'), k('S3', 'Recording an entry still works.')]
  }
]
const LEDGER_PLAN = `# Ledger Desk

A desktop bookkeeping program for one shop owner on a Windows PC: record sales and expenses, see the day's total.

## Not in the first version

Invoices, tax, several users, syncing between computers.
`
const LEDGER_QUESTIONS: FactoryQuestion[] = [
  { id: 'Q1', text: 'Where is the data kept?', recommended: 'In a file on this computer, with a Back up button' },
  { id: 'Q2', text: 'Which currency and tax?', recommended: 'One currency, no tax maths in the first version' }
]
const SHELF_ORDERS: OrderSpec[] = [
  {
    title: 'List the books on a shelf',
    scenarios: [n('S1', 'GET /shelves/{id}/books answers with the books on that shelf, newest first.'), n('S2', 'An unknown shelf answers 404 with a message.'), k('S3', 'GET /health still answers ok.')]
  },
  {
    title: 'Add a book to a shelf',
    scenarios: [n('S1', 'POST /shelves/{id}/books with a title adds it and answers 201 with the new book.'), n('S2', 'A missing title answers 400 and adds nothing.')]
  }
]
const SHELF_PLAN = `# Shelf API

A small HTTP service that keeps lists of books on shelves, for a reading app to call.
`
const SHELF_QUESTIONS: FactoryQuestion[] = [
  { id: 'Q1', text: 'Who may call it?', recommended: 'Only the reading app, with one shared key' },
  { id: 'Q2', text: 'Where is the data kept?', recommended: 'In a Postgres database the service owns' },
  { id: 'Q3', text: 'How are books identified?', recommended: 'By a generated id; the title is not unique' }
]

/** What Shape records for an app: its files (on disk and, by hash, in the packet), questions and where the plan's headings went. */
function shapeOf(app: FactoryApp, orders: OrderSpec[], target: string, questions: FactoryQuestion[], what: string): { files: Record<string, string>; result: StationResult } {
  const files: Record<string, string> = {
    'factory/spec.md': specFile(app.name, what, orders, 'Everything the plan lists as not in the first version.'),
    'factory/features.md': featuresFile(orders),
    'factory/target.md': targetFile.replace('**web** (profile web, version 1)', `**${target}**`),
    'factory/changes.md': changesFile(['Added a “keep” scenario to each work order, so what already works is checked to still work.', ...questions.map((q) => `Gap: ${q.text} Recommended answer: ${q.recommended}.`)], 'about 800 to 900 turns')
  }
  const hash = (name: string) => sha256Hex(files[`factory/${name}.md`])
  return {
    files,
    result: {
      outcome: 'pass',
      target,
      orders,
      artifacts: Object.entries(files).map(([name, text]) => ({ name, text })),
      app: {
        shape: {
          files: { spec: hash('spec'), features: hash('features'), target: hash('target'), changes: hash('changes') },
          questions,
          estimate: { turns: 900 },
          planCoverage: [
            { heading: 'Not in the first version', where: 'spec' },
            { heading: 'How it should be built', where: 'changes' },
            { heading: 'How we will know it works', where: 'missing' }
          ]
        }
      }
    }
  }
}

const specFile = (title: string, who: string, orders: OrderSpec[], out: string) => `# ${title}: product spec

## Who it is for

${who}

## The first version

${orders.map((o, i) => `${i + 1}. ${o.title}`).join('\n')}

## Left out on purpose

${out}
`

const featuresFile = (orders: OrderSpec[]) =>
  `# Work orders\n\n${orders
    .map((o, i) => `## ${i + 1}. ${o.title}\n\n${o.scenarios.map((s) => `- ${s.id} (${s.kind}) ${s.text}`).join('\n')}\n`)
    .join('\n')}`

const targetFile = `# Target

Recommended: **web** (profile web, version 1).

Why: the plan asks for pages a person opens in a browser, with no phone app and no accounts beyond the company sign-in.

Needs: Node 22 and a browser to try it in. No accounts or services outside this computer.
`

const changesFile = (what: string[], turns = 'about 300 to 400 turns') => `# What Shape changed

${what.map((w) => `- ${w}`).join('\n')}

## Cost estimate

About ${turns} (model calls) across all the work orders, within the limit set for this app.
`

const ACME_STARTER: Record<string, string> = {
  'package.json': '{\n  "name": "acme-reports",\n  "private": true,\n  "type": "module",\n  "scripts": { "start": "node src/server.js", "test": "node --test" }\n}\n',
  '.gitignore': 'node_modules/\n',
  'README.md': '# Acme Reports\n\nThe finance team’s weekly reports, in a browser. `npm start`, then open http://localhost:3000.\n',
  'src/reports.js': "import { readdirSync, readFileSync } from 'node:fs'\n\nexport function listReports(dir) {\n  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().reverse()\n}\n\nexport function readReport(dir, name) {\n  return JSON.parse(readFileSync(`${dir}/${name}`, 'utf8'))\n}\n",
  'src/server.js': "import { createServer } from 'node:http'\nimport { listReports, readReport } from './reports.js'\n\nconst dir = process.env.REPORTS_DIR ?? 'reports'\n\ncreateServer((req, res) => {\n  const url = new URL(req.url, 'http://localhost')\n  if (url.pathname === '/api/reports') return res.end(JSON.stringify(listReports(dir)))\n  if (url.pathname.startsWith('/api/reports/')) return res.end(JSON.stringify(readReport(dir, url.pathname.slice(13))))\n  res.statusCode = 404\n  res.end('Not found')\n}).listen(3000)\n",
  'public/index.html': '<!doctype html>\n<title>Acme Reports</title>\n<h1>Reports</h1>\n<ul id="reports"></ul>\n<script type="module" src="app.js"></script>\n'
}

const CSV_JS = `/** One cell as a spreadsheet reads it: quoted when it holds a comma, a quote or a line break. */
export function cell(value) {
  const text = String(value ?? '')
  return /[",\\r\\n]/.test(text) ? \`"\${text.replaceAll('"', '""')}"\` : text
}

/** A report's columns and rows as CSV, the column names first. */
export function toCsv(columns, rows) {
  return [columns, ...rows.map((row) => columns.map((c) => row[c]))].map((line) => line.map(cell).join(',')).join('\\r\\n') + '\\r\\n'
}
`
const CSV_TEST = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toCsv } from '../src/csv.js'

test('the first row names the columns, in order', () => {
  assert.equal(toCsv(['region', 'total'], [{ region: 'North', total: 12 }]).split('\\r\\n')[0], 'region,total')
})

test('a comma, a quote or a line break is quoted', () => {
  assert.equal(toCsv(['note'], [{ note: 'a, "b"\\nc' }]), 'note\\r\\n"a, ""b""\\nc"\\r\\n')
})
`
const SERVER_WITH_CSV = ACME_STARTER['src/server.js'].replace("import { listReports, readReport } from './reports.js'", "import { listReports, readReport } from './reports.js'\nimport { toCsv } from './csv.js'").replace(
  "  res.statusCode = 404",
  "  if (url.pathname.endsWith('.csv')) {\n    const report = readReport(dir, url.pathname.slice(13).replace(/\\.csv$/, '.json'))\n    res.setHeader('content-type', 'text/csv')\n    return res.end(toCsv(report.columns, report.rows))\n  }\n  res.statusCode = 404"
)
const BULK_JS = `/** Deletes reports but keeps them for ten seconds, so Undo can bring every one back in place. */
export function bulkDelete(list, names, now = Date.now()) {
  const gone = list.filter((r) => names.includes(r.name)).map((r) => ({ ...r, index: list.indexOf(r) }))
  return { list: list.filter((r) => !names.includes(r.name)), undo: { gone, until: now + 10_000 } }
}

export function undo(list, undo, now = Date.now()) {
  if (now > undo.until) return list
  const back = [...list]
  for (const { index, ...r } of undo.gone) back.splice(index, 0, r)
  return back
}
`

/** The evidence Verify recorded for the first order: five scenarios, one only partly checked. */
const verifyEvidence = (commit: string): StationEvidence => ({
  results: [
    { id: 'S1', outcome: 'passed', commit, variations: { total: 1, passed: 1 }, detail: 'Exported sales-by-region; the file is named sales-by-region-2026-12-20.csv.' },
    { id: 'S2', outcome: 'passed', commit, variations: { total: 1, passed: 1 }, detail: 'The header row matches the on-screen columns in order, on three reports.' },
    { id: 'S3', outcome: 'partly', commit, variations: { total: 1, passed: 1 }, size: { asked: '50,000 rows', tested: '10,000 rows' }, detail: 'Checked with 10,000 of the 50,000 rows the scenario asks for: it took 1.4 s and the page stayed responsive. The full size was not tried.' },
    { id: 'S4', outcome: 'passed', commit, variations: { total: 1, passed: 1 }, detail: 'Cells with a comma, a quote and a line break read back as single cells.' },
    { id: 'S5', outcome: 'passed', commit, variations: { total: 1, passed: 1 }, detail: 'The on-screen table renders the same as before the change.' }
  ],
  howToTry: 'Run `npm start`, open http://localhost:3000, open the sales-by-region report and choose Export CSV. Open the downloaded file in a spreadsheet.',
  notVerified: ['Exports above 10,000 rows (S3 was checked at 10,000, not 50,000).', 'Opening the file in Excel or Numbers: it was read back with a CSV parser only.']
})
const reviewEvidence: StationEvidence = {
  findings: [{ severity: 'low', text: 'The export builds the whole file in memory before sending it; streaming it would handle very large reports with less memory.' }]
}

const ACME_FILES = (spec: string): Record<string, string> => ({
  'factory/spec.md': spec,
  'factory/features.md': featuresFile(ACME_ORDERS),
  'factory/target.md': targetFile,
  'factory/changes.md': changesFile([
    'Split “delete several reports” from “undo” so each is a scenario that can be checked on its own (work order 4).',
    'Added a “keep” scenario to each work order, so what already works is checked to still work.',
    'Gap: the plan did not say how long Undo lasts. Recommended answer: ten seconds.',
    'Risk: the biggest report has about 50,000 rows; exports and filters are checked at that size where they can be.'
  ])
})

const FOREMAN_PROFILE: RepoProfile = {
  version: 1,
  repo: { base: 'main' },
  runner: { default: 'host' },
  env: { CI: '1', FOREMAN_DATA_DIR: '{scratch}/foreman-data' },
  install: { commands: ['npm ci --ignore-scripts', 'npm rebuild node-pty'], cache: ['package-lock.json'], timeout_minutes: 15 },
  checks: [
    { name: 'typecheck', command: 'npm run typecheck', timeout_minutes: 10 },
    { name: 'check:ui', command: 'npm run check:ui', timeout_minutes: 10 },
    { name: 'build', command: 'npm run build', timeout_minutes: 10 }
  ],
  tests: { runner: 'vitest', all: 'npx vitest run --reporter=json', all_timeout_minutes: 45, affected: 'npx vitest related --run --reporter=json {files}', timeout_minutes: 15, files: 'npx vitest run --reporter=json {files}' },
  acceptance: { mode: 'in-repo', dir: 'tests/factory', withheld_dir: 'tests/factory-withheld', command: 'npx vitest run --reporter=json {files}', timeout_minutes: 10, style: ['Assert by role and accessible name.'], examples: ['tests/promptTemplates.test.ts'] },
  protected: { never: ['.github/**', 'AGENTS.md', 'package-lock.json', 'src/renderer/src/ui/**', 'src/shared/phoneContract.ts'], with_approval: ['src/main/db.ts', 'tests/**'], package_json: ['scripts'] },
  review: { checklist: ['Every new string is in all eight locales.'], sensitive: ['src/main/cli/policy.ts'] },
  guides: { files: ['AGENTS.md'] }
}

const GUARDED_FILES = ['.github/workflows/ci.yml', 'AGENTS.md', 'package-lock.json', 'src/main/db.ts', 'src/renderer/src/ui/index.ts', 'src/shared/phoneContract.ts']
const FOREMAN_FLAKY = { file: 'tests/terminalResize.test.ts', name: 'keeps the cursor' }
const FIELD_NOTES_RED = { file: 'tests/sync.test.ts', name: 'keeps a note written offline' }
const baselineReport = (at: string, red: BaselineReport['red'], flaky: BaselineReport['flaky']): BaselineReport => ({
  commit: '8d4a2c91f0b73e5a6c14d9027bfe85a1c3406e72',
  lock: '',
  profile: profileFingerprint(FOREMAN_PROFILE),
  at,
  checks: FOREMAN_CHECKS,
  red,
  flaky,
  installMs: 221_000,
  suiteMs: 840_000,
  environment: 'Windows 11, Node 24.4, 16 cores'
})

const FOREMAN_ORDERS: OrderSpec[] = [
  { title: 'Save a prompt with a title and tags', scenarios: [n('S1', 'Saving a prompt with the tags “review, docs” shows both as tags in the picker'), n('S2', 'Searching the picker for a tag finds the prompts that have it'), k('S3', 'A prompt saved before tags existed still inserts its text')], paths: ['src/shared/types.ts', 'src/renderer/src/components/TemplatePicker.tsx', 'src/shared/i18n/en.ts'], releaseNote: ['Added: Tags on saved prompts.'] },
  { title: 'Filter the prompt picker by tag', scenarios: [n('S1', 'Choosing a tag shows only the prompts that have it')], paths: ['src/renderer/src/components/TemplatePicker.tsx'], dependsOn: [1] },
  { title: 'Count how often each prompt is used', scenarios: [n('S1', 'A prompt inserted twice shows “Used 2 times”')], paths: ['src/shared/types.ts'] },
  { title: 'Export saved prompts as a file', scenarios: [n('S1', 'Export writes every saved prompt to a JSON file')], paths: ['src/main/**'] }
]

const FOREMAN_REQUEST = 'Save a prompt with a title and tags. Filter the prompt picker by tag. Count how often each prompt is used. Export saved prompts as a file.\n'
const FOREMAN_CHECKS = [['typecheck', 74_000], ['check:ui', 141_000], ['build', 66_000]].map(([name, ms]) => ({ name: name as string, outcome: 'passed' as const, ms: ms as number }))
const FOREMAN_COMMITS = ['3f9c1a7e0b2d48c6915a7e3d0c4b8f12a6d5e901', 'b71e04d2c9a85f3360d1e8a4f7c2905b13ae6d48']

/** Verify's record for an adopted order: the hidden tests, the checks, the tests that import the change and the scope flags. */
const repoEvidence = (commit: string, ids: readonly string[]): StationEvidence => ({
  results: ids.map((id) => ({ id, outcome: 'passed' as const, commit, variations: { total: 2, passed: 2 } })),
  checks: FOREMAN_CHECKS,
  affected: { files: 212, flaky: ['tests/terminalResize.test.ts > keeps the cursor'], quarantined: [] },
  scope: { outside: ['src/main/gitBackup.ts'], sensitive: [], changedTests: [] },
  secrets: { commits: 2, scanner: 'gitleaks' },
  howToTry: `Check out ${commit.slice(0, 12)}, run \`npm ci --ignore-scripts\`, then try it as the repository’s guides say.`,
  notVerified: ['The app itself and its screens were not run.', 'The full test suite: the repository’s CI runs it on the pull request.']
})

type ApplyFn = (appId: string, orderId: string | undefined, event: LineEvent<string>, options?: { data?: Record<string, unknown>; patch?: Partial<FactoryOrder> }) => void

/**
 * Seeds the factory's apps (see the file's comment). The seed's own FactoryService runs on the demo database with a
 * clock that walks forward through the story; it is never the running app's.
 */
export async function seedFactory(seed: OrganizationSeed): Promise<void> {
  const { store, minutesAgo, writeFiles, commitAll } = seed
  const db = store.db as ForemanDb
  const root = demoFactoryRoot(seed)
  const acme = path.join(root, ACME_NAME)
  const tiny = path.join(root, TINY_NAME)
  const acmePlan = path.join(acme, 'plan.md')
  const tinyPlan = path.join(tiny, 'plan.md')
  await writeFiles(acme, { 'plan.md': ACME_PLAN })
  await writeFiles(tiny, { 'plan.md': TINY_PLAN })

  // The story's clock: each call to now() is twenty seconds on, and `jump` moves it to a time in the past.
  let t = Date.parse(minutesAgo(4400))
  const jump = (minutes: number) => void (t = Math.max(t, Date.parse(minutesAgo(minutes))))
  const git = (...args: string[]) => gitOut(acme, args)

  let verified = ''
  const stations: StationRunners = {
    app: {
      copy: async () => ({ outcome: 'pass', note: 'Fetched main and checked the tree: no links, submodules or secrets.' }),
      profile: async ({ app }) => ({
        outcome: 'pass',
        note: 'Read .foreman/factory.toml from the base commit.',
        artifacts:
          app.name === PROMPT_KIT_NAME
            ? [
                { name: REPO_GUARDS_ARTIFACT, text: JSON.stringify(detectedGuards(FOREMAN_PROFILE, GUARDED_FILES)) },
                { name: REPO_PROFILE_PATH, text: repoProfileToml({ ...FOREMAN_PROFILE, protected: { ...FOREMAN_PROFILE.protected, never: FOREMAN_PROFILE.protected.never.filter((g) => !g.startsWith('src/')) } }) }
              ]
            : [{ name: REPO_PROFILE_PATH, text: repoProfileToml(FOREMAN_PROFILE) }]
      }),
      baseline: async ({ app }) =>
        app.name === FIELD_NOTES_NAME
          ? { outcome: 'hold', reason: `Main is not green: 1 red on main: ${redId(FIELD_NOTES_RED)}.`, reopenWhen: 'main passes, or you set the red tests aside' }
          : { outcome: 'pass', note: 'Baseline of 8d4a2c91f0b7: Main is green. flaky: 1; set aside: 0.', evidence: { checks: FOREMAN_CHECKS, flaky: [redId(FOREMAN_FLAKY)], quarantined: [] } },
      shape: async ({ app }) => {
        if (app.name === FOREMAN_NAME) {
          const made = shapeOf(app, FOREMAN_ORDERS, '', [], 'Extends the saved prompt templates that are already there.')
          return made.result.outcome === 'pass' ? { outcome: 'pass', orders: FOREMAN_ORDERS, app: made.result.app } : made.result
        }
        if (app.name === LEDGER_NAME || app.name === SHELF_NAME) {
          const ledgerApp = app.name === LEDGER_NAME
          jump(ledgerApp ? 28 : 9)
          const made = shapeOf(app, ledgerApp ? LEDGER_ORDERS : SHELF_ORDERS, ledgerApp ? 'electron' : 'api', ledgerApp ? LEDGER_QUESTIONS : SHELF_QUESTIONS, ledgerApp ? 'One shop owner on a Windows PC.' : 'A reading app that calls it over HTTP.')
          await writeFiles(app.folder, made.files)
          return made.result
        }
        const acmeApp = app.name === ACME_NAME
        jump(acmeApp ? 4395 : 35)
        const orders = acmeApp ? ACME_ORDERS : TINY_ORDERS
        const files = acmeApp
          ? ACME_FILES(specFile('Acme Reports', 'Finance analysts and account managers, about forty people, signed in with their Acme address.', orders, 'Editing a report’s numbers, charts and anything for phones.'))
          : {
              'factory/spec.md': specFile('Tiny Habits', 'One person on their own computer: no accounts, nothing shared.', orders, 'Reminders, sync between devices, sharing and charts.'),
              'factory/features.md': featuresFile(orders),
              'factory/target.md': targetFile,
              'factory/changes.md': changesFile(['Split “pause a habit” out of “tick a habit off” so a holiday does not break a streak.', 'Gap: the plan did not say how long a pause may last. Recommended answer: fourteen days.'], 'about 150 to 250 turns')
            }
        await writeFiles(app.folder, files)
        // What Shape records of those files, so the App tab shows them with the app's approval.
        const hash = (name: string) => sha256Hex(files[`factory/${name}.md`])
        const shape = { files: { spec: hash('spec'), features: hash('features'), target: hash('target'), changes: hash('changes') }, questions: [], planCoverage: [] }
        return { outcome: 'pass', target: 'web', orders, app: { shape } }
      },
      setup: async ({ app }) => {
        if (app.name === LEDGER_NAME) {
          // No git repository is made for the demo's Electron app: Setup's record is what the page shows.
          jump(24)
          const ms = [11_000, 6_000, 9_000, 38_000, 14_000]
          const names = ['types', 'lint', 'unit', 'build', 'app starts']
          return { outcome: 'pass', app: { setup: { commit: '5e0b1d7c3a94f6082be1d5a7c04e9f3162ab8d70', checks: names.map((name, i) => ({ name, outcome: 'passed' as const, ms: ms[i] })) } } }
        }
        // Acme only: Tiny Habits never gets this far. A real local repository, local git only, never a remote.
        jump(4330)
        await gitOut(app.folder, ['init', '-q', '-b', 'main'])
        await writeFiles(app.folder, ACME_STARTER)
        await commitAll(app.folder, 'Starter commit from the web profile', 4320)
        return { outcome: 'pass' }
      }
    },
    order: {
      spec: async ({ app, order }) => {
        if (app.name === FOREMAN_NAME) return { outcome: 'pass' }
        jump(order?.seq === 1 ? 4300 : 2000)
        return { outcome: 'pass' }
      },
      tests: async () => ({ outcome: 'pass', note: 'Wrote five acceptance tests: the four new scenarios fail as they should, the keep scenario passes.' }),
      build: async ({ app }) => {
        if (app.name === FOREMAN_NAME) return { outcome: 'pass' }
        jump(3900)
        await writeFiles(acme, { 'src/csv.js': CSV_JS, 'test/csv.test.js': CSV_TEST, 'src/server.js': SERVER_WITH_CSV })
        await commitAll(acme, 'Export a report as CSV', 3800)
        return { outcome: 'pass' }
      },
      verify: async ({ app, order }) => {
        if (app.name === FOREMAN_NAME) return { outcome: 'pass', commit: FOREMAN_COMMITS[0], evidence: repoEvidence(FOREMAN_COMMITS[0], order!.spec.scenarios.map((s) => s.id)) }
        jump(3780)
        verified = await git('rev-parse', 'HEAD')
        return { outcome: 'pass', commit: verified, evidence: verifyEvidence(verified) }
      },
      review: async ({ app }) => {
        if (app.name === FOREMAN_NAME) return { outcome: 'pass', commit: FOREMAN_COMMITS[0], evidence: { findings: [{ severity: 'low', text: 'The tag field accepts the same tag twice; it is shown once.' }] } }
        jump(3700)
        return { outcome: 'pass', commit: verified, evidence: reviewEvidence }
      },
      'pull-request': async () => ({ outcome: 'pass', note: 'Not published: nothing leaves this computer in this version.' })
    }
  }
  // The owner chose their Claude subscription: budgets are turns (model calls), never dollars.
  const service = new FactoryService({ db: () => db, enabled: () => true, now: () => (t += 20_000), stations, budgetMode: () => 'subscription' })
  const apply = (service as unknown as { apply: ApplyFn }).apply.bind(service)
  const approve = async (app: FactoryApp, order?: FactoryOrder) => {
    const hash = order ? service.orderPacket(order.id).hash : service.appPacket(app.id).hash
    await service.approve({ appId: app.id, ...(order ? { orderId: order.id } : {}) }, hash.slice(0, 12))
  }
  const settle = (app: FactoryApp) => service.idle(app.id)

  // ---- Acme Reports ----
  t = Date.parse(minutesAgo(4400))
  const first = await service.create({ folder: acme, plan: acmePlan, target: 'web', turnLimit: ACME_TURN_LIMIT })
  await settle(first)
  jump(4380)
  await approve(first)
  await settle(first)
  const orderOf = (seq: number): FactoryOrder => service.orders(first.id).find((o) => o.seq === seq)!
  // Work order 1 goes all the way: approved, built, verified, reviewed, done.
  jump(4200)
  await approve(first, orderOf(1))
  await settle(first)
  // Work order 2 is now the line's current order and waits at Approve; the line stops there. Work orders 3 and 4 were
  // worked on meanwhile (a line holds them behind 2, so they are stepped by hand through the same events).
  const go = (seq: number, event: LineEvent<string>, options?: Parameters<ApplyFn>[3]) => apply(first.id, orderOf(seq).id, event, options)
  const toApprove = async (seq: number) => {
    go(seq, { kind: 'start' })
    go(seq, { kind: 'station-start', station: 'spec' })
    go(seq, { kind: 'pass', station: 'spec', packet: service.orderPacket(orderOf(seq).id).hash })
    await approve(first, orderOf(seq))
    await settle(first)
  }

  // Work order 3: Build failed three times.
  jump(1500)
  await toApprove(3)
  go(3, { kind: 'station-start', station: 'tests' })
  go(3, { kind: 'pass', station: 'tests' })
  const buildTries = [
    { reason: 'The acceptance tests failed: S2 (a locked account still accepted its right password) and S3 (the message gave no minutes left).' },
    { reason: 'The acceptance tests failed: S2 still passed a locked account through after the lock was moved into the session.' },
    { reason: 'Build could not get the acceptance tests to pass in 3 tries. The last run failed S2: a locked account still accepted its right password, because the count is kept per process and the test starts a second one.' }
  ]
  for (const attempt of buildTries) {
    go(3, { kind: 'station-start', station: 'build' })
    go(3, { kind: 'fail', station: 'build', reason: attempt.reason })
  }

  // Work order 4: built and verified, then paused at Review: the app’s spending limit was reached.
  jump(600)
  await toApprove(4)
  go(4, { kind: 'station-start', station: 'tests' })
  go(4, { kind: 'pass', station: 'tests' })
  go(4, { kind: 'station-start', station: 'build' })
  await writeFiles(acme, { 'src/bulkDelete.js': BULK_JS })
  await commitAll(acme, 'Bulk delete with undo', 540)
  go(4, { kind: 'pass', station: 'build' })
  const bulk = await git('rev-parse', 'HEAD')
  go(4, { kind: 'station-start', station: 'verify' })
  go(4, { kind: 'pass', station: 'verify' }, {
    data: {
      results: [
        { id: 'S1', outcome: 'passed', commit: bulk, detail: 'Three reports selected and deleted together.' },
        { id: 'S2', outcome: 'passed', commit: bulk, detail: 'Undo within ten seconds put them back in their old places.' },
        { id: 'S3', outcome: 'passed', commit: bulk, detail: 'After ten seconds Undo did nothing and the reports stayed gone.' },
        { id: 'S4', outcome: 'passed', commit: bulk, detail: 'A single delete behaves as before.' }
      ],
      howToTry: 'Run `npm start`, select two reports and choose Delete, then choose Undo.',
      notVerified: ['The Undo bar’s look on a narrow window.'],
      commit: bulk
    },
    patch: { verifiedCommit: bulk }
  })
  go(4, { kind: 'station-start', station: 'review' })
  // The turns each work order and Shape used, where the service records them (the order's and the app's turnsUsed). The
  // app's budget covers its work orders' use, so its count is theirs and Shape's: it is now all 400, and the line stops with
  // the service's own reason for that (FactoryService.budgetReason, subscription mode).
  const ORDER_TURNS: Record<number, number> = { 1: 100, 2: 5, 3: 185, 4: 103, 5: 0 }
  const SHAPE_TURNS = 7
  for (const o of service.orders(first.id)) db.putFactoryOrder({ ...o, turnsUsed: ORDER_TURNS[o.seq] })
  const counted = service.app(first.id)!
  const total = SHAPE_TURNS + Object.values(ORDER_TURNS).reduce((a, b) => a + b, 0)
  db.putFactoryApp({ ...counted, turnsUsed: total }, '', appPhase(counted.position, service.orders(first.id)))
  go(4, { kind: 'limit', reason: `The app’s limit of ${ACME_TURN_LIMIT} model calls was reached (${total} used).` })

  // ---- Tiny Habits: shaped, and waiting for its approval ----
  jump(60)
  const second = await service.create({ folder: tiny, plan: tinyPlan, target: 'web' })
  await settle(second)
  // Its owner runs it on the host, with no sandbox: the board card carries the runner and the app page says Not sealed.
  await service.setRunner(second.id, 'host')

  // ---- Ledger Desk: Electron, approved and set up; work order 2 stopped at the plan's usage limit ----
  const ledgerFolder = path.join(root, LEDGER_NAME)
  await writeFiles(ledgerFolder, { 'plan.md': LEDGER_PLAN })
  jump(30)
  const ledger = await service.create({ folder: ledgerFolder, plan: path.join(ledgerFolder, 'plan.md'), target: 'electron', turnLimit: 1500 })
  await settle(ledger)
  await service.answer(ledger.id, { acceptRecommended: true })
  jump(26)
  await approve(ledger)
  await settle(ledger)
  // Work order 1 waits at its Approve; work order 2 is stepped by hand behind it, to Build, where the limit stopped it.
  const ledgerOrder = (seq: number): FactoryOrder => service.orders(ledger.id).find((o) => o.seq === seq)!
  const lgo = (seq: number, event: LineEvent<string>, options?: Parameters<ApplyFn>[3]) => apply(ledger.id, ledgerOrder(seq).id, event, options)
  jump(20)
  lgo(2, { kind: 'start' })
  lgo(2, { kind: 'station-start', station: 'spec' })
  lgo(2, { kind: 'pass', station: 'spec', packet: service.orderPacket(ledgerOrder(2).id).hash })
  await approve(ledger, ledgerOrder(2))
  await settle(ledger)
  lgo(2, { kind: 'station-start', station: 'tests' })
  lgo(2, { kind: 'pass', station: 'tests' })
  lgo(2, { kind: 'station-start', station: 'build' })
  // Resets in the future of the fixture's own clock. No timer is armed: the pause is written as the line writes it, minus arm().
  const resetsAt = minutesAgo(-95)
  lgo(2, { kind: 'pause', reason: usageLimitReason(resetsAt) }, { patch: { pausedFor: { usageLimit: true, resetsAt }, turnsUsed: 47 }, data: { usageLimit: true, resetsAt } })
  // The app's budget counts its work orders' turns, as the service does on each call: work order 2's 47.
  const ledgerApp = service.app(ledger.id)!
  db.putFactoryApp({ ...ledgerApp, turnsUsed: 47 }, '', appPhase(ledgerApp.position, service.orders(ledger.id)))

  // ---- Shelf API: Shape has asked its questions and nobody has answered ----
  const shelfFolder = path.join(root, SHELF_NAME)
  await writeFiles(shelfFolder, { 'plan.md': SHELF_PLAN })
  jump(12)
  const shelf = await service.create({ folder: shelfFolder, plan: path.join(shelfFolder, 'plan.md'), target: 'api', turnLimit: 1500 })
  await settle(shelf)

  // ---- Foreman, adopted: profile confirmed, Baseline green, a request shaped. Work order 1 is ready to publish, 2 waits at
  // Approve, 3 is held because main moved where it changes things, 4 is queued. ----
  const adoptedId = 'd3m0f0e0-0000-4000-8000-000000000001'
  jump(5)
  const adopted = await service.addAdopted({
    id: adoptedId,
    name: FOREMAN_NAME,
    folder: path.join(root, FOREMAN_NAME),
    turnLimit: 1500,
    source: { kind: 'repo', url: 'https://github.com/example/foreman.git', base: 'main', baseCommit: '8d4a2c91f0b73e5a6c14d9027bfe85a1c3406e72', files: 3322, bytes: 38_000_000 }
  })
  await settle(adopted)
  await service.confirmProfile(adoptedId, profileFingerprint(FOREMAN_PROFILE).slice(0, 12))
  await settle(adopted)
  await service.setRunner(adoptedId, 'host')
  await service.submitRequest(adoptedId, FOREMAN_REQUEST)
  await settle(adopted)
  await approve(adopted)
  await settle(adopted)
  const own = (seq: number): FactoryOrder => service.orders(adoptedId).find((o) => o.seq === seq)!
  const ago = (seq: number, event: LineEvent<string>, options?: Parameters<ApplyFn>[3]) => apply(adoptedId, own(seq).id, event, options)
  await approve(adopted, own(1))
  await settle(adopted)
  ago(3, { kind: 'start' })
  ago(3, { kind: 'station-start', station: 'spec' })
  ago(3, { kind: 'pass', station: 'spec', packet: service.orderPacket(own(3).id).hash })
  await approve(adopted, own(3))
  await settle(adopted)
  for (const station of ['tests', 'build'] as const) {
    ago(3, { kind: 'station-start', station })
    ago(3, { kind: 'pass', station })
  }
  const held = FOREMAN_COMMITS[1]
  ago(3, { kind: 'station-start', station: 'verify' })
  ago(3, { kind: 'pass', station: 'verify' }, { data: { ...repoEvidence(held, ['S1']), commit: held }, patch: { verifiedCommit: held } })
  ago(3, { kind: 'station-start', station: 'review' })
  ago(3, { kind: 'pass', station: 'review' }, { data: { findings: [], commit: held }, patch: { reviewedCommit: held } })
  ago(3, { kind: 'station-start', station: 'pull-request' })
  ago(3, { kind: 'hold', station: 'pull-request', reason: 'main moved where the change is (src/shared/types.ts), so what was verified isn’t what a merge would give. Run `foreman factory refresh foreman/3`.' })

  db.putFactorySetting(baselineSetting(adoptedId), baselineReport(new Date(t).toISOString(), [], [FOREMAN_FLAKY]))

  const stopped = async (id: string, name: string, minutes: number): Promise<FactoryApp> => {
    jump(minutes)
    const app = await service.addAdopted({
      id,
      name,
      folder: path.join(root, name),
      turnLimit: 1500,
      runner: 'host',
      source: { kind: 'repo', url: `https://github.com/example/${name}.git`, base: 'main', baseCommit: '8d4a2c91f0b73e5a6c14d9027bfe85a1c3406e72', files: 412, bytes: 6_200_000 }
    })
    await settle(app)
    return app
  }
  await stopped('d3m0f0e0-0000-4000-8000-000000000002', PROMPT_KIT_NAME, 3)
  const notes = await stopped('d3m0f0e0-0000-4000-8000-000000000003', FIELD_NOTES_NAME, 2)
  await service.confirmProfile(notes.id, profileFingerprint(FOREMAN_PROFILE).slice(0, 12))
  await settle(notes)
  db.putFactorySetting(baselineSetting(notes.id), baselineReport(new Date(t).toISOString(), [FIELD_NOTES_RED], []))

  // Acme publishes to a made-up repository, so its Pull request page shows the dry run. Nothing is pushed: the demo has no publisher.
  db.putFactorySetting(publishingKey(first.id), { repo: 'ada-example/acme-reports', account: 'ada-example', armed: true, armedAt: new Date(t).toISOString() })
  // Its history moves where the app keeps it, out of the app folder, as every station's does.
  await createAppGit(acme, appGitDir(store.dir, first.id), store.dir).adoptLegacy()
  // The Flows setting isn't written here: the demo turns it on itself (index.ts), and a screenshot run must keep the fixture's
  // switch, or the factory would start and sweep Docker there (it is frozen only in the demo).
}
