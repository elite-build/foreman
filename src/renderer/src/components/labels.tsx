// Labels in the sidebar (shared/labels.ts): the icons a label wears, compact marks on a workspace's row, the top
// filter chip bar with its inline Popover manager, the workspace right-click submenu, and the two dialogs (creating
// from a workspace row; confirming delete). Labels only mark a workspace: nothing here changes what Foreman does with
// one, and they show in the sidebar and nowhere else.
import {
  Book,
  Bookmark,
  Bug,
  ChevronDown,
  ChevronUp,
  Flag,
  FlaskConical,
  Globe,
  Heart,
  Lightbulb,
  Package,
  Pencil,
  Plus,
  Rocket,
  Shield,
  Star,
  Sunrise,
  Tag as TagIcon,
  Trash2,
  Users,
  Wrench,
  X,
  type LucideIcon
} from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import { LABEL_ICONS, MAX_LABEL_NAME, MAX_LABELS, checkLabelName, sameLabelName, suggestLabelIcon, labelsOf, type Label, type LabelIcon } from '../../../shared/labels'
import type { PlainKey } from '../../../shared/i18n'
import { useT } from '../i18n'
import { api, attempt, setSidebarLabel, showToast, useStore } from '../store'
import { ActionRow, Button, Checkbox, ChipButton, Dialog, Field, IconButton, LinkButton, MenuCheckboxItem, MenuItem, MenuSeparator, Popover, Tag, TextInput } from '../ui'

const ICONS: Record<LabelIcon, LucideIcon> = {
  flag: Flag,
  sunrise: Sunrise,
  tag: TagIcon,
  star: Star,
  bookmark: Bookmark,
  book: Book,
  bug: Bug,
  flask: FlaskConical,
  rocket: Rocket,
  lightbulb: Lightbulb,
  wrench: Wrench,
  users: Users,
  heart: Heart,
  shield: Shield,
  globe: Globe,
  package: Package
}

const ICON_NAME: Record<LabelIcon, PlainKey> = {
  flag: 'labels.icon.flag',
  sunrise: 'labels.icon.sunrise',
  tag: 'labels.icon.tag',
  star: 'labels.icon.star',
  bookmark: 'labels.icon.bookmark',
  book: 'labels.icon.book',
  bug: 'labels.icon.bug',
  flask: 'labels.icon.flask',
  rocket: 'labels.icon.rocket',
  lightbulb: 'labels.icon.lightbulb',
  wrench: 'labels.icon.wrench',
  users: 'labels.icon.users',
  heart: 'labels.icon.heart',
  shield: 'labels.icon.shield',
  globe: 'labels.icon.globe',
  package: 'labels.icon.package'
}

const NO_LABELS: Label[] = []
/** How many label filter chips sit directly in the top bar before the rest live inside the popover trigger. */
const MAX_INLINE_CHIPS = 2

/** The one list of labels, in the order the person keeps it. */
export function useLabels(): Label[] {
  return useStore((s) => s.snapshot!.labels) ?? NO_LABELS
}

/** A label's icon (decorative: its name is always beside it or in a title/aria-label). */
export function LabelGlyph({ icon, size = 13 }: { icon: LabelIcon; size?: number }) {
  const Icon = ICONS[icon]
  return <Icon size={size} aria-hidden />
}

/** A label in a hover card: its icon and name, neutral. */
export function LabelTag({ label }: { label: Label }) {
  return (
    <Tag tone="outline" className="label-tag">
      <LabelGlyph icon={label.icon} size={11} />
      {label.name}
    </Tag>
  )
}

/** At most two compact icon marks on a workspace row, then +N; the hover card lists them all with names. `hide`: the label of the group the row is in. */
export function LabelMarks({ ids, hide }: { ids: readonly string[] | undefined; hide?: string }) {
  const labels = labelsOf(ids, useLabels()).filter((l) => l.id !== hide)
  if (!labels.length) return null
  const shown = labels.slice(0, 2)
  const more = labels.length - shown.length
  return (
    <span className="label-marks">
      {shown.map((l) => (
        <Tag key={l.id} className="label-mark" title={l.name}>
          <LabelGlyph icon={l.icon} size={11} />
        </Tag>
      ))}
      {more > 0 && <Tag className="label-tag">+{more}</Tag>}
    </span>
  )
}

