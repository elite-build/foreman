import { ChevronDown, CircleDot, FolderGit2, FolderOpen, FolderRoot, GitBranch, GitPullRequest, History, Paperclip, Pencil, Undo2, Wand } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { AGENTS, DEFAULT_MODEL, isSameModel, modelInfo, modelsFor, type AgentKind, type Loadout } from '../../../shared/agents'
import { autoLoadout } from '../../../shared/router/auto'
import { catalogAgent, chosenModels, enabledAgentIds } from '../../../shared/agentCatalog'
import { pickerModels, type HiddenModels } from '../../../shared/modelVisibility'
import { fillIssuePlaceholders, intakeLine, type GithubLinkInfo } from '../../../shared/githubLink'
import { findScmLink } from '../../../shared/scm'
import { insertTemplate, templateAfterEdit } from '../../../shared/promptTemplates'
import { PROMPT_KINDS, type PromptKind } from '../../../shared/promptBrief'
import { PROMPT_WRITER_LIMITS, promptTargetFor, type PromptQuestion, type PromptWriterFailure } from '../../../shared/promptWriter'
import { templateById } from '../../../shared/repoTemplates'
import { chooseStartLoadout } from '../../../shared/startModel'
import type { Attachment, BranchInfo, Repo, WorktreeInfo } from '../../../shared/types'
import { rankItems } from '../fuzzy'
import { adoptWorktree, api, attempt, availableAgents, bridge, createWorkspace, fillComposer, getState, keepNewWorkspaceDraft, newChat, openFlowRun, openNewWorkspace, openSettingsPage, selectWorkspace, showToast, timeAgo, useStore, type NewWorkspaceDraft } from '../store'
import { useAgentStatuses } from '../agentReadiness'
import { agentReadiness } from '../../../shared/agentReadiness'
import { openTerminalAgent } from './agents/TerminalAgents'
import { AttachmentChip, toBase64 } from './composer/Composer'
import { TemplatePicker } from './composer/TemplatePicker'
import { LinearIssuesButton, LinearLine, useHasLinear, useLinearIntake } from './LinearIntake'
import { useT, type RendererT } from '../i18n'
import { RepoIconView } from './Sidebar'
import { IntegrationsMenu, useWorkspaceTools } from './WorkspaceIntegrations'
import { FlowPicker, useRunnableFlows } from './automations/FlowStartFields'
import type { WorkspaceIntegrations } from '../../../shared/integrations'
import { workspaceRepos } from '../../../shared/organizations'
import { RunsOnField, useCloudReadiness, type RunsOnLocation } from './cloud/RunsOn'
import { providerLabel, providerRegion, repoCloud, type CloudProviderId } from '../../../shared/cloud'
import type { CloudProviderView } from '../../../shared/types'
import { blocksChoice, providerFacts } from '../cloudView'
import { Button, Card, Checkbox, Combobox, Dialog, Field, Kbd, LinkButton, Listbox, MediaThumb, MenuLabel, MenuRadioItem, RadioCards, RadioList, Segmented, Select, Spinner, SplitButton, Status, Tag, TextArea, TextInput, type ListboxOption, type RadioCardOption } from '../ui'

// Long branch lists are cut off; typing narrows them down.
const MAX_OPTIONS = 150
const NO_HIDDEN: HiddenModels = {}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** The path with the home folder shown as ~. */
export function tildify(path: string, home: string): string {
  const root = home.replace(/[\\/]+$/, '')
  if (!root) return path
  if (path === root) return '~'
  if (path.startsWith(`${root}/`) || path.startsWith(`${root}\\`)) return `~${path.slice(root.length)}`
  return path
}

function samePath(a: string, b: string, platform: string): boolean {
  const norm = (p: string) => {
    const trimmed = p.replace(/\\/g, '/').replace(/\/+$/, '')
    return platform === 'linux' ? trimmed : trimmed.toLowerCase()
  }
  return norm(a) === norm(b)
}

// ---- data ----

interface BranchState {
  list: BranchInfo[] | null
  fetch: 'none' | 'fetching' | 'done' | 'failed'
  fetchedAt?: string
  error?: string
}

/** Local branches straight away, then again after fetching from the remote. */
function useBranches(repo: Repo | undefined): BranchState {
  const [state, setState] = useState<BranchState>({ list: null, fetch: 'none' })
  const id = repo?.id
  const hasOrigin = Boolean(repo?.hasOrigin)
  useEffect(() => {
    if (!id) return
    let live = true
    let fetched = false
    setState({ list: null, fetch: hasOrigin ? 'fetching' : 'none' })
    api
      .listBranches(id)
      .then((list) => live && !fetched && setState((s) => ({ ...s, list })))
      .catch((err) => live && !fetched && setState((s) => ({ ...s, list: s.list ?? [], error: message(err) })))
    if (hasOrigin) {
      api
        .listBranches(id, { fetch: true })
        .then((list) => {
          if (!live) return
          fetched = true
          setState({ list, fetch: 'done', fetchedAt: new Date().toISOString() })
        })
        .catch(() => live && setState((s) => ({ ...s, fetch: 'failed' })))
    }
    return () => {
      live = false
    }
  }, [id, hasOrigin])
  return state
}

// ---- branch combobox ----

function BranchTags({ branch, inUse }: { branch: BranchInfo; inUse: boolean }) {
  const t = useT()
  return (
    <>
      {branch.isDefault && <Tag tone="outline">{t('newWorkspace.tag.default')}</Tag>}
      {branch.remote && !branch.local && <Tag tone="outline">{t('newWorkspace.tag.remote')}</Tag>}
      {inUse && branch.checkedOutAt && <Tag tone="outline">{t('newWorkspace.tag.inUse')}</Tag>}
    </>
  )
}

interface BranchPickerProps {
  branches: BranchInfo[] | null
  value: string
  onChange: (name: string) => void
  home: string
  label: string
  placeholder?: string
  // Why a branch can't be chosen here, if it can't.
  unavailable?: (branch: BranchInfo) => string | undefined
  // What choosing a branch that is already checked out does; it stays choosable, listed with the checked-out ones.
  inUse?: (branch: BranchInfo) => string | undefined
  // Focus and open the list when it first appears.
  openOnMount?: boolean
  // Keep search and results in the form instead of a floating dropdown.
  inline?: boolean
}

/** A searchable branch list, shown inline for checkout or as a combobox for the other branch fields. */
function BranchPicker({ branches, value, onChange, home, label, placeholder, unavailable, inUse, openOnMount, inline }: BranchPickerProps) {
  const t = useT()
  const [open, setOpen] = useState(Boolean(openOnMount))
  const [query, setQuery] = useState('')
  const ranked = useMemo(() => rankItems(branches ?? [], query, (b) => b.name), [branches, query])
  // Keep available branches first without disturbing fuzzy rank within each group.
  const groupOf = (b: BranchInfo) => unavailable?.(b) || inUse?.(b) ? 2 : b.remote && !b.local ? 1 : 0
  const ordered = inline ? [...ranked].sort((a, b) => groupOf(a) - groupOf(b)) : ranked
  const items = ordered.slice(0, MAX_OPTIONS)
  const selected = branches?.find((b) => b.name === value)

  const options: ListboxOption[] = items.map((b) => {
    const reason = unavailable?.(b)
    const note = reason ? undefined : inUse?.(b)
    return {
      value: b.name,
      label: b.name,
      disabled: Boolean(reason),
      title: [b.name, reason ?? note ?? b.checkedOutAt].filter(Boolean).join(' — '),
      group: inline ? t(reason || note ? 'newWorkspace.branches.inUse' : b.remote && !b.local ? 'newWorkspace.branches.remote' : 'newWorkspace.branches.available') : undefined,
      description: reason ?? note ?? (b.checkedOutAt ? tildify(b.checkedOutAt, home) : undefined),
      leading: <GitBranch size={13} aria-hidden />,
      trailing: <BranchTags branch={b} inUse={!reason} />
    }
  })

  if (inline) {
    return (
      <Card className="nw-branch-shelf">
        <TextInput
          type="search"
          aria-label={t('newWorkspace.branches.search')}
          placeholder={t('newWorkspace.branches.search')}
          className="dlg-fill"
          autoFocus={openOnMount}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query) {
              e.preventDefault()
              e.stopPropagation()
              setQuery('')
            }
          }}
        />
        {options.length > 0 ? (
          <Listbox className="nw-branch-results" label={label} mono options={options} value={value} onChange={onChange} />
        ) : (
          <Status tone="off" role="status" label={branches === null ? t('newWorkspace.branches.loading') : query ? t('newWorkspace.branches.noMatch') : t('newWorkspace.branches.none')} />
        )}
        {ranked.length > items.length && <small className="nw-hint">{t('newWorkspace.branches.more', { count: ranked.length - items.length })}</small>}
      </Card>
    )
  }

  return (
    <Combobox
      className="nw-combo"
      label={label}
      mono
      options={options}
      value={value}
      onChange={onChange}
      query={query}
      onQueryChange={setQuery}
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setQuery('')
      }}
      placeholder={value || placeholder}
      autoFocus={openOnMount}
      leading={<GitBranch size={13} aria-hidden />}
      trailing={
        <>
          {!open && selected && <BranchTags branch={selected} inUse={false} />}
          <ChevronDown size={13} aria-hidden />
        </>
      }
      empty={
        branches === null ? (
          <>
            <Spinner size={12} /> {t('newWorkspace.branches.loading')}
          </>
        ) : query ? (
          t('newWorkspace.branches.noMatch')
        ) : (
          t('newWorkspace.branches.none')
        )
      }
      footer={ranked.length > items.length ? t('newWorkspace.branches.more', { count: ranked.length - items.length }) : undefined}
    />
  )
}

