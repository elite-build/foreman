// Settings → Agents & models → Default models → Loadout: master-detail slot inspector.
// Left column holds the five slots (slot 1 is the default for new chats); right column
// inspects and edits the selected slot's agent, model, effort and fast mode.
import { Check, ChevronRight, GripVertical, Plus, RefreshCw, TriangleAlert, X, Zap } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { chosenModels } from '../../../../shared/agentCatalog'
import { instanceLabel } from '../../../../shared/agentInstances'
import {
  AGENT_ORDER,
  AGENTS,
  effortLabel,
  isSameModel,
  modelInfo,
  modelsFor,
  type AgentKind,
  type EffortLevel,
  type Loadout,
  type ModelInfo
} from '../../../../shared/agents'
import { useT } from '../../i18n'
import { api, attempt, availableAgents, getState, openSettingsPage, useStore } from '../../store'
import { AgentIcon, modelName, modelParts } from '../composer/AgentPicker'
import { Button, Card, CardButton, ChipButton, IconButton, Kbd, LinkButton, Segmented, Spinner, Switch } from '../../ui'
import { saveSettings, useSettings } from './controls'

const MAX_SLOTS = 5
// Show the latest models by default; older releases stay behind a toggle.
const VISIBLE_MODELS = 4
// A drop this close to a slot still counts as on it.
const TOLERANCE = 16
// The pointer must move this far before a press becomes a drag.
const THRESHOLD = 4

/** Close a popover on a click outside `inside()` or on Escape (without closing settings). */
export function useDismiss(open: boolean, inside: () => Element | null | undefined, onClose: () => void): void {
  const latest = useRef({ inside, onClose })
  latest.current = { inside, onClose }
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => {
      const el = latest.current.inside()
      if (el && !el.contains(e.target as Node)) latest.current.onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      latest.current.onClose()
    }
    window.addEventListener('mousedown', down)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('mousedown', down)
      window.removeEventListener('keydown', key, true)
    }
  }, [open])
}

type DragSource = { kind: 'slot'; index: number }

interface DragState {
  source: DragSource
  pointerId: number
  startX: number
  startY: number
  dx: number
  dy: number
  width: number
  height: number
  x: number
  y: number
  active: boolean
  over: number | null
}

type PointerHandler = (e: ReactPointerEvent<HTMLElement>) => void
interface DragHandlers {
  onPointerDown: PointerHandler
  onPointerMove: PointerHandler
  onPointerUp: PointerHandler
  onPointerCancel: () => void
}

function landing(drag: DragState | null, count: number): number | null {
  if (!drag?.active || drag.over === null) return null
  return Math.min(drag.over, count - 1)
}

function choiceFor(model: ModelInfo): Loadout {
  return { agent: model.agent, model: model.id, effort: model.defaultEffort, fast: false }
}

function nameOf(agent: AgentKind, id: string): string {
  return modelName(modelInfo(agent, id))
}

