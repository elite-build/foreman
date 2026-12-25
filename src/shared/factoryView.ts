// What the window's Factory mode shows (docs/research/software-factory-impl-2.md §5.2): a read-only projection of the
// factory's stored records. It carries the CLI's own rows plus the command a person would run next, and only the
// *count* of withheld variations (their text never leaves main). Pure, so main, the renderer and the tests share it.
import type { FactoryAppRow, FactoryOrderRow } from './cli/factory'
import type { FactoryScenario, OrderStation, TestOutcome } from './factory'
import type { FactoryRunner } from './factoryRunner'
import type { OrderRecord, Scorecard } from './factoryRecords'

export interface FactoryOrderView extends FactoryOrderRow {
  // The work order was discarded: it no longer holds the line, and it asks nothing of anyone.
  discarded: boolean
  // How many variations Verify keeps back from the builder. Never their text.
  withheld: number
  // The command to run next when the order needs you (to copy; nothing here runs it).
  command?: string
  // When a hold or a discard says it could be worth reopening (a person's or a station's own words).
  reopenWhen?: string
  // Set while it is paused for the plan's usage limit; `resetsAt` (an ISO time) is absent when the reset isn't known.
  pausedFor?: { resetsAt?: string }
}

/** The packet approval 1 approves, as `foreman factory show <order> --packet` prints it: its hash is that command's. */
export interface FactoryOrderPacketView {
  hash: string
  // The files the stations wrote, by name (never their contents).
  files: string[]
  dependencies: string[]
  turnLimit?: number
  // The packet approved at this order's Approve, once approved: when it differs from `hash`, the packet changed since.
  approved?: string
}

/** A question Shape asked, with its recommendation and the answer given, if any. Shape's own text, never a withheld variation. */
export interface FactoryQuestionView {
  id: string
  text: string
  recommended: string
  why?: string
  answer?: string
}

export interface FactoryAppView {
  app: FactoryAppRow
  orders: FactoryOrderView[]
  // Set while the app line itself (Shape, Approve or Setup) is paused for the plan's usage limit.
  pausedFor?: { resetsAt?: string }
  // Shape's questions, once it has asked any.
  questions?: FactoryQuestionView[]
  // The command to run next when the app line itself needs you.
  command?: string
}

/** A kind of app as the new-app form's cards describe it: facts from the target's profile, never its prompts. */
export interface FactoryTargetView {
  name: string
  version: number
  // The starter's stack, e.g. TypeScript, Electron.
  stack: string[]
  // What the sealed box runs: the check names.
  checks: string[]
  realInterface?: 'playwright' | 'electron' | 'http' | 'binary'
  tryIt: 'preview-url' | 'recording' | 'binary' | 'url'
  // What nobody checks for this target (for Electron the Windows installer and the rest), in the profile's own words.
  notVerified: string[]
}

/** What `factoryOverview` answers: every app with its work orders; empty while Flows is off. */
export interface FactoryOverview {
  enabled: boolean
  apps: FactoryAppView[]
  // The targets `foreman factory new --target` takes, with what the box checks and what it can't.
  targets: FactoryTargetView[]
  // Apps and work orders that wait on a person (a discarded order never does).
  needsYou: number
  // The kill switch, while it is on: why, and since when.
  halted?: { reason: string; at?: string }
}

/** One scenario's result as Verify recorded it. `partly` is its own outcome: it never reads as passed. */
export interface FactoryScenarioResultView {
  id: string
  // The order's own scenario text, as the spec states it.
  text?: string
  outcome: 'passed' | 'partly' | 'failed'
  // Variations that passed of those run: counts only, never their text.
  variations: { passed: number; total: number }
  size?: { asked: string; tested: string }
  detail?: string
}

/** What approval 2 reads (mock 06 A): the evidence Verify and Review recorded, and the commands a person could run next. */
export interface FactoryPullRequestView {
  howToTry?: string
  // The target's name, e.g. `electron`.
  target?: string
  results: FactoryScenarioResultView[]
  checks: { name: string; outcome: TestOutcome }[]
  // What Review reported, as it reported it.
  findings: { severity: 'high' | 'medium' | 'low' | 'info'; file?: string; line?: number; text: string }[]
  // Verify's own list, or else the target's (the D24 list for Electron): what nobody checked.
  notVerified: string[]
  // The commit Verify passed, and the one Review read.
  verified?: string
  reviewed?: string
  // A pull request exists once the order reached one; `dryRun` is true until something was pushed.
  pullRequest?: { url?: string; dryRun: boolean }
  // What CI reported after the push, when Foreman recorded it.
  ciNote?: string
  commands: { dryRun: string; publish?: string }
}

export interface FactoryOrderDetail {
  order: FactoryOrderView
  // The scenarios as the order's spec states them, not the withheld variations.
  scenarios: FactoryScenario[]
  packet: FactoryOrderPacketView
  // Present once Verify has recorded evidence.
  pullRequest?: FactoryPullRequestView
  record?: OrderRecord
}