/** All of a workspace's labels, for its hover card. */
export function LabelTags({ ids }: { ids: readonly string[] | undefined }) {
  const labels = labelsOf(ids, useLabels())
  return (
    <>
      {labels.map((l) => (
        <LabelTag key={l.id} label={l} />
      ))}
    </>
  )
}

/** Framed swatch button opening a 4×4 icon grid Popover. Icons owned by other labels are disabled and name their owner. */
function LabelIconPicker({
  current,
  owners,
  label,
  onPick
}: {
  current: LabelIcon | undefined
  owners: Map<LabelIcon, string>
  label: string
  onPick: (icon: LabelIcon) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      portal
      side="bottom"
      align="start"
      label={t('labels.field.icon')}
      panelClassName="label-icon-popover"
      trigger={(pop) => (
        <IconButton {...pop} variant="framed" label={label}>
          {current ? <LabelGlyph icon={current} size={14} /> : <TagIcon size={14} />}
        </IconButton>
      )}
    >
      <div className="label-icon-grid">
        {LABEL_ICONS.map((icon) => {
          const owner = owners.get(icon)
          const taken = Boolean(owner && icon !== current)
          const iconLabel = t(ICON_NAME[icon])
          return (
            <IconButton
              key={icon}
              pressed={icon === current}
              disabled={taken}
              label={taken ? t('labels.icon.taken', { icon: iconLabel, owner: owner! }) : iconLabel}
              onClick={() => {
                onPick(icon)
                setOpen(false)
              }}
            >
              <LabelGlyph icon={icon} size={15} />
            </IconButton>
          )
        })}
      </div>
    </Popover>
  )
}

function ownerMap(labels: readonly Label[], excludeId?: string): Map<LabelIcon, string> {
  const map = new Map<LabelIcon, string>()
  for (const l of labels) if (l.id !== excludeId) map.set(l.icon, l.name)
  return map
}

function nameError(
  name: string,
  others: readonly Label[],
  t: ReturnType<typeof useT>
): string | undefined {
  if (!name.trim()) return undefined
  const checked = checkLabelName(name)
  if (!checked.ok) return checked.reason === 'long' ? t('labels.error.long', { max: MAX_LABEL_NAME }) : t('labels.error.characters')
  if (others.some((l) => sameLabelName(l.name, checked.name))) return t('labels.error.exists', { name: checked.name })
  return undefined
}

/**
 * Top filter chip bar under New workspace: shows used labels (and the active filter, if any) as toggle chips right above
 * the list, followed by a chip that opens the inline Popover manager for all labels (filter, create, edit, reorder, delete).
 */
