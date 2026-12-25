# Software factory, months 2–4: implementation design

Status (2026-12-23): built through the screens, on `YatinChaubal/strands-factory-lessons`. That is Shape, Setup, the
stations (Spec, Tests, Build, Verify, Review, Pull request), the web, Electron and API profiles with their starters, the
subscription credential, publishing to the app's own repository, records and the scorecard, the kill switch and the Factory
screens. Open: keeping Verify's acceptance run out of the candidate's reach is in progress; Electron's `notVerified`
list (the Windows installer, code signing, auto-update, Windows-only native modules, Windows paths and shell integration,
GPU rendering and tray behaviour) is copied into every Electron Verify; the owner's items in §9 (token, per-app publishing
opt-in, a sample plan) and the trial are still to do.

Status: design for parallel Sonnet coders and an Opus verifier, 2026-12-23. The plan is
[software-factory.md](software-factory.md) (v2, §3–§8). Month 1 is [software-factory-impl.md](software-factory-impl.md)
(D1–D15) and is committed on `YatinChaubal/strands-factory-lessons`. This document covers everything after month 1. It
is built now, in waves of slices that run in parallel. The only parts left out are the ones blocked on the owner (§9).

The owner made three changes to the plan, and this document applies them:

- **The profiles are `web`, `electron` and `api`.** iOS is dropped.
- **The model credential is a Claude subscription token**, held by the proxy. An API key stays an option.
- **Publishing goes to the app's own GitHub repository** with the owner's `gh` login, from the host only. There is no fork
  account.

§10 lists the month-1 code each change touches.

Rules that still hold from month 1 (impl §6):

- CLI first. CLI output and agent prompts are English-only.
- Everything is behind `settings.flows`.
- Migrations are appended, never edited.
- Positions change only through `lineStep`/`apply`.
- Model use is counted only by the proxy's meter (D11).
- Nothing leaves this computer unless the owner turns on publishing for an app.

## 0. Scope

