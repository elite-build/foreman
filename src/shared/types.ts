// The contract between the Electron main process and the renderer.
// Everything that crosses IPC is declared here so both sides stay in sync.
import type { PreviewProbe } from './previewProbe'
import type { AgentKind, EffortLevel, Loadout, ModelInfo } from './agents'
import type { DevicesInfo, PairedDevice, Transfer, WorkspaceTransfer } from './transfer'
import type { MobileAccess, MobileInfo } from './mobile'
import type { GithubLinkInfo } from './githubLink'
import type { UsageReport } from './usageReport'
import type { ExportInfo, ExportOptions, ExportSummary, ImportChoice, StageResult } from './portable'
import type { GitBackupConfig, GitBackupPreview, GitBackupRestoreChoice, GitBackupRestoreResult, GitBackupRunResult, GitBackupStatus } from './gitBackup'
import type { LanguageSetting } from './i18n'
import type { HiddenModels } from './modelVisibility'
import type { AgentCatalogView, AgentPrefs, ProviderKeyAgents, TerminalAgentRun } from './agentCatalog'
import type { SavedTerminalTab, TerminalTabSave } from './terminalTabs'
import type { ScriptShellChoice, ShellChoice, ShellDetection } from './shells'
import type { ViewSetting } from './views'
import type { ReportDiagnostics } from './reportProblem'
import type { KeepAwakeStatus } from './keepAwake'
import type { QuitPlan, StopRecord, StopReviewRow } from './stopSafely'
import type { DirListing } from './fileTree'
import type { ImagePreview } from './imageInfo'
import type { OpenInChoice, OpenInDetection, OpenInTarget } from './openIn'
import type { SavedCommand } from './savedCommands'
import type { FlowGateShow, FlowListing, FlowPickChoice, FlowRun, FlowRunPreview, FlowRunStart, FlowRunSummary, FlowSource } from './flows'
import type { PersonaList, PersonaListing, TurnPersona } from './personas'
import type { DockerLeft, DockerListing, DockerPreview, DockerRemoval } from './docker'
import type { CloudProviderId, PlanLimits, ProviderCapabilities } from './cloud'

export type { AgentKind, EffortLevel, Loadout, ModelInfo } from './agents'

export interface CustomPrompts {
  general: string
  createPr: string
  codeReview: string
  fixErrors: string
  resolveConflicts: string
  renameBranch: string
}

/** A saved prompt the user can insert into the composer. */
export interface PromptTemplate {
  id: string
  name: string
  // May contain {{placeholders}}; the first is selected after inserting.
  body: string
  // Offered, never run, on the answer to a message that came from this template.
  followUp?: TemplateFollowUp
  // Used only when this template starts a new chat (foreman run, New workspace, a new tab).
  // Inserting the template into an existing chat never changes that chat's model.
  startModel?: TemplateStartModel
  // From the repo's .foreman/templates (read-only, R-1); personal templates leave these out.
  source?: 'repo'
  repoId?: string
  // The file's git blob SHA, so a send can say which revision of the template it used.
  rev?: string
  // Path inside the repo, e.g. .foreman/templates/release-checklist.md.
  file?: string
}

export interface TemplateStartModel {
  agent: AgentKind
  model: string
  effort?: EffortLevel
}

/** "Continue to {title}…" on the answer: opens Continue in another chat with this prompt (and model) filled in. */
export interface TemplateFollowUp {
  title: string
  model?: Loadout
  prompt: string
}

/** A named command for the terminal panel's Run button (e.g. a dev server). */
export interface RunScript {
  name: string
  command: string
  // Lucide icon name.
  icon: string
  default?: boolean
  hidden?: boolean
  // Where this script serves a preview ($FOREMAN_PORT substituted). The Run panel can check that it responds, on localhost only.
  previewUrl?: string
  // Where it is defined; filled in when settings are resolved.
  source?: 'local' | 'shared'
  // A local script that replaces a shared one of the same name.
  overrides?: boolean
}

// O19: setup as ordered steps.
/** One named setup step. `timeoutSec` unset means no limit. */
export interface SetupStep {
  name: string
  command: string
  timeoutSec?: number
  // G3 · O19: consecutive steps with `parallel` run at the same time; the next step waits for the whole group.
  parallel?: boolean
}

// 'stopped': Stop setup ended it; 'skipped': an earlier step didn't pass, so it never ran.
export type SetupStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'timed-out' | 'stopped' | 'skipped'

/** What one step did in a workspace's latest setup run. Its output is in a log file next to the setup log. */
export interface SetupStepResult {
  name: string
  command: string
  timeoutSec?: number
  // G3 · O19: ran alongside the other steps of its group.
  parallel?: boolean
  status: SetupStepStatus
  startedAt?: string
  durationMs?: number
  exitCode?: number
  // Times it ran in this run (2 after an automatic retry or Retry failed step).
  attempts?: number
}

/** A workspace's latest setup run. Retry failed step continues the same run; Run setup again starts a new one. */
export interface SetupRun {
  id: string
  startedAt: string
  finishedAt?: string
  steps: SetupStepResult[]
}

/** A named command whose exit code counts as a check result (tests, lint, typecheck). */
export interface CheckCommand {
  name: string
  command: string
  // Where it is defined; filled in when settings are resolved.
  source?: 'local' | 'shared'
  // A local check that replaces a shared one of the same name.
  overrides?: boolean
}

export type CheckStatus = 'running' | 'passed' | 'failed' | 'timeout' | 'cancelled' | 'interrupted' | 'error'

/** What a check result was recorded against; a result is stale when any part differs now. */
export interface CheckFingerprint {
  // Git tree of the whole working tree (gitignored files excluded).
  tree: string
  // Hash of the command text.
  command: string
  // The settings layer that supplied the command.
  source: 'local' | 'shared'
}

/** One check's recorded result in a workspace. */
export interface CheckResult {
  name: string
  command: string
  status: CheckStatus
  exitCode?: number
  durationMs?: number
  startedAt: string
  // The full output, kept on disk.
  logPath: string
  fingerprint: CheckFingerprint
}

/** The latest run of the repository's checks in a workspace. */
export interface WorkspaceChecks {
  running: boolean
  results: CheckResult[]
  // The working tree changed since the results were recorded (kept current when the tree is looked at).
  stale?: boolean
  // What started this run (docs/loops-and-graphs.md, "What isn't recorded yet"). Absent on runs from before it was kept.
  startedBy?: CheckStartedBy
}

/** Who started a check run: the Git panel (or the phone), checks after a turn, a flow's checks step, or `foreman checks`. */
export type CheckStartedBy = 'user' | 'auto' | { flowRun: string; step: string } | 'cli'

/** A check command waiting for approval before its first run. */
export interface CheckConsentItem {
  name: string
  command: string
  // The command last run under this name in this workspace, when it changed.
  previous?: string
  source: 'local' | 'shared'
}

export interface CheckRow {
  name: string
  command: string
  source: 'local' | 'shared'
  result?: CheckResult
  // Never run, or recorded against a different tree, command or settings layer.
  stale: boolean
}

/** Configured checks and their results as of now. */
export interface ChecksStatus {
  configured: boolean
  running: boolean
  rows: CheckRow[]
  // Recorded results for checks that are no longer configured are left out.
}

export type RunChecksOutcome = { started: true } | { started: false; consent: CheckConsentItem[] }

export interface PreviewUrl {
  name: string
  // $FOREMAN_PORT and $((FOREMAN_PORT + n)) are substituted.
  url: string
}

/**
 * Everything a repository can configure for itself. Each value comes from the
 * first layer that sets it: this computer's repo settings, then the repo's committed
 * .foreman/settings.toml, then the user's settings, then the default.
 */
export interface RepoSettings {
  // A layer may still store one setup script (older state, `setup = "…"` in settings.toml); it is one step called Setup.
  // Resolved, this is the steps' commands, one per line: empty means there is no setup.
  setupScript: string
  // O19: setup as ordered steps, resolved from either form.
  setupSteps: SetupStep[]
  // Run a failed or timed-out step once more before setup stops. Off by default.
  setupRetryOnce: boolean
  // Resolved, the archive steps' commands, one per line (like setupScript): empty means there is no archive script.
  archiveScript: string
  // G3 · O19: the archive script as ordered steps (`[[scripts.archive.steps]]`), resolved from either form.
  archiveSteps: SetupStep[]
  runScripts: RunScript[]
  // Run by "Run checks"; empty means checks aren't configured.
  checks: CheckCommand[]
  // Globs; changed files matching one are flagged as sensitive. Gitignored files are never checked.
  sensitivePaths: string[]
  // Run the checks after a completed turn, once nothing else is working in the workspace. Off by default.
  checksAfterTurn: boolean
  // Warn on Home when the base branch has moved and now conflicts with committed work (needs git 2.38). Off by default.
  warnBaseMoved: boolean
  // Claude may offer up to three follow-up chips under a completed answer. On by default.
  suggestFollowups: boolean
  // 'exclusive' stops other workspaces' run scripts in this repo first.
  runMode: 'exclusive' | 'concurrent'
  autoRunAfterSetup: boolean
  // Gitignore-style patterns; matching gitignored files are copied into new workspaces.
  filesToCopy: string[]
  spotlightTesting: boolean
  previewUrls: PreviewUrl[]
  prompts: CustomPrompts
  deleteBranchOnArchive: boolean
  // O18: when archiving, `docker rm -f` the containers labelled foreman.workspace=<id>. Off by default.
  removeDockerContainers: boolean
  // G3 · O18: with it, also remove the containers' anonymous volumes (`rm -v`) and the networks they leave unused. Off by default.
  removeDockerExtras: boolean
  archiveOnMerge: boolean
  pushAutoSetupRemote: boolean
  // New workspaces default to working directly in the repository folder instead of a new worktree.
  workInRepoFolder: boolean
  envFiles: string[]
  // #2: add instructions about `foreman report` / `review` to new chats' system prompt. Off by default; this computer's layer only.
  teachAgents: boolean
  // #2: agents may use `foreman run` and `foreman send` (calls carrying a turn token are refused otherwise). Cooperative, off by default; this computer's layer only.
  agentsMayStart: boolean
}

export type RepoSettingKey = Exclude<keyof RepoSettings, 'prompts'> | `prompts.${keyof CustomPrompts}`
export type SettingSource = 'local' | 'shared' | 'user' | 'default'

/** Values saved on this computer for one repository; missing keys inherit. */
export type RepoLocalSettings = Partial<Omit<RepoSettings, 'prompts'>> & { prompts?: Partial<CustomPrompts> }

/** A patch to the local layer; null removes the value so it inherits again. */
export type RepoSettingsPatch = { [K in Exclude<keyof RepoSettings, 'prompts'>]?: RepoSettings[K] | null } & {
  prompts?: { [K in keyof CustomPrompts]?: string | null }
}

export interface ResolvedRepoSettings {
  values: RepoSettings
  // Where each value came from; keys left at their default are omitted.
  sources: Partial<Record<RepoSettingKey, SettingSource>>
  // Where the value would come from without this computer's override (for "Overriding …" labels).
  inherited: Partial<Record<RepoSettingKey, SettingSource>>
  // The committed settings file in use, if any (read-only in the app).
  sharedFile?: string
  sharedError?: string
}

export type RepoIcon = { kind: 'lucide'; name: string } | { kind: 'emoji'; value: string } | { kind: 'image'; dataUrl: string }

export interface Repo {
  id: string
  name: string
  rootPath: string
  // Evidence for matching this repository on another machine; never identity.
  remoteUrl?: string
  rootCommit?: string
  defaultBranch: string
  // The remote to push to, pull from and open pull requests against.
  remote: string
  hasOrigin: boolean
  // A folder that isn't a git repository, added as it is (addRepo's `plain`). Its one workspace works in the folder
  // itself: no branches, worktrees, diff, commits, checkpoints or pull requests. defaultBranch is ''.
  plain?: boolean
  // Before Integrations: the gh account (login) GitHub work in this repo ran as. Moved into
  // `integrations` once (Integrations.migrate) and never written again; still read from old backups.
  githubAccount?: string
  // githubAccount was picked by Foreman (only one signed-in account could push), not by the user.
  githubAccountDetected?: boolean
  // Which GitHub, Linear and Slack connections this repository uses (Repository settings → Integrations).
  // On this computer only; never read from settings.toml, so a committed file can't choose accounts.
  integrations?: import('./integrations').RepoIntegrations
  icon?: RepoIcon
  // Foreman has looked for an icon itself (main/repoIcons.ts), once: an icon removed afterwards stays removed.
  iconChecked?: boolean
  // The "Set up this repo" hint was dismissed (or used) for this repo.
  setupHintDismissed?: boolean
  // #17: auto review, approved on this computer through its consent dialog. Absent means off (the default); never read from settings.toml.
  autoReview?: AutoReviewConsent
  // Cloud workspaces on Vercel Sandbox: this repository's cloud settings and its base
  // build. On this computer only, like integrations; never read from settings.toml. Absent means never set up (cloudDefaults()).
  cloud?: RepoCloud
  // The organization this repository belongs to (docs/ai-employees.md §3); absent means Personal. Set only through
  // createOrganization, moveRepoToSpace and setOrganizationMemory; on this computer only (state.json).
  spaceId?: string
  local: RepoLocalSettings
  createdAt: string
}

// ---- cloud workspaces ----

/** A cloud workspace's sandbox as Foreman last saw it. `capped`: the session hit the plan's time limit during a turn. */
export type CloudStatus = 'creating' | 'running' | 'sleeping' | 'waking' | 'capped' | 'unresponsive' | 'archived' | 'gone' | 'failed'

/** The sandbox a cloud workspace lives in. Provider-neutral names: the renderer never sees the SDK's. */
export interface WorkspaceCloud {
  provider: CloudProviderId
  // The connection it was made with, when the repository chose one; absent: the provider's default connection.
  connectionId?: string
  // The provider's session cap when Foreman last asked (the capped banner and quit sheet say it); absent without a cap.
  maxSessionMs?: number
  // The sandbox name, foreman-ws-<workspaceId>.
  id: string
  status: CloudStatus
  region: string
  vcpus: number
  // The worktree inside the sandbox (/vercel/sandbox/repo).
  cwd: string
  sessionExpiresAt?: string
  lastActivityAt?: string
  error?: string
  // The base build it was forked from.
  buildId?: string
  // Phase 2: the Foreman version whose agent host bundle is in the sandbox (re-uploaded on wake when it differs).
  hostVersion?: string
  // A turn still runs in the sandbox but Foreman lost its connection to it: the banner offers Reconnect (Api.cloudReattach).
  disconnected?: true
}

/** One build of a repository's base sandbox (its "cloud computer"): the clone plus the install script, snapshotted. */
export interface CloudBuild {
  id: string
  snapshotId?: string
  status: 'building' | 'active' | 'failed'
  startedAt: string
  finishedAt?: string
  // The tail of the build's output.
  log?: string
  // The commit the clone was at.
  commit?: string
  error?: string
  // Phase 2: the Foreman version whose agent host bundle was installed in /vercel/foreman.
  hostVersion?: string
  // The provider (and chosen connection) the base was built on. Absent: Vercel, from before there were others.
  provider?: CloudProviderId
  connectionId?: string
}

/**
 * Phase 2: whether a cloud workspace can be made for a repository right now, so the dialog can say why not before
 * trying. `running` lists the sandboxes holding the slots when the soft limit is reached.
 */
export type CloudPreflight = (
  | { ok: true }
  | { ok: false; reason: 'limit' | 'unavailable' | 'disabled' | 'no-build'; running?: { workspaceId: string; name: string }[]; message: string }
) & { provider?: CloudProviderView }

/**
 * A repository's sandbox provider as the window sees it: which one, through which connection, and its limits and
 * capabilities as the provider reports them (the static defaults in shared/cloud.ts CLOUD_PROVIDERS when it can't be made).
 */
export interface CloudProviderView {
  id: CloudProviderId
  connectionId?: string
  connectionName?: string
  // The connection can be used now (no network was asked).
  ready: boolean
  limits: PlanLimits
  capabilities: ProviderCapabilities
}

/** One provider's usage this month (Settings → Remote workspaces), with its limits for the running bar. */
export interface CloudUsageView {
  provider: CloudProviderId
  usage: CloudUsage
  limits: PlanLimits
  capabilities: ProviderCapabilities
  // The provider's default connection, when there is one.
  connectionId?: string
  connectionName?: string
  running: number
}

export interface RepoCloud {
  enabled: boolean
  // Where its remote workspaces run. Absent: shared/cloud.ts repoProvider() (the user's default sandbox connection, else Vercel).
  provider?: CloudProviderId
  // A specific connection of that provider's service; absent or '': the service's default connection.
  connectionId?: string
  // One of the provider's capabilities().vcpuOptions.
  vcpus: number
  // '' for providers without regions.
  region: string
  // Sleep a workspace's sandbox after this long with no turn, terminal or focus.
  idleMinutes: number
  // After a session cap ends a turn, wake and continue without asking (phase 2).
  autoContinue: boolean
  // "Install software": bash, run once per base build with `set -euo pipefail`.
  installScript: string
  build?: CloudBuild
  // Running cloud workspaces of this repository at once (a soft limit).
  maxRunning?: number
}

/** Personal cloud settings (Settings → Remote workspaces). Absent means the defaults (shared/cloud.ts cloudSettings). */
export interface CloudSettings {
  enabled: boolean
  claudeAuth: 'setup-token' | 'api-key'
  // Stop (never delete) sandboxes tagged app=foreman that no workspace here owns, at launch.
  stopOrphansOnLaunch: boolean
  deleteSnapshotsOnForget: boolean
  // Running cloud workspaces across the app (a soft limit below the plan's concurrency).
  maxRunning: number
  // Opening a sleeping cloud workspace wakes its sandbox (PLAN §5 "wake on open"); off, it stays asleep until Wake or a turn.
  wakeOnOpen: boolean
}

/** What `sandbox.stop()` receipts added up to this month. */
export interface CloudUsage {
  // YYYY-MM, local time.
  month: string
  activeCpuMs: number
  stops: number
  // Provisioned memory (vCPUs × 2 GB × session hours), from receipts that carry the session's length and size.
  memoryGbHours?: number
}

// ---- environment variables ----

export type EnvScope = { kind: 'user' } | { kind: 'repo'; repoId: string }

export interface EnvVarRow {
  key: string
  // saved: stored by Foreman in this scope; file: from an env file; shared: from the repo's settings.toml.
  origin: 'saved' | 'file' | 'shared'
  file?: string
  // In an inherited list: hidden by a value set for the repository.
  overridden?: boolean
}

export interface EnvFileInfo {
  // As entered (may be relative or start with ~).
  path: string
  resolved: string
  count: number
  error?: string
}

export interface EnvView {
  vars: EnvVarRow[]
  files: EnvFileInfo[]
  // Repository pages only: read-only layers underneath.
  shared?: EnvVarRow[]
  inherited?: EnvVarRow[]
}

// 'history': the chat is readable but there is no worktree on this machine (imported); Activate provisions one.
export type WorkspaceState = 'creating' | 'setting-up' | 'ready' | 'setup-failed' | 'error' | 'archived' | 'history'
export type WorkspaceStatus = 'backlog' | 'in-progress' | 'in-review' | 'done' | 'canceled'

export interface HeldMessage {
  sessionId: string
  text: string
  at: string
  // The template the message came from, kept so its follow-up survives the hold.
  templateId?: string
  // Text of a GitHub issue or PR, attached as a file when the message is sent.
  intake?: IntakeFile
  // Files chosen with the message (absolute paths), copied into the workspace when it is sent.
  files?: string[]
  // Foreman sends it for a schedule or a flow run's first step; the message carries it as its receipt.
  origin?: MessageOrigin
  // docs/agent-access.md §4: started from a capped turn, so the turn it starts carries this cap.
  cap?: import('./agentAccess').TurnCap
}

/** A Linear issue as New workspace shows it, read with the repository's Linear connection. */
export interface LinearLinkInfo {
  issue?: import('./linearLink').LinearIssueSummary & { description: string }
  // The connection it was read with.
  connection?: string
  // The new branch it would get.
  branch?: string
  // Why it can't be used: no Linear here, another workspace's issue, not found.
  problem?: string
}

/** Untrusted text from outside (an issue or PR), kept apart from the instructions and sent as an attachment. */
export interface IntakeFile {
  name: string
  content: string
}

/** Turns, agent time and cost for one chat tab; cost is absent when the agent doesn't report it. */
export interface TabUsage {
  turns: number
  agentMs: number
  costUsd?: number
  // Why there is no cost, e.g. "Cost: n/a for Codex".
  costNote?: string
}

/** Per-tab usage and the workspace total, counting each turn once. Partial: some tab with turns has no cost. */
export interface WorkspaceUsage {
  tabs: Record<string, TabUsage>
  total: TabUsage & { partial: boolean }
}

/** A turn's start-to-end change touched files matching the repo's sensitive paths (or couldn't be compared). */
export interface SensitiveAlert {
  id: string
  sessionId: string
  turnId: string
  // The checkpoint refs compared: the turn's start and end.
  startRef: string
  endRef: string
  files: string[]
  // A checkpoint was missing, so nothing is known about this turn (never "clean").
  unavailable?: boolean
  at: string
}

export interface Workspace {
  id: string
  repoId: string
  name: string
  branch: string
  // The generated branch name; auto-rename only replaces this one.
  placeholderBranch?: string
  // The original catalog name, retained when the workspace/branch is renamed for its task.
  namesake?: string
  baseBranch: string
  // A local binding, absent while the workspace is history only (imported, no worktree here) and for cloud workspaces.
  path?: string
  // A cloud workspace: its worktree and agent live in this sandbox instead of a folder here.
  cloud?: WorkspaceCloud
  portBase: number
  // Foreman for Chrome (shared/browserLink.ts): the browser this workspace's agents use, a BrowserLinkInfo id, or 'none'.
  // Absent: Settings.browserDefault, else the first allowed browser that is connected.
  browser?: string
  state: WorkspaceState
  status?: WorkspaceStatus
  // #21: when the status was last set, for the board's Done window. Absent for statuses set before #21.
  statusAt?: string
  pinned?: boolean
  // Labels (shared/labels.ts): the ids of the labels this workspace wears, in the list's order. The window and the phone app show them.
  labels?: string[]
  // Save for later (later.ts): when it was saved, and when it comes back (none: it waits until taken out).
  later?: { at: string; until?: string }
  diffStat?: DiffStat
  error?: string
  // The first message, held because setup failed. It was never sent; "Start
  // anyway" sends it.
  heldMessage?: HeldMessage
  // The pull request this workspace checked out (in the base repository, owner/name), so a fork PR is found by number, not by branch name.
  // O2: gitlabHost (host[:port]) marks a GitLab merge request; repo is then the project's path and number its !iid.
  pullRequest?: { repo: string; number: number; gitlabHost?: string }
  // The pull request last seen for this branch (any lookup), so Home rows can say "PR #42".
  // #21: facts carries checks, review and conflicts as last read, with when, for the board's Ready to merge.
  prInfo?: { number: number; state: PullRequestInfo['state']; url?: string; facts?: import('./board').PrFacts }
  // Opt-in notifications about the pull request (CI failures, review comments) and their dedup state.
  prWatch?: PrWatch
  // #5: "Send CI failures to the agent automatically": what the user consented to, the fixes sent and why it stopped.
  autoFix?: AutoFix
  // #17: auto reviews of this workspace (newest last): running, ready or stopped, each tied to the tree it read.
  autoReviews?: AutoReview[]
  // Opt-in (a repo setting): what the last look at the moved base found. Notify only, never rebases.
  baseWatch?: BaseWatch
  // Results of "Run checks": evidence of what was run, not approval.
  checks?: WorkspaceChecks
  // Checks after a turn (a repo setting), while one is waiting for the workspace to go quiet, running, or held for approval. Not kept across restarts.
  autoChecks?: { state: 'waiting' | 'running' | 'needs-approval' }
  // Sensitive files changed during a turn, until dismissed or rewound.
  alerts?: SensitiveAlert[]
  // #2: what agents reported with `foreman report` / `review`: open needs-input, stuck and review requests, plus recent history.
  agentReports?: import('./agentReports').AgentReport[]
  // O19: the latest setup run, step by step.
  setupRun?: SetupRun
  // Files in Changes marked viewed; each only holds for the version it was marked at.
  viewed?: ViewedMark[]
  archiveCommit?: string
  // An existing worktree added from disk: archiving leaves its folder and branch alone.
  adopted?: boolean
  // Works in the repository folder itself, straight on its branch (no worktree). Always adopted too.
  direct?: boolean
  // Set when this workspace came from an export file.
  provenance?: Provenance
  // Variable names an import said this workspace needs; shown until set (values never travel).
  variablesToSet?: string[]
  // An imported history workspace that carries its branch and uncommitted work (a git bundle) for Activate.
  carried?: { branch: string; head: string; checkpointRef: string; files: number; omitted: number }
  // #130: the account each agent's new chats here start on (an instance id); absent: the agent's default account.
  agentInstances?: Partial<Record<AgentKind, string>>
  // Human-owned guidance shared by the workspace's tabs. Saving it sends nothing.
  note?: WorkspaceNote
  // Workspaces started together by Compare models share this id (the source workspace included).
  compareId?: string
  compare?: CompareMember
  // A hand-off to or from another computer in progress or unresolved (P-4). While set to frozen, handed-off or staged, nothing is sent, checked or run here.
  transfer?: WorkspaceTransfer
  // Created by a schedule: which one, and the run's occurrence id.
  scheduled?: { scheduleId: string; occurrenceId: string }
  // Created by a flow run (docs/loops-and-graphs.md): the run it belongs to.
  flowRun?: { runId: string }
  // Started by another chat (a workspace agent's start_task, `foreman new`/`run` from inside a turn) or the assistant.
  startedBy?: WorkspaceStartedBy
  // Integrations switched on or off for this workspace's turns; absent services follow the repository's defaults.
  integrations?: import('./integrations').WorkspaceIntegrations
  createdAt: string
  archivedAt?: string
  // Why it was archived. Absent on ones archived before this was kept, which were archived by hand.
  archiveReason?: ArchiveReason
  // "Keep" in Archived: the cleanup of auto-archived workspaces never deletes this one.
  keepArchived?: boolean
  // G3 · #13: the diff kept at archive time (its files are in a log file; this is the summary).
  archiveDiff?: { at: string; files: number; additions: number; deletions: number; truncated?: boolean }
  // G3 · O18: Docker containers the archive couldn't remove (or couldn't check), for Home's line until removed or dismissed.
  dockerLeft?: DockerLeft
  // An archive that stopped before deleting anything (its checkpoint or archive script failed). It needs you until the
  // archive is tried again or the workspace is kept, across restarts.
  archiveStopped?: { step: 'checkpoint' | 'script'; detail: string; at: string }
}

