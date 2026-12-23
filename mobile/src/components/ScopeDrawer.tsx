// The drawer that narrows the conversation list: spaces down the side (Personal and the organizations, the one with
// something waiting badged), the chosen space's repositories beside them. Tapping a space only changes which repositories
// are shown; choosing "All repositories" or a repository is what narrows the list, and closes the drawer.
import { useEffect, useState } from 'react'
import { Modal, Pressable, ScrollView, View, useWindowDimensions } from 'react-native'
import { Check, FolderGit2, Layers, List } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { EVERYTHING, type RepoItem, type Resolved, type Scope, type SpaceItem } from '../store/scope'
import { size, useTheme } from '../theme'
import { StatusMark, Text, TextField } from '../ui'

export interface ScopeDrawerProps {
  visible: boolean
  onClose(): void
  spaces: readonly SpaceItem[]
  chosen: Resolved
  /** More than one computer is paired: say which computer a space is on. */
  showComputer: boolean
  onPick(scope: Scope): void
}

const RAIL = 68
const TILE = 48
// With this many repositories or fewer, a find field is more than the list needs.
const FIND_FROM = 7

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function ScopeDrawer({ visible, onClose, spaces, chosen, showComputer, onPick }: ScopeDrawerProps) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const { width } = useWindowDimensions()
  // The column being looked at: a space's key, or null for every space. It starts on the chosen one each time it opens.
  const [column, setColumn] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  useEffect(() => {
    if (!visible) return
    setColumn(chosen.space?.key ?? null)
    setQuery('')
  }, [visible, chosen.space?.key])

  const viewed = spaces.find((s) => s.key === column) ?? null
  const shown = viewed ? [viewed] : spaces
  const total = shown.reduce((n, s) => n + s.repos.length, 0)
  const chats = shown.reduce((n, s) => n + s.chats, 0)
  const needle = query.trim().toLowerCase()
  const groups = shown
    .map((space) => ({ space, repos: space.repos.filter((r) => needle === '' || r.repo.name.toLowerCase().includes(needle)) }))
    .filter((g) => g.repos.length > 0)
  const allSelected = viewed ? chosen.space?.key === viewed.key && !chosen.repo : !chosen.space

  const pick = (scope: Scope) => { onPick(scope); onClose() }
  const where = (s: SpaceItem) => (showComputer ? `${s.name} · ${s.link.serverName}` : s.name)
  const needsAll = spaces.reduce((n, s) => n + s.needsYou, 0)

  const tile = (key: string | null, label: string, needs: number, content: string | 'all') => {
    const selected = column === key
    return (
      <Pressable
        key={key ?? 'all'}
        accessibilityRole="button"
        accessibilityLabel={[label, needs > 0 ? `${needs} need you` : undefined].filter(Boolean).join(', ')}
        accessibilityState={{ selected }}
        onPress={() => { setColumn(key); setQuery('') }}
        style={({ pressed }) => [
          { width: TILE, height: TILE, borderRadius: 14, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: selected ? theme.primary : theme.lineStrong, backgroundColor: selected ? theme.primary : theme.sheet },
          pressed && { opacity: 0.7 }
        ]}
      >
        {content === 'all'
          ? <Layers size={22} color={selected ? theme.onPrimary : theme.textSoft} strokeWidth={2} />
          : <Text variant="heading" style={{ color: selected ? theme.onPrimary : theme.textSoft }}>{content}</Text>}
        {needs > 0 && !selected ? <View style={{ position: 'absolute', top: -3, right: -3, width: 13, height: 13, borderRadius: 7, backgroundColor: theme.markWarn, borderWidth: 2, borderColor: theme.raised }} /> : null}
      </Pressable>
    )
  }

  const repoRow = (item: RepoItem) => {
    const selected = chosen.repo?.key === item.key
    const label = [item.repo.name, plural(item.chats, 'chat', 'chats'), item.needsYou > 0 ? `${item.needsYou} need you` : undefined, item.working > 0 ? `${item.working} working` : undefined, selected ? 'selected' : undefined].filter(Boolean).join(', ')
    return (
      <Pressable
        key={item.key}
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={() => pick({ space: item.space, repo: item.key })}
        style={({ pressed }) => [{ minHeight: size.touch, marginHorizontal: 6, paddingLeft: 14, paddingRight: 12, borderRadius: 12, flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: selected ? theme.selected : 'transparent' }, pressed && { opacity: 0.7 }]}
      >
        <FolderGit2 size={20} color={theme.textSoft} strokeWidth={1.9} />
        <Text variant="body" numberOfLines={1} style={{ flex: 1, fontWeight: '600' }}>{item.repo.name}</Text>
        {item.needsYou > 0 ? <StatusMark state="needs-you" hideWord label={`${item.needsYou} need you`} /> : item.working > 0 ? <StatusMark state="working" hideWord label={`${item.working} working`} /> : null}
        {item.chats > 0 ? <Text variant="small">{item.chats}</Text> : null}
        {selected ? <Check size={18} color={theme.text} strokeWidth={2.2} /> : null}
      </Pressable>
    )
  }

  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={{ flex: 1, flexDirection: 'row' }}>
        <View
          accessibilityViewIsModal
          style={{ width: Math.min(360, width * 0.9), flexDirection: 'row', backgroundColor: theme.sheet, borderTopRightRadius: 24, borderBottomRightRadius: 24, overflow: 'hidden', paddingTop: insets.top, paddingBottom: insets.bottom }}
        >
          <View style={{ width: RAIL, backgroundColor: theme.raised, borderRightWidth: 1, borderRightColor: theme.line }}>
            <ScrollView contentContainerStyle={{ alignItems: 'center', gap: 12, paddingVertical: 16 }} showsVerticalScrollIndicator={false}>
              {tile(null, 'All spaces', needsAll, 'all')}
              {spaces.map((s) => tile(s.key, where(s), s.needsYou, (s.name.trim()[0] ?? '?').toUpperCase()))}
            </ScrollView>
          </View>

          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 }}>
              <Text variant="title" numberOfLines={1} accessibilityRole="header">{viewed ? viewed.name : 'All spaces'}</Text>
              <Text variant="small" numberOfLines={1}>{`${plural(total, 'repository', 'repositories')} · ${plural(chats, 'chat', 'chats')}${viewed && showComputer ? ` · ${viewed.link.serverName}` : ''}`}</Text>
            </View>
            {total >= FIND_FROM ? (
              <View style={{ paddingHorizontal: 12, paddingBottom: 8 }}>
                <TextField shape="pill" hideLabel label="Find a repository" placeholder="Find a repository" value={query} onChangeText={setQuery} />
              </View>
            ) : null}
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 16 }}>
              {needle === '' ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={[viewed ? `All repositories in ${viewed.name}` : 'All repositories', needsAll > 0 && !viewed ? `${needsAll} need you` : viewed && viewed.needsYou > 0 ? `${viewed.needsYou} need you` : undefined, allSelected ? 'selected' : undefined].filter(Boolean).join(', ')}
                  onPress={() => pick(viewed ? { space: viewed.key, repo: null } : EVERYTHING)}
                  style={({ pressed }) => [{ minHeight: size.touch, marginHorizontal: 6, paddingLeft: 14, paddingRight: 12, borderRadius: 12, flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: allSelected ? theme.selected : 'transparent' }, pressed && { opacity: 0.7 }]}
                >
                  <List size={20} color={theme.textSoft} strokeWidth={1.9} />
                  <Text variant="body" style={{ flex: 1, fontWeight: '600' }}>All repositories</Text>
                  {(viewed ? viewed.needsYou : needsAll) > 0 ? <StatusMark state="needs-you" hideWord label={`${viewed ? viewed.needsYou : needsAll} need you`} /> : null}
                  {allSelected ? <Check size={18} color={theme.text} strokeWidth={2.2} /> : null}
                </Pressable>
              ) : null}
              {groups.map(({ space, repos }) => (
                <View key={space.key}>
                  {viewed ? null : <Text variant="label" numberOfLines={1} style={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: 2, textTransform: 'uppercase', fontSize: size.textXs }}>{where(space)}</Text>}
                  {repos.map(repoRow)}
                </View>
              ))}
              {needle !== '' && groups.length === 0 ? <Text variant="muted" style={{ padding: 20 }}>{`No repository matches “${query.trim()}”.`}</Text> : null}
            </ScrollView>
          </View>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={{ flex: 1, backgroundColor: theme.backdrop }} />
      </View>
    </Modal>
  )
}
