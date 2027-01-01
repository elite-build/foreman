import { ArrowRightLeft, Braces, Check, ChevronDown, ChevronRight, EyeOff, MessageSquarePlus, MousePointer2, Search, Settings2, Sparkle, SquareTerminal, Star, Zap, type LucideIcon } from 'lucide-react'
import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  AGENT_ORDER,
  AGENTS,
  allModels,
  effortAxisLabel,
  effortLabel,
  isSameModel,
  modelInfo,
  modelsFor,
  type AgentKind,
  type EffortLevel,
  type Loadout,
  type ModelInfo
} from '../../../../shared/agents'
import { offers } from '../../../../shared/agentCapabilities'
import { chosenModels, hasTwoLineNames, staticCapabilities } from '../../../../shared/agentCatalog'
import { accountMoveGuess, DEFAULT_MOVE_RULE, instanceLabel, instancesFor, resolveInstance } from '../../../../shared/agentInstances'
import { isModelHidden, pickerModels, type HiddenModels } from '../../../../shared/modelVisibility'
import { PROVIDER_KEYS } from '../../../../shared/providers'
import type { Session } from '../../../../shared/types'
import { accountBlocked, cloudAccountBlocked, continueBlock, modelChoiceAction, type ContinueBlock } from '../../../../shared/switchAgent'
import { api, attempt, availableAgents, getState, modKey, newChat, openSettingsPage, useCapabilities, useStore } from '../../store'
import { t as storeT, useT } from '../../i18n'
import { formatChord } from '../../shortcuts'
import { ActionRow, ChipButton, Glyph, Kbd, LinkButton, Popover, Segmented, Select, Switch, TextInput } from '../../ui'
import { AgentMonogram } from '../agents/AgentMonogram'
import { ManageAgentsRow, PickerAgentGroups } from '../agents/PickerAgents'
import { openTerminalAgent } from '../agents/TerminalAgents'
import '../settings/agents.css'
import '../switchAgent.css'

const AGENT_ICON: Partial<Record<string, LucideIcon>> = {
  claude: Sparkle,
  codex: Braces,
  cursor: MousePointer2,
  opencode: SquareTerminal
}

/** The Full agents' icons; every other catalog agent (#22) shows its two-letter monogram. */
export function AgentIcon({ agent, size = 13 }: { agent: AgentKind | string; size?: number }) {
  const Icon = AGENT_ICON[agent]
  if (!Icon) return <AgentMonogram agent={agent} />
  return <Icon size={size} className={`agent-icon ${agent}`} />
}

// ---- OpenCode model names ----