export function LabelFilterBar({ counts, active }: { counts: Record<string, number>; active: string | null }) {
  const t = useT()
  const labels = useLabels()
  const workspaces = useStore((s) => s.snapshot!.workspaces)
  const [open, setOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) setEditingId(null)
  }

  // Show labels currently used in this space (up to MAX_INLINE_CHIPS); always keep an active filter visible in place.
  const used = labels.filter((l) => (counts[l.id] ?? 0) > 0)
  const inline = used.slice(0, MAX_INLINE_CHIPS)
  const activeObj = active ? labels.find((l) => l.id === active) : undefined
  if (activeObj && !inline.some((l) => l.id === activeObj.id)) {
    if (inline.length >= MAX_INLINE_CHIPS) inline[inline.length - 1] = activeObj
    else inline.push(activeObj)
  }
  const hiddenCount = labels.length - inline.length

  // Total across all spaces and archived workspaces, so the popover matches what Delete will report.
  const totals: Record<string, number> = {}
  for (const w of workspaces) {
    if (!w.labels?.length) continue
    for (const id of w.labels) totals[id] = (totals[id] ?? 0) + 1
  }

  return (
    <div className="label-bar">
      {inline.map((l) => {
        const count = counts[l.id] ?? 0
        const pressed = active === l.id
        return (
          <ChipButton
            key={l.id}
            pill
            pressed={pressed}
            className="label-bar-chip"
            aria-label={t('labels.row.name', { name: l.name, count })}
            onClick={() => setSidebarLabel(pressed ? null : l.id)}
          >
            <LabelGlyph icon={l.icon} size={12} />
            <span className="label-bar-chip-name">{l.name}</span>
            <span className="ws-detail" aria-hidden>
              {count}
            </span>
            {pressed && <X size={11} aria-hidden />}
          </ChipButton>
        )
      })}
      <Popover
        open={open}
        onOpenChange={handleOpenChange}
        portal
        side="bottom"
        align="start"
        label={t('labels.title')}
        panelClassName="labels-popover"
        trigger={(pop) => (
          <ChipButton {...pop} pill className="label-bar-more" aria-label={t('labels.bar.more')}>
            <TagIcon size={12} aria-hidden />
            {inline.length > 0 && hiddenCount > 0 ? `+${hiddenCount}` : t('labels.title')}
            <ChevronDown size={11} aria-hidden />
          </ChipButton>
        )}
      >
        <div className="labels-popover-head">
          <span className="labels-popover-title">{t('labels.title')}</span>
          <span className="ws-detail">{t('labels.popover.count', { count: labels.length, max: MAX_LABELS })}</span>
          {active && (
            <LinkButton size="sm" className="labels-popover-clear" onClick={() => setSidebarLabel(null)}>
              {t('labels.bar.clear')}
            </LinkButton>
          )}
        </div>
        <div className="labels-popover-body">
          {labels.length ? (
            <ul className="sb-list" aria-label={t('labels.title')}>
              {labels.map((l, index) => {
                const here = counts[l.id] ?? 0
                const total = totals[l.id] ?? 0
                const selected = active === l.id
                return (
                  <li key={l.id}>
                    <ActionRow
                      className="sb-row label-row"
                      selected={selected}
                      revealActions
                      primaryProps={{
                        className: 'sb-row-main',
                        'aria-label': t('labels.row.name', { name: l.name, count: here }),
                        title: total > here ? t('labels.popover.totalHint', { here, total }) : undefined
                      }}
                      onPress={() => setSidebarLabel(selected ? null : l.id)}
                      editor={editingId === l.id ? <LabelInlineEdit label={l} onDone={() => setEditingId(null)} /> : undefined}
                      actions={
                        <span className="label-row-actions">
                          <IconButton label={t('labels.popover.edit', { name: l.name })} onClick={() => setEditingId(l.id)}>
                            <Pencil size={12} />
                          </IconButton>
                          <IconButton label={t('labels.popover.moveUp', { name: l.name })} disabled={index === 0} onClick={() => void attempt(() => api.moveLabel(l.id, 'up'))}>
                            <ChevronUp size={12} />
                          </IconButton>
                          <IconButton label={t('labels.popover.moveDown', { name: l.name })} disabled={index === labels.length - 1} onClick={() => void attempt(() => api.moveLabel(l.id, 'down'))}>
                            <ChevronDown size={12} />
                          </IconButton>
                          <IconButton
                            tone="danger"
                            label={t('labels.popover.delete', { name: l.name })}
                            onClick={() => {
                              setOpen(false)
                              show({ kind: 'delete', label: l })
                            }}
                          >
                            <Trash2 size={12} />
                          </IconButton>
                        </span>
                      }
                    >
                      <span className="sb-row-icon">
                        <LabelGlyph icon={l.icon} size={14} />
                      </span>
                      <span className="sb-row-name">{l.name}</span>
                      <span className="sb-row-end ws-detail" aria-hidden>
                        {here}
                      </span>
                    </ActionRow>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="labels-popover-empty">{t('labels.popover.empty')}</p>
          )}
        </div>
        <div className="labels-popover-foot">
          <LabelInlineAdd />
        </div>
      </Popover>
    </div>
  )
}

function LabelInlineEdit({ label, onDone }: { label: Label; onDone: () => void }) {
  const t = useT()
  const labels = useLabels()
  const [name, setName] = useState(label.name)
  const [icon, setIcon] = useState<LabelIcon>(label.icon)
  const [busy, setBusy] = useState(false)
  const others = labels.filter((l) => l.id !== label.id)
  const checked = checkLabelName(name)
  const error = nameError(name, others, t)
  const ready = checked.ok && !error && !busy

  const save = () => {
    if (!ready || !checked.ok) return
    setBusy(true)
    void attempt(async () => {
      await api.saveLabel({ id: label.id, name: checked.name, icon })
      onDone()
    }).finally(() => setBusy(false))
  }

  return (
    <div className="label-inline-form">
      <div className="label-inline-row">
        <LabelIconPicker current={icon} owners={ownerMap(labels, label.id)} label={t('labels.icon.change')} onPick={setIcon} />
        <Field label={t('labels.field.name')} hideLabel error={error} className="label-inline-field">
          {(control) => (
            <TextInput
              {...control}
              compact
              autoFocus
              value={name}
              maxLength={MAX_LABEL_NAME + 10}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  save()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  onDone()
                }
              }}
            />
          )}
        </Field>
        <Button variant="primary" size="sm" disabled={!ready} onClick={save}>
          {t('labels.dialog.save')}
        </Button>
        <IconButton label={t('common.cancel')} disabled={busy} onClick={onDone}>
          <X size={13} />
        </IconButton>
      </div>
    </div>
  )
}

