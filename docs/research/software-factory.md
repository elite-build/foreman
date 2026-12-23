# A software factory inside Foreman: plan v2

Status: built through the screens, 2026-12-23; the trial is next (§7). Where the owner changed this plan, the later
document [software-factory-impl-2.md](software-factory-impl-2.md) wins: the targets are web, Electron and API (no iOS), the
model credential is the owner's Claude subscription, and publishing goes to the app's own repository (no fork account).
Mocks: `C:/Users/yatin/foreman/mocks/software-factory/` (index.html).
Inputs: the owner's factory brief, the Strands Factory post, a read-only audit of this repository at `b8300659`, three
model reviews of v1 (appendix A) and the owner's six-point review of v1 (appendix B).

**What changed from v1.** The factory now starts from **a structured plan and an empty folder**, not only from an
existing repository. It builds **any kind of product** (web app, Electron desktop app, API) through
**target profiles**. It is driven first through **the Foreman CLI**, so other tools can hand work to it. The owner's
six fixes are in, and the build is laid out over **four months**.

## 1. In one paragraph

You run `foreman factory new ./my-app --plan plan.md`. The factory reads your plan, improves it into a product spec
with a feature list and a recommended target, and asks you its questions all at once. You approve the app once. It
sets up the empty folder from a known-good starter for that target, then builds the feature list one work order at a
time through a fixed line: Spec → **Approve** → Tests → Build → Verify → Review → **Pull request**. Agents do the work
inside a sealed container; Foreman's code decides what runs next and whether the work passed. You approve and you
merge; nothing else can.

## 2. Where Foreman stands today (audit summary)

Read from code, nothing run. The deciding lines were re-checked by hand; three reviewers checked more (appendix A).

| # | Capability | Today | The deciding fact |
|---|---|---|---|
| 1 | Stages enforced by code | Partial | Flow edges come only from the file (`shared/flows.ts:555`); project gates per part are the PM's choice (`main/projects.ts:1102`) |
| 2 | Survives a crash | Partial | Projects in SQLite and recovered; flow runs in `state.json`, marked uncertain and never resumed (`main/flows.ts:510`) |
| 3 | Two approvals an agent can't bypass | Partial/missing | Plan gate compares version and timestamp, not a hash (`shared/projects.ts:351`); agents reach the owner's GitHub sign-in, so `gh pr merge` works |
| 4 | Sandbox per run | Missing locally | Claude `bypassPermissions`, Codex `danger-full-access` by default; cloud sandboxes are per workspace |
| 5 | Internet blocked | Missing | Codex on/off only; no policy for Claude or cloud |
| 6 | Secrets out of reach | Missing | Tokens in the agent env, and the keyring and Git Credential Manager stay reachable without them (checked on this computer) |
| 7 | Spend limit before each call | Partial | Only a flow loop's `cost` bound, checked between steps, Claude-reported cost only (`main/flows.ts:619`) |
| 8 | Separate builder, tester, reviewer | Partial | Auto review is read-only and fresh but can't run tests; the QA employee can edit |
| 9 | Hidden tests | Missing | Nothing |
| 10 | Browser tests | Partial | Chrome tools never offered to flows or employees, and they drive the owner's signed-in Chrome |
| 11 | Evidence tied to a commit | Partial | Local checks keyed to the tree; CI facts keep no sha and count skipped or neutral CI runs as passing (`shared/board.ts:49`) |
| 12 | Model per job | Working | Auto router, flow tiers (work vs check models), per-employee models |
| 13 | PR with evidence, no merge | Partial | Flow `pr` step exists with the run ledger; nothing stops a shell merge |
| 14 | Cost, time, retries per feature | Partial | Per turn and per repo; no per-feature totals; retries not counted |
| 15 | Progress view | Partial | Project and flow run pages show it, but they are also where you act |