/** Why a workspace was archived: by hand, after its scheduled run completed, or after its pull request was merged. */
export type ArchiveReason = { kind: 'manual' } | { kind: 'run'; scheduleId: string } | { kind: 'merged'; number: number } | { kind: 'flow'; runId: string } | { kind: 'employee'; runId: string }

/** What deleting an archived workspace would lose that isn't anywhere else, for the delete dialog and the cleanup. */
export interface ArchivedWork {
  id: string
  branch: string
  // Delete removes this local branch: not the default branch, another workspace's, or one added from disk.
  deletesBranch: boolean
  // Commits on that branch not on `against` (the pushed branch, else the base); null when git can't say.
  unpushed: number | null
  against?: string
  // Uncommitted work saved only in the archive checkpoint.
  uncommitted: boolean
}

/** What happens to a scheduled run's workspace once the run completes. A run that fails, stops or needs you is always kept. */
export type AfterRun = 'keep' | 'archive' | 'delete-unchanged'

/**
 * A flow a schedule starts instead of a template (docs/loops-and-graphs.md): which flow, where it came from, its name as it
 * was when scheduled, and the values for its inputs (a scheduled run can't ask, so every input is filled in here).
 */
export interface ScheduleFlow {
  flowId: string
  flowSource: FlowSource
  flowName: string
  inputs: Record<string, string>
}

/** A template run later, on a cadence the user approved (R-5). Claude only, permission mode auto; never starts anything while Foreman is closed. */
export interface Schedule {
  id: string
  // What it runs: a template (every schedule made before flows), or a flow. One of the two is set.
  templateId?: string
  // As it was when scheduled, for rows that outlive the template.
  templateName?: string
  flow?: ScheduleFlow
  repoId: string
  baseBranch: string
  recurrence: 'once' | 'hourly' | 'daily' | 'weekly' | 'monthly'
  // Earliest eligible local calendar date in `timezone` (YYYY-MM-DD).
  startDate: string
  // 0 = Sunday … 6 = Saturday, as the wall clock of `timezone` says them.
  weekdays: number[]
  // Nominal monthly day; shorter months use their last day without changing this value.
  dayOfMonth?: number
  // HH:MM, 24 hour, wall clock in `timezone` (so it holds across daylight saving).
  time: string
  timezone: string
  model: string
  maxMinutes: number
  // After a completed run: keep its workspace (absent), archive it, or delete it when the run changed nothing (else archive).
  afterRun?: AfterRun
  // Archiving after a run also deletes the local branch.
  afterRunDeleteBranch?: boolean
  state: 'active' | 'paused' | 'finished'
  // Why it is paused, in words; `pausedKind` says what clears it. 'proposed': an outside agent proposed it
  // (docs/agent-access.md §7) and it has never been approved; only approving it (never resuming) lets it run.
  pausedReason?: string
  pausedKind?: 'user' | 'failures' | 'changed' | 'proposed'
  // A proposal: the outside sign-in that proposed it, by id and name as it was then (the sign-in may be revoked since).
  proposedBy?: { grantId: string; name: string }
  // The next planned run (ISO, UTC) while active.
  nextRunAt?: string
  consecutiveFailures: number
  // Hashes of what was approved: template text and revision, repo setup, checks, repo MCP config. Present on every
  // schedule except a proposal, which nobody has approved yet.
  approved?: ScheduleFingerprint
  approvedAt?: string
  createdAt: string
}

/** What the Schedule dialog sends: a template or a flow, one of the two. */
export interface ScheduleRequest {
  templateId?: string
  templateName?: string
  flow?: ScheduleFlow
  repoId: string
  baseBranch: string
  recurrence: Schedule['recurrence']
  startDate: string
  weekdays: number[]
  dayOfMonth?: number
  time: string
  timezone: string
  // Claude only: other agents can't pause for approvals. Anything else is refused.
  agent: AgentKind
  model: string
  maxMinutes: number
  afterRun?: AfterRun
  afterRunDeleteBranch?: boolean
}

export interface ScheduleFingerprint {
  // A flow schedule: its templates' texts and revisions.
  template: string
  setup: string
  // A flow schedule: with the commands its script steps run.
  checks: string
  mcp: string
  // A flow schedule only: the flow document and its personas, as its run approval has them (FlowFingerprint).
  flow?: string
  personas?: string
}

/** What a schedule's fingerprint stands for, in words: what the approval covers besides the cadence. */
export interface ScheduleSummary {
  // A template schedule's template; a flow schedule has `flow` instead.
  templateName?: string
  // The template file's revision (a repo template's git blob SHA); personal templates have none.
  templateRev?: string
  templateSource?: 'personal' | 'repo'
  // A flow schedule: what a run of the flow approves, as the Run a flow page shows it.
  flow?: FlowRunSummary
  repoName: string
  baseBranch: string
  // The repo's setup script as the run would use it ('' when there is none).
  setupScript: string
  checks: { name: string; command: string }[]
  // The repo's proposed MCP servers (names) and the accounts its integrations give a run (e.g. "linear: Work (read)").
  mcpServers: string[]
  integrations: string[]
}

export interface ScheduleFingerprintView {
  fingerprint: ScheduleFingerprint
  summary: ScheduleSummary
}

/**
 * One planned run. Written (and flushed) before anything launches, so a crash leaves a record.
 * needs-you: it asked for an approval or a question and was stopped for the human. uncertain: Foreman closed mid-run; never retried.
 */
export interface Occurrence {
  id: string
  scheduleId: string
  plannedAt: string
  startedAt?: string
  endedAt?: string
  state: 'starting' | 'running' | 'completed' | 'failed' | 'needs-you' | 'cancelled' | 'timed-out' | 'skipped' | 'uncertain'
  reason?: string
  workspaceId?: string
  sessionId?: string
  // A flow schedule's occurrence: the flow run it started, which says how it ends.
  flowRunId?: string
  // The run's turn hit a usage limit that resets inside its time budget: it waits for the armed resume, until this time.
  limitUntil?: string
}

export interface WorkspaceNote {
  text: string
  // r1, r2, ...: goes up by one on every save that changes the text.
  revision: number
  updatedAt: string
}

// Where an imported workspace or session came from.
export interface Provenance {
  exportId: string
  sourceMachine: string
  importedAt: string
  // Only from files made before shared exports went path-free; tool paths under it show relative to the workspace.
  sourceRoot?: string
}

export interface BranchInfo {
  name: string
  local: boolean
  // Exists on the repo's remote.
  remote: boolean
  isDefault: boolean
  // Path of the worktree that has it checked out, if any.
  checkedOutAt?: string
}

export interface WorktreeInfo {
  path: string
  branch?: string
  head: string
  // The repository's main checkout.
  isMain: boolean
  // Uncommitted changes (files).
  dirty: number
  // Already a Foreman workspace.
  workspaceId?: string
}

/** How a workspace took part in a Compare: the prompt it was given, the model's name and the tab that got it. */
export interface CompareMember {
  prompt: string
  label: string
  sessionId?: string
}

export interface CompareRequest {
  // The tab in the source workspace that also gets the prompt (it must be idle).
  sessionId: string
  prompt: string
  // One or two extra models or loadouts, one sibling workspace each.
  models: Loadout[]
}

export interface CompareResult {
  compareId: string
  workspaces: Workspace[]
}

export interface CreateWorkspaceOptions {
  // Branch to start from; defaults to the repo's base branch.
  baseBranch?: string
  // A new branch (auto-named unless `name` is given), an existing one to check out in a new
  // worktree, or one to work on directly in the repository folder. An existing branch that is
  // already checked out is worked on where it is: the repository folder, or its worktree added as it is.
  branch?: { kind: 'new'; name?: string } | { kind: 'existing'; name: string } | { kind: 'direct'; name: string }
  // Direct workspaces, and an existing branch worked on where it is checked out: run the setup script there.
  runSetup?: boolean
  // Sent to the first chat once the workspace is ready.
  prompt?: string
  // The prompt template the first message was written from.
  templateId?: string
  // Files for the first message (absolute paths), copied into the workspace when it is sent.
  attachments?: string[]
  // Agent and model for the first chat; defaults to loadout slot 1.
  loadout?: Loadout
  // "Auto" chosen in the New workspace dialog: Foreman picks the first chat's model from the first message (docs/router.md, section 20).
  // Honoured only for a plain message in a local workspace; it outranks a template's start model and takes no loadout.
  auto?: true
  // Create the worktree but hold before setup until continueSetup (Compare restores a checkpoint first).
  deferSetup?: boolean
  // A GitHub issue or PR URL. Its text is attached to the first message as a file; a PR's head is checked out.
  githubUrl?: string
  // A Linear issue (URL or id like ENG-123), read with the repository's Linear connection. Its text is
  // attached like an issue's, and a new branch without a name takes Linear's branch name.
  linearIssue?: string
  // Set by the app from githubUrl: check out refs/pull/N/head of this repository (owner/name).
  // O2: with gitlabHost, refs/merge-requests/N/head of that GitLab project.
  pullRequest?: { repo: string; number: number; gitlabHost?: string }
  // Where the worktree lives: a folder here (the default) or a cloud sandbox.
  location?: 'local' | 'cloud'
  // Integrations switched on or off for this workspace (absent: the repository's defaults).
  integrations?: import('./integrations').WorkspaceIntegrations
}

/**
 * Who started a workspace (docs/loops-and-graphs.md, "What isn't recorded yet"): a workspace agent's delegation tool,
 * the `foreman` command run from inside a turn, or the assistant. `sessionId` is the coordinating chat; for the
 * assistant it is the assistant thread. Or an outside agent signed in to Foreman (docs/agent-access.md §7), by its
 * sign-in and the name it gave. Absent when a person started it (and on workspaces from before it was kept).
 */
export type WorkspaceStartedBy =
  | {
      sessionId: string
      turnId?: string
      via: 'delegation' | 'cli' | 'assistant'
    }
  | { via: 'outside'; grantId: string; name: string }
  // docs/ai-employees.md §6.3: an AI employee's run. The task's title as it was, so the workspace says what it is for.
  | { via: 'employee'; orgId: string; employeeId: string; runId: string; taskId: string; title: string }

/** An AI employee's run, on its session while its turn runs (Session.unattended). */
export interface EmployeeTurnMark {
  employeeRunId: string
  employeeId: string
  orgId: string
  // What the run may do: always its MCP servers; read-only for Read access; the workspace less protected paths for Write
  // without a shell; a persona's name and instructions when it wears one.
  persona: TurnPersona
  attended?: true
}

export interface AdoptWorktreeOptions {
  runSetup: boolean
  prompt?: string
  templateId?: string
  attachments?: string[]
  loadout?: Loadout
  // As CreateWorkspaceOptions.auto.
  auto?: true
  integrations?: import('./integrations').WorkspaceIntegrations
}

export interface QueuedMessage {
  id: string
  // The id the turn will have once it starts, chosen when queued so a receipt (`foreman send`) can name it.
  turnId?: string
  text: string
  attachments: Attachment[]
  // The template this message came from, and its follow-up as it was when sent.
  templateId?: string
  followUp?: MessageFollowUp
  repoTemplate?: { name: string; rev: string }
  // Set when this message delivers the workspace note itself.
  noteRevision?: number
  // Leave pending review comments out of this message (they stay pending).
  skipComments?: boolean
  // The session's queue revision when this message was queued or last edited (see editQueued).
  revision?: number
  // Queued by `foreman send`, so a script may be waiting on its turn.
  via?: 'cli'
  // #5: queued by auto-fix CI; the receipt goes with the turn it starts.
  origin?: MessageOrigin
  // docs/agent-access.md §4: queued from a capped turn (or continuing one), so the turn it starts carries this cap.
  cap?: import('./agentAccess').TurnCap
}

/** Which way a queued message moves: towards the front (sent sooner) or the back. */
export type QueueMove = 'up' | 'down'

/**
 * What became of an edit or move of a queued message. Refused when dispatch already took the
 * message ('started'), it was deleted ('removed'), or the queue changed since the caller looked ('stale').
 * `revision` is the queue revision after the call either way.
 */
export type QueueChangeResult = { ok: true; revision: number } | { ok: false; reason: 'started' | 'removed' | 'stale'; revision: number }

/** A template's follow-up, copied onto the message that used the template. */
export interface MessageFollowUp extends TemplateFollowUp {
  templateId: string
}

export interface ContextUsage {
  used: number
  limit: number
  // What fills the window, when the agent says: Claude does at the end of each turn (contextUsage.ts). Every other
  // agent reports the total only, and the composer's context popover says so.
  breakdown?: ContextBreakdown
}

/** The SDK's own row kinds: 'used' fills the window, 'free' is left, 'buffer' is kept for compaction, 'deferred' loads on demand. */
export type ContextCategoryKind = 'used' | 'free' | 'buffer' | 'deferred'

export interface ContextBreakdown {
  // In the agent's order, named in its words (not translated: they are the agent's).
  categories: { name: string; tokens: number; kind: ContextCategoryKind }[]
  // Biggest first, at most CONTEXT_ROWS each. `deferred`: every one of the server's tools loads only when searched for.
  mcpServers: { name: string; tools: number; tokens: number; deferred: boolean }[]
  memoryFiles: { path: string; tokens: number }[]
  skills: { name: string; tokens: number }[]
}

/** One chat tab. Each tab has its own agent conversation. */
/** What an agent says its goal for a chat is (Codex's `thread/goal`); shown as a card above the composer, cleared by the person. */
export interface SessionGoal {
  objective: string
  // active: working toward it, on its own, until it is done; the rest say why it stopped.
  status: 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete'
  tokensUsed: number
  timeUsedSeconds: number
  tokenBudget?: number
}

export interface Session {
  id: string
  workspaceId: string
  title?: string
  titleSetByUser?: boolean
  agent: AgentKind
  model: string
  effort?: EffortLevel
  fastMode: boolean
  planMode: boolean
  // Claude only, when tool approvals are required.
  autoAcceptEdits?: boolean
  // #130: the agent's account this chat runs on (shared/agentInstances.ts); absent: its default account.
  instanceId?: string
  // #130: where agentSessionId's conversation lives (continuationKey), when it was started on an account. Another key
  // now (the account's config folder changed) starts a new conversation that gets the history as text.
  conversationKey?: string
  // The agent's own id for the conversation (Claude session, Codex thread).
  agentSessionId?: string
  // Uuid of the last top-level assistant message, used to rewind the conversation.
  lastAssistantUuid?: string
  // Set after a rewind: the next turn forks the conversation at this message.
  resumeAt?: string
  // Set by Restore along with resumeAt: the conversation goes back in place (an agent that can roll its own thread back does,
  // and keeps its id); without it resumeAt forks, a new conversation through that point. Cleared once the next turn has started.
  rewound?: boolean
  // The agent's goal for this chat, as it last reported it (Codex: thread/goal/updated). The card above the composer shows it.
  goal?: SessionGoal
  status: 'idle' | 'running'
  // Queued (Settings → Advanced → Maximum agents running at once): the tab's next turn, the first message in
  // `queue`, waits for a running agent to finish; since when (ISO). The tab is idle meanwhile. Never kept over a restart.
  waitingForSlot?: string
  // The turn in flight (while running) and when it began. After a restart a
  // session that still has a turnId was cut off mid-turn.
  turnId?: string
  turnStartedAt?: string
  // docs/agent-access.md §4: the cap of the turn in flight, while it runs (set when it starts, cleared when it ends).
  turnCap?: import('./agentAccess').TurnCap
  // How the last turn ended, for the Home rows. Cleared when the next turn starts.
  // `limit`: the turn ended at a usage limit and the tab is paused, not failed (docs/agents.md 7.2). The turn's own
  // turn-end item still says `error`, with `limit`.
  // `resetAt`: with `limit`, when the limit resets, if the turn's error or the agent said.
  // `restartedBy`: the turn was cut by "Interrupt and send" (docs/agents.md 2.5) and the message with this id started the next one,
  // or (`handoff:<tab id>`) it stopped at a usage limit and went on in that new tab (7.2): neither attention nor failure.
  lastTurn?: { outcome: LastTurnOutcome; turnId?: string; endedAt: string; additions?: number; deletions?: number; resetAt?: string; restartedBy?: string }
  queue: QueuedMessage[]
  // Goes up with every change to the queue (queued, edited, moved, sent, removed); edits and moves are checked against it.
  queueRevision?: number
  contextUsage?: ContextUsage
  // Claude Code output style, fixed when the chat starts.
  outputStyle?: string
  // A scheduled run: nobody is there to answer, so tools run in auto mode and any approval or question stops it.
  // #17: an auto review's reviewer turn is unattended the same way (its approvals are denied and the review stops).
  // A flow run's turn step is unattended the same way, for that one turn (its approvals stop the run for the human).
  // A flow step's persona rides along for that turn: its instructions, read-only and the MCP servers it keeps. A decide
  // step's turn carries the options it picks from: only then is Foreman's `decide` tool offered.
  // A flow's read-only step on another agent (Codex) is `attended`: an approval it asks for waits in Needs you, never denied.
  // docs/ai-employees.md §6.3: an AI employee's run is unattended the same way, for its turn: `persona` holds what the
  // run may do (read-only, its write scope, the MCP servers it keeps) with a persona it wears, narrowing only. An
  // attended employee (read-only) waits for a person on approvals, as a flow's attended step does.
  unattended?:
    | { occurrenceId: string }
    | { autoReviewId: string }
    | { flowRunId: string; step: string; persona?: TurnPersona; decide?: string[]; attended?: true }
    | EmployeeTurnMark
  // docs/ai-employees.md §6.3, §15: the chat an AI employee's run opened, kept after its turn (whose `unattended` mark ends
  // with it): whose run and task it was, the project it was for, and when the run's turn ended. A project run's chat is
  // read-only once ended (the person asks the employee in the project's channel instead), in main and in the window.
  employeeRun?: { orgId: string; employeeId: string; runId: string; taskId: string; projectId?: string; endedAt?: string }
  // #17: this tab is an auto review's read-only reviewer; its turns never start another review.
  autoReview?: { reviewId: string }
  // Auto chose this chat's model from its first message (docs/router.md, section 20), and what became of "Opus takes over when
  // checks fail". Kept on the chat so a restart or a repeated turn end can't take over twice.
  auto?: { pick: import('./router/auto').AutoPick; reason: import('./router/auto').AutoReason; takeover?: import('./router/auto').AutoTakeover }
  // Closed tabs stay restorable until the workspace is archived.
  closedAt?: string
  // Set when this session came from an export file.
  provenance?: Provenance
  // 'foreign': the agent's own session came from another machine, so it never resumes natively here.
  nativeLineage?: 'foreign'
  // How an import left this tab: read-only history, or a fresh continuation (a new agent conversation seeded by nothing but the visible history).
  importedMode?: 'history' | 'fresh' | 'native'
  // Native import made as a copy: the next turn continues as a new Claude session (a fork) instead of the same id.
  forkOnResume?: boolean
  // This session was forked from an imported one: its mirror begins at the fork, so turns resume from the local file.
  nativeFork?: boolean
  // Forked from another tab (after one of its turns, or its latest; `before`: from just before that turn's message, #16 Edit and resend).
  forkedFrom?: { sessionId: string; turnId?: string; before?: boolean }
  // Started from another tab by a hand-off (second opinion, review, continue): which tab, after which turn, the sections
  // it was given and their hashes as previewed, and when (docs/loops-and-graphs.md, "What isn't recorded yet").
  handedOffFrom?: HandedOffFrom
  // A fork with no agent conversation to branch: its next message carries the visible history. Cleared once the agent started.
  // O1 'switch': the tab was switched to an agent with no conversation of its own here.
  // #130 'account': the tab moved to another account of its agent, whose conversations are kept elsewhere.
  // 'restore' (docs/agents.md 2.5, `checkpoint-fresh-session`): Restore put the files back and dropped the agent's conversation, which it can't rewind.
  seedHistory?: boolean | 'switch' | 'account' | 'restore'
  // The permission-mode notice the chat last showed ("stored>mode"), so a mode the agent runs in instead is said once (docs/agents.md 3).
  modeNoticed?: string
  // O1: the own conversations of agents this tab was switched away from, resumed on switching back.
  parked?: Partial<Record<AgentKind, import('./switchAgent').ParkedSession>>
  // O1: switched back to a parked conversation; the next message carries a note of what was said since this turn (its last). Cleared once the agent started.
  catchUpSince?: string
  // The switch or account move the next turn carries a record of (docs/agents.md 5.1): written onto its notice when that turn starts.
  handOffPending?: import('./switchAgent').PendingHandOff
  // #16: Foreman holds this chat to read-only (Claude: plan mode it can't leave; Codex: the read-only sandbox). Fixed for the tab.
  readOnly?: boolean
  // The newest note revision this tab was given (with a message or on its own).
  noteRevision?: number
  // #2: whether this chat was started with "Teach agents Foreman" on. Fixed at its first message, so later turns keep what it started with.
  foremanTaught?: boolean
  // Include the note with this tab's next message (the new-chat checkbox); cleared once it went.
  includeNote?: boolean
  // #11: a resume armed after a usage limit; any activity in the tab removes it.
  limitResume?: LimitResume
  // What the turn that hit a usage limit was started as, kept while the tab is paused (endTurn clears `unattended`), so a
  // resume re-runs it with its persona, write scope, read-only hold and unattended flag (docs/agents.md 7.2, "Provenance").
  limitHeld?: { turnId: string; unattended: NonNullable<Session['unattended']> }
  // #20: the repo MCP servers (names) this tab's last turn got, and when that set was first passed. The receipt names them when it changes.
  repoMcp?: { servers: string[]; at: string }
  // Integrations: the accounts this tab's last turn used per service, and the user's own MCP servers it switched off.
  // The receipt names a change.
  integrations?: { snapshot: import('./integrations').IntegrationSnapshot[]; ownOff: string[] }
  createdAt: string
  lastActivityAt?: string
}

export interface DiffStat {
  files: number
  additions: number
  deletions: number
}

// #22: 'agent' runs a Terminal agent's own CLI in the worktree (`command` is its catalog id).
export type PtyKind = 'shell' | 'run' | 'command' | 'snippet' | 'saved' | 'agent'

/**
 * A workspace's terminal as a phone reads it (#127): what runs in it and the end of its output as plain text. Read-only;
 * typing stays in the window. `code` is set once its process ended (the window keeps the tab until it is closed).
 */