function providerName(id: string): string {
  if (!id) return storeT('agentPicker.provider.other')
  const envVar = `${id.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
  const known = PROVIDER_KEYS.find((p) => p.envVar === envVar)
  if (known) return known.label
  return id
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ')
}

/**
 * OpenCode ids look like "anthropic/claude-sonnet-4-5", and labels may carry
 * the provider too ("Anthropic/Claude Sonnet 4.5"). Splits off the provider.
 */
export function opencodeModelParts(model: Pick<ModelInfo, 'id' | 'label'>): { provider: string; providerLabel: string; name: string } {
  const idSlash = model.id.indexOf('/')
  const labelSlash = model.label.indexOf('/')
  const fromLabel = model.label !== model.id && labelSlash > 0
  const provider = idSlash > 0 ? model.id.slice(0, idSlash) : fromLabel ? model.label.slice(0, labelSlash).trim().toLowerCase() : ''
  const providerLabel = fromLabel ? model.label.slice(0, labelSlash).trim() : providerName(provider)
  const name = fromLabel ? model.label.slice(labelSlash + 1).trim() : idSlash > 0 && model.label === model.id ? model.id.slice(idSlash + 1) : model.label
  return { provider, providerLabel, name: name || model.id }
}

/** A model of an agent whose labels read "provider/model" (catalog `models.twoLineNames`) split in two; null for any other agent. */
export function modelParts(model: Pick<ModelInfo, 'agent' | 'id' | 'label'>): ReturnType<typeof opencodeModelParts> | null {
  return hasTwoLineNames(model.agent) ? opencodeModelParts(model) : null
}

/** The model's name as the tabs and rows show it: without its provider where the label carries one. */
export function modelName(model: Pick<ModelInfo, 'agent' | 'id' | 'label'>): string {
  return modelParts(model)?.name ?? model.label
}

/**
 * #130: the account a choice asks for. On the chat's own agent a choice always names one (none: the default account);
 * on another agent only an explicit one counts, and otherwise that agent's account follows the workspace.
 */
function accountPatch(session: Session, choice: Loadout): { instanceId?: string | null } {
  if (choice.instance) return { instanceId: choice.instance }
  return choice.agent === session.agent ? { instanceId: null } : {}
}

/** Apply a model choice in this tab. O1: with another agent in a chat with history, this continues the chat with that agent. */
export async function chooseModel(session: Session, choice: Loadout): Promise<void> {
  await attempt(() =>
    api.updateSession(session.id, { agent: choice.agent, model: choice.model, effort: choice.effort, fastMode: choice.fast, ...accountPatch(session, choice) })
  )
}

/** O1 "Open a new chat instead": the other agent starts empty in a new tab, and this chat stays as it is. */
export async function openChatWith(session: Session, choice: Loadout): Promise<void> {
  await newChat(session.workspaceId, { agent: choice.agent, model: choice.model, effort: choice.effort, fastMode: choice.fast, ...accountPatch(session, choice) })
}

// O1: a loadout shortcut for another agent opens the picker on the same choice the picker offers.
const ASK_SWITCH = 'foreman:o1-ask-switch'

function matches(model: ModelInfo, query: string): boolean {
  const q = query.toLowerCase()
  const provider = modelParts(model)?.providerLabel.toLowerCase() ?? ''
  return (
    model.label.toLowerCase().includes(q) ||
    model.id.toLowerCase().includes(q) ||
    AGENTS[model.agent].label.toLowerCase().includes(q) ||
    provider.includes(q)
  )
}

export interface ModelChooserProps {
  // The current choice; its model drives the effort and fast controls.
  value: Loadout
  onChoose: (choice: Loadout) => void
  onEffort: (effort: EffortLevel) => void
  onFast: (fast: boolean) => void
  // Close the chooser (called before it navigates to settings).
  onClose: () => void
  label?: string
  // Extra classes on the popover, e.g. "below" to open downwards.
  className?: string
  // The composer's loadouts: a "Loadouts" entry at the top of the agent list, whose models column shows them (not while searching).
  top?: ReactNode
  // What picking from an agent's models does ("Switches right away."), under the models column's top and on each agent's heading while searching.
  agentNote?: (agent: AgentKind) => string | null
  // A "Now <model> on <agent>" line under the search box: what the chat is on before it changes.
  showNow?: boolean
  footer?: ReactNode
  fastHint?: string
  // #22: start a Terminal agent (shown only where there's a workspace to run it in).
  onTerminalAgent?: (agent: string) => void
  // O1: a model of another agent waiting on "Continue here or open a new chat": its agent's models open, its row is marked and
  // `choice` opens under it (or at the top of the list when the row isn't shown, a hidden model). Effort and Fast stay put,
  // unless `onPendingChange` is given: then Effort, Fast and Account read and change the waiting agent's choice instead.
  pending?: Pick<Loadout, 'agent' | 'model'> & Partial<Loadout>
  onPendingChange?: (next: Loadout) => void
  choice?: ReactNode
  // O1: the Terminal agents' hover note in a chat they can't continue.
  terminalNote?: (agent: string) => string
  // Inside a Popover, which draws the panel and takes its name: no positioning or surface of its own.
  inPopover?: boolean
  // Keys pressed anywhere in the chooser (AgentPicker answers Enter and Escape while a choice is waiting).
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void
}

const NO_HIDDEN: HiddenModels = {}

/** Search, the agent list beside its models, effort and fast mode: the body of every model picker. */
export function ModelChooser({ value, onChoose, onEffort, onFast, onClose, label, className, top, agentNote, showNow, footer, fastHint, onTerminalAgent, pending, choice, terminalNote, inPopover, onKeyDown, onPendingChange }: ModelChooserProps) {
  const t = useT()
  const available = useStore((s) => availableAgents(s))
  // Subscribing re-renders the chooser when an agent reports new models.
  const catalog = useStore((s) => s.snapshot!.catalog)
  // The models ticked in Settings, for an agent that lists only a chosen subset.
  const chosenSettings = useStore((s) => s.snapshot!.settings)
  // O8: models hidden in Settings → Agents & models; "N hidden · Show" reveals them until the picker closes.
  const hiddenModels = useStore((s) => s.snapshot!.settings.hiddenModels) ?? NO_HIDDEN
  // #130: the chosen agent's other accounts; with any, an Account row picks one.
  const instances = useStore((s) => s.snapshot!.settings.agentInstances)
  const accounts = instancesFor(instances, value.agent)
  const [revealHidden, setRevealHidden] = useState(false)
  const [query, setQuery] = useState('')
  // The list's selection: an agent (its models show on the right) or the composer's loadouts. It opens on the chat's own agent.
  const [tab, setTab] = useState<AgentKind | 'loadouts'>(value.agent)
  const agentTab: AgentKind = tab === 'loadouts' ? value.agent : tab
  const loadoutCount = useStore((s) => s.snapshot!.settings.loadouts.length)
  const agentsColumn = useRef<HTMLDivElement>(null)
  const modelsColumn = useRef<HTMLDivElement>(null)
  const entry = catalog.agents[agentTab]
  const model = modelInfo(value.agent, value.model)
  const effort = value.effort ?? model.defaultEffort
  const q = query.trim()

  // A model waiting on its choice opens its own agent's models, where its row carries the choice.
  useEffect(() => {
    if (pending) setTab(pending.agent)
    // Only a change of the waiting model matters, not a new object for the same one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending?.agent, pending?.model])

  // The first time a tab is opened without a list, ask the agent for one.
  useEffect(() => {
    if (available[agentTab] && !entry?.fetchedAt && !entry?.loading && !entry?.error) void api.refreshModels(agentTab).catch(() => undefined)
  }, [agentTab, entry, available])

  const { listed, hiddenLeft } = useMemo(() => {
    // Search still finds hidden models (each row says so).
    if (q) return { listed: allModels().filter((m) => available[m.agent] && (chosenModels(m.agent, chosenSettings)?.includes(m.id) ?? true) && matches(m, q)), hiddenLeft: 0 }
    // OpenCode can offer hundreds of models; only the chosen ones are listed.
    const chosenTab = chosenModels(agentTab, chosenSettings)
    if (chosenTab) return { listed: chosenTab.map((id) => modelInfo(agentTab, id)), hiddenLeft: 0 }
    const models = modelsFor(agentTab)
    if (!models.length && !entry?.loading) return { listed: [modelInfo(agentTab, '')], hiddenLeft: 0 }
    // The current model always shows; revealed hidden models go under the others.
    const split = pickerModels(models, hiddenModels, value)
    return revealHidden ? { listed: [...split.shown, ...split.hidden], hiddenLeft: 0 } : { listed: split.shown, hiddenLeft: split.hidden.length }
    // modelsFor reads the catalog the store keeps current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, agentTab, available, entry, catalog, chosenSettings, hiddenModels, revealHidden, value.agent, value.model])

  const choose = (m: ModelInfo) => {
    const same = m.agent === value.agent && isSameModel(m.agent, m.id, value.model)
    // #130: another model of the same agent stays on the chosen account.
    const account = m.agent === value.agent && value.instance ? { instance: value.instance } : {}
    onChoose(same ? value : { agent: m.agent, model: m.id, effort: m.defaultEffort, fast: false, ...account })
  }
  // M22: under a waiting switch to another agent, the controls below belong to that agent's choice, which is sent with it.
  const editsPending = Boolean(pending && onPendingChange && pending.agent !== value.agent)
  const target: Loadout = editsPending ? { fast: false, ...pending! } : value
  const targetModel = editsPending ? modelInfo(target.agent, target.model) : model
  const targetEffort = editsPending ? (target.effort ?? targetModel.defaultEffort) : effort
  const targetAccounts = editsPending ? instancesFor(instances, target.agent) : accounts
  const changeEffort = (level: EffortLevel) => (editsPending ? onPendingChange!({ ...target, effort: level }) : onEffort(level))
  const changeFast = (fast: boolean) => (editsPending ? onPendingChange!({ ...target, fast }) : onFast(fast))
  const missingAccount = resolveInstance(instances, target.agent, target.instance).kind === 'missing'

  const openAgentSettings = (agent: string) => {
    onClose()
    openSettingsPage({ section: 'agents', agent })
  }

  const showEditChosen = !q && tab !== 'loadouts' && chosenModels(agentTab, chosenSettings) !== undefined
  const showLoadouts = Boolean(top) && loadoutCount > 0
  const inLoadouts = tab === 'loadouts' && showLoadouts && !q
  const effortText = effort && model.efforts.length > 0 ? ` · ${effortLabel(effort, t)}` : ''

  // Up and Down move through a column; Right goes from the agents into their models and Left comes back to the selected agent.
  const columnKeys = (side: 'agents' | 'models') => (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !(e.target instanceof HTMLButtonElement)) return
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    const at = buttons.indexOf(e.target)
    if (at < 0) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      buttons[Math.max(0, Math.min(buttons.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus()
    } else if (side === 'agents' && e.key === 'ArrowRight') {
      const first = modelsColumn.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')
      if (!first) return
      e.preventDefault()
      first.focus()
    } else if (side === 'models' && e.key === 'ArrowLeft') {
      const selected = agentsColumn.current?.querySelector<HTMLButtonElement>('button[aria-current="true"]') ?? agentsColumn.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')
      if (!selected) return
      e.preventDefault()
      selected.focus()
    }
  }

  const pendingModel = (m: ModelInfo) => Boolean(pending && m.agent === pending.agent && isSameModel(m.agent, m.id, pending.model))
  const choiceHasRow = Boolean(choice && listed.some(pendingModel))

  const modelRow = (m: ModelInfo) => {
    const current = m.agent === value.agent && isSameModel(m.agent, m.id, value.model)
    const waiting = pendingModel(m)
    const parts = modelParts(m)
    return (
      <Fragment key={`${m.agent}:${m.id}`}>
        <ActionRow selected={current} pending={waiting} onPress={() => choose(m)} primaryProps={{ className: 'picker-row-main' }}>
          <AgentIcon agent={m.agent} />
          <span className="picker-row-label">{parts ? parts.name : m.label}</span>
          {parts && <span className="faint small picker-row-meta">{parts.providerLabel}</span>}
          {isModelHidden(hiddenModels, m.agent, m.id) && <span className="faint small picker-row-meta">{t('models.picker.hiddenTag')}</span>}
          <span className="spacer" />
          {current && <Check size={13} className="picker-current" aria-hidden />}
        </ActionRow>
        {waiting && choice}
      </Fragment>
    )
  }

  // Searching spans every agent, so the columns give way to one list under each agent's heading: the built-in agents in their
  // usual order, then every other agent that matched (ACP chat agents), so none of their models is dropped.
  const searchAgents = q ? [...AGENT_ORDER.filter((agent) => listed.some((m) => m.agent === agent)), ...new Set(listed.map((m) => m.agent).filter((agent) => !AGENT_ORDER.includes(agent)))] : []
  const searchGroups = searchAgents.map((agent) => ({ agent, models: listed.filter((m) => m.agent === agent) }))
  const note = (agent: AgentKind) => agentNote?.(agent) ?? null

  return (
    // Standalone (the callers that place it themselves) it is a named group; in a Popover the panel is the dialog.
    <div className={`${inPopover ? 'picker-body' : 'picker'} ${className ?? ''}`} role={inPopover ? undefined : 'group'} aria-label={inPopover ? undefined : (label ?? t('agentPicker.label'))} onKeyDown={onKeyDown}>
      <div className="picker-search">
        <Search size={13} aria-hidden />
        <TextInput autoFocus aria-label={t('agentPicker.search')} placeholder={t('agentPicker.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {showNow && (
        <div className="picker-now faint small">
          {t.rich('agentPicker.now', { model: <b key="m">{`${modelName(model)}${effortText}`}</b>, agent: AGENTS[value.agent].label })}
        </div>
      )}

      <div className={`picker-cols${q ? ' picker-cols-search' : ''}`}>
        {/* #22: enabled agents only, grouped Full / Chat / Terminal. */}
        {!q && (
          <div className="picker-col picker-col-agents" ref={agentsColumn} role="group" aria-label={t('agentPicker.agents')} onKeyDown={columnKeys('agents')}>
            {showLoadouts && (
              <ActionRow selected={inLoadouts} onPress={() => setTab('loadouts')} primaryProps={{ className: 'picker-row-main' }}>
                <Star size={13} aria-hidden />
                <span className="picker-row-label">{t('agentPicker.loadouts')}</span>
                <span className="spacer" />
                <span className="faint small">{loadoutCount}</span>
                <ChevronRight size={12} className="faint" aria-hidden />
              </ActionRow>
            )}
            <PickerAgentGroups
              current={inLoadouts ? '' : agentTab}
              onPick={(agent) => setTab(agent)}
              onSetUp={openAgentSettings}
              terminalNote={terminalNote}
              onTerminal={
                onTerminalAgent &&
                ((agent) => {
                  onClose()
                  onTerminalAgent(agent)
                })
              }
            />
          </div>
        )}

        <div
          className="picker-col picker-col-models"
          ref={modelsColumn}
          role="group"
          aria-label={inLoadouts ? t('agentPicker.loadouts') : t('agentPicker.modelsOf', { agent: AGENTS[agentTab].label })}
          onKeyDown={columnKeys('models')}
        >
          {inLoadouts ? (
            top
          ) : (
            <>
              {!q && note(agentTab) && <div className="picker-agent-note faint small">{note(agentTab)}</div>}
              {listed.length === 0 && !showEditChosen && (
                <div className="faint small pad">{entry?.loading && !q ? t('agentPicker.asking', { agent: AGENTS[agentTab].label }) : t('agentPicker.noModels')}</div>
              )}
              {!q && entry?.error && (
                <div className="picker-error small">
                  <span>{t('agentPicker.refreshFailed', { error: entry.error })}</span>
                  <LinkButton size="sm" onClick={() => void attempt(() => api.refreshModels(agentTab))}>
                    {t('common.retry')}
                  </LinkButton>
                </div>
              )}
              {choice && !choiceHasRow && choice}
              {q
                ? searchGroups.map((g) => (
                    <div key={g.agent} role="group" aria-label={AGENTS[g.agent].label}>
                      <div className="picker-agent-head">
                        <AgentIcon agent={g.agent} />
                        <span>{AGENTS[g.agent].label}</span>
                        {note(g.agent) && <span className="faint">· {note(g.agent)}</span>}
                      </div>
                      {g.models.map(modelRow)}
                    </div>
                  ))
                : listed.map(modelRow)}
              {hiddenLeft > 0 && (
                <ActionRow onPress={() => setRevealHidden(true)} primaryProps={{ className: 'picker-row-main' }}>
                  <EyeOff size={12} aria-hidden />
                  <span className="faint small">{t('models.picker.hidden', { count: hiddenLeft })}</span>
                </ActionRow>
              )}
              {showEditChosen && (
                <ActionRow onPress={() => openAgentSettings(agentTab)} primaryProps={{ className: 'picker-row-main' }}>
                  <Settings2 size={13} aria-hidden />
                  <span>{t('agentPicker.chooseOpencode')}</span>
                </ActionRow>
              )}
            </>
          )}
        </div>
      </div>

      <div className="picker-section picker-controls">
        {editsPending && <div className="faint small">{t('agentPicker.pendingControls', { agent: AGENTS[target.agent].label })}</div>}
        <div className="picker-control picker-control-effort">
          <span className="picker-label">{effortAxisLabel(target.agent, t)}</span>
          {targetModel.efforts.length === 0 ? (
            <span className="faint small">{t('agentPicker.notSupported')}</span>
          ) : (
            <Segmented
              plain
              label={effortAxisLabel(target.agent, t)}
              value={targetEffort}
              options={targetModel.efforts.map((level) => ({ value: level, label: effortLabel(level, t) }))}
              onChange={changeEffort}
            />
          )}
        </div>
        <div className="picker-control">
          <span className="picker-label">
            <Zap size={12} /> {t('agentPicker.fast')}
          </span>
          <Switch
            label={t('agentPicker.fast')}
            title={targetModel.supportsFast ? (editsPending ? undefined : fastHint) : t('agentPicker.fastUnsupported')}
            checked={target.fast}
            disabled={!targetModel.supportsFast}
            onChange={changeFast}
          />
        </div>
        {(targetAccounts.length > 0 || missingAccount) && (
          <div className="picker-control picker-control-account">
            <span className="picker-label">{t('agentAccounts.chooser.label')}</span>
            <Select<string>
              label={t('agentAccounts.chooser.label')}
              value={target.instance ?? ''}
              options={[
                { value: '', label: t('agentAccounts.default') },
                ...targetAccounts.map((a) => ({ value: a.id, label: a.label })),
                ...(missingAccount && target.instance ? [{ value: target.instance, label: t('agentAccounts.chooser.removed'), disabled: true }] : [])
              ]}
              onChange={(id) => (editsPending ? onPendingChange!({ ...target, instance: id || undefined }) : onChoose({ ...value, instance: id || undefined }))}
            />
          </div>
        )}
      </div>

      <ManageAgentsRow onClose={onClose} />
      {footer}
    </div>
  )
}

export function AgentPicker({
  session,
  hasHistory,
  open,
  onOpenChange
}: {
  session: Session
  hasHistory: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useT()
  const loadouts = useStore((s) => s.snapshot!.settings.loadouts)
  const platform = useStore((s) => s.snapshot!.platform)
  const available = useStore((s) => availableAgents(s))
  const instances = useStore((s) => s.snapshot!.settings.agentInstances)
  const prefs = useStore((s) => s.snapshot!.settings.agentPrefs)
  const moveRule = prefs?.[session.agent]?.moveChats ?? DEFAULT_MOVE_RULE
  // A remote workspace signs its agent in its own way, so it takes only the default account (docs/agents.md 5.4).
  const cloud = useStore((s) => Boolean(s.snapshot!.workspaces.find((w) => w.id === session.workspaceId)?.cloud))
  // O1: another agent's model, waiting on "Continue this chat with …" or "Open a new chat instead".
  // #130: or another account of this chat's agent, waiting the same way.
  const [pending, setPending] = useState<Loadout | null>(null)
  const model = modelInfo(session.agent, session.model)
  const effort = session.effort ?? model.defaultEffort
  const mod = modKey(platform)
  const accountMove = pending && pending.agent === session.agent ? accountMoveGuess(instances, session.agent, session.instanceId, pending.instance, moveRule, Boolean(session.agentSessionId)) : null
  // Said before anything changes: the chosen account is refused by its agent's rule, or a remote workspace can't take it.
  const blocked = pending ? continueBlock(session, staticCapabilities(pending.agent), accountBlocked(session, pending, instances, (agent) => prefs?.[agent]?.moveChats), cloudAccountBlocked(cloud, pending)) : null
  const account = instanceLabel(instances, session.agent, session.instanceId) ?? (session.instanceId ? t('agentAccounts.chooser.removed') : null)

  const close = () => {
    setPending(null)
    onOpenChange(false)
  }
  const continueHere = async (choice: Loadout) => {
    close()
    await chooseModel(session, choice)
  }
  const newChatInstead = async (choice: Loadout) => {
    close()
    await openChatWith(session, choice)
  }

  useEffect(() => {
    if (!open) setPending(null)
  }, [open])

  // A loadout shortcut (⌘⌃N) for another agent lands on the same choice.
  useEffect(() => {
    const ask = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionId: string; choice: Loadout }>).detail
      if (detail.sessionId !== session.id) return
      onOpenChange(true)
      setPending(detail.choice)
    }
    window.addEventListener(ASK_SWITCH, ask)
    return () => window.removeEventListener(ASK_SWITCH, ask)
  }, [session.id, onOpenChange])

  // Keys inside the picker. While a choice waits, Escape steps back from it first (before the Popover closes) and Enter
  // continues (⌘Enter opens a new chat).
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!pending || e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setPending(null)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const modDown = platform === 'darwin' ? e.metaKey : e.ctrlKey
      if (modDown) void newChatInstead(pending)
      else if (!blocked) void continueHere(pending)
    }
  }

  const pick = async (choice: Loadout) => {
    if (modelChoiceAction(session, hasHistory, choice) === 'ask') return setPending(choice)
    await continueHere(choice)
  }

  const setEffort = (effort: EffortLevel) => void attempt(() => api.updateSession(session.id, { effort }))
  const setFast = (fastMode: boolean) => void attempt(() => api.updateSession(session.id, { fastMode }))
  const switches = (agent: AgentKind) => agent !== session.agent && hasHistory

  const loadoutSection = loadouts.length > 0 && (
    <div className="picker-section">
      <div className="picker-label">{t('agentPicker.loadouts')}</div>
      {loadouts.map((loadout, n) => {
        const info = modelInfo(loadout.agent, loadout.model)
        const name = modelName(info)
        return (
          <ActionRow key={n} onPress={() => void pick(loadout)} disabled={!available[loadout.agent]} primaryProps={{ className: 'picker-row-main' }}>
            <span className="picker-num">{n + 1}</span>
            <AgentIcon agent={loadout.agent} />
            <span className="picker-row-label">{name}</span>
            {loadout.instance && <span className="faint small picker-row-meta">{instanceLabel(instances, loadout.agent, loadout.instance) ?? t('agentAccounts.chooser.removed')}</span>}
            {loadout.effort && <span className="faint">{effortLabel(loadout.effort, t)}</span>}
            {loadout.fast && <Zap size={11} className="fast-on" aria-hidden />}
            {/* Another agent's loadout says whose it is; picking it asks the same way a model of that agent does. */}
            {loadout.agent !== session.agent && <span className="faint small picker-row-meta">{AGENTS[loadout.agent].label}</span>}
            <span className="spacer" />
            <Kbd>{platform === 'darwin' ? `⌘⌃${n + 1}` : `Ctrl+Shift+${n + 1}`}</Kbd>
          </ActionRow>
        )
      })}
    </div>
  )

  const footer = (
    <div className="picker-footer faint small">
      <span>{t('agentPicker.footer', { cycleKey: formatChord('mod+shift+Slash', platform), effort: effortAxisLabel(session.agent, t).toLocaleLowerCase(t.locale), fastKey: formatChord('mod+shift+KeyE', platform) })}</span>
      <LinkButton
        size="sm"
        onClick={() => {
          onOpenChange(false)
          openSettingsPage({ section: 'models' })
        }}
      >
        {t('agentPicker.editLoadouts')}
      </LinkButton>
    </div>
  )

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      label={t('agentPicker.label')}
      panelClassName="picker-panel"
      trigger={(popover) => (
        <ChipButton {...popover} className="picker-trigger" title={t('agentPicker.triggerTitle', { key: `${mod}/` })}>
          <AgentIcon agent={session.agent} />
          <span>{modelName(model)}</span>
          {account && <span className="faint">{account}</span>}
          {effort && model.efforts.length > 0 && <span className="faint">{effortLabel(effort, t)}</span>}
          {session.fastMode && <Zap size={12} className="fast-on" aria-hidden />}
          <ChevronDown size={12} className="faint" aria-hidden />
        </ChipButton>
      )}
    >
      <ModelChooser
        inPopover
        onKeyDown={onKeyDown}
        value={{ agent: session.agent, model: session.model, effort: session.effort, fast: session.fastMode, ...(session.instanceId ? { instance: session.instanceId } : {}) }}
        onChoose={(choice) => void pick(choice)}
        onEffort={setEffort}
        onFast={setFast}
        onClose={() => onOpenChange(false)}
        top={loadoutSection}
        showNow
        agentNote={(agent) => (switches(agent) ? t('agentPicker.note.asks') : t('agentPicker.note.now'))}
        footer={footer}
        onTerminalAgent={(agent) => {
          openTerminalAgent(session.workspaceId, agent)
        }}
        terminalNote={hasHistory ? (agent) => t('switchAgent.terminalNote', { agent }) : undefined}
        fastHint={formatChord('mod+shift+KeyE', platform)}
        pending={pending ?? undefined}
        onPendingChange={setPending}
        choice={
          pending && (
            <SwitchChoice
              session={session}
              choice={pending}
              blocked={blocked}
              carried={accountMove === 'carry'}
              platform={platform}
              onContinue={() => void continueHere(pending)}
              onNewChat={() => void newChatInstead(pending)}
            />
          )
        }
      />
    </Popover>
  )
}

/**
 * O1: another agent's model in a chat with messages. Enter continues this chat with it in the same tab (the default,
 * as the mock shows); ⌘Enter opens a new chat instead, as Foreman did before.
 */
function SwitchChoice({
  session,
  choice,
  blocked,
  carried,
  platform,
  onContinue,
  onNewChat
}: {
  session: Session
  choice: Loadout
  blocked: ContinueBlock | null
  // #130: moving to another account starts a new conversation there with the history as text.
  carried?: boolean
  platform: string
  onContinue: () => void
  onNewChat: () => void
}) {
  const t = useT()
  const info = modelInfo(choice.agent, choice.model)
  const name = modelName(info)
  const agent = AGENTS[choice.agent].label
  const current = AGENTS[session.agent].label
  // #130: the same agent on another account.
  const instances = useStore((s) => s.snapshot!.settings.agentInstances)
  const sameAgent = choice.agent === session.agent
  // What the chosen agent declared decides whether it has a plan mode (an ACP agent states one when it starts).
  const chosen = useCapabilities(choice.agent, choice.instance)
  const account = instanceLabel(instances, choice.agent, choice.instance) ?? t('agentAccounts.default')
  // Switching back to an agent that ran here resumes its own conversation.
  const native = Boolean(session.parked?.[choice.agent])
  // A blocked row is dimmed whole, so its reason is a line of its own under it (docs/agents.md 5.4), tied to the row for assistive tech.
  const whyId = useId()
  const why =
    blocked === 'running'
      ? t('switchAgent.choice.blocked.running')
      : blocked === 'read-only'
        ? t('switchAgent.choice.blocked.readOnly', { agent })
        : blocked === 'history'
          ? t('switchAgent.choice.blocked.history')
          : blocked === 'account'
            ? t('agentAccounts.choice.blocked', { agent })
            : blocked === 'cloud'
              ? t('switchAgent.choice.blocked.cloud')
              : null
  if (sameAgent) {
    return (
      <div className="picker-section switch-choice" role="group" aria-label={t('switchAgent.choice.label')}>
        <div className="switch-choice-head">{t.rich('agentAccounts.choice.head', { account: <b key="a">{account}</b>, agent })}</div>
        <ActionRow className="switch-opt" selected={!blocked} disabled={Boolean(blocked)} onPress={onContinue} primaryProps={{ className: 'switch-opt-main', 'aria-describedby': why ? whyId : undefined }}>
          <span className="switch-opt-icon">
            <ArrowRightLeft size={14} aria-hidden />
          </span>
          <span className="switch-opt-text">
            <span className="switch-opt-title">{t('agentAccounts.choice.continue', { account })}</span>
            <span className="switch-opt-sub">{t(carried ? 'agentAccounts.choice.asText' : 'agentAccounts.choice.same', { agent })}</span>
          </span>
          {!blocked && <Kbd>{formatChord('Enter', platform)}</Kbd>}
        </ActionRow>
        {why && <BlockedReason id={whyId}>{why}</BlockedReason>}
        <ActionRow className="switch-opt" onPress={onNewChat} primaryProps={{ className: 'switch-opt-main' }}>
          <span className="switch-opt-icon">
            <MessageSquarePlus size={14} aria-hidden />
          </span>
          <span className="switch-opt-text">
            <span className="switch-opt-title">{t('switchAgent.choice.newChat')}</span>
            <span className="switch-opt-sub">{t('agentAccounts.choice.newChatSub', { account })}</span>
          </span>
          <Kbd>{formatChord('mod+Enter', platform)}</Kbd>
        </ActionRow>
      </div>
    )
  }
  return (
    <div className="picker-section switch-choice" role="group" aria-label={t('switchAgent.choice.label')}>
      <div className="switch-choice-head">{t.rich('switchAgent.choice.head', { model: <b key="m">{name}</b>, agent, current })}</div>

      <ActionRow className="switch-opt" selected={!blocked} disabled={Boolean(blocked)} onPress={onContinue} primaryProps={{ className: 'switch-opt-main', 'aria-describedby': why ? whyId : undefined }}>
        <span className="switch-opt-icon">
          <ArrowRightLeft size={14} aria-hidden />
        </span>
        <span className="switch-opt-text">
          <span className="switch-opt-title">{t('switchAgent.choice.continue', { agent })}</span>
          <span className="switch-opt-sub">{t(native ? 'switchAgent.choice.continueNative' : 'switchAgent.choice.continueHistory', { agent })}</span>
        </span>
        {!blocked && <Kbd>{formatChord('Enter', platform)}</Kbd>}
      </ActionRow>
      {why && <BlockedReason id={whyId}>{why}</BlockedReason>}
      <ActionRow className="switch-opt" onPress={onNewChat} primaryProps={{ className: 'switch-opt-main' }}>
        <span className="switch-opt-icon">
          <MessageSquarePlus size={14} aria-hidden />
        </span>
        <span className="switch-opt-text">
          <span className="switch-opt-title">{t('switchAgent.choice.newChat')}</span>
          <span className="switch-opt-sub">{t('switchAgent.choice.newChatSub', { agent, current })}</span>
        </span>
        <Kbd>{formatChord('mod+Enter', platform)}</Kbd>
      </ActionRow>
      <div className="switch-choice-note faint small">
        {t('switchAgent.choice.follows', { agent })}
        {chosen && !offers(chosen.planning.planMode) && ` ${t('switchAgent.choice.noPlan', { agent })}`}
      </div>
    </div>
  )
}

/** Why a choice can't be made, on a line of its own under it (a disabled row dims its contents, so the reason can't live inside). */
function BlockedReason({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="switch-choice-why small">
      <Glyph name="off" />
      <span>{children}</span>
    </p>
  )
}

/** Apply loadout N (⌘⌃1–5) to the active chat. O1: another agent's loadout in a chat with messages opens the picker on the choice. */
export async function equipLoadout(session: Session, hasHistory: boolean, index: number): Promise<void> {
  const loadout = getState().snapshot?.settings.loadouts[index]
  if (!loadout) return
  if (!availableAgents(getState())[loadout.agent]) {
    openSettingsPage({ section: 'agents', agent: loadout.agent })
    return
  }
  if (modelChoiceAction(session, hasHistory, loadout) === 'ask') {
    window.dispatchEvent(new CustomEvent(ASK_SWITCH, { detail: { sessionId: session.id, choice: loadout } }))
    return
  }
  await chooseModel(session, loadout)
}