function LabelInlineAdd() {
  const t = useT()
  const labels = useLabels()
  const [name, setName] = useState('')
  const [chosen, setChosen] = useState<LabelIcon | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const full = labels.length >= MAX_LABELS
  if (full) return <p className="labels-popover-empty">{t('labels.limit', { max: MAX_LABELS })}</p>

  const taken = labels.map((l) => l.icon)
  const checked = checkLabelName(name)
  const icon = chosen && !taken.includes(chosen) ? chosen : suggestLabelIcon(checked.ok ? checked.name : name, taken)
  const error = nameError(name, labels, t)
  const ready = checked.ok && !error && Boolean(icon) && !busy

  const add = () => {
    if (!ready || !checked.ok || !icon) return
    setBusy(true)
    void attempt(async () => {
      await api.saveLabel({ name: checked.name, icon })
      setName('')
      setChosen(undefined)
    }).finally(() => setBusy(false))
  }

  return (
    <div className="label-inline-form">
      <div className="label-inline-row">
        <LabelIconPicker current={icon} owners={ownerMap(labels)} label={t('labels.icon.change')} onPick={setChosen} />
        <Field label={t('labels.field.name')} hideLabel error={error} className="label-inline-field">
          {(control) => (
            <TextInput
              {...control}
              compact
              placeholder={t('labels.popover.addPlaceholder')}
              value={name}
              maxLength={MAX_LABEL_NAME + 10}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return
                e.preventDefault()
                add()
              }}
            />
          )}
        </Field>
        <Button variant="primary" size="sm" disabled={!ready} onClick={add}>
          {t('labels.popover.add')}
        </Button>
      </div>
    </div>
  )
}

// ---- the dialogs: one small store, so any menu can open them ----

type Request = { kind: 'edit'; label?: Label; workspaceId?: string } | { kind: 'delete'; label: Label }
let request: Request | null = null
const listeners = new Set<() => void>()
const show = (next: Request | null) => {
  request = next
  for (const l of listeners) l()
}

/** Opens the dialog to make a label (`workspaceId`: offered on that workspace) or, with `label`, to change its name and icon. */
export function openLabelDialog(options: { label?: Label; workspaceId?: string } = {}): void {
  show({ kind: 'edit', ...options })
}

/** Mounted once, in the sidebar. */
export function LabelDialogs() {
  const current = useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
    () => request
  )
  if (!current) return null
  return current.kind === 'edit' ? <LabelDialog label={current.label} workspaceId={current.workspaceId} onClose={() => show(null)} /> : <DeleteLabelDialog label={current.label} onClose={() => show(null)} />
}

