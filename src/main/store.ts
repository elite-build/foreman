// Persistence. foreman.db (SQLite, see db.ts) holds the operational records:
// workspaces, sessions, comments, chat items, check results. state.json keeps
// preferences, the model catalog, templates and the repository list. The
// in-memory `state` object stays the working copy; save() writes both.
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { existsSync, writeFileSync, renameSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AGENTS, DEFAULT_LOADOUTS, DEFAULT_MODEL } from '../shared/agents'
import { DEFAULT_PROMPT_TEMPLATES } from '../shared/promptTemplates'
import { dateInZone } from '../shared/schedule'
import { defaultOnboarding, migrateOnboarding } from '../shared/onboarding'
import { isScriptShellChoice, isShellChoice } from '../shared/shells'
import { parseSavedCommands } from '../shared/savedCommands'
import { parseHiddenModels } from '../shared/modelVisibility'
import { DEFAULT_VIEWS, normalizeViews } from '../shared/views'
import { parseAgentPrefs, parseProviderKeyAgents } from '../shared/agentCatalog'
import { DEFAULT_ACCOUNT, EVERY_ACCOUNT } from '../shared/agentCapabilities'
import { DEFAULT_COMPACT_WINDOW_TOKENS, isCompactWindow, isSlotSetting, MAX_IDLE_COMPACT_TOKENS } from '../shared/agentSlots'
import { parseAgentInstances } from '../shared/agentInstances'
import { parseLabels, type Label } from '../shared/labels'
import { defaultFromEditorCommand, isOpenInChoice } from '../shared/openIn'
import type { PairedDevice, Transfer } from '../shared/transfer'
import type { MobileDevice } from '../shared/mobile'
import { DEFAULT_HUB_URL } from '../shared/connectHub'
import { AGENT_ACCESS_PORT, type AgentAccessRecords } from '../shared/agentAccess'
import type { GitBackupStatus } from '../shared/gitBackup'
import { addStops, type StopRecord } from '../shared/stopSafely'
import type { HostedTurnRecord, ReconnectRecord } from '../shared/agentHost'
import type { IntegrationsState } from '../shared/integrations'
import type { FlowRun, PersonalFlow } from '../shared/flows'
import type { PersonalPersona } from '../shared/personas'
import { parseOrganizations, reconcileSpaces, type Organization } from '../shared/organizations'
import { parseTidyRecords, type TidyRecord } from '../shared/tidyUp'
import { parseEmployeeRecords, type EmployeeRecord } from '../shared/employees'
import { parseTriggerStates, type EmployeeTriggerState } from '../shared/employeeTriggers'
import { parseMorningChecks, type MorningCheckSetting } from '../shared/morningCheck'
import { parseEventWatch, type EventWatchState } from '../shared/employeeEvents'
import { clampBudget, HAND_OFF_BUDGET } from '../shared/chatHandOff'
import { parseAccountLimits, type AccountLimits } from '../shared/limits'
import type { ChatItem, CloudUsage, DiffComment, ModelCatalogState, Occurrence, Repo, Schedule, Session, Settings, Workspace } from '../shared/types'
import { moveRetiredSession, moveRetiredSettings, RETIRED_AGENTS, retiredAgentName, retiredSuccessor } from '../shared/retiredAgents'
import { mainT } from './i18n'
import { migrateRepoFields } from './repoSettings'
import { ForemanDb } from './db'
import { perf } from './perf'
import { ensureDatabase, type MigrationInfo } from './legacyImport'

// On Windows, moving the written file into place can fail for a moment while an indexer or antivirus holds the old
// one (EPERM, EBUSY, EACCES); a few short retries get past it. Anything else is thrown as before.
const RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const RENAME_TRIES = 5
const retryDelayMs = (attempt: number) => 25 * (attempt + 1)
const retryable = (error: unknown, attempt: number) => attempt < RENAME_TRIES - 1 && RENAME_RETRY_CODES.has((error as NodeJS.ErrnoException)?.code ?? '')

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to)
    } catch (error) {
      if (!retryable(error, attempt)) throw error
      await new Promise((r) => setTimeout(r, retryDelayMs(attempt)))
    }
  }
}

export function renameSyncWithRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      return renameSync(from, to)
    } catch (error) {
      if (!retryable(error, attempt)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryDelayMs(attempt))
    }
  }
}

