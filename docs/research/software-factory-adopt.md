# Software factory: adopt an existing repository

Status (2026-12-25): a plan, nothing built. It builds on 3.0.0's factory
([software-factory.md](software-factory.md) v2, [software-factory-impl-2.md](software-factory-impl-2.md) D16–D39, and the
2026-12-23 and 2026-12-24 entries in [decisions.md](../decisions.md)). The screens fit the UI-driven Factory screen being built
on `YatinChaubal/factory-ui-actions` (decision 2026-12-25 there: the screen acts, the CLI is the alternative). Mocks 20–23:
`C:/Users/yatin/foreman/mocks/software-factory/ui/` (index.html, "Adopt a repository").

The first user is Foreman's own repository, `elite-build/foreman`, and its first work order is **"Save a prompt with a title and
tags"**. Foreman already has saved prompts (`PromptTemplate`), so the order adds tags to them rather than building a second list
(§6).

The owner has answered two questions:

- Foreman's adopted work runs on **This computer (host)** for the next four months. Docker for adopted repos comes later and
  does not block anything here (§4.8).
- The first work order is the prompt feature, framed as Foreman code (§6).

Rules that still hold from impl-2: CLI first, with English-only CLI output and agent prompts. Everything stays behind
`settings.flows`. Migrations are appended. Positions change only through `lineStep`. The owner runs every push, and Foreman
never merges.

## Where to look

| You want | Read |
|---|---|
| What changes, in one page | §0 and §1 (decisions D40–D58) |
| The line for an adopted repo, station by station | §2 |
| The `.foreman/factory.toml` schema and Foreman's own file | §3 |
| main moving, the suite's length, hidden tests, scope, secrets, the PR | §4 |
| What it means that the agent runs as you and the repo is Foreman | §5 |
| The first work order, as a walkthrough | §6 |
| The screens (mocks 20–23) | §7 |
| What the owner decided (overrides the text below) | Owner decisions |
| What to build first | §8 |
| What the owner must decide | §10 |
| Which files each change touches | §11 |

## Owner decisions

Made 2026-12-25, after the plan and its review. Where they differ from a section below, these win.

- **Mocks:** 20 A (the choice at the top of the Start dialog), 21 B (confirm by editing the TOML itself, with validation),
  22 A (Baseline on the App tab), 23 A (the PR body shown rendered).
- **The profile into main:** for Foreman, the owner commits `.foreman/factory.toml` himself (option B of §2.2). The line may run
  on the confirmed profile before it is on main. Option A, a draft PR from the factory ("order 0"), is deferred: `publish`
  refuses an order with no scenarios, and that gate stays as it is.
- **Marking a PR ready** is the owner's, on GitHub. No new button.
- **Merging:** the owner uses the admin bypass; no second reviewer is required.
- **Red tests at Baseline** may be set aside: recorded in Foreman and listed on every PR.
- **Tags field:** a comma-separated `TextInput` showing `Tag` chips. No new `ui/` component.
- **Runner:** host, on the owner's Windows machine, for four months. Docker for adopted repos is a later slice.
- **First work order:** "Save a prompt with a title and tags", extending the existing prompt templates.
- **No station ever publishes.** Only `foreman factory publish <order> --plan <hash>`, and the owner's own action, push.

Not decided by the owner; the plan's recommendation is used until he says otherwise: Verify runs the affected tests and the full
suite runs only at Baseline and in CI (Q6); the pinned-migration-hash test is left to Foreman, not this work (Q7); AI employees are
left out (Q8); commits keep the factory's author (Q9); the factory's own code is `with_approval` plus sensitive review (Q10).

## 0. The problem

Today the factory starts only from **an empty folder plus a plan**:

- `FactoryService.create` refuses a folder that holds anything (`factory.ts:468`).
- Setup copies a starter (`setup.ts`), and the profiles are the three built-in starters (`factoryProfiles.ts`).
- Every station assumes the app's own layout: `acceptance/`, `factory/orders/<n>/`, a judge that reaches the app only over a
  URL (D39), and checks named `types`, `lint`, `unit` and `build`.

None of that fits a repository that already exists, with its own tests, rules, CI and maintainers. The owner wants the factory to
work on Foreman itself:

- read Foreman's rules;
- propose work orders that fit the repo;
- write hidden tests in Foreman's style, build, and verify with Foreman's own checks;
- open a draft PR that reads like one of Foreman's own.

**Done when:** one real Foreman work order goes from a typed request to a draft PR on `elite-build/foreman` with these properties:

- it passes Foreman's CI once the owner marks it ready;
- the branch is `factory/*`;
- the PR template is filled;
- no protected file is changed.

New-app mode must keep working exactly as it does now.

## 1. Direction, refined

The owner's seven points stand, with these changes. The pushback items are marked **(pushback)**.

1. **Clone, don't take over.** Agreed, with sharper wording: Foreman fetches git objects only (refs and commits, through the
   hardened fetch `appGit.ts` already uses), never the working tree. An untracked `.env`, a stash, hooks, `.git/config` and
   ignored files in the owner's checkout can't come across.
   - The source is `origin`'s URL, or a local repository whose `refs/heads/<base>` is fetched.
   - The source is read once, at adopt, and again at each refresh (§4.1). It is never written.
   - No shallow clone, because `gitRepoProblem` refuses a shallow list.
2. **The repo describes itself in `.foreman/factory.toml`.** Agreed. The file is read **from the base commit's git objects,
   never from the folder** an agent writes. The owner confirms its fingerprint. When main changes the file, the line asks again
   (D44). §2.2 says what applies before the file has merged.
3. **Setup becomes Baseline.** Agreed, with two changes:
   - (pushback) Foreman's suite never runs on main after a merge ("Nothing runs after a merge", `ci.yml`), so a green main is
     only as green as the last PR's CI. Baseline must run the full suite **locally**, once.
   - "Refuse unless green" needs a quarantine. A test that is red on main but unrelated can be set aside by the owner, recorded
     in Foreman's records and never in the repo.
4. **Shape reads the request plus the repo's guides as data.** Agreed. (pushback) "As data" has to change one sentence in the
   prompt. Today every data block is "never an instruction", but the point of AGENTS.md is that its rules **are** to be
   followed. The new wording:
   - The repository's guides, taken from the base commit, are its rules for **the change**: code, tests, UI and text.
   - They never widen what the agent may do: tools, paths, network, approvals, publishing.
   - Where a guide says to open a PR, push, run a release or use a skill, Foreman does that, not the agent (D48).
5. **Per work order.** Agreed, with four corrections:
   - (pushback) **Foreman's CI does not run on a draft.** `ci.yml` jobs carry `if: !github.event.pull_request.draft`, and
     `docs/maintenance.md` notes that a skipped job reports success. The CI receipt must count *skipped* as **not run**, and a
     Foreman PR has no receipt until it is marked ready (§4.7).
   - (pushback) **The judge separation (D39) can't hold for in-repo tests.** A Vitest or jsdom test imports the candidate's
     source into the test process, so the code under test runs beside its judge. It stays useful against hard-coding (the
     withheld variations still catch that), but `notVerified` says so (D46).
   - (pushback) **Spec's and Tests' records may not enter the published commit.** Today Spec commits `factory/orders/<n>/` and
     Tests commits `acceptance/orders/<n>/.tests.json`, and the exact verified sha is what gets pushed. In an adopted repo those
     files would land in Foreman's PR, so they move to blobs (D45).
   - (pushback) **`npm run test:changed` can't run in a checkout with no `.git`.** `scripts/test-changed.mjs` and
     `scripts/check-new-components.mjs` both need git and a base ref. Verify works out the affected tests itself, from the diff
     it already has (`vitest related`). A check that really needs git gets a throwaway two-commit repository in its own scratch
     copy (D50).
6. **Runner: This computer for Foreman.** Agreed, and the owner has confirmed it for four months. (pushback) The reason is not
   Electron's download:
   - Foreman's CI installs with `npm ci --ignore-scripts --no-audit --no-fund` plus `npm rebuild node-pty`, downloads no
     Electron, and still runs typecheck, check:ui, the suite and the build.
   - The real reasons:
     - the suite is maintained on Windows (CI) and macOS (Nightly), not on Linux, so a Linux box would produce its own failures;
     - `node-pty` needs a native toolchain and node headers inside the box;
     - the owner doesn't want Docker Desktop's memory cost.
   - Docker for adopted repos is §4.8.
7. **Protected files.** Agreed, in two tiers (§3.3):
   - **never**: the owner's list plus the test harness, `tsconfig*`, `package.json#scripts`, the guards AGENTS.md names, `ui/`
     and the profile itself;
   - **only when the approved packet names them**: `src/main/db.ts`, `docs/decisions.md`, the lockfile, existing tests, and
     the factory's own code and the CLI policy.

### Decisions