/** One station of the line as the table of the line and its crew shows it (mock 07 A). */
export interface FactoryStationView {
  station: OrderStation
  who: 'agent' | 'person' | 'foreman'
  // The pinned model id, for an agent station.
  model?: string
  // What an agent may do: write files, only read, or write and run commands.
  access?: 'write' | 'read' | 'shell'
  turns?: number
  minutes?: number
  // How many times a station may be tried before the order is blocked (agent and Foreman stations).
  tries?: number
  // Runs in the sealed container.
  sealed: boolean
}

export interface FactoryLineView {
  name: string
  version: number
  stations: FactoryStationView[]
  // Paths no agent may change.
  frozen: string[]
}

/** What `factoryDetail` answers: one app, and one of its work orders when asked; nulls while Flows is off or when it is gone. */
/** One of Shape's files. `text` is there while the file in the folder is still the one Shape wrote (its hash matches). */
export interface FactoryShapeFileView {
  name: 'spec' | 'target' | 'changes'
  path: string
  text?: string
  // The folder's file is not what Shape wrote (edited or missing): its text is not shown.
  changed: boolean
}

/** What Baseline last found on an adopted repository's base branch. */
export interface FactoryBaselineView {
  commit: string
  at: string
  environment: string
  green: boolean
  checks: { name: string; outcome: TestOutcome; ms: number }[]
  // `id` is what set-aside takes; `reopenWhen` is set once it has been set aside.
  red: { id: string; reopenWhen?: string }[]
  flaky: string[]
}

/** An adopted repository's part of the App tab (mocks 21 A and 22 A). */
export interface FactoryRepoView {
  url: string
  base: string
  commit: string
  files: number
  bytes: number
  // The profile's text waiting to be confirmed, or the one confirmed; absent before the Profile station.
  profile?: string
  // The confirmed profile's hash.
  confirmed?: string
  // The text in `profile` is newer than the confirmed one (main's file changed, or one was given to `factory profile`).
  pending?: boolean
  baseline?: FactoryBaselineView
  // Whether Baseline can be run again, and whether a request can be made, as the app line stands.
  canRunBaseline: boolean
  canRequest: boolean
}

/** What the app's own pages read (mocks 10, 11 and 12): Shape's result, the app packet and Setup's result. */
export interface FactoryAppPageView {
  repo?: FactoryRepoView
  folder: string
  // Where the app's work runs (decision 2026-12-24); docker is the sealed default.
  runner: FactoryRunner
  plan: { path: string; sha256: string; bytes: number }
  // The target as resolved (Shape turns `auto` into a choice).
  target: string
  shape?: {
    files: FactoryShapeFileView[]
    // Where each heading of the plan went.
    coverage: { heading: string; where: 'spec' | 'changes' | 'missing' }[]
    estimate?: { turns?: number; cents?: number }
  }
  // Questions still unanswered, which hold the app approval back.
  open: number
  // The packet the app approval approves, as `foreman factory show <app> --packet` prints it.
  packet: {
    hash: string
    turnLimit?: number
    // The work orders in build order, with their scenarios as the spec states them (never the withheld variations).
    orders: { seq: number; ref: string; title: string; scenarios: FactoryScenario[] }[]
    answers: { id: string; question: string; text: string; recommended: boolean }[]
  }
  // What the box verifies for this target, and what it can't.
  verifies: string[]
  notVerified: string[]
  setup?: { commit: string; checks: { name: string; outcome: TestOutcome; ms: number }[] }
}

export interface FactoryDetail {
  enabled: boolean
  app: FactoryAppView | null
  detail: FactoryOrderDetail | null
  // With an app and no order: Shape's result, the app packet and Setup's result.
  page?: FactoryAppPageView
  // With an app and no order: the line and its crew, every order's record and the app's scorecard.
  line?: FactoryLineView
  records?: OrderRecord[]
  scorecard?: Scorecard
}

export const EMPTY_FACTORY_OVERVIEW: FactoryOverview = { enabled: false, apps: [], targets: [], needsYou: 0 }
export const EMPTY_FACTORY_DETAIL: FactoryDetail = { enabled: false, app: null, detail: null }

/** A word as the shell takes it as one argument. */
export function shellWord(word: string): string {
  return /^[\w./:@%+=-]+$/.test(word) ? word : `"${word.replace(/(["\\$`])/g, '\\$1')}"`
}

/** The command that answers Shape's open questions with its recommendations, and each answer typed over one. */
export function answerCommand(ref: string, custom: Record<string, string>): string {
  const sets = Object.entries(custom).map(([id, text]) => ` --set ${shellWord(`${id}=${text}`)}`)
  return `foreman factory answer ${shellWord(ref)} --accept-recommended${sets.join('')}`
}

