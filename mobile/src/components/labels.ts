// Labels (the desktop's shared/labels.ts): words a person puts on a workspace to find it again. One list per computer, kept
// there; the phone only marks a workspace with the labels that exist. Making, renaming and removing one is on the computer.
import { Book, Bookmark, Bug, Flag, FlaskConical, Globe, Heart, Lightbulb, Package, Rocket, Shield, Star, Sunrise, Tag, Users, Wrench, type LucideIcon } from 'lucide-react-native'
import type { Label, LabelIcon } from '@shared/labels'
import type { AppSnapshot, Workspace } from '@shared/types'

const ICONS: Record<LabelIcon, LucideIcon> = {
  flag: Flag, sunrise: Sunrise, tag: Tag, star: Star, bookmark: Bookmark, book: Book, bug: Bug, flask: FlaskConical,
  rocket: Rocket, lightbulb: Lightbulb, wrench: Wrench, users: Users, heart: Heart, shield: Shield, globe: Globe, package: Package
}

/** The icon a label wears; Tag for one the app doesn't know yet. */
export function labelIcon(label: Label): LucideIcon {
  return ICONS[label.icon] ?? Tag
}

/** The computer's labels, in the order the person keeps them. A computer older than labels has none. */
export function labelList(snapshot: AppSnapshot | null): Label[] {
  return snapshot?.labels ?? []
}

/** The labels a workspace wears, in the list's order. */
export function labelsOn(workspace: Workspace, snapshot: AppSnapshot | null): Label[] {
  const ids = new Set(workspace.labels ?? [])
  return labelList(snapshot).filter((label) => ids.has(label.id))
}

/** The workspace's label ids with one turned on or off, in the list's order. */
export function toggledLabels(workspace: Workspace, snapshot: AppSnapshot | null, id: string): string[] {
  const on = new Set(workspace.labels ?? [])
  if (on.has(id)) on.delete(id)
  else on.add(id)
  return labelList(snapshot).map((label) => label.id).filter((labelId) => on.has(labelId))
}