export interface PersistedState {
  version: 1 | 2
  repos: Repo[]
  workspaces: Workspace[]
  sessions: Session[]
  comments: DiffComment[]
  settings: Settings
  // The agents' model lists from their last answer, so the picker is filled at startup.
  catalog: ModelCatalogState
  // Repository folders opened before, most recent first.
  recentRepoPaths: string[]
  // Repository id → hashes of check commands the user approved to run.
  checkApprovals?: Record<string, string[]>
  // O9: repository id → repo command name → the text last approved, so a changed command shows what changed.
  commandApprovedText?: Record<string, Record<string, string>>
  // Repository id → server name → fingerprints of the repo-proposed MCP server this computer approved (see repoMcp.ts).
  mcpApprovals?: Record<string, Record<string, string[]>>
  // Repository id → fingerprints already put in front of the user, so the consent dialog opens once per change.
  mcpSeen?: Record<string, string[]>
  // Scheduled templates (R-5) and their runs. Written with a synchronous flush before a run launches.
  schedules?: Schedule[]
  occurrences?: Occurrence[]
  // Personal flows (docs/loops-and-graphs.md): the TOML documents, kept beside personal templates in state.json.
  personalFlows?: PersonalFlow[]
  // Personal personas (who a flow's step is): the markdown documents, beside personal flows.
  personalPersonas?: PersonalPersona[]
  // Flow runs, like occurrences: written with a synchronous flush before anything of a run launches.
  flowRuns?: FlowRun[]
  // Organizations (docs/ai-employees.md §3 and §12): each repository's space is `Repo.spaceId` in `repos`. Configuration,
  // kept whether or not AI employees are on.
  organizations?: Organization[]
  // Labels (shared/labels.ts): the one list for all of Foreman, on this computer. Never in Settings, so the CLI and agents don't read it; the
  // phone app reads it from the snapshot to mark workspaces (docs/decisions.md, 2026-12-07 and its 2026-12-13 change).
  labels?: Label[]
  // AI employees' lifecycle and approvals on this computer (docs/ai-employees.md §12); their definitions are in each
  // organization's memory repository. Approvals never travel with it.
  employees?: EmployeeRecord[]
  // Their triggers' firing state on this computer (docs/ai-employees.md §8, §12): the next planned time, off here, the
  // last firings. The triggers themselves are in the definitions.
  employeeTriggers?: EmployeeTriggerState[]
  // Their event triggers' sources as last looked at on this computer (main/employeeEvents.ts): each watched
  // repository's pull requests and base tip, each Linear connection's assigned issues, and the chain guard's log.
  employeeEventWatch?: EventWatchState
  // Employees' tidy-ups of their MEMORY.md (main/tidyUp.ts): the newest few per employee, the night each organization's
  // last ran (YYYY-MM-DD, the computer's clock), and lines the person forgot (kept out of what runs write for 14 days).
  tidyUps?: TidyRecord[]
  tidyNights?: Record<string, string>
  tidyForgotten?: { orgId: string; employeeId: string; text: string; at: string }[]
  // The program manager's morning check per organization (main/morningCheck.ts): off, time, days, zone, next and last.
  morningChecks?: Record<string, MorningCheckSetting>
  // Paired computers (keys are in the vault) and hand-offs (P-4).
  devices?: { selfId?: string; paired: PairedDevice[] }
  transfers?: Transfer[]
  mobileDevices?: MobileDevice[]
  // The owner's hub this computer registered with (docs/connect.md §6). The check-in secret is in the vault; the hub's ticket
  // key is `settings.connectHubKey`. Left out of export, backup and device transfer, like the devices above.
  // `tunnel`: the address was made by the hub (a Cloudflare Tunnel run here); its token is in the vault, not here.
  connectHub?: { url: string; machineId: string; name: string; userId: string; login?: string; tunnel?: { hostname: string } }
  // Outside agents' registrations and sign-ins (docs/agent-access.md §6); their refresh tokens' hashes are in the vault.
  // Never in Settings, and left out of export, backup and device transfer.
  agentAccess?: AgentAccessRecords
  // Sending Foreman's own traces to Langfuse (docs/telemetry.md, "Langfuse"): set only from this computer's window. Never in
  // Settings, so Git backup, export and import leave it out; a copied data folder brings it off (its `machine` differs).
  langfuseExport?: import('../shared/langfuseExport').LangfuseExportConfig
  // One-time setting migrations already applied.
  migrations?: string[]
  // Destination and schedule stay on this machine; never included in Git backup files.
  gitBackup?: GitBackupStatus
  // #1: turns and check runs a quit or crash stopped, until each is retried or dismissed. Never replayed by itself.
  stopRecord?: StopRecord
  // Limits that recover (docs/agents.md 7.1): what each account of each agent last reported about its usage windows. Small
  // and live, not history; saved with the rest of the state.
  limits?: AccountLimits[]
  // Docs/agents.md 2.1: what each account of each agent last declared about itself (its version, Codex's Windows sandbox), by agent then account ("" for the default one).
  declared?: Record<string, Record<string, import('../shared/agentCapabilities').DeclaredFacts>>
  // O10: turns handed to the background agent host, adopted again after a restart.
  hostedTurns?: HostedTurnRecord[]
  // O10: set by a keep-running quit; when Foreman closed, for the chat's gap line.
  keepRunning?: { closedAt: string }
  // O10: Home's "Reconnected to …" line, until dismissed.
  reconnected?: ReconnectRecord
  // The release the update notice's "Skip this version" hid; a newer one is offered again.
  skippedUpdate?: string
  // The version Foreman last ran as: a later one at start means it was updated (the window says so once).
  lastRunVersion?: string
  // Integrations: connections (secrets are in the vault), defaults, Slack rules and people.
  integrations?: IntegrationsState
  // Remote workspaces: this month's sandbox stop receipts added up, per provider (Settings → Remote workspaces).
  cloudUsageBy?: Partial<Record<import('../shared/cloud').CloudProviderId, CloudUsage>>
  // Before there were providers: Vercel's total. SandboxManager moves it into cloudUsageBy.vercel.
  cloudUsage?: CloudUsage
}

