# Decisions

Choices about Foreman's direction that a later change could undo without knowing why they were made. Newest first. The pull request that added an entry is one `git log -- docs/decisions.md` away.

This is one file with a high bar, not a record per feature: Foreman has one maintainer, records for routine work would mostly repeat their pull requests, and every file an agent reads costs context. Revisit that when several regular contributors weren't there when the choices were made.

## When to add an entry

Add one only when all three hold:

- A real alternative was considered and turned down.
- Someone could later reverse the choice without knowing why it was made.
- The reasoning has no better home. Behaviour belongs in the doc that describes it (`AGENTS.md`, `docs/design-system.md`, `docs/maintenance.md` and the other guides), and if it fits there it goes there.

Typical entries: a persisted format or migration strategy, a security or consent boundary, a platform or dependency choice, removing or hiding a feature, changing a default people rely on (security, data or workflow, not a size or a colour), a rule about how work is done.

Not entries: bug fixes, ordinary features, refactors, dependency bumps, UI polish. For those the pull request is the record.

## How to write one

A heading with the date and the decision as a statement, then four short paragraphs. Keep it under about 150 words: this file is read for orientation, not for the whole story, which stays in the PR.

```markdown
## YYYY-MM-DD: <The decision, as a statement>

**Decision.** What was chosen, in one or two sentences.

**Why.** The problem, and what made this the better option.

**Turned down.** The alternatives, each with the reason.

**Revisit when.** The change in circumstances that would reopen it.
```