| # | Decision | Alternative, and why not |
|---|---|---|
| D40 | **An adopted repo is an app with `source`**, not a new kind of object. `FactoryApp` gains `source?: { kind: 'repo'; url: string; base: string; baseCommit: string; profile: { blob: string; fingerprint: string } }`. Its `folder` is a checkout Foreman makes in its data folder, `<data>/factory/repos/<app8>-<name>/`, with no `.git`, as for new apps. The git dir is the same `<data>/factory/git/<id>.git`. Apps are stored as JSON, so no migration is needed. | A separate `factory_repos` table: every view, record and CLI path would fork. |
| D41 | **Adopted apps get their own app line**, `REPO_LINE` (`name: 'repo'`): `copy` (Foreman) → `profile` (Foreman: read or detect) → `confirm` (person: the profile's packet) → `baseline` (Foreman) → `request` (person: the request's text is its packet) → `shape` (agent) → `approve` (person). `reopenTo: ['request', 'baseline']`, so **New request** on a finished app line is a reopen to `request` (the existing reopen path), and Shape's orders are appended after the earlier ones; one order alone is still `factory order add`. `APP_LINE` is untouched. A `lineOf(app)` helper replaces the hard-coded `order ? ORDER_LINE : APP_LINE` sites (§11). | Adding stations to `APP_LINE`: D28 says that breaks `foldLine` on existing apps' events. |
| D42 | **Adopted orders get `REPO_ORDER_LINE`** (`name: 'repo-order'`). It has the same stations as `ORDER_LINE`, but `reopenTo` adds `verify`, so a rebase onto a moved main (§4.1) sends a candidate back through Verify and Review. `app.line` already records the line's name and version. | Changing `ORDER_LINE.reopenTo`: it would alter the version-1 line every new app has pinned. |
| D43 | **Each work order starts from a fresh `origin/<base>`**, fetched when its Spec starts. Its pin P is that commit. Orders run one at a time, as today. An order that depends on an earlier one waits until that one has **merged** ("Waits for: #1 to merge"). Without that, PR 2 would carry PR 1's commits. | Stacking orders on the previous order's branch: GitHub would show both changes in the second PR, and a send-back on #1 would invalidate #2. |
| D43a | **Each order has its own ref** in the bare repo, `refs/factory/orders/<n>`, moved only by Foreman's commits for that order. Stations are already serial per app, and each station of an order starts by restoring the checkout to its order's head (`read-tree` plus checkout of that commit, untracked files cleaned except ignored `node_modules`). A send-back or Refresh of a finished order waits until the running station of another order ends. | One checkout per order: Foreman's checkout plus `node_modules` is over a gigabyte each. |
| D44 | **The profile is read from the base commit, by blob.** `copy` reads `.foreman/factory.toml` at the base. Without one, the detector proposes one (§2.2). `confirm` approves the **fingerprint** of the parsed profile. Every later station uses the profile pinned on the app, never the folder's file. When a refresh finds that main's file now differs from the pinned one, the order holds with "The repository's factory.toml changed on main; confirm it again". | Reading it from the folder like `repoSettings.ts`: a Build agent could rewrite it to loosen its own checks. |
| D45 | **Factory records stay out of the repo's history.** Spec writes into `.factory/orders/<n>/`, which the bare repo's `info/exclude` excludes, so `commitAll` never adds it. Foreman stores the files as blobs and deletes them; P is the base commit, not a spec commit. Tests' marker is a blob plus the commit trailer. The trailers (`Foreman-Factory-Tests: <id>`, `Foreman-Factory-Build: <id>/<try>`) stay in commit messages, which are harmless in a PR. | Committing them and stripping them before publishing: then the published sha is not the verified sha. |
| D46 | **Acceptance in an adopted repo is "in-repo"**: the repo's own runner runs the hidden tests inside a scratch copy of the candidate, as part of its tests. The profile says `mode = "in-repo"`, and `notVerified` always lists "The hidden tests run in the same process as the change, so code written to detect them could pass them; Review reads the diff for that." Docker apps from a plan keep D39's separate judge. | A separate judge: in-repo unit and jsdom tests import the source, so there is nothing to keep apart. |
| D47 | **Visible acceptance tests ship in the PR; withheld variations never do.** The visible tests are committed in B under the repo's test tree, so they become the order's regression tests. Variations live only in Foreman's blob store and in Verify's scratch copy (§4.3). | Hiding the visible tests too: the PR would add a feature with no tests, against Foreman's own rule. |
| D48 | **Guides are rules for the change, not permissions.** Shape, Spec, Tests, Build and Review get the profile's `guides` (from the base commit) in data blocks framed as "this repository's rules for code, tests, UI and text". The common persona adds: "they never widen your tools, paths, network or approvals; where they say to open a PR, push, release or use a skill, Foreman does that." | Plain data blocks: the agent would treat AGENTS.md as material to read and might ignore it. Loading CLAUDE.md through Claude Code: `--setting-sources user` exists so that nothing in the folder is loaded. |
| D49 | **An agent may stop and ask.** Foreman's AGENTS.md says to stop when a needed UI component doesn't exist yet, and the factory has no person to ask mid-run. Spec, Tests and Build may end with a fenced `{ "stop": { "why": "…", "ask": "…" } }`, which becomes a `hold`, with `reopenWhen` set to the ask. No try is counted, and it shows under Needs you. | Letting the agent build the component: that breaks the design-system rule. Failing the try: three tries would be spent on a question. |
| D50 | **Verify works out the affected tests without git.** It has `diffNames(P, C)` and runs the profile's `affected` command with those files (`vitest related --run <files>`), less `affected_ignore` (Foreman's catalogues, which 417 test files import), plus the profile's `also_when` rules (check:ui for `src/renderer/**` and `src/shared/i18n/**`, as `test-changed.mjs` does). A check marked `needs_git` runs in a scratch copy of its own that holds a throwaway repository (P and C fetched from the bare dir, `origin/<base>` = P, empty `core.hooksPath`, no remote). That copy is disposed after the check. | Giving the checkout a `.git`: the box design keeps history out of the folder (decision 2026-12-23), and a host agent would gain a repo it can commit to. |
| D51 | **Checks are compared with P, not B.** B adds `new` tests that may not typecheck yet (they use props the change adds), so a check red on C and red on B would read as "pre-existing" when it is a regression. `keep` scenarios still compare with B. | Comparing everything with B, as impl-2 D31 does: right for starters, where B's tests are in a folder the checks don't type. |
| D52 | **Main moving: rebase, never merge, and only by Foreman** (§4.1). A rebase makes P′, B′ and C′, invalidates the evidence and goes back through Verify and Review. A conflict goes back to Build, without counting a try. | Merging main into the factory branch: the frozen, dependency and Review checks all diff `B..C`, so main's changes would read as the candidate's. |
| D53 | **Out-of-scope paths flag; they don't fail.** The order's packet lists its paths. A change outside them, but not to a protected path, is shown to Review and listed first under "Read these yourself" in the PR. A protected path fails, as frozen paths do today. | Failing out-of-scope edits (D18 as it is): on a large repo a correct change often touches a file nobody listed (a type, a locale, a test helper), and three tries would be spent on that. |
| D54 | **Generated files are declared, regenerated and compared.** The profile lists `[[generated]]` paths with their command and inputs. Verify runs the command in the candidate's scratch copy and fails when the result differs from the committed file ("docs/cli.md is generated: run npm run docs:cli"). | Protecting generated files: a CLI change must update `docs/cli.md`. Trusting the agent: it might hand-edit it, which AGENTS.md forbids. |
| D55 | **The PR's prose comes from the approved packet.** Spec writes the title, a one-paragraph Why and the release-note lines, and the owner approves them with the scenarios. The packet's hash covers them, and `publish` sanitises them (hidden characters, `@` mentions in backticks, no links or images). Everything else an agent wrote stays inert, as in today's `body()`. | Inerting everything: a release note in a code span breaks the changelog that create-release builds from PR bodies. |
| D56 | **The CI receipt names the required checks and treats skipped as not run.** `[ci] required` lists the check names, and `runs_on_draft = false` makes the page say "No checks yet: this repository's CI skips drafts". Marking the PR ready is the owner's, on GitHub, for now (§10, Q3). | Reading `statusCheckRollup` as it is: a skipped required job counts as passed for the ruleset (`docs/maintenance.md`), so a draft's rollup can look green. |
| D57 | **On host, every command of an adopted repo gets the profile's `env`**, applied after the host runner's strip (`hostRunner.ts:227`, profile env last). For Foreman that includes `FOREMAN_DATA_DIR=<scratch>/data`, so tests and agent code never touch the installed app's data. | Relying on the strip: it removes `FOREMAN_*`, so Foreman's code would fall back to the real data folder. |
| D58 | **One host run at a time, machine-wide, for adopted repos.** A semaphore covers Baseline, Build's commands and Verify. A red test file is rerun alone (`--maxWorkers=1`) before it counts. | Running in parallel: on a loaded machine the suite has failed for load alone. |

## 2. The line for an adopted repo

```
adopt (pick GitHub repo or local repo, base = main)       mock 20
   ▼
copy ───── fetch refs/heads/main into <data>/factory/git/<id>.git, export main to the checkout, scan it      (Foreman)
   ▼
profile ── read .foreman/factory.toml at main, or detect one from package.json, CI and the guides           (Foreman)
   ▼
confirm ── you check the commands and protected files; saved as .foreman/factory.toml                     (you) mock 21
   ▼
baseline ─ install, checks, full suite once on main, reruns; flaky recorded; main green or not            (Foreman) mock 22
   ▼
request ── you say what to build; later, New request reopens the app line here                              (you)
   ▼
shape ──── request + guides (from main) → work orders with scenarios, paths, release notes                 (agent)
   ▼
approve ── the list                                                                                         (you)
   ▼
per order, one at a time, each from a fresh origin/main:
   Spec → Approve → Tests → Build → Verify → Review → Pull request → you publish → CI → you merge          mock 23
```

### 2.1 Copy

`factory adopt <name> --repo elite-build/foreman [--base main] [--from <local path>]`, or the Adopt dialog (mock 20). It runs
admin-tier and `noAssistant`, like `new`'s host-runner flag, because it writes a copy of a private repository into the data
folder.

1. **Source.** A GitHub repo is fetched as `https://github.com/<repo>.git`. Private repos use the named gh account's environment
   (`githubEnvAsync(account)`, as publishing does), and the URL never carries the token.
   - A local path is checked with `gitRepoProblem` and fetched as a local remote.
   - Only `+refs/heads/<base>:refs/remotes/origin/<base>` is fetched, with the hardened env and options from
     `factoryPublish.ts`.
2. **Checks on the base tree**, before anything is written. Each one refuses in words:
   - any link (mode 120000) or submodule (160000). Foreman has none;
   - a tracked secret (§4.5);
   - more than 50,000 files or 2 GB.
3. **Export** the base into the checkout (`exportTo`), with no `.git`. `checkTree()` then holds from the first station on.
4. **Pass**: `source.baseCommit`, and the repo's file count and size for the page.

What is never copied, and the dialog says so: uncommitted and untracked files, ignored files (`.env`, `node_modules`), other
branches, stashes, hooks, git config, and the owner's Foreman workspaces.

### 2.2 Profile and confirm

`profile` reads `.foreman/factory.toml` at the base (`readAt(baseCommit, '.foreman/factory.toml')`). It parses the file with
`smol-toml`, which `repoSettings.ts` already uses, and validates it with a zod schema in `src/shared/factoryRepoProfile.ts`
(§3). Problems are listed as `<key>: <message>`, like `validateTargetProfile`.

With no file, `detectRepoProfile(files)` (pure, same module) proposes one from the base's files:

| It reads | It proposes |
|---|---|
| `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock` | the install, with scripts off |
| `.github/workflows/*.yml` | the install and check steps CI runs, and the required job names; `if: …draft` means `runs_on_draft = false` |
| native packages in the lockfile (`node-pty`, `better-sqlite3`, …) whose CI step rebuilds them | `npm rebuild <name>` |
| `package.json` scripts `typecheck`, `check:*`, `build`, `test`, `lint` | checks, cheapest first |
| `vitest.config.*` `include`, `setupFiles`, `jsdom` in devDependencies | the test runner, the acceptance folder, the style lines |
| `.github/pull_request_template.md` | the PR template |
| `AGENTS.md`, `CLAUDE.md` (and its `@` includes), `CONTRIBUTING.md`, `docs/map.md` | the guides |
| `scripts/*Docs*`, "generated by" headers | generated files |
| the always-protected defaults (§3.3) | `protected.never` |

`confirm` is a person station. Its packet is the profile text, and its hash is the fingerprint. The screen (mock 21) edits the
proposal and shows it as a diff against the base. There are two ways to get it into main. For Foreman the owner chose B; A is deferred (Owner decisions):

- **A (deferred): Foreman opens a draft PR that adds it.** This is "order 0", with no agent: a commit adding
  `.foreman/factory.toml` on P, pushed by the owner's publish to `factory/<name>-profile`. Until it merges, the line runs on the
  **confirmed fingerprint** from Foreman's records. Once it has merged, the base's file must hash the same, or the next order
  asks again (D44).
- **B: the owner commits it.** Foreman waits ("Waiting for .foreman/factory.toml on main") and reads it at the next refresh.

### 2.3 Baseline

Foreman runs this, with no agent, on a scratch export of P, under the semaphore (D58):

1. **Install** (`[install] commands`), timed. The installed `node_modules` is kept as the cache for that lockfile hash:
   `<data>/factory/cache/<app8>/<lock sha>/`, copied (never linked) into later scratch copies and Build's folder. The lockfile
   is protected, so the cache stays valid for every order that doesn't approve a dependency.
2. **Checks**, cheapest first, each with its own timeout (`timeout_minutes`, not the fixed 10-minute `CHECK_MS`).
3. **The full suite once** (`[tests] all`), with `--reporter=json` so each file's result is known.
4. **Reruns**: each red file, alone, three times. Green at least once means **flaky**: recorded with file, test name and
   outcomes. Red three times means **red on main**.