export function defaultSettings(): Settings {
  return {
    language: 'system',
    messageSendKey: 'enter',
    followUpMode: 'steer',
    resumeAfterLimit: 'auto',
    handOffTokenBudget: HAND_OFF_BUDGET.default,
    notifications: true,
    assistantEnabled: true,
    tourSeen: false,
    onboardingSeen: false,
    onboarding: defaultOnboarding(),
    sound: 'chime',
    dockBadge: true,
    // #3: on by default (the mock's answer); Settings → General turns it off.
    trayIcon: true,
    autoConvertLongText: true,
    notAbsolutelyRight: false,
    alwaysShowContextUsage: false,
    keepAwake: false,
    // O17 cutoffs, as the approved mock shows them.
    keepAwakeBatteryCutoff: true,
    keepAwakeBatteryPercent: 20,
    keepAwakeThermalCutoff: true,
    keepAwakeOnlyOnPower: false,
    checkForUpdates: true,
    updateInterval: 'every-4-hours',
    updateMode: 'download',
    updateChannel: 'stable',
    expandToolCalls: false,
    editorCommand: 'code',
    // #14: Automatic (the first editor found), and no paths of the user's own.
    openInDefault: '',
    openInPaths: {},
    promptTemplates: DEFAULT_PROMPT_TEMPLATES,
    githubAuth: 'cli',
    privacyMode: false,
    requireToolApprovals: false,
    // Codex's sandbox keeps git data read-only, so it can't commit or open PRs there.
    codexApprovals: 'always',
    theme: 'system',
    zoom: 1,
    coloredSidebarDiffs: true,
    colorVision: 'default',
    monoFont: 'Geist Mono',
    codeLigatures: true,
    terminalFont: '',
    terminalFontSize: 12,
    contentFontSize: 13,
    reduceMotion: 'auto',
    announce: 'my-chat',
    announceSummary: true,
    earcons: false,
    speechOutput: 'off',
    speechVoice: '',
    speechRate: 1,
    speechVolume: 1,
    sttProvider: 'local',
    sttLanguage: 'en',
    pushToTalk: 'hold',
    windowLayout: 'panes',
    sidebarSide: 'left',
    sidePanelSide: 'right',
    terminalPlacement: 'panel-bottom',
    // #21: Board view on Home is opt-in; List stays Home's layout until it's turned on.
    homeBoard: false,
    homeLayout: 'list',
    homeDoneDays: 7,
    views: DEFAULT_VIEWS.map((v) => ({ ...v })),
    loadouts: DEFAULT_LOADOUTS,
    reviewModel: { agent: 'claude', model: 'claude-opus-5-5[1m]', effort: 'high', fast: false },
    claudeOutputStyle: 'default',
    defaultPlanMode: false,
    workspacesRoot: path.join(os.homedir(), 'foreman', 'workspaces'),
    branchPrefixType: 'github',
    branchPrefix: '',
    autoRenameBranches: true,
    renameWorkspaceWithBranch: true,
    deleteBranchOnArchive: false,
    archiveOnMerge: false,
    archiveCleanupDays: 0,
    automerge: false,
    optionalChecksBlock: false,
    pushAutoSetupRemote: true,
    openPrIn: 'github',
    stackedPrs: false,
    // O2: self-managed GitLab hosts the user added (gitlab.com needs no entry).
    gitlabHosts: [],
    claudeAuth: 'cli',
    codexAuth: 'cli',
    claudeExecutablePath: '',
    codexExecutablePath: '',
    opencodeExecutablePath: '',
    chromeMode: false,
    opencodeModels: [],
    // O8: nothing hidden; models an agent adds later start visible.
    hiddenModels: {},
    // #22
    agentPrefs: {},
    providerKeyAgents: {},
    // #130: only the default account per agent.
    agentInstances: [],
    envFiles: [],
    cloneDirectory: path.join(os.homedir(), 'foreman', 'repos'),
    autoPermissionMode: false,
    autoRunAfterSetup: false,
    forkToNewTab: true,
    showResourceUsage: true,
    // Flows are an experiment: off until the person here turns them on (a repository can't).
    flows: false,
    // An experiment: agents search this repository's earlier chats only once the person here turns it on.
    pastChatSearch: false,
    replayTraffic: false,
    diagnostics: true,
    terminalScrollbackMb: 10,
    terminalCopyOnSelect: false,
    terminalScreenReader: 'auto',
    restoreTerminals: true,
    // O10: off until the owner turns it on; the Quit sheet points here.
    keepAgentsRunning: false,
    // No limit and no cutoff: turns start at once and wait for their background work, as they always did.
    maxRunningAgents: 0,
    backgroundWaitMinutes: 0,
    // Off: nothing is compacted behind the person's back, which spends usage.
    idleCompactTokens: 0,
    // A 1M-context chat compacts near 400k instead of near 1M: past that, each step rereads a context that costs more than
    // what it adds (docs/agents.md 3).
    compactWindowTokens: DEFAULT_COMPACT_WINDOW_TOKENS,
    // O4: Automatic is the shell Foreman always started (pwsh, then Windows PowerShell); scripts stay on cmd.exe.
    terminalShell: 'auto',
    terminalShellCustom: '',
    scriptShell: 'cmd',
    // O9: your saved commands (the repo's own come from its settings.toml).
    savedCommands: [],
    keepClearedHistory: false,
    dailyBackup: false,
    backupFolder: '',
    acceptHandOffs: false,
    devicePort: 47631,
    allowRemoteControl: false,
    remoteControlAsk: true,
    mobileEnabled: false,
    mobileUrl: '',
    mobileLanEnabled: false,
    mobileLanAddress: '',
    connectHubKey: '',
    connectHubUrl: DEFAULT_HUB_URL,
    connectRequireApproval: true,
    keepRunning: false,
    agentAccessEnabled: false,
    agentAccessPort: AGENT_ACCESS_PORT
  }
}