// ---- repository ----

/** The repository's own icon, or a folder when it has none. */
function RepoIcon({ repo }: { repo: Repo }) {
  return repo.icon ? <RepoIconView icon={repo.icon} size={13} /> : <FolderGit2 size={13} aria-hidden />
}

/** The first field: which repository the workspace is made in, with its folder under it. */
function RepoField({ repos, repo, home, onChange }: { repos: Repo[]; repo: Repo; home: string; onChange: (id: string) => void }) {
  const t = useT()
  const [query, setQuery] = useState('')
  const pathId = useId()
  const label = t('newWorkspace.repo.label')
  const options: ListboxOption[] = rankItems(repos, query, (r) => r.name).map((r) => ({
    value: r.id,
    label: r.name,
    description: tildify(r.rootPath, home),
    title: r.rootPath,
    leading: <RepoIcon repo={r} />
  }))

  return (
    <div className="dlg-group">
      <span className="dlg-label">{label}</span>
      {repos.length < 2 ? (
        <Tag className="nw-repo">
          <RepoIcon repo={repo} />
          {repo.name}
        </Tag>
      ) : (
        <Combobox
          className="nw-combo"
          label={label}
          aria-describedby={pathId}
          options={options}
          value={repo.id}
          onChange={onChange}
          query={query}
          onQueryChange={setQuery}
          onOpenChange={(open) => {
            if (!open) setQuery('')
          }}
          placeholder={repo.name}
          leading={<RepoIcon repo={repo} />}
          trailing={<ChevronDown size={13} aria-hidden />}
          empty={t('newWorkspace.repo.noMatch')}
        />
      )}
      <small id={pathId} className="nw-hint nw-path" title={repo.rootPath}>
        <FolderRoot size={11} aria-hidden /> {tildify(repo.rootPath, home)}
      </small>
    </div>
  )
}

// ---- existing worktrees ----

function treeUnavailable(tree: WorktreeInfo, t: RendererT): string | undefined {
  if (tree.workspaceId) return t('newWorkspace.tree.alreadyWorkspace')
  if (!tree.branch) return t('newWorkspace.tree.noBranch')
  return undefined
}

/** One worktree as a RadioCards choice: its path, then the branch and how many changes it holds. */
function treeOption({ path, home, meta, reason }: { path: string; home: string; meta: ReactNode; reason?: string }): RadioCardOption<string> {
  return {
    value: path,
    label: (
      <span className="nw-tree-path mono" title={path}>
        {tildify(path, home)}
      </span>
    ),
    description: <span className="nw-tree-meta">{meta}</span>,
    icon: <FolderGit2 size={15} />,
    disabled: Boolean(reason),
    reason
  }
}

function treeMeta(tree: WorktreeInfo, t: RendererT): ReactNode {
  return (
    <>
      {tree.branch ? (
        <span className="nw-tree-branch">
          <GitBranch size={11} aria-hidden /> {tree.branch}
        </span>
      ) : (
        <span>{t('newWorkspace.tree.detached')}</span>
      )}
      <span aria-hidden>·</span>
      {tree.dirty > 0 ? <span className="nw-dirty">{t('newWorkspace.tree.dirty', { count: tree.dirty })}</span> : <span>{t('newWorkspace.tree.clean')}</span>}
    </>
  )
}

// ---- first-message files ----

/** A file for the first message. Pasted data is staged first, so every file has a path; images keep a thumbnail. */
interface PendingFile {
  path: string
  name: string
  kind: Attachment['kind']
  // A data: URL (the page's CSP allows data: images, not blob:).
  preview?: string
}

// Like the chat composer: 10 at a time, 20 in all.
const MAX_ADDED = 10
const MAX_FILES = 20
const MAX_PREVIEW_BYTES = 8 * 1024 * 1024
const IMAGE_NAME = /\.(png|jpe?g|gif|webp|bmp|svg)$/i

function fileKind(name: string, type = ''): Attachment['kind'] {
  if (type.startsWith('image/') || IMAGE_NAME.test(name)) return 'image'
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf'
  return 'file'
}

/** Pasted or dropped files: ones from disk are used where they are, clipboard data (a screenshot) is staged. */
async function readFiles(files: File[]): Promise<PendingFile[]> {
  const out: PendingFile[] = []
  for (const file of files.slice(0, MAX_ADDED)) {
    const name = file.name || `pasted-${Date.now()}.png`
    const kind = fileKind(name, file.type)
    const onDisk = bridge.pathForFile(file)
    const showable = kind === 'image' && file.size <= MAX_PREVIEW_BYTES
    const data = !onDisk || showable ? toBase64(await file.arrayBuffer()) : undefined
    const path = onDisk || (await attempt(() => api.stageAttachment(name, data!)))
    if (!path) continue
    out.push({ path, name, kind, ...(showable && data ? { preview: `data:${file.type || 'image/png'};base64,${data}` } : {}) })
  }
  return out
}

function FileThumb({ file, onRemove }: { file: PendingFile; onRemove: () => void }) {
  const t = useT()
  if (!file.preview) return <AttachmentChip attachment={file} onRemove={onRemove} />
  return <MediaThumb src={file.preview} name={file.name} title={file.name} onRemove={onRemove} removeLabel={t('composer.attachment.remove', { name: file.name })} />
}

// ---- dialog ----

/** G1: the "Terminal agent" choice in the Model select: `terminal:<id>`. */
const TERMINAL_PREFIX = 'terminal:'
/** "Auto" in the Model select (docs/router.md, section 20): Foreman picks the model from the first message. */
const AUTO_VALUE = 'auto'

