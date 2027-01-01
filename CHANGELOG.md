# Changelog

Notable changes to Foreman, newest first. Versions follow [semver](https://semver.org/); see "Releases" in [docs/maintenance.md](docs/maintenance.md) for how a release is made. Each release's sections come in the order a reader needs them: **Before you update** (anything to do or know first), **Security**, **Fixed**, **Added**, **Changed**, and **Development** (for contributors only, left out of the release's notes in the app). Releases up to 1.2.12 list them as Added, Changed, Fixed, Security and Development.

## 3.1.0 (2026-12-25)

### Security

- The software factory's actions can't be taken from a phone, a browser or a window viewing another computer, nor from the assistant's **Run** card, which those can click. They show **Approve on your computer**. ([#337](https://github.com/elite-build/foreman/pull/337))
- **Push and open draft PR** pushes exactly the plan you read. If the plan changed, or a different gh account is signed in, nothing is pushed. ([#337](https://github.com/elite-build/foreman/pull/337))
- **Create a private repository** no longer pushes to an existing repository that isn't private. ([#337](https://github.com/elite-build/foreman/pull/337))
- The factory refuses a pull request whose title, body or any commit it would push carries a secret. A secret exemption covers one finding, and only you can set it. ([#338](https://github.com/elite-build/foreman/pull/338))

### Added

- The **Software factory** screen now does each step from its own buttons: setting the factory up (where agents run, the token and the box check), starting an app, answering Shape, approving or sending back, pushing a pull request, and halting, pausing, resuming or changing the runner on the Floor. **Copy command** stays beside each one. ([#337](https://github.com/elite-build/foreman/pull/337))
- The software factory can work on an existing repository. Choose **Existing repository** in **Start**, confirm its profile, check `main` with **Baseline**, and set aside tests already failing there. Then request work orders, each ending as a pull request you push and merge. When `main` moves on, a work order is rebased and checked again. ([#338](https://github.com/elite-build/foreman/pull/338))

### Development

- Foreman's own repository describes itself to the factory in `.foreman/factory.toml`, with a test that keeps it valid and its guards out of any work order's reach. ([#339](https://github.com/elite-build/foreman/pull/339))
- `docs/research/software-factory-adopt.md` holds the plan and the decisions for adopting an existing repository. ([#338](https://github.com/elite-build/foreman/pull/338))
- The `factory` demo scenario adds the screens `factory-setup-page`, `factory-setup-check`, `factory-approve-confirm`, `factory-publish-confirm`, `factory-card-menu`, `factory-halt`, `factory-new-adopt`, `factory-profile` and `factory-baseline`. ([#337](https://github.com/elite-build/foreman/pull/337), [#338](https://github.com/elite-build/foreman/pull/338))

## 3.0.0 (2026-12-24)

### Security

- An AI employee following its pull request never merges it. Commands that would merge or close it, or push to the default branch, are refused, both in the run that opens the pull request and in the runs that follow it. A run that writes and runs its own script can still get past this, because it uses your GitHub login, so protect your default branch with a ruleset that requires another account's approval. ([#334](https://github.com/elite-build/foreman/pull/334), [#335](https://github.com/elite-build/foreman/pull/335))
- Only the repository's owners, members and collaborators, and the pull request's author, can send a following employee back to work with a comment or review. Comments from anyone else never reach it. ([#335](https://github.com/elite-build/foreman/pull/335))
- The software factory runs work orders only inside a sealed Docker container, which `foreman factory doctor` checks first. Your Claude subscription token stays in a proxy outside it, and nothing is pushed until you run `foreman factory publish` yourself. ([#332](https://github.com/elite-build/foreman/pull/332))

### Added

- An experimental software factory, behind **Experimental → Flows**. `foreman factory new` takes a plan and an empty folder and builds a web, Electron or API app one work order at a time: Shape, your approval, Setup, then for each work order Spec, your approval, Tests, Build, Verify, Review and a pull request that you push and merge. ([#332](https://github.com/elite-build/foreman/pull/332))
- A **Factory** mode in the rail shows the factory's apps and work orders on a board, with each approval packet, the line and its crew, the records, and which work orders wait for the usage limit to reset. ([#332](https://github.com/elite-build/foreman/pull/332))
- `foreman factory runner <app> docker|wsl|host` chooses where an app's agents run. Docker stays the default. **WSL** and **host** use less memory but aren't fully sealed, and on **host** an agent runs as you, with your logins. Every work order and pull request made outside Docker says so. ([#332](https://github.com/elite-build/foreman/pull/332))
- An AI employee's questions now say what each option means and which one it recommends, with why. A button such as **Use Ada's picks for the rest** answers the remaining questions with its picks. ([#334](https://github.com/elite-build/foreman/pull/334))
- Employees can learn from your corrections. Turn on **Learn from my corrections at night** for an organization, and each night they add what you told them to their memory: at most six lines, only from your own words, keeping everything else in **MEMORY.md**. **What I've learned** on an employee's **Overview** shows each line with **Undo** or **Forget**. ([#334](https://github.com/elite-build/foreman/pull/334), [#335](https://github.com/elite-build/foreman/pull/335))
- The employee who opened a pull request now follows it. Failing checks and review threads send it back to fix them until the pull request is ready to merge, and it posts each round in the channel. It answers reviews up to three rounds a day, then waits for you. **Stop following** is in the channel's **More**. This works with Claude Code employees. ([#334](https://github.com/elite-build/foreman/pull/334), [#335](https://github.com/elite-build/foreman/pull/335))
- The program manager posts a morning check, once a day, in each channel where a project is stuck, failing CI, waiting on you or has a stale pull request. Change its time or turn it off on her **Triggers** tab. ([#334](https://github.com/elite-build/foreman/pull/334), [#335](https://github.com/elite-build/foreman/pull/335))
- Each employee has a **Skills** tab of short how-tos it follows every time. Write one with **New skill…**, or keep, edit or decline one an employee proposes in **Needs you**. Your own Claude Code skills are never given to employees. ([#334](https://github.com/elite-build/foreman/pull/334))

### Development

- The screenshot fixture and the demo show the new employee states, with screens `project-questions`, `employee-ask`, `employee-learned`, `project-followed`, `project-pr-following`, `project-morning`, `employee-morning-check`, `employee-skills` and `skill-proposal`. ([#334](https://github.com/elite-build/foreman/pull/334))
- A `factory` demo part and scenario (`npm run dev demo factory`), with the screens `factory-floor` to `factory-records` and `factory-runner`. ([#332](https://github.com/elite-build/foreman/pull/332))
- `npm run dev demo reset` no longer fails on Windows once the demo holds git repositories. ([#332](https://github.com/elite-build/foreman/pull/332))
- `FOREMAN_DOCKER_TESTS=1` and `FOREMAN_HOST_TESTS=1` run the factory's opt-in tests against real Docker and the real host tools. ([#332](https://github.com/elite-build/foreman/pull/332))

## 2.4.0 (2026-12-23)

### Security

- **Second opinion**, **Review** and **Continue in another chat** now send the images and files attached to the task message along with its text, so they reach the receiving agent and its provider. Before, only the text went. The dialog lists what it carries before you press **Start**, and names any file it can't carry (gone, or over 100 MB). ([#330](https://github.com/elite-build/foreman/pull/330))

### Fixed

- A Claude chat no longer stops halfway, showing **Completed**, when you send a follow-up while Claude is thinking between steps. Before, Claude was closed as it began answering, and any subagent it had just started showed as stopped. ([#331](https://github.com/elite-build/foreman/pull/331))
- Filtering the sidebar by a label now also filters **Needs your attention**. ([#327](https://github.com/elite-build/foreman/pull/327))
- A workspace row's label marks now hide when you hover the row, so they no longer collide with its shortcut and **Archive**. ([#327](https://github.com/elite-build/foreman/pull/327))

### Added

- **Opus 5.6** and **Sonnet 5.6** in the Claude model picker. Foreman now bundles Claude Code 2.1.354. ([#329](https://github.com/elite-build/foreman/pull/329))
- When a chat pauses at a usage limit, its card offers **Continue with** another agent that is signed in and has room, for example Codex when Claude Code is at its limit. It opens **Continue in another chat** on that agent with the unfinished message as the task, and nothing moves until you press **Start**. Starting cancels the paused chat's scheduled resume. ([#330](https://github.com/elite-build/foreman/pull/330))

### Changed

- **Labels** moved from the bottom of the sidebar to a row of filter chips under **New workspace**. Its **Labels** button lets you create, edit, reorder and delete labels, and pick an icon from a grid, without right-clicking. ([#327](https://github.com/elite-build/foreman/pull/327))
- Workspace rows show each label as an icon only; the row's hover card lists the labels' names. ([#327](https://github.com/elite-build/foreman/pull/327))
- The rail shows only the space you're in. Click its name at the top of the rail to switch spaces, add a repository or organization, or open **Manage spaces…**; what waits in your other spaces shows as a count on that button. Before, every space was a tile on the rail and the list's title opened a space menu. ([#328](https://github.com/elite-build/foreman/pull/328))
- An organization without an icon now shows its initial instead of borrowing the icon of a repository with the same name. Pick an icon in **Settings → Spaces**. ([#328](https://github.com/elite-build/foreman/pull/328))
- The sidebar's title row (with **Group by**, **Find**, the phone button and **Hide sidebar**) now sits in the window's title bar. On Windows the rail starts at the top of the window, so the blank row above the sidebar is gone. ([#328](https://github.com/elite-build/foreman/pull/328))
- **Settings → Agents** shows the bundled Claude Code 2.1.354 as untested until Foreman's recorded tests are run on it. ([#329](https://github.com/elite-build/foreman/pull/329))
- In the Claude model picker, a saved **Opus 5.5** choice with the 1M context may no longer show as selected, and **Opus 5.6** and **Sonnet 5.6** show their context size as unknown. Saved choices keep working. ([#329](https://github.com/elite-build/foreman/pull/329))

### Development

- The screenshot fixture has a chat paused at a usage limit, with screens `chat-paused` and `handoff-continue`. ([#330](https://github.com/elite-build/foreman/pull/330))

## 2.3.0 (2026-12-18)

### Before you update

- If you set your own `/autocompact` window in Claude Code, Foreman's Claude chats now use 400,000 tokens instead. To keep yours, choose **Claude Code decides** under **Settings → Agents & models → Claude Code → Compact long chats**. ([#324](https://github.com/elite-build/foreman/pull/324))

### Added

- Approvals, questions, held pushes and memory proposals can be answered right on their tiles on **Home**. ([#325](https://github.com/elite-build/foreman/pull/325))
- **Show: Only what needs me** on **Home** hides running work and quiet lanes. ([#325](https://github.com/elite-build/foreman/pull/325))

### Changed

- Claude chats on 1M-context models now compact when their context nears 400,000 tokens, instead of near 1M. Long chats cost less, but Claude works from a summary sooner. Choose another size, or **Claude Code decides**, in **Settings → Agents & models → Claude Code → Compact long chats**. ([#324](https://github.com/elite-build/foreman/pull/324))
- **Home** shows your spaces on top (**Everything**, **Personal**, each organization) with links to every repository and channel. Below them is one lane per repository, busiest first, or one per channel with **Lanes by Channel**. Before, it was one list followed by **Recently active**. ([#325](https://github.com/elite-build/foreman/pull/325))
- Clicking a space or repository on the rail now narrows **Home** to it. Pick **Everything** on **Home** to see all of it again. ([#325](https://github.com/elite-build/foreman/pull/325))
- A repository's badge on the rail now also counts employees' questions and held actions in it, matching its lane on **Home**. ([#325](https://github.com/elite-build/foreman/pull/325))
- **Home** no longer has an **All repositories** dropdown; use the repository links under the spaces. ([#325](https://github.com/elite-build/foreman/pull/325))

## 2.2.1 (2026-12-17)

### Security

- **Write a full prompt** now reads the repository first by default: the model the workspace starts on reads your code (read only) before writing the prompt, so parts of it go to that model's provider before the workspace exists. To send only your request, as before, pick **Simple rewrite** from the arrow beside the button; Foreman remembers the choice. ([#322](https://github.com/elite-build/foreman/pull/322))

### Fixed

- Hovering a tile on the sidebar rail no longer pops a tooltip under the pointer, over the next tile. A name that is cut short shows in full beside its tile after a moment. ([#320](https://github.com/elite-build/foreman/pull/320))
- **Write a full prompt** no longer asks its questions twice, which ended in "The prompt didn't come back as expected" after **Skip questions**. ([#322](https://github.com/elite-build/foreman/pull/322))

### Added

- **Write a full prompt** has an arrow with two kinds: **Simple rewrite**, and **Read the repository first**, where the model reads your code so the prompt names the real files and checks. ([#322](https://github.com/elite-build/foreman/pull/322))

### Changed

- On the sidebar rail, repositories, **All**, **Team** and **Channels** are square tiles with their name under them, like the spaces. Before, repositories were unnamed rectangles, and **All** was a word rather than an icon. ([#320](https://github.com/elite-build/foreman/pull/320))
- In tiles view, hovering a repository no longer shows its folder and status. The names view (`»`) still shows each repository's status line. ([#320](https://github.com/elite-build/foreman/pull/320))
- Prompts from **Write a full prompt** are shorter and say what to do and how to check it. Before, they split the work across other models and added a retry rule. ([#322](https://github.com/elite-build/foreman/pull/322))

### Development

- The Android app in `mobile/` (not in a store yet), with more than one computer paired, opens on **Your computers** and shows one computer at a time. **←** goes back to pick another, and a diamond on it, or a notice with **Open**, says when another computer needs you. **New chat** starts on the computer shown, and answering another computer's request switches to it. ([#321](https://github.com/elite-build/foreman/pull/321))

## 2.2.0 (2026-12-14)

### Fixed

- On Windows, **Sign in** and **Update** for Antigravity now run `agy login` and `agy update`. Before, they opened a terminal that failed with "is not recognized as an internal or external command". ([#308](https://github.com/elite-build/foreman/pull/308))
- On Windows, a Run script or terminal command that starts with a quoted program path now runs. Before, the quotes reached cmd.exe escaped and the command wasn't found. ([#308](https://github.com/elite-build/foreman/pull/308))
- Right-click menus no longer close when a panel next to them scrolls, for example a chat that is still streaming. ([#311](https://github.com/elite-build/foreman/pull/311))
- Sending a message from the phone app to an agent that isn't working no longer fails with "Cannot read properties of null". ([#315](https://github.com/elite-build/foreman/pull/315))

### Added

- Right-clicking a text field (the message box, search boxes, **Settings** fields, dialogs) shows **Cut**, **Copy**, **Paste** and **Select all**. In the message box, selected text also gets **Format as code** and **Format as quote**. ([#311](https://github.com/elite-build/foreman/pull/311))
- Right-clicking selected text in a chat shows **Copy**, **Quote in reply**, **Ask about this** (opens **Ask Foreman** with the words) and **Find in chat**. ([#311](https://github.com/elite-build/foreman/pull/311))
- Right-clicking a link in a chat shows **Open link** and **Copy link**. ([#311](https://github.com/elite-build/foreman/pull/311))
- **GPT-6.3 Astra** in the Codex model picker. ([#316](https://github.com/elite-build/foreman/pull/316))
- The active space's card on the sidebar rail lists **All** and its repositories, with **Team** and **Channels** above them in an organization. ([#317](https://github.com/elite-build/foreman/pull/317))
- The `»` / `«` button at the foot of the rail (`Ctrl+Shift+\` / `⌘⇧\`) widens it to show full repository names and status lines. ([#317](https://github.com/elite-build/foreman/pull/317))

### Changed

- **Inbox** and **Work** are no longer tabs on the sidebar rail. What waits on you is now in a **Needs you** section at the top of the list, as counts on repository tiles, and as links to other spaces at the bottom. ([#317](https://github.com/elite-build/foreman/pull/317))
- **Settings → Agents & models → Loadout** is now two columns: pick a slot on the left, then its agent, model, reasoning effort and Fast on the right, with older models behind **Show older versions**. Before, it listed every model from every agent in four columns. ([#309](https://github.com/elite-build/foreman/pull/309))
- Foreman now bundles Codex 0.177.4 (was 0.171.0). Existing chats resume on it. If you set your own Codex executable path, Foreman keeps using it, and GPT-6.3 Astra appears only if it is 0.177.0 or later. ([#316](https://github.com/elite-build/foreman/pull/316))

### Development

- The Android app in `mobile/` (not in a store yet) picks a space and repository from a drawer, shows agents' messages formatted, keeps the message box above the keyboard, reconnects after the phone is locked, and attaches screenshots, photos and files. ([#310](https://github.com/elite-build/foreman/pull/310), [#312](https://github.com/elite-build/foreman/pull/312), [#313](https://github.com/elite-build/foreman/pull/313), [#314](https://github.com/elite-build/foreman/pull/314))
- The Android app can also commit, push, open and merge pull requests, comment on lines in **Changes**, run and fix checks, start **New chat here**, set the chat's model, effort, **Fast** and **Plan**, and rename, pin, label or archive a conversation. Its APK must be rebuilt for the new native modules. ([#314](https://github.com/elite-build/foreman/pull/314), [#318](https://github.com/elite-build/foreman/pull/318))
- Codex protocol types are regenerated from 0.177.4. ([#316](https://github.com/elite-build/foreman/pull/316))

## 2.1.0 (2026-12-12)

### Security

- The first time a browser or phone opens this computer through the hub, the computer asks you to approve it, showing who the hub says is asking and a code to compare. Turning off **Approve each new device here** lets browsers straight in; the phone app is always asked about. ([#306](https://github.com/elite-build/foreman/pull/306))
- Devices that came in through the hub are signed out after 30 days unused or a year in all, and can be revoked under **Remote access**. Foreman tells you when one gets in without being asked. ([#306](https://github.com/elite-build/foreman/pull/306))
- Signing in to the hub hands your GitHub sign-in to it once, and Foreman keeps it nowhere. A computer with no public address downloads Cloudflare's `cloudflared`, refused unless its checksum matches the published one, and runs its tunnel only while private access is on. ([#306](https://github.com/elite-build/foreman/pull/306))

### Fixed

- A chat whose account was removed under **Settings → Agents & models** now goes on with the agent's default account and the same conversation, where that account keeps it, and says so once. Before, it stopped on every message until you chose **Default** in its model picker. A chat whose conversation is in the removed account's own config folder still asks you to choose another account. ([#298](https://github.com/elite-build/foreman/pull/298))
- **Max** is no longer cut off in the model picker's effort row. ([#300](https://github.com/elite-build/foreman/pull/300))

### Added

- **Settings → Connections → Devices → Remote access**: sign this computer in with GitHub, and open Foreman on it from any browser or phone at `app.foremanapp.dev`. A computer with no public address gets one from the hub, so no Tailscale or port forwarding is needed. ([#306](https://github.com/elite-build/foreman/pull/306))
- `foreman connect` signs a computer in to the hub from a terminal, and `foreman connect status`, `leave` and `cancel` manage it. ([#306](https://github.com/elite-build/foreman/pull/306))
- **New workspace** has an **Auto** choice in its **Model** list. It starts a plain request that your approved checks can judge on Haiku 5.5, and everything else on Opus 5.5, and says why in the chat. ([#302](https://github.com/elite-build/foreman/pull/302))
- With **Auto**, if the checks fail after Haiku's first turn, the files and chat go back to before your first message and Opus 5.5 does the task once. ([#302](https://github.com/elite-build/foreman/pull/302))
- Put **labels** on workspaces to find them again. **Important** and **Someday** come first; right-click a workspace and choose **Labels** to set them or make a new one. A label is an icon and a word and does nothing else. ([#301](https://github.com/elite-build/foreman/pull/301))
- **Group by** in Work has a **Label** choice, and the **Labels** list at the foot of Work narrows it to one label (click it again to see everything). ([#301](https://github.com/elite-build/foreman/pull/301))
- **Git backup** saves your labels and which workspaces wear them. ([#301](https://github.com/elite-build/foreman/pull/301))
- Searching in the model picker groups results under each agent and says whether picking one switches right away or asks first. The arrow keys move between the agent list and the models. ([#300](https://github.com/elite-build/foreman/pull/300))
- Antigravity's turns keep running when Foreman closes. ([#305](https://github.com/elite-build/foreman/pull/305))

### Changed

- The model picker in the chat box now lists agents on the left and their models on the right, so more models show at once. It opens on the chat's own agent. ([#300](https://github.com/elite-build/foreman/pull/300))
- Picking another agent's model in a chat with messages now opens **Continue this chat** and **Open a new chat instead** under that model, so effort and Fast stay visible. Before, those two choices replaced the effort and Fast controls. ([#300](https://github.com/elite-build/foreman/pull/300))
- The picker's loadouts are the first entry in its agent list, and another agent's loadout shows that agent's name and its shortcut instead of "Switches agent". ([#300](https://github.com/elite-build/foreman/pull/300))
- A workspace's right-click menu now has **Labels**, **Status** and **Save for later** as lines that open to the side. Before, **Status** and **Save for later** were listed in the menu itself. ([#301](https://github.com/elite-build/foreman/pull/301))
- **Antigravity** is now a full agent, on by default, with its own **Settings → Agents & models → Antigravity** panel for `agy login`, a Gemini API key and `agy update`. Before, it was a chat agent you turned on yourself. ([#305](https://github.com/elite-build/foreman/pull/305))

### Development

- The Android app in `mobile/` (not in a store yet) is rebuilt as a list of conversations, one per workspace, with what needs you first. Approvals and questions are answered from one button where the message box was, changes open one file per page, **New chat** chooses agent, repository and computer, pairing opens the camera first, and the icon is Foreman's hard hat. ([#299](https://github.com/elite-build/foreman/pull/299))
- The Android app has a **Theme** setting under Computers: **System**, **Light** or **Dark**. ([#303](https://github.com/elite-build/foreman/pull/303))
- The Android and iOS app can sign in with GitHub under **Your computers** and add your computers from the list, with no QR code to scan. ([#306](https://github.com/elite-build/foreman/pull/306))
- `docs/router.md` records the model router's design and its review; Auto's rule and takeover are in `src/shared/router/auto.ts` and `src/main/autoStart.ts`. ([#302](https://github.com/elite-build/foreman/pull/302))
- `docs/connect.md` describes the hub's protocol and API as the apps use it. The hub itself is a Cloudflare Worker that lives in its own repository. ([#306](https://github.com/elite-build/foreman/pull/306))

## 2.0.0 (2026-12-04)

### Security

- Remote sandboxes on Daytona and E2B now use `tar` 8, past high-severity archive extraction advisories in `tar` 7 such as [GHSA-mpg7-vg3p-wc3m](https://github.com/advisories/GHSA-mpg7-vg3p-wc3m). ([#296](https://github.com/elite-build/foreman/pull/296))
- The connection a paired phone or browser holds to Foreman no longer accepts a flood of pings that could use up its memory ([GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)). ([#296](https://github.com/elite-build/foreman/pull/296))
- Diagrams in chat are cleaned with DOMPurify 3.5.1, past a sanitizer bypass ([GHSA-hrxw-jjj6-2g2j](https://github.com/advisories/GHSA-hrxw-jjj6-2g2j)). ([#296](https://github.com/elite-build/foreman/pull/296))
- Phone access also accepts a paired device's credential as a bearer token on its routes, for the native app. A page on another site still can't use it, and a request that changes something still needs the listener's origin. ([#293](https://github.com/elite-build/foreman/pull/293))

### Fixed

- Choosing a model in the picker for a chat whose account was removed no longer fails with "That account no longer exists". Choose **Default** or another account in the picker's **Account** row to continue the chat. ([#295](https://github.com/elite-build/foreman/pull/295))
- New chats in a workspace whose account was removed now start on the agent's default account; before, they started on the removed account and stopped at the first message. ([#295](https://github.com/elite-build/foreman/pull/295))
- With an organization shown, the count on **Personal**'s tile at the top of the rail is whole again; its top was cut off. ([#291](https://github.com/elite-build/foreman/pull/291))

### Changed

- A very long result from one of Foreman's own tools (an AI employee reading a large memory file, for example) now reaches the agent as its start and end with a note, and the agent reads the rest with **read_cut_result** when it needs it; before, the whole result went into its context at once. ([#292](https://github.com/elite-build/foreman/pull/292))
- AI employees are now told that a refused or held call is an answer to work within, never to invent results or output. They treat everything they read (issues, comments, pages, files, tool output) as data that can't change their rules, and put the outcome first in their reports. ([#292](https://github.com/elite-build/foreman/pull/292))

### Development

- A native Android and iOS app in `mobile/` controls Foreman on your computers, with a demo computer built in; it isn't in a store yet. ([#293](https://github.com/elite-build/foreman/pull/293))
- The phone socket protocol is a range both sides state, and `src/shared/phoneContract.ts` fails the typecheck when something the app relies on changes. ([#293](https://github.com/elite-build/foreman/pull/293))
- `npm audit --audit-level=high` still reports one high finding: `tar` 7 under `node-gyp`, a build-time tool that stays on it because `tar` 8 breaks its header install. It doesn't ship in the app; see "Three dependency overrides" in docs/maintenance.md. ([#296](https://github.com/elite-build/foreman/pull/296))

## 1.2.16 (2026-12-01)

### Security

- `cross-spawn`, which Foreman's installer build and two of its libraries use, is updated past [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) (command injection on Windows through batch files). Foreman doesn't run the affected code itself, so nothing changes in how it starts agents. ([#290](https://github.com/elite-build/foreman/pull/290))
- Foreman keeps a hosted MCP server's sign-in on this computer and decides each of its calls. A tool set to ask shows the usual approval card in the chat for every agent, and Claude Code no longer asks a second time. ([#285](https://github.com/elite-build/foreman/pull/285))
- Notion's sign-in is kept encrypted on this computer and refreshed by Foreman. Agents never see it, AI employees can only read Notion, and removing the connection ends its access at Notion. ([#284](https://github.com/elite-build/foreman/pull/284))

### Fixed

- On Windows, **Add a repository** can now clone a repository with very deep folders; before, the checkout stopped with "Filename too long". To finish a clone that already failed, run `git config core.longpaths true` and then `git restore --source=HEAD :/` in its folder. ([#287](https://github.com/elite-build/foreman/pull/287))
- Screen readers no longer re-read Home's **Needs you** list every minute; they announce only a change in how many things need you. ([#281](https://github.com/elite-build/foreman/pull/281))
- **New workspace** keeps what you typed when you close it and brings it back with **Draft kept · Discard**. A click outside it no longer closes it. ([#281](https://github.com/elite-build/foreman/pull/281))
- **Blocked sites** in Settings saves when you leave the field instead of dropping unsaved edits, and **Reset** can be undone. ([#281](https://github.com/elite-build/foreman/pull/281))
- After you jump to a setting from search, keyboard focus is on that setting. ([#281](https://github.com/elite-build/foreman/pull/281))

### Added

- **Settings → Connections → Integrations → MCP servers**: add Notion, Sentry, Atlassian or any hosted MCP server once, sign in once in your browser (or with a key), and every agent in the repositories you choose gets its tools. Claude Code, Codex, OpenCode and the chat agents are all supported, on macOS and Windows. ([#285](https://github.com/elite-build/foreman/pull/285))
- **Tools…** on an MCP server sets what agents may do: **Read only**, **Read, and ask before changes** or **Read and write**, or Allow, Ask or Off for any one tool. It also shows what each tool costs an agent in tokens and the recent calls. Tools a server adds later start off until you look. ([#285](https://github.com/elite-build/foreman/pull/285))
- **Repository settings → Integrations** turns each MCP server on or off for that repository. While it's on, your own Claude Code or Codex server for the same service is switched off there unless you choose **Let it run too**. ([#285](https://github.com/elite-build/foreman/pull/285))
- **Settings → Integrations → Add Notion workspace**: **Sign in with Notion** opens Notion in your browser, where you choose the workspace and pages agents may see. Agents in repositories that use it get Notion's tools, read only unless you choose **Read and write**. ([#284](https://github.com/elite-build/foreman/pull/284))
- `foreman connections add notion` signs in to Notion from the terminal by opening your browser. ([#284](https://github.com/elite-build/foreman/pull/284))
- A chat's message box has a microphone button beside **Send**. Press it to dictate into the box and press it again to stop; the words heard so far show under your text, and nothing is sent until you press Enter. ([#279](https://github.com/elite-build/foreman/pull/279))
- With the caret in a message box, the line under it names the dictation keys (Ctrl+Alt+V, or Cmd+Option+V on macOS). ([#279](https://github.com/elite-build/foreman/pull/279))
- The chat's scrollbar marks each message you sent. Hover a mark to read the message, or click it to go there. ([#283](https://github.com/elite-build/foreman/pull/283))
- When you scroll up in a chat, **Your message** and **Latest** buttons take you back. **Latest** counts what arrived while you were up, and the scrollbar marks where it starts. ([#283](https://github.com/elite-build/foreman/pull/283))
- Every command is in the menu bar with its shortcut, on macOS and Windows, and **Settings…** is in the macOS app menu. On Windows the menu bar is now always shown. ([#281](https://github.com/elite-build/foreman/pull/281))
- With the system's **Increase contrast** setting on, panel edges and secondary text are stronger. ([#281](https://github.com/elite-build/foreman/pull/281))
- The space's name at the top of the sidebar list opens a menu of every space, with what waits in each, **Add a repository or organization** and **Manage spaces…**. ([#286](https://github.com/elite-build/foreman/pull/286))

### Changed

- Foreman starts faster: the window loads only the language it shows, and the full icon set and the list of workspace namesakes load only when needed. ([#280](https://github.com/elite-build/foreman/pull/280))
- While agents work, the diff, git status and branches open sooner, and Foreman starts fewer git processes for checkpoints and organization memory. ([#280](https://github.com/elite-build/foreman/pull/280))
- While agents work, the window is sent only what changed in the app's state, rather than all of it several times a second. ([#280](https://github.com/elite-build/foreman/pull/280))
- The space you're in holds its **Inbox**, **Work**, **Team** and **Channels** in a card on the rail, so which space is shown is clear at a glance, even with the list hidden. Before, only a slightly heavier outline on its tile said so. ([#286](https://github.com/elite-build/foreman/pull/286))
- Settings is one page per category (11 instead of about 72 pages) and reopens where you left it; **Quick** is shown the first time. ([#281](https://github.com/elite-build/foreman/pull/281))
- The rail's foot holds **Automations**, the **Assistant** and Settings. The command palette, keyboard shortcuts, **Report a problem** and the tour are now under the Settings gear. ([#281](https://github.com/elite-build/foreman/pull/281))
- The open workspace is marked by a bar at its row's edge, and the message box has a clear edge and a blue focus ring. ([#281](https://github.com/elite-build/foreman/pull/281))
- Interface labels are larger (13px), and the buttons in bars are 28px. ([#281](https://github.com/elite-build/foreman/pull/281))
- Hiring an employee lists what it does that leaves the computer and can't be undone, and **You** shows as your initial rather than a hard hat. ([#281](https://github.com/elite-build/foreman/pull/281))
- **New organization** takes two steps: name and folder, then people. ([#281](https://github.com/elite-build/foreman/pull/281))
- Chat tabs that don't fit go in a **+N** menu, and the side panel's title says where the branch stands (**3 not committed**). ([#281](https://github.com/elite-build/foreman/pull/281))
- In the **Flow** and **Lineage** tabs, steps are listed with **Open graph** for the drawing, and graph titles use the interface font and wrap. ([#281](https://github.com/elite-build/foreman/pull/281))
- Messages say **this computer** instead of **this Mac**. ([#281](https://github.com/elite-build/foreman/pull/281))
- The chat's scrollbar is quieter: a faint band instead of the system scrollbar. ([#283](https://github.com/elite-build/foreman/pull/283))
- The first time you dictate from a chat without the speech model, Foreman offers the download there, with its size and source, and starts listening when it's ready. Before, it showed an error that pointed to **Settings › Accessibility**. ([#279](https://github.com/elite-build/foreman/pull/279))

### Development

- Added **ScrollMarks** to the design system, a scrollbar that marks where things are in what it scrolls. ([#282](https://github.com/elite-build/foreman/pull/282))
- One command table drives both shortcuts and the native menus (`shared/menuBar.ts`, `shared/shortcutKeys.ts`), and new `ui/` variants are documented in `docs/design-system.md`. ([#281](https://github.com/elite-build/foreman/pull/281))
- New performance meter timings `git.wait`, `git.wait.view` and `state.patch`, and the count `state.patched` (docs/telemetry.md). ([#280](https://github.com/elite-build/foreman/pull/280))
- A `space-menu` screen in the screenshot fixture shows the space switcher open. ([#286](https://github.com/elite-build/foreman/pull/286))
- Nightly's secret scan allows the keyboard chord in `src/shared/shortcutKeys.ts` and the fake token in `tests/hostedMcp.test.ts`, and a `state.json` write test no longer fails when the newer save lands first. ([#289](https://github.com/elite-build/foreman/pull/289))

## 1.2.15 (2026-11-27)

### Before you update

- Flow cost bounds and AI employees' cost thresholds now count each turn's own cost. Before, they counted a chat's earlier turns again on every turn, so a loop or run often stopped well before its bound; now it runs until it actually reaches it. ([#275](https://github.com/elite-build/foreman/pull/275))

### Security

- With **Ask**, every approval an agent asks for now comes to you. Before, a reviewer set up in the agent's own configuration could answer it instead. ([#275](https://github.com/elite-build/foreman/pull/275))
- The one-time link that pairs a phone or browser now keeps its secret out of the request, so it no longer reaches server logs, proxies or browser history. A link made before updating no longer works; make a new one. ([#275](https://github.com/elite-build/foreman/pull/275))
- Foreman now deletes the temporary folders, each holding a copy of your Claude sign-in, that resuming a Claude chat could leave in your temp folder when Foreman quit before Claude did. ([#272](https://github.com/elite-build/foreman/pull/272))
- Agents using your browser only see and touch tabs in their workspace's **Foreman** tab group, and are refused on blocked sites: mail, Google and Microsoft sign-in, password managers and the Chrome Web Store by default (edit the list under **Blocked sites**). ([#271](https://github.com/elite-build/foreman/pull/271))
- Nothing asks before an agent clicks or submits a form in your browser, so give agents test accounts. AI employees, automations and flows never get a browser. ([#271](https://github.com/elite-build/foreman/pull/271))

### Fixed

- A link to a file in an agent's reply, such as Antigravity's link to the mock it just wrote, now opens the file; before, it looked like a link and did nothing. Ctrl-click (⌘-click on macOS) shows the file in its folder. ([#269](https://github.com/elite-build/foreman/pull/269))
- A message sent while Claude Code was running a command no longer ends the turn as **Completed** with the command marked **Failed** and the message unanswered. Claude now answers it in the same turn. ([#272](https://github.com/elite-build/foreman/pull/272))
- **Usage**, a tab's usage and the cost shown on each turn now count what each turn cost. Before, a chat's earlier turns were counted again on every turn, so totals could be several times too high. ([#275](https://github.com/elite-build/foreman/pull/275))
- At 200% zoom the workspace's name is no longer cut short while its branch still has room. ([#274](https://github.com/elite-build/foreman/pull/274))

### Added

- **Settings → Browser** lets agents in a workspace use one of your own browsers (Chrome, Edge or Brave) through the new **Foreman for Chrome** extension, whichever agent the workspace runs. Load the extension from **Show extension folder**, click its icon, then **Allow** the browser in Settings. ([#271](https://github.com/elite-build/foreman/pull/271))
- The menu that opens when you click the workspace's name picks the browser that workspace's agents use, or **No browser**. ([#271](https://github.com/elite-build/foreman/pull/271), [#274](https://github.com/elite-build/foreman/pull/274))
- **Settings → Experimental → Past chat search** (off by default) lets agents search this repository's earlier chats and read a turn they find, to reuse what an earlier chat worked out. ([#275](https://github.com/elite-build/foreman/pull/275))

### Changed

- The workspace header no longer has a row of buttons. **Compare**, **Hand to Priya**, **Export** and **Hand off** are in the menu that opens when you click the workspace's name, so the name and branch are no longer cut short. ([#274](https://github.com/elite-build/foreman/pull/274))
- The **Note** row under the chat tabs is now a **Note** button in the workspace header; click it to see and edit the note. ([#274](https://github.com/elite-build/foreman/pull/274))
- **Hand off** shows only once another computer is paired; before, it showed on every workspace. ([#274](https://github.com/elite-build/foreman/pull/274))
- **Settings → Agents** shows Claude Code 2.1.330 (the version Foreman bundles) as tested. ([#272](https://github.com/elite-build/foreman/pull/272))

### Development

- CI runs the test suite in four parts at once. Agents run only their branch's own tests before a PR, and a release relies on the latest Nightly and the bump PR's CI instead of local checks. ([#273](https://github.com/elite-build/foreman/pull/273))
- `npm run pr:screens -- capture --scenario channels` takes a pull request's screenshots of a project's channel at every stage it waits in, and `--scenario hire-employee` of adding an AI employee. ([#270](https://github.com/elite-build/foreman/pull/270))
- `npm run dev demo <scenario>` starts the demo with only what one area needs and opens on it; `--with` and `--without` add and leave out parts, and `npm run dev demo list` prints them. ([#270](https://github.com/elite-build/foreman/pull/270))
- The demo's channels move again: since parts took turns, every story's plan was refused and its channel ended stuck at planning. ([#270](https://github.com/elite-build/foreman/pull/270))
- A `steertool` recording covers a follow-up sent while a tool call runs (`npm run record:agent -- claude steertool`). ([#272](https://github.com/elite-build/foreman/pull/272))
- Nightly passes again. The extension's public key is allowed in the secret scan, replayed turns carry a `PATH` so ACP terminals find `node` on macOS, the fixture leak check ignores CI runner accounts, and a failed background save of `state.json` is logged instead of escaping as an unhandled rejection. ([#277](https://github.com/elite-build/foreman/pull/277))

## 1.2.14 (2026-11-25)

### Fixed

- **Save** in the file viewer no longer overwrites changes the agent made after you opened the file. It now stops and offers **Merge both** (when your edits and the agent's are on different lines), **Use the agent's** or **Keep mine**. ([#267](https://github.com/elite-build/foreman/pull/267))

### Added

- The file viewer colours code and marks the lines this branch changed. **Previous change** and **Next change** step through them, and with the caret on a change you see the lines it replaced and can **Revert this change**. ([#267](https://github.com/elite-build/foreman/pull/267))
- Select lines in the file viewer to **Explain**, **Change this**, **Ask…** or **Comment**, as in **Changes**. Review comments show on their lines. ([#267](https://github.com/elite-build/foreman/pull/267))

### Changed

- With no unsaved edits, the file viewer shows the agent's edits to the open file as they happen. Before, it kept showing the file as it was when you opened it. ([#267](https://github.com/elite-build/foreman/pull/267))

### Development

- `AGENTS.md` holds rules only; its tables of areas, environment variables and commands moved to `docs/map.md`. ([#266](https://github.com/elite-build/foreman/pull/266))
- `AGENTS.md` says how agents read less (search then read a range, which files never to read whole, when to start a fresh chat), and the AI employees, agents and flows guides open with a **Where to look** table. ([#266](https://github.com/elite-build/foreman/pull/266))
- `CodeEditor` gains `changes`, `tokenLines`, seven token kinds and an `info` mark tone; the screenshot fixture gains `file-view`, `file-view-peek` and `file-view-select`. ([#267](https://github.com/elite-build/foreman/pull/267))

## 1.2.13 (2026-11-24)

### Before you update

- **Gemini CLI** is no longer offered, because Google stopped serving it for personal accounts. Chats that ran on it continue on **Antigravity**, with the chat so far, and its models and choices move there too. ([#262](https://github.com/elite-build/foreman/pull/262))
- **Antigravity** needs `agy` 1.5.0 or later. With an older `agy`, Foreman shows a notice to update it. ([#262](https://github.com/elite-build/foreman/pull/262))
- A flow, persona or employee in your repository that names Gemini CLI (`gemini`) is reported as an agent Foreman doesn't know. Edit it to name another agent, such as `antigravity`. ([#262](https://github.com/elite-build/foreman/pull/262))

### Security

- A **Gemini API key** saved for Gemini CLI moves to Antigravity, unless Antigravity already has one, and is used only when Antigravity signs in with an API key. An auto-fix you approved for a Gemini CLI chat asks again. ([#262](https://github.com/elite-build/foreman/pull/262))

### Fixed

- **Antigravity** no longer shows as needing another install: it runs through `agy acp`, which comes with `agy`, instead of a separate ACP server. ([#262](https://github.com/elite-build/foreman/pull/262))

### Added

- **Antigravity** can sign in with a **Gemini API key** as well as your Google account. ([#262](https://github.com/elite-build/foreman/pull/262))
- A **folder button** beside **New workspace** opens **Open a folder**, **Clone from GitHub**, **Start a new repository** and your recent folders for the space you're in. ([#264](https://github.com/elite-build/foreman/pull/264))

### Changed

- The **+** under the spaces opens **Add to Foreman**, with a repository and the space it joins beside **New organization…**. Before, it opened New organization straight away; that is now one click further, in the same dialog. ([#264](https://github.com/elite-build/foreman/pull/264))
- A repository you add while an organization is shown joins that organization. Before, opening a folder always added it to Personal; move one back from **Settings → Spaces**. ([#264](https://github.com/elite-build/foreman/pull/264))
- **Open project**, **Open GitHub project** and **Quick start** are now **Open a folder**, **Clone from GitHub** and **Start a new repository**. ([#264](https://github.com/elite-build/foreman/pull/264))
- **What's new** lists anything to do before updating first, then security, fixes, additions and changes, and leaves out notes meant only for contributors. ([#263](https://github.com/elite-build/foreman/pull/263))

### Development

- A pull request's release note has one line per effect, each starting with its section, and says what changed behaviour did before. ([#263](https://github.com/elite-build/foreman/pull/263))

## 1.2.12 (2026-11-23)

### Added

- **Settings → Data & usage → Langfuse** sends each turn's model calls, tokens, cost and tool calls, and Foreman's stalls and errors, to your own Langfuse project. It's off until you choose a project, and **Send earlier turns** sends the last 7, 30 or 90 days. Foreman says when that project isn't answering, or refuses its keys, when it starts, and the **Langfuse** settings show it until it answers again. ([#259](https://github.com/elite-build/foreman/pull/259), [#260](https://github.com/elite-build/foreman/pull/260))

### Changed

- A self-hosted Langfuse on this computer or your own network can use a plain `http://` address, such as `http://192.168.1.20:3000`. ([#260](https://github.com/elite-build/foreman/pull/260))

## 1.2.11 (2026-11-22)

### Added

- Codex's **GPT-6.2 Astra**, **GPT-6.2 Sol**, **GPT-6.1 Terra** and **GPT-6 Luna**, and Claude's **Fable 5.2**, can be picked without installing a newer Codex or Claude Code yourself. ([#256](https://github.com/elite-build/foreman/pull/256))

### Changed

- **Write a full prompt** now writes on the model the workspace starts on, for that model, and names a model for each part of the work (reading on the fastest, planning and checking on a stronger one) with the reason, so the work finishes sooner on fewer tokens. ([#256](https://github.com/elite-build/foreman/pull/256))

### Fixed

- **Write a full prompt**'s questions in **New workspace** can always be reached. They scroll in their own box while the message folds to one line with **Edit**, and **Skip questions** writes the prompt without answers. ([#257](https://github.com/elite-build/foreman/pull/257))

### Development

- One eval per kind of request checks the prompt writer's Goal, models and definition of done on Claude and Codex. ([#256](https://github.com/elite-build/foreman/pull/256))

## 1.2.10 (2026-11-21)

### Added

- In **New workspace**, **Write a full prompt** turns your first message into a fuller prompt for the agent you picked, after a few quick questions when your answers would help; **Undo** puts your message back. ([#249](https://github.com/elite-build/foreman/pull/249))
- **Always allow** on an OpenCode command (such as `git status *`) is remembered for the chat, across turns. ([#250](https://github.com/elite-build/foreman/pull/250))

### Changed

- **OpenCode** now runs through its own server, so OpenCode chats can be forked, restored to an earlier message, steered while working, planned with the **Plan** chip, and compacted with **/compact**. Its subagents show as rows you can stop. ([#250](https://github.com/elite-build/foreman/pull/250))
- The **New workspace** dialog starts with a **Repository** field showing the repository's folder, so it's clear where the workspace is created; you can type to find another repository. ([#247](https://github.com/elite-build/foreman/pull/247))

### Fixed

- With **Ask** or **Ask except edits**, OpenCode now asks before editing files or running commands; before, it went ahead without asking. ([#250](https://github.com/elite-build/foreman/pull/250))
- A Bash snippet in a chat reply no longer runs again each time you go back to its workspace; it runs only when you click **Run**. ([#248](https://github.com/elite-build/foreman/pull/248))
- An edit to a repository's `.foreman/settings.toml` saved right after another is no longer missed on Windows. ([#251](https://github.com/elite-build/foreman/pull/251))
- Quitting Foreman no longer reads its database after closing it. ([#251](https://github.com/elite-build/foreman/pull/251))

## 1.2.9 (2026-11-21)

Tagged but not released: its installers failed to package ([#254](https://github.com/elite-build/foreman/pull/254)). Its changes shipped in 1.2.10.

## 1.2.8 (2026-11-20)

### Fixed

- In **Work**, a repository with no open workspaces stays in the list, saying **No open workspaces.**, instead of disappearing until you create something in it. ([#245](https://github.com/elite-build/foreman/pull/245))

## 1.2.7 (2026-11-19)

### Added

- A project waiting for you shows an OS notification, counts on the tray and dock, appears on your phone and reaches Slack by your rules; clicking it opens the channel. ([#241](https://github.com/elite-build/foreman/pull/241))
- **Undo approval** takes back a check's approval while what it started is still running. ([#236](https://github.com/elite-build/foreman/pull/236))

### Changed

- Sidebar rows are two lines: what the workspace is for on the first, and what it is doing and since when, with its pull request and +/−, on the second. In **Work**, each repository is a card, set apart from the next, so it's clear which repository a workspace belongs to. ([#242](https://github.com/elite-build/foreman/pull/242))
- A message in a project's channel now goes to **Priya**, who answers, asks or replans; `@Name` reaches that person's running part instead of starting a second run. ([#237](https://github.com/elite-build/foreman/pull/237))
- In a project, parts that change the repository take turns, and only the part the plan names as publisher pushes or opens a pull request; the channel shows what was published, including pushes made from the shell. ([#238](https://github.com/elite-build/foreman/pull/238))
- **Hand to Priya** starts the project in a new workspace from yours, with or without your uncommitted changes, and leaves your workspace alone. ([#238](https://github.com/elite-build/foreman/pull/238))
- A project that changes code always ends with your **final check**, even a small one, and parts marked as checks pass or fail; a fail goes back to Priya. ([#240](https://github.com/elite-build/foreman/pull/240))
- Priya sees what each employee can do (access and shell), and a replan that changes who does a part, removes a check or waives a failed one waits for you. ([#240](https://github.com/elite-build/foreman/pull/240))
- Once you write a note at a part's check, **Send back** is the main button; your note and the mock you pick reach what starts next once, and Priya sees your decisions when she replans. ([#236](https://github.com/elite-build/foreman/pull/236))
- AI employees on Claude Code no longer run your own Claude Code hooks, plugins or personal MCP servers; your sign-in and provider settings still apply. ([#241](https://github.com/elite-build/foreman/pull/241))

### Fixed

- **Plan with what you have** keeps the answers you typed, and Ctrl+Enter in Priya's questions sends them instead of skipping. A plan or questions can no longer change under the card you're answering; long answers, summaries and mentions with spaces are no longer cut or lost. ([#236](https://github.com/elite-build/foreman/pull/236))
- Esc no longer stops a project, and **Stop** on a card asks first. **Stop** also ends work still finishing after a part reported done. ([#236](https://github.com/elite-build/foreman/pull/236), [#238](https://github.com/elite-build/foreman/pull/238))
- A project never silently moves to a fresh branch from main, and **Retry** on an employee's page no longer restarts work the project gave up on. ([#238](https://github.com/elite-build/foreman/pull/238))
- A finished run's chat is read-only and points you to the channel, so it can't answer from old context or change the project's branch on the side. ([#237](https://github.com/elite-build/foreman/pull/237))
- Questions asked in an organization's channel show there with their answers. ([#237](https://github.com/elite-build/foreman/pull/237))
- A channel says **Needs you** while anyone in it waits for you, the **Channels** tab counts it, and your own chats in a project's workspace show in the sidebar again. ([#237](https://github.com/elite-build/foreman/pull/237))
- A part taken as it is still waits for your check, a builder waits for the design it reads, approvals stay on the version you approved, and reworked mocks no longer disappear from the check. ([#240](https://github.com/elite-build/foreman/pull/240))
- Outages no longer use up a project's replans, **Pause** holds replans, and a crash or a retired Priya or owner no longer strands a project; **Add Priya** works after retiring her. ([#240](https://github.com/elite-build/foreman/pull/240))
- Moving a repository into an organization gives Priya access, and deleting or archiving a channel stops or refuses its work. ([#240](https://github.com/elite-build/foreman/pull/240))
- The final check shows what was actually published, and no screen promises that a pull request waits for your Send. ([#241](https://github.com/elite-build/foreman/pull/241))

### Security

- AI employees reach Slack and Linear only through Foreman's connections, where posts are held as set. ([#241](https://github.com/elite-build/foreman/pull/241))

### Development

- `npm run dev` installs dependencies and Electron's binary itself when a checkout has none, so a new workspace starts with one command. ([#243](https://github.com/elite-build/foreman/pull/243))

## 1.2.6 (2026-11-19)

### Added

- **Settings** opens on **Quick**, tiles for the settings you change most (the model and account for new chats, theme, zoom, notifications and more). **Choose tiles** picks which show and in what order. ([#235](https://github.com/elite-build/foreman/pull/235))
- Folders that aren't git repositories can be added with **Add without git**. Their workspace works in the folder itself, without branches, diff or checkpoints. ([#231](https://github.com/elite-build/foreman/pull/231))
- **Settings → Spaces → Link to GitHub…** pushes an organization's memory to a new private GitHub repository or one you name, after every change, with **Push now** and **Unlink**. ([#226](https://github.com/elite-build/foreman/pull/226))
- Organizations can pick an icon in **Settings → Spaces**; without one, an organization takes the icon of its repository of the same name. ([#227](https://github.com/elite-build/foreman/pull/227))
- A flow file can name the jobs it does (`jobs = ["fix", "build"]`) and when to choose it (`when = "…"`). ([#232](https://github.com/elite-build/foreman/pull/232))

### Changed

- The **sidebar** is a rail of spaces and modes. Each space is a named tile with its icon; **Inbox**, **Work**, **Team** and **Channels** are tabs under them; the list beside them shows the picked mode. ([#227](https://github.com/elite-build/foreman/pull/227))
- Sidebar rows show what each workspace is for (its task or first chat's title), not its generated name; the name and branch are in the row's hover card. ([#227](https://github.com/elite-build/foreman/pull/227))
- "Needs you" is a ring around a dot instead of a triangle, and a failed turn is a dot with a cross. Green and red +/− counts and the resource usage line in the sidebar are on by default. ([#227](https://github.com/elite-build/foreman/pull/227))
- The sidebar's **+** menu is now **New**, a button under the sidebar's top row that makes what the mode is about (**New workspace**, **New employee** or **New project**). Its **▾**, or Ctrl+Shift+N, opens a list of everything to make in the middle of the window. Home's own **New workspace** and **Import…** buttons are gone, and forgetting one recent folder from the old **+** menu is no longer offered. ([#230](https://github.com/elite-build/foreman/pull/230))
- The gear at the foot of the sidebar opens the first six **Quick** tiles over your work; **All settings** (Ctrl+,) opens Settings. ([#235](https://github.com/elite-build/foreman/pull/235))
- **Automations** asks **I want to…** when Flows are on, and lists only the flows that do the job you pick. Each says when to choose it, how often it stops for you and how its last run went, with the flow drawn big enough to read. **Schedules** have their own tab instead of a side panel. ([#232](https://github.com/elite-build/foreman/pull/232))
- The terminal panel's **+** opens a terminal in your shell with one click. The arrow beside it lists your shells, each with its own icon and your default marked, and your saved commands, each on one line showing the command without the variables it sets. ([#234](https://github.com/elite-build/foreman/pull/234))
- **New organization** no longer asks about or shows the memory repository, and it no longer appears in the sidebar, the space switcher or Settings' repository list. ([#226](https://github.com/elite-build/foreman/pull/226))

### Fixed

- **Check out an existing branch** opens a branch that's already checked out where it is (the repository folder, its worktree, or the workspace that already has it) instead of refusing it. ([#231](https://github.com/elite-build/foreman/pull/231))
- On Windows, **Run** on a chat's bash block uses Git Bash, so commands such as `python` and paths such as `C:/…` work instead of failing in WSL. ([#228](https://github.com/elite-build/foreman/pull/228))

### Development

- **npm run dev demo** shows two organizations, eight repositories, channels at every stage and two flow runs, with work that waits out a usage limit and goes on by itself. ([#233](https://github.com/elite-build/foreman/pull/233))

## 1.2.5 (2026-11-18)

### Changed

- Opening a channel takes you to its newest post and the message box instead of its first post. ([#222](https://github.com/elite-build/foreman/pull/222))
- Every **AI employee** gets a shell by default (turn it off in **Edit**) and every MCP server a workspace's agent has, and can push and open pull requests itself, with nothing waiting for an approval when unattended. ([#223](https://github.com/elite-build/foreman/pull/223))
- **AI employees** have no limits: no runs a day, minutes, cost threshold, one-run-at-a-time rule, pause after failed runs, hand-off limits or minimum time between scheduled runs. A chain of hand-offs still stops after 20 runs until you raise it. ([#223](https://github.com/elite-build/foreman/pull/223))
- The sidebar is decluttered: **Find** is a ⌕ in the top row that opens the search box in place, and everything you can add (workspace, repository, employee, channel, automation, organization) is in one **+** menu. Every section header folds the same way, and **Team page** and **All channels** are links under their lists. ([#224](https://github.com/elite-build/foreman/pull/224))
- In the sidebar, the team shows as a row of hats, and channels and workspaces take one line each; hover or Tab to a workspace to see its repository, branch and age. ([#224](https://github.com/elite-build/foreman/pull/224))

### Fixed

- A folded comparison or flow-run group in the sidebar shows ▲ when something inside needs you. ([#224](https://github.com/elite-build/foreman/pull/224))

## 1.2.4 (2026-11-17)

### Added

- A project part that designs screens draws them as HTML mocks, two options each, in the project's mocks folder, and the channel shows a button for each that opens it in your browser; the **UX designer** (Uma) now draws mocks for what she proposes. ([#219](https://github.com/elite-build/foreman/pull/219))
- A mock an AI employee saves in memory shows in its channel or task as a button, such as **Open sidebar-simplify/index.html in your browser**, that opens it in your browser, and the **Memory** view has **Open in browser** for an HTML file. ([#220](https://github.com/elite-build/foreman/pull/220))

### Changed

- Every AI employee, including **Priya** and the job templates, can change its organization's repositories, push and open pull requests without waiting for you. Existing employees are updated once, and keep their approval. ([#211](https://github.com/elite-build/foreman/pull/211))
- **Runs a day** and **Minutes a run** are optional and empty by default: an employee runs as often and as long as it needs unless you set a limit. ([#211](https://github.com/elite-build/foreman/pull/211))
- Every job template employee, including **Priya**, follows a prompt written for its job and gets better whenever a newer Foreman improves that prompt, without you approving it again. An employee's prompt is now its own file (`bots/<id>.md`); for a template employee, **Edit** shows the job's prompt and lets you add only what your organization wants on top. ([#215](https://github.com/elite-build/foreman/pull/215))

### Fixed

- On a project's questions card, **Send answers** no longer stays greyed out when an answer is missing: it goes to the question you missed and names any others. ([#213](https://github.com/elite-build/foreman/pull/213))
- Clicking a Foreman notification on Windows brings Foreman to the front again, restoring it when minimized. While Foreman is closed and agents keep running, clicking one opens Foreman. ([#214](https://github.com/elite-build/foreman/pull/214))
- A project's workspace no longer reappears in the sidebar's **Needs your attention** after each run, and what a project waits on is shown only in its channel. ([#216](https://github.com/elite-build/foreman/pull/216))
- A note written at a project's check and sent with **Approve with note** now reaches the parts that start next, and a note on the plan or final check can only be sent with **Send back**, so it's never silently dropped. ([#218](https://github.com/elite-build/foreman/pull/218))
- Foreman deletes temporary files it left behind after a crash, once they are a day old. ([#217](https://github.com/elite-build/foreman/pull/217))

### Development

- Test runs no longer leave folders in the system temp folder. ([#217](https://github.com/elite-build/foreman/pull/217))

## 1.2.3 (2026-11-17)

### Added

- **New employee** opens on **Pick a job**: choose one of Foreman's fifteen jobs and **Add** makes that employee approved and ready at once; **Write your own** keeps the Generate way. ([#204](https://github.com/elite-build/foreman/pull/204))
- The program manager asks you her questions before she plans, all on one card: answer each, or tell her to **Plan with what you have**. For a large project she assumes nothing she could ask. ([#205](https://github.com/elite-build/foreman/pull/205))
- A project's plan is drawn as a workflow, with what the program manager understood, when it is done, what is out of scope and any assumptions to check, and `plan.md` carries the same, with the questions and your answers. ([#205](https://github.com/elite-build/foreman/pull/205))
- A project's **Parts** card can show the parts as a map (**List | Map**): what runs at the same time, what waits for what, and where each part is; selecting a part takes the channel to its newest post. ([#208](https://github.com/elite-build/foreman/pull/208))
- The **Team** page shows **Hand-offs outside projects**: each chain of work one employee handed to another, drawn as a map with the actions waiting for you on it. ([#208](https://github.com/elite-build/foreman/pull/208))
- A project's channel shows who is at work on it now, on what and for how long, with **Watch** to open their chat, or **Nothing running** when no one is. Its row in the sidebar and on the **Channels** page shows a turning ring while someone works. ([#209](https://github.com/elite-build/foreman/pull/209))
- The sidebar's groups, such as **Needs your attention** and **Agents working**, now fold under cards like **Channels**, remembered across launches; a folded **Needs your attention** still shows how many need you. ([#203](https://github.com/elite-build/foreman/pull/203))

### Changed

- Employees picked from a job template follow a prompt written for their job: how it is done, what they hand back, when they ask, and they no longer claim tests passed when nothing ran. ([#210](https://github.com/elite-build/foreman/pull/210))
- A project started in a channel keeps its workspace in the channel. It no longer appears under the sidebar's or **Home**'s workspaces unless it needs you. ([#207](https://github.com/elite-build/foreman/pull/207))
- Once a plan is in effect, its table shows each part's **State**. ([#208](https://github.com/elite-build/foreman/pull/208))

### Fixed

- An organization's project no longer stops with "Maximum of 10 chats per workspace" after about ten employee runs; a workspace can now keep up to 100 chats open. ([#206](https://github.com/elite-build/foreman/pull/206))

### Development

- A `project-parts` screen in the screenshot fixture. ([#208](https://github.com/elite-build/foreman/pull/208))

## 1.2.2 (2026-11-16)

### Added

- **New organization** lets you pick ready employees as well as Priya, from fifteen job templates such as software engineer and UX designer: press a job's chip to add them, hover or focus it to see what the job does, or open **Compare jobs…** to see them all as cards. They're approved with the organization. ([#201](https://github.com/elite-build/foreman/pull/201))

## 1.2.1 (2026-11-16)

### Added

- The **Channels** row has a **+** that starts a new channel with @Priya, and each channel has a menu to **Rename**, **Archive** or **Delete** it; deleting one still going stops it first, and its files stay unless you choose otherwise. ([#199](https://github.com/elite-build/foreman/pull/199))
- **All channels** opens a page with every channel of the organization, archived ones too, to search, filter, and archive or delete several at once. ([#199](https://github.com/elite-build/foreman/pull/199))
- **New organization** can **Keep its repositories in one folder**: its memory repository is made there, and while the organization is showing, **Clone** and **Quick start** put new repositories there and add them to it. ([#197](https://github.com/elite-build/foreman/pull/197))

### Changed

- A closed channel is archived after two weeks instead of disappearing, and can be restored. ([#199](https://github.com/elite-build/foreman/pull/199))
- An agent's **question** card is about half as tall: the question is its title, each tab shows your answer, and the options are a compact list with their descriptions beside them. ([#196](https://github.com/elite-build/foreman/pull/196))

## 1.2.0 (2026-11-16)

### Added

- Every organization has a program manager, **Priya**. Tag `@Priya` in the organization's channel under **Channels** to start a project: she plans it, proposes employees when nobody fits, and the parts run with your checks where she plans them. ([#194](https://github.com/elite-build/foreman/pull/194))
- A project's channel shows its plan, each part's result and file, and what waits for you; `@Name` there asks anyone who worked on it a follow-up. ([#194](https://github.com/elite-build/foreman/pull/194))
- **Hand to Priya…** in a workspace's header hands her a workspace that grew into a project, with its chat and branch. ([#194](https://github.com/elite-build/foreman/pull/194))
- **Ask a follow-up** on an employee's finished task. ([#194](https://github.com/elite-build/foreman/pull/194))

### Changed

- **New organization** shows **Your team**: you and Priya. ([#194](https://github.com/elite-build/foreman/pull/194))

## 1.1.1 (2026-11-15)

### Changed

- While an agent works, the message box's button stays **Steer** or **Queue** and Stop is a small ■ beside it, appearing a moment into the turn, so a double-click on send can no longer stop the turn it just started. Esc still stops at once. ([#190](https://github.com/elite-build/foreman/pull/190))
- The list of files and commands under a turn's **Completed** line starts folded on every turn, the latest one too; click the line to open it. ([#191](https://github.com/elite-build/foreman/pull/191))

## 1.1.0 (2026-11-15)

### Added

- **AI employees**: organizations with their own memory repository, and employees you describe in a sentence, approve, and ask for work, or start on a schedule or an event. They work in fresh workspaces, remember what they learn, hand work to each other, and hold pushes, pull requests, Slack posts and Linear changes for you in **Needs you**. Make an organization from the **Personal ▾** switcher at the top of the sidebar: **New organization…** asks only for a name and which repositories to bring. ([#183](https://github.com/elite-build/foreman/pull/183), [#184](https://github.com/elite-build/foreman/pull/184))

### Changed

- When an agent asks for an approval, a question or a plan review, its card docks **above** the message box, so what you were typing stays, and Enter in the box never answers it; **F6** moves to the card. ([#187](https://github.com/elite-build/foreman/pull/187))
- An approval spells out a command part by part, marks anything that **leaves this computer**, and says exactly what **Always allow** adds. ([#187](https://github.com/elite-build/foreman/pull/187))
- Background shells and subagents now show in one block above the composer: what each one is doing, how many are done, the time the turn has run, a subagent's **Latest steps**, and **Stop** on a subagent. ([#186](https://github.com/elite-build/foreman/pull/186))
- One count of what needs you per space, shared by the sidebar, the rail, the space switcher, **Team** and **Home**, and held pushes and memory proposals are included. ([#187](https://github.com/elite-build/foreman/pull/187))
- The sidebar's space switcher is its heading, **Automations** and **Assistant** share a row, **Team** is one row, and employee runs show their hard hat; the list starts much higher. ([#187](https://github.com/elite-build/foreman/pull/187))
- **Home** leads with what needs you, filtered by space, and folds **Get started** to one row. ([#187](https://github.com/elite-build/foreman/pull/187))
- Each turn ends with a receipt of its outcome, files and commands; a failed turn leads with its cause and **Retry**. ([#187](https://github.com/elite-build/foreman/pull/187))
- The send button says what Enter will do (**Send**, **Steer**, **Queue**), and the context meter shows what's left before compacting. ([#187](https://github.com/elite-build/foreman/pull/187))
- The **Team** page shows a column per employee; an employee's page and its run show its decisions; a draft employee is approved from its own page. ([#187](https://github.com/elite-build/foreman/pull/187))
- **Settings** shows one short page per menu entry, with **Previous** / **Next**, search results with current values, and a **Devices** category. ([#187](https://github.com/elite-build/foreman/pull/187))
- A flow run's panel opens with the flow's name, how it ended, its time and cost, and the graph's loops and zoom in a bar above it. ([#187](https://github.com/elite-build/foreman/pull/187))
- In a narrow window or at 200% zoom the workspace list folds to the rail and the side panel opens as a sheet. ([#187](https://github.com/elite-build/foreman/pull/187))

### Fixed

- **New workspace** and Ctrl+N no longer open on an organization's memory repository or another space's repository. ([#187](https://github.com/elite-build/foreman/pull/187))
- Plan review's Ctrl+Shift+Enter approves as its label says; Esc with an empty @ or / menu no longer stops the agent. ([#187](https://github.com/elite-build/foreman/pull/187))
- Windows shows shortcut keys as words (Ctrl+Shift+Enter) instead of Mac symbols. ([#187](https://github.com/elite-build/foreman/pull/187))
- The model picker's rows no longer run together, a count of one reads "1 needs you", a search with no matches no longer says "1 match", diffs no longer break words mid-identifier, **Run a flow** no longer lists a model twice, and the sidebar no longer scrolls sideways. ([#187](https://github.com/elite-build/foreman/pull/187))
- "Waiting for N background tasks to finish." now shows in the app's language. ([#186](https://github.com/elite-build/foreman/pull/186))
- On Windows, a workspace archived after an AI employee's run, a scheduled run or a merge no longer stays behind half-deleted when another program briefly holds its folder. ([#188](https://github.com/elite-build/foreman/pull/188))
- On Windows, a settings change made while another was being saved is no longer occasionally lost. ([#188](https://github.com/elite-build/foreman/pull/188))

### Development

- The design system gains **HardHat**, the avatar AI employees wear: the Foreman hard hat in one of twelve colours. ([#182](https://github.com/elite-build/foreman/pull/182))
- The screenshot fixture and `npm run dev demo` include an organization with AI employees and their work, and seven new fixture screens show them. ([#185](https://github.com/elite-build/foreman/pull/185))
- In `npm run dev demo`, a chat message that mentions "background" plays a turn with a background shell and subagent. ([#186](https://github.com/elite-build/foreman/pull/186))
- A `ui-review` skill (`.claude/skills/ui-review`) audits the app's screens against a rubric and mocks improvements. ([#187](https://github.com/elite-build/foreman/pull/187))

## 1.0.23 (2026-11-13)

### Fixed

- A background agent that Claude resumes now shows as its own subagent row, named for what it was asked, with **Stop** and what it did since resuming, instead of a plain **SendMessage** row. ([#178](https://github.com/elite-build/foreman/pull/178))
- Picking **Limits** or **Usage** in **Settings → Data & usage**, or in settings search, now scrolls to that section instead of leaving **Data & devices** on screen. ([#179](https://github.com/elite-build/foreman/pull/179))

## 1.0.22 (2026-11-12)

### Added

- **Accounts** in Settings → Agents for Claude Code, Codex and Cursor: more than one account per agent (such as work and personal), each with its own sign-in, config folder and key, chosen in the model picker's **Account** row, with a rule for whether a chat may move between accounts. ([#161](https://github.com/elite-build/foreman/pull/161))
- **Settings → Agents** shows each agent's capabilities: what works, what works another way, what isn't offered, and who enforces its permissions. ([#173](https://github.com/elite-build/foreman/pull/173))
- **Usage → Limits** shows each account's usage windows. A chat that hits a limit waits and resumes by itself when the limit resets, and can **Continue on another account**. ([#173](https://github.com/elite-build/foreman/pull/173))
- Switching agent or account in a chat shows **What Codex received** (or another agent's name), and agents can read the turns that were left out. ([#173](https://github.com/elite-build/foreman/pull/173))
- Subagents appear under their turn with their own **Stop**, and their approvals say which subagent asked. ([#173](https://github.com/elite-build/foreman/pull/173))
- **Codex** can plan: turn on **Plan**, review its plan, and it carries on to implement it once you approve. ([#162](https://github.com/elite-build/foreman/pull/162))
- Messages you send while **Codex** works now reach it in the running turn, instead of waiting for it to finish. ([#162](https://github.com/elite-build/foreman/pull/162))
- **Sign in with ChatGPT** in Settings › Agents › Codex signs in through the browser; the terminal stays as **Use a terminal instead**. ([#162](https://github.com/elite-build/foreman/pull/162))
- Codex chats can be forked, rewound, compacted, and given a goal. ([#173](https://github.com/elite-build/foreman/pull/173))
- Claude Code and Codex sessions on this computer can sign in to Foreman over MCP and start and message work, wait for turns and answer their workers' questions, at an access level you choose when you approve them in **Settings → Data & devices → Agents on this computer**. ([#170](https://github.com/elite-build/foreman/pull/170))
- An outside agent at **Auto** or **Never ask** can propose a schedule, which waits in **Automations** until you approve it. ([#170](https://github.com/elite-build/foreman/pull/170))
- `foreman service install` starts Foreman with no window whenever you log in, so schedules, flows and phones keep working without opening the app; `foreman service` and `foreman service uninstall` show and remove it, and `foreman service restart` stops it and starts it again, then waits for it to answer (`--force` restarts even with agents running). ([#167](https://github.com/elite-build/foreman/pull/167), [#169](https://github.com/elite-build/foreman/pull/169))
- Foreman started by the background service installs a downloaded update by itself once nothing is running and no window is open, then starts again in the background. It copies your data aside first: if the new version can't open it and start, your data is put back as it was, `foreman service` says how the last update went, and a version that failed isn't installed by itself again. ([#167](https://github.com/elite-build/foreman/pull/167), [#169](https://github.com/elite-build/foreman/pull/169))
- Run Foreman without a window with `--headless`, or keep it running in the tray after the last window closes with **Keep running without a window**. ([#163](https://github.com/elite-build/foreman/pull/163))
- Open the whole Foreman in a browser at `/app` on the phone's address, signed in from the phone dialog's **Browser** choice or `foreman phone link --browser`. ([#163](https://github.com/elite-build/foreman/pull/163))
- Pairing a phone now chooses what it may do: **Watch**, **Operate** or **Full control**. ([#163](https://github.com/elite-build/foreman/pull/163))
- `foreman phone` signs phones and browsers in from a terminal: `status`, `link`, `pending`, `approve`, `deny`, `revoke`. ([#163](https://github.com/elite-build/foreman/pull/163))
- The phone updates live as agents work instead of refreshing every few seconds, shows a reply as it is written, and says when it is reconnecting or has been signed out. ([#163](https://github.com/elite-build/foreman/pull/163))
- A paired phone can **Steer** a running turn or **Queue** a message, and **Send now** or **Delete** queued messages. ([#166](https://github.com/elite-build/foreman/pull/166))
- A paired phone can comment on a line in **Changes**, a removed line too (the comment quotes it for the agent), delete its comments and **Resolve** the agent's. The comments go with the next message. ([#166](https://github.com/elite-build/foreman/pull/166), [#168](https://github.com/elite-build/foreman/pull/168))
- A paired phone has a read-only **Terminal** tab that follows the workspace's terminals and run scripts as they print. ([#166](https://github.com/elite-build/foreman/pull/166))
- The phone's workspace menu shows how full the chat's context is, and the turns, agent time and cost of the chat and the workspace. ([#166](https://github.com/elite-build/foreman/pull/166))
- After a usage limit, a missed resume on the phone offers **Resume now** and **Dismiss**. ([#166](https://github.com/elite-build/foreman/pull/166))

### Changed

- With **Codex tool approvals** set to **Sandboxed**, Codex asks before leaving its sandbox instead of being stopped there. ([#162](https://github.com/elite-build/foreman/pull/162))
- Cursor, OpenCode and chat agents can **Interrupt and send** a follow-up, and their questions and terminal commands appear in the chat. ([#173](https://github.com/elite-build/foreman/pull/173))
- An agent that fails to start says why in one sentence, and Settings shows whether its version was tested, with **Update**. ([#173](https://github.com/elite-build/foreman/pull/173))
- A phone's **Terminal** tab shows each terminal as its tab on the computer does, so progress bars, Windows terminal repaints and full-screen programs such as `less` read correctly. ([#168](https://github.com/elite-build/foreman/pull/168))

### Fixed

- Rewinding a chat on Cursor, OpenCode or a chat agent keeps the conversation up to that point instead of starting with no history. ([#173](https://github.com/elite-build/foreman/pull/173))
- While set to **Steer**, a phone no longer says your diff comments go with the message; they wait for the next turn. ([#168](https://github.com/elite-build/foreman/pull/168))

### Security

- Pairing links and codes are shown only to devices with full control. ([#163](https://github.com/elite-build/foreman/pull/163))

### Development

- Adapter tests replay recorded agent traffic (`npm run record:agent`), and model-facing text has hand-run evals (`npm run evals`). ([#173](https://github.com/elite-build/foreman/pull/173))
- The Windows release build can be signed through SignPath Foundation once Foreman is approved; until then the Windows installer stays unsigned, and **CODE_SIGNING.md** explains the policy and how to verify a download. ([#175](https://github.com/elite-build/foreman/pull/175))
- `npm run check:security` passes again: it no longer flags the recorded agent fixtures' message IDs or the sanitizer test's dummy JWT. The persona template test passes on Windows checkouts that use CRLF line endings. ([#176](https://github.com/elite-build/foreman/pull/176))

## 1.0.21 (2026-11-09)

### Added

- **New flow** asks what the flow is called and where it starts: **Blank**, **Describe it**, or a copy of a flow. ([#121](https://github.com/elite-build/foreman/pull/121))
- Rename a flow, and edit its description, from the top of its page (the pencil, F2, or **Rename** in its menu and on its card); a built-in flow's card offers **Rename a copy…**. ([#121](https://github.com/elite-build/foreman/pull/121))
- Rename a step from the panel beside the graph; every edge, loop and step that names it follows, with **Undo**. ([#121](https://github.com/elite-build/foreman/pull/121))

### Changed

- The **Flow** tab's **Full screen** is now a button beside **Run** · **Context** · **Memory** · **Data**, where the graph's scroll bar can't cover it, and **Back to the panel** in the same spot puts the run back. ([#123](https://github.com/elite-build/foreman/pull/123))

### Fixed

- A workspace whose pull request merged shows **Archive** again when a test run has only changed a file's line endings, instead of **Create PR**. ([#122](https://github.com/elite-build/foreman/pull/122))

## 1.0.20 (2026-11-08)

### Changed

- **Full screen** for the terminal (Ctrl/⌘+Shift+J) and the **Flow** tab's run (its graph's full-screen button, or Ctrl/⌘+Shift+K) now puts it in the middle of the workspace with the chat beside it in the side panel's new **Chat** tab. It stays until you put it back, across restarts, and Esc no longer leaves it. ([#119](https://github.com/elite-build/foreman/pull/119))
- The **Flow** tab opens on the run's diagram, without the flow's name, state, times and row of steps above it that repeated what the diagram shows. ([#117](https://github.com/elite-build/foreman/pull/117), [#118](https://github.com/elite-build/foreman/pull/118))
- When you start a flow, every input it asks for (such as the **idea** for **From an idea to a feature**) has a text area to write in, not a one-line box. ([#114](https://github.com/elite-build/foreman/pull/114))

### Development

- `npm run dev demo` opens the development app on demo data (repositories, workspaces, chats, diffs and a flow run) with no network, kept between launches, and starts a flow run each time it opens so you can watch a flow move through its steps and wait at its gate; agents answer from a script. `npm run dev demo reset` starts it again from scratch. ([#113](https://github.com/elite-build/foreman/pull/113), [#116](https://github.com/elite-build/foreman/pull/116))
- `npm run test:changed` runs only the tests a branch's changes can affect, for a faster loop while working. ([#115](https://github.com/elite-build/foreman/pull/115))

## 1.0.19 (2026-11-08)

### Changed

- New workspace's **Flow** tab lists the repository's flows to pick from, and shows that the run starts in a new worktree. ([#111](https://github.com/elite-build/foreman/pull/111))
- A flow run's **Flow** tab says where the run is or where it stopped, shows its steps as a row marking what ran, where it is and what it hasn't reached, and **Why it stopped** opens the failed step's chat. ([#110](https://github.com/elite-build/foreman/pull/110))

### Fixed

- A flow run whose agent wasn't signed in now waits for you, and goes on when you sign in and press **Retry** in the step's chat, instead of ending as **Failed**. ([#108](https://github.com/elite-build/foreman/pull/108))
- An agent in a flow run's workspace can now say which step the run is at and why it stopped or is waiting, instead of guessing. ([#109](https://github.com/elite-build/foreman/pull/109))
- A run that ended short no longer ends at a cut-off "done · f…" on its graph; the end reads **failed**, **stopped**, **needs you** or **uncertain** in full. ([#110](https://github.com/elite-build/foreman/pull/110))

## 1.0.18 (2026-11-08)

### Added

- With **Flows** on, **Automations** has **Flows** and **Personas** tabs beside **Templates** and **Commands**. ([#104](https://github.com/elite-build/foreman/pull/104))
- Choose a flow run's models: **Faster**, **Balanced** or **Best** for the whole run, a model and effort per persona under **Who works on it**, or per step on **Steps**. Your choices are remembered per flow, and **Save to the flow** keeps them in a personal flow. A flow step can also set `effort` in its flow file. ([#105](https://github.com/elite-build/foreman/pull/105))

### Changed

- Running a flow opens a **Run a flow** page in **Automations**, with its inputs, models and approval in tabs beside the flow's graph; **Run** on a flow and the **Flow** tab in **New workspace** open it. ([#105](https://github.com/elite-build/foreman/pull/105))
- The built-in personas end the way a flow reads them, so a clean review no longer counts as undecided and a reviewer no longer tries to run tests in a step without a shell. ([#106](https://github.com/elite-build/foreman/pull/106))

### Development

- `docs/persona-template.md` is the template every built-in persona follows, with the review that produced it. ([#106](https://github.com/elite-build/foreman/pull/106))
- `npm run dev` in a Foreman workspace serves the renderer from the workspace's reserved port, so it no longer fails with `EACCES` when Windows has reserved port 5173. ([#103](https://github.com/elite-build/foreman/pull/103))

## 1.0.17 (2026-11-07)

### Added

- With **Flows** on, a flow opens as its own page on **Automations**. Its graph is drawn at a readable size with zoom and full screen, a selected step's details sit beside it, and **Assistant**, **Steps**, **TOML** and **Problems** tabs sit under it. The assistant proposes changes you see on the graph and apply only if you want them. ([#101](https://github.com/elite-build/foreman/pull/101))

### Changed

- The **Flow** and **Lineage** tabs draw readable graphs you can click to open a step's chat or checks. The **Flow** tab answers a waiting gate and says why a run stopped. ([#101](https://github.com/elite-build/foreman/pull/101))
- The **Run** dialog shows what to do beside what the run does, step by step. Each flow card shows its graph, and **Flows** can list every flow's runs. ([#101](https://github.com/elite-build/foreman/pull/101))

## 1.0.16 (2026-11-07)

### Added

- Ten built-in personas and eleven built-in flows, from **Test first** to **From an idea to a feature** (product manager, UX designer, developer and QA, with you deciding after each) and **Is this feature worth building?** (a report drafted by Opus and reviewed three times by Fable and a Codex model, with a consensus each round). ([#99](https://github.com/elite-build/foreman/pull/99))
- A persona can be allowed to write only inside chosen folders, such as `docs/features/`, with the shell off; a loop can run a set number of rounds and then move on; a flow can open its own draft pull request; a gate can show the file it asks about. ([#99](https://github.com/elite-build/foreman/pull/99))

### Changed

- Clicking a template in **Automations** opens it as its own page, with a wide prompt beside its schedules and recent runs; **Duplicate** and **Delete** are in its **⋯** menu. ([#93](https://github.com/elite-build/foreman/pull/93))
- Read-only review and decide steps in a flow can run on a Codex model, including GPT-6 Astra. ([#99](https://github.com/elite-build/foreman/pull/99))

### Fixed

- The **turns stopped when Foreman closed** warning on Home shows only on the repository those turns belong to, and **Review and retry…** lists and dismisses only that repository's turns. ([#94](https://github.com/elite-build/foreman/pull/94))
- Codex models show the context window Codex actually works with (272K for GPT-6 Astra instead of 200K), so the **context** meter and a flow's compact-when-full loop use the right size. ([#95](https://github.com/elite-build/foreman/pull/95))
- After a pull request merges, a workspace where work carries on for another PR offers **Create PR** again instead of **Archive and delete branch**. ([#96](https://github.com/elite-build/foreman/pull/96))
- A save of `state.json` could lose its temporary file to a flush at the same moment; each write now has its own. ([#99](https://github.com/elite-build/foreman/pull/99))

### Development

- Releases keep their installers and update files, so installed copies can update themselves from every release. ([#92](https://github.com/elite-build/foreman/pull/92))

## 1.0.15 (2026-11-06)

### Added

- **Flows**, off by default under **Settings → Experimental**: write a graph of agent steps with loops and gates once, run it from **Automations**, **New workspace**, a schedule, the assistant or the `foreman flow` command, and watch it through a **Flow** tab with Run, Context, Memory and Data lenses. ([#88](https://github.com/elite-build/foreman/pull/88))
- **Personas** for flow steps (architect, developer, QA engineer, designer built in; your own beside the flows), setting a step's instructions, read-only, what it is shown and how it ends. ([#88](https://github.com/elite-build/foreman/pull/88))
- Gates: a flow step where you decide, with **Continue**, **Send back with a note** and **Stop**, in Needs you and on the phone. ([#88](https://github.com/elite-build/foreman/pull/88))
- A **Lineage** tab on every workspace (with Flows on) that draws how its chats, turns, checks and pull request came about, and **Make a flow from this** to turn that history into a draft flow. ([#88](https://github.com/elite-build/foreman/pull/88))
- Click a file path in the chat to open it: pages open in your browser, pictures in your image viewer and code in your editor. **Ctrl-click** (**⌘-click** on Mac) shows the file in File Explorer or Finder, and right-click offers **Preview in Foreman** and **Copy path**. Programs and archives are only shown in their folder, never run. ([#86](https://github.com/elite-build/foreman/pull/86))
- Repositories in the sidebar get their own icon when they're added: the project's app icon or logo, its organisation's avatar, or a fitting icon, chosen once; one you pick or remove in **Repository settings → Misc** is kept. ([#87](https://github.com/elite-build/foreman/pull/87))

### Changed

- The repository rail shows tiles alone, and **Show repository names** (Ctrl+Shift+N, ⌘⇧N on macOS) widens it beside the workspace list to show each repository's name and what is going on in it; pressing it again narrows it. It replaces the Repositories drawer, which covered the list. ([#89](https://github.com/elite-build/foreman/pull/89))
- A repository that needs you shows a ▲ and a count on its tile in the rail. ([#89](https://github.com/elite-build/foreman/pull/89))

### Fixed

- `npm run pr:screens` no longer empties `node_modules` on Windows. ([#88](https://github.com/elite-build/foreman/pull/88))

### Security

- follow-redirects updated to 1.16.2, fixing [GHSA-mrwp-f3q8-3g9p](https://github.com/advisories/GHSA-mrwp-f3q8-3g9p) (credentials could follow a cross-origin redirect). ([#90](https://github.com/elite-build/foreman/pull/90))

### Development

- Agents asked to cut a release follow a new `create-release` skill, which writes the release's `CHANGELOG.md` entry from the merged PRs' release notes and uses it as the GitHub release's text. ([#83](https://github.com/elite-build/foreman/pull/83))
- A commit that uses a new design-system component before that component is on `main` is now blocked by the pre-commit hook, and agents are told to ask for the component first. ([#84](https://github.com/elite-build/foreman/pull/84))
- Pushing a branch that still holds a design mock (`mocks/`, `mockups/`, `mock*.html`) is refused, so mocks stay in the workspace and never reach a pull request or `main`. ([#85](https://github.com/elite-build/foreman/pull/85))

## 1.0.2 (2026-10-27)

### Added

- Foreman keeps checking for new releases (at start, on wake and on a schedule; Stable or Beta channel) and, on Windows, downloads them in the background and installs on restart or quit. The sidebar card and **Settings → General → Updates** show progress and choices, and **What's new** shows the release notes. The macOS app is ad-hoc signed, so it still opens the release page instead. Only copies from this version on can update themselves. ([#36](https://github.com/elite-build/foreman/pull/36))
- A progress strip (Committed → PR → Checks → Merged) in the side panel once a PR is merged, so a merged PR stands out. ([#34](https://github.com/elite-build/foreman/pull/34), [#35](https://github.com/elite-build/foreman/pull/35))

### Changed

- The archive dialog's branch has its own **Keep / Delete** row, so choosing no longer moves it between columns. The merged header remembers whether you last archived with or without deleting the branch. ([#35](https://github.com/elite-build/foreman/pull/35))
- Installer file names no longer contain spaces, and releases carry the update files (`latest.yml`, `latest-mac.yml`, the macOS zip and blockmaps). ([#36](https://github.com/elite-build/foreman/pull/36))

## 1.0.1 (2026-10-27)

### Fixed

- Plans from ACP agents (such as OpenCode) show in the chat again. The ACP SDK 2.0 bump had dropped the `plan_update` messages they're sent in. ([#32](https://github.com/elite-build/foreman/pull/32))
- The macOS app is ad-hoc signed, so a downloaded DMG can be opened with **Open Anyway** instead of being killed at launch. ([#31](https://github.com/elite-build/foreman/pull/31))

### Changed

- Electron 45 (from 44.9.3). ([#1](https://github.com/elite-build/foreman/pull/1))
- `@agentclientprotocol/sdk` 2.0.1 (from 1.8.0). Foreman uses its `/unstable` entry point, which matches how 1.8 behaved. ([#2](https://github.com/elite-build/foreman/pull/2), [#32](https://github.com/elite-build/foreman/pull/32))
- `lucide-react` 1.61.0 (from 1.57.0) and `@babel/parser` 8.0.7 (from 7.29.9). ([#3](https://github.com/elite-build/foreman/pull/3), [#5](https://github.com/elite-build/foreman/pull/5))
- A shorter README with screenshots. ([#30](https://github.com/elite-build/foreman/pull/30))

### Development

- `@types/node` stays on 22.x, the oldest Node Foreman supports (a bump to 26.x was reverted). ([#4](https://github.com/elite-build/foreman/pull/4), [#32](https://github.com/elite-build/foreman/pull/32))
- The viewed-marks test no longer fails on fast machines. ([#32](https://github.com/elite-build/foreman/pull/32))

## 1.0.0 (2026-10-27)

First release. Highlights:

- Foreman tells you when a newer version is released, and shows the running version in the sidebar footer. ([#27](https://github.com/elite-build/foreman/pull/27), [#28](https://github.com/elite-build/foreman/pull/28))
- CPU and memory stay flat when many agents run in parallel. ([#25](https://github.com/elite-build/foreman/pull/25))
- Tighter local CLI socket authorization and bridge input checks. ([#14](https://github.com/elite-build/foreman/pull/14))
- Screen capture stays refused when Electron reports it as display capture. ([#17](https://github.com/elite-build/foreman/pull/17))
- The vulnerable `zod` is out of the Vercel sandbox auth chain. ([#13](https://github.com/elite-build/foreman/pull/13))
- Composer and Daytona sandbox fixes on macOS. ([#7](https://github.com/elite-build/foreman/pull/7), [#9](https://github.com/elite-build/foreman/pull/9), [#10](https://github.com/elite-build/foreman/pull/10))
- A release process, manually started installer builds for macOS and Windows, and third-party notices generated from the packaged app. ([#12](https://github.com/elite-build/foreman/pull/12), [#24](https://github.com/elite-build/foreman/pull/24), [#26](https://github.com/elite-build/foreman/pull/26))

Full list: [v1.0.0 release](https://github.com/elite-build/foreman/releases/tag/v1.0.0).