export function LoadoutEditor() {
  const t = useT()
  const saved = useSettings().loadouts
  const [optimistic, setOptimistic] = useState<Loadout[] | null>(null)
  const loadouts = optimistic ?? saved
  const saves = useRef(0)
  const [selected, setSelected] = useState(0)
  const [inspectorAgent, setInspectorAgent] = useState<AgentKind>(() => loadouts[0]?.agent ?? AGENT_ORDER[0])
  const [showOlder, setShowOlder] = useState(false)
  const [equipped, setEquipped] = useState<number | null>(null)
  const equipTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const slotRefs = useRef<(HTMLDivElement | null)[]>([])
  const dragRef = useRef<DragState | null>(null)
  const [drag, setDrag] = useState<DragState | null>(null)

  // Keep selected index within bounds if loadouts shrink.
  const activeIndex = selected < MAX_SLOTS ? selected : Math.max(0, loadouts.length - 1)
  const activeLoadout = loadouts[activeIndex] ?? null

  // Sync inspector agent when switching to a filled slot.
  const selectSlot = (index: number) => {
    setSelected(index)
    setShowOlder(false)
    const slot = loadouts[index]
    if (slot) setInspectorAgent(slot.agent)
  }

  // Ask agents that haven't reported their models yet.
  useEffect(() => {
    const s = getState()
    const available = availableAgents(s)
    for (const agent of AGENT_ORDER) {
      const entry = s.snapshot?.catalog.agents[agent]
      if (available[agent] && !entry?.fetchedAt && !entry?.loading && !entry?.error) void api.refreshModels(agent).catch(() => undefined)
    }
    return () => clearTimeout(equipTimer.current)
  }, [])

  // Escape cancels a drag.
  useEffect(() => {
    if (!drag?.active) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      dragRef.current = null
      setDrag(null)
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [drag?.active])

  const save = async (next: Loadout[], equip?: number) => {
    const n = ++saves.current
    setOptimistic(next)
    if (equip !== undefined) {
      clearTimeout(equipTimer.current)
      setEquipped(equip)
      equipTimer.current = setTimeout(() => setEquipped(null), 450)
    }
    await saveSettings({ loadouts: next })
    if (n === saves.current) setOptimistic(null)
  }

  const replace = (index: number, choice: Loadout) => void save(loadouts.map((l, i) => (i === index ? choice : l)), index)
  const remove = (index: number) => {
    if (loadouts.length <= 1) return
    const next = loadouts.filter((_, i) => i !== index)
    if (activeIndex >= next.length) {
      const nextIdx = Math.max(0, next.length - 1)
      setSelected(nextIdx)
      if (next[nextIdx]) setInspectorAgent(next[nextIdx].agent)
    }
    void save(next)
  }

  const assignModel = (choice: Loadout) => {
    if (activeLoadout) {
      replace(activeIndex, choice)
    } else if (loadouts.length < MAX_SLOTS) {
      const nextIdx = loadouts.length
      setSelected(nextIdx)
      void save([...loadouts, choice], nextIdx)
    }
  }

  /** The slot nearest the pointer, within the tolerance. */
  const hitTest = (x: number, y: number): number | null => {
    let best: number | null = null
    let bestDistance = Infinity
    slotRefs.current.forEach((el, i) => {
      if (!el) return
      const r = el.getBoundingClientRect()
      if (x < r.left - TOLERANCE || x > r.right + TOLERANCE || y < r.top - TOLERANCE || y > r.bottom + TOLERANCE) return
      const distance = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2))
      if (distance < bestDistance) {
        best = i
        bestDistance = distance
      }
    })
    return best
  }

  const drop = (source: DragSource, target: number | null) => {
    const count = loadouts.length
    if (target === null) return remove(source.index)
    const to = Math.min(target, count - 1)
    if (to === source.index) return
    const next = loadouts.slice()
    const [moved] = next.splice(source.index, 1)
    next.splice(to, 0, moved)
    setSelected(to)
    void save(next, to)
  }

  const bind = (source: DragSource, onTap: () => void): DragHandlers => ({
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return
      const rect = e.currentTarget.getBoundingClientRect()
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        // Synthetic events may not have an active pointer.
      }
      dragRef.current = {
        source,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        dx: e.clientX - rect.left,
        dy: e.clientY - rect.top,
        width: rect.width,
        height: rect.height,
        x: e.clientX,
        y: e.clientY,
        active: false,
        over: null
      }
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const d = dragRef.current
      if (!d || d.pointerId !== e.pointerId) return
      if (!d.active && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < THRESHOLD) return
      const next = { ...d, active: true, x: e.clientX, y: e.clientY, over: hitTest(e.clientX, e.clientY) }
      dragRef.current = next
      setDrag(next)
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      const d = dragRef.current
      if (!d || d.pointerId !== e.pointerId) return
      dragRef.current = null
      setDrag(null)
      if (d.active) drop(d.source, hitTest(e.clientX, e.clientY))
      else onTap()
    },
    onPointerCancel: () => {
      dragRef.current = null
      setDrag(null)
    }
  })

  const target = landing(drag, loadouts.length)
  const removing = Boolean(drag?.active && drag.over === null && loadouts.length > 1)
  const liftedSlot = drag?.active ? drag.source.index : null

  return (
    <div className="ml-loadout">
      <div className="ml-master-detail">
        <div className="ml-slots">
          {Array.from({ length: MAX_SLOTS }, (_, i) => {
            const loadout = loadouts[i]
            const isSelected = activeIndex === i
            return (
              <div
                key={i}
                ref={(el) => {
                  slotRefs.current[i] = el
                }}
                className={`ml-slot ${loadout ? 'filled' : 'empty'}`}
              >
                {loadout ? (
                  <>
                    <CardButton
                      size="sm"
                      className={`ml-card ${equipped === i ? 'equip' : ''}`}
                      selected={isSelected}
                      target={target === i}
                      lifted={liftedSlot === i}
                      aria-label={t('loadout.slot.label', { n: i + 1, model: nameOf(loadout.agent, loadout.model) })}
                      aria-current={isSelected ? 'true' : undefined}
                      {...bind({ kind: 'slot', index: i }, () => selectSlot(i))}
                      onClick={(e) => e.detail === 0 && selectSlot(i)}
                    >
                      <SlotRowFace loadout={loadout} index={i} selected={isSelected} />
                    </CardButton>
                    {loadouts.length > 1 && (
                      <IconButton className="ml-remove" variant="badge" label={t('loadout.removeSlot', { n: i + 1 })} onClick={() => remove(i)}>
                        <X size={11} strokeWidth={2.5} />
                      </IconButton>
                    )}
                  </>
                ) : (
                  <CardButton
                    size="sm"
                    empty
                    selected={isSelected}
                    target={target === i}
                    className="ml-empty"
                    aria-label={t('loadout.inspector.addSlot', { n: i + 1 })}
                    onClick={() => selectSlot(i)}
                  >
                    <Kbd>{i + 1}</Kbd>
                    <Plus size={13} aria-hidden />
                    <span className="ml-empty-text">{t('loadout.empty')}</span>
                  </CardButton>
                )}
              </div>
            )
          })}
        </div>

        <SlotInspector
          slotIndex={activeIndex}
          loadout={activeLoadout}
          loadouts={loadouts}
          agent={inspectorAgent}
          onAgentChange={(nextAgent) => {
            setInspectorAgent(nextAgent)
            setShowOlder(false)
          }}
          showOlder={showOlder}
          onToggleOlder={() => setShowOlder((v) => !v)}
          onAssign={assignModel}
          onEffort={(effort) => activeLoadout && replace(activeIndex, { ...activeLoadout, effort })}
          onFast={(fast) => activeLoadout && replace(activeIndex, { ...activeLoadout, fast })}
          onRemove={activeLoadout && loadouts.length > 1 ? () => remove(activeIndex) : undefined}
        />
      </div>

      {drag?.active &&
        loadouts[drag.source.index] &&
        createPortal(
          <Card
            interactive
            ghost
            size="sm"
            tone={removing ? 'danger' : 'default'}
            className="ml-ghost ml-card"
            style={{ left: drag.x - drag.dx, top: drag.y - drag.dy, width: drag.width, height: drag.height }}
            aria-hidden
          >
            <SlotRowFace loadout={loadouts[drag.source.index]} index={drag.source.index} selected={false} />
          </Card>,
          document.body
        )}
    </div>
  )
}