export interface TerminalOutput {
  id: string
  kind: 'shell' | 'script' | 'snippet'
  // A run script's or snippet's source; absent for a shell.
  command?: string
  startedAt: string
  text: string
  code?: number
}

export type ThemeSetting = 'system' | 'light' | 'dark'
// The window's layout: one workspace with its side panel (panes), several workspaces' chats side by side (tiles), or
// an editor's arrangement (editor): views picked from an activity bar, files in the centre, the chat beside them.
export type WindowLayout = 'panes' | 'tiles' | 'editor'
// Which window edge a pane sits against.
export type PaneSide = 'left' | 'right'
// Where the Run / Setup / Terminal panel goes: inside the side panel (below or above the changes) or under the chat.
export type TerminalPlacement = 'panel-bottom' | 'panel-top' | 'below-chat'
// #21: Home as today's list, or as the board.
export type HomeLayout = 'list' | 'board'

export type AgentAuthMode = 'cli' | 'apiKey'

export type SoundSetting = 'chime' | 'bell' | 'pop' | 'marimba' | 'none'
export type ColorVision = 'default' | 'protanopia-deuteranopia' | 'tritanopia'
export type BranchPrefixType = 'github' | 'custom' | 'none'

export interface Settings {
  // General
  // Foreman's UI language (O13): 'system' follows the OS. Never applied to user content.
  language: LanguageSetting
  messageSendKey: 'enter' | 'mod-enter'
  followUpMode: 'queue' | 'steer'
  // A turn that stopped at a usage limit whose reset time is known: `auto` resumes it when the limit resets, with no click;
  // `ask` offers the resume on the chat's card, as it always has (docs/agents.md 7.2). An unknown reset time is always an offer.
  resumeAfterLimit: 'auto' | 'ask'
  // How much of a chat the next agent is given when a tab switches to it, in estimated tokens (docs/agents.md 5.2).
  handOffTokenBudget: number
  notifications: boolean
  sound: SoundSetting
  dockBadge: boolean
  // #3: the menu-bar extra (macOS) or tray icon (Windows) with the attention count and a jump list.
  trayIcon: boolean
  // Pastes longer than 5000 characters become a text attachment.
  autoConvertLongText: boolean
  // Remove "You're absolutely right!" from replies.
  notAbsolutelyRight: boolean
  // The Foreman assistant (sidebar → Assistant): off hides it everywhere.
  assistantEnabled: boolean
  // The welcome tour was finished or skipped, so it doesn't open by itself again (Help → Welcome tour replays it).
  tourSeen: boolean
  // The first run (the pages shown in place of the empty Home) was finished or skipped. Existing users start as true.
  onboardingSeen: boolean
  // The Get started checklist on Home: when each milestone was first reached, and whether it was hidden.
  onboarding: import('./onboarding').OnboardingState
  // Show the context wheel always, not only above 70%.
  alwaysShowContextUsage: boolean
  // Keep the computer awake while an agent is working.
  keepAwake: boolean
  // O17 cutoffs (see shared/keepAwake.ts): let it sleep on battery below a percent,
  // when macOS reports thermal pressure, or whenever it's off power.
  keepAwakeBatteryCutoff: boolean
  keepAwakeBatteryPercent: number
  keepAwakeThermalCutoff: boolean
  keepAwakeOnlyOnPower: boolean
  // Settings → General → Updates (shared/appUpdate.ts): ask GitHub for a newer release at start, on wake and on this
  // schedule; what to do with one (tell, download then ask to restart, or install at quit); stable releases or betas too.
  checkForUpdates: boolean
  updateInterval: import('./appUpdate').UpdateInterval
  updateMode: import('./appUpdate').UpdateMode
  updateChannel: import('./appUpdate').UpdateChannel
  // Tool calls start expanded (⌃O toggles).
  expandToolCalls: boolean
  // The custom command (#14: "Custom command…" in the Open menu); before #14 this was the only editor.
  editorCommand: string
  // #14: what the Open button, ⌘O and the file viewer use ('' is Automatic), and the user's own path per app.
  openInDefault: OpenInChoice
  openInPaths: Record<string, string>
  // Prompt templates
  promptTemplates: PromptTemplate[]
  // Account
  githubAuth: 'cli' | 'token'
  // Turns off features that send data to an AI provider outside a chat (generated titles and branch names).
  privacyMode: boolean
  requireToolApprovals: boolean
  codexApprovals: 'sandboxed' | 'always'
  // Appearance
  theme: ThemeSetting
  zoom: number
  coloredSidebarDiffs: boolean
  colorVision: ColorVision
  monoFont: string
  codeLigatures: boolean
  terminalFont: string
  // 10-20 px, or 'content' to follow contentFontSize.
  terminalFontSize: number | 'content'
  // Accessibility: the size of chat Markdown, diff code and the file viewer in px (12-24); the interface keeps its own scale.
  contentFontSize: number
  // 'auto' follows the OS's reduce-motion preference; the renderer resolves it into html[data-reduce-motion].
  reduceMotion: 'auto' | 'on' | 'off'
  // Accessibility: what the window's live region says about agents. 'needs-me': only what waits on you, in any chat;
  // 'my-chat': that plus started and finished for the open chat; 'all': started and finished for every chat too.
  announce: 'needs-me' | 'my-chat' | 'all'
  // The end-of-turn sentence ("Claude finished in api-fix: this turn 3 files, +120 -14") instead of the bare "finished".
  announceSummary: boolean
  // Four short cues (started, needs me, finished, failed) in place of the completion sound.
  earcons: boolean
  // Accessibility: Foreman's own voice (phase G1). 'on' speaks announcements through the OS's local voices instead of the
  // live region (one voice); 'off' leaves them to the screen reader. speechVoice is a voice URI ('' = the UI language's
  // default local voice); speechRate is 0.5-2 and speechVolume 0-1.
  speechOutput: 'off' | 'on'
  speechVoice: string
  speechRate: number
  speechVolume: number
  // Accessibility: speech input (phase G2). sttProvider 'local' runs the bundled sherpa-onnx model on this computer;
  // 'openai' sends the audio to OpenAI with the user's own key (refused under Privacy mode). sttLanguage is a language
  // code ('en'); pushToTalk 'hold' records while the keys are down, 'toggle' starts on one press and stops on the next.
  sttProvider: 'local' | 'openai'
  sttLanguage: string
  pushToTalk: 'hold' | 'toggle'
  // Layout
  windowLayout: WindowLayout
  sidebarSide: PaneSide
  sidePanelSide: PaneSide
  terminalPlacement: TerminalPlacement
  // #21 Board view on Home: off by default; the layout Home opens in once it's on; how many days Done keeps finished work.
  homeBoard: boolean
  homeLayout: HomeLayout
  homeDoneDays: number
  // Settings → Appearance → Sidebar & Home: which views are sidebar tabs, board lanes and Home sections, in order (views.ts).
  views: ViewSetting[]
  // Default models
  loadouts: Loadout[]
  reviewModel: Loadout
  claudeOutputStyle: string
  defaultPlanMode: boolean
  // Git
  workspacesRoot: string
  branchPrefixType: BranchPrefixType
  // The custom prefix, used when branchPrefixType is 'custom'.
  branchPrefix: string
  autoRenameBranches: boolean
  renameWorkspaceWithBranch: boolean
  deleteBranchOnArchive: boolean
  archiveOnMerge: boolean
  // Delete workspaces Foreman archived on its own (a completed run, a merged pull request) this many days later; 0 is never.
  archiveCleanupDays: number
  automerge: boolean
  optionalChecksBlock: boolean
  pushAutoSetupRemote: boolean
  openPrIn: 'github' | 'graphite'
  stackedPrs: boolean
  // O2: self-managed GitLab hosts (https base URLs); gitlab.com is always GitLab. Tokens live in the vault.
  gitlabHosts: string[]
  // Agents
  claudeAuth: AgentAuthMode
  codexAuth: AgentAuthMode
  claudeExecutablePath: string
  codexExecutablePath: string
  opencodeExecutablePath: string
  // Lets Claude Code drive Chrome through its extension (claude --chrome).
  chromeMode: boolean
  // Foreman for Chrome (shared/browserLink.ts): agents in workspaces may use the user's connected browsers. Off by default.
  browserControl?: boolean
  // The browsers the user allowed (by the extension's install id) with the names they gave them.
  browsers?: { id: string; name: string; kind: import('./browserLink').BrowserKind }[]
  // The browser workspaces use when they haven't chosen one.
  browserDefault?: string
  // Sites agents may never open or act on. Absent: DEFAULT_BLOCKED_SITES.
  browserBlocked?: string[]
  // OpenCode models shown in the picker (OpenCode can list hundreds).
  opencodeModels: string[]
  // O8: model ids each agent hides from the model picker (see shared/modelVisibility.ts).
  hiddenModels: HiddenModels
  // #22: per agent in the catalog (shared/agentCatalog.ts): enabled, Login or API key, executable path. Absent: the catalog's defaults.
  agentPrefs: AgentPrefs
  // #130: more accounts for Claude, Codex and Cursor (Settings → Agents & models). Written only by saveAgentInstance and removeAgentInstance.
  agentInstances: import('./agentInstances').AgentInstance[]
  // #22: provider key (env var) → the agents ticked to get it. OpenCode always gets every key.
  providerKeyAgents: ProviderKeyAgents
  // Environment
  envFiles: string[]
  // Where Open GitHub project clones to (the last folder used).
  cloneDirectory: string
  // Experimental
  autoPermissionMode: boolean
  autoRunAfterSetup: boolean
  forkToNewTab: boolean
  showResourceUsage: boolean
  // Flows (docs/loops-and-graphs.md): off by default; off, nothing about flows appears and repo flow files are ignored.
  flows: boolean
  // Past chat search (docs/ai-memory.md, D): off by default; on, every local turn's foreman-app server offers search_past_chats
  // and read_past_turn over the earlier chats of the same repository.
  pastChatSearch: boolean
  // Development builds only (Settings → Advanced → Experimental): Claude Code and Codex answer from recorded traffic instead of running
  // (docs/agents.md, 9.5). A packaged build ignores it.
  replayTraffic: boolean
  // Keep diagnostics (docs/telemetry.md): the event log, performance samples and crash dumps in the data folder.
  diagnostics: boolean
  // Advanced
  terminalScrollbackMb: number
  // Selecting text in a terminal copies it (O3).
  terminalCopyOnSelect: boolean
  // Phase 4: xterm's screen reader mode (a hidden, readable copy of the output). 'auto' follows the OS: on while it reports a screen reader.
  terminalScreenReader: 'auto' | 'on' | 'off'
  // Terminal tabs come back after a restart with their names and last output, dimmed (O3). The processes never do.
  restoreTerminals: boolean
  // O10: Claude Code and Codex turns run in a background host, so Quit can leave them running (off until turned on).
  keepAgentsRunning: boolean
  // How many turns may run on this computer at once (each is its own agent process tree); 0 is no limit. Over it,
  // new turns queue and start oldest first. Cloud workspaces' turns run in their sandboxes and don't count.
  maxRunningAgents: number
  // Claude Code: minutes a turn that has answered stays open for its background shells and subagents; 0 waits as long as they run.
  backgroundWaitMinutes: number
  // Claude Code: compact a chat while it sits idle once its context is over this many tokens, just before the prompt cache
  // expires (docs/agents.md 3). It spends usage to make the next message cheaper; 0 is off, the default.
  idleCompactTokens: number
  // Claude Code: the auto-compact window a chat on a 1M-context model is given, so a long chat compacts near this size
  // instead of near 1M (docs/agents.md 3). 0 leaves it to Claude Code; 400,000 by default.
  compactWindowTokens: number
  // O4, Windows only: the shell new terminal tabs start (Custom… uses terminalShellCustom, a path and
  // arguments), and the shell that runs Run scripts, setup, archive and checks.
  terminalShell: ShellChoice
  terminalShellCustom: string
  scriptShell: ScriptShellChoice
  // O9: your saved shell commands (Automations → Commands). The repo's own are in the snapshot's repoCommands.
  savedCommands: SavedCommand[]
  // Settings → Data & usage: /clear and rewind keep only content-free receipts unless this is on.
  keepClearedHistory: boolean
  // One database backup a day, into backupFolder (empty: a backups folder in Foreman's data folder).
  dailyBackup: boolean
  backupFolder: string
  // Hand off to another computer (P-4): listen on the local network for paired computers (off by default), and on which port.
  acceptHandOffs: boolean
  devicePort: number
  // Paired computers may control this one from their own window (off by default); and whether the person here is asked
  // first each time one takes control (on by default).
  allowRemoteControl: boolean
  remoteControlAsk: boolean
  mobileEnabled: boolean
  mobileUrl: string
  mobileLanEnabled: boolean
  mobileLanAddress: string
  // A hub of the owner's own may sign them in from anywhere (docs/connect.md): its public key, which a ticket is checked
  // against (empty: no hub, the route is off), and whether the person here approves each new device a ticket brings.
  connectHubKey: string
  // The hub a GitHub sign-in registers with (src/shared/connectHub.ts): app.foremanapp.dev unless the owner runs their own.
  connectHubUrl: string
  connectRequireApproval: boolean
  // Closing the last window leaves Foreman running behind its tray, so agents, schedules, flows and phones keep working
  // (docs/server.md, "Headless"; main/headless.ts). Off by default: closing the window quits, as it always has.
  keepRunning: boolean
  // Outside agents on this computer (docs/agent-access.md): a loopback MCP endpoint they sign in to with OAuth, off by
  // default, and its port (47634 unless another program needs it).
  agentAccessEnabled: boolean
  agentAccessPort: number
  // Cloud workspaces; absent until changed (see shared/cloud.ts cloudSettings for the defaults).
  cloud?: CloudSettings
}

// API keys shown on the Agents page; they live in Settings → Advanced → Environment.
export const AGENT_KEYS = ['ANTHROPIC_API_KEY', 'CODEX_API_KEY', 'CURSOR_API_KEY'] as const
export type AgentKeyName = (typeof AGENT_KEYS)[number]

export interface DataInfo {
  path: string
  dataFolder: string
  sizeBytes: number
  // User and assistant messages in live chats.
  messages: number
  migration?: {
    status: 'migrated' | 'fresh'
    at: string
    counts: { workspaces: number; sessions: number; comments: number; items: number; checks: number }
    malformed: number
    malformedSample: { file: string; line?: number; reason: string }[]
    warnings: string[]
  }
  legacy: { files: number; bytes: number }
  backupFolder: string
  lastBackup?: { at: string; path: string }
  // Claude's own transcripts mirrored in foreman.db, and how many batches failed to mirror.
  claudeTranscripts: { sessions: number; errors: number; partial?: number }
}

export interface ChatSearchOptions {
  // Tool names, inputs and output are searched only when asked for.
  includeToolOutput?: boolean
  limit?: number
}

/** One message (or tool call) found in any chat. The snippet marks matches with \u0001 and \u0002. */
export interface ChatHit {
  sessionId: string
  itemId: string
  workspaceId: string
  workspaceName: string
  repoName: string
  tabTitle: string
  agent: AgentKind
  model: string
  kind: ChatItem['kind']
  snippet: string
  at: string
  archived: boolean
  closed: boolean
  // Found in history that /clear or a rewind removed from the chat (only with Keep cleared history).
  cleared: boolean
}

/** A workspace note that matched a search. Markers as in ChatHit. */
export interface NoteHit {
  workspaceId: string
  workspaceName: string
  repoName: string
  revision: number
  snippet: string
  archived: boolean
}

/** H5: one backup of foreman.db in the backup folder (Settings → Data → Backups). */
/** H10: the background service that starts Foreman with no window at sign-in, as Settings shows it. */
export interface BackgroundServiceView {
  installed: boolean
  // Installed, and it starts this Foreman (false: another copy, an older install or a hand edit).
  current: boolean
  startedByService: boolean
  // Turns, check runs or run scripts are going, which a restart would stop.
  busy: boolean
  // The last update the service installed by itself was put back.
  rolledBack?: { from: string; to: string; error?: string }
}

export interface BackupEntry {
  path: string
  name: string
  at: string
  bytes: number
  // Made by the daily backup (kept 7), not by Back up now.
  automatic: boolean
  messages?: number
}

export interface BackupResult {
  path: string
  manifest: string
  attachments: number
  missingAttachments: number
  at: string
}

export interface Attachment {
  name: string
  // Absolute path inside the workspace's .context/attachments folder.
  path: string
  kind: 'image' | 'pdf' | 'text' | 'file'
}

/** One thing Foreman added to a message or the agent's instructions, with its size and where it came from. */
export interface ContextPart {
  // O1 'catch-up': what was said while another agent had the chat, for an agent resuming its own conversation.
  // #20 'mcp': the repo MCP servers this turn got, shown only when the set changed since the tab's last turn.
  // 'integrations': which GitHub, Linear or Slack account this turn uses, when that changed since the tab's last turn,
  // and the user's own same-service MCP servers switched off here.
  // 'persona': a flow step's persona, its instructions appended to the system prompt for that turn.
  // 'employee': an AI employee's run's instructions (Foreman's rules, the organization's and its own); 'memory': a pinned
  // memory file it was given, with its path and commit (docs/ai-employees.md §4, §5.2).
  kind: 'instructions' | 'note' | 'comments' | 'attachments' | 'history' | 'foreman' | 'catch-up' | 'mcp' | 'integrations' | 'persona' | 'employee' | 'memory'
  // The short form for the receipt line: "note r3", "2 review comments".
  label: string
  // Characters added (bytes for attachments; the number of servers for 'mcp'; of accounts and servers for 'integrations').
  size: number
  unit: 'chars' | 'bytes' | 'servers' | 'accounts'
  // Where it came from, for the expanded list.
  source: string
  // What it is made of: the comment locations, the attachment names.
  detail?: string
  // The note revision.
  revision?: number
}

/**
 * A tool call the turn refused (docs/ai-employees.md §9): a PreToolUse hook's deny (Foreman's own or the repository's) or
 * the permission check's. `what` is the command or file it named, `reason` the words the agent was given.
 */
export interface ToolRefusal {
  tool: string
  what?: string
  reason: string
}

export type ChatItem =
  | {
      kind: 'user'
      id: string
      turnId: string
      text: string
      at: string
      attachments?: Attachment[]
      // Delivered into a running turn rather than starting one.
      steered?: boolean
      // Checkpoint id saved just before this turn ran.
      checkpoint?: string
      // Where the conversation stood before this turn, for rewinding to it.
      resumeFrom?: { sessionId: string; messageUuid: string }
      // The follow-up of the template this message was written from, as it was when sent.
      followUp?: MessageFollowUp
      // The workspace note went with this message (or is the message), at this revision.
      noteRevision?: number
      // The assistant: Foreman sent this on the user's behalf, with the result of a command they ran.
      system?: true
      // The repo template this message was written from, by name and file revision (blob SHA).
      repoTemplate?: { name: string; rev: string }
      // What Foreman added to this message when it was sent, recorded as assembled (not the agent's full context).
      added?: ContextPart[]
      // #5: Foreman sent this message itself (auto-fix CI), and why.
      origin?: MessageOrigin
      // #16: this turn ran read-only, and how Foreman enforced it.
      readOnly?: ReadOnlyEnforcement
      // docs/agent-access.md §4: the cap this turn ran under, so anything that continues or retries it carries it too.
      cap?: import('./agentAccess').TurnCap
      // O1: the agent and model this turn was sent to (a tab can switch agents).
      agent?: AgentKind
      model?: string
      // #130: the account it was sent to (absent: the agent's default account).
      instance?: string
      // G4 #12: the user edited this message in the queue after it had started, so it ran as it was before the edit.

      editRaced?: true
    }
  // `parentToolUseId`: a subagent said this (docs/agents.md 6); it is the id of the Task call that started it. Such items
  // belong under that call's row and are left out of everything that reads the chat as the parent's (shared/subagents.ts).
  | { kind: 'assistant'; id: string; turnId: string; text: string; streaming?: boolean; parentToolUseId?: string }
  | { kind: 'thinking'; id: string; turnId: string; text: string; streaming?: boolean; parentToolUseId?: string }
  | {
      kind: 'tool'
      id: string
      turnId: string
      name: string
      input: unknown
      status: 'running' | 'done' | 'error'
      output?: string
      // A command's exit code, when the agent reported one (Codex, ACP terminals). Claude Code and Cursor say it in the
      // output's "Exit code N" line instead, which the chat reads (ToolRow's exitCodeOf).
      exitCode?: number
      // A subagent or shell this call started, which may outlive the call itself.
      task?: TaskProgress
      // The task's id (a subagent's, as `stopChild` names it), once the agent said the task started.
      childId?: string
      // This call was made by a subagent: the Task call that started it.
      parentToolUseId?: string
    }
  // O10: `gap` marks where Foreman was closed while the turn kept running in the background host.
  // #2: `report` marks a line the agent reported ("agent says: checkpoint — …"); needs-input shows as a card while open.
  | { kind: 'notice'; id: string; turnId?: string; level: 'info' | 'error'; text: string; action?: 'sign-in' | 'open-settings' | 'update'; gap?: import('./agentHost').ClosedGap; report?: import('./agentReports').ReportMarker; switched?: import('./switchAgent').AgentSwitch; divider?: import('./switchAgent').ChatDivider; handOff?: import('./chatHandOff').ChatHandOff }
  // `refused`: an AI employee's run only (Claude), the calls refused in the turn, which its run record keeps.
  // `costUsd`: Claude's is the conversation's running total as of this turn, not this turn's own (docs/telemetry.md, "Langfuse").
  // `tokens`: what this turn used, when the agent reports it per turn (Codex). `agentSession`: the conversation it ran in (Claude).
  | { kind: 'result'; id: string; turnId: string; ok: boolean; costUsd?: number; durationMs?: number; turns?: number; refused?: ToolRefusal[]; tokens?: import('./langfuseExport').TokenCounts; agentSession?: string }
  // Internal: how a turn ended, appended once when it does. The only item that says "completed".
  | {
      kind: 'turn-end'
      id: string
      turnId: string
      outcome: TurnOutcome
      // The cause, for error and interrupted.
      error?: string
      // "Interrupt and send" cut this turn; the user message with this id started the next one. Not a failure, not a stop to tell anyone about.
      restartedBy?: string
      durationMs?: number
      // What this turn changed, when both its checkpoints exist.
      delta?: TurnDelta
      // Claude only: up to three chips the agent offered after a completed turn. They fill the composer; they are never a status.
      suggestions?: string[]
      // #11: the error was a usage or plan limit (and, when its words said so, when the limit resets).
      limit?: UsageLimit
      // Cloud workspaces: with outcome `interrupted`, what cut the turn off (see TurnInterruption).
      interrupted?: TurnInterruption
      // The tab's context window as the turn ended, when the agent said (docs/loops-and-graphs.md, "Context graph").
      usage?: ContextUsage
      // Agent memory files this turn's changes wrote (shared/memoryPaths.ts isMemoryPath), when there were any.
      memoryWrites?: string[]
      // The working tree's short hash at the turn's start and end checkpoints, when they could be read.
      tree?: { start?: string; end?: string }
    }

/** #11: what a failed turn's error said about a usage limit. No `resetAt`: the reset time is unknown. */
export interface UsageLimit {
  // When the limit resets, read from the result error's own words.
  resetAt?: string
  // Those words ("resets 2:30pm (Europe/London)"), quoted on the card.
  source?: string
  // The zone the words named; absent when they named none (read as this computer's zone).
  timeZone?: string
  // G4: the time came from the SDK's structured rate_limit_event (the error's words named none); `source` is then the limit's type.
  from?: 'event'
}

/** #11: one resume armed after a usage limit, at most one per tab. It sends `text` through the tab's queue once. */
export interface LimitResume {
  // The turn that hit the limit.
  turnId: string
  resetAt: string
  // When it sends: the reset time plus a small buffer.
  at: string
  source: string
  // G4: `source` is the rate-limit event's limit type, not words quoted from the error.
  from?: 'event'
  text: string
  armedAt: string
  // Foreman was closed or the computer asleep at `at` (or the send failed): it asks instead of sending late.
  missed?: true
  // Why the send at `at` didn't go, when it was tried.
  failed?: string
  // docs/agent-access.md §4: the stopped turn's cap (lowered by the turn that armed it, if one did); the resume carries it.
  cap?: import('./agentAccess').TurnCap
  // Foreman armed it itself (Settings → Data & usage → "Resume by itself"), not a click on the card.
  auto?: true
  // docs/agents.md 7.2: how the stopped turn was started, when it was unattended (a flow step, a schedule run): the resume starts the same way.
  unattended?: NonNullable<Session['unattended']>
}