/** What follows `root` in `p` (with its separator), or undefined when `p` isn't inside it. A Windows path ignores case. */
function under(p: string, root: string): string | undefined {
  const r = root.replace(/[\\/]+$/, '')
  if (!r) return undefined
  const windows = /^[A-Za-z]:|\\/.test(r)
  const [a, b] = windows ? [p.toLowerCase(), r.toLowerCase()] : [p, r]
  if (a === b) return ''
  return a.startsWith(`${b}/`) || (windows && a.startsWith(`${b}\\`)) ? p.slice(r.length) : undefined
}

/**
 * A path as the Factory screen shows it: inside the app's folder relative to it, under the home folder from `~`, as
 * `shortPath` (shared/terminalTabs.ts) does for a terminal. Screenshots of these screens go into pull requests, so the
 * full path, with the user's name in it, is never on them.
 */
export function shownPath(p: string, o: { folder?: string; home?: string }): string {
  const inFolder = o.folder ? under(p, o.folder) : undefined
  if (inFolder) return inFolder.slice(1)
  const inHome = o.home ? under(p, o.home) : undefined
  return inHome === undefined ? p : `~${inHome}`
}

/** A path as a shell takes it as one argument on Windows or POSIX: double-quoted when needed, its backslashes left alone. */
export function pathWord(path: string): string {
  return /^[\w./:@%+=\\-]+$/.test(path) ? path : `"${path.replace(/"/g, '\\"')}"`
}

/** The command that starts an app from a folder and a plan. `turns` is the whole app's budget in model calls. */
export function newAppCommand(input: { folder: string; plan: string; target: string; turns?: number }): string {
  return `foreman factory new ${pathWord(input.folder)} --plan ${pathWord(input.plan)} --target ${input.target}${input.turns !== undefined ? ` --turns ${input.turns}` : ''}`
}

/** The commands of an adopted repository's screens (main/cli/factoryAdopt.ts). */
export function adoptCommand(input: { name: string; repo?: string; from?: string; base?: string; account?: string; notSecret?: string }): string {
  const source = input.repo !== undefined ? `--repo ${shellWord(input.repo)}` : `--from ${pathWord(input.from ?? '')}`
  return `foreman factory adopt ${shellWord(input.name)} ${source}${input.base ? ` --base ${shellWord(input.base)}` : ''}${input.account ? ` --account ${shellWord(input.account)}` : ''}${input.notSecret ? ` --not-secret ${shellWord(input.notSecret)}` : ''}`
}
/** Confirms the saved proposal, or with `edited` the text first saved as factory.toml. */
export function profileCommand(ref: string, hash: string, edited: boolean): string {
  return `foreman factory profile ${shellWord(ref)}${edited ? ' --file factory.toml' : ''} --confirm ${hash.slice(0, 12)}`
}
export function baselineCommand(ref: string): string {
  return `foreman factory baseline ${shellWord(ref)} --run`
}
export function quarantineCommand(ref: string, tests: readonly string[], reopenWhen: string): string {
  return `foreman factory quarantine ${shellWord(ref)} ${tests.map(shellWord).join(' ')} --reopen-when ${shellWord(reopenWhen.trim() || '…')}`
}
export function requestCommand(ref: string): string {
  return `foreman factory request ${shellWord(ref)} --file request.md`
}

/** The command that files a work order from a requirement. */
export function orderAddCommand(ref: string, requirement: string): string {
  return `foreman factory order add ${shellWord(ref)} ${shellWord(requirement.trim())}`
}

/**
 * The first command to run for something that waits on a person: read the packet when it waits for approval, resume a
 * paused line, and otherwise look at its status. Undefined when it asks nothing.
 */
export function nextCommand(ref: string, row: { status: string; needsYou?: string }): string | undefined {
  if (!row.needsYou) return undefined
  const word = shellWord(ref)
  if (row.status === 'waiting') return `foreman factory show ${word} --packet`
  if (row.status === 'paused') return `foreman factory resume ${word}`
  // A finished order that waits to be published: read the plan first.
  if (row.status === 'done') return publishDryRunCommand(ref)
  return `foreman factory status ${word}`
}

/** How many things wait on a person in these apps. */
export function countNeedsYou(apps: readonly FactoryAppView[]): number {
  let n = 0
  for (const a of apps) {
    if (a.app.needsYou) n++
    for (const o of a.orders) if (o.needsYou && !o.discarded) n++
  }
  return n
}

/** The commands that settle approval 1: approve exactly this packet, or send it back. */
export function approveCommand(ref: string, hash: string): string {
  return `foreman factory approve ${shellWord(ref)} --packet ${hash}`
}
export function sendBackCommand(ref: string): string {
  return `foreman factory send-back ${shellWord(ref)} --note "…"`
}

/** The commands that publish: the dry run, which prints the plan and its hash, and the push of exactly that plan. */
export function publishDryRunCommand(ref: string): string {
  return `foreman factory publish ${shellWord(ref)} --dry-run`
}
export function publishCommand(ref: string, planHash: string): string {
  return `foreman factory publish ${shellWord(ref)} --plan ${planHash}`
}