/** Bring state written by older versions up to the current shape. */
function migrate(state: PersistedState, raw: Record<string, unknown>): Session[] {
  const interrupted: Session[] = []
  const hosted = new Set((state.hostedTurns ?? []).map((h) => h.turnId))
  state.comments ??= []
  state.catalog ??= { agents: {}, outputStyles: [] }
  state.recentRepoPaths ??= state.repos.map((r) => r.rootPath)
  state.migrations ??= []
  state.schedules ??= []
  state.occurrences ??= []
  state.limits = parseAccountLimits(state.limits)
  state.declared = parseDeclared(state.declared)
  if (state.settings.resumeAfterLimit !== 'auto' && state.settings.resumeAfterLimit !== 'ask') state.settings.resumeAfterLimit = 'auto'
  state.settings.handOffTokenBudget = clampBudget(state.settings.handOffTokenBudget)
  // Read back as typed: a whole number from 0 (off) to the limit, else off; a switch that is exactly true, else off.
  if (!isSlotSetting(state.settings.idleCompactTokens, MAX_IDLE_COMPACT_TOKENS)) state.settings.idleCompactTokens = 0
  if (!isCompactWindow(state.settings.compactWindowTokens)) state.settings.compactWindowTokens = DEFAULT_COMPACT_WINDOW_TOKENS
  state.settings.replayTraffic = state.settings.replayTraffic === true
  // AI employees were an Experimental switch; they no longer are, so the old setting is let go.
  delete (state.settings as { aiEmployees?: unknown }).aiEmployees
  // Organizations checked entry by entry; a memory repository or a space that points nowhere is let go (nothing on disk).
  state.organizations = parseOrganizations(state.organizations)
  // Labels: malformed entries dropped; a computer that never had any starts with Important and Someday.
  state.labels = parseLabels(state.labels)
  reconcileSpaces(state.organizations, state.repos)
  // Employee records checked entry by entry; an approved state without its fingerprint starts again as a draft.
  state.employees = parseEmployeeRecords(state.employees)
  state.employeeTriggers = parseTriggerStates(state.employeeTriggers)
  state.employeeEventWatch = parseEventWatch(state.employeeEventWatch)
  state.tidyUps = parseTidyRecords(state.tidyUps)
  state.tidyNights = Object.fromEntries(Object.entries(state.tidyNights && typeof state.tidyNights === 'object' ? state.tidyNights : {}).filter(([, v]) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)))
  state.tidyForgotten = (Array.isArray(state.tidyForgotten) ? state.tidyForgotten : []).filter((f) => f && typeof f.orgId === 'string' && typeof f.employeeId === 'string' && typeof f.text === 'string' && typeof f.at === 'string')
  state.morningChecks = parseMorningChecks(state.morningChecks)
  state.flowRuns = (Array.isArray(state.flowRuns) ? state.flowRuns : []).filter((r) => r && typeof r.id === 'string' && typeof r.state === 'string' && Array.isArray(r.steps))
  // Personal flows checked entry by entry; anything malformed is dropped.
  state.personalFlows = (Array.isArray(state.personalFlows) ? state.personalFlows : []).filter(
    (f) => f && typeof f.id === 'string' && typeof f.toml === 'string' && typeof f.createdAt === 'string' && typeof f.updatedAt === 'string'
  )
  state.personalPersonas = (Array.isArray(state.personalPersonas) ? state.personalPersonas : []).filter(
    (p) => p && typeof p.id === 'string' && typeof p.markdown === 'string' && typeof p.createdAt === 'string' && typeof p.updatedAt === 'string'
  )
  // Older schedules selected weekdays only. Preserve their planned next run while adding the new cadence fields.
  for (const schedule of state.schedules) {
    schedule.recurrence ??= schedule.weekdays.length === 7 ? 'daily' : 'weekly'
    schedule.startDate ??= dateInZone(Date.parse(schedule.createdAt), schedule.timezone)
  }
  // O4: a shell this version doesn't know (edited by hand, or from a newer Foreman) goes back to the default.
  if (!isShellChoice(state.settings.terminalShell)) state.settings.terminalShell = 'auto'
  if (!isScriptShellChoice(state.settings.scriptShell)) state.settings.scriptShell = 'cmd'
  if (typeof state.settings.terminalShellCustom !== 'string') state.settings.terminalShellCustom = ''
  // O9: saved commands checked entry by entry; anything malformed is dropped.
  state.settings.savedCommands = parseSavedCommands(state.settings.savedCommands)
  // O8: hidden models checked the same way; anything malformed is dropped.
  state.settings.hiddenModels = parseHiddenModels(state.settings.hiddenModels)
  // Sidebar & Home: unknown views dropped, views added since appended with their default places.
  state.settings.views = normalizeViews(state.settings.views)
  // #22: the agent catalog's choices, checked the same way.
  state.settings.agentPrefs = parseAgentPrefs(state.settings.agentPrefs)
  state.settings.providerKeyAgents = parseProviderKeyAgents(state.settings.providerKeyAgents)
  // #130: accounts checked entry by entry; what an older version or a hand edit left malformed is dropped.
  state.settings.agentInstances = parseAgentInstances(state.settings.agentInstances)
  // #14: the old Editor command becomes Custom command… unchanged; once, the default app follows from it.
  if (typeof state.settings.editorCommand !== 'string') state.settings.editorCommand = 'code'
  if (!state.migrations.includes('open-in-apps')) {
    state.settings.openInDefault = defaultFromEditorCommand(state.settings.editorCommand)
    state.migrations.push('open-in-apps')
  }
  if (!isOpenInChoice(state.settings.openInDefault)) state.settings.openInDefault = ''
  const own = state.settings.openInPaths as unknown
  state.settings.openInPaths =
    own && typeof own === 'object' ? Object.fromEntries(Object.entries(own).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== '')) : {}
  state.devices ??= { paired: [] }
  state.transfers ??= []
  // "Sandboxed" was the default before Codex's sandbox turned out to block commits and PRs;
  // nobody chose it, so move to the new default once. Choosing it again later sticks.
  if (!state.migrations.includes('codex-full-access')) {
    if (state.settings.codexApprovals === 'sandboxed') state.settings.codexApprovals = 'always'
    state.migrations.push('codex-full-access')
  }
  // The sidebar's +/− counts were grey unless picked; green and red is the default now, and off was nobody's choice
  // (the old default), so move to it once. Turning it off later sticks.
  if (!state.migrations.includes('colored-sidebar-diffs')) {
    state.settings.coloredSidebarDiffs = true
    state.migrations.push('colored-sidebar-diffs')
  }
  // The sidebar's footer line (CPU, memory, and what the workspaces use) shows by default now; off was the old default,
  // so move to it once. Turning it off later (Settings → Advanced → Experimental) sticks.
  if (!state.migrations.includes('show-resource-usage')) {
    state.settings.showResourceUsage = true
    state.migrations.push('show-resource-usage')
  }
  // Template lists are saved whole, so a default added later reaches existing users only this way.
  if (!state.migrations.includes('issue-template')) {
    const issue = DEFAULT_PROMPT_TEMPLATES.find((t) => t.id === 'default-fix-issue')
    if (issue && !state.settings.promptTemplates.some((t) => t.id === issue.id)) state.settings.promptTemplates = [...state.settings.promptTemplates, issue]
    state.migrations.push('issue-template')
  }
  if (!state.migrations.includes('setup-repo-template')) {
    const setup = DEFAULT_PROMPT_TEMPLATES.find((t) => t.id === 'default-setup-repo')
    if (setup && !state.settings.promptTemplates.some((t) => t.id === setup.id)) state.settings.promptTemplates = [...state.settings.promptTemplates, setup]
    state.migrations.push('setup-repo-template')
  }
  // Low-contrast dark and the code themes were removed (one theme, light and dark); what was saved for them goes.
  const settings = state.settings as Settings & { lowContrastDark?: unknown; codeTheme?: unknown }
  delete settings.lowContrastDark
  delete settings.codeTheme
  // The welcome tour opens by itself only on a first launch. Someone who already had
  // repositories when it arrived has found their way around; Help → Welcome tour still shows it.
  if (typeof raw.tourSeen !== 'boolean') state.settings.tourSeen = state.repos.length > 0
  // The first run and the Get started checklist follow the same rule: someone who already had repositories or had
  // seen the tour never gets the first run, and the checklist never opens by itself for them (⌘K still has it).
  Object.assign(state.settings, migrateOnboarding({ onboardingSeen: raw.onboardingSeen, onboarding: raw.onboarding, established: state.repos.length > 0 || state.settings.tourSeen === true }))
  // A check that was running when the app closed didn't finish; it must never read as a pass.
  for (const ws of state.workspaces) {
    // Waiting for a quiet workspace isn't remembered across a restart.
    delete ws.autoChecks
    if (!ws.checks) continue
    ws.checks.running = false
    for (const r of ws.checks.results) {
      if (r.status === 'running') {
        r.status = 'interrupted'
        delete r.exitCode
      }
    }
  }
  for (const repo of state.repos) migrateRepoFields(repo as Repo & Record<string, unknown>)
  // Before prefix types, the prefix was always a custom string.
  if (raw.branchPrefixType === undefined && typeof raw.branchPrefix === 'string') {
    state.settings.branchPrefixType = raw.branchPrefix ? 'custom' : 'none'
  }
  // The Permissions page's "auto permission mode" moved to Experimental unchanged; sounds kept their names.
  for (const session of state.sessions as (Session & { claudeSessionId?: string; permissionMode?: string })[]) {
    session.agent ??= 'claude'
    if (session.claudeSessionId && !session.agentSessionId) session.agentSessionId = session.claudeSessionId
    delete session.claudeSessionId
    if (!session.model) session.model = DEFAULT_MODEL[session.agent]
    session.fastMode ??= false
    session.planMode ??= session.permissionMode === 'plan'
    delete session.permissionMode
    session.queue ??= []
    // A scheduled run is only unattended while it runs; after a restart the chat is the human's.
    delete session.unattended
    // Waiting for an agent slot isn't remembered across a restart: the message stays in the tab's queue, held.
    delete session.waitingForSlot
    // O10: a turn handed to the background host may still be running there; it is adopted (or ended) after load.
    if (session.turnId && hosted.has(session.turnId)) continue
    // Nothing can be running after a restart. A turn that was is recorded as interrupted (see Store.load).
    if (session.status === 'running') {
      interrupted.push({ ...session })
      session.lastTurn = { outcome: 'interrupted', turnId: session.turnId, endedAt: session.lastActivityAt ?? new Date().toISOString() }
    }
    session.status = 'idle'
    session.turnId = undefined
    session.turnStartedAt = undefined
    // docs/agent-access.md §4: the cap of a turn a restart cut off goes with it (a kept turn, adopted above, keeps its own).
    delete session.turnCap
  }
  return interrupted
}