function SlotRowFace({ loadout, index, selected }: { loadout: Loadout; index: number; selected: boolean }) {
  const t = useT()
  const available = useStore((s) => availableAgents(s))[loadout.agent]
  const info = modelInfo(loadout.agent, loadout.model)
  const parts = modelParts(info)
  const effort = info.efforts.length > 0 ? effortLabel(loadout.effort ?? info.defaultEffort, t) : ''
  const instances = useStore((s) => s.snapshot!.settings.agentInstances)
  const account = loadout.instance ? (instanceLabel(instances, loadout.agent, loadout.instance) ?? t('agentAccounts.chooser.removed')) : null
  const meta = [parts ? parts.providerLabel : effort, account].filter(Boolean).join(' · ')

  return (
    <span className="ml-slot-row">
      <GripVertical size={12} className="ml-slot-grip" aria-hidden />
      <Kbd>{index + 1}</Kbd>
      <span className="ml-card-icon">
        <AgentIcon agent={loadout.agent} size={18} />
      </span>
      <span className="ml-slot-info">
        <span className="ml-card-label">{parts?.name ?? info.label}</span>
        <span className="ml-card-meta">
          {!available && (
            <span className="ml-card-warn" title={t('loadout.notSetUp', { agent: AGENTS[loadout.agent].label })}>
              <TriangleAlert size={10} />
            </span>
          )}
          <span className="ml-card-meta-text">{meta || AGENTS[loadout.agent].label}</span>
          {loadout.fast && <Zap size={10} className="fast-on" />}
        </span>
      </span>
      {index === 0 && <span className="ml-default">{t('common.default')}</span>}
      {selected && <ChevronRight size={14} className="ml-slot-chevron" aria-hidden />}
    </span>
  )
}

