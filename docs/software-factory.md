# Using the software factory

The software factory is experimental. It builds an app from a plan, one work order at a time, in a sealed container, and you approve at two points. You work it from the **Factory** screen in the desktop window; each step also has a command, copied from beside its button. The design is in [research/software-factory.md](research/software-factory.md); files and code are in [map.md](map.md). Every command below is `foreman factory <command>`; `foreman factory <command> --help` has the options. A browser and a window showing another computer can't act: they only read. The phone app has no factory screen.

The targets are `web`, `electron` and `api`. Electron is built and tested on Linux, so what only Windows or macOS can show (the installer, signing, auto-update, native modules, Windows paths, tray and GPU behaviour) is listed as not verified in each Verify.

## Turn it on

Press **Set up the software factory** in **Settings → Advanced → Experimental**. It turns Flows on and opens the setup page, which has the four steps below: turn it on, where agents run, the Claude token and the check. The page stays until the check has passed once; after that it opens from **Setup** at the top of the Factory screen. The **Factory** mode is in the rail while Flows is on.

From a terminal: `foreman settings set experimental.flows on`. Until Flows is on every factory command says "The factory is off".

## Check the sealed box

Start Docker, then press **Check now** on the setup page, or run `foreman factory doctor`. It starts a container as a work order would and checks from inside that it is sealed. The first run builds the factory image, which takes minutes. Each result shows as Passed or Failed, with what to do about a failure. Orders do not start until it has passed, so check once after each start of Foreman; the top of the Factory screen says whether it has. The app's git history is not in the box at all (see below), and the doctor proves it: nothing of it is mounted, and a `.GIT/config` and a `GIT~1/config` written into the app folder leave it unchanged.

## Where agents run

Each app has a **runner**: where its agent and its commands run. `docker` is the default and the only sealed one. Set the default for apps with no choice of their own on the setup page, choose one app's beside its name on the **Floor**, or pick it in the **New app** dialog. Leaving Docker asks first, and This computer needs a ticked box listing what agents can reach. See [the decision](decisions.md) for why the other two exist.

| | **docker** (default) | **wsl** | **host** |
|---|---|---|---|
| What the agent's code can reach | Only the app's folder. The internet only through the allowlist proxy. | Only the app's folder (mounted into a dedicated distro `foreman-factory`), not your Windows drives, programs or PATH. **The whole internet, unrestricted.** | **Everything you can reach:** your files, your logins (Claude, git, gh), the network, and Foreman's data folder, where each app's git history lives. |
| Model credential | The subscription token (or API key) stays in the proxy. The container never sees it. | The same token, passed as `CLAUDE_CODE_OAUTH_TOKEN` in the run's environment. **The agent's code can read it**, unlike in Docker. | Your own Claude login on this computer. No `claude setup-token` and no factory key. |
| Memory | Docker Desktop's VM, about 1.5 to 2 GB, plus the containers. | The WSL VM (shared with any other WSL use). | Nothing beyond the work itself. |
| Sealed? | Yes. | Partly: no internet allowlist, and the token is in the agent's environment. | No. The app under test can answer the acceptance judge itself. |
| Switch to it | `foreman factory runner <app> docker` | Once: `foreman factory runner wsl-setup`, then `foreman factory runner <app> wsl` | `foreman factory runner <app> host --i-accept-no-sandbox` |

`foreman factory runner` shows the default and every app's runner; `foreman factory runner <app>` shows one. `--default <runner>` sets the default instead of an app. Only you can set it: an agent can't move its own app out of the box. Each change is a `runner-set` record. A work order that is running keeps its runner until its station ends, and the next station uses the new one. On macOS and Linux `host` means this computer and `wsl` is refused.

`foreman factory doctor [<app>]` checks the runner each app uses, and no station starts until that runner has passed.

- **docker:** as above.
- **host:** `claude` is found and signed in (`claude auth status`), `node`, `npm` and `git` are present and, on Windows, Git for Windows' `sh`. The doctor also installs Foreman's own copy of the acceptance judge's runner into `<data folder>/factory/judge` (`npm ci` at the versions the Docker image pins, then Chromium for Playwright). It does that only here, never during a station, and only once.
- **wsl:** the distro `foreman-factory` exists (an exact name: another distro called `factory` is not it), `/etc/wsl.conf` has automount, interop and appendWindowsPath off, node, claude and the judge runner are at their pinned versions, and the users `factory` and `factory-judge` exist.

