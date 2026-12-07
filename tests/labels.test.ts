import { describe, expect, it } from 'vitest'
import { changeLabel, moveLabel, withoutLabel, defaultLabels, checkLabelName, labelIdsFor, labelsOf, LABEL_ICONS, MAX_LABELS, MAX_LABEL_NAME, parseLabels, suggestLabelIcon, type Label, type LabelIcon } from '../src/shared/labels'
import { defaultSettings } from '../src/main/store'
import { labelGroups, labelFoldKey, foldedBuckets, repoGroups, sidebarGroups, sidebarOrder, type SidebarView } from '../src/shared/triage'
import type { AppSnapshot, Workspace } from '../src/shared/types'

describe('labels: the rules', () => {
  it('starts with Important and Someday, each with its own icon', () => {
    const labels = defaultLabels()
    expect(labels.map((l) => [l.name, l.icon])).toEqual([['Important', 'flag'], ['Someday', 'sunrise']])
    expect(new Set(labels.map((l) => l.id)).size).toBe(2)
  })

  it('checks a name: trimmed, one space between words, 1 to 30 characters, no control characters', () => {
    expect(checkLabelName('  Needs   review ')).toEqual({ ok: true, name: 'Needs review' })
    expect(checkLabelName('   ')).toEqual({ ok: false, reason: 'empty' })
    expect(checkLabelName(undefined)).toEqual({ ok: false, reason: 'empty' })
    expect(checkLabelName('x'.repeat(MAX_LABEL_NAME))).toMatchObject({ ok: true })
    expect(checkLabelName('x'.repeat(MAX_LABEL_NAME + 1))).toEqual({ ok: false, reason: 'long' })
    expect(checkLabelName('a\u0007b')).toEqual({ ok: false, reason: 'characters' })
  })

  it('picks an icon from what the name says, the first free one otherwise, and never one that is taken', () => {
    expect(suggestLabelIcon('Docs', [])).toBe('book')
    expect(suggestLabelIcon('bug bash', [])).toBe('bug')
    expect(suggestLabelIcon('Test plan', [])).toBe('flask')
    expect(suggestLabelIcon('Release', [])).toBe('rocket')
    // the icon its name points at is taken: the first free one
    expect(suggestLabelIcon('Docs', ['book'])).toBe('tag')
    expect(suggestLabelIcon('Whatever', [])).toBe('tag')
    expect(suggestLabelIcon('Whatever', ['tag', 'star'])).toBe('bookmark')
    expect(suggestLabelIcon('Anything', [...LABEL_ICONS])).toBeUndefined()
  })

  it('loads a list entry by entry: malformed, repeated (id, name or icon) and over-limit ones are dropped', () => {
    const entry = (id: string, name: string, icon: string) => ({ id, name, icon })
    const loaded = parseLabels([entry('a', 'One', 'flag'), entry('a', 'Two', 'bug'), entry('b', 'one', 'bug'), entry('c', 'Three', 'flag'), entry('d', '', 'bug'), entry('e', 'Five', 'not-an-icon'), null, 'x', entry('f', 'Six', 'bug')])
    expect(loaded.map((l) => l.id)).toEqual(['a', 'f'])
    const many = LABEL_ICONS.map((icon, i) => ({ id: `l${i}`, name: `Label ${i}`, icon }))
    expect(parseLabels([...many, { id: 'extra', name: 'Extra', icon: 'flag' }])).toHaveLength(MAX_LABELS)
  })

  it('starts a computer that never had labels with the two, but keeps an emptied list empty', () => {
    expect(parseLabels(undefined).map((l) => l.name)).toEqual(['Important', 'Someday'])
    expect(parseLabels([])).toEqual([])
  })

  it('keeps a workspace’s labels to known ids, once each, in the list’s order', () => {
    const labels = defaultLabels()
    expect(labelIdsFor(['lb-someday', 'gone', 'lb-important', 'lb-someday'], labels)).toEqual(['lb-important', 'lb-someday'])
    expect(labelIdsFor('nope', labels)).toEqual([])
    expect(labelsOf(['lb-someday'], labels).map((l) => l.name)).toEqual(['Someday'])
    expect(labelsOf(undefined, labels)).toEqual([])
  })

  it('has as many icons as labels it allows, all different', () => {
    expect(new Set(LABEL_ICONS).size).toBe(LABEL_ICONS.length)
    expect(MAX_LABELS).toBe(LABEL_ICONS.length)
  })
})

