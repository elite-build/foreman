// Foreman's home: the conversations, one per workspace on every computer. The list is the inbox: what waits on you
// leads, then what runs, then what is ready to read; the rest folds into one row. There are no tabs.
import { useState } from 'react'
import { FlatList, Pressable, View } from 'react-native'
import { useRouter } from 'expo-router'
import { ChevronDown, ChevronRight, EllipsisVertical, Globe, Laptop, MessageSquare, Monitor, Plus, QrCode, Search, X } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ConversationRow } from '../src/components/ConversationRow'
import { useApp, useLinks } from '../src/store/AppProvider'
import { canOperate, clock, linkState } from '../src/store/format'
import { GROUP_ORDER, group, workspaces, type WorkspaceEntry } from '../src/store/select'
import { size, useTheme } from '../src/theme'
import { AppBar, Button, EmptyState, IconButton, Screen, Sheet, SheetRow, StatusLine, Text, TextField } from '../src/ui'

function matches(entry: WorkspaceEntry, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (q === '') return true
  return [entry.workspace.name, entry.repo?.name, entry.link.serverName, ...entry.sessions.map((s) => s.title)].some((part) => part?.toLowerCase().includes(q))
}

export default function ConversationsScreen() {
  const router = useRouter()
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const { ready, setDemo } = useApp()
  const links = useLinks()
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const [quietOpen, setQuietOpen] = useState(false)
  const [menu, setMenu] = useState(false)

  const now = Date.now()
  const entries = workspaces(links).filter((entry) => matches(entry, query))
  const byGroup = GROUP_ORDER.map((g) => entries.filter((entry) => group(entry, now) === g))
  const lead = byGroup.slice(0, 4).flat()
  const quiet = byGroup[4]
  const canStart = links.some(canOperate)
  const updated = Math.max(0, ...links.map((l) => l.updatedAt ?? 0))

  const open = (entry: WorkspaceEntry) =>
    router.push({ pathname: '/workspace/[computerId]/[workspaceId]', params: { computerId: entry.link.computer.id, workspaceId: entry.workspace.id } })
  const row = (entry: WorkspaceEntry) => (
    <ConversationRow key={`${entry.link.computer.id}-${entry.workspace.id}`} entry={entry} showComputer={links.length > 1} unreachable={entry.link.status !== 'live' && entry.link.status !== 'connecting'} onPress={() => open(entry)} />
  )

  const noComputers = ready && links.length === 0
  const closeSearch = () => { setSearching(false); setQuery('') }

  const quietNames = quiet.slice(0, 2).map((e) => e.workspace.name).join(' · ') + (quiet.length > 2 ? ` · +${quiet.length - 2}` : '')

  const header = (
    <>
      <AppBar
        title="Foreman"
        right={
          <View style={{ flexDirection: 'row' }}>
            {links.length > 0 ? <IconButton icon={searching ? X : Search} label={searching ? 'Close search' : 'Search conversations'} onPress={() => (searching ? closeSearch() : setSearching(true))} /> : null}
            <IconButton icon={EllipsisVertical} label="Menu" onPress={() => setMenu(true)} />
          </View>
        }
      />
      {searching ? (
        <View style={{ paddingHorizontal: 12, paddingBottom: 8 }}>
          <TextField shape="pill" hideLabel autoFocus label="Search conversations" placeholder="Search by workspace, repository or computer" value={query} onChangeText={setQuery} />
        </View>
      ) : null}
      {links.length > 0 ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 14, rowGap: 2, paddingHorizontal: size.pad, paddingBottom: 8 }}>
          {links.map((link) => (
            <View key={link.computer.id} accessible accessibilityLabel={`${link.serverName}, ${linkState(link).word}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
              <View style={{ width: 7, height: 7, borderRadius: 4, borderWidth: link.status === 'live' ? 0 : 1.5, borderColor: theme.control, backgroundColor: link.status === 'live' ? theme.markOk : 'transparent' }} />
              <Text variant="small">{link.serverName}{link.status === 'live' ? '' : link.status === 'connecting' ? ' · connecting' : ' · not reachable'}</Text>
            </View>
          ))}
          {updated > 0 ? <Text variant="small" style={{ marginLeft: 'auto' }}>Updated {clock(updated)}</Text> : null}
        </View>
      ) : null}
      {links.map((link) => {
        const state = linkState(link)
        if (!state.line) return null
        const action = state.action === 'retry' ? { label: 'Retry', onPress: () => link.retry() } : state.action === 'pair-again' ? { label: 'Pair again', onPress: () => router.push('/pair') } : undefined
        return <StatusLine key={link.computer.id} title={state.line.title} text={state.line.text} tone={state.line.tone} offline={link.status === 'reconnecting'} action={action} />
      })}
    </>
  )

  const footer = quiet.length > 0 ? (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${quiet.length} quiet: ${quietNames}`}
        accessibilityState={{ expanded: quietOpen }}
        onPress={() => setQuietOpen((v) => !v)}
        style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingHorizontal: size.pad, marginTop: 4, borderTopWidth: 1, borderTopColor: theme.line }, pressed && { backgroundColor: theme.raised }]}
      >
        {quietOpen ? <ChevronDown size={16} color={theme.textMuted} strokeWidth={2} /> : <ChevronRight size={16} color={theme.textMuted} strokeWidth={2} />}
        <Text variant="body" numberOfLines={1} style={{ fontSize: 13.5, flexShrink: 1 }}>
          <Text variant="body" style={{ fontWeight: '600', fontSize: 13.5 }}>{quiet.length} quiet</Text>
          <Text variant="muted">{`  ${quietNames}`}</Text>
        </Text>
      </Pressable>
      {quietOpen ? quiet.map(row) : null}
    </View>
  ) : null

  return (
    <Screen edges={['top']}>
      {header}
      {noComputers ? (
        <EmptyState
          icon={Monitor}
          title="Pair a computer"
          body="Foreman runs on your Mac or PC. Pair it to see what needs you, follow your agents and answer them from here."
          action={
            <>
              <Button label="Pair a computer" variant="primary" full onPress={() => router.push('/pair')} />
              <Button label="Sign in to see your computers" variant="secondary" full onPress={() => router.push('/hub')} />
              <Button label="Try with demo data" variant="secondary" full onPress={() => setDemo(true)} />
            </>
          }
        />
      ) : (
        <FlatList
          data={lead}
          keyExtractor={(entry) => `${entry.link.computer.id}-${entry.workspace.id}`}
          renderItem={({ item }) => row(item)}
          ListFooterComponent={footer ?? undefined}
          ListEmptyComponent={
            quiet.length > 0 || links.length === 0 ? undefined : (
              <View style={{ padding: 24, alignItems: 'center', gap: 6 }}>
                <MessageSquare size={28} color={theme.textMuted} strokeWidth={1.75} />
                <Text variant="muted" style={{ textAlign: 'center' }}>
                  {query.trim() !== '' ? `No conversation matches “${query.trim()}”.` : canStart ? 'No conversations yet. Start one with New chat.' : 'No conversations yet.'}
                </Text>
              </View>
            )
          }
          contentContainerStyle={{ paddingBottom: 96 + insets.bottom, flexGrow: 1 }}
          keyboardShouldPersistTaps="handled"
        />
      )}

      {canStart ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="New chat"
          onPress={() => router.push('/new')}
          style={({ pressed }) => [
            { position: 'absolute', right: 16, bottom: 24 + insets.bottom, height: 56, paddingLeft: 16, paddingRight: 20, borderRadius: 16, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: theme.selected, shadowColor: theme.shadow, shadowOpacity: 1, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 5 },
            pressed && { opacity: 0.8 }
          ]}
        >
          <Plus size={22} color={theme.text} strokeWidth={2.2} />
          <Text variant="body" style={{ fontWeight: '600', fontSize: 15 }}>New chat</Text>
        </Pressable>
      ) : null}

      <Sheet visible={menu} onClose={() => setMenu(false)} title="Foreman">
        <SheetRow icon={Laptop} title="Computers" subtitle={links.length === 0 ? 'None paired yet' : links.map((l) => l.serverName).join(' · ')} onPress={() => { setMenu(false); router.push('/computers') }} />
        <SheetRow icon={QrCode} title="Pair a computer" subtitle="Scan the code Foreman shows on it" onPress={() => { setMenu(false); router.push('/pair') }} />
        <SheetRow icon={Globe} title="Your computers" subtitle="Sign in with GitHub and pick one" onPress={() => { setMenu(false); router.push('/hub') }} />
      </Sheet>
    </Screen>
  )
}