### Host

`sh -c` lines run with Git for Windows' `sh` on Windows (and `/bin/sh` elsewhere); nothing runs through a shell otherwise, and `claude` is the real executable. The environment is Foreman's agent base with every `FOREMAN_*` variable (the turn token among them), `GH_TOKEN`, `GITHUB_TOKEN` and `GITLAB_TOKEN` removed, and its PATH keeps only absolute folders (an empty entry would make `sh` look in the app's folder). None of that is a boundary: the agent runs as you. The `foreman` command on its PATH reads its token from Foreman's data folder and, with no turn token, is you at a terminal, so a host agent can approve and publish its own work orders, change any app's runner, set the factory's key and rewrite Foreman's records (the Not sealed label included). `gh`'s and Git's own stored logins still work, so it can push too. It still reads your `~/.claude` settings, hooks and CLAUDE.md. The timeout and abort kill the whole process tree; on Windows a process that leaves the tree (a background job whose parent has exited) is not found and runs until Foreman quits. Memory and pid limits do not apply, `display` is ignored (an Electron app opens a real window on your desktop), and there is no spend or turn meter, since the proxy is what counted: only each run's own turn limit holds. A judged run starts the app as a child process on a free localhost port and runs the judge from Foreman's own copy, with the verdict taken only from the judge's output, as in Docker. Foreman still keeps the app's git directory in its data folder and checks the app's folder before every run, but a host agent can reach that data folder.

### WSL

`foreman factory runner wsl-setup` creates the distro (`wsl --install Ubuntu-24.04 --name foreman-factory --no-launch`), creates the users `factory` and `factory-judge` (uid 1999), writes `/etc/wsl.conf` and restarts the distro before it downloads anything, checks that the distro reaches the internet (if WSL's network has stopped, as it can after sleep or a network change, it says to run `wsl --shutdown`, which stops every distro and Docker Desktop, and then wsl-setup again), installs Node, Claude Code and the judge runner at the versions of the Docker image, and stops the distro. It downloads several hundred megabytes and prints each step (also in `<data folder>/factory/wsl-setup.log`). Each run mounts only the run's folder at `/work/<run id>` with `mount -t drvfs`, runs `wsl.exe -d foreman-factory -u factory --cd /work/<run id> --exec <command>` with no shell, and unmounts when it ends. Every app's run uses the same two users, so runs take turns: one in the distro at a time. Each run has an empty home and `/tmp` of its own, removed after it, and when it ends every process of `factory` and `factory-judge` is killed, not only the run's own. The distro shares one Linux VM (and its kernel and `/mnt/wsl`) with your other distros and Docker Desktop; `factory` can't connect to Docker's sockets there, but it is not a separate machine. A judged run starts the app as `factory` on a free port and runs the judge as `factory-judge` on a read-only mount, reaching the app at `127.0.0.1`. The model token goes in the `WSLENV` environment of the call, never on a command line.

### Docker's memory

To cap Docker Desktop's VM, create `%UserProfile%\.wslconfig` with:

```
[wsl2]
memory=4GB
processors=4
```

then run `wsl --shutdown` and start Docker Desktop again. The same file limits the `foreman-factory` distro, since WSL runs every distro in one VM.

Work on host or WSL says so: the work order's evidence, its pull request body and the Pull request page list **Not sealed** or **Partly sealed** first under "Not verified", and the Factory screens show the runner on the app's page and a tag on each board card.

## Where the history lives

Foreman keeps each app's git history in its own data folder (`factory/git/<app id>.git`, a bare repository), not in the app's folder. The folder holds your files and nothing else: no `.git`, and the factory refuses to run while it holds one, in any case (`.git`, `.GIT`), under its Windows short name (`GIT~1`) or as a file, or while it holds a link (a symlink or a junction, which could point at a network share). Docker Desktop on Windows and macOS has a case-insensitive disk, so a box could otherwise reach a `.git` in the folder through another name; that is why the history is kept out of reach. The app's code is published from Foreman's own copy (a mirror in the same data folder) as `factory/*` branches. To work in the folder with your own git, clone the `factory/*` branch from your GitHub repository into a folder of your own instead of running `git init` in the app's folder. An app made by an earlier Foreman has its `.git` moved out of the folder once, the next time Foreman starts, before any work runs.

## Set the subscription token

The factory uses your Claude subscription. On the setup page, press **Run setup-token**, copy the token it prints, paste it into the field and press **Save token**. It goes to the proxy and is never shown again. **Use an API key instead** takes a key with a monthly cap, and **Remove** clears either.

Or from a terminal:

```
claude setup-token | foreman factory key set --stdin
```

`foreman factory key status` shows which credential is set, and `key clear` removes it. An API key is the alternative: `printf %s "$KEY" | foreman factory key set --api --cap 50 --stdin`, where `--cap` is the most it may spend in a UTC month, in US dollars.

## Start an app from a plan

Put your plan in a text file. Press **New app** on the Floor, choose a missing or empty folder and the plan, check the plan's first lines, pick the kind of app and the model-call budget, and press **Start Shape**.

Or from a terminal:

```
foreman factory new ./acme --plan acme-plan.md --target web
```

`--target` is `web`, `electron`, `api` or `auto` (the default is `web`). `--limit <usd>` caps spending in API-key mode and `--turns <n>` caps model calls in subscription mode. The plan is read as data and never changed. `foreman factory status` lists apps and what needs you; `foreman factory wait <app>` returns when something does.

## Answer Shape

Shape turns the plan into four files and asks questions, each with a recommended answer. The open questions are on the **App** tab, beside Shape's four files, each with why it is asked. The recommended answer is picked for each; choose **Another answer** to type your own, then press **Send answers** at the bottom. Or answer in a terminal:

```
foreman factory answer acme --accept-recommended
foreman factory answer acme --accept-recommended --set Q2="Postgres, not SQLite"
foreman factory answer acme --file answers.json
```

`--set` wins over the other two.

## Approve

Approval 1 is a packet: the app's, once (its work orders and their order, the target, your answers and the budget), and then each work order's (its scenarios), before any test or code is written for it.

On the app's page (the **App** tab) or the work order's page, read the packet, then press **Approve** in the bar at the bottom. It shows the packet's hash and asks once more. If the packet changed since you read it, nothing is approved and you are shown the new one. **Send back** takes a note saying what should change.

Or print what you approve in a terminal, then approve exactly that:

```
foreman factory show acme --packet
foreman factory approve acme --packet <hash>
```

The hash is 12 characters or more. If the packet changed since you read it, nothing is approved. For a work order use `<app>/<n>`, for example `acme/2`. `foreman factory send-back acme/2 --note "<what should change>"` returns a packet instead. Agents cannot approve.

Approval 2 is each work order's pull request, once it has passed Verify and Review: read it on the work order's page (open the work order from the Floor), then publish it (below), **Send back**, or **Take it off the line** (which asks when to look again). The commands are `send-back` and `discard <app>/<n> --reopen-when "<when to look again>"`.

## Watch it

Open **Factory** in the rail.

- **Needs you**, at the top, lists what waits on you in every app, and **Usage limit** under it lists what waits for the Claude plan's limit to reset.
- **Floor** shows one app's work orders by station; pick the app at the top. **New work order** adds one. Each card's menu has **Pause**, **Resume** (both at once, with Undo), **Raise budget** and **Take it off the line**. Open a work order for its page: the station it is at, its pull request once it has one, and its packet.
- **App** shows Shape's result, the app's approval and Setup's checks.
- **Records** shows what each work order cost and the app's scorecard, and **Line and crew** the stations, their models and limits.
- **New app** on the Floor starts another from a plan.

The same is available in the terminal with `status`, `show <app>/<n> --record`, `records <target>` and `scorecard <app…>`. The demo (`npm run dev demo factory`) shows apps in every state.

## Opt in to publishing

Nothing leaves your computer until you turn publishing on for an app, and even then the factory never publishes by itself: you press each push, or run it. Publishing pushes `factory/*` branches to the app's own repository with your `gh` login and opens draft pull requests; you merge. The `--account` login must be gh's active account when it publishes (`gh auth switch --user <login>`); Foreman refuses rather than use another one.

On the work order's page, **Turn on publishing** asks for the repository and account. It can create a new private repository and push Setup's first commit to it as `main`, so the pull request has something to target, and it offers to switch gh's active account. Both ask first. The page then shows the dry run: repository, branch, commit, title, body and files. **Push and open draft PR** asks once more and pushes exactly that plan. Afterwards, **Check GitHub checks** reads them.

Or from a terminal:

```
foreman factory publishing on acme --repo acme-owner/acme --account acme-owner
foreman factory publish acme/1 --dry-run
foreman factory publish acme/1 --plan <hash>
```

The dry run prints the plan and its hash and pushes nothing. `publish --plan` is refused while a station of that app is running ("A station is running for <app>; publish when it finishes."), because the next work order may be writing the folder; it reads only Foreman's copy of the history, by the exact commit, never the folder. `--plan <hash>` publishes exactly that plan, and refuses if the plan has changed since. `--base <branch>` names the branch the pull request targets (`main` by default). The Pull request station never pushes and never opens a pull request, whether publishing is on or off. It builds the plan and its hash, stores them with the evidence, and finishes the work order at "ready to publish": the order shows under Needs you (and as `Needs you:` in `status`) with the dry run to read first, and its page shows the dry run and the Push button. Only your push pushes: the button, or `publish --plan <hash>` (admin tier, refused to the assistant). It still needs publishing turned on for the app, and the plan's exact hash. A work order whose push you have run stops waiting, and a halt turns publishing off, so run `publishing on` again before publishing afterwards. `publishing off <app>` and `publishing status [<app>]` do the rest, and `ci-receipt <app>/<n>` reads the pull request's checks.

## Adopt a repository

The factory can also work on a repository you already have. It copies one branch into its own data folder: nothing of your working folder (uncommitted files, `.env`, stashes, hooks, git config) comes across. The design is in [docs/research/software-factory-adopt.md](research/software-factory-adopt.md).

This needs the host runner, which is not sealed (see [Where agents run](#where-agents-run)): the agent and the repository's own code run as you, and could push, open or merge pull requests as you. Install [gitleaks](https://github.com/gitleaks/gitleaks) if the repository has a `.gitleaks.toml`, so its own allowlist is used.

On the Factory screen, **New app** offers **Existing repository**; the App tab then has the profile to edit and confirm (it warns when the text leaves one of the repository's guard files changeable), the Baseline with **Set aside…**, and the request. The commands below do the same.

1. `foreman factory adopt <name> --repo <owner/name>` (or `--from <folder>`). It refuses links, submodules and anything that looks like a secret, naming the files; `--not-secret <fingerprints>` exempts findings that are test fixtures.
2. `foreman factory profile <name>` shows the profile, read from `.foreman/factory.toml` on the base branch or proposed for you. Commit that file to the repository yourself, or pass your own with `--file`. Confirm it with `--confirm <hash>`.
3. `foreman factory runner <name> host --i-accept-no-sandbox`, then the Baseline runs: the install, the checks and the whole test suite on the base branch. Main has to be green. A test that is red there can be set aside with `foreman factory quarantine <name> <test> --reopen-when <text>`; every pull request lists it.
4. `foreman factory request <name> --file <file>` asks for a change. Approve the request, then the shaped work orders, as for a new app.
5. Each work order writes its spec, commits acceptance tests to the repository's test folder, builds, verifies (with hidden variations of those tests, the profile's checks and the tests that import the change) and reviews.
6. `foreman factory publishing on <name> --repo <owner/name> --account <login>`, then `foreman factory publish <name>/<n> --dry-run`, read it, and publish with `--plan <hash>`. Nothing else pushes. The pull request is a draft in the repository's own template; mark it ready on GitHub to run CI, and merge it yourself.

If the base branch moves where the change is, or conflicts with it, the publish is held until the order is refreshed and verified again. A change main doesn't touch is published as it is, and CI checks the merge.

## Halt and resume

**Halt** at the top of the Factory screen, or `foreman factory halt --reason "Checking the bill"`, is the kill switch. It asks for a reason: every running station stops, nothing new starts, and publishing is switched off for every app. Records and branches are kept. Only you can undo it, with **Unhalt** there or `foreman factory unhalt`; what was running runs its station again, and publishing stays off until you turn it on per app.

**Pause** and **Resume** are in each card's menu and the app's. `foreman factory pause <target>` pauses one app or work order, and `foreman factory resume <target>` starts what is paused, blocked or stopped. A line the Claude plan's usage limit paused resumes when the limit resets.