export class Store {
  state: PersistedState
  /** Open after load(). */
  db!: ForemanDb
  /** How foreman.db came to be: migrated from the JSON files, or created fresh. */
  migration?: MigrationInfo
  private saveTimer: NodeJS.Timeout | null = null
  private closed = false

  constructor(readonly dir: string) {
    this.state = { version: 2, repos: [], workspaces: [], sessions: [], comments: [], settings: defaultSettings(), catalog: { agents: {}, outputStyles: [] }, recentRepoPaths: [] }
  }

  private get statePath() {
    return path.join(this.dir, 'state.json')
  }

  get dbPath() {
    return path.join(this.dir, 'foreman.db')
  }

  logPath(name: string) {
    return path.join(this.dir, 'logs', name)
  }

  async load(): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    await mkdir(path.join(this.dir, 'logs'), { recursive: true })
    await applyPendingRestore(this.dir, this.dbPath)
    const { info, moved } = await ensureDatabase(this.dir)
    this.migration = info
    this.db = new ForemanDb(this.dbPath)
    const rows = this.db.readRows()
    let raw: Record<string, unknown> = {}
    if (existsSync(this.statePath)) {
      const loaded = JSON.parse(await readFile(this.statePath, 'utf8')) as PersistedState
      raw = loaded.settings as unknown as Record<string, unknown>
      // Whatever an older state.json says about workspaces, sessions and comments lives in the database now.
      this.state = { ...this.state, ...loaded, version: 2, workspaces: [], sessions: [], comments: [], settings: { ...defaultSettings(), ...loaded.settings } }
    }
    this.state.workspaces = rows.workspaces
    this.state.sessions = rows.sessions
    this.state.comments = rows.comments
    this.db.sweepOrphans()
    const retired = this.moveRetiredAgents()
    // #1: a check run still marked running means Foreman didn't quit cleanly (Quit records them itself).
    const crashedChecks = this.state.workspaces.filter((w) => w.checks?.running || w.checks?.results.some((r) => r.status === 'running')).map((w) => w.id)
    const scheduleMigrationNeeded = this.state.schedules?.some((s) => !s.recurrence || !s.startDate) ?? false
    const interrupted = migrate(this.state, raw as Settings & Record<string, unknown>)
    for (const session of interrupted) await this.markInterrupted(session)
    if (interrupted.length || crashedChecks.length) {
      // #1: what the crash stopped waits on Home for review; nothing is replayed.
      const now = new Date().toISOString()
      this.state.stopRecord = addStops(
        this.state.stopRecord,
        interrupted.flatMap((s) => (s.turnId ? [{ turnId: s.turnId, sessionId: s.id, workspaceId: s.workspaceId, cause: 'crash' as const, at: s.lastActivityAt ?? now, startedAt: s.turnStartedAt }] : [])),
        crashedChecks.map((workspaceId) => ({ workspaceId, cause: 'crash' as const, at: now }))
      )
      this.flush()
    }
    for (const { session, from } of retired.sessions) await this.noteRetiredMove(session, from)
    if (moved || scheduleMigrationNeeded || retired.changed) this.flush()
  }

  /**
   * Agents Foreman dropped (shared/retiredAgents.ts, Gemini CLI): their chats continue on the successor, with the chat so far as
   * text; default and template models move there too; their cached models and declared facts go; an auto-fix approved for one
   * of their tabs is let go, so it asks again. Runs on every load and finds nothing once the move is saved.
   */
  private moveRetiredAgents(): { sessions: { session: Session; from: string }[]; changed: boolean } {
    const sessions: { session: Session; from: string }[] = []
    let changed = moveRetiredSettings(this.state.settings)
    for (const session of this.state.sessions) {
      const from = session.agent as string
      const before = JSON.stringify([session.parked, session.handOffPending, session.queue])
      const hasHistory = retiredSuccessor(from) ? this.db.readItems(session.id).some((i) => i.kind === 'user') : false
      if (moveRetiredSession(session, hasHistory)) sessions.push({ session, from })
      else if (JSON.stringify([session.parked, session.handOffPending, session.queue]) !== before) changed = true
    }
    for (const id of Object.keys(RETIRED_AGENTS)) {
      const cached = this.state.catalog?.agents as Record<string, unknown> | undefined
      if (cached && id in cached) {
        delete cached[id]
        changed = true
      }
      const declared = this.state.declared as Record<string, unknown> | undefined
      if (declared && id in declared) {
        delete declared[id]
        changed = true
      }
    }
    for (const ws of this.state.workspaces) {
      if (ws.autoFix && retiredSuccessor(ws.autoFix.consent?.agent)) {
        delete ws.autoFix
        changed = true
      }
    }
    return { sessions, changed: changed || sessions.length > 0 }
  }

  /** The chat says it moved: "Gemini CLI is no longer supported, so this chat continues on Antigravity. …" */
  private async noteRetiredMove(session: Session, from: string): Promise<void> {
    const id = `retired:${from}`
    if ((await this.readChat(session.id)).some((item) => item.id === id)) return
    const t = mainT(this.state.settings)
    const vars = { old: retiredAgentName(from) ?? from, agent: AGENTS[session.agent].label }
    await this.appendChat(session.id, { kind: 'notice', id, level: 'info', text: t(session.seedHistory ? 'chat.notice.agentRetiredHistory' : 'chat.notice.agentRetired', vars) })
  }

  /** Append the closing item for a turn the app was quit during (the log is append-only). */
  private async markInterrupted(session: Session): Promise<void> {
    if (!session.turnId) return
    const id = `turn-end:${session.turnId}`
    if ((await this.readChat(session.id)).some((item) => item.id === id)) return
    await this.appendChat(session.id, {
      kind: 'turn-end',
      id,
      turnId: session.turnId,
      outcome: 'interrupted',
      error: 'Foreman closed while this turn was running.'
    })
  }

  /** Debounced save; call after every mutation. */
  save(): void {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      // Nothing awaits a debounced save, so a failed write (its folder gone, a full disk) is reported here instead
      // of escaping as an unhandled rejection; the next save writes the whole state again.
      this.writeState().catch((error) => console.warn('Could not save state.json:', error))
    }, 100)
  }

  /** What state.json holds: preferences and the lists around them, not the records in foreman.db. */
  private preferences(): string {
    const { workspaces: _w, sessions: _s, comments: _c, ...rest } = this.state
    return JSON.stringify(rest, null, 2)
  }

  // Every write of state.json, in order, and the newest one that has landed. A debounced save and a synchronous
  // flush can overlap (a flow run flushes before it launches while a save is in flight): each writes its own
  // temporary file, and a save that finishes after a newer flush throws its file away rather than putting older
  // state over newer.
  private writes = 0
  private landed = 0
  // The saves' moves into place, one at a time: an older one retrying its rename can't land after a newer one.
  private moving: Promise<void> = Promise.resolve()

  private writeState(): Promise<void> {
    if (this.closed) return Promise.resolve()
    // `store.save`: every debounced save, with the row sync (synchronous SQLite) and the state.json write inside it.
    return perf.timed('store.save', async () => {
      this.db.syncRows(this.state)
      const seq = ++this.writes
      const tmp = `${this.statePath}.${seq}.tmp`
      try {
        await writeFile(tmp, this.preferences())
        const move = this.moving.then(async () => {
          if (this.landed > seq || this.closed) {
            await rm(tmp, { force: true })
            return
          }
          await renameWithRetry(tmp, this.statePath)
          this.landed = Math.max(this.landed, seq)
        })
        this.moving = move.catch(() => undefined)
        await move
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => undefined)
        // A save that was in flight when the store closed (quit, or a test's teardown) has nowhere to land; the
        // synchronous flush on close already wrote the state.
        if (!this.closed) throw error
      }
    })
  }

  /** Synchronous flush for app shutdown. */
  flush(): void {
    if (this.closed) return
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    this.db.syncRows(this.state)
    const seq = ++this.writes
    const tmp = `${this.statePath}.${seq}.tmp`
    writeFileSync(tmp, this.preferences())
    renameSyncWithRetry(tmp, this.statePath)
    this.landed = Math.max(this.landed, seq)
  }

  /** Flush and let go of foreman.db (app quit, or a test finishing). */
  close(): void {
    this.flush()
    this.closed = true
    this.db.checkpoint()
    this.db.close()
  }

  /** Append (or update, by id) one chat item. */
  appendChat(sessionId: string, item: ChatItem): Promise<void> {
    try {
      this.db.putItem(sessionId, item)
      return Promise.resolve()
    } catch (err) {
      return Promise.reject(err)
    }
  }

  /** Make this the chat. Dropped items are kept as receipts, or whole with "Keep cleared history". */
  replaceChat(sessionId: string, items: ChatItem[]): Promise<void> {
    try {
      this.db.replaceItems(sessionId, items, this.state.settings.keepClearedHistory)
      return Promise.resolve()
    } catch (err) {
      return Promise.reject(err)
    }
  }

  /** The chat in order; an item written again keeps its first place and its last content. */
  async readChat(sessionId: string): Promise<ChatItem[]> {
    return this.db.readItems(sessionId)
  }

  /** Remove a chat that never ran. */
  deleteChat(sessionId: string): void {
    this.db.deleteItems(sessionId)
  }

  /** The "Keep cleared history" switch changed: turning it off drops what was kept. */
  keepClearedChanged(): void {
    if (!this.state.settings.keepClearedHistory) this.db.scrubCleared()
  }
}

