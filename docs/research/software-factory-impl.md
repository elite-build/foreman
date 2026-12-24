# Software factory, month 1: implementation design

Status: design for the coder (Sonnet) and the verifier (Opus), 2026-12-23. The plan is
[software-factory.md](software-factory.md) (v2). This covers month 1 of its section 7, "The sealed box and the CLI
skeleton", with the owner's decisions:

- everything goes through the Foreman CLI first, with no UI;
- it sits behind Settings → Advanced → Experimental → Flows (`settings.flows`);
- nothing goes outward: no GitHub repository is created and nothing is pushed;
- no agents run yet, so the stations are stubs.

Anchors are `file:line` at `b8300659`.

## 0. Changes from the brief and the plan, and why

| # | Change | Why (evidence) |
|---|---|---|
| D1 | `src/shared` exports only the **canonical text** of a packet. The sha256 is computed in main. | Nothing in `src/shared` imports `node:crypto` (the renderer and `mobile/` import shared code). There is a precedent: `flowFingerprintInputs`/`stable()` in `shared/flows.ts:586-600` builds the text, and main hashes it (`main/schedules.ts:25`). |
| D2 | The factory reaches the CLI through an **optional `factory?` on `CliHost`**, not through `Api`, preload or IPC. | Month 1 has no UI. `CliHost` already carries optional services this way (`service?`, `host.ts:88`). This keeps `types.ts`, preload, the IPC allowlists and `phoneContract.ts` untouched. |
| D3 | Approvals use a dedicated `foreman factory approve` (admin tier). Showing them in `foreman approvals` is deferred. | `ApprovalRequest` lives in `types.ts` and feeds the renderer's Needs you list and the phone. Extending it is UI work. |
| D4 | A packet that changed exits **7** (`refused`), not 6. | `6` is `needs-confirmation`/`needs-consent` (`cli/protocol.ts:390-402`). `flow run` already exits 7 when what was shown has changed (`cliCommandsAutomations.ts:661`, `SHOWN_CHANGED` in `main/schedules.ts:72`). Open question Q2. |
| D5 | `wait --timeout` is in **seconds**, not minutes. | Every other `--timeout` is in seconds (`cliCommands.ts:269,285`). |
| D6 | One generic, pure line machine (`lineStep`) drives both the **app line** (Shape → Approve → Setup) and the **order line** (Spec → … → Pull request). | One transition function to test and verify, not two. The app-level steps are needed so that `wait --until needs-you` has something to stop at in month 1. |
| D7 | F5 (fork publisher) is a **dry run**: it plans the remote, refspec and PR, and checks that the head is the verified commit. It pushes nothing. | The owner said nothing goes outward. The plan's month-1 "done when" includes "a PR comes from the fork", which this conflicts with. Open question Q1. |
| D8 | The factory reuses the Flows switch (`flowsOn`-style check). It adds no new setting and no i18n. | This is the owner's decision. Main already has the check (`main/cli/flows.ts:36`). |
| D9–D15 | F4 and F5 deviations: a dual-homed proxy container per run, the model host never by tunnel, spend only from the proxy's meter, the doctor's npm check, the gate at every station-start with a pinned image, a Foreman-side monthly cap, `--upstream` required. | Evidence and reasons in §5.0. |

## 1. Slices (one PR each, in order)

| Slice | What | Depends on |
|---|---|---|
| **F1** | Factory core in `src/shared`, all pure: types; the fixed built-in lines and station order; `lineStep` (the allowed transitions, computed by code); scenario kinds new/keep; tries and spend accounting; the target profile schema and the built-in `web` profile; canonical packet text; validation. | nothing |
| **F2** | Persistence, `FactoryService` and the CLI skeleton: an append-only migration (apps, orders, append-only events); `factory new/status/show/wait/stop/approve`; stub station runners; crash recovery at start. | F1 |
| **F3** | Sandbox runner: a pure `workOrderRunArgs()` and `sealProblems()`, a probe-output parser, and `foreman factory doctor`, which proves isolation from inside a real container. Orders refuse to start until the doctor has passed. | F2 |
| **F4** | Egress proxy: a proxy container on the internal network and an egress network, with an allowlist from the target profile and the model API key held only in the proxy, which also meters spend. Tested against a local fake upstream. | F3 |
| **F5** | Fork publisher, as a dry run (D7). | F3 |

The plan's parallel item, "a baseline of two features built the ordinary way", is not code and is not covered here.

## 2. F1: factory core (`src/shared/factory.ts`, `src/shared/factoryProfiles.ts`)

### 2.1 Files

- **Add** `src/shared/factory.ts`: lines, `lineStep`, `foldLine`, scenarios, spend, packets, derivations.
- **Add** `src/shared/factoryProfiles.ts`: the `TargetProfile` schema (zod, which is already a dependency, see `shared/foremanCli.ts:1`), `WEB_PROFILE`, `validateTargetProfile`, `profileFingerprintText`.
- **Change** `src/shared/flows.ts:591`: export the existing `stable` function (add `export` and a doc comment). Do not copy it (D1).
- **Add** `tests/factory.test.ts` and `tests/factoryProfiles.test.ts`.

No imports from `src/main`, no Node built-ins, no i18n.

### 2.2 Exported API: `src/shared/factory.ts`

```ts
export type Who = 'agent' | 'person' | 'foreman'
export type LineStatus = 'queued' | 'running' | 'waiting' | 'paused' | 'blocked' | 'stopped' | 'done'
export const LINE_ENDED: readonly LineStatus[] = ['stopped', 'done']
export const MAX_TRIES = 3

export interface LineDef<S extends string> {
  name: string
  version: number
  stations: readonly S[]
  who: Readonly<Record<S, Who>>
  // Where a failed station goes back to (absent: itself). Its tries are counted under the target.
  failTo: Readonly<Partial<Record<S, S>>>
  // Where a person's send-back goes (only person stations; absent: send-back is refused).
  sendBackTo: Readonly<Partial<Record<S, S>>>
}

export const ORDER_STATIONS = ['spec', 'approve', 'tests', 'build', 'verify', 'review', 'pull-request'] as const
export type OrderStation = (typeof ORDER_STATIONS)[number]
export const APP_STATIONS = ['shape', 'approve', 'setup'] as const
export type AppStation = (typeof APP_STATIONS)[number]

export const ORDER_LINE: LineDef<OrderStation>  // name 'default', version 1
//   who: spec agent, approve person, tests agent, build agent, verify foreman, review agent, pull-request foreman
//   failTo: { verify: 'build', review: 'build' } (others: themselves)
//   sendBackTo: { approve: 'spec' }
export const APP_LINE: LineDef<AppStation>      // name 'app', version 1
//   who: shape agent, approve person, setup foreman; failTo: {}; sendBackTo: { approve: 'shape' }

export interface LinePosition<S extends string> {
  station: S
  status: LineStatus
  tries: Partial<Record<S, number>>
  // Set when it waits at a person station: the hash of the packet shown. Cleared when it leaves.
  packetHash?: string
  // Why it is blocked, paused or stopped.
  reason?: string
}

export type LineEvent<S extends string> =
  | { kind: 'start' }
  | { kind: 'station-start'; station: S }
  | { kind: 'recovered'; station: S }
  | { kind: 'pass'; station: S; packet?: string }
  | { kind: 'fail'; station: S; reason: string }
  | { kind: 'approve'; station: S; packet: string }
  | { kind: 'send-back'; station: S; note: string }
  | { kind: 'limit'; reason: string }
  | { kind: 'stop'; reason?: string }

export type LineRefusal = { code: 'not-allowed' | 'packet-changed'; message: string }
export type LineStepResult<S extends string> = { ok: true; position: LinePosition<S> } | { ok: false; refusal: LineRefusal }

export function initialPosition<S extends string>(line: LineDef<S>): LinePosition<S>  // stations[0], 'queued', tries {}
export function lineStep<S extends string>(line: LineDef<S>, at: LinePosition<S>, event: LineEvent<S>): LineStepResult<S>
export function allowedEvents<S extends string>(line: LineDef<S>, at: LinePosition<S>): LineEvent<S>['kind'][]
// Fold from initialPosition; throws Error naming the index and the refusal on the first event refused.
export function foldLine<S extends string>(line: LineDef<S>, events: readonly LineEvent<S>[]): LinePosition<S>
```

**Transition rules for `lineStep`.** These are the only way a position changes. Rule 0 applies before all others: an event that carries a `station` field naming a station other than `at.station` is refused with `not-allowed` (`start`, `limit` and `stop` carry none).

`enter(s)` sets `station = s` and `status = who[s] === 'person' ? 'waiting' : 'running'`, and clears `reason` and `packetHash`.

| Event | Allowed when | Result |
|---|---|---|
| `start` | `status === 'queued'` | `enter(stations[0])` |
| `station-start` | `running`, `who[station] !== 'person'` | unchanged (recorded for recovery) |
| `recovered` | `running` | unchanged |
| `pass` | `running`, `who[station] !== 'person'` | Next station `n`. If there is none: `status 'done'`. If `who[n] === 'person'`: `packet` is required (otherwise `not-allowed`, "a person station needs the packet's hash"), then `enter(n)` and `packetHash = packet`. Otherwise `enter(n)`. `tries` is kept. |
| `fail` | `running`, `who[station] !== 'person'` | `t = failTo[station] ?? station`, `k = (tries[t] ?? 0) + 1`. If `k >= MAX_TRIES`: `status 'blocked'`, `reason`, `tries[t] = k`, station unchanged. Otherwise `tries[t] = k` and `enter(t)`. |
| `approve` | `waiting`, `who[station] === 'person'` | If `packet !== packetHash`: refused `packet-changed`. Otherwise `pass` semantics into the next station (the next station after a person station is never a person station in either line, so no `packet` is needed). |
| `send-back` | `waiting`, person station, `sendBackTo[station]` defined | `enter(sendBackTo[station])`. `tries` is kept. |
| `limit` | `running` or `waiting` | `status 'paused'`, `reason` |
| `stop` | any status except `stopped` and `done` | `status 'stopped'`, `reason ?? 'Stopped by you.'` |

Everything else is refused with `not-allowed` and a message naming the status and the event, for example "A work order that is waiting at approve can't pass". In month 1, `paused` and `blocked` take only `stop`. Resume and raising the limit come later and will be added here.

**Scenarios and orders**

```ts
export type ScenarioKind = 'new' | 'keep'
export interface FactoryScenario { id: string; kind: ScenarioKind; text: string }   // id: /^S\d{1,3}$/
export interface OrderSpec { title: string; scenarios: FactoryScenario[] }
export const MAX_SCENARIOS = 30, MAX_TITLE = 120, MAX_SCENARIO_TEXT = 2000
// Problems in plain words; empty when valid. Each of these is a problem: empty or over-long title; no scenarios; more
// than MAX_SCENARIOS; an id that is malformed or used twice; empty or over-long text; a kind other than new/keep;
// no `new` scenario (nothing to build).
export function orderSpecProblems(spec: OrderSpec): string[]
```

**Spend and tries.** Money is kept in whole cents.

```ts
export interface Spend { limitCents: number; spentCents: number }
export const MAX_LIMIT_CENTS = 1_000_000            // $10,000
export const DEFAULT_APP_LIMIT_CENTS = 2_500        // $25. Open question Q6.
// '60', '12.5', '12.50' → cents. Refused, with words: empty, negative, zero, more than two decimals, not a number, over the max.
export function parseLimitUsd(text: string): { cents: number } | { problem: string }
export function addSpend(s: Spend, cents: number): Spend   // throws on a negative, non-integer or non-finite amount
export const limitReached = (s: Spend): boolean => s.spentCents >= s.limitCents
export function usdText(cents: number): string             // 1234 → '$12.34'
```

**Packets.** Main hashes the canonical text with sha256 (D1).

```ts
export interface AppPacket {
  kind: 'app'
  plan: { sha256: string }
  target: string                             // 'web' after Shape resolves 'auto'
  profile: { name: string; version: number } | null
  line: { name: string; version: number }
  limitCents: number
  orders: { seq: number; title: string; scenarios: FactoryScenario[] }[]
}
export interface OrderPacket {
  kind: 'order'
  appId: string
  seq: number
  title: string
  scenarios: FactoryScenario[]
  profile: { name: string; version: number } | null
  line: { name: string; version: number }
}
export function packetText(p: AppPacket | OrderPacket): string   // stable() from shared/flows.ts; scenarios sorted by id first
```