/** completed: the agent reported success. cancelled: the user stopped it ("Stopped"). interrupted: the app quit mid-turn. */
export type TurnOutcome = 'completed' | 'error' | 'cancelled' | 'interrupted'

/** A tab's last turn: a TurnOutcome, or `limit` for a turn that stopped at a usage limit (the tab is paused). */
export type LastTurnOutcome = TurnOutcome | 'limit'

/** A tab's last outcome as the turn's own record words it: a paused tab's turn ended with an error. */
export const turnOutcomeOf = (outcome: LastTurnOutcome): TurnOutcome => (outcome === 'limit' ? 'error' : outcome)

/**
 * Cloud workspaces (phase 2): why an `interrupted` turn stopped, on its turn-end item and in the agent's TurnResult.
 * `session-cap`: the sandbox's session reached the plan's time limit (45 minutes on Hobby) mid-turn; the files are
 * kept. With the repository's autoContinue on and Foreman open, a continuation turn is queued at once; otherwise
 * the chat offers Continue (Api.cloudContinue). `connection-lost`: Foreman couldn't reach the sandbox for a while,
 * which is still running, so the agent may still be working there; its hosted record is kept and Reconnect
 * (Api.cloudReattach, or the next wake or status read) picks the turn up again.
 */
export type TurnInterruption = 'session-cap' | 'connection-lost'

/** What one turn changed: the diff between its start and end checkpoints. */
export interface TurnDelta {
  files: { path: string; additions: number; deletions: number }[]
  additions: number
  deletions: number
}

export interface TaskProgress {
  status: 'running' | 'completed' | 'failed' | 'stopped'
  // Runs in the background: the tool call returned while the task carries on.
  background?: boolean
  startedAt?: string
  toolUses?: number
  tokens?: number
  durationMs?: number
  lastTool?: string
  // What it is doing now, or how it ended.
  summary?: string
}

export interface Question {
  question: string
  header?: string
  multiSelect?: boolean
  options: { label: string; description?: string }[]
}

/** The subagent an approval or question came from: its task id (what `stopChild` takes) and the name its row shows. */
export interface SubagentRef {
  id: string
  name: string
}

export type ApprovalRequest = {
  id: string
  sessionId: string
} & (
  | {
      kind: 'tool'
      toolName: string
      input: Record<string, unknown>
      reason?: string
      // What the "alternate" (⌘↵) answer means for this tool, if anything.
      alternate?: 'edits-for-session' | 'always-allow'
      // With `always-allow` where Foreman remembers it for the session (docs/agents.md 8): what exactly is remembered (the command, path
      // or address), which the card names.
      alwaysScope?: string
      // With `always-allow` from Claude Code: the Bash rules it adds, as Claude Code writes them (`npm test:*` for every
      // command starting with `npm test`, else the exact command), so the card can say which parts of a command they cover.
      alwaysRules?: string[]
      // A subagent is asking, not the agent itself (docs/agents.md 6).
      subagent?: SubagentRef
    }
  | { kind: 'plan'; plan: string }
  | { kind: 'question'; questions: Question[]; subagent?: SubagentRef }
  // A flow's gate step (docs/loops-and-graphs.md): planned, so it waits for a person instead of stopping the run.
  | { kind: 'gate'; flowRunId: string; flowName: string; step: string; ask: string; show: FlowGateShow[] }
  // A flow's pick step: the person chooses one of the sibling results; the run goes on in the chosen one's workspace.
  | { kind: 'pick'; flowRunId: string; flowName: string; step: string; ask: string; choices: FlowPickChoice[] }
)

/** What an agent's turn can ask for: every approval kind but a flow's gate and pick, which Foreman asks itself. */
export type AgentApprovalRequest = Exclude<ApprovalRequest, { kind: 'gate' | 'pick' }>

export type ApprovalResponse =
  | { kind: 'tool'; allow: boolean; alternate?: boolean; message?: string }
  | { kind: 'plan'; approve: boolean; feedback?: string; handOff?: boolean }
  | { kind: 'question'; answers?: Record<string, string>; skipped?: boolean }
  | { kind: 'gate'; answer: 'continued' | 'sent-back' | 'stopped'; note?: string }
  // null: nothing was chosen, and the run stops.
  | { kind: 'pick'; chosen: string | null }

/** Where an approval was answered: the window, a phone, or an outside agent answering its own worker's question. */
export type ApprovalVia = 'window' | 'phone' | 'outside'

export interface DiffLine {
  type: 'add' | 'del' | 'ctx'
  text: string
  oldNo?: number
  newNo?: number
}

export interface DiffHunk {
  header: string
  lines: DiffLine[]
}

export interface DiffFile {
  path: string
  // The blob this file has now (from git diff --raw); absent for diffs between checkpoints.
  blobId?: string
  oldPath?: string
  status: 'added' | 'deleted' | 'modified' | 'renamed'
  binary: boolean
  additions: number
  deletions: number
  hunks: DiffHunk[]
}

// O5: where the Changes panel's diff comes from. `picked` and `commit` take commit ids; `commit` is the Commits tab's read-only view.
export type DiffScope = 'all' | 'uncommitted' | 'staged' | 'last-commit' | 'last-3' | 'picked' | 'pr' | 'commit'

// O5: why a source has nothing to show (shown disabled in the source menu, or as the empty state).
export type DiffSourceBlock = 'no-commits' | 'no-pr' | 'not-pushed' | 'no-picks' | 'not-applicable' | 'failed'

/** O5: file counts for the source menu, read from git when it opens. */
export interface DiffSourceInfo {
  counts: Partial<Record<DiffScope, number>>
  blocked: Partial<Record<DiffScope, DiffSourceBlock>>
  baseRef: string
  // Commits on the branch since the merge base (first-parent).
  branchCommits: number
  // How many commits "Last 3 commits" covers (fewer when the branch has fewer).
  lastN: number
  lastCommit?: { sha: string; subject: string }
  pr?: { number: number; provider?: 'gitlab' }
}

/** O5: one commit on the branch for the Commits tab. */
export interface BranchCommit {
  sha: string
  subject: string
  author: string
  // The git author is this repo's user.email.
  you: boolean
  at: string
  files: number
  additions: number
  deletions: number
  // Reachable from the remote branch; null when the branch has no remote copy.
  pushed: boolean | null
  // Only when Foreman saw this tab's tool call make the commit (its output named this commit). Otherwise unknown.
  tab?: { sessionId: string; title: string }
}

export interface BranchCommits {
  baseRef: string
  mergeBase: string
  commits: BranchCommit[]
  // More commits than listed.
  more: boolean
  uncommitted: { files: number; staged: number; additions: number; deletions: number }
  // The remote branch's head, when there is one.
  pushedTo?: string
}

export interface WorkspaceDiff {
  baseRef: string
  scope: DiffScope
  files: DiffFile[]
  truncated: boolean
  // O5: why this source shows nothing (no PR, nothing pushed, picked commits that don't apply alone).
  unavailable?: DiffSourceBlock
  // O5: the commits this diff covers, newest first (last N, picked, a single commit).
  commits?: string[]
  // Where the branch started (or HEAD for uncommitted); viewed marks are keyed by it.
  mergeBase?: string
}

/** A file marked viewed, as of one version of it and one branch point. */
export interface ViewedMark {
  path: string
  blobId: string
  mergeBase: string
}

export interface PrCheck {
  name: string
  state: 'pending' | 'success' | 'failure' | 'skipped' | 'neutral'
  url?: string
  runId?: number
  jobId?: number
  // Whether branch protection requires it; unknown when absent.
  required?: boolean
  // O2 (GitLab jobs): the pipeline stage, a manual job nobody started, and how long it ran (seconds).
  stage?: string
  manual?: boolean
  duration?: number
  // G2 (GitLab): a trigger (bridge) job, and the downstream pipeline it started.
  trigger?: boolean
  downstream?: { id: number; status?: string }
}

/** "Notify me when CI fails on this PR". Present while opted in. */
export interface CiWatch {
  // repo#number the state below belongs to; a different PR starts over.
  pr?: string
  // The head SHA a notification was sent for: at most one per SHA.
  notified?: string
  // CI is failing on this head right now (cleared on recovery, a new head, close or merge).
  failure?: { sha: string; checks: string[] }
  // The head SHA whose failure the user has dealt with (Fix CI, or dismissed).
  acked?: string
}

/** "Notify me about new review comments". Present while opted in. */
export interface ReviewWatch {
  // repo#number the ids below belong to; a replacement PR is baselined again without notifying.
  pr?: string
  // Inline comment ids and review-summary ids (with their state) already known.
  seenComments: string[]
  seenReviews: Record<string, string>
  // New since the user last looked; cleared when they open the thread list or send.
  unseen: { comments: string[]; reviews: string[] }
}

/** What "Base moved" last saw: both tips it compared, the committed conflicts, and the dedup state. */
export interface BaseWatch {
  // The base tip and branch head the result belongs to.
  base?: string
  head?: string
  // Paths that conflict between the committed branch and the base tip.
  conflicts: string[]
  // The worktree had uncommitted changes, which this result does not cover.
  untested?: boolean
  // The base tip already announced, and the one the user dealt with.
  notified?: string
  acked?: string
  checkedAt?: string
}

/** #5 Auto-fix CI: what the user approved for one workspace. A different tab, agent, permissions or prompt asks again. */
export interface AutoFixConsent {
  // The tab fixes are sent to, and its agent when approved.
  sessionId: string
  agent: AgentKind
  // What the tab may do without asking (permissionNote), as approved.
  permissions: string
  // The Fix errors instructions, word for word, as approved.
  prompt: string
  perHead: number
  perPr: number
  maxMinutes: number
  at: string
}

/** Why auto-fix stopped for the PR. Only the user turns it back on. */
export type AutoFixStop = 'failed' | 'stopped' | 'timeout' | 'no-commit' | 'budget' | 'consent' | 'send-failed'

/** One fix Foreman sent. Recorded (and its failure spent) before it is sent, so a restart can't send it twice. */
export interface AutoFixAttempt {
  // The failure it answers: the head commit and its failing checks.
  sha: string
  checks: string[]
  at: string
  sessionId: string
  turnId: string
  // running: the fix turn is going; waiting: it finished and Foreman is looking for a new head commit; done.
  state: 'running' | 'waiting' | 'done'
  endedAt?: string
}

export interface AutoFix {
  consent: AutoFixConsent
  // repo#number the attempts belong to; a different PR starts its budget over.
  pr?: string
  attempts: AutoFixAttempt[]
  // Failures already spent: PR + head SHA + sorted failing check names. Never sent again.
  consumed: string[]
  stopped?: { reason: AutoFixStop; at: string; detail?: string }
}

/** #5: what the consent dialog shows, and what approving it binds. */
export interface AutoFixShown {
  sessionId: string
  agent: AgentKind
  permissions: string
  prompt: string
}

export interface AutoFixPreview extends AutoFixShown {
  perHead: number
  perPr: number
  maxMinutes: number
  // The PR's own word: "PR #42" or "MR !87", when known.
  pr?: string
}

// ---- #17 Auto review ----

/** #17: what the consent dialog shows for a repository, and what turning auto review on binds. */
export interface AutoReviewShown {
  // Claude Code or Codex only: the agents Foreman can hold to read-only.
  reviewer: Loadout
  // Globs ("skip when only these change").
  exclusions: string[]
  perDay: number
  maxMinutes: number
  idleMinutes: number
  // How read-only is enforced for the reviewer's agent.
  readOnly: ReadOnlyEnforcement
  // The reviewer's first message as it would be sent (the repo's Code review preferences included), before the diff.
  prompt: string
}

export interface AutoReviewConsent extends AutoReviewShown {
  at: string
  // What consent covered changed since (the review preferences, or read-only for the agent): nothing runs until it's approved again.
  paused?: { reason: string; at: string }
}

export type AutoReviewSeverity = 'high' | 'medium' | 'low'

/** #17: one finding, as read from the reviewer's answer. */
export interface AutoReviewFinding {
  id: string
  // As the reviewer rated it; absent when it didn't say.
  severity?: AutoReviewSeverity
  file?: string
  line?: number
  title: string
  body: string
  // Sent to a worker tab by the user (Send to worker…), never by Foreman on its own.
  sent?: { sessionId: string; at: string }
}

export type AutoReviewState = 'running' | 'ready' | 'stopped' | 'timed-out' | 'needs-you' | 'failed'

/** #17: one auto review: what started it, the tree and diff it read, and what came of it. */
export interface AutoReview {
  id: string
  workspaceId: string
  repoId: string
  // The worker tab and turn whose completion started it.
  workerSessionId: string
  workerTurnId: string
  // The read-only tab the reviewer runs in, once it exists.
  reviewerSessionId?: string
  turnId: string
  // The working tree the diff was captured from (a git tree hash).
  tree: string
  diff: { baseRef: string; files: number; additions: number; deletions: number; cut: boolean }
  reviewer: Loadout
  readOnly: ReadOnlyEnforcement
  // The checks for that tree when it started: all passed, or none configured.
  checks: 'passed' | 'none'
  // Its place in the repository's budget for the day ("4 of 6 today").
  n: number
  of: number
  maxMinutes: number
  startedAt: string
  endedAt?: string
  state: AutoReviewState
  reason?: string
  // Read from the reviewer's answer; absent when Foreman couldn't read them (the answer is still in the tab).
  findings?: AutoReviewFinding[]
  // The worktree no longer matches the reviewed tree. The findings stay readable.
  stale?: { at: string }
  dismissed?: boolean
}

/**
 * #5: a message Foreman sent itself, and why (shown as a receipt under it): auto-fix CI, a workspace agent's
 * send_task (delegation), a flow run's step, a schedule's run, a resume armed after a usage limit, or an outside agent.
 */
export type MessageOrigin =
  | {
      kind: 'auto-fix'
      sha: string
      checks: string[]
      // This fix's count on the head commit: "1 of 2".
      n: number
      of: number
    }
  | { kind: 'delegation'; sessionId: string; turnId?: string }
  | { kind: 'flow'; runId: string; step: string; iteration: number }
  | { kind: 'schedule'; scheduleId: string; occurrenceId: string }
  | { kind: 'limit-resume' }
  // Foreman compacted an idle chat before its prompt cache expired (Settings → Agents & models → Claude Code → Compact idle chats).
  | { kind: 'idle-compact' }
  // docs/agent-access.md §7: an outside agent signed in to Foreman sent it (start_task's first message, send_task).
  | { kind: 'outside'; grantId: string; name: string }
  // docs/ai-employees.md §6.3: an AI employee's run's task.
  | { kind: 'employee'; orgId: string; employeeId: string; runId: string; taskId: string }

export interface PrWatch {
  ci?: CiWatch
  reviews?: ReviewWatch
  // The sign-in problem was already shown; cleared by the next good lookup.
  authNotified?: boolean
}

export interface PullRequestInfo {
  number: number
  url: string
  title: string
  body?: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
  mergeStateStatus?: string
  reviewDecision?: string
  baseRefName: string
  checks: PrCheck[]
  // GitHub will merge it once checks pass.
  autoMerge?: boolean
  // O2: a GitLab merge request (number is its !iid); absent for a GitHub pull request.
  provider?: 'gitlab'
  // G2 (#21, GitHub): who approved, from each reviewer's latest review. Absent when nobody has.
  approvedBy?: string[]
  // O2 (GitLab): approvals given and required, and who approved. Absent when GitLab didn't say.
  approvals?: { given: number; required: number; by: string[] }
  // O2 (GitLab): the head pipeline; its jobs are `checks`.
  pipeline?: { id: number; status: string; url?: string; sha?: string }
  // O2 (GitLab): why GitLab won't merge it now. Absent when it can, or when that isn't known.
  mergeBlocked?: import('./scm').MergeBlock[]
  // GitHub (Integrations' Slack rules): who opened it, who is asked to review it now (people by login, teams by
  // slug), and each reviewer's latest approving or change-requesting review.
  author?: string
  createdAt?: string
  // When it merged (ISO); absent unless merged.
  mergedAt?: string
  reviewRequests?: { login?: string; team?: string }[]
  reviews?: { id: string; author: string; state: 'APPROVED' | 'CHANGES_REQUESTED' }[]
}

export interface ReviewComment {
  id: string
  author: string
  body: string
  url: string
  createdAt: string
  updatedAt: string
  diffHunk: string
  // GitHub's author_association (OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR, NONE…), when it said.
  association?: string
}

export interface ReviewThread {
  id: string
  path: string
  line: number | null
  side: 'LEFT' | 'RIGHT'
  isResolved: boolean
  isOutdated: boolean
  comments: ReviewComment[]
}

export type GitActionKind =
  | 'commit-and-push'
  | 'create-pr'
  | 'create-draft-pr'
  | 'create-pr-web'
  | 'push'
  | 'pull'
  | 'merge'
  | 'fix-errors'
  | 'rerun-checks'
  | 'resolve-conflicts'
  | 'ready-for-review'
  | 'review'
  | 'open-pr'
  | 'automerge'
  | 'archive'

export interface GitStatus {
  branch: string
  baseRef: string
  upstream?: string
  hasRemote: boolean
  // Relative to the branch's upstream.
  ahead: number
  behind: number
  // Relative to the base branch the workspace came from.
  aheadBase: number
  behindBase: number
  uncommitted: number
  conflicted: boolean
  // The workspace's branch is its base branch (a direct workspace): changes go straight to it, no pull request.
  onBase: boolean
  ghAvailable: boolean
  pr?: PullRequestInfo
  // Why the pull request could not be read, when the lookup failed rather than found nothing.
  prProblem?: { kind: 'auth-error' | 'unavailable'; message: string }
  // O2: the repository is on a GitLab host (read with that host's token), or on a host that looks like GitLab but isn't set up.
  scm?: { kind: 'gitlab'; host: string; tokenSaved: boolean } | { kind: 'unknown-gitlab'; host: string }
  primary: { action: GitActionKind | null; label: string; tone?: 'green' | 'red' | 'amber' | 'purple' }
  // A cloud workspace whose sandbox is asleep: the last status read while it ran, and when (ISO).
  asOf?: string
}

export interface DiffComment {
  id: string
  workspaceId: string
  file: string
  line: number
  body: string
  author: 'user' | 'agent'
  // For agent comments: which agent/model wrote it.
  authorLabel?: string
  // user: pending until sent with the next message. agent: open until resolved.
  // #15: a selection action waits as `queued` while its tab is busy, and is `held` when its lines changed (or it isn't sent yet).
  state: 'pending' | 'sent' | 'open' | 'resolved' | 'queued' | 'held'
  createdAt: string
  // #15: the lines it quotes, and for Explain / Change this / Ask the tab it goes to.
  selection?: DiffSelection
  sessionId?: string
  sentAt?: string
  // Sent with "Send as selected" after its lines changed.
  outdated?: boolean
  // Held because the lines are different now: what they are and when that was found.
  // G2: changedBy, the tabs whose turns touched the file since the selection (empty: none Foreman saw; absent: not looked).
  stale?: { lines: string[]; checkedAt: string; changedBy?: string[] }
}

/** #15: lines picked in a diff, as they were seen. `line` on the comment is `end`. */
export interface DiffSelection {
  action: 'explain' | 'change' | 'ask' | 'comment'
  side: 'old' | 'new'
  start: number
  end: number
  // The text of lines start..end on that side.
  lines: string[]
  // Which diff they came from: the file's blob then (new side), its old path, and the base it was compared with.
  scope: 'all' | 'uncommitted'
  oldPath?: string
  blobId?: string
  mergeBase?: string
  at: string
}

/** #15: what became of a selection action. */
export interface SelectionSendResult {
  status: 'sent' | 'queued' | 'held'
  commentId: string
  sessionId?: string
}

export interface AgentStatus {
  agent: AgentKind
  installed: boolean
  ready: boolean
  version?: string
  // The program is the copy that ships inside Foreman, which Foreman's own update changes: its own update command has no place there.
  bundled?: boolean
  // e.g. "Claude Max account", "API key", "ChatGPT login".
  method?: string
  account?: string
  detail?: string
}

export interface SearchMatch {
  file: string
  line: number
  text: string
}

export interface FileContent {
  content: string
  binary: boolean
  tooLarge: boolean
}

export interface SlashCommandInfo {
  name: string
  description: string
  // Found on disk (Claude): a .claude/commands file or a .claude/skills folder, in the repo or the home folder.
  kind?: 'command' | 'skill'
  source?: 'repo' | 'home'
}

// G1 'passed': handed to an agent that can't report whether it connected (Codex, OpenCode, Chat agents, Cursor).
export type McpConnectionStatus = 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled' | 'passed'

/** One MCP server as the agent reports it. */
export interface McpServerInfo {
  name: string
  status: McpConnectionStatus
  // Why it failed.
  error?: string
  // Where it is configured: user, project, local, plugin, claudeai, managed…
  scope?: string
  // stdio, http, sse or claudeai-proxy, with its URL or command.
  transport?: string
  target?: string
  // Tool names, once connected.
  tools?: string[]
  // Where Foreman got it, when it did: "from repo · approved on this computer".
  origin?: string
}

/** Vault scopes a repo's MCP server may read its environment variables from. */
export type McpScope = 'user' | 'repo'

/** A server a repository proposes in `[mcp.servers.<name>]` of .foreman/settings.toml. Env holds names only; values come from the vault. */
export interface RepoMcpServer {
  name: string
  command: string
  args: string[]
  env: string[]
  scopes: McpScope[]
}

/** One proposed server as this computer sees it for a workspace. */
export interface RepoMcpProposal {
  server: RepoMcpServer
  // What approval is tied to: command, args, env names, scopes and the content of any repo script it runs.
  fingerprint: string
  // Repo files the command runs, with the hash of what is in the workspace now.
  scripts: { path: string; hash: string }[]
  // 'changed': this name was approved before, but something in it is different now.
  state: 'approved' | 'new' | 'changed'
  // Declared variables with no value in the allowed scopes.
  missingEnv: string[]
}

export interface RepoMcpView {
  proposals: RepoMcpProposal[]
  // Some proposal has never been put in front of the user on this computer (new, or changed).
  unseen: boolean
  // The settings file they came from.
  file?: string
}

export interface McpStatusResult {
  // False when the chat's agent can't report MCP status.
  supported: boolean
  servers: McpServerInfo[]
  // True when read from the chat's running agent rather than a separate check.
  live: boolean
  // G1: the agent reports no MCP status, so this is only the repo's servers and what Foreman passed it.
  repoOnly?: { agent: string; passedAt?: string }
}

/** One agent's model list as it last reported it. */
export interface ModelCatalogEntry {
  models: ModelInfo[]
  // G1: an ACP agent's session modes as it last declared them (listing its models, or starting a turn); a plan mode turns its Plan chip on.
  modes?: import('./agentCatalog').AcpMode[]
  fetchedAt?: string
  // Why the last fetch failed; the previous list stays in use.
  error?: string
  loading?: boolean
}

export interface ModelCatalogState {
  agents: Partial<Record<AgentKind, ModelCatalogEntry>>
  // Claude Code's output styles, e.g. default, Concise, Explanatory.
  outputStyles: string[]
}