/** The declared facts kept in state.json, checked entry by entry: only a version (a string) and the Windows sandbox's readiness are kept; anything else is dropped. */
export function parseDeclared(value: unknown): NonNullable<PersistedState['declared']> {
  const out: NonNullable<PersistedState['declared']> = {}
  if (!value || typeof value !== 'object') return out
  for (const [agent, accounts] of Object.entries(value as Record<string, unknown>)) {
    if (!accounts || typeof accounts !== 'object') continue
    for (const [account, facts] of Object.entries(accounts as Record<string, unknown>)) {
      const { version, windowsSandbox } = (facts ?? {}) as { version?: unknown; windowsSandbox?: unknown }
      const kept: NonNullable<PersistedState['declared']>[string][string] = {}
      if (typeof version === 'string' && version.length < 64) kept.version = version
      if (windowsSandbox === 'ready' || windowsSandbox === 'not-ready') kept.windowsSandbox = windowsSandbox
      // An earlier build kept the default account's facts under the key for every account, where every other account inherited them.
      if (Object.keys(kept).length) (out[agent] ??= {})[account === EVERY_ACCOUNT ? DEFAULT_ACCOUNT : account] = kept
    }
  }
  return out
}

/** Settings → Data's Restore names a backup in this note (main/dataService.ts); it is put in place before the database opens. */
export const RESTORE_NOTE = 'restore-pending.json'

/**
 * A restore asked for before the restart: the backup is copied beside foreman.db and then takes its place (the old
 * write-ahead files go, so nothing of the old database is replayed over it). A copy that fails leaves the database as it
 * was. The note is removed whether or not that worked, so a bad note can't loop.
 */
export async function applyPendingRestore(dir: string, dbPath: string): Promise<void> {
  const note = path.join(dir, RESTORE_NOTE)
  if (!existsSync(note)) return
  const copy = `${dbPath}.restoring`
  try {
    const { file } = JSON.parse(await readFile(note, 'utf8')) as { file?: unknown }
    if (typeof file === 'string' && existsSync(file)) {
      await copyFile(file, copy)
      await rm(`${dbPath}-wal`, { force: true })
      await rm(`${dbPath}-shm`, { force: true })
      await rename(copy, dbPath)
    }
  } catch (err) {
    console.error('Restore from backup:', err)
  } finally {
    await rm(copy, { force: true }).catch(() => undefined)
    await rm(note, { force: true })
  }
}