describe('the sidebar’s Work list by label', () => {
  const NOW = Date.parse('2026-01-01T12:00:00Z')
  const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
  const ws = (id: string, labels?: string[], patch: Partial<Workspace> = {}): Workspace =>
    ({ id, repoId: 'kite', name: id, branch: id, baseBranch: 'main', path: `/x/${id}`, portBase: 1, state: 'ready', createdAt: ago(100), ...(labels ? { labels } : {}), ...patch }) as Workspace
  const labels: Label[] = [
    { id: 'lb-important', name: 'Important', icon: 'flag' as LabelIcon },
    { id: 'lb-someday', name: 'Someday', icon: 'sunrise' as LabelIcon }
  ]
  const both = ws('both', ['lb-important', 'lb-someday'])
  const important = ws('important', ['lb-important'])
  const someday = ws('someday', ['lb-someday'])
  const plain = ws('plain')
  const gone = ws('gone', ['lb-removed'])
  const input = {
    snapshot: { repos: [{ id: 'kite', name: 'kite', rootPath: '/code/kite', defaultBranch: 'main' }], workspaces: [plain, someday, both, important, gone], sessions: [], settings: defaultSettings(), labels } as unknown as AppSnapshot,
    approvals: [],
    unread: {},
    unreadSessions: {},
    now: NOW
  }
  const view = (patch: Partial<SidebarView> = {}): SidebarView => ({ repo: null, filter: 'all', query: '', showFinished: false, groupBy: 'label', ...patch })
  const ids = (items: { ws: Workspace }[]) => items.map((t) => t.ws.id).sort()

  it('has a group per label in the list’s order, then those with none; a workspace with two is in both', () => {
    const { groups } = labelGroups(input, view())
    expect(groups.map((g) => g.label?.name ?? null)).toEqual(['Important', 'Someday', null])
    expect(ids(groups[0]!.items)).toEqual(['both', 'important'])
    expect(ids(groups[1]!.items)).toEqual(['both', 'someday'])
    // a label that was deleted leaves its workspaces with none
    expect(ids(groups[2]!.items)).toEqual(['gone', 'plain'])
  })

  it('leaves out a label nothing wears, and “no label” when every workspace has one', () => {
    const only = { ...input, snapshot: { ...input.snapshot, workspaces: [important, both] } as unknown as AppSnapshot }
    expect(labelGroups(only, view()).groups.map((g) => g.label?.id ?? null)).toEqual(['lb-important', 'lb-someday'])
    const none = { ...input, snapshot: { ...input.snapshot, workspaces: [important] } as unknown as AppSnapshot }
    expect(labelGroups(none, view()).groups.map((g) => g.label?.id ?? null)).toEqual(['lb-important'])
  })

  it('narrows every grouping to one label, and ignores a label that no longer exists', () => {
    const narrowed = view({ label: 'lb-someday' })
    expect(labelGroups(input, narrowed).groups.map((g) => [g.label?.id, ids(g.items)])).toEqual([['lb-important', ['both']], ['lb-someday', ['both', 'someday']]])
    expect(ids(repoGroups(input, view({ groupBy: 'repository', label: 'lb-someday' })).groups[0]!.items)).toEqual(['both', 'someday'])
    expect(sidebarGroups(input, view({ groupBy: 'state', label: 'lb-someday' })).groups.flatMap((g) => ids(g.items)).sort()).toEqual(['both', 'someday'])
    expect(ids(repoGroups(input, view({ groupBy: 'repository', label: 'lb-removed' })).groups[0]!.items)).toEqual(['both', 'gone', 'important', 'plain', 'someday'])
  })

  it('numbers a workspace once, where it first appears, and folds a label’s group away', () => {
    expect(sidebarOrder(input, view()).map((w) => w.id).sort()).toEqual(['both', 'gone', 'important', 'plain', 'someday'])
    expect(new Set(sidebarOrder(input, view()).map((w) => w.id)).size).toBe(5)
    const folded = view({ folded: [labelFoldKey('lb-important')] })
    expect(sidebarOrder(input, folded).map((w) => w.id)).toContain('both')
    expect(sidebarOrder(input, view({ folded: [labelFoldKey('lb-important'), labelFoldKey('lb-someday')] })).map((w) => w.id).sort()).toEqual(['gone', 'plain'])
    expect(labelFoldKey(null)).toBe('label:none')
  })

  it('shows nothing folded while narrowed to a label, as for a search', () => {
    expect([...foldedBuckets(view({ folded: ['label:lb-important'] }))]).toEqual(['label:lb-important'])
    expect([...foldedBuckets(view({ folded: ['label:lb-important'], label: 'lb-important' }))]).toEqual([])
  })
})