Don't delete or rewrite an entry that no longer holds. Add a new entry, and put `**Superseded** by <new entry's heading>.` as the old entry's first line.

## 2026-12-25: The factory works on existing repositories, cloned into its data folder, described by a committed `.foreman/factory.toml`

**Decision.** An adopted repository is a factory app with a `source`, on lines of its own (`repo`, `repo-order`). Foreman fetches git objects into its data folder; the profile is read from the base branch's objects and confirmed by hash. New apps from a plan are unchanged.

**Why.** Every station assumed an empty folder and a built-in starter. A profile read from the working folder could be rewritten by the agent it constrains.

**Turned down.** Working in the owner's checkout (untracked secrets and hooks would come along); a separate kind of object (every view and record would fork); adding stations to the existing lines (their events would fold differently). See [the plan](research/software-factory-adopt.md).

## 2026-12-25: The Factory screen acts; the CLI is an alternative

**Decision.** Every factory action is a button in the desktop window, run by the same handler `foreman factory` runs, with the command still beside it. This supersedes the read-only rule (D38 in research/software-factory-impl-2.md). Only the desktop window of the computer running the factory may act: the methods are window scope, so the phone, a browser and a window viewing another computer are refused. It asks first for Approve (with the packet hash), Publish (repo, branch, commit), turning publishing on, running on this computer (a ticked list of what agents can reach), saving or removing the token, Halt, Unhalt, Discard and creating a repository.

**Why.** The owner wants to work the factory from the screen, not a terminal.

**Turned down.** Keeping the screens read only. Acting from the phone or a browser: an approval there is not the owner at their computer. A second code path for the buttons, which could skip a check.

**Revisit when.** The owner wants to approve from the phone.

## 2026-12-24: The owner may run an app's factory work on WSL or directly on the host; Docker stays the default

**Narrows** 2026-12-23 (repository code only in a sealed container): an app may choose another runner, one by one.

**Decision.** Each app has a runner (`foreman factory runner`), with a factory-wide default that starts as docker. `wsl` runs the work in a dedicated distro (`foreman-factory`) that sees only the work folder, with unrestricted internet and the model token in the agent's environment. `host` runs it on the owner's computer, as the owner, with their own Claude login. Setting a runner is admin tier and never an agent's; host needs `--i-accept-no-sandbox`. Work done outside the box says "Not sealed" or "Partly sealed" first in its evidence, its pull request and its pages. On host that label is the only protection, and only as good as the records: the agent runs as the owner, so the `foreman` command it can run (which reads its token from the data folder) is the owner at a terminal and can approve, publish, change runners and rewrite the records, and `gh`'s and Git's stored logins work. That can't be closed while the agent is the owner's own process; host is for apps and plans the owner trusts.

**Why.** Docker Desktop's VM costs about 1.5 to 2 GB of RAM, and the owner wants their normal Claude login without `claude setup-token`. They accept that the host is not sealed.

**Turned down.** Removing Docker, or making host the default: the box is the only runner that keeps credentials out of the agent's reach. Passing the owner's `gh` or git tokens to host runs in the environment (their stored logins can't be withheld). Running WSL runs side by side: every app's run is the same Linux user, so they take turns.

**Revisit when.** The owner never uses docker, or a run on host or WSL hurts them (then drop it, or default to docker only for unfamiliar plans).

## 2026-12-23: The software factory runs repository code only in a sealed container; the model credential stays in a proxy, and only Foreman's own process publishes

**Narrows** 2026-11-17 (an AI employee has what a workspace's agent has, and no limits) for factory work orders only. **Narrowed by** 2026-12-24 (an app may run on WSL or the host).

**Decision.** A factory work order's steps run in a container with no host mounts but the app's folder (which holds no `.git`: the app's history is in Foreman's data folder, out of any container's reach, because a case-insensitive disk lets `.GIT` or `GIT~1` reach a mounted `.git`), no Docker socket, no Foreman pipe and an internal network. Its only way out is an egress proxy that allows listed hosts, holds the model credential (the owner's Claude subscription token by default, or an API key) and keeps a hard token budget. Publishing pushes the verified commit to the app's own repository with the owner's GitHub login, from Foreman's process, never the container's, as a draft PR. Foreman never merges. For now the owner runs every push: the Pull request station only stores the plan and its hash, and `foreman factory publish <order> --plan <hash>` is what pushes.

**Why.** The factory runs code an agent wrote, unattended. With tokens taken out of the environment, `gh` still used the keyring and git the credential manager, so only a boundary the agent's code can't cross keeps credentials out of reach.

**Turned down.** Running on the host like a workspace's agent. A fork-only GitHub account: it can't merge upstream, but the owner chose their own repository and login. A capped API key as the only credential: the owner uses a subscription.

**Revisit when.** Docker isn't available on most people's machines, or the owner wants GitHub itself to stop a merge (then a separate account).

## 2026-12-23: An AI employee's memory is tidied once a night from the person's own words, opt-in per organization

**Reopens** the "Do not build E" of `docs/ai-memory.md` §4, for AI employees only.

**Decision.** With an organization's switch on (off by default), once a night after 03:00 and on Tidy now, each employee's MEMORY.md gets one request with no tools that reads only what the person told it (gate and send-back notes, answers, final-check notes, channel messages) and its replies, never tool output. Code checks the draft (at most 6 new lines, a quarter removed, 80 lines, each line naming its source, nothing retired in 14 days re-added unless the person asked) and the memory service commits it with `Foreman-Tidy-Up`; Undo is a commit too. Off in privacy mode.

**Why.** People correct an employee at a gate and the next plan repeats the mistake. E's objections were a call per turn, untrusted tool output and privacy mode; nightly, the person's words only, code-checked and opt-in answers each.

**Turned down.** Extraction per turn; reading run transcripts; letting the model write MEMORY.md directly; on by default before an eval beats memory-off.

**Revisit when.** The eval (`evals/`) shows tidied memory doesn't beat memory-off, or it does and the default can go on.

## 2026-12-21: The rail shows one space, headed by a switcher; an organization no longer borrows a repository's icon

**Supersedes** 2026-12-01 (the list's title as the space switcher) and the part of 2026-12-14 that kept the other spaces as tiles on the rail.

**Decision.** The rail holds the space shown alone: a card whose head is a button with its face and name (and ⇅) that opens every space, with what waits in each, then Add to Foreman and Manage spaces…. What waits in the other spaces is a count on that button. The list's title is now the repository (or All, Team, Channels) shown, with no switcher. The title is the list's top row and is also the window's title bar (with Group by, Find, the phone and Hide), and on Windows the rail starts at the top of the window; only macOS keeps a strip over the rail, for the window's buttons. An organization's face is its own icon (Settings → Spaces) or its initial; it no longer takes the icon of a repository of the same name.

**Why.** An organization called foreman and its repository foreman were pixel-identical (same icon, same tile shape, same row), so people could not tell a space from the repositories in it. Of 16 mocks the person picked the one where the organization is a block of its own at the top of the rail, with a menu.

**Turned down.** Org tabs in the title bar, a lobby page with a back arrow, spines, faces, round-versus-square shapes, a window per organization (also as a setting), an Organizations page as the first way in (Manage spaces… stays in Settings), a switcher in the status bar.

**Revisit when.** People keep several organizations in view at once and the extra click to switch costs them, or an organization without an icon reads too much like a repository.

## 2026-12-18: Home is spaces on top and lanes below; channels stand for teams

**Decision.** Home has a Space row (Everything, Personal, each organization), links under it to the repositories and channels of what it shows, and below them one lane per repository (or, with Lanes by Channel, per channel), busiest first. A lane's tiles are what waits on the person, answered on the tile where the card is the chat's or the Team page's own; what runs and what is quiet follow. A channel stands for a team: the organization's own and one per project. Choosing a space on the rail narrows Home to it.

**Why.** One list of everything made the person scan for the space and repository a row belonged to, and no lane told them where the work was piling up. A separate team concept would have been a third grouping beside repositories and spaces; the channels already hold the people and what they wait on, and each item lands in exactly one lane in either grouping, so the counts agree with the rail.

**Turned down.** A separate team concept (a third grouping to keep in step). A fold per lane with a nested link (two targets on one heading). Horizontal-only rows at narrow widths (tiles hidden sideways at 200% zoom): they stack under about 720 px of the lanes' own width.

**Revisit when.** Projects are rarely used, so channels seldom hold a team, or lanes by channel is never chosen.

## 2026-12-14: The rail holds spaces and repositories in the active space's card, with a one-button toggle to show names

**Supersedes** 2026-12-01 (the space's card holds Inbox and Work modes) and 2026-11-18 (the Inbox and Work rail modes).

**Decision.** Inbox and Work are removed as separate rail modes. Inside the active space's card (`ui/Card`), Personal shows All and its repositories as square tiles, each with its name under it like a space (up to five, then `+N` / `Less`; added 2026-12-14 after the rectangles looked uneven under the square spaces). No tile uses the system tooltip, which opened under the pointer over the next tile: hovering a tile whose name is cut shows the whole name beside it after 600ms (`ui/HoverCard`), while an organization puts Team and Channels first, then a divider, then All and its repositories. A single `»` / `«` button at the rail's foot (and `Ctrl/⌘+Shift+\`) widens the rail in place from 70px to 212px to show full names and status lines, remembered across spaces; under 1100px wide it falls back to tiles and disables the toggle. Clicking a space restores what was last picked in it (All the first time). What waits on you moves to counts on tiles, status lines in names, a Needs you section at the top of the list, and the "elsewhere" links at its foot.

**Why.** Inbox and Work were rarely used as separate modes, and returning repositories directly to the rail under the active space makes filtering to a repository one click while keeping the compact 70px default and offering full names on demand.

**Turned down.** A peek drawer over the list (2026-11-06 already rejected overlays over the list), merging the rail and list into one 360px tree (changes interaction model between tiles and names), and drag-only resizing (hard to discover).

**Revisit when.** People want to drag the rail edge in addition to the toggle button, or want repository filtering in Team/Channels.

## 2026-12-11: The hub signs in any GitHub account, once a day, and Foreman has no account of its own

**Decision.** The hub (`app.foremanapp.dev`, a Cloudflare Worker kept in its own repository) lists a GitHub account's computers and signs a browser or phone in to one. Who may sign in is explicit: the ids in `ALLOWED_GITHUB_IDS`, or anyone with `OPEN_TO_ANYONE=true`; with neither, nobody. The hub's sign-in lasts a day. A computer signs in with GitHub's device flow from Settings → Remote access (or `foreman connect`), is registered under that account, and takes tickets for that account only. Foreman has no account, password or other provider, and it is not sold. The design is `docs/connect.md`.

**Why.** The people who run coding agents have GitHub, so a GitHub id is an identity nobody has to make or remember, and the hub stores nothing about a person but that id and a login. A computer that pins its owner stops one account reaching another's, which a hub shared by several accounts would otherwise allow (one key signs for all of them, and an address is public). A day is long enough to be tolerable and short enough that a lost browser's hub session doesn't linger; an approved device stays approved at the computer, so the next day is sign in, then straight in.

**Turned down.** A Foreman account or Google, Apple and email sign-in (issue #304: nobody needs them yet, and each adds recovery, abuse and a vendor). A sign-in service such as Clerk or WorkOS (a vendor holding the user base, for features nobody asked for). A hub that mints sessions instead of tickets (a hub breach would open every computer). Opening the hub when no allow-list is set (a half-configured hub would let the world create tunnels on its owner's account).

**Revisit when.** People without a GitHub account want in; it is sold; passkeys, SSO or recovery are wanted.

**Supersedes** 2026-12-07 below, which kept the hub to its owner.

## 2026-12-07: A self-hosted hub signs the owner in to their computers from anywhere

**Superseded** in part by 2026-12-11: the hub is no longer limited to its owner, and signing in is once a day. Its tickets, approval and pinned key stand.

**Decision.** The owner may host a small hub (a Cloudflare Worker, in its own repository) at an address of their own. They sign in to it with GitHub, see their computers and open one; the hub signs a one-time ticket, and the computer, which holds the hub's public key, turns it into the same device session pairing gives. The hub is not in the data path and holds no credential for a computer. The design is `docs/connect.md`.

**Why.** Reaching a computer from outside its network took a Tailscale setup and a QR code per device. The owner wants to open Foreman from any browser, tied to one sign-in, and has the domain and Cloudflare account to host it. Keeping the ticket one-use and the sign-in on the computer means a compromised hub can open a sign-in prompt, not a session.

**Turned down.** A Foreman-run service for everyone (cost, abuse handling and an account system for what is one person's use). A relay that carries the traffic (its bandwidth and uptime in every call, and the tunnel does it for free). Sessions minted by the hub (a hub breach would mean control of every computer). Clerk or another sign-in service (one user).

**Revisit when.** Someone other than the owner needs it, or push alerts need a service of their own.

**Supersedes** the hosted-relay half of 2026-11-25 (below) and `docs/server.md` §9's "any Foreman account", for the owner's own hub only; Foreman still runs no hosted service and has no account.

## 2026-12-07: Labels only mark a workspace, and are made and kept from a right-click in the sidebar

**Decision.** A label is an icon and a word a person puts on a workspace to find it again, and it never does anything: no label changes what Foreman does, sorts, notifies, archives or sends to an agent. There is one list for all of Foreman, kept on this computer (`state.json`, not Settings), starting with Important and Someday; a workspace holds the ids of its labels. They show in the sidebar and nowhere else: on a row (two at most, then +N; the hover card lists them all), as Work's third Group by (a workspace with two labels is in both groups), and as the Labels list at the foot of Work, where one narrows Work to it. The CLI, agents, MCP tools, the phone and Home never see them. Making, renaming, re-iconing, ordering and deleting are all a right-click (the workspace's menu, a label, the Labels heading); there is no Settings page. Deleting one asks first and takes it off every workspace, archived ones included; archived workspaces keep theirs. The workspace's menu became three one-line submenus (Labels, Status, Save for later) that show what is set, so it stays short however many labels there are.

**Why.** The person wanted a way to tell workspaces apart that costs nothing to ignore. A first design gave each label a job (Important replacing Pin, Bug set from an issue, Blocked leaving the needs-you count); they asked for none of that, and a mark that does something is a setting in disguise.

**Turned down.** Labels that do something. A colour per label (the four hues each already mean a state, and a hue per label needs Tag tones and a contrast test each). Settings → Labels (hidden from where they are used otherwise). Labels in the CLI or for agents. Labels on Home, the board or tiles. Important replacing Pin, and Someday replacing Save for later → No date: both pairs stay, as a mark and as an action. A per-space list. The Menu's submenus as a new component: they are `MenuItem`'s `submenu` prop.

**Revisit when.** People want a label to do one thing (then add that behaviour to that label, one at a time), or want them on Home.

**Changed 2026-12-13: the phone app shows and sets labels.** The person asked for the phone to rename, pin, label and archive a workspace as the desktop does (mock 7 in `foreman/mocks/android-parity`). The native app now shows up to two of a workspace's labels on its row and turns them on and off from the workspace's actions; it reads them from the snapshot it already had (`labels`, `Workspace.labels`) and sets them with `updateWorkspace`, an operate call the phone already held. Making, renaming, re-iconing and deleting a label stay a right-click on the computer (`saveLabel` is admin). Everything else above stands: a label still does nothing, and the CLI, agents, MCP tools and Home still don't see them.

**Changed 2026-12-21: top filter chip bar, Popover manager and compact row marks.** The bottom Labels list was buried below empty repositories and hid creating, renaming, re-iconing, reordering and deleting behind right-click menus, while bordered label pills crowded workspace rows and collided with hover shortcuts. Of five mocks (`foreman/mocks/labels-manage`), the person picked 02: a compact `ChipButton` filter bar under **New workspace** (showing used labels and the active filter, plus a **Labels** trigger opening an inline `Popover` manager with a 4×4 icon grid, inline add/edit, continuous up/down reorder and delete) and compact icon-only `Tag` marks on workspace rows (full named tags remain in the `HoverCard`, and row marks hide on hover alongside the diff count). Labels remain sidebar-only and still change nothing Foreman does.

## 2026-12-01: The space shown holds its modes on the rail, and its name heads the list as the switcher

**Decision.** On the rail, the space shown opens into a card (`ui/Card`) round its tile and its modes (Inbox, Work, Team, Channels); the other spaces stay tiles. The list's title is the space's name with ▾, a menu of every space (what it is, what waits in it), Add to Foreman and Manage spaces.

**Why.** With foreman selected, only a heavier outline on its tile said which space was shown: tiles and modes were the same shape, a picture icon hid the outline, and with the list hidden nothing else said it. Of ten mocks the person picked this one (09: 02 + 05).

**Turned down.** A filled tile and edge pill (needs a `CardButton` variant), a colour per space (a tone variant and a contrast test per hue), spaces on a strip of their own (+56px), only the current space on the rail (two clicks to switch), a banner atop the list (list height), the space in the workspace header's title.

**Revisit when.** People with many organizations find the tiles jump when the card moves between them.

## 2026-11-30: Every command is in the native menu bar, on macOS and Windows alike

**Decision.** The menu bar lists every app command with its shortcut, built from the same table as the keys, with Settings… in the macOS app menu and in File on Windows. Items that don't apply are disabled, not hidden, and the bar stays visible on Windows. Every existing shortcut is kept, and Home no longer prints a line of them.

**Why.** A review against Apple's guidelines found the menu bar held only Edit, View, Window and Help roles. None of the 55 commands could be found from it, and a Mac user had no Settings… where they look for it. Of two mocks the person picked full menus.

**Turned down.** A lean menu of the dozen daily commands, with 29 shortcuts dropped to the palette (fewer keys to learn, but commands still hidden). Hiding the bar on Windows until Alt.

**Revisit when.** Commands become per-window or per-pane enough that one menu can't say what applies.

## 2026-11-30: Settings is one page per category and reopens where it was left

**Decision.** The Settings menu lists about eleven categories, each one scrolling page of grouped rows with headings; search and links land on a row. Settings reopens on the last page used, and only a first open shows Quick. The rail's foot is Automations, the Assistant and the gear, pinned. The palette, keyboard shortcuts, Report a problem and the tour sit under the gear, in the Quick popover.

**Why.** About 139 settings were spread over about 72 pages, three levels deep, with names repeated. Opening on Quick every time sent people back to where they had been. At 200% zoom, the rail's seven tools scrolled out of sight with Settings among them.

**Turned down.** A two-level tree of 25 pages (still a long menu). A "Last time" link on Quick. A ⋯ menu at the rail's foot (four controls, and help still beside Settings).

**Revisit when.** A category's page grows long enough that people scroll past what they came for.

## 2026-11-27: The whole suite runs only in CI, in four parts, and neither a PR nor a release runs it locally

**Decision.** CI splits the suite across four Windows jobs behind the one **Tests and build** check. Before a PR an agent runs `typecheck`, `build` and only its branch's own test files; the whole suite runs locally only when the user asks. A release reads the latest Nightly, and CI tests the bump PR.

**Why.** A PR paid for the 15-17 minute suite twice, locally and in CI. With few users, moving faster is worth a failure found by CI after the push. This narrows the 2026-11-21 entry.

**Turned down.** `test:changed` before a PR (most PRs touch `en.ts`, which 417 test files import). Only affected tests in CI (nothing runs after a merge). The PR suite on Linux, for now (Windows-only bugs would reach `main`). A per-file time limit that fails CI.

**Revisit when.** A regression reaches `main` that a local run would have caught, or Foreman has many more users.

## 2026-11-25: The socket protocol is a range both sides state, and the app's versions are its own

**Decision.** Server and client each speak a range of protocols (`src/shared/protocol.ts`) and talk in the highest both speak. The native app has its own version numbers (1.0.0 on), unrelated to the desktop's; the protocol alone decides whether they can work together. What the app calls and reads is pinned in `src/shared/phoneContract.ts`, so a change to it fails the typecheck.

**Why.** The desktop releases once or twice a day and the app through store review. An exact protocol match would cut off every phone at each bump until its update ships; most desktop releases don't touch the phone contract at all.

**Turned down.** Matching the app's version to the desktop's (the store can't keep pace, and equal numbers don't mean compatible). The exact protocol match (fine while the desktop served the phone's code, not for a store app).

**Revisit when.** The app needs features a desktop can lack within one protocol often enough to want a capability list in the welcome.

## 2026-11-25: The phone gets a native app in mobile/, built with Expo, alongside the web app

**Superseded** in part by 2026-12-07: its "hosted relay, for now" no longer holds for the owner's own hub.

**Decision.** A React Native (Expo) app for iOS and Android lives in `mobile/`, with its own `package.json`, in this repository. It controls Foreman on the user's computers over the existing pairing and `/api/ws` socket, imports the API types from `src/shared` (types only), and carries its whole interface in the binary. It gets data, never code, from a computer. The web app in `resources/mobile/` stays.

**Why.** Answering from the lock screen, widgets, the share sheet, one inbox across several computers and reliable alerts need a native app. The same repository keeps the app and the API it calls changing together.

**Turned down.** Wrapping the web app in a web view (App Review's minimum-functionality risk, none of the native features). Loading the interface from the paired computer (any paired computer could serve code holding every computer's credential). A separate repository (the API would drift). A hosted relay, for now.

**Revisit when.** The relay or push service is designed, or the app needs its interface to change faster than store releases allow.

## 2026-11-24: Release notes are ordered by what the reader has to do, one bullet per effect, and releases stay small

**Decision.** A release's sections go in this order: **Before you update**, **Security**, **Fixed**, **Added**, **Changed**, then **Development**, which stays in `CHANGELOG.md` and out of **What's new**. Each bullet is one effect. A change to how something worked says before, now and what to do. Foreman keeps releasing once or twice a day.

**Why.** Sorted by type, a permissions fix sat under **Fixed** and one PR became one long bullet. Anything a user had to act on had no place to stand out.

**Turned down.** Keep a Changelog's order by type: it doesn't show what to act on. Batching releases weekly so each says more: fixes would reach users days later.

**Revisit when.** Releases carry so many notes that **What's new** needs a summary at the top.

## 2026-11-22: Foreman sends its own traces only to a Langfuse project the person at that computer picks

**Decision.** Foreman can send each turn (model calls, tokens, cost, tool calls) and its stalls and errors to Langfuse over OpenTelemetry. It is off by default, ships no keys, and only the computer's own window can choose the destination (`window` scope); it lives outside Settings, so backup, export, import and a repository's `.foreman/settings.toml` never turn it on.

**Why.** The person wanted to see where time and tokens go across their computers, and Langfuse covers turns and events. The local evidence in telemetry.md stays as it was.

**Turned down.** Grafana or Sentry first (no native crashes seen; stalls and turns are events Langfuse holds); a built-in endpoint (Foreman has no backend and promises none); following the repository's Langfuse choice for agents (anyone who can commit could redirect a person's data).

**Revisit when.** Native crashes appear that need symbolicated dumps, or metrics over time are needed.

## 2026-11-20: OpenCode runs through its own server, not ACP

**Decision.** Foreman drives OpenCode through `opencode serve` and `@opencode-ai/sdk` (pinned exactly): one password-protected loopback server per turn, with OpenCode's own fork, message deletion, summarize, plan agent, child sessions, steer and session permission rules. The other ACP agents keep the shared ACP adapter.

**Why.** ACP gave OpenCode only what every ACP agent shares, so it lost fork, rollback, compaction, subagents, plan and steering. And OpenCode allows everything by default, so its Ask mode never asked. Its server has all of these, and its free models let every scenario be recorded for real.

**Turned down.** Keeping ACP and calling the SDK for the gaps (two transports for one agent); one server shared across turns (the process environment names the turn); OpenCode's revert for Restore (it restores files too, which are Foreman's).

**Revisit when.** OpenCode's server API changes incompatibly, or ACP gains what OpenCode needs.

## 2026-11-20: The New workspace dialog starts with the repository, as a field with its folder under it

**Decision.** Repository is the first field of the New workspace dialog's settings column: a searchable list of repositories with their folders, and the chosen one's folder under it. The chip in the dialog's header is gone.

**Why.** The chip sat in the header's far corner, styled like a filter, so people didn't see which repository they were creating in. Of five mocks the person picked the field: it reads in the order the form is decided (repository, worktree, base, branch) and always shows the path.

**Turned down.** "New workspace in [repository]" as the title (the path only on hover), the path under the title (grey text is skimmed past), a sentence next to Create (not visible while filling in the form), and a destination strip under the header (repeats the column below it).

**Revisit when.** The settings column gets too tall for common window sizes.

## 2026-11-19: An AI employee's run leaves the person's own Claude Code setup out

**Decision.** An employee's Claude run loads the repository's settings, not the person's hooks, plugins or model; of their user settings it keeps only sign-in (`env`, auth helpers) and their own deny, ask and sandbox limits. Its MCP servers are the repository's approved `.mcp.json` servers (less any Slack or Linear one) and Foreman's; every other MCP configuration is ignored. Hook refusals go on the run's record. This narrows the 2026-11-17 entry's "every MCP server a workspace's agent has" for employees only.

**Why.** A personal hook stalled unattended runs, costing replans nobody saw, and a personal Slack or Linear server posted with no hold or record.

**Turned down.** Dropping only Slack and Linear servers (a hook or plugin still steers the team); dropping `.mcp.json` too (projects need the repository's servers); a per-employee opt-in (a second consent to keep).

**Revisit when.** People want an employee to use a personal server, approved with the employee like any widening.

## 2026-11-19: A plan that changes code ends with the person's check; QA passes or fails

**Decision.** A project plan with any part that changes the repository ends with the person's final check, even when small (a small one goes to it straight from its last part, without Priya's acceptance). A part marked `checks` (QA, a review) finishes with decision pass or fail; a fail is a replan with its findings, and with none left the project goes to the final check with the fail shown.

**Why.** "Small" was Priya's word: a small plan closed done the moment its last part did, so a build with a failing QA report, its pull request already open, closed as done without anyone reading it.

**Turned down.** Deciding the size for her (the size is a judgement); always running her acceptance (one more run for a small change, and the person checks last anyway); reading pass or fail from QA's prose (Foreman doesn't branch on an agent's words).

**Revisit when.** Foreman runs a project's own checks between parts.

## 2026-11-19: In a project, parts that change the repository take turns, and only its publisher publishes

**Decision.** A project's parts that change the repository run one at a time in its workspace; parts that only read it run beside them. Only the part the plan names as publisher pushes or opens the pull request: Foreman refuses it to every other run of the project (its tools, and a Claude Code shell's `git push` or `gh pr create`), and records what the publisher publishes from its shell. "Hand to Priya…" branches the project's own workspace from the person's, which it never works in or archives.

**Why.** All ready parts ran at once in one worktree with shells: one part's tests ran mid-edit of another's, and any part could publish half-done files, unrecorded, so the channel and the acceptance didn't know.

**Turned down.** A workspace per part, merged at the end (merges the agents can't resolve); holding every shell push for the person (the publisher's push is the work); prompts alone (what the parts had).

**Revisit when.** Parts can work on branches of their own that Foreman merges safely.

## 2026-11-19: A plain message in a project channel goes to the program manager

**Decision.** In a project's channel, a message without `@Name` is for Priya: it goes into her running turn, or her message task reads it (one at a time), where she answers in the channel, asks, or replans. Later briefs carry the person's channel messages. `@Name` while that person's part runs goes into its running turn, or waits until it ends.

**Why.** The person used the channel as the place to correct the team ("Stop, I never approved this layout"), and nothing read it; a second run beside the running part edited the same files.

**Turned down.** Notes that wake nobody: the correction is lost. Sending every message to every running employee: several runs acting on one sentence, in one workspace.

**Revisit when.** Employees can be told to stop a running part safely, or a channel needs more than one reader.

## 2026-11-19: Settings opens on Quick, and the rail's gear shows its first six tiles

**Superseded** for where Settings opens by 2026-11-30: Settings is one page per category and reopens where it was left.

**Decision.** Settings › Quick is the first menu entry and where Settings (and Ctrl+,) opens: one ordered list of tiles (`shared/quickTiles.ts`), each a setting drawn with its own page's control. The rail's gear opens a popover of the first six with All settings; the order and which tiles show are chosen on the page and kept in the window's local storage.

**Why.** Settings opened on General › Language, one row on an empty page, and what the person changes most (models, accounts, integrations) was three levels down. Of ten mocks they picked one list shown at two sizes (08).

**Turned down.** Tiles that only link to their category (01); a status page of problems (04); agent and connection cards (06); a sheet beside the rail with search (09, it needs a left-side `ui/Sheet`); tiles that follow the open workspace (10).

**Revisit when.** People want tiles for settings that have no compact control, or want the list to follow them across computers (then it belongs in `Settings`).

## 2026-11-19: A folder without git is added as it is, and its one workspace works in the folder

**Decision.** A folder outside git can be added "without git" (`Repo.plain`). Its one workspace works in the folder itself, with no branch; diff, commits, checkpoints, flows and pull requests are off and say why.

**Why.** Not every folder an agent should work in is a repository, and refusing it made git a requirement for using Foreman at all.

**Turned down.** Running `git init` and a first commit behind the user's back: it changes their folder and its history without being asked (making a repository stays a separate, explicit choice). Copying the folder for each workspace: no way to bring the work back without a diff.

**Revisit when.** Foreman keeps its own snapshots outside git, which would give plain folders checkpoints and a diff.

## 2026-11-19: A branch already checked out is worked on where it is, never checked out twice

**Decision.** Checking out an existing branch that is already checked out opens it where it is: the repository folder, that worktree added as a workspace, or the workspace that already has it.

**Why.** git refuses a second checkout of a branch, so these branches couldn't be opened at all.

**Turned down.** `git worktree add --force`: two checkouts of one branch move each other's HEAD on every commit, so one shows the other's work as reverted changes.

**Revisit when.** git can share a branch between worktrees safely.

## 2026-11-19: New is a split button under the sidebar's top row, and its ▾ opens a list in the middle of the window

**Decision.** The + menu at the end of the sidebar's top row is gone. Under the top row, a full-width split button makes what the mode is about (Inbox and Work a workspace, Team an employee, Channels a project); its ▾, and Ctrl+Shift+N, open the list of everything to make in the middle of the window, the mode's own item first. Home's own New workspace and Import… buttons went with it.

**Why.** The menu opened from a 26 px square into the window's corner, 12 rows mixing making work with setting Foreman up, and typing a letter cycled through five "New…" items. Of 12 mocks the person picked a labelled split button and a centred list that leads with the mode.

**Turned down.** A shorter menu opening rightward, a two-column panel, New in the page header (a workspace page has no room on the right), a per-mode button with no list, a New page in place of the dialog, and a ▾ opening a searchable dropdown under the button.

**Revisit when.** People reach for the list more often than the main half.

## 2026-11-18: Needs you is a ring around a dot, failed a dot with a cross, and a count is a filled pill

**Decision.** `ui/Glyph` draws `warn` (needs you) as a ring around a dot and `error` (failed) as a dot with a cross cut out; ● ok, ■ info and ○ off stay. A count of what needs you on a tile is a soft filled pill in the needs-you colour, with no mark inside.

**Why.** The person found the pointed triangle (brown in light mode) and the diamond ugly and asked for something round and soothing. Of four drawn options they picked the ring: round like the dots around it, still a shape nothing else has, so no state rests on colour.

**Turned down.** Rounded triangle and diamond (still pointed). A dot with "!" cut out (calm, but the mark is small at 10 px). A half-filled dot (less obvious at a glance). A plain circle (it would be ● ok told apart by colour alone).

**Revisit when.** People with colour-vision differences confuse the ring with ○ off at small sizes.

## 2026-11-18: The sidebar is a rail of spaces and modes beside the list of the mode picked

**Superseded** for the rail's foot by 2026-11-30: Settings is one page per category and reopens where it was left.

**Decision.** The rail shows every space as a tile with its name under it, the one shown selected and the others with ▲ and how much waits there; under them the modes are labelled tabs (`Tabs` variant `rail`): Inbox and Work, and in an organization Team and Channels. Beside the rail is the list of the mode picked, titled with the space and the mode. Inbox holds everything in the space that waits on the person and links to what waits in the other spaces; Work groups by repository (each with ⋯ for its menu) or, chosen in Group by, by state, under a line saying how much waits in Inbox. Automations, the Assistant, Settings and ⋯ (palette, shortcuts, report a problem, tour, Mark all as read, Archived, version) sit at the rail's foot. The repository rail, the space dropdown, the filter tabs and the footer line are gone.

**Why.** The person found which space they were in (Personal or an organization) too hard to see in a dropdown, and the sidebar cluttered by four ways of filtering one list in 312px. Of 36 mocks they leaned to a rail of modes (28) but found its icon-only rail hard to tell apart, and picked spaces as named tiles above labelled modes (36, rail B).

**Turned down.** Space tabs and a coloured band per space (the band needed a new component), one list across every space, an icon-only rail (28 as drawn), no left sidebar at all (title-bar crumbs, top tabs, command first). A Memory mode and Open memory on a space's tile: the entry below keeps an organization's memory off the left. A + on each repository's heading: the top row's + stays the one way to add, and the heading's ⋯ has New workspace….

Every line of the list keeps one grid, as Slack's does: an icon column (18px) and a text column 10px after it, the same for headings, rows, the line to Inbox and the links under a list; two type sizes (15px names and headings, 13px the rest). A workspace row is two lines, every row alike: its title alone on the first, what it is doing and since when on the second, with its pull request and +/− at that line's end, so a long status never pushes the title out (one line put the two side by side and both were cut). Work's repositories are each a card (ui/Card) with a line under the heading, 12px apart: a heading among rows of the same size didn't read as a heading (mock 37 tried a bigger heading, a small-capitals label and a tinted band with a thread; the card was picked).

A row says what its workspace is for, not what it is called: its first chat's title (or an employee run's task), the workspace's name (its branch's) only until a chat has one. A generated name like osaka or a branch slug tells nobody which piece of work it is; the name and branch stay in the hover card, Find matches all three, and Rename changes what the row shows.

**Revisit when.** People with many organizations find the space tiles crowd the modes, or people miss what waits because they stay in Work.

## 2026-11-18: An organization's memory repository is never shown, only linked

**Decision.** New organization makes the memory repository unasked, without naming it or its folder. Nothing on the left shows it: not the rail, the sidebar list, the space switcher or Settings' repository list. Settings → Spaces says only where the memory is kept, and links it to GitHub (a new private repository or a URL), pushing each commit fast-forward.

**Why.** The person didn't want people seeing what Foreman stores for an organization, and a memory tile beside code repositories invited browsing it.

**Turned down.** Hiding it in Foreman's data folder (the person kept it beside the other repositories, only unseen). Removing the Memory view altogether (it stays on the Team, employee and project pages and in Spaces). Moving existing memory repositories (they stay where they are).

**Revisit when.** Several computers share an organization's memory and need to see where it lives.

## 2026-11-17: A sidebar row is one line, and its details are in a hover card that a click never opens

**Superseded** by the selected row's line: since 2026-11-18 the selected row is one line too (the sidebar's one grid, in "The sidebar is a rail of spaces and modes…").

**Decision.** Each workspace row shows its glyph, title, label and hat. Repository, branch, age, cloud state and the shortcut are in a HoverCard that opens after the hover delay or on keyboard focus (`openOnFocus="keyboard"`); the selected row keeps them on a second line.

**Why.** The person picked the dense 7a sidebar to cut clutter. A card that opened on the focus a click gives covered the workspace just opened, on the sidebar's most frequent action.

**Turned down.** Keeping the details on every row (the clutter the redesign removes). Opening the card on any focus (every click pops it). No focus opening (keyboard users would lose the details). This narrows the 2026-11-06 refusal of a repository hover preview ("accidental triggers"): rows get a delayed card, and the rail still has none.

**Revisit when.** People miss branch and age at a glance, or touch use matters.

## 2026-11-17: An AI employee has what a workspace's agent has, and no limits

**Narrowed** by 2026-11-19: In a project, parts that change the repository take turns, and only its publisher publishes (a project's runs share one workspace, and only its publishing part pushes or opens a pull request).

**Narrowed** by 2026-11-19: An AI employee's run leaves the person's own Claude Code setup out.

**Narrowed** by 2026-12-23: The software factory runs repository code only in a sealed container; the model credential stays in a proxy, and only Foreman's own process publishes.

**Decision.** Every employee gets a shell by default (Edit turns it off), every MCP server a workspace's agent has, Never ask when unattended, no refused paths, and no limits: no runs a day, minutes, cost threshold, lanes, organization cap, failure pause, hand-off depth or counts, or trigger floor. Kept: the memory repository's rules, held Slack and Linear posts, a chain's 20 runs, the event guards and a trigger's own overlap.

**Why.** The maintainer wants employees to work like a workspace's agent, and found the old limits stopped real work.

**Turned down.** Dropping the chain's runs too (a loop of employees would run until someone stopped it); per-employee MCP lists as opt-outs (nobody needed one); auto mode for unattended runs (it could deny a push and stop the run).

**Revisit when.** An employee loses work or does damage a guard would have stopped, or teams want limits back.

## 2026-11-17: A template employee is linked to its job's prompt, which improves without asking again

**Decision.** Each job (the fifteen templates and the program manager) has its own prompt file in `src/shared/employeePrompts/`. An employee hired from one records `template = "<job>"` and keeps only its organization's additions in its own `bots/<id>.md`; every run gets the job's prompt as that Foreman has it, then the additions. The fingerprint covers the link and the additions, not the job's text.

**Why.** The owner wants every hired template employee to improve when its job's prompt does. Copies froze each employee at the text it was hired with.

**Turned down.** Copying the job's text into each employee (frozen, and an upgrade would have to tell edited copies from unedited ones). Approving every new job prompt again (a release would pause every template employee).

**Revisit when.** People need an employee frozen at one version of its job's prompt.

## 2026-11-17: Every AI employee writes, pushes and opens pull requests without asking, with no limits

**Superseded** by 2026-11-17: An AI employee has what a workspace's agent has, and no limits.

**Decision.** A new employee (Priya, templates, proposals, New employee) gets Write on the organization's repositories, pushes and pull requests allowed, and no limit on runs or minutes; limits are optional. Employees that already existed were given the same once, keeping an approval nothing else changed.

**Why.** The maintainer wants employees to ship their work: a held push and a read-only template stopped that, and 6 runs a day or 30 minutes a run cut work short.

**Turned down.** Write with pushes still held for Send (a person in every loop); new employees only (existing ones would stay stuck); Priya left read-only.

**Revisit when.** Foreman is used by teams who don't want unattended publishing, or an employee pushes something it shouldn't.

## 2026-11-16: A project starts only by tagging the organization's one program manager, who plans it as data

**Decision.** Small work stays a workspace. A project starts when the person tags the organization's program manager (Priya), made and approved with every organization. She plans each project with `project_plan`; Foreman checks the plan and runs its parts as ordinary employee tasks (`docs/ai-employees.md` §15).

**Why.** Fixed procedures fit one kind of feature; a plan as data fits research, small changes and large features alike, and Foreman can still check it and hold what matters for the person.

**Turned down.** A standard team (chief product officer, product officer, user experimenter, developer, QA) running fixed stages: rigid, and five drafts to approve before anything runs. Projects as flow runs: flow steps are tabs of one flow workspace behind Experimental, while employee tasks have their own admission.

**Revisit when.** Flows and employee tasks share one ledger, or organizations need more than one program manager.

## 2026-11-13: An organization keeps its memory in one dedicated repository that only Foreman's memory service writes

**Decision.** Each organization has its own memory repository (for example `foreman-memory`), never shared with another organization. It holds organization memory, each AI employee's memory and definition, and Foreman's files for repositories that shouldn't carry `.foreman/`. Foreman's memory service is its only automatic writer, one commit per run; code repositories stay untouched (`docs/ai-employees.md`).

**Why.** Employees need memory that is persistent, inspectable and versioned. Memory in a code repository conflicts across work branches (`docs/ai-memory.md`, option F) and shows to everyone who clones it.

**Turned down.** Memory on a reserved branch of a code repository (a second worktree of a checked-out branch is impossible, and it shares the code's object store). One repository for all organizations (sharing one organization would share the others). Memory only in `foreman.db` (not inspectable or versioned). Agents committing memory themselves (no verified provenance).

**Revisit when.** Several computers must run one organization, or employees need read access to memory enforced between them.

## 2026-11-12: Features read one capability record per agent, and no feature branches on an agent's id

**Decision.** Every feature asks the agent's capability record (`src/shared/agentCapabilities.ts`, with what an account declares at start folded in) what it can do. None compares an agent's id: `tests/agentBranches.test.ts` holds the count at zero outside the adapters and the catalog.

**Why.** Ten agents with different protocols had spread `agent === 'claude'` checks over forty files, each silently deciding what another agent lacked. A record makes each gap data (works, works with a fallback, not offered) that Settings shows and tests prove against recordings.

**Turned down.** Per-feature flags or id lists: they drift from the adapters and nobody sees what is missing. A guard that only warns: the count never fell.

**Revisit when.** A capability depends on the turn rather than the agent and can't be a record field, or the record grows past what Settings can show a person.

## 2026-11-10: Outside agents sign in on a loopback listener of their own, and a level is scopes plus a ceiling carried down every turn

**Decision.** Agents on this computer use MCP on `127.0.0.1:47634`, OAuth with PKCE, approved in Foreman by typing the browser page's code. A level is scopes plus a ceiling that only lowers a turn's mode and passes to everything that turn starts; an agent that can't hold a ceiling (Cursor, ACP agents) is refused below Never ask.

**Why.** Any local process can reach a loopback port, and a cap held only on the first turn is escaped by delegating.

**Turned down.** The phone listeners (Tailscale Serve reaches the private one); the CLI socket (any same-user process holds its token); approving in the browser page, or comparing a code by eye (anything local can drive the page); letting Cursor run at Ask (it never asks).

**Revisit when.** A remote client such as ChatGPT must connect, or Cursor or an ACP agent can enforce a mode.

## 2026-11-10: One dispatcher and scoped sessions serve every client; the window keeps IPC and the server keeps Electron

**Decision.** `Api` and `MainEvent` stay the API; each method is `read`, `operate`, `admin` or `window`; every client calls through `ApiDispatcher`. Phones and browsers use a WebSocket on the phone listeners with the pairing cookie: a snapshot, then live events, no event log. Headless means no window, not no Electron.

**Why.** The T3 Code review traced phone control, a web client and background service to serving clients; its second reviewer said to grow that from the main-process service, not rewrite.

**Turned down.** The renderer over WebSocket (sandbox and IPC stay); exposing the CLI socket (its policy assumes local trust); event sourcing with cursors (the state fits one snapshot); a Rust or Electron-free server (`safeStorage`, the agent host and the browser panel need Electron; nothing measured is Foreman's own code).

**Revisit when.** A machine must serve with no display, state outgrows one snapshot, or users want Foreman where Electron can't run.

## 2026-11-10: Read-only is offered only where the agent enforces it, so not for OpenCode or other ACP agents

**Decision.** `supportsReadOnly` stays false for OpenCode and the other agents spoken to over ACP. Read-only chats exist for Claude (plan mode, with Foreman refusing edit tools) and Codex (its read-only sandbox), where the agent itself holds the line.

**Why.** An ACP agent runs its own edit and shell tools in its own process and only asks Foreman (`session/request_permission`) when it chooses to. Foreman's path containment covers only the writes an agent routes through `fs/write_text_file`, and plugins or MCP tools can still write. A read-only switch Foreman can't enforce would be a promise it can't keep.

**Turned down.** Refusing permission requests and file writes in Foreman alone (the agent's own tools bypass both); passing OpenCode's `permission` config to deny `edit` and `bash` (not verified, and OpenCode isn't installed where this was decided).

**Revisit when.** An agent-side setting that really blocks writes and commands has been verified for that agent, per turn, including its plugins and MCP tools.

## 2026-11-08: Full screen puts the terminal or a Flow run in the middle and moves the chat beside it

**Decision.** The terminal's full screen and the Flow tab's take the workspace's middle, and the chat moves to the side panel's first tab, Chat, still whole and usable. It is kept per workspace, across restarts, until put back; Esc doesn't leave it. One of the two at a time, and never a separate window.

**Why.** The terminal's full screen covered the whole workspace, so nothing else could be used until it was left, and a run is something to watch while talking to its chat.

**Turned down.** The terminal or Flow as a chat tab (can't watch and type at once); full screen with a floating chat card, a drawer, reply cards or a mini view (each covers part of the view or shows only pieces of the chat); a new window, which the user ruled out.

**Revisit when.** People want the terminal and a Flow run in the middle together, or the side panel is too narrow for the chat.

## 2026-11-07: A flow starts from its own page, where a run chooses its models

**Decision.** Run a flow is a page in Automations (flow, base branch, estimate and Start over Task, Models, Steps and Approves tabs beside the graph), replacing the Run dialog and the flow form in New workspace. A run may choose each agent step's model and effort: a tier, a person's choice for their steps, or one step. Only what differs from the flow is sent, checked by the flow's own agent rules, and kept on the run; it isn't part of the approved fingerprint.

**Why.** The dialog stacked the picker, inputs, a clipped graph and the approval in one scroll, and a flow's models could only be changed by editing it.

**Turned down.** Models in the fingerprint (they arrive with the start, so there is nothing to approve ahead). One model for every step (too coarse for planners and reviewers). A price-based estimate (no price table to keep current).

**Revisit when.** Schedules, `start_flow` or the CLI need to choose models too.

## 2026-11-06: A flow is drawn on a selectable graph laid out by Foreman, and edited with the assistant beside it

**Decision.** Flows, runs and lineage are drawn with a `Graph` component from `ui/` and a layout in `src/shared/flowLayout.ts` (main path along one axis, a loop's body folded under the step it returns to), not with Mermaid. A step or exit can be selected to open it; the outline stays the full keyboard and screen-reader equivalent. The assistant proposes a whole new flow document (`propose_flow`), shown as its changes, and changes nothing until the user applies it. Nothing is dragged.

**Why.** Mermaid's layout, shrunk into a dialog, was unreadable, and changing a flow meant writing TOML by hand.

**Turned down.** Keeping Mermaid at a larger size (overlapping loops still cross, nothing can be selected). A drag-and-drop canvas (a new interaction model). The assistant editing the file directly (it would change things the user didn't review).

**Revisit when.** People want to draw flows rather than describe them.

## 2026-11-06: A template opens as its own page in Automations, not in the side panel

**Decision.** Clicking a template replaces the library with the template's page: breadcrumbs and Back (or Escape), the prompt and its options on the left, Run now, Schedule…, ⋯ (Duplicate, Delete), schedules and recent runs on the right. The side panel keeps the schedules. The library stays mounted, so Back finds it as it was.

**Why.** In the 340px panel the prompt was about 320px wide and four rows tall, with everything stacked under it.

**Turned down.** A dialog like New workspace (hides the runs, turns autosave into Save/Cancel). A template list beside the editor (a new Schedules tab and a moved overview). Tabs per template, a live preview of the run, the template drawn as a small flow, and a card that expands in the grid (more to build or too short for a long prompt).

**Revisit when.** People edit templates one after another often enough that Back, then pick, gets in the way: the list beside the editor was the runner-up.

## 2026-11-06: The repository rail widens in place to show names; nothing opens over the list

**Decision.** The rail is tiles alone (52px). One toggle (Ctrl/⌘+Shift+N) widens it beside the workspace list to show each repository's name and what is going on in it, and narrows it back; the choice is remembered. The drawer that covered the list is gone.

**Why.** Captions under the tiles were cut to fit, and the drawer opened from a button that couldn't close it and hid the list it was meant to filter.

**Turned down.** A switcher in the sidebar title (switching takes two actions). Repositories as foldable groups, or as a filter (a larger change, moves repository Home). Tabs (three names fit). A drill-in list (two clicks between repositories). A hover preview (accidental triggers, no touch).

**Revisit when.** People routinely keep more repositories than the rail shows without scrolling.

## 2026-11-05: Automations is a library, not a week calendar

**Decision.** The Automations page centres on a library of templates and commands, as cards with tabs and a search. Each template says when it runs and how its last run went; the side panel lists every schedule. The week calendar is gone.

**Why.** The calendar answered only "when" for schedules, which most templates don't have, and flows (`docs/loops-and-graphs.md`) add runs that aren't on a clock at all.

**Turned down.** Runs first (Needs you, Running, Coming up), which empties the page for anyone without runs. Rules ("when CI fails, run…"), which makes templates secondary. One template that grows into a flow, which merges two persisted shapes before flows exist.

**Revisit when.** Flows ship: they add Flows and Personas tabs here, and runs may earn the centre.

## 2026-11-06: A flow branches on a fact's kind, never on an agent's words

**Decision.** A flow's edges choose the next step from facts a step produced: checks passed or failed, a review clean or with findings, a gate continued, sent back or stopped, an option a `decide` step reported through Foreman's tool. Nothing in a flow reads an agent's prose, and a sent-back note is the user's instruction, never data.

**Why.** Loops that end when an agent says it is done end when the agent is wrong. Facts come from Foreman's own records and tools, so a run is predictable and auditable, and a step can run on a smaller model because the routing isn't its job.

**Turned down.** Matching the answer's text (brittle, and an agent can be prompted into it). Confidence scores from the model (uncalibrated). Letting the agent call the next step itself (that is delegation, which already exists and isn't persisted).

**Revisit when.** An agent can return a typed verdict the harness verifies, not a sentence.

## 2026-11-06: A flow is edited as an outline and shown as a diagram, not drawn on a canvas

**Superseded** by 2026-11-06: A flow is drawn on a selectable graph laid out by Foreman, and edited with the assistant beside it.

**Decision.** A flow is a TOML file; the app edits it as a list of steps with forms, and draws it with the Mermaid renderer the chat already has, with a Run · Context · Memory · Data lens switch. The diagram is a picture of the outline and opens nothing itself; the outline carries every fact and is what the keyboard and a screen reader use. Flows are off by default, behind Settings → Experimental → Flows, and off means none of it is shown.

**Why.** The graphs are a dozen nodes with labelled edges; a canvas would be a new component with its own keyboard model for little gain, and the catalogue forbids a second way to build controls. The file diffs and ships with the repository.

**Turned down.** A drag-and-drop canvas (a new interaction model and component). Rendering the graph as the only view (not accessible). Shipping the feature on by default (it adds tabs, sections and tools everyone would see).

**Revisit when.** Flows routinely exceed what a list can show, or the switch has been on for most users for a release.

## 2026-11-03: The terminal panel's scripts and terminals are tabs in its header

**Decision.** Run scripts, Setup and terminals are one row of tabs in the panel's header, with + for a new terminal, another shell or a saved command (the Commands button is gone). No terminal opens until asked for; with no run script and nothing open, Run is the only tab and its panel offers four ways on. Setup's tab is an icon until selected.

**Why.** The side rail took a fixed column from every terminal and run log, and drew a list beside an empty panel.

**Turned down.** Keeping the rail (a column beside every output). A title menu listing everything (hides which terminals are open). A Run | Setup | Terminals switch (terminals a click deeper). Tabs along the bottom edge (less discoverable). Run and a terminal side by side (halves both).

**Revisit when.** People routinely keep more terminals open than the header shows without scrolling.

## 2026-11-03: Controlling another computer forwards the whole window, minus a short refusal list

**Decision.** A paired computer that is let in serves every window call except those in `src/shared/remote.ts`: its own screen and app (pickers, Open in…, quitting, updates), local file paths, and reading a saved secret back. Keys can be set from the other computer, never read. Asking first is the default, and agents can neither read nor change these settings.

**Why.** The window already speaks one generic call channel, so forwarding it gives the whole app remotely with one rule to review, where a curated list would lag every new feature.

**Turned down.** The phone's hand-picked endpoints (a second API to maintain). Mixing both computers' workspaces in one list (busier, and every call would need a target). Letting a paired computer in without asking by default (pairing proves the computer, not who is at it).

**Revisit when.** Watch-only access is added, which needs every call classed as read or write.

## 2026-11-02: The terminal panel lists its scripts and terminals in a side rail

**Superseded** by The terminal panel's scripts and terminals are tabs in its header.

**Decision.** Run scripts, Setup and terminals are entries in a vertical list on the panel's right, icons only below 420px, with a header for the selected one. Several scripts can run at once. A terminal's rename and close live in its own right-click menu, not on its entry.

**Why.** The horizontal strip crowded out the Run button and shrank terminal names to "▣ 1" at the side panel's width, and Setup held a tab it rarely needed.

**Turned down.** Tidying the strip (still one script at a time, still crowded). A Run | Terminals switch (an extra click between a server's output and a shell). A process list above the output (takes the output's height). Close buttons on rail entries (crowd an icon rail).

**Revisit when.** People routinely keep more terminals open than the rail shows without scrolling.

## 2026-11-02: Pull request screenshots live on their own branch

**Decision.** `npm run pr:screens -- publish` pushes a PR's before-and-after screenshots to the `pr-screenshots` branch, which shares no history with `main`, and the PR links to them by commit.

**Why.** `gh` can't attach images to a PR, and screenshots committed with the change would stay in `main`'s history for good. Links pinned to a commit keep working after the PR merges.

**Turned down.** Committing the images with the change (they grow every clone). Dragging them into the PR by hand (agents can't, so UI PRs would go without). Release assets (they show up as releases).

**Revisit when.** GitHub's CLI or API can upload images to a pull request.

## 2026-11-02: Each pull request carries its release note, and CHANGELOG.md keeps them

**Decision.** Every PR body ends with a release note in the changelog's categories, or `None` with a reason. When a release is cut, the notes of the PRs merged since the last release are to be edited into `CHANGELOG.md`, which becomes the only record of releases and the source of the GitHub release's text. Until that release step exists, the Release workflow still drafts notes from PR titles (see "Releases" in [maintenance.md](maintenance.md)).

**Why.** The release notes were a generated list of PR titles, and `CHANGELOG.md` stopped at 1.0.2. Installed copies show the notes in **What's new**, so they're written for users.

**Turned down.** Each PR editing `CHANGELOG.md` directly: branches run in parallel here and would all conflict at the top of the file. GitHub's generated notes alone: titles are written for reviewers, not users.

**Revisit when.** Several people merge every day and collecting by hand at release time stops scaling.

## 2026-11-21: CI checks pull requests once they're ready for review, and nothing runs after a merge

**Decision.** `ci.yml` runs typecheck, the design-system checks and the new-component check on Linux, and the suite and build on Windows, for a pull request into `main` that isn't a draft. The ruleset requires both jobs. macOS, Node 22, security and licences run nightly.

**Why.** CI was removed on 2026-10-26, and since then nothing has stopped a PR with type errors, a guard failure or failing tests from merging. Agents open several PRs a day, many as drafts while a check fails.

**Turned down.** Running on every push, drafts included (spends runs on unfinished work). Windows and macOS after each merge (the Release workflow builds both, and a red `main` blocks nobody). The old nine-job grid on every PR event (it would hold the five macOS runners the organization gets at once).

**Revisit when.** Nightly finds macOS-only failures often enough to block merges on them.

## 2026-11-24: Adding a repository has two ways in: a folder button beside New workspace, and the rail's + opens Add to Foreman

**Decision.** The rail's + under the spaces opens Add to Foreman: a repository (Open a folder, Clone from GitHub, Start a new repository, recent folders, and which space it joins) beside an organization. In Inbox and Work, a folder-plus at the end of the New workspace row opens a short menu of the same three ways and recent folders for the space shown, ending in More ways…, which opens the dialog. A new repository added while an organization is shown joins it. The ▾ New list keeps its rows.

**Why.** Since organizations, the rail's + only made an organization and adding a repository was the sixth row of the ▾ list. Of 11 mocks the person picked the dialog on the rail and the button beside New workspace together. This narrows the 2026-11-19 entry: New is still the split button; repositories get their own button beside it.

## 2026-11-27: A workspace's actions live in the menu its name opens, not as buttons in the header

**Decision.** Compare, Hand to Priya, Export, Hand off and the browser for agents are items in the menu the workspace's name opens, at every width, each with a line saying what it does. The header keeps the name, branch, state, Note, Open and the panel toggles. The Note bar folds into a Note button there, and Hand off shows only once a computer is paired.

**Why.** Seven bordered controls of equal weight cut the name and branch to ellipses, though most are used once in a workspace's life, and Hand off showed on computers with nothing to hand to. Of 15 mocks the person picked this one.

**Turned down.** A ⋯ menu (a drawer anything could go into), an icon toolbar (four icons to learn), a search field for actions, actions in the side panel or a status bar, pinning your own buttons.

**Revisit when.** People reach for one of these actions often enough that a click into the menu costs them; pin that one rather than bringing back the row.
