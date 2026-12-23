# Using the software factory

The software factory is experimental. It builds an app from a plan, one work order at a time, in a sealed container, and you approve at two points. The design is in [research/software-factory.md](research/software-factory.md); files and code are in [map.md](map.md). Every command below is `foreman factory <command>`; `foreman factory <command> --help` has the options.

The targets are `web`, `electron` and `api`. Electron is built and tested on Linux, so what only Windows or macOS can show (the installer, signing, auto-update, native modules, Windows paths, tray and GPU behaviour) is listed as not verified in each Verify.

## Turn it on

Turn on **Settings → Advanced → Experimental → Flows**, or run `foreman settings set experimental.flows on`. Until then every factory command says "The factory is off". The **Factory** mode then appears in the rail.

## Check the sealed box

Start Docker, then run `foreman factory doctor`. It starts a container as a work order would and checks from inside that it is sealed. The first run builds the factory image, which takes minutes. Orders do not start until it has passed, so run it once after each start of Foreman.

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

Shape turns the plan into four files and asks questions, each with a recommended answer. Read the questions on the app's page in the Factory screen, then answer:

```
foreman factory answer acme --accept-recommended
foreman factory answer acme --accept-recommended --set Q2="Postgres, not SQLite"
foreman factory answer acme --file answers.json
```

`--set` wins over the other two.

## Approve

Approval 1 is the app, and approval 2 is each work order's pull request. Print what you approve, then approve exactly that:

```
foreman factory show acme --packet
foreman factory approve acme --packet <hash>
```

The hash is 12 characters or more. If the packet changed since you read it, nothing is approved. For a work order use `<app>/<n>`, for example `acme/2`. `foreman factory send-back` returns a packet instead. Agents cannot approve.

## Watch it

Open **Factory** in the rail: the board shows every app and what needs you, a work order's page shows its packet and the station it is at, and Records shows what each one cost. The same is available in the terminal with `status`, `show <app>/<n> --record`, `records <target>` and `scorecard <app…>`. The demo (`npm run dev demo factory`) shows apps in every state.

## Opt in to publishing

Nothing leaves your computer until you turn publishing on for an app. It pushes `factory/*` branches to the app's own repository with your `gh` login and opens draft pull requests; you merge.

```
foreman factory publishing on acme --repo acme-owner/acme --account acme-owner
foreman factory publish acme/1 --dry-run
foreman factory publish acme/1 --plan <hash>
```

The dry run prints the plan and its hash and pushes nothing. `--plan <hash>` publishes exactly that plan. `publishing off <app>` and `publishing status [<app>]` do the rest.

## Halt and resume

`foreman factory halt --reason "Checking the bill"` is the kill switch: every running station stops, nothing new starts, and publishing is switched off for every app. Records and branches are kept. Only you can undo it with `foreman factory unhalt`; what was running runs its station again, and publishing stays off until you turn it on per app.

`foreman factory pause <target>` pauses one app or work order, and `foreman factory resume <target>` starts what is paused, blocked or stopped. A line the Claude plan's usage limit paused resumes when the limit resets.