interface SlotInspectorProps {
  slotIndex: number
  loadout: Loadout | null
  loadouts: Loadout[]
  agent: AgentKind
  onAgentChange: (agent: AgentKind) => void
  showOlder: boolean
  onToggleOlder: () => void
  onAssign: (choice: Loadout) => void
  onEffort: (effort: EffortLevel) => void
  onFast: (fast: boolean) => void
  onRemove?: () => void
}

function SlotInspector({
  slotIndex,
  loadout,
  loadouts,
  agent,
  onAgentChange,
  showOlder,
  onToggleOlder,
  onAssign,
  onEffort,
  onFast,
  onRemove
}: SlotInspectorProps) {
  const t = useT()
  const available = useStore((s) => availableAgents(s))
  const entry = useStore((s) => s.snapshot!.catalog.agents[agent])
  const chosenSettings = useStore((s) => s.snapshot!.settings)
  const chosen = chosenModels(agent, chosenSettings)
  const label = AGENTS[agent].label

  const activeInfo = loadout ? modelInfo(loadout.agent, loadout.model) : null
  const allModels = chosen ? chosen.map((id) => modelInfo(agent, id)) : modelsFor(agent)

  // Show the top VISIBLE_MODELS by default; always include the active slot's model if it's older.
  const visibleModels = (() => {
    if (showOlder || allModels.length <= VISIBLE_MODELS + 1) return allModels
    const top = allModels.slice(0, VISIBLE_MODELS)
    if (loadout && loadout.agent === agent) {
      const current = allModels.find((m) => isSameModel(agent, loadout.model, m.id))
      if (current && !top.some((m) => m.id === current.id)) top.push(current)
    }
    return top
  })()
  const hiddenCount = Math.max(0, allModels.length - visibleModels.length)

  let modelList
  if (!available[agent] || (chosen && chosen.length === 0)) {
    modelList = (
      <div className="ml-inspector-empty">
        <Button size="sm" onClick={() => openSettingsPage({ section: 'agents', agent })}>
          {t('loadout.configure', { agent: label })}
        </Button>
      </div>
    )
  } else if (entry?.loading && !entry.models.length) {
    modelList = (
      <div className="ml-col-state">
        <Spinner size={13} /> {t('loadout.loading')}
      </div>
    )
  } else if (entry?.error && !entry.models.length) {
    modelList = (
      <div className="ml-col-state error">
        <span>{t('loadout.loadFailed')}</span>
        <LinkButton size="sm" title={entry.error} onClick={() => void attempt(() => api.refreshModels(agent))}>
          <RefreshCw size={11} aria-hidden /> {t('common.retry')}
        </LinkButton>
      </div>
    )
  } else {
    modelList = (
      <div className="ml-inspector-models">
        {visibleModels.map((m) => {
          const choice = choiceFor(m)
          const parts = modelParts(m)
          const isCurrent = Boolean(loadout && loadout.agent === agent && isSameModel(agent, loadout.model, m.id))
          const otherSlot = loadouts.findIndex((l, idx) => idx !== slotIndex && l.agent === agent && isSameModel(agent, l.model, m.id))
          return (
            <CardButton
              key={m.id}
              size="sm"
              selected={isCurrent}
              className={`ml-model ${parts ? 'two-line' : ''}`}
              aria-label={
                parts
                  ? t(isCurrent ? 'loadout.addProviderIn' : 'loadout.addProvider', { model: parts.name, provider: parts.providerLabel })
                  : t(isCurrent ? 'loadout.addIn' : 'loadout.add', { model: m.label })
              }
              onClick={() => onAssign(choice)}
            >
              <span className="ml-model-text">
                <span className="ml-model-label">{parts?.name ?? m.label}</span>
                {parts && <span className="ml-model-provider">{parts.providerLabel}</span>}
              </span>
              {isCurrent ? (
                <Check size={13} className="ml-model-check" aria-label={t('loadout.inLoadout')} />
              ) : otherSlot >= 0 ? (
                <span className="ml-model-slot">{t('loadout.inspector.inSlot', { n: otherSlot + 1 })}</span>
              ) : null}
            </CardButton>
          )
        })}
      </div>
    )
  }

  return (
    <Card className="ml-inspector" aria-label={t('loadout.slotModel', { n: slotIndex + 1 })}>
      <div className="ml-inspector-head">
        <div className="ml-inspector-title">
          <span>{t('loadout.inspector.slot', { n: slotIndex + 1 })}</span>
          {!loadout && <span className="ml-inspector-hint">{t('loadout.inspector.pickModel', { n: slotIndex + 1 })}</span>}
        </div>
        {onRemove && (
          <Button size="sm" variant="ghost" onClick={onRemove}>
            {t('loadout.removeSlot', { n: slotIndex + 1 })}
          </Button>
        )}
      </div>

      <div className="ml-inspector-section">
        <div className="ml-inspector-label">{t('loadout.inspector.agent')}</div>
        <div className="ml-agent-chips">
          {AGENT_ORDER.map((a) => (
            <ChipButton key={a} pressed={agent === a} onClick={() => onAgentChange(a)}>
              <AgentIcon agent={a} size={14} />
              <span>{AGENTS[a].label}</span>
            </ChipButton>
          ))}
        </div>
      </div>

      <div className="ml-inspector-section">
        <div className="ml-inspector-row">
          <div className="ml-inspector-label">{t('loadout.inspector.model')}</div>
          {(hiddenCount > 0 || showOlder) && (
            <LinkButton size="sm" onClick={onToggleOlder}>
              {showOlder ? t('loadout.inspector.hideOlder') : t('loadout.inspector.showOlder', { count: hiddenCount })}
            </LinkButton>
          )}
        </div>
        {modelList}
      </div>

      {loadout && activeInfo && (activeInfo.efforts.length > 0 || activeInfo.supportsFast) && (
        <div className="ml-inspector-controls">
          {activeInfo.efforts.length > 0 && (
            <div className="ml-inspector-control">
              <div className="ml-inspector-label">{t('loadout.inspector.effort')}</div>
              <Segmented
                small
                label={t('loadout.inspector.effort')}
                value={loadout.effort ?? activeInfo.defaultEffort}
                options={activeInfo.efforts.map((e) => ({ value: e, label: effortLabel(e, t) }))}
                onChange={onEffort}
              />
            </div>
          )}
          {activeInfo.supportsFast && (
            <div className="ml-inspector-fast">
              <span className="ml-inspector-label">{t('loadout.inspector.fast')}</span>
              <Switch checked={Boolean(loadout.fast)} onChange={onFast} label={t('loadout.inspector.fast')} />
            </div>
          )}
        </div>
      )}
    </Card>
  )
}