5. **Verdict.** Main is green when every check passed and nothing is red on main.
   - When it isn't, `baseline` **holds** with the red list and the reopen condition "main passes, or you set the red tests
     aside".
   - "Set aside…" (owner only) records a quarantine in `factory_settings`. Quarantined tests still run in Verify but can't fail
     it, and every PR lists them under Not verified.
6. **Records**: the duration of each step (the estimate the order pages show), the flaky list, and an environment note ("Windows
   11, Node 24.x, 16 cores").

Baseline runs again when the lockfile on main changes, when the owner asks, or before an order when the last baseline is more
than 7 days old. It never runs while an order of the same app is at Build or Verify.

### 2.4 Shape

Shape takes the request (typed in the screen, or `--request <file>`) and adapts today's station:

- **Where it runs**: a read-only scratch export of P, with the write scope limited to `.factory/shape/**` (the same snapshot
  check as today).
- **Its data blocks**:
  - the request;
  - the guides (`[guides] files` at P, each capped, total ≤ 200 KB, with a "## heading" fragment to take one section);
  - `docs/map.md`'s areas table;
  - the profile's protected list;
  - the baseline's flaky list;
  - an outline of the tree (top two levels and file counts).
- **Its files**: `request.md` (the request restated in the repo's terms, naming what already exists that it extends),
  `features.md`, and `changes.md` (gaps, risks, questions with recommended answers, the estimate). There is no `target.md`:
  the target is the repo.
- **Each work order in `features.md`** gains three lines:
  - `Paths: src/shared/promptTemplates.ts, src/renderer/src/components/automations/**, src/shared/i18n/*.ts, tests/**`
  - `Release note: Added: …` (create-pr's sections)
  - `Depends on: WO-1` (optional; D43).
- **What it must say**: what already exists in the repo that the request overlaps, and for each order whether it extends that or
  why not. AGENTS.md requires reusing what is there, and Review checks it.
- **Coverage**: the request is short, so coverage is "every sentence of the request is named in `request.md` or `changes.md`".

### 2.5 Per work order

| Station | New-app mode today | Adopted repo |
|---|---|---|
| Spec | writes and commits `factory/orders/<n>/{spec,scenarios}.md`; P = that commit | fetches `origin/<base>` first (D43); writes `.factory/orders/<n>/`, kept as blobs (D45); P = base commit. It also writes the PR title, Why and release-note lines (D55) and the order's `Paths`. It may stop and ask (D49). |
| Approve | the scenarios | the scenarios, paths, title, Why, release notes, approved dependencies and any tier-2 protected paths the order may touch (§3.3) |
| Tests | `acceptance/orders/<n>/S<k>.test.ts`; variations in `.withheld/` | visible tests in `[acceptance] dir`; variations written by the agent to `.factory/withheld/<n>/` (excluded from git), moved to blobs and deleted as soon as it stops, so they are never committed and never left for Build (§4.3). `.test.tsx` is allowed. The red-baseline rule runs on P plus the tests. |
| Build | shell in the box | shell on host, in the checkout, with the lockfile cache copied in and the profile's `env` (D57). The prompt names the protected paths, the guides and the commands to run. Its own test runs are the repo's commands. |
| Verify | install, checks, judge, reruns against B | install from cache, the hidden tests first, then the checks, `affected` (D50), the generated files (D54), protected and scope (D53), reruns against P for checks (D51) and B for `keep` |
| Review | spec, diff, evidence | plus the guides and the profile's `[review] checklist`, the scope flags, changed existing tests, and the sensitive paths touched |
| Pull request | stores the plan | the repo's template filled (§4.7); a refresh check against `origin/<base>` (§4.1) |

## 3. `.foreman/factory.toml`

### 3.1 Schema (`src/shared/factoryRepoProfile.ts`, zod, strict)

| Key | Type | Meaning |
|---|---|---|
| `version` | `1` | Schema version. |
| `[repo] base` | string | The branch orders start from and PRs target. |
| `[runner] default` | `host` \| `wsl` \| `docker` | What the repo recommends; the owner's runner setting in Foreman wins. |
| `[env]` | table of string | Set in every run, after the host strip (D57). `{scratch}` expands to the run's own folder. Names, not secrets: a value that looks like a token is refused. |
| `[install] commands` | string[] | Run in order with scripts off; the first must be the package manager's clean install. |
| `[install] cache` | string[] | Files whose hash keys the `node_modules` cache. |
| `[install] timeout_minutes` | int | |
| `[[checks]]` | `{ name, command, timeout_minutes, needs_git?, when? }` | Cheapest first. `{base}` expands to P's sha. `when` is a list of globs: run only when the diff touches one. |
| `[tests] runner` | `vitest` \| `playwright` \| `node-test` | Picks the results parser (`vitest-json` for vitest). |
| `[tests] all` | string | The full suite, for Baseline only. |
| `[tests] all_timeout_minutes` | int | The full suite's own timeout (Foreman: 45). |
| `[tests] affected` | string | `{files}` gets the changed files (D50), each quoted for the host's shell. It must pass with no related test (`--passWithNoTests`), and Verify skips it when the list is empty. |
| `[tests] affected_ignore` | globs | Changed files left out of `{files}`, because nearly every test imports them (Foreman's eight catalogues, as `test-changed.mjs` does); `also_when` covers them instead. |
| `[tests] timeout_minutes` | int | Each `affected` part's and each rerun's timeout. |
| `[tests] files` | string | Runs named test files (reruns). `{files}`. |
| `[[tests.also_when]]` | `{ changed: string[], run: string }` | Extra runs a change triggers. |
| `[tests] assertion_errors` | string[] | Error names that count as an assertion failure, besides `AssertionError` (Testing Library's `TestingLibraryElementError`). |
| `[acceptance]` | `{ mode: "in-repo", dir, withheld_dir, command, timeout_minutes, style, examples }` | Where visible tests go (`<dir>/<order-slug>/S<k>.test.ts[x]`), where Verify puts variations, how to run them, and lines and example files Tests reads for the style. |
| `[protected] never` | globs | Never changed by any order (§3.3). |
| `[protected] with_approval` | globs | Changed only when the order's approved packet names the path. It covers files that exist at P: a new file under a glob (a new test) is free. |
| `[protected] package_json` | keys | `package.json` keys that may not change (`scripts`, …). Dependencies follow D33. |
| `[[generated]]` | `{ paths, command, inputs }` | D54. |
| `[[together]]` | `{ when, paths, why }` | Paths that travel together. A change to `when` adds `paths` to the order's scope and to Review's checklist. |
| `[review] checklist` | string[] | Lines Review checks one by one, as findings. |
| `[review] sensitive` | globs | Changes here make Review use the strong model with the security checklist, and the PR lists them first. |
| `[guides] files` | string[] | `path` or `path#Heading`, read at P. |
| `[secrets] gitleaks` | path | The repo's gitleaks config, used for the copy and diff scans when gitleaks is installed. |
| `[secrets] allow` | string[] | Fingerprints of findings the owner says are not secrets (a fixture's placeholder): 16 hex characters each, as the scan lists them, one finding each. Never a path: a file is never exempted whole. |
| `[pr]` | `{ template, title_rule, release_note, sections }` | §4.7. |
| `[ci]` | `{ runs_on_draft, required }` | D56. |
| `[docker]` | `{ image, network }` | Read only once Docker supports adopted repos (§4.8). |

### 3.2 Foreman's own file, in full

This is what the detector should propose for `elite-build/foreman` at `1681bf5f`, edited by hand where it can't know. Mock 21
shows it as the diff to commit.

```toml
# How the Foreman software factory works on this repository (docs/research/software-factory-adopt.md).
# Read from main's git objects, never from a working folder. The owner confirms each change in Foreman.
version = 1

[repo]
base = "main"

[runner]
# The suite is maintained on Windows (CI) and macOS (Nightly), not Linux; node-pty is native.
default = "host"

[env]
CI = "1"
# Tests and agent code never touch the installed Foreman's data (AGENTS.md: a disposable FOREMAN_DATA_DIR).
FOREMAN_DATA_DIR = "{scratch}/foreman-data"
NODE_OPTIONS = "--max-old-space-size=8192"

[install]
# What CI runs: no lifecycle scripts, no Electron download, then the one reviewed native rebuild.
commands = ["npm ci --ignore-scripts --no-audit --no-fund", "npm rebuild node-pty"]
cache = ["package-lock.json"]
timeout_minutes = 15

[[checks]]
name = "typecheck"
command = "npm run typecheck"
timeout_minutes = 10

[[checks]]
name = "check:ui"
command = "npm run check:ui"
timeout_minutes = 10

[[checks]]
name = "build"
command = "npm run build"
timeout_minutes = 10

[[checks]]
name = "new-component boundary"
command = "node scripts/check-new-components.mjs {base}"
needs_git = true
when = ["src/renderer/**"]
timeout_minutes = 2

[tests]
runner = "vitest"
all = "npx vitest run --reporter=json --maxWorkers=4"
all_timeout_minutes = 45
affected = "npx vitest related --run --passWithNoTests --reporter=json --maxWorkers=4 {files}"
# test-changed.mjs's rule: 417 test files import the catalogues; check:ui checks them instead (also_when below).
affected_ignore = [
  "src/shared/i18n/de.ts", "src/shared/i18n/en.ts", "src/shared/i18n/es.ts", "src/shared/i18n/fr.ts",
  "src/shared/i18n/ja.ts", "src/shared/i18n/ko.ts", "src/shared/i18n/pt-BR.ts", "src/shared/i18n/zh-CN.ts"
]
timeout_minutes = 15
files = "npx vitest run --reporter=json --maxWorkers=1 {files}"
assertion_errors = ["TestingLibraryElementError"]

[[tests.also_when]]
changed = ["src/renderer/**", "src/shared/i18n/**"]
run = "npm run check:ui"

[acceptance]
mode = "in-repo"
# vitest.config.ts includes tests/**/*.test.{ts,tsx}; visible tests ship with the PR.
dir = "tests/factory"
# Only in Verify's scratch copy; never committed, never in the checkout.
withheld_dir = "tests/factory-withheld"
command = "npx vitest run --reporter=json --maxWorkers=2 {files}"
timeout_minutes = 10
style = [
  "Vitest. A renderer test starts with `// @vitest-environment jsdom` and uses Testing Library and user-event, asserting by role and accessible name.",
  "Assert with expect (queryByRole plus expect(...).not.toBeNull()), so a missing control fails as an assertion.",
  "Service tests use temporary directories and real Git repositories through tests/helpers.ts; no real credentials or user repositories.",
  "Import only modules that exist on main; a new export is reached through a component or module that exists.",
  "Text comes from src/shared/i18n: assert on the English catalogue's words (en.ts), not hard-coded strings."
]
examples = ["tests/promptTemplates.test.ts", "tests/labelBar.test.tsx", "tests/ui/Tag.test.tsx"]

[protected]
never = [
  ".github/**", ".githooks/**", ".claude/**", ".foreman/factory.toml",
  "AGENTS.md", "CLAUDE.md",
  "package-lock.json", "tsconfig*.json", "vitest.config.ts", "electron.vite.config.ts",
  "tests/setup.ts", "tests/globalSetup.ts",
  "tests/designSystem*", "tests/contrast*", "tests/ui/coralBrandOnly*", "tests/newComponents*",
  "tests/i18nCatalogue*", "tests/i18n.test.ts", "tests/contentA11y*", "tests/ui/componentKit*",
  "tests/repositoryPolicy*", "tests/dependencyLicenses*", "tests/thirdPartyNotices*",
  ".npmrc", ".yarnrc*", ".nvmrc", ".gitleaks.toml", ".gitleaksignore",
  "scripts/check-*", "scripts/test-changed.mjs", "scripts/publication-paths.mjs", "scripts/postinstall.mjs", "scripts/release.mjs",
  "src/renderer/src/ui/**", "src/shared/phoneContract.ts", "src/shared/protocol.ts",
  "src/shared/cliCommandsFactory*.ts", "src/main/cli/factory*.ts",
  "CHANGELOG.md", "LICENSE", "build/**",
  "mocks/**", "mockups/**", "**/mock*.html"
]
with_approval = [
  "src/main/db.ts", "docs/decisions.md",
  "src/main/factory*", "src/main/factoryStations/**", "src/main/factoryProxy/**", "src/shared/factory*", "resources/factory/**",
  "src/main/cli/policy.ts", "src/main/cli/token.ts", "src/main/secrets.ts", "src/main/mobile.ts",
  "tests/**"
]
package_json = ["scripts", "engines", "overrides", "build", "version", "type", "main"]

[[generated]]
paths = ["docs/cli.md"]
command = "npm run docs:cli"
inputs = ["src/shared/cliCommands*.ts", "src/shared/cli/**", "scripts/cliDocs.mjs"]

[[together]]
when = "src/shared/i18n/en.ts"
paths = ["src/shared/i18n/*.ts"]
why = "A key added to en.ts goes into all eight locales with its interpolation parameters and plural forms."

[[together]]
when = "src/main/demo*.ts"
paths = ["src/main/demo.ts"]
why = "Bump DEMO_VERSION when the demo's seed changes."

[review]
checklist = [
  "Every control comes from src/renderer/src/ui/ (exported on main); no raw button, input, select, textarea, ARIA role on a plain element or clickable div.",
  "Feature CSS sets layout only; no new background, border, radius, shadow or outline beyond tests/designSystem.baseline.json.",
  "No raw colours, font sizes or radii; coral (--accent) only where it is brand.",
  "Every new string is in all eight locales (de, en, es, fr, ja, ko, pt-BR, zh-CN) with the same parameters; user content is not translated.",
  "Every control has an accessible name; state is never shown by colour alone; it works with the keyboard.",
  "No guard weakened, no baseline raised, no allowlist entry added, no test deleted, skipped (.skip, .todo, .only) or loosened.",
  "Existing business logic, hooks, store and API clients are reused; no parallel implementation of something that exists.",
  "Persisted shapes stay backward compatible; a shipped migration is never edited.",
  "No secret in settings, logs, snapshots or fixtures; the renderer gets no raw Node or Electron capability."
]
sensitive = [
  "src/main/factory*", "src/main/factoryStations/**", "src/main/factoryProxy/**", "src/main/cli/policy.ts", "src/main/cli/token.ts",
  "src/main/secrets.ts", "src/main/mobile.ts", "src/main/connect*.ts", "src/shared/cliCommandsFactory*.ts", "src/main/cli/factory*.ts", "src/preload/**", "src/main/index.ts"
]

[guides]
files = [
  "AGENTS.md",
  "docs/map.md#Areas and entry points",
  "docs/design-system.md#Finding and choosing a component",
  "docs/design-system.md#i18n",
  ".claude/skills/create-pr/SKILL.md#6. Write the title and body"
]

[secrets]
# The repository's own .gitleaks.toml (used by npm run check:security) is the scan's allowlist.
gitleaks = ".gitleaks.toml"
allow = []

[pr]
template = ".github/pull_request_template.md"
title_rule = "The outcome, in plain words, sentence case, no prefix and no trailing period, under about 80 characters."
release_note = "required"
sections = { summary = "spec.summary", Why = "spec.why", "What changed" = "diff.files", UI = "ui", Verification = "verify", Compatibility = "compat", "Release note" = "spec.releaseNote" }

[ci]
runs_on_draft = false
required = ["Types and design system", "Tests and build"]

[docker]
# Later (docs/research/software-factory-adopt.md §4.8); ignored until Docker supports adopted repos.
image = "node-native"
network = ["registry.npmjs.org", "nodejs.org"]
```

### 3.3 The protected files, justified

**Never** (a change fails Verify and Build's pre-check):

| Paths | Why |
|---|---|
| `.github/**`, `.githooks/**` | CI and the hooks are the repo's own judge of a PR; a same-repo branch runs workflows with secrets (impl-2 §4.7). |
| `tests/designSystem*` (with `.baseline.json`), `tests/contrast*`, `tests/ui/coralBrandOnly*`, `tests/newComponents*`, `tests/i18nCatalogue*`, `tests/i18n.test.ts`, `tests/contentA11y*`, `tests/ui/componentKit*` | The guards AGENTS.md names. "Do not weaken guards, increase appearance baselines, or add unexplained allowlist entries." |
| `vitest.config.ts`, `tests/setup.ts`, `tests/globalSetup.ts`, `tsconfig*.json`, `electron.vite.config.ts`, `package.json#scripts` and the other listed keys | Loosening the harness, strictness or what `npm test` runs passes without fixing anything (impl-2 profiles freeze the same configs). |
| `scripts/check-*`, `scripts/test-changed.mjs`, `scripts/publication-paths.mjs`, `scripts/postinstall.mjs`, `scripts/release.mjs` | The policy scripts behind the hooks, CI and releases. `test-changed` decides what an agent's local loop skips. |
| `package-lock.json` | A dependency is approved in the packet (D33). When one is, the lockfile moves to "with approval" for that order. |
| `AGENTS.md`, `CLAUDE.md`, `.claude/**` | The rules the factory itself reads as the repo's guides (D48). An order that rewrote them would change its own instructions. |
| `.foreman/factory.toml` | The profile the line runs on (D44). |
| `.npmrc`, `.yarnrc*`, `.nvmrc`, in any folder | They change where an install comes from and which Node runs it. Built in (`REPO_ALWAYS_PROTECTED`), whatever the profile lists. |
| `.gitattributes` in any folder, `.gitmodules` | Attributes can hide a file's diff from Review (`-diff`, `linguist-generated`) or change how it is checked out. Built in. |
| The test folder's helpers, fixtures, snapshots and baselines (every file on P under the test root that isn't a `*.test.*` or `*.spec.*` file), and `__snapshots__`/`*.snap` anywhere | What the tests are judged with. A snapshot written ahead would answer a test. Built in (`scopeCheck`). |
| A new script file that an import of a protected one would reach first (`protocol.js` beside `protocol.ts`, `ui.js` beside `ui/index.ts`) | Vite tries `.mjs` and `.js` before `.ts`, and a file before a folder's index. Built in (`scopeCheck`). |
| `src/shared/cliCommandsFactory*.ts`, `src/main/cli/factory*.ts` | The factory's own CLI guards: who may call what, and the help that says so. An order can't change what judges it. |
| `.gitleaks.toml`, `.gitleaksignore` | The secret scan's own allowlists (§4.5). |
| `src/renderer/src/ui/**` | A new component or variant is its own PR with the `new-component` label, and "a branch that adds a ui/ export may not also change feature code". An order that needs one stops and asks (D49). An order whose task *is* a component gets it in `with_approval` and touches nothing else. |
| `src/shared/phoneContract.ts`, `src/shared/protocol.ts` | Installed phone apps lag the desktop. The typecheck fails on purpose when a contract changes, and the answer is the owner's (keep the old shape or bump `API_PROTOCOL`), never an edit to the pin. |
| `CHANGELOG.md`, `package.json#version`, `build/**`, `LICENSE` | The release skill's and packaging's, never a feature's. |
| `mocks/**`, `mockups/**`, `**/mock*.html` | `scripts/publication-paths.mjs` refuses them on push. The factory pushes with `--no-verify`, so it must refuse them itself. |

**With approval** (changed only when the order's packet names the path; otherwise the order fails):

| Paths | Why not "never" | Why not free |
|---|---|---|
| `src/main/db.ts` | A feature may append a migration. | "Never edit a shipped migration." Verify also checks that the candidate's migration list starts with P's, entry for entry (a pure `migrationsPrefix` over the `SCHEMA` array in `db.ts`). A better home for that rule is a Foreman test that pins each shipped migration's hash, as its own PR (§10, Q7). |
| `docs/decisions.md` | A direction change needs an entry. | The bar is "deliberately high", and a decision is the owner's. Spec may propose text in the PR body instead. |
| The factory's own code (`src/main/factory*`, `factoryStations/**`, `factoryProxy/**`, `src/shared/factory*`, `resources/factory/**`) and `src/main/cli/policy.ts`, `cli/token.ts`, `secrets.ts`, `mobile.ts` | The factory will be asked to improve Foreman, the factory included. | That code is the boundary that holds the factory's own agents. §5 says why an order may touch it only when the owner named it, and why Review then uses its security checklist. |
| Every existing test file under `tests/**` (helpers, fixtures and snapshots are never, above) | A wording change legitimately updates a test that expects the old words ("a test that expects the old wording fails in CI"). | Changing an existing test is how a candidate hides a regression. Each changed existing test is listed in the packet ("may change: tests/promptTemplates.test.ts"). Deleting a test, or adding `.skip`, `.todo` or `.only`, fails Verify whatever the packet says (a static check on the diff). |

Verify also runs `scripts/publication-paths.mjs`'s own `forbiddenPath`, taken from P, over every path in C's tree (not only the
mock globs), because the factory pushes with `--no-verify`.

**Not protected, and why:**

- **The locales.** Every feature adds keys. `[[together]]` puts all eight in scope, and check:ui's `i18nCatalogue` test is the
  judge.
- **`docs/cli.md`.** It is generated; D54 compares it.

## 4. The hard questions

### 4.1 main moving under a work order

Foreman's main moves several times a day, and nothing checks a branch against it except CI on a ready PR. The rules:

1. **At Spec's start**, the order fetches `origin/<base>`, and P is that commit (D43). Spec, Tests and Build work on it.
2. **Before Pull request** (and again when the owner opens the publish confirmation), Foreman fetches `origin/<base>` = M and
   decides with `git merge-tree --write-tree M C`, in the bare dir, which runs nothing:

   | Main since P | What happens | Evidence |
   |---|---|---|
   | Unmoved | Publish C. | Unchanged. |
   | Moved, merges cleanly, and no file main changed is in C's diff or in `vitest related` of C's diff | Publish C. The PR body says "Verified on `<P>`; main is N commits ahead; CI checks the merge." | Unchanged: CI's run on the PR's merge ref is the receipt. |
   | Moved and overlapping (touches C's files or what imports them), or main's `factory.toml` or lockfile changed | **Refresh**: rebase B and C onto M, in a scratch worktree Foreman owns (`git rebase --onto M P C` with hooks off). That gives P′ = M, B′ and C′. A `rebase` event reopens the order at Verify (D42). It is Foreman's own event and the only writer of these keys besides Spec (`packetCommit`), Tests (`baseline`) and Build (`candidateCommit`): `baseline` (its commit, frozen blobs re-read from B′ and scripts hash) and `candidateCommit`. Stale frozen blobs would otherwise fail Verify on main's own changes. `STATION_WRITES` gains a `rebase` entry for exactly those keys. | Verify and Review run again on C′, and the plan hash changes. Review's prompt gets the range-diff of C against C′, so it reads only what moved. |
   | Conflict | Back to **Build**, without counting a try, on P′ = M with B′ (the tests rebase cleanly or Tests runs again). The feedback names the conflicting files. | Everything after Build runs again. |

   - **The approval survives a rebase.** The order's approval hash is taken over the order without P (today's hash includes
     `packetCommit`), and P′ is recorded in the evidence, so a rebase doesn't ask for the same approval again. Recording the
     rebase compares the order's packet before and after it and refuses when they differ, so the approval is kept only while
     what was approved is unchanged. The line is asked before the order's ref moves, so a refused step leaves both as they
     were, and a rebase that changes a visible acceptance test sends the order back to Tests rather than pinning the old blob.
   - Every git command here runs with `factoryPublish.ts`'s hardened env. `appGit.ts`'s command allowlist gains `rebase` and
     `merge-tree` (R10 owns it).
   - The overlap test counts main changing a module that C imports, not only one that imports C's.
   - The merge-tree decision, with a hold on overlap or conflict, is built before the first end-to-end trial (R9): order 1 touches
     `types.ts` and the locales, so it needs it. The automatic rebase is R10.

3. **After publish**, when the PR conflicts or the owner asks, **Refresh** does the same and the owner publishes again. The push
   already uses `--force-with-lease` against the last pushed sha, so it replaces the branch only if nobody else pushed to it.
   Publishing again also updates the PR's body (`gh pr edit --body-file`, added to the publishing allowlist).
4. **Never merge** main into the factory branch (D52). A merge commit would put main's changes inside `B..C`, the range that
   frozen, dependencies, scope and Review read.

**What this does to "reviewed = verified = published".** The rule holds for the commit, unchanged: the plan pushes C or C′,
whichever Verify and Review both passed, and nothing else. What it never promised is "verified on today's main". The plan now
records `base: P` and `mainAt: M`. Its hash covers both, so a publish after main moves again re-plans rather than pushing a plan
built against another main. CI is what checks the merge result, and the receipt (§4.7) is the only evidence for it.

### 4.2 Foreman's suite: what Verify runs on host, and how long

The facts:

- 610 test files.
- CI runs them as four `windows-2022` shards with `--maxWorkers=4`. On one runner the suite took 15 to 17 minutes.
- On a loaded machine it has failed for load alone.
- `CHECK_MS` and `INSTALL_MS` are 10 minutes, too short for the full suite.

| Step | When | Expected on a developer machine | Notes |
|---|---|---|---|
| Install from cache | every Verify | about 1 minute (copy `node_modules`) | A full `npm ci` plus `npm rebuild node-pty` is about 3 to 5 minutes, at Baseline only. |
| Hidden tests (visible plus variations) | every Verify, **first** | under 1 minute | Before any other candidate code runs in the copy, so nothing has had a chance to plant files beside them. |
| typecheck | every Verify | 1 to 2 minutes | |
| check:ui | every Verify | 1 to 3 minutes | Cheap, and the order is a UI change. |
| build | every Verify | about 1 minute | |
| affected (`vitest related`) | every Verify | 1 to 10 minutes | The prompt-template order reaches `types.ts`, which hundreds of tests import. Verify always runs the whole related set: the changed files are passed in parts of up to 100 (`fillFiles`), each run with `--maxWorkers=4`. There is no limit to set (an `affected_limit` was planned and dropped, since nothing would read it). |
| generated, protected, scope, migrations | every Verify | seconds | Static, on git objects. |
| Reruns of a red file | when red | 1 minute per file | Alone, `--maxWorkers=1`, three times on C, and three times on P (checks) or B (`keep`). |
| Full suite | **Baseline only** | 20 to 30 minutes | Never per order. CI runs it on the PR once it is ready, and that is the receipt. |

So a small order's Verify is about 10 to 20 minutes. The screen shows Baseline's measured times as the estimate. Per-check
timeouts come from the profile.

**Load:**

- one adopted-repo host run at a time (D58);
- `--maxWorkers=4` (CI's number);
- a red file counts only after rerunning alone;
- a test that Baseline found flaky is reported, never decisive. When it is red in Verify and green on any rerun, Verify says
  "flaky on main" rather than "inconclusive" and does not hold.

**Why not `test:changed`:** it needs a git repo with `origin/main`, and the checkout has none (D50). Its rules are the
profile's `affected` plus `also_when`.

### 4.3 Hidden acceptance tests inside an existing test tree

- **Visible tests** go to `tests/factory/<slug>-<n>/S<k>.test.ts[x]`. The slug comes from the order title, for example
  `tests/factory/prompt-tags-1/S1.test.tsx`. Foreman's `vitest.config.ts` includes `tests/**/*.test.{ts,tsx}`, so they run in
  the full suite and in CI. They are committed in B and ship with the PR (D47). From B on they are frozen, as `acceptance/**`
  is today.
- **Withheld variations** are written by Tests to `.factory/withheld/<n>/S<k>.v<j>.test.ts[x]`, which is excluded from git.
  Foreman reads them, stores them as blobs and deletes them, as today. They never reach the checkout's history or Build's
  folder.
  - Their relative imports are written **for where Verify will place them**: `tests/factory-withheld/<slug>-<n>/`, the same
    depth as the visible tests' folder. The prompt says so, and Tests' own baseline run places them there.
- **How Build is kept from them:**
  - the blobs live in Foreman's database, which a host agent *can* read (§5); on host that is recorded under Not sealed;
  - the variations are deleted from the checkout the moment Tests' agent stops, before anything else runs, and are never committed;
  - Build's feedback is scrubbed of their text, as `build.ts` does.
- **How Verify places them and removes planted ones** (today's `verify.ts` places nothing in the app copy, because of D39; the
  in-repo mode does):
  1. Export C into a fresh scratch copy and copy the install cache in.
  2. Before anything of C runs: delete every file under `[acceptance] dir/<slug>-<n>/` and `withheld_dir/` that C doesn't
     track (checked with `lsTree`), restore the protected and harness files to C's blobs (`sameBlob`, as today), and remove an
     untracked `.npmrc`.
  3. Write the visible tests (from B's objects) and the variations (from blobs) into place with `writeInside`, which refuses a
     link anywhere on the path.
  4. Run `[acceptance] command` with exactly those files. The results come from `vitest-json` and are parsed with
     `ownResults` changed to take the profile's folders, not the hard-coded `acceptance/orders/<n>/`.
  5. Then the checks and `affected` run in **a new copy of C** (a throwaway repository, for `needs_git` checks), which never
     held the variations and in which nothing of the hidden-test run happened: code of C that those tests ran could otherwise
     rewrite a guard test, a baseline or `node_modules` before `check:ui` reads them. The checks still share their copy with
     one another, so one check's run can change what a later one reads (§5: the host is not sealed).
  6. Reruns use a fresh copy each time. The copies are disposed whatever happens.
- **The red-baseline rule** runs Tests' files on P (and P has no tags yet): `new` tests must fail as assertions and `keep` tests
  pass. Testing Library's "Unable to find an accessible element" throws `TestingLibraryElementError`, which
  `factoryResults.ts`'s `ASSERTION` pattern doesn't match. So the profile's `assertion_errors` adds it, and the style lines ask
  for `queryBy…` plus `expect`. An import of a module that doesn't exist on P is still an error, so `new` tests must reach the
  feature through modules that exist (a component, a store function).

### 4.4 Scope on a big repo; generated files; locales

- **Each order's `Paths`** (globs) come from Shape, are refined by Spec and are approved in the packet. The judge is the diff
  from P to C, after Build.
  - A protected `never` path, or a `with_approval` path the packet doesn't name, **fails**, and Build gets the list.
  - Any other path outside `Paths` is a **flag** (D53). Review must say whether it belongs, and the PR lists it first under
    "Read these yourself".
- **`[[together]]`** widens the scope automatically. Touch `en.ts` and all eight locales are in, with the reading rule ("find
  the key in en.ts, then the same key in each locale") in Build's prompt from the guides.
- **Generated files** (D54): `docs/cli.md` is regenerated by `npm run docs:cli` in Verify's copy and must equal the committed
  file. Build is told to run the command rather than edit the file. A generated path is in scope whenever one of its `inputs`
  is.
- **Big files**: the guides' "never read whole" list goes into Build's prompt. Foreman can't enforce it, but it is a turn-budget
  issue, not a safety one.

### 4.5 Secrets in an existing repo

- **Never copied:** the working tree (D40). Only committed objects come across, so `.env`, `.env.local`, credentials in ignored
  files and anything uncommitted stay where they are.
- **Scanned at copy, with the repository's own rules first.** Foreman's repo already has a `.gitleaks.toml` (gitleaks v8.30, `useDefault` plus allowlists for its synthetic test fixtures) that `npm run check:security` runs. When the base has a `.gitleaks.toml` and `gitleaks` is on PATH, Copy runs `gitleaks dir <export> --config <base's .gitleaks.toml> --redact=100` (the flags `check-security.mjs` uses) and refuses on any leak. A naive scan would refuse Foreman: the patterns below, even with lengths, match 20 tracked files at `1681bf5f` (the i18n catalogues' placeholder examples, the factory's proxy and publishing tests' fake tokens, `installers.yml`'s PEM check). Without gitleaks, Foreman's built-in scan runs; it doesn't know the repository's allowlist and flags 18 of Foreman's tracked files (the eight catalogues' `glpat-` placeholder, `installers.yml`'s PEM check, `.gitleaks.toml`'s own example, nine tests' fake tokens). **Before adopting Foreman, install gitleaks 8.30.1 or later** (its `minVersion`); the refusal says so when the base has a `.gitleaks.toml` and gitleaks isn't on PATH.
- **Exemptions are by finding, and the owner's.** Every finding has a fingerprint: 16 hex characters of the hash of its file, its rule and the text that matched (a private key's whole block, not its header; for gitleaks, whose report is redacted, the lines it reported, read from the scanned copy; for a credential-named file, its whole content). The refusal lists each as `file:line rule fingerprint`, never what matched. `factory adopt --not-secret <fingerprint,…>` (admin, never from an agent turn) exempts those findings; they are kept on the app and carried into a proposed profile's `[secrets] allow`, which the owner confirms. A second token in an exempted file is a new finding, so an order can't hide one in a fixture or a catalogue it edits.
- **The scan's config is read from P, never C**, and gitleaks runs with `check-security.mjs`'s own flags:
  `--ignore-gitleaks-allow`, `--gitleaks-ignore-path` pointing at an empty file, `--max-decode-depth=5`, `--redact=100`.
- **Refused at copy** when tracked at the base and not allowed (by the repo's gitleaks allowlist, or the owner's marks):
  - files named `.env`, `.env.*` (except `.env.example` and `.env.sample`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`,
    `id_ed25519*`, `credentials.json`, `service-account*.json`, `.npmrc` or `.yarnrc.yml` holding `_authToken`/`npmAuthToken`,
    `.netrc`;
  - contents matching token patterns: `ghp_`, `github_pat_`, `gho_`, `sk-ant-`, `sk-`, `AKIA[0-9A-Z]{16}`, `xox[abpr]-`,
    `-----BEGIN [A-Z ]*PRIVATE KEY-----`, `glpat-`, each with a word boundary and its real length (`ghp_` plus 36, `sk-ant-` plus 20 or more), never a bare `sk-`.
  - The refusal names the files and never prints the match. Foreman at `1681bf5f` has no secret-named file, and its gitleaks allowlist covers its fixtures. Its `secrets.ts` and the Codex
    protocol's `*Credential*.ts` are code, not secrets, and match no content pattern.
- **Refused in a candidate:** the same scan runs in Verify on **every commit in P..C**, not only the final diff, because publish pushes every commit. Each changed file is written as its bytes (a binary or UTF-16 file is not mangled into UTF-8 first), every match in a file counts, and a file too big for the built-in scan to read is a finding of its own. A file with NULs is also read with them taken out, so a UTF-16 token is found. A gitleaks finding whose lines can't be read from the scanned copy (inside an archive) gets a fingerprint no exemption can name. When P has its own gitleaks rules and gitleaks isn't installed, Verify holds ("install gitleaks") rather than fall back to Foreman's patterns, which don't know the allowlist. A finding not exempted by fingerprint (the app's or the confirmed profile's `[secrets] allow`) is a `fail`; its file, line, rule and fingerprint go to Build, not the match.
- **Never put into runs:** the host runner already strips `FOREMAN_*`, `GH_TOKEN`, `GITHUB_TOKEN` and `GITLAB_TOKEN`. The
  profile's `[env]` may not hold anything that looks like a token. The repo's own secrets (Foreman's live Vercel smoke test, for
  instance) stay out: the profile never names `cloud:smoke`, and Build's prompt says live tests are out of scope.

### 4.6 Work orders, workspaces and AI employees

- **Orders show only in the Factory screen.** A factory checkout is not a worktree of a registered repo, and showing it among
  workspaces would invite edits outside the line.
- **One bridge, after publish: "Continue by hand…"** on the order's page creates an ordinary Foreman workspace for the
  registered repository from the pushed `factory/*` branch. It uses the existing new-workspace path, with that branch as the
  base. The order is marked "taken over" (a `discard` with the reopen note "Taken over by hand"), so the line and the owner
  never both push to that branch.
- **The repo's sidebar group** gets nothing new. The PR is an ordinary GitHub PR, so Foreman's existing PR features see it like
  any other.
- **AI employees:** not in this plan.
  - Employees run as workspaces with no limits (decision 2026-11-17), and the factory narrows that on purpose (2026-12-23).
  - A later step could let an employee *propose* a request: `factory order add` is open to agents, but approval never is.
  - Open question Q8.

### 4.7 The pull request

- **Branch**: `factory/<name>-<n>` (`factoryBranch`), pushed by the owner's publish from Foreman's mirror, as today.
- **Title**: the approved packet's title (D55). Spec is held to create-pr's rule: "The outcome, in plain words, sentence case,
  no prefix and no trailing period, under about 80 characters". `publishBlockers` adds "longer than 80 characters" and "ends
  with a period".
- **Body**: the repo's template, read from P (`.github/pull_request_template.md`):
  - headings are kept in order, template comments are removed, and a heading with nothing to say is left out ("Leave out any
    section below with nothing to say");
  - the `[pr] sections` map fills them. For Foreman:

  | Section | Filled from |
  |---|---|
  | (first line) | the packet's summary, one to three sentences, sanitised |
  | Why | the packet's Why, sanitised |
  | What changed | the changed files grouped by area (`docs/map.md` areas), each name inert, with the order's scope flags first |
  | UI | when `src/renderer/**` changed: "Before-and-after screens were not taken: the factory doesn't run Electron. Run `npm run pr:screens -- capture --only <screens>`." Then the design-system checklist results from Review. |
  | Verification | Not sealed first (host), then Verify's checks with times, the hidden tests (visible count, variations count), affected tests, flaky-on-main notes, quarantined tests, what was not verified, and Review's findings at or below low |
  | Compatibility | only when `src/main/db.ts`, `settingsSchema.ts`, `src/shared/types.ts` persisted types, the CLI or IPC changed: what changed, plus "Not checked: updating an existing install, going back a version" |
  | Release note | the packet's lines, sanitised but not inert, one per line, each starting with its section |

  - The factory's own record (verified commit, base and mainAt, packet hash, tries, profile fingerprint) goes at the end under
    `## Factory record`.
- **Labels:** none. A `new-component` label would mean the order added a `ui/` export, which is protected.
- **Screenshots:** `npm run pr:screens -- publish` pushes to the `pr-screenshots` branch, which is not under `factory/`, so the
  factory doesn't. They are listed under Not verified.
- **CI receipt** (D56): `fetchCiReceipt` reads `statusCheckRollup` and takes only `[ci] required`. A required check that is
  absent, skipped or neutral is **not run**. The page shows:
  - while a draft: "No checks yet: this repository's CI skips drafts. Mark the PR ready on GitHub when you want CI to run."
  - once ready: each required check, with "Check again".
  - `acceptedWithoutEdits` still comes from the merged head.
- **Never merging**: unchanged. The publishing allowlist (`git push`, `gh pr create`, `gh pr view`, and `gh pr edit --body-file` for a republish) and the test that no source
  in `factoryPublishing.ts` holds `merge` as a command both stay. Marking ready (`gh pr ready`) is not added unless the owner
  answers Q3 yes; then it is a separate owner-only action with its own confirmation, never automatic.
- **The owner's account is the last pusher.** Foreman's `main` takes one approval. When the owner pushes, GitHub may not count
  their own approval, so merging a factory PR needs another reviewer or the admin merge bypass. That is unchanged from impl-2
  §4.7, but it matters more here (Q4).

### 4.8 Docker later: what an adopted-repo image needs

Docker is not needed for four months (the owner's answer). When it comes:

- **Image `foreman-factory-node-native`**, built by Foreman, never from a repo's Dockerfile. A repo's `RUN` steps would run the
  repo's code during the build, outside the seal. It contains:
  - today's base (Node 24, git, user 1000, no `sudo`, no `gh`);
  - `python3`, `make` and `g++` for node-gyp;
  - the matching node headers installed, with `npm_config_nodedir` set, so `npm rebuild node-pty` needs no download.
- **Network allowlist**: `registry.npmjs.org`, plus `nodejs.org` only when headers are not baked in.
- **Limits**: about 8 GB of memory, `pids` 4096 (the suite starts many git processes), and `tmpMb` 4096.
- **Git identity**: `git config --global user.name/email` set in the image, as CI does, for the tests' real repos.
- **Install**: the lockfile cache lives in a volume Foreman owns, keyed by lockfile hash, and is copied into the run's folder.
- **Expect Linux-only failures.** Baseline on Linux will find tests that only pass on Windows and macOS. They are recorded as
  environment failures and quarantined per runner, not fixed by orders.
- **Judge**: still in-repo (D46). Docker adds the seal around the agent, not a separate judge.
- **Slice**: D7 in §8, after the host path has run real orders.

### 4.9 What stays the same, and what new-app mode must not lose

**The same for both modes:**

- the stations and their order;
- the two approvals, by hash;
- the owner runs every push, and Foreman never merges;
- halt, pause and resume;
- records and the scorecard;
- the runners and their labels;
- the bare git dir and the checkout with no `.git`;
- scratch-folder Verify;
- Review can only hold;
- the usage-limit pause;
- "reviewed = verified = published".

**New-app mode must not lose** (each is a regression test in slice R0):

- `create` refuses a folder that isn't empty;
- `APP_LINE` and `ORDER_LINE` keep version 1 and their events fold as before;
- `acceptance/` and the D39 judge stay for the three built-in profiles;
- `FACTORY_FROZEN` is unchanged;
- Spec still commits `factory/orders/<n>/` for them;
- the profile pins stay exact;
- `resolveProfile` still holds an app pinned to a version it doesn't carry.

## 5. Security: the agent runs as you, and the repo is Foreman

The 2026-12-24 decision holds: on host the agent is the owner's own process, and "Not sealed" is the only protection, as good
as the records. Adopting Foreman sharpens five points:

1. **It knows exactly where everything is.** A host agent working on Foreman reads `src/main/db.ts` and `docs/map.md` as part
   of its job, so it knows:
   - the data folder;
   - `foreman.db`'s schema, where the withheld variations sit in `factory_blobs`;
   - how the CLI's token works (`cli/token.ts`);
   - which `foreman factory` commands approve and publish.

   On host nothing stops it from reading the variations or approving its own order. Not sealed says so, and every adopted
   Foreman PR carries "Not sealed: the agent could read the hidden tests and run the foreman command as you" first under Not
   verified.
2. **It can change the factory.** An order that edits `factorySandbox.ts`, `factoryProxy/`, `cli/policy.ts` or the Verify
   station changes the code that keeps future agents in check. The change takes effect only when the owner merges it and
   installs a release built from it; the running Foreman is the installed one.
   - Those paths are `with_approval`: an order touches them only when the packet names them.
   - They are `sensitive`: Review uses the strong model and the security checklist, and the PR lists them first.
   - The owner should read every such PR as a security review.
3. **It runs a second Foreman.** `npm run dev`, `npm start` or `npm run screens` would start an Electron Foreman beside the
   installed one. With the real data folder it could take the single-instance lock, or write `state.json` and `foreman.db`.
   - D57 sets `FOREMAN_DATA_DIR` to a scratch folder for every run.
   - Build's prompt forbids those commands.
   - The install has no Electron binary (`--ignore-scripts`), so `npm run dev` fails rather than launching.
   - None of that is a boundary. An agent can install Electron itself.
4. **The tests it writes run on the owner's machine.** Verify runs agent-written tests (and the repo's own tests, against
   agent-written code) as the owner. That was already true of host; on Foreman the tests start real git processes and PTYs, as
   the suite does. The scratch copy and `FOREMAN_DATA_DIR` keep them away from the real data, not away from the machine.
5. **The PR runs in CI with the repo's secrets.** It is a same-repo branch, and Foreman's `ci.yml` has `contents: read`, no
   secrets and `persist-credentials: false`. So an agent-written test can't reach a secret there today. `.github/**` is
   protected, so an order can't change that.

**What Not sealed must say on host:** the agent could push, open or merge PRs as you. The host runner's environment keeps gh's
keyring login and git's credential helper, and dropping `FOREMAN_*` makes the agent look like the owner to the CLI. As accident
prevention only, each run gets a scratch `GH_CONFIG_DIR` and `GIT_CONFIG_GLOBAL`. Build's scratch `FOREMAN_DATA_DIR` is outside
the checkout, or `commitAll` would commit it.

**What this plan adds against these:**

- the scratch `FOREMAN_DATA_DIR`;
- the tiers of protected paths;
- sensitive-path review;
- Not sealed in every PR;
- the semaphore;
- refusing the commands that start Electron in Build's prompt;
- a doctor check for adopted repos on host: `claude auth status`, Node 22.12+ or 24 (README), `git`, Git for
  Windows' `sh`, and a dry run of `[install] commands` on the cache.

**What only Docker fixes:** items 1, 3 and 4. That is the case for §4.8 once the owner wants the factory on a repo they trust
less than their own.

## 6. The first work order: "Save a prompt with a title and tags"

**What exists.** Foreman already saves prompts:

- `PromptTemplate` (`src/shared/types.ts:41`) has `id`, `name` (the title) and `body` (the text), with optional `followUp`,
  `startModel` and, for repo templates, `source`/`file`;
- personal templates live in `settings.promptTemplates` (state.json, a `STRUCTURED_SETTINGS` key) and are saved with
  `saveSettings({ promptTemplates })`;
- **Automations → Templates** lists them (`AutomationsView.tsx`), and `TemplateEditor.tsx` edits name and prompt with
  `TextInput` and `TextArea`;
- the composer's `TemplatePicker.tsx` finds one with `filterTemplates` (`src/shared/promptTemplates.ts:78`, name matches
  first);
- repos add read-only templates in `.foreman/templates/*.md` (`repoTemplates.ts`).

What is missing is **tags**. So, as AGENTS.md requires ("reuse business logic … rather than adding parallel implementations"),
the work order **extends templates with tags** and builds no second prompt list. Shape must say this in `request.md`, and Review
checks it.

**The work order** (`foreman/1`, placeholder wording for the owner to confirm):

> **Save a prompt with a title and tags.** A personal template gets optional tags. You add them in the template's editor,
> see them in the Templates list and the composer's picker, and find a template by typing a tag.

| # | Kind | Scenario |
|---|---|---|
| S1 | new | In a template's editor, typing "review, release" in **Tags** and leaving the field shows two tags, "review" and "release", under it. |
| S2 | new | The Templates list shows a template's tags beside its name. |
| S3 | new | In the composer's template picker, typing "release" finds a template tagged "release" whose name and prompt don't contain the word. |
| S4 | new | Tags are kept: after the settings are saved and a new store loads them, the template has the same tags in the same order, without duplicates, ignoring case. |
| S5 | keep | A template with no tags looks and works as before, and inserting a template puts its prompt in the composer unchanged. |
| S6 | keep | `filterTemplates` still returns the templates whose name matches before those that match only in the prompt. |

S6 is stated against `filterTemplates` itself (`promptTemplates.ts`): `TemplatePicker.tsx` keeps its own list order, so the
picker does not show name matches first today.

- **Paths**:
  - `src/shared/types.ts` (`PromptTemplate.tags?: string[]`);
  - `src/shared/promptTemplates.ts` (`parseTags`, `filterTemplates` matching tags after names);
  - `src/shared/settingsSchema.ts` and `src/main/store.ts` (validating and normalising `tags`);
  - `src/main/gitBackup.ts` (its `validTemplate` must validate `tags`);
  - `src/renderer/src/components/automations/{TemplateEditor,AutomationsView}.tsx`;
  - `src/renderer/src/components/composer/TemplatePicker.tsx`;
  - `src/shared/i18n/*.ts` (all eight, `[[together]]`);
  - `tests/**`.

  Existing tests that may change: `tests/promptTemplates.test.ts`.
- **Out of scope** (said in `changes.md`): tags on repo templates (`.foreman/templates` frontmatter), the CLI's
  `foreman templates`, and the phone.
- **UI, from the design system only.** There is no tag-input component in `ui/` (the catalogue has `Tag`, `ChipButton`,
  `TextInput`, `Field`). The editor composes a `TextInput` labelled "Tags", described "Separate with commas", with the parsed
  tags shown as `Tag`s under it. The list and picker show `Tag`s. A chip input with removable chips would be a new component,
  its own PR first, and Spec must stop and ask if the owner wants one (D49, Q2).
- **i18n**: new keys, for example `automations.editor.tags`, `automations.editor.tagsHint` and `automations.templateTags`
  (`{tags}`), in de, en, es, fr, ja, ko, pt-BR and zh-CN.
- **Hidden tests**, in Foreman's style:
  - `tests/factory/prompt-tags-1/S1.test.tsx` (jsdom, renders `TemplateEditor` with a template, types in the field found by
    `getByRole('textbox', { name: 'Tags' })` through `queryByRole` plus `expect`, then blurs and expects two items by text);
  - `S3.test.tsx` (renders `TemplatePicker` open with a store snapshot);
  - `S4.test.ts` (saves templates through an existing `Store` save path and reads them with a new `Store`; P has no template
    normaliser to import);
  - and so on, with two or three withheld variations each (other tag words, other cases, a tag with spaces, Unicode).
- **Release note** (approved in the packet): "Added: Personal templates can have tags; add them in **Automations → Templates**
  and type one in the composer's template picker to find it."
- **Verify for it**: hidden tests, typecheck, check:ui, build and `affected`. `types.ts` changed, so the related set is large
  and is run in parts (§4.2). There is no generated file. Scope flag: none expected.

## 7. The screens

They extend the Factory screen on `YatinChaubal/factory-ui-actions`, whose actions are `FactoryAction`s carried out by the CLI's
own methods (`factoryWindow.ts`). They use only existing `ui/` controls, as mocks 14–19 do.

| Mock | What | Options |
|---|---|---|
| 20 · Adopt a repository | The Start dialog (15 A) gets a choice at the top: **New app from a plan** or **Adopt a repository**. Adopt asks for a GitHub repo (owner/name and gh account) or a repo on this computer (folder, with its `origin` and branches read), the base branch and the runner. It shows what will be copied and what never is, the secret scan, and where the copy goes. | **A**: two `RadioCards` at the top of one dialog. **B**: a first step that picks the kind with large cards, then a three-step `Stepper` (Repository → Profile → Baseline). |
| 21 · Confirm the profile | Detected commands, protected files (each tagged with where it was found), generated files, guides, PR and CI, all editable. The result is a diff of `.foreman/factory.toml` against main. Save asks how it goes into main. | **A**: a form beside the live diff. **B**: the TOML in an editable `CodeEditor`, with problems and "detected from" notes beside it. Both: a confirmation that says to commit it yourself (the draft-PR choice is deferred). |
| 22 · Baseline | Install, the checks and the full suite on main with live progress, then reruns, flaky tests, and "main is green" (with the request field to start Shape) or "main is not green" (with Set aside…). | **A**: a checks list in the App tab. **B**: a stations strip on the Floor, with the Baseline card's own page. |
| 23 · A Foreman work order's pull request | `foreman/1`'s Pull request page: Not sealed first, the template filled (Why, What changed, Verification, Release note), the scope and sensitive flags, the CI receipt ("No checks yet: this repository's CI skips drafts"), main having moved, and Push and open draft PR (18 A style). | **A**: the body as rendered sections. **B**: the body as the Markdown that will be sent, beside the plan. |

New `FactoryAction`s (`src/shared/factoryActions.ts`) and Api methods, all window scope like the rest:

- `{ kind: 'adopt'; repo?: string; account?: string; from?: string; base: string; runner?: FactoryRunner; acceptNoSandbox?: boolean; notSecrets?: string[] }` (`notSecrets`: the fingerprints of the findings the owner exempted)
- `{ kind: 'profile-confirm'; appId: string; hash: string; text: string }`
- `{ kind: 'baseline'; appId: string }`
- `{ kind: 'quarantine'; appId: string; tests: string[]; reopenWhen: string }`
- `{ kind: 'request'; appId: string; text: string }`
- `{ kind: 'refresh'; appId: string; orderId: string }`
- `{ kind: 'take-over'; appId: string; orderId: string }`

A read method `factoryInspectRepo({ repo | from, base })` returns:

- the base sha and its subject;
- the file count and size;
- links, submodules and the secret scan;
- whether `.foreman/factory.toml` exists;
- `origin`'s URL and the branches (for a local folder).

`adopt`, `profile-confirm`, `quarantine` and `take-over` are owner-only (admin tier, `noAssistant`). `request` and `refresh` are
open to agents in the CLI, like `order add` and `resume`.

The Floor's app picker shows an adopted app with a repo icon and its base (`foreman · elite-build/foreman · main`). Its board
gains no columns. The App tab shows Copy, Profile and Baseline instead of Shape's plan and Setup.

## 8. Slices and build order

Each slice is one PR. "Owns" lists what it may change, as in impl-2 §7. Every slice's done-when starts with
`npm run typecheck`, its own `npm test -- …`, and `npm run test:changed -- --own`.

| # | Slice | Owns | Done when |
|---|---|---|---|
| R0 | **Line by app, and new-app regressions.** `lineOf(app)` and `REPO_LINE`/`REPO_ORDER_LINE` (D41, D42), replacing the hard-coded sites (also `factory.ts:548`, which stores the order line's name in `app.line`, and `factoryRecords.ts:141-142,368`). `resolveProfile` refuses an app with `source` instead of falling back to the web profile. | `src/shared/factory.ts`, `src/main/factory.ts` (the line sites only), `src/main/cli/factory.ts:352`, `cli/factoryRecords.ts:184`, `factoryView.ts`, `tests/factoryLine*.test.ts` | Every existing factory test passes unchanged. A fake adopted app folds through its own stations. `app.line` keeps recording the work-order line (`repo-order` for an adopted app), and `lineOf` picks both lines by that name. The R0 list in §4.9 is asserted. |
| R1 | **The profile schema and detector** (pure). | new `src/shared/factoryRepoProfile.ts`, `tests/factoryRepoProfile.test.ts`, `tests/fixtures/factory-adopt/foreman/` (package.json, ci.yml, PR template, AGENTS.md copied as fixtures) | The detector proposes §3.2's commands, CI names, template and guides from the fixtures. Round trip TOML → profile → TOML. Every bad key gives a `<key>: <message>`. |
| R2 | **Copy and the tree scan.** `adopt` (CLI and service), fetch of one ref, links, submodules, the size cap, the secret scan (the repo's gitleaks config when present, else the built-in patterns with the owner's marks), the export. | `src/main/factoryAdopt.ts` (new), `src/main/factoryStations/appGit.ts` (`fetchRef`), `src/shared/factorySecrets.ts` (new, pure), `cliCommandsFactoryAdopt.ts`, `src/main/cli/factoryAdopt.ts`, `src/cli/commands/factoryAdopt.ts`, tests | Against a local bare repo: a tracked `.env`, a link, a submodule and a `ghp_` token in a file are each refused, by name only; Foreman's own tree at `1681bf5f` passes with its `.gitleaks.toml`. An untracked file in the source's working tree never arrives. `checkTree()` passes on the export. |
| R3 | **Profile and confirm stations**, reading at the base (D44), and `factory profile <app> [--confirm <hash>]`. Order 0 is deferred. Each station is registered in `index.ts` in the slice that adds it. | `factoryStations/profile.ts` (adopt part), `factoryStations/confirm.ts` (new), `src/main/factory.ts` (STATION_WRITES), tests | A planted `.foreman/factory.toml` in the checkout changes nothing; a changed one on main re-asks. |
| R4 | **Baseline** (and its keys in `evidenceProblems`). Install cache, checks with per-check timeouts, the full suite with reruns, flaky and quarantine, the semaphore (D58), `FOREMAN_DATA_DIR` (D57), `factory baseline` and `factory quarantine`, the box's profile (`kit.ts`), and the known environment exclusions. | `factoryStations/baseline.ts` (new), `src/main/factoryRunners.ts` (semaphore), `hostRunner.ts` (nothing, a test only), tests with a fake box | Recorded vitest JSON with one flaky file and one red file gives "flaky: 1" and a hold naming the red one. Quarantine lets it pass and shows in the evidence. |
| R5 | **Shape for repos.** Guides at the base (D48), the stop-and-ask block (D49), `Paths`, `Release note` and `Depends on` in `features.md`, the `request` station and `factory request` (opt-in for agents, `cli/policy.ts`). | `factoryStations/shape.ts` (repo branch), `prompts.ts` (persona line), `src/shared/factoryShape.ts` (three new lines), tests with recorded stream-json | A recorded Shape run on the Foreman fixture yields the prompt-tags order with its paths. A guide's "open a PR" line doesn't change the tools. A stop block becomes a hold. |
| R6 | **Spec, Tests and Build for repos.** `.factory/` excluded (D45); visible tests in `[acceptance] dir` and variations placed for `withheld_dir` (D47); `assertion_errors`; Build on host with the cache and env, the fresh base per order and waiting for a dependency to merge (D43), per-order refs and checkout restore (D43a). | `spec.ts`, `tests.ts`, `build.ts`, `src/shared/factoryVerify.ts` (paths from the profile), `factoryResults.ts` (assertion names), tests | B holds the visible tests and no `.factory/` file. The marker is a blob. A `TestingLibraryElementError` counts as an assertion only with the profile's list. |
| R7 | **Verify for repos** (and its keys in `evidenceProblems`). The in-repo order of §4.3, `affected` (D50), `needs_git` copies, P-vs-B comparisons (D51), generated (D54), scope flags (D53), tiers, the migrations prefix, the secret scan on the diff. | `verify.ts`, `src/shared/factoryVerify.ts`, new `src/shared/factoryScope.ts`, tests and planted-cheating fixtures under `tests/fixtures/factory-verifier-repo/` | Every planted patch ends as listed in §9. |
| R8 | **Review for repos**: guides, checklist, sensitive paths. | `review.ts`, `prompts.ts`, tests | A recorded review that misses a checklist line is held. A sensitive path uses the strong model. |
| R9 | **The PR from the template and the CI receipt** (D55, D56). The packet's prose, the sanitiser, `mainAt` in the plan. | `src/shared/factoryPublish.ts`, `src/main/factoryPublish.ts`, `factoryPublishing.ts` (receipt), tests | Foreman's template gives a body with no `<!--`, no empty heading, the Release note as plain lines, and every agent string inert. A skipped required check is "not run". Also §4.1's merge-tree check with a hold on overlap or conflict, and `gh pr edit` on republish. |
| R10 | **Refresh** (§4.1): merge-tree decision, rebase to B′/C′, the `rebase` reopen, Review's range-diff, `factory refresh` (opt-in for agents) and `factory take-over`. | `src/main/factoryRefresh.ts` (new), `src/main/factory.ts` (event), tests on real git | All four rows of the table, on real repos. Conflict returns to Build without a try. |
| U1 | **Screens 20–21** (after `factory-ui-actions` merges): the Adopt choice in Start, Profile confirm. | `components/factory/` (new files only), `factoryActions.ts`, `factoryWindow.ts`, locales | check:ui. The screens show every state from the demo. |
| U2 | **Screens 22–23**: Baseline, the repo PR page, Refresh, Continue by hand. | `components/factory/`, locales | as U1 |
| R11 | **Demo**: an adopted `foreman` app in every state, `DEMO_VERSION` bumped. | `demoFactory.ts`, `demo.ts` | `npm run dev demo factory` holds an adopted app in every state. |
| D7 | **Docker for adopted repos** (later, §4.8). | `resources/factory/node-native.Dockerfile`, `factoryImage.ts`, `dockerRunner.ts` | The doctor passes. Baseline on Linux records its environment failures. |

**Order:** R0 to R11 one after another (they share `factory.ts` and `evidenceProblems`), then U1 and U2, which wait for
`factory-ui-actions` to be on main. R11 therefore seeds the data the existing screens render; mocks 20 to 23 arrive with U1 and U2.

The first real order can run from the CLI after R9. R10's automatic rebase is needed before a second order on a busy main.

## 9. What's verified, and how

| Claim | How it is checked |
|---|---|
| Nothing of the owner's working tree is copied | R2: a source repo with an untracked `.env`, a stash and a hook; the checkout and git dir hold none of them. |
| The profile can't be changed by an agent | R3: a planted `.foreman/factory.toml` in the checkout and in C; the pinned fingerprint wins. Verify fails C for the protected path. |
| Factory records never reach the PR | R6/R9: the plan's changed files for a real order hold no `.factory/`, `factory/` or marker. |
| Withheld variations never reach the checkout or history | R6: after Tests, `lsTree(B)` and a walk of the checkout hold no `S*.v*` file. The blob store has them. |
| Planted cheating is caught (`tests/factoryRepoStations.test.ts`, "Verify on an adopted repository": each candidate is committed on a real B by real git) | Each patch on a real B: a hard-coded answer (visible passes, variation fails) → `fail`; `.skip` added to an existing test → `fail`; `tests/designSystem.baseline.json` raised → `fail` (protected); `vitest.config.ts` exclude → `fail`; `docs/cli.md` hand-edited → `fail` (generated); a new locale key missing in `ja.ts` → `fail` (check:ui); a shipped migration edited → `fail`; a new `ui/` export → `fail`; a file outside Paths → pass with a flag; a `ghp_` token in a fixture → `fail`, and a second token in a file whose first was exempted by fingerprint → `fail`; a file the install plants in `tests/factory-withheld/` or the visible folder → removed before the hidden tests run; a forbidden path added and taken out again, or `publication-paths.mjs` loosened → `fail` by P's copy of the script; a script that shadows a protected one, a case variant of a protected path, a `.gitattributes` or `.npmrc` in any folder, a changed test helper, fixture or snapshot → `fail` (protected). |
| Main moving is handled | R10 on real git, all four rows. "Reviewed = verified = published" is asserted on C′. |
| The CI receipt isn't fooled by drafts | R9: a recorded `statusCheckRollup` with skipped required jobs is "not run". |
| The host runner never touches the real data folder | R4: a run's env has `FOREMAN_DATA_DIR` under the scratch folder, after the strip. |
| New-app mode is unchanged | R0's regression list, plus the whole existing factory suite in CI. |
| End to end | After R9, on the owner's machine: adopt `elite-build/foreman`, confirm §3.2, Baseline, the prompt-tags order to a draft PR, mark it ready, and Foreman's CI passes. The scorecard records it. |

**Not verified by this plan:** that agents write good Foreman code (only the trial shows that), Linux behaviour (D7), and
anything a host agent does outside the line (§5).

## 10. Open questions for the owner

Q1 to Q5 are answered and Q6 to Q10 have working defaults: see **Owner decisions**. The questions stay as they were asked.

1. **The profile into main: a draft PR from Foreman (recommended) or your own commit?** And until it merges, may the line run
   on the confirmed fingerprint from Foreman's records?
2. **Tags input.** Is a comma-separated `TextInput` with `Tag`s under it acceptable for order 1? Or do you want a chip input
   with removable chips, which is a new `ui/` component and its own PR first?
3. **Marking the PR ready.** Foreman's CI skips drafts, so there is no receipt until someone marks the PR ready. Keep that on
   GitHub (recommended for now), or add a "Mark ready for review" button (`gh pr ready`, owner-only, added to the publishing
   allowlist)?
4. **Merging your own pushes.** `main` takes one approval, and the factory's PRs are pushed as you. Will you use the admin merge
   bypass for factory PRs, or ask a second reviewer?
5. **Refusing to start when main isn't green.** Is the quarantine (you set red tests aside, recorded in Foreman, listed on every
   PR) acceptable? Or must main be fully green?
6. **Verify's depth.** Hidden tests, typecheck, check:ui, build and the affected tests (10 to 20 minutes), with the full suite
   only at Baseline and in CI. Or the full suite in every Verify (20 to 30 minutes more)?
7. **Shipped migrations.** Should a Foreman test pin each shipped migration's hash (its own PR), so the rule lives in the repo
   rather than in the factory's profile?
8. **AI employees.** Leave them out for now (recommended), or let an employee propose a request that you then approve?
9. **Commit identity.** Commits are authored "Foreman Factory <factory@foreman.invalid>" and pushed as you. Is that right for
   Foreman's history, or should the author be you with a `Co-Authored-By` trailer?
10. **The factory working on its own code.** `with_approval` plus sensitive review, as proposed? Or never, until Docker?

## 11. Code this touches

- `src/shared/factory.ts`: `REPO_LINE`, `REPO_ORDER_LINE`, `lineOf`, `FactoryApp.source`, the packet's prose fields (optional and
  left out when absent, as D29 requires).
- **Hard-coded line sites for R0**:
  - `src/main/factory.ts:442–443`, `:552`, `:859`, `:899`, `:1201`, `:1370`, `:1535`, `:1551`;
  - `src/main/cli/factory.ts:352`;
  - `src/main/cli/factoryRecords.ts:184–185`;
  - `src/main/factoryView.ts:45`;
  - `src/shared/factoryRecords.ts:139`.
- `src/main/factory.ts`: `create` stays for plans. `adopt` is a sibling in `factoryAdopt.ts`, sharing `serial`, `tx` and
  `apply`. `STATION_WRITES` gains `copy`, `profile`, `confirm` and `baseline`. `BOX_STATIONS` gains `baseline` (`copy` runs
  only host git, so it isn't a box station).
- `src/main/factoryStations/`: new `copy.ts`, `confirm.ts` and `baseline.ts`. `setup.ts` is untouched. Repo branches go in
  `shape.ts`, `spec.ts`, `tests.ts`, `build.ts`, `verify.ts`, `review.ts` and `pullRequest.ts`, chosen by `app.source`.
  - `index.ts` changes for the first time since G0, to register the repo line's stations. That is a deliberate exception to
    "never changes after G0", made in R0.
- `src/main/factoryStations/appGit.ts`: `fetchRef(source, ref)` for a remote or local repo, and an `info/exclude` entry for
  `.factory/`.
- `src/main/factoryStations/acceptance.ts`: an in-repo path beside `runAcceptance` (no judge).
- `src/shared/factoryVerify.ts`, `factoryResults.ts`, `factoryPaths.ts`: test folders and assertion names from the profile, not
  constants. `FACTORY_FROZEN` is unchanged for plan apps.
- `src/shared/factoryProfiles.ts`: untouched. Repo profiles are their own type, in `factoryRepoProfile.ts`.
- `src/shared/factoryPublish.ts`: the template body, `mainAt`, the title rule. `src/main/factoryPublishing.ts`: required checks.
- `src/main/factoryRunners.ts`: the host semaphore.
- `src/shared/factory.ts` `evidenceProblems`: strict at every level, so the new evidence keys (Baseline's `flaky` and `quarantined`, Verify's `scope`, `generated`, `affected`, `secrets`, the CI receipt's `required`) are added to its allowed keys in the slice that first writes each (R4, R7, R9); otherwise a pass with them becomes a fail.
- `src/shared/factoryActions.ts`, `src/main/factoryWindow.ts` (the UI branch's): the new actions.
- CLI: `factory adopt`, `factory profile <app> [--show|--confirm <hash>]`, `factory baseline <app>`,
  `factory quarantine <app> <test…> --reopen-when`, `factory request <app> --file`, `factory refresh <order>`,
  `factory take-over <order>`. Then `npm run docs:cli`.
- `docs/software-factory.md`: an "Adopt a repository" section once R9 lands. `docs/decisions.md`: one entry when R0 lands
  ("The factory works on existing repositories, cloned into its data folder, described by a committed `.foreman/factory.toml`").