export interface AppSnapshot {
  repos: Repo[]
  workspaces: Workspace[]
  sessions: Session[]
  comments: DiffComment[]
  settings: Settings
  repoSettings: Record<string, ResolvedRepoSettings>
  // Repository id → templates found in its .foreman/templates (read-only).
  repoTemplates: Record<string, PromptTemplate[]>
  // O9: repository id → commands its .foreman/settings.toml shares (read-only), each marked approved or not here.
  repoCommands: Record<string, SavedCommand[]>
  // Saved agent API keys: the last four characters ('' when too short to show), or absent.
  agentKeys: Partial<Record<AgentKeyName, string>>
  // #22: agent id → last four characters of its own saved API key ('' when too short), for every agent with one.
  agentKeyHints: Record<string, string>
  // #130: account id → last four of its saved API key.
  instanceKeyHints?: Record<string, string>
  // Repository id → workspace currently mirrored into the repo root.
  spotlight: Record<string, string>
  catalog: ModelCatalogState
  // What each agent that can hold a chat can do (docs/agents.md, 2.1): its static record, and what each account declared.
  // Read it through capabilitiesFor / the renderer's useCapabilities.
  agentCapabilities: import('./agentCapabilities').AgentCapabilitiesView
  // What each account of each agent that reports them last said about its usage windows (docs/agents.md 7.1).
  limits?: import('./limits').AccountLimits[]
  // Repository folders opened before that aren't in Foreman now, most recent first.
  recentRepos: string[]
  // Scheduled templates and their recent runs (R-5).
  schedules: Schedule[]
  occurrences: Occurrence[]
  // Flow runs (docs/loops-and-graphs.md): in flight and the last finished ones. Empty while Flows are off.
  flowRuns?: FlowRun[]
  // Organizations (docs/ai-employees.md §3), kept whether or not AI employees are on; the window shows them only while on.
  organizations: import('./organizations').Organization[]
  // The one list of labels for all of Foreman (shared/labels.ts), in the order the person keeps them.
  labels: import('./labels').Label[]
  // Each organization's memory repository as last looked at, by organization id (docs/ai-employees.md §4). Only while AI
  // employees are on, and only for organizations with a memory repository that has been looked at.
  memory?: Record<string, import('./memory').MemoryStatus>
  // Each organization's AI employees as last read from its memory repository, with their lifecycle on this computer
  // (docs/ai-employees.md §5, §10). Only while AI employees are on, and only for organizations with a memory repository.
  employees?: Record<string, import('./employees').EmployeeRoster>
  // Each organization's employee work not yet over, and each employee's last result (docs/ai-employees.md §6). Only while
  // AI employees are on.
  employeeWork?: Record<string, import('./employeeWork').EmployeeWorkView>
  // Each organization's projects going, and those closed in the last two weeks (docs/ai-employees.md §15).
  projects?: Record<string, import('./projects').Project[]>
  // Each employee trigger's firing state on this computer: its next planned time, off here, its last firings
  // (docs/ai-employees.md §8). Only while AI employees are on.
  employeeTriggers?: import('./employeeTriggers').EmployeeTriggerState[]
  // The program manager's morning check per organization that has one (shared/morningCheck.ts).
  morningChecks?: Record<string, import('./morningCheck').MorningCheckView>
  // Hand-offs to and from other computers, including ones left unresolved (P-4).
  transfers: Transfer[]
  pairedDevices: PairedDevice[]
  platform: string
  homeDir: string
  // Whether the OS reports a screen reader (Electron's accessibilitySupportEnabled); what 'auto' in terminalScreenReader follows.
  screenReader?: boolean
  // Whether Foreman is holding the computer awake, and why not (O17).
  keepAwake: KeepAwakeStatus
  // Turns and check runs a quit or crash stopped, until each is retried or dismissed (#1).
  stopRecord?: StopRecord
  // O10: what Foreman reattached to after a keep-running quit, until dismissed.
  reconnected?: import('./agentHost').ReconnectRecord
  // Integrations: connections (no secrets), Slack rules, people and suggestions.
  integrations: import('./integrations').IntegrationsView
  // Slack messages waiting for the user's Send or Skip (Ask first), for Home.
  slackAsks: import('./integrations').SlackDelivery[]
  // The running version (absent without a host, as in tests).
  appVersion?: string
  // Updates: the sidebar's card (a newer release and its download), Settings' status line, and "Updated to …".
  update?: import('./appUpdate').UpdateView
}

// O21: a folder dropped on the window or named on the command line, as the Add repository confirmation shows it.
/** Who commits for "Make it a Git repository" when Git has no name and email. `global` also saves them for every repository. */
export interface GitIdentity {
  name: string
  email: string
  global?: boolean
}

/** 'needs-identity': nothing was committed; ask for a GitIdentity and call again. */
export type MakeRepoResult = { ok: true; repo: Repo } | { ok: false; reason: 'needs-identity' }

/** addRepo's error for a folder outside any repository, which the UI offers to fix. */
export function isNotGitRepoError(err: unknown): boolean {
  return /is not inside a git repository/i.test(err instanceof Error ? err.message : String(err))
}

export interface DroppedFolder {
  // Absolute, as dropped.
  path: string
  name: string
  // repo: a git repo not in Foreman yet. added: its repo is in Foreman already. not-git: a folder outside any git repo.
  // file and missing: not a folder; the confirmation leaves these out.
  kind: 'repo' | 'added' | 'not-git' | 'file' | 'missing'
  // The repo's top folder, which is what gets added (differs from path for a folder inside a repo).
  root?: string
  // The checked-out branch, or null when detached.
  branch?: string | null
  // origin as host/path (no scheme or credentials), or null without one.
  origin?: string | null
  // Where its workspaces would go.
  workspacesDir?: string
  // For added: the repo in Foreman.
  repoId?: string
}

/** What a notification is about, whatever language its text is in (see MainEvent's notify). */
export type NotifyKind = 'finished' | 'stopped' | 'attention' | 'info'

export type MainEvent =
  | { type: 'browser-links'; links: import('./browserLink').BrowserLinkInfo[] }
  | { type: 'browser-open'; workspaceId: string; url: string }
  | { type: 'browser-state'; workspaceId: string; state: import('./browser').BrowserState }
  | { type: 'browser-shortcut'; workspaceId: string; action: 'address' | 'close' }
  // The whole state. To a window (main/windowState.ts) it carries a number, which the next patch names as its base.
  | { type: 'state'; snapshot: AppSnapshot; seq?: number }
  // What changed since state `base`, as the window's state `seq` (shared/statePatch.ts). Only to a window.
  | { type: 'state-patch'; base: number; seq: number; patch: import('./statePatch').StatePatch }
  | { type: 'chat-item'; sessionId: string; item: ChatItem }
  // A streaming preview grew: its text from `from` on is now `text` (see shared/chatAppend.ts). A window that doesn't hold
  // exactly `from` characters of it ignores this; the preview is sent whole again every few seconds and when it's done.
  | { type: 'chat-append'; sessionId: string; itemId: string; from: number; text: string }
  | { type: 'chat-reset'; sessionId: string; items: ChatItem[] }
  | { type: 'approval'; request: ApprovalRequest }
  | { type: 'approval-resolved'; id: string }
  // O19: `step` and `runId` when the chunk is a setup step's output (the step's own log gets it too).
  | { type: 'setup-log'; workspaceId: string; chunk: string; step?: number; runId?: string }
  // A repository's cloud base build: a chunk of its output (setup-log is per workspace; a build is per repository).
  | { type: 'cloud-build-log'; repoId: string; buildId: string; chunk: string }
  // `workspaceId` (#127): the terminal's, so a phone viewing that workspace gets its terminals' events and no others.
  | { type: 'pty-data'; ptyId: string; data: string; workspaceId?: string }
  | { type: 'pty-exit'; ptyId: string; code: number; workspaceId?: string }
  // A cloud terminal went read-only (its sandbox is asleep or unreachable; `reason` says which) or live again.
  | { type: 'pty-state'; ptyId: string; asleep: boolean; reason?: string; workspaceId?: string }
  // sessionId is empty for notices about the workspace as a whole; `action` is what clicking it opens (agent-access:
  // Settings at Agents on this computer).
  // `kind` (O13b) says what it is, since title and body are in the user's language: a turn that finished or was
  // stopped, something that needs the user (phone pushes go out for these), or anything else.
  // `project`: something a project waits on the person for (docs/ai-employees.md §15); clicking it opens the project's channel.
  | { type: 'notify'; workspaceId: string; sessionId: string; title: string; body: string; action?: 'fix-ci' | 'keep-awake' | 'agent-access'; kind?: NotifyKind; project?: { orgId: string; id: string } }
  // Setup finished and the repo has "Auto-run after setup" on.
  | { type: 'auto-run'; workspaceId: string }
  // A line of `git clone` output for the clone dialog.
  | { type: 'clone-progress'; cloneId: string; line: string }
  // `foreman run --open` started this workspace; switch to it.
  | { type: 'show-workspace'; workspaceId: string }
  // `foreman settings path <key> --open`: open Settings at this registry row.
  | { type: 'show-setting'; id: string }
  // Help → Report a problem… (O20): open the dialog.
  | { type: 'report-problem' }
  // Help → Welcome tour: start the tour.
  | { type: 'tour' }
  // A menu bar command was clicked (shared/menuBar.ts): `id` is a shortcut registry id and `chord` the key the click stands
  // for, or `id` is one of MENU_ACTIONS, which have no key.
  | { type: 'menu-command'; id: string; chord?: string }
  // O21: a second launch named folders (dropped on the app's icon); fetch them with takeLaunchFolders.
  | { type: 'launch-folders' }
  // #1: Quit was asked for while something runs; show the Quit sheet.
  | { type: 'quit-requested' }
  // #3: a foreman:// link arrived (navigation only; the window decides where it goes).
  | { type: 'open-link'; url: string }
  // #3: a tray entry: show this workspace (and tab), or Home when none.
  | { type: 'navigate'; workspaceId?: string; sessionId?: string; project?: { orgId: string; id: string } }
  // #3: Home → Recent's history changed.
  | { type: 'attention-history'; events: import('./attention').AttentionEvent[]; seenAt?: string }
  // G3 · #1: an archive step started, finished or failed.
  | { type: 'archive-progress'; workspaceId: string; progress: ArchiveProgress }
  // The assistant: an item of a thread (streaming ones are not saved), and the thread list when it changes.
  | { type: 'assistant-item'; threadId: string; item: ChatItem }
  | { type: 'assistant-threads'; threads: import('./assistant').AssistantThreadSummary[] }
  // The software factory's records for this app changed; ask factoryOverview / factoryDetail again.
  | { type: 'factory-changed'; appId: string }
  // Phase G2: speech to text. The words so far (each replaces the last), a failure (sessionId absent for the model download),
  // and the model's download state ('downloading' carries bytes of total).
  | { type: 'stt-partial'; sessionId: string; text: string }
  | { type: 'stt-error'; sessionId?: string; message: string }
  | { type: 'stt-model'; state: 'missing' | 'downloading' | 'ready'; bytes?: number; total?: number }
  // The window was minimized or hidden, or shown again (main/windowVisibility.ts); sent to that window only, and on load.
  | { type: 'window-visibility'; visible: boolean }
  // Other computers (shared/remote.ts): the computer chip's view changed.
  | { type: 'computers'; view: import('./remote').ComputersView }
  // Agents on this computer (docs/agent-access.md §9): a sign-in started waiting, ended or was approved, a sign-in was
  // revoked, or the listener started or stopped. What the Api's agentAccessInfo answers; it never holds a code.
  | { type: 'agent-access'; info: import('./agentAccess').AgentAccessInfo }
  // The link to the hub changed (a sign-in started, finished or failed; joined, left or removed). Without the GitHub code: the
  // window asks connectHubInfo for that, which only a session that may administer Foreman is given.
  | { type: 'connect-hub'; info: Omit<import('./connectHub').ConnectHubInfo, 'signIn'> }
  // A computer this window isn't showing needs you (computerId null: this one, while another is shown).
  | { type: 'computer-notify'; computerId: string | null; computerName: string; workspaceId: string; sessionId: string; title: string; body: string; project?: { orgId: string; id: string } }
  // The window came back to this computer by itself: the other one ended control, turned it off, was unpaired, or the
  // link was down when the window loaded.
  | { type: 'computer-left'; name: string; reason: 'denied' | 'off' | 'timeout' | 'unreachable' | 'mismatch' | 'unpaired' }
  // Sending to Langfuse is on, and Langfuse didn't answer (or refused the keys) when Foreman started (docs/telemetry.md, "Langfuse").
  | { type: 'langfuse-unreachable'; host: string; refused: boolean }

// `cloud` patches the repository's cloud settings (null puts them back to the defaults); the build is Foreman's own.
export type RepoPatch = Partial<Pick<Repo, 'name' | 'defaultBranch' | 'remote' | 'setupHintDismissed'>> & { icon?: RepoIcon | null; cloud?: Partial<Omit<RepoCloud, 'build'>> | null }

// G2: `status: null` clears the status (the board's Undo, back to a workspace that had none).
export type WorkspacePatch = Partial<Pick<Workspace, 'name' | 'pinned' | 'labels'>> & { status?: WorkspaceStatus | null; later?: { until?: string } | null; browser?: string | null }

export type SessionPatch = Partial<
  Pick<Session, 'title' | 'agent' | 'model' | 'effort' | 'fastMode' | 'planMode' | 'autoAcceptEdits' | 'includeNote'>
> & {
  // #130: the account to run on (null: the default account). Moving a chat with a conversation follows the agent's rule.
  instanceId?: string | null
}

// What became of a sent message: it began a turn, went into the running one,
// waited in the queue, or was an app command (or empty) and went nowhere.
export type SendDisposition = 'started' | 'steered' | 'queued' | 'handled'

// #1 Archive, in order: stop running tabs, save uncommitted changes as a checkpoint, run the archive script, remove the folder.
export type ArchiveStep = 'stop' | 'checkpoint' | 'script' | 'remove'

export interface ArchiveOptions {
  // Stop running tabs first instead of refusing.
  stopTabs?: boolean
  // Retry from this step (the earlier ones already went through).
  from?: 'checkpoint' | 'script'
  // "Archive anyway": a failed checkpoint or script is logged and archiving goes on.
  anyway?: boolean
}

// A failed checkpoint or archive script stops the archive before anything is deleted.
// O18: `docker` is the container step's result when it ran; its failures never block the archive.
export type ArchiveOutcome = { ok: true; docker?: DockerRemoval } | { ok: false; step: 'checkpoint' | 'script'; detail: string }

/** G3 · #1: one archive step as it goes, streamed to the dialog (`archive-progress`). */
// `sandbox`: a cloud workspace's sandbox stops (it has no checkpoint or folder steps).
export type ArchiveProgressStep = 'stop' | 'checkpoint' | 'diff' | 'script' | 'docker' | 'remove' | 'sandbox'
export interface ArchiveProgress {
  step: ArchiveProgressStep
  status: 'running' | 'done' | 'failed' | 'skipped'
  // O19: the archive steps' own results while the script step runs.
  scriptSteps?: SetupStepResult[]
  detail?: string
}

/** G3 · #13: the workspace's diff as it was when it was archived, shown read-only in the archived view. */
export interface ArchivedDiff {
  at: string
  baseRef: string
  files: DiffFile[]
  truncated: boolean
}

/** What archiving a workspace stops, keeps and deletes (#1). */
export interface ArchivePreview {
  // worktree: Foreman's own folder, removed. direct/adopted: the folder stays. history: nothing on disk.
  kind: 'worktree' | 'direct' | 'adopted' | 'history'
  running: { sessionId: string; title?: string; model: string; startedAt?: string; lastStep?: { name: string; input: unknown } }[]
  checksRunning: boolean
  folder: string
  branch: string
  // Files with uncommitted changes; null when git couldn't say.
  uncommitted: number | null
  // Commits on the branch that aren't on the remote (or base) branch named in `against`.
  unpushed: { count: number; against: string } | null
  terminals: number
  hasArchiveScript: boolean
  // G3 · O19: the archive script's steps, named, when it has more than one.
  archiveSteps?: { name: string; parallel?: boolean }[]
  // O18: the labelled containers archiving would remove; undefined when the repo doesn't remove them.
  docker?: DockerPreview
}

export interface SendOptions {
  attachments?: Attachment[]
  // Override the follow-up setting for this message while a turn is running. `interrupt` ("Interrupt and send") is for an agent whose
  // record has `turns.steer` as the interrupt-restart fallback: the turn is cut and restarted with this message first.
  mode?: 'queue' | 'steer' | 'interrupt'
  // The prompt template the message was written from.
  templateId?: string
  // The id for the turn this message starts (or the one it was queued under).
  turnId?: string
  // This message delivers the workspace note at this revision (set by sendNote).
  noteRevision?: number
  // Leave pending review comments out of this message only; they stay pending.
  skipComments?: boolean
  // Sent by `foreman send` (shown on the queued row).
  via?: 'cli'
  // #5: Foreman sends this itself (auto-fix CI); shown as a receipt on the message.
  origin?: MessageOrigin
  // docs/agent-access.md §4: sent from a capped turn; set by the app's own callers only (a window's message carries none).
  cap?: import('./agentAccess').TurnCap
}

/** What became of a message sent to a chat: its disposition and the turn it belongs to. */
export interface SendReceipt {
  disposition: SendDisposition
  // The turn that carries it: a new one, the running one it steered, or the one a queued message will start.
  turnId?: string
}

/** Where a turn is, looked up by its id. Ended turns come from the persisted turn-end. */
export interface TurnStatus {
  workspaceId: string
  sessionId: string
  turnId: string
  state: 'queued' | 'starting' | 'running' | 'ended'
  outcome?: TurnOutcome
  error?: string
  durationMs?: number
  delta?: TurnDelta
}

/** Why a new chat is being started from another one. */
export type HandOffKind = 'second-opinion' | 'review' | 'continue'

/** Where a handed-off chat came from (Session.handedOffFrom). */
export interface HandedOffFrom {
  sessionId: string
  kind: HandOffKind
  // The source's turn the hand-off was taken after: the answer's turn, else the task's.
  turnId?: string
  sections: ('task' | 'answer' | 'diff')[]
  // Each section's hash as the dialog previewed it.
  hashes?: { task?: string; answer?: string; diff?: string }
  at: string
}

/** What a new chat would be given, as the source chat and the files stood when the dialog opened. */
export interface HandOffPreview {
  kind: HandOffKind
  sourceId: string
  // The source chat's user messages (not steered ones), oldest first. `hash` binds the preview to the text and to the
  // attachments as found. `files`: what was attached to the message, each carried over with it unless `notCarried` says why not.
  tasks: { turnId: string; label: string; bytes: number; hash: string; files?: { name: string; kind: Attachment['kind']; bytes?: number; notCarried?: 'missing' | 'tooLarge' }[] }[]
  // Continue only: the latest turn stopped at a usage limit, so its unfinished message is the default task.
  stoppedAtLimit?: true
  // The message the last answer replied to.
  defaultTaskTurnId?: string
  answer?: { bytes: number; hash: string; turnId: string }
  // Full diff against the base, or only its stat for Continue.
  diff?: { bytes: number; hash: string; files: number; additions: number; deletions: number; baseRef: string; stat: boolean }
  // The first message to start with.
  message: string
  // The model the dialog starts on.
  model: Loadout
  // The follow-up the latest answer's template suggests, for Continue.
  followUp?: { title: string; prompt: string; model?: Loadout }
  // Set when the action isn't available (e.g. the source is still working).
  blocked?: string
}

export interface HandOffRequest {
  kind: HandOffKind
  model: Loadout
  message: string
  // Which sections to send, and the hashes seen in the preview; any difference now makes the start stale.
  taskTurnId?: string
  answer: boolean
  diff: boolean
  expect: { task?: string; answer?: string; diff?: string }
  // #16: hold the new chat to read-only. Refused for an agent that can't enforce it.
  readOnly?: boolean
}

/** #16: how a read-only chat is held to it: Claude's plan mode with leaving it refused, or Codex's read-only sandbox. */
export type ReadOnlyEnforcement = 'plan' | 'sandbox'

/** `stale`: the source changed since the preview, nothing was started; the dialog should refresh. */
export type HandOffResult = { session: Session } | { stale: string }

/** How many of the user's GitHub repos, most recently pushed first, the Clone dialog lists. */
export const GITHUB_REPOS_LISTED = 50

export interface GithubRepo {
  fullName: string
  httpsUrl: string
  sshUrl: string
  description?: string
  pushedAt?: string
  private: boolean
}

/** An account signed in to gh for github.com. */
export interface GithubAccount {
  login: string
  // gh's active account (what `gh auth switch` last picked).
  active: boolean
}

/** Which signed-in accounts can push to a repository's GitHub remote. */
export interface AccountDetection {
  // owner/name of the remote, or null when it isn't on github.com.
  slug: string | null
  // The account to use: the only one that can push, else null.
  account: string | null
  pushers: string[]
}

/** O2: a GitLab host in Settings → Git → Accounts. The token itself never leaves the main process. */
export interface GitlabHostRow {
  host: string
  url: string
  // gitlab.com is built in; the others were added by the user.
  selfManaged: boolean
  tokenSaved: boolean
  // Repositories in Foreman whose remote is on this host.
  repos: string[]
}

/** O2: what "Test connection" found: GitLab's version and who the token signs in as. */
export type GitlabConnection = { ok: true; version: string; user: string } | { ok: false; error: string }

export interface GithubStatus {
  installed: boolean
  loggedIn: boolean
  user?: string
  method: 'cli' | 'token'
  // A personal access token is saved (whichever method is selected).
  tokenSaved: boolean
  detail?: string
}

export interface OpencodeProvider {
  envVar: string
  saved: boolean
  // Found in the user's shell environment.
  detected: boolean
}

export interface EnvChange {
  key: string
  // null removes the variable.
  value: string | null
  // When renaming: the old name, which is removed.
  previousKey?: string
}

/** What started a workspace's process tree: an agent (Claude Code, an ACP agent, Cursor), a terminal tab, or a setup or check script. */
export type ProcessRootKind = 'agent' | 'terminal' | 'script'

/** Processes under one executable name ("claude", "node", "bash") in a workspace's process trees. */
export interface ProcessGroupUsage {
  name: string
  count: number
  memoryBytes: number
}

/** Everything a workspace's agents, terminals and scripts are running, with what they started (MCP servers, hooks, shells). */
export interface WorkspaceResourceUsage {
  workspaceId: string
  processes: number
  memoryBytes: number
  cpuPercent: number
  // The heaviest executable names first (a few at most).
  top: ProcessGroupUsage[]
  // Memory by what started the trees, heaviest first.
  kinds: { kind: ProcessRootKind; processes: number; memoryBytes: number }[]
}

/** Settings → Advanced → Experimental → Show resource usage: Foreman's own processes, and per workspace what it started. */
export interface ResourceUsage {
  // Foreman's own processes (Electron's app metrics), as before.
  cpuPercent: number
  memoryMb: number
  // Per workspace, from the last look at the system's processes (empty until the first one, or when nothing runs).
  workspaces?: WorkspaceResourceUsage[]
}

// Request/response methods, invoked from the renderer.
/** Whether the `foreman` command is on the user's PATH (Settings → Advanced). */
export interface CliInstallStatus {
  installed: boolean
  // Where it runs from when installed.
  path: string | null
  // Something the user still has to do, e.g. open a new terminal.
  note?: string
}

