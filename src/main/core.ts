// Wires the services together and implements the renderer-facing API.
// Kept free of Electron imports (they are injected) so it can be tested.
import { accessSync, constants, existsSync } from 'node:fs'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { AgentKind, Loadout } from '../shared/agents'
import { ARCHIVE_CLEANUP_DAYS, mergedNow } from '../shared/autoArchive'
import { DONE_DAYS_OPTIONS, nextPrInfo, prFacts } from '../shared/board'
import { parseViews } from '../shared/views'
import { menuStateOf, type MenuState } from '../shared/menuBar'
import { isCompactWindow, isSlotSetting, MAX_BACKGROUND_WAIT_MINUTES, MAX_COMPACT_WINDOW_TOKENS, MAX_IDLE_COMPACT_TOKENS, MAX_RUNNING_AGENTS, MIN_COMPACT_WINDOW_TOKENS } from '../shared/agentSlots'
import { ENV_NAME } from '../shared/envfile'
import { PROVIDER_KEYS } from '../shared/providers'
import { tailLines } from '../shared/setupLog'
import { type AgentKeyName, type Api, type AppSnapshot, type CheckResult, type CreateWorkspaceOptions, type EnvScope, type GitlabConnection, type GitlabHostRow, type GitStatus, type HeldMessage, type IntakeFile, type MainEvent, type Occurrence, type PromptTemplate, type Repo, type Schedule, type ScheduleFingerprint, type ScheduleFingerprintView, type Settings, type Signals, type Workspace } from '../shared/types'
import { driverFor } from './agents/registry'
import { codexBinary } from './agents/codex'
import { startCodexSignIn, type CodexSignIn } from './agents/codex/login'
import { agentCapabilitiesView, capabilitiesOf, mirroredAgents, oneShotAgent } from './agents/capabilities'
import { catalogLoginCommand, executablePathFor, setAgentRuntimeDir } from './agents/acp/catalogDrivers'
import { onAcpModes } from './agents/acp'
import { AgentCatalogService, LEGACY_AGENT_KEYS } from './agentCatalogService'
import { AssistantService } from './assistant'
import { TerminalAgents } from './terminalAgents'
import { AGENT_CATALOG, catalogAgent, DEFAULT_AGENT, parseAgentPrefs, parseProviderKeyAgents, staticCapabilities } from '../shared/agentCatalog'
import { updateArgs } from '../shared/agentVersions'
import { changeLabel, moveLabel, withoutLabel, type Label, type LabelInput } from '../shared/labels'
import { argsProblem, INSTANCE_FIELDS, instancesFor, MAX_INSTANCE_LABEL, parseAgentInstances, resolveInstance, sameLabel, takesInstances, type AgentInstance, type AgentInstanceInput } from '../shared/agentInstances'
import { HAND_OFF_BUDGET } from '../shared/chatHandOff'
import { continueOptions } from '../shared/limits'
import { Environment } from './environment'
import { makeRepository } from './makeRepo'
import { cloneRepo, githubRepos, gitProtocol, NeedsIdentityError, quickStart } from './repoSources'
import { cliStatus, installCli, macAdmin } from './cliInstall'
import { baseStartPoint, git, gitBlob, gitOut, noteWorktreeChanged, repoEvidence, revParse } from './git'
import { accountToken, accountTokenAsync, branchPrefix, forgetAccountTokens, forgetIdentityLogins, ghActiveAccount, ghActiveAccountAsync, ghActiveAccountReady, ghAs, githubAccounts, githubEnv, switchGithubAccount, githubEnvOrNone, githubLogin, githubSlug, githubStatus, refreshGhActiveAccount, setGithubIdentities, useGithubToken, warmGithub, remoteGitEnv, type PrListResult, type PrResult } from './github'
import { SandboxManager } from './cloud/sandboxes'
import { CloudPtyBackend, cloudTerminalFolder } from './cloud/terminal'
import { CloudTurnHost } from './cloud/turnHost'
import { githubHttpsUrl, patchCloudSettings } from '../shared/cloud'
import { CLAUDE_SETUP_TOKEN_KEY, CLAUDE_SETUP_TOKEN_SAVED_AT_KEY } from '../shared/cloud'
import { PrCache } from './prCache'
import { probePreview } from './previewProbe'
import { browserUrl } from '../shared/browser'
import { readRepoTemplates, revalidateRepoTemplates } from './repoTemplates'
import { listFlows, personalFlowListing, personaRef } from './flowFiles'
import { listPersonas, personalPersonaListing } from './personaFiles'
import { findPersona, MAX_PERSONA_BYTES, MAX_PERSONAL_PERSONAS, parsePersona, type Persona, type PersonaList, type PersonaListing, type TurnPersona } from '../shared/personas'
import { isActiveRun, MAX_FLOW_BYTES, MAX_PERSONAL_FLOWS, parseFlow, type Flow, type FlowListing, type FlowRun, type FlowRunOrigin, type FlowRunPreview, type FlowRunStart, type FlowRunSummary } from '../shared/flows'
import { FlowService, flowFingerprintOf, flowRunInputs, flowRunProblems, flowStepModels, type FlowChecksStart, type FlowCommand, type FlowCommandStart, type FlowPullRequest, type FlowTemplate, type PreparedFlow } from './flows'
import { readShownFile } from './flowShowFiles'
import { DEFAULT_CHECK_TIMEOUT_MS, isFailure } from '../shared/checks'
import { approveCommand, commandLaunch, consentItem, repoCommands, runnableCommand } from './savedCommands'
import { commandInputWithStatus, commandNamed, findCommand, needsApproval, parseSavedCommands, statusShell, type SavedCommand } from '../shared/savedCommands'
import { parseHiddenModels } from '../shared/modelVisibility'
import { BaseWatcher } from './baseWatch'
import { PrWatcher } from './prWatch'
import { AutoFixService } from './autoFix'
import { AutoReviewService } from './autoReview'
import { canReview, checksFact, defaultReviewer } from '../shared/autoReview'
import { permissionNote } from '../shared/permissions'
import { fixErrorsInstructions } from '../shared/prompts'
import { resolveGithubLink, resolveGitlabLink } from './intake'
import { gitlabTokenKey, ScmRouter, type ScmProvider } from './scm'
import { githubOrgAvatar, gitlabProjectAvatar, RepoIcons } from './repoIcons'
import { GitlabApi, GlabLogins, gitlabAgentContext, glabInstalled, probeGitlab, readGlabToken, testConnection } from './gitlab'
import { findScmLink, gitlabHosts, looksLikeGitlab, normalizeGitlabHost, projectOnHost, scmForRemote } from '../shared/scm'
import { intakeFile } from '../shared/githubLink'
import { chooseStartLoadout } from '../shared/startModel'
import { createHash, randomUUID } from 'node:crypto'
import { pruneViewed, withMark } from '../shared/viewed'
import { branchPoint, changedFilesBetween, fileAtRef, refsDiff, revertFile, workspaceDiff, workspaceDiffPatch, workspaceDiffStat } from './diff'
import { deleteCheckpoints, restoreCheckpoint, saveCheckpoint, sharedWorkingTree, VIEW_REUSE_MS } from './checkpoints'
import { runScript, type RunningScript } from './scripts'
import { endCheckpointId } from './turnDelta'
import { turnAnswer } from '../shared/handOff'
import { AGENTS, builtinCommands, DEFAULT_MODEL, modelInfo, modelsFor } from '../shared/agents'
import { branchCommitCount, branchCommits, sourceDiff, sourceInfo, type PrTarget } from './diffSources'
import { CommitAttribution } from './commitAttribution'
import { AutoArchive } from './autoArchive'
import { AutoChecks } from './autoChecks'
import { AutoStart } from './autoStart'
import { ChecksError, ChecksService } from './checks'
import { GitActions } from './gitActions'
import { HandOffService } from './handOffs'
import { PortabilityService } from './portability'
import { DataService } from './dataService'
import { GitBackupService } from './gitBackup'
import type { ServiceHost } from './cli/host'
import { restartProblem } from './service'
import { searchChats, searchNotes } from './chatSearch'
import { ModelCatalogService } from './models'
import { UpdateCheck } from './updates'
import { Spotlight } from './spotlight'
import { attachFromData, attachFromPath, createWorkspaceEntry, insideWorkspace, listWorkspaceFiles, readWorkspaceFile, renameWorkspaceEntry, searchWorkspace, stageAttachment, writeWorkspaceFile } from './files'
import { listWorkspaceDir, readImageAtCommit, readWorkspaceImage } from './fileBrowse'
import { agentBaseEnv, bundledClaudeExecutable, findOnPath, interactiveShell, isWindows, setScriptShell, shellQuote } from './platform'
import { detectShells, listWslDistros, realProbe } from './shells'
import { isScriptShellChoice, isShellChoice, resolveShell, type ShellLaunch } from '../shared/shells'
import { mainLocale, mainT } from './i18n'
import { writePrompt, type PromptWriterRequest } from './promptWriter'
import { PROMPT_WRITER_EFFORT } from '../shared/promptWriter'
import { lineageInput, type LineageSources } from './lineage'
import { draftFlowFromLineage, lineageGraph, lineageOutline, LINEAGE_LENSES } from '../shared/lineage'
import { flowMermaid } from '../shared/flowGraph'
import { createT } from '../shared/i18n'
import { PtyManager, typeWhenQuiet } from './pty'
import { existingFolder, TerminalRestore } from './terminalRestore'
import { collectDiagnostics } from './reportProblem'
import { classifyFolders } from './dropFolders'
import { KeepAwake, type PowerReading } from './keepAwake'
import { keepAwakeCutoffNotice } from '../shared/keepAwake'
import { StopSafely } from './stopSafely'
import { AgentHostService } from './agentHost/service'
import { AgentReportService, newTurnKey } from './agentReports'
import { hostDir } from './agentHost/protocol'
import type { SecretStore } from './secrets'
import { CompareService } from './compare'
import { RepoMcp, fingerprint as mcpFingerprint, scriptFiles } from './repoMcp'
import { Devices, plainAddress } from './devices'
import { DeviceNet } from './deviceNet'
import { RemoteHost } from './remote/host'
import { RemoteComputers } from './remote/computers'
import type { MobileService } from './mobile'
import type { ConnectHub } from './connectHub'
import { checkAgentAccessSettings, type AgentAccessService } from './agentAccess/server'
import { WaitingNotices } from './agentAccess/notice'
import { TransferService, type TransferLocal } from './transfers'
import { frozenReason, type DevicesInfo, type PairedDevice } from '../shared/transfer'
import { repoReasons } from '../shared/portable'
import { assertFingerprintShown, fingerprintOf, flowFingerprintFrom, scheduleProblem, ScheduleService, type FingerprintInputs, type LaunchHandle, type ScheduleInput } from './schedules'
import { readSharedLayer, resolveRepoSettings, revalidateSharedLayers } from './repoSettings'
import { templatePlaceholders } from '../shared/promptTemplates'
import { SessionService } from './sessions'
import { defaultSettings, type Store } from './store'
import { WorkspaceService } from './workspaces'
import { OrganizationService } from './organizations'
import { MemoryLinkService } from './memoryLink'
import { MemoryService } from './memory'
import { EmployeeService } from './employees'
import { EmployeeWorkService, type EmployeeLaunchPlan } from './employeeWork'
import { isRunGoing, type EmployeeTask } from '../shared/employeeWork'
import { ProjectService } from './projects'
import { FactoryService, MODEL_NOT_READY } from './factory'
import { factoryDetail, factoryOverview } from './factoryView'
import { FactoryWindow, type FactoryHostParts } from './factoryWindow'
import { FactoryEgress, FactoryKeyStore } from './factoryEgress'
import { FactoryPublishing } from './factoryPublishing'
import { FactoryAdopt } from './factoryAdopt'
import { FactorySandbox } from './factorySandbox'
import { FactoryRunners } from './factoryRunners'
import { runnerChecks } from './factoryRunnerChecks'
import { makeStations } from './factoryStations'
import { appGitDir } from './factoryStations/appGit'
import { createStationKit } from './factoryStations/kit'
import { dockerCli } from './cloud/dockerProvider'
import { EmployeeTriggerService } from './employeeTriggers'
import { EmployeeEventService } from './employeeEvents'
import { TidyUpService } from './tidyUp'
import { MorningCheckService } from './morningCheck'
import { SkillService } from './skillService'
import { EmployeeTools } from './employeeTools'
import { EmployeeActionService, type BranchPreview } from './employeeActions'
import { remoteWhere } from '../shared/employeeActions'
import { handoverTranscript } from '../shared/projects'
import { reviewThreadsMarkdown } from './reviews'
import { ClaudeMirror } from './claudeMirror'
import { wsPath } from '../shared/workspacePath'
import { localOnly, workspaceTarget } from './runtime'
import { OpenInService } from './openIn'
import { isOpenInChoice } from '../shared/openIn'
import { fileOpenKind, opensInDefaultApp } from '../shared/fileOpen'
import { defaultOnboarding, isOnboardingMilestone, migrateOnboarding, withMilestone, type OnboardingMilestone } from '../shared/onboarding'
import { DiffSelectionService } from './diffSelections'
import { LimitResumeService } from './limitResume'
import { AttentionService, approvalDraft, PrPoller } from './attention'
import type { ProjectAlert, TrayView } from '../shared/attention'
import { projectAttention, projectAttentionWords } from '../shared/needsYou'
import { PROGRAM_MANAGER_NAME } from '../shared/projects'
import { PreviewServer } from './previewProtocol'
import { Integrations } from './integrations'
import { AGENT_TOOL_SERVICES, cleanWorkspaceIntegrations, toolsOn, type WorkspaceIntegrations } from '../shared/integrations'
import { IntegrationBridge } from './integrationBridge'
import { HostedMcp } from './hostedMcp'
import { ForemanActions } from './foremanActions'
import { ForemanMcp } from './foremanMcp'
import { readPastTurn, searchPastChats } from './pastChats'
import { BrowserLink } from './browserLink'
import { browserFor, DEFAULT_BLOCKED_SITES, isBlockedUrl, type BrowserMethod, type BrowserParams, type BrowserSnapshot, type BrowserTab, type BrowserToolName } from '../shared/browserLink'
import { SlackRules } from './slackRules'
import { SpeechService } from './speech'
import type { HelperLaunch } from './speech/local'
import { linearAssignedIssues, linearIssue, linearMyIssues } from './linear'
import { slackChannels, slackManifest, slackManifestUrl, slackPeople, slackUserByEmail, type SlackPerson } from './slack'
import { findLinearLink, linearBranch, linearIntakeFile, type LinearIssue } from '../shared/linearLink'
import type { AdoptWorktreeOptions, ApprovalResponse, ApprovalVia, EmployeeTurnMark, GitActionKind, LinearLinkInfo, MessageOrigin, SendReceipt, WorkspaceStartedBy } from '../shared/types'
import { lowerCap, revokedCapRefusal, type TurnCap } from '../shared/agentAccess'
import { stepTabPatch } from '../shared/switchAgent'
import { processRoots } from './processRoots'
import { ProcessUsageSampler } from './processUsage'
import { perf } from './perf'
import { diagnosticsFileName, writeDiagnostics } from './diagnostics'
import { diag } from './diagnosticsLog'
import { LangfuseExport } from './langfuseExport'
import { MEMORY_VIEWS_DIR, STAGED_DIR } from './tempSweep'
import type { DiagnosticsBundle } from '../shared/diagnostics'

export interface Host {
  broadcast(event: MainEvent): void
  applyTheme(theme: Settings['theme']): void
  // O13b: the Language setting changed; main's menu and tray are drawn again in it.
  applyLanguage?(): void
  pickDirectory(): Promise<string | null>
  pickFiles(): Promise<string[]>
  pickPath(options: { title: string; kind: 'file' | 'directory' | 'save'; defaultPath?: string }): Promise<string | null>
  openPath(path: string): Promise<void>
  // #14: show a file selected in File Explorer / Finder.
  revealPath?(path: string): void
  // H5: quit without asking and start Foreman again (a restored backup is put in place at that start).
  relaunch?(): void
  // The Files tab's Delete: to the Recycle Bin (Windows) or Trash, so it can come back from there.
  trashPath?(path: string): Promise<void>
  // G4 #14: a file's icon from the OS, as a data: URL (null when it has none).
  fileIcon?(path: string): Promise<string | null>
  // A picture scaled down to `pixels` on its long side, as a PNG data: URL; null when it can't be read (repoIcons.ts).
  shrinkImage?(bytes: Buffer, pixels: number): Promise<string | null>
  openExternal(url: string): Promise<void>
  setBadge(count: number): void
  // #3: the tray or menu-bar extra's count and jump list, after every look at the state.
  showAttention?(view: TrayView): void
  // Restore, show and raise the window (a click on one of its notifications). Absent (tests): nothing to raise.
  showWindow?(): void
  // The window's menu bar state (shared/menuBar.ts): what to grey, tick and list. Absent (tests): there is no menu.
  setMenuState?(state: MenuState): void
  // Other computers (shared/remote.ts): load the window again (it now shows another computer, or this one again); once
  // it has, send it this event; and send it an event from the computer it shows. Absent (tests): nothing to show.
  reloadWindow?(): void
  afterReload?(event: MainEvent): void
  showRemoteEvent?(event: MainEvent): void
  setZoom(level: number): void
  // Hold off system sleep while agents work.
  keepAwake(on: boolean): void
  // On battery and thermal state from powerMonitor (O17); null where the OS can't say. Absent means unknown.
  power?(): PowerReading
  // CPU (%) and memory (MB) used by the app's own processes.
  metrics(): { cpuPercent: number; memoryMb: number }
  // Diagnostics (docs/telemetry.md): Settings → Advanced → Experimental → Keep diagnostics turned on or off (the event log, the
  // performance samples file and local crash dumps), and the bundle Save diagnostics writes. Absent (tests): neither.
  applyDiagnostics?(on: boolean): void
  diagnosticsBundle?(): Promise<DiagnosticsBundle>
  // The launcher `foreman` should run (see cliInstall.ts).
  cliShim(): string
  // Foreman's version, whether it's an installed build, and where its package.json is (Report a problem, O20).
  appInfo?(): { version: string; packaged: boolean; appPath: string }
  // #1: quit the app without asking again (the Quit sheet already did, or nothing is left running).
  quit?(): void
  // Updates (main/updateInstaller.ts): downloads and installs a newer Foreman. Absent (tests): the window links to the release page.
  updateInstaller?: import('./updates').UpdateInstaller
  // Quit without asking, then install the downloaded update and start Foreman again.
  restartToUpdate?(): void
  // O10: the background agent host's folder, and how to start it. Absent (tests): turns always run in-process.
  agentHost?: { dir: string; spawn(): void }
  // Integrations: how to start `foreman mcp-bridge` (an absolute executable and the CLI script), and the
  // socket it connects to. Absent: agents get no integration tools.
  bridgeLaunch?(): { command: string; args: string[]; env: Record<string, string> } | null
  cliSocket?(): string | null
  // Foreman for Chrome: registers the native-messaging host for this computer's Chromium browsers (browserHostInstall.ts), and
  // the unpacked extension's folder for Chrome's "Load unpacked".
  installBrowserHost?(): Promise<void>
  browserExtensionFolder?(): string
  // Idle five minutes or more, or the screen is locked (Slack rules "only when I'm away").
  away?(): boolean
  // Phase 4: whether the OS reports a screen reader (Electron's accessibilitySupportEnabled).
  screenReader?(): boolean
  // Phase G2: ask the OS for microphone access before a dictation (macOS prompts once); false when it is refused. Absent: assume yes.
  microphone?(): Promise<boolean>
  // Phase G2: how to run the speech helper (Foreman's own binary in Node mode on out/main/sttHelper.js); null when it is not built.
  sttHelper?(): HelperLaunch | null
}

// Commands the renderer may open in a terminal (an allowlist, not arbitrary shell):
// sign-ins, and Claude Code's /mcp screen for authenticating MCP servers.
// 'claude-setup-token' prints a long-lived token for Claude in cloud workspaces (Settings → Remote workspaces).
const LOGIN_COMMANDS = ['claude-login', 'claude-logout', 'claude-setup-token', 'codex-login', 'codex-logout', 'gh-login', 'claude-mcp'] as const

const SETTINGS_TEMPLATE = `# Shared Foreman settings for this repository. Commit this file so the
# whole team gets the same scripts. Settings made in the app on one computer
# override these for that computer only.

[scripts]
# setup = "npm install"
# archive = ""
# Run the checks after a completed turn, when nothing else is working in the workspace.
# checks_after_turn = true

# [scripts.run.dev]
# command = "npm run dev -- --port $FOREMAN_PORT"
# default = true
# preview_url = "http://localhost:$FOREMAN_PORT"  # the Run panel can check it answers

# Commands "Run checks" runs in each workspace; a command passes on exit code 0.
# [[checks]]
# name = "test"
# command = "npm test"

# Changes to files matching these globs are flagged for a closer look.
# sensitive_paths = ["**/migrations/**", "package-lock.json", ".env*"]

# file_include_globs = ".env*"
# preview_urls = [{ name = "App", url = "http://localhost:$FOREMAN_PORT" }]

# [environment_variables]
# FEATURE_FLAG = "on"
`

/** Substitute workspace port variables and offsets, including this app's earlier variable names. */
export function expandPorts(template: string, port: number): string {
  return template
    .replace(/\$\(\(\s*(?:FOREMAN|SWITCHYARD)_PORT\s*\+\s*(\d+)\s*\)\)/g, (_, n: string) => String(port + Number(n)))
    .replace(/\$\{?(?:FOREMAN|SWITCHYARD)_PORT\}?|%(?:FOREMAN|SWITCHYARD)_PORT%/g, String(port))
}

/** What only the app itself may ask for when it makes a workspace. */
interface InternalStart {
  scheduled?: { scheduleId: string; occurrenceId: string }
  // A flow run's first step: the workspace is the run's, and its first turn is unattended as that step.
  flowRun?: { runId: string; step: string; persona?: TurnPersona }
  // A flow run's workspace step: the workspace is the run's, and its first chat waits for the steps after it.
  flowWorkspace?: { runId: string }
  // The chat (or assistant thread) that started it: delegation, or `foreman new`/`run` from inside a turn.
  startedBy?: WorkspaceStartedBy
  // An AI employee's run (docs/ai-employees.md §6.3): its first chat is unattended as the run, and its message says whose task it is.
  // `projectId`: the project the run is for (§15), whose chat goes read-only once its turn ends.
  employeeRun?: { mark: EmployeeTurnMark; origin: Extract<MessageOrigin, { kind: 'employee' }>; projectId?: string }
  // docs/agent-access.md §4: started from a capped turn, so its first message (held or not) carries this cap.
  cap?: TurnCap
  onChat?: (workspaceId: string, sessionId: string) => void
}

/** A new chat's first message, waiting for its workspace to be ready. */
type FirstMessage = Omit<HeldMessage, 'at'>

// A language code for dictation: `en`, `pt-BR`.
const STT_LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/

// How old a state broadcast's reads of repository files (templates, settings.toml, recent folders) may be. Edits made
// outside Foreman show within this, at the next broadcast, or at once when a window gains focus.
const REPO_FILES_MAX_AGE_MS = 3_000

// A window gaining focus asks gh for its active account again unless its answer is younger than this.
const GH_ACTIVE_FOCUS_MIN_AGE_MS = 5_000

/** The parts of a snapshot read from repositories' folders. */
type RepoFiles = Pick<AppSnapshot, 'repoSettings' | 'repoTemplates' | 'repoCommands' | 'recentRepos'>

const repoFilesOf = (s: AppSnapshot): RepoFiles => ({ repoSettings: s.repoSettings, repoTemplates: s.repoTemplates, repoCommands: s.repoCommands, recentRepos: s.recentRepos })

/** A snapshot as text for comparing broadcasts; undefined when it can't be written (it is then always sent). */
function stateText(snapshot: AppSnapshot): string | undefined {
  try {
    return JSON.stringify(snapshot)
  } catch {
    return undefined
  }
}

export class Core {
  private mobile: MobileService | null = null
  bindMobile(service: MobileService): void { this.mobile = service }
  private connectHub: ConnectHub | null = null
  bindConnectHub(service: ConnectHub): void { this.connectHub = service }
  // Agents on this computer (docs/agent-access.md): its listener follows agentAccessEnabled and agentAccessPort.
  private agentAccess: AgentAccessService | null = null
  bindAgentAccess(service: AgentAccessService): void {
    this.agentAccess = service
    // docs/agent-access.md §4, "Revoking": what a revoked sign-in's tree asked for doesn't start.
    this.sessions.grantExists = (grantId) => Boolean(service.grant(grantId))
  }

  /**
   * Employee Generate and Refine: one request on the one-shot path chat titles use (no tools, run outside any repository),
   * on the person's default agent when its driver answers one, else the agent that writes titles. Null in privacy mode or
   * when no agent here can answer one.
   */
  private async oneShotDraft({ system, prompt }: { system: string; prompt: string }): Promise<{ text: string; agent: string; model: string } | null> {
    const { state } = this.store
    const settings = state.settings
    if (settings.privacyMode) return null
    const preferred = settings.loadouts[0]?.agent
    const agent = preferred && capabilitiesOf(preferred, state.catalog?.agents, state.declared)?.features.titles ? preferred : oneShotAgent()
    const driver = agent && driverFor(agent)
    if (!agent || !driver?.oneShot) return null
    const model = settings.loadouts.find((l) => l.agent === agent)?.model || ''
    const text = await driver.oneShot(prompt, { cwd: os.tmpdir(), env: this.environment.forAgent(agent), executablePath: executablePathFor(settings, agent), systemPrompt: system, ...(model ? { model } : {}) })
    return { text, agent, model }
  }

  /**
   * Write a full prompt (docs/prompt-writer.md): one answer from the agent, model and account the workspace will start on,
   * at the writer's effort where the model takes one; no tools, run outside any repository, unless the request has a `repo`
   * to read first, read only. Nothing falls back to another model or account. Null in privacy mode, for a removed account, or when the agent's driver can't answer one.
   */
  private async promptDraft({ system, prompt, schema, agent, model, instance, repo, killAfterMs }: PromptWriterRequest): Promise<{ text: string } | null> {
    const settings = this.store.state.settings
    if (settings.privacyMode || !Object.hasOwn(AGENTS, agent)) return null
    const kind = agent as AgentKind
    const driver = driverFor(kind)
    const answer = driver.answerOnce ?? driver.oneShot
    const resolved = resolveInstance(settings.agentInstances, kind, instance)
    if (!answer || resolved.kind === 'missing') return null
    const account = resolved.kind === 'instance' ? resolved.instance : undefined
    const effort = modelInfo(kind, model).efforts.includes(PROMPT_WRITER_EFFORT) ? PROMPT_WRITER_EFFORT : undefined
    const text = await answer.call(driver, prompt, { cwd: repo?.root ?? os.tmpdir(), env: this.environment.forAgent(kind, undefined, {}, account), executablePath: executablePathFor(settings, kind, account), systemPrompt: system, model, schema, ...(effort ? { effort } : {}), ...(repo ? { readRepo: true, killAfterMs } : {}) })
    return { text }
  }

  /** A cap whose sign-in no longer exists: refused. Without the access service (unit tests), nothing is. */
  private revokedCap(cap: TurnCap | undefined): string | null {
    return revokedCapRefusal(cap, this.agentAccess ? (grantId) => Boolean(this.agentAccess?.grant(grantId)) : undefined)
  }
  // At most one notification a minute for sign-ins that start waiting.
  private waitingNotices = new WaitingNotices()
  readonly workspaces: WorkspaceService
  // Organizations and which space each repository is in (docs/ai-employees.md §3).
  readonly organizations: OrganizationService
  readonly memoryLink: MemoryLinkService
  // Each organization's memory repository: its only automatic writer, and the search index (docs/ai-employees.md §4).
  readonly memory: MemoryService
  // AI employees: their definitions in each memory repository, their approvals and lifecycle here (docs/ai-employees.md §5).
  readonly employees: EmployeeService
  // AI employees' tasks and runs: admission, runs as workspaces and sessions, Stop, recovery (docs/ai-employees.md §6).
  readonly employeeWork: EmployeeWorkService
  // Projects (docs/ai-employees.md §15): planned by the organization's program manager, its parts run as employee tasks.
  readonly projects: ProjectService
  // The experimental software factory, driven by the CLI and the Factory screen (docs/research/software-factory-impl.md), behind the Flows switch.
  readonly factory: FactoryService
  // Where its work orders run, and the doctor that proves it sealed (orders don't start until it has passed).
  readonly factorySandbox: FactorySandbox
  // Which runner each factory app's work uses, and the gate for it (decision 2026-12-24).
  readonly factoryRunners: FactoryRunners
  // The egress proxy a work order's model and npm traffic goes through, and where its model key is kept (docs/research/software-factory-impl.md §5).
  readonly factoryEgress: FactoryEgress
  readonly factoryKey: FactoryKeyStore
  // Per-app publishing to the app's own repository (an opt-in per app), for `foreman factory publishing` and `publish`.
  readonly factoryPublishing: FactoryPublishing
  // Adopting an existing repository (`foreman factory adopt`).
  readonly factoryAdopt: FactoryAdopt
  // Where an app's git directory is: Foreman's data folder, outside the app folder (factoryStations/appGit.ts).
  readonly factoryGitDir: (appId: string) => string
  // What the Factory screen's actions run on (main/factoryWindow.ts).
  readonly factoryWindow: FactoryWindow
  // The proxy's built bundle (out/main/factoryProxy.js); set by index.ts, which knows where the build is. Null: not built.
  factoryProxyBundle: () => string | null = () => null
  // Set by index.ts in the dev demo only (never in a packaged build): the factory's line is frozen, its doctor answers with a
  // recording, and no Docker command or egress proxy is started.
  demoMode = false
  // AI employees' triggers, fired by the schedule clock (docs/ai-employees.md §8).
  readonly employeeTriggers: EmployeeTriggerService
  // Event triggers (docs/ai-employees.md §8): what each source shows, heard by the employees that listen.
  readonly employeeEvents: EmployeeEventService
  // Employees learning from the person's corrections: the nightly tidy-up of each one's MEMORY.md (docs/ai-employees.md §4).
  readonly tidyUps: TidyUpService
  readonly mornings: MorningCheckService
  readonly skills: SkillService
  // AI employees' outward actions: recorded first, then sent, held for a person or refused (docs/ai-employees.md §9).
  readonly employeeActions: EmployeeActionService
  readonly sessions: SessionService
  readonly ptys: PtyManager
  readonly terminals: TerminalRestore
  // #19: the file viewer's sandboxed HTML/PDF previews (foreman-preview://), answered from each worktree.
  readonly preview: PreviewServer
  readonly git: GitActions
  readonly prs: PrCache
  readonly prWatch: PrWatcher
  // #5: "Send CI failures to the agent automatically", per workspace, behind its consent.
  readonly autoFix: AutoFixService
  // #17: auto review, per repository behind its consent: a read-only reviewer after a worker's turn, never sent on its own.
  readonly autoReview: AutoReviewService
  // O2: which host (GitHub or GitLab) each repository's pull requests live on.
  readonly scm: ScmRouter
  // Icons Foreman picks for repositories that have none (repoIcons.ts).
  readonly repoIcons: RepoIcons
  // G2: whether glab is signed in per GitLab host, for the agent's system prompt.
  private glab = new GlabLogins()
  // G2 (O5): which tab made each commit, kept between loads of the Commits tab.
  private commitTabs = new CommitAttribution((sessionId) => this.store.readChat(sessionId))
  readonly baseWatch: BaseWatcher
  readonly checks: ChecksService
  readonly autoChecks: AutoChecks
  readonly autoStart: AutoStart
  readonly handOffs: HandOffService
  readonly compare: CompareService
  readonly repoMcp: RepoMcp
  readonly schedules: ScheduleService
  // Flows (docs/loops-and-graphs.md), behind Settings → Advanced → Experimental → Flows.
  readonly flows: FlowService
  readonly devices: Devices
  // Foreman's own traces to the user's Langfuse (docs/telemetry.md, "Langfuse"); off until chosen in the window. index.ts starts it.
  readonly langfuseExport: LangfuseExport
  readonly net: DeviceNet
  // Other computers: this one controlled from a paired computer, and the paired computers this window can show.
  readonly remoteHost: RemoteHost
  readonly remote: RemoteComputers
  // Every event this computer broadcasts, for the computers controlling it.
  private eventTaps = new Set<(event: MainEvent) => void>()
  private attentionView: TrayView | null = null
  readonly transfers: TransferService
  readonly claudeMirror: ClaudeMirror
  readonly portability: PortabilityService
  readonly data: DataService
  readonly gitBackup: GitBackupService
  // H10: the CLI host's background service (index.ts sets it; unset in the demo and in tests).
  serviceControl?: ServiceHost
  readonly spotlight: Spotlight
  readonly models: ModelCatalogService
  // Is there a newer Foreman? Checked at launch (index.ts) and from Settings.
  readonly updates: UpdateCheck
  readonly environment: Environment
  readonly stopSafely: StopSafely
  // Archives a workspace once its scheduled run completed or its PR merged, and deletes auto-archived ones later.
  readonly autoArchive: AutoArchive
  readonly agentHost: AgentHostService
  // #2: turn identity, agent reports and "Teach agents Foreman".
  readonly agentReports: AgentReportService
  // #2: whether the `foreman` command is installed, as last checked (slow to ask on Windows, so cached).
  private cliInstalled = false
  // Show resource usage: each workspace's processes (its agents', terminals' and scripts', here and in the agent host).
  private processUsage = new ProcessUsageSampler(async () => [...processRoots(), ...(await this.agentHost.processRoots())])
  readonly openIn: OpenInService
  // #15: selection comments waiting for their tab, checked again when it's free.
  readonly diffSelections: DiffSelectionService
  // #11: resumes armed after a usage limit, one per tab, sent at the reset time while Foreman is open.
  readonly limitResume: LimitResumeService
  // #22: the agent catalog (detection, per-agent keys) and Terminal agents' tabs.
  readonly agentCatalog: AgentCatalogService
  readonly terminalAgents: TerminalAgents
  // #3: the attention history (Home → Recent), the tray's view and the 60-second look at open PRs.
  readonly attention: AttentionService
  readonly prPoll: PrPoller
  // The Foreman assistant (sidebar → Assistant).
  readonly assistant: AssistantService
  // Phase G2: speech to text (the local sherpa-onnx helper and the optional OpenAI upload).
  readonly speech: SpeechService
  // Integrations: GitHub, Linear and Slack connections, the bridge that gives agents their tools, and Slack rules.
  readonly integrations: Integrations
  readonly bridge: IntegrationBridge
  readonly hostedMcp: HostedMcp
  readonly foremanActions: ForemanActions
  readonly foremanMcp: ForemanMcp
  // Foreman for Chrome: the browsers connected through the native-messaging host, and the requests to them (browserLink.ts).
  readonly browserLink: BrowserLink
  // Cloud workspaces' sandboxes on Vercel. Inert until a Vercel connection and a cloud workspace exist.
  readonly sandboxes: SandboxManager
  // Cloud workspaces, phase 2: their turns run in the agent host inside each sandbox (cloud/turnHost.ts).
  readonly cloudTurns: CloudTurnHost
  readonly slack: SlackRules
  private slackPeopleCache = new Map<string, { at: number; people: SlackPerson[] }>()
  private slackRepoBaselines = new Set<string>()
  private startedAt = Date.now()
  // State broadcasts are coalesced: changes in one tick share one snapshot, built in a microtask after the last.
  private statePending = false
  private stateChecks = false
  // What the window last heard, for the focus check (screenReaderChanged).
  private lastState: AppSnapshot | null = null
  // The last broadcast snapshot as text, so a broadcast that would change nothing isn't sent (flushState).
  private lastStateText: string | undefined
  // Whether each recent repository's folder exists, looked at again after REPO_FILES_MAX_AGE_MS.
  private recentChecks = new Map<string, { at: number; exists: boolean }>()

  constructor(
    private store: Store,
    private secrets: SecretStore,
    private host: Host
  ) {
    // #3: every state broadcast is a change the attention history and the tray look at (debounced).
    const outer = host
    const watched = Object.create(outer) as Host
    watched.broadcast = (event) => {
      outer.broadcast(event)
      if (event.type === 'state') {
        this.lastState = event.snapshot
        this.attention?.schedule()
      }
      for (const tap of this.eventTaps) {
        try {
          tap(event)
        } catch (err) {
          console.error('Event tap failed:', err)
        }
      }
    }
    host = watched
    this.host = watched
    // Services' changes: the first messages, quit and keep-awake checks run once per coalesced broadcast (flushState).
    const changed = () => this.broadcastState(true)
    this.environment = new Environment(secrets, () => store.state.settings, (id) => this.workspaces.repo(id))
    // #22: agent keys are per agent; the old user variables move once, before any agent starts.
    this.agentCatalog = new AgentCatalogService({
      secrets,
      settings: () => store.state.settings,
      fullStatus: (agent) => this.api.agentStatus(agent),
      agentEnv: (agent) => this.environment.forCatalogAgent(agent),
      executablePath: (agent) => executablePathFor(store.state.settings, agent),
      shell: () => process.env,
      keysChanged: (agent, instanceId) => {
        this.broadcastState()
        // #130: the model lists come from the default account, whose key didn't change.
        if (instanceId) return
        if (catalogAgent(agent)?.level === 'full') void this.models.refresh(agent as AgentKind)
      }
    })
    this.agentCatalog.migrateKeys()
    this.assistant = new AssistantService({
      store,
      environment: this.environment,
      statuses: async (refresh) => (await this.agentCatalog.view(refresh)).statuses,
      platform: process.platform,
      dir: path.join(store.dir, 'assistant'),
      broadcast: (event) => host.broadcast(event)
    })
    this.speech = new SpeechService({
      dir: store.dir,
      settings: () => store.state.settings,
      providerKey: (name) => secrets.providerKeys()[name] || undefined,
      broadcast: (event) => host.broadcast(event),
      microphone: host.microphone ? () => host.microphone!() : undefined,
      helper: host.sttHelper ? () => host.sttHelper!() : undefined
    })
    this.openIn = new OpenInService(() => store.state.settings, host)
    this.workspaces = new WorkspaceService(
      store,
      {
        changed,
        setupLog: (workspaceId, chunk, step) => host.broadcast({ type: 'setup-log', workspaceId, chunk, ...(step ? { step: step.index, runId: step.runId } : {}) }),
        setupFinished: (workspaceId) => host.broadcast({ type: 'auto-run', workspaceId }),
        // G3 · #1: the archive dialog follows each step as it goes.
        archiveProgress: (workspaceId, progress) => host.broadcast({ type: 'archive-progress', workspaceId, progress })
      },
      this.environment
    )
    this.memory = new MemoryService({
      state: () => store.state,
      db: () => store.db,
      sensitivePaths: (repo) => this.workspaces.settingsFor(repo.id).sensitivePaths,
      // A memory repository's status moved (a commit, foreign changes): its employees are read again if its head did.
      changed: () => {
        this.changed()
        void this.employees?.refreshAll()
      },
      // A commit Foreman made: AI employees' memory event triggers hear it at once, and a linked memory is pushed.
      committed: (commit) => {
        void this.employeeEvents?.memoryCommitted(commit).catch((err: unknown) => console.error('Employee events (memory):', err))
        this.memoryLink?.committed(commit.orgId)
      }
    })
    this.employees = new EmployeeService({
      state: () => store.state,
      memory: this.memory,
      changed: () => this.changed(),
      // Approved, paused, resumed or retired: work held for it may run now, or waits, and once approved its work Foreman
      // refused (a draft, a changed definition) is admitted again.
      lifecycle: (orgId, id) => void this.employeeWork?.lifecycleChanged(orgId, id).catch(() => undefined),
      locale: () => mainLocale(store.state.settings),
      draft: (request) => this.oneShotDraft(request)
    })
    this.organizations = new OrganizationService({
      state: () => store.state,
      addRepo: (dir) => this.workspaces.addRepo(dir),
      changed: () => this.changed(),
      // .foreman-memory.json names the organization: written again after a rename or a memory repository picked.
      organizationChanged: (id) => this.memory.organizationChanged(id),
      // Its program manager (docs/ai-employees.md §15), on the repositories it has: her definition is fixed and the same
      // in every organization, so making the organization approves it. The starting templates the person picked in the
      // same dialog are approved with her: the dialog names each one Create approves.
      // Made and approved the way Add employee makes a template employee (EmployeeService.createApproved).
      createProgramManager: (org, templates = []) => this.employees.addProgramManager(org.id, templates)
    })
    this.memoryLink = new MemoryLinkService({ state: () => store.state, changed: () => this.changed() })
    this.repoMcp = new RepoMcp(store, this.workspaces, this.environment)
    // Integrations, before anything runs GitHub work: the old token and linked accounts move into connections once.
    // gh answers in the background; agents' and terminals' environments then find its answers cached.
    const warmGithubAccounts = () => {
      const { accounts, active } = this.integrations.ghAccountsInUse()
      void warmGithub(accounts, active)
    }
    this.integrations = new Integrations({
      store,
      secrets,
      repo: (id) => this.workspaces.repo(id),
      repoGithubToken: (id) => this.environment.repoGithubToken(id),
      remoteUrl: (id) => this.workspaces.remoteUrl(id),
      githubAccounts: () => githubAccounts(),
      accountToken: (login) => accountTokenAsync(login),
      activeLogin: () => ghActiveAccountAsync(true),
      activeAccount: () => ghActiveAccount(),
      openExternal: (url) => host.openExternal(url),
      changed: () => {
        // Who GitHub work runs as may have changed: forget logins and lift a pause after an auth failure.
        forgetIdentityLogins()
        this.prs?.resume()
        warmGithubAccounts()
        changed()
      }
    })
    this.integrations.migrate()
    warmGithubAccounts()
    setGithubIdentities((key) => this.integrations.githubIdentity(key))
    const githubKey = (repoId: string) => this.integrations.githubKey(repoId)
    this.environment.githubKey = githubKey
    this.workspaces.githubKey = githubKey
    const githubKeyFresh = (repoId: string) => this.integrations.githubKeyFresh(repoId)
    this.environment.githubKeyFresh = githubKeyFresh
    this.workspaces.githubKeyFresh = githubKeyFresh
    this.workspaces.githubDetected = (repoId, login, explicit) => this.integrations.detectedGithubAccount(repoId, login, explicit)
    this.workspaces.repoAdded = (repoId) => {
      this.integrations.repoAdded(repoId)
      void this.repoIcons.pick(repoId)
    }
    this.sandboxes = new SandboxManager({
      store,
      secrets,
      connection: (service, connectionId) => this.integrations.sandboxConnection(service, connectionId),
      githubToken: (repoId) => this.cloudGithubToken(repoId),
      cloneUrl: async (repoId) => {
        const url = await this.workspaces.remoteUrl(repoId)
        return url ? githubHttpsUrl(url) : null
      },
      gitIdentity: async (repoId) => {
        const root = this.workspaces.repo(repoId).rootPath
        const [name, email] = await Promise.all(['user.name', 'user.email'].map((key) => git(root, ['config', key], { allowFail: true }).then((r) => r.stdout.trim() || undefined)))
        return { name, email }
      },
      settingsFor: (repoId) => this.workspaces.settingsFor(repoId),
      changed,
      buildLog: (repoId, buildId, chunk) => host.broadcast({ type: 'cloud-build-log', repoId, buildId, chunk }),
      // A turn in the sandbox's host (also between its result and its end), or a chat still marked running (recovery).
      turnRunning: (workspaceId) => Boolean(this.cloudTurns?.running(workspaceId)) || store.state.sessions.some((s) => s.workspaceId === workspaceId && (s.status === 'running' || Boolean(s.turnId))),
      // A cloud terminal tab connected and in use (a script running, or typed in or printed to lately; cloud/terminal.ts).
      terminalOpen: (workspaceId) => this.ptys?.keepsAwake(workspaceId) ?? false,
      // TODO(phase 3): the window reports the workspace it shows.
      focused: () => false
    })
    this.workspaces.cloud = this.sandboxes
    // ---- cloud workspaces, phase 2b: agents in the sandbox ----
    this.cloudTurns = new CloudTurnHost({
      store,
      sandboxes: this.sandboxes,
      secrets,
      vars: (repoId) => this.environment.vars(repoId),
      githubToken: (repoId) => this.cloudGithubToken(repoId),
      dir: path.join(store.dir, 'cloud-host'),
      changed
    })
    // ---- end cloud workspaces, phase 2b ----
    // Hosted MCP servers (docs/hosted-mcp.md): added once, signed in to once, given through the bridge below.
    this.hostedMcp = new HostedMcp({
      store,
      secrets,
      repo: (id) => this.workspaces.repo(id),
      changed,
      openExternal: (url) => host.openExternal(url),
      ownConfigured: (cwd) => this.integrations.ownConfigured(cwd)
    })
    this.bridge = new IntegrationBridge({
      integrations: this.integrations,
      launch: () => host.bridgeLaunch?.() ?? null,
      socket: () => host.cliSocket?.() ?? null,
      // An AI employee's run's Slack posts and Linear changes are brokered (docs/ai-employees.md §9).
      actions: () => this.employeeActions,
      hosted: this.hostedMcp,
      // A hosted server's tool set to ask asks in the chat, like the agent's own tool approvals.
      approve: (sessionId, request, signal) => this.sessions.requestBridgeApproval(sessionId, request, signal)
    })
    this.slack = new SlackRules({
      integrations: this.integrations,
      db: () => store.db,
      repo: (id) => store.state.repos.find((r) => r.id === id),
      githubLogin: (repoId) => githubLogin(this.workspaces.accountFor(repoId)),
      away: () => host.away?.() ?? false,
      notify: (n) => host.broadcast({ type: 'notify', sessionId: '', ...n, kind: 'attention' }),
      changed,
      validateReviewer: async (repoId, number, reviewer, url) => {
        const repo = this.workspaces.repo(repoId)
        const target = await this.scm.target(repoId)
        if (target.kind !== 'github') return false
        const slug = (url ? findScmLink(url)?.repo : undefined) ?? githubSlug(await this.workspaces.remoteUrl(repoId) ?? '')
        if (!slug) return false
        const provider = await this.scm.forRepo(repoId)
        const result = await provider.pullRequest({ id: '', repoId, path: repo.rootPath, branch: '', pullRequest: { repo: slug, number } } as Workspace)
        return result.kind === 'ok' && result.pr.state === 'OPEN' && Boolean(result.pr.reviewRequests?.some((r) => r.login?.toLowerCase() === reviewer))
      }
    })
    this.slack.recover()
    this.claudeMirror = new ClaudeMirror(() => store.db)
    this.agentHost = new AgentHostService({ store, dir: host.agentHost?.dir ?? hostDir(store.dir), spawn: host.agentHost?.spawn, changed })
    this.agentReports = new AgentReportService({
      state: () => store.state,
      emit: (sessionId, item) => {
        void store.appendChat(sessionId, item)
        host.broadcast({ type: 'chat-item', sessionId, item })
      },
      changed: () => {
        store.save()
        changed()
      },
      settingsFor: (repoId) => this.workspaces.settingsFor(repoId),
      // In the vault, so a kept turn's token still checks after a restart.
      key: () => {
        let key = secrets.appSecret('turnTokenKey')
        if (!key) {
          key = newTurnKey()
          secrets.setAppSecret('turnTokenKey', key)
        }
        return key
      },
      cliInstalled: () => this.cliInstalled,
      notify: (workspaceId, sessionId, title, body, kind) => host.broadcast({ type: 'notify', workspaceId, sessionId, title, body, kind })
    })
    this.sessions = new SessionService(store, this.environment, this.workspaces, {
      changed,
      item: (sessionId, item) => host.broadcast({ type: 'chat-item', sessionId, item }),
      append: (sessionId, append) => host.broadcast({ type: 'chat-append', sessionId, ...append }),
      reset: (sessionId, items) => host.broadcast({ type: 'chat-reset', sessionId, items }),
      approval: (request) => host.broadcast({ type: 'approval', request }),
      approvalResolved: (id) => host.broadcast({ type: 'approval-resolved', id }),
      notify: (workspaceId, sessionId, title, body, kind) => {
        host.broadcast({ type: 'notify', workspaceId, sessionId, title, body, kind })
        // Slack rules: an agent needs the user, or finished.
        if (kind === 'attention' || kind === 'finished') this.agentSlackEvent(kind, workspaceId, sessionId, body)
      },
      turnEnded: (sessionId, outcome, stoppedAt) => {
        const session = this.store.state.sessions.find((s) => s.id === sessionId)
        if (!session) return
        // The end checkpoint's snapshot, taken after the agent stopped, serves (one scan per turn end).
        void this.refreshDiffStat(session.workspaceId, stoppedAt)
        // Slack rules: agents open PRs in turns, so look for a new one when a workspace has none yet.
        const ended = this.store.state.workspaces.find((w) => w.id === session.workspaceId)
        if (ended && !ended.prInfo && this.slack.hasRules() && this.workspaces.repo(ended.repoId).hasOrigin) void this.prs.get(ended, { fresh: true })
        this.autoChecks.turnEnded(session.workspaceId, outcome)
        // Auto (docs/router.md, section 20): a Haiku chat's first turn is judged by the repository's checks.
        void this.autoStart.turnEnded(sessionId, outcome).catch((err: unknown) => console.error('Auto takeover:', err))
        this.schedules.turnEnded(sessionId, outcome)
        void this.flows.turnEnded(sessionId, session.lastTurn?.turnId, outcome).catch(() => undefined)
        void this.employeeWork.turnEnded(sessionId, session.lastTurn?.turnId, outcome).catch((err: unknown) => console.error('Employee run:', err))
        this.diffSelections.wake(sessionId)
        if (session.lastTurn?.turnId) this.autoFix.turnEnded(session.lastTurn.turnId, outcome)
        // #17: a worker's completed turn may make a review owed (only where the repo opted in); a reviewer's settles its review.
        this.autoReview.turnEnded(sessionId, outcome)
      },
      attendedApproval: (sessionId, waiting) => this.flows.attendedApproval(sessionId, waiting),
      unattendedStopped: (sessionId, what) => {
        this.schedules.needsHuman(sessionId, what)
        this.flows.needsHuman(sessionId, what)
        this.autoReview.needsHuman(sessionId, what)
        this.employeeWork.needsHuman(sessionId, what)
      },
      turnStarted: (sessionId, turnId) => this.employeeWork.turnStarted(sessionId, turnId),
      activity: (sessionId) => this.limitResume.activity(sessionId),
      // Docs/agents.md 7.2: armed with no click for a reset time Foreman knows (Settings → Data & usage); before the turn's end reaches a run.
      limitPaused: (sessionId, turnId, limit, cap) => void this.limitResume.autoArm(sessionId, turnId, limit, cap),
      workStarting: (workspaceId) => {
        this.autoChecks.workStarting(workspaceId)
        this.autoArchive?.cancel(workspaceId)
        this.autoReview.activity(workspaceId)
      },
      settled: (workspaceId) => {
        this.autoChecks.settled(workspaceId)
        this.autoArchive?.settled(workspaceId)
        this.autoReview.activity(workspaceId)
        for (const s of this.store.state.sessions) if (s.workspaceId === workspaceId) this.diffSelections.wake(s.id)
      }
    }, this.repoMcp, this.claudeMirror, this.agentHost, this.agentReports)
    this.sessions.integrations = this.bridge
    // #294: chats left on an account removed before this repair go on with the default account where that keeps their conversation.
    this.sessions.releaseRemovedAccounts()
    this.foremanActions = new ForemanActions({ state: () => store.state, api: this.api, record: (input) => this.agentReports.record(input) })
    this.foremanMcp = new ForemanMcp({
      actions: this.foremanActions,
      session: (id) => store.state.sessions.find((s) => s.id === id),
      launch: () => host.bridgeLaunch?.() ?? null,
      socket: () => host.cliSocket?.() ?? null,
      flowsOn: () => Boolean(store.state.settings.flows),
      chatHistory: (sessionId, args) => this.sessions.readChatHistory(sessionId, args),
      pastChats: {
        on: () => Boolean(store.state.settings.pastChatSearch),
        search: (sessionId, args) => searchPastChats(store, sessionId, args),
        read: (sessionId, args) => readPastTurn(store, sessionId, args)
      },
      browser: {
        enabled: () => Boolean(store.state.settings.browserControl),
        call: (workspaceId, tool, args) => this.browserTool(workspaceId, tool, args)
      }
    })
    this.sessions.foremanMcp = this.foremanMcp
    this.browserLink = new BrowserLink({
      settings: () => store.state.settings,
      saveSettings: (patch) => {
        void this.api.updateSettings(patch).catch((err: unknown) => console.error('Foreman for Chrome: could not save its settings:', err))
      },
      changed: (links) => host.broadcast({ type: 'browser-links', links }),
      // The workspaces whose agents use this browser: each one's tab group in it.
      groups: (browserId) => {
        const links = this.browserLink.links()
        const fallback = store.state.settings.browserDefault
        return store.state.workspaces
          .filter((w) => !w.archivedAt && browserFor(w.browser, fallback, links)?.id === browserId)
          .map((w) => ({ group: w.id, title: w.name }))
      }
    })
    if (store.state.settings.browserControl) void this.registerBrowserHost()
    this.assistant.foremanActions = this.foremanActions
    // Cloud workspaces, phase 2b: a cloud workspace's turns go to its sandbox's host.
    this.sessions.cloudHost = this.cloudTurns
    this.cloudTurns.bind(this.sessions)
    this.agentHost.bind(this.sessions)
    this.diffSelections = new DiffSelectionService({
      comments: () => this.store.state.comments,
      sessions: () => this.store.state.sessions,
      workspace: (id) => this.workspaces.workspace(id),
      send: (sessionId, text) => this.sessions.send(sessionId, text, { mode: 'queue' }),
      createSession: (workspaceId) => this.sessions.createSession(workspaceId),
      readChat: (sessionId) => this.store.readChat(sessionId),
      changed: () => this.changed()
    })
    this.diffSelections.holdWaiting()
    this.limitResume = new LimitResumeService({
      sessions: () => this.store.state.sessions,
      readChat: (sessionId) => this.store.readChat(sessionId),
      // A turn started by a flow step or a schedule run resumes the way it was started (docs/agents.md 7.2, "Provenance").
      send: async (sessionId, text, origin, cap, unattended) => {
        const options = { mode: 'queue' as const, origin, ...(cap ? { cap } : {}) }
        const ended = () => new Error(mainT(this.store.state.settings)('usageLimit.error.runEnded'))
        if (unattended && 'flowRunId' in unattended) {
          const retry = this.flows.resumeTurn(sessionId)
          if (!retry) throw ended()
          this.sessions.markUnattended(retry.turnId, retry.unattended)
          try {
            const receipt = await this.sessions.deliver(sessionId, text, { ...options, turnId: retry.turnId, origin: retry.origin })
            this.flows.resumed(retry.turnId, true)
            return receipt
          } catch (err) {
            this.flows.resumed(retry.turnId, false)
            throw err
          }
        }
        if (unattended && 'occurrenceId' in unattended) {
          if (!this.schedules.resumeRun(sessionId)) throw ended()
          const turnId = randomUUID()
          this.sessions.markUnattended(turnId, unattended)
          return this.sessions.deliver(sessionId, text, { ...options, turnId })
        }
        return this.sessions.deliver(sessionId, text, options)
      },
      resumeAfterLimit: () => this.store.state.settings.resumeAfterLimit,
      moveAccount: (sessionId, to) => this.sessions.updateSession(sessionId, { instanceId: to }),
      resumed: (session) => {
        const ws = this.store.state.workspaces.find((w) => w.id === session.workspaceId)
        const t = mainT(this.store.state.settings)
        host.broadcast({ type: 'notify', workspaceId: session.workspaceId, sessionId: session.id, title: ws?.name ?? 'Foreman', body: t('usageLimit.notify.resumed'), kind: 'info' })
      },
      flush: () => store.flush(),
      changed,
      now: () => Date.now(),
      missed: (session) => {
        const ws = this.store.state.workspaces.find((w) => w.id === session.workspaceId)
        const t = mainT(this.store.state.settings)
        host.broadcast({ type: 'notify', workspaceId: session.workspaceId, sessionId: session.id, title: ws?.name ?? 'Foreman', body: t('usageLimit.notify.missed'), kind: 'info' })
      }
    })
    this.schedules = new ScheduleService({
      store,
      now: () => Date.now(),
      inputs: (schedule) => this.scheduleInputs(schedule),
      launch: (schedule, occurrence, handle) => this.launchScheduled(schedule, occurrence, handle),
      limitResume: (sessionId) => this.armedResumeFor(sessionId),
      cancelLimitResume: (sessionId) => this.limitResume.cancel(sessionId),
      stop: async (occurrence) => {
        // A flow schedule's run: Stop on the run (its occurrence then ends with it).
        if (occurrence.flowRunId) await this.flows.stopRun(occurrence.flowRunId)
        else if (occurrence.sessionId) await this.sessions.cancel(occurrence.sessionId)
      },
      turnStart: (occurrence) => {
        const session = occurrence.sessionId ? this.store.state.sessions.find((s) => s.id === occurrence.sessionId) : undefined
        if (session?.waitingForSlot) return 'waiting'
        return session?.turnId ? session.turnStartedAt : undefined
      },
      workspaceFor: (occurrenceId) => {
        const ws = this.store.state.workspaces.find((w) => w.scheduled?.occurrenceId === occurrenceId)
        const session = ws && this.store.state.sessions.find((x) => x.workspaceId === ws.id)
        return ws ? { workspaceId: ws.id, sessionId: session?.id } : undefined
      },
      afterRun: (schedule, occurrence) =>
        this.autoArchive.request(occurrence.workspaceId!, {
          reason: { kind: 'run', scheduleId: schedule.id },
          deleteBranch: Boolean(schedule.afterRunDeleteBranch),
          deleteIfUnchanged: schedule.afterRun === 'delete-unchanged'
        }),
      paused: () => Boolean(this.stopSafely?.isDraining),
      ready: () => ghActiveAccountReady(),
      // AI employees' triggers ride this clock: the same tick, grace and pause while quitting (docs/ai-employees.md §8).
      // Their event triggers' batches fire on it too, once their debounce is over, and Linear is looked at on it.
      // The nightly tidy-up of employees' memory rides it too, once a night after 03:00 (main/tidyUp.ts).
      sources: [
        { tick: (now, graceMs) => this.employeeTriggers?.tick(now, graceMs) ?? Promise.resolve() },
        { tick: (now) => this.employeeEvents?.tick(now) ?? Promise.resolve() },
        { tick: (now) => this.tidyUps?.tick(now) ?? Promise.resolve() },
        // The program manager's morning check (main/morningCheck.ts): posts only, never a run.
        { tick: (now) => this.mornings?.tick(now) ?? Promise.resolve() }
      ],
      changed
    })
    this.flows = new FlowService({
      store,
      now: () => Date.now(),
      prepare: (flowId, repoId) => this.prepareFlow(flowId, repoId),
      loadouts: () => this.store.state.settings.loadouts,
      launch: (run, first, handle) => this.launchFlowRun(run, first, handle),
      // Never in plan mode: nobody is there to review a plan (a read-only step's turn is held in it by its persona mark).
      createSession: (workspaceId, loadout, options) =>
        this.sessions.createSession(workspaceId, { agent: loadout.agent, instanceId: loadout.instance ?? null, model: loadout.model, effort: loadout.effort, fastMode: loadout.fast, planMode: false, ...(options?.title ? { title: options.title } : {}) }).id,
      // A step that continues a tab with another agent switches it as the picker does, so the record of what it was given exists; one that
      // names another account of the tab's agent moves the chat there, as the agent's rule allows (a refusal fails the step with its reason).
      switchTab: async (sessionId, loadout) => {
        const tab = this.store.state.sessions.find((s) => s.id === sessionId)
        const patch = tab && stepTabPatch(tab, loadout)
        if (patch) await this.sessions.updateSession(sessionId, patch)
      },
      deliver: async (sessionId, text, options) => {
        this.sessions.markUnattended(options.turnId, options.unattended)
        await this.sessions.deliver(sessionId, text, { mode: 'queue', turnId: options.turnId, ...(options.origin ? { origin: options.origin } : {}) })
      },
      cancel: (sessionId) => this.sessions.cancel(sessionId),
      limitResume: (sessionId, turnId) => this.armedResumeFor(sessionId, turnId),
      cancelLimitResume: (sessionId) => this.limitResume.cancel(sessionId),
      turnStatus: (turnId) => this.sessions.turnStatus(turnId),
      startChecks: (workspaceId, by, wanted) => this.startFlowChecks(workspaceId, by, wanted),
      // Only the check run this run's step started: one the user started meanwhile is theirs.
      cancelChecks: (workspaceId, by) => this.checks.cancel(workspaceId, by),
      checksResults: (workspaceId) => this.failingChecksText(workspaceId),
      readChat: (sessionId) => this.store.readChat(sessionId),
      reported: (workspaceId, turnId) => (this.store.state.workspaces.find((w) => w.id === workspaceId)?.agentReports ?? []).filter((r) => r.turnId === turnId).map((r) => ({ kind: r.kind, text: r.text })),
      diffStat: (workspaceId) => this.diffStatText(workspaceId),
      note: (workspaceId) => this.store.state.workspaces.find((w) => w.id === workspaceId)?.note?.text,
      noteRevision: (workspaceId) => this.store.state.workspaces.find((w) => w.id === workspaceId)?.note?.revision,
      tree: async (workspaceId) => {
        const ws = this.workspaces.workspace(workspaceId)
        const tree = await sharedWorkingTree(workspaceTarget(ws)).catch(() => '')
        return `Base branch: ${ws.baseBranch}${tree ? `\nWorking tree: ${tree.slice(0, 7)}` : ''}`
      },
      // The data lens's trees: the shared snapshot the diff stat and checks read, a new scan only when none is fresh.
      workingTree: async (workspaceId) => (await sharedWorkingTree(workspaceTarget(this.workspaces.workspace(workspaceId))).catch(() => '')) || undefined,
      captureDiff: (workspaceId) => workspaceDiffPatch(this.workspaces.workspace(workspaceId)),
      reviewPrompt: (workspaceId) => this.workspaces.settingsFor(this.workspaces.workspace(workspaceId).repoId).prompts.codeReview,
      runCommand: (workspaceId, name) => this.runFlowCommand(workspaceId, name),
      cancelCommand: async (workspaceId) => {
        const running = this.flowCommands.get(workspaceId)
        if (!running) return
        running.cancelled = true
        await running.script.kill()
      },
      pullRequest: (workspaceId) => this.flowPullRequest(workspaceId),
      // A pr step: the Git panel's push, then the host's create, as the repository's account; never an agent.
      openPullRequest: async (workspaceId, options) => {
        try {
          return { kind: 'opened', ...(await this.git.openPullRequest(workspaceId, options)) }
        } catch (err) {
          return { kind: 'failed', reason: err instanceof Error ? err.message : String(err) }
        }
      },
      readShownFile: async (workspaceId, file) => {
        const ws = this.workspaces.workspace(workspaceId)
        if (ws.cloud) return { missing: 'A gate can’t show a file from a cloud workspace’s sandbox yet' }
        return readShownFile(wsPath(ws), file)
      },
      newWorkspace: (run, from) => this.flowWorkspace(run, from),
      contextUsage: (sessionId) => this.store.state.sessions.find((s) => s.id === sessionId)?.contextUsage,
      // The agents with a /compact of their own (Claude Code, Codex): it goes as a message, as the composer sends it.
      canCompact: (sessionId) => {
        const session = this.store.state.sessions.find((s) => s.id === sessionId)
        return Boolean(session && builtinCommands(session.agent).some((c) => c.name === 'compact'))
      },
      afterRun: (run, workspaceId, after) => this.autoArchive.request(workspaceId, { reason: { kind: 'flow', runId: run.id }, deleteBranch: false, deleteIfUnchanged: after === 'delete-unchanged' }),
      requestGate: (sessionId, request) => this.sessions.requestGate(sessionId, request),
      cancelGate: (id) => this.sessions.cancelGate(id),
      turnStart: (sessionId) => {
        const session = this.store.state.sessions.find((s) => s.id === sessionId)
        if (session?.waitingForSlot) return 'waiting'
        return session?.turnId ? session.turnStartedAt : undefined
      },
      paused: () => Boolean(this.stopSafely?.isDraining),
      // A schedule's occurrence ends with the flow run it started.
      ended: (run) => this.schedules.flowRunEnded(run),
      changed
    })
    this.employeeWork = new EmployeeWorkService({
      state: () => store.state,
      db: () => store.db,
      employees: this.employees,
      memory: this.memory,
      capabilities: (agent) => capabilitiesOf(agent as AgentKind, store.state.catalog?.agents, store.state.declared),
      persona: (name, repoId) => findPersona(this.personaListings(repoId), name, repoId),
      launch: (plan, handle) => this.launchEmployeeRun(plan, handle),
      stop: (sessionId) => this.sessions.cancel(sessionId),
      readChat: (sessionId) => this.store.readChat(sessionId),
      session: (sessionId) => this.store.state.sessions.find((s) => s.id === sessionId),
      workspaceName: (workspaceId) => this.store.state.workspaces.find((w) => w.id === workspaceId)?.name,
      // As a scheduled run's: archived once quiet, its branch kept.
      afterRun: (run) => this.autoArchive.request(run.workspaceId!, { reason: { kind: 'employee', runId: run.id }, deleteBranch: false }),
      // The run's chat has ended with it, a turn or not (a project run's then takes no more messages, §15).
      runEnded: (sessionId, runId) => {
        const session = store.state.sessions.find((s) => s.id === sessionId)
        if (session?.employeeRun?.runId !== runId || session.employeeRun.endedAt) return
        session.employeeRun = { ...session.employeeRun, endedAt: new Date().toISOString() }
        store.save()
        this.broadcastState()
      },
      // ask_person's question, as any agent's needs-input report on its chat and turn (docs/ai-employees.md §6.4, §11).
      report: ({ workspaceId, sessionId, turnId, text }) => {
        const { report, added } = this.agentReports.record({ workspaceId, sessionId, ...(turnId ? { turnId } : {}), kind: 'needs-input', text, via: 'mcp' })
        // And Slack's "needs me" event, as an agent that needs the person (§6.4); other reports stay as they are.
        if (added) this.agentSlackEvent('attention', workspaceId, sessionId, report.text)
        return added ? report.id : undefined
      },
      closeReport: (workspaceId, reportId, how) => this.agentReports.close(workspaceId, reportId, how),
      changed
    })
    this.factorySandbox = new FactorySandbox(dockerCli, { bundle: () => this.factoryProxyBundle(), demo: () => this.demoMode })
    this.factoryKey = new FactoryKeyStore(secrets)
    this.factoryRunners = new FactoryRunners({ db: () => store.db, sandbox: this.factorySandbox, checks: runnerChecks({ dataDir: store.dir, key: () => this.factoryKey.get() }) })
    this.factoryPublishing = new FactoryPublishing({ db: () => store.db, dataDir: store.dir })
    this.factoryAdopt = new FactoryAdopt({ factory: () => this.factory, dataDir: store.dir })
    this.factoryGitDir = (appId) => appGitDir(store.dir, appId)
    this.factoryEgress = new FactoryEgress({
      cli: dockerCli,
      image: () => this.factorySandbox.pass()?.imageId ?? null,
      bundle: () => this.factoryProxyBundle(),
      modelKey: () => this.factoryKey.get()?.key ?? null,
      // What the run may still spend. Subscription mode: model calls, the least of the work order's and the app's, with no
      // monthly term. API mode: the app's limit, and the monthly cap less this month's metered spend (no key: no budget).
      budget: (run) => {
        const key = this.factoryKey.get()
        return this.factory.egressBudget(run, key ? { mode: key.mode ?? 'api', monthlyCapCents: key.monthlyCapCents } : null)
      },
      record: (run, lines) => this.factory.recordSpend(run, lines),
      demo: () => this.demoMode
    })
    const stationKit = createStationKit({ db: () => store.db, cli: dockerCli, sandbox: this.factorySandbox, egress: this.factoryEgress, secrets, dataDir: store.dir, demo: () => this.demoMode, runners: this.factoryRunners })
    this.factory = new FactoryService({
      db: () => store.db,
      enabled: () => store.state.settings.flows,
      now: () => Date.now(),
      sandboxReady: (appId) => this.factoryRunners.ready(appId),
      runners: this.factoryRunners,
      sweep: () => this.factoryEgress.sweep(),
      // Apps made before the git directory moved out of the app folder: moved once, before any station runs.
      migrate: async (apps) => {
        if (this.demoMode) return
        for (const app of apps) {
          try {
            await stationKit.git(app).adoptLegacy()
          } catch (err) {
            console.error(`Factory: couldn’t move the git history of ${app.name} out of its folder:`, err)
          }
        }
      },
      frozen: () => this.demoMode,
      stations: makeStations(stationKit),
      halted: () => stationKit.halted(),
      // On the host the agent uses the owner's own Claude login (the doctor checks it), so no factory credential is needed.
      modelReady: (appId) => (this.factoryRunners.of(appId) === 'host' || this.factoryKey.get() ? null : MODEL_NOT_READY),
      budgetMode: () => this.factoryKey.get()?.mode ?? 'api'
    })
    this.factoryWindow = new FactoryWindow({
      parts: () => this.factoryHostParts(),
      state: () => store.state,
      db: () => store.db,
      records: this.factoryPublishing,
      demo: () => this.demoMode,
      changed: () => {
        if (store.state.settings.flows) host.broadcast({ type: 'factory-changed', appId: '' })
      },
      githubAccounts,
      switchAccount: (login) => switchGithubAccount(login)
    })
    // The window's Factory mode asks again when an app's records change (only while Flows is on).
    this.factory.onChange((appId) => {
      if (store.state.settings.flows) host.broadcast({ type: 'factory-changed', appId })
    })
    this.projects = new ProjectService({
      state: () => store.state,
      db: () => store.db,
      work: this.employeeWork,
      employees: this.employees,
      memory: this.memory,
      // Another chat can open in it only while it is ready (a new one's setup, or an archived one, can't take it).
      workspaceAlive: (id) => store.state.workspaces.find((w) => w.id === id)?.state === 'ready',
      // Following the publisher's pull request (shared/prFollow.ts): a fresh look through the PR cache, whose answer comes
      // back through notePullRequest; and everyone else's review on it, never read in a cloud workspace (it would wake
      // its sandbox), so there only checks and conflicts are followed.
      prLook: (id) => {
        const ws = store.state.workspaces.find((w) => w.id === id)
        if (ws?.state === 'ready' && this.workspaces.repo(ws.repoId).hasOrigin) void this.prs.get(ws, { fresh: true }).catch(() => undefined)
      },
      prReview: async (id, pr) => {
        const ws = store.state.workspaces.find((w) => w.id === id)
        if (!ws || ws.cloud) return undefined
        const provider = await this.scm.forRepo(ws.repoId)
        const activity = await provider.reviewActivity(ws, pr, { trustedOnly: true })
        const ids = new Set(activity.comments)
        const threads = ids.size ? await provider.reviewThreads(ws, pr) : []
        const author = (reviewId: string) => pr.reviews?.find((r) => r.id === reviewId)?.author ?? 'a reviewer'
        return [
          ...threads.flatMap((t) => t.comments.filter((c) => ids.has(c.id)).map((c) => ({ id: c.id, author: c.author, body: c.body, path: t.path, kind: 'comment' as const }))),
          ...activity.reviews
            .filter((r) => r.state === 'CHANGES_REQUESTED' || (r.state === 'COMMENTED' && r.body.trim()))
            .map((r) => ({ id: `review:${r.id}`, author: author(r.id), body: r.body, kind: r.state === 'CHANGES_REQUESTED' ? ('changes' as const) : ('comment' as const) }))
        ]
      },
      openWorkspace: (id) => this.openProjectWorkspace(id),
      forkWorkspace: (fromId, include) => this.forkProjectWorkspace(fromId, include),
      repoState: (id) => this.workspaceRepoState(id),
      recordPublished: (task) => this.recordShellPublished(task),
      workspaceName: (id) => store.state.workspaces.find((w) => w.id === id)?.name,
      archive: (workspaceId, runId) => this.autoArchive.request(workspaceId, { reason: { kind: 'employee', runId }, deleteBranch: false }),
      workspaceRepo: (id) => store.state.workspaces.find((w) => w.id === id)?.repoId,
      // "Hand to Priya…": the workspace's chats as the project keeps them (handoverTranscript): the first message of each
      // older chat, then the newest (the one whose turn ended last) whole, or its start and end.
      transcript: async (workspaceId) => {
        const sessions = store.state.sessions.filter((x) => x.workspaceId === workspaceId && !x.employeeRun)
        const newest = sessions.reduce<(typeof sessions)[number] | undefined>((a, s) => (!a || (s.lastTurn?.endedAt ?? '') >= (a.lastTurn?.endedAt ?? '') ? s : a), undefined)
        const chats: { title: string; text: string }[] = []
        for (const s of [...sessions.filter((x) => x !== newest), ...(newest ? [newest] : [])]) {
          const index = await this.sessions.readChatHistory(s.id, {}).catch(() => undefined)
          if (!index?.total) continue
          const out = await this.sessions.readChatHistory(s.id, s === newest ? { from: 1, to: index.total } : { turns: [1] }).catch(() => undefined)
          if (out?.text) chats.push({ title: s.title || s.id, text: out.text })
        }
        return handoverTranscript(chats)
      },
      loadouts: () => store.state.settings.loadouts,
      // `@Name` to a running part (§15): into its run's turn, only while that turn is the run's own.
      steer: async (taskId, text) => {
        const run = store.db.employeeRuns({ taskId, states: ['running'] })[0]
        const session = run?.sessionId ? store.state.sessions.find((s) => s.id === run.sessionId) : undefined
        const mark = session?.unattended
        if (!run?.sessionId || !mark || !('employeeRunId' in mark) || mark.employeeRunId !== run.id) return false
        return this.sessions.steerTurn(run.sessionId, text)
      },
      unanswered: (taskId) => {
        const sessionId = store.db.employeeRuns({ taskId }).find((r) => r.sessionId)?.sessionId
        return sessionId ? this.sessions.unansweredSteers(sessionId) : 0
      },
      changed
    })
    this.employeeWork.projects = this.projects
    this.employeeTriggers = new EmployeeTriggerService({
      state: () => store.state,
      employees: this.employees,
      work: this.employeeWork,
      flush: () => store.flush(),
      changed
    })
    this.skills = new SkillService({ db: () => store.db, memory: this.memory, changed })
    this.mornings = new MorningCheckService({
      state: () => store.state,
      db: () => store.db,
      roster: async (orgId) => (await this.employees.list(orgId)).employees,
      post: (projectId, post) => this.projects.postMorning(projectId, post),
      zone: () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      flush: () => store.flush(),
      changed
    })
    this.tidyUps = new TidyUpService({
      state: () => store.state,
      db: () => store.db,
      memory: this.memory,
      roster: async (orgId) => (await this.employees.list(orgId)).employees,
      // The same one request with no tools Generate makes; nothing in the answer is a grant.
      draft: (request) => this.oneShotDraft(request),
      changed
    })
    this.employeeEvents = new EmployeeEventService({
      state: () => store.state,
      db: () => store.db,
      employees: this.employees,
      work: this.employeeWork,
      flush: () => store.flush(),
      changed,
      pullRequests: (repoId) => this.repoPullRequests(repoId),
      baseTip: (repoId) => this.repoBaseTip(repoId),
      // The repository's own Linear connection, as it resolves now: a missing or broken one refuses, never another account.
      linearConnection: (repoId) => {
        const r = this.integrations.resolve(repoId, 'linear')
        if (r.state === 'ready') return this.integrations.secret(r.connection.id) ? { connectionId: r.connection.id, name: r.connection.name } : { refused: `${r.connection.name}’s key is missing.` }
        if (r.state === 'broken') return { refused: this.integrations.brokenText(repoId, 'linear') }
        const name = this.store.state.repos.find((x) => x.id === repoId)?.name ?? 'This repository'
        return { refused: `${name} has no Linear connection.` }
      },
      linearAssigned: async (connectionId) => {
        const token = this.integrations.secret(connectionId)
        if (!token) throw new Error('The Linear connection’s key is missing.')
        return linearAssignedIssues(token)
      }
    })
    this.sessions.employeeBrief = (runId) => this.employeeWork.brief(runId)
    // Outward actions (docs/ai-employees.md §9): the bridge's Slack and Linear calls, Foreman's push and pull request,
    // each recorded first and sent only as the repository's connection it was recorded for.
    this.employeeActions = new EmployeeActionService({
      state: () => store.state,
      db: () => store.db,
      work: this.employeeWork,
      employees: this.employees,
      session: (sessionId) => this.store.state.sessions.find((s) => s.id === sessionId),
      send: {
        slack: ({ repoId, connectionId, channel, text }) => this.bridge.sendAction({ repoId, service: 'slack', connectionId, tool: 'slack_post', args: { channel, text } }),
        linear: ({ repoId, connectionId, tool, args }) => this.bridge.sendAction({ repoId, service: 'linear', connectionId, tool, args }),
        push: async ({ repoId, workspaceId, connectionId, branch, head }) => {
          await this.sameScmConnection(repoId, connectionId)
          const ws = this.workspaces.workspace(workspaceId)
          if (ws.branch !== branch) throw new Error(`The workspace is on ${ws.branch} now, not ${branch}, so Foreman didn’t push.`)
          await this.git.pushBranch(workspaceId, head)
          return { detail: `Pushed ${branch}.` }
        },
        pullRequest: async ({ repoId, workspaceId, connectionId, branch, head, base, title, body }) => {
          await this.sameScmConnection(repoId, connectionId)
          const ws = this.workspaces.workspace(workspaceId)
          if (ws.branch !== branch) throw new Error(`The workspace is on ${ws.branch} now, not ${branch}, so Foreman didn’t open the pull request.`)
          // Sent again (after a failure, or a person's check): a pull request already open for the branch is found, not made twice.
          const existing = await this.prs.get(ws, { fresh: true }).catch(() => undefined)
          if (existing?.kind === 'ok' && existing.pr.state === 'OPEN') {
            await this.git.pushBranch(workspaceId, head)
            return { link: existing.pr.url, detail: `#${existing.pr.number} was already open for ${branch}; Foreman pushed the branch to it.` }
          }
          // A draft, as a flow's pr step opens one: people mark it ready.
          const opened = await this.git.openPullRequest(workspaceId, { draft: true, title, body, base, head })
          return { link: opened.url, detail: `Opened #${opened.number} as a draft.` }
        }
      },
      scm: {
        connection: (repoId) => this.employeeScmConnection(repoId),
        prepare: (workspaceId, input) => this.employeeBranch(workspaceId, input)
      }
    })
    // An AI employee's own tools, on its run's foreman-app server (docs/ai-employees.md §4, §6, §9).
    this.foremanMcp.employeeTools = new EmployeeTools({ work: this.employeeWork, memory: this.memory, employees: this.employees, actions: this.employeeActions, projects: this.projects, retired: (orgId, employeeId) => this.tidyUps.retired(orgId, employeeId) })
    this.data = new DataService(store, undefined, this.claudeMirror)
    this.gitBackup = new GitBackupService({
      store, secrets, workspaces: this.workspaces,
      updateSettings: (patch) => this.restoreSettings(patch),
      startChat: (workspaceId) => { this.startChat(workspaceId) },
      changed
    })
    this.handOffs = new HandOffService(store, this.sessions, this.workspaces, {
      // Docs/agents.md 7.2: the paused chat went on in a new tab. It doesn't also resume later in the same worktree, and its turn,
      // marked as carried on elsewhere, isn't left asking for attention.
      continuedAtLimit: (sourceId, session) => {
        const source = this.store.state.sessions.find((s) => s.id === sourceId)
        if (source?.lastTurn) source.lastTurn = { ...source.lastTurn, restartedBy: `handoff:${session.id}` }
        this.limitResume.cancel(sourceId)
        store.flush()
        changed()
      }
    })
    this.compare = new CompareService({
      store,
      workspaces: this.workspaces,
      isRunning: (id) => this.sessions.isRunning(id),
      send: (sessionId, text) => this.sessions.send(sessionId, text),
      startChat: (workspaceId, prompt, loadout) => this.startChat(workspaceId, prompt, loadout),
      archive: (id) => this.archiveNow(id, false)
    })
    this.portability = new PortabilityService({
      store,
      workspaces: this.workspaces,
      // Names only: the vault's values never leave it.
      variableNames: (repoId) => [
        ...Object.keys(secrets.vars({ kind: 'user' })).map((name) => ({ scope: 'user' as const, name })),
        ...Object.keys(secrets.vars({ kind: 'repo', repoId })).map((name) => ({ scope: 'repo' as const, name }))
      ],
      changed,
      mirror: this.claudeMirror,
      busy: (id) => this.busyReason(id)
    })
    this.devices = new Devices({
      store,
      keys: { get: (id) => secrets.appSecret(`device-key:${id}`), set: (id, key) => secrets.setAppSecret(`device-key:${id}`, key) },
      changed: () => {
        changed()
        this.pairedChanged()
      }
    })
    const appInfo = this.host.appInfo?.()
    this.langfuseExport = new LangfuseExport({
      store,
      db: () => store.db,
      capabilities: (agent) => {
        try {
          return capabilitiesOf(agent as AgentKind, store.state.catalog?.agents, store.state.declared)
        } catch {
          // An old chat's agent Foreman no longer has: no record.
          return undefined
        }
      },
      connection: (id) => this.integrations.connection(id),
      secret: (id) => this.integrations.secret(id),
      markProblem: (id, problem) => this.integrations.markProblem(id, problem),
      notify: (problem) => this.host.broadcast({ type: 'langfuse-unreachable', ...problem }),
      device: () => {
        const self = this.devices.self()
        return { id: self.deviceId, name: self.name }
      },
      recentEvents: () => diag.recent(),
      logsDir: path.join(store.dir, 'logs'),
      version: appInfo?.version ?? 'dev',
      packaged: appInfo?.packaged ?? false,
      changed
    })
    this.net = new DeviceNet({
      self: () => this.devices.self(this.store.state.settings.devicePort),
      keyFor: (id) => this.devices.keyFor(id),
      addressOf: (id) => this.devices.addressOf(id),
      seen: (id) => this.devices.seen(id),
      onRequest: (from, request, file) => this.transfers.handle(from, request, file),
      pairingHost: () => this.devices.pairingHost(),
      onPaired: (result, address) => {
        this.devices.add(result, plainAddress(address), result.peer.port)
        this.devices.cancelCode()
      },
      onRemote: (from, hello) => this.remoteHost.welcome(from, hello)
    })
    const version = host.appInfo?.().version ?? '0.0.0'
    this.remoteHost = new RemoteHost({
      version,
      platform: process.platform,
      name: () => this.devices.self().name,
      allowed: () => this.store.state.settings.allowRemoteControl === true,
      ask: () => this.store.state.settings.remoteControlAsk !== false,
      deviceName: (id) => this.devices.find(id)?.name ?? id,
      api: this.api as unknown as Record<string, (...args: unknown[]) => unknown>,
      signals: this.signals as unknown as Record<string, (...args: unknown[]) => void>,
      onEvent: (listener) => {
        this.eventTaps.add(listener)
        return () => void this.eventTaps.delete(listener)
      },
      summary: () => this.localSummary(),
      changed: () => this.remote?.hostChanged()
    })
    this.remote = new RemoteComputers({
      self: () => {
        const self = this.devices.self(this.store.state.settings.devicePort)
        return { id: self.deviceId, name: self.name }
      },
      platform: process.platform,
      version,
      paired: () => this.devices.list(),
      canDial: (id) => Boolean(this.devices.addressOf(id) && this.devices.keyFor(id)),
      open: (id, hello) => this.net.openChannel(id, hello),
      host: this.remoteHost,
      localSummary: () => this.localSummary(),
      broadcast: (event) => this.host.broadcast(event),
      showEvent: (event) => this.host.showRemoteEvent?.(event),
      reloadWindow: () => this.host.reloadWindow?.(),
      afterReload: (event) => this.host.afterReload?.(event),
      t: () => mainT(this.store.state.settings)
    })
    this.transfers = new TransferService({
      store,
      transport: this.net,
      local: this.transferLocal(),
      peerName: (id) => this.devices.find(id)?.name ?? 'the other computer',
      files: {
        temp: (name) => path.join(os.tmpdir(), `foreman-${randomUUID().slice(0, 8)}-${name}`),
        read: (file) => readFile(file),
        write: (file, data) => writeFile(file, data),
        remove: (file) => rm(file, { force: true })
      },
      changed
    })
    this.checks = new ChecksService({
      store,
      workspace: (id) => this.workspaces.workspace(id),
      checks: (repoId) => this.workspaces.settingsFor(repoId).checks,
      env: (ws) => this.terminalEnv(ws),
      changed
    })
    this.autoChecks = new AutoChecks({
      checks: this.checks,
      workspace: (id) => this.workspaces.workspace(id),
      enabled: (repoId) => this.workspaces.settingsFor(repoId).checksAfterTurn,
      // #1: no check run starts after a turn while Foreman quits once the running work ends.
      busy: (workspaceId) => this.sessions.isBusy(workspaceId) || Boolean(this.stopSafely?.isDraining),
      changed
    })
    this.autoStart = new AutoStart({
      session: (id) => this.store.state.sessions.find((s) => s.id === id),
      models: () => modelsFor('claude'),
      checks: (workspaceId) => ({ configured: this.workspaces.settingsFor(this.workspaces.workspace(workspaceId).repoId).checks.length, unapproved: this.checks.consentNeeded(workspaceId).length }),
      // Waits for a run that is already going (checks after each turn), then runs them; a command nobody approved is never run here.
      runChecks: async (workspaceId, wanted) => {
        try {
          const start = await this.checks.startWhenFree(workspaceId, { startedBy: 'auto' }, wanted)
          if (start.kind !== 'started') return { kind: 'unavailable' }
          await start.done
          const failing = this.checks.failing(workspaceId)
          return failing.length ? { kind: 'failed', names: failing.map((r) => r.name) } : { kind: 'passed' }
        } catch {
          return { kind: 'unavailable' }
        }
      },
      readChat: (sessionId) => this.store.readChat(sessionId),
      restore: (sessionId, turnId) => this.sessions.restore(sessionId, turnId),
      setModel: (sessionId, loadout) => this.sessions.updateSession(sessionId, { model: loadout.model, effort: loadout.effort }),
      send: (sessionId, text) => this.sessions.send(sessionId, text),
      notice: (sessionId, text) => this.sessions.notice(sessionId, text),
      t: () => mainT(this.store.state.settings),
      save: () => this.store.save(),
      changed
    })
    // O2: GitHub repos as their linked gh account; GitLab repos with their host's token from the vault.
    this.scm = new ScmRouter({
      repo: (repoId) => this.workspaces.repo(repoId),
      remoteUrl: (repoId) => this.workspaces.remoteUrl(repoId),
      gitlabHosts: () => this.store.state.settings.gitlabHosts ?? [],
      gitlabToken: (h) => this.secrets.appSecret(gitlabTokenKey(h)),
      githubKey,
      githubIdentity: (repoId) => {
        const r = this.integrations.resolve(repoId, 'github')
        return r.state === 'ready' ? `${r.connection.id}:${r.connection.rev}:${this.integrations.githubKey(repoId) ?? ''}` : this.integrations.githubKey(repoId) ?? ''
      }
    })
    this.repoIcons = new RepoIcons({
      repo: (repoId) => this.store.state.repos.find((r) => r.id === repoId),
      changed: () => this.changed(),
      listTree: async (root, ref) => {
        const r = await git(root, ['ls-tree', '-r', '-l', '-z', ref], { allowFail: true, timeoutMs: 30_000 })
        return r.code === 0 ? r.stdout : null
      },
      blob: (root, oid) => gitBlob(root, oid),
      ask: async (prompt) => {
        const { settings } = this.store.state
        // Privacy mode keeps the repository's names and README on this computer, as it does a chat's first message.
        if (settings.privacyMode) return null
        const asker = oneShotAgent()
        const driver = asker && driverFor(asker)
        if (!asker || !driver?.oneShot) return null
        // Run outside the repository: the answer comes from the prompt alone.
        return driver.oneShot(prompt, { cwd: os.tmpdir(), env: this.environment.forAgent(asker), executablePath: executablePathFor(settings, asker) }).catch(() => null)
      },
      remoteAvatar: async (repo) => {
        const target = await this.scm.target(repo.id)
        if (target.kind === 'gitlab') {
          const token = this.secrets.appSecret(gitlabTokenKey(target.host.host))
          return token ? gitlabProjectAvatar(new GitlabApi(target.host, token), target.project) : null
        }
        const url = await this.workspaces.remoteUrl(repo.id)
        const slug = url ? githubSlug(url) : null
        return slug ? githubOrgAvatar(slug, (args) => ghAs(this.integrations.githubKey(repo.id))(repo.rootPath, args, 15_000)) : null
      },
      shrink: host.shrinkImage ? (image, pixels) => host.shrinkImage!(image.bytes, pixels) : undefined
    })
    // G2: a GitLab repository's agents hear about the host, and about glab when it's signed in there.
    this.workspaces.hostContext = (ws) => {
      try {
        const target = this.scm.cachedTarget(ws.repoId)
        return target.kind === 'gitlab' ? gitlabAgentContext(target.host, this.glab.signedIn(target.host.host.replace(/:\d+$/, ''))) : []
      } catch {
        return []
      }
    }
    // PR lookups run as the repo's linked GitHub account (or the GitLab host's token).
    this.prs = new PrCache({
      fetch: (ws) => this.scm.forRepo(ws.repoId).then((provider) => provider.pullRequest(ws)),
      // A cloud workspace's lookups run in its sandbox with the repository's token: their failures pause only those.
      identity: (ws) => `${ws.cloud ? 'cloud:' : ''}${this.scm.identity(ws.repoId)}`,
      ready: () => ghActiveAccountReady(),
      onResult: (ws, result) => this.notePullRequest(ws.id, result)
    })
    this.autoArchive = new AutoArchive({
      workspaces: () => this.store.state.workspaces,
      // Quiet as auto-fix means it, plus checks after a turn still waiting to run and a cloud turn.
      quiet: (ws) =>
        !(
          this.sessions.isBusy(ws.id) ||
          this.cloudTurns?.running(ws.id) ||
          ws.checks?.running ||
          ws.autoChecks?.state === 'running' ||
          ws.autoChecks?.state === 'waiting' ||
          (ws.setupRun && !ws.setupRun.finishedAt)
        ),
      archive: async (id, deleteBranch, reason, stopTabs) => {
        const outcome = await this.stopSafely.archive(id, deleteBranch, { stopTabs }, reason)
        return outcome.ok ? { ok: true } : { ok: false, detail: outcome.detail }
      },
      unchanged: async (ws) => {
        const at = workspaceTarget(ws)
        const { baseRef } = await branchPoint(ws, at)
        const commits = await git(at, ['rev-list', '--count', `${baseRef}..HEAD`], { allowFail: true })
        return commits.code === 0 && Number(commits.stdout.trim()) === 0 && (await workspaceDiffStat(ws)).files === 0
      },
      work: (id) => this.workspaces.archivedWork(id),
      remove: (id) => this.workspaces.deleteArchived(id),
      cleanupDays: () => this.store.state.settings.archiveCleanupDays ?? 0,
      now: () => Date.now(),
      log: (message) => console.warn(message)
    })
    this.git = new GitActions(store, this.workspaces, this.sessions, (url) => host.openExternal(url), this.prs, (ws) => this.scmFor(ws.repoId), (id, number, deleteBranch) =>
      this.autoArchive.now(id, { reason: { kind: 'merged', number }, deleteBranch })
    )
    this.prWatch = new PrWatcher({
      store,
      prs: this.prs,
      hasRemote: (ws) => this.workspaces.repo(ws.repoId).hasOrigin,
      reviews: async (ws, pr) => (await this.scm.forRepo(ws.repoId)).reviewActivity(ws, pr),
      notify: (n) => host.broadcast({ type: 'notify', sessionId: '', ...n }),
      changed,
      ciObserved: (ws, obs) => this.autoFix.observed(ws, obs)
    })
    this.autoFix = new AutoFixService({
      store,
      // Idle: ready, no tab running or queued, no checks or setup running.
      busy: (ws) =>
        ws.state !== 'ready' || this.sessions.isBusy(ws.id) || Boolean(ws.checks?.running) || ws.autoChecks?.state === 'running' || Boolean(ws.setupRun && !ws.setupRun.finishedAt),
      draining: () => Boolean(this.stopSafely?.isDraining),
      current: (ws, sessionId) => {
        const session = this.store.state.sessions.find((s) => s.id === sessionId && s.workspaceId === ws.id && !s.closedAt)
        if (!session) return null
        return {
          sessionId,
          agent: session.agent,
          permissions: permissionNote(session.agent, this.store.state.settings),
          prompt: fixErrorsInstructions(this.workspaces.settingsFor(ws.repoId).prompts.fixErrors)
        }
      },
      prLabel: (ws) => {
        const number = ws.prInfo?.number ?? ws.pullRequest?.number
        if (number === undefined) return undefined
        return ws.pullRequest?.gitlabHost || this.scm.cachedTarget(ws.repoId).kind === 'gitlab' ? `MR !${number}` : `PR #${number}`
      },
      send: (ws, sessionId, failure, options) => this.git.sendCiFix(ws.id, sessionId, failure, options),
      cancelTurn: (turnId) => this.sessions.cancelTurn(turnId),
      turnStatus: (turnId) => this.sessions.turnStatus(turnId),
      localHead: (ws) => gitOut(workspaceTarget(ws), ['rev-parse', 'HEAD']).then((h) => h.trim() || null),
      refresh: (ws) => {
        this.prs.invalidate(ws.id)
        void this.prWatch.poll(ws.id)
      },
      newId: () => randomUUID(),
      changed
    })
    this.autoReview = new AutoReviewService({
      store,
      now: () => Date.now(),
      newId: () => randomUUID(),
      customPrompt: (repo) => this.workspaces.settingsFor(repo.id).prompts.codeReview,
      defaultReviewer: () => defaultReviewer(store.state.settings.reviewModel, { agent: DEFAULT_AGENT, model: DEFAULT_MODEL[DEFAULT_AGENT], fast: false }),
      // Idle as auto-fix means it: ready, no tab running or queued, no checks or setup running.
      busy: (ws) =>
        ws.state !== 'ready' || this.sessions.isBusy(ws.id) || Boolean(ws.checks?.running) || ws.autoChecks?.state === 'running' || Boolean(ws.setupRun && !ws.setupRun.finishedAt),
      draining: () => Boolean(this.stopSafely?.isDraining),
      tree: (ws) => sharedWorkingTree(workspaceTarget(ws)),
      checks: async (ws, tree) => {
        const status = await this.checks.status(ws.id)
        const pending = status.running || ws.autoChecks?.state === 'waiting' || ws.autoChecks?.state === 'running'
        return checksFact(status.configured ? status.rows : [], tree, pending)
      },
      changedFiles: (ws, from, to) => changedFilesBetween(ws, from, to),
      capture: (ws) => workspaceDiffPatch(ws),
      launch: async (ws, worker, review, message) => {
        if (!canReview(staticCapabilities(review.reviewer.agent))) throw new Error('This reviewer can’t be held to read-only')
        const attachments = await Promise.all(message.attachments.map((a) => attachFromData(workspaceTarget(ws, { wake: true }), a.name, Buffer.from(a.content).toString('base64'))))
        const session = await this.sessions.handOff(worker.id, {
          model: review.reviewer,
          text: message.text,
          attachments,
          title: 'Auto review',
          readOnly: true,
          turnId: review.turnId,
          // Before its first message goes: nobody can answer this turn, so its approvals and questions are denied.
          prepare: (target) => {
            target.unattended = { autoReviewId: review.id }
            target.autoReview = { reviewId: review.id }
          }
        })
        return { sessionId: session.id }
      },
      cancelTurn: (turnId) => this.sessions.cancelTurn(turnId),
      turnStatus: (turnId) => this.sessions.turnStatus(turnId),
      answer: async (sessionId, turnId) => turnAnswer(await this.store.readChat(sessionId), turnId),
      send: (sessionId, text) => this.sessions.send(sessionId, text, { mode: 'queue' }),
      changed
    })
    this.baseWatch = new BaseWatcher({
      store,
      enabled: (repoId) => this.workspaces.settingsFor(repoId).warnBaseMoved,
      repo: (repoId) => this.workspaces.repo(repoId),
      githubKey: (repoId) => this.workspaces.accountFor(repoId),
      notify: (n) => host.broadcast({ type: 'notify', sessionId: '', ...n }),
      changed,
      // AI employees' base-moved event triggers look at their repositories' base tips on this cadence.
      afterPoll: () => this.employeeEvents?.pollBases() ?? Promise.resolve()
    })
    this.spotlight = new Spotlight({
      log: (workspaceId, line) => host.broadcast({ type: 'setup-log', workspaceId, chunk: `${line}\n` }),
      changed
    })
    this.models = new ModelCatalogService(store, (agent) => this.agentOptions(agent), changed)
    this.updates = new UpdateCheck({
      currentVersion: () => host.appInfo?.().version,
      enabled: () => store.state.settings.checkForUpdates,
      interval: () => store.state.settings.updateInterval,
      mode: () => store.state.settings.updateMode,
      channel: () => store.state.settings.updateChannel,
      skipped: () => store.state.skippedUpdate,
      setSkipped: (version) => {
        store.state.skippedUpdate = version
        store.save()
      },
      lastRun: () => store.state.lastRunVersion,
      setLastRun: (version) => {
        store.state.lastRunVersion = version
        store.save()
      },
      installer: host.updateInstaller,
      changed
    })
    // G1: an ACP agent's declared session modes (a plan mode lights its Plan chip); per-turn launch files go in Foreman's data folder.
    onAcpModes((agent, modes) => {
      if (this.models.declaredModes(agent, modes)) changed()
    })
    setAgentRuntimeDir(path.join(store.dir, 'agent-runtime'))
    this.ptys = new PtyManager({
      data: (ptyId, data, workspaceId) => {
        this.terminalAgents?.output(ptyId)
        host.broadcast({ type: 'pty-data', ptyId, data, ...(workspaceId ? { workspaceId } : {}) })
      },
      exit: (ptyId, code, workspaceId) => {
        this.terminalAgents?.exited(ptyId, code)
        host.broadcast({ type: 'pty-exit', ptyId, code, ...(workspaceId ? { workspaceId } : {}) })
      },
      state: (ptyId, asleep, reason, workspaceId) => host.broadcast({ type: 'pty-state', ptyId, asleep, ...(reason ? { reason } : {}), ...(workspaceId ? { workspaceId } : {}) })
    }, new CloudPtyBackend({
      // Phase 4: cloud workspaces' terminal tabs, a PTY in the sandbox.
      sandboxes: this.sandboxes,
      workspace: (id) => store.state.workspaces.find((w) => w.id === id),
      t: () => mainT(store.state.settings),
      typeWhenQuiet
    }))
    this.terminalAgents = new TerminalAgents({
      spawn: (workspaceId, cwd, env, cols, rows, launch) => this.ptys.spawn(workspaceId, cwd, env, cols, rows, undefined, false, launch),
      worktree: (workspaceId) => {
        const ws = this.workspaces.workspace(workspaceId)
        const frozen = frozenReason(ws)
        if (frozen) throw new Error(frozen)
        if (ws.state !== 'ready' && ws.state !== 'setup-failed') throw new Error('The workspace is not ready to run an agent')
        return { path: wsPath(ws), repoId: ws.repoId }
      },
      env: (agent, repoId, workspaceId) => this.environment.forCatalogAgent(agent, repoId, this.workspaces.env(this.workspaces.workspace(workspaceId))),
      executablePath: (agent) => executablePathFor(store.state.settings, agent),
      path: () => process.env.PATH ?? process.env.Path ?? '',
      platform: process.platform,
      exists: existsSync
    })
    this.preview = new PreviewServer((workspaceId) => {
      const ws = store.state.workspaces.find((w) => w.id === workspaceId)
      return ws && ws.path && ws.state !== 'archived' && ws.state !== 'history' ? wsPath(ws) : undefined
    })
    this.terminals = new TerminalRestore(path.join(store.dir, 'terminals.json'), () => store.state.settings.restoreTerminals !== false)
    this.terminals.load()
    setScriptShell(store.state.settings.scriptShell)
    this.stopSafely = new StopSafely({
      store,
      sessions: this.sessions,
      workspaces: this.workspaces,
      terminals: () => this.ptys.list(),
      stopChecks: (id) => this.checks.cancel(id),
      killTerminals: (id) => this.ptys.killWorkspace(id),
      forgetTerminals: (id) => {
        this.terminals.forget(id)
        // G3 · #19: its previews' host stops answering.
        this.preview.forget(id)
      },
      // G3 · #1: the archive dialog follows each step as it goes.
      archiveProgress: (workspaceId, progress) => host.broadcast({ type: 'archive-progress', workspaceId, progress }),
      stopSpotlight: async (id) => {
        const repo = this.workspaces.repo(this.workspaces.workspace(id).repoId)
        if (this.spotlight.isActive(id)) await this.spotlight.stop(repo)
      },
      disposeSessions: (id, root) => this.sessions.disposeWorkspaceSessions(id, root),
      agentHost: this.agentHost,
      quit: () => host.quit?.(),
      // Checks held back while waiting to quit get their turn again.
      resumed: () => {
        for (const w of store.state.workspaces) this.autoChecks.settled(w.id)
      },
      changed
    })
    this.attention = new AttentionService({
      db: store.db,
      state: () => ({
        repos: store.state.repos,
        workspaces: store.state.workspaces,
        sessions: store.state.sessions,
        stopRecord: this.stopSafely?.record(),
        // Which workspaces are a project's: their rows are the channel's (listsWorkspace), as in the sidebar.
        projects: this.projects.listed(),
        employeeWork: this.employeeWork.views()
      }),
      approvals: () => this.sessions.pendingApprovals(),
      now: () => Date.now(),
      newId: () => randomUUID(),
      show: (view) => {
        // The same count as Home's "need you" (Windows has no numeric dock badge; the tray says it there).
        host.setBadge(store.state.settings.dockBadge ? view.count : 0)
        host.showAttention?.(view)
        this.attentionView = view
        this.remoteHost?.summaryChanged()
        this.remote?.localChanged()
      },
      // The badge and tray also follow settings (dock badge, tray icon, language), replaced as a whole on each change.
      showContext: () => store.state.settings,
      logChanged: () => host.broadcast({ type: 'attention-history', ...this.attention.history() }),
      // docs/ai-employees.md §15: what projects wait on the person for counts with the tray and dock, and each new one
      // is told as a workspace that needs you is.
      projects: () => this.projectAlerts(),
      projectAlert: (alert) => this.projectAlert(alert)
    })
    this.prPoll = new PrPoller({
      // Slack rules' repositories, then AI employees' pull-request event triggers' (each repository at most every 2 minutes).
      afterPoll: async () => {
        await this.pollSlackRepositories()
        await this.employeeEvents?.pollPullRequests().catch((err: unknown) => console.error('Employee events (pull requests):', err))
      },
      workspaces: () => store.state.workspaces,
      prs: this.prs,
      hasRemote: (ws) => {
        try {
          return this.workspaces.repo(ws.repoId).hasOrigin
        } catch {
          return false
        }
      }
    })
  }

  /**
   * Windows (O4): the shell a terminal tab starts, from Settings → Advanced → Terminal or the tab's own pick.
   * One that isn't found falls back to Automatic, and the tab's first line says why.
   */
  private terminalShell(cwd: string, requested?: string): (ShellLaunch & { notice?: string }) | undefined {
    if (!isWindows) return undefined
    const { settings } = this.store.state
    const choice = isShellChoice(requested) ? requested : settings.terminalShell
    const launch = resolveShell(choice, detectShells(realProbe(), settings.terminalShellCustom), cwd, process.env.SystemRoot)
    if (!launch.fallback) return launch
    const t = mainT(settings)
    const wanted = t(`terminal.shell.name.${launch.fallback.wanted}`)
    const used = launch.fallback.used ? t(`terminal.shell.name.${launch.fallback.used}`) : t('terminal.shell.name.powershell')
    return { ...launch, notice: t('terminal.shell.fellBack', { wanted, used }) }
  }

  /** O9: the commands a workspace's repository offers, approval checked again now (the repo's file may have changed). */
  private savedCommand(ws: Workspace, id: string): SavedCommand {
    const repo = this.workspaces.repo(ws.repoId)
    const command = findCommand(this.store.state.settings.savedCommands ?? [], repoCommands(this.store.state, repo), repo.id, id)
    if (!command) throw new Error('That command isn’t saved for this repository any more')
    return command
  }

  /**
   * O9: a saved command's tab: the user's shell (Settings → Advanced → Terminal on Windows, the login shell elsewhere) in the
   * workspace with its script environment, the banner above it, and the command typed in once it's up.
   */
  private savedCommandShell(ws: Workspace, id: string): { cwd: string; shell: ShellLaunch & { notice?: string; input?: string } } {
    const repo = this.workspaces.repo(ws.repoId)
    const command = runnableCommand(this.store.state.settings.savedCommands ?? [], repoCommands(this.store.state, repo), repo.id, id)
    const t = mainT(this.store.state.settings)
    const launch = commandLaunch(command, { name: ws.name, path: wsPath(ws) }, t)
    const shell = this.terminalShell(launch.cwd) ?? interactiveShell()
    // A shell that fell back (O4) says so first, then the command's banner.
    const notice = 'notice' in shell && shell.notice ? `${shell.notice}\r\n${launch.notice}` : launch.notice
    // G4: with the shell's status marker on the last line, so the tab can show ✓/✗.
    return { cwd: launch.cwd, shell: { ...shell, notice, input: commandInputWithStatus(command.command, statusShell(shell.file)) } }
  }

  /** A workspace whose terminals can be saved or restored: known and not archived. */
  private terminalWorkspace(workspaceId: string): Workspace | undefined {
    return this.store.state.workspaces.find((w) => w.id === workspaceId && w.state !== 'archived')
  }

  /** O2: a repository's provider, and what the Git panel says about its host (GitLab, or a GitLab-looking host not set up). */
  private async scmFor(repoId: string): Promise<{ provider: ScmProvider; info?: GitStatus['scm'] }> {
    const provider = await this.scm.forRepo(repoId)
    if (provider.kind === 'gitlab' && provider.host) {
      return { provider, info: { kind: 'gitlab', host: provider.host.host, tokenSaved: Boolean(this.secrets.appSecret(gitlabTokenKey(provider.host.host))) } }
    }
    const hint = looksLikeGitlab(await this.workspaces.remoteUrl(repoId).catch(() => null), this.store.state.settings.gitlabHosts ?? [])
    return { provider, info: hint ? { kind: 'unknown-gitlab', host: hint } : undefined }
  }

  /** O2: the API for a GitLab host Foreman knows (gitlab.com or one added in Settings), with its saved token. */
  private gitlabApi(hostOrUrl: string, token?: string): GitlabApi {
    const want = normalizeGitlabHost(hostOrUrl)
    const known = gitlabHosts(this.store.state.settings.gitlabHosts ?? []).find((h) => h.host === want.host)
    if (!known && token === undefined) throw new Error(`${want.host} isn’t set up in Foreman. Add it in Settings → Git → Accounts.`)
    return new GitlabApi(known ?? want, token ?? this.secrets.appSecret(gitlabTokenKey(want.host)))
  }

  /** O2: an issue, PR or MR link, read through the right host. */
  private resolveLink(repoId: string, url: string) {
    const link = findScmLink(url)
    if (link?.gitlabHost) {
      const api = this.gitlabApi(link.gitlabHost)
      // G2: a link into a GitLab under a relative URL root carries the root in its path.
      return resolveGitlabLink(this.workspaces.repo(repoId).rootPath, { ...link, repo: projectOnHost(link.repo, api.host) }, api)
    }
    return resolveGithubLink(this.workspaces.repo(repoId).rootPath, url, ghAs(this.workspaces.accountFor(repoId)))
  }

  /** O2: Settings → Git → Accounts' rows: gitlab.com, then each added host, and the repositories on each. */
  /** H10: the background service as Settings → Advanced shows it; null without one (the demo). */
  private async backgroundServiceView(): Promise<{ installed: boolean; current: boolean; startedByService: boolean; busy: boolean; rolledBack?: { from: string; to: string; error?: string } } | null> {
    const control = this.serviceControl
    if (!control) return null
    const state = await control.status().catch(() => null)
    if (!state) return null
    const last = control.lastUpdate()
    return {
      installed: state.installed,
      current: state.current,
      startedByService: control.startedByService,
      busy: control.busy(),
      ...(last?.outcome === 'rolled-back' ? { rolledBack: { from: last.from, to: last.to, ...(last.error ? { error: last.error } : {}) } } : {})
    }
  }

  private async gitlabHostRows(): Promise<GitlabHostRow[]> {
    const configured = this.store.state.settings.gitlabHosts ?? []
    const urls = await Promise.all(this.store.state.repos.map(async (r) => ({ name: r.name, url: await this.workspaces.remoteUrl(r.id).catch(() => null) })))
    return gitlabHosts(configured).map((h, i) => ({
      host: h.host,
      url: h.url,
      selfManaged: i > 0,
      tokenSaved: Boolean(this.secrets.appSecret(gitlabTokenKey(h.host))),
      repos: urls.filter((r) => { const t = scmForRemote(r.url, configured); return t.kind === 'gitlab' && t.host.host === h.host }).map((r) => r.name)
    }))
  }

  /** O2: test a token against its host, and only then save it (adding a self-managed host to Settings). */
  private async saveGitlabToken(url: string, token: string): Promise<GitlabConnection> {
    const { host, result } = await probeGitlab(normalizeGitlabHost(url), token.trim())
    if (!result.ok) return result
    this.secrets.setAppSecret(gitlabTokenKey(host.host), token.trim())
    const configured = this.store.state.settings.gitlabHosts ?? []
    const known = gitlabHosts(configured).find((h) => h.host === host.host)
    // G2: a host saved again under another relative URL root replaces its entry (one GitLab per host).
    if (!known || (known.url !== host.url && host.host !== 'gitlab.com')) {
      const others = configured.filter((entry) => { try { return normalizeGitlabHost(entry).host !== host.host } catch { return true } })
      this.store.state.settings.gitlabHosts = [...others, host.url]
      this.store.save()
      this.broadcastState()
    }
    this.scm.forget()
    this.prs.resume()
    return result
  }

  /** Remember the PR a lookup found (or that there is none) so Home rows can say "PR #42". */
  private notePullRequest(workspaceId: string, result: PrResult): void {
    const ws = this.store.state.workspaces.find((w) => w.id === workspaceId)
    if (!ws) return
    // Slack rules see every answered lookup (they keep their own baselines).
    if (this.slack.hasRules() && (result.kind === 'ok' || result.kind === 'no-pr')) {
      void this.slack.prObserved(ws, result.kind === 'ok' ? result.pr : null, result.kind === 'ok' ? result.headRefOid : undefined, !ws.prInfo && !ws.pullRequest && Date.parse(ws.createdAt) >= this.startedAt).catch(() => undefined)
    }
    // A project's workspace: its publisher follows the pull request it opened (shared/prFollow.ts).
    this.projects?.prObserved(ws.id, result)
    // #21: also the checks, review and conflicts the board's Ready to merge reads, with when; a failed read marks them unknown.
    const next = nextPrInfo(ws.prInfo, result, Date.now())
    if (next === ws.prInfo) return
    const merged = mergedNow(ws.prInfo?.state, next?.state)
    if (next) ws.prInfo = next
    else delete ws.prInfo
    this.store.save()
    this.broadcastState()
    // Archive on merge: merged here, on GitHub or on GitLab, it's archived once nothing runs in it.
    const settings = this.workspaces.settingsFor(ws.repoId)
    if (merged && next && ws.state === 'ready' && settings.archiveOnMerge) {
      this.autoArchive.request(ws.id, { reason: { kind: 'merged', number: next.number }, deleteBranch: settings.deleteBranchOnArchive })
    }
  }

  /**
   * A repository's open and recently merged pull requests for AI employees' event triggers: read in its own folder (never
   * a workspace's, so never a sandbox) as its account, behind the PR cache's pause for that account.
   */
  private async repoPullRequests(repoId: string): Promise<PrListResult> {
    const repo = this.workspaces.repo(repoId)
    if (!repo.hasOrigin) return { kind: 'unavailable', message: `${repo.name} has no remote to read pull requests from.` }
    return this.prs.list(this.scm.identity(repoId), async () => (await this.scm.forRepo(repoId)).listPullRequests(repo.rootPath))
  }

  /** A repository's base branch and its tip: on its remote (ls-remote, which changes nothing here), else here. */
  private async repoBaseTip(repoId: string): Promise<{ branch: string; sha: string } | undefined> {
    const repo = this.workspaces.repo(repoId)
    const branch = repo.defaultBranch || 'main'
    if (!repo.hasOrigin) {
      const sha = await revParse(repo.rootPath, `refs/heads/${branch}`)
      return sha ? { branch, sha } : undefined
    }
    const out = await git(repo.rootPath, ['ls-remote', '--heads', repo.remote || 'origin', `refs/heads/${branch}`], { allowFail: true, timeoutMs: 60_000, env: await remoteGitEnv(this.workspaces.accountFor(repoId)) })
    const sha = out.code === 0 ? out.stdout.trim().split(/\s+/)[0] : ''
    return sha ? { branch, sha } : undefined
  }

  /** Rules watch a repository's PRs even when no workspace or CI/review watch is open. */
  private async pollSlackRepositories(): Promise<void> {
    if (!this.slack.hasRules()) return
    for (const repo of this.store.state.repos) {
      const slack = this.integrations.resolve(repo.id, 'slack')
      if (slack.state !== 'ready' || repo.integrations?.rules === 'off') continue
      if (!this.integrations.state().rules.some((r) => r.enabled && r.connectionId === slack.connection.id && (r.repos === 'all' || r.repos.includes(repo.id)) && !r.event.startsWith('agent-'))) continue
      try {
        const target = await this.scm.target(repo.id)
        if (target.kind !== 'github') continue
        const slug = githubSlug(await this.workspaces.remoteUrl(repo.id) ?? '')
        if (!slug) continue
        const account = this.workspaces.accountFor(repo.id)
        const login = await githubLogin(account)
        if (!login) continue
        const identity = this.scm.identity(repo.id)
        const raw = await ghAs(account)(repo.rootPath, ['pr', 'list', '--repo', slug, '--author', login, '--state', 'open', '--limit', '50', '--json', 'number'])
        const listed = JSON.parse(raw) as { number: number }[]
        const numbers = new Set([...listed.map((p) => p.number), ...this.slack.trackedPrs(repo.id)])
        const initialized = this.slackRepoBaselines.has(repo.id)
        const provider = await this.scm.forRepo(repo.id)
        for (const number of numbers) {
          const ws = { id: '', repoId: repo.id, name: repo.name, path: repo.rootPath, branch: '', pullRequest: { repo: slug, number } } as Workspace
          const result = await provider.pullRequest(ws)
          if (this.scm.identity(repo.id) !== identity) break
          if (result.kind === 'ok') await this.slack.prObserved(ws, result.pr, result.headRefOid, initialized)
        }
        this.slackRepoBaselines.add(repo.id)
      } catch {
        // Offline or signed out: leave the baseline unchanged and try on the next poll.
      }
    }
  }

  /** Environment and binary for talking to an agent outside a chat. */
  private agentOptions(agent: AgentKind) {
    return { cwd: os.homedir(), env: this.environment.forAgent(agent), executablePath: executablePathFor(this.store.state.settings, agent) }
  }

  private keepAwake = new KeepAwake(
    (on) => this.host.keepAwake(on),
    () => this.host.power?.() ?? { onBattery: null, thermal: null }
  )
  // Re-checks power every minute while keep-awake is on (O17).
  private powerTimer: ReturnType<typeof setInterval> | null = null
  // Workspace id → the first message to send once it's ready.
  private firstMessages = new Map<string, FirstMessage>()
  // Clones running now, by the dialog's id, so Stop can end one.
  private clones = new Map<string, AbortController>()
  // A flow's script step running in a workspace, so Stop can cancel it.
  private flowCommands = new Map<string, { script: RunningScript; cancelled: boolean }>()
  // Pasted files waiting for a workspace that is still being made (the new-workspace dialog).
  private stagingDir = path.join(os.tmpdir(), STAGED_DIR)
  // O21: folders named on a launch's command line that the window hasn't asked for yet.
  private launchFolders: string[] = []

  /** Folders from a launch's command line (dropped on the app's icon): held for the window, which is told. Adds nothing. */
  addLaunchFolders(paths: string[]): void {
    const fresh = paths.filter((p) => !this.launchFolders.includes(p))
    if (!fresh.length) return
    this.launchFolders.push(...fresh)
    this.host.broadcast({ type: 'launch-folders' })
  }

  /**
   * Send a first message, telling the chat which template it came from (so the answer can offer its follow-up).
   * Imported issue/PR text goes as a file next to the message, never into its instructions.
   */
  private sendTemplated(message: FirstMessage) {
    const { sessionId, text, templateId, intake, files, origin, cap } = message
    const options = { ...(templateId ? { templateId } : {}), ...(origin ? { origin } : {}), ...(cap ? { cap } : {}) }
    if (!intake && !files?.length) return Object.keys(options).length ? this.sessions.send(sessionId, text, options) : this.sessions.send(sessionId, text)
    return this.attachFirst(sessionId, intake, files).then(async (attachments) => {
      const sent = await this.sessions.send(sessionId, text, { ...options, attachments })
      this.dropStaged(files)
      return sent
    })
  }

  private async attachFirst(sessionId: string, intake?: IntakeFile, files: string[] = []) {
    const session = this.store.state.sessions.find((s) => s.id === sessionId)
    const ws = session && this.store.state.workspaces.find((w) => w.id === session.workspaceId)
    if (!ws) return []
    // A cloud workspace's go into its sandbox (the message wakes it anyway).
    const at = workspaceTarget(ws, { wake: true })
    const attachments = intake ? [await attachFromData(at, intake.name, Buffer.from(intake.content, 'utf8').toString('base64'))] : []
    for (const file of files) {
      // A file moved or deleted since it was chosen is left out rather than holding up the message.
      const added = await attachFromPath(at, file).catch(() => null)
      if (added) attachments.push(added)
    }
    return attachments
  }

  /** Staged copies are removed once they are in the workspace; files chosen from disk are the user's and stay. */
  private dropStaged(files: string[] = []): void {
    for (const file of files) {
      const dir = path.dirname(file)
      if (path.dirname(dir) === this.stagingDir) void rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /**
   * The factory's part of the command line's host, for `foreman factory` and the Factory screen alike. The demo has no
   * runners to set up and nothing to publish with, so neither can reach WSL, gh or GitHub from it.
   */
  factoryHostParts(): FactoryHostParts {
    return {
      factory: this.factory,
      factorySandbox: this.factorySandbox,
      factoryRunners: this.demoMode ? undefined : this.factoryRunners,
      factoryKey: this.factoryKey,
      factoryPublishing: this.demoMode ? undefined : this.factoryPublishing,
      factoryAdopt: this.demoMode ? undefined : this.factoryAdopt,
      factoryGitDir: this.factoryGitDir
    }
  }

  private sendFirstMessages(): void {
    // #1: a new workspace's first message waits while Foreman quits once the running turns finish.
    if (this.stopSafely?.isDraining) return
    for (const [workspaceId, message] of this.firstMessages) {
      const ws = this.store.state.workspaces.find((w) => w.id === workspaceId)
      if (!ws || ws.state === 'error' || ws.state === 'archived') this.firstMessages.delete(workspaceId)
      else if (ws.state === 'ready') {
        this.firstMessages.delete(workspaceId)
        void this.sendTemplated(message).catch(() => undefined)
      } else if (ws.state === 'setup-failed') {
        // Setup failed: keep the message, unsent, until the user says to start anyway.
        this.firstMessages.delete(workspaceId)
        ws.heldMessage = { ...message, at: new Date().toISOString() }
        this.store.save()
      }
    }
    for (const ws of this.store.state.workspaces) {
      if (!ws.heldMessage) continue
      if (ws.state === 'ready') {
        // Setup passed on a re-run: the held message goes out as first intended.
        const held = ws.heldMessage
        delete ws.heldMessage
        this.store.save()
        void this.sendTemplated(held).catch(() => undefined)
      } else if (ws.state === 'error' || ws.state === 'archived') {
        delete ws.heldMessage
        this.store.save()
      }
    }
  }

  /**
   * docs/agent-access.md §4, "Revoking": what an outside sign-in's tree was waiting to start goes, wherever its cap names
   * that sign-in: messages queued in any chat, a new workspace's first message still waiting for setup, and one held back
   * by a failed setup. Running turns finish under their cap; what it already wrote stays.
   */
  /** #3: an answer goes into the history (a cancelled request never comes this way), then to the turn waiting for it. */
  private answerApproval(id: string, response: ApprovalResponse, where: ApprovalVia, by?: string): Promise<void> {
    const request = this.sessions.pendingApprovals().find((a) => a.id === id)
    const workspaceId = request && this.store.state.sessions.find((s) => s.id === request.sessionId)?.workspaceId
    if (request && workspaceId) this.attention.record(approvalDraft(request, response, workspaceId, where, by))
    return this.sessions.respondApproval(id, response)
  }

  /**
   * An outside agent answering its own worker's question (src/main/agentAccess/tools.ts, which has checked that it may):
   * recorded as answered by that agent, by name. Not on the Api, so no other caller can claim to be one.
   */
  answerAsOutside(id: string, response: ApprovalResponse, name: string): Promise<void> {
    return this.answerApproval(id, response, 'outside', name.slice(0, 50))
  }

  agentGrantRevoked(grantId: string): void {
    this.sessions.dropQueuedFromGrant(grantId)
    this.limitResume.dropFromGrant(grantId)
    for (const [workspaceId, message] of this.firstMessages) if (message.cap?.grantId === grantId) this.firstMessages.delete(workspaceId)
    let held = false
    for (const ws of this.store.state.workspaces) {
      if (ws.heldMessage?.cap?.grantId !== grantId) continue
      delete ws.heldMessage
      held = true
    }
    if (held) this.changed()
  }

  /**
   * "Start anyway": send the message held back by a failed setup, with the cap it was held with. `cap`: asked for from a
   * capped turn (`foreman new --start-anyway`), which lowers it (docs/agent-access.md §4).
   */
  async startHeldMessage(workspaceId: string, cap?: TurnCap): Promise<void> {
    const ws = this.workspaces.workspace(workspaceId)
    const held = ws.heldMessage
    if (!held) return
    delete ws.heldMessage
    this.changed()
    try {
      const carried = lowerCap(held.cap, cap)
      await this.sendTemplated({ ...held, ...(carried ? { cap: carried } : {}) })
    } catch (err) {
      ws.heldMessage = held
      this.changed()
      throw err
    }
  }

  /** Why a workspace can't be bundled or frozen right now, or null. */
  private busyReason(id: string): string | null {
    if (this.sessions.isRunning(id) || this.store.state.sessions.some((s) => s.workspaceId === id && (s.status !== 'idle' || s.queue.length))) return 'a tab is working'
    if (this.checks.isRunning(id)) return 'checks are running'
    if (this.ptys.hasScripts(id)) return 'a run script is running'
    return null
  }

  // ---- hand off to another computer (P-4) ----

  private transferLocal(): TransferLocal {
    const { store } = this
    return {
      workspace: (id) => this.workspaces.workspace(id),
      setTransfer: (id, transfer) => {
        const ws = this.workspaces.workspace(id)
        if (transfer) ws.transfer = transfer
        else delete ws.transfer
        store.save()
      },
      evidence: async (id) => {
        const repo = this.workspaces.repo(this.workspaces.workspace(id).repoId)
        return { name: repo.name, defaultBranch: repo.defaultBranch, ...(await repoEvidence(repo.rootPath, repo.remote || 'origin')) }
      },
      // A chat of an agent whose conversation travels with the workspace (its transcript is mirrored) needs that agent signed in on the other computer.
      hasClaude: (id) => store.state.sessions.some((s) => s.workspaceId === id && mirroredAgents().includes(s.agent)),
      busy: (id) => this.busyReason(id),
      exportBackup: async (id, passphrase, outPath) => {
        await this.portability.exportWorkspace(id, { mode: 'backup', passphrase, includeWorktree: true, outPath })
      },
      findRepo: async (evidence) => store.state.repos.find((r) => repoReasons(evidence, r).length > 0)?.id,
      validate: async (hasClaude) => {
        const problems: string[] = []
        const version = /(\d+)\.(\d+)/.exec((await git(os.homedir(), ['--version'], { allowFail: true }).catch(() => ({ stdout: '' }))).stdout)
        if (!version || Number(version[1]) < 2 || (Number(version[1]) === 2 && Number(version[2]) < 30)) problems.push('git 2.30 or newer is needed on this computer.')
        if (hasClaude) {
          // The mirrored agent's own name, short ("Claude" for Claude Code).
          for (const agent of mirroredAgents()) {
            const status = await driverFor(agent).status(this.environment.forAgent(agent), executablePathFor(store.state.settings, agent)).catch(() => null)
            if (!status?.ready) problems.push(`${AGENTS[agent].label.split(' ')[0]} isn’t signed in on this computer, and this workspace has ${AGENTS[agent].label.split(' ')[0]} chats.`)
          }
        }
        return problems
      },
      stage: async (file, passphrase) => {
        const staged = await this.portability.stage(file, passphrase)
        if (staged.kind !== 'staged') throw new Error('The file could not be opened.')
        const { preview } = staged
        const repo = preview.suggested[0]
        try {
          if (!repo) throw new Error(`No repository here matches “${preview.repo.name}”.`)
          // Claude chats resume natively where the file carries the whole transcript; the rest continue fresh.
          const tabs = Object.fromEntries(preview.tabs.map((t) => [t.sessionId, t.nativeResume ? ('native' as const) : ('fresh' as const)]))
          const ws = await this.portability.importStaged(preview.stageId, { repoId: repo.repoId, tabs })
          return { workspaceId: ws.id }
        } catch (err) {
          await this.portability.discard(preview.stageId).catch(() => undefined)
          throw err
        }
      },
      activate: async (id) => {
        await this.portability.activate(id)
        await this.portability.restored(id)
      },
      discard: async (id) => {
        const ws = this.workspaces.workspace(id)
        // Only ever a copy that arrived by hand-off and was never activated.
        if (ws.transfer?.state !== 'staged' || ws.state !== 'history') throw new Error('Only a staged hand-off can be discarded.')
        for (const s of store.state.sessions.filter((x) => x.workspaceId === id)) store.deleteChat(s.id)
        store.state.workspaces = store.state.workspaces.filter((w) => w.id !== id)
        store.state.sessions = store.state.sessions.filter((s) => s.workspaceId !== id)
        store.state.comments = store.state.comments.filter((c) => c.workspaceId !== id)
        await rm(this.portability.importedDir(id), { recursive: true, force: true })
        this.changed()
      },
      notice: async (id, text) => {
        for (const s of store.state.sessions.filter((x) => x.workspaceId === id && !x.closedAt)) {
          const item = { kind: 'notice' as const, id: `handoff:${randomUUID()}`, level: 'info' as const, text }
          await store.appendChat(s.id, item)
          this.host.broadcast({ type: 'chat-item', sessionId: s.id, item })
        }
      }
    }
  }

  /** Listen for hand-offs and other computers, or not, as the settings say; always while a pairing code is showing. */
  async applyDeviceListening(): Promise<void> {
    const { acceptHandOffs, allowRemoteControl, devicePort } = this.store.state.settings
    const wanted = acceptHandOffs || allowRemoteControl
    if (wanted || this.devices.pairingHost()) {
      try {
        await this.net.listen(devicePort)
      } catch (err) {
        if (wanted) throw new Error(`Couldn’t listen on port ${devicePort}: ${err instanceof Error ? err.message : String(err)}`)
        throw err
      }
    } else await this.net.close()
  }

  private devicesInfo(): DevicesInfo {
    const { settings } = this.store.state
    return { ...this.devices.info(settings.acceptHandOffs, settings.devicePort), remoteControl: settings.allowRemoteControl === true, remoteControlAsk: settings.remoteControlAsk !== false }
  }

  /** How many workspaces work and need someone here, as the computer chip on another computer shows it. */
  private localSummary(): { running: number; needsYou: number } {
    const view = this.attentionView ?? this.attention.view()
    return { running: view.working.length, needsYou: view.count }
  }

  /** A computer was paired or unpaired: link it, and close what an unpaired one still had open. */
  private pairedChanged(): void {
    this.remote?.sync()
    this.remoteHost?.refresh((id) => Boolean(this.devices.find(id)))
  }

  /** Start the background links to paired computers (after launch; never in tests or screenshot runs). */
  /** At launch: look for an icon for each repository added before Foreman picked them, or whose look was cut short. */
  findMissingRepoIcons(): void {
    for (const repo of this.store.state.repos) if (!repo.icon && !repo.iconChecked) void this.repoIcons.pick(repo.id)
  }

  startComputers(): void {
    this.remote.sync()
  }

  // ---- scheduled templates (R-5) ----

  /** What a schedule's fingerprint covers, as it stands now: a flow schedule's is its flow run's approval. */
  private scheduleInputs(schedule: Pick<Schedule, 'templateId' | 'templateName' | 'flow' | 'repoId'>): FingerprintInputs | { error: string } {
    const repo = this.store.state.repos.find((r) => r.id === schedule.repoId)
    if (!repo) return { error: 'the repository was removed' }
    if (schedule.flow) {
      if (!this.store.state.settings.flows) return { error: 'Flows are off; turn them on in Settings → Advanced → Experimental' }
      const prepared = this.prepareFlow(schedule.flow.flowId, repo.id)
      if ('error' in prepared) return { error: `the flow “${schedule.flow.flowName}”: ${prepared.error.replace(/\.$/, '')}` }
      return { templateBody: '', ...this.repoApprovalParts(repo), flow: prepared.fingerprint }
    }
    const template = this.workspaces.template(schedule.templateId)
    if (!template) return { error: `the template “${schedule.templateName}” no longer exists` }
    return { templateBody: template.body, templateRev: template.rev, ...this.repoApprovalParts(repo) }
  }

  /** What an unattended run's approval covers in the repository: its setup script, checks, MCP servers and integrations. */
  private repoApprovalParts(repo: Repo): Pick<FingerprintInputs, 'setupScript' | 'checks' | 'mcp'> {
    const settings = this.workspaces.settingsFor(repo.id)
    const layer = readSharedLayer(repo.rootPath)
    return {
      setupScript: settings.setupScript,
      checks: settings.checks.map((c) => ({ name: c.name, command: c.command })),
      mcp: [
        ...(layer.mcp ?? []).map((server) => mcpFingerprint(server, scriptFiles(server, repo.rootPath))),
        // Integrations: the Linear account and access a run's agent would get. Changing either pauses the schedule.
        ...this.integrationFingerprint(repo.id)
      ]
    }
  }

  /** The accounts a run's agent gets from Integrations, in words ("linear: Work (read)"), as an approval shows them. */
  private integrationLines(repoId: string): string[] {
    const own = this.integrations.repoChoices(repoId)?.allowOwnMcp
    return [
      ...(['github', 'linear', 'slack', 'langfuse'] as const).flatMap((service) => {
        const r = this.integrations.resolve(repoId, service)
        if (r.state === 'broken') return [`${service}: unavailable`]
        if (r.state !== 'ready') return []
        return [`${service}: ${r.connection.name}${service === 'linear' || service === 'langfuse' ? ` (${r.connection.agentAccess})` : ''}`]
      }),
      ...(own?.length ? [`your own ${[...own].sort().join(', ')} servers stay on`] : [])
    ]
  }

  /** What agents in a repository get from Integrations, for schedule fingerprints ([] when nothing, so older schedules stay approved). */
  private integrationFingerprint(repoId: string): string[] {
    return this.integrations.fingerprints(repoId)
  }

  /** What a workspace's lineage is read from: the store's records, its flow runs and the templates' names. */
  private lineageSources(): LineageSources {
    const state = this.store.state
    return {
      workspaces: state.workspaces,
      sessions: state.sessions,
      readChat: (id) => this.store.readChat(id),
      flowRuns: state.flowRuns ?? [],
      templateNames: Object.fromEntries(state.settings.promptTemplates.map((t) => [t.id, t.name])),
      // An AI employee's handed-off task: the chat it was handed off from (docs/ai-employees.md §7).
      employeeParent: (taskId) => this.employeeWork.delegatedFrom(taskId)
    }
  }

  /** Flows are an experiment (Settings → Advanced → Experimental → Flows): while it is off, every flow method refuses. */
  private flowsOn(): void {
    if (!this.store.state.settings.flows) throw new Error('Flows are off; turn them on in Settings → Advanced → Experimental.')
  }

  private listFlows(repoId?: string): FlowListing[] {
    this.flowsOn()
    if (repoId) this.workspaces.repo(repoId)
    const t = mainT(this.store.state.settings)
    // Each flow's personas resolved where it runs: one that isn't there is a problem on the flow.
    return listFlows(this.store.state.repos, this.store.state.personalFlows ?? [], t, repoId, this.personaListings(repoId))
  }

  private personaListings(repoId?: string): PersonaListing[] {
    return listPersonas(this.store.state.repos, this.store.state.personalPersonas ?? [], mainT(this.store.state.settings), repoId)
  }

  /** Personas (who a flow's step is) from every source, and the MCP servers the repositories propose, which a persona may keep fewer of. */
  private listPersonas(repoId?: string): PersonaList {
    this.flowsOn()
    if (repoId) this.workspaces.repo(repoId)
    const repos = this.store.state.repos.filter((r) => !repoId || r.id === repoId)
    const mcpServers = [...new Set(repos.flatMap((r) => (readSharedLayer(r.rootPath).mcp ?? []).map((server) => server.name)))].sort()
    return { personas: this.personaListings(repoId), mcpServers }
  }

  /** A personal persona saved as written, once it reads; its problems otherwise, with nothing saved. */
  private savePersonalPersona(input: { id?: string; markdown: string }): { persona: PersonaListing } | { problems: string[] } {
    this.flowsOn()
    if (typeof input?.markdown !== 'string') throw new Error('A persona needs its markdown document.')
    const t = mainT(this.store.state.settings)
    if (Buffer.byteLength(input.markdown, 'utf8') > MAX_PERSONA_BYTES) return { problems: [t('flows.problem.tooLarge', { kb: Math.round(MAX_PERSONA_BYTES / 1024) })] }
    const parsed = parsePersona(input.markdown, 'personal', t)
    if ('problems' in parsed) return { problems: parsed.problems }
    const personas = (this.store.state.personalPersonas ??= [])
    let persona = input.id ? personas.find((p) => p.id === input.id) : undefined
    if (input.id && !persona) throw new Error('That persona isn’t saved any more.')
    const name = parsed.persona.name.toLowerCase()
    const clash = personas.find((p) => p !== persona && personalPersonaListing(p, t).persona?.name.toLowerCase() === name)
    if (clash) return { problems: [t('personas.problem.duplicate', { name: parsed.persona.name })] }
    if (!persona && personas.length >= MAX_PERSONAL_PERSONAS) return { problems: [t('personas.problem.tooMany', { max: MAX_PERSONAL_PERSONAS })] }
    const now = new Date().toISOString()
    if (persona) Object.assign(persona, { markdown: input.markdown, updatedAt: now })
    else personas.push((persona = { id: `persona-${randomUUID()}`, markdown: input.markdown, createdAt: now, updatedAt: now }))
    this.store.save()
    return { persona: personalPersonaListing(persona, t) }
  }

  private deletePersonalPersona(id: string): void {
    this.flowsOn()
    const personas = this.store.state.personalPersonas ?? []
    if (!personas.some((p) => p.id === id)) return
    this.store.state.personalPersonas = personas.filter((p) => p.id !== id)
    this.store.save()
  }

  /** A personal flow saved as written, once it parses; its problems otherwise, with nothing saved. */
  private savePersonalFlow(input: { id?: string; toml: string }): { flow: FlowListing } | { problems: string[] } {
    this.flowsOn()
    if (typeof input?.toml !== 'string') throw new Error('A flow needs its TOML document.')
    const t = mainT(this.store.state.settings)
    if (Buffer.byteLength(input.toml, 'utf8') > MAX_FLOW_BYTES) return { problems: [t('flows.problem.tooLarge', { kb: Math.round(MAX_FLOW_BYTES / 1024) })] }
    const parsed = parseFlow(input.toml, 'personal', t)
    if ('problems' in parsed) return { problems: parsed.problems }
    const flows = (this.store.state.personalFlows ??= [])
    const now = new Date().toISOString()
    let flow = input.id ? flows.find((f) => f.id === input.id) : undefined
    if (input.id && !flow) throw new Error('That flow isn’t saved any more.')
    if (!flow && flows.length >= MAX_PERSONAL_FLOWS) return { problems: [t('flows.problem.tooMany', { max: MAX_PERSONAL_FLOWS })] }
    if (flow) Object.assign(flow, { toml: input.toml, updatedAt: now })
    else flows.push((flow = { id: `flow-${randomUUID()}`, toml: input.toml, createdAt: now, updatedAt: now }))
    this.store.save()
    return { flow: personalFlowListing(flow, t) }
  }

  private deletePersonalFlow(id: string): void {
    this.flowsOn()
    const flows = this.store.state.personalFlows ?? []
    if (!flows.some((f) => f.id === id)) return
    this.store.state.personalFlows = flows.filter((f) => f.id !== id)
    this.store.save()
  }

  /** What a schedule was approved on. Nothing runs a proposal, but a schedule without an approval must never start a run. */
  private approvedOrThrow(schedule: Schedule): ScheduleFingerprint {
    if (!schedule.approved) throw new Error('This schedule hasn’t been approved, so it can’t run.')
    return schedule.approved
  }

  private inputsOrThrow(scheduleId: string): FingerprintInputs {
    const schedule = this.schedules.schedule(scheduleId)
    const inputs = this.scheduleInputs(schedule)
    if ('error' in inputs) throw new Error(`Can't approve: ${inputs.error}.`)
    return inputs
  }

  /**
   * A flow schedule's flow as it would run unattended: Flows on, the flow there, every step it can carry out on Claude
   * (with the design's wording when not), and a value for every input, since a scheduled run can't ask.
   */
  private checkedScheduleFlow(input: ScheduleInput): PreparedFlow {
    this.flowsOn()
    const flow = input.flow!
    this.workspaces.repo(input.repoId)
    const prepared = this.prepareFlow(flow.flowId, input.repoId)
    if ('error' in prepared) throw new Error(prepared.error)
    const { problems } = flowRunProblems(prepared, this.store.state.settings.loadouts)
    if (problems.length) throw new Error(problems.join(' '))
    const missing = flowRunInputs(prepared).filter((i) => !flow.inputs[i.name]?.trim()).map((i) => `“${i.name}”`)
    if (missing.length) throw new Error(`A scheduled run can’t ask for values, so fill in ${missing.join(', ')} first.`)
    return prepared
  }

  /** The template (or flow) and the fingerprint inputs a schedule request would be approved on, or the error saving it gives. */
  private checkedScheduleInputs(input: ScheduleInput): { template?: PromptTemplate; prepared?: PreparedFlow; inputs: FingerprintInputs } {
    if (input.flow) {
      const prepared = this.checkedScheduleFlow(input)
      const inputs = this.scheduleInputs({ ...input })
      if ('error' in inputs) throw new Error(inputs.error)
      return { prepared, inputs }
    }
    const template = this.workspaces.template(input.templateId)
    if (!template) throw new Error('That template no longer exists.')
    if (templatePlaceholders(template.body).length) throw new Error('This template has {{placeholders}} to fill in each time. A scheduled run can’t ask, so write them out first.')
    if (!template.body.trim()) throw new Error('This template is empty.')
    this.workspaces.repo(input.repoId)
    // A3: a repository's own template runs only in that repository.
    if (template.source === 'repo' && template.repoId && template.repoId !== input.repoId) throw new Error(`“${template.name}” belongs to another repository, so it can only be scheduled there.`)
    const inputs = this.scheduleInputs({ ...input })
    if ('error' in inputs) throw new Error(inputs.error)
    return { template, inputs }
  }

  /**
   * What a schedule request is saved as, and the fingerprint inputs it would be approved on, or the error saving it gives:
   * the flow's name and source as they are now with only the inputs the flow asks for, or the template's name now.
   */
  private scheduleTarget(input: ScheduleInput): { target: ScheduleInput; inputs: FingerprintInputs } {
    const { template, prepared, inputs } = this.checkedScheduleInputs(input)
    const target: ScheduleInput = prepared
      ? { ...input, templateId: undefined, templateName: undefined, flow: { flowId: prepared.ref.id, flowSource: prepared.ref.source, flowName: prepared.flow.name, inputs: Object.fromEntries(flowRunInputs(prepared).map((i) => [i.name, input.flow!.inputs[i.name].trim()])) } }
      : { ...input, flow: undefined, templateName: template!.name }
    return { target, inputs }
  }

  /** Schedule… → Approve schedule. Saving is the approval of the template and repo as they are now (and, with `shown`, of exactly what the caller showed). */
  private saveSchedule(input: ScheduleInput, id?: string, shown?: ScheduleFingerprint): Schedule {
    const { target, inputs } = this.scheduleTarget(input)
    assertFingerprintShown(shown, fingerprintOf(inputs))
    if (id) return this.schedules.update(id, target, inputs)
    const created = this.schedules.create(target, inputs)
    // Get started: a schedule created.
    this.recordMilestone('automation')
    return created
  }

  /**
   * An outside agent's schedule_task (docs/agent-access.md §7): checked exactly as saving is, and saved as a proposal that
   * runs nothing until the user approves it in the Schedule dialog (approveSchedule records the fingerprint then).
   */
  proposeSchedule(input: ScheduleInput, by: { grantId: string; name: string }): Schedule {
    return this.schedules.propose(this.scheduleTarget(input).target, by)
  }

  /** What saving `input` would approve now: the fingerprint, and what it stands for in words (the Schedule dialog and `foreman schedules preview`). */
  private scheduleFingerprintView(input: ScheduleInput): ScheduleFingerprintView {
    const problem = scheduleProblem(input)
    if (problem) throw new Error(problem)
    const { template, prepared, inputs } = this.checkedScheduleInputs(input)
    const repo = this.workspaces.repo(input.repoId)
    if (prepared) {
      const flow = this.flowRunSummary(prepared, repo, input.baseBranch)
      return {
        fingerprint: fingerprintOf(inputs),
        summary: { flow, repoName: repo.name, baseBranch: flow.baseBranch, setupScript: flow.setupScript, checks: flow.checks, mcpServers: flow.mcpServers, integrations: flow.integrations }
      }
    }
    if (!template) throw new Error('That template no longer exists.')
    return {
      fingerprint: fingerprintOf(inputs),
      summary: {
        templateName: template.name,
        ...(template.rev ? { templateRev: template.rev } : {}),
        templateSource: template.source === 'repo' ? 'repo' : 'personal',
        repoName: repo.name,
        baseBranch: input.baseBranch.trim(),
        setupScript: inputs.setupScript,
        checks: inputs.checks,
        mcpServers: (readSharedLayer(repo.rootPath).mcp ?? []).map((server) => server.name),
        integrations: this.integrationLines(repo.id)
      }
    }
  }

  // ---- flow runs (docs/loops-and-graphs.md) ----

  /** A flow as it stands now in this repository: the document, the templates its steps name, and what an approval covers. */
  private prepareFlow(flowId: string, repoId: string): PreparedFlow | { error: string } {
    const repo = this.store.state.repos.find((r) => r.id === repoId)
    if (!repo) return { error: 'The repository was removed.' }
    const t = mainT(this.store.state.settings)
    const listing = listFlows(this.store.state.repos, this.store.state.personalFlows ?? [], t, repoId).find((f) => f.id === flowId)
    if (!listing) return { error: 'That flow isn’t there any more.' }
    const parsed = parseFlow(listing.toml, listing.source, t)
    if ('problems' in parsed) return { error: `This flow has problems: ${parsed.problems.join(' ')}` }
    const flow: Flow = parsed.flow
    const all = [...this.store.state.settings.promptTemplates, ...readRepoTemplates(repo.id, repo.rootPath)]
    const templates: Record<string, FlowTemplate | undefined> = {}
    for (const step of flow.steps) {
      if (step.kind !== 'turn' || !step.template || step.template in templates) continue
      const ref = step.template
      const found = all.find((x) => x.id === ref) ?? all.find((x) => x.name.trim().toLowerCase() === ref.trim().toLowerCase())
      templates[ref] = found && { id: found.id, name: found.name, body: found.body, ...(found.rev ? { rev: found.rev } : {}), source: found.source === 'repo' ? 'repo' : 'personal' }
    }
    // Each persona a step names, as it reads in this repository now (yours, the repository's, .claude/agents, built-in).
    const listings = this.personaListings(repo.id)
    const personas: Record<string, Persona | undefined> = {}
    for (const step of flow.steps) if ('persona' in step && step.persona && !(step.persona in personas)) personas[step.persona] = findPersona(listings, step.persona, repo.id)
    // Each command a script step names, as this repository's workspaces offer it (yours, then the repository's).
    const commands: Record<string, FlowCommand | undefined> = {}
    const saved = this.store.state.settings.savedCommands ?? []
    const shared = flow.steps.some((s) => s.kind === 'script') ? repoCommands(this.store.state, repo) : []
    for (const step of flow.steps) {
      if (step.kind !== 'script' || step.command in commands) continue
      const found = commandNamed(saved, shared, repo.id, step.command)
      commands[step.command] = found && { name: found.name, command: found.command, source: found.source === 'repo' ? 'repo' : 'personal' }
    }
    const fingerprint = flowFingerprintOf({
      flow,
      templates: Object.values(templates).filter((x): x is FlowTemplate => Boolean(x)),
      personas: Object.values(personas).filter((x): x is Persona => Boolean(x)),
      commands: Object.values(commands).filter((x): x is FlowCommand => Boolean(x)),
      ...this.repoApprovalParts(repo)
    })
    const ref: FlowRun['flow'] = { id: listing.id, name: flow.name, source: listing.source, ...(listing.starter ? { starter: listing.starter } : {}), ...(listing.file ? { file: listing.file } : {}), ...(listing.rev ? { rev: listing.rev } : {}) }
    return { flow, ref, templates, personas, commands, fingerprint }
  }

  /** What starting a flow in this repository would approve now, and the values it asks for (the Run a flow page). */
  private flowRunPreview(input: { flowId: string; repoId: string; baseBranch: string }): FlowRunPreview {
    this.flowsOn()
    const repo = this.workspaces.repo(input?.repoId)
    const prepared = this.prepareFlow(input.flowId, repo.id)
    if ('error' in prepared) throw new Error(prepared.error)
    return { fingerprint: prepared.fingerprint, summary: this.flowRunSummary(prepared, repo, input.baseBranch), inputs: flowRunInputs(prepared), models: flowStepModels(prepared, this.store.state.settings.loadouts) }
  }

  /** A prepared flow's approval in parts, as the Run a flow page and a flow schedule show it. */
  private flowRunSummary(prepared: PreparedFlow, repo: Repo, baseBranch: string): FlowRunSummary {
    const { flow } = prepared
    const parts = this.repoApprovalParts(repo)
    const { problems, notClaude, attended } = flowRunProblems(prepared, this.store.state.settings.loadouts)
    const personas = Object.values(prepared.personas).flatMap((p) => (p ? [personaRef(p)] : []))
    return {
      flowName: flow.name,
      flowSource: prepared.ref.source,
      ...(prepared.ref.starter ? { starter: prepared.ref.starter } : {}),
      ...(prepared.ref.file ? { flowFile: prepared.ref.file } : {}),
      ...(prepared.ref.rev ? { flowRev: prepared.ref.rev } : {}),
      repoName: repo.name,
      baseBranch: (baseBranch ?? '').trim(),
      steps: flow.steps.length,
      loops: flow.loops.length,
      gates: flow.steps.filter((s) => s.kind === 'gate').length,
      personas,
      templates: Object.values(prepared.templates).flatMap((x) => (x ? [{ name: x.name, ...(x.rev ? { rev: x.rev } : {}), source: x.source }] : [])),
      setupScript: parts.setupScript,
      checks: parts.checks,
      ...(Object.values(prepared.commands ?? {}).some(Boolean) ? { commands: Object.values(prepared.commands ?? {}).flatMap((c) => (c ? [{ name: c.name, command: c.command }] : [])) } : {}),
      mcpServers: (readSharedLayer(repo.rootPath).mcp ?? []).map((server) => server.name),
      integrations: this.integrationLines(repo.id),
      notClaude,
      ...(attended.length ? { attended } : {}),
      ...(flow.loops.some((l) => l.at_most.cost !== undefined) ? { costBound: true } : {}),
      // The non-Claude turns have their own line in the dialog.
      problems: problems.filter((p) => !(notClaude.length && p.startsWith('Unattended turns'))),
      after: flow.after
    }
  }

  private startFlowRun(input: FlowRunStart): FlowRun {
    return this.startFlowRunFrom(input)
  }

  /**
   * Start a flow run; `origin` says who, when it wasn't someone at the window or a terminal (a workspace agent's
   * start_flow, the assistant's Run card). The window's own calls carry none: their input's fields are taken one by one.
   */
  startFlowRunFrom(input: FlowRunStart, origin?: FlowRunOrigin): FlowRun {
    this.flowsOn()
    if (!input || typeof input !== 'object') throw new Error('Choose a flow to start.')
    this.workspaces.repo(input.repoId)
    return this.flows.begin({ flowId: input.flowId, repoId: input.repoId, baseBranch: input.baseBranch, inputs: input.inputs, shown: input.shown, ...(input.models ? { models: input.models } : {}), ...(origin ? { origin } : {}) })
  }

  /**
   * A flow run's first step: a fresh workspace made the way a scheduled run's is, its first chat unattended for that turn.
   * Resolves once the first turn has started.
   */
  private async launchFlowRun(run: FlowRun, first: { text: string; loadout: Loadout; step: string; persona?: TurnPersona }, handle: { created(workspaceId: string, sessionId: string): void }): Promise<{ turnId: string }> {
    // A run a workspace agent or the assistant started: its workspace records who (Workspace.startedBy).
    const origin = run.origin
    const startedBy: WorkspaceStartedBy | undefined =
      origin?.kind === 'delegation' ? { sessionId: origin.sessionId, ...(origin.turnId ? { turnId: origin.turnId } : {}), via: 'delegation' } : origin?.kind === 'assistant' ? { sessionId: origin.threadId, via: 'assistant' } : undefined
    const ws = await this.createFromOptions(
      run.repoId,
      { prompt: first.text, baseBranch: run.baseBranch, branch: { kind: 'new' }, loadout: first.loadout },
      { flowRun: { runId: run.id, step: first.step, ...(first.persona ? { persona: first.persona } : {}) }, ...(startedBy ? { startedBy } : {}), onChat: (workspaceId, sessionId) => handle.created(workspaceId, sessionId) }
    )
    const setup = await this.setupOutcome(ws.id)
    if (setup.failed || setup.held) throw new Error(`Setup failed, so the first message was held back and nothing ran.${setup.logTail ? `\n${setup.logTail}` : ''}`)
    const started = await this.firstTurn(ws.id)
    if (!started) throw new Error('The first turn did not start.')
    return { turnId: started.turn }
  }

  /**
   * A checks step: after any check run already going here, the repository's checks, never approving a command. `wanted`
   * is asked again once that run ends: a step stopped while it waited starts nothing.
   */
  private async startFlowChecks(workspaceId: string, by?: { flowRun: string; step: string }, wanted: () => boolean = () => true): Promise<FlowChecksStart> {
    try {
      const started = await this.checks.startWhenFree(workspaceId, { approve: false, ...(by ? { startedBy: by } : {}) }, wanted)
      return started.kind === 'consent' ? { kind: 'consent', names: started.items.map((i) => i.name) } : started
    } catch (err) {
      if (err instanceof ChecksError && err.code === 'not-configured') return { kind: 'not-configured' }
      throw err
    }
  }

  /**
   * A flow's script step: the saved command by name, run in the workspace as checks run theirs (no terminal, the same
   * consent: a repository command needs this computer's approval of its current text, never given here), its output kept.
   */
  private async runFlowCommand(workspaceId: string, name: string): Promise<FlowCommandStart> {
    const ws = this.workspaces.workspace(workspaceId)
    const repo = this.workspaces.repo(ws.repoId)
    const command = commandNamed(this.store.state.settings.savedCommands ?? [], repoCommands(this.store.state, repo), repo.id, name)
    if (!command?.command.trim()) return { kind: 'missing' }
    if (needsApproval(command)) return { kind: 'consent', name: command.name }
    const frozen = frozenReason(ws)
    if (frozen) throw new Error(frozen)
    if (this.flowCommands.has(workspaceId)) throw new Error('A flow command is already running in this workspace.')
    const target = workspaceTarget(ws, { wake: true })
    const where = typeof target === 'string' ? commandLaunch(command, { name: ws.name, path: target }, mainT(this.store.state.settings)).cwd : target
    let output = ''
    let timedOut = false
    const script = runScript(command.command, where, this.terminalEnv(ws), (chunk) => {
      output += chunk
      // Only the end is kept for the step's context; the rest needn't stay in memory.
      if (output.length > 256 * 1024) output = output.slice(-128 * 1024)
    })
    const entry = { script, cancelled: false }
    this.flowCommands.set(workspaceId, entry)
    const timer = setTimeout(() => {
      timedOut = true
      output += `\n[Foreman] Stopped after ${Math.round(DEFAULT_CHECK_TIMEOUT_MS / 1000)}s (time limit)\n`
      void script.kill()
    }, DEFAULT_CHECK_TIMEOUT_MS)
    const done = script.done
      .then((code) => ({ code, output, timedOut, cancelled: entry.cancelled }))
      .finally(() => {
        clearTimeout(timer)
        if (this.flowCommands.get(workspaceId) === entry) this.flowCommands.delete(workspaceId)
      })
    return { kind: 'started', done }
  }

  /** A flow's wait step: the workspace's pull request, through the PR cache (its pauses and back-off hold). */
  private async flowPullRequest(workspaceId: string): Promise<FlowPullRequest> {
    const ws = this.workspaces.workspace(workspaceId)
    if (!this.workspaces.repo(ws.repoId).hasOrigin) return { kind: 'no-pr' }
    const result = await this.prs.get(ws, { fresh: true })
    if (result.kind === 'ok') return { kind: 'facts', facts: prFacts(result.pr, new Date().toISOString()) }
    if (result.kind === 'no-pr') return { kind: 'no-pr' }
    return { kind: 'unknown', message: result.message }
  }

  /**
   * A flow's workspace step: a new workspace for the steps after it, from the run's base branch, or from a step's end:
   * that turn's end checkpoint, else a snapshot of its workspace now, restored before setup runs (as Compare does).
   */
  private async flowWorkspace(run: FlowRun, from?: { workspaceId: string; sessionId?: string; turnId?: string }): Promise<{ workspaceId: string; sessionId?: string; failed?: string }> {
    let sessionId: string | undefined
    if (!from) {
      const ws = await this.createFromOptions(run.repoId, { baseBranch: run.baseBranch, branch: { kind: 'new' } }, { flowWorkspace: { runId: run.id }, onChat: (_w, s) => (sessionId = s) })
      const setup = await this.setupOutcome(ws.id)
      return { workspaceId: ws.id, sessionId, ...(setup.failed ? { failed: setup.logTail.trim().split('\n').at(-1) || 'the setup script failed' } : {}) }
    }
    const source = this.workspaces.workspace(from.workspaceId)
    if (source.cloud) throw new Error('A workspace step can’t start from a cloud workspace yet.')
    // A turn's end checkpoint when it has one; otherwise (or when it is gone) a snapshot of that workspace now.
    let checkpointId = from.sessionId && from.turnId ? endCheckpointId(from.sessionId, from.turnId) : ''
    let temporary = false
    const snapshot = async () => {
      checkpointId = `flow-${run.id}-${randomUUID().slice(0, 8)}`
      const saved = await saveCheckpoint(wsPath(source), checkpointId)
      if (!saved.ok) throw new Error(`Couldn’t snapshot ${source.name}: ${saved.reason}.`)
      temporary = true
    }
    if (!checkpointId) await snapshot()
    const ws = await this.workspaces.createWorkspace(run.repoId, { baseBranch: source.baseBranch, deferSetup: true })
    ws.flowRun = { runId: run.id }
    this.workspaces.touch()
    try {
      await this.workspaces.worktreePrepared(ws.id)
      try {
        await restoreCheckpoint(wsPath(ws), checkpointId)
      } catch (err) {
        if (temporary) throw err
        await snapshot()
        await restoreCheckpoint(wsPath(ws), checkpointId)
      }
      this.workspaces.continueSetup(ws.id)
    } catch (err) {
      this.workspaces.continueSetup(ws.id, `Couldn’t copy ${source.name} into this workspace: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      if (temporary) await deleteCheckpoints(wsPath(source), checkpointId).catch(() => undefined)
    }
    sessionId = this.startChat(ws.id, undefined, undefined, undefined, undefined, { flowWorkspace: { runId: run.id } })
    this.store.save()
    const setup = await this.setupOutcome(ws.id)
    const now = this.store.state.workspaces.find((w) => w.id === ws.id)
    const failed = setup.failed ? setup.logTail.trim().split('\n').at(-1) || 'the setup script failed' : now?.state === 'error' ? now.error ?? 'the workspace couldn’t be made' : undefined
    return { workspaceId: ws.id, sessionId, ...(failed ? { failed } : {}) }
  }

  /** The failing checks' commands and the end of each log, as a step's `checks.results` section. Empty when none failed. */
  private async failingChecksText(workspaceId: string): Promise<string> {
    const failing = this.checks.failing(workspaceId).slice(0, 6)
    const parts: string[] = []
    for (const check of failing) {
      const log = await readFile(check.logPath, 'utf8').catch(() => '')
      const tail = tailLines(log, 60).slice(-4000)
      parts.push(`### ${check.name}${check.exitCode !== undefined ? ` (exit ${check.exitCode})` : ''}\n\n\`${check.command.split('\n')[0]}\`\n\n\`\`\`\n${tail.trim() || '(no output)'}\n\`\`\``)
    }
    const others = (this.store.state.workspaces.find((w) => w.id === workspaceId)?.checks?.results ?? []).filter((r) => !isFailure(r))
    if (parts.length && others.length) parts.push(`Not failing: ${others.map((r) => `${r.name} (${r.status})`).join(', ')}`)
    return parts.join('\n\n')
  }

  /** The workspace's changes against its base as a stat: a line per file and the totals last. */
  /**
   * The repository's selected GitHub (or GitLab) connection for an AI employee's push or pull request (docs/ai-employees.md
   * §9): its id and name, or why it can't be used. A chosen connection that is missing or broken refuses; it is never
   * replaced by another account. With none chosen, Foreman's usual default (gh's active account) is named as such.
   */
  private async employeeScmConnection(repoId: string): Promise<{ connectionId?: string; name: string; login?: string } | { refused: string }> {
    // The id names the account itself (a gh login, or a fingerprint of the token), so a switched gh login or a replaced
    // token is another account at send time, not the one a person approved.
    const tokenId = (token: string) => createHash('sha256').update(token).digest('hex').slice(0, 12)
    const target = await this.scm.target(repoId)
    if (target.kind === 'gitlab') {
      const token = this.secrets.appSecret(gitlabTokenKey(target.host.host))
      return token ? { connectionId: `gitlab:${target.host.host}:${tokenId(token)}`, name: `GitLab (${target.host.host})` } : { refused: `There is no GitLab token for ${target.host.host}. Add one in Settings → Git → Accounts.` }
    }
    const r = this.integrations.resolve(repoId, 'github')
    if (r.state === 'broken') return { refused: this.integrations.brokenText(repoId, 'github') }
    if (r.state === 'none' && r.off) return { refused: 'GitHub is off for this repository (Repository settings → Integrations).' }
    const key = await this.integrations.githubKeyFresh(repoId)
    const identity = key ? this.integrations.githubIdentity(key) : null
    if (identity && 'blocked' in identity) return { refused: identity.blocked }
    if (identity && 'off' in identity) return { refused: identity.off }
    const account = identity ? tokenId(identity.token) : key
    if (r.state === 'ready') return account ? { connectionId: `${r.connection.id}:${account}`, name: r.connection.name, ...(r.connection.identity?.user ? { login: r.connection.identity.user } : {}) } : { refused: this.integrations.brokenText(repoId, 'github') }
    if (r.state === 'env') return account ? { connectionId: `env:${repoId}:${account}`, name: 'the repository’s GitHub token' } : { refused: 'The repository’s GitHub token is missing.' }
    const login = await ghActiveAccountAsync(true)
    return login ? { connectionId: `gh:${login}`, name: `gh’s active account (${login})`, login } : { refused: 'gh isn’t signed in to GitHub, so there is no account to send this as.' }
  }

  /** At send time: the repository's connection must still be the one the action was recorded for (never another account). */
  private async sameScmConnection(repoId: string, recorded: string | undefined): Promise<void> {
    const now = await this.employeeScmConnection(repoId)
    if ('refused' in now) throw new Error(now.refused)
    if (now.connectionId !== recorded) throw new Error('The repository’s GitHub connection changed since this was recorded, so Foreman didn’t send it with another account.')
  }

  /**
   * A project's workspace made ready for another of its runs (docs/ai-employees.md §15): waited for while it is being
   * made or set up, restored when it was archived (its branch and the changes saved with it), a pending archive called
   * off. Throws why it can't be used, in words that end a sentence: gone, or failed.
   */
  private async openProjectWorkspace(id: string): Promise<void> {
    const find = () => this.store.state.workspaces.find((w) => w.id === id)
    const ws = find()
    if (!ws || ws.state === 'history') throw new Error('it is gone (deleted, or only its history is left).')
    this.autoArchive.cancel(id)
    if (ws.state === 'archived') await this.workspaces.unarchiveWorkspace(id).catch((err: unknown) => {
      throw new Error(`it is archived and couldn’t be restored (${err instanceof Error ? err.message : String(err)}).`)
    })
    if (['creating', 'setting-up'].includes(find()?.state ?? '')) await this.setupOutcome(id)
    const now = find()
    if (now?.state === 'ready') return
    throw new Error(now?.state === 'setup-failed' ? 'its setup failed.' : now?.state === 'error' ? `it couldn’t be made (${now.error ?? 'an error'}).` : now?.state === 'history' ? 'only its history is left.' : 'it isn’t ready.')
  }

  /**
   * "Hand to Priya…" (docs/ai-employees.md §15): the project's own workspace, a new one branched from the handed
   * workspace's HEAD, with its uncommitted changes (a snapshot of its tree, as Compare takes) when `include`, else clean.
   * The handed workspace is only read. Its setup runs once the copy is in; the project's first run waits for it.
   */
  private async forkProjectWorkspace(fromId: string, include: boolean): Promise<string> {
    const source = this.workspaces.workspace(fromId)
    if (source.cloud) throw new Error('A cloud workspace can’t be handed to a project yet.')
    const head = await revParse(wsPath(source), 'HEAD')
    if (!head) throw new Error(`${source.name} has no commit to branch from.`)
    const checkpointId = include ? `project-${randomUUID().slice(0, 8)}` : ''
    if (include) {
      const saved = await saveCheckpoint(wsPath(source), checkpointId)
      if (!saved.ok) throw new Error(`Couldn’t copy ${source.name}’s changes: ${saved.reason}.`)
    }
    const ws = await this.workspaces.createWorkspace(source.repoId, { baseBranch: source.baseBranch, deferSetup: true }).catch(async (err: unknown) => {
      if (include) await deleteCheckpoints(wsPath(source), checkpointId).catch(() => undefined)
      throw err
    })
    void (async () => {
      try {
        await this.workspaces.worktreePrepared(ws.id)
        if (include) await restoreCheckpoint(wsPath(ws), checkpointId)
        else await git(wsPath(ws), ['reset', '-q', '--hard', head])
        this.workspaces.continueSetup(ws.id)
      } catch (err) {
        this.workspaces.continueSetup(ws.id, `Couldn’t copy ${source.name} into this workspace: ${err instanceof Error ? err.message : String(err)}`)
      } finally {
        if (include) await deleteCheckpoints(wsPath(source), checkpointId).catch(() => undefined)
      }
    })()
    return ws.id
  }

  /** A workspace's HEAD and what is uncommitted, as one string (a project's soft check on a part that shouldn't change it). */
  private async workspaceRepoState(id: string): Promise<string | undefined> {
    const ws = this.store.state.workspaces.find((w) => w.id === id)
    if (!ws || ws.cloud || ws.state !== 'ready') return undefined
    const at = wsPath(ws)
    const [head, status, diff] = await Promise.all([revParse(at, 'HEAD'), gitOut(at, ['status', '--porcelain', '-uall']), gitOut(at, ['diff', 'HEAD']).catch(() => '')])
    return `${head ?? ''}:${createHash('sha256').update(status).update('\0').update(diff).digest('hex')}`
  }

  /**
   * What a project's publishing part published from its shell (docs/ai-employees.md §15), found once it ended: the pull
   * request open for its branch, else the branch on its remote, each recorded once as sent (EmployeeActionService.recordShell).
   */
  private async recordShellPublished(task: EmployeeTask): Promise<void> {
    // Its newest run with a workspace (the list is newest first).
    const run = this.store.db.employeeRuns({ taskId: task.id }).filter((r) => r.workspaceId)[0]
    const ws = run?.workspaceId ? this.store.state.workspaces.find((w) => w.id === run.workspaceId) : undefined
    if (!run || !ws || ws.cloud || ws.state !== 'ready') return
    const at = wsPath(ws)
    const repo = this.workspaces.repo(ws.repoId)
    const remote = repo.remote || 'origin'
    const head = await revParse(at, `refs/remotes/${remote}/${ws.branch}`)
    if (!head) return
    const remoteUrl = remoteWhere(await gitOut(at, ['remote', 'get-url', remote]).catch(() => ''))
    const common = { connection: '', workspaceId: ws.id, branch: ws.branch, base: ws.baseBranch, head, ahead: 0, commits: [], repo: repo.name, remote, ...(remoteUrl ? { remoteUrl } : {}) }
    // Its pull request, looked up again once when the lookup fails; still failing, the push is recorded saying so.
    const lookup = () => this.prs.get(ws, { fresh: true }).catch((err: unknown) => ({ kind: 'unavailable' as const, message: err instanceof Error ? err.message : String(err) }))
    let pr = await lookup()
    if (pr.kind === 'auth-error' || pr.kind === 'unavailable') {
      await new Promise((r) => setTimeout(r, 2_000))
      pr = await lookup()
    }
    if (pr.kind === 'ok') this.employeeActions.recordShell({ run, repoId: ws.repoId, payload: { kind: 'pull-request', ...common, base: pr.pr.baseRefName || ws.baseBranch, title: pr.pr.title, body: '' }, link: pr.pr.url, detail: `#${pr.pr.number}, ${pr.pr.state.toLowerCase()}.` })
    else {
      const unknown = pr.kind === 'auth-error' || pr.kind === 'unavailable' ? ` Foreman couldn’t look up its pull request (${pr.message}), so one opened from the shell isn’t recorded.` : ''
      this.employeeActions.recordShell({ run, repoId: ws.repoId, payload: { kind: 'push', ...common }, detail: `Pushed ${ws.branch}.${unknown}` })
    }
  }

  /**
   * An AI employee's branch for a push or pull request (docs/ai-employees.md §9): what it changed is committed first as
   * the employee (without the repository's hooks, which would run code its definition never approved), then read
   * against the base: the commits ahead, their subjects and the diff stat. In a project only its publishing part gets
   * here (EmployeeActionService refuses every other run), and no other part that changes the repository runs beside it
   * (readyParts), so everything uncommitted is the project's finished work.
   */
  private async employeeBranch(workspaceId: string, input: { base?: string; commit: { message: string; author: { name: string; email: string } } }): Promise<BranchPreview> {
    const ws = this.workspaces.workspace(workspaceId)
    if (ws.cloud) throw new Error('An AI employee’s run can’t push from a cloud workspace yet.')
    const at = wsPath(ws)
    const repo = this.workspaces.repo(ws.repoId)
    const base = input.base ?? ws.baseBranch
    if ((await gitOut(at, ['status', '--porcelain'])).trim()) {
      await git(at, ['add', '-A'])
      const { name, email } = input.commit.author
      await git(at, ['-c', `user.name=${name}`, '-c', `user.email=${email}`, '-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-q', '-m', input.commit.message])
    }
    const tracking = `refs/remotes/${repo.remote || 'origin'}/${base}`
    const baseRef = (await git(at, ['rev-parse', '--verify', '--quiet', tracking], { allowFail: true })).code === 0 ? tracking : base
    if ((await git(at, ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`], { allowFail: true })).code !== 0) throw new Error(`There is no branch “${base}” here to compare with.`)
    const head = await gitOut(at, ['rev-parse', 'HEAD'])
    const ahead = Number(await gitOut(at, ['rev-list', '--count', `${baseRef}..HEAD`])) || 0
    const log = await gitOut(at, ['log', '-n', '20', '--format=%h%x09%s', `${baseRef}..HEAD`])
    const commits = log ? log.split('\n').map((line) => ({ sha: line.split('\t')[0], subject: line.split('\t').slice(1).join('\t') })) : []
    const stat = await gitOut(at, ['diff', '--shortstat', `${baseRef}...HEAD`]).catch(() => '')
    const num = (re: RegExp) => Number(re.exec(stat)?.[1] ?? 0)
    const diffStat = stat ? { files: num(/(\d+) files? changed/), insertions: num(/(\d+) insertions?/), deletions: num(/(\d+) deletions?/) } : undefined
    // The files it changes, and where it would go: shown with the push before anyone sends it (docs/ai-employees.md §9).
    const numstat = await gitOut(at, ['diff', '--numstat', `${baseRef}...HEAD`]).catch(() => '')
    const files = numstat
      .split('\n')
      .filter(Boolean)
      .slice(0, 20)
      .map((line) => {
        const [added, removed, ...path] = line.split('\t')
        return { path: path.join('\t'), insertions: Number(added) || 0, deletions: Number(removed) || 0 }
      })
    const remote = repo.remote || 'origin'
    const remoteUrl = remoteWhere(await gitOut(at, ['remote', 'get-url', remote]).catch(() => ''))
    return { branch: ws.branch, base, head, ahead, commits, ...(diffStat ? { diffStat } : {}), ...(files.length ? { files } : {}), remote, ...(remoteUrl ? { remoteUrl } : {}) }
  }

  private async diffStatText(workspaceId: string): Promise<string> {
    const ws = this.store.state.workspaces.find((w) => w.id === workspaceId)
    if (!ws) return ''
    const diff = await workspaceDiff(ws, 'all').catch(() => null)
    if (!diff?.files.length) return ''
    const lines = diff.files.slice(0, 80).map((f) => `${f.path} +${f.additions} −${f.deletions}`)
    if (diff.files.length > 80) lines.push(`… and ${diff.files.length - 80} more files`)
    const additions = diff.files.reduce((n, f) => n + f.additions, 0)
    const deletions = diff.files.reduce((n, f) => n + f.deletions, 0)
    lines.push(`${diff.files.length} file${diff.files.length === 1 ? '' : 's'} changed, +${additions} −${deletions}`)
    return lines.join('\n')
  }

  /**
   * One scheduled run: a fresh workspace made the way `foreman run` makes one, its first chat unattended.
   * Resolves once the first turn has started; its end comes back through the session events.
   */
  private async launchScheduled(schedule: Schedule, occurrence: Occurrence, handle: LaunchHandle): Promise<void> {
    this.approvedOrThrow(schedule)
    if (schedule.flow) return this.launchScheduledFlow(schedule, schedule.flow, occurrence, handle)
    const template = this.workspaces.template(schedule.templateId)
    if (!template) throw new Error(`The template “${schedule.templateName}” no longer exists.`)
    if (template.source === 'repo' && template.repoId && template.repoId !== schedule.repoId) throw new Error(`“${template.name}” belongs to another repository, so it can’t run in this one.`)
    const ws = await this.createFromOptions(
      schedule.repoId,
      {
        prompt: template.body.trim(),
        templateId: template.id,
        baseBranch: schedule.baseBranch,
        branch: { kind: 'new' },
        loadout: { agent: DEFAULT_AGENT, model: schedule.model, fast: false }
      },
      { scheduled: { scheduleId: schedule.id, occurrenceId: occurrence.id }, onChat: (workspaceId, sessionId) => handle.created(workspaceId, sessionId) }
    )
    const setup = await this.setupOutcome(ws.id, schedule.maxMinutes * 60_000)
    if (setup.failed || setup.held) throw new Error(`Setup failed, so the prompt was held back and nothing ran.${setup.logTail ? `\n${setup.logTail}` : ''}`)
    if (!(await this.firstTurn(ws.id))) throw new Error('The first turn did not start.')
  }

  /**
   * A flow schedule's run: the flow started as the Run a flow page starts it, from the schedule's base branch with its inputs,
   * on exactly what the schedule was approved on (the run is refused, and the occurrence fails, when that changed). The
   * run says it came from this occurrence; the occurrence follows the run to its end.
   */
  private async launchScheduledFlow(schedule: Schedule, flow: NonNullable<Schedule['flow']>, occurrence: Occurrence, handle: LaunchHandle): Promise<void> {
    this.flowsOn()
    const run = this.flows.begin({
      flowId: flow.flowId,
      repoId: schedule.repoId,
      baseBranch: schedule.baseBranch,
      inputs: flow.inputs,
      shown: flowFingerprintFrom(this.approvedOrThrow(schedule)),
      origin: { kind: 'schedule', scheduleId: schedule.id, occurrenceId: occurrence.id }
    })
    handle.flowRun?.(run.id)
    // A run that ended before its id was recorded (its first step refused at once) ends the occurrence now.
    if (!isActiveRun(run)) this.schedules.flowRunEnded(run)
  }

  /**
   * An AI employee's run (docs/ai-employees.md §6.3): a fresh workspace of the target repository from its default branch,
   * made the way a scheduled run's is, on this computer; its first chat is unattended as the run (its mark carries what it
   * may do) and its first message is the task. Resolves once setup has settled; the turn starts when an agent slot is free.
   */
  private async launchEmployeeRun(plan: EmployeeLaunchPlan, handle: { created(workspaceId: string, sessionId: string): void }): Promise<void> {
    // A project's run (docs/ai-employees.md §15): a new chat in the project's workspace, which carries its code and branch.
    const shared = plan.workspaceId ? this.store.state.workspaces.find((w) => w.id === plan.workspaceId) : undefined
    const projectId = plan.task.project?.id
    if (shared?.state === 'ready') {
      this.startChat(shared.id, plan.message, plan.loadout, undefined, undefined, { employeeRun: { mark: plan.mark, origin: plan.origin, ...(projectId ? { projectId } : {}) }, startedBy: plan.startedBy, onChat: (workspaceId, sessionId) => handle.created(workspaceId, sessionId) })
      return
    }
    const ws = await this.createFromOptions(
      plan.repoId,
      { prompt: plan.message, baseBranch: plan.baseBranch, branch: { kind: 'new' }, loadout: plan.loadout, location: 'local' },
      { employeeRun: { mark: plan.mark, origin: plan.origin, ...(projectId ? { projectId } : {}) }, startedBy: plan.startedBy, onChat: (workspaceId, sessionId) => handle.created(workspaceId, sessionId) }
    )
    const setup = await this.setupOutcome(ws.id)
    if (setup.failed || setup.held) throw new Error(`Setup failed, so the task was held back and nothing ran.${setup.logTail ? `\n${setup.logTail}` : ''}`)
  }

  /**
   * At launch: every chat an AI employee's run opened says whose it was (Session.employeeRun), those opened before the mark
   * existed too (found by their runs), and one whose run is over has ended: a project run's stays read-only
   * (docs/ai-employees.md §15). After the work service's recovery, which ends the runs a quit cut off.
   */
  markEmployeeChats(): void {
    const db = this.store.db
    let changed = false
    for (const session of this.store.state.sessions) {
      if (session.employeeRun?.endedAt) continue
      const run = session.employeeRun ? db.employeeRun(session.employeeRun.runId) : db.employeeRuns({ sessionId: session.id })[0]
      if (!run && !session.employeeRun) continue
      if (!session.employeeRun && run) {
        const project = db.employeeTask(run.taskId)?.project
        session.employeeRun = { orgId: run.orgId, employeeId: run.employeeId, runId: run.id, taskId: run.taskId, ...(project ? { projectId: project.id } : {}) }
      }
      if (!run || !isRunGoing(run.state)) session.employeeRun = { ...session.employeeRun!, endedAt: run?.endedAt ?? new Date().toISOString() }
      changed = true
    }
    if (changed) this.store.save()
  }

  /** Wait for a new workspace's setup to settle. `held` is set when setup failed with a message held back. */
  async setupOutcome(workspaceId: string, timeoutMs = 30 * 60_000): Promise<{ failed: boolean; held: boolean; logTail: string }> {
    const deadline = Date.now() + timeoutMs
    const find = () => this.store.state.workspaces.find((w) => w.id === workspaceId)
    while (['creating', 'setting-up'].includes(find()?.state ?? '') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200))
    // The held message is recorded just after the state changes.
    await new Promise((r) => setTimeout(r, 0))
    const ws = find()
    const failed = ws?.state === 'setup-failed'
    const log = failed ? await this.workspaces.setupLog(workspaceId).catch(() => '') : ''
    return { failed, held: Boolean(ws?.heldMessage), logTail: tailLines(log, 20) }
  }

  /** A new workspace from the command line or delegation: as the window makes one, recording who started it when known. */
  createWorkspaceFor(repoId: string, options: CreateWorkspaceOptions, extra?: { startedBy?: WorkspaceStartedBy; cap?: TurnCap }): Promise<Workspace> {
    const internal: InternalStart = { ...(extra?.startedBy ? { startedBy: extra.startedBy } : {}), ...(extra?.cap ? { cap: extra.cap } : {}) }
    return this.createFromOptions(repoId, options, Object.keys(internal).length ? internal : undefined)
  }

  /** The chat and turn that a new workspace's first message started, once it has (give up after `timeoutMs`). */
  async firstTurn(workspaceId: string, timeoutMs = 15_000): Promise<{ session: string; turn: string } | undefined> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const first = this.store.state.sessions.find((s) => s.workspaceId === workspaceId)
      // A turn waiting for an agent slot counts: its id is known, and `foreman wait` (or a scheduled run) follows it.
      const turn = first?.turnId ?? first?.lastTurn?.turnId ?? (first?.waitingForSlot ? first.queue[0]?.turnId : undefined)
      if (first && turn) return { session: first.id, turn }
      if (Date.now() >= deadline) return undefined
      await new Promise((r) => setTimeout(r, 100))
    }
  }

  /**
   * G3 · #13: "Fork into a new workspace" from an archived chat. A new workspace in the same repository, from the
   * same base branch, whose first tab shows the chat's history and carries it as text with its first message (like
   * a fork of an agent that can't branch natively). The archived workspace's files aren't brought back: it starts
   * from the base branch, and the notice says so. Nothing is sent.
   */
  private async forkArchivedChat(sessionId: string): Promise<Workspace> {
    const source = this.store.state.sessions.find((s) => s.id === sessionId)
    const from = source && this.store.state.workspaces.find((w) => w.id === source.workspaceId)
    if (!source || !from) throw new Error('Chat not found')
    if (from.state !== 'archived') throw new Error('Only a chat in an archived workspace forks into a new workspace')
    const items = await this.store.readChat(sessionId)
    if (!items.some((i) => i.kind === 'user')) throw new Error('This chat has no messages to carry')
    const ws = await this.createFromOptions(from.repoId, {
      baseBranch: from.baseBranch,
      loadout: { agent: source.agent, model: source.model, effort: source.effort, fast: Boolean(source.fastMode) }
    })
    const chat = this.store.state.sessions.find((s) => s.workspaceId === ws.id)
    if (chat) await this.sessions.seedFromArchive(chat.id, source, from.name, items)
    return ws
  }

  /** Compare's "Archive others": stops running tabs, and fails (deleting nothing) if the work can't be saved (#1). */
  private async archiveNow(id: string, deleteBranch: boolean): Promise<void> {
    const outcome = await this.stopSafely.archive(id, deleteBranch, { stopTabs: true })
    if (!outcome.ok) throw new Error(`${this.workspaces.workspace(id).name}: ${outcome.step === 'checkpoint' ? 'could not save the uncommitted changes' : 'the archive script failed'} (${outcome.detail}). Nothing was deleted.`)
  }

  /**
   * Remembers that a Get started milestone was reached (the first time stands) and tells the window.
   * Never throws: a milestone must not hold up the action that caused it.
   */
  private recordMilestone(id: OnboardingMilestone): void {
    try {
      const settings = this.store.state.settings
      const before = settings.onboarding ?? defaultOnboarding()
      const onboarding = withMilestone(before, id, new Date().toISOString())
      if (onboarding === before) return
      this.store.state.settings = { ...settings, onboarding }
      this.store.save()
      this.broadcastState()
    } catch {
      // Not worth a failure: the checklist just doesn't tick.
    }
  }

  private startChat(workspaceId: string, prompt?: string, loadout?: Loadout, templateId?: string, intake?: IntakeFile, internal?: InternalStart, files?: string[], auto?: true): string {
    // An explicit model wins; otherwise the template's start model, which only ever applies to a chat started here.
    const template = this.workspaces.template(templateId)
    // Auto (docs/router.md, section 20) was picked in the New workspace dialog, so only a person's own start counts: not a
    // schedule, a flow, an employee or an outside agent. It is an explicit choice, so it outranks the template's start model.
    const attended = !internal?.scheduled && !internal?.flowRun && !internal?.flowWorkspace && !internal?.employeeRun && !internal?.startedBy
    const autoResult = auto && attended && !loadout ? this.autoStart.decide(workspaceId, prompt ?? '', Boolean(prompt?.trim()) && !files?.length && !intake && !this.workspaces.workspace(workspaceId).cloud) : undefined
    // Get started: a workspace started from a template (a scheduled run is not the person trying one).
    if (template && !internal?.scheduled && !internal?.flowRun && !internal?.flowWorkspace && !internal?.employeeRun) this.recordMilestone('template')
    const start = chooseStartLoadout(autoResult?.loadout ?? loadout, template)
    const chosen = start.loadout
    const session = this.sessions.createSession(workspaceId, {
      ...(chosen ? { agent: chosen.agent, model: chosen.model, effort: chosen.effort, fastMode: chosen.fast } : {}),
      // #130: a model chosen for the workspace comes with its account (a template's start model has none of its own).
      ...(start.source === 'explicit' && chosen ? { instanceId: chosen.instance ?? null } : {}),
      // A scheduled run never starts in plan mode: nobody is there to review a plan.
      ...(internal?.scheduled || internal?.flowRun || internal?.flowWorkspace || internal?.employeeRun ? { planMode: false } : {})
    })
    if (autoResult) {
      session.auto = autoResult.auto
      this.autoStart.announce(session.id, autoResult)
    }
    // #130: the first chat's account is the workspace's pick for that agent's later chats.
    if (session.instanceId) {
      const ws = this.workspaces.workspace(workspaceId)
      ws.agentInstances = { ...ws.agentInstances, [session.agent]: session.instanceId }
    }
    // Marked before the first message can go, so the run is unattended from its first tool call.
    if (internal?.scheduled) session.unattended = { occurrenceId: internal.scheduled.occurrenceId }
    if (internal?.flowRun) session.unattended = { flowRunId: internal.flowRun.runId, step: internal.flowRun.step, ...(internal.flowRun.persona ? { persona: internal.flowRun.persona } : {}) }
    if (internal?.employeeRun) {
      session.unattended = internal.employeeRun.mark
      // Kept after the run's turn, so the chat says whose it was (and, for a project's run, goes read-only once it ended).
      const { orgId, employeeId, runId, taskId } = internal.employeeRun.origin
      session.employeeRun = { orgId, employeeId, runId, taskId, ...(internal.employeeRun.projectId ? { projectId: internal.employeeRun.projectId } : {}) }
    }
    internal?.onChat?.(workspaceId, session.id)
    if (prompt?.trim() || files?.length) {
      // A schedule's run, a flow run's first step and an outside agent's start_task say so on the message (MessageOrigin).
      const outside = internal?.startedBy?.via === 'outside' ? internal.startedBy : undefined
      const origin: MessageOrigin | undefined = internal?.scheduled
        ? { kind: 'schedule', scheduleId: internal.scheduled.scheduleId, occurrenceId: internal.scheduled.occurrenceId }
        : internal?.employeeRun
          ? internal.employeeRun.origin
        : internal?.flowRun
          ? { kind: 'flow', runId: internal.flowRun.runId, step: internal.flowRun.step, iteration: 1 }
          : outside
            ? { kind: 'outside', grantId: outside.grantId, name: outside.name }
            : undefined
      this.firstMessages.set(workspaceId, { sessionId: session.id, text: prompt?.trim() ?? '', templateId, intake, ...(files?.length ? { files } : {}), ...(origin ? { origin } : {}), ...(internal?.cap ? { cap: internal.cap } : {}) })
      this.sendFirstMessages()
    }
    return session.id
  }

  /** The one way a workspace and its first chat are made: the app, `foreman run` and schedules all come here. */
  private async createFromOptions(repoId: string, options?: CreateWorkspaceOptions, internal?: InternalStart): Promise<Workspace> {
    // docs/agent-access.md §4: a first message from a revoked sign-in's tree starts nothing, the workspace included.
    const revoked = this.revokedCap(internal?.cap)
    if (revoked) throw new Error(revoked)
    if (options?.prompt && !options.githubUrl && !options.linearIssue) {
      const ref = findLinearLink(options.prompt, { bareIds: this.integrations.resolve(repoId, 'linear').state === 'ready' })
      if (ref) options = { ...options, linearIssue: ref.url ?? ref.identifier }
    }
    // An existing branch checked out in the repository folder is worked on there too.
    const inFolder = options?.branch?.kind === 'direct' || (options?.branch?.kind === 'existing' && options.location !== 'cloud' && Boolean((await this.workspaces.checkoutOf(repoId, options.branch.name.trim()))?.isMain))
    if (inFolder && this.spotlight.workspaceFor(repoId)) throw new Error('Turn off spotlight testing before working in the repository folder')
    let create = options
    let intake: IntakeFile | undefined
    if (options?.githubUrl) {
      const info = await this.resolveLink(repoId, options.githubUrl)
      intake = intakeFile(info)
      // Only a new branch can be the PR's head; other modes just get its text.
      if (info.kind === 'pr' && (!options.branch || options.branch.kind === 'new')) {
        if (info.problem) throw new Error(info.problem)
        create = {
          ...options,
          branch: options.branch ?? { kind: 'new' },
          baseBranch: options.baseBranch?.trim() || info.baseRef,
          pullRequest: { repo: info.repo, number: info.number, ...(info.gitlabHost ? { gitlabHost: info.gitlabHost } : {}) }
        }
      }
    }
    if (options?.linearIssue) {
      const found = await this.fetchLinearIssue(repoId, options.linearIssue)
      if ('problem' in found) throw new Error(found.problem)
      const file = linearIntakeFile(found.issue)
      intake = { name: file.name, content: file.text }
      // A new branch without a name takes Linear's, so Linear's GitHub integration links the PR.
      if (!create?.branch || (create.branch.kind === 'new' && !create.branch.name)) create = { ...create, branch: { kind: 'new', name: found.branch } }
    }
    const ws = await this.workspaces.createWorkspace(repoId, create)
    if (internal?.scheduled) ws.scheduled = internal.scheduled
    if (internal?.flowRun) ws.flowRun = { runId: internal.flowRun.runId }
    if (internal?.flowWorkspace) ws.flowRun = { runId: internal.flowWorkspace.runId }
    if (internal?.startedBy) ws.startedBy = internal.startedBy
    const integrations = this.startingIntegrations(repoId, options?.integrations)
    if (integrations) ws.integrations = integrations
    if (internal?.scheduled || internal?.flowRun || internal?.flowWorkspace || internal?.startedBy || integrations) this.store.save()
    this.startChat(ws.id, options?.prompt, options?.loadout, options?.templateId, intake, internal, options?.attachments, options?.auto)
    return ws
  }

  /**
   * What a new workspace's integrations start as: every one it can switch, from the caller's choice where it made one
   * and the repository's defaults otherwise. Recorded whole, so a later change to a default doesn't flip this workspace.
   * Undefined when there is nothing to switch.
   */
  private startingIntegrations(repoId: string, choice: unknown): WorkspaceIntegrations | undefined {
    const chosen = cleanWorkspaceIntegrations(choice)
    const repo = this.store.state.repos.find((r) => r.id === repoId)
    const out: WorkspaceIntegrations = {}
    for (const service of AGENT_TOOL_SERVICES) {
      const r = this.integrations.resolve(repoId, service)
      if (r.state !== 'ready' || r.connection.agentAccess === 'off') continue
      out[service] = toolsOn(repo, r.connection, service, chosen)
    }
    return Object.keys(out).length ? out : undefined
  }

  /**
   * "Keep the computer awake while agents run": on while any chat is working,
   * unless a battery, heat or on-power cutoff applies (O17). True when the status changed.
   */
  private updateKeepAwake(): boolean {
    const { settings, sessions } = this.store.state
    const agents = sessions.filter((s) => s.status === 'running').length
    const changed = this.keepAwake.update(agents, settings)
    // G4 O17: say so once when a cutoff starts letting the computer sleep while agents run.
    const cutoff = this.keepAwake.takeCutoffNotice()
    if (cutoff) {
      const t = mainT(settings)
      const { title, body } = keepAwakeCutoffNotice(cutoff, agents, settings, t)
      this.host.broadcast({ type: 'notify', workspaceId: '', sessionId: '', title, body, action: 'keep-awake', kind: 'info' })
    }
    // Power can change with nothing else happening, so look again every minute while the setting is on.
    if (settings.keepAwake && !this.powerTimer) {
      this.powerTimer = setInterval(() => this.powerChanged(), 60_000)
      this.powerTimer.unref?.()
    } else if (!settings.keepAwake && this.powerTimer) {
      clearInterval(this.powerTimer)
      this.powerTimer = null
    }
    return changed
  }

  /** Power source, battery level or thermal state moved: decide again, and tell the window if that changed anything. */
  powerChanged(): void {
    if (this.updateKeepAwake()) this.broadcastState()
  }

  /**
   * The OS started or stopped reporting a screen reader, or a window gained focus (the flag can be stale then): tell
   * the window when the flag differs from what it last heard, so terminals set to Automatic follow. Coming back to the
   * window is also when repository files edited outside Foreman should show, so those are looked at again now, and
   * when a gh auth switch run elsewhere should: gh is asked again in the background when a connection follows it.
   */
  screenReaderChanged(): void {
    this.revalidateRepoFiles()
    if (this.integrations.ghAccountsInUse().active) refreshGhActiveAccount(GH_ACTIVE_FOCUS_MIN_AGE_MS)
    const last = this.lastState
    if (!last || this.statePending) return this.broadcastState()
    const screenReader = this.host.screenReader?.() ?? false
    if (screenReader !== last.screenReader || JSON.stringify(this.repoFiles(REPO_FILES_MAX_AGE_MS)) !== JSON.stringify(repoFilesOf(last))) this.broadcastState()
  }

  /** Tell the window the state changed. `checks`: a service's change, which runs flushState's checks first. */
  private broadcastState(checks = false): void {
    if (checks) this.stateChecks = true
    if (this.statePending) return
    this.statePending = true
    queueMicrotask(() => this.flushState())
  }

  /** Send a coalesced state broadcast now, if one is waiting (it otherwise goes at the end of the current tick). */
  flushState(): void {
    if (!this.statePending) return
    this.statePending = false
    const checks = this.stateChecks
    this.stateChecks = false
    try {
      if (checks) {
        this.sendFirstMessages()
        // #1: "Quit when turns finish" quits once the last turn or check run has ended.
        this.stopSafely?.check()
        // Before the broadcast, so the snapshot carries the fresh keep-awake status.
        this.updateKeepAwake()
      }
      // Counted (docs/telemetry.md): how often the state is rebuilt, what building and comparing it costs, and how
      // many rebuilds the window actually heard (`state.broadcast`).
      perf.count('state.flush')
      const snapshot = perf.timed('state.snapshot', () => this.snapshot({ maxAgeMs: REPO_FILES_MAX_AGE_MS }))
      // The store's records change in place, so only a copy shows what the window last heard: the snapshot as text
      // (it is JSON-shaped, and copied whole for the window anyway). The same text again sends nothing.
      const text = perf.timed('state.stringify', () => stateText(snapshot))
      if (text !== undefined) perf.gauge('state.bytes', text.length)
      if (text !== undefined && text === this.lastStateText) {
        this.attention?.schedule()
        return
      }
      perf.count('state.broadcast')
      this.host.broadcast({ type: 'state', snapshot })
      this.lastStateText = text
    } catch (err) {
      // In a microtask there's no caller to throw to; the next change sends the state again.
      console.error('Could not send the state to the window:', err)
    }
  }

  /** Foreman wrote a repository file, or the window came back: the snapshot's next disk reads go to the disk. */
  private revalidateRepoFiles(): void {
    revalidateRepoTemplates()
    revalidateSharedLayers()
    this.recentChecks.clear()
  }

  /** Recent repository folders not added now, up to five, that still exist (an answer reused while under `maxAgeMs` old). */
  private recentRepos(maxAgeMs: number): string[] {
    const { repos, recentRepoPaths } = this.store.state
    const added = new Set(repos.map((r) => path.resolve(r.rootPath)))
    const now = Date.now()
    const out: string[] = []
    for (const p of recentRepoPaths) {
      if (out.length >= 5) break
      if (added.has(path.resolve(p))) continue
      let check = this.recentChecks.get(p)
      if (!check || now - check.at < 0 || now - check.at >= maxAgeMs) {
        check = { at: now, exists: existsSync(p) }
        this.recentChecks.set(p, check)
      }
      if (check.exists) out.push(p)
    }
    return out
  }

  /** What the snapshot reads from repositories' folders, reusing answers under `maxAgeMs` old (0: all fresh). */
  private repoFiles(maxAgeMs: number): RepoFiles {
    const { repos, settings } = this.store.state
    const options = { maxAgeMs }
    return {
      repoSettings: Object.fromEntries(repos.map((r) => [r.id, resolveRepoSettings(r, settings, options)])),
      repoTemplates: Object.fromEntries(repos.map((r) => [r.id, readRepoTemplates(r.id, r.rootPath, options)])),
      repoCommands: Object.fromEntries(repos.map((r) => [r.id, repoCommands(this.store.state, r, options)])),
      recentRepos: this.recentRepos(maxAgeMs)
    }
  }

  /** Apply settings that live outside the renderer (at startup and on change). */
  applySettings(): void {
    const { settings } = this.store.state
    // A new token ends any pause after an auth failure.
    if (useGithubToken(settings.githubAuth === 'token' ? this.secrets.appSecret('GH_TOKEN') : undefined)) this.prs.resume()
    this.host.setZoom(settings.zoom)
    this.host.applyDiagnostics?.(settings.diagnostics)
    this.powerChanged()
  }

  private scopeOf(scope: EnvScope): EnvScope {
    if (scope.kind === 'repo') this.workspaces.repo(scope.repoId)
    return scope
  }

  /**
   * Terminal and run-script environment for a workspace: the same GitHub identity agents get. A chosen
   * connection that can't be used (or a signed-out gh account) gives none, never gh's active account.
   */
  private terminalEnv(ws: Workspace): Record<string, string> {
    const key = this.workspaces.accountFor(ws.repoId)
    const github = githubEnvOrNone(key)
    if (key?.startsWith('env:')) delete github.GH_TOKEN
    return { ...this.workspaces.scriptEnv(ws), ...github }
  }

  /**
   * Phase 4: a cloud workspace's terminal tab, run script, snippet or saved command, as a PTY in its sandbox. The
   * environment is the sandbox's own plus the workspace's script variables and the GitHub token a local terminal
   * would have (as this PTY's env only, so `git push` works); never this computer's, never the Vercel token.
   */
  private spawnCloudTerminal(ws: Workspace, cols: number, rows: number, kind: string, command: string | undefined, options: { cwd?: string } | undefined): string {
    const cloud = ws.cloud!
    // The same token the workspace's turns and git actions use in the sandbox.
    const token = this.cloudGithubToken(ws.repoId)
    const env = { ...this.workspaces.scriptEnv(ws), ...(token ? { GH_TOKEN: token } : {}) }
    const runnable = ws.state === 'ready' || ws.state === 'setup-failed'
    if (kind === 'snippet') {
      if (!runnable) throw new Error('The workspace is not ready to run commands')
      if (!command?.trim()) throw new Error('The shell snippet is empty')
      return this.ptys.spawnCloud(ws, cols, rows, { cwd: cloud.cwd, env, script: command, snippet: true })
    }
    if (kind === 'run') {
      const settings = this.workspaces.settingsFor(ws.repoId)
      const chosen = command ? settings.runScripts.find((s) => s.name === command) : settings.runScripts.find((s) => s.default)
      const script = chosen?.command.trim()
      if (!script) throw new Error('Add a run script in the repository settings first')
      // Exclusive run mode stops the repository's other run scripts, local or cloud.
      if (settings.runMode === 'exclusive') this.ptys.killScripts(this.store.state.workspaces.filter((w) => w.repoId === ws.repoId && w.id !== ws.id).map((w) => w.id))
      return this.ptys.spawnCloud(ws, cols, rows, { cwd: cloud.cwd, env, script })
    }
    if (kind === 'saved') {
      if (!runnable) throw new Error('The workspace is not ready to run commands')
      const repo = this.workspaces.repo(ws.repoId)
      const saved = runnableCommand(this.store.state.settings.savedCommands ?? [], repoCommands(this.store.state, repo), repo.id, command ?? '')
      // The folder is checked to stay in the worktree here, then joined the sandbox's (POSIX) way.
      const launch = commandLaunch(saved, { name: ws.name, path: cloud.cwd }, mainT(this.store.state.settings), () => true)
      const cwd = saved.cwd ? path.posix.join(cloud.cwd, saved.cwd) : cloud.cwd
      return this.ptys.spawnCloud(ws, cols, rows, { cwd, env, notice: launch.notice, input: commandInputWithStatus(saved.command, 'posix') })
    }
    if (kind !== 'shell') throw new Error('Unknown terminal')
    // G3 · O3: a restored tab's shell starts where the old one last was, when that is inside the sandbox's worktree.
    return this.ptys.spawnCloud(ws, cols, rows, { cwd: cloudTerminalFolder(options?.cwd, cloud.cwd) ?? cloud.cwd, env })
  }

  /** Env file paths are stored relative to the repo, or with ~ for home, when possible. */
  private tidyEnvFile(scope: EnvScope, file: string): string {
    const trimmed = file.trim()
    if (!path.isAbsolute(trimmed)) return trimmed
    if (scope.kind === 'repo') {
      const root = this.workspaces.repo(scope.repoId).rootPath
      const rel = path.relative(root, trimmed)
      if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel
    }
    const home = os.homedir()
    const fromHome = path.relative(home, trimmed)
    if (!fromHome.startsWith('..') && !path.isAbsolute(fromHome)) return `~/${fromHome.split(path.sep).join('/')}`
    return trimmed
  }

  private changed(): void {
    this.store.save()
    this.broadcastState()
  }

  /** Recompute a workspace's line totals for the sidebar. Failures leave the old value. */
  /** O5: the workspace's pull request as reviewers see it (its base, the branch as pushed), or null without one. */
  private async prTarget(ws: Workspace): Promise<PrTarget | null> {
    const status = await this.git.status(ws.id).catch(() => null)
    if (!status?.pr) return null
    const remote = this.workspaces.repo(ws.repoId).remote
    return {
      number: status.pr.number,
      ...(status.pr.provider ? { provider: status.pr.provider } : {}),
      baseRef: await baseStartPoint(workspaceTarget(ws), status.pr.baseRefName, remote),
      headRef: status.upstream ?? `${remote}/${ws.branch}`
    }
  }

  /** #2: look again whether `foreman` is installed, for which commands "Teach agents Foreman" may mention. */
  async refreshCliInstalled(): Promise<void> {
    this.cliInstalled = await cliStatus({ shim: this.host.cliShim() }).then(
      (s) => s.installed,
      () => false
    )
  }

  /** A workspace in a folder outside git (Repo.plain): nothing git-based (diff, commits, checkpoints) is asked of it. */
  private plainWorkspace(ws: Workspace): boolean {
    return Boolean(this.store.state.repos.find((r) => r.id === ws.repoId)?.plain)
  }

  /** Refuses git-based work on a plain folder's workspace with a reason the user can act on. */
  private needsGit(ws: Workspace, what: string): void {
    if (this.plainWorkspace(ws)) throw new Error(`${what} needs git, and ${this.workspaces.repo(ws.repoId).name} isn’t a git repository`)
  }

  /** `since`: a snapshot of the working tree started then or later still holds (see sharedWorkingTree). */
  async refreshDiffStat(workspaceId: string, since?: number): Promise<void> {
    const ws = this.store.state.workspaces.find((w) => w.id === workspaceId)
    if (!ws || !['ready', 'setting-up', 'setup-failed'].includes(ws.state) || this.plainWorkspace(ws)) return
    try {
      // One snapshot of the working tree serves all three (after a turn, the one its end checkpoint just took).
      const tree = await sharedWorkingTree(workspaceTarget(ws), since)
      const stat = await workspaceDiffStat(ws, tree)
      // Only a change is saved and sent: the same totals again would redraw every window for nothing.
      if (JSON.stringify(stat) !== JSON.stringify(ws.diffStat)) {
        ws.diffStat = stat
        this.store.save()
        this.broadcastState()
      }
      // The tree may have changed under recorded check results.
      await this.checks.refreshStale(workspaceId, tree)
      // #17: and under an auto review's findings.
      await this.autoReview.refreshStale(workspaceId, tree)
    } catch {
      // The worktree may be mid-operation; try again next time.
    }
  }

  /** Bring every workspace's stats up to date after a restart, one at a time. */
  async refreshAllDiffStats(): Promise<void> {
    for (const ws of this.store.state.workspaces) await this.refreshDiffStat(ws.id)
  }

  /** Older workspaces from before chat tabs need at least one open chat. */
  ensureChats(): void {
    for (const ws of this.store.state.workspaces) {
      if (ws.state === 'archived' || ws.state === 'history') continue
      const open = this.store.state.sessions.some((s) => s.workspaceId === ws.id && !s.closedAt)
      if (!open) this.sessions.createSession(ws.id)
    }
  }

  /** The settings as they are now, for the menu and tray, which need nothing else (snapshot() builds far more). */
  settings(): Settings {
    return this.store.state.settings
  }

  /**
   * The state the window shows. Repository files are read fresh unless `maxAgeMs` accepts answers that old (the
   * coalesced broadcasts, which come often while agents work, use REPO_FILES_MAX_AGE_MS).
   */
  snapshot(options: { maxAgeMs?: number } = {}): AppSnapshot {
    const { repos, workspaces, sessions, comments, settings } = this.store.state
    const spotlight = Object.fromEntries(
      repos.map((r) => [r.id, this.spotlight.workspaceFor(r.id)]).filter((e): e is [string, string] => Boolean(e[1]))
    )
    // #22: the Claude, Codex and Cursor keys are each agent's own now.
    const agentKeys = this.agentCatalog?.legacyKeyHints() ?? {}
    return {
      repos,
      workspaces,
      sessions,
      comments,
      settings,
      ...this.repoFiles(options.maxAgeMs ?? 0),
      agentKeys,
      agentKeyHints: this.agentCatalog?.keyHints() ?? {},
      instanceKeyHints: this.agentCatalog?.instanceKeyHints(settings.agentInstances) ?? {},
      spotlight,
      catalog: this.models.state(),
      agentCapabilities: agentCapabilitiesView(this.store.state.catalog.agents, this.store.state.declared),
      limits: this.store.state.limits ?? [],
      transfers: this.transfers.view(),
      pairedDevices: this.devices.list(),
      schedules: this.schedules.schedules,
      occurrences: this.schedules.occurrences,
      flowRuns: settings.flows ? this.flows.runs : [],
      organizations: this.store.state.organizations ?? [],
      labels: this.store.state.labels ?? [],
      memory: this.memory.statuses(),
      employees: this.employees.rosters(),
      employeeWork: this.employeeWork.views(),
      projects: this.projects.views(),
      employeeTriggers: this.employeeTriggers.view(),
      morningChecks: this.mornings.view(),
      platform: process.platform,
      homeDir: os.homedir(),
      screenReader: this.host.screenReader?.() ?? false,
      keepAwake: this.keepAwake.status,
      stopRecord: this.stopSafely?.record(),
      reconnected: this.store.state.reconnected,
      integrations: this.integrations.view(this.hostedMcp.view()),
      slackAsks: this.slack.asks(),
      appVersion: this.host.appInfo?.().version,
      update: this.updates.view()
    }
  }

  /**
   * What projects wait on the person for (docs/ai-employees.md §15), in words in `t`'s language: the tray and dock count
   * them, and each new one is a notification, the phone's push and Slack's "needs me".
   */
  projectAlerts(t = mainT(this.store.state.settings)): ProjectAlert[] {
    const items = projectAttention({ projects: this.projects.listed(), employeeWork: this.employeeWork.views() })
    if (!items.length) return []
    const rosters = this.employees.rosters()
    return items.map((item) => {
      const name = (id: string) => rosters[item.orgId]?.employees.find((e) => e.id === id)?.name || (id === item.project.pmId ? PROGRAM_MANAGER_NAME : id)
      const words = projectAttentionWords(item, t, name)
      return {
        id: item.id,
        key: item.key,
        orgId: item.orgId,
        projectId: item.project.id,
        channel: words.channel,
        text: words.text,
        since: item.since,
        repoId: item.project.repoId,
        ...(item.project.workspaceId ? { workspaceId: item.project.workspaceId } : {}),
        ...(item.employeeId ? { who: name(item.employeeId) } : {})
      }
    })
  }

  /** Something new a project waits on the person for: notified as a workspace that needs you is, opening its channel. */
  private projectAlert(alert: ProjectAlert): void {
    // The window's notification and the phone's push (index.ts hands every notify to the phone).
    this.host.broadcast({ type: 'notify', workspaceId: '', sessionId: '', title: alert.channel, body: alert.text, kind: 'attention', project: { orgId: alert.orgId, id: alert.projectId } })
    if (!this.slack.hasRules()) return
    void this.slack
      .projectEvent({ repoId: alert.repoId, ...(alert.workspaceId ? { workspaceId: alert.workspaceId } : {}), channel: alert.channel, who: alert.who ?? alert.channel, reason: alert.text, key: alert.key })
      .catch(() => undefined)
  }

  /** Slack rules for an agent's "needs you" and "finished" notifications. */
  private agentSlackEvent(kind: 'attention' | 'finished', workspaceId: string, sessionId: string, body: string): void {
    if (!this.slack.hasRules()) return
    const ws = this.store.state.workspaces.find((w) => w.id === workspaceId)
    const session = this.store.state.sessions.find((x) => x.id === sessionId)
    if (!ws || !session) return
    const turnId = session.turnId ?? session.lastTurn?.turnId ?? `${sessionId}:${Date.now()}`
    const agent = catalogAgent(session.agent)?.name ?? session.agent
    const requestId = kind === 'attention' ? this.sessions.pendingApprovals().filter((r) => r.sessionId === sessionId).at(-1)?.id : undefined
    void this.slack.agentEvent(kind === 'attention' ? 'agent-needs-me' : 'agent-finished', ws, { turnId, agent, reason: body, requestId }).catch(() => undefined)
  }

  /** A Linear issue for a repository, read with its Linear connection (never another account). */
  private async fetchLinearIssue(repoId: string, ref: string): Promise<{ issue: LinearIssue; connection: string; branch: string } | { problem: string }> {
    const link = findLinearLink(ref, { bareIds: true })
    if (!link) return { problem: 'That isn’t a Linear issue link or id (like ENG-123).' }
    const r = this.integrations.resolve(repoId, 'linear')
    if (r.state === 'broken') return { problem: this.integrations.brokenText(repoId, 'linear') }
    if (r.state !== 'ready') return { problem: 'This repository has no Linear connection. Add one in Settings → Connections → Integrations.' }
    const c = r.connection
    // A link names its workspace: one from another Linear is read with nothing.
    if (link.orgKey && c.identity?.orgKey && link.orgKey !== c.identity.orgKey) {
      const other = this.integrations.state().connections.find((x) => x.service === 'linear' && x.identity?.orgKey === link.orgKey)
      return { problem: `${link.identifier} is in ${other ? other.name : `the ${link.orgKey} Linear workspace`}, but this repository uses ${c.name}. Foreman won’t read it with another account.` }
    }
    const token = this.integrations.secret(c.id)
    if (!token) return { problem: `${c.name}’s key is missing. Replace it in Settings → Connections → Integrations.` }
    let issue: LinearIssue | null
    try {
      issue = await linearIssue(token, link.identifier)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (/refused/i.test(message)) this.integrations.markProblem(c.id, message)
      return { problem: message }
    }
    if (!issue) return { problem: `${link.identifier} isn’t in ${c.name}.` }
    const { settings } = this.store.state
    const prefix = await branchPrefix(settings.branchPrefixType, settings.branchPrefix, this.workspaces.accountFor(repoId)).catch(() => '')
    return { issue, connection: c.name, branch: linearBranch(prefix, issue) }
  }

  private slackToken(connectionId: string): string {
    const c = this.integrations.connection(connectionId)
    if (!c || c.service !== 'slack') throw new Error('That Slack connection no longer exists')
    const token = this.integrations.secret(connectionId)
    if (!token) throw new Error('This Slack connection has no token. Replace it in Settings → Connections → Integrations.')
    return token
  }

  // The ChatGPT sign-in in progress, if any: there is one at a time, and a new one replaces it.
  private codexSignInRun: CodexSignIn | undefined

  private async runCodexSignIn(): Promise<{ ok: boolean; error?: string; cancelled?: boolean }> {
    const t = mainT(this.store.state.settings)
    const env = this.environment.forAgent('codex')
    const binary = codexBinary(this.store.state.settings.codexExecutablePath, env)
    if (!binary) return { ok: false, error: t('agentSettings.codex.signInNotFound') }
    const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
    const launchEnv = binary.pathDirs.length ? { ...env, [pathKey]: [...binary.pathDirs, env[pathKey] ?? ''].filter(Boolean).join(path.delimiter) } : env
    this.codexSignInRun?.cancel()
    const signIn = startCodexSignIn({ file: binary.file, cwd: os.homedir(), env: launchEnv }, (url) => this.api.openExternal(url))
    this.codexSignInRun = signIn
    try {
      const result = await signIn.done
      if (result.ok) return { ok: true }
      if (result.cancelled) return { ok: false, cancelled: true }
      return { ok: false, error: result.timedOut ? t('agentSettings.codex.signInTimedOut') : result.error }
    } finally {
      if (this.codexSignInRun === signIn) this.codexSignInRun = undefined
    }
  }

  private loginCommand(name: string): string {
    const { settings } = this.store.state
    if (name === 'claude-login' || name === 'claude-logout' || name === 'claude-mcp' || name === 'claude-setup-token') {
      const claude = settings.claudeExecutablePath || bundledClaudeExecutable() || 'claude'
      if (name === 'claude-setup-token') return `${shellQuote(claude)} setup-token`
      // M18: Sign out beside Sign in.
      if (name === 'claude-logout') return `${shellQuote(claude)} auth logout`
      return name === 'claude-mcp' ? `${shellQuote(claude)} /mcp` : `${shellQuote(claude)} auth login`
    }
    if (name === 'gh-login') return 'gh auth login'
    // The bundled CLI when no path is set, as status and turns use; a bare `codex` only when none is bundled.
    const codex = codexBinary(settings.codexExecutablePath, this.environment.forAgent('codex'))?.file ?? 'codex'
    return `${shellQuote(codex)} ${name === 'codex-logout' ? 'logout' : 'login'}`
  }

  // ---- #130: an agent's other accounts ----

  /** One of the agent's other accounts, by id; a missing or another agent's one is refused. */
  /** The tab's armed usage-limit resume for this turn (a missed one doesn't count), for the runs that wait for it. */
  private armedResumeFor(sessionId: string, turnId?: string): { at: number } | undefined {
    const session = this.store.state.sessions.find((s) => s.id === sessionId)
    const resume = session?.limitResume
    if (!resume || resume.missed || resume.turnId !== (turnId ?? session?.lastTurn?.turnId)) return undefined
    return { at: Date.parse(resume.at) }
  }

  // When each account's windows were last read, so a status refresh doesn't read them again at once.
  private limitsReadAt = new Map<string, number>()

  /** Reads one account's usage windows through its agent (when it has a read that needs no turn) and keeps them. Never throws. */
  private async readLimits(agent: AgentKind, instance: AgentInstance | undefined, force: boolean): Promise<void> {
    const driver = driverFor(agent)
    if (!driver.limits || !staticCapabilities(agent)?.usage.limitWindows) return
    const key = `${agent}:${instance?.id ?? ''}`
    const last = this.limitsReadAt.get(key) ?? 0
    if (Date.now() - last < (force ? 20_000 : 5 * 60_000)) return
    this.limitsReadAt.set(key, Date.now())
    try {
      const env = this.environment.forAgent(agent, undefined, {}, instance)
      const path = executablePathFor(this.store.state.settings, agent, instance)
      // A read needs a signed-in account; an API key has no plan windows.
      const status = await driver.status(env, path)
      if (!status.ready || status.method === 'API key') return
      const windows = await driver.limits(env, path)
      if (windows.length) this.sessions.recordLimits(agent, instance?.id, windows, true)
    } catch {
      // Limits are advisory: a read that fails leaves what was known.
    }
  }

  /** A new label or a renamed one (shared/labels.ts changeLabel). */
  private saveLabel(input: LabelInput): Label {
    const changed = changeLabel(this.store.state.labels ?? [], input, () => `lb-${randomUUID().replace(/-/g, '').slice(0, 8)}`)
    this.store.state.labels = changed.labels
    this.changed()
    return changed.label
  }

  private instance(agent: string, id: string): AgentInstance {
    const resolved = resolveInstance(this.store.state.settings.agentInstances, agent, id)
    if (resolved.kind !== 'instance') throw new Error(mainT(this.store.state.settings)('agentAccounts.error.gone'))
    return resolved.instance
  }

  /** Checks an account as the Accounts dialog sends it; on success, the account as it is saved. */
  private checkInstance(input: AgentInstanceInput): AgentInstance {
    const t = mainT(this.store.state.settings)
    if (!input || typeof input !== 'object' || !takesInstances(input.agent)) throw new Error(t('agentAccounts.error.unsupported'))
    const fields = INSTANCE_FIELDS[input.agent]
    const label = typeof input.label === 'string' ? input.label.trim() : ''
    if (!label || label.length > MAX_INSTANCE_LABEL || /[\0\r\n]/.test(label)) throw new Error(t('agentAccounts.error.label', { max: MAX_INSTANCE_LABEL }))
    const others = this.store.state.settings.agentInstances.filter((i) => i.agent === input.agent && i.id !== input.id)
    if (others.some((i) => sameLabel(i.label, label)) || sameLabel(label, t('agentAccounts.default'))) throw new Error(t('agentAccounts.error.exists', { label }))
    const instance: AgentInstance = { id: input.id ?? `ai-${randomUUID().replace(/-/g, '').slice(0, 8)}`, agent: input.agent, label, auth: fields.login ? (input.auth === 'apiKey' ? 'apiKey' : 'cli') : 'apiKey' }
    const home = fields.homeEnv && typeof input.home === 'string' ? input.home.trim() : ''
    if (home) {
      const expanded = home === '~' || home.startsWith('~/') || home.startsWith('~\\') ? path.join(os.homedir(), home.slice(1)) : home
      if (!path.isAbsolute(expanded) || /[\0\r\n]/.test(expanded)) throw new Error(t('agentAccounts.error.home'))
      instance.home = path.resolve(expanded)
    }
    const binary = fields.path && typeof input.path === 'string' ? input.path.trim() : ''
    if (binary) {
      if (/[\0\r\n]/.test(binary)) throw new Error(t('agentAccounts.error.path'))
      instance.path = binary
    }
    const args = fields.args && Array.isArray(input.args) ? input.args.filter((a) => typeof a === 'string' && a.length > 0) : []
    if (args.length) {
      const problem = argsProblem(args)
      if (problem) throw new Error(t(problem.kind === 'reserved' ? 'agentAccounts.error.argReserved' : 'agentAccounts.error.argNotFlag', { arg: problem.arg }))
      instance.args = args
    }
    return instance
  }

  /**
   * #130: a Git backup's settings, accounts first so its loadouts can name them. The backup's accounts replace these;
   * the keys of any account that goes with them are forgotten (a backup never holds keys).
   */
  /** Foreman for Chrome: register the native-messaging host. Failure is logged, not thrown: the browser just can't connect yet. */
  private async registerBrowserHost(): Promise<void> {
    try {
      await this.host.installBrowserHost?.()
    } catch (err) {
      console.error('Foreman for Chrome: could not register the native-messaging host:', err)
    }
  }

  /** Foreman for Chrome: one browser tool call (foremanMcp.ts), in the workspace's browser. Blocked sites are refused before the extension sees them. */
  private async browserTool(workspaceId: string, tool: BrowserToolName, args: Record<string, unknown>): Promise<{ text?: string; png?: string }> {
    const settings = this.store.state.settings
    const ws = this.store.state.workspaces.find((w) => w.id === workspaceId)
    if (!ws) throw new Error('This workspace is gone.')
    const browser = browserFor(ws.browser, settings.browserDefault, this.browserLink.links())
    if (!browser) throw new Error('No browser is set up for this workspace. Ask the user to turn on Settings → Connections → Browser, install Foreman for Chrome and allow it.')
    const blocked = settings.browserBlocked ?? DEFAULT_BLOCKED_SITES
    const refuseUrl = (url: string): void => {
      if (!isBlockedUrl(url, blocked)) return
      let host = url
      try {
        host = new URL(url).hostname || url
      } catch {
        // Not a URL at all: named as given.
      }
      throw new Error(`Foreman blocks agents from ${host}.`)
    }
    const group = ws.id
    const call = (method: BrowserMethod, params: BrowserParams) => this.browserLink.call(browser.id, method, params)
    if ((tool === 'browser_open' || tool === 'browser_navigate') && typeof args.url === 'string') refuseUrl(args.url)
    if (typeof args.tabId === 'number') {
      // The extension answers { tabs: [...] } (shared/browserLink.ts); a tab that isn't in the group is refused by the extension itself.
      const listed = (await call('tabs', { group })) as { tabs?: BrowserTab[] } | null
      const tab = Array.isArray(listed?.tabs) ? listed.tabs.find((t) => t.tabId === args.tabId) : undefined
      if (tab) refuseUrl(tab.url)
    }
    const tabId = args.tabId as number
    switch (tool) {
      case 'browser_tabs':
        return { text: JSON.stringify(await call('tabs', { group })) }
      case 'browser_open':
        // Every workspace's group is titled Foreman (each keeps its own colour); the popup lists them by workspace.
        return { text: JSON.stringify(await call('open', { group, groupTitle: 'Foreman', url: args.url as string })) }
      case 'browser_navigate':
        return { text: JSON.stringify(await call('navigate', { group, tabId, url: args.url as string })) }
      case 'browser_snapshot': {
        const snap = (await call('snapshot', { group, tabId })) as BrowserSnapshot
        return { text: `Title: ${snap.title}\nURL: ${snap.url}\n\n${snap.text}` }
      }
      case 'browser_click':
        return { text: JSON.stringify(await call('click', { group, tabId, ref: args.ref as string })) }
      case 'browser_type':
        return { text: JSON.stringify(await call('type', { group, tabId, ref: args.ref as string, text: args.text as string, ...(args.submit === true ? { submit: true } : {}) })) }
      case 'browser_press':
        return { text: JSON.stringify(await call('press', { group, tabId, key: args.key as string })) }
      case 'browser_screenshot': {
        const shot: unknown = await call('screenshot', { group, tabId })
        const png = typeof shot === 'string' ? shot : (shot as { png?: unknown } | null)?.png
        if (typeof png !== 'string' || !png) throw new Error('The browser sent no screenshot.')
        return { png: png.replace(/^data:image\/png;base64,/, '') }
      }
      case 'browser_close':
        return { text: JSON.stringify(await call('close', { group, tabId })) }
    }
  }

  /**
   * A removed account's keys go, and so does every workspace's pick of it (#294: its later chats would only stop on it).
   * Called once the account is out of the settings, so its chats can go on with the default account.
   */
  private forgetInstance(id: string): void {
    this.secrets.forgetInstance(id)
    for (const ws of this.store.state.workspaces) {
      if (!ws.agentInstances || !Object.values(ws.agentInstances).includes(id)) continue
      const picks = Object.fromEntries(Object.entries(ws.agentInstances).filter(([, pick]) => pick !== id))
      ws.agentInstances = Object.keys(picks).length ? picks : undefined
    }
    this.sessions.releaseRemovedAccounts()
  }

  private async restoreSettings(patch: Partial<Settings>): Promise<Settings> {
    const { agentInstances, ...rest } = patch
    if (agentInstances !== undefined) {
      const next = parseAgentInstances(agentInstances)
      const gone = this.store.state.settings.agentInstances.filter((old) => !next.some((i) => i.id === old.id))
      this.store.state.settings.agentInstances = next
      for (const old of gone) this.forgetInstance(old.id)
    }
    return this.api.updateSettings(rest)
  }

  /** The command an account's sign-in terminal runs: Claude's or Codex's own login, in the account's config folder. */
  private instanceLogin(id: string): { env: Record<string, string>; command: string } {
    const found = this.store.state.settings.agentInstances.find((i) => i.id === id)
    if (!found) throw new Error(mainT(this.store.state.settings)('agentAccounts.error.gone'))
    const fields = INSTANCE_FIELDS[found.agent]
    if (!fields.login) throw new Error('Unknown command')
    const env = agentBaseEnv()
    if (fields.homeEnv && found.home) for (const name of [fields.homeEnv, ...fields.alsoHomeEnv]) env[name] = found.home
    const command = driverFor(found.agent).signInCommand?.(executablePathFor(this.store.state.settings, found.agent, found))
    if (!command) throw new Error('Unknown command')
    return { env, command }
  }

  // ---- the calls that start a turn for a tab, which a capped turn's `foreman` command makes with its cap (docs/agent-access.md §4) ----

  private async adoptWorktree(repoId: string, worktreePath: string, options: AdoptWorktreeOptions, cap?: TurnCap): Promise<Workspace> {
    const ws = await this.workspaces.adoptWorktree(repoId, worktreePath, options)
    const integrations = this.startingIntegrations(repoId, options.integrations)
    if (integrations) {
      ws.integrations = integrations
      this.store.save()
    }
    this.startChat(ws.id, options.prompt, options.loadout, options.templateId, undefined, cap ? { cap } : undefined, options.attachments, options.auto)
    return ws
  }

  private async sendReviewThreads(workspaceId: string, ids: string[], sessionId: string | undefined, cap?: TurnCap): Promise<string> {
    if (!ids.length) throw new Error('Select at least one review thread')
    const ws = this.workspaces.workspace(workspaceId)
    const pr = (await this.git.status(workspaceId)).pr
    if (!pr) throw new Error('No pull request found for this workspace')
    const threads = (await (await this.scm.forRepo(ws.repoId)).reviewThreads(ws, pr)).filter((t) => ids.includes(t.id) && !t.isResolved)
    if (threads.length !== new Set(ids).size) throw new Error('Some threads have changed or been resolved. Refresh the reviews and select them again.')
    const open = this.store.state.sessions.filter((s) => s.workspaceId === workspaceId && !s.closedAt)
    const session = sessionId ? open.find((s) => s.id === sessionId) : open[0] ?? this.sessions.createSession(workspaceId)
    if (!session) throw new Error('The selected chat is no longer open')
    const gitlab = pr.provider === 'gitlab'
    const content = reviewThreadsMarkdown(pr, threads)
    const attachment = await attachFromData(workspaceTarget(ws, { wake: true }), `${gitlab ? 'MR' : 'PR'} ${pr.number} review threads.md`, Buffer.from(content).toString('base64'))
    await this.sessions.send(session.id, `Address the selected ${gitlab ? 'GitLab' : 'GitHub'} review threads in the attached file. Check each suggestion against the current code and explain any you disagree with.`, { mode: 'queue', attachments: [attachment], ...(cap ? { cap } : {}) })
    this.prWatch.ackReviews(workspaceId)
    return session.id
  }

  /** Fix CI or resolve a moved base in the picked tab, or a new one ('new', or when none is open). */
  private async toTab(workspaceId: string, sessionId: string | undefined, action: 'fix-errors' | 'resolve-conflicts', cap?: TurnCap): Promise<string> {
    const open = this.store.state.sessions.filter((s) => s.workspaceId === workspaceId && !s.closedAt)
    const fresh = sessionId === 'new' || !open.length
    const target = fresh ? this.sessions.createSession(workspaceId) : (open.find((s) => s.id === sessionId) ?? open[0])
    try {
      await (cap ? this.git.run(workspaceId, action, target.id, cap) : this.git.run(workspaceId, action, target.id))
    } catch (err) {
      // Don't leave an empty tab behind when there was nothing to send.
      if (fresh) await this.sessions.closeSession(target.id).catch(() => undefined)
      throw err
    }
    if (action === 'fix-errors') this.prWatch.ackCi(workspaceId)
    else this.baseWatch.ack(workspaceId)
    return target.id
  }

  private async gitAction(workspaceId: string, action: GitActionKind, sessionId: string | undefined, cap?: TurnCap): Promise<SendReceipt | null> {
    const receipt = await (cap ? this.git.run(workspaceId, action, sessionId, cap) : this.git.run(workspaceId, action, sessionId))
    if (action === 'fix-errors') this.prWatch.ackCi(workspaceId)
    void this.refreshDiffStat(workspaceId)
    return receipt
  }

  /**
   * The Api as a `foreman` command from a capped turn calls it: every call that starts or queues a turn carries the cap
   * (lowered with what that turn continues, where it continues one); the rest is the Api as it is.
   */
  cappedApi(cap: TurnCap): Api {
    return {
      ...this.api,
      adoptWorktree: (repoId, worktreePath, options) => this.adoptWorktree(repoId, worktreePath, options, cap),
      sendReviewThreads: (workspaceId, ids, sessionId) => this.sendReviewThreads(workspaceId, ids, sessionId, cap),
      fixCi: (workspaceId, sessionId) => this.toTab(workspaceId, sessionId, 'fix-errors', cap),
      resolveBaseMoved: (workspaceId, sessionId) => this.toTab(workspaceId, sessionId, 'resolve-conflicts', cap),
      gitAction: (workspaceId, action, sessionId) => this.gitAction(workspaceId, action, sessionId, cap),
      cloudContinue: (sessionId) => this.cloudTurns.continueSession(sessionId, cap),
      sendNote: (sessionId) => this.sessions.sendNote(sessionId, cap),
      steerQueued: (sessionId, messageId) => this.sessions.steerQueued(sessionId, messageId, cap),
      resumeLimitNow: (sessionId) => this.limitResume.resumeNow(sessionId, cap),
      retryStopped: (turnId) => this.stopSafely.retry(turnId, cap),
      startHeldMessage: (workspaceId) => this.startHeldMessage(workspaceId, cap),
      createWorkspace: (repoId, options) => this.createFromOptions(repoId, options, { cap }),
      armLimitResume: async (sessionId, turnId) => {
        await this.limitResume.arm(sessionId, turnId, cap)
      },
      // A message sent this way is the capped turn's, not the user's.
      sendMessage: (sessionId, text, options) => this.sessions.send(sessionId, text, { ...options, cap })
    }
  }

  /** Checked before cloning or making anything: the organization a new repository is to join is there. */
  private joinable(organizationId: string | undefined): void {
    if (organizationId !== undefined && !this.store.state.organizations?.some((o) => o.id === organizationId)) throw new Error('Organization not found')
  }

  /**
   * A cloned or Quick-started repository, registered: in Personal, the folder it went in is where the next one starts;
   * made for an organization, it joins it and Personal's clone location stays as it was.
   */
  private async added(repo: Repo, parentDir: string, organizationId: string | undefined): Promise<Repo> {
    if (organizationId === undefined) {
      this.store.state.settings.cloneDirectory = parentDir
      return repo
    }
    await this.moveRepo(repo.id, organizationId)
    return repo
  }

  /**
   * Move a repository between spaces; one that joins an organization is given to its program manager
   * (EmployeeService.grantProgramManagerRepo), so a project there can start (docs/ai-employees.md §15). That is logged
   * when it fails, never thrown: the repository has moved, and Edit on her page still gives it.
   */
  private async moveRepo(repoId: string, organizationId: string | null): Promise<void> {
    this.organizations.moveRepo(repoId, organizationId)
    const org = organizationId ? this.store.state.organizations?.find((o) => o.id === organizationId) : undefined
    const repo = this.store.state.repos.find((r) => r.id === repoId)
    if (!org?.programManagerId || !org.memoryRepoId || !repo || repo.id === org.memoryRepoId) return
    try {
      await this.employees.grantProgramManagerRepo(org.id, repo.name)
    } catch (err) {
      console.warn(`[employees] couldn’t give ${org.name}’s program manager ${repo.name}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  readonly api: Api = {
    getSnapshot: async () => this.snapshot(),
    pickDirectory: () => this.host.pickDirectory(),
    pickFiles: () => this.host.pickFiles(),
    pickPath: (options) => this.host.pickPath(options),
    addRepo: (path, options) => this.workspaces.addRepo(path, undefined, { plain: Boolean(options?.plain) }),
    cloneRepo: async (url, parentDir, cloneId, account, organizationId) => {
      this.joinable(organizationId)
      // H1: Stop in the clone dialog ends it (cancelClone).
      const stop = new AbortController()
      this.clones.set(cloneId, stop)
      try {
        const dir = await cloneRepo(url, parentDir, (line) => this.host.broadcast({ type: 'clone-progress', cloneId, line }), account, stop.signal)
        return this.added(await this.workspaces.addRepo(dir, account), parentDir, organizationId)
      } finally {
        this.clones.delete(cloneId)
      }
    },
    cancelClone: async (cloneId) => {
      this.clones.get(cloneId)?.abort()
    },
    githubRepos: async (account) => {
      const protocol = await gitProtocol()
      try {
        return { repos: await githubRepos(account), protocol }
      } catch (err) {
        return { repos: [], protocol, error: err instanceof Error ? err.message : String(err) }
      }
    },
    quickStartRepo: async (parentDir, name, organizationId) => {
      this.joinable(organizationId)
      const dir = await quickStart(parentDir, name)
      return this.added(await this.workspaces.addRepo(dir), parentDir, organizationId)
    },
    quickStartRepoAs: async (parentDir, name, organizationId, identity) => {
      this.joinable(organizationId)
      try {
        const dir = await quickStart(parentDir, name, undefined, identity)
        return { ok: true, repo: await this.added(await this.workspaces.addRepo(dir), parentDir, organizationId) }
      } catch (err) {
        // H2: no Git name and email to commit with; the folder is gone again, and the dialog asks for them.
        if (err instanceof NeedsIdentityError) return { ok: false, reason: 'needs-identity' }
        throw err
      }
    },
    makeRepo: async (dir, identity) => {
      const made = await makeRepository(dir, identity)
      if (made.status === 'needs-identity') return { ok: false, reason: 'needs-identity' }
      return { ok: true, repo: await this.workspaces.addRepo(made.dir) }
    },
    forgetRecentRepo: async (repoPath) => {
      this.store.state.recentRepoPaths = this.store.state.recentRepoPaths.filter((p) => p !== repoPath)
      this.changed()
    },
    classifyFolders: (paths) => classifyFolders(paths, this.store.state.repos, this.store.state.settings.workspacesRoot),
    takeLaunchFolders: async () => this.launchFolders.splice(0),
    updateRepo: async (id, patch) => this.workspaces.updateRepo(id, patch),
    removeRepo: async (id) => {
      if (this.store.state.workspaces.some((w) => w.repoId === id && this.sessions.isRunning(w.id))) {
        throw new Error('Stop the agents in this repository first')
      }
      for (const ws of this.store.state.workspaces.filter((w) => w.repoId === id)) {
        this.ptys.killWorkspace(ws.id)
        this.terminals.forget(ws.id)
        if (this.spotlight.isActive(ws.id)) await this.spotlight.stop(this.workspaces.repo(id))
      }
      await this.workspaces.removeRepo(id)
      this.secrets.forgetRepo(id)
      // An organization whose memory repository this was has none now; the folder stays where it is.
      this.organizations.repoRemoved(id)
    },
    createOrganization: (input) => this.organizations.create(input),
    renameOrganization: async (id, name) => this.organizations.rename(id, name),
    setOrganizationIcon: async (id, icon) => this.organizations.setIcon(id, icon),
    deleteOrganization: async (id) => {
      // H8: its employees' work stops first; the organization's repositories stay on disk and move to Personal.
      await this.employeeWork.stopOrganization(id, 'The organization was deleted.')
      this.organizations.delete(id)
    },
    moveRepoToSpace: (repoId, organizationId) => this.moveRepo(repoId, organizationId),
    setOrganizationMemory: (organizationId, memory) => this.organizations.setMemory(organizationId, memory),
    linkOrganizationMemory: (organizationId, link) => this.memoryLink.link(organizationId, link),
    unlinkOrganizationMemory: (organizationId) => this.memoryLink.unlink(organizationId),
    pushOrganizationMemory: (organizationId) => this.memoryLink.pushNow(organizationId),
    memoryStatus: (organizationId) => this.memory.status(organizationId),
    memoryTree: (organizationId) => this.memory.tree(organizationId),
    memoryReadFile: (organizationId, path, commit) => this.memory.read(organizationId, path, commit == null ? {} : { commit }),
    memoryOpenFile: async (organizationId, path) => this.openFile(this.memory.filePath(organizationId, path), 'open'),
    openMemoryAt: async (organizationId, file, commit) => this.openFile(await this.memory.writeAt(organizationId, file, commit, path.join(os.tmpdir(), MEMORY_VIEWS_DIR)), 'open'),
    memoryFileHistory: (organizationId, path) => this.memory.history(organizationId, path),
    memorySearch: (organizationId, query) => this.memory.search(organizationId, query),
    memoryWriteFile: (organizationId, path, text, expectedBlob) => this.memory.writeAsPerson(organizationId, path, text, expectedBlob),
    memoryAcceptForeign: (organizationId) => this.memory.acceptForeign(organizationId),
    listEmployees: (organizationId) => this.employees.list(organizationId),
    generateEmployeeDraft: (organizationId, input) => this.employees.generate(organizationId, input),
    refineEmployeeDraft: (organizationId, draft, request) => this.employees.refine(organizationId, draft, request),
    writePrompt: (input) =>
      writePrompt(
        {
          privacyMode: () => Boolean(this.store.state.settings.privacyMode),
          locale: () => mainLocale(this.store.state.settings),
          draft: (request) => this.promptDraft(request),
          // The repository's own folder on this computer, never one the renderer names.
          repoRoot: (repoId) => {
            const root = this.store.state.repos.find((r) => r.id === repoId)?.rootPath
            return root && existsSync(root) ? root : null
          }
        },
        input
      ),
    createEmployee: (organizationId, definition, options) => this.employees.create(organizationId, definition, options),
    addTemplateEmployee: (organizationId, templateId) => this.employees.addTemplate(organizationId, templateId),
    updateEmployee: (organizationId, id, definition, expectedBlob, expectedPromptBlob) => this.employees.update(organizationId, id, definition, expectedBlob, expectedPromptBlob),
    approveEmployee: (organizationId, id, expectedFingerprint) => this.employees.approve(organizationId, id, expectedFingerprint),
    pauseEmployee: (organizationId, id) => this.employees.pause(organizationId, id),
    resumeEmployee: (organizationId, id) => this.employees.resume(organizationId, id),
    retireEmployee: (organizationId, id) => this.employees.retire(organizationId, id),
    bringBackEmployee: (organizationId, id) => this.employees.bringBack(organizationId, id),
    employeeLearned: (organizationId, employeeId) => this.tidyUps.view(organizationId, employeeId),
    tidyEmployeeMemory: (organizationId, employeeId) => this.tidyUps.tidyNow(organizationId, employeeId),
    undoEmployeeTidyUp: (organizationId, employeeId) => this.tidyUps.undo(organizationId, employeeId),
    forgetLearnedLine: (organizationId, employeeId, line, blob) => this.tidyUps.forget(organizationId, employeeId, line, blob),
    setOrganizationLearning: async (organizationId, on) => this.tidyUps.setEnabled(organizationId, on),
    setMorningCheck: async (organizationId, patch) => this.mornings.set(organizationId, patch ?? {}),
    employeeSkills: (organizationId, employeeId) => this.skills.list(organizationId, employeeId),
    saveEmployeeSkill: (organizationId, employeeId, skill, expectedBlob, previousName) => this.skills.save(organizationId, employeeId, skill, expectedBlob ?? null, previousName),
    removeEmployeeSkill: (organizationId, employeeId, name, expectedBlob) => this.skills.remove(organizationId, employeeId, name, expectedBlob),
    setEmployeeTriggerOff: async (organizationId, employeeId, triggerId, off) => {
      this.employeeTriggers.setOff(organizationId, employeeId, triggerId, off === true)
    },
    askEmployee: (organizationId, employeeId, input) => this.employeeWork.ask(organizationId, employeeId, input),
    runEmployeeNow: (organizationId, employeeId, input) => this.employeeWork.runNow(organizationId, employeeId, input ?? {}),
    listEmployeeTasks: async (organizationId, employeeId, options) => this.employeeWork.tasks(organizationId, employeeId, options),
    listEmployeeRuns: async (organizationId, employeeId, taskId) => this.employeeWork.runs(organizationId, employeeId, taskId),
    stopEmployeeRun: (runId) => this.employeeWork.stop(runId),
    retryEmployeeTask: (taskId) => this.employeeWork.retry(taskId),
    cancelEmployeeTask: (taskId) => this.employeeWork.cancel(taskId),
    answerEmployeeQuestion: (taskId, questionId, answer) => this.employeeWork.answerQuestion(taskId, questionId, answer),
    keepMemoryProposal: (organizationId, proposalId, edited) => this.employeeWork.keepProposal(organizationId, proposalId, typeof edited === 'string' ? edited : undefined),
    retireMemoryProposal: (organizationId, proposalId) => this.employeeWork.retireProposal(organizationId, proposalId),
    employeeTaskChain: async (taskId) => this.employeeWork.chain(taskId),
    raiseEmployeeRootLimit: (rootId) => this.employeeWork.raiseRootLimit(rootId),
    sendEmployeeAction: (actionId, options) => this.employeeActions.send(actionId, options ?? {}),
    skipEmployeeAction: async (actionId) => this.employeeActions.skip(actionId),
    confirmEmployeeAction: async (actionId) => this.employeeActions.confirmArrived(actionId),
    askEmployeeFollowUp: (taskId, question) => this.employeeWork.askFollowUp(taskId, question),
    startProject: (organizationId, input) => this.projects.start(organizationId, input),
    decideProject: (projectId, waitId, decision, note, options) => this.projects.decide(projectId, waitId, decision, note, options),
    undoProjectDecision: (projectId, at) => this.projects.undoDecision(projectId, at),
    answerProject: (projectId, waitId, answers, options) => this.projects.answer(projectId, waitId, answers, options),
    pauseProject: (projectId, paused) => this.projects.setPaused(projectId, paused),
    stopProject: (projectId) => this.projects.stop(projectId),
    listChannels: async (organizationId) => this.projects.all(organizationId),
    renameProject: (projectId, name) => this.projects.rename(projectId, name),
    archiveProject: (projectId, archived) => this.projects.setArchived(projectId, archived),
    deleteProject: (projectId, options) => this.projects.remove(projectId, options ?? {}),
    noteProject: (projectId, text) => this.projects.addNote(projectId, text),
    skipFollowedLine: (projectId, line, skip) => this.projects.skipFollowed(projectId, line, skip),
    stopFollowingPullRequest: (projectId) => this.projects.stopFollowing(projectId),
    resumeFollowingPullRequest: (projectId) => this.projects.resumeFollowing(projectId),
    askProjectFollowUp: (projectId, employeeId, question) => this.projects.askFollowUp(projectId, employeeId, question),
    addProgramManager: (organizationId) => this.organizations.ensureProgramManager(organizationId),
    setOrganizationLead: async (organizationId, employeeId) => {
      // Only one of the organization's own employees, as its memory repository has them now.
      if (employeeId !== null) await this.employees.current(organizationId, employeeId)
      const org = this.organizations.setLead(organizationId, employeeId)
      return org
    },
    updateRepoSettings: async (repoId, patch) => {
      const result = await this.workspaces.updateRepoSettings(repoId, patch)
      // Opting in takes the first look right away.
      if (patch.warnBaseMoved) void this.baseWatch.poll(repoId)
      // Get started: agents allowed to start workspaces and queue messages (the MCP delegation opt-in).
      if (patch.agentsMayStart === true) this.recordMilestone('mcp')
      return result
    },
    listBranches: (repoId, options) => this.workspaces.listBranches(repoId, options),
    listRemotes: async (repoId) => {
      const out = await git(this.workspaces.repo(repoId).rootPath, ['remote'], { allowFail: true })
      return out.stdout.split('\n').map((r) => r.trim()).filter(Boolean)
    },
    previewFilesToCopy: (repoId, patterns) => this.workspaces.previewFilesToCopy(repoId, patterns),
    detectRepoIcon: (repoId) => this.repoIcons.detectFile(this.workspaces.repo(repoId)),
    openRepoSettingsFile: async (repoId) => {
      const repo = this.workspaces.repo(repoId)
      const inUse = this.workspaces.resolvedSettings(repoId).sharedFile
      const file = inUse ?? path.join(repo.rootPath, '.foreman', 'settings.toml')
      if (!existsSync(file)) {
        await mkdir(path.dirname(file), { recursive: true })
        await writeFile(file, SETTINGS_TEMPLATE)
        this.revalidateRepoFiles()
        this.broadcastState()
      }
      await this.openInEditor(file)
    },

    envView: async (scope) => this.environment.view(this.scopeOf(scope)),
    setEnvVars: async (scope, changes) => {
      const target = this.scopeOf(scope)
      const writes: [string, string | null][] = []
      for (const change of changes) {
        if (!ENV_NAME.test(change.key)) throw new Error(`Invalid variable name: ${change.key}`)
        if (change.previousKey && change.previousKey !== change.key) writes.push([change.previousKey, null])
        writes.push([change.key, change.value])
      }
      this.secrets.setMany(target, writes)
      this.broadcastState()
      const keys = new Set(writes.map(([key]) => key))
      const stale = new Set<AgentKind>()
      if (keys.has('ANTHROPIC_API_KEY') || keys.has('ANTHROPIC_AUTH_TOKEN')) stale.add('claude')
      if (keys.has('CODEX_API_KEY') || keys.has('OPENAI_BASE_URL')) stale.add('codex')
      if (keys.has('CURSOR_API_KEY')) stale.add('cursor')
      if (stale.size && target.kind === 'user') void this.models.refreshAll([...stale])
    },
    revealEnvVar: async (scope, key, layer) => this.environment.reveal(this.scopeOf(scope), key, layer) ?? null,
    setEnvFiles: async (scope, files) => {
      const target = this.scopeOf(scope)
      const tidy = [...new Set(files.map((f) => this.tidyEnvFile(target, f)).filter(Boolean))]
      if (target.kind === 'user') {
        this.store.state.settings.envFiles = tidy
        this.changed()
      } else {
        this.workspaces.updateRepoSettings(target.repoId, { envFiles: tidy.length ? tidy : null })
      }
    },
    // #22: into the agent's own key now, still never replacing a saved one.
    importKeyFromShell: async (name: AgentKeyName) => this.agentCatalog.importKey(LEGACY_AGENT_KEYS.find((k) => k.envVar === name)?.agent ?? ''),
    opencodeProviders: async () => {
      const saved = this.secrets.providerKeys()
      return PROVIDER_KEYS.map((p) => ({ envVar: p.envVar, saved: Boolean(saved[p.envVar]), detected: Boolean(process.env[p.envVar]) }))
    },
    setProviderKey: async (envVar, value) => {
      if (!ENV_NAME.test(envVar)) throw new Error(`Invalid variable name: ${envVar}`)
      this.secrets.setProviderKey(envVar, value)
      void this.models.refresh('opencode')
    },

    githubAccounts: async () => {
      // Fresh tokens too: the user may have just signed in or out.
      forgetAccountTokens()
      return githubAccounts()
    },
    detectRepoAccount: (repoId, save) => this.workspaces.detectRepoAccount(repoId, save),
    remoteUrl: (repoId) => this.workspaces.remoteUrl(repoId),
    githubStatus: () => githubStatus(this.store.state.settings.githubAuth, Boolean(this.secrets.appSecret('GH_TOKEN'))),

    // ---- Integrations ----
    addConnection: (input) => this.integrations.addConnection(input),
    updateConnection: (id, patch) => this.integrations.updateConnection(id, patch),
    checkConnection: (id) => this.integrations.checkConnection(id),
    cancelConnectionSignIn: async () => this.integrations.cancelSignIn(),
    connectionRemovalImpact: async (id) => this.integrations.removalImpact(id),
    removeConnection: async (id) => {
      this.slackPeopleCache.delete(id)
      this.integrations.removeConnection(id)
    },
    setIntegrationDefault: async (service, id) => this.integrations.setDefault(service, id),
    repoIntegrations: (repoId) => this.integrations.repoView(repoId),
    setRepoIntegration: async (repoId, service, choice) => this.integrations.setRepoChoice(repoId, service, choice),
    setRepoIntegrationOptions: async (repoId, options) => this.integrations.setRepoOptions(repoId, options),
    setWorkspaceIntegration: async (workspaceId, service, on) => {
      if (!AGENT_TOOL_SERVICES.includes(service)) throw new Error('That integration can’t be switched per workspace')
      const ws = this.workspaces.workspace(workspaceId)
      ws.integrations = { ...ws.integrations, [service]: Boolean(on) }
      // An idle MCP status check started with the old set; the next one starts afresh.
      this.sessions.workspaceIntegrationsChanged(workspaceId)
      this.changed()
    },
    applyConnectionToRepos: async (connectionId, repoIds) => this.integrations.applyToRepos(connectionId, repoIds),
    acceptIntegrationSuggestion: async (repoId) => this.integrations.acceptSuggestion(repoId),
    importRepoGithubToken: async (repoId) => {
      const env = this.environment.repoGithubToken(repoId)
      if (!env) return { ok: false, error: 'This repository has no GH_TOKEN of its own.' }
      const added = await this.integrations.addConnection({ service: 'github', auth: { kind: 'token' }, token: env.value, name: `GitHub token from ${path.basename(env.from)}`, allowDuplicate: true })
      if (added.ok) this.integrations.setRepoChoice(repoId, 'github', added.connection.id)
      return added
    },
    integrationActivity: async (repoId) => this.bridge.activity(repoId),
    integrationToolCosts: (repoId) => this.bridge.toolCosts(repoId),
    // Hosted MCP servers (docs/hosted-mcp.md).
    probeMcpServer: (url) => this.hostedMcp.probe(url),
    addMcpServer: (input) => this.hostedMcp.add(input),
    signInMcpServer: (id) => this.hostedMcp.signIn(id),
    cancelMcpSignIn: async (id) => this.hostedMcp.cancelSignIn(id),
    updateMcpServer: (id, patch) => this.hostedMcp.update(id, patch ?? {}),
    refreshMcpTools: (id) => this.hostedMcp.refreshTools(id),
    removeMcpServer: (id) => this.hostedMcp.remove(id),
    repoMcpServers: async (repoId) => this.hostedMcp.repoView(repoId),
    setRepoMcpServer: async (repoId, serverId, options) => {
      this.hostedMcp.setRepo(repoId, serverId, options ?? {})
      // An idle MCP status check started with the old set; the next one starts afresh.
      for (const ws of this.store.state.workspaces) if (ws.repoId === repoId) this.sessions.workspaceIntegrationsChanged(ws.id)
    },
    applyMcpServerToRepos: async (serverId, repoIds) => this.hostedMcp.applyToRepos(serverId, Array.isArray(repoIds) ? repoIds : []),
    ghAccountsForIntegrations: async () => {
      forgetAccountTokens()
      const accounts = await githubAccounts().catch(() => [])
      const connections = this.integrations.state().connections
      return accounts.map((a) => ({ login: a.login, active: a.active, connected: connections.some((c) => c.auth.kind === 'gh-account' && c.auth.login === a.login) }))
    },
    slackManifest: async () => ({ url: slackManifestUrl(), json: JSON.stringify(slackManifest(), null, 2) }),
    slackPeople: async (connectionId, query) => {
      const token = this.slackToken(connectionId)
      const q = query.trim().toLowerCase()
      if (q.includes('@') && /^[^\s@]+@[^\s@]+$/.test(q)) {
        const one = await slackUserByEmail(token, q)
        return one ? [one] : []
      }
      let hit = this.slackPeopleCache.get(connectionId)
      if (!hit || Date.now() - hit.at > 10 * 60_000) {
        hit = { at: Date.now(), people: await slackPeople(token) }
        this.slackPeopleCache.set(connectionId, hit)
      }
      return hit.people.filter((p) => !q || p.name.toLowerCase().includes(q) || p.handle.toLowerCase().includes(q) || (p.email ?? '').toLowerCase().includes(q)).slice(0, 20)
    },
    slackChannels: async (connectionId) => slackChannels(this.slackToken(connectionId)),
    saveSlackRule: async (rule) => this.integrations.saveRule(rule),
    consentSlackRule: async (id) => this.integrations.consentRule(id),
    deleteSlackRule: async (id) => this.integrations.deleteRule(id),
    linkPerson: async (link) => this.integrations.linkPerson(link),
    unlinkPerson: async (githubLogin, slackTeamId) => this.integrations.unlinkPerson(githubLogin, slackTeamId),
    slackDeliveries: async (connectionId) => this.slack.list(connectionId),
    answerSlackAsk: (id, action, text) => this.slack.answer(id, action, text),
    resendSlackDelivery: (id) => this.slack.resend(id),
    linearMyIssues: async (repoId) => {
      const r = this.integrations.resolve(repoId, 'linear')
      if (r.state === 'broken') return { error: this.integrations.brokenText(repoId, 'linear') }
      if (r.state !== 'ready') return { error: 'This repository has no Linear connection.' }
      const token = this.integrations.secret(r.connection.id)
      if (!token) return { error: `${r.connection.name}’s key is missing.` }
      try {
        return { issues: await linearMyIssues(token), connection: r.connection.name }
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) }
      }
    },
    resolveLinearLink: async (repoId, ref): Promise<LinearLinkInfo> => {
      const found = await this.fetchLinearIssue(repoId, ref)
      if ('problem' in found) return { problem: found.problem }
      const { comments: _comments, ...issue } = found.issue
      return { issue, connection: found.connection, branch: found.branch }
    },
    gitlabHosts: async () => ({ hosts: await this.gitlabHostRows(), glab: await glabInstalled() }),
    testGitlabHost: async (url, token) => {
      try {
        return token?.trim() ? (await probeGitlab(normalizeGitlabHost(url), token.trim())).result : await testConnection(this.gitlabApi(url))
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    saveGitlabToken: async (url, token) => {
      if (token === null) {
        this.secrets.setAppSecret(gitlabTokenKey(normalizeGitlabHost(url).host), null)
        this.scm.forget()
        return null
      }
      if (!token.trim()) throw new Error('Paste a token first')
      return this.saveGitlabToken(url, token)
    },
    removeGitlabHost: async (hostName) => {
      const host = normalizeGitlabHost(hostName)
      this.secrets.setAppSecret(gitlabTokenKey(host.host), null)
      const configured = this.store.state.settings.gitlabHosts ?? []
      const next = configured.filter((entry) => { try { return normalizeGitlabHost(entry).host !== host.host } catch { return false } })
      if (next.length !== configured.length) {
        this.store.state.settings.gitlabHosts = next
        this.store.save()
        this.broadcastState()
      }
      this.scm.forget()
    },
    useGlabToken: async (url) => {
      const host = normalizeGitlabHost(url)
      return this.saveGitlabToken(host.url, await readGlabToken(host.host.replace(/:\d+$/, '')))
    },
    setGithubToken: async (token) => {
      this.secrets.setAppSecret('GH_TOKEN', token)
      this.applySettings()
    },
    whichBinary: async (name) => findOnPath(name),
    fullDiskAccess: async () => {
      if (process.platform !== 'darwin') return null
      try {
        // Readable only by apps with Full Disk Access.
        accessSync(path.join(os.homedir(), 'Library', 'Application Support', 'com.apple.TCC', 'TCC.db'), constants.R_OK)
        return true
      } catch {
        return false
      }
    },
    openFullDiskAccessSettings: async () => {
      if (process.platform !== 'darwin') return
      await this.host.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles')
    },
    resourceUsage: async () => ({ ...this.host.metrics(), workspaces: await this.processUsage.usage() }),
    // Report a problem → Save diagnostics…: the bundle, redacted, written where the user chooses. Null when they cancel.
    saveDiagnostics: async () => {
      if (!this.host.diagnosticsBundle) throw new Error('Diagnostics are not available here')
      const file = await this.host.pickPath({ title: mainT(this.store.state.settings)('report.saveDiagnosticsTitle'), kind: 'save', defaultPath: diagnosticsFileName() })
      if (!file) return null
      await writeDiagnostics(file, await this.host.diagnosticsBundle())
      return file
    },
    cliStatus: async () => {
      const status = await cliStatus({ shim: this.host.cliShim() })
      this.cliInstalled = status.installed
      return status
    },
    installCli: async () => {
      const status = await installCli({ shim: this.host.cliShim(), runAsAdmin: macAdmin })
      this.cliInstalled = status.installed
      return status
    },

    createWorkspace: (repoId, options) => this.createFromOptions(repoId, options),
    mobileInfo: async () => this.requireMobile().info(),
    mobileConfigure: async (enabled, url) => {
      const info = await this.requireMobile().configure(enabled, url)
      // M19: Settings → Remote access reads these settings from the snapshot, so its blocked state clears at once.
      this.changed()
      return info
    },
    mobileConfigureLan: (enabled, address) => this.requireMobile().configureLan(enabled, address),
    mobileStartPairing: (mode) => this.requireMobile().startPairing(mode),
    mobileApprovePairing: async (id, allow, access) => this.requireMobile().approve(id, allow, access),
    mobileRevokeDevice: async (id) => this.requireMobile().revoke(id),
    connectHubInfo: () => this.requireConnectHub().describe(),
    connectHubRegister: (hubUrl, code) => this.requireConnectHub().register(hubUrl, code),
    connectHubLeave: () => this.requireConnectHub().leave(),
    connectHubSignIn: () => this.requireConnectHub().signIn(),
    connectHubCancelSignIn: async () => this.requireConnectHub().cancelSignIn(),
    agentAccessInfo: async () => this.requireAgentAccess().info(),
    agentAccessConfigure: async (enabled, port) => {
      const service = this.requireAgentAccess()
      await this.configureAgentAccess(enabled, port)
      // The two settings changed with it: Settings, search and the CLI read them from the snapshot.
      this.broadcastState()
      return service.info()
    },
    agentAccessApprove: async (id, code, level) => this.requireAgentAccess().approve(id, code, level),
    agentAccessDeny: async (id) => this.requireAgentAccess().deny(id),
    agentAccessRevoke: async (grantId) => this.requireAgentAccess().revoke(grantId),
    devicesInfo: async () => this.devicesInfo(),
    setAcceptHandOffs: async (on, port) => {
      const settings = this.store.state.settings
      settings.acceptHandOffs = on
      if (port !== undefined) {
        if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Pick a port between 1024 and 65535.')
        if (port !== settings.devicePort) await this.net.close()
        settings.devicePort = port
      }
      await this.applyDeviceListening()
      this.changed()
      return this.devicesInfo()
    },
    showPairingCode: async () => {
      this.devices.showCode(this.store.state.settings.devicePort)
      try {
        await this.applyDeviceListening()
      } catch (err) {
        this.devices.cancelCode()
        throw err
      }
      return this.devicesInfo()
    },
    cancelPairingCode: async () => {
      this.devices.cancelCode()
      await this.applyDeviceListening()
    },
    pairWith: async (host, port, code) => {
      if (!/^\d{6}$/.test(code.trim())) throw new Error('The code is 6 digits.')
      const result = await this.net.pairWith(host.trim(), port, code.trim())
      return this.devices.add(result, host.trim(), result.peer.port ?? port)
    },
    unpairDevice: async (id) => this.devices.forget(id),
    setRemoteControl: async (allow, ask) => {
      if (typeof allow !== 'boolean' || typeof ask !== 'boolean') throw new Error('Remote control settings are on or off.')
      const settings = this.store.state.settings
      settings.allowRemoteControl = allow
      settings.remoteControlAsk = ask
      this.store.save()
      this.remoteHost.refresh((id) => Boolean(this.devices.find(id)))
      await this.applyDeviceListening()
      this.changed()
      return this.devicesInfo()
    },
    computers: async () => this.remote.view_(),
    viewComputer: (deviceId, open) => this.remote.view(deviceId, open),
    answerControlRequest: async (requestId, allow) => this.remoteHost.answer(requestId, allow),
    disconnectController: async (deviceId) => this.remoteHost.disconnect(deviceId),
    pingDevice: async (id) => {
      const state = await this.net.send(id, { type: 'status', transferId: 'ping' }, undefined, { timeoutMs: 4000 }).then(() => true, () => false)
      this.changed()
      return state
    },
    startHandOffTo: (workspaceId, deviceId) => this.transfers.start(workspaceId, deviceId),
    cancelHandOff: async (id) => this.transfers.cancelHandOff(id),
    reconcileHandOff: (id, choice) => this.transfers.reconcile(id, choice),
    saveSchedule: async (input, id, shown) => this.saveSchedule(input, id, shown),
    approveSchedule: async (id, shown) => {
      const inputs = this.inputsOrThrow(id)
      assertFingerprintShown(shown, fingerprintOf(inputs))
      this.schedules.approve(id, inputs)
    },
    scheduleFingerprint: async (input) => this.scheduleFingerprintView(input),
    pauseSchedule: async (id) => this.schedules.pause(id),
    runScheduleNow: async (id) => this.schedules.runNow(id),
    resumeSchedule: async (id) => this.schedules.resume(id),
    deleteSchedule: async (id) => this.schedules.remove(id),
    stopScheduledRun: (occurrenceId) => this.schedules.stopRun(occurrenceId),
    listFlows: async (repoId) => this.listFlows(repoId),
    savePersonalFlow: async (input) => this.savePersonalFlow(input),
    deletePersonalFlow: async (id) => this.deletePersonalFlow(id),
    listPersonas: async (repoId) => this.listPersonas(repoId),
    savePersonalPersona: async (input) => this.savePersonalPersona(input),
    deletePersonalPersona: async (id) => this.deletePersonalPersona(id),
    factoryOverview: async () => factoryOverview(this.factory, Boolean(this.store.state.settings.flows)),
    factoryDetail: async (input) => factoryDetail(this.factory, Boolean(this.store.state.settings.flows), input),
    factorySetup: () => this.factoryWindow.setup(),
    factoryAct: (action) => this.factoryWindow.act(action),
    factoryInspect: (input) => this.factoryWindow.inspect(input),
    factoryProfileCheck: (input) => this.factoryWindow.profileCheck(input),
    factoryPublishView: (input) => this.factoryWindow.publishView(input),
    flowRunPreview: async (input) => this.flowRunPreview(input),
    startFlowRun: async (input) => this.startFlowRun(input),
    stopFlowRun: async (runId) => {
      this.flowsOn()
      await this.flows.stopRun(runId)
    },
    listFlowRuns: async (repoId) => {
      this.flowsOn()
      return this.flows.list(repoId)
    },
    workspaceLineage: async (workspaceId, lens) => {
      this.flowsOn()
      if (!LINEAGE_LENSES.includes(lens)) throw new Error('A lens is run, context, memory or data.')
      const locale = mainLocale(this.store.state.settings)
      const graph = lineageGraph(await lineageInput(this.lineageSources(), workspaceId), lens, { t: createT(locale), locale })
      // Drawn top to bottom for the Lineage tab in the side panel; `foreman workspace lineage --mermaid` draws its own, left to right.
      return { graph, outline: lineageOutline(graph), mermaid: flowMermaid(graph, { direction: 'TB' }), gaps: graph.gaps }
    },
    lineageFlowDraft: async (workspaceId) => {
      this.flowsOn()
      return draftFlowFromLineage(lineageGraph(await lineageInput(this.lineageSources(), workspaceId), 'run'))
    },
    armLimitResume: async (sessionId, turnId) => {
      await this.limitResume.arm(sessionId, turnId)
    },
    cancelLimitResume: async (sessionId) => this.limitResume.cancel(sessionId),
    resumeLimitNow: (sessionId) => this.limitResume.resumeNow(sessionId),
    resolveGithubLink: (repoId, url) => this.resolveLink(repoId, url),
    adoptWorktree: (repoId, worktreePath, options) => this.adoptWorktree(repoId, worktreePath, options),
    listWorktrees: (repoId) => this.workspaces.listWorktrees(repoId),
    updateWorkspace: async (id, patch) => this.workspaces.updateWorkspace(id, patch),
    archivedWork: async (ids) => Promise.all(ids.map((id) => this.workspaces.archivedWork(id))),
    deleteArchived: async (ids) => {
      for (const id of ids) await this.workspaces.deleteArchived(id)
    },
    keepArchived: async (id, keep) => this.workspaces.keepArchived(id, keep),
    startCompare: (workspaceId, request) => this.compare.start(workspaceId, request),
    archiveCompareOthers: (compareId, keepWorkspaceId) => this.compare.archiveOthers(compareId, keepWorkspaceId),
    archiveWorkspace: (id, deleteBranch, options) => this.stopSafely.archive(id, deleteBranch, options),
    // #1 Stop safely.
    archivePreview: (id) => this.stopSafely.archivePreview(id),
    // O18 Docker cleanup on archive.
    dockerContainers: (workspaceId) => this.workspaces.dockerContainers(workspaceId),
    removeDockerContainers: (workspaceId) => this.workspaces.removeDockerContainers(workspaceId),
    dismissDockerLeft: async (workspaceId) => this.workspaces.dismissDockerLeft(workspaceId),
    dismissArchiveStopped: async (workspaceId) => this.workspaces.dismissArchiveStopped(workspaceId),
    // G3 · #13: an archived workspace's kept diff, and a new workspace from one of its chats.
    archivedDiff: (workspaceId) => this.workspaces.archivedDiff(workspaceId),
    forkArchivedChat: (sessionId) => this.forkArchivedChat(sessionId),
    quitPlan: async () => this.stopSafely.plan(),
    quitNow: async () => this.stopSafely.quitNow(),
    quitWhenFinished: async () => this.stopSafely.quitWhenFinished(),
    cancelQuit: async () => this.stopSafely.cancelQuit(),
    quitKeepRunning: () => this.stopSafely.quitKeepRunning(),
    dismissReconnected: async () => this.agentHost.dismissReconnected(),
    checkForUpdates: () => this.updates.check(),
    dismissUpdate: async (skip) => this.updates.dismiss(Boolean(skip)),
    downloadUpdate: () => this.updates.download(),
    stopUpdateDownload: async () => this.updates.stopDownload(),
    installUpdateOnQuit: async (on) => this.updates.installOnQuit(Boolean(on)),
    restartToUpdate: async (whenIdle) => this.restartToUpdate(Boolean(whenIdle)),
    cancelUpdateRestart: async () => {
      if (this.updates.view().notice?.phase.state === 'waiting') this.stopSafely.cancelQuit()
    },
    releaseNotes: (version) => this.updates.notes(String(version)),
    dismissUpdated: async () => this.updates.dismissUpdated(),
    stopReview: () => this.stopSafely.review(),
    retryStopped: (turnId) => this.stopSafely.retry(turnId),
    dismissStopped: async (key) => this.stopSafely.dismiss(key),
    unarchiveWorkspace: async (id) => {
      await this.workspaces.unarchiveWorkspace(id)
      this.ensureChats()
    },
    forgetWorkspace: async (id) => this.workspaces.forgetWorkspace(id),
    activateWorkspace: async (id) => {
      const ws = this.workspaces.workspace(id)
      if (ws.transfer?.state === 'staged') throw new Error('This workspace arrived by hand-off. Use Reconcile on Home to choose which computer keeps it.')
      await this.portability.activate(id)
    },
    exportInfo: (workspaceId) => this.portability.exportInfo(workspaceId),
    searchChats: async (query, options) => searchChats(this.store, query, options),
    searchNotes: async (query) => searchNotes(this.store, query),
    saveNote: async (workspaceId, text) => this.sessions.setNote(workspaceId, text),
    sendNote: (sessionId) => this.sessions.sendNote(sessionId),
    usageReport: async (days) => this.data.usage(days),
    dataInfo: () => this.data.info(),
    backupNow: () => this.data.backupNow(),
    listBackups: () => this.data.listBackups(),
    deleteBackup: (file) => this.data.deleteBackup(file),
    showBackup: async (file) => {
      const found = (await this.data.listBackups()).find((b) => b.path === file)
      if (!found) throw new Error('That backup isn’t in the backup folder any more.')
      if (this.host.revealPath) this.host.revealPath(found.path)
      else await this.host.openPath(path.dirname(found.path))
    },
    restoreBackup: async (file) => {
      const safety = await this.data.stageRestore(file)
      const restarting = Boolean(this.host.relaunch)
      // After the answer is on its way, so the window hears it before the app goes.
      if (this.host.relaunch) setTimeout(() => this.host.relaunch?.(), 300)
      return { safety, restarting }
    },
    langfuseExportStatus: async () => this.langfuseExport.status(),
    setLangfuseExport: async (choice) => this.langfuseExport.configure(choice),
    sendEarlierToLangfuse: async (days) => this.langfuseExport.sendEarlier(days),
    gitBackupStatus: async () => this.gitBackup.status(),
    configureGitBackup: async (config) => this.gitBackup.configure(config),
    disconnectGitBackup: async () => this.gitBackup.disconnect(),
    backgroundService: async () => this.backgroundServiceView(),
    setBackgroundService: async (on) => {
      const control = this.serviceControl
      if (!control) return null
      if (on) await control.install()
      else await control.uninstall()
      return this.backgroundServiceView()
    },
    restartBackgroundService: async () => {
      const control = this.serviceControl
      if (!control) throw new Error('This Foreman can’t have a background service.')
      const state = await control.status()
      const problem = restartProblem({ installed: state.installed, current: state.current, busy: control.busy(), force: false })
      if (problem) throw new Error(problem.message)
      control.restart(control.windowOpen())
    },
    createGitBackupGithubRepo: (name, account) => this.gitBackup.createGithub(name, account),
    gitBackupNow: () => this.gitBackup.backupNow(),
    previewGitBackup: (remoteUrl, account) => this.gitBackup.preview(remoteUrl, account),
    restoreGitBackup: (choice) => this.gitBackup.restore(choice),
    deleteLegacyFiles: () => this.data.deleteLegacy(),
    exportWorkspace: (workspaceId, options) => this.portability.exportWorkspace(workspaceId, options),
    stageImport: (file, passphrase) => this.portability.stage(file, passphrase),
    importStaged: (stageId, choice) => this.portability.importStaged(stageId, choice),
    discardImport: (stageId) => this.portability.discard(stageId),
    getSetupLog: (workspaceId) => this.workspaces.setupLog(workspaceId),
    rerunSetup: (workspaceId) => this.workspaces.rerunSetup(workspaceId),
    retrySetup: (workspaceId) => this.workspaces.retrySetup(workspaceId),
    stopSetup: (workspaceId) => this.workspaces.stopSetup(workspaceId),
    getSetupStepLogs: (workspaceId) => this.workspaces.setupStepLogs(workspaceId),
    startHeldMessage: (workspaceId) => this.startHeldMessage(workspaceId),

    createSession: async (workspaceId, patch) => this.sessions.createSession(workspaceId, patch),
    forkSession: (sessionId, turnId, options) => this.sessions.forkSession(sessionId, turnId, options),
    prepareHandOff: (sourceId, kind) => this.handOffs.prepare(sourceId, kind),
    startHandOff: (sourceId, request) => this.handOffs.start(sourceId, request),
    updateSession: (sessionId, patch) => this.sessions.updateSession(sessionId, patch),
    closeSession: (sessionId) => this.sessions.closeSession(sessionId),
    reopenSession: async (workspaceId, sessionId) => this.sessions.reopenSession(workspaceId, sessionId),
    getChat: (sessionId, live) => this.sessions.getChat(sessionId, live === true),
    sendMessage: (sessionId, text, given) => {
      // docs/agent-access.md §4: a message from the window or a phone is the user's and carries no cap, whatever it says.
      // A phone leaving the options out sends null (JSON has no undefined in an argument list); null is no options.
      const options = given && 'cap' in given ? (({ cap: _cap, ...rest }) => rest)(given) : (given ?? undefined)
      // A flow step waiting here on its agent's sign-in: this message (the chat's Retry, most often) is the step's turn.
      const retry = text.trim() && !/^\/\S+$/.test(text.trim()) ? this.flows.retryTurn(sessionId) : undefined
      if (retry) this.sessions.markUnattended(retry.turnId, retry.unattended)
      const sent = this.sessions.send(sessionId, text, retry ? { ...options, mode: 'queue', turnId: retry.turnId, origin: retry.origin } : options)
      if (retry)
        sent.then(
          (disposition) => this.flows.retried(retry.turnId, disposition === 'started' || disposition === 'queued'),
          () => this.flows.retried(retry.turnId, false)
        )
      // Get started: a message that carries a template (recorded when it is sent, not when the template is inserted).
      if (options?.templateId) sent.then(() => this.recordMilestone('template'), () => undefined)
      return sent
    },
    removeQueued: async (sessionId, messageId) => this.sessions.removeQueued(sessionId, messageId),
    steerQueued: (sessionId, messageId) => this.sessions.steerQueued(sessionId, messageId),
    editQueued: async (sessionId, messageId, text, revision, attachments) => this.sessions.editQueued(sessionId, messageId, text, revision, attachments),
    moveQueued: async (sessionId, messageId, direction, revision) => this.sessions.moveQueued(sessionId, messageId, direction, revision),
    cancel: (sessionId) => this.sessions.cancel(sessionId),
    pendingApprovals: async () => this.sessions.pendingApprovals(),
    // Any Api caller (the window, a phone, a browser) answers as the window or the phone: only the outside tools'
    // own path (answerAsOutside) records an outside agent, by name (docs/agent-access.md §4).
    respondApproval: (id, response, via) => this.answerApproval(id, response, via === 'phone' ? 'phone' : 'window'),
    attentionHistory: async () => this.attention.history(),
    markAttentionSeen: async () => this.attention.markSeen(),
    refreshPullRequest: (workspaceId) => this.prPoll.refresh(workspaceId),
    restoreCheckpoint: (sessionId, turnId) => this.sessions.restore(sessionId, turnId),
    slashCommands: (sessionId) => this.sessions.slashCommands(sessionId),
    mcpStatus: (sessionId, restart) => this.sessions.mcpStatus(sessionId, restart),
    repoMcp: async (workspaceId) => this.repoMcp.view(workspaceId),
    approveRepoMcp: async (workspaceId, names, shown) => {
      this.repoMcp.approve(workspaceId, names, shown)
      // Get started: a repository MCP server approved.
      if (names.length) this.recordMilestone('mcp')
    },
    reconnectMcpServer: (sessionId, name) => this.sessions.reconnectMcpServer(sessionId, name),
    stopChild: (sessionId, childId) => this.sessions.stopChild(sessionId, childId),

    attachFiles: async (workspaceId, paths) => {
      const ws = this.workspaces.workspace(workspaceId)
      // A cloud workspace's are copied into its sandbox (waking it: a message follows).
      const at = workspaceTarget(ws, { wake: true })
      return Promise.all(paths.slice(0, 10).map((p) => attachFromPath(at, p)))
    },
    attachData: (workspaceId, name, base64) => attachFromData(workspaceTarget(this.workspaces.workspace(workspaceId), { wake: true }), name, base64),
    stageAttachment: (name, base64) => stageAttachment(this.stagingDir, name, base64),
    // Cloud workspaces: @-mentions, search and a diff's surrounding lines read the sandbox; the file browser and editor are local only.
    listFiles: (workspaceId) => {
      const ws = this.workspaces.workspace(workspaceId)
      return listWorkspaceFiles(workspaceTarget(ws), { plain: this.plainWorkspace(ws) })
    },
    readFile: (workspaceId, path) => readWorkspaceFile(workspaceTarget(this.workspaces.workspace(workspaceId)), path),
    listDir: (workspaceId, dir) => listWorkspaceDir(localOnly(this.workspaces.workspace(workspaceId), 'Browsing files'), dir),
    readImage: (workspaceId, path) => readWorkspaceImage(localOnly(this.workspaces.workspace(workspaceId), 'Image previews'), path),
    // #19: a sandboxed HTML/PDF preview's address, and an image as it was at a commit (the diff's before side).
    previewUrl: (workspaceId, path) => this.preview.urlFor(workspaceId, path),
    readImageAt: (workspaceId, path, commit) => readImageAtCommit(localOnly(this.workspaces.workspace(workspaceId), 'Image previews'), path, commit),
    createWorkspaceEntry: async (workspaceId, relative, kind) => {
      const dir = localOnly(this.workspaces.workspace(workspaceId), 'Making files')
      await createWorkspaceEntry(dir, relative, kind)
      noteWorktreeChanged(dir)
    },
    renameWorkspaceEntry: async (workspaceId, from, to) => {
      const dir = localOnly(this.workspaces.workspace(workspaceId), 'Renaming files')
      await renameWorkspaceEntry(dir, from, to)
      noteWorktreeChanged(dir)
      this.revalidateRepoFiles()
    },
    trashWorkspaceEntry: async (workspaceId, relative) => {
      const dir = localOnly(this.workspaces.workspace(workspaceId), 'Deleting files')
      const full = insideWorkspace(dir, relative)
      if (full === path.resolve(dir)) throw new Error('The workspace folder itself can’t be deleted here.')
      if (!this.host.trashPath) throw new Error('Moving files to the Recycle Bin works in the desktop window only.')
      await this.host.trashPath(full)
      noteWorktreeChanged(dir)
      this.revalidateRepoFiles()
    },
    writeFile: async (workspaceId, path, content, expected) => {
      const dir = localOnly(this.workspaces.workspace(workspaceId), 'Editing files')
      if (expected !== undefined) {
        // The editor's text is what it opened or last saved: an agent's edit since then must not be overwritten.
        const current = await readWorkspaceFile(dir, path).then(
          (file) => {
            // Its text can't be read back to compare (or to offer instead): refuse rather than overwrite it.
            if (file.binary || file.tooLarge) throw new Error(`${path} changed on disk into a file too large or not text, so it wasn’t saved`)
            return file.content
          },
          (err: NodeJS.ErrnoException) => {
            if (err.code === 'ENOENT') return ''
            throw err
          }
        )
        if (current !== expected) return { current }
      }
      await writeWorkspaceFile(dir, path, content)
      noteWorktreeChanged(dir)
      // The file may be a repository's settings.toml or template (a workspace in the repo's own folder).
      this.revalidateRepoFiles()
      void this.refreshDiffStat(workspaceId)
      return null
    },
    searchFiles: (workspaceId, query, options) => {
      const ws = this.workspaces.workspace(workspaceId)
      return searchWorkspace(workspaceTarget(ws), query, { ...options, plain: this.plainWorkspace(ws) })
    },
    getDiff: async (workspaceId, scope, commits) => {
      const ws = this.workspaces.workspace(workspaceId)
      this.needsGit(ws, 'Changes')
      // O5: staged, commits and the PR come from their own ranges, without viewed marks.
      if (scope !== 'all' && scope !== 'uncommitted') return sourceDiff(ws, scope, commits, scope === 'pr' ? await this.prTarget(ws) : null)
      const diff = await workspaceDiff(ws, scope)
      // Marks hold for one version of a file and one branch point; the rest are dropped.
      if (scope === 'all' && !diff.truncated && ws.viewed?.length && diff.mergeBase) {
        const kept = pruneViewed(ws.viewed, diff.files, diff.mergeBase)
        if (kept.length !== ws.viewed.length) {
          ws.viewed = kept.length ? kept : undefined
          this.store.save()
          this.broadcastState()
        }
      }
      if (scope === 'all' && !diff.truncated) {
        const stat = {
          files: diff.files.length,
          additions: diff.files.reduce((n, f) => n + f.additions, 0),
          deletions: diff.files.reduce((n, f) => n + f.deletions, 0)
        }
        if (JSON.stringify(stat) !== JSON.stringify(ws.diffStat)) {
          ws.diffStat = stat
          this.store.save()
          this.broadcastState()
        }
      }
      return diff
    },

    diffSources: async (workspaceId, picked) => {
      const ws = this.workspaces.workspace(workspaceId)
      return sourceInfo(ws, picked, await this.prTarget(ws))
    },
    branchCommits: async (workspaceId) => {
      const ws = this.workspaces.workspace(workspaceId)
      this.needsGit(ws, 'Commits')
      const status = await this.git.status(workspaceId).catch(() => null)
      const list = await branchCommits(ws, status?.upstream ?? `${this.workspaces.repo(ws.repoId).remote}/${ws.branch}`)
      // A tab's name only when Foreman saw that tab's tool call print the commit; otherwise the git author.
      const tabs = this.store.state.sessions.filter((s) => s.workspaceId === ws.id)
      const made = await this.commitTabs.attribute(ws.id, tabs, list.commits.map((c) => c.sha))
      for (const commit of list.commits) {
        const tab = tabs.find((s) => s.id === made.get(commit.sha))
        if (tab) commit.tab = { sessionId: tab.id, title: tab.title ?? '' }
      }
      return list
    },
    branchCommitCount: async (workspaceId) => branchCommitCount(this.workspaces.workspace(workspaceId)),

    getAlertDiff: async (workspaceId, alertId) => {
      const ws = this.workspaces.workspace(workspaceId)
      const alert = ws.alerts?.find((a) => a.id === alertId)
      if (!alert || alert.unavailable) throw new Error('Comparison unavailable for this turn')
      return refsDiff(workspaceTarget(ws), alert.startRef, alert.endRef, alert.files)
    },
    // O6: a file as the alert's end checkpoint has it, for the unchanged lines between its hunks.
    alertFile: async (workspaceId, alertId, file) => {
      const ws = this.workspaces.workspace(workspaceId)
      const alert = ws.alerts?.find((a) => a.id === alertId)
      if (!alert || alert.unavailable || !alert.files.includes(file)) throw new Error('Comparison unavailable for this turn')
      return fileAtRef(workspaceTarget(ws), alert.endRef, file)
    },
    workspaceUsage: (workspaceId) => this.sessions.workspaceUsage(workspaceId),
    setFileViewed: async (workspaceId, mark, viewed) => {
      const ws = this.workspaces.workspace(workspaceId)
      const marks = withMark(ws.viewed, mark, viewed)
      ws.viewed = marks.length ? marks : undefined
      this.store.save()
      this.broadcastState()
    },
    dismissAlert: async (workspaceId, alertId) => {
      const ws = this.workspaces.workspace(workspaceId)
      ws.alerts = ws.alerts?.filter((a) => a.id !== alertId)
      if (!ws.alerts?.length) delete ws.alerts
      this.store.save()
      this.broadcastState()
    },
    closeAgentReport: async (workspaceId, reportId, how) => this.agentReports.close(workspaceId, reportId, how),

    revertFile: async (workspaceId, path) => {
      const ws = this.workspaces.workspace(workspaceId)
      await revertFile(ws, path)
      void this.refreshDiffStat(workspaceId)
    },

    setSpotlight: async (workspaceId, on) => {
      const ws = this.workspaces.workspace(workspaceId)
      const repo = this.workspaces.repo(ws.repoId)
      const direct = on && this.workspaces.directWorkspace(repo.id)
      if (direct) {
        throw new Error(direct.id === ws.id ? 'This workspace already runs in the repository folder' : `${direct.name} works in the repository folder; archive it to use spotlight testing`)
      }
      if (on) await this.spotlight.start(repo, ws)
      else if (this.spotlight.workspaceFor(repo.id) === ws.id) await this.spotlight.stop(repo)
    },
    openPreview: async (workspaceId, index = 0) => {
      const ws = this.workspaces.workspace(workspaceId)
      const urls = this.workspaces.settingsFor(ws.repoId).previewUrls
      const url = expandPorts(urls[index]?.url || urls[0]?.url || 'http://localhost:$FOREMAN_PORT', ws.portBase)
      if (!/^https?:\/\//i.test(url)) throw new Error(`Preview URLs must start with http:// or https:// (got ${url})`)
      if (ws.cloud && !urls[index]?.url && !urls[0]?.url) throw new Error('Configure a sandbox preview URL first')
      this.host.broadcast({ type: 'browser-open', workspaceId, url: browserUrl(url) })
    },

    probePreview: async (workspaceId, scriptName) => {
      const ws = this.workspaces.workspace(workspaceId)
      const script = this.workspaces.settingsFor(ws.repoId).runScripts.find((r) => r.name === scriptName)
      if (!script?.previewUrl?.trim()) throw new Error(`Run script “${scriptName}” has no preview URL`)
      return probePreview(expandPorts(script.previewUrl.trim(), ws.portBase))
    },

    gitStatus: (workspaceId) => this.git.status(workspaceId),
    // The Git panel asks right after the diff it shows changed the totals: that diff's snapshot serves.
    checksStatus: (workspaceId) => this.checks.status(workspaceId, { since: Date.now() - VIEW_REUSE_MS }),
    runChecks: async (workspaceId, approve) => {
      // The Git panel, the phone, `foreman checks approve` and an agent's run_checks tool all come here.
      const start = await this.checks.start(workspaceId, { approve, startedBy: 'user' })
      if (start.kind === 'consent') return { started: false, consent: start.items }
      // Progress and the result arrive through state events.
      void start.done.catch(() => undefined)
      return { started: true }
    },
    cancelChecks: (workspaceId) => this.checks.cancel(workspaceId),
    fixChecks: (workspaceId, sessionId) => this.git.fixChecks(workspaceId, this.checks.failing(workspaceId), sessionId),
    reviewThreads: async (workspaceId) => {
      const ws = this.workspaces.workspace(workspaceId)
      const pr = (await this.git.status(workspaceId)).pr
      if (!pr) throw new Error('No pull request found for this workspace')
      const threads = await (await this.scm.forRepo(ws.repoId)).reviewThreads(ws, pr)
      // Opening the list is looking at what's new.
      this.prWatch.ackReviews(workspaceId)
      return threads
    },
    sendReviewThreads: (workspaceId, ids, sessionId) => this.sendReviewThreads(workspaceId, ids, sessionId),
    setPrWatch: async (workspaceId, kind, on) => {
      this.prWatch.setWatch(workspaceId, kind, on)
    },
    fixCi: (workspaceId, sessionId) => this.toTab(workspaceId, sessionId, 'fix-errors'),
    resolveBaseMoved: (workspaceId, sessionId) => this.toTab(workspaceId, sessionId, 'resolve-conflicts'),
    baseWatchSupport: async () => this.baseWatch.support(),
    ackCiFailure: async (workspaceId) => this.prWatch.ackCi(workspaceId),
    autoFixPreview: async (workspaceId, sessionId) => this.autoFix.preview(workspaceId, sessionId),
    setAutoFix: async (workspaceId, consent) => {
      if (!consent) return this.autoFix.disable(workspaceId)
      this.autoFix.enable(workspaceId, consent)
      // Auto-fix acts on the CI watch, so approving it turns that on for this PR too.
      if (!this.workspaces.workspace(workspaceId).prWatch?.ci) this.prWatch.setWatch(workspaceId, 'ci', true)
      else void this.prWatch.poll(workspaceId)
    },
    autoReviewPreview: async (repoId, choice) => this.autoReview.preview(repoId, choice),
    setAutoReview: async (repoId, shown) => (shown ? this.autoReview.enable(repoId, shown) : this.autoReview.disable(repoId)),
    sendAutoReviewFindings: (workspaceId, reviewId, findingIds, sessionId) => this.autoReview.sendFindings(workspaceId, reviewId, findingIds, sessionId),
    dismissAutoReview: async (workspaceId, reviewId) => this.autoReview.dismiss(workspaceId, reviewId),
    gitAction: (workspaceId, action, sessionId) => this.gitAction(workspaceId, action, sessionId),
    addComment: async (workspaceId, file, line, body, selection) => {
      if (!body.trim()) return
      this.store.state.comments.push({
        id: randomUUID(),
        workspaceId,
        file,
        line,
        body: body.trim(),
        author: 'user',
        state: 'pending',
        createdAt: new Date().toISOString(),
        // #15: a plain comment on selected lines quotes them (it still goes with the next message).
        ...(selection ? { selection } : {})
      })
      this.changed()
    },
    sendDiffSelection: (workspaceId, draft, sessionId) => this.diffSelections.send(workspaceId, draft, sessionId),
    resendDiffSelection: (commentId, how, sessionId) => this.diffSelections.resend(commentId, how, sessionId),
    updateComment: async (id, patch) => {
      const comment = this.store.state.comments.find((c) => c.id === id)
      if (!comment) return
      if (patch.body !== undefined) comment.body = patch.body
      if (patch.state !== undefined) comment.state = patch.state
      this.changed()
    },
    deleteComment: async (id) => {
      this.store.state.comments = this.store.state.comments.filter((c) => c.id !== id)
      this.changed()
    },

    ptySpawn: async (workspaceId, cols, rows, kind, command, options) => {
      // Sign-in commands can run outside any workspace (from Settings).
      // Sign-in commands run in the user's own shell environment.
      // #22: a Terminal agent in its worktree, or a catalog agent's own sign-in.
      if (kind === 'agent') {
        // Phase 4 brings shells, scripts and snippets to the sandbox; a Terminal agent still needs a folder here.
        if (this.store.state.workspaces.find((w) => w.id === workspaceId)?.cloud) throw new Error(mainT(this.store.state.settings)('cloud.terminal.agentNotInCloud'))
        return this.terminalAgents.start(workspaceId, command ?? '', cols, rows)
      }
      // #130: signing an account in, in its own config folder.
      if (kind === 'command' && command?.startsWith('login-instance:')) {
        const login = this.instanceLogin(command.slice('login-instance:'.length))
        return this.ptys.spawn('', os.homedir(), login.env, cols, rows, login.command)
      }
      // The agent's own update command (its version table's `update`), in a terminal the person watches: never run unseen.
      if (kind === 'command' && command?.startsWith('update:')) {
        const agent = command.slice('update:'.length)
        const line = updateArgs(agent) ? driverFor(agent as AgentKind).updateCommand?.(executablePathFor(this.store.state.settings, agent)) : undefined
        if (!line) throw new Error('Unknown command')
        return this.ptys.spawn('', os.homedir(), this.environment.forCatalogAgent(agent), cols, rows, line)
      }
      if (kind === 'command' && command?.startsWith('login:')) {
        const agent = command.slice('login:'.length)
        const exe = executablePathFor(this.store.state.settings, agent)
        const line = driverFor(agent as AgentKind).signInCommand?.(exe) ?? catalogLoginCommand(agent, exe)
        return this.ptys.spawn('', os.homedir(), this.environment.forCatalogAgent(agent), cols, rows, line)
      }
      if (kind === 'command') {
        if (!command || !(LOGIN_COMMANDS as readonly string[]).includes(command)) throw new Error('Unknown command')
        const cwd = (workspaceId ? this.workspaces.workspace(workspaceId).path : undefined) ?? os.homedir()
        // Codex's login reads CODEX_HOME like its status does, so it gets the agent's environment (Settings → Advanced → Environment).
        const env = command === 'codex-login' ? this.environment.forAgent('codex') : agentBaseEnv()
        return this.ptys.spawn(workspaceId, cwd, env, cols, rows, this.loginCommand(command))
      }
      const ws = this.workspaces.workspace(workspaceId)
      // A frozen workspace runs no scripts or snippets (a plain shell stays the user's own).
      if (kind === 'snippet' || kind === 'run' || kind === 'saved') {
        const frozen = frozenReason(ws)
        if (frozen) throw new Error(frozen)
      }
      // Phase 4: a cloud workspace's shells, run scripts, snippets and saved commands run in its sandbox.
      if (ws.cloud) return this.spawnCloudTerminal(ws, cols, rows, kind, command, options)
      // Terminals get the user's own environment plus Settings → Advanced → Environment.
      const env = this.terminalEnv(ws)
      if (kind === 'snippet') {
        if (ws.state !== 'ready' && ws.state !== 'setup-failed') throw new Error('The workspace is not ready to run commands')
        if (!command?.trim()) throw new Error('The shell snippet is empty')
        return this.ptys.spawn(workspaceId, wsPath(ws), env, cols, rows, command, true)
      }
      if (kind === 'run') {
        const repo = this.workspaces.repo(ws.repoId)
        const settings = this.workspaces.settingsFor(repo.id)
        const chosen = command ? settings.runScripts.find((s) => s.name === command) : settings.runScripts.find((s) => s.default)
        const script = chosen?.command.trim()
        if (!script) throw new Error('Add a run script in the repository settings first')
        if (settings.runMode === 'exclusive') {
          const others = this.store.state.workspaces.filter((w) => w.repoId === repo.id && w.id !== ws.id).map((w) => w.id)
          this.ptys.killScripts(others)
        }
        // With spotlight on, the run script runs from the repository's main folder.
        const cwd = this.spotlight.workspaceFor(repo.id) === ws.id ? repo.rootPath : wsPath(ws)
        return this.ptys.spawn(workspaceId, cwd, env, cols, rows, script)
      }
      if (kind === 'saved') {
        // O9: like a snippet, it runs something, so a frozen or unready workspace doesn't start it.
        if (ws.state !== 'ready' && ws.state !== 'setup-failed') throw new Error('The workspace is not ready to run commands')
        const saved = this.savedCommandShell(ws, command ?? '')
        return this.ptys.spawn(workspaceId, saved.cwd, env, cols, rows, undefined, false, saved.shell)
      }
      // G3 · O3: a restored tab's new shell starts where the old one last was, if that folder still exists.
      const cwd = (kind === 'shell' ? existingFolder(options?.cwd) : undefined) ?? wsPath(ws)
      return this.ptys.spawn(workspaceId, cwd, env, cols, rows, undefined, false, this.terminalShell(cwd, command))
    },
    savedCommandConsent: async (workspaceId, id) => {
      const command = this.savedCommand(this.workspaces.workspace(workspaceId), id)
      return needsApproval(command) ? consentItem(this.store.state, command) : null
    },
    approveSavedCommand: async (workspaceId, id, text) => {
      const command = this.savedCommand(this.workspaces.workspace(workspaceId), id)
      if (command.source !== 'repo') return
      // The repo's file changed while the dialog was open: approve only what was shown.
      if (command.command !== text) throw new Error(`“${command.name}” changed in the repo’s settings while you were looking. Run it again to see the new text.`)
      approveCommand(this.store.state, command)
      this.store.save()
      this.changed()
    },
    detectShells: async () => {
      const probe = realProbe()
      const custom = this.store.state.settings.terminalShellCustom
      const wslExe = detectShells(probe, custom).paths.wsl
      return detectShells(probe, custom, wslExe ? await listWslDistros(wslExe) : { distros: [] })
    },
    savedTerminals: async (workspaceId) => (this.terminalWorkspace(workspaceId) ? this.terminals.get(workspaceId) : null),
    terminalOutput: async (workspaceId) => (this.terminalWorkspace(workspaceId) ? this.ptys.outputOf(workspaceId) : []),

    agentStatus: async (agent, instanceId) => {
      // #130: one of the agent's other accounts, checked with its own folder, key and binary.
      const instance = instanceId ? this.instance(agent, instanceId) : undefined
      const status = await driverFor(agent).status(this.environment.forAgent(agent, undefined, {}, instance), executablePathFor(this.store.state.settings, agent, instance))
      // Docs/agents.md 7.1: a signed-in account's windows are read along with its status, in the background and not oftener than every few minutes.
      if (status.ready) void this.readLimits(agent, instance, false)
      return status
    },
    refreshLimits: async () => {
      const tasks: Promise<void>[] = []
      for (const agent of Object.keys(AGENTS) as AgentKind[]) {
        if (!driverFor(agent).limits) continue
        tasks.push(this.readLimits(agent, undefined, true))
        for (const instance of instancesFor(this.store.state.settings.agentInstances, agent)) tasks.push(this.readLimits(agent, instance, true))
      }
      await Promise.all(tasks)
    },
    continueOnAccount: async (sessionId, to) => {
      const session = this.store.state.sessions.find((s) => s.id === sessionId)
      if (!session) throw new Error('Chat not found')
      // Only an account that reported it has room, and only one the chat may move to; the move rule has the last word.
      const options = continueOptions(session, this.store.state.settings, this.store.state.limits, Date.now(), '')
      if (!options.some((o) => (o.instance ?? null) === to)) throw new Error(mainT(this.store.state.settings)('usageLimit.error.noAccount'))
      await this.limitResume.continueOnAccount(sessionId, to)
    },
    codexSignIn: () => this.runCodexSignIn(),
    codexSignInCancel: async () => {
      this.codexSignInRun?.cancel()
    },
    // #22
    agentCatalog: (refresh) => this.agentCatalog.view(Boolean(refresh)),
    setAgentKey: async (agent, value, instanceId) => this.agentCatalog.setKey(agent, value, instanceId ? this.instance(agent, instanceId).id : undefined),
    revealAgentKey: async (agent, instanceId) => this.agentCatalog.revealKey(agent, instanceId ? this.instance(agent, instanceId).id : undefined),
    importAgentKey: async (agent, instanceId) => this.agentCatalog.importKey(agent, instanceId ? this.instance(agent, instanceId).id : undefined),
    saveAgentInstance: async (input) => {
      const instance = this.checkInstance(input)
      const { settings } = this.store.state
      if (input.id) this.instance(instance.agent, input.id)
      // Codex needs its CODEX_HOME to exist; Claude makes its own, but an empty folder is the same to it.
      if (instance.home) await mkdir(instance.home, { recursive: true })
      const kept = settings.agentInstances.filter((i) => i.id !== instance.id)
      const at = settings.agentInstances.findIndex((i) => i.id === instance.id)
      settings.agentInstances = at < 0 ? [...kept, instance] : [...kept.slice(0, at), instance, ...kept.slice(at)]
      this.changed()
      return instance
    },
    saveLabel: async (input) => this.saveLabel(input),
    moveLabel: async (id, direction) => {
      this.store.state.labels = moveLabel(this.store.state.labels ?? [], id, direction)
      this.changed()
    },
    removeLabel: async (id) => {
      const labels = this.store.state.labels ?? []
      if (!labels.some((l) => l.id === id)) return
      this.store.state.labels = labels.filter((l) => l.id !== id)
      // It comes off every workspace, archived ones included, so a restored one doesn't carry a label that is gone.
      for (const ws of this.store.state.workspaces) {
        if (!ws.labels?.includes(id)) continue
        const rest = withoutLabel(ws.labels, id)
        if (rest) ws.labels = rest
        else delete ws.labels
      }
      this.changed()
    },
    removeAgentInstance: async (id) => {
      const t = mainT(this.store.state.settings)
      const { settings } = this.store.state
      const instance = settings.agentInstances.find((i) => i.id === id)
      if (!instance) return
      // A loadout on it would start chats on an account that's gone: the slot changes first.
      const slot = settings.loadouts.findIndex((l) => l.instance === id)
      if (slot >= 0) throw new Error(t('agentAccounts.error.inUseLoadout', { label: instance.label, slot: slot + 1 }))
      if (settings.reviewModel.instance === id) throw new Error(t('agentAccounts.error.inUseReview', { label: instance.label }))
      settings.agentInstances = settings.agentInstances.filter((i) => i.id !== id)
      this.forgetInstance(id)
      this.changed()
    },
    agentSignInStatus: (agent) => this.agentCatalog.signInStatus(agent),
    importProviderKey: async (envVar) => this.agentCatalog.importProviderKey(envVar),
    revealProviderKey: async (envVar) => this.agentCatalog.revealProviderKey(envVar),
    terminalAgentRuns: async () => this.terminalAgents.runs(),
    reportDiagnostics: () => {
      const app = this.host.appInfo?.() ?? { version: process.env.npm_package_version ?? 'unknown', packaged: false, appPath: process.cwd() }
      return collectDiagnostics({ ...app, agentStatus: (agent) => this.api.agentStatus(agent) })
    },
    refreshModels: async (agent) => {
      await (agent ? this.models.refresh(agent) : this.models.refreshAll())
    },
    openPath: (path) => this.host.openPath(path),
    openFile: (target, how) => this.openFile(target, how === 'reveal' ? 'reveal' : 'open'),
    openInEditor: (path) => this.openInEditor(path),
    openInApps: (refresh) => this.openIn.apps(Boolean(refresh)),
    openInIcons: () => this.openIn.icons(),
    openIn: async (app, target) => {
      if (app !== null && !isOpenInChoice(app)) throw new Error('Unknown app')
      if (!target || !path.isAbsolute(target.folder) || (target.file !== undefined && !path.isAbsolute(target.file))) throw new Error('Open needs a full path')
      const line = Number.isInteger(target.line) && target.line! > 0 ? target.line : undefined
      await this.openIn.open(app, { folder: target.folder, ...(target.file ? { file: target.file } : {}), ...(line ? { line } : {}) })
    },
    openExternal: async (url) => {
      if (!/^https?:\/\//i.test(url)) throw new Error('Only web links can be opened')
      await this.host.openExternal(url)
    },

    assistantState: (refresh) => this.assistant.state(Boolean(refresh)),
    assistantItems: async (threadId) => this.assistant.items(threadId),
    assistantSend: (threadId, text, useAlternative, context) => {
      const sent = this.assistant.send(threadId, text, Boolean(useAlternative), context ? { context } : {})
      // Get started: an assistant message sent.
      sent.then(() => this.recordMilestone('assistant'), () => undefined)
      return sent
    },
    assistantCancel: (threadId) => this.assistant.cancel(threadId),
    assistantDeleteThread: (threadId) => this.assistant.deleteThread(threadId),
    assistantClearHistory: () => this.assistant.clearHistory(),
    assistantConfirmRun: (threadId, runId) => this.assistant.confirmRun(threadId, runId),
    assistantCancelRun: (threadId, runId) => this.assistant.cancelRun(threadId, runId),

    // Phase G2: speech to text. Audio is 16 kHz mono signed 16-bit little-endian PCM; nothing is stored.
    sttStart: async (options) => {
      const language = options?.language
      if (language !== undefined && !(typeof language === 'string' && STT_LANGUAGE.test(language))) throw new Error('Dictation language must be a language code such as en')
      return this.speech.start({ ...(language !== undefined ? { language } : {}) })
    },
    sttAudio: async (sessionId, pcm) => {
      if (typeof sessionId !== 'string') throw new Error('Unknown dictation')
      this.speech.audio(sessionId, pcm)
    },
    sttStop: async (sessionId) => {
      if (typeof sessionId !== 'string') throw new Error('Unknown dictation')
      return this.speech.stop(sessionId)
    },
    sttCancel: async (sessionId) => {
      if (typeof sessionId !== 'string') throw new Error('Unknown dictation')
      this.speech.cancel(sessionId)
    },
    sttModelStatus: async () => this.speech.modelStatus(),
    sttDownloadModel: () => this.speech.downloadModel(),

    // Cloud workspaces.
    cloudBuildBase: async (repoId) => {
      const { build, done } = this.sandboxes.startBuild(repoId)
      // The outcome is on the repository (and in cloud-build-log events), not in this answer.
      void done.catch(() => undefined)
      return build
    },
    cloudWake: (workspaceId) => this.sandboxes.wake(this.workspaces.workspace(workspaceId)),
    cloudSleep: (workspaceId) => this.sandboxes.sleep(this.workspaces.workspace(workspaceId)),
    cloudRestart: (workspaceId) => this.sandboxes.restart(this.workspaces.workspace(workspaceId)),
    cloudStatus: (workspaceId) => this.sandboxes.refreshStatus(this.workspaces.workspace(workspaceId)),
    cloudUsage: async () => this.sandboxes.usageViews(),

    // ---- cloud workspaces, phase 1b: Claude's setup token for sandboxes, in the agent vault (never in the snapshot) ----
    cloudSetClaudeToken: async (token) => {
      const value = token?.trim() || null
      if (value && (value.length < 20 || /\s/.test(value))) throw new Error('That doesn’t look like a token from claude setup-token')
      this.secrets.setAgentKey('claude', CLAUDE_SETUP_TOKEN_KEY, value)
      this.secrets.setAgentKey('claude', CLAUDE_SETUP_TOKEN_SAVED_AT_KEY, value ? new Date().toISOString() : null)
    },
    cloudClaudeToken: async () => {
      const value = this.secrets.agentKey('claude', CLAUDE_SETUP_TOKEN_KEY)
      if (!value) return null
      return { hint: value.length >= 12 ? value.slice(-4) : '', savedAt: this.secrets.agentKey('claude', CLAUDE_SETUP_TOKEN_SAVED_AT_KEY) }
    },

    // ---- cloud workspaces, phase 2b: Continue after a session cap, and whether a cloud workspace can be made now ----
    cloudContinue: (sessionId) => this.cloudTurns.continueSession(sessionId),
    cloudReattach: (workspaceId) => this.cloudTurns.reattach(this.workspaces.workspace(workspaceId).id),
    cloudPreflight: async (repoId) => this.sandboxes.preflightResult(this.workspaces.repo(repoId)),

    recordOnboardingMilestone: async (id) => {
      if (!isOnboardingMilestone(id)) throw new Error('Unknown milestone')
      this.recordMilestone(id)
    },

    resetSettings: async (keys) => {
      const defaults = defaultSettings()
      const patch = Object.fromEntries(keys.map((key) => [key, defaults[key]])) as Partial<Settings>
      return this.api.updateSettings(patch)
    },
    // Foreman for Chrome (browserLink.ts): the browsers Foreman knows, allowing or forgetting one, and the extension's folder.
    browserLinks: async () => this.browserLink.links(),
    allowBrowser: async (id, name) => this.browserLink.allow(id, name),
    forgetBrowser: async (id) => this.browserLink.forget(id),
    browserExtensionFolder: async () => {
      await this.registerBrowserHost()
      return this.host.browserExtensionFolder?.() ?? ''
    },
    revealBrowserExtension: async () => {
      await this.registerBrowserHost()
      const folder = this.host.browserExtensionFolder?.()
      if (!folder) throw new Error('Foreman for Chrome isn’t in this build.')
      if (this.host.revealPath) this.host.revealPath(folder)
      else await this.host.openPath(folder)
    },
    updateSettings: async (patch) => {
      // The checklist: milestones already reached stay (the first time stands); the patch can only add them and hide or show the card.
      if ('onboarding' in patch) {
        const current = this.store.state.settings.onboarding ?? defaultOnboarding()
        const asked = migrateOnboarding({ onboarding: patch.onboarding, established: false }).onboarding
        patch = { ...patch, onboarding: { milestones: { ...asked.milestones, ...current.milestones }, checklistHidden: asked.checklistHidden } }
      }
      // Get started: the window layout switched to Tiles.
      if (patch.windowLayout === 'tiles') {
        const base = patch.onboarding ?? this.store.state.settings.onboarding ?? defaultOnboarding()
        patch = { ...patch, onboarding: withMilestone(base, 'tiles', new Date().toISOString()) }
      }
      // Cloud workspaces: a partial patch of the personal cloud settings, each field checked.
      if (patch.cloud !== undefined) patch = { ...patch, cloud: patchCloudSettings(this.store.state.settings, patch.cloud) }
      if ('terminalScreenReader' in patch && !['auto', 'on', 'off'].includes(patch.terminalScreenReader as string)) throw new Error('Unknown screen reader setting')
      if ('announce' in patch && !['needs-me', 'my-chat', 'all'].includes(patch.announce as string)) throw new Error('Unknown announcement setting')
      for (const key of ['announceSummary', 'earcons'] as const) if (key in patch && typeof patch[key] !== 'boolean') throw new Error(`${key} must be on or off`)
      if ('speechOutput' in patch && !['off', 'on'].includes(patch.speechOutput as string)) throw new Error('Unknown speech output setting')
      if ('speechVoice' in patch && (typeof patch.speechVoice !== 'string' || patch.speechVoice.length > 500)) throw new Error('Voice must be a voice identifier, or empty for automatic')
      if ('speechRate' in patch && !(typeof patch.speechRate === 'number' && patch.speechRate >= 0.5 && patch.speechRate <= 2)) throw new Error('Speech rate must be a number from 0.5 to 2')
      if ('speechVolume' in patch && !(typeof patch.speechVolume === 'number' && patch.speechVolume >= 0 && patch.speechVolume <= 1)) throw new Error('Speech volume must be a number from 0 to 1')
      if ('sttProvider' in patch && !['local', 'openai'].includes(patch.sttProvider as string)) throw new Error('Unknown speech to text engine')
      if ('sttLanguage' in patch && !(typeof patch.sttLanguage === 'string' && STT_LANGUAGE.test(patch.sttLanguage))) throw new Error('Dictation language must be a language code such as en')
      if ('pushToTalk' in patch && !['hold', 'toggle'].includes(patch.pushToTalk as string)) throw new Error('Unknown push to talk setting')
      if ('reduceMotion' in patch && !['auto', 'on', 'off'].includes(patch.reduceMotion as string)) throw new Error('Unknown reduce motion setting')
      if ('contentFontSize' in patch && !(Number.isInteger(patch.contentFontSize) && patch.contentFontSize! >= 12 && patch.contentFontSize! <= 24)) throw new Error('Content text size must be a whole number from 12 to 24')
      if ('terminalFontSize' in patch && patch.terminalFontSize !== 'content' && !(Number.isInteger(patch.terminalFontSize) && patch.terminalFontSize! >= 10 && patch.terminalFontSize! <= 20)) throw new Error("Terminal text size must be a whole number from 10 to 20, or 'content'")
      // O4: only shells this version knows.
      if ('terminalShell' in patch && !isShellChoice(patch.terminalShell)) throw new Error('Unknown shell')
      if ('scriptShell' in patch && !isScriptShellChoice(patch.scriptShell)) throw new Error('Unknown script shell')
      // O9: saved commands are checked entry by entry, as when they're loaded.
      if ('savedCommands' in patch) patch = { ...patch, savedCommands: parseSavedCommands(patch.savedCommands) }
      // O8
      if ('hiddenModels' in patch) patch = { ...patch, hiddenModels: parseHiddenModels(patch.hiddenModels) }
      // #22
      if ('agentPrefs' in patch) patch = { ...patch, agentPrefs: parseAgentPrefs(patch.agentPrefs) }
      // #130: accounts are saved one by one (saveAgentInstance), and a loadout names only an account of its agent.
      if ('agentInstances' in patch) throw new Error('Accounts are changed in Settings → Agents & models')
      for (const loadout of [...(patch.loadouts ?? []), ...(patch.reviewModel ? [patch.reviewModel] : [])]) {
        if (loadout.instance) this.instance(loadout.agent, loadout.instance)
      }

      if ('providerKeyAgents' in patch) patch = { ...patch, providerKeyAgents: parseProviderKeyAgents(patch.providerKeyAgents) }
      // #14
      if ('openInDefault' in patch && !isOpenInChoice(patch.openInDefault)) throw new Error('Unknown app')
      if ('openInPaths' in patch && (typeof patch.openInPaths !== 'object' || patch.openInPaths === null || Object.values(patch.openInPaths).some((v) => typeof v !== 'string'))) throw new Error('Invalid app paths')
      // #21
      if ('homeLayout' in patch && patch.homeLayout !== 'list' && patch.homeLayout !== 'board') throw new Error('Unknown Home layout')
      if ('homeDoneDays' in patch && !(DONE_DAYS_OPTIONS as readonly number[]).includes(patch.homeDoneDays as number)) throw new Error('Unknown Done window')
      if ('views' in patch) patch = { ...patch, views: parseViews(patch.views) }
      if ('archiveCleanupDays' in patch && !(ARCHIVE_CLEANUP_DAYS as readonly number[]).includes(patch.archiveCleanupDays as number)) throw new Error('Unknown cleanup window')
      if ('handOffTokenBudget' in patch && !(Number.isInteger(patch.handOffTokenBudget) && patch.handOffTokenBudget! >= HAND_OFF_BUDGET.min && patch.handOffTokenBudget! <= HAND_OFF_BUDGET.max)) throw new Error(`History given to the next agent must be a whole number of tokens from ${HAND_OFF_BUDGET.min} to ${HAND_OFF_BUDGET.max}`)
      if ('maxRunningAgents' in patch && !isSlotSetting(patch.maxRunningAgents, MAX_RUNNING_AGENTS)) throw new Error(`Maximum agents running at once must be a whole number from 0 (no limit) to ${MAX_RUNNING_AGENTS}`)
      if ('backgroundWaitMinutes' in patch && !isSlotSetting(patch.backgroundWaitMinutes, MAX_BACKGROUND_WAIT_MINUTES)) throw new Error(`Background task wait must be a whole number of minutes from 0 (never stop) to ${MAX_BACKGROUND_WAIT_MINUTES}`)
      if ('idleCompactTokens' in patch && !isSlotSetting(patch.idleCompactTokens, MAX_IDLE_COMPACT_TOKENS)) throw new Error(`Idle compaction must be a whole number of tokens from 0 (off) to ${MAX_IDLE_COMPACT_TOKENS}`)
      if ('compactWindowTokens' in patch && !isCompactWindow(patch.compactWindowTokens)) throw new Error(`Compact long chats must be 0 (Claude Code decides) or a whole number of tokens from ${MIN_COMPACT_WINDOW_TOKENS} to ${MAX_COMPACT_WINDOW_TOKENS}`)
      if ('updateInterval' in patch && !['hourly', 'every-4-hours', 'daily'].includes(patch.updateInterval as string)) throw new Error('Unknown update schedule')
      if ('updateMode' in patch && !['notify', 'download', 'quit'].includes(patch.updateMode as string)) throw new Error('Unknown update setting')
      if ('updateChannel' in patch && !['stable', 'beta'].includes(patch.updateChannel as string)) throw new Error('Unknown release channel')
      // Agents on this computer: the service starts, stops or moves the listener and saves both (a port it can't bind turns it off).
      if ('agentAccessEnabled' in patch || 'agentAccessPort' in patch) {
        const { agentAccessEnabled, agentAccessPort, ...rest } = patch
        patch = rest
        await this.configureAgentAccess(agentAccessEnabled ?? this.store.state.settings.agentAccessEnabled, agentAccessPort)
      }
      const wasBrowserControl = Boolean(this.store.state.settings.browserControl)
      const settings: Settings = { ...this.store.state.settings, ...patch }
      this.store.state.settings = settings
      // A higher limit (or none) starts the turns queued for an agent slot.
      if ('maxRunningAgents' in patch) this.sessions.admitWaiting()
      if ('keepClearedHistory' in patch) this.store.keepClearedChanged()
      // Turning terminal restore off deletes the output saved so far.
      if (patch.restoreTerminals === false) this.terminals.clear()
      // Turning the assistant off (or privacy mode on) stops what it is answering.
      if (patch.assistantEnabled === false || patch.privacyMode === true) void this.assistant.stopAll()
      // Turning Flows off stops the runs in flight as Stop would, saying why.
      if (patch.flows === false) void this.flows.stopAll('Stopped: Flows were turned off in Settings → Advanced → Experimental.')
      if (patch.scriptShell) setScriptShell(patch.scriptShell)
      // Foreman for Chrome turned on: register the native-messaging host so the extension can connect.
      if (patch.browserControl === true && !wasBrowserControl) void this.registerBrowserHost()
      // The allowed browsers changed however they were saved: windows hear the new list.
      if ('browsers' in patch) this.host.broadcast({ type: 'browser-links', links: this.browserLink.links() })
      this.store.save()
      if (patch.theme) this.host.applyTheme(settings.theme)
      if ('language' in patch) this.host.applyLanguage?.()
      this.broadcastState()
      // A different sign-in or binary can offer different models.
      const stale = AGENT_CATALOG.filter((a) => [a.settings?.auth, a.settings?.executablePath].some((key) => key && key in patch)).map((a) => a.id as AgentKind)
      if (stale.length) void this.models.refreshAll([...new Set(stale)])
      // keepAwake and its O17 cutoffs (keepAwakeBatteryCutoff, …).
      // O2: a GitLab host added or removed changes which repos are GitLab.
      if ('gitlabHosts' in patch) {
        this.scm.forget()
        this.prs.resume()
      }
      if ('githubAuth' in patch || 'zoom' in patch || 'diagnostics' in patch || Object.keys(patch).some((key) => key.startsWith('keepAwake'))) this.applySettings()
      if (['checkForUpdates', 'updateInterval', 'updateMode', 'updateChannel'].some((key) => key in patch)) this.updates.settingsChanged({ channel: 'updateChannel' in patch })
      return settings
    }
  }

  readonly signals: Signals = {
    ptyWrite: (id, data) => this.ptys.write(id, data),
    composerTyping: (sessionId) => this.sessions.noteTyping(sessionId),
    ptyResize: (id, cols, rows) => this.ptys.resize(id, cols, rows),
    ptyKill: (id) => {
      this.ptys.kill(id)
      this.terminalAgents.forget(id)
    },
    setUnread: (workspaceIds, sessionIds) => this.attention.setUnread(workspaceIds, sessionIds),
    setBattery: (percent) => {
      this.keepAwake.setBattery(percent)
      this.powerChanged()
    },
    showWindow: () => this.host.showWindow?.(),
    setMenuState: (state) => {
      const checked = menuStateOf(state)
      if (checked) this.host.setMenuState?.(checked)
    },
    saveTerminals: (workspaceId, tabs) => {
      const ws = this.terminalWorkspace(workspaceId)
      if (ws?.cloud && Array.isArray(tabs)) {
        // A cloud tab's folder is in its sandbox: kept when inside the worktree there, never looked for on this disk,
        // so a restored cloud tab starts a cloud shell (ptySpawn), not a local one.
        const root = ws.cloud.cwd
        this.terminals.put(workspaceId, tabs.map((tab) => ({ ...tab, cwd: cloudTerminalFolder(tab?.cwd, root) ?? root })))
        return
      }
      const cwd = ws && wsPath(ws)
      if (!cwd || !Array.isArray(tabs)) return
      // G3 · O3: the folder the shell said it was in (OSC 7), when that folder exists; otherwise the workspace's.
      this.terminals.put(workspaceId, tabs.map((tab) => ({ ...tab, cwd: existingFolder(tab?.cwd) ?? cwd })))
    }
  }

  private async configureAgentAccess(enabled: boolean, port: number | undefined): Promise<void> {
    if (this.agentAccess) {
      await this.agentAccess.configure(enabled, port)
      return
    }
    // No listener in this process (tests): the values alone, checked as the service checks them.
    checkAgentAccessSettings(enabled, port, mainT(this.store.state.settings))
    this.store.state.settings.agentAccessEnabled = enabled
    if (port !== undefined) this.store.state.settings.agentAccessPort = port
  }

  private requireAgentAccess(): AgentAccessService {
    if (!this.agentAccess) throw new Error('Access for agents on this computer is starting. Try again.')
    return this.agentAccess
  }

  /**
   * The service's onChanged (docs/agent-access.md §9): every window, phone and browser hears the new state, and a sign-in
   * that started waiting raises a notification whose action opens Settings at Agents on this computer, at most one a minute.
   */
  agentAccessChanged(): void {
    const service = this.agentAccess
    if (!service) return
    const info = service.info()
    this.host.broadcast({ type: 'agent-access', info })
    const asking = this.waitingNotices.take(info.pending)
    if (!asking) return
    const t = mainT(this.store.state.settings)
    this.host.broadcast({ type: 'notify', workspaceId: '', sessionId: '', title: t('agentAccess.notify.title'), body: t('agentAccess.notify.body', { name: asking.name }), action: 'agent-access', kind: 'info' })
  }

  /** A device came in through the hub with no one asked, because approval is off: a notification says so. */
  connectDeviceSignedIn(name: string): void {
    const t = mainT(this.store.state.settings)
    this.host.broadcast({ type: 'notify', workspaceId: '', sessionId: '', title: t('connect.notify.title'), body: t('connect.notify.body', { name }), kind: 'info' })
  }

  /** The link to the hub changed: every window redraws Settings. The GitHub code stays out of it. */
  connectHubChanged(): void {
    if (!this.connectHub) return
    const { signIn: _code, ...info } = this.connectHub.info()
    this.host.broadcast({ type: 'connect-hub', info })
  }
  private requireConnectHub(): ConnectHub {
    if (!this.connectHub) throw new Error('The hub link is starting. Try again.')
    return this.connectHub
  }
  private requireMobile(): MobileService {
    if (!this.mobile) throw new Error('Mobile access is starting. Try again.')
    return this.mobile
  }

  /**
   * A file named in the chat. Only the kinds in opensInDefaultApp reach the OS's own open, which would run a program or
   * a script; text and code go to the editor, and programs, archives and folders are shown selected in their folder.
   */
  private async openFile(target: string, how: 'open' | 'reveal'): Promise<void> {
    if (typeof target !== 'string' || !path.isAbsolute(target)) throw new Error('Open needs a full path')
    const found = await stat(target).catch(() => null)
    if (!found) throw new Error(mainT(this.store.state.settings)('openFile.missing', { name: path.basename(target) }))
    const kind = fileOpenKind(target)
    if (how === 'reveal' || kind === 'reveal' || found.isDirectory()) {
      if (this.host.revealPath) return this.host.revealPath(target)
      return this.host.openPath(path.dirname(target))
    }
    if (opensInDefaultApp(kind)) return this.host.openPath(target)
    return this.openInEditor(target)
  }

  /** #14: the default app from Settings; a file opens in it (terminals get the file's folder). */
  private async openInEditor(target: string): Promise<void> {
    const isDir = await stat(target).then((s) => s.isDirectory(), () => false)
    await this.openIn.open(null, isDir ? { folder: target } : { folder: path.dirname(target), file: target })
  }

  /** The token GitHub work in a repository runs as, for a cloud workspace's clone and its commands. Never stored. */
  private cloudGithubToken(repoId: string): string | undefined {
    try {
      const env = githubEnv(this.workspaces.accountFor(repoId))
      if (env.GH_TOKEN) return env.GH_TOKEN
      const active = ghActiveAccount()
      return active ? accountToken(active) : undefined
    } catch {
      return undefined
    }
  }

  /**
   * The update card's Restart: install the downloaded update now (running turns stop, as with Quit now, and are listed for
   * review after the restart), or once the running turns end, holding new ones back meanwhile.
   */
  private restartToUpdate(whenIdle: boolean): void {
    if (!this.updates.ready()) throw new Error(mainT(this.store.state.settings)('update.error.notReady'))
    const restart = (): boolean => {
      if (!this.updates.ready() || !this.host.restartToUpdate) return false
      this.host.restartToUpdate()
      return true
    }
    if (!whenIdle || !this.stopSafely.needsAsking()) return void restart()
    this.updates.setWaiting(true)
    this.stopSafely.quitWhenFinished({
      reason: mainT(this.store.state.settings)('update.frozen'),
      then: () => restart() || (this.updates.setWaiting(false), false),
      cancelled: () => this.updates.setWaiting(false)
    })
  }

  async shutdown(): Promise<void> {
    this.langfuseExport.stop()
    this.remote.close()
    this.remoteHost.close()
    this.updates.stop()
    this.sandboxes.stopIdleTicker()
    this.prWatch.stop()
    this.prPoll.stop()
    this.attention.close()
    this.autoFix.dispose()
    this.autoReview.dispose()
    this.baseWatch.stop()
    this.schedules.stopTimer()
    this.flows.stopTimer()
    // An AI employee's run the quit stops stays as it was: the next start calls it uncertain, as after a crash.
    this.employeeWork.closeDown()
    this.autoArchive.stop()
    this.limitResume.stopTimer()
    // The factory's usage-limit resumes; the next start re-arms them from the rows.
    this.factory.close()
    if (this.powerTimer) clearInterval(this.powerTimer)
    await this.net.close()
    this.data.stop()
    this.gitBackup.stop()
    this.ptys.killAll()
    this.codexSignInRun?.cancel()
    this.terminals.flush(true)
    await this.checks.shutdown()
    await this.spotlight.stopAll(this.store.state.repos)
    await this.assistant.stopAll()
    this.speech.dispose()
    // O10: after a keep-running quit, turns in the background host go on; otherwise they stop like any other.
    const keepHosted = this.stopSafely.keeping
    await Promise.all([this.sessions.shutdown({ keepHosted }), this.workspaces.shutdown()])
    // A recap being committed to an organization's memory repository (a run that ended before the quit) finishes first.
    await this.employeeWork.settle()
    if (!keepHosted) this.agentHost.close()
    // Cloud workspaces' turns go on in their sandboxes; the app only lets go.
    this.foremanMcp.close()
    this.browserLink.close()
    this.cloudTurns.close()
    this.store.close()
  }
}
