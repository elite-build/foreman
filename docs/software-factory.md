# Using the software factory

The software factory is experimental. It builds an app from a plan, one work order at a time, in a sealed container, and you approve at two points. The design is in [research/software-factory.md](research/software-factory.md); files and code are in [map.md](map.md). Every command below is `foreman factory <command>`; `foreman factory <command> --help` has the options.

The targets are `web`, `electron` and `api`. Electron is built and tested on Linux, so what only Windows or macOS can show (the installer, signing, auto-update, native modules, Windows paths, tray and GPU behaviour) is listed as not verified in each Verify.

## Turn it on

Turn on **Settings → Advanced → Experimental → Flows**, or run `foreman settings set experimental.flows on`. Until then every factory command says "The factory is off". The **Factory** mode then appears in the rail.

## Check the sealed box

Start Docker, then run `foreman factory doctor`. It starts a container as a work order would and checks from inside that it is sealed. The first run builds the factory image, which takes minutes. Orders do not start until it has passed, so run it once after each start of Foreman. The app's git history is not in the box at all (see below), and the doctor proves it: nothing of it is mounted, and a `.GIT/config` and a `GIT~1/config` written into the app folder leave it unchanged.

## Where the history lives

Foreman keeps each app's git history in its own data folder (`factory/git/<app id>.git`, a bare repository), not in the app's folder. The folder holds your files and nothing else: no `.git`, and the factory refuses to run while it holds one, in any case (`.git`, `.GIT`), under its Windows short name (`GIT~1`) or as a file, or while it holds a link (a symlink or a junction, which could point at a network share). Docker Desktop on Windows and macOS has a case-insensitive disk, so a box could otherwise reach a `.git` in the folder through another name; that is why the history is kept out of reach. The app's code is published from Foreman's own copy (a mirror in the same data folder) as `factory/*` branches. To work in the folder with your own git, clone the `factory/*` branch from your GitHub repository into a folder of your own instead of running `git init` in the app's folder. An app made by an earlier Foreman has its `.git` moved out of the folder once, the next time Foreman starts, before any work runs.

## Set the subscription token

The factory uses your Claude subscription. Make a token and give it to the proxy; it is never shown again:

```
claude setup-token | foreman factory key set --stdin
```

`foreman factory key status` shows which credential is set, and `key clear` removes it. An API key is the alternative: `printf %s "$KEY" | foreman factory key set --api --cap 50 --stdin`, where `--cap` is the most it may spend in a UTC month, in US dollars.

## Start an app from a plan

Put your plan in a text file and give the factory a missing or empty folder:

```
foreman factory new ./acme --plan acme-plan.md --target web
```

`--target` is `web`, `electron`, `api` or `auto` (the default is `web`). `--limit <usd>` caps spending in API-key mode and `--turns <n>` caps model calls in subscription mode. The plan is read as data and never changed. `foreman factory status` lists apps and what needs you; `foreman factory wait <app>` returns when something does.

## Answer Shape

Shape turns the plan into four files and asks questions, each with a recommended answer. In the Factory screen the open questions are on the **Floor** tab, above the board, and on the **App** tab under Shape's result, with its files. The recommended answer is picked for each; choose **Another answer** to type your own, and the screen composes the `answer` command for you to copy. Or answer in the terminal:

```
foreman factory answer acme --accept-recommended
foreman factory answer acme --accept-recommended --set Q2="Postgres, not SQLite"
foreman factory answer acme --file answers.json
```

`--set` wins over the other two.

## Approve

Approval 1 is a packet: the app's, once (its work orders and their order, the target, your answers and the budget), and then each work order's (its scenarios), before any test or code is written for it. Print what you approve, then approve exactly that:

```
foreman factory show acme --packet
foreman factory approve acme --packet <hash>
```

The hash is 12 characters or more. If the packet changed since you read it, nothing is approved. For a work order use `<app>/<n>`, for example `acme/2`. `foreman factory send-back acme/2 --note "<what should change>"` returns a packet instead. Agents cannot approve.

Approval 2 is each work order's pull request, once it has passed Verify and Review: read it on the work order's page (open the work order from the Floor), then publish it (below), send it back with `send-back`, or take it off the line with `discard <app>/<n> --reopen-when "<when to look again>"`.

## Watch it

Open **Factory** in the rail. The screen only reads: each thing you can do is a command to copy and run in a terminal.

- **Needs you**, at the top, lists what waits on you in every app, and **Usage limit** under it lists what waits for the Claude plan's limit to reset.
- **Floor** shows one app's work orders by station; pick the app at the top. Open a work order for its page: the station it is at, its pull request once it has one, and its packet.
- **App** shows Shape's result, the app's approval and Setup's checks.
- **Records** shows what each work order cost and the app's scorecard, and **Line and crew** the stations, their models and limits.
- **New app** composes the `factory new` command.

The same is available in the terminal with `status`, `show <app>/<n> --record`, `records <target>` and `scorecard <app…>`. The demo (`npm run dev demo factory`) shows apps in every state.

## Opt in to publishing

Nothing leaves your computer until you turn publishing on for an app, and even then the factory never publishes by itself: every push is a command you run. Publishing pushes `factory/*` branches to the app's own repository with your `gh` login and opens draft pull requests; you merge. The `--account` login must be gh's active account when it publishes (`gh auth switch --user <login>`); Foreman refuses rather than use another one.

```
foreman factory publishing on acme --repo acme-owner/acme --account acme-owner
foreman factory publish acme/1 --dry-run
foreman factory publish acme/1 --plan <hash>
```

The dry run prints the plan and its hash and pushes nothing. `publish --plan` is refused while a station of that app is running ("A station is running for <app>; publish when it finishes."), because the next work order may be writing the folder; it reads only Foreman's copy of the history, by the exact commit, never the folder. `--plan <hash>` publishes exactly that plan, and refuses if the plan has changed since. `--base <branch>` names the branch the pull request targets (`main` by default). The Pull request station never pushes and never opens a pull request, whether publishing is on or off. It builds the plan and its hash, stores them with the evidence, and finishes the work order at "ready to publish": the order shows under Needs you (and as `Needs you:` in `status`) with the dry run to read first, and its page shows both commands to copy. Only `publish --plan <hash>`, which you run (it is admin and refused to the assistant), pushes. It still needs publishing turned on for the app, and the plan's exact hash. A work order whose push you have run stops waiting, and a halt turns publishing off, so run `publishing on` again before publishing afterwards. `publishing off <app>` and `publishing status [<app>]` do the rest, and `ci-receipt <app>/<n>` reads the pull request's checks.

## Halt and resume

`foreman factory halt --reason "Checking the bill"` is the kill switch: every running station stops, nothing new starts, and publishing is switched off for every app. Records and branches are kept. Only you can undo it with `foreman factory unhalt`; what was running runs its station again, and publishing stays off until you turn it on per app.

`foreman factory pause <target>` pauses one app or work order, and `foreman factory resume <target>` starts what is paused, blocked or stopped. A line the Claude plan's usage limit paused resumes when the limit resets.