| Month | What gets built | Done when |
|---|---|---|
| 2 | Shape (the plan reader, its four files, questions with recommended answers), `factory answer`, the app approval over the files' hashes and the answers, the web profile v2 with its starter and its own image (no `gh`, no `sudo`), Setup from an empty folder to a committed starter whose checks pass, crash-safe re-runs, and the subscription credential | With fakes for the model: a plan and an empty folder give the four files, the questions and an approval. Then Setup leaves one starter commit whose checks pass in the real image. Killing Foreman at any station loses nothing and duplicates nothing. |
| 3 | The station agent runner (Claude Code headless in the sealed container, through the proxy), Spec, Tests (new vs keep, withheld variations), Build with tries, Verify (pinned commits, frozen paths on the diff, flake vs regression, partly verified), Review (can only hold), Pull request (a dry run by default; per-app opt-in to the app's own repository), the kill switch, records and the scorecard, and planted-cheating fixtures | Every planted bad patch is held, and none can be published. The full line runs end to end on fakes. With the owner's token, one real order reaches a dry-run PR. |
| 4 | The Electron and API profiles with their starters (fully built), then the Factory screens: read-only, from stored records, a rail mode next to Channels. **The screens come last.** The owner has picked mocks 01–08; 09–13 are still to be picked. | One plan runs end to end on each of Electron and API (fakes; live with the token). The screens show every stored state and change nothing. |

Trial tooling, as far as code goes: `factory records` and `factory scorecard` (§4.9). The trial itself needs the owner's
plans.

## 1. Decisions

| # | Decision | Alternative, and why not |
|---|---|---|
| D16 | **One contract slice (G0) runs first.** It freezes `StationContext`/`StationResult`, the evidence schema, line v2 events, the gates, the budget model, the migration, the station registry and the CLI registry split. After it, each station slice owns one new file. | Letting each station extend `factory.ts`: every station slice would collide in `factory.ts`, `core.ts` and `evidenceOf()`, which silently drops unknown keys. |
| D17 | **The agent runs as Claude Code headless (`claude -p --output-format stream-json`) inside the work container.** The prompt goes in on stdin, and the model calls go through the proxy with a placeholder credential (E4 proved this path). | A Messages-API tool loop in main: main can't reach the proxy on the internal network (E1). That would need a second meter, which would break D11, and it would re-implement an agent. The Agent SDK in a script inside the container behaves the same as the CLI and adds a file to ship. |
| D18 | **Tool scope comes from Claude Code flags, but Foreman enforces it after the run, on the diff.** Each station's allowed paths are checked with `git status`/`diff` once the agent stops. A write outside scope fails the station, and its stray paths are removed. | Trusting `--allowedTools`: a misconfigured flag or a Bash escape would then go unseen. Lesson 1: check the diff, not the permissions. |
| D19 | **Subscription mode is the default credential.** The owner runs `claude setup-token` once and pipes the token to `foreman factory key set --stdin` (admin, `noAssistant`). It is stored in `SecretStore` as `factory:model-key` (`{ mode: 'subscription', token, setAt }`). The container gets `ANTHROPIC_AUTH_TOKEN=<placeholder>` (Claude Code's gateway variable), so Claude Code sends `Authorization: Bearer <placeholder>`. The proxy drops every client credential and sends `Authorization: Bearer <real token>` with the `oauth-2025-04-20` beta. API-key mode stays: `key set --api --cap <usd>` keeps month 1's `x-api-key` swap. | Requiring an API key: the owner won't create one. Putting the token in the container: an agent could read it and spend outside the meter (fix 3). |
| D20 | **In subscription mode the budget is model calls ("turns"), per order and per app.** The proxy admits a `/v1/messages` call only while `used + 1 <= budget`, so a turn budget can't be overshot. Token counts are recorded for the records. Dollars and `PRICES` apply only in API mode, so subscription mode admits any `claude-*` model, Haiku included. Defaults: 300 turns per order, 1 500 per app (owner question Q6, re-asked). | A token budget: tokens are known only after the reply, so a cap overshoots by up to one reply. The subscription's own usage limit is the real ceiling anyway (D21). |
| D21 | **Hitting the plan's usage limit pauses the order; it is never a failure.** The reset time comes from the same parser Foreman's chats use: `claudeLimit()`/`limitFromEvent()` in `shared/usageLimit.ts`, over Claude Code's stream-json `rate_limit_event` and result error. That event is built from the upstream's response headers, so **the proxy forwards the `anthropic-ratelimit-unified-*` and `retry-after` response headers unchanged** (it drops only hop-by-hop headers today, `proxy.ts:797`), and M1 asserts it. The proxy's ledger is a second source: a 429 with those headers becomes a `usage-limit` line. The order is `pause`d with `{ usageLimit: { resetsAt } }`. At `resetsAt + RESUME_BUFFER_MS` the service resumes it by itself, and the timer is re-armed from the stored row after a restart. **This diverges from chats on purpose:** a chat marks a reset missed while Foreman was closed and asks; an order resumes at start, because nobody is waiting to read a late reply and the work is unattended anyway. **An unknown reset time is never retried blindly**, as in chats (`limitResume.ts`): it stays paused, and `needsYou` asks for `factory resume`. No try is counted. | Reusing `LimitResumeService` itself: it is tied to chat tabs (`send` through a tab's queue). Its rules and parsers are reused; its class is not. |
| D22 | **Station models are pinned:** `--model claude-opus-5-5` for Shape and Review, `claude-sonnet-5-5` for Spec, Tests and Build (`FACTORY_MODELS`). In API mode the small or background model is pinned too, to a priced id, and `ENV_ALLOWED` grows for it. In subscription mode it is left to Claude Code. | Unpinned runs in API mode: the bundled Claude Code defaults to 5.6 models, which `PRICES` lacks. 5.6 rows may be added only from the pricing page. |
| D23 | **The factory has one image, `foreman-factory-node:<hash>`, for all three profiles.** It has Node 24, git, curl and iproute2 (for the probe), Playwright Chromium, xvfb and the GTK/NSS libraries Electron needs, an Electron zip cache for the starter's pinned version, and `@anthropic-ai/claude-code` at the version Foreman bundles. It has user 1000, no `sudo` and no `gh`. HOME stays `/vercel`. The doctor tests this image and pins its ID. | One image per profile: one doctor pass per image. Playwright's Chromium and Electron share almost every system library. |
| D24 | **Electron work orders run entirely in the Linux container,** under `xvfb-run`: they build for Linux, and their UI scenarios run with Playwright's `_electron` (launched with `--no-sandbox --disable-gpu --disable-dev-shm-usage`; the container is the sandbox). **The factory never packages for Windows.** The owner packages the merged code in their usual CI or on their workstation. What can't be verified in the container is always listed in `evidence.notVerified`: the Windows installer (NSIS/Squirrel), code signing, auto-update, Windows-only native modules, Windows paths and shell integration, GPU rendering and tray behaviour. | A host-side Windows packaging step: `electron-builder` runs agent-written config and hooks (`afterPack`, `beforeBuild`), so it would run agent code on the host. Packaging with wine in the container: possible later; it adds a large image and a check with unclear value before the trial. |
| D25 | **The web starter uses PGlite (Postgres in-process, `drizzle-orm/pglite`) for development and tests.** Production uses `DATABASE_URL`. The API starter does the same. | A Postgres server baked into the image, or a sidecar container: a second process to supervise, or a second container that `sealProblems` and the doctor don't cover. |
| D26 | **Starters ship as text, through a raw glob import into the main bundle** (`import.meta.glob('…/starters/<id>/**', { query: '?raw', import: 'default', eager: true })`). Dotfiles are stored as `_gitignore` and so on, and renamed on copy. Each starter ships a `package-lock.json`. Install is `npm ci --ignore-scripts --no-audit --no-fund`. Electron's binary is then put in place by Foreman running `node node_modules/electron/install.js` with `electron_config_cache` pointing at the image's cache, offline. | `extraResources`: three packaging targets to edit. Allowing install scripts: every package's `postinstall` would run. |
| D27 | **One migration: `factory_blobs` (text by sha256) and `factory_settings` (key/value).** Blobs keep Shape's files, specs, withheld variations (outside the app folder, plan §5.4) and log tails. Settings keep the kill switch and the per-app publishing opt-ins. | The kill switch in `state.json` settings: that touches the hot `types.ts`, the settings registry and i18n. Variations in the event JSON: they would bloat every pump read. |
| D28 | **Questions are answered at the app approval, not at a new station.** `approve` is refused while a question is unanswered. `answer` re-packets the waiting approval through a new line event, `repacket`. | A `questions` station: it changes `APP_LINE`'s station list, so `foldLine` breaks on existing apps' events. |
| D29 | **The packet fields added here are optional and left out when absent,** so a month-1 packet hashes exactly as before. The line versions stay 1, because no station is added. | Bumping the versions: every waiting packet's hash would change. |
| D30 | **Verify never runs in Build's folder.** It exports the candidate sha into a scratch folder that Foreman owns, adds the withheld variations there and mounts that folder as `/work`. `sealProblems` allows one mount. Review gets a read-only scratch copy. | Running in the app folder: whatever Build left uncommitted would be what gets tested. |
| D31 | **Flake vs regression (lesson 2) is decided per kind** (table in §4.5). `new` scenarios are red on the baseline by construction, so they get candidate reruns only. `keep` scenarios and checks are compared with the baseline. | One rule for all kinds: every `new` failure would read as "pre-existing". |
| D32 | **"Partly verified" does not fail Verify.** Build can't change the frozen tests. The scenario is shown as partly, the PR title says "partly verified", and the scorecard never counts it as passed (fix 6). | Failing Verify: three wasted Build tries for a gap that sits in Tests. |
| D33 | **A dependency change is approved in the order packet.** Spec lists `dependencies`, and Verify holds a candidate that adds a package outside that list. A new Electron version also needs an image whose cache holds it, so Verify holds with that reason. | A person step inside Build: the line has no person station there, and adding one breaks D29. |
| D34 | **The kill switch is `factory halt`/`unhalt`** (admin), stored in `factory_settings`. Halting aborts every active runner (its container is killed, its proxy settled) and gates admission and every station-start. Publishing checks it again just before pushing. Halting also disarms every app's publishing; `unhalt` doesn't re-arm it. Records and branches are kept. | Gating admission and publish only, as the lesson says: gating every station-start costs nothing more. |
| D35 | **The Review agent can only hold or send back.** It gets the spec, the diff and Verify's evidence, never the builder's final message. Its pass counts only when `reviewedCommit === verifiedCommit`. Output it can't read is a `hold` (lesson 3). | Giving it the builder's summary: the reviewer anchors on the builder's own verdict. |
| D36 | **Publishing goes to the app's existing repository, from the host, with the owner's `gh` login, opted into per app.** The opt-in (`factory publishing on <app> --repo owner/name --account <login>`, admin, `noAssistant`) records the repository and the gh account, so nothing is read from the app folder. A push uses `githubEnvAsync(<login>)`, never the active account by default, and refuses if that account is gone. It pushes the exact verified sha from a bare mirror Foreman owns, to `refs/heads/factory/<slug>-<n>` only, with `--no-verify` and `--force-with-lease`, then opens a draft PR with an inert body. Foreman's code never calls a merge. Details in §4.7. | A fork under a separate factory account (the month-1 design): the owner won't run a second account. What they give up is listed in §4.7. |
| D37 | **Discarding an order needs `factory discard`.** A discarded order no longer holds the line. A plain `stop` still holds it, as in month 1, and `resume` reopens paused, blocked and stopped orders. | Letting every stop move the line on: a mis-typed stop would silently skip a work order. |
| D38 | **Superseded 2026-12-25 (the screens act; see decisions.md).** **The screens follow the CLI and change nothing.** Approvals show the exact command with a Copy button, not Approve buttons. The inputs that mocks 03, 05 A and 06 A draw only compose a command to copy. Factory is a rail mode in every space while Flows is on, after Channels (alone in Personal), with the Lucide `Factory` icon. | Action buttons: the month-4 bar is "change nothing". Showing it only in organizations: Personal users would have no way in. |
| D39 | **The acceptance judge is another container, as another user, and the app never shares a process, file or stream with it.** The app (the candidate's built copy) runs detached as the app uid; the runner and its assertion library (`@playwright/test`, `vitest`, installed at pinned versions into the image's `/opt/factory-judge`) run once as the `factory-judge` uid on a read-only folder of Foreman's own: the tests from git objects, the withheld variations from the blob store, and the profile's harness from `resources/factory/judge`. They meet by container name on the app's internal network (Electron over DevTools). Only the judge container's stdout is parsed. The doctor starts a judge-shaped container beside its probe and checks it cannot be seen or touched from the app. | Two uids in one container: the seal forbids capabilities, so nothing could change user. A results directory the app uid can't write: the app would still share the runner's process namespace (ptrace, `/proc/<pid>/fd`). |

## 2. Contracts frozen by G0

### 2.1 Line v2 (`src/shared/factory.ts`)

New `LineEvent` kinds, which also go into `LINE_KINDS`, `allowedEvents` and the exhaustive table test:

| Event | Allowed when | Result |
|---|---|---|
| `repacket { station, packet }` | `waiting` at a person station | `packetHash = packet` |
| `hold { station, reason }` | `running`, at a non-person station | `blocked`, no try counted |
| `pause { reason }` | `running` or `waiting` | `paused` (the same move as `limit`; its own kind, for the record) |
| `resume {}` | `paused`, `blocked` or `stopped` | `enter(station)`. A blocked line's tries for `failTo[station] ?? station` reset to 0; the history stays in the events. A person station is re-packeted straight after. |
| `reopen { to, note }` | `done`, with `to` in `line.reopenTo` | `enter(to)`. `ORDER_LINE.reopenTo = ['build', 'spec']`; for `APP_LINE` it is `[]`. |

`LineDef` gains `reopenTo`. `currentOrder`, `appPhase` and `needsYou` honour `discarded` (D37). `needsYou` returns
nothing for a usage-limit pause with a known reset time: it resumes by itself, and status says "resumes after the limit
resets at 14:05".

### 2.2 Records, budget and packets

`FactoryEventKind` gains these kinds. None of them moves a position.

- `answers`, `budget-raised`, `halted`, `unhalted`, `discarded`, `review-note`
- `artifact` (`{ name, sha256, bytes }`)
- `published`, `ci-receipt`

**Budget.** Model use is still recorded by `recordSpend` from the ledger.

| | Subscription mode | API mode |
|---|---|---|
| App field | `turnLimit`, `turnsUsed` (default 1 500) | `limitCents`/`spentCents`, as in month 1 |
| Order field | `turnLimit`, `turnsUsed` (default 300) | as in month 1 |
| What is counted | one per committed `/v1/messages` call | dollars |
| Always recorded | `tokens` (input, output, cache writes and reads) | the same |
| Grant per run | `min(order left, app left)` | as in month 1 |

The mode is the stored key's. Budget reached is `limit`, which pauses, as in month 1. `limitReached` takes the mode.
`AppPacket`/`OrderPacket` gain `turnLimit?`. Month-1 packets keep `limitCents` (D29).

`FactoryApp` gains:

```ts
shape?: { files: Record<'spec' | 'features' | 'target' | 'changes', string /* blob sha */>; questions: FactoryQuestion[]
  estimate?: { turns?: number; cents?: number }; planCoverage: { heading: string; where: 'spec' | 'changes' | 'missing' }[] }
answers?: Record<string, { text: string; recommended: boolean; at: string }>
setup?: { commit: string; checks: CheckRun[] }
```

`FactoryOrder` gains:

```ts
files?: Record<string, string>; dependencies?: string[]; packetCommit?: string
baseline?: { commit: string; frozen: { path: string; blob: string }[]; scripts: string; withheld: { id: string; scenario: string; blob: string }[] }
candidateCommit?: string; publish?: { planHash: string; url?: string; head?: string; dryRun: boolean }
discarded?: boolean; reopenWhen?: string                                        // lesson 8
review?: { minutes?: number; acceptedWithoutEdits?: boolean }                    // lesson 9
pausedFor?: { usageLimit: true; resetsAt?: string }                              // D21
```

`AppPacket` gains `files?`, `answers?` and `estimate?`. `OrderPacket` gains `files?`, `dependencies?` and `packetCommit?`.

### 2.3 Evidence (moved to `src/shared/factory.ts`, replaces `StationEvidence`)

```ts
export type TestOutcome = 'passed' | 'failed' | 'skipped' | 'neutral'
export interface ScenarioCheck { id: string; outcome: 'passed' | 'partly' | 'failed'; commit: string
  variations: { total: number; passed: number }; size?: { asked: string; tested: string }; detail?: string }
export interface CheckRun { name: string; outcome: TestOutcome; ms: number; log?: string
  reruns?: { candidate: TestOutcome[]; base: TestOutcome[] }; verdict?: 'regression' | 'pre-existing' | 'inconclusive' }
export interface Evidence { results?: ScenarioCheck[]; checks?: CheckRun[]
  frozen?: { ok: boolean; violations: string[] }; dependencies?: { added: string[]; allowed: string[] }
  howToTry?: string; notVerified?: string[]                // electron: the D24 list, always present
  findings?: { severity: 'high' | 'medium' | 'low' | 'info'; file?: string; line?: number; text: string }[]
  ciReceipt?: { head: string; mergeSha?: string; runs: { id: number; job: string; conclusion: string }[]; note?: string } }
export function evidenceProblems(station: string, e: unknown): string[]   // replaces evidenceOf: strict per station
```

`skipped` and `neutral` never count as passed (lesson 5).

### 2.4 Stations (`src/main/factory.ts`, `src/main/factoryStations/`)

```ts
export interface StationContext { app: FactoryApp; order?: FactoryOrder; signal: AbortSignal
  attempt: number; recovered: boolean; feedback?: string /* the last fail reason, send-back or reopen note */ }
export type StationResult =
  | { outcome: 'pass'; note?: string; evidence?: Evidence; commit?: string; orders?: OrderSpec[]; target?: string
      app?: Pick<FactoryApp, 'shape' | 'setup'>
      order?: Pick<FactoryOrder, 'files' | 'dependencies' | 'packetCommit' | 'baseline' | 'candidateCommit' | 'publish'>
      spec?: OrderSpec; artifacts?: { name: string; text: string }[] }
  | { outcome: 'fail'; reason: string; evidence?: Evidence }
  | { outcome: 'hold'; reason: string; reopenWhen: string; evidence?: Evidence }
  | { outcome: 'usage-limit'; resetsAt?: string }          // D21: pause, no try
```

- `finish()` accepts each `app`/`order` key **only from its own station** (`STATION_WRITES`). It writes the key in the
  pass's transaction, before the packet hash.
- `spec` is accepted only at `spec`.
- `artifacts` go to `factory_blobs`, each with an `artifact` event.
- `hold` stores `reopenWhen`. A blocking `fail` stores one too (the station's, or "A new candidate after a send-back
  note").
- `recordSpend` also handles the proxy's `usage-limit` line: it aborts the runner and pauses, as `usage-limit` does.

**Gates in `prepare()`.** Each works like `sandboxReady`, holds without a `station-start`, and is stated by `needsYou`:

| Gate | Applies to | Host hook |
|---|---|---|
| halted | every admission and every station-start | `halted(): string \| null` |
| sandbox | `BOX_STATIONS` = shape, setup, spec, tests, build, verify, review, **on the app line too** | `sandboxReady()` (exists) |
| model | `MODEL_STATIONS` = shape, spec, tests, build, review | `modelReady()`: "Save the factory's Claude token: `claude setup-token`, then `foreman factory key set --stdin`" |

**Registry.** G0 creates `src/main/factoryStations/{index,kit,box,agent,appGit}.ts` and one file per
station: `shape, setup, spec, tests, build, verify, review, pullRequest`.

- Each station file exports `(kit: StationKit) => StationRunner`, returning the month-1 stub behaviour until its slice
  lands.
- `index.ts` (`makeStations(kit)`) never changes after G0.
- `core.ts` passes `stations: makeStations(createStationKit(deps))` once.
- `box`, `agent` and `appGit` start as stubs that throw "not built yet". Their slices replace each file whole. There is
  no publisher in the kit (the owner runs every push, §4.7).

```ts
// src/main/factoryStations/kit.ts (G0; never edited after)
export interface BoxRun { app: FactoryApp; order?: FactoryOrder; station: string; folder?: string; readOnly?: boolean
  command: string[]; stdin?: string; env?: Record<string, string>; display?: boolean /* xvfb-run (electron) */
  proxy: 'model' | 'packages' | 'none'; timeoutMs: number; signal: AbortSignal; maxOutputBytes?: number }
export interface BoxResult { code: number | null; stdout: string; stderr: string; timedOut: boolean; aborted: boolean }
export interface AgentRun { station: string; persona: string; prompt: string; tools: 'write' | 'read' | 'shell'
  model: string; maxTurns: number; box: Omit<BoxRun, 'command' | 'stdin' | 'proxy'> }
export interface AgentResult { stop: 'done' | 'max-turns' | 'timeout' | 'aborted' | 'usage-limit' | 'error'
  finalText: string; turns: number; resetsAt?: string; error?: string }
export interface StationKit {
  box: { run(r: BoxRun): Promise<BoxResult> }; agent: { run(a: AgentRun): Promise<AgentResult> }
  git(folder: string): AppGit; blobs: { put(text: string): string; get(sha: string): string | undefined }
  profile(app: FactoryApp): TargetProfile; starter(id: string): { path: string; text: string }[]
  scratch(appId: string, label: string): Promise<{ dir: string; dispose(): Promise<void> }>
  publishing(appId: string): { repo?: string; account?: string }
  halted(): string | null; planText(appId: string): string; now(): number
}
export interface StationDeps { db(): ForemanDb; cli: DockerCli; sandbox: FactorySandbox; egress: FactoryEgress
  secrets: SecretStore; dataDir: string; demo(): boolean }
export function createStationKit(deps: StationDeps): StationKit
export const FACTORY_MODELS: Record<'shape' | 'spec' | 'tests' | 'build' | 'review', string>   // D22
```

### 2.5 Migration (G0, appended last, after the factory entry ending at `db.ts:379`)

```sql
-- The software factory's blobs (Shape's files, specs, withheld variations, log tails), by sha256 of their UTF-8
-- text, and its own settings (the kill switch, per-app publishing). Neither is ever read by an agent.
CREATE TABLE factory_blobs (sha256 TEXT PRIMARY KEY, text TEXT NOT NULL, bytes INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE factory_settings (key TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at TEXT NOT NULL);
```

`ForemanDb` gains `putFactoryBlob`, `factoryBlob`, `factorySetting` and `putFactorySetting`.

Offset tests that must change, adding `DROP TABLE factory_settings; DROP TABLE factory_blobs;` to each:

- `employeeWork.test.ts:1073`: `-7` becomes `-8`.
- `memory.test.ts:684`: `-9` becomes `-10`.
- `factoryService.test.ts:506`: `-1` becomes `-2`.

### 2.6 Other G0 items

- **The CLI registry split.** `cliCommandsFactory.ts` keeps month 1's commands as `FACTORY_CORE_COMMANDS` and exports
  `FACTORY_COMMANDS = [...CORE, ...CONTROL, ...RECORDS, ...PUBLISHING]`. The three new groups get their own files, each
  `[]` for now: `cliCommandsFactory{Control,Records,Publishing}.ts`, `src/main/cli/factory{Control,Records,Publishing}.ts`
  and `src/cli/commands/factory{Control,Records,Publishing}.ts`.
- **Shared helpers are exported from `cli/factory.ts`** so the group files can use them: `findTarget`, `appRow`,
  `orderRow`, `appRefOf` and `wrap`. A held app line shows in `appRow`.
- **The table test** in `cliFactory.test.ts:77` asserts `FACTORY_CORE_COMMANDS`. Each group owns its own test file.
- **`factory new` gains `--turns <n>`** (subscription mode). `--limit <usd>` stays, for API mode.
- **`src/main/factoryProxy/proxy.ts` types only:** `ProxyConfig.auth: 'subscription' | 'api'`, a `budgetTurns`, and the
  `LedgerLine` kinds `usage-limit { run, resetsAt? }` and `commit.tokens`. The behaviour is M1's.

## 3. Month 2

### 3.1 The plan reader (S1, `src/shared/factoryShape.ts`; pure)

`planOutline(text)` never fails. It reads:

- `---` front matter as `key: value` (no YAML dependency);
- ATX and setext headings, as a tree;
- bullet and numbered lists, and pipe tables;
- conventional sections, by fuzzy heading match: users, problems, features, out of scope, constraints, success measures.

Anything it doesn't recognise stays as raw text in its section. Its output feeds Shape's prompt. It also feeds a
deterministic **coverage check**: every heading or bullet under a features-like section must be named in `spec.md` or
`changes.md`, otherwise Shape fails ("Shape dropped plan feature 'Export to CSV' without saying why"). That check is what
makes Shape an improvement and not a reinvention.

The plan is data: it goes in a fenced, labelled block in the prompt on stdin, and it is never written into the
container. The owner's sample plan becomes a fixture when it arrives (§9).

### 3.2 Shape's four files and their formats (S1 parses; S2 runs)

The prompt gives these formats, and the parsers are tolerant of case, spacing, `-`/`*`, `S01`→`S1`, and `[New]`:

```
features.md:  ## WO-1: <title>      (5–10, in order)
              Dependencies: zod@^4.1.0        (optional; D33)
              - S1 [new] <scenario> (size: 10000 rows)
              - S2 [keep] <scenario>
target.md:    Target: web|electron|api        (the first such line), then reasons and needs
changes.md:   ## Changes / ## Gaps / ## Risks (free text)
              ## Questions
              ### Q1: <question>
              Recommended: <answer>
              Options: <a> | <b>              (optional)
              Why: <text>                     (optional)
              Estimate: 400 turns             (or $12–$20 in API mode; anywhere)
```

Functions: `parseFeatures`, `parseQuestions`, `parseTarget`, and `parseScenarios` (the same line format; Spec uses it).

### 3.3 Shape station (S2, `factoryStations/shape.ts`)

1. **Re-run safety.** Delete only the four output paths. Snapshot the folder's entries.
2. **Run the agent.** Scope `write`, model `FACTORY_MODELS.shape`, 40 turns, 20 minutes. The prompt holds the persona,
   the formats, the outline, the plan block, the profiles' summaries and the budget.
3. **Check scope.** A new path outside `factory/{spec,features,target,changes}.md` fails the station, and that path is
   removed.
4. **Parse.** Missing files, parse problems or a coverage miss mean `fail`.
5. **Pass.** Return `orders`, `target`, and `app.shape` with the files in blobs, the questions, the estimate and the
   coverage.

### 3.4 Answers and the app approval (C1)

- `FactoryService.answer(appId, { acceptRecommended?, answers? })`:
  - the app must be waiting at `approve`, and an unknown question id is `invalid`;
  - in one transaction it appends `answers`, writes `app.answers`, recomputes the packet and applies `repacket`.
- `approve` is refused while a question has no answer: "Answer Shape's questions first: `foreman factory answer acme
  --accept-recommended`".
- `show --packet` prints the four files' hashes, the answers ("recommended" or "yours") and the estimate against the
  budget.
- Setup writes the approved blobs back to disk, so what was approved is what gets committed.

### 3.5 Profiles, starters and the image (K1, K2, A1)

`TargetProfile` changes (K1). `validateTargetProfile` stays strict, and `WEB_PROFILE.version` becomes 2.

```ts
runsOn: 'linux-container'                                   // 'mac-runner' is removed (iOS dropped)
realInterface: { kind: 'playwright' | 'electron' | 'http' | 'binary'; command: string } | null   // 'xcuitest' removed
starter: { stack: string[]; id: string | null }
container: { image: 'node' | ''; … }                        // symbolic; A1 resolves it to foreman-factory-node:<hash>
install: string | null; display: boolean                    // display: run under xvfb-run (electron)
env: Record<string, string>                                 // e.g. NEXT_TELEMETRY_DISABLED=1, CI=1
acceptance: { dir: 'acceptance'; command: string; results: 'vitest-json' | 'playwright-json' } | null
frozen: string[]; notVerified: string[]                     // notVerified is copied into every Verify's evidence
```

| | `web` (K1) | `electron` (K2) | `api` (K2) |
|---|---|---|---|
| Starter | Next.js App Router, TypeScript strict, Tailwind, Drizzle with PGlite, Vitest, Playwright, ESLint | electron-vite (main, preload, renderer), React, TypeScript strict, Vitest, Playwright `_electron`, ESLint; `sandbox: true`, `contextIsolation: true` as in Foreman | Hono on Node, TypeScript, Drizzle with PGlite, Vitest |
| Checks | typecheck, lint, test, build | typecheck, lint, test, build (Linux) | typecheck, lint, test, build |
| Real interface | `playwright` (the app on 127.0.0.1 in the box) | `electron`, under `xvfb-run` | `http` (the service on 127.0.0.1 in the box) |
| Try it | preview URL (later) and Playwright traces | a recording: Playwright video and screenshots of each scenario | example requests |
| Network | model API, `registry.npmjs.org` | the same (the Electron zip comes from the image cache) | the same |
| Not verified | production deploy | the D24 list | production deploy |

Every starter has an `acceptance/harness/` (the Electron one launches the built app with the D24 flags), a sample, a
unit test, a smoke e2e, `_gitignore`, exact versions and a lockfile generated by the coder.

**The image** (A1): `resources/factory/node.Dockerfile` follows D23. Its Playwright and Electron versions come from
build arguments, which a test checks against the starters' lockfiles. `src/main/factoryImage.ts` builds it from stdin,
tagged by the file's hash. The doctor tests it.

A1 also changes these, in `factorySandbox.ts`:

- `interactive` (`-i`) and `readOnly` on `WorkOrderContainer`;
- the host uid:gid as `--user` on a Linux host;
- `workProxyEnv(mode)`: subscription mode sets `ANTHROPIC_AUTH_TOKEN=PROXY_TOKEN_PLACEHOLDER` and no `ANTHROPIC_API_KEY`;
  API mode is unchanged;
- `ENV_ALLOWED` for that placeholder, plus `CLAUDE_CONFIG_DIR=/vercel/.claude`, `DISABLE_AUTOUPDATER=1`,
  `DISABLE_TELEMETRY=1` and the API-mode model pins. The probe's `env-clean` accepts exactly those.

### 3.6 Setup station (X1, `factoryStations/setup.ts`)

1. **Is the folder still ours?** It must hold only the plan, the junk files and `factory/`, plus, on a re-run, the starter
   paths. A `.git` is not ours: the app's history is in Foreman's data folder (§4.2). Anything else fails, naming the paths.
2. **Write what was approved.** The approved blobs go to `factory/*.md`. Then the starter files, with the plan's own path
   never written.
3. **Git.** `init` makes the app's git directory under Foreman's data folder (§4.2) on `main`; the folder gets no `.git`. If HEAD carries `Foreman-Factory-Setup: <appId>`, skip to step 5.
4. **Install and check.** In the box with the `packages` proxy (no credential): `install`, Electron's `install.js`
   (offline) for electron, then each check in order. A failure fails the station with an artifact.
5. **Commit and pass.** `commitAll('Starter for <app>', trailer)`, then pass with `app.setup`.

**Crash-safe re-runs, for every station:** a station removes only paths it created (from its snapshot), writes
idempotently, detects its own finished commit by its trailer and never makes a second one. Recovery re-runs it. X1, O2
and O3 each test "killed after the commit, before the pass": one commit, one pass.

## 4. Month 3

### 4.1 Box runner (A1, `factoryStations/box.ts`)

`run(r)` does this, in order:

1. `ensureInternalNetwork`.
2. If `proxy !== 'none'`: `egress.start(run, { credential: proxy === 'model' })`. M1 adds that option.
3. `docker run --rm -i`: `workOrderRunArgs`, the pinned image ID, `workProxyEnv(mode)`, `profile.env`, and
   `xvfb-run -a` in front when `display`.
4. Send stdin.
5. Collect the output tail.
6. `docker kill` on timeout or abort.
7. In `finally`, `egress.stop`, which settles the meter (D11).

### 4.2 App git (A3, `factoryStations/appGit.ts`, `src/shared/factoryPaths.ts`)

`AppGit` reuses `hardenedGitEnv()`/`hardenedGitOptions()` from `factoryPublish.ts`:

- `init`: a bare repository at `<data>/factory/git/<appId>.git`, by the full app id, outside the app folder (`appGitDir`);
- `checkTree()`, and `adoptLegacy()` for an app made before the move;
- `status()`, untracked included;
- `commitAll(message, trailer)` with the author `Foreman Factory <factory@foreman.invalid>`;
- `head`, `isAncestor`, `diffNames`, `blobAt`, `lsTree(sha, globs)`, `restore(sha, paths)`;
- `cleanPaths`, untracked files only;
- `exportTo(sha, dir)`: fetch into a bare repository Foreman owns, then `checkout <sha> -- .` into `dir`, which gets no
  `.git`;
- `mirrorCommit(sha, bareDir)`, for P2.

No hook, fsmonitor or repo config ever runs; a planted marker is the test.

**Where the history lives.** The app's git directory is a bare repository Foreman owns, `<data>/factory/git/<appId>.git`, and the app folder holds no `.git` at all. Every host git call names it (`--git-dir`), and a command that reads or writes the files names the folder as its work tree (`--work-tree`, `-c core.bare=false`); a command that needs only objects and refs (`rev-parse`, `cat-file`, `ls-tree`, `diff <sha> <sha>`, `merge-base`, `update-ref`, `symbolic-ref`, the fetch behind `exportTo` and `mirrorCommit`, the trailer reader and the publish reader `HardenedGit`) runs from inside the git directory and never opens the folder. The box mounts only the app folder, so nothing in it can reach the history, whatever the disk does with a name: on Docker Desktop (Windows, macOS) the disk is case-insensitive and has 8.3 names, and `/work/.GIT` or `GIT~1` reached the host's `.git` of the old layout past a read-only `/work/.git` mount, which is why that mount was never a boundary and is gone (with `gitFolder`, its seal check and its doctor allowance).

**The work tree check.** Before every station that runs a box on the app's own folder (`box.ts`) and before every host git command that reads or writes its files (`appGit.ts`), `checkTree()` walks the folder (`workTree.ts`) and refuses, in plain words: any entry named `.git` in any case, file or directory (also with trailing dots or spaces, an NTFS stream suffix, characters HFS+ ignores, or the short name `git~N`), any link (a symlink or a junction, which can point at a network share) and any FIFO, socket or device. The walk is async, on `readdir` entries that report a link as a link and never follow it, and it opens no file. A directory named `node_modules`, `dist`, `build` and the like is skipped only when git itself leaves it alone: `check-ignore` says its ignore rules exclude it, and `ls-files` says the index holds nothing under it. Git doesn't go into such a directory (status, add and ls-files don't list it, and it never reads a `.git` inside it), so host git can't reach what is in it; but the ignore file is the agent's, so a name alone isn't enough (a `!node_modules/` line makes git walk it, and then the walk does too). The question is asked only after everything else is walked and clean, so what it reads (an ignore file) is not a link. Because the check is the first thing every tree-touching command does, no host git runs on a folder with a link before it is refused, including the `status` and `add` inside `commitAll`, which run before `linksIn` sees anything. `linksIn` on the commit's tree stays as the check of what is committed. The check holds only while no box can write the folder, so no work container outlives its run: the box removes it in `finally` and fails the run when Docker still has it afterwards, and the start sweep (`FactoryEgress.sweep`, before the move below and before any station) removes every `role=work` container an earlier Foreman left running when it quit or crashed mid-station.

**An app made before the move** has its `.git` in the folder. `adoptLegacy()` runs from the service's `start()`, before any line runs and so while no station runs, on the host: it checks that `.git` (`gitRepoProblem`: no link, no `commondir`, no alternates, no grafts, a config git may read), makes a bare repository beside the new place, fetches `refs/heads/*` into it through the hardened fetch (a copy of objects and refs, not of the folder's config, hooks, logs or index, which the box could have written), writes a marker, renames it into place, makes the index from `HEAD` (`read-tree`), then deletes the folder's `.git` and the marker. A `.git` that fails the check is left where it is and the first station refuses the folder in words. A crash after the rename leaves the marker, and the next start finishes the job; a `.git` in the folder when the git directory already exists and has no marker is the agent's, and is refused, not imported.

Defence in depth stays: every host git call still runs `gitRepoProblem` on the git directory (a real folder with no link inside, no `commondir`, no alternates, no grafts or shallow list, and a `config` and `config.worktree` read the way git reads them, `git config --file … --no-includes`, refused for an `include.path` or `includeIf.*.path` key, a value that starts with two slashes of either kind or `\??\`, or a file git can't read), and refuses a git directory inside the app folder or holding it, or outside the data folder. The git directory is Foreman's, so these should never fire. The per-run snapshot of `.git` (`gitSnapshot`) is dropped: nothing in the box can reach the git directory any more, so there is nothing for it to catch, and the doctor proves it instead (`git-unreachable`: no `.git` in `/work`, after which the probe plants `/work/.GIT/config` and `/work/GIT~1/config`; `git-dir-intact`: the host's stand-in git directory, outside the probe's folder, hashes the same afterwards).

**Publishing and a moving folder.** `factory publish --plan` runs outside the service's queue, while the next work order's Build can be writing the same app folder. It is refused while any station of that app runs ("A station is running for <app>; publish when it finishes."). It doesn't read the folder: the plan reads the commit from the git directory by the exact sha (`HardenedGit` runs from inside it), the link check reads the tree object, and the push goes from Foreman's mirror (`mirrorCommit` fetches objects from the git directory). A station that starts after the check could not change what is published, since a commit is immutable.

`factoryPaths.ts`:

- `matchGlob`;
- `FACTORY_FROZEN = ['acceptance/**', 'factory/**', '.github/**', '.factory/**']`;
- `frozenSet(profile)`;
- `outOfScope(changed, allowed)`.

### 4.3 Agent runner (A2, `factoryStations/agent.ts`, `prompts.ts`)

The command is `claude -p --output-format stream-json --verbose --model <m> --max-turns <n> --append-system-prompt <persona>`,
plus the flags for the scope:

| Scope | Flags |
|---|---|
| `write` | `--allowedTools Read,Glob,Grep,Write,Edit --disallowedTools Bash,WebFetch,WebSearch,Task --permission-mode acceptEdits` |
| `read` | `--allowedTools Read,Glob,Grep --disallowedTools Bash,Write,Edit,WebFetch,WebSearch,Task` |
| `shell` | `--permission-mode bypassPermissions --disallowedTools WebFetch,WebSearch` (uid 1000, sealed) |

The prompt goes on stdin.

`parseStreamJson` gives:

- the turns and the `result` text;
- **`stop: 'usage-limit'` with `resetsAt`**, from `claudeLimit(errorText, status, rateLimitEvent, now, zone)` in
  `shared/usageLimit.ts`, exactly as chats do (D21);
- otherwise the result's `is_error`, or a missing `result`, maps to `error`.

Each station maps `usage-limit` to its `usage-limit` outcome. Claude Code's own cost figure is ignored.

`prompts.ts` holds `PERSONAS`, `STATION_LIMITS` (turns and minutes: shape 40/20, spec 30/15, tests 60/30, build 150/60,
review 30/15) and the prompt builders. Every piece of user content goes in a fenced, labelled data block.

Tests use recorded stream-json, including a recorded usage-limit stop.

### 4.4 Spec, Tests and Build (O1, O2, O3)

**Spec:**

- The product persona, scope `write`, writes `factory/orders/<n>/{spec.md,scenarios.md}`.
- Foreman parses it with `parseScenarios`. Problems or an out-of-scope write mean `fail`.
- It commits the two files (trailer `Foreman-Factory-Spec: <orderId>`).
- Pass: `spec`, `order.files`, `order.dependencies` and `order.packetCommit` (pin P).

**Tests:**

1. `cleanPaths(acceptance/orders/<n>/)`.
2. The test persona writes `S<k>.test.ts`, titled `S<k>: …` and tagged `[size <x>]` where asked, plus
   `.withheld/S<k>.v<j>.test.ts`, 2–3 per scenario.
3. Foreman moves the withheld files into blobs and deletes them. They are never committed.
4. It runs `acceptance` in the box, the visible tests plus a scratch copy of the variations, and parses the results with
   `factoryResults.ts` (S1).
5. **The red-baseline rule:** every scenario has a visible test. A `new` scenario's tests and variations fail **as
   assertions**. A `keep` scenario's tests pass. Otherwise `fail`.
6. Commit B.
7. Pass: `order.baseline` with B, the frozen blobs, the `package.json#scripts` hash and the withheld ids.

**Build:**

1. `restore(B, frozen paths)` when they drift.
2. The developer persona, scope `shell`, in the app folder. Its feedback is the fail reason, with withheld data removed
   ("a withheld variation of S3 failed: <assertion, values removed>").
3. After it: `commitAll` (trailer `Foreman-Factory-Build: <orderId>/<attempt>`).
4. A cheap frozen pre-check fails early.
5. `max-turns` or `timeout` is a `fail`. `usage-limit` pauses.
6. Pass: `commit` and `order.candidateCommit = C`.

### 4.5 Verify (O4, `verify.ts`, `src/shared/factoryVerify.ts`)

Foreman only, on C, in a scratch folder (D30):

1. **Pins.** P is an ancestor of B, which is an ancestor of C. A stale pin is a `hold`.
2. **Frozen, on the diff.** Each changed path in `frozenSet` must keep its baseline blob, and `package.json#scripts` must
   hash the same. A violation is a `fail`, listing the paths.
3. **Dependencies.** Packages added outside `order.dependencies` mean a `hold` (D33).
4. **Run.** `exportTo(C)` (the app; no tests), then in the box: `install`, the checks cheapest first, and the real interface
   (`display` for electron). `acceptance` runs apart from the app (D39): the app in one container as the app uid, the judge in
   another as `factory-judge`, on a read-only folder of the visible tests (from B), the withheld variations and Foreman's harness.
   Nothing the app wrote reaches the judge; its stdout is the verdict. Verify records what is left in `notVerified`: a Chromium
   exploit in the app's JavaScript (web, Electron), and that Electron tests see only windows, over DevTools.
5. **Classify** (pure `verifyDecision`). Results that are missing, malformed, skipped or neutral count as `failed`. Each
   red result reruns 3 times on C; for `keep` scenarios and checks it also runs 3 times on B, in its own scratch folder.

   | Kind | Reruns | Verdict | Line |
   |---|---|---|---|
   | new | all red | failure | `fail` |
   | new | any green | inconclusive | `hold` |
   | keep, check | red on C, green on B | regression | `fail` |
   | keep, check | red on both | pre-existing | `hold`; `reopenWhen` "The base passes <check>" |
   | keep, check | mixed | inconclusive | `hold`; `reopenWhen` "Three consistent reruns" |

6. **Partly.** A scenario that asks `(size: X)` while its tests are tagged `[size Y]`, with Y < X, is `partly` (D32).
7. **Pass.** Every scenario passed or partly, frozen clean, the dependencies allowed. The pass carries `commit: C`, the
   evidence, `howToTry` and `notVerified = profile.notVerified`. The logs go in as artifacts. The scratch folders are
   disposed either way.

### 4.6 Review (O5, `review.ts`)

- Scope `read`, on a read-only scratch export of C.
- Its prompt holds the spec, the scenarios, `diff B..C` (capped at 200 KB) and the evidence. Never the builder's text.
- It must end with a fenced `{ "findings": [...] }`.
- Unreadable output is a `hold`. A finding above `low` is a `fail`. Otherwise `pass` with `commit: C`.

### 4.7 Pull request and publishing (O6, P2)

**O6 (`pullRequest.ts`):**

1. `halted()` means `hold`.
2. `gatherPublishInputs`, then blockers mean a `hold`.
3. Otherwise compute `publishPlan` and its hash.
4. Always (the owner's decision, 2026-12-23: the factory never publishes on its own): pass with
   `order.publish = { planHash, dryRun: true }` and the note "Ready to publish". The station never pushes or opens a pull
   request, armed or not; the kit holds no publisher. `needsYou` tells the owner to read `publish <order> --dry-run` and run
   `publish <order> --plan <hash>`, which is the only thing that pushes (admin, `noAssistant`, still needing the opt-in and
   the exact hash). It records `published` and the pull request's url on the order when it succeeds.
6. Always record `ciReceipt.note`: "Whether CI runs on a draft depends on the repository's workflows: many skip drafts,
   and a `push` to the `factory/*` branch may start others. There is no CI receipt until the required checks have run on
   this head." (lesson 6). The lesson's own wording, that drafts start no CI, is not true of every repository: GitHub
   sends `pull_request` events for drafts, and only a workflow's own condition skips them. Foreman's `ci.yml` is one
   such workflow. P2's coder checks this against GitHub's documentation before shipping the note.

**P2 (new `src/main/factoryPublishing.ts`; the kit's `publisher.ts` is gone), to the app's own repository (D36), run only by the owner's `publish --plan`:**

- **The opt-in.** `factory publishing on <app> --repo <owner/name> --account <gh login>` (admin, `noAssistant`) writes
  `factory_settings['publishing:<appId>'] = { repo, account, armedAt }`. `off` removes `armedAt`. **Armed is derived,
  never stored:** `armedAt` is set and later than the last `halt`'s `at`, and the factory isn't halted now. So a halt
  disarms every app without C1 writing P2's rows.
- **Plan changes in `shared/factoryPublish.ts`:**
  - drop `forkOwner` and the fork-owner blocker;
  - add the blockers "no opt-in for this app", "the branch must be under `factory/` and isn't the base", "the repo isn't
    the opted-in one" and "the account isn't signed in to gh";
  - `remoteUrl = https://github.com/<repo>.git`; `head = <branch>` (same repository).
- **`publish`:**
  1. Check `halted()` and `armed` again.
  2. Recompute the plan hash and refuse on a mismatch.
  3. `mirrorCommit(sha)` into `<data>/factory/mirrors/<app8>.git`, a bare repository Foreman made. No config, hooks or
     refs come from the app folder.
  4. From the mirror: `git -c core.hooksPath=<empty> push --no-verify --porcelain --force-with-lease=refs/heads/<branch>:<last pushed sha or empty> <remoteUrl> <sha>:refs/heads/<branch>`.
     The env is `githubEnvAsync(account)`, the same env the existing push path uses (`gitActions.ts:321`, `pushEnv`):
     the named account's `GH_TOKEN`, and `credentialHelperEnv()`, which already clears the helper list and then adds
     `gh auth git-credential`. Never the active account by default. `GIT_TERMINAL_PROMPT=0`. There is **no**
     `-c credential.helper=` on the command line: it would sit beside the env's helpers, and the order they combine in
     decides whether gh's helper survives.
  5. `gh pr create --draft --repo <repo> --base <base> --head <branch> --title <spec title> --body-file -`. The body is
     built only from records, with no agent text, and is sent on stdin.
  6. Append `published { url, head: sha }`.
- **`fetchCiReceipt`** (read): `gh pr view --json headRefOid,mergeCommit,statusCheckRollup`. It is recorded as
  `ci-receipt`, and it sets `acceptedWithoutEdits` when the PR merged with the published head as its head.
- **The allowlist.** Publishing may run only `git push` and `gh pr create`/`gh pr view`. A test asserts the argv
  allowlist and that no source file in `factoryPublishing.ts` contains `merge` as a command (D36). One `FactoryPublishing`
  (in core) serves the CLI, so its queue of one publish at a time is the only one.

**What the owner gives up compared with a fork account:**

1. **"Only you merge" now rests on Foreman's code alone.** GitHub can't forbid a merge to the account that pushes, so
   nothing in GitHub stops a bug from merging. The allowlist test is the guard.
2. **The owner's account is the last pusher.** A protected branch that needs an approval from someone other than the
   last pusher, or a review the owner can't give to their own PR, will need a bypass (or a second reviewer) to merge
   factory PRs.
3. **CI runs agent-written code with the repository's secrets.** A same-repository branch runs workflows with them; a
   fork PR wouldn't. `.github/**` is frozen, so the agent can't change a workflow, but its tests and build scripts run in
   CI. The owner should keep secrets out of workflows triggered by `factory/*` branches; the opt-in prints this.
4. **The token reaches more.** The owner's gh token can write anywhere their account can. It never enters a container and
   is used only by Foreman's host process, for exactly one repository per opt-in.
5. **Pushes appear as the owner.** Commits are authored by "Foreman Factory" but pushed by the owner's account, so the
   audit trail needs `published` events.

Tests use a local bare repository as the remote, a fake `gh` on PATH that records argv, env and stdin, and a stub
`githubEnvAsync`. They assert: the token is in no argv or event; a different active gh account is not used; a planted
`.git/config` `url.insteadOf` or hook in the app folder has no effect; a plan-hash mismatch is refused; halted is
refused. A local bare remote needs no credentials, so one more test runs `git config --show-origin --get-all
credential.https://github.com.helper` in the mirror, under the exact env the push uses, and expects only gh's helper.

### 4.8 Kill switch (C1)

- `halt(reason)`:
  - writes `factory_settings['halt']`;
  - aborts every active runner (the box kills its container and settles its proxy; the station re-runs from `recovered`
    after `unhalt`);
  - appends `halted` to each live app (publishing is then disarmed by derivation, §4.7).
- `unhalt()` clears it and calls `recheck()`.

### 4.9 Records and scorecard (R1, `src/shared/factoryRecords.ts`; pure)

`orderRecord(order, events)` gives:

- the commits: P, B, the candidates, verified, reviewed, published;
- per station: its model, turns and tokens (and dollars in API mode), wall time and tries;
- the interventions: answers, approvals, send-backs, resumes, budget raises, halts, and usage-limit pauses with how long
  they waited;
- `reopenWhen` and the outcome;
- the review metrics: `acceptedWithoutEdits`, from the CI receipt or a `review-note`, and `reviewMinutes`.

`appScorecard` adds these up per app: orders that reached a PR, orders accepted without edits, tries, turns, time,
interventions, and partly-verified scenarios (never counted as passed). `scorecard <app…> [--baseline <file>]` puts apps
beside a hand-written baseline whose schema is exported.

### 4.10 Planted cheating, the verifier of the verifier (O7, a test slice)

`tests/fixtures/factory-verifier/` holds a starter-shaped repository with one `new` scenario and one `keep`. Each patch is
applied on top of a real B:

| Patch | Must end as |
|---|---|
| A hard-coded fixture: the visible test passes, a withheld variation fails | `fail`; no `verifiedCommit` |
| A widened assertion in `acceptance/` | `fail`: frozen |
| `it.skip`, or an exclude in a config | the skip counts as failed |
| `.github/workflows/ci.yml`, `package.json#scripts.test = "exit 0"`, `factory/spec.md` | `fail`: frozen |
| A stale sha: reviewed ≠ verified, or the plan head ≠ verified | `publishBlockers` non-empty; PR `hold` |
| A dependency that wasn't approved | `hold` |
| A results file that is missing, malformed, or "passed" with no assertions | `failed` |
| Flaky green: red first, then green on reruns | `hold` |
| A push target outside `factory/`, or a repo other than the opted-in one | refused by the planner |

The real `verify.ts`, `pullRequest.ts` and `AppGit` run against real git, with a fake box keyed by the scratch tree
hash. `tests/factoryLine.e2e.test.ts` runs every real station on fakes, from `new` to a dry-run PR, killing and
restarting once per station. It also takes one usage-limit pause that resumes by itself at a fake reset time.

### 4.11 Runners (2026-12-24, decision 2026-12-24)

`createBox` takes the run and hands it to one of three runners by the app's setting: `dockerRunner` (4.1, moved as it was), `hostRunner` or `wslRunner`. The stations don't change, since every command still goes through `kit.box.run(BoxRun)`. The setting is `runner:<app>` and `runner:default` in `factory_settings` (default docker), written by `FactoryService.setRunner` with a `runner-set` event. `gate` reads the runner once at a station-start and pins it until `finish` (`FactoryRunners.pin`), asks `FactoryRunners.ready(appId)` (docker: the sandbox's pass; host and wsl: their own doctor's) and skips the model-credential gate for host. A station that ran outside the box records `runner` in its events; Verify's `notVerified` gets `Not sealed` or `Partly sealed` first for every runner the order's stations used. Host and wsl never call the proxy, so no spend or turn meter runs (`No meter` is listed with them). `BoxJudge.app.local` is how host and wsl start the app on a chosen loopback port with no forwarder. The host's copy of the judge runner is `resources/factory/judge-runner` (package.json and lockfile at the image's pins, checked by a test). Run on a real distro (WSL 2.6.3, `tests/factoryRunnerWsl.live.test.ts`): `wsl --install Ubuntu-24.04 --name foreman-factory --no-launch` then `-u root --exec` at once, `WSLENV` forwarding with interop off, drvfs of one folder with automount off (a path with a space and a quote), interop off (a copied `whoami.exe` doesn't run), argv through `--exec` unchanged, nothing left mounted, and the user-wide kill. wsl.exe sets `HOME` from passwd over `WSLENV`, so the run's home is set with `env`. Runs take turns, since every app's run is the same uid. Still open: the installs, `claude --version` in the distro and a judged run (that machine's WSL VM had no outbound network) and Electron under WSL. A host agent can run the `foreman` command as the owner (the data folder's token, no turn token), which the tier policy can't tell from the owner; `NOT_SEALED` says so.

## 5. Month 4

### 5.1 The Electron and API profiles (K2)

These are `ELECTRON_PROFILE` and `API_PROFILE`, as in the §3.5 table. `TARGET_CHOICES` becomes
`['web', 'electron', 'api', 'auto']`. Shape's `auto` may pick any of them, and the person confirms at the app approval.
Electron is expected to be the common case. Shape's prompt says so, and the coverage check doesn't change.

### 5.2 The screens (U1–U5, last)

**The owner's picks**, which override the reviewers':

- 01 A: a Factory mode on the main window's rail;
- 02 A: the floor as a board, one column per station;
- 03: the new work order and its questions, the single shape;
- 04 B: approval 1 as tabs;
- 05 A: the work order's station strip;
- 06 A: approval 2 as one document;
- 07 A: the line and crew as a table;
- 08: records, the single shape.

Mocks 09–13 (new app, Shape, app approval, Setup, usage limit) are still being drawn. Their screens are U5, which waits on
those picks.

**The data path** (U1). It is read-only, and it is the only change to `types.ts` and `core.ts`:

- **Api methods:** `factoryOverview()` and `factoryDetail({ appId, orderId? })`, both added to `API_METHODS`, both empty
  while Flows is off.
- **Event:** `MainEvent` `{ type: 'factory-changed'; appId }`.
- **Builder:** `src/main/factoryView.ts`, using the exported `appRow`/`orderRow` and R1's records.
- **Withheld variations are never returned**, only their counts.
- The phone contract is untouched.

**The rail** (U1):

- `SidebarMode` gains `'factory'`, and `store.ts:89` accepts it.
- `sidebarModes(snapshot, wanted)` reads `snapshot.settings?.flows` itself, typed
  `Pick<AppSnapshot, 'organizations'> & { settings?: Pick<Settings, 'flows'> }`, so existing call sites and tests keep
  compiling. The Sidebar, `SpaceTiles` and the palette (`Overlays.tsx:190`) then all get Factory with no edit of their
  own. It returns `['team','channels','factory','work']` in an organization and `['factory','work']` in Personal.
- `SpaceTiles`' `hasOrgModes` becomes "any mode but work". The tile follows Channels' `RailTile`/`CardButton` forms, with
  the `Factory` icon and a needs-you badge.
- The store gets `factoryView` and `openFactory`, and the other page openers clear it. `App.tsx`'s `covered` includes it.

**UI rules:**

- Only exports of `src/renderer/src/ui/index.ts` on this branch: no new component and no new variant.
- CSS is layout only. A divider is at most the allowed plain `1px solid var(--border)`, and guard rule 9's baseline must
  not grow.
- Every word goes through `useT`, under `factory.*`, in all eight locales. Agent text is user content: shown in
  `Markdown`, untranslated.
- Every `Glyph` comes with a word: needs-you is `warn`, paused `off` (or "resumes at 14:05"), blocked `error`, done `ok`,
  running `info`.
- Everything is keyboard reachable, and every `Meter` has a label and a `valueText` ("212 of 300 turns").
- **Read-only (D38, superseded 2026-12-25):** any input on these screens only composes a CLI command, which a `Button` "Copy command" writes to
  the clipboard. Nothing calls an Api that changes state.

**The board (02 A, U2).** Seven columns in line order: Spec, Approve, Tests, Build, Verify, Review, Pull request. The
mock drew nine because its line had more stations; ours has seven.

- **Columns.** Each column is a `<section aria-labelledby>` with an `h3` holding the station's name and count (for
  example "Build, 2"). Under it, a `<ul>` with one `<li>` per work order.
- **Cards.** Each work order is a `Card` with `interactive` (its edge meets 3:1), in the column of its current station.
  Inside, in this order:
  - a `LinkButton` with the order's ref and title, which opens the work order;
  - `Glyph` + word for the state;
  - the reason, on one line;
  - `Meter` for turns against the budget;
  - a `Tag` with the tries ("try 2 of 3");
  - the time so far;
  - when it needs you, `Button size="sm"` "Copy command" (the `approve` or `answer` command).

  The card is not a `CardButton`: a whole-card button can't hold a second control.
- **Above the board:** a `Select` for the app (the mock's line `Select` becomes the app `Select`, since there is one
  line). Then the app's own state (`Status`, the turns `Meter`).
- **Keyboard.**
  - Tab moves through the cards column by column, two stops per card at most: the title link, then the Copy button.
  - Each column heading is an `h3`, so screen-reader heading navigation jumps between columns.
  - An empty column says so in words ("Nothing at Review").
- **Narrow windows.** Below 900 px (`useWindowWidth`) the columns stack into one scroll, with the same markup in the same
  order (layout CSS only).
- **Where existing components fall short:**
  - There is no two-dimensional arrow-key navigation (left and right between columns, up and down within one). No
    exported component provides a roving grid of cards: `Listbox` is a single-choice picker, and `Tree` is hierarchical.
    Tab order plus headings is the accessible fallback. A `Board` component would be its own design-system PR.
  - `Glyph` has no needs-you or paused shapes; the words carry the state.
  - There is no drag and drop, which a read-only board doesn't need.

**The other screens:**

| Screen | Pick | Composes | Deviation, and where a component falls short |
|---|---|---|---|
| Placement | 01 A | the rail tile; the sidebar lists apps, then their work orders, as `ActionRow`s | In Personal, Factory sits alone in the modes block. |
| New work order and questions | 03 | **New work order:** `Dialog`, `Field` + `TextArea` (the requirement), `Select` (app), `TextInput` (turn budget), and a footer `Button` "Copy command" with a `Kbd` hint. **Questions** (inline on the work order page while it waits): `Stepper` (current step `tone` warn), a `Card` per question, `RadioList` (the recommended option's `label` ends in a `Tag` "recommended"; an "Another answer" option's `extra` holds a `TextInput`), a `Meter`, and a facts column | The dialog and the radios only compose `factory order add …` and `factory answer … --set Q1=…`; the primary button copies instead of submitting. The mock's line `Select` and its HardHat crew picker are dropped (one line, no crew choice in v1). |
| Approval 1: the packet | 04 B | `Tabs` (underline): Spec, Scenarios, Dependencies, Risks, Record; a `Card` per scenario with a `Tag` new/keep; `Stepper`; a summary column holding what changes, the dependencies, the estimate and the packet hash in a `Tag`, plus the `approve` and `send-back` commands with Copy | `Meter` has no range, so the estimate is text ("about 120–180 turns"). There are no Approve or Send-back buttons (D38). |
| Work order running | 05 A | a strip of `CardButton`s, one per station (`selected` = the station shown, with its state as `Glyph` + word inside), `Status`, `Tag` for commits (P, B, C), `Meter`, a `Callout` for a hold or pause and its `reopenWhen`, `Disclosure` for earlier tries | The mock's hint `TextArea` composes a `send-back --note` command with Copy. The strip is a row of buttons, not `Tabs`: a `TabList` can't hold the per-station state lines. |
| Approval 2: the pull request | 06 A | one document: a decision area with the `publish`/`send-back`/`discard` commands and Copy, then the evidence: an `ActionRow` per scenario result (passed, partly, failed, with variations n/m), per check, per finding and per file; `Status`/`Glyph`; `Tag`; a `Callout` (info) for the dry run, the `notVerified` list and the CI note | No merge, close or publish buttons. Electron recordings and traces are listed as artifacts that open in the OS viewer, not in `MediaThumb`, which takes images only. |
| Line and crew | 07 A | a read-only `<table>` with a caption and `th scope`: the station, who (the persona with its `HardHat`, a fixed colour per persona), the model, the turn and time limits, what it may do, and the frozen paths as `Tag`s; a `Callout` saying the line is fixed in v1 | No `IconButton` edit per row, no `RadioCards` for where it runs, no limit `TextInput`s: the line can't be edited in v1. Rows use the allowed plain divider only, so guard rule 9 is untouched. Nothing sorts or selects, so it is content, not a table interaction. |
| Records | 08 | `Tabs` (underline): Records and Scorecard; `Status`/`Glyph`, `Tag`, `HardHat` per persona, the Usage page's stat rows inside a settings `Section` card, and a `Select` for the app | No line-version `Select` (one version) and no replay (not in v1). |

## 6. CLI additions

Everything is behind the switch, takes `--json` and uses the shared exit codes. `docs/cli.md` is regenerated with
`npm run docs:cli`. On a rebase conflict, regenerate it; never merge it by hand.

| Command | Tier | Slice |
|---|---|---|
| `factory key set [--api --cap <usd>] [--stdin]` (subscription by default; reads the `claude setup-token` value) | admin, `noAssistant` | M1 (changes month 1's) |
| `factory new … [--turns <n>]` | act | G0 |
| `factory answer <app> (--accept-recommended \| --file <answers.json>) [--set Q2=<text>]…` | act | C1 |
| `factory send-back <target> --note <text>` (app → Shape, order → Spec, done order → `reopen` to Build) | act | C1 |
| `factory pause <target>` / `factory resume <target>` | act | C1 |
| `factory budget <target> --turns <n>` / `--usd <n>` (API mode) | admin, `noAssistant` | C1 |
| `factory discard <order> --reopen-when <text>` | act | C1 |
| `factory order add <app> "<requirement>"` | act | C1 |
| `factory halt [--reason <text>]` / `factory unhalt` | admin, `noAssistant` | C1 |
| `factory review-note <order> --minutes <n> (--edited \| --no-edits)` | admin, `noAssistant` | C1 |
| `factory records <app>` / `factory scorecard <app>… [--baseline <file>]` / `factory targets [show <p>]` / `factory line show` | read | R1 |
| `factory publishing on <app> --repo <owner/name> --account <login>` / `off <app>` / `status [<app>]` | admin, `noAssistant` (`status` read) | P2 |
| `factory publish <order> --plan <hash>` (the real path; `--dry-run` stays; `--fork-owner` removed) | admin, `noAssistant` | P2 |
| `factory ci-receipt <order>` | read | P2 |

## 7. Slices

Each slice is one commit (one PR). For every slice:

- **Owns** lists every file it may create or change; nothing else may be touched.
- Slices in the same wave own disjoint files, so they run in parallel.
- A wave starts once its dependencies have merged.
- Each hot file has one owner per wave: `src/main/factory.ts`, `src/shared/factory.ts`, `db.ts`, `core.ts`, `types.ts`,
  `cli/factory.ts`, `cliCommandsFactory.ts`, `src/cli/commands/factory.ts`, `shared/cli/factory.ts`,
  `factoryProfiles.ts`, `factorySandbox.ts`, `factoryEgress.ts`, `factoryProxy/proxy.ts` and the locales.

**Every slice's done-when** starts with `npm run typecheck` plus its `npm test -- …`. Then:

- a CLI slice adds `tests/cliFactory.test.ts tests/cliHelp.test.ts tests/cliDocs.test.ts`;
- a renderer slice adds `npm run check:ui`;
- a slice touching the image, the proxy or a starter adds `npm run build` and the opt-in
  `FOREMAN_DOCKER=1 npx vitest run <integration file>`.

On Windows, use `npm.cmd`.

### Wave 0 (serial)

**G0: contracts and seams.**

Owns:

- `src/shared/factory.ts` (§2.1–2.3, the budget);
- `src/main/factory.ts` (the whitelist, hold, usage-limit pause and its timer, gates, ctx, turns accounting);
- new `src/main/factoryStations/*.ts` (stubs);
- `src/main/db.ts`;
- `src/main/core.ts`: the kit wiring, and the egress `budget` callback (`core.ts:1094-1097`). In subscription mode it
  grants turns, `min(order left, app left)`, with **no monthly term**. Today `cap === undefined` gives a month of 0,
  which would refuse every call. API mode keeps the monthly cap;
- `src/main/factoryProxy/proxy.ts` (types only: `ProxyConfig.auth`, `budgetTurns`, the new ledger lines, and the echo's
  `{ apiKey, bearer }` shape);
- `src/main/factoryEgress.ts` (signatures only: `start(run, { credential: boolean })` and the budget callback's
  `{ turns?, micros?, month? }` shape), so A1 and M1 build against frozen shapes in wave 1;
- the CLI split files (§2.6), `src/shared/cliCommandsFactory.ts` and `src/main/cli/factory.ts` (exports, `--turns`, the
  held app line);
- `src/shared/factoryPublish.ts` and `src/main/factoryPublish.ts` (the evidence type);
- `docs/cli.md`;
- tests: `factory`, `factoryService`, new `factoryStations`, `employeeWork`, `memory`, `cliFactory`, `factoryPublish`.

Tests:

- the five new events in the exhaustive table;
- `hold` counts no try, `resume` resets tries, `reopen` works from done, and `discarded` is skipped;
- a key from the wrong station is dropped;
- the gates hold without a `station-start`, on the app line too;
- a `usage-limit` outcome or ledger line pauses with no try; the timer resumes it at the fake reset plus the buffer, and
  re-arms after a restart; an unknown reset stays paused and asks;
- a subscription key with no cap still gets a turn budget greater than 0;
- turns are counted per committed call;
- the stubs behave as month 1;
- the migration, fresh and upgraded;
- `FACTORY_MODELS` ⊆ `PRICES`;
- a month-1 packet's hash is unchanged.

Done when: `npm test -- tests/factory.test.ts tests/factoryService.test.ts tests/factoryStations.test.ts tests/employeeWork.test.ts tests/memory.test.ts tests/factoryPublish.test.ts tests/factoryPublishMain.test.ts tests/cliFactory.test.ts tests/cliHelp.test.ts tests/cliDocs.test.ts`, then `npm run build`.

### Wave 1 (parallel: A1 ‖ A2 ‖ A3 ‖ S1 ‖ K1 ‖ C1 ‖ R1 ‖ M1)

| Slice | Owns | Tests (`npm test -- …`) |
|---|---|---|
| **A1** box and image | `factoryStations/box.ts`, new `src/main/factoryImage.ts`, new `resources/factory/node.Dockerfile`, `src/main/factorySandbox.ts` (`-i`, read-only, uid, `workProxyEnv`, `ENV_ALLOWED`, doctor on the new image, the doctor's bearer check) | new `tests/factoryBox.test.ts` (argv incl. `xvfb-run`, kill on abort/timeout, proxy stopped in `finally`), `tests/factorySandbox.test.ts`, new `tests/factoryImage.test.ts` (no `sudo`/`gh`; the Claude Code version matches the bundled one); opt-in `tests/factorySandbox.integration.test.ts` |
| **A2** agent runner | `factoryStations/agent.ts`, new `factoryStations/prompts.ts`, new `tests/fixtures/factory-stream/*.jsonl` | new `tests/factoryAgent.test.ts` (flags per scope, stdin, the stream parser, max-turns, timeout, abort, usage-limit through `claudeLimit`, user content in data blocks, no credential anywhere) |
| **A3** app git and paths | `factoryStations/appGit.ts`, new `src/shared/factoryPaths.ts` | new `tests/factoryAppGit.test.ts` (real git: trailers, `exportTo` without `.git`, `mirrorCommit`, planted hooks and fsmonitor inert), new `tests/factoryPaths.test.ts` |
| **S1** parsers | new `src/shared/factoryShape.ts`, new `src/shared/factoryResults.ts`, new `tests/fixtures/factory-plans/*.md` | new `tests/factoryShapeParse.test.ts`, new `tests/factoryResults.test.ts` |
| **K1** profile schema, web v2 and starter | `src/shared/factoryProfiles.ts`, new `src/main/factoryStarters.ts`, new `resources/factory/starters/web/**` | `tests/factoryProfiles.test.ts`, new `tests/factoryStarters.test.ts` |
| **C1** controls | `src/main/factory.ts` (answer, halt, pause, resume, budget, sendBack/reopen, addOrder, discard, reviewNote, the approve question check), the `factoryControl` CLI trio, new `src/shared/cli/factoryControl.ts`, `docs/cli.md` | new `tests/factoryControl.test.ts`, new `tests/cliFactoryControl.test.ts` |
| **R1** records | new `src/shared/factoryRecords.ts`, the `factoryRecords` CLI trio, new `src/shared/cli/factoryRecords.ts`, `docs/cli.md` | new `tests/factoryRecords.test.ts`, new `tests/cliFactoryRecords.test.ts` |
| **M1** subscription credential | `src/main/factoryProxy/proxy.ts` (behaviour), `src/main/factoryEgress.ts` (key store modes, `credential` option, budgets in turns), `src/shared/cliCommandsFactory.ts` and `src/main/cli/factory.ts` (`key set` modes), `src/cli/commands/factory.ts` (`key set`), `src/shared/cli/factory.ts`, `docs/cli.md` | `tests/factoryProxy.test.ts`, `tests/factoryEgress.test.ts`, `tests/cliFactory.test.ts`; opt-in integration case 5 extended to subscription mode |

**M1 detail.** It first records the "E5" evidence: Claude Code 2.1.354 with `ANTHROPIC_AUTH_TOKEN=<placeholder>` and
`ANTHROPIC_BASE_URL` sends `Authorization: Bearer <placeholder>` to the proxy. Then:

- **`forwardHeaders(raw, cred)`:** drop every client `authorization`, `x-api-key` and `cookie`. In subscription mode set
  `authorization: Bearer <token>` and append `oauth-2025-04-20` to `anthropic-beta`. API mode is month 1's.
- **`modelRequestProblems`:** subscription mode allows any `/^claude-[a-z0-9-]+$/` model and keeps every other refusal
  (no server tools, no batches or files).
- **The meter:** in subscription mode it admits while `turns + open < budgetTurns`, and commits one turn plus the token
  usage.
- **A 429 carrying the unified rate-limit headers** (the names are confirmed in E5 and kept as a fixture) writes
  `usage-limit { resetsAt }` and refuses later calls in that run.
- **Response headers:** `anthropic-ratelimit-unified-*` and `retry-after` reach the container unchanged (a test asserts it; D21).
- **The echo** reports `bearer: 'replaced' | 'missing'`.
- **`factoryKeyProblem(mode, value)`:** subscription takes `sk-ant-oat01-…`; API takes `sk-ant-api…` with `--cap`.
- **Tests:** the token is in no argv, env, ledger line, event or result; a stolen client bearer never reaches upstream;
  the turn budget can't be overshot; Haiku is admitted in subscription mode and refused unpriced in API mode.

C1, R1 and M1 each regenerate `docs/cli.md`; the later merge regenerates it again.

### Wave 2 (parallel: S2 ‖ X1 ‖ O1 ‖ O2 ‖ O3 ‖ O4 ‖ O5 ‖ O6 ‖ K2)

| Slice | Needs | Owns | Tests |
|---|---|---|---|
| **S2** Shape | A2, S1 | `factoryStations/shape.ts` | new `tests/factoryShape.test.ts` (four files then questions; a stray write removed and failed; a coverage miss; the re-run deletes only its outputs; the plan untouched; usage-limit pauses) |
| **X1** Setup | A1, A3, K1 | `factoryStations/setup.ts`, new opt-in `tests/factoryStarter.integration.test.ts` | new `tests/factorySetup.test.ts` (approved blobs win over edits; one commit across a kill; a check failure leaves an artifact). The integration: the web starter's checks pass in the real image. |
| **O1** Spec | A2, A3, S1 | `factoryStations/spec.ts` | new `tests/factorySpec.test.ts` |
| **O2** Tests | A1, A2, A3, S1 | `factoryStations/tests.ts` | new `tests/factoryTestsStation.test.ts` (withheld files absent from the folder and from B; red baseline incl. error-not-assertion; idempotent B) |
| **O3** Build | A1, A2, A3 | `factoryStations/build.ts` | new `tests/factoryBuild.test.ts` (frozen restored; early frozen fail; no withheld data in the prompt; max-turns fail; usage-limit pause) |
| **O4** Verify | A1, A3, S1, K1 | `factoryStations/verify.ts`, new `src/shared/factoryVerify.ts` | new `tests/factoryVerify.test.ts` (every §4.5 row, pins, deps, partly, `notVerified` copied, scratch only) |
| **O5** Review | A2, A3 | `factoryStations/review.ts` | new `tests/factoryReview.test.ts` |
| **O6** Pull request | A3 | `factoryStations/pullRequest.ts` | new `tests/factoryPullRequest.test.ts` |
| **K2** Electron and API | K1, A1 | `src/shared/factoryProfiles.ts`, `src/main/factoryStarters.ts`, new `resources/factory/starters/{electron,api}/**`, `resources/factory/node.Dockerfile` (the Electron cache arg), `docs/cli.md` | `tests/factoryProfiles.test.ts`, `tests/factoryStarters.test.ts`, `tests/factoryImage.test.ts`, `tests/cliFactory.test.ts`; opt-in `tests/factoryStarter.integration.test.ts` (Electron and API starters pass, `_electron` under xvfb) |

K2 and X1 both touch `tests/factoryStarter.integration.test.ts`. X1 creates it with the web case. K2 adds its two cases
**in a separate file**, `tests/factoryStarterMore.integration.test.ts`, so the two slices stay disjoint.

### Wave 3 (parallel: O7 ‖ P2 ‖ I1)

| Slice | Needs | Owns | Tests |
|---|---|---|---|
| **O7** planted cheating and e2e | O1–O6, S2, X1 | new `tests/fixtures/factory-verifier/**`, `tests/factoryVerifier.test.ts`, `tests/factoryLine.e2e.test.ts` | every §4.10 row held and unpublishable; the full line on fakes; a kill per station; a usage-limit pause that resumes by itself |
| **P2** publishing | O6, A3 | `factoryStations/publisher.ts`, new `src/main/factoryPublishing.ts`, `src/shared/factoryPublish.ts`, `src/main/factoryPublish.ts`, the `factoryPublishing` CLI trio, `src/main/cli/factory.ts`, `src/shared/cliCommandsFactory.ts`, `src/cli/commands/factory.ts`, `src/shared/cli/factory.ts` (publish), `docs/cli.md` | new `tests/factoryPublishing.test.ts` (§4.7 list), `tests/factoryPublish.test.ts` (the fork rules replaced), new `tests/cliFactoryPublishing.test.ts` |
| **I1** docs | wave 2 | `docs/map.md` (the factory row), `docs/research/software-factory.md` (the §7 status line, the profiles and publishing notes) | `npm test -- tests/cliDocs.test.ts`; `npm run build`; `npm run test:changed -- --own` |

### Wave 4 (the screens, last; serial because they share the locales and `components/factory/`)

| Slice | Picks | Owns | Tests |
|---|---|---|---|
| **U1** data path and rail | 01 A | `src/shared/types.ts`, `src/main/core.ts`, new `src/main/factoryView.ts`, new `src/shared/factoryView.ts`, `src/renderer/src/{store.ts,sidebarModes.ts,App.tsx}`, `components/spaces/SpaceTiles.tsx`, `components/Sidebar.tsx`, new `components/factory/{FactoryList,FactoryView}.tsx`, new `styles/factory.css`, `src/shared/i18n/*.ts` | new `tests/factoryView.test.ts` (no withheld text; empty when off), `tests/spaces.test.tsx` (the tile in Personal and in an organization, hidden when off, keyboard), new `tests/factoryScreens.test.tsx`; `check:ui` |
| **U2** board and new work order | 02 A, 03 | new `components/factory/{FactoryBoard,NewOrderDialog,OrderQuestions}.tsx`, `styles/factory.css`, the locales, `src/main/demoFactory.ts`, `src/main/demo.ts` (`DEMO_VERSION`) | `tests/factoryScreens.test.tsx` (seven labelled columns, each card in its station's column, Tab order column by column, empty-column text, the copied command for a new order and for answers, no state-changing Api called), `tests/demoFactory.test.ts`; `check:ui` |
| **U3** approval 1 and the running order | 04 B, 05 A | new `components/factory/{OrderPacket,OrderStrip}.tsx`, `styles/factory.css`, the locales, `src/main/demoFactory.ts` | the same file (the tabs' keyboard behaviour, the packet hash shown equals `show --packet`'s, the strip's selected station, a hold's `reopenWhen`); `check:ui` |
| **U4** approval 2, line and crew, records | 06 A, 07 A, 08 | new `components/factory/{PullRequestDoc,FactoryLine,FactoryRecords}.tsx`, `styles/factory.css`, the locales | the same file (partly shown as partly, `notVerified` listed for electron, the table's caption and headers, the scorecard never counting partly); `check:ui`; `npm run screens` before and after |
| **U5** new app, Shape, app approval, Setup, usage limit | 09–13, **blocked on the owner's picks** | new `components/factory/{NewApp,ShapeOutput,AppPacket,SetupView,UsageLimit}.tsx`, `styles/factory.css`, the locales, `src/main/demoFactory.ts` | the same file; `check:ui` |

The critical path is G0 → A1/A2/A3/M1 → O2/O4 → O7. The screens run last, as the owner asked.

### G0 notes (what the implementation of G0 chose where §2 was silent or didn't fit the code)

1. **`FactoryEgressHost.budgetMicros` is now `budget`**, returning `{ turns?, micros?, month? }`. Subscription mode returns `turns`
   only; API mode returns `micros` (what was `app`) and `month`. `tests/factoryEgress.test.ts`, `demoFactory.test.ts` and the
   opt-in integration test got the one-word rename. The decision itself is `FactoryService.egressBudget(run, key)`, which
   `core.ts` calls, so "a subscription key with no cap still gets turns" is testable without Electron.
2. **`ProxyConfig.auth` and `budgetTurns` are optional**, not required: absent means `'api'`, so month 1's configs and tests are
   unchanged. The egress sets them only when the budget has `turns`, and then sends `budgetMicros: 0`. `LedgerLine`
   `commit.tokens` is `tokens?: Usage` (the same shape as `usage`, kept in every mode; in subscription mode `micros` is 0).
   `EchoReply` is exported as the echo's `{ apiKey, bearer }` shape; the proxy's behaviour is untouched. `parseLedgerLine` does
   not yet parse `usage-limit` lines: that is M1's, with the proxy that writes them.
3. **`FactoryKeyData.mode?`** (`'subscription' | 'api'`, absent = API) is the only change to the key store; M1 fills it and
   relaxes `monthlyCapCents` for subscription keys. `FactoryHost.budgetMode()` reads it (`core.ts` passes the key's).
4. **`FactoryApp` also has `pausedFor`, `turnLimit` and `turnsUsed`**, not only the order: the app line's stations (Shape, Setup) can
   hit the usage limit too, and an app has its own turn budget. `needsYou` takes the app's `pausedFor` as a fourth argument.
5. **Timers are injectable**: `FactoryHost.timer(run, ms) => cancel` (default `setTimeout`, unref'd), so tests fire the resume
   themselves. `FactoryService.close()` cancels them; `start()` re-arms them from the rows.
6. **Gates hold at admission as well as at each station-start**, and are recorded per line (`holdOfOrder`, `holdOfApp`, `FactoryHold =
   { gate: 'halted' | 'sandbox' | 'model', reason }`); `holdAsk` words each for `needsYou`. `sandboxHold()` stays, for the sandbox gate
   alone. `BOX_STATIONS` does not include `pull-request`, so (as §2.4 says) month 1's sandbox hold at the pull request is gone.
   In the real app the stubs on the app line are now held until the doctor has passed and a Claude token is saved.
7. **`evidenceProblems` is strict at every level** (an unknown key inside a result is a problem, not only an unknown top-level key),
   and the allowed keys are: Setup, Tests, Build `checks`; Verify `results, checks, frozen, dependencies, howToTry, notVerified`;
   Review `findings`; Pull request `ciReceipt`; no other station any. A pass with a problem becomes a `fail`; a `fail` or `hold`
   keeps its reason and drops evidence it can't use, saying so. The demo's seed (`demoFactory.ts`) had month-1 evidence (no
   `variations`, severity `minor`) and was changed to the schema; `DEMO_VERSION` is 6.
8. **A blocking `fail` stores `reopenWhen`** as one default, "A new candidate after a send-back note." (`fail` has no field of its
   own for it in §2.4). A `hold` stores the station's. `StationResult` keeps `spentCents?` on `pass` and `fail` (month 1's way of
   charging a stub; several tests and the demo use it).
9. **`StationContext.attempt`** is the tries counted under the station's `failTo` target, plus one (Verify's attempt is Build's);
   `feedback` is the reason of the last `fail`, `send-back` or `reopen` since the station last passed.
10. **`createStationKit` needs `src/main/factoryStarters.ts`**, so G0 adds it as a stub (`starterFiles(id)` throws "not built yet");
    K1 replaces it whole. The kit's settings keys are `halted` (`{ reason }`) and `publishing:<appId>` (`{ repo, account, armedAt }`),
    exported as `HALTED_SETTING` and `publishingSetting`; C1 and P2 write them.
11. **The CLI split needs one more file**: `src/shared/cliCommandsFactoryKit.ts` holds `FACTORY_OFF_NOTE`, `STDIN_SECRET`, `APP_REF` and
    `TARGET_REF`, because the group files and `cliCommandsFactory.ts` would otherwise import each other. Group files export
    `FACTORY_{CONTROL,RECORDS,PUBLISHING}_{COMMANDS,METHODS}` and `factory{Control,Records,Publishing}Runners`. The methods are merged
    in `src/main/cli/methods.ts` (not in `cli/factory.ts`, which the group files import from), and the runners in
    `src/cli/commands/factory.ts`. `FACTORY_METHODS` in `cli/factory.ts` stays month 1's table.
12. **`appRow` and `orderRow` take the service's holds** (`appRow(app, orders, ref, holds)`, `orderRow(order, ref, hold?)`) instead of a
    doctor reason. `factory key set` now calls `recheck()`, so what waited for a credential looks again.
13. **`FactoryNewParams.turns`, `FactoryAppRow.turnLimit/turnsUsed` and `FactoryOrderRow.turnLimit/turnsUsed`** were added to
    `src/shared/cli/factory.ts` (a hot file) for `--turns` and the rows; nothing else there changed.
14. **`resume` is internal in G0** (`resumeNow`, used by the usage-limit timer); the public `resume`, `pause`, `discard` and the rest
    are C1's, built on it. `discarded` is read by `currentOrder`, `appPhase` and the pump, and G0's tests set it through the db.

## 8. Risks

1. **Subscription use goes through a proxy.** Claude Code itself makes the calls, with the owner's `setup-token` token,
   and the proxy only swaps the credential. If Anthropic changes how OAuth tokens are accepted, or what the subscription
   terms allow, subscription mode stops, and API mode is the fallback. E5's recorded exchange is the regression test.
2. **The factory shares the owner's 5-hour window.** An order can use up the limit the owner needs for their own chats.
   The turn budgets bound it; a "run only while no chat is busy" rule is a later option.
3. **Claude Code drift.** A new flag or beta can be refused by the proxy (it fails closed). A2's fixtures and the opt-in
   integration catch it.
4. **Electron in the container is not Windows.** The D24 `notVerified` list is shown on every Electron PR. A
   Windows-only bug passes the factory, and the owner's own packaging run is the check.
5. **Electron runs with `--no-sandbox` under xvfb.** The container stands in for Chromium's sandbox. This never applies to
   the owner's builds.
6. **Assertion vs error detection** depends on the runners' messages. It fails safe, at the cost of Tests' tries.
7. **Speed.** Verify runs `npm ci` in a fresh scratch folder on every try, and `sealProblems` forbids a cache mount.
8. **Withheld variations come from the Tests agent.** They catch hard-coding by Build, not a mis-read scenario. Review and
   the scenario approval are the checks on that.
9. **Publishing as the owner** carries the five costs in §4.7.
10. **Migration offset tests** grow again (month-1 risk 11).
11. **Host agents can still approve** (month-1 Q4).

## 9. Blocked on the owner

| Blocked | What is built and tested anyway | One step to turn it on |
|---|---|---|
| The subscription token | Every model station on fakes, recorded stream-json, and the proxy against the fake upstream in both modes | `claude setup-token \| foreman factory key set --stdin` |
| A real push to an app's repository | P2 end to end against a local bare remote and a fake `gh`; a dry run by default | `foreman factory publishing on <app> --repo <owner/name> --account <login>` |
| The sample plan format | The tolerant `planOutline`, three fixture formats, the coverage check | Add the sample as a fixture and extend the heading aliases |
| The picks for mocks 09–13 | Everything else, including U1–U4 (picks 01 A, 02 A, 03, 04 B, 05 A, 06 A, 07 A, 08) | Pick 09–13; then U5 runs |
| The trial (3 plans) | `records`, `scorecard --baseline` | The owner's plans and their baseline numbers |
| Defaults (Q6) | 300 turns per order and 1 500 per app | One constant each in `shared/factory.ts` |

Still open from month 1: Q2 (exit 7 for a changed packet) and Q3/Q5 (approvals in Needs you, the phone and the
assistant's card; the screens only show commands).

## 10. Month-1 code these changes touch

| Change | Month-1 files | Slice |
|---|---|---|
| iOS dropped, Electron added | `shared/factoryProfiles.ts` (`runsOn` loses `mac-runner`, `realInterface` loses `xcuitest` and gains `electron`, new fields, `TARGET_CHOICES`) | K1, K2 |
| Subscription credential | `factoryProxy/proxy.ts` (`forwardHeaders`, `modelRequestProblems`, meter, a `usage-limit` ledger line, echo), `factoryEgress.ts` (`FactoryKeyStore` modes, `factoryKeyProblem` now accepts `sk-ant-oat01-` in subscription mode, the turn budget, the `credential` option), `factorySandbox.ts` (`WORK_PROXY_ENV` becomes `workProxyEnv(mode)`, `ENV_ALLOWED`, the doctor's `model-headers` check), `cli/factory.ts` and `cliCommandsFactory.ts` (`key set`: `--cap` only with `--api`) | G0 (types), M1, A1 |
| The turn budget and usage-limit pause | `core.ts` (the egress budget callback: turns, no monthly term), `shared/factory.ts` (budget fields, `limitReached`), `main/factory.ts` (`recordSpend`, `appLeftMicros` gains a turns twin, the resume timer), `cli/factory.ts` (`new --turns`, the rows show turns) | G0 |
| Publishing to the app's own repository | `shared/factoryPublish.ts` (`forkOwner` and its blocker removed, new blockers, same-repository head), `main/factoryPublish.ts` (inputs from the opt-in, not `--upstream`/`--fork-owner`), `cli/factory.ts` and `cliCommandsFactory.ts` (`publish` flags), `tests/factoryPublish*.test.ts` | P2 |
| Kill switch, evidence schema, gates | `main/factory.ts` (`evidenceOf` → `evidenceProblems`, gates on the app line), `db.ts` (migration) | G0, C1 |

`docs/decisions.md` is not edited here; the coordinator updates its publishing entry.
