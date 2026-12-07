// Labels in the sidebar (shared/labels.ts): the icons a label wears, its tag on a workspace's row, the menus that set,
// make and look after them, and the two dialogs (a label's name and icon; deleting one). Labels only mark a workspace:
// nothing here changes what Foreman does with one, and they show in the sidebar and nowhere else.
import { Book, Bookmark, Bug, Flag, FlaskConical, Globe, Heart, Lightbulb, Package, Plus, Rocket, Shield, Star, Sunrise, Tag as TagIcon, Users, Wrench, type LucideIcon } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import { LABEL_ICONS, MAX_LABEL_NAME, MAX_LABELS, checkLabelName, sameLabelName, suggestLabelIcon, labelsOf, type Label, type LabelIcon } from '../../../shared/labels'
import type { PlainKey } from '../../../shared/i18n'
import { useT } from '../i18n'
import { SidebarSection } from './SidebarSection'
import { api, attempt, setSidebarLabel, showToast, useStore } from '../store'
import { ActionRow, Button, Checkbox, ContextMenu, Dialog, Field, MenuButton, MenuCheckboxItem, MenuItem, MenuRadioItem, MenuSeparator, Tag, TextInput } from '../ui'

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

/** The one list of labels, in the order the person keeps it. */
export function useLabels(): Label[] {
  return useStore((s) => s.snapshot!.labels) ?? NO_LABELS
}

/** A label's icon (decorative: its name is always beside it). */
export function LabelGlyph({ icon, size = 13 }: { icon: LabelIcon; size?: number }) {
  const Icon = ICONS[icon]
  return <Icon size={size} aria-hidden />
}

/** A label on a row or in a hover card: its icon and name, neutral. */
export function LabelTag({ label }: { label: Label }) {
  return (
    <Tag tone="outline" className="label-tag">
      <LabelGlyph icon={label.icon} size={11} />
      {label.name}
    </Tag>
  )
}