export interface Api {
  getSnapshot(): Promise<AppSnapshot>
  pickDirectory(): Promise<string | null>
  pickFiles(): Promise<string[]>
  // A native open dialog for one file or folder. Returns null when cancelled.
  pickPath(options: { title: string; kind: 'file' | 'directory' | 'save'; defaultPath?: string }): Promise<string | null>
  // `plain`: a folder outside git is added as it is (Repo.plain) rather than refused.
  addRepo(path: string, options?: { plain?: boolean }): Promise<Repo>
  // Clone into parentDir/<name> and add it. Progress arrives as clone-progress events with this cloneId.
  // With an account, clones as that gh account and links the new repo to it. With an organization, the new repo joins
  // it, and Personal's clone location is left as it was.
  cloneRepo(url: string, parentDir: string, cloneId: string, account?: string, organizationId?: string): Promise<Repo>
  // H1: stop a clone started with this id; it rejects, and its partly downloaded folder is removed.
  cancelClone(cloneId: string): Promise<void>
  // The user's GitHub repos (most recently pushed first) and gh's preferred clone protocol; as `account` when given.
  githubRepos(account?: string): Promise<{ repos: GithubRepo[]; protocol: 'https' | 'ssh'; error?: string }>
  // Every github.com account signed in to gh.
  githubAccounts(): Promise<GithubAccount[]>
  // Which signed-in account can push to the repo's remote. With save, links the repo to it (or clears a detected one).
  detectRepoAccount(repoId: string, save?: boolean): Promise<AccountDetection>
  // Push the repo's remote URL (for the SSH note), or null without one.
  remoteUrl(repoId: string): Promise<string | null>
  // A new empty repository in parentDir/<name>, added to Foreman; in the organization, when one is given, as cloneRepo.
  quickStartRepo(parentDir: string, name: string, organizationId?: string): Promise<Repo>
  // H2: Quick start that says when Git has no name and email (rather than failing), and commits as `identity` when given.
  quickStartRepoAs(parentDir: string, name: string, organizationId?: string, identity?: GitIdentity): Promise<MakeRepoResult>
  // A folder outside git becomes a repository (git init, its current files, a first commit) and is added. Without a Git name and email it commits nothing and answers needs-identity; call again with `identity`.
  makeRepo(dir: string, identity?: GitIdentity): Promise<MakeRepoResult>
  forgetRecentRepo(path: string): Promise<void>
  // O21: what each dropped path is (a git repo to add, one already added, a folder outside git, or not a folder). Reads only.
  classifyFolders(paths: string[]): Promise<DroppedFolder[]>
  // O21: folders named on the command line (first launch or a later one) not shown yet; empties the list.
  takeLaunchFolders(): Promise<string[]>
  updateRepo(id: string, patch: RepoPatch): Promise<Repo>
  // Deletes the repo's workspaces (worktrees) and chats; the repository folder is untouched.
  removeRepo(id: string): Promise<void>
  // Organizations (docs/ai-employees.md §3); each refuses while AI employees are off. Creating one may make its memory
  // repository (a new git repository with one commit, added to Foreman) and moves the repositories named from Personal.
  createOrganization(input: import('./organizations').CreateOrganizationInput): Promise<import('./organizations').Organization>
  renameOrganization(id: string, name: string): Promise<import('./organizations').Organization>
  // Its icon on the sidebar's rail and in Settings → Spaces; null clears it.
  setOrganizationIcon(id: string, icon: RepoIcon | null): Promise<import('./organizations').Organization>
  // Its repositories, the memory repository too, go back to Personal; nothing is deleted from disk.
  deleteOrganization(id: string): Promise<void>
  // organizationId null: Personal. An organization's memory repository stays in its organization.
  moveRepoToSpace(repoId: string, organizationId: string | null): Promise<void>
  // For an organization that decided later: give it a memory repository now.
  setOrganizationMemory(organizationId: string, memory: import('./organizations').OrganizationMemory): Promise<import('./organizations').Organization>
  // Link an organization's memory repository to a remote (a private GitHub repository made for it, or a URL pasted) and
  // push it there; from then on each memory commit is pushed, fast-forward only. Unlink stops the pushes; nothing on the
  // remote is deleted. Push now pushes at once (a failed push says why, and is kept on the link).
  linkOrganizationMemory(organizationId: string, link: import('./organizations').MemoryLinkInput): Promise<import('./organizations').Organization>
  unlinkOrganizationMemory(organizationId: string): Promise<import('./organizations').Organization>
  pushOrganizationMemory(organizationId: string): Promise<import('./organizations').Organization>
  // An organization's memory repository (docs/ai-employees.md §4), through Foreman's memory service; each refuses while AI
  // employees are off or the organization has no memory repository. Status looks again (and settles unfinished commits).
  memoryStatus(organizationId: string): Promise<import('./memory').MemoryStatus>
  // The files under memory/, bots/ and repos/ at the head.
  memoryTree(organizationId: string): Promise<import('./memory').MemoryTree>
  // The file at the head; at `commit` (a full or abbreviated sha), as it was there (a version an artifact names).
  memoryReadFile(organizationId: string, path: string, commit?: string): Promise<import('./memory').MemoryFile>
  // Opens the file from the memory repository's folder on this computer as openFile does: a page (a mock) in the browser.
  memoryOpenFile(organizationId: string, path: string): Promise<void>
  // Opens the file as it was at `commit` the same way: written to a temporary folder per organization and commit, with
  // the other pages of its folder at that commit beside it, so a gate's mocks open at the version it shows.
  openMemoryAt(organizationId: string, path: string, commit: string): Promise<void>
  // The commits that touched the file, newest first, with their trailers.
  memoryFileHistory(organizationId: string, path: string): Promise<import('./memory').MemoryCommit[]>
  // At most 10 files, best first, from the search index (a cache in foreman.db).
  memorySearch(organizationId: string, query: string): Promise<import('./memory').MemorySearchHit[]>
  // A person's edit: one commit by git's configured user, against the version they opened (null: a new file). A file
  // changed since is a conflict with both versions; foreign changes, secrets and sensitive paths are refused.
  memoryWriteFile(organizationId: string, path: string, text: string, expectedBlob: string | null): Promise<import('./memory').MemoryWriteResult>
  // Accept changes Foreman didn't make (uncommitted ones are committed as the person's), so Foreman writes again.
  memoryAcceptForeign(organizationId: string): Promise<import('./memory').MemoryStatus>
  // AI employees (docs/ai-employees.md §5); each refuses while AI employees are off or the organization has no memory
  // repository. The definitions at the memory repository's head, in full, with their lifecycle here.
  listEmployees(organizationId: string): Promise<import('./employees').EmployeeList>
  // One request to the person's default agent (no shell, no files, no tools) for a new employee's words, a free hat
  // colour and suggestions, all off; nothing in it is a grant. Refused under Privacy mode.
  generateEmployeeDraft(organizationId: string, input: import('./employees').EmployeeDraftInput): Promise<import('./employees').EmployeeDraftResult>
  // The same request with the draft's current words and the person's change; the hat and every setting stay.
  refineEmployeeDraft(organizationId: string, draft: import('./employees').EmployeeDraftText, request: string): Promise<import('./employees').EmployeeDraftResult>
  // Write a full prompt (docs/prompt-writer.md): the New workspace dialog's first message and whose way of prompting to
  // follow (Claude Code, Codex or any other agent), and the person's answers when the model asked questions, sent in one
  // request to the default agent (no tools, run outside any repository). A failure comes back as a reason; nothing is
  // sent in privacy mode.
  writePrompt(input: import('./promptWriter').WritePromptInput): Promise<import('./promptWriter').WritePromptResult>
  // bots/<id>.toml and memory/bots/<id>/ in one commit by the person; a draft, or approved here with `approve`.
  createEmployee(organizationId: string, definition: import('./employees').EmployeeDefinition, options: { approve?: boolean }): Promise<import('./employees').EmployeeView>
  // One of the job templates (docs/ai-employees.md §16), made and approved at once with its own access; main decides its
  // name, hat and id. Refuses an unknown template. If approving fails it stays a draft and `approveError` says why.
  addTemplateEmployee(organizationId: string, templateId: string): Promise<{ employee: import('./employees').EmployeeView; approveError?: string }>
  // Against the file's blob as read; a file changed since is a conflict. A moved fingerprint needs approving again.
  updateEmployee(organizationId: string, id: string, definition: import('./employees').EmployeeDefinition, expectedBlob: string, expectedPromptBlob?: string | null): Promise<import('./employees').EmployeeUpdateResult>
  // Records the definition's fingerprint on this computer; with `expectedFingerprint`, refused if it changed meanwhile.
  approveEmployee(organizationId: string, id: string, expectedFingerprint?: string): Promise<import('./employees').EmployeeView>
  pauseEmployee(organizationId: string, id: string): Promise<void>
  resumeEmployee(organizationId: string, id: string): Promise<void>
  // It never runs again here; its definition and memory stay in the memory repository.
  retireEmployee(organizationId: string, id: string): Promise<void>
  // H24: a retired employee comes back paused (approved before) or as a draft.
  bringBackEmployee(organizationId: string, id: string): Promise<void>
  // Turn one of its triggers off on this computer, or on again (docs/ai-employees.md §8): narrowing only, so its
  // definition and approval don't change; on again, its next planned time is worked out from now.
  setEmployeeTriggerOff(organizationId: string, employeeId: string, triggerId: string, off: boolean): Promise<void>
  // Learning from the person's corrections (docs/ai-employees.md §4): what an employee learned (its MEMORY.md, newest
  // first, and its last tidy-up); Tidy now (refused under Privacy mode or while the organization has it off); Undo last
  // night; Forget a line (only while MEMORY.md is the version shown); the organization's switch, off by default.
  employeeLearned(organizationId: string, employeeId: string): Promise<import('./tidyUp').LearnedView>
  tidyEmployeeMemory(organizationId: string, employeeId: string): Promise<import('./tidyUp').TidyRecord>
  undoEmployeeTidyUp(organizationId: string, employeeId: string): Promise<void>
  forgetLearnedLine(organizationId: string, employeeId: string, line: string, blob: string | null): Promise<void>
  setOrganizationLearning(organizationId: string, on: boolean): Promise<void>
  /** The program manager's morning check here: off or on, its time (HH:MM) and days (0 is Sunday). */
  setMorningCheck(organizationId: string, patch: { off?: boolean; time?: string; days?: number[] }): Promise<import('./morningCheck').MorningCheckView>
  /** An AI employee's skills (shared/skills.ts): what each is for, who wrote it, and the runs that used it. */
  employeeSkills(organizationId: string, employeeId: string): Promise<import('./skills').EmployeeSkill[]>
  /** The person's skill, new (expectedBlob null) or changed from the version they opened; renamed from previousName. */
  saveEmployeeSkill(organizationId: string, employeeId: string, skill: import('./skills').SkillText, expectedBlob: string | null, previousName?: string): Promise<import('./skills').EmployeeSkill[]>
  removeEmployeeSkill(organizationId: string, employeeId: string, name: string, expectedBlob: string): Promise<import('./skills').EmployeeSkill[]>
  // An employee's work (docs/ai-employees.md §6); each refuses while AI employees are off. Ask: a task first, then
  // admitted, held (paused, its lane or the organization's limit busy) or refused with the reason on the task. No
  // repository: the first it may write, else the first it may read.
  askEmployee(organizationId: string, employeeId: string, input: import('./employeeWork').EmployeeAskInput): Promise<import('./employeeWork').EmployeeTask>
  // A task whose body asks it to work through its standing responsibilities and report.
  runEmployeeNow(organizationId: string, employeeId: string, input?: { repoId?: string }): Promise<import('./employeeWork').EmployeeTask>
  // Newest first; one employee's, or the organization's.
  // `channel: 'org'`: only the tasks asked in the organization's channel (docs/ai-employees.md §15).
  listEmployeeTasks(organizationId: string, employeeId?: string, options?: { channel?: 'org' }): Promise<import('./employeeWork').EmployeeTask[]>
  listEmployeeRuns(organizationId: string, employeeId?: string, taskId?: string): Promise<import('./employeeWork').EmployeeRun[]>
  // Stop now (§6.6): the run is cancelled and its task goes back to open, held as stopped until Retry.
  stopEmployeeRun(runId: string): Promise<void>
  // Another attempt at a task that isn't running (waiting, stopped or closed blocked), with the same request id.
  retryEmployeeTask(taskId: string): Promise<import('./employeeWork').EmployeeTask>
  // Closes it as canceled, stopping a run that is going.
  cancelEmployeeTask(taskId: string): Promise<import('./employeeWork').EmployeeTask>
  // An employee's question (ask_person, docs/ai-employees.md §6.4): one answer per question, refused for a second. The
  // answer is the task's continuation, admitted (held or refused) like any run. It never approves anything.
  answerEmployeeQuestion(taskId: string, questionId: string, answer: string | string[]): Promise<import('./employeeWork').EmployeeTask>
  // An employee's proposed memory change: Keep commits it as the person (a file changed since is a conflict, and it
  // stays proposed); Retire drops it, writing nothing.
  /** Keep an employee's memory proposal; `edited`: the whole file as the person changed it first (a skill's Edit…). */
  keepMemoryProposal(organizationId: string, proposalId: string, edited?: string): Promise<{ ok: true; commit: string | null } | { ok: false; path: string; conflict: { blob: string | null; text: string | null } }>
  retireMemoryProposal(organizationId: string, proposalId: string): Promise<void>
  // Employees working together (docs/ai-employees.md §7): a task with its chain (the task it was handed off from, those
  // handed off from it, its chain's ledger and its log, for receipts); raising a spent chain's runs (Needs you); and the
  // organization's lead employee on this computer (null: none), which unaddressed work and escalations go to.
  employeeTaskChain(taskId: string): Promise<import('./employeeWork').EmployeeTaskChain>
  raiseEmployeeRootLimit(rootId: string): Promise<import('./employeeWork').EmployeeRootLedger>
  setOrganizationLead(organizationId: string, employeeId: string | null): Promise<import('./organizations').Organization>
  // Ask a follow-up of a finished task's employee: a new task for them in the same chain, reading what the task said and
  // the memory it named (a project's task: the file it wrote, in the project's workspace).
  askEmployeeFollowUp(taskId: string, question: string): Promise<import('./employeeWork').EmployeeTask>
  // Projects (docs/ai-employees.md §15): the person tags the organization's program manager, who plans it; Foreman starts
  // its parts. A decision answers one thing the project waits on (`waitId`: its plan, a part's gate, a stuck task, the
  // final gate); anything else is refused.
  startProject(organizationId: string, input: import('./projects').StartProjectInput): Promise<import('./projects').Project>
  // `options.seen`: the plan the person decided on (one changed since is refused); `options.pick`: the mock picked at a gate.
  decideProject(projectId: string, waitId: string, decision: import('./projects').ProjectDecision, note?: string, options?: import('./projects').ProjectDecideOptions): Promise<import('./projects').Project>
  // Undo approval: take back an approval at a part's gate (by its time) while what it started still runs, unpublished.
  undoProjectDecision(projectId: string, at: string): Promise<import('./projects').Project>
  // Answer the program manager's questions before she plans (`waitId`: the questions it waits on), one answer per
  // question; or let her plan with what she has (`options.skip`, or null), with the answers given so far, blank for the
  // rest. `options.seen`: the round answered (questions changed since are refused).
  answerProject(projectId: string, waitId: string, answers: string[] | null, options?: import('./projects').ProjectAnswerOptions): Promise<import('./projects').Project>
  // Hold it (what is running finishes, nothing new starts), or let it go on.
  pauseProject(projectId: string, paused: boolean): Promise<import('./projects').Project>
  // Its going tasks are canceled and it closes stopped; its artifacts and its employees' memory stay.
  stopProject(projectId: string): Promise<import('./projects').Project>
  // A project's channel (§15): every one of an organization's, archived too (the Channels page); renaming changes only the
  // name shown; archiving a closed one takes it off the sidebar, read-only, until restored; deleting stops it first and
  // removes it from Foreman, its files in the memory repository staying unless `removeFiles`.
  listChannels(organizationId: string): Promise<import('./projects').Project[]>
  renameProject(projectId: string, name: string): Promise<import('./projects').Project>
  archiveProject(projectId: string, archived: boolean): Promise<import('./projects').Project>
  deleteProject(projectId: string, options?: import('./projects').DeleteProjectOptions): Promise<void>
  // A note in the project's channel: kept, wakes nobody.
  noteProject(projectId: string, text: string): Promise<import('./projects').Project>
  // "Not this time" on a line of the program manager's memory a plan said it followed (skip false takes it back): her
  // next plan of this project leaves it out; her memory is unchanged.
  skipFollowedLine(projectId: string, line: string, skip: boolean): Promise<import('./projects').Project>
  // The publisher following the pull request it opened (docs/ai-employees.md §15): Stop following (the channel's More
  // menu), and Resume following (from the head as it is then; the rounds start again when they were why it stopped).
  stopFollowingPullRequest(projectId: string): Promise<import('./projects').Project>
  resumeFollowingPullRequest(projectId: string): Promise<import('./projects').Project>
  // `@Name …` in the project's channel: a follow-up to that employee, reading what they last wrote in it.
  askProjectFollowUp(projectId: string, employeeId: string, question: string): Promise<import('./employeeWork').EmployeeTask>
  // An organization made before program managers (or whose making of her failed): make and approve her now.
  addProgramManager(organizationId: string): Promise<import('./organizations').Organization>
  // An employee's held outward action (docs/ai-employees.md §9), in Needs you: Send (with `edits`, Edit then send: its
  // words only, never where it goes), sent at most once; an uncertain one only with `checked` (the person looked and it
  // didn't arrive). Skip sends nothing. Confirm records an uncertain one as arrived, sending nothing.
  sendEmployeeAction(actionId: string, options?: { edits?: Record<string, string>; checked?: boolean }): Promise<import('./employeeActions').EmployeeAction>
  skipEmployeeAction(actionId: string): Promise<import('./employeeActions').EmployeeAction>
  confirmEmployeeAction(actionId: string): Promise<import('./employeeActions').EmployeeAction>
  updateRepoSettings(repoId: string, patch: RepoSettingsPatch): Promise<void>
  // With fetch, updates from the remote first.
  listBranches(repoId: string, options?: { fetch?: boolean }): Promise<BranchInfo[]>
  listRemotes(repoId: string): Promise<string[]>
  // `patterns` are the ones applied: .worktreeinclude's when the repo has one.
  previewFilesToCopy(repoId: string, patterns?: string[]): Promise<{ files: string[]; fromWorktreeInclude: boolean; patterns: string[] }>
  // A favicon found in the repo (public/favicon.svg and similar), as a data URL.
  detectRepoIcon(repoId: string): Promise<string | null>
  // Opens .foreman/settings.toml (created if missing) in the editor.
  openRepoSettingsFile(repoId: string): Promise<void>
  // Environment variables (Settings → Advanced → Environment)
  envView(scope: EnvScope): Promise<EnvView>
  setEnvVars(scope: EnvScope, changes: EnvChange[]): Promise<void>
  revealEnvVar(scope: EnvScope, key: string, layer?: 'own' | 'shared' | 'inherited'): Promise<string | null>
  setEnvFiles(scope: EnvScope, files: string[]): Promise<void>
  // Copy an agent key from the user's shell into Settings → Advanced → Environment.
  importKeyFromShell(name: AgentKeyName): Promise<boolean>
  opencodeProviders(): Promise<OpencodeProvider[]>
  setProviderKey(envVar: string, value: string | null): Promise<void>
  // Integrations (Settings → Connections → Integrations; Repository settings → Integrations)
  addConnection(input: import('./integrations').NewConnection): Promise<import('./integrations').AddConnectionResult>
  updateConnection(id: string, patch: import('./integrations').ConnectionPatch): Promise<import('./integrations').AddConnectionResult>
  checkConnection(id: string): Promise<import('./integrations').ConnectionView>
  // Stops a Notion sign-in waiting in the browser (its addConnection or updateConnection then answers that it was cancelled).
  cancelConnectionSignIn(): Promise<void>
  connectionRemovalImpact(id: string): Promise<{ repos: string[]; isDefault: boolean; rules: number }>
  removeConnection(id: string): Promise<void>
  setIntegrationDefault(service: import('./integrations').IntegrationService, id: string | null): Promise<void>
  repoIntegrations(repoId: string): Promise<import('./integrations').RepoServiceView[]>
  setRepoIntegration(repoId: string, service: import('./integrations').IntegrationService, choice: string): Promise<void>
  setRepoIntegrationOptions(repoId: string, options: { rules?: 'mine' | 'off'; allowOwnMcp?: import('./integrations').IntegrationService[]; dismissSuggestion?: boolean; starts?: Partial<Record<import('./integrations').RepoIntegrationService, 'on' | 'off' | 'default'>> }): Promise<void>
  // A workspace's integrations: switch one on or off for its next turns.
  setWorkspaceIntegration(workspaceId: string, service: import('./integrations').RepoIntegrationService, on: boolean): Promise<void>
  applyConnectionToRepos(connectionId: string, repoIds: string[]): Promise<void>
  acceptIntegrationSuggestion(repoId: string): Promise<void>
  // "Make it a connection": the repository's own GH_TOKEN becomes a connection it uses; the variable stays where it is.
  importRepoGithubToken(repoId: string): Promise<import('./integrations').AddConnectionResult>
  integrationActivity(repoId?: string): Promise<import('./integrations').BridgeActivity[]>
  // Per integration agents may use here: how many tools, and roughly how many tokens their definitions take.
  integrationToolCosts(repoId: string): Promise<import('./integrations').ToolCost[]>
  // Hosted MCP servers (docs/hosted-mcp.md): any server added once, for every agent of the repositories that turn it on.
  // Connects to an address and says how it signs in; nothing is saved.
  probeMcpServer(url: string): Promise<import('./integrations').McpProbeResult>
  // Saves the server. 'token' and 'none' are checked (and their tools listed) first; 'oauth' is saved signed out, for signInMcpServer.
  addMcpServer(input: import('./integrations').NewHostedMcpServer): Promise<import('./integrations').HostedMcpResult>
  // Browser sign-in: opens the server's sign-in page and resolves when it comes back (or fails, is cancelled or times out).
  signInMcpServer(id: string): Promise<import('./integrations').HostedMcpResult>
  cancelMcpSignIn(id: string): Promise<void>
  updateMcpServer(id: string, patch: import('./integrations').HostedMcpPatch): Promise<import('./integrations').HostedMcpResult>
  // Lists the server's tools again: new ones start off, changed ones are flagged.
  refreshMcpTools(id: string): Promise<import('./integrations').HostedMcpResult>
  // Ends the sign-in (asking the server to revoke it where it can), forgets the credential and turns it off everywhere.
  removeMcpServer(id: string): Promise<void>
  repoMcpServers(repoId: string): Promise<import('./integrations').RepoHostedMcpView[]>
  setRepoMcpServer(repoId: string, serverId: string, options: { on?: boolean; allowOwn?: boolean }): Promise<void>
  applyMcpServerToRepos(serverId: string, repoIds: string[]): Promise<void>
  ghAccountsForIntegrations(): Promise<{ login: string; active: boolean; connected: boolean }[]>
  // Slack
  slackManifest(): Promise<{ url: string; json: string }>
  slackPeople(connectionId: string, query: string): Promise<import('./integrations').SlackPersonView[]>
  slackChannels(connectionId: string): Promise<import('./integrations').SlackChannelView[]>
  saveSlackRule(rule: import('./integrations').SlackRule): Promise<import('./integrations').SlackRule>
  consentSlackRule(id: string): Promise<import('./integrations').SlackRule>
  deleteSlackRule(id: string): Promise<void>
  linkPerson(link: import('./integrations').PersonLink): Promise<void>
  unlinkPerson(githubLogin: string, slackTeamId: string): Promise<void>
  slackDeliveries(connectionId?: string): Promise<import('./integrations').SlackDelivery[]>
  answerSlackAsk(id: string, action: 'send' | 'skip', text?: string): Promise<void>
  resendSlackDelivery(id: string): Promise<void>
  // Linear
  linearMyIssues(repoId: string): Promise<{ issues: import('./linearLink').LinearIssueSummary[]; connection: string } | { error: string }>
  resolveLinearLink(repoId: string, ref: string): Promise<LinearLinkInfo>
  // GitHub
  githubStatus(): Promise<GithubStatus>
  setGithubToken(token: string | null): Promise<void>
  // O2: GitLab hosts. Saving a token tests it first and saves nothing unless the host answers as GitLab.
  gitlabHosts(): Promise<{ hosts: GitlabHostRow[]; glab: boolean }>
  testGitlabHost(url: string, token?: string): Promise<GitlabConnection>
  saveGitlabToken(url: string, token: string | null): Promise<GitlabConnection | null>
  removeGitlabHost(host: string): Promise<void>
  // Copies the token glab holds for the host into Foreman's vault, after testing it. Only on the user's click.
  useGlabToken(url: string): Promise<GitlabConnection>
  // System
  whichBinary(name: 'claude' | 'codex' | 'opencode' | 'gh'): Promise<string | null>
  // null when the platform has no such permission (not macOS).
  fullDiskAccess(): Promise<boolean | null>
  openFullDiskAccessSettings(): Promise<void>
  resourceUsage(): Promise<ResourceUsage>
  // Report a problem → Save diagnostics…: writes the redacted diagnostics bundle where the user chooses; null when cancelled.
  saveDiagnostics(): Promise<string | null>
  // The `foreman` command: whether it's on the PATH, and putting it there.
  cliStatus(): Promise<CliInstallStatus>
  installCli(): Promise<CliInstallStatus>
  createWorkspace(repoId: string, options?: CreateWorkspaceOptions): Promise<Workspace>
  // Compare models: sibling workspaces from a fresh checkpoint, the same prompt in each. No winner, no merge.
  startCompare(workspaceId: string, request: CompareRequest): Promise<CompareResult>
  // Archive every workspace of a comparison except the one to keep (refused while any is running).
  archiveCompareOthers(compareId: string, keepWorkspaceId: string): Promise<void>
  // Add a worktree that already exists on disk as a workspace.
  adoptWorktree(repoId: string, path: string, options: AdoptWorktreeOptions): Promise<Workspace>
  listWorktrees(repoId: string): Promise<WorktreeInfo[]>
  updateWorkspace(id: string, patch: WorkspacePatch): Promise<void>
  // Foreman for Chrome: the browsers Foreman knows (allowed or waiting to be allowed, connected or not).
  browserLinks(): Promise<import('./browserLink').BrowserLinkInfo[]>
  // Allow a waiting browser, or rename an allowed one.
  allowBrowser(id: string, name: string): Promise<void>
  // Forget a browser: it must be allowed again to connect.
  forgetBrowser(id: string): Promise<void>
  // The unpacked extension's folder, for Chrome's "Load unpacked"; reveal shows it in the file manager.
  browserExtensionFolder(): Promise<string>
  revealBrowserExtension(): Promise<void>
  // #1: without stopTabs, refuses while an agent runs. A failed checkpoint or archive script stops before anything is deleted.
  archiveWorkspace(id: string, deleteBranch: boolean, options?: ArchiveOptions): Promise<ArchiveOutcome>
  archivePreview(id: string): Promise<ArchivePreview>
  // O18: a workspace's labelled Docker containers, for the settings row; or remove them again after an archive.
  dockerContainers(workspaceId: string): Promise<DockerListing>
  removeDockerContainers(workspaceId: string): Promise<DockerRemoval>
  // G3 · O18: hide Home's "still running after archive" line without removing anything.
  dismissDockerLeft(workspaceId: string): Promise<void>
  // An archive that stopped on a failed step: keep the workspace, and take it out of Needs you.
  dismissArchiveStopped(workspaceId: string): Promise<void>
  // G3 · #13: the diff kept when the workspace was archived (null when none was kept), and a new workspace from an
  // archived chat, carrying that chat's history as text (the new workspace starts from the base branch).
  archivedDiff(workspaceId: string): Promise<ArchivedDiff | null>
  forkArchivedChat(sessionId: string): Promise<Workspace>
  // #1 Stop safely: the Quit sheet and the review of turns a quit or crash stopped.
  quitPlan(): Promise<QuitPlan>
  quitNow(): Promise<void>
  quitWhenFinished(): Promise<void>
  // O10: quit and leave the kept turns running in the background host.
  quitKeepRunning(): Promise<void>
  dismissReconnected(): Promise<void>
  // Settings' "Check now", and the update notice's Later (skip false) or Skip this version (skip true).
  checkForUpdates(): Promise<import('./appUpdate').UpdateCheckResult>
  dismissUpdate(skip: boolean): Promise<void>
  // The update card: download the offered release, stop the download, install it at quit (or not), restart to install it
  // now or once the running turns end (and cancel that wait).
  downloadUpdate(): Promise<void>
  stopUpdateDownload(): Promise<void>
  installUpdateOnQuit(on: boolean): Promise<void>
  restartToUpdate(whenIdle: boolean): Promise<void>
  cancelUpdateRestart(): Promise<void>
  // "What's new": a release's notes (null when GitHub can't say), and the "Updated to …" toast has been shown.
  releaseNotes(version: string): Promise<import('./appUpdate').ReleaseNotes | null>
  dismissUpdated(): Promise<void>
  cancelQuit(): Promise<void>
  stopReview(): Promise<StopReviewRow[]>
  // Sends the stopped turn's message again in its tab; only ever called by that row's Retry.
  retryStopped(turnId: string): Promise<void>
  // One entry (a turn id or `checks:<workspace id>`), or all of them.
  dismissStopped(key?: string): Promise<void>
  unarchiveWorkspace(id: string): Promise<void>
  forgetWorkspace(id: string): Promise<void>
  // Archived: what deleting would lose, delete for good (chats, archive checkpoint, logs, local branch), and Keep (never cleaned up).
  archivedWork(ids: string[]): Promise<ArchivedWork[]>
  deleteArchived(ids: string[]): Promise<void>
  keepArchived(id: string, keep: boolean): Promise<void>
  // Give a history-only workspace a worktree. Refused (with the reason) unless its branch exists here.
  activateWorkspace(id: string): Promise<void>
  // Export (Workspace menu → Export…): the chats to review, then the file.
  exportInfo(workspaceId: string): Promise<ExportInfo>
  searchChats(query: string, options?: ChatSearchOptions): Promise<ChatHit[]>
  searchNotes(query: string): Promise<NoteHit[]>
  // Save the workspace note. A change makes the next revision; nothing is sent to any chat.
  saveNote(workspaceId: string, text: string): Promise<void>
  // Queue the current note as a normal message in this tab.
  sendNote(sessionId: string): Promise<SendReceipt>
  usageReport(days: number): Promise<UsageReport>
  dataInfo(): Promise<DataInfo>
  backupNow(): Promise<BackupResult>
  // H5: the backups in the backup folder, newest first; delete one; show one in the file manager; restore one. Restore backs
  // up what is here now first, then restarts Foreman on the backup (`restarting` false: this build can't restart itself, so
  // the restore happens at the next start).
  listBackups(): Promise<BackupEntry[]>
  deleteBackup(path: string): Promise<void>
  showBackup(path: string): Promise<void>
  restoreBackup(path: string): Promise<{ safety: BackupResult; restarting: boolean }>
  // Foreman's own traces to the user's Langfuse (docs/telemetry.md, "Langfuse"): this computer's window only.
  langfuseExportStatus(): Promise<import('./langfuseExport').LangfuseExportStatus>
  setLangfuseExport(choice: import('./langfuseExport').LangfuseExportChoice): Promise<import('./langfuseExport').LangfuseExportStatus>
  sendEarlierToLangfuse(days: number): Promise<import('./langfuseExport').LangfuseExportStatus>
  gitBackupStatus(): Promise<GitBackupStatus>
  configureGitBackup(config: GitBackupConfig): Promise<GitBackupStatus>
  // H10: the background service (`foreman service`) in Settings → Advanced. Null where this Foreman can't have one (the demo).
  backgroundService(): Promise<BackgroundServiceView | null>
  setBackgroundService(on: boolean): Promise<BackgroundServiceView | null>
  restartBackgroundService(): Promise<void>
  disconnectGitBackup(): Promise<GitBackupStatus>
  createGitBackupGithubRepo(name: string, account?: string): Promise<GitBackupStatus>
  gitBackupNow(): Promise<GitBackupRunResult>
  previewGitBackup(remoteUrl: string, account?: string): Promise<GitBackupPreview>
  restoreGitBackup(choice: GitBackupRestoreChoice): Promise<GitBackupRestoreResult>
  deleteLegacyFiles(): Promise<void>
  exportWorkspace(workspaceId: string, options: ExportOptions): Promise<ExportSummary>
  // Import: stage a file in quarantine and preview it, then create the workspace (or drop the stage).
  stageImport(file: string, passphrase?: string): Promise<StageResult>
  importStaged(stageId: string, choice: ImportChoice): Promise<Workspace>
  discardImport(stageId: string): Promise<void>
  getSetupLog(workspaceId: string): Promise<string>
  startHeldMessage(workspaceId: string): Promise<void>
  // What gh says about an issue or PR URL, and whether this repository can check it out.
  resolveGithubLink(repoId: string, url: string): Promise<GithubLinkInfo>
  rerunSetup(workspaceId: string): Promise<void>
  // O19: carry on from the step that failed, keeping the steps that passed; stop the running step; each step's own log.
  retrySetup(workspaceId: string): Promise<void>
  stopSetup(workspaceId: string): Promise<void>
  getSetupStepLogs(workspaceId: string): Promise<{ runId: string; logs: string[] } | null>
  // Chat tabs
  createSession(workspaceId: string, patch?: SessionPatch): Promise<Session>
  // A new tab that continues this chat's conversation from its latest message.
  // Without a turn, fork after the latest answer. `before` (#16 Edit and resend): from just before that turn's
  // message instead; for the chat's first message, a plain new chat.
  forkSession(sessionId: string, turnId?: string, options?: { before?: boolean }): Promise<Session>
  // Second opinion / Continue in another chat: what a new chat would be given, then start it.
  prepareHandOff(sourceId: string, kind: HandOffKind): Promise<HandOffPreview>
  startHandOff(sourceId: string, request: HandOffRequest): Promise<HandOffResult>
  updateSession(sessionId: string, patch: SessionPatch): Promise<void>
  closeSession(sessionId: string): Promise<void>
  reopenSession(workspaceId: string, sessionId?: string): Promise<Session | null>
  // `live`: with the previews still streaming (shown, not saved yet), as a window opening the chat mid-turn shows it.
  getChat(sessionId: string, live?: boolean): Promise<ChatItem[]>
  sendMessage(sessionId: string, text: string, options?: SendOptions): Promise<SendDisposition>
  removeQueued(sessionId: string, messageId: string): Promise<void>
  steerQueued(sessionId: string, messageId: string): Promise<void>
  // Edit a queued message's text where it sits (keeps its turn id), or move it one place; both checked against the queue revision.
  // G4 #12: `attachments`, when given, replaces the message's attachments (added or removed in the editor).
  editQueued(sessionId: string, messageId: string, text: string, revision: number, attachments?: Attachment[]): Promise<QueueChangeResult>
  moveQueued(sessionId: string, messageId: string, direction: QueueMove, revision: number): Promise<QueueChangeResult>
  cancel(sessionId: string): Promise<void>
  pendingApprovals(): Promise<ApprovalRequest[]>
  // G2: `via` says where it was answered, for Home → Recent (the phone server passes 'phone'; the window leaves it out).
  // An outside agent's answer is recorded only through its own tools' path (Core.answerAsOutside, docs/agent-access.md §4),
  // so an Api caller that says 'outside' is taken as the window.
  respondApproval(id: string, response: ApprovalResponse, via?: Exclude<ApprovalVia, 'outside'>): Promise<void>
  // #3: Home → Recent's history, newest first, and when it was last marked seen.
  attentionHistory(): Promise<{ events: import('./attention').AttentionEvent[]; seenAt?: string }>
  // #3: "Mark all seen". Only the history's marker moves; no reason is resolved.
  markAttentionSeen(): Promise<void>
  // #3: the PR hover card's Refresh, through the shared PR cache (its back-off still holds).
  refreshPullRequest(workspaceId: string): Promise<'ok' | 'no-pr' | 'paused' | 'unavailable'>
  restoreCheckpoint(sessionId: string, turnId: string): Promise<void>
  slashCommands(sessionId: string): Promise<SlashCommandInfo[]>
  // MCP servers for this chat. `restart` re-reads the configuration and connects again.
  mcpStatus(sessionId: string, restart?: boolean): Promise<McpStatusResult>
  // The MCP servers this repo proposes, and whether this computer approved them. Nothing runs from here.
  repoMcp(workspaceId: string): Promise<RepoMcpView>
  // Approve exactly these servers (by name) as they are now; every other proposed server stays unapproved.
  // `shown` (name → fingerprint, as repoMcp listed them): refused when a named server is no longer what was shown.
  approveRepoMcp(workspaceId: string, names: string[], shown?: Record<string, string>): Promise<void>
  // Scheduled templates (R-5). Saving a schedule approves the template and repo as they are now.
  // `shown`: the fingerprint the caller showed the user (scheduleFingerprint's). When what would be approved now differs, nothing is saved and the error names the parts.
  saveSchedule(input: ScheduleRequest, id?: string, shown?: ScheduleFingerprint): Promise<Schedule>
  approveSchedule(id: string, shown?: ScheduleFingerprint): Promise<void>
  // What saving this request would approve, as it stands now: the fingerprint to send back as `shown`, and the parts in words. Reads only; refuses what saveSchedule would refuse.
  scheduleFingerprint(input: ScheduleRequest): Promise<ScheduleFingerprintView>
  pauseSchedule(id: string): Promise<void>
  // M13: one run now, outside the schedule's times (its next time stays).
  runScheduleNow(id: string): Promise<void>
  resumeSchedule(id: string): Promise<void>
  deleteSchedule(id: string): Promise<void>
  stopScheduledRun(occurrenceId: string): Promise<void>
  // Flows (docs/loops-and-graphs.md), behind Settings → Advanced → Experimental → Flows: each refuses while it is off.
  // Built-in starters, repository files (only `repoId`'s when given) and personal flows, each with its problems.
  listFlows(repoId?: string): Promise<FlowListing[]>
  // Saves the document as a personal flow (a new one without `id`); a flow with errors isn't saved and its problems come back.
  savePersonalFlow(input: { id?: string; toml: string }): Promise<{ flow: FlowListing } | { problems: string[] }>
  deletePersonalFlow(id: string): Promise<void>
  // Personas (who a flow's step is), behind the same switch: built-in, a repository's .foreman/personas and .claude/agents
  // files (only `repoId`'s when given) and personal ones, with the MCP servers repositories propose; saving and deleting
  // personal ones as with flows.
  listPersonas(repoId?: string): Promise<PersonaList>
  savePersonalPersona(input: { id?: string; markdown: string }): Promise<{ persona: PersonaListing } | { problems: string[] }>
  deletePersonalPersona(id: string): Promise<void>
  // The software factory's apps and work orders, read only (docs/research/software-factory-impl-2.md §5.2); empty while Flows is off.
  factoryOverview(): Promise<import('./factoryView').FactoryOverview>
  // The Factory screen's actions and what they need to know (shared/factoryActions.ts). The desktop window's alone.
  factorySetup(): Promise<import('./factoryActions').FactorySetupStatus>
  factoryAct(action: import('./factoryActions').FactoryAction): Promise<import('./factoryActions').FactoryActionResult>
  factoryInspect(input: { folder?: string; plan?: string }): Promise<import('./factoryActions').FactoryInspection>
  factoryProfileCheck(input: { appId: string; toml: string }): Promise<import('./factoryActions').FactoryProfileCheck>
  factoryPublishView(input: { appId: string; orderId: string }): Promise<import('./factoryActions').FactoryPublishView>
  factoryDetail(input: { appId: string; orderId?: string }): Promise<import('./factoryView').FactoryDetail>
  // Running a flow: what starting it would approve (and the inputs it asks for), starting it with the fingerprint that
  // was shown (refused when it changed since), stopping a run, and the runs (one repository's when given).
  flowRunPreview(input: { flowId: string; repoId: string; baseBranch: string }): Promise<FlowRunPreview>
  startFlowRun(input: FlowRunStart): Promise<FlowRun>
  stopFlowRun(runId: string): Promise<void>
  listFlowRuns(repoId?: string): Promise<FlowRun[]>
  // A workspace's lineage (docs/loops-and-graphs.md, "Recovering graphs from what happened"), behind the same switch: its
  // history through one lens (the graph, its outline, its Mermaid source and the records it lacks), and a draft flow
  // made from it with what the draft leaves out. Both read only.
  workspaceLineage(workspaceId: string, lens: import('./lineage').LineageLens): Promise<import('./lineage').WorkspaceLineage>
  lineageFlowDraft(workspaceId: string): Promise<import('./lineage').LineageFlowDraft>
  // #11: tick "Resume at …" on the latest turn's limit card; untick / Cancel / Dismiss; "Resume now" on a missed one.
  armLimitResume(sessionId: string, turnId: string): Promise<void>
  cancelLimitResume(sessionId: string): Promise<void>
  resumeLimitNow(sessionId: string): Promise<void>
  // Limits that recover (docs/agents.md 7): read each account's usage windows now (Usage → Limits, Refresh), and move a
  // paused chat to another account of its agent and resume it there (`to`: null is the agent's default account).
  refreshLimits(): Promise<void>
  continueOnAccount(sessionId: string, to: string | null): Promise<void>
  // Pairing and hand-off to another computer (P-4).
  devicesInfo(): Promise<DevicesInfo>
  mobileInfo(): Promise<MobileInfo>
  mobileConfigure(enabled: boolean, url: string): Promise<MobileInfo>
  mobileConfigureLan(enabled: boolean, address: string): Promise<MobileInfo>
  mobileStartPairing(mode?: 'private' | 'lan'): Promise<MobileInfo>
  // The approval also chooses what the phone or browser may do: read (Watch), operate (the default) or admin (Full control).
  mobileApprovePairing(id: string, allow: boolean, access?: MobileAccess): Promise<MobileInfo>
  mobileRevokeDevice(id: string): Promise<MobileInfo>
  // The owner's hub (docs/connect.md): this computer's link to it, registering with the one-time code the hub shows, leaving.
  connectHubInfo(): Promise<import('./connectHub').ConnectHubInfo>
  connectHubRegister(hubUrl: string, code: string): Promise<import('./connectHub').ConnectHubInfo>
  // Sign in with GitHub (its device flow): answers at once with the code to enter at github.com/login/device, then registers
  // this computer when GitHub says yes; the progress is `connect-hub` events and connectHubInfo. Cancel gives up a code that is waiting.
  connectHubSignIn(): Promise<import('./connectHub').ConnectHubInfo>
  connectHubCancelSignIn(): Promise<import('./connectHub').ConnectHubInfo>
  connectHubLeave(): Promise<import('./connectHub').ConnectHubInfo>
  // Agents on this computer (docs/agent-access.md §9): the listener, the sign-ins waiting (never their codes) and the
  // signed-in agents; turning it on or off and moving its port; approving a waiting sign-in with the code its browser page
  // shows, at a level; denying one; and ending a sign-in.
  agentAccessInfo(): Promise<import('./agentAccess').AgentAccessInfo>
  agentAccessConfigure(enabled: boolean, port?: number): Promise<import('./agentAccess').AgentAccessInfo>
  agentAccessApprove(id: string, code: string, level: import('./agentAccess').AgentAccessLevel): Promise<import('./agentAccess').AgentAccessInfo>
  agentAccessDeny(id: string): Promise<import('./agentAccess').AgentAccessInfo>
  agentAccessRevoke(grantId: string): Promise<import('./agentAccess').AgentAccessInfo>
  // Listen for hand-offs on this computer (and on which port), or stop.
  setAcceptHandOffs(on: boolean, port?: number): Promise<DevicesInfo>
  // Show a 6-digit code (valid for two minutes, one attempt).
  showPairingCode(): Promise<DevicesInfo>
  cancelPairingCode(): Promise<void>
  // Enter the code another computer shows, with the address it shows.
  pairWith(host: string, port: number, code: string): Promise<PairedDevice>
  unpairDevice(id: string): Promise<void>
  pingDevice(id: string): Promise<boolean>
  // Let paired computers control this one, and whether to ask the person here first.
  setRemoteControl(allow: boolean, ask: boolean): Promise<DevicesInfo>
  // Other computers (shared/remote.ts). These always run on this computer, whichever one the window shows.
  computers(): Promise<import('./remote').ComputersView>
  // Show another computer's Foreman in this window (null: this computer's again), then open a workspace there.
  // `open`: where to go once it shows: a workspace (and tab), or a project's channel (docs/ai-employees.md §15).
  viewComputer(deviceId: string | null, open?: { workspaceId?: string; sessionId?: string; project?: { orgId: string; id: string } }): Promise<void>
  answerControlRequest(requestId: string, allow: boolean): Promise<void>
  disconnectController(deviceId: string): Promise<void>
  startHandOffTo(workspaceId: string, deviceId: string): Promise<string>
  cancelHandOff(transferId: string): Promise<void>
  reconcileHandOff(transferId: string, choice: 'keep-here' | 'other-keeps'): Promise<void>
  reconnectMcpServer(sessionId: string, name: string): Promise<void>
  // Stops one subagent of the chat's running turn (docs/agents.md 6); the turn itself carries on.
  stopChild(sessionId: string, childId: string): Promise<void>
  // Files
  attachFiles(workspaceId: string, paths: string[]): Promise<Attachment[]>
  attachData(workspaceId: string, name: string, base64: string): Promise<Attachment>
  // Pasted data for a workspace that doesn't exist yet: saved to a staging folder; returns its path for CreateWorkspaceOptions.attachments.
  stageAttachment(name: string, base64: string): Promise<string>
  listFiles(workspaceId: string): Promise<string[]>
  readFile(workspaceId: string, path: string): Promise<FileContent>
  // The Files tab (#19): one folder of the worktree ('' is the top), folders first, without .git or anything git ignores.
  listDir(workspaceId: string, dir: string): Promise<DirListing>
  // The Files tab's New file / New folder, Rename and Delete (to the Recycle Bin or Trash). Paths are relative to the workspace.
  createWorkspaceEntry(workspaceId: string, path: string, kind: 'file' | 'folder'): Promise<void>
  renameWorkspaceEntry(workspaceId: string, from: string, to: string): Promise<void>
  trashWorkspaceEntry(workspaceId: string, path: string): Promise<void>
  // An image for the file viewer's preview (#19) as a data URL, with its type and pixel size; over the cap, only its size.
  readImage(workspaceId: string, path: string): Promise<ImagePreview>
  // G3 · #19: the foreman-preview:// address of an HTML page or PDF in the worktree, for the viewer's sandboxed frame.
  previewUrl(workspaceId: string, path: string): Promise<string>
  // G3 · #19: an image as it was at a commit (an id, the diff's branch point), for the diff's before side.
  readImageAt(workspaceId: string, path: string, commit: string): Promise<ImagePreview>
  // With `expected` (the text the editor opened or last saved), nothing is written when the file on disk now differs from it,
  // and the file as it is now comes back (`''` when it no longer exists); null means it was written. Without `expected` it writes as before.
  writeFile(workspaceId: string, path: string, content: string, expected?: string): Promise<{ current: string } | null>
  searchFiles(workspaceId: string, query: string, options: { caseSensitive?: boolean; regex?: boolean; wholeWord?: boolean }): Promise<SearchMatch[]>
  // O5: `commits` for `picked` (any order) and `commit` (one id).
  getDiff(workspaceId: string, scope: DiffScope, commits?: string[]): Promise<WorkspaceDiff>
  // O5: file counts per diff source for the source menu, and the branch's commits for the Commits tab.
  diffSources(workspaceId: string, picked?: string[]): Promise<DiffSourceInfo>
  branchCommits(workspaceId: string): Promise<BranchCommits>
  // G2 (O5): the Commits tab's count badge, without reading the commits.
  branchCommitCount(workspaceId: string): Promise<{ count: number; more: boolean }>
  // The sensitive files of an alert, start to end of its turn.
  getAlertDiff(workspaceId: string, alertId: string): Promise<WorkspaceDiff>
  // G3 · O6: one of the alert's files as its end checkpoint has it (for the unchanged lines between hunks).
  alertFile(workspaceId: string, alertId: string, path: string): Promise<FileContent>
  dismissAlert(workspaceId: string, alertId: string): Promise<void>
  // #2: dismiss an agent's needs-input, stuck or review request ('opened': a review was started from it). It goes to history.
  closeAgentReport(workspaceId: string, reportId: string, how: 'dismissed' | 'opened'): Promise<void>
  workspaceUsage(workspaceId: string): Promise<WorkspaceUsage>
  setFileViewed(workspaceId: string, mark: ViewedMark, viewed: boolean): Promise<void>
  revertFile(workspaceId: string, path: string): Promise<void>
  setSpotlight(workspaceId: string, on: boolean): Promise<void>
  // index picks one of the repo's preview URLs (default: the first).
  openPreview(workspaceId: string, index?: number): Promise<void>
  // Git and pull requests
  gitStatus(workspaceId: string): Promise<GitStatus>
  checksStatus(workspaceId: string): Promise<ChecksStatus>
  // Starts the checks and returns; progress arrives as state events. Without `approve`, commands not run before come back for consent.
  // `approve`: true approves every configured command as it is now; a list of command hashes approves only those (what the user was shown).
  runChecks(workspaceId: string, approve?: boolean | string[]): Promise<RunChecksOutcome>
  cancelChecks(workspaceId: string): Promise<void>
  // Attaches the failing checks' logs to a chat after the user confirmed.
  fixChecks(workspaceId: string, sessionId?: string): Promise<void>
  reviewThreads(workspaceId: string): Promise<ReviewThread[]>
  sendReviewThreads(workspaceId: string, threadIds: string[], sessionId?: string): Promise<string>
  // The receipt of the message the action sent to a chat (its turn id), or null when it sent none (push, merge, open, …).
  gitAction(workspaceId: string, action: GitActionKind, sessionId?: string): Promise<SendReceipt | null>
  // Opt in or out of CI-failure or review-comment notifications for this workspace's PR.
  setPrWatch(workspaceId: string, kind: 'ci' | 'reviews', on: boolean): Promise<void>
  // "Fix CI in…": send the failing CI logs to a tab ('new' opens one) and acknowledge the failure. Returns the tab used.
  fixCi(workspaceId: string, sessionId: string | 'new' | undefined): Promise<string>
  // "Resolve in chat…" for a moved base: send the merge request to a tab ('new' opens one) and acknowledge. Returns the tab used.
  resolveBaseMoved(workspaceId: string, sessionId: string | 'new' | undefined): Promise<string>
  // Is the run script's preview URL answering? One short request, localhost only.
  probePreview(workspaceId: string, scriptName: string): Promise<PreviewProbe>
  // Whether this computer's git can run the "Base moved" check (git 2.38 or later).
  baseWatchSupport(): Promise<{ ok: boolean; version?: string }>
  // The user has seen or dealt with the CI failure.
  ackCiFailure(workspaceId: string): Promise<void>
  // #5: what turning on auto-fix CI would approve for this tab, as things stand now.
  autoFixPreview(workspaceId: string, sessionId: string): Promise<AutoFixPreview>
  // #5: approve auto-fix with what the dialog showed (refused if any of it changed since), or turn it off with null.
  setAutoFix(workspaceId: string, consent: AutoFixShown | null): Promise<void>
  // #17: what turning on auto review for this repository would approve, for this reviewer and these exclusions (the defaults when omitted).
  autoReviewPreview(repoId: string, choice?: { reviewer?: Loadout; exclusions?: string[] }): Promise<AutoReviewShown>
  // #17: turn auto review on with what the dialog showed (refused if any of it changed since), or off with null.
  setAutoReview(repoId: string, shown: AutoReviewShown | null): Promise<void>
  // #17: "Send to worker…": the picked findings to a tab, as the message the dialog showed. Only ever called by that click.
  sendAutoReviewFindings(workspaceId: string, reviewId: string, findingIds: string[], sessionId: string): Promise<SendDisposition>
  // #17: Dismiss on Home's "Review opinion ready".
  dismissAutoReview(workspaceId: string, reviewId: string): Promise<void>
  addComment(workspaceId: string, file: string, line: number, body: string, selection?: DiffSelection): Promise<void>
  // #15: Explain / Change this / Ask on selected lines: a diff comment sent to a tab (`'new'` makes one), checked against the file first.
  sendDiffSelection(workspaceId: string, draft: { file: string; body: string; selection: DiffSelection }, sessionId: string): Promise<SelectionSendResult>
  // #15: a held one: `check` sends it if its lines still match, `selected` sends it marked outdated, `current` quotes the lines as they are now.
  resendDiffSelection(commentId: string, how: 'check' | 'selected' | 'current', sessionId?: string): Promise<SelectionSendResult>
  updateComment(id: string, patch: { body?: string; state?: DiffComment['state'] }): Promise<void>
  deleteComment(id: string): Promise<void>
  // Terminals
  // `command` (kind 'command') is 'claude-login' | 'claude-logout' | 'claude-setup-token' | 'codex-login' | 'codex-logout' | 'gh-login' | 'claude-mcp'; workspaceId may be '' for the logins.
  // With kind 'run', `command` names the run script (default: the repo's default one).
  // With kind 'snippet', `command` is the Bash source explicitly selected with Run.
  // With kind 'shell', `command` is a shell for this tab only (O4, Windows); omitted: Settings → Advanced → Terminal.
  // With kind 'saved' (O9), `command` is a saved command's id: the user's shell starts and the command is typed in.
  // G3 · O3: `options.cwd` starts a shell tab in that folder (a restored tab's last one) when it exists.
  ptySpawn(workspaceId: string, cols: number, rows: number, kind: PtyKind, command?: string, options?: { cwd?: string }): Promise<string>
  // Windows shells found on this computer, looked up again on every call (O4).
  detectShells(): Promise<ShellDetection>
  // A workspace's terminal tabs saved before the last restart (O3); null when none were saved or restore is off.
  savedTerminals(workspaceId: string): Promise<SavedTerminalTab[] | null>
  // #127: a workspace's open terminals with the end of their output, for a phone (which reads them and types nothing).
  terminalOutput(workspaceId: string): Promise<TerminalOutput[]>
  // O9: a saved command `id` offered in this workspace. null: it may run now (ptySpawn kind 'saved'); otherwise the
  // approval a repo command needs first (new, or its text changed).
  savedCommandConsent(workspaceId: string, id: string): Promise<CheckConsentItem | null>
  // Approve a repo command's text (shared with checks). Refused if the text changed since `command` was shown.
  approveSavedCommand(workspaceId: string, id: string, command: string): Promise<void>
  // Agents
  // #130: `instanceId` checks one of the agent's other accounts instead of its default one.
  agentStatus(agent: AgentKind, instanceId?: string): Promise<AgentStatus>
  // Managed ChatGPT sign-in for Codex: runs the CLI's own browser flow and opens the sign-in page. Resolves when it ends
  // (signed in, failed, cancelled or timed out); a second call cancels the first. Never needs the terminal.
  codexSignIn(): Promise<{ ok: boolean; error?: string; cancelled?: boolean }>
  codexSignInCancel(): Promise<void>
  // #22: the agent catalog: what's installed (PATH and --version, checked once and again on `refresh`; nothing is installed),
  // what Chat agents declared over ACP, and which key variables the shell has (names only).
  agentCatalog(refresh?: boolean): Promise<AgentCatalogView>
  // #22: an agent's own API key, stored encrypted and passed only to that agent in API-key mode. null removes it.
  // #130: with `instanceId`, the key of one of the agent's other accounts (passed only to turns on that account).
  setAgentKey(agent: string, value: string | null, instanceId?: string): Promise<void>
  revealAgentKey(agent: string, instanceId?: string): Promise<string | null>
  // #22: copy an agent's key from the shell into its own store. Never replaces a saved key; false when nothing was copied.
  importAgentKey(agent: string, instanceId?: string): Promise<boolean>
  // #130: add (no id) or change one of an agent's other accounts; returns it as saved. Its key is set with setAgentKey.
  saveAgentInstance(input: import('./agentInstances').AgentInstanceInput): Promise<import('./agentInstances').AgentInstance>
  // Labels (shared/labels.ts): a new label or a renamed one; a label's place in the list; a label removed from the list and from every workspace.
  saveLabel(input: import('./labels').LabelInput): Promise<import('./labels').Label>
  moveLabel(id: string, direction: 'up' | 'down'): Promise<void>
  removeLabel(id: string): Promise<void>
  // #130: remove an account and its key. Refused while a loadout uses it; chats on it stop with a message until moved.
  removeAgentInstance(id: string): Promise<void>
  // #22: the agent's own sign-in check, for CLIs that have one; null when it has none or the answer wasn't clear.
  // G1: `source` is set when a credentials probe answered (the file or command it read), not the agent's own status command.
  agentSignInStatus(agent: string): Promise<{ signedIn: boolean; account?: string; output: string; source?: string } | null>
  // #22: copy a provider key from the shell into the shared store (ticked for no agent). Never replaces a saved one.
  importProviderKey(envVar: string): Promise<boolean>
  // G1: a saved provider key's value, for Reveal and Copy on Settings → Agents & models → Provider keys.
  revealProviderKey(envVar: string): Promise<string | null>
  // #22: Terminal agents running (or exited, until their tab closes), for the sidebar and the tab.
  terminalAgentRuns(): Promise<TerminalAgentRun[]>
  // Report a problem (O20): versions, agent status and recent errors for the dialog to fill in. Sends nothing.
  reportDiagnostics(): Promise<ReportDiagnostics>
  // Models offered by agents whose list depends on the account (Cursor, OpenCode).
  /** Ask an agent (or all of them) for its current model list; results arrive in the snapshot. */
  refreshModels(agent?: AgentKind): Promise<void>
  // Misc
  openPath(path: string): Promise<void>
  // A file named in the chat (a tool call's path): a page, picture, PDF, film or office file opens in the OS default app,
  // text and code in the editor from Settings → General → Open in apps, and a program or archive is only shown in its folder
  // (shared/fileOpen.ts; main decides, so a click never runs a file). 'reveal' shows any file in its folder.
  openFile(path: string, how?: 'open' | 'reveal'): Promise<void>
  // Opens in the default app (#14); a file opens in the editor, terminals get its folder.
  openInEditor(path: string): Promise<void>
  // #14: the editors, terminals and file manager found on this computer; `refresh` looks again.
  openInApps(refresh?: boolean): Promise<OpenInDetection>
  // G4 #14: the found apps' own icons (data: URLs) by app id; apps without one are left out.
  openInIcons(): Promise<Partial<Record<string, string>>>
  // #14: open a folder, or a file at a line, in an app (null: the default app from Settings).
  openIn(app: OpenInChoice | null, target: OpenInTarget): Promise<void>
  openExternal(url: string): Promise<void>
  updateSettings(patch: Partial<Settings>): Promise<Settings>
  // Remember that a Get started milestone was reached. Idempotent: the first time stands. Nothing is returned; the snapshot carries it.
  recordOnboardingMilestone(id: import('./onboarding').OnboardingMilestone): Promise<void>
  // Put settings back to their defaults.
  resetSettings(keys: (keyof Settings)[]): Promise<Settings>
  // The assistant: whether it can run (`refresh` checks the agents again) and its threads.
  assistantState(refresh?: boolean): Promise<import('./assistant').AssistantState>
  assistantItems(threadId: string): Promise<ChatItem[]>
  // A message into a thread, or a new one (null). `useAlternative`: run on the alternative agent the gate offered, for this thread.
  // `context` is what the window shows (the workspace and chat the user is in); tools default to it. Optional, and only for this turn.
  assistantSend(threadId: string | null, text: string, useAlternative?: boolean, context?: import('./assistant').AssistantContext): Promise<{ threadId: string }>
  assistantCancel(threadId: string): Promise<void>
  assistantDeleteThread(threadId: string): Promise<void>
  assistantClearHistory(): Promise<void>
  // The user clicked Run or Cancel on a `foreman` command the assistant proposed (the thread's `foreman` tool item). Run runs it once, in the app.
  assistantConfirmRun(threadId: string, runId: string): Promise<void>
  assistantCancelRun(threadId: string, runId: string): Promise<void>
  // Phase G2: speech to text. sttStart rejects (nothing recorded) when the engine cannot run: model missing, no OpenAI key,
  // Privacy mode, microphone refused. Frames are 16 kHz mono signed 16-bit little-endian PCM, up to about 100 ms each.
  // After the start, failures arrive as stt-error events and sttStop still answers (with the text so far). One dictation at a time.
  sttStart(options: { language?: string }): Promise<{ sessionId: string; provider: 'local' | 'openai' }>
  sttAudio(sessionId: string, pcm: Uint8Array): Promise<void>
  sttStop(sessionId: string): Promise<{ text: string }>
  sttCancel(sessionId: string): Promise<void>
  sttModelStatus(): Promise<{ state: 'missing' | 'downloading' | 'ready'; bytes?: number; total?: number; name: string; sizeMb: number; source: string }>
  // Resolves when the model is on disk and checked; on failure rejects, and also sends stt-error (no sessionId) and stt-model 'missing'.
  sttDownloadModel(): Promise<void>
  // Cloud workspaces: build the repository's base sandbox (output arrives as cloud-build-log events; returns as it starts).
  cloudBuildBase(repoId: string): Promise<CloudBuild>
  cloudWake(workspaceId: string): Promise<WorkspaceCloud>
  cloudSleep(workspaceId: string): Promise<WorkspaceCloud>
  // Force-stop and wake again.
  cloudRestart(workspaceId: string): Promise<WorkspaceCloud>
  // Ask the provider again and return what it says now.
  cloudStatus(workspaceId: string): Promise<WorkspaceCloud>
  // This month's usage per provider: every provider with a connection or with stops recorded this month.
  cloudUsage(): Promise<CloudUsageView[]>
  // ---- cloud workspaces, phase 1b (renderer): Claude's sign-in inside sandboxes ----
  // The `claude setup-token` token, kept in the agent vault (shared/cloud.ts CLAUDE_SETUP_TOKEN_KEY); null removes it.
  cloudSetClaudeToken(token: string | null): Promise<void>
  // Whether one is saved: its last four characters ('' when too short) and when it was saved. Never the token.
  cloudClaudeToken(): Promise<{ hint: string; savedAt?: string } | null>
  // ---- cloud workspaces, phase 2b (main): agents in the sandbox ----
  // Continue a chat whose last turn the session limit cut off (turn-end `interrupted: 'session-cap'`): wakes the
  // sandbox and sends CLOUD_CONTINUE_PROMPT (shared/cloud.ts) through the chat's usual send path, resuming the agent's conversation.
  cloudContinue(sessionId: string): Promise<SendReceipt>
  // Pick up again the turns Foreman lost its connection to while the sandbox kept them running (WorkspaceCloud.disconnected).
  cloudReattach(workspaceId: string): Promise<void>
  // Whether a cloud workspace can be made for this repository now, and why not (with the running sandboxes at the limit).
  cloudPreflight(repoId: string): Promise<CloudPreflight>
}