function WorkspaceModelSelect({
  value,
  onChange,
  note,
  auto,
  onAuto,
  terminalAgent,
  onTerminalAgent,
  onSignIn
}: {
  value: Loadout
  onChange: (choice: Loadout) => void
  note?: string
  // Auto is chosen, and the way to choose it (offered only where a chat can start on it: a Claude Code sign-in that offers Opus).
  auto?: boolean
  onAuto?: () => void
  terminalAgent?: string | null
  onTerminalAgent?: (id: string) => void
  // Open Settings → Agents & models for an agent whose sign-in is missing.
  onSignIn?: (agent: AgentKind) => void
}) {
  const t = useT()
  const available = useStore((s) => availableAgents(s))
  // Claude and Codex stay selectable when signed out; the choice says so and offers sign-in.
  const statuses = useAgentStatuses()
  const signedOut = (agent: AgentKind) => agentReadiness(agent, { status: statuses[agent] }).needsSignIn
  const chosenSignedOut = !terminalAgent && signedOut(value.agent)
  const catalog = useStore((s) => s.snapshot!.catalog)
  const chosenSettings = useStore((s) => s.snapshot!.settings)
  const hidden = useStore((s) => s.snapshot!.settings.hiddenModels) ?? NO_HIDDEN
  const prefs = useStore((s) => s.snapshot!.settings.agentPrefs)
  // G1: the enabled Chat agents too, in catalog order after the Full ones; O8: hidden models left out (the chosen one stays).
  const groups = useMemo(
    () =>
      (Object.keys(available) as AgentKind[])
        .filter((agent) => available[agent] || agent === value.agent)
        .map((agent) => {
          const listed = chosenModels(agent, chosenSettings)?.map((id) => modelInfo(agent, id)) ?? modelsFor(agent)
          const models = pickerModels(listed, hidden, value).shown
          // Keep a saved model selectable even if the agent no longer lists it.
          if (agent === value.agent && !models.some((model) => isSameModel(agent, model.id, value.model))) {
            return { agent, models: [modelInfo(agent, value.model), ...models] }
          }
          return { agent, models }
        }),
    [available, catalog, chosenSettings, hidden, value]
  )
  const terminals = useMemo(() => (onTerminalAgent ? enabledAgentIds(prefs, 'terminal') : []), [onTerminalAgent, prefs])
  const selected = groups.find((group) => group.agent === value.agent)?.models.find((model) => isSameModel(value.agent, model.id, value.model))

  const refresh = () => {
    for (const { agent } of groups) {
      const entry = catalog.agents[agent]
      if (available[agent] && !entry?.fetchedAt && !entry?.loading && !entry?.error) void api.refreshModels(agent).catch(() => undefined)
    }
  }

  return (
    <Field
      label={t('newWorkspace.model.label')}
      description={
        <>
          {terminalAgent ? t('newWorkspace.model.terminalHint', { agent: catalogAgent(terminalAgent)?.name ?? terminalAgent }) : auto ? t('newWorkspace.model.autoHint') : note}
          {chosenSignedOut && (
            <span className="nw-signin">
              <Status tone="warn" label={t('agentReadiness.notSignedIn')} /> {t('newWorkspace.model.signedOut', { agent: AGENTS[value.agent].label })}{' '}
              {onSignIn && (
                <LinkButton size="sm" underline aria-label={t('chat.notice.signIn', { agent: AGENTS[value.agent].label })} onClick={() => onSignIn(value.agent)}>
                  {t('agentReadiness.signIn')}
                </LinkButton>
              )}
            </span>
          )}
        </>
      }
    >
      {(control) => (
        <Select
          {...control}
          className="dlg-fill"
          value={terminalAgent ? `${TERMINAL_PREFIX}${terminalAgent}` : auto ? AUTO_VALUE : `${value.agent}:${selected?.id ?? value.model}`}
          onFocus={refresh}
          onChange={(next) => {
            if (next === AUTO_VALUE) return onAuto?.()
            if (next.startsWith(TERMINAL_PREFIX)) return onTerminalAgent?.(next.slice(TERMINAL_PREFIX.length))
            const model = groups.flatMap((group) => group.models).find((model) => `${model.agent}:${model.id}` === next)
            if (model) onChange({ agent: model.agent, model: model.id, effort: model.defaultEffort, fast: false })
          }}
          options={[
            // Auto is not one agent's model but a choice among Claude's, so it stands above the agent groups.
            ...(onAuto && autoLoadout(modelsFor('claude'), 'opus') ? [{ value: AUTO_VALUE, label: t('newWorkspace.model.auto') }] : []),
            ...groups.flatMap(({ agent, models }) => models.map((model) => ({ value: `${agent}:${model.id}`, label: model.label || t('common.default'), group: signedOut(agent) ? `${AGENTS[agent].label} · ${t('agentReadiness.notSignedIn')}` : AGENTS[agent].label }))),
            ...terminals.map((id) => ({ value: `${TERMINAL_PREFIX}${id}`, label: catalogAgent(id)?.name ?? id, group: t('newWorkspace.model.terminalGroup') }))
          ]}
        />
      )}
    </Field>
  )
}

// 'folder': work directly in the repository folder, on one of its branches.
type Mode = 'new' | 'existing' | 'folder'
// What the workspace starts with (offered only while Flows are on; otherwise always a message): a first message, a
// template, a flow run (docs/loops-and-graphs.md), or an issue or pull request link.
type StartWith = 'message' | 'template' | 'flow' | 'link'