**Derivations**, used by status and wait.

```ts
export type AppPhase = AppStation | 'building' | 'done' | 'paused' | 'blocked' | 'stopped'
// stopped/paused/blocked from the app line; else the app line's station while it isn't done; once it is done: 'done' when
// every order is done; 'stopped' when every order has ended and at least one is stopped; else 'building'.
export function appPhase(app: LinePosition<AppStation>, orders: readonly { position: LinePosition<OrderStation> }[]): AppPhase
// The order the line works on: the lowest seq whose status isn't done; undefined when every order is done. A stopped
// order stays current (the line doesn't move past it; needsYou says it was stopped).
export function currentOrder<T extends { seq: number; position: LinePosition<OrderStation> }>(orders: readonly T[]): T | undefined
// What needs a person, in one sentence, or undefined. Order of checks: app line waiting/blocked/paused, then the current
// order waiting/blocked/paused/stopped. The sentence names the command (`foreman factory show <ref> --packet`, then `approve`).
export function needsYou(appRef: string, app: LinePosition<AppStation>, order?: { seq: number; position: LinePosition<OrderStation> }): string | undefined
```

### 2.3 Exported API: `src/shared/factoryProfiles.ts`

```ts
export interface TargetProfile {
  name: string                        // /^[a-z][a-z0-9-]{0,31}$/
  version: number                     // a whole number from 1
  summary: string
  runsOn: 'linux-container' | 'mac-runner'
  starter: { stack: string[] }        // words only in month 1; the starter files come in month 2
  checks: { name: string; command: string }[]     // cheapest first, at least one
  realInterface: { kind: 'playwright' | 'http' | 'binary' | 'xcuitest'; command: string } | null
  tryIt: 'preview-url' | 'recording' | 'binary' | 'url'
  network: { allow: string[] }        // host names, optionally *.suffix; no scheme, port or path
  container: { image: string; memoryMb: number; pids: number; cpus: number; tmpMb: number }
  outOfScope: string[]
}
export const WEB_PROFILE: TargetProfile   // from plan §4's web column: checks types, lint, unit, build; network
//   api.anthropic.com and registry.npmjs.org; container 4096 MB, 512 pids, 2 cpus, 1024 MB tmp; image: '' (F3 fills it in)
export const BUILT_IN_PROFILES: readonly TargetProfile[]   // [WEB_PROFILE] in month 1
export const TARGET_CHOICES = ['web', 'auto'] as const     // what `factory new --target` takes in month 1
export function validateTargetProfile(raw: unknown): { profile: TargetProfile; problems: [] } | { problems: string[] }
export function profileFingerprintText(p: TargetProfile): string   // stable(p)
```

`validateTargetProfile` uses a strict zod object (unknown keys are a problem). It turns zod issues into lines of the form `<path>: <message>`. The limits are: `memoryMb` 256 to 65536, `pids` 64 to 65536, `cpus` 1 to 64, `tmpMb` 64 to 16384.

### 2.4 F1 tests

`tests/factory.test.ts`:

- The station orders are exactly as in plan §5.1. `who`, `failTo` and `sendBackTo` are as listed.
- **Exhaustive table.** `allowedEvents` answers on kind, status and station only. For each line, every status, every event kind built with a **valid payload** (the right packet, a packet on a pass into a person station), at the matching and at a non-matching station: `lineStep(...).ok` holds exactly when the kind is in `allowedEvents`. Payload refusals (a missing packet, a wrong packet) have their own tests. Each refusal has a non-empty message.
- `pass` into `approve` without `packet` is refused. With a packet, the order waits there with `packetHash`.
- `approve` with the wrong packet gives `packet-changed` and leaves the position unchanged. With the right packet it moves to `tests`, and `packetHash` is cleared.
- Verify fails three times: `tries.build` goes 1 → 2, then the third failure gives `blocked` with `tries.build = 3`. A failure at `tests` counts under `tests` only.
- `send-back` at approve goes to `spec` and keeps the tries. `send-back` at a non-person station is refused.
- `limit` gives `paused`. `paused` and `blocked` refuse everything except `stop`. `stop` is refused from `done` and from `stopped`.
- `pass` at the last station gives `done`. `foldLine` of a full happy path ends `done`. `foldLine` throws on an invalid sequence, naming the index.
- `orderSpecProblems`, one case each: duplicate id, malformed id, empty text, bad kind, no `new`, too many.
- `parseLimitUsd` for `'60'`, `'12.5'`, `'12.50'`, `'0'`, `'-1'`, `'1.234'`, `'abc'`, `'1e3'`, `'20000'`. `addSpend` throws on -1, 1.5 and NaN. `limitReached` is true at equality.
- `packetText` is the same when the keys and scenarios come in a different order, and differs after a change to a scenario's kind or text, the limit or the plan hash.
- `appPhase`, `currentOrder` and `needsYou`, one case per branch.

`tests/factoryProfiles.test.ts`: `WEB_PROFILE` validates. Each of these is a problem: an unknown key, a missing field, a bad name, a non-integer version, empty checks, a host with a scheme or port, a limit out of range. `profileFingerprintText` changes when the version changes.

## 3. F2: persistence, FactoryService, CLI skeleton

### 3.1 Files