// Fire-and-forget messages (high frequency, no reply needed).
export interface Signals {
  ptyWrite(ptyId: string, data: string): void
  // The composer of this tab has text in it: an armed idle compaction (docs/agents.md 3) stands down.
  composerTyping(sessionId: string): void
  ptyResize(ptyId: string, cols: number, rows: number): void
  ptyKill(ptyId: string): void
  // #3: the window's unread workspaces and chats, so the tray and dock badge count what Home counts.
  setUnread(workspaceIds: string[], sessionIds: string[]): void
  // The workspace's terminal tabs as they are now, for restoring after a restart (O3).
  saveTerminals(workspaceId: string, tabs: TerminalTabSave[]): void
  // The battery level (0–100) from Chromium's battery API, or null without one (O17).
  setBattery(percent: number | null): void
  // A click on one of the window's notifications: bring the window forward. The page can't: on Windows its own focus()
  // neither restores a minimized window nor raises it over other apps.
  showWindow(): void
  // What the menu bar should grey, tick and list for this window (shared/menuBar.ts), sent when it changes.
  setMenuState(state: import('./menuBar').MenuState): void
}

export interface Bridge {
  browser: import('./browser').BrowserBridge
  invoke: Api
  send: Signals
  onEvent(listener: (event: MainEvent) => void): () => void
  // Absolute path of a dropped File (Electron webUtils).
  pathForFile(file: File): string
}