export function NewWorkspaceDialog({ repoId: initialRepoId, initialPrompt, initialTemplateId }: { repoId: string; initialPrompt?: string; initialTemplateId?: string }) {
  const t = useT()
  const allRepos = useStore((s) => s.snapshot!.repos)
  const organizations = useStore((s) => s.snapshot!.organizations)
  // An organization's memory repository never has workspaces (docs/ai-employees.md §4), so it isn't a choice here.
  const repos = useMemo(() => workspaceRepos(allRepos, organizations), [allRepos, organizations])
  const repoSettings = useStore((s) => s.snapshot!.repoSettings)
  const settings = useStore((s) => s.snapshot!.settings)
  const home = useStore((s) => s.snapshot!.homeDir)
  const platform = useStore((s) => s.snapshot!.platform)
  // The draft kept when the dialog last closed on this repository without starting (Escape, Cancel) comes back with
  // what was typed, unless the dialog opened with a prompt of its own (a template's, an issue's): then the draft waits
  // for the next plain New workspace. Discard drops it.
  const [draft, setDraft] = useState<NewWorkspaceDraft | undefined>(() => (initialPrompt ? undefined : getState().newWorkspaceDrafts[initialRepoId]))
  const [repoId, setRepoId] = useState(initialRepoId)
  const repo = repos.find((r) => r.id === repoId)
  const defaultMode = (id: string): Mode => (repoSettings[id]?.values.workInRepoFolder ? 'folder' : 'new')
  const [mode, setMode] = useState<Mode>(() => defaultMode(initialRepoId))
  // Cloud workspaces: where the worktree lives. Cloud is offered only when cloud workspaces are on and the repository's Cloud setting is.
  const [location, setLocation] = useState<RunsOnLocation>('local')
  const readiness = useCloudReadiness(repo)
  const inCloud = location === 'cloud' && Boolean(readiness?.offer) && !blocksChoice(readiness?.block)
  // Always the repository's base branch when the dialog opens.
  const [base, setBase] = useState(repo?.defaultBranch ?? '')
  const [branchKind, setBranchKind] = useState<'new' | 'existing'>(draft?.branchKind ?? 'new')
  const [newName, setNewName] = useState(draft?.newName ?? '')
  const [existing, setExisting] = useState(draft?.existing ?? '')
  // The branch to work on in the repository folder; '' until we know what it has checked out.
  const [direct, setDirect] = useState('')
  const directTaken = useStore((s) => s.snapshot!.workspaces.find((w) => w.repoId === repoId && w.direct && w.state !== 'archived'))
  const workspaces = useStore((s) => s.snapshot!.workspaces)
  const [prompt, setPrompt] = useState(draft?.prompt ?? initialPrompt ?? '')
  // Start with (Flows on): Message and Template are today's first message; Flow picks a flow and opens the Run a flow page for it, this repository and base branch.
  const flowsOn = Boolean(settings.flows)
  const [startWith, setStartWith] = useState<StartWith>(draft?.startWith ?? 'message')
  const startsFlow = flowsOn && startWith === 'flow'
  const [linkText, setLinkText] = useState(draft?.linkText ?? '')
  const [flowId, setFlowId] = useState<string | undefined>()
  // The template the message was written from; kept while it is edited, dropped when it is cleared.
  const [templateId, setTemplateId] = useState<string | undefined>(draft ? draft.templateId : initialTemplateId)
  const promptInput = useRef<HTMLTextAreaElement>(null)
  const promptId = useId()
  // Write a full prompt (docs/prompt-writer.md): the call in flight, the questions the agent asked about the message
  // with the person's picks (an option's index or 'own') and own words, and the message as it was, for Undo. An answer
  // about words that have since changed is dropped.
  const [writing, setWriting] = useState(false)
  const [asked, setAsked] = useState<{ request: string; writer: Pick<Loadout, 'agent' | 'model' | 'instance'>; questions: PromptQuestion[]; kind?: PromptKind; notes?: string } | null>(draft?.asked ?? null)
  // Which kind of prompt the button writes: remembered from the last time.
  const [kind, setKind] = useState<PromptKind>(storedPromptKind)
  const chooseKind = (next: PromptKind) => {
    setKind(next)
    try {
      localStorage.setItem(PROMPT_KIND_KEY, next)
    } catch {
      // A preference that can't be kept is only forgotten.
    }
  }
  const [picks, setPicks] = useState<Record<number, string[]>>(draft?.picks ?? {})
  const [ownWords, setOwnWords] = useState<Record<number, string>>(draft?.ownWords ?? {})
  const [written, setWritten] = useState<{ before: string; after: string } | null>(null)
  const writeCall = useRef(0)
  const promptNow = useRef(prompt)
  promptNow.current = prompt
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [loadout, setLoadout] = useState<Loadout>(() => settings.loadouts[0] ?? { agent: 'claude', model: DEFAULT_MODEL.claude, fast: false })
  // Set once the user picks a model themselves; from then on it beats a template's start model.
  const [modelChosen, setModelChosen] = useState(false)
  // "Auto" picked in the Model select: Foreman chooses the first chat's model from the first message. An explicit choice, so
  // it outranks a template's start model; it needs a chat to start on, so a Terminal agent clears it.
  const [auto, setAuto] = useState(false)
  // G1: a Terminal agent to open in the new workspace instead of a chat (it runs its own CLI in a terminal tab).
  const [terminalAgent, setTerminalAgent] = useState<string | null>(null)
  // Integrations switched away from the repository's defaults for this workspace.
  const [integrations, setIntegrations] = useState<WorkspaceIntegrations>({})
  const tools = useWorkspaceTools(repo, integrations)
  // Linear and Slack tools don't reach a sandbox, and a Terminal agent runs its own CLI.
  const offerTools = tools.length > 0 && !inCloud && !terminalAgent
  const repoTemplates = useStore((s) => s.snapshot!.repoTemplates)
  const chosenTemplate = prompt.trim() ? templateById(settings.promptTemplates, repoTemplates, templateId) : undefined
  const templateModel = modelChosen ? undefined : chooseStartLoadout(undefined, chosenTemplate).loadout
  const [runSetup, setRunSetup] = useState(false)
  const [trees, setTrees] = useState<WorktreeInfo[] | null>(null)
  const [treesError, setTreesError] = useState<string | null>(null)
  const [chosenPath, setChosenPath] = useState<string | null>(null)
  // A folder picked with Browse that isn't in the list.
  const [browsed, setBrowsed] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const [files, setFiles] = useState<PendingFile[]>(draft?.files ?? [])
  const [dragging, setDragging] = useState(false)
  const branches = useBranches(repo)
  const flows = useRunnableFlows(repoId, startsFlow)
  // Always a flow once the list is in: the one picked, else the first listed (the repository may have changed under a pick).
  const chosenFlow = flows?.find((f) => f.id === flowId) ?? flows?.[0]
  // Start with › Issue or PR: the link field is what the link detection reads; otherwise the first message is.
  const linkSource = flowsOn && startWith === 'link' ? linkText : prompt
  // A GitHub issue or PR link (O2: or a GitLab MR or issue) in the first message: one line says what it is; the PR's base becomes the base branch.
  const link = useMemo(() => (startsFlow ? null : findScmLink(linkSource)), [linkSource, startsFlow])
  const linkUrl = link?.url
  const [linkInfo, setLinkInfo] = useState<{ url: string; info?: GithubLinkInfo; error?: string } | null>(null)
  useEffect(() => {
    if (!linkUrl || !repoId) {
      setLinkInfo(null)
      return
    }
    let stale = false
    const timer = setTimeout(() => {
      api.resolveGithubLink(repoId, linkUrl).then(
        (info) => !stale && setLinkInfo({ url: linkUrl, info }),
        (err) => !stale && setLinkInfo({ url: linkUrl, error: message(err) })
      )
    }, 350)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [linkUrl, repoId])
  const resolved = linkInfo && linkInfo.url === linkUrl ? linkInfo.info : undefined
  // Integrations: a Linear issue in the first message (when no GitHub or GitLab link is), read with the repository's Linear connection.
  const hasLinear = useHasLinear(repo)
  const linear = useLinearIntake(repoId, prompt, hasLinear && !link)
  const checksOutPr = resolved?.kind === 'pr' && !resolved.problem && mode === 'new' && branchKind === 'new' && !repo?.plain
  useEffect(() => {
    if (checksOutPr && resolved?.baseRef) setBase(resolved.baseRef)
  }, [checksOutPr, resolved?.baseRef])
  const mac = platform === 'darwin'
  // Closing without starting (Escape, Cancel, or going to Settings or a flow's page) keeps what was typed as this
  // repository's draft, or drops the draft when nothing is; a draft that waited while a prompt of the dialog's own was
  // shown stays as it was. Starting the workspace drops it.
  const restoredFrom = draft ? initialRepoId : undefined
  const close = () => {
    const id = repo?.id ?? repoId
    if (!(initialPrompt && getState().newWorkspaceDrafts[id])) {
      const typed = Boolean(prompt.trim() || linkText.trim() || newName.trim() || files.length || asked)
      const kept: NewWorkspaceDraft | null = typed
        ? { prompt, templateId, startWith, linkText, files, asked, picks, ownWords, branchKind, newName, existing, at: new Date().toISOString() }
        : null
      keepNewWorkspaceDraft(id, kept, restoredFrom !== id ? restoredFrom : undefined)
    }
    openNewWorkspace(null)
  }
  const finish = () => {
    if (!initialPrompt) keepNewWorkspaceDraft(repo?.id ?? repoId, null, restoredFrom)
    openNewWorkspace(null)
  }
  // Discard: the draft goes, and the form with it; focus goes to the empty message.
  const discardDraft = () => {
    keepNewWorkspaceDraft(repo?.id ?? repoId, null, restoredFrom)
    setDraft(undefined)
    setPrompt('')
    setTemplateId(undefined)
    setStartWith('message')
    setLinkText('')
    setFiles([])
    setAsked(null)
    setPicks({})
    setOwnWords({})
    setWritten(null)
    setBranchKind('new')
    setNewName('')
    setExisting('')
    requestAnimationFrame(() => promptInput.current?.focus())
  }

  const loadTrees = async (id: string): Promise<WorktreeInfo[] | null> => {
    try {
      const all = await api.listWorktrees(id)
      setTrees(all)
      setTreesError(null)
      return all
    } catch (err) {
      setTreesError(message(err))
      return null
    }
  }

  useEffect(() => {
    if (mode !== 'existing' || !repo) return
    setTrees(null)
    void loadTrees(repo.id)
  }, [mode, repo?.id])

  // The repository folder's current branch, or the base branch when it's detached.
  const rootBranch = repo ? branches.list?.find((b) => b.checkedOutAt && samePath(b.checkedOutAt, repo.rootPath, platform)) : undefined
  useEffect(() => {
    if (!direct && branches.list && repo) setDirect(rootBranch?.name ?? repo.defaultBranch)
  }, [branches.list, direct, repo, rootBranch])

  // The repository was removed while the dialog was open: nothing to keep a draft for.
  useEffect(() => {
    if (!repo) openNewWorkspace(null)
  }, [repo])

  if (!repo) return null

  const hasSetup = Boolean(repoSettings[repo.id]?.values.setupScript.trim())
  // The workspace already open where a branch is checked out, if one is.
  const openOn = (b: BranchInfo | undefined) => {
    const at = b?.checkedOutAt
    return at ? workspaces.find((w) => w.repoId === repo.id && w.state !== 'archived' && !w.cloud && w.path && samePath(w.path, at, platform)) : undefined
  }
  // Check out existing on a branch with an open workspace opens that workspace instead of making one.
  const reopens = mode === 'new' && branchKind === 'existing' && !inCloud ? openOn(branches.list?.find((b) => b.name === existing)) : undefined
  const autoName = settings.autoRenameBranches && !settings.privacyMode
  const others = trees?.filter((tree) => !tree.isMain) ?? null

  const changeRepo = (id: string) => {
    const next = repos.find((r) => r.id === id)
    if (!next || id === repo.id) return
    setRepoId(id)
    setMode(defaultMode(id))
    if (next.plain && startWith === 'flow') setStartWith('message')
    setBase(next.defaultBranch)
    setExisting('')
    setDirect('')
    setChosenPath(null)
    setBrowsed(null)
    setRunSetup(false)
    setLocation('local')
    setIntegrations({})
    setFlowId(undefined)
  }

  const changeStartWith = (next: StartWith) => {
    setStartWith(next)
    // A template is picked from today's picker, opened; a flow runs in a new worktree from the base branch, here.
    if (next === 'template') setTemplatesOpen(true)
    if (next === 'flow') {
      setMode('new')
      setBranchKind('new')
      setLocation('local')
      setTerminalAgent(null)
    }
  }

  const browse = async () => {
    const picked = await attempt(() => api.pickPath({ kind: 'directory', title: t('newWorkspace.browse.title') }))
    if (!picked) return
    const all = (await loadTrees(repo.id)) ?? trees ?? []
    const match = all.find((tree) => samePath(tree.path, picked, platform))
    if (match?.isMain) {
      showToast(t('newWorkspace.browse.mainCheckout', { repo: repo.name }))
      return
    }
    if (match) {
      const reason = treeUnavailable(match, t)
      if (match.workspaceId) return showToast(t('newWorkspace.browse.alreadyWorkspace'))
      if (reason) return showToast(t('newWorkspace.browse.noBranch'))
      setBrowsed(null)
      setChosenPath(match.path)
      return
    }
    setBrowsed(picked)
    setChosenPath(picked)
  }

  const addFiles = (added: PendingFile[]) => {
    if (added.length) setFiles((current) => [...current, ...added.filter((a) => !current.some((c) => c.path === a.path))].slice(0, MAX_FILES))
  }
  const attach = async () => {
    const paths = await attempt(() => api.pickFiles())
    if (paths?.length) addFiles(paths.slice(0, MAX_ADDED).map((path) => ({ path, name: path.split(/[\\/]/).pop() || path, kind: fileKind(path) })))
  }
  // The model the workspace will start on writes the prompt, for itself, on its account; offered for Claude Code and Codex only.
  // Auto: Opus writes it (Auto's pick isn't known until the message is sent).
  const startOn = (auto ? autoLoadout(modelsFor('claude'), 'opus') : undefined) ?? templateModel ?? loadout
  const writeOffered = Boolean(promptTargetFor(startOn.agent, startOn.model))
  const writeFullPrompt = async (answers?: { question: string; answer: string }[]) => {
    const request = answers && asked ? asked.request : prompt
    const writer = answers && asked ? asked.writer : { agent: startOn.agent, model: startOn.model, ...(startOn.instance ? { instance: startOn.instance } : {}) }
    // The second call writes the kind the first one asked as, from the notes it made, so it needn't read the repository again.
    const asKind = answers && asked?.kind ? asked.kind : kind
    const call = ++writeCall.current
    setWriting(true)
    const result = await attempt(() =>
      api.writePrompt({ request, ...writer, kind: asKind, ...(asKind === 'repo' ? { repoId } : {}), ...(answers ? { answers, ...(asked?.notes ? { notes: asked.notes } : {}) } : {}) })
    )
    if (call !== writeCall.current) return
    setWriting(false)
    if (!result || promptNow.current !== request) return
    if (result.status === 'ask') {
      setAsked({ request, writer, questions: result.questions, kind: asKind, ...(result.notes ? { notes: result.notes } : {}) })
      setPicks({})
      setOwnWords({})
      return
    }
    setAsked(null)
    if (result.status === 'draft') {
      setWritten({ before: request, after: result.prompt })
      setPrompt(result.prompt)
      setTemplateId((id) => templateAfterEdit(id, result.prompt))
      requestAnimationFrame(() => promptInput.current?.focus())
    } else if (result.status === 'unchanged') showToast(t('newWorkspace.write.unchanged'))
    else if (result.status === 'failed') showToast(t(WRITE_FAILED[result.reason], { max: PROMPT_WRITER_LIMITS.request }), 'error')
    else showToast(result.message)
  }
  // Each question's picks: an option's index, or 'own' for the person's own words. Several picks are joined with "; ";
  // a question left unpicked, or with its own words left empty, is skipped.
  const writeAnswers = (asked?.questions ?? []).flatMap((q, i) => {
    const picked = picks[i] ?? []
    const parts = picked.filter((p) => p !== 'own').map((p) => q.options[Number(p)])
    const own = picked.includes('own') ? (ownWords[i] ?? '').trim() : ''
    const answer = [...parts, ...(own ? [own] : [])].join('; ').slice(0, PROMPT_WRITER_LIMITS.answer)
    return answer ? [{ question: q.question, answer }] : []
  })
  const togglePick = (i: number, pick: string) =>
    setPicks((current) => ({ ...current, [i]: (current[i] ?? []).includes(pick) ? current[i].filter((p) => p !== pick) : [...(current[i] ?? []), pick] }))
  // While the agent asks, the questions take the message's place, so focus goes to the first of them; Edit puts the
  // message back (and drops the questions, which were about the words as they were).
  const questionList = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (asked) questionList.current?.querySelector<HTMLElement>('input')?.focus()
  }, [asked])
  const editMessage = () => {
    setAsked(null)
    requestAnimationFrame(() => promptInput.current?.focus())
  }
  const writeBlocked = settings.privacyMode ? t('newWorkspace.write.privacy') : prompt.length > PROMPT_WRITER_LIMITS.request ? t('newWorkspace.write.tooLong', { max: PROMPT_WRITER_LIMITS.request }) : undefined
  const canWrite = writeOffered && !writing && !asked && !terminalAgent && Boolean(prompt.trim()) && !writeBlocked

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...e.clipboardData.files]
    if (!pasted.length) return
    e.preventDefault()
    void readFiles(pasted).then(addFiles)
  }
  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    if (!terminalAgent) void readFiles([...e.dataTransfer.files]).then(addFiles)
  }

  const canSubmit = repo.plain ? !directTaken :
    (mode === 'new' ? Boolean(base.trim()) && (branchKind === 'new' || Boolean(existing)) : mode === 'folder' ? Boolean(direct) && !directTaken : Boolean(chosenPath)) &&
    // At the running limit a cloud workspace is refused until one is put to sleep.
    !(inCloud && readiness?.block === 'limit')

  const flowReady = Boolean(chosenFlow) && Boolean(base.trim())

  /** Start with › Flow: the Run a flow page for the chosen flow, this repository and base branch (its inputs and models are chosen there). */
  const openRunPage = () => {
    if (!chosenFlow || !flowReady) return
    close()
    openFlowRun(chosenFlow.id, { repoId: repo.id, baseBranch: base })
  }

  // `only`: Create workspace only (Start with › Flow): the workspace the form describes, with no first message.
  const submit = async (only = false) => {
    if (!canSubmit || working) return
    setWorking(true)
    // Issue or PR: the link, then anything written under it.
    const source = flowsOn && startWith === 'link' ? [linkText.trim(), prompt.trim()].filter(Boolean).join('\n\n') : prompt
    // G1: a Terminal agent takes no first message; it gets its terminal tab once the workspace exists.
    const text = terminalAgent || only ? undefined : (link ? fillIssuePlaceholders(source.trim(), link) : source.trim()) || undefined
    // The link is only sent once it has been read, so a typo'd URL doesn't block creating the workspace.
    // A cloud workspace checks the pull request out in its sandbox when it's on the repository's own GitHub remote (main says so otherwise).
    const githubUrl = resolved && !(resolved.kind === 'pr' && resolved.problem && mode === 'new') ? linkUrl : undefined
    // A Linear issue goes along once it has been read (a problem, like another workspace's issue, leaves it out).
    const linearIssue = !only && linear?.info?.issue ? linear.ref : undefined
    const fromTemplate = text ? templateId : undefined
    const attachments = terminalAgent || only || !files.length ? undefined : files.map((f) => f.path)
    // The template's start model is applied by the app when no model was chosen here.
    const sendLoadout = auto || templateModel ? undefined : loadout
    const sendAuto = auto && !terminalAgent ? { auto: true as const } : {}
    // Every switchable integration as it was shown, so later changes to the defaults don't flip this workspace.
    const chosenTools: WorkspaceIntegrations | undefined = offerTools ? Object.fromEntries(tools.map((x) => [x.service, x.on])) : undefined
    let ok: boolean
    if (reopens) {
      selectWorkspace(reopens.id)
      // What was written goes into a new tab's composer there, unsent.
      if (text) {
        const session = await newChat(reopens.id)
        if (session) fillComposer(reopens.id, session.id, text, fromTemplate)
      }
      ok = true
    } else if (repo.plain) {
      // A folder outside git has one place to work, the folder; 'direct' also keeps a PR link to its text.
      ok = await createWorkspace(repo.id, { branch: { kind: 'direct', name: '' }, runSetup: hasSetup && runSetup, prompt: text, templateId: fromTemplate, attachments, loadout: sendLoadout, ...sendAuto, githubUrl, linearIssue, integrations: chosenTools })
    } else if (mode === 'new') {
      const name = newName.trim()
      ok = await createWorkspace(repo.id, {
        baseBranch: base,
        branch: branchKind === 'existing' ? { kind: 'existing', name: existing } : name ? { kind: 'new', name } : { kind: 'new' },
        prompt: text,
        templateId: fromTemplate,
        attachments,
        loadout: sendLoadout,
        ...sendAuto,
        githubUrl,
        linearIssue,
        integrations: chosenTools,
        ...(inCloud ? { location: 'cloud' as const } : {})
      })
    } else if (mode === 'folder') {
      ok = await createWorkspace(repo.id, { branch: { kind: 'direct', name: direct }, runSetup: hasSetup && runSetup, prompt: text, templateId: fromTemplate, attachments, loadout: sendLoadout, ...sendAuto, githubUrl, linearIssue, integrations: chosenTools })
    } else {
      ok = await adoptWorktree(repo.id, chosenPath!, { runSetup: hasSetup && runSetup, prompt: text, templateId: fromTemplate, attachments, loadout: sendLoadout, ...sendAuto, integrations: chosenTools })
    }
    // createWorkspace and adoptWorktree select the new workspace.
    const created = getState().selectedWorkspaceId
    if (ok && terminalAgent && created) openTerminalAgent(created, terminalAgent)
    // On failure the store shows why; keep the dialog so nothing is lost.
    if (ok) finish()
    else setWorking(false)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.defaultPrevented) return
    const modDown = mac ? e.metaKey : e.ctrlKey
    const tag = (e.target as HTMLElement).tagName
    // In the writer's questions, Enter finishes an answer and never creates the workspace: it moves to the next question,
    // and on the last one it writes the prompt. Ctrl+Enter writes the prompt from there.
    const question = (e.target as HTMLElement).closest('.nw-write-question')
    if (question && asked) {
      if (e.altKey || e.shiftKey || tag === 'BUTTON') return
      e.preventDefault()
      if (modDown) return void writeFullPrompt(writeAnswers)
      const groups = [...question.querySelectorAll<HTMLElement>('.nw-write-list > *')]
      const at = groups.findIndex((g) => g.contains(e.target as Node))
      const nextGroup = at >= 0 ? groups[at + 1] : undefined
      const focusable = nextGroup?.querySelector<HTMLElement>('input:checked, input, textarea')
      if (focusable) focusable.focus()
      else void writeFullPrompt(writeAnswers)
      return
    }
    const go = () => (startsFlow ? openRunPage() : void submit())
    if (modDown && !e.altKey && !e.shiftKey) {
      e.preventDefault()
      go()
    } else if (!modDown && !e.altKey && !e.shiftKey && tag !== 'TEXTAREA' && tag !== 'BUTTON' && tag !== 'SELECT') {
      e.preventDefault()
      go()
    }
  }

  const remote = repo.remote || 'origin'
  let fetchHint: ReactNode
  if (branches.error && !branches.list?.length) fetchHint = t('newWorkspace.fetch.listFailed', { error: branches.error })
  else if (!repo.hasOrigin) fetchHint = t('newWorkspace.fetch.noRemote')
  else if (branches.fetch === 'fetching') {
    fetchHint = (
      <>
        <Spinner size={11} /> {t('newWorkspace.fetch.fetching', { remote })}
      </>
    )
  } else if (branches.fetch === 'failed') fetchHint = t('newWorkspace.fetch.failed', { remote })
  else fetchHint = t('newWorkspace.fetch.fetched', { remote, ago: timeAgo(branches.fetchedAt) })

  const submitLabel = reopens ? t('newWorkspace.submit.open', { name: reopens.name }) : mode === 'existing' ? (working ? t('newWorkspace.submit.adding') : t('newWorkspace.submit.add')) : working ? t('newWorkspace.submit.creating') : inCloud && readiness ? t('cloud.nw.submit', { provider: providerLabel(readiness.provider) }) : t('newWorkspace.submit.create')
  // Why a branch can't be the folder's: it's checked out in another worktree.
  const elsewhere = (b: BranchInfo) => (b.checkedOutAt && !samePath(b.checkedOutAt, repo.rootPath, platform) ? t('newWorkspace.branch.checkedOutIn', { path: tildify(b.checkedOutAt, home) }) : undefined)
  const setupCheck = hasSetup && (
    <Checkbox className="nw-check" checked={runSetup} onChange={(e) => setRunSetup(e.target.checked)}>
      {t('newWorkspace.runSetup')}
    </Checkbox>
  )
  // The worktrees to choose from: the list, then a folder picked with Browse that isn't in it.
  const treeOptions: RadioCardOption<string>[] = [
    ...(others ?? []).map((tree) => treeOption({ path: tree.path, home, meta: treeMeta(tree, t), reason: treeUnavailable(tree, t) })),
    ...(browsed ? [treeOption({ path: browsed, home, meta: t('newWorkspace.tree.chosen') })] : [])
  ]
  const treeList = !(treesError && !others) && others !== null && !(others.length === 0 && !browsed)

  return (
    <Dialog
      title={t('palette.newWorkspace')}
      className="nw-modal"
      onClose={close}
      // A click beside it would close it by accident; Escape and Cancel keep the draft.
      closeOnBackdrop={false}
      headerExtra={
        draft && (
          <span className="nw-draft small faint">
            <History size={12} aria-hidden />
            {t('newWorkspace.draft.kept', { age: timeAgo(draft.at) })}
            <span aria-hidden>·</span>
            <LinkButton underline onClick={discardDraft}>
              {t('newWorkspace.draft.discard')}
            </LinkButton>
          </span>
        )
      }
    >
      <div className="nw-body" onKeyDown={onKeyDown}>
        <div className="nw-settings">
          <RepoField repos={repos} repo={repo} home={home} onChange={changeRepo} />
          {readiness?.offer && !startsFlow && !repo.plain && (
            <RunsOnField
              repo={repo}
              readiness={readiness}
              value={location}
              onLeave={close}
              onChange={(next) => {
                setLocation(next)
                // A cloud workspace gets its own clone: a new branch or an existing one, never a folder here.
                if (next === 'cloud') setMode('new')
              }}
            />
          )}
          {repo.plain ? (
            <>
              {setupCheck}
              {directTaken ? <p className="nw-note error-text">{t('newWorkspace.folder.taken', { name: directTaken.name })}</p> : <p className="nw-note">{t('newWorkspace.plain.note')}</p>}
            </>
          ) : (
          <>
          {/* A flow run always makes its own worktrees, so Flow keeps New worktree and says why the others are off. */}
          <Segmented
            plain
            className="nw-mode"
            label={t('newWorkspace.source.label')}
            value={mode}
            options={[
              { value: 'new', label: t('newWorkspace.source.new') },
              { value: 'existing', label: t('newWorkspace.source.existing'), disabled: inCloud || startsFlow, title: startsFlow ? t('newWorkspace.flow.newOnly') : inCloud ? t('cloud.nw.notInCloud') : undefined },
              { value: 'folder', label: t('newWorkspace.source.folder'), disabled: inCloud || startsFlow, title: startsFlow ? t('newWorkspace.flow.newOnly') : inCloud ? t('cloud.nw.notInCloud') : undefined }
            ]}
            onChange={setMode}
          />

          {startsFlow ? (
            <>
              <div className="dlg-group">
                <span className="dlg-label">{t('newWorkspace.base.startFrom')}</span>
                <BranchPicker key={`flow-base-${repo.id}`} branches={branches.list} value={base} onChange={setBase} home={home} label={t('newWorkspace.base.startFrom')} />
                <small className="nw-hint">{fetchHint}</small>
              </div>
              <p className="nw-note">{t('newWorkspace.flow.worktree', { base: base || repo.defaultBranch })}</p>
            </>
          ) : mode === 'new' ? (
            <>
              <div className="dlg-group">
                <span className="dlg-label">{branchKind === 'existing' ? t('newWorkspace.base.label') : t('newWorkspace.base.startFrom')}</span>
                <BranchPicker key={`base-${repo.id}`} branches={branches.list} value={base} onChange={setBase} home={home} label={t('newWorkspace.base.startFrom')} />
                <small className="nw-hint">{fetchHint}</small>
              </div>

              <RadioList
                className="nw-branch"
                legend={t('newWorkspace.branch.label')}
                value={branchKind}
                onChange={setBranchKind}
                options={[
                  {
                    value: 'new',
                    label: t('newWorkspace.branch.new'),
                    extra: branchKind === 'new' && (
                      <Field label={t('newWorkspace.branch.nameLabel')} hideLabel description={autoName ? t('newWorkspace.branch.helpAuto') : t('newWorkspace.branch.helpGenerated')} className="nw-indent">
                        {(control) => (
                          <TextInput
                            {...control}
                            mono
                            className="dlg-fill"
                            spellCheck={false}
                            autoComplete="off"
                            value={newName}
                            onChange={(e) => setNewName(e.target.value)}
                            placeholder={autoName ? t('newWorkspace.branch.placeholderAuto') : t('newWorkspace.branch.placeholderGenerated')}
                          />
                        )}
                      </Field>
                    )
                  },
                  {
                    value: 'existing',
                    label: t('newWorkspace.branch.checkoutExisting'),
                    extra: branchKind === 'existing' && (
                      <div className="nw-indent">
                        <BranchPicker
                          key={`existing-${repo.id}`}
                          branches={branches.list}
                          value={existing}
                          onChange={setExisting}
                          home={home}
                          label={t('newWorkspace.branch.existingLabel')}
                          placeholder={t('newWorkspace.branch.choose')}
                          // A remote workspace clones the repository, so a branch checked out here is free there.
                          inUse={(b) => {
                            if (!b.checkedOutAt || inCloud) return undefined
                            const open = openOn(b)
                            if (open) return t('newWorkspace.branch.opensWorkspace', { name: open.name })
                            return samePath(b.checkedOutAt, repo.rootPath, platform)
                              ? t('newWorkspace.branch.worksInFolder')
                              : t('newWorkspace.branch.addsWorktree', { path: tildify(b.checkedOutAt, home) })
                          }}
                          openOnMount={!existing}
                          inline
                        />
                      </div>
                    )
                  }
                ]}
              />
            </>
          ) : mode === 'folder' ? (
            <>
              <div className="dlg-group">
                <span className="dlg-label">{t('newWorkspace.branch.label')}</span>
                <BranchPicker key={`direct-${repo.id}`} branches={branches.list} value={direct} onChange={setDirect} home={home} label={t('newWorkspace.branch.label')} unavailable={elsewhere} />
                <small className="nw-hint">
                  <FolderRoot size={11} aria-hidden /> {tildify(repo.rootPath, home)}
                  {direct && rootBranch && direct !== rootBranch.name ? ` · ${t('newWorkspace.folder.switches', { from: rootBranch.name, to: direct })}` : ''}
                </small>
              </div>
              {setupCheck}
              {directTaken ? (
                <p className="nw-note error-text">{t('newWorkspace.folder.taken', { name: directTaken.name })}</p>
              ) : (
                <p className="nw-note">{t.rich('newWorkspace.folder.note', { branch: <code>{direct || t('newWorkspace.folder.theBranch')}</code> })}</p>
              )}
            </>
          ) : (
            <>
              <div className="dlg-group">
                {treeList ? (
                  <RadioCards className="nw-trees" layout="stack" legend={t('newWorkspace.tree.label')} value={chosenPath ?? undefined} onChange={setChosenPath} options={treeOptions} />
                ) : (
                  <>
                    <span className="dlg-label">{t('newWorkspace.tree.label')}</span>
                    {treesError && !others ? (
                      <div className="nw-trees-empty error-text" role="alert">
                        {t('newWorkspace.tree.listFailed', { error: treesError })}
                      </div>
                    ) : others === null ? (
                      <div className="nw-trees-empty" role="status">
                        <Spinner size={12} /> {t('newWorkspace.tree.looking')}
                      </div>
                    ) : (
                      <div className="nw-trees-empty">{t.rich('newWorkspace.tree.none', { command: <code>git worktree add</code> })}</div>
                    )}
                  </>
                )}
                <div>
                  <Button size="sm" className="nw-browse" icon={<FolderOpen size={13} />} onClick={() => void browse()}>
                    {t('newWorkspace.tree.browse')}
                  </Button>
                </div>
              </div>
              {setupCheck}
              <p className="nw-note">{t('newWorkspace.tree.note')}</p>
            </>
          )}
          </>
          )}

          {!startsFlow && (
          <WorkspaceModelSelect
            value={templateModel ?? loadout}
            onChange={(choice) => {
              setLoadout(choice)
              setModelChosen(true)
              setTerminalAgent(null)
              setAuto(false)
            }}
            auto={auto && !terminalAgent}
            onAuto={() => {
              setAuto(true)
              setTerminalAgent(null)
            }}
            terminalAgent={terminalAgent}
            onTerminalAgent={(id) => {
              setTerminalAgent(id)
              setAuto(false)
            }}
            onSignIn={(agent) => {
              close()
              openSettingsPage({ section: 'agents', agent })
            }}
            note={templateModel && chosenTemplate ? t('newWorkspace.model.fromTemplate', { name: chosenTemplate.name }) : undefined}
          />
          )}
          {offerTools && !startsFlow && (
            <Field label={t('workspaceIntegrations.label')} description={t('workspaceIntegrations.help')}>
              {(control) => (
                <IntegrationsMenu
                  repoId={repo.id}
                  control={control}
                  tools={tools}
                  triggerClassName="nw-integrations"
                  onChange={(service, on) => setIntegrations((current) => ({ ...current, [service]: on }))}
                />
              )}
            </Field>
          )}
        </div>

        <div className="nw-message">
          {flowsOn && (
            <Segmented
              className="nw-start-with"
              label={t('newWorkspace.startWith.label')}
              value={startWith}
              options={[
                { value: 'message', label: t('newWorkspace.startWith.message') },
                { value: 'template', label: t('newWorkspace.startWith.template') },
                // A flow run makes its own worktrees, which a folder outside git can't have.
                { value: 'flow', label: t('newWorkspace.startWith.flow'), disabled: Boolean(repo.plain), title: repo.plain ? t('newWorkspace.plain.noFlow') : undefined },
                { value: 'link', label: t('newWorkspace.startWith.link') }
              ]}
              onChange={changeStartWith}
            />
          )}
          {startsFlow ? (
            <div className="nw-flow">
              {flows === null ? (
                <Status tone="off" role="status" label={t('newWorkspace.flow.loading')} />
              ) : flows.length === 0 ? (
                <Status tone="off" role="status" label={t('newWorkspace.flow.none')} />
              ) : (
                <>
                  <FlowPicker legend={t('newWorkspace.flow.label')} flows={flows} value={chosenFlow?.id} onChange={setFlowId} />
                  <p className="small faint">{t('newWorkspace.flow.openPage')}</p>
                </>
              )}
            </div>
          ) : (
          <div className="nw-prompt">
            {flowsOn && startWith === 'link' && (
              <Field label={t('newWorkspace.startWith.linkLabel')} description={t('newWorkspace.startWith.linkHelp')} className="nw-link">
                {(control) => <TextInput {...control} spellCheck={false} autoComplete="off" value={linkText} onChange={(e) => setLinkText(e.target.value)} placeholder="https://github.com/owner/repo/pull/123" />}
              </Field>
            )}
            <div className="nw-prompt-head">
              {asked ? (
                <span id={`${promptId}-label`} className="nw-prompt-label">
                  {t.rich('newWorkspace.prompt.label', { optional: <span className="nw-optional">{t('newWorkspace.prompt.optional')}</span> })}
                </span>
              ) : (
                <label htmlFor={promptId} className="nw-prompt-label">
                  {t.rich('newWorkspace.prompt.label', { optional: <span className="nw-optional">{t('newWorkspace.prompt.optional')}</span> })}
                </label>
              )}
              {hasLinear && !terminalAgent && !asked && (
                <LinearIssuesButton
                  repoId={repo.id}
                  onPick={(issue) => {
                    // An empty message gets one that names the issue; otherwise the id goes at the end.
                    setPrompt((current) => (current.trim() ? `${current.trimEnd()} ${issue.identifier}` : t('linearIntake.prompt', { id: issue.identifier })))
                    requestAnimationFrame(() => promptInput.current?.focus())
                  }}
                />
              )}
              {!asked && (
              <TemplatePicker
                open={templatesOpen}
                onOpenChange={setTemplatesOpen}

                side="bottom"
                align="end"
                manageLink={false}
                repoId={repo.id}
                onPick={(template) => {
                  const el = promptInput.current
                  const next = insertTemplate(prompt, el?.selectionStart ?? prompt.length, el?.selectionEnd ?? prompt.length, template.body)
                  setPrompt(next.text)
                  setTemplateId(template.id)
                  requestAnimationFrame(() => {
                    el?.focus()
                    el?.setSelectionRange(...next.selection)
                  })
                }}
              />
              )}
            </div>
            {asked ? (
              <Card role="group" aria-labelledby={`${promptId}-label`} className="nw-write-message">
                <span className="nw-write-request">{prompt}</span>
                <Button size="sm" variant="ghost" icon={<Pencil size={13} />} onClick={editMessage}>
                  {t('common.edit')}
                </Button>
              </Card>
            ) : (
            <div
              className={`nw-composer ${dragging ? 'dragging' : ''} ${terminalAgent ? 'disabled' : ''}`}
              onClick={(e) => e.target === e.currentTarget && promptInput.current?.focus()}
              onDragOver={(e) => {
                e.preventDefault()
                if (!terminalAgent) setDragging(true)
              }}
              onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDragging(false)}
              onDrop={onDrop}
            >
              <TextArea
                bare
                id={promptId}
                ref={promptInput}
                autoFocus
                disabled={Boolean(terminalAgent)}
                value={prompt}
                onChange={(e) => {
                  setPrompt(e.target.value)
                  setTemplateId((id) => templateAfterEdit(id, e.target.value))
                  // The question was about the words as they were.
                  setAsked(null)
                }}
                onPaste={onPaste}
                placeholder={t('newWorkspace.prompt.placeholder')}
              />
              {files.length > 0 && !terminalAgent && (
                <div className="nw-files">
                  {files.map((file) => (
                    <FileThumb key={file.path} file={file} onRemove={() => setFiles((current) => current.filter((f) => f.path !== file.path))} />
                  ))}
                </div>
              )}
              <div className="nw-composer-tools">
                <Button size="sm" variant="ghost" icon={<Paperclip size={13} />} disabled={Boolean(terminalAgent)} onClick={() => void attach()}>
                  {t('newWorkspace.attach.button')}
                </Button>
                <span className="nw-composer-hint">{t('newWorkspace.attach.hint')}</span>
                {writeOffered && (
                  <SplitButton
                    size="sm"
                    variant="ghost"
                    className="nw-write"
                    label={
                      <span className="nw-write-label">
                        {writing ? <Spinner size={13} /> : <Wand size={13} aria-hidden="true" />}
                        {writing ? t(kind === 'repo' ? 'newWorkspace.write.reading' : 'newWorkspace.write.writing') : t(kind === 'repo' ? 'newWorkspace.write.buttonRepo' : 'newWorkspace.write.kindRewrite')}
                      </span>
                    }
                    menuLabel={t('newWorkspace.write.kinds')}
                    // The dialog clips what hangs below its edge: the list is drawn in the page, above the button.
                    portal
                    placement="top-end"
                    disabled={!canWrite}
                    menuDisabled={writing || Boolean(asked) || Boolean(terminalAgent)}
                    title={writeBlocked ?? t('newWorkspace.write.title')}
                    onClick={() => void writeFullPrompt()}
                  >
                    <MenuLabel>{t('newWorkspace.write.button')}</MenuLabel>
                    {PROMPT_KINDS.map((k) => (
                      <MenuRadioItem
                        key={k}
                        checked={kind === k}
                        description={t(k === 'repo' ? 'newWorkspace.write.kindRepoHint' : 'newWorkspace.write.kindRewriteHint')}
                        hint={t(k === 'repo' ? 'newWorkspace.write.timeRepo' : 'newWorkspace.write.timeRewrite')}
                        onSelect={() => chooseKind(k)}
                      >
                        {t(k === 'repo' ? 'newWorkspace.write.kindRepo' : 'newWorkspace.write.kindRewrite')}
                      </MenuRadioItem>
                    ))}
                  </SplitButton>
                )}
              </div>
            </div>
            )}
            {asked && (
              <Card role="group" aria-labelledby={`${promptId}-asked`} className="nw-write-question">
                <p id={`${promptId}-asked`} className="nw-write-head">
                  <strong>{t('newWorkspace.write.questions', { count: asked.questions.length })}</strong> {t('newWorkspace.write.skipHint')}
                </p>
                <div ref={questionList} className="nw-write-list">
                {asked.questions.map((q, i) => {
                  const ownInput = (
                    <TextInput
                      aria-label={t('newWorkspace.write.ownWordsFor', { question: q.question })}
                      autoFocus
                      value={ownWords[i] ?? ''}
                      maxLength={PROMPT_WRITER_LIMITS.answer}
                      onChange={(e) => setOwnWords((current) => ({ ...current, [i]: e.target.value }))}
                    />
                  )
                  const picked = picks[i] ?? []
                  return q.multi ? (
                    <div key={q.question} className="nw-write-multi" role="group" aria-labelledby={`${promptId}-q${i}`}>
                      <span id={`${promptId}-q${i}`} className="small">
                        {q.question} <span className="faint">{t('newWorkspace.write.pickAny')}</span>
                      </span>
                      {q.options.map((label, n) => (
                        <Checkbox key={label} checked={picked.includes(String(n))} onChange={() => togglePick(i, String(n))}>
                          {label}
                        </Checkbox>
                      ))}
                      <Checkbox checked={picked.includes('own')} onChange={() => togglePick(i, 'own')}>
                        {t('newWorkspace.write.ownWords')}
                      </Checkbox>
                      {picked.includes('own') && ownInput}
                    </div>
                  ) : (
                    <RadioList
                      key={q.question}
                      legend={q.question}
                      value={picked[0]}
                      onChange={(value) => setPicks((current) => ({ ...current, [i]: [value] }))}
                      options={[
                        ...q.options.map((label, n) => ({ value: String(n), label })),
                        { value: 'own', label: t('newWorkspace.write.ownWords'), extra: picked[0] === 'own' ? ownInput : undefined }
                      ]}
                    />
                  )
                })}
                </div>
                {/* Pinned under the list, so they stay in reach however many questions there are. Skip writes the
                    prompt from the message alone. */}
                <div className="nw-write-actions">
                  <Button size="sm" variant="primary" disabled={writing} icon={writing ? <Spinner size={13} /> : undefined} onClick={() => void writeFullPrompt(writeAnswers)}>
                    {t('newWorkspace.write.continue')}
                    <Kbd>{mac ? '⌘↵' : 'Ctrl+Enter'}</Kbd>
                  </Button>
                  <Button size="sm" variant="ghost" disabled={writing} onClick={() => void writeFullPrompt([])}>
                    {t('newWorkspace.write.skip')}
                  </Button>
                  <span className="nw-write-count">
                    <Kbd>Enter</Kbd> {t('newWorkspace.write.enterNext')} · {t('newWorkspace.write.answered', { answered: writeAnswers.length, total: asked.questions.length })}
                  </span>
                </div>
              </Card>
            )}
            {written && prompt === written.after && (
              <p className="nw-write-done">
                <span>{t('newWorkspace.write.done')}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Undo2 size={13} />}
                  onClick={() => {
                    setPrompt(written.before)
                    setTemplateId((id) => templateAfterEdit(id, written.before))
                    setWritten(null)
                    promptInput.current?.focus()
                  }}
                >
                  {t('newWorkspace.write.undo')}
                </Button>
              </p>
            )}
            {linear && mode !== 'existing' && <LinearLine intake={linear} />}
            {link && mode !== 'existing' && (
              <>
                <div className="intake-line">
                  {link.kind === 'pr' ? <GitPullRequest size={12} aria-hidden /> : <CircleDot size={12} aria-hidden />}
                  <span>{resolved ? intakeLine(resolved, t) : linkInfo?.url === linkUrl && linkInfo?.error ? linkInfo.error : t(link.kind === 'pr' ? (link.gitlabHost ? 'newWorkspace.link.readingMr' : 'newWorkspace.link.readingPr') : 'newWorkspace.link.readingIssue', { number: link.number, repo: link.repo })}</span>
                </div>
                {resolved?.problem && mode === 'new' && <p className="nw-note">{t('newWorkspace.link.problem', { problem: resolved.problem })}</p>}
                {resolved?.kind === 'pr' && !resolved.problem && !checksOutPr && <p className="nw-note">{t('newWorkspace.link.headOnlyNew')}</p>}
                {resolved && <p className="nw-note">{link.kind === 'pr' ? t('newWorkspace.link.untrustedPr') : t('newWorkspace.link.untrustedIssue')}</p>}
              </>
            )}
          </div>
          )}

          <div className="nw-actions">
            {inCloud && readiness && !startsFlow && <span className="nw-footnote">{remoteFootnote(t, readiness.provider, repoCloud(repo).region, readiness.view)}</span>}
            <Button onClick={close}>{t('common.cancel')}</Button>
            {startsFlow ? (
              <>
                <Button disabled={!canSubmit || working} onClick={() => void submit(true)}>
                  {t('newWorkspace.flow.createOnly')}
                </Button>
                <Button variant="primary" disabled={!flowReady} onClick={openRunPage}>
                  {t('newWorkspace.flow.open')}
                  <Kbd>{mac ? '⌘↵' : 'Ctrl+Enter'}</Kbd>
                </Button>
              </>
            ) : (
              <Button variant={asked ? 'default' : 'primary'} disabled={!canSubmit || working} onClick={() => void submit()}>
                {working && <Spinner size={13} />}
                {asked && !working ? t('newWorkspace.write.createWithout') : submitLabel}
                {!asked && <Kbd>{mac ? '⌘↵' : 'Ctrl+Enter'}</Kbd>}
              </Button>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  )
}

