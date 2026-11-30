// The state main sends the window, as what changed since the last one rather than the whole snapshot (main/
// windowState.ts makes it, the renderer's store applies it). While agents work, main sends the state several times a
// second, and most of each one is what the window already has: about four fifths of the bytes, measured on the demo.
//
// A patch follows the snapshot down to MAX_DEPTH: an object by key, a list whose items all have a distinct string
// `id` by item, and anything else (or deeper) whole. Main keeps a shadow of what it last sent (each node's JSON text,
// and its children's) to compare against, because the store's records change in place. JSON text is the measure of
// "changed", as it already was for skipping an identical broadcast (core.ts stateText).

/** How deep a patch follows the snapshot: its parts (1), an organization or a workspace (2), a list (3), an item (4). */
export const MAX_DEPTH = 4

export type StatePatch =
  /** The node whole. */
  | { v: unknown }
  /** An object: the keys that changed, and those gone. */
  | { o: Record<string, StatePatch>; d?: string[] }
  /** A list of items with ids: every id in order, and the items that are new or changed. */
  | { a: string[]; u?: Record<string, StatePatch> }

/** What was last sent, to compare the next state against. */
export interface StateShadow {
  /** The node's JSON text ('u' for undefined). */
  t: string
  /** An object's or id list's children by key or id, when the node is followed deeper. */
  kids?: Map<string, StateShadow>
  /** For an id list: the ids in order. */
  ids?: string[]
}

function text(value: unknown): string {
  return value === undefined ? 'u' : JSON.stringify(value)
}

/** `target[key] = value`, where an id such as "__proto__" stays an ordinary key. */
function setKey(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true })
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The items' ids when every item is an object with a distinct string id; else null. */
function idsOf(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const ids: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const id = isPlainObject(item) ? item.id : undefined
    if (typeof id !== 'string' || seen.has(id)) return null
    seen.add(id)
    ids.push(id)
  }
  return ids
}

/** A shadow of `value` (and of its children, down to MAX_DEPTH), for a node sent whole. */
function shadowOf(value: unknown, depth: number, known?: string): StateShadow {
  const t = known ?? text(value)
  if (depth >= MAX_DEPTH) return { t }
  const ids = idsOf(value)
  if (ids) {
    const items = value as Record<string, unknown>[]
    return { t, ids, kids: new Map(items.map((item, i) => [ids[i], shadowOf(item, depth + 1)])) }
  }
  if (isPlainObject(value)) return { t, kids: new Map(Object.keys(value).map((k) => [k, shadowOf(value[k], depth + 1)])) }
  return { t }
}

/** The patch from `prev` (what was sent) to `value`, or null when nothing changed; and the shadow of `value`. */
function diffNode(prev: StateShadow | undefined, value: unknown, depth: number, known?: string): { patch: StatePatch | null; shadow: StateShadow } {
  const t = known ?? text(value)
  if (prev && prev.t === t) return { patch: null, shadow: prev }
  if (!prev?.kids || depth >= MAX_DEPTH) return { patch: { v: value }, shadow: shadowOf(value, depth, t) }
  const ids = idsOf(value)
  if (ids && prev.ids) {
    const items = value as Record<string, unknown>[]
    const kids = new Map<string, StateShadow>()
    const changed: Record<string, StatePatch> = {}
    items.forEach((item, i) => {
      const { patch, shadow } = diffNode(prev.kids!.get(ids[i]), item, depth + 1)
      kids.set(ids[i], shadow)
      if (patch) setKey(changed, ids[i], patch)
    })
    return { patch: Object.keys(changed).length ? { a: ids, u: changed } : { a: ids }, shadow: { t, ids, kids } }
  }
  if (isPlainObject(value) && !prev.ids) {
    const kids = new Map<string, StateShadow>()
    const changed: Record<string, StatePatch> = {}
    for (const k of Object.keys(value)) {
      const { patch, shadow } = diffNode(prev.kids.get(k), value[k], depth + 1)
      kids.set(k, shadow)
      if (patch) setKey(changed, k, patch)
    }
    const gone = [...prev.kids.keys()].filter((k) => !kids.has(k))
    return { patch: gone.length ? { o: changed, d: gone } : { o: changed }, shadow: { t, kids } }
  }
  // A different shape from last time: whole.
  return { patch: { v: value }, shadow: shadowOf(value, depth, t) }
}

/**
 * What changed in `snapshot` since `prev` (null: nothing sent yet, so no patch, only the shadow to compare the next
 * one against). The snapshot itself isn't stringified whole: each part is, and only a changed part's children again.
 */
export function diffState(prev: StateShadow | null, snapshot: object): { patch: StatePatch | null; shadow: StateShadow } {
  const value = snapshot as Record<string, unknown>
  const kids = new Map<string, StateShadow>()
  const changed: Record<string, StatePatch> = {}
  for (const k of Object.keys(value)) {
    const { patch, shadow } = prev ? diffNode(prev.kids?.get(k), value[k], 1) : { patch: null, shadow: shadowOf(value[k], 1) }
    kids.set(k, shadow)
    if (patch) setKey(changed, k, patch)
  }
  const shadow: StateShadow = { t: '', kids }
  if (!prev) return { patch: null, shadow }
  const gone = [...(prev.kids?.keys() ?? [])].filter((k) => !kids.has(k))
  if (!Object.keys(changed).length && !gone.length) return { patch: null, shadow }
  return { patch: gone.length ? { o: changed, d: gone } : { o: changed }, shadow }
}

/** A patch the window can't apply (it holds another state than the one it was made from): it asks for the whole. */
export class StatePatchMismatch extends Error {}

/** `prev` with `patch` applied. Unchanged parts keep their objects, so only what changed re-renders. */
export function applyStatePatch<T>(prev: T, patch: StatePatch): T {
  if ('v' in patch) return patch.v as T
  if ('o' in patch) {
    if (!isPlainObject(prev)) throw new StatePatchMismatch('An object patch for something that is not an object')
    const out: Record<string, unknown> = { ...prev }
    for (const k of patch.d ?? []) delete out[k]
    for (const [k, child] of Object.entries(patch.o)) setKey(out, k, applyStatePatch(Object.hasOwn(prev, k) ? prev[k] : undefined, child))
    return out as T
  }
  if (!Array.isArray(prev)) throw new StatePatchMismatch('A list patch for something that is not a list')
  const byId = new Map<string, unknown>()
  for (const item of prev) if (isPlainObject(item) && typeof item.id === 'string') byId.set(item.id, item)
  const changed = patch.u ?? {}
  return patch.a.map((id) => {
    if (Object.hasOwn(changed, id)) return applyStatePatch(byId.get(id), changed[id])
    if (!byId.has(id)) throw new StatePatchMismatch(`A list patch that keeps ${id}, which the window doesn't have`)
    return byId.get(id)
  }) as T
}