// Method names the preload script exposes. The type checks below fail the
// build if a method is added to Api or Signals but not listed here.
export const API_METHODS = [
  'getSnapshot', 'pickDirectory', 'pickFiles', 'pickPath', 'addRepo', 'cloneRepo', 'cancelClone', 'githubRepos', 'quickStartRepo', 'quickStartRepoAs', 'makeRepo', 'forgetRecentRepo', 'classifyFolders', 'takeLaunchFolders', 'updateRepo', 'removeRepo',
  'createOrganization', 'renameOrganization', 'setOrganizationIcon', 'deleteOrganization', 'moveRepoToSpace', 'setOrganizationMemory', 'linkOrganizationMemory', 'unlinkOrganizationMemory', 'pushOrganizationMemory',
  'memoryStatus', 'memoryTree', 'memoryReadFile', 'memoryOpenFile', 'openMemoryAt', 'memoryFileHistory', 'memorySearch', 'memoryWriteFile', 'memoryAcceptForeign',
  'listEmployees', 'generateEmployeeDraft', 'refineEmployeeDraft', 'writePrompt', 'createEmployee', 'addTemplateEmployee', 'updateEmployee', 'approveEmployee', 'pauseEmployee', 'resumeEmployee', 'retireEmployee', 'bringBackEmployee', 'setEmployeeTriggerOff',
  'employeeLearned', 'tidyEmployeeMemory', 'undoEmployeeTidyUp', 'forgetLearnedLine', 'setOrganizationLearning', 'setMorningCheck', 'employeeSkills', 'saveEmployeeSkill', 'removeEmployeeSkill',
  'askEmployee', 'runEmployeeNow', 'listEmployeeTasks', 'listEmployeeRuns', 'stopEmployeeRun', 'retryEmployeeTask', 'cancelEmployeeTask',
  'answerEmployeeQuestion', 'keepMemoryProposal', 'retireMemoryProposal', 'employeeTaskChain', 'raiseEmployeeRootLimit', 'setOrganizationLead',
  'askEmployeeFollowUp', 'startProject', 'decideProject', 'undoProjectDecision', 'answerProject', 'pauseProject', 'stopProject', 'listChannels', 'renameProject', 'archiveProject', 'deleteProject', 'noteProject', 'skipFollowedLine', 'stopFollowingPullRequest', 'resumeFollowingPullRequest', 'askProjectFollowUp', 'addProgramManager',
  'sendEmployeeAction', 'skipEmployeeAction', 'confirmEmployeeAction',
  'updateRepoSettings', 'listBranches', 'listRemotes', 'previewFilesToCopy', 'detectRepoIcon', 'openRepoSettingsFile',
  'envView', 'setEnvVars', 'revealEnvVar', 'setEnvFiles', 'importKeyFromShell', 'opencodeProviders', 'setProviderKey',
  'githubStatus', 'setGithubToken', 'gitlabHosts', 'testGitlabHost', 'saveGitlabToken', 'removeGitlabHost', 'useGlabToken', 'githubAccounts', 'detectRepoAccount', 'remoteUrl', 'whichBinary', 'fullDiskAccess', 'openFullDiskAccessSettings', 'resourceUsage', 'saveDiagnostics', 'cliStatus', 'installCli', 'forkSession', 'prepareHandOff', 'startHandOff',
  'createWorkspace', 'startCompare', 'archiveCompareOthers', 'adoptWorktree', 'listWorktrees', 'updateWorkspace', 'browserLinks', 'allowBrowser', 'forgetBrowser', 'browserExtensionFolder', 'revealBrowserExtension', 'archiveWorkspace', 'unarchiveWorkspace', 'forgetWorkspace', 'archivedWork', 'deleteArchived', 'keepArchived', 'activateWorkspace', 'exportInfo', 'searchChats', 'searchNotes', 'saveNote', 'sendNote', 'usageReport', 'dataInfo', 'backupNow', 'listBackups', 'deleteBackup', 'showBackup', 'restoreBackup', 'langfuseExportStatus', 'setLangfuseExport', 'sendEarlierToLangfuse', 'gitBackupStatus', 'configureGitBackup', 'disconnectGitBackup', 'backgroundService', 'setBackgroundService', 'restartBackgroundService', 'createGitBackupGithubRepo', 'gitBackupNow', 'previewGitBackup', 'restoreGitBackup', 'deleteLegacyFiles', 'exportWorkspace', 'stageImport', 'importStaged', 'discardImport', 'getSetupLog', 'rerunSetup', 'retrySetup', 'stopSetup', 'getSetupStepLogs', 'startHeldMessage', 'resolveGithubLink',
  'readFile', 'writeFile', 'searchFiles', 'listDir', 'createWorkspaceEntry', 'renameWorkspaceEntry', 'trashWorkspaceEntry', 'readImage', 'previewUrl', 'readImageAt', 'alertFile',
  'archivePreview', 'dockerContainers', 'removeDockerContainers', 'dismissDockerLeft', 'dismissArchiveStopped', 'archivedDiff', 'forkArchivedChat', 'quitPlan', 'quitNow', 'quitWhenFinished', 'quitKeepRunning', 'dismissReconnected', 'checkForUpdates', 'dismissUpdate', 'downloadUpdate', 'stopUpdateDownload', 'installUpdateOnQuit', 'restartToUpdate', 'cancelUpdateRestart', 'releaseNotes', 'dismissUpdated', 'cancelQuit', 'stopReview', 'retryStopped', 'dismissStopped',
  'createSession', 'updateSession', 'closeSession', 'reopenSession',
  'getChat', 'sendMessage', 'removeQueued', 'steerQueued', 'editQueued', 'moveQueued', 'cancel',
  'pendingApprovals', 'respondApproval', 'restoreCheckpoint', 'slashCommands', 'mcpStatus', 'reconnectMcpServer', 'stopChild', 'repoMcp', 'approveRepoMcp', 'saveSchedule', 'approveSchedule', 'scheduleFingerprint', 'pauseSchedule', 'runScheduleNow', 'resumeSchedule', 'deleteSchedule', 'stopScheduledRun', 'listFlows', 'savePersonalFlow', 'deletePersonalFlow', 'listPersonas', 'savePersonalPersona', 'deletePersonalPersona', 'factoryOverview', 'factoryDetail', 'factorySetup', 'factoryAct', 'factoryInspect', 'factoryProfileCheck', 'factoryPublishView', 'flowRunPreview', 'startFlowRun', 'stopFlowRun', 'listFlowRuns', 'workspaceLineage', 'lineageFlowDraft', 'armLimitResume', 'cancelLimitResume', 'resumeLimitNow', 'refreshLimits', 'continueOnAccount', 'devicesInfo', 'setAcceptHandOffs', 'showPairingCode', 'cancelPairingCode', 'pairWith', 'unpairDevice', 'pingDevice', 'setRemoteControl', 'computers', 'viewComputer', 'answerControlRequest', 'disconnectController', 'startHandOffTo', 'cancelHandOff', 'reconcileHandOff',
  'mobileInfo', 'mobileConfigure', 'mobileConfigureLan', 'mobileStartPairing', 'mobileApprovePairing', 'mobileRevokeDevice', 'connectHubInfo', 'connectHubRegister', 'connectHubLeave', 'connectHubSignIn', 'connectHubCancelSignIn',
  'agentAccessInfo', 'agentAccessConfigure', 'agentAccessApprove', 'agentAccessDeny', 'agentAccessRevoke',
  'attachFiles', 'attachData', 'stageAttachment', 'listFiles', 'getDiff', 'diffSources', 'branchCommitCount', 'branchCommits', 'getAlertDiff', 'dismissAlert', 'closeAgentReport', 'workspaceUsage', 'setFileViewed', 'revertFile', 'setSpotlight', 'openPreview',
  'gitStatus', 'checksStatus', 'runChecks', 'cancelChecks', 'fixChecks', 'reviewThreads', 'sendReviewThreads', 'gitAction', 'setPrWatch', 'fixCi', 'resolveBaseMoved', 'baseWatchSupport', 'probePreview', 'ackCiFailure', 'autoFixPreview', 'setAutoFix', 'autoReviewPreview', 'setAutoReview', 'sendAutoReviewFindings', 'dismissAutoReview', 'addComment', 'sendDiffSelection', 'resendDiffSelection', 'updateComment', 'deleteComment',
  'ptySpawn', 'savedTerminals', 'terminalOutput', 'savedCommandConsent', 'approveSavedCommand', 'detectShells', 'agentStatus', 'codexSignIn', 'codexSignInCancel', 'reportDiagnostics', 'refreshModels',
  'agentCatalog', 'setAgentKey', 'revealAgentKey', 'importAgentKey', 'saveAgentInstance', 'removeAgentInstance', 'saveLabel', 'moveLabel', 'removeLabel', 'agentSignInStatus', 'importProviderKey', 'revealProviderKey', 'terminalAgentRuns',
  'openPath', 'openFile', 'openInEditor', 'openInApps', 'openInIcons', 'openIn', 'openExternal', 'updateSettings', 'resetSettings', 'recordOnboardingMilestone',
  'attentionHistory', 'markAttentionSeen', 'refreshPullRequest',
  'assistantState', 'assistantItems', 'assistantSend', 'assistantCancel', 'assistantDeleteThread', 'assistantClearHistory', 'assistantConfirmRun', 'assistantCancelRun',
  'sttStart', 'sttAudio', 'sttStop', 'sttCancel', 'sttModelStatus', 'sttDownloadModel',
  'cloudBuildBase', 'cloudWake', 'cloudSleep', 'cloudRestart', 'cloudStatus', 'cloudUsage',
  'cloudSetClaudeToken', 'cloudClaudeToken',
  'cloudContinue', 'cloudPreflight', 'cloudReattach',
  'addConnection', 'updateConnection', 'checkConnection', 'cancelConnectionSignIn', 'connectionRemovalImpact', 'removeConnection', 'setIntegrationDefault', 'repoIntegrations', 'setRepoIntegration', 'setRepoIntegrationOptions', 'setWorkspaceIntegration',
  'applyConnectionToRepos', 'acceptIntegrationSuggestion', 'importRepoGithubToken', 'integrationActivity', 'integrationToolCosts', 'ghAccountsForIntegrations',
  'probeMcpServer', 'addMcpServer', 'signInMcpServer', 'cancelMcpSignIn', 'updateMcpServer', 'refreshMcpTools', 'removeMcpServer', 'repoMcpServers', 'setRepoMcpServer', 'applyMcpServerToRepos', 'slackManifest', 'slackPeople', 'slackChannels', 'saveSlackRule', 'consentSlackRule',
  'deleteSlackRule', 'linkPerson', 'unlinkPerson', 'slackDeliveries', 'answerSlackAsk', 'resendSlackDelivery', 'linearMyIssues', 'resolveLinearLink'
] as const satisfies readonly (keyof Api)[]

export const SIGNAL_METHODS = ['ptyWrite', 'composerTyping', 'ptyResize', 'ptyKill', 'setUnread', 'saveTerminals', 'setBattery', 'showWindow', 'setMenuState'] as const satisfies readonly (keyof Signals)[]

type AssertNever<T extends never> = T
export type _AllApiMethodsListed = AssertNever<Exclude<keyof Api, (typeof API_METHODS)[number]>>
export type _AllSignalMethodsListed = AssertNever<Exclude<keyof Signals, (typeof SIGNAL_METHODS)[number]>>