/** At most two labels, then how many more; the hover card lists them all. `hide`: the label of the group the row is in. */
export function LabelMarks({ ids, hide }: { ids: readonly string[] | undefined; hide?: string }) {
  const labels = labelsOf(ids, useLabels()).filter((l) => l.id !== hide)
  if (!labels.length) return null
  const shown = labels.slice(0, 2)
  const more = labels.length - shown.length
  return (
    <span className="label-marks">
      {shown.map((l) => (
        <LabelTag key={l.id} label={l} />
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

/** The foot of Work: every label with how many workspaces wear it. One narrows Work to those (again: back to all); right-click
 * a label for its name, icon, place and deleting, and the heading for a new one. */
export function LabelsSection({ counts, active, open, onToggle, foldable }: { counts: Record<string, number>; active: string | null; open: boolean; onToggle: () => void; foldable: boolean }) {
  const t = useT()
  const labels = useLabels()
  const [menu, setMenu] = useState<{ x: number; y: number; label?: Label } | null>(null)
  return (
    <div
      className="labels-section"
      onContextMenu={(e) => {
        e.preventDefault()
        setMenu({ x: e.clientX, y: e.clientY })
      }}
    >
      <SidebarSection className="ws-group labels" name={t('labels.title')} count={labels.length} open={open} onToggle={onToggle} foldable={foldable}>
        {labels.length ? (
          <ul className="sb-list" aria-label={t('labels.title')}>
            {labels.map((l) => (
              <li key={l.id}>
                <ActionRow
                  className="sb-row label-row"
                  selected={active === l.id}
                  primaryProps={{ className: 'sb-row-main', 'aria-label': t('labels.row.name', { name: l.name, count: counts[l.id] ?? 0 }) }}
                  onPress={() => setSidebarLabel(active === l.id ? null : l.id)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    setMenu({ x: e.clientX, y: e.clientY, label: l })
                  }}
                >
                  <span className="sb-row-icon">
                    <LabelGlyph icon={l.icon} size={15} />
                  </span>
                  <span className="sb-row-name">{l.name}</span>
                  <span className="sb-row-end ws-detail" aria-hidden>
                    {counts[l.id] ?? 0}
                  </span>
                </ActionRow>
              </li>
            ))}
          </ul>
        ) : (
          <p className="sb-empty">{t('labels.empty')}</p>
        )}
      </SidebarSection>
      {menu && (menu.label ? <LabelMenu label={menu.label} x={menu.x} y={menu.y} dismiss={() => setMenu(null)} /> : <LabelsHeadingMenu x={menu.x} y={menu.y} dismiss={() => setMenu(null)} />)}
    </div>
  )
}

/** Above Work's list while it is narrowed to one label: says so, and goes back to all. */
export function LabelFilterStrip({ label }: { label: Label }) {
  const t = useT()
  return (
    <ActionRow className="sb-row sidebar-strip" primaryProps={{ className: 'sb-row-main' }} onPress={() => setSidebarLabel(null)}>
      <span className="sb-row-icon sidebar-strip-mark">
        <LabelGlyph icon={label.icon} size={15} />
      </span>
      <span className="sb-row-line">{t('labels.filter.strip', { name: label.name })}</span>
    </ActionRow>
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
  const exists = checked.ok && others.some((l) => sameLabelName(l.name, checked.name))
  const error = !name.trim() ? undefined : !checked.ok ? (checked.reason === 'long' ? t('labels.error.long', { max: MAX_LABEL_NAME }) : t('labels.error.characters')) : exists ? t('labels.error.exists', { name: checked.name }) : undefined
  const full = !label && labels.length >= MAX_LABELS
  const ready = checked.ok && !exists && !full && Boolean(icon) && !busy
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
        {icon && (
          <span className="label-dialog-current">
            <LabelGlyph icon={icon} size={16} />
            {t(ICON_NAME[icon])}
          </span>
        )}
        <MenuButton label={t('labels.icon.change')} trigger={t('labels.icon.change')} small portal placement="bottom-start">
          <IconItems current={icon} taken={taken} onPick={setChosen} />
        </MenuButton>
      </div>
      {!label && workspace && (
        <Checkbox checked={putOn} onChange={(e) => setPutOn(e.target.checked)}>
          {t('labels.dialog.putOn', { name: workspace.name })}
        </Checkbox>
      )}
    </Dialog>
  )
}

/** The icons a label may wear, as radio items: those another label has are off. */
function IconItems({ current, taken, onPick }: { current: LabelIcon | undefined; taken: readonly LabelIcon[]; onPick: (icon: LabelIcon) => void }) {
  const t = useT()
  return (
    <>
      {LABEL_ICONS.map((icon) => (
        <MenuRadioItem key={icon} checked={icon === current} icon={<LabelGlyph icon={icon} size={14} />} disabled={taken.includes(icon) && icon !== current} onSelect={() => onPick(icon)}>
          {t(ICON_NAME[icon])}
        </MenuRadioItem>
      ))}
    </>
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

// ---- the menus ----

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

/** The right-click on a label in the Labels list: its name and icon, its place in the list, and deleting it (asks first). */
export function LabelMenu({ label, x, y, dismiss }: { label: Label; x: number; y: number; dismiss: () => void }) {
  const t = useT()
  const labels = useLabels()
  const at = labels.findIndex((l) => l.id === label.id)
  const taken = labels.filter((l) => l.id !== label.id).map((l) => l.icon)
  return (
    <ContextMenu x={x} y={y} label={label.name} onClose={dismiss}>
      <MenuItem onSelect={() => openLabelDialog({ label })}>{t('labels.menu.rename')}</MenuItem>
      <MenuItem submenuLabel={t('labels.menu.icon')} submenu={<IconItems current={label.icon} taken={taken} onPick={(icon) => void attempt(() => api.saveLabel({ id: label.id, name: label.name, icon }))} />}>
        {t('labels.menu.icon')}
      </MenuItem>
      <MenuItem disabled={at <= 0} onSelect={() => void attempt(() => api.moveLabel(label.id, 'up'))}>
        {t('labels.menu.moveUp')}
      </MenuItem>
      <MenuItem disabled={at < 0 || at >= labels.length - 1} onSelect={() => void attempt(() => api.moveLabel(label.id, 'down'))}>
        {t('labels.menu.moveDown')}
      </MenuItem>
      <MenuSeparator />
      <MenuItem variant="danger" onSelect={() => show({ kind: 'delete', label })}>
        {t('labels.menu.delete')}
      </MenuItem>
    </ContextMenu>
  )
}

/** The right-click on the Labels heading: make one. */
export function LabelsHeadingMenu({ x, y, dismiss }: { x: number; y: number; dismiss: () => void }) {
  const t = useT()
  const full = useLabels().length >= MAX_LABELS
  return (
    <ContextMenu x={x} y={y} label={t('labels.title')} onClose={dismiss}>
      <MenuItem icon={<Plus size={14} />} disabled={full} reason={full ? t('labels.limit', { max: MAX_LABELS }) : undefined} onSelect={() => openLabelDialog()}>
        {t('labels.menu.new')}
      </MenuItem>
    </ContextMenu>
  )
}