describe('changing the list of labels', () => {
  const ids = () => {
    let n = 0
    return () => `lb-new${++n}`
  }

  it('makes a label with an icon chosen from its name, and keeps every name and icon different', () => {
    const made = changeLabel(defaultLabels(), { name: ' Docs ' }, ids())
    expect(made.label).toEqual({ id: 'lb-new1', name: 'Docs', icon: 'book' })
    expect(made.labels.map((l) => l.name)).toEqual(['Important', 'Someday', 'Docs'])
    expect(() => changeLabel(made.labels, { name: 'docs' }, ids())).toThrow(/already a label called/)
    expect(() => changeLabel(made.labels, { name: 'Notes', icon: 'book' }, ids())).toThrow(/already has that icon/)
    expect(() => changeLabel(made.labels, { name: '  ' }, ids())).toThrow(/Give the label a name/)
    expect(() => changeLabel(made.labels, { name: 'Odd', icon: 'nope' as LabelIcon }, ids())).toThrow(/Unknown label icon/)
  })

  it('renames a label or changes its icon in place, and refuses a label that is gone', () => {
    const renamed = changeLabel(defaultLabels(), { id: 'lb-someday', name: 'Later on' }, ids())
    expect(renamed.labels.map((l) => [l.id, l.name, l.icon])).toEqual([['lb-important', 'Important', 'flag'], ['lb-someday', 'Later on', 'sunrise']])
    // its own name and icon are not "taken"
    expect(changeLabel(renamed.labels, { id: 'lb-someday', name: 'Later on', icon: 'sunrise' }, ids()).label.icon).toBe('sunrise')
    expect(changeLabel(renamed.labels, { id: 'lb-someday', name: 'Later on', icon: 'star' }, ids()).label.icon).toBe('star')
    expect(() => changeLabel(renamed.labels, { id: 'lb-important', name: 'Later on' }, ids())).toThrow(/already a label called/)
    expect(() => changeLabel(renamed.labels, { id: 'lb-gone', name: 'Anything' }, ids())).toThrow(/no longer exists/)
  })

  it('stops at the most there can be', () => {
    let labels: Label[] = []
    const next = ids()
    for (let i = 0; i < MAX_LABELS; i++) labels = changeLabel(labels, { name: `Label ${i}` }, next).labels
    expect(labels).toHaveLength(MAX_LABELS)
    expect(() => changeLabel(labels, { name: 'One too many' }, next)).toThrow(/at most/)
  })

  it('moves a label one place, and not past either end', () => {
    const labels = defaultLabels()
    expect(moveLabel(labels, 'lb-someday', 'up').map((l) => l.id)).toEqual(['lb-someday', 'lb-important'])
    expect(moveLabel(labels, 'lb-important', 'up').map((l) => l.id)).toEqual(['lb-important', 'lb-someday'])
    expect(moveLabel(labels, 'lb-someday', 'down').map((l) => l.id)).toEqual(['lb-important', 'lb-someday'])
    expect(moveLabel(labels, 'nope', 'down').map((l) => l.id)).toEqual(['lb-important', 'lb-someday'])
  })

  it('takes a label off a workspace’s list, leaving nothing when it was the last', () => {
    expect(withoutLabel(['a', 'b'], 'a')).toEqual(['b'])
    expect(withoutLabel(['a'], 'a')).toBeUndefined()
    expect(withoutLabel(undefined, 'a')).toBeUndefined()
  })
})