function LabelDialog({ label, workspaceId, onClose }: { label?: Label; workspaceId?: string; onClose: () => void }) {
  const t = useT()
  const labels = useLabels()
  const workspace = useStore((s) => s.snapshot!.workspaces.find((w) => w.id === workspaceId))
  const [name, setName] = useState(label?.name ?? '')
  const [chosen, setChosen] = useState<LabelIcon | undefined>(label?.icon)
  const [putOn, setPutOn] = useState(true)
  const [busy, setBusy] = useState(false)
  const others = labels.filter((l) => l.id !== label?.id)
  const taken = others.map((l) => l.icon)
  const checked = checkLabelName(name)
  // The icon until one is picked: what says what the name is about, or the first one nobody has.
  const icon = chosen ?? (label ? label.icon : suggestLabelIcon(checked.ok ? checked.name : name, taken))
  const error = nameError(name, others, t)
  const full = !label && labels.length >= MAX_LABELS
  const ready = checked.ok && !error && !full && Boolean(icon) && !busy
  const close = () => !busy && onClose()
  const save = () => {
    if (!ready || !checked.ok || !icon) return
    setBusy(true)
    void attempt(async () => {
      const saved = await api.saveLabel({ id: label?.id, name: checked.name, icon })
      if (!label && workspace && putOn) await api.updateWorkspace(workspace.id, { labels: [...(workspace.labels ?? []), saved.id] })
      onClose()
    }).finally(() => setBusy(false))
  }
  return (
    <Dialog
      title={label ? t('labels.dialog.edit') : t('labels.dialog.new')}
      description={label ? undefined : t('labels.dialog.local')}
      onClose={close}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={!ready} onClick={save}>
            {label ? t('labels.dialog.save') : t('labels.dialog.create')}
          </Button>
        </>
      }
    >
      {full && <p className="label-dialog-text">{t('labels.limit', { max: MAX_LABELS })}</p>}
      <Field label={t('labels.field.name')} error={error}>
        {(control) => (
          <TextInput
            {...control}
            value={name}
            autoFocus
            maxLength={MAX_LABEL_NAME + 10}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              save()
            }}
          />
        )}
      </Field>
      <div className="label-dialog-icon">
        <span className="label-dialog-field">{t('labels.field.icon')}</span>
        <LabelIconPicker current={icon} owners={ownerMap(labels, label?.id)} label={t('labels.icon.change')} onPick={setChosen} />
        {icon && <span className="label-dialog-current">{t(ICON_NAME[icon])}</span>}
      </div>
      {!label && workspace && (
        <Checkbox checked={putOn} onChange={(e) => setPutOn(e.target.checked)}>
          {t('labels.dialog.putOn', { name: workspace.name })}
        </Checkbox>
      )}
    </Dialog>
  )
}

function DeleteLabelDialog({ label, onClose }: { label: Label; onClose: () => void }) {
  const t = useT()
  const count = useStore((s) => s.snapshot!.workspaces.filter((w) => w.labels?.includes(label.id)).length)
  const filtering = useStore((s) => s.sidebarView.label === label.id)
  const [busy, setBusy] = useState(false)
  const close = () => !busy && onClose()
  const remove = () => {
    if (busy) return
    setBusy(true)
    void attempt(async () => {
      await api.removeLabel(label.id)
      if (filtering) setSidebarLabel(null)
      showToast(t('labels.delete.done', { name: label.name }))
      onClose()
    }).finally(() => setBusy(false))
  }
  return (
    <Dialog
      title={t('labels.delete.title', { name: label.name })}
      onClose={close}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" disabled={busy} onClick={remove}>
            {t('labels.delete.go')}
          </Button>
        </>
      }
    >
      <p className="label-dialog-text">{t('labels.delete.body', { count })}</p>
    </Dialog>
  )
}

// ---- the workspace context submenu ----

/** What a workspace's Labels submenu holds: a tick for each label (the menu stays open, to set several), and New label…. */
export function WorkspaceLabelItems({ workspaceId, current }: { workspaceId: string; current: readonly string[] | undefined }) {
  const t = useT()
  const labels = useLabels()
  const set = (id: string, on: boolean) => {
    const next = on ? [...(current ?? []), id] : (current ?? []).filter((x) => x !== id)
    void attempt(() => api.updateWorkspace(workspaceId, { labels: next }))
  }
  return (
    <>
      {labels.map((l) => (
        <MenuCheckboxItem key={l.id} checked={current?.includes(l.id) ?? false} closeOnSelect={false} icon={<LabelGlyph icon={l.icon} size={14} />} onCheckedChange={(on) => set(l.id, on)}>
          {l.name}
        </MenuCheckboxItem>
      ))}
      {labels.length > 0 && <MenuSeparator />}
      <MenuItem icon={<Plus size={14} />} disabled={labels.length >= MAX_LABELS} reason={labels.length >= MAX_LABELS ? t('labels.limit', { max: MAX_LABELS }) : undefined} onSelect={() => openLabelDialog({ workspaceId })}>
        {t('labels.menu.new')}
      </MenuItem>
    </>
  )
}