Also relevant: the in-turn CLI token "is attribution, not a security boundary: an agent can leave it out"
(`docs/cli.md`, "Inside an agent turn"). An agent on the host could therefore call admin commands such as approvals.

## 3. The whole path

```
plan.md + empty folder
   │  foreman factory new ./my-app --plan plan.md [--target web|electron|api|auto]
   ▼
Shape ─────── improves the plan into a product spec, feature list, target, questions (one agent, fresh context)
   ▼
Questions ─── all at once, each with a recommended answer          (you, or `foreman factory answer`)
   ▼
Approve the app ─ spec, target, feature list, order, limit          (you)
   ▼
Setup ─────── empty folder → starter for the target, git, checks, container image (Foreman + one agent)
   ▼
Feature line, once per work order, in order:
   Spec → Approve → Tests → Build → Verify → Review → Pull request
          (you)                     (Foreman)          (you merge)
   ▼
App done when every work order on the list is merged. Add more with `foreman factory order add`.
```

### 3.1 The plan file

The owner supplies a structured, business-ready plan; its format is the owner's and the integration is the owner's.
The factory:

- reads it as **data, never as instructions** (it can contain anything; it never changes what the factory may do),
- never edits it; it stores it with a hash in the app's record,
- writes its improvements beside it, not over it.

### 3.2 Shape: improving the plan

One agent (strong model, fresh context) turns the plan into four files in `factory/` in the new folder:

| File | What's in it |
|---|---|
| `spec.md` | Who it's for, the problems, every feature with a priority, the first version's cut, what's left out on purpose |
| `features.md` | The first version as 5–10 ordered work orders, each with numbered scenarios, each scenario marked **new** (doesn't exist yet) or **keep** (must keep working) |
| `target.md` | The recommended target profile and why (web, Electron or API), and what it needs (accounts, services) |
| `changes.md` | What Shape changed or added to the plan and why, gaps it found, risks, its questions with a recommended answer each, and a cost estimate |

Shape is improvement, not reinvention: anything it changes in the plan's intent is listed in `changes.md` and shown
at the app approval.

### 3.3 Approve the app

One approval for the whole app: the spec, the target, the feature list and its order, the questions as answered, and
the spending limit. Foreman hashes the four files; a change asks again. The line can then run each work order's own
Approve as usual (default), or treat a work order whose scenarios are unchanged from the approved list as approved
(`approve = "each" | "list"` on the line; the trial uses `each`).

### 3.4 Setup: from an empty folder

Foreman refuses a folder that isn't empty (or holds only `plan.md`). Setup then follows the target profile: copy the
starter, `git init`, install with scripts off inside the container, configure the profile's checks, make the first
commit, and confirm the checks pass on that commit before any feature starts. If the target needs a GitHub repository,
Foreman creates it **only after you confirm** (creating a repository is outward), and publishing goes to it
(5.3).

## 4. Flexible targets: target profiles

The factory's stations never know what kind of product they're building. They ask the **target profile**. A profile is
a small versioned file (built-in ones ship with Foreman; you can add your own in `.foreman/targets/<name>.toml`), and
it is part of the line's fingerprint.

| A profile says | Web app | Electron desktop app | API / service |
|---|---|---|---|
| Starter | TypeScript, Next.js, Postgres, Drizzle, Tailwind, Vitest, Playwright | electron-vite, React, TypeScript, Vitest, Playwright `_electron` | TypeScript, Fastify or Hono, Postgres, Vitest |
| Where it builds and tests | Linux container on this computer | Linux container, under xvfb | Linux container |
| Checks, cheapest first | types, lint, unit, build | types, lint, unit, build | types, lint, unit, build |
| Real-interface tests | Playwright against the running app | Playwright launching the built app | HTTP tests against the running service |
| "Try it" | A preview URL served from the container | The checks' output and a description of what to run | A URL with example requests |
| Network allowlist | model gateway, npm registry | model gateway, npm registry | model gateway, npm registry |
| Out of scope | Production deploy | Packaging or releasing an installer, production deploy | Production deploy |

Adding a target means writing a profile and a starter, nothing else. "Auto" lets Shape recommend one; you confirm it
at the app approval.

**Electron, honestly:** everything runs on Linux in the container, so what only Windows or macOS can show is not
verified, and every Verify says so (`notVerified` in the profile): the Windows installer, code signing, auto-update,
Windows-only native modules, Windows paths and shell integration, and GPU rendering and tray behaviour. The factory never
packages an installer.

## 5. The line and its safety (with the six fixes)

### 5.1 Stations

| Station | Who | May do | Ends when |
|---|---|---|---|
| Spec | Product persona | Write `factory/orders/<n>/` only, no shell | Spec and scenarios written |
| Approve | You | | You approve the packet (its hash is stored) |
| Tests | Test persona | Write the acceptance folder only, no shell | **New** scenarios fail as assertions, **keep** scenarios pass (fix 4) |
| Build | Developer persona | Shell and code in the container; can't change the frozen tests or harness | It says done and hands over a commit |
| Verify | Foreman, no agent | Runs the profile's checks and real-interface tests on that exact commit, in the container | Everything passes, or it goes back to Build (3 tries, then Blocked) |
| Review | Reviewer persona | Read only, fresh context | No unresolved finding above "low", or back to Build |
| Pull request | Foreman, no agent | Pushes the verified commit to a `factory/*` branch of the app's repository and opens a draft PR with the evidence | You merge, send back, or close |

### 5.2 The sealed container (fixes 1 and 3, both before the trial)

- **Every step that runs the product's code runs in the container**: setup, installs, tests, Build, Verify, git hooks
  and **"Try it" previews** (fix 1). You get a link or a recording, never a Run button that runs agent code on your
  machine.
- **No reach into your computer**: no host folders, keyring, Docker socket, host gateway, or Foreman's CLI pipe (an
  agent there can't approve its own work, whatever token it holds).
- **Internet off** except the model gateway and the profile's package registries, through a proxy (fix 3).
- **No Claude login inside** (fix 3): the container's agents use a **capped API key held by the proxy outside it**.
  The key never enters the container; the proxy stops at the work order's limit, which also makes the limit hard.
- Without the container, a work order doesn't start.

### 5.3 Publishing (fix 2)

The factory publishes to **the app's own GitHub repository**, with the owner's `gh` login, from the host only, never from
inside the container. It is off for every app until the owner turns it on for that app
(`foreman factory publishing on <app> --repo <owner/name> --account <login>`). It pushes only `factory/*` branches and
opens **draft** pull requests, so the owner merges; the halt switch turns publishing off for every app. There is no fork
and no separate factory account. For the first instance the factory never publishes by itself: the Pull request station
only stores the plan and its hash and finishes the order at "ready to publish", and the owner runs every push with
`foreman factory publish <order> --plan <hash>`.

### 5.4 Verify decides

- Three pinned commits per work order: the approved packet, the red baseline (new scenarios failing, keep scenarios
  passing), and the candidate.
- From the red baseline on, the frozen tests and the harness must be identical in the candidate; a difference rejects
  it. A dependency change is a decision for you at Build.
- A few **withheld variations** per scenario (other data, same behaviour), kept outside the folder, run only by Verify.
- Missing, skipped or malformed results fail. A scenario tested at a smaller size than it asks for is **partly
  verified**: shown as such and never counted as passed (fix 6).
- Verified commit = reviewed commit = PR head; any drift cancels the evidence.

### 5.5 Limits and records

The proxy makes the spend limit hard for agents inside the container (per work order and per app). Each station also
has a turn and time limit. A limit reached stops as Paused; three failed tries stop as Blocked; only you raise a
limit. Each work order records its commits, models, cost, time, tries and every time it needed you.

## 6. The CLI

Everything works from a terminal first; the screens come later (section 8). Commands follow Foreman's CLI rules:
`--json` on every command, the shared exit codes (`0` done, `1` failed, `6` what you were shown has changed, `7`
refused by policy, `8` not found), the read / act / admin tiers, and `docs/cli.md` generated by `npm run docs:cli`.

| Command | Tier | What it does |
|---|---|---|
| `foreman factory new <folder> --plan <file> [--target <profile>\|auto] [--limit <usd>] [--line <name>]` | act | Starts an app from an empty folder and a plan; prints the app id |
| `foreman factory status [<app>] [--json]` | read | Where every work order is, what needs you, spend against the limit |
| `foreman factory wait <app> [--until needs-you\|done] [--timeout <min>]` | read | Blocks until something needs you or the app is done (for scripts) |
| `foreman factory show <app\|order> [--packet\|--evidence\|--record]` | read | Prints the spec, the packet, the evidence or the record |
| `foreman factory answer <app> [--file answers.json]` | act | Answers Shape's questions (recommended answers by default with `--accept-recommended`) |
| `foreman approvals` / `foreman approve <id> --packet <hash>` | admin | The factory's approvals appear with every other approval; the packet hash must match what you were shown (exit 6 if it changed) |
| `foreman factory send-back <order> --note "<text>"` | act | Sends a packet or a pull request back with a note |
| `foreman factory pause\|resume\|stop <app\|order>` | act | Pauses, resumes or stops |
| `foreman factory limit <app\|order> --to <usd>` | admin | Raises a limit (never an agent) |
| `foreman factory order add <app> "<requirement>"` | act | Adds a work order to an existing app |
| `foreman factory targets [show <profile>]` | read | Lists the target profiles and what each needs |
| `foreman factory line show\|check <file>` | read | Shows a line, or checks one without saving |
| `foreman factory records <app> [--json]` | read | Commits, models, cost, time, tries and interventions per work order |

**How another tool hands work over** (the owner's plan analysis, for example):

```bash
id=$(foreman factory new ./acme --plan acme-plan.md --target auto --limit 60 --json | jq -r .id)
foreman factory wait "$id" --until needs-you --json      # then a person answers and approves
```

Approvals stay a person's: `approve` is admin tier, refused inside an agent turn, and unreachable from the container.
A script outside a turn *can* call it; that's the owner's choice to make for their own tools, and the factory records
who approved what.

## 7. Four-month build

Each item is one pull request (two where the design system needs a component first). Estimates assume Opus-built
slices as recent features went; they are guesses, not measurements.

| Month | Build | Done when |
|---|---|---|
| **1. The sealed box and the CLI skeleton** | Container per work order (no host access, no Foreman pipe), network proxy with allowlists, the model credential in the proxy, publishing to the app's repository, `foreman factory new/status/wait/show` on stub stations. In parallel: a baseline of two features built the ordinary way | From inside the container your files, keyring, Docker socket, local services, Foreman's pipe and the internet (bar the allowlist) are unreachable; a run stops at its limit; a draft PR opens in the app's repository |
| **2. From plan to a running empty app** | Shape and its four files, questions with recommended answers, the app approval with its hash, the web target profile and starter, Setup, work orders and their events in SQLite with crash recovery | Given a plan and an empty folder, the factory produces a spec, gets approval, and leaves a committed starter whose checks pass; killing Foreman at any step loses nothing and duplicates nothing |
| **3. The feature line and the trial** | Spec, Approve, Tests (new vs keep), Build, Verify (pinned commits, withheld variations, partly verified), Review, Pull request with evidence, records. Then the trial: 3 of your plans built as web apps | Planted cheating all blocks publication; on the trial, at least 5 of 7 work orders reach a PR you'd merge without editing code, compared with the month-1 baseline |
| **4. A second target and the screens** | The Electron and API profiles, the Factory screens from the mocks if the trial passed (floor, work order, both approvals, line, records), hardening from the trial | One plan builds on the second target end to end; the screens read the stored records and change nothing |

### Build status (2026-12-23)

**Built.** The sealed container, `foreman factory doctor`, the egress proxy with its meter, the subscription credential
(and an API key with a cap as the alternative), Shape with its four files and questions, the app approval, Setup from an
empty folder, and the Spec, Tests, Build, Verify, Review and Pull request stations. The profiles are `web`, `electron` and
`api`, each with a starter. Publishing to the app's own repository is built and off by default. Records, the scorecard, the
kill switch (`halt` and `unhalt`) and the Factory screens (board, work order page, both approvals shown, records) are
built. Everything is tested with a fake model, recorded streams and a fake `gh`; nothing has yet run on a real
subscription. One item is still in progress: keeping Verify's acceptance run out of the candidate's reach.

**Needs the owner.**
1. The subscription token: `claude setup-token | foreman factory key set --stdin`.
2. Publishing, per app: `foreman factory publishing on <app> --repo <owner/name> --account <login>`.
3. A sample plan, so the plan reader is checked against a real one rather than three fixture formats.
4. The three trial plans and their hand-built baseline numbers.

**Next: the trial** (3 plans built as web apps, compared with the baseline). Electron cannot be fully verified in the
box: see the Electron note in §4.

## 8. Screens

The mocks stay the target for month 4 (the owner picked 01 A, 02 A, 04 B, 05 A, 06 A, 07 A, 09 A and 10 A on 2026-12-23; 03, 08, 11, 12 and 13 have one shape). Until then, the CLI and
Foreman's existing Needs you list and phone approvals carry it. Mocks still to draw: the empty-folder start and Shape's
output, the app approval, the target choice, crash recovery, a disputed test, why publishing is off.

## 9. Not in v1

Automatic merging, production deploys, App Store or registry publishing, parallel work orders in one app, several
users, a browser-driving evaluator agent, crew employees on stations (personas carry the roles), a line editor, the
line changing itself, replays, full hidden tests beyond withheld variations.

## 10. Open questions for the owner

1. A sample plan in your format, so Shape reads it as written.
2. First target: web (recommended for month 3), then Electron and API in month 4.
4. A separate GitHub account for the factory, and an API key with a monthly cap for the proxy: OK to set up?
5. Default spending limit per app.


## Appendix A: model review of v1 (2026-12-23)

This review was of v1 (existing repositories, S0–S7). Its accepted findings carry into v2.

Reviewed by Fable 5.2 (Agent tool), GPT-6.3 Astra (`codex exec`, read-only, high effort) and a third reviewer read as
"Strands Codex": GPT-6.2 Sol via `codex exec`, told to judge the plan as an engineer who runs the Strands Factory.
Both Codex reviewers were blocked by their sandbox from the mocks folder and the Strands notes, so their mock picks rest
on 4.11's descriptions; Fable read the mocks. Raw reviews: `zhu-xi-scratch/reviews/`.

**Audit corrections.** Row 3: the plan gate compares version *and timestamp* (`shared/projects.ts:351`), when `seen`
is sent; `:797` is the replan rule. Row 7: the cost check is at `main/flows.ts:619`. Row 11: `shared/board.ts:49` counts
skipped and neutral **CI check runs** as passing (a job that didn't apply), not skipped tests. Rows 1, 2, 4, 6, 10, 13
confirmed.

| # | Finding | Who | Outcome |
|---|---|---|---|
| 1 | "Restore goalposts from the approved commit" can't work: tests come after approval, and restoring changes the tree | All 3 | Accepted: three pinned revisions, reject differences (4.5) |
| 2 | Isolation comes too late; setup, Verify, previews and hooks run builder code on the host | All 3 | Accepted: S1 first, every code-running step (4.8, 4.10) |
| 3 | Browser evaluator would drive the owner's signed-in Chrome | All 3 | Accepted: cut from v1; Playwright in the boundary (4.7) |
| 4 | Spend limits can't be a guarantee | All 3 | Accepted: soft limits, unknown pauses, turn and time limits (4.9) |
| 5 | Build the UI only after one path is proven; the trial was too late | All 3 | Accepted: new order S0–S7 (5) |
| 6 | Scope SQLite to factory work orders, not all flow runs | All 3 | Accepted (S2, 6) |
| 7 | Validate every reachable path and require success facts; a stopped gate may route on, an empty review reads clean | Astra, Sol | Accepted (S2, 4.7) |
| 8 | Publish exactly the verified sha; drift cancels evidence | Astra, Sol | Accepted (4.6) |
| 9 | Hard-coded results need withheld data | Fable, Astra | Accepted: withheld variations (4.5) |
| 10 | Persist intent before outside actions; reconcile after a crash | Astra, Sol | Accepted (S2) |
| 11 | Publisher credential that can't merge | Astra, Sol | Accepted for the trial (4.8) |
| 12 | Red check counts import errors as crashes and blocks good tests | Fable | Accepted: HTTP or Playwright tests, "collected, ran, failed" (4.5) |
| 13 | Speed bump fails: system git config keeps the credential manager | Fable | Accepted, fix checked here (4.8) |
| 14 | `employee =` joins two ledgers; use personas | Fable, Sol | Accepted (6) |
| 15 | Dependency change should be a decision at Build, not a PR note | Fable | Accepted (4.5) |
| 16 | Exit criteria "most" and "few" aren't tests | Fable, Astra | Accepted: numbers in S4, baseline in S0 |
| 17 | Station permissions must intersect with what the employee, repository and owner already allow, never widen | Astra, Sol | Accepted; with personas in v1 the ceiling is the persona's |
| 18 | Collapse Spec, Design and Plan into one packet | Sol | Partly: Design optional for backend work; stations stay separate steps so they can use different models |
| 19 | Start inside Automations → Flows and Needs you, earn a Factory entry | All 3 | Accepted for S2–S5; 01 A remains the target for S6 |

**Mock picks.** 01 A (3 of 3), 02 B (3 of 3), 04 A with "what changed since the last approval" from B (3 of 3),
05 A (Fable, Sol) or B (Astra), 06 A plus a "partly verified" result and verified sha beside the PR head, 07 A with
effective permissions and "GitHub sign-in in reach" until S1. **Screens no mock has:** crash recovery and ambiguous
outside actions, a stale approval re-asked with its changes, a disputed test, why publishing is off, approving a new
line version, the first run with no line yet, and the S1 tripwire alarm.

## Appendix B: the owner's review of v1 (2026-12-23)

All six points checked against v1 and its mocks; all six were right.

| # | Point | Checked | Outcome in v2 |
|---|---|---|---|
| 1 | The "Run" button on approval 2 runs agent code on the owner's machine | Mock 06 shows `npm run dev` three times; v1's container step didn't list previews | Previews run in the container; you get a link or recording (5.2) |
| 2 | "Write but can't merge" isn't a GitHub role | Right: write access includes merging | Publishing goes to the app's own repository as draft PRs, opted into per app (5.3) |
| 3 | Internet and the Claude login stay in reach until S7 | Right | Network allowlist and a capped API key held by a proxy, in month 1, before the trial (5.2, 7) |
| 4 | Good tests rejected: "keep working" scenarios can't fail first | Right: v1 required every scenario to fail | Scenarios are new (must fail) or keep (must pass) (3.2, 5.1) |
| 5 | It can't start new apps | Right: v1 started from an existing repository | Empty folder + plan, Setup from a starter per target profile (3, 4) |
| 6 | A screen marks 50,000 rows "Passed" after 10,000 | Right: mock 06 said "✓ Passed (10,000 rows)" | Mock 06 now says "Partly verified", never counted as passed (5.4) |