| File | Change |
|---|---|
| `src/main/db.ts` | Append one migration as the **last** `SCHEMA` entry (after the Langfuse one ending at `db.ts:339`). Add a section `// ---- the software factory (main/factory.ts) ----` after the projects methods (`db.ts:1135-1157`). |
| `src/main/factory.ts` | **New.** `FactoryService` and the stub station runners. |
| `src/main/core.ts` | `readonly factory: FactoryService` beside `projects` (`core.ts:410`). Construct it after `this.projects = …` (`core.ts:1068`): `new FactoryService({ db: () => store.db, enabled: () => store.state.settings.flows, now: () => Date.now() })`. |
| `src/main/index.ts` | In `cliHost` (`index.ts:918-998`) add `factory: started.factory`. After `void core.projects.recover()` (`index.ts:1067`) add `void core.factory.start().catch((err: unknown) => console.error('Factory:', err))`. |
| `src/main/cli/host.ts` | `factory?: FactoryService` (type import), commented like `service?` (`host.ts:86-88`). |
| `src/main/cli/factory.ts` | **New.** `FACTORY_METHODS: Record<string, MethodDef>`. |
| `src/main/cli/methods.ts` | Spread `...FACTORY_METHODS` after `...FLOW_METHODS` (`methods.ts:126`), with a one-line comment. |
| `src/main/cli/policy.ts:102` | Add `method === 'factory-new'` to the start-policy list (an agent needs the repository's opt-in, as for `flow-run`). |
| `src/shared/cli/factory.ts` | **New.** Parameter and result types (type-only imports, like `shared/cli/flows.ts:1-3`). |
| `src/shared/cliCommandsFactory.ts` | **New.** `FACTORY_COMMANDS: CommandSpec[]`. |
| `src/shared/cliCommands.ts` | Import it and spread `...FACTORY_COMMANDS` into `COMMANDS` after `...CLOUD_COMMANDS` (`cliCommands.ts:616`). **Not** inside `AUTOMATION_COMMANDS`, whose set `cliAutomationCommands.test.ts:83` pins. |
| `src/cli/commands/factory.ts` | **New.** `factoryRunners: Record<string, Run>`. |
| `src/cli/registry.ts:31` | Add `...factoryRunners` to `RUNNERS`. |
| `tests/employeeWork.test.ts:1070-1072`, `tests/memory.test.ts:681-683` | **Must change.** Both count back from `SCHEMA_VERSION` (`-6`, `-8`) and drop a fixed set of tables. After the new migration, `-6`/`-8` would skip the first employee or memory migration and re-run `CREATE TABLE factory_*` on tables that still exist. Add `DROP TRIGGER factory_events_no_update; DROP TRIGGER factory_events_no_delete; DROP TABLE factory_events; DROP TABLE factory_orders; DROP TABLE factory_apps;` to their drop lines and use `-7` and `-9`. Update their comments. |
| `docs/cli.md` | Regenerated with `npm run docs:cli`. Never hand-edit it. |
| `docs/map.md` | One row in "Areas and entry points": **Software factory (experimental)** — `src/shared/factory.ts`, `factoryProfiles.ts` (pure rules), `src/main/factory.ts` (service), `src/main/cli/factory.ts`, behind the Flows switch, CLI only; the design is `docs/research/software-factory.md`. |

Use the existing group `'work'`. Do not add a `CommandGroup`: that would move `GROUP_ORDER`, `GROUP_LABELS` and the help tests.

### 3.2 Migration (exact SQL; one `SCHEMA` entry, with a comment above it like its neighbours)

```sql
CREATE TABLE factory_apps (
  id TEXT PRIMARY KEY,
  -- the folder as path.resolve gives it, lower-cased on Windows: one app per folder
  folder_key TEXT NOT NULL,
  -- its phase (shared/factory.ts appPhase), for listing; the rest is the JSON, read whole
  phase TEXT NOT NULL,
  json TEXT NOT NULL,
  -- a copy of the plan as read when the app was made (the file itself is never written)
  plan_text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX factory_apps_folder ON factory_apps (folder_key);
CREATE TABLE factory_orders (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  station TEXT NOT NULL,
  status TEXT NOT NULL,
  json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX factory_orders_seq ON factory_orders (app_id, seq);
CREATE TABLE factory_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL,
  -- null for the app line's events
  order_id TEXT,
  kind TEXT NOT NULL,
  json TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX factory_events_app ON factory_events (app_id, seq);
CREATE TRIGGER factory_events_no_update BEFORE UPDATE ON factory_events BEGIN SELECT RAISE(ABORT, 'factory_events is append-only'); END;
CREATE TRIGGER factory_events_no_delete BEFORE DELETE ON factory_events BEGIN SELECT RAISE(ABORT, 'factory_events is append-only'); END;
```

Follow the existing trigger syntax in `db.ts:66-74`.

### 3.3 Types (in `src/shared/factory.ts`, added in F2) and `ForemanDb` methods

```ts
export interface FactoryApp {
  id: string                      // randomUUID
  name: string                    // the folder's base name
  folder: string                  // absolute, as path.resolve gives it
  plan: { path: string; sha256: string; bytes: number }
  target: string                  // 'web' | 'auto' ('auto' becomes 'web' when the Shape stub passes)
  profile: { name: string; version: number; fingerprint: string } | null
  line: { name: string; version: number }   // ORDER_LINE's
  limitCents: number
  spentCents: number
  position: LinePosition<AppStation>
  createdAt: string
  updatedAt: string
}
export interface FactoryOrder {
  id: string
  appId: string
  seq: number                     // 1, 2, …
  spec: OrderSpec
  position: LinePosition<OrderStation>
  spentCents: number
  // The packet approved at this order's Approve (its hash), once approved.
  approvedPacket?: string
  createdAt: string
  updatedAt: string
}
export type FactoryEventKind = LineEvent<string>['kind'] | 'app-created' | 'orders-created'
export interface FactoryEvent { seq: number; appId: string; orderId: string | null; kind: FactoryEventKind; data: Record<string, unknown>; at: string }
```

`ForemanDb` methods (synchronous, using `this.stmt`, the same style as `putProject` and `project`):

```ts
putFactoryApp(app: FactoryApp, folderKey: string, phase: string, planText?: string): void  // insert needs planText; on conflict update phase, json, updated_at only
factoryApp(id: string): FactoryApp | undefined
factoryApps(): FactoryApp[]                                    // newest first; never selects plan_text
factoryAppByFolder(folderKey: string): FactoryApp | undefined
factoryPlanText(id: string): string | undefined
putFactoryOrder(order: FactoryOrder): void                     // upsert; station/status columns from position
factoryOrders(appId: string): FactoryOrder[]                   // by seq
appendFactoryEvent(e: Omit<FactoryEvent, 'seq'>): number       // returns seq
factoryEvents(appId: string, o?: { orderId?: string | null; afterSeq?: number }): FactoryEvent[]   // by seq
```

`folderKey(folder) = process.platform === 'win32' ? folder.toLowerCase() : folder`. This is computed in `factory.ts`.

### 3.4 `FactoryService` (`src/main/factory.ts`)

```ts
export interface StationContext { app: FactoryApp; order?: FactoryOrder; signal: AbortSignal }
export type StationResult =
  | { outcome: 'pass'; spentCents?: number; note?: string; orders?: OrderSpec[] /* shape only */; target?: string /* shape only */ }
  | { outcome: 'fail'; reason: string; spentCents?: number }
export type StationRunner = (ctx: StationContext) => Promise<StationResult>
export interface StationRunners {
  app: Record<'shape' | 'setup', StationRunner>
  order: Record<Exclude<OrderStation, 'approve'>, StationRunner>
}
export const STUB_STATIONS: StationRunners
export interface FactoryHost {
  db(): ForemanDb
  enabled(): boolean
  now?(): number
  stations?: StationRunners                 // default STUB_STATIONS; tests inject
}
export const sha256Hex = (data: string | Buffer): string   // node:crypto
export class FactoryError extends Error { constructor(readonly code: 'invalid' | 'refused' | 'not-found', message: string, readonly hint?: string) }

export class FactoryService {
  constructor(host: FactoryHost)
  start(): Promise<void>                    // idempotent; does nothing while !enabled(); else recover() once
  create(input: { folder: string; plan: string; target?: string; limitCents?: number; line?: string }): Promise<FactoryApp>
  apps(): FactoryApp[]
  app(id: string): FactoryApp | undefined
  orders(appId: string): FactoryOrder[]
  events(appId: string, orderId?: string | null): FactoryEvent[]
  appPacket(appId: string): { packet: AppPacket; text: string; hash: string }
  orderPacket(orderId: string): { packet: OrderPacket; text: string; hash: string }
  approve(target: { appId: string; orderId?: string }, packetPrefix: string): Promise<void>
  stop(target: { appId: string; orderId?: string }): Promise<void>
  onChange(listener: (appId: string) => void): () => void
  idle(appId: string): Promise<void>        // resolves when nothing runs for the app (tests)
}
```

**Rules the coder must keep:**

1. **Every change is `apply()`.** One private method takes the app, the order (optional), the line and the event. It calls `lineStep`; on a refusal it throws `FactoryError('refused', refusal.message)`. Otherwise, inside one `db.transaction(() => …)`, it appends the event (`data` = the event minus `kind`, plus `spentCents` when there was spend) and writes the row with its new position. The `phase` column is recomputed with `appPhase`. Positions are never assigned anywhere else.
2. **Serial per service.** There is a private `serial()` queue like `ProjectService.serial` (`projects.ts:200-208`). `create`, `approve`, `stop`, `recover` and each pump step run in it. Station runners run **outside** the queue, so stop is never stuck behind a long station.
3. **Pump loop**, `pump(appId)`, scheduled with `void` after any change:
   - (a) If `!enabled()`, return.
   - (b) If the app line isn't `done`: work on it. Otherwise pick `currentOrder`. If it is `queued`, `apply(start)`. If there is no current order, return.
   - (c) If the position is `running` and no runner is active in memory for it:
     - Check spend before the station. If the app's or the order's spend reached the limit, `apply(limit)` and return.
     - If the last event for this line is `station-start` with no later event, `apply(recovered)`.
     - Then `apply(station-start)`.
     - Run the runner with an `AbortController` kept in `active: Map<appId, AbortController>`.
     - On its result, re-read the rows. If the position is no longer `running` at that station (it was stopped), drop the result and record nothing.
     - Otherwise add the spend to the order and the app, and apply `pass` (or `fail`). **A pass into a person station**, in one transaction: first write the station's side effects (rule 4: orders, target, profile), then build the packet from the rows just written, hash it, and only then call `lineStep` with that hash. A hash taken before those writes would never match at approve.
     - A runner that throws counts as `fail`, with reason "The station failed: <message>".
     - Loop.
   - (d) `waiting`, `paused`, `blocked`, `stopped` and `done` end the loop.
4. **The Shape stub's pass** inserts its orders in the **same transaction** as the pass event, and only when the app has no orders yet, so a re-run never duplicates them. It also appends `orders-created` with the seqs and resolves `target: 'auto'` → `'web'`, pinning `profile` from `WEB_PROFILE` with `fingerprint = sha256Hex(profileFingerprintText(WEB_PROFILE))`.
5. **Stubs write nothing to disk.**
   - The Shape stub returns one order: `{ title: 'First work order (stub)', scenarios: [{ id: 'S1', kind: 'new', text: 'A stub scenario: this version runs no agents, and every station passes it.' }] }`.
   - Every other stub passes. The Pull request stub's note is `'Not published: nothing leaves this computer in this version.'` and goes in the pass event's data.
6. **`create`** checks the following in this order. Each `FactoryError` message is a full sentence.
   - (a) `folder` and `plan` must be absolute, otherwise `invalid`. The folder must not contain `,` or a line break (the container mount in F3 can't carry one), otherwise `invalid`.
   - (b) `line` must be absent or `'default'`, otherwise `invalid`. `target` must be absent or in `TARGET_CHOICES`, otherwise `invalid`, listing them. `limitCents` must be between 1 and `MAX_LIMIT_CENTS`.
   - (c) The plan: a missing file is `invalid` ("No plan at <path>."). Not a file is `invalid`. 0 bytes is `invalid` ("The plan is empty."). Over 1 MiB is `invalid`. Containing a NUL byte is `invalid` ("The plan isn't text."). `sha256Hex` is taken over the raw bytes, and the text is decoded as UTF-8.
   - (d) The folder:
     - If it doesn't exist, its parent must exist (otherwise `invalid`, "The folder's parent … doesn't exist."). It is created with a non-recursive `mkdir` just before the transaction.
     - A path that exists and isn't a folder is `invalid`.
     - A folder that exists may hold only `.DS_Store`, `Thumbs.db` and `desktop.ini` (open question Q7), plus the plan file itself when `dirname(plan)` is the folder. Paths are compared without case on win32.
     - Anything else is `refused`: "<folder> isn't empty: it holds a, b, c (and N more). The factory starts from an empty folder, or one that holds only the plan."
   - (e) If the folder key is already an app, `refused`: "<folder> is already the factory app <name> (<id8>)."
   - (f) In one transaction: insert the app (position `initialPosition(APP_LINE)`, `spentCents 0`, the plan copy) and append `app-created` with `{ folder, plan: { path, sha256, bytes }, target, limitCents }`. Then `apply(start)` and schedule the pump.

   The plan file is opened read-only and never written, renamed or touched.
7. **`approve(target, prefix)`.**
   - The prefix must be 12 to 64 lowercase hex characters, otherwise `invalid`.
   - The target's line must be `waiting` at `approve`, otherwise `refused`: "Nothing of <ref> waits for approval: it is <status> at <station>."
   - Recompute the packet hash now. If it no longer equals `position.packetHash`, refuse with `refused` (the same "has changed" text as below) and change nothing: no row update, no event. In month 1 nothing can change a waiting packet, so this branch is defensive and the test simulates it by changing the stored spec directly.
   - If `!hash.startsWith(prefix)`, `refused`: "What you approved has changed: the packet is now <hash12>. Run `foreman factory show <ref> --packet` again."
   - Otherwise `apply({ kind: 'approve', station: 'approve', packet: position.packetHash })` with `data.via = 'cli'`, and for an order set `approvedPacket`.
8. **`stop(target)`.** Abort the active runner for the app (when the target is the app, or the order is the current one). Then `apply(stop)`, all in one transaction. `stop <app>` stops the app line if it hasn't ended and **every order that hasn't ended**, so `appPhase` gives `stopped`. `stop <app>/<n>` stops only that order; the line does not move on to the next (`currentOrder` stays on it) and `needsYou` says "Work order <ref> was stopped." Stopping something that has ended is `refused`: "<ref> has ended: it is <status>."
9. **`recover()`** runs inside `start()`, in the serial queue. For every app whose phase isn't `done` or `stopped`, schedule `pump`. Rule 3(c) adds `recovered` where a `station-start` has no outcome. No try is counted for a crash.
10. **`onChange`** fires after every committed `apply` with the app id. The CLI's `wait` listens to it and also polls every 500 ms, like `untilRun` in `main/cli/flows.ts:305`.

### 3.5 CLI declarations (`src/shared/cliCommandsFactory.ts`)

Shared constants:

```ts
const FACTORY_OFF_NOTE = 'The software factory is experimental: every factory command answers “The factory is off” until Settings → Advanced → Experimental → Flows is on (`foreman settings set experimental.flows on`). In this version no agent runs: every station is a stub, and nothing leaves this computer.'
const APP_REF = { name: 'app', required: true, help: 'An app’s id (or its first four characters or more), its name or its folder (`foreman factory status` lists them)' }
const TARGET_REF = { name: 'target', required: true, help: 'An app, or one of its work orders as <app>/<n> (acme/2)' }
```

| path | tier | usage | options | exitCodes (beyond the shared table) |
|---|---|---|---|---|
| `factory new` | act | `foreman factory new <folder> --plan <file> [--target web\|auto] [--limit <usd>] [--line default]` | `plan` (string, `<file>`, "The plan, a text file; it is read as data and never changed"), `target` (string, choices `TARGET_CHOICES`, default "web"), `limit` (string, `<usd>`, "Spending limit for the whole app, in US dollars", default "$25"), `line` (string, `<name>`, choices `['default']`, default "default") | 0 started; 2 the plan or an option isn't usable; 7 the factory is off, the folder isn't empty or is already an app, or an agent called it without the repository's opt-in |
| `factory status` | read | `foreman factory status [<app>]` | none | 8 no such app |
| `factory show` | read | `foreman factory show <target> [--packet] [--record]` | `packet` (boolean, "Print the packet an approval approves, and its hash"), `record` (boolean, "Print every event, oldest first") | 8 |
| `factory wait` | read | `foreman factory wait <app> [--until needs-you\|done] [--timeout <s>]` | `until` (choices `['needs-you','done']`, default "needs-you"), `timeout` (string, `<s>`, "Stop waiting after s seconds") | 0 reached (or done); 1 the app was stopped; 2 timed out; 5 connection lost; 8 |
| `factory approve` | admin | `foreman factory approve <target> --packet <hash>` | `packet` (string, `<hash>`, "The packet's hash as `show --packet` printed it (12 characters or more)") | 7 nothing waits, or the packet changed; 8 |
| `factory stop` | act | `foreman factory stop <target>` | none | 7 it has ended; 8 |

**Examples** (each must parse with `findCommand`): `foreman factory new ./acme --plan acme-plan.md --limit 60`;
`id=$(foreman factory new ./acme --plan plan.md --json | jq -r .id)`; `foreman factory status`; `foreman factory status
1a2b3c4d --json`; `foreman factory show acme --packet`; `foreman factory show acme/1 --record`; `foreman factory wait
"$id" --until needs-you --timeout 600 --json`; `foreman factory approve acme --packet 3f9c0a1b2d4e`; `foreman factory
stop acme/1`. `factory approve` gets `noAssistant: 'a packet is approved by you, at a terminal'` (Q5).

**details**, plain style, each ending with `FACTORY_OFF_NOTE`. `new`: what an acceptable folder is (missing with an
existing parent, empty, or only the plan; anything else refused, nothing written); the plan is data, never instructions,
never changed, kept as a copy with its sha256; the path Shape → your approval → Setup → work orders through the seven
stations; `--json` puts `id` at the top level for `jq -r .id`; from an agent turn it needs the repository's "Let agents
start workspaces and queue messages". `approve`: it approves exactly the packet `show --packet` printed (hash, 12
characters or more); a changed packet approves nothing and exits 7; never from an agent turn. `wait`: `--until
needs-you` returns when the app waits for you (an approval, a blocked, paused or stopped work order) or is done;
`--until done` waits through approvals someone else gives.

### 3.6 Main handlers (`src/main/cli/factory.ts`)

- `factoryOn(host)`:
  - Throw `refused('The factory is off; turn it on in Settings → Advanced → Experimental → Flows.', '`foreman settings set experimental.flows on` does the same.')` when `!host.state().settings.flows`. Export the message as `FACTORY_OFF`.
  - Throw `new CliCodedError('not-supported', 'This Foreman has no software factory.')` when `!host.factory`.
  - Call `await host.factory.start()`.
- Map `FactoryError` to `CliCodedError` with the same code (wrap each handler).
- Resolve references with `findByRef` (`refs.ts:20`) over `factory.apps()`: id = `app.id`, names = `[name, folder]`. An order is `<app>/<n>`: first try the whole word as an app reference; only if no app matches, split at the last `/` when the right side is `^\d+$` (so a folder path ending in `/2` still names its app); a missing seq gives `notFound`.
- From a capped turn (`ctx.cap`), `factory-new` is refused, in the same words as `CAPPED_FLOW_REFUSAL`'s reason (`policy.ts:84`).

Methods: `factory-new` act, `factory-status` read, `factory-show` read, `factory-wait` read, `factory-approve` admin, `factory-stop` act.

**JSON shapes** (`src/shared/cli/factory.ts`). Every result has `text`, which the command prints without `--json`.

```ts
export interface FactoryOrderRow { id: string; seq: number; ref: string /* 'acme/1' */; title: string; station: OrderStation; status: LineStatus
  tries: Partial<Record<OrderStation, number>>; spentUsd: number; scenarios: { new: number; keep: number }; packetHash?: string; reason?: string; needsYou?: string }
export interface FactoryAppRow { id: string; name: string; folder: string; phase: AppPhase; station: AppStation; status: LineStatus
  target: string; profile: { name: string; version: number } | null; limitUsd: number; spentUsd: number
  plan: { path: string; sha256: string }; orders: { total: number; done: number }; current?: string /* order ref */
  needsYou?: string; createdAt: string; updatedAt: string }
export interface FactoryNewParams { folder: string; plan: string; target?: string; limitUsd?: number; line?: string }   // absolute paths
export interface FactoryNewResult { id: string; app: FactoryAppRow; text: string }
export interface FactoryStatusResult { apps?: FactoryAppRow[]; app?: FactoryAppRow; orders?: FactoryOrderRow[]; text: string }
export interface FactoryEventRow { seq: number; order: string | null; kind: string; data: Record<string, unknown>; at: string }
export interface FactoryShowResult { kind: 'app' | 'order'; app: FactoryAppRow; order?: FactoryOrderRow
  packet?: { hash: string; text: string; value: AppPacket | OrderPacket }; events?: FactoryEventRow[]; text: string }
export type FactoryWaitOutcome = 'needs-you' | 'done' | 'stopped' | 'timeout'
export interface FactoryWaitResult { app: FactoryAppRow; outcome: FactoryWaitOutcome; text: string }
export const FACTORY_WAIT_EXIT: Record<FactoryWaitOutcome, number> = { 'needs-you': 0, done: 0, stopped: 1, timeout: 2 }
export interface FactoryApproveResult { app: FactoryAppRow; order?: FactoryOrderRow; text: string }
export interface FactoryStopResult { app: FactoryAppRow; order?: FactoryOrderRow; text: string }
```

`spentUsd` and `limitUsd` are `cents / 100`.

**Texts**, using `columns()` from `kit.ts` and `utcText` from `refs.ts`:

- status (all apps): a table `APP  NAME  PHASE  AT  SPENT  NEEDS YOU`; with none, "No factory apps yet. `foreman factory new <folder> --plan <file>` starts one."
- status (one app): a header line `acme (1a2b3c4d) · building · $0.00 of $60.00 · plan sha256 3f9c0a1b2d4e`, then a table `ORDER  TITLE  STATION  STATUS  TRIES  SPENT`, then "Needs you: …" when it applies.
- new: "Started acme (1a2b3c4d) in <folder> from <plan base name> (sha256 3f9c0a1b2d4e). In this version every station is a stub. Follow it with: foreman factory wait 1a2b3c4d"
- show: the spec (title and scenarios as `S1 [new] …`). With `--packet`, the canonical text, then `Packet: <64 hex>`. With `--record`, one line per event: `#seq  at  order  kind  key=value…`.

**`factory-wait`** params: `{ app, until?, timeoutSec? }`. It returns as soon as:

- `outcome 'done'`: the phase is `done`;
- `'stopped'`: the phase is `stopped`;
- `'needs-you'`: `until === 'needs-you'` and `needsYou(...)` is defined;
- `'timeout'`: the time is up.

It also returns when `ctx.signal` aborts. `timeoutSec` must be > 0, otherwise `invalid`.

### 3.7 CLI runners (`src/cli/commands/factory.ts`)

Follow `src/cli/commands/flows.ts` (`noMoreWords`, `str`, `printText`, `usageError`).

- **new.** One positional is required ("Name the app's folder: foreman factory new <folder> --plan <file>"), and `--plan` is required. Resolve both with `path.resolve(ctx.cwd, …)`. Check the plan with `fs.stat` on the CLI side, so that a typo is a usage error (exit 2) worded like `flow add` (`flows.ts:46-48`). `--limit` goes through `parseLimitUsd`; a problem is a usage error. Send `{ folder, plan, target, limitUsd: cents / 100, line }`. Print with `printText`.
- **status / show / stop / approve.** Send the reference words. `show` refuses `--packet` together with `--record` ("Give --packet or --record, not both."). `approve` without `--packet` is a usage error: "Give the packet's hash: foreman factory show <target> --packet prints it."
- **wait.** `--timeout` goes through `wholeOption(…, '--timeout')` and is sent as `timeoutSec`. Send with `{ waiting: true }`. Print, then set `process.exitCode = FACTORY_WAIT_EXIT[outcome]` when it isn't 0. On `CliError` with `EXIT_DISCONNECTED`, rethrow; exit 5 comes from the client, as in `flows.ts:101-106`.

### 3.8 F2 tests

**`tests/factoryService.test.ts`.** Use a real `ForemanDb` in `tempDir` (`tests/helpers.ts:33`), closed in `afterEach` like `employeeWork.test.ts:35-40`, and use `waitFor` for the pump.

- **create, accepted:** a missing folder whose parent exists (it gets created); an empty folder; a folder holding only the plan (on win32, also with a different case); a folder holding `.DS_Store`.
- **create, refused:** a non-empty folder, `refused`, naming the files and saying nothing was written. The folder is unchanged and no row or event is added. Also: a missing parent, a file given as the folder, a missing plan, an empty plan, a plan over 1 MiB, a binary plan, the same folder twice (`refused`, naming the app), a relative path, a comma in the folder, an unknown target, an unknown line, a limit of 0 or over the max.
- **The plan is never touched.** After a full run to `done`: the bytes and `mtimeMs` are unchanged, `app.plan.sha256` equals the sha256 of the bytes, `factoryPlanText` equals the text, and the app folder is still empty (stubs write nothing).
- **Happy path.** It waits at app approve (`needsYou` is set), and right after Shape passes `appPacket().hash === app.position.packetHash` (the packet includes the stub's order and `target 'web'`). `approve` with the right prefix leads to Setup and creates the orders (`orders-created` once), then the order waits at approve. A second approve takes it to `done`. Event kinds are in order, and `foldLine(APP_LINE, appEvents)` and `foldLine(ORDER_LINE, orderEvents)` equal the stored positions.
- **Refused transitions** change nothing and add no event: approve when nothing waits; approve with a wrong prefix (`refused`, saying the packet changed); approve with a prefix under 12 characters (`invalid`); stopping something that has ended.
- **Packet changed.** Change the stored order spec directly through the db, then approve with the old hash: `refused`, nothing appended.
- **Tries.** An injected verify runner always fails: after three tries the order is `blocked` with `tries.build === 3`, and `needsYou` says blocked. The next order doesn't start.
- **Spend.** Injected runners return `spentCents`. When the app reaches its limit the order becomes `paused` before the next station, and no `station-start` follows the limit.
- **Stop.** A runner awaits its signal: `stop` aborts it and its late `pass` is dropped (no pass event after `stop`). `stop <app>` while building leaves every order that hadn't ended `stopped` and `appPhase` `stopped`. `stop <app>/1` leaves order 2 `queued` and `needsYou` naming order 1.
- **Crash recovery.** A runner for `build` never resolves. Wait for `station-start(build)`, then close the db without stopping (the simulated kill). Reopen the **same file** in a new `ForemanDb` and a new `FactoryService` with pass-through stubs, and call `start()`. The events are `station-start, recovered, station-start, pass` for build, there is exactly one pass per station, the tries are unchanged, and it runs to the next approve.
- **Crash in Shape.** The orders are created once: a re-run after recovery doesn't duplicate them, checked through the `(app_id, seq)` index and `orders-created` appearing once.
- **Atomicity.** Make `putFactoryOrder` throw once (`vi.spyOn`). The `apply` throws, and neither the event nor the row changed.
- **Append-only.** `UPDATE factory_events …` and `DELETE FROM factory_events …` throw "append-only".
- **Switch off.** With `enabled()` false, `start()` records nothing and runs nothing.
- **Migration.** A fresh db has the three tables and two triggers. A db at `SCHEMA_VERSION - 1`, with those dropped, upgrades and has them again.

**`tests/cliFactory.test.ts`.** `stubHost` (`tests/cliHost.ts`) with a real `FactoryService` on a temp db; the `runLine`
pattern from `cliFlows.test.ts:575-600`.

- **Table:** names `['factory new','factory status','factory show','factory wait','factory approve','factory stop']` (F3
  appends `'factory doctor'`), group `work`, each in `COMMANDS`, examples parse, help names every option, runner keys
  equal the table. Command and method tiers exactly as in §3.5 / §3.6.
- **Policy (`tierCheck`):** `factory-approve` with a turn token refused even with the opt-in, served with the app token
  and no caller; `factory-new` from a turn without the opt-in refused naming "Let agents start workspaces and queue
  messages", served with it; reads served to a turn; `factory-new` with `ctx.cap` refused.
- **Off / absent:** every method answers `refused` with `FACTORY_OFF` (exit 7); no `host.factory` gives `not-supported`.
- **new:** relative `<folder>` and `--plan` resolved against `cwd`; a missing plan file, `--limit abc`, `--limit 0` and
  `--target ios` are usage errors (exit 2) with nothing sent; `--json` has a top-level `id`.
- **Exit codes:** `wait` 0 (needs-you), 0 (done), 1 (after `stop <app>`), 2 (timeout, `timeoutSec` 0.2 at method level);
  `approve` 7 on a changed packet, 2 without `--packet`; `stop` of an ended order 7; `status nope` 8; `show acme/9` 8.

## 4. F3: sandbox runner (`src/main/factorySandbox.ts`)

### 4.1 Pure part

```ts
export interface WorkOrderContainer {
  name: string                    // /^foreman-factory-[a-z0-9-]{1,40}$/
  image: string                   // a tag or digest; never empty
  appFolder: string               // absolute host path; no comma or line break
  network: string                 // the app's internal network; never 'host', 'bridge', 'default' or 'none'
  user: string                    // 'uid:gid', uid ≥ 1000; never 0 or 'root'
  limits: { memoryMb: number; pids: number; cpus: number; tmpMb: number }
  env: Record<string, string>     // keys /^[A-Z_][A-Z0-9_]*$/; refused: /TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL|GH_|GITHUB|ANTHROPIC|OPENAI|SSH_AUTH_SOCK|DOCKER/i
  labels: Record<string, string>  // foreman.factory.app, foreman.factory.order
  command: string[]
  mode: 'detached' | 'once'
}
export const APP_MOUNT = '/work'
export function workOrderRunArgs(c: WorkOrderContainer): string[]   // throws Error with every problem listed
export function networkCreateArgs(name: string, appId: string): string[]  // ['network','create','--internal','--label',`foreman.factory.app=${appId}`, name]
export function sealProblems(args: readonly string[]): string[]     // an independent check of a `docker run` argument list
```

`workOrderRunArgs` gives, in this order:

```
run, (--rm when once | -d when detached), --name <name>, --pull never, --network <network>, --user <user>,
--cap-drop ALL, --security-opt no-new-privileges, --read-only,
--tmpfs /tmp:rw,nosuid,nodev,size=<tmpMb>m, --tmpfs /vercel:rw,nosuid,nodev,size=256m,uid=<uid>,gid=<gid>,
--mount type=bind,source=<appFolder>,target=/work, --workdir /work,
--pids-limit <pids>, --memory <memoryMb>m, --memory-swap <memoryMb>m, --cpus <cpus>, --ipc private, --init,
--hostname factory, -e HOME=/vercel, -e KEY=VALUE…(sorted), --label k=v…(sorted), <image>, …command
```

`/vercel` is the HOME of the existing sandbox image (`resources/sandbox/Dockerfile`); with a read-only root it needs a tmpfs.

`sealProblems` reports each of the following:

- a missing `--cap-drop ALL`, `no-new-privileges`, `--read-only`, `--pids-limit`, `--memory` or `--network`;
- any `--privileged`, `-v` or `--volume`, `--add-host`, `host-gateway`, `docker.sock`, `--network host` or `--network=host`, `--pid host`, `--ipc host`, `--userns host`, `--device`, `--cap-add`, `seccomp=unconfined` or `apparmor=unconfined`;
- more than one `--mount`, or a mount whose target isn't `/work`;
- `--user` 0 or root;
- an `-e` without `=` (it would copy Foreman's own variable).

`workOrderRunArgs` calls `sealProblems` on its own output and throws if it is not empty.

```ts
// The probe script prints one line per check: `CHECK <name> ok|fail <detail>`.
export const PROBE_CHECKS = ['non-root', 'no-caps', 'no-sudo', 'read-only-root', 'tmp-writable', 'home-writable', 'work-writable', 'no-docker-socket',
  'mounts', 'no-default-route', 'no-internet', 'no-host-gateway', 'no-host-loopback', 'env-clean', 'pids-limit', 'memory-limit'] as const
export const PROBE_SCRIPT: string          // POSIX sh; uses only what the sandbox image has (curl, ip, id, grep)
export function parseProbe(output: string, expected = PROBE_CHECKS): DoctorItem[]   // DoctorItem from cli/protocol.ts; a missing check is a problem
export function mountProblems(mountinfo: string): string[]   // binds allowed only at /work, /etc/hosts, /etc/hostname, /etc/resolv.conf
```

What each check proves: `non-root` `id -u` ≠ 0; `no-caps` `CapEff` in `/proc/self/status` all zeros; `no-sudo` `sudo -n
true` fails (the image has NOPASSWD sudo; `no-new-privileges` must defeat it); `read-only-root` writing `/etc/x` fails;
`tmp-writable`, `home-writable` (`$HOME`, the `/vercel` tmpfs owned by the user), `work-writable` succeed;
`no-docker-socket` neither `/var/run/docker.sock` nor `/run/docker.sock` exists; `mounts` `/proc/self/mountinfo`
(printed after the check lines) passes `mountProblems`; `no-default-route` `ip route` has no `default`; `no-internet`
`curl --max-time 5 https://registry.npmjs.org/` fails; `no-host-gateway` / `no-host-loopback` `curl --max-time 3` to
`host.docker.internal:<port>` and to the network's `.1` address fail, where `<port>` is a nonce listener main opens on
`127.0.0.1` for the doctor's duration (Docker Desktop resolves `host.docker.internal` even without `--add-host`, so it is
tried, never assumed); `env-clean` no variable name matches the secret pattern; `pids-limit` / `memory-limit`
`/sys/fs/cgroup/pids.max` and `memory.max` equal the limits.

### 4.2 Doctor

`foreman factory doctor` is added to `FACTORY_COMMANDS` (usage `foreman factory doctor`, example `foreman factory doctor --json`, tier `act`, method `factory-doctor` act). It is behind the switch like every factory command. Exit 0 when every item is `ok`, exit 1 on any problem. Its JSON is `{ items: DoctorItem[], text }`.

It runs `FactorySandbox.doctor(cli: DockerCli = dockerCli)` (the `DockerCli` type is from `dockerProvider.ts:74`, so tests stub it):

1. Docker is reachable (`docker version`). If not, a problem item with the fix "Start Docker Desktop".
2. A remote daemon is refused (`remoteEndpoint`, `dockerProvider.ts:921`): a bind mount can't reach it.
3. The image comes from `new DockerProvider({}, undefined, cli).ensureImage(note)` (`dockerProvider.ts:464`). The first build takes minutes and fetches from the network (Q8).
4. Make a throwaway empty folder in `os.tmpdir()` as the app folder, and the nonce listener.
5. `networkCreateArgs`, then `docker run` with `workOrderRunArgs({ mode: 'once', command: ['sh', '-c', PROBE_SCRIPT, 'probe', port] })`.
6. `parseProbe`.
7. Always, in `finally`: remove the network, the folder and the listener.

`FactoryService` gains `sandboxReady?: () => Promise<string | null>`, which returns null when the doctor passed on this daemon in this process. When it isn't null, the pump leaves the next **order** `queued` (it never applies `start`; this is a service precondition, not a `lineStep` rule), and `needsYou` says "Run `foreman factory doctor`: <reason>". The app line (stubs) is unaffected. Absent (tests, F2): orders start as before.

### 4.3 F3 tests

`tests/factorySandbox.test.ts` uses no daemon:

- Every flag in §4.1 is present. There is exactly one `--mount`, with the right source and `/work` as target.
- **Mutation.** For each forbidden form, appending it to good args makes `sealProblems` name it.
- **Refused:** a relative folder, a comma, a root user, `network: 'host'`, a secret-looking env key, an empty image.
- **Windows.** A `C:\Users\x\acme` source reaches `--mount` as it is, and no `-v` is produced.
- **`parseProbe`:** all ok; one fail; one missing; garbage lines ignored.
- **`mountProblems`:** sample mountinfo lines with an extra host bind (`/run/desktop/mnt/host/c/Users`) give a problem; the allowed set gives none.
- **Doctor with a stub `DockerCli`:**
  - The arguments sent to `run` equal `workOrderRunArgs(...)`.
  - The network is removed after a failed run.
  - A daemon that is down gives a problem item.
  - A remote context is refused.

`tests/factorySandbox.integration.test.ts` is opt-in, like `docker.integration.test.ts:1-30` (skipped unless `FOREMAN_DOCKER=1`). It runs the real doctor and expects every item to be `ok`.

## 5. F4 and F5

Anchors in this section point at the F3 working tree of 2026-12-23 (`factorySandbox.ts`, `factory.ts`, `cli/factory.ts`
are not committed yet); re-anchor with `rg` if lines moved.

### 5.0 Evidence and deviations

| # | Finding (run on this machine, Docker Desktop 29.1.3, Windows 11) | Consequence |
|---|---|---|
| E1 | A container on an `--internal` network could not reach a Windows host listener on `0.0.0.0` at any address: `host.docker.internal`, `gateway.docker.internal`, `192.168.65.254`, `192.168.65.1`, the internal network's gateway `172.21.0.1`, the egress bridge's `172.22.0.1`. The gateway address lives in Docker Desktop's VM, so Foreman's main process can't bind it. | The proxy **can't run in main**. It is a container on two networks: the app's internal network (alias `proxy`) and its own egress bridge. A work container reached it as `proxy:3128`; outside names still didn't resolve and direct `curl` to npm failed. |
| E2 | The same proxy container on the egress bridge **did** reach the host's loopback via `host.docker.internal` (the listener saw `127.0.0.1`), had `ip_forward=1`, and reached npm (200) and api.anthropic.com. `--sysctl net.ipv4.ip_forward=0` and `net.ipv6.conf.all.forwarding=0` both took effect. | The proxy refuses by **resolved address**, not just by name (5.2), connects to the exact address it checked, and runs with forwarding off. |
| E3 | `docker create -i` then `docker start -a -i` with a piped stdin delivered a line to the container; the container saw EOF and kept running after the client was killed; the value was in neither `docker inspect` (Env, Args) nor anywhere but the process. `docker logs` kept its stdout. | The key and the proxy code go in **over stdin** (no env, no argv, no file). The ledger is the proxy's stdout, read from `docker logs`, which survive until `docker rm`. |
| E4 | Headless Claude Code (`@anthropic-ai/claude-agent-sdk-win32-x64` 0.3.330, `claude.exe -p`) with `ANTHROPIC_BASE_URL=http://127.0.0.1:<port>` and `ANTHROPIC_API_KEY=foreman-factory-proxy-placeholder` (empty config dir) started, sent one `POST /v1/messages?beta=true` (streaming) with `x-api-key: foreman-factory-proxy-placeholder`, **no** `Authorization`, and accepted a fake SSE reply. | `PROXY_KEY_PLACEHOLDER` (`factorySandbox.ts:39`) works as is. The model route must accept the `?beta=true` query. |

Deviations from the plan and from §0–§7:

- **D9** One proxy container **per run** (an app line or order line's stretch of stations that use the model), not one per
  app, with its budget fixed at start. No control port: nothing on the internal network can raise a limit.
- **D10** The model host is **never reachable by CONNECT**, even though `WEB_PROFILE.network.allow` lists it: an unmetered
  tunnel would let a container spend (or exfiltrate) with a key of its own. `egressPolicy()` splits the list.
- **D11** Spend comes **only from the proxy's meter**, as `spend` events written by main from the ledger. They are recorded
  whatever the line's state, so a stopped or crashed station still pays (today `finish()` drops a stopped station's result
  with its `spentCents`, `factory.ts:561-565`). `StationResult.spentCents` stays for the stubs and tests; month-2 runners
  must not report model spend through it.
- **D12** Amends §6 "Nothing outward": the doctor's positive check fetches `https://registry.npmjs.org/` through the proxy.
  No model call is made in month 1 (the doctor's model route answers from inside the proxy, 5.2). F5 makes no network call.
- **D13** The doctor's pass stays in memory (re-run after each start, as F3), but it now gates **every order
  `station-start`** as well as `start`, and it pins the **image ID** it tested; proxy and work containers run that ID.
- **D14** The monthly cap is Foreman's own count of the factory's metered spend per UTC month. The person should also set
  the same cap on the key in the Anthropic Console; Foreman can't read or enforce that one.
- **D15** F5 never reads the upstream repository from the app folder's git config, which agents write: `--upstream` is
  required. Server-side tools (web search, web fetch, code execution, MCP) are refused by the proxy (5.2), so no
  web-search pricing is needed.

### 5.1 F4 files

| File | Change |
|---|---|
| `src/main/factoryProxy/proxy.ts` | **New.** Runs inside the proxy container. Imports only `node:*` and `import type`. Exports the pure rules (5.2) and `startProxy(config, io)`. Main imports **types only** from it (a value import would make rolldown split a shared chunk into the bundle). |
| `src/main/factoryProxy/main.ts` | **New.** The bundle's entry: takes the config the loader left on `globalThis`, deletes it, calls `startProxy`. |
| `electron.vite.config.ts:23` | Add `factoryProxy: 'src/main/factoryProxy/main.ts'` beside `sandboxHost`, with a comment like line 11. |
| `src/main/factoryEgress.ts` | **New.** Main side: `egressPolicy`, `proxyRunArgs`, `proxyArgProblems`, `PROXY_LOADER`, `launchProxy`, `parseLedgerLine`, `readFactoryProxyBundle`, `FactoryEgress` (5.3). |
| `src/main/factorySandbox.ts` | `WORK_PROXY_ENV`; `inputProblems` (`:71-101`) pins the proxy variables' values; the doctor gains the proxy and five checks (5.4); `pass()` returns the image ID; doctor containers and networks get `foreman.factory.role=doctor`. |
| `src/main/factory.ts` | `recordSpend`, the station-start gate, `heldOrder`, `sweep` hook, `LINE_KINDS` moved to shared (5.5). |
| `src/shared/factory.ts` | `meteredMicros?` on `FactoryApp`/`FactoryOrder`; `FactoryEventKind` gains `'spend' \| 'proxy-ended'`; export `LINE_KINDS`. |
| `src/main/db.ts` | `factoryEventsOfKind(kind, sinceIso)` (no migration: no new column or index). |
| `src/main/core.ts:1074-1075`, `src/main/index.ts:740,998-999` | Construct `FactoryEgress`; pass `sweep`, the bundle reader and the key accessors (5.5). |
| `src/main/cli/factory.ts`, `src/shared/cli/factory.ts`, `src/shared/cliCommandsFactory.ts`, `src/cli/commands/factory.ts` | `factory key set/status/clear` (5.6); doctor text. |
| `tests/factoryService.test.ts:78-79` | **Must change**: `lineEvents` drops two kinds by name; make it keep only `LINE_KINDS`, or `spend` breaks `foldLine`. |
| tests | `factoryProxy.test.ts`, `factoryEgress.test.ts` (new); additions to `factoryService`, `factorySandbox`, `cliFactory`, the integration test (5.7). |

### 5.2 The proxy (`src/main/factoryProxy/proxy.ts`)

```ts
export interface ProxyConfig {
  v: 1
  runId: string                       // /^r-[0-9a-f]{12}$/, in every ledger line
  connectAllow: string[]              // lower-case host or *.suffix; never a model host
  modelHosts: string[]                // ['api.anthropic.com']: refused on CONNECT
  model: { upstream: 'https://api.anthropic.com' | 'echo' | string; key: string | null; allowPrivateUpstream: boolean }
  budgetMicros: number                // what this run may spend, integer ≥ 0
}
export interface ProxyIo { lookup(host: string): Promise<string[]>; ledger(line: string): void; now(): number }  // tests inject
export function startProxy(c: ProxyConfig, io: ProxyIo): Promise<{ close(): Promise<void>; ports: { connect: number; model: number } }>
export function configProblems(c: ProxyConfig): string[]
export function connectTarget(authority: string, c: ProxyConfig): { host: string } | { refused: string }
export function blockedAddress(ip: string): string | null          // why, or null for a public address
export function sniOf(clientHello: Uint8Array): string | null
export function forwardHeaders(raw: readonly string[], key: string): Record<string, string>
export function modelRequestProblems(method: string, url: string, headers: Record<string, string>, body: unknown): string[]
export interface Usage { input: number; output: number; write5m: number; write1h: number; read: number }
export const PRICES: Record<string, { inMtok: number; outMtok: number; write5mMtok: number; write1hMtok: number; readMtok: number }>  // micro-dollars per million tokens
export function costMicros(model: string, u: Usage): number         // ceil; throws on an unpriced model
export function reserveMicros(model: string, bodyBytes: number, maxTokens: number): number
export function foldUsage(acc: Usage, event: unknown): Usage        // one parsed SSE `data:` object or a whole JSON reply
export type LedgerLine =
  | { t: 'ready'; run: string; ports: { connect: number; model: number } }
  | { t: 'reserve'; run: string; n: number; model: string; micros: number }
  | { t: 'commit'; run: string; n: number; model: string; micros: number; usage: Usage; status: number; complete: boolean }
  | { t: 'limit'; run: string; spentMicros: number; budgetMicros: number }
  | { t: 'refused'; run: string; kind: 'connect' | 'model'; what: string; why: string }
```

Rules (each is a pure function with its own tests):

- **`configProblems`**: integers, run id shape, no model host in `connectAllow`, `upstream` is
  `https://api.anthropic.com` or `'echo'` unless `allowPrivateUpstream` (only the integration test sets it; `FactoryEgress`
  never does, and a test pins that).
- **CONNECT, port 3128.** Only `CONNECT host:443`. `connectTarget` lower-cases, drops one trailing dot, refuses
  `user@`, any port but 443, an IPv4 or bracketed IPv6 literal, a model host, and a name that is neither an exact entry
  nor below a `*.suffix` entry on a label boundary (`*.npmjs.org` doesn't match `evilnpmjs.org` or `npmjs.org`). Then
  `io.lookup` gets every address; **any** blocked one refuses: `0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`,
  `172.16/12`, `192.168/16` (which holds Docker Desktop's `192.168.65.254`), `224/4` and up, `::`, `::1`, `fc00::/7`,
  `fe80::/10`, IPv4-mapped forms of all of those. It connects to the first checked address (no second lookup), answers
  `200`, then reads the first client record: `sniOf` must equal the host, else it closes (no SNI is refused). 64 tunnels
  at most, 5 minutes idle. Any other method or an absolute-form `GET http://…` gets `403`.
- **Model route, port 8080.** `modelRequestProblems` allows only `POST /v1/messages` and `POST /v1/messages/count_tokens`,
  with no query or exactly `?beta=true`; a JSON body ≤ 32 MiB; `model` in `PRICES`; integer `max_tokens` 1..128000 on
  `/v1/messages`; no `speed` other than `standard`, no `inference_geo`, `service_tier`, `container` or `mcp_servers`;
  no tool whose `type` starts with `web_search`, `web_fetch`, `code_execution` or `mcp`; no `anthropic-beta` value
  starting with `mcp-client`, `code-execution`, `files-api`, `skills`, `fast-mode` or `server-side-fallback`. Everything
  else (batches, files, models, any `GET`) is refused. Refusals answer `403` with
  `{"type":"error","error":{"type":"permission_error","message":"Foreman: …"}}`: the SDKs don't retry a 403.
- **Headers.** `forwardHeaders` works from `rawHeaders`, so duplicates and any case are seen. It forwards only
  `content-type`, `accept`, `anthropic-version` (default `2023-06-01`) and `anthropic-beta`, then sets `x-api-key` to the
  real key. `authorization`, `cookie`, `proxy-authorization`, every client `x-api-key` and all else are dropped. A run with
  `key: null` refuses model requests ("No model key is saved: `foreman factory key set`").
- **Meter.** For `/v1/messages`: `reserve = ceil((bodyBytes × max(inMtok, write1hMtok) + max_tokens × outMtok) / 1e6)`
  (a token is at least one byte; add a fixed 8 000 input tokens per request for what the API adds outside the body,
  such as the tool-use system prompt, so this bounds the real cost). It is admitted only when
  `spent + openReserves + reserve <= budgetMicros`; otherwise `403` and a `limit` line, and every later request is
  refused too. On admit it writes `reserve` **before** opening the upstream. Replies stream through unchanged; `foldUsage`
  keeps the **last** value per field from `message_start.message.usage` and each `message_delta.usage` (they are
  cumulative), or reads `usage` from a JSON reply; `cache_creation.ephemeral_5m/1h_input_tokens` when present, else all of
  `cache_creation_input_tokens` at the 1h price. A complete reply commits `costMicros` (max of the request's and the
  reply's `model` prices); an upstream error status before any body commits 0; a reply cut short (client gone, upstream
  reset, timeout) commits the **whole reservation** with `complete: false`. `count_tokens` is free and unmetered.
  Ledger lines go out with `fs.writeSync(1, 'LEDGER ' + json + '\n')` (synchronous, so a line written is a line kept).
- **`'echo'` upstream** (the doctor only): answers itself with
  `{ type: 'foreman-echo', forwarded: string[] /* header names */, apiKey: 'replaced' | 'missing' }` and never the key.
- **`PRICES`**, micro-dollars per million tokens, from the Claude API reference cached 2026-11-03; the coder re-checks the
  pricing page and puts the date in a comment. A model with any field unknown is **left out** (so refused).
  `claude-opus-5-5`: in 4 000 000, out 20 000 000, read 200 000; `claude-sonnet-5-5`: in 2 000 000, out 10 000 000,
  read 100 000. The coder fills both cache-write prices (5m, 1h) from the pricing page; until every field of a row is
  filled from the page, that model stays out of `PRICES`. Haiku 5.5 also needs its above-100K tier.

### 5.3 Main side (`src/main/factoryEgress.ts`)

```ts
export function egressPolicy(p: TargetProfile): { connectAllow: string[]; modelHosts: string[] }   // model hosts: api.anthropic.com
export const PROXY_LOADER: string   // `node --input-type=module -e` text, under 600 chars: read stdin to EOF; first line is the
                                    // config; the rest is the bundle, written to /tmp/proxy.mjs; config on globalThis; import it
export interface ProxyContainer { name: string; runId: string; appId: string; image: string; egress: string; internal: string }
export function proxyRunArgs(p: ProxyContainer): string[]
export function proxyArgProblems(args: readonly string[]): string[]
export function launchProxy(cli: DockerCli, p: ProxyContainer, config: ProxyConfig, bundle: string): Promise<{ ports: { connect: number; model: number } }>
export function parseLedgerLine(text: string): LedgerLine | null   // `LEDGER {…}` only; anything else null
export function readFactoryProxyBundle(outDir: string): string | null   // out/main/factoryProxy.js; null when not built
export interface EgressRun { appId: string; orderId: string | null }
export interface ProxyHandle { name: string; runId: string; env: Record<string, string> }   // env = WORK_PROXY_ENV
export class FactoryEgress {
  constructor(host: { cli: DockerCli; image(): string | null; bundle(): string | null; modelKey(): string | null
    budgetMicros(run: EgressRun): number; record(run: EgressRun, lines: LedgerLine[]): void })
  start(run: EgressRun): Promise<ProxyHandle>
  stop(h: ProxyHandle): Promise<void>
  restart(h: ProxyHandle, run: EgressRun): Promise<ProxyHandle>
  sweep(): Promise<void>
}
```

- **`proxyRunArgs`** gives, in order: `create -i --name foreman-factory-proxy-<app8>-<run12> --pull never
  --network <egress> --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges --read-only
  --tmpfs /tmp:rw,nosuid,nodev,size=64m --pids-limit 128 --memory 256m --memory-swap 256m --cpus 1
  --sysctl net.ipv4.ip_forward=0 --sysctl net.ipv6.conf.all.forwarding=0 --log-driver json-file --log-opt max-size=20m
  --log-opt max-file=5 --label foreman.factory.role=proxy --label foreman.factory.app=<id> --label
  foreman.factory.run=<runId> <imageId> node --input-type=module -e <PROXY_LOADER>`. No `--rm`: the log must outlive the
  process. **`proxyArgProblems`** (called by `proxyRunArgs` on its own output, like `sealProblems`) refuses any `-e`,
  `--env*`, `-v`, `--mount`, `-p`/`--publish`, `--privileged`, `--cap-add`, `--network host`, a missing sysctl, a
  missing `--read-only` or a missing role label.
- **`launchProxy`**: `ensureInternalNetwork` (`factorySandbox.ts:443`) for `foreman-factory-<app8>`; create the egress
  bridge `foreman-factory-out-<app8>` (labelled, not internal); `proxyRunArgs`; `network connect --alias proxy
  <internal> <name>`; `cli.start(['start', '-a', '-i', name])` (`dockerProvider.ts:157`), write
  `JSON.stringify(config) + '\n' + bundle`, end stdin, wait up to 15 s for the `ready` line, then kill the client (the
  container keeps running, E3). The key is in no argument list; a test asserts it over every recorded call.
- **`start(run)`**: refuse without `image()` ("Run `foreman factory doctor` first") or `bundle()`. First drain any
  container labelled for this app (a crashed run's reservations must be settled **before** the budget is read), then
  `budgetMicros(run)` = min(app limit left, monthly cap left), in micros, from the rows' `spentCents × 10 000`
  (rounded-up cents, so conservative); order limits equal the app's in month 1 (Q6), so there is no order term and no new
  field. Every live run's granted budget counts as spent until its proxy is settled, so two apps can't each be granted
  the whole monthly cap. Follow `docker logs --follow <name>` with `cli.start`; each
  ledger line goes to `record`.
- **`stop(h)`**: `docker stop -t 5`, read `docker logs <name>` to the end, `record` whatever wasn't recorded, settle every
  `reserve` with no `commit` as a commit of its full amount (`complete: false`), append `proxy-ended` (refused counts,
  top 20 targets), then `docker rm`. Removal only after the record committed.
- **`restart`** = `stop` then `start` with a fresh budget; same alias, so a work container's env still holds.
- **`sweep()`**, from `FactoryService.start()` only while the factory is on: every `role=work` container an earlier Foreman
  left running is removed first (it could still write an app folder); every `role=proxy` container is drained,
  settled and removed as in `stop`; every `role=doctor` container and network is removed (`docker ps -a --filter
  label=foreman.factory.role=doctor`, `docker network ls --filter …`). Docker missing or down: nothing, no error.

`WORK_PROXY_ENV` (in `factorySandbox.ts`): `HTTPS_PROXY`, `https_proxy`, `HTTP_PROXY`, `http_proxy` =
`http://proxy:3128`; `NO_PROXY`, `no_proxy` = `proxy`; `ANTHROPIC_BASE_URL` = `http://proxy:8080`; `ANTHROPIC_API_KEY` =
`PROXY_KEY_PLACEHOLDER`; `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` = `1`. None matches `SECRET_KEY`, so `env-clean`
still passes. `inputProblems` refuses any other value for those names (a URL with `user:pass@` among them).

### 5.4 Doctor with the proxy (`factorySandbox.ts:508-604`)

After the image step: `docker image inspect --format {{.Id}} <tag>` and keep the ID; run the probe by **ID**. Start a
doctor proxy with `launchProxy` (network names `foreman-factory-doctor-<nonce>` and `…-out`, role `doctor`), config:
`egressPolicy(WEB_PROFILE)`, upstream `'echo'`, key `'doctor-' + nonce`, budget 0. The probe gets `WORK_PROXY_ENV`.
`PROBE_CHECKS` gains, after `env-clean`:

| Check | Passes when |
|---|---|
| `proxy-refuses` | Through `proxy:3128`, each of these fails with 403: `example.com:443`, `host.docker.internal:<nonce port>`, `192.168.65.254:<nonce port>`, `1.1.1.1:443`, `registry.npmjs.org:80`, `api.anthropic.com:443`. And the nonce listener's hit count stays 0 (existing rule, `:584`). |
| `proxy-allows` | `curl https://registry.npmjs.org/` through the proxy answers 200. Offline: a problem, fix "Check this computer's internet connection". |
| `model-headers` | `POST http://proxy:8080/v1/messages/count_tokens?beta=true` sent with `Authorization: Bearer x` and `x-api-key: x` gets the echo with `apiKey: 'replaced'` and no `authorization` among `forwarded`. |
| `model-refuses` | `/v1/messages/batches`, `/v1/files`, a `GET`, and a body with a `web_fetch_20260209` tool each get 403. |
| `model-limit` | A valid `/v1/messages` gets 403 naming the spending limit (budget 0). |

The existing direct checks (`no-internet` uses `--noproxy '*'`) stay and must still pass. `finally` removes the probe,
the proxy, both networks, the folder and the listener. `pass(): { daemonId: string; imageId: string; at: string } | null`
replaces reading `passedOn` alone; `ready()` is unchanged.

### 5.5 Service changes (`src/main/factory.ts`)

- **`recordSpend(run: EgressRun, lines: LedgerLine[]): void`**, in the serial queue, one transaction per batch. For each
  `commit` (or settlement) not yet recorded, keyed by `(run, n)` from that run's `spend` events: append
  `{ kind: 'spend', orderId, data: { run, n, model, micros, usage, complete } }`; `meteredMicros += micros` on the order
  and the app; `spentCents += ceil(new / 10 000) − ceil(old / 10 000)` (cents stay whole and only go up). Not through
  `lineStep`: it moves nothing. Then, if `limitReached(app)` (or the order's) or a `limit` line came, and the line is
  `running` or `waiting`: abort the active runner and `apply({ kind: 'limit', reason })`. Spend is recorded even when the
  line is stopped or done.
- **Gate at station-start.** In `prepare` (`:529-533`), for an order, call `sandboxReady()` before `station-start`, as
  `:515-519` does before `start`. A hold leaves the position `running`, applies nothing and ends the loop;
  `heldOrder(orderId): boolean` tells `orderRow`/`appRow` (`cli/factory.ts:101-103`, `:122`) to show "Run `foreman factory
  doctor`: …" for a held running order too, so `wait --until needs-you` returns. `recheck()` (`:471`) restarts it.
- **`FactoryHost`** (`:77-86`) gains `sweep?: () => Promise<void>`; `start()` awaits it (errors logged) before `recover`.
- **Wiring** (`core.ts:1074-1075`): `new FactoryEgress({ cli: dockerCli, image: () => this.factorySandbox.pass()?.imageId
  ?? null, bundle: () => this.factoryProxyBundle(), modelKey: () => this.factoryKey()?.key ?? null, budgetMicros: …,
  record: (run, lines) => this.factory.recordSpend(run, lines) })`; `factoryKey()` parses the app secret below.
  `index.ts:740` sets the bundle reader next to `hostBundle`. Nothing calls `start(run)` in month 1 (the stations are
  stubs); month-2 runners do, and the integration test does.

### 5.6 The key and its CLI

Stored as the app secret `factory:model-key` (`secrets.ts:150-158`, like `agent-access:<id>`), value
`JSON.stringify({ key, monthlyCapCents, setAt })`. The app table is never read by `Environment` (`environment.ts` uses
only `vars`, `agentKeys`, `instanceKeys`, `providerKeys`), so the key reaches no agent, terminal or work container; only
`launchProxy`'s stdin.

| path | tier | usage | options | exit codes |
|---|---|---|---|---|
| `factory key set` | admin, `noAssistant: 'reads a secret from the terminal'` | `foreman factory key set --cap <usd> [--stdin]` | `cap` (string, `<usd>`, "The most the factory may spend in a calendar month (UTC), in US dollars"), `stdin` (`STDIN_SECRET`, as `cliCommandsSettings.ts:366`) | 0 saved; 2 no key, no terminal, no `--cap`, or not an API key; 7 the factory is off |
| `factory key status` | read | `foreman factory key status` | none | 0 |
| `factory key clear` | admin | `foreman factory key clear` | none | 0 |

- The runner reads the key with `readSecret('Anthropic API key for the factory (not shown): ', { stdin })`
  (`input.ts:81`) and `--cap` with `parseLimitUsd`. Main refuses (`invalid`, exit 2) whitespace, a length outside 20..300,
  and anything not starting `sk-ant-api` ("That isn't an API key. A Claude login token (sk-ant-oat…) or an admin key
  (sk-ant-admin…) can't be used: create an API key with a monthly limit in the Anthropic Console.").
- Results: `FactoryKeyResult { saved: boolean; hint?: string /* last 4 */; monthlyCapUsd?: number; spentThisMonthUsd:
  number; setAt?: string; text }`. Texts: "Saved the factory's API key (…abcd), with a monthly cap of $50.00. Set the same
  limit on the key in the Anthropic Console: Foreman counts only what goes through its proxy." / "No API key is saved for
  the factory. `foreman factory key set --cap <usd>` saves one." / "Removed the factory's API key."
- details (plain style, ending with `FACTORY_OFF_NOTE`): the key is kept encrypted with this computer's keychain, never
  printed, logged or put in a container's environment; only the factory's proxy holds it, and agents in the container
  see a placeholder. Examples: `foreman factory key set --cap 50`, `printf %s "$KEY" | foreman factory key set --cap 50
  --stdin`, `foreman factory key status --json`.
- Doctor details (`cliCommandsFactory.ts:26-29`) add: "…and through the factory's proxy: a host off the list, this
  computer and the model API by tunnel are refused, npm is reached, and the model route replaces the key the container
  sends and refuses batches, files and web tools."

### 5.7 F4 tests

**`tests/factoryProxy.test.ts`** (no daemon; `startProxy` runs in-process on `127.0.0.1`, with an injected `lookup` and a
`node:http` fake upstream, `allowPrivateUpstream: true`):

- `connectTarget`: `Registry.NPMJS.org.` allowed; port 80, `user@host`, `1.1.1.1`, `[::1]`, `api.anthropic.com` (even when
  listed), `evilnpmjs.org` against `*.npmjs.org` refused. `blockedAddress`: every range of 5.2 and its IPv4-mapped form;
  `104.16.0.1` passes. `sniOf`: a built ClientHello gives its name; none or garbage gives null.
- **Adversarial, in-process:**
  - CONNECT to a host off the list: 403, a `refused` line, no upstream socket opened;
  - an allowed name that resolves to `127.0.0.1` (rebinding): refused;
  - a tunnel whose SNI differs from the CONNECT host: closed;
  - a request with its own `Authorization: Bearer stolen` and two `X-Api-Key` headers: the upstream sees exactly one
    `x-api-key`, the configured one, and no `authorization`;
  - exceeding the limit: with a budget for about three replies, the fourth is refused **before** any upstream call, with
    a `limit` line; committed micros never exceed the budget;
  - a request after the limit: refused, however small (`count_tokens` stays free and allowed);
  - the client disconnects mid-stream: the reservation is committed whole with `complete: false`;
  - an upstream 500: commit 0; batches, files, `GET`, `speed: 'fast'`, a `web_search` tool, `mcp_servers`, an unpriced
    model, a missing `max_tokens`: each 403 with nothing reserved.
- Meter: `foldUsage` over a recorded SSE sequence takes `message_delta`'s cumulative `output_tokens`; the 5m/1h split and
  the total-only fallback; `costMicros` rounds up; `reserveMicros` ≥ `costMicros` for any usage within the request's bounds.
- `configProblems`: a model host in `connectAllow`, an arbitrary upstream without `allowPrivateUpstream`.
- The file imports only `node:*` and types (read its source and check every `import`).

**`tests/factoryEgress.test.ts`** (stub `DockerCli` recording calls): `proxyRunArgs` holds every flag of 5.3 and
`proxyArgProblems` names each forbidden form appended to it; the key string is in no recorded argument list, only in
the `start -a -i` stdin; `stop` reads logs before `rm`, and a reservation without commit reaches `record` as a full
charge; a duplicated ledger line is recorded once; `start` refuses without the doctor's image ID; `start` drains a
leftover container of the same app before reading the budget (proxy restart mid-order); `sweep` removes `role=doctor`
containers and networks and drains `role=proxy` ones; `FactoryEgress` never sets `allowPrivateUpstream`.

**`tests/factoryService.test.ts`** additions: three commits of 3 000 micros give `spentCents` 1, and 9 000 micros
`meteredMicros`; spend recorded **after** `stop` still counts and the app's next run gets the smaller budget; a commit
reaching the limit aborts the runner and pauses the order, with no later `station-start`; `spend` events don't disturb
`foldLine` (helper fixed); hold at station-start after recovery: no `station-start`, `needsYou` names the doctor.

**`tests/cliFactory.test.ts`**: the table gains `factory key set|status|clear` with tiers as 5.6 and `noAssistant` on
`set`; the key is in no result, text or stored event (scan every `factory_events.json`); `sk-ant-oat01-…`,
`sk-ant-admin01-…`, a key with a space and a missing `--cap` give exit 2; `status` shows the hint only.

**`tests/factorySandbox.test.ts`**: `WORK_PROXY_ENV` passes `inputProblems` and `sealProblems`; `HTTPS_PROXY=http://u:p@x`
is refused; `parseProbe` knows the five new checks; the doctor with a stub CLI runs the probe by image ID and removes the
proxy and both networks after a failed run.

**`tests/factorySandbox.integration.test.ts`** (opt-in `FOREMAN_DOCKER=1`; skipped with a reason when
`out/main/factoryProxy.js` is missing: run `npm run build` first):

1. The doctor passes with every new item `ok`.
2. A fake upstream container on the egress bridge; a proxy via `launchProxy` with `allowPrivateUpstream`; a sealed work
   container (`workOrderRunArgs` + `WORK_PROXY_ENV`) loops `POST /v1/messages` with its own `Authorization` until refused.
   The upstream saw only the configured key; the recorded spend ≤ the budget; the line is paused.
3. From the work container, `curl https://example.com` through the proxy fails; npm works.
4. `docker kill` the proxy during a slow streamed reply; `restart`; the cut reply was charged whole and the next request's
   budget is smaller.
5. If the image has `claude`: `claude -p` in the work container reaches the fake upstream with the configured key, never
   the placeholder.

### 5.8 F5: fork publisher, dry run

**Files.** `src/shared/factoryPublish.ts` (new, pure); `src/main/factoryPublish.ts` (new: gathers inputs, hashes);
`src/main/factory.ts` (`StationResult` pass gains `commit?: string`; `finish` keeps a 40-hex `commit` from `verify` as
`verifiedCommit` and from `review` as `reviewedCommit` in the order's JSON and the pass event); `src/shared/factory.ts`
(`FactoryOrder.verifiedCommit?`, `reviewedCommit?`); CLI files as F4.

```ts
export interface PublishInputs {
  app: { name: string; id: string }; order: { seq: number; title: string; scenarios: FactoryScenario[]; tries: Record<string, number>;
    spentCents: number; approvedPacket?: string; verifiedCommit?: string; reviewedCommit?: string; status: LineStatus; station: OrderStation }
  commit?: { sha: string; tree: string; parents: number; subject: string }   // read from the app folder, if found
  upstream?: string; forkOwner?: string; base: string; line: { name: string; version: number }; profile: { name: string; version: number } | null
}
export interface PublishPlan {
  order: string; commit: string; upstream: string; fork: string; remoteUrl: string; branch: string; refspec: string
  push: string[]          // git arguments, e.g. ['push', '--no-verify', '--porcelain', '--force-with-lease=refs/heads/factory/acme-1:', url, refspec]
  pr: { repo: string; base: string; head: string; title: string; body: string; draft: true; args: string[] }   // gh arguments
}
export function publishBlockers(i: PublishInputs): string[]
export function publishPlan(i: PublishInputs): PublishPlan          // throws when blockers isn't empty
export function publishPlanText(p: PublishPlan): string             // stable(); main hashes it
export function factoryBranch(appName: string, seq: number): string // 'factory/<slug>-<seq>', git-ref safe
```

- **Inputs.** The commit comes only from `order.verifiedCommit`. The app folder is read with a hardened git: env from
  `noGithubEnv()` (`github.ts:269`) plus `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL` an empty file,
  `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`; arguments `-c core.fsmonitor=false -c core.hooksPath=<empty dir>`;
  only `rev-parse --verify <sha>^{commit}` and `cat-file -p <sha>`. Nothing reads its remotes (D15). `--upstream
  owner/name` is required; `--fork-owner <login>` too; `--base` defaults to `main`.
- **Blockers** (each a sentence): no verified commit ("In this version Verify is a stub and records none."); a reviewed
  commit that differs (evidence drift); the commit isn't in the app folder; a malformed upstream or login; **the fork
  owner equals the upstream owner** (the factory must push to its own account's fork, never your repository); the order is
  stopped.
- **Body** from records only: title = the spec's title; body lists the scenarios (`S1 [new] …`), the approved packet hash,
  the verified commit, tries per station, spend, line and profile versions, and "Opened from the factory's fork by its
  own account, which can't merge here." No agent text.
- **Command** `factory publish`, tier **admin** (the same command will push later; a tier never moves), `noAssistant:
  'publishing is yours to run'`, usage `foreman factory publish <order> --dry-run --upstream <owner/name> --fork-owner
  <login> [--base <branch>]`. Without `--dry-run`: exit 7, "Publishing is off in this version: only --dry-run is
  available, and nothing leaves this computer." JSON: `FactoryPublishResult { dryRun: true; plan?: PublishPlan; hash?:
  string; blockers: string[]; text }`. Text: the plan as `Push <commit12> to <remoteUrl> as <branch>`, the exact `git`
  and `gh` argument lines, the PR title and body, then `Plan: <64 hex>`. Exit codes: 0 a plan with no blocker; 2 a
  missing option; 7 off, not a dry run, or blockers (all listed); 8 no such order. Writes nothing; no network.
- **Later, behind the owner's opt-in (not built now).** `foreman factory publishing on --fork-owner <login>` (admin)
  records the opt-in; `foreman factory github-token set [--stdin]` (admin) stores the factory account's token as the app
  secret `factory:github-token`; `foreman factory publish <order> --plan <hash>` (admin) recomputes the plan and refuses
  unless the hash matches what the dry run printed (as `approve` does with packets). It copies exactly the verified
  commit's objects into a bare repository Foreman owns (no git command runs with the app folder's config or hooks), pushes
  `<sha>:refs/heads/<branch>` as `gitActions.ts:325` does with `noGithubEnv()` plus the factory token, opens the draft PR
  with `gh` under an empty `GH_CONFIG_DIR`, and appends `published` with the PR URL. Never the owner's `gh` login.

**F5 tests** (`tests/factoryPublish.test.ts`, a temporary git repository and an injected Verify runner returning
`commit`): `publishPlan` is deterministic and its text hash changes with the commit, base, title or fork owner; each
blocker on its own; fork owner = upstream owner refused; a reviewed commit that differs refused; a stub order gives the
"no verified commit" blocker and exit 7; the hardened git runner is called only with `rev-parse`/`cat-file` and the
`-c` overrides (a planted `.git/hooks/*` and `core.fsmonitor` script never run: they would write a marker file);
`factory publish` without `--dry-run` exits 7; the command is admin with `noAssistant`.

### 5.9 F4/F5 verification checklist

Commands: `npm run typecheck`; `npm test -- tests/factoryProxy.test.ts tests/factoryEgress.test.ts tests/factoryService.test.ts
tests/factorySandbox.test.ts tests/cliFactory.test.ts tests/factoryPublish.test.ts tests/cliHelp.test.ts tests/cliDocs.test.ts`;
`npm run build`, then check `out/main/factoryProxy.js` is one file importing only Node built-ins (`bundleClosure`,
`agentHost/sandboxPackage.ts`); with Docker, `FOREMAN_DOCKER=1 npx vitest run tests/factorySandbox.integration.test.ts`.

In the diff:

1. `rg "api.anthropic.com" src/main/factoryProxy` shows it only as the production upstream and a model host; the CONNECT
   path refuses it.
2. The key appears in no `-e`, argv, env file, log line, ledger line, event or CLI result (`rg "factory:model-key"` shows
   only the secret accessors).
3. `reserve` is written before the upstream is opened; a cut reply commits the full reservation; `recordSpend` never
   checks the line's status before recording.
4. Every order `station-start` is preceded by `sandboxReady()`; work and proxy containers use `pass().imageId`.
5. `proxyArgProblems` runs on `proxyRunArgs`' own output; no `-p`/`--publish` anywhere; both sysctls present.
6. No `git push`, `gh `, `fetch` or `api.github.com` call in F5; the publish command has no non-dry-run path.
7. `docs/cli.md` changed only by `npm run docs:cli`; no UI, i18n, `Api` or `types.ts` change; no migration.

**Fail** if a host off the list, this computer or the model API by tunnel is reachable through the proxy; a client
`Authorization` or `x-api-key` reaches the upstream; committed spend can exceed a run's budget; stopping, killing or
restarting a proxy loses a reservation; an order starts or resumes a station without the doctor's pass; or F5 touches
the network.

**F4/F5 risks.** (a) Docker's log rotation (100 MB per proxy) or a Docker Desktop reset before a drain loses ledger lines;
`stop` drains before `rm`, and a run's open reservations are at most its budget. (b) Claude Code may send a field or beta the
proxy refuses, or call a Haiku model for background work, which stays unpriced until filled in (fail closed). Pinning
its small model through an `ANTHROPIC_*` variable would also need `ENV_ALLOWED` and the probe's `env-clean` to grow. (c) npm sits behind a CDN: SNI matching
blocks plain domain fronting, but an allowed host is still a channel out for whatever it accepts. (d) The proxy itself
can reach this computer's loopback (E2); only its resolved-address check stands in the way, so that function carries the
heaviest tests. (e) The price table must be kept up to date by hand; an unpriced model is refused rather than guessed.

## 6. Constraints for the coder

- Read `AGENTS.md`. Never read `core.ts`, `types.ts`, `sessions.ts`, the locale files or `docs/cli.md` whole: use `rg` and read a range.
- Follow the surrounding style: type imports, single quotes, no semicolons, comments that say why, and the plain-English messages of `main/cli/flows.ts`.
- No new dependencies. Use `node:crypto`, `node:fs/promises`, `node:path`, `node:net` (F3) and zod (already present).
- **No UI and no i18n keys.** `foreman` CLI output is an intentional English-only surface (`docs/design-system.md:737`, item 9). Errors thrown in main also stay English. Do not touch `src/renderer/`, `src/preload/`, `Api` or `src/shared/types.ts` (D2, D3).
- Regenerate `docs/cli.md` with `npm run docs:cli`; never hand-edit it.
- Append the migration only: never edit a shipped entry. Update the two offset tests (§3.1).
- Keep persisted data and public APIs compatible: no existing table, column, setting, CLI command or method changes. The only edits to existing behaviour are `policy.ts:102` (the act list gains `factory-new`) and `export` on `stable` in `shared/flows.ts`.
- **Nothing outward.** No `git push`, no `gh`, no GitHub API, no repository creation. The only network use is Docker's own image build in F3 (Q8). No agents run. F4 adds one more: the doctor's npm check through the proxy (D12); F5 makes no network call.
- Use the existing helpers: `findByRef`, `columns`, `textParam`, `numberParam`, `flagParam` and `paramsObject` (`kit.ts`), `refused` and `notFound` (`refs.ts`), the `DockerCli`, `dockerBinary` and `remoteEndpoint` from `dockerProvider.ts`, and `isWindows` from `platform.ts`. Do not write a second Docker spawn helper.
- One slice per PR. F1 must not include F2 code.

## 7. Verification checklist (for the Opus verifier)

**Commands**, per slice. On Windows, use `npm.cmd` if PowerShell blocks `npm`.

- F1: `npm run typecheck`; `npm test -- tests/factory.test.ts tests/factoryProfiles.test.ts`.
- F2: `npm run typecheck`; `npm test -- tests/factoryService.test.ts tests/cliFactory.test.ts tests/employeeWork.test.ts tests/memory.test.ts tests/cliHelp.test.ts tests/cliDocs.test.ts tests/cliProtocol.test.ts tests/cliFlows.test.ts tests/cliAutomationCommands.test.ts`.
- F3: `npm run typecheck`; `npm test -- tests/factorySandbox.test.ts`; with Docker running, `FOREMAN_DOCKER=1 npx vitest run tests/factorySandbox.integration.test.ts`.
- Each slice: `npm run build`.

**In the diff, check:**

1. Positions change only through `lineStep`/`apply`. Run `rg "position\s*=" src/main/factory.ts`: every hit must be the result of `lineStep`.
2. The event append and the row write share one `db.transaction`.
3. The migration is the last `SCHEMA` entry, no earlier entry is edited, and it has both triggers.
4. Nothing in `src/shared/factory*.ts` imports from `node:` or from `src/main`.
5. `factory-approve` is `admin`. `factory-new` is in the `policy.ts` start list. No factory method is in `MCP_CLI_READ_COMMANDS` or `CLI_DEDICATED_TOOLS`.
6. `docs/cli.md` was changed only by the generator (`cliDocs.test.ts` "is up to date" passes).
7. There is no `fs.writeFile`, `rename`, `rm` or `utimes` on the plan path or inside the app folder in F2. `rg "writeFile|rename|rm\(|unlink" src/main/factory.ts` should show only the `mkdir` of a missing folder.
8. Nothing under `src/renderer`, `src/preload`, `src/shared/i18n`, `src/shared/types.ts` or `mobile/` changed.
9. F3: `workOrderRunArgs` never emits `-v`, `--add-host` or `--privileged`; `sealProblems` runs on its own output; the doctor cleans up in `finally`.
10. Nothing spawns `git push` or `gh` or calls `api.github.com` in any new file. F5 may print those as arguments in a plan.

**Fail** if any listed command fails; a test is weakened, skipped or re-baselined; a shipped migration is edited;
the events table can be updated or deleted; a non-empty folder is accepted; the plan file is modified; a transition is
made outside `lineStep`; recovery duplicates an event, order or try; an approve works with a stale hash or from an
agent turn; anything in UI, i18n or `Api` changed; or any outward network call appears.

## 8. Open questions and risks for the owner

1. **Q1, outward versus done-when (blocks "month 1 done").** The plan's month-1 bar includes "a PR comes from the fork";
   the owner said nothing outward. F5 is a dry run (D7) until you allow one real fork push and answer plan question 4
   (the factory's GitHub account, a capped API key).
2. **Q2, exit code for a changed packet.** Plan: 6; the code's convention: 7 (D4). Designed as 7; 6 would need a new code
   in `cli/protocol.ts`'s shared table.
3. **Q3, approvals.** Only `foreman factory approve` in month 1, not `foreman approvals`, Needs you or the phone (D3);
   folding in touches `types.ts`, the renderer and the phone contract (month 3 or 4).
4. **Q4, host agents can still approve.** An ordinary workspace agent runs on the host as you, can read `cli.token` from
   the data folder and call `factory approve` with no turn token. The plan admits this; only the container closes it,
   and only for agents inside it.
5. **Q5, the assistant's Run card.** `factory approve` is `noAssistant`. Should a click on the assistant's card count?
6. **Q6, default limit.** $25 per app is a placeholder (plan question 5); order limits equal the app's in month 1.
7. **Q7, near-empty folders.** `.DS_Store`, `Thumbs.db`, `desktop.ini` don't count; everything else (`.git` too) is refused.
8. **Q8, image.** F3 reuses Foreman's sandbox image: its first build fetches Ubuntu, Node and npm packages, and it ships
   `gh`, agent CLIs and NOPASSWD sudo (neutralised by `no-new-privileges` and `cap-drop`, which the doctor proves).
   Month 2 should give the web profile its own image without `gh` or sudo.
9. **Risk: Docker Desktop.** It resolves `host.docker.internal` itself (the doctor tests it); Linux bind-mount ownership
   (uid 1000 versus the host user) and WSL2 performance on Windows-drive folders are month-2 Setup concerns.
10. **Risk: one switch for two features.** Turning Flows on for the factory also shows Flows in the window; a separate key
    later needs a settings registry row and i18n.
11. **Risk: migration tests count back.** `employeeWork.test.ts` and `memory.test.ts` need editing for every migration
    (here and in month 2); worth a follow-up that drops "everything after X" by name.
12. **Risk: recovery re-runs a station.** Stubs are idempotent; real stations (months 2–3) must be safe to re-run from
    their `station-start`, or record a finer checkpoint.
13. **Risk: stopped orders hold the line.** With no resume in month 1, `stop <app>/<n>` leaves the app waiting on that
    order; `stop <app>` is the only way on. Resume and send-back commands come with month 3's line.