/** Why Write a full prompt wrote nothing; the message is left as it was in every case. */
const PROMPT_KIND_KEY = 'foreman.writePromptKind'
/** The kind of prompt written last time, or the one that reads the repository. */
function storedPromptKind(): PromptKind {
  try {
    const kept = localStorage.getItem(PROMPT_KIND_KEY)
    return (PROMPT_KINDS as readonly string[]).includes(kept ?? '') ? (kept as PromptKind) : 'repo'
  } catch {
    return 'repo'
  }
}

const WRITE_FAILED: Record<PromptWriterFailure, 'newWorkspace.write.privacy' | 'newWorkspace.write.failed.noAgent' | 'newWorkspace.write.tooLong' | 'newWorkspace.write.failed.timeout' | 'newWorkspace.write.failed.invalid' | 'newWorkspace.write.failed.error'> = {
  privacy: 'newWorkspace.write.privacy',
  'no-agent': 'newWorkspace.write.failed.noAgent',
  'too-long': 'newWorkspace.write.tooLong',
  timeout: 'newWorkspace.write.failed.timeout',
  invalid: 'newWorkspace.write.failed.invalid',
  error: 'newWorkspace.write.failed.error'
}

/** "Remote workspaces run on Vercel in iad1." (on a provider without regions, just the provider). */
function remoteFootnote(t: RendererT, provider: CloudProviderId, wanted: string, view: CloudProviderView | undefined): string {
  const region = providerRegion(wanted, providerFacts(provider, view).capabilities, provider)
  const name = providerLabel(provider)
  return region ? t('cloud.nw.footer', { provider: name, region }) : t('cloud.nw.footerNoRegion', { provider: name })
}
