// Foreman's home: the conversations, one per workspace. The list is the inbox: what waits on you leads, then what runs,
// then what is ready to read; the rest folds into one row. There are no tabs. With more than one computer paired it shows
// one computer at a time: the computers to pick from first (ComputerPicker), then the picked one's conversations, with
// Back to the computers and a notice when another one starts needing you.
import { useCallback, useEffect, useRef, useState } from 'react'
import { BackHandler, FlatList, Pressable, View } from 'react-native'
import { useFocusEffect, useRouter } from 'expo-router'
import { ArrowLeft, ChevronDown, ChevronRight, EllipsisVertical, Globe, Laptop, Menu, MessageSquare, Monitor, Plus, QrCode, Search, X } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ComputerLink } from '../src/api/connection'
import { ComputerPicker } from '../src/components/ComputerPicker'
import { ConversationRow } from '../src/components/ConversationRow'
import { ScopeDrawer } from '../src/components/ScopeDrawer'
import { WorkspaceActions, type WorkspaceSheet } from '../src/components/WorkspaceActions'
import { useApp, useLinks } from '../src/store/AppProvider'
import { setComputer, useComputer } from '../src/store/computerPreference'
import { canOperate, clock, linkState } from '../src/store/format'
import { showNotice } from '../src/store/notice'
import { EVERYTHING, inScope, resolve, scopeTitle, spacesOf } from '../src/store/scope'
import { setScope, useScope } from '../src/store/scopePreference'
import { GROUP_ORDER, group, inbox, workspaces, type WorkspaceEntry } from '../src/store/select'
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
  const all = useLinks()
  // More than one computer: one is shown at a time, the one picked (none yet, or one since removed: pick again).
  const many = all.length > 1
  const picked = useComputer()
  const current = many ? all.find((l) => l.computer.id === picked) ?? null : null
  const choosing = many && current === null
  const links = many ? (current ? [current] : []) : all
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const [quietOpen, setQuietOpen] = useState(false)
  const [menu, setMenu] = useState(false)
  const [scopeOpen, setScopeOpen] = useState(false)
  // The workspace whose actions are open (a long press on its row), and which of its sheets.
  const [acting, setActing] = useState<{ computerId: string; workspaceId: string; sheet: WorkspaceSheet } | null>(null)
  const scope = useScope()

  const now = Date.now()
  const everything = workspaces(links)
  const spaces = spacesOf(links, everything)
  const chosen = resolve(scope, spaces)
  const entries = everything.filter((entry) => inScope(entry, chosen) && matches(entry, query))
  const byGroup = GROUP_ORDER.map((g) => entries.filter((entry) => group(entry, now) === g))
  // Inside one repository the list is all of its chats: nothing is folded into Quiet.
  const lead = chosen.repo ? byGroup.flat() : byGroup.slice(0, 4).flat()
  const quiet = chosen.repo ? [] : byGroup[4]
  const heading = scopeTitle(chosen, many) ?? (current ? { title: current.serverName, subtitle: `${linkState(current).word} · ${everything.length} ${everything.length === 1 ? 'chat' : 'chats'}` } : null)
  const canStart = links.some(canOperate)
  const updated = Math.max(0, ...links.map((l) => l.updatedAt ?? 0))

  const open = (entry: WorkspaceEntry) =>
    router.push({ pathname: '/workspace/[computerId]/[workspaceId]', params: { computerId: entry.link.computer.id, workspaceId: entry.workspace.id } })
  const row = (entry: WorkspaceEntry) => (
    <ConversationRow key={`${entry.link.computer.id}-${entry.workspace.id}`} entry={entry} showComputer={links.length > 1} unreachable={entry.link.status !== 'live' && entry.link.status !== 'connecting'} onPress={() => open(entry)} onActions={() => setActing({ computerId: entry.link.computer.id, workspaceId: entry.workspace.id, sheet: 'menu' })} />
  )

  const actingEntry = acting ? everything.find((e) => e.link.computer.id === acting.computerId && e.workspace.id === acting.workspaceId) ?? null : null
  const noComputers = ready && all.length === 0
  const closeSearch = () => { setSearching(false); setQuery('') }

  // What waits on the computers not shown: the mark on Back, and a notice for each request that arrives while you look.
  const elsewhere = current ? inbox(all.filter((l) => l !== current)).filter((e) => e.workspace !== null) : []
  const seen = useRef<{ computer: string; ids: Set<string> } | null>(null)
  const elsewhereIds = elsewhere.map((e) => e.request.id).join(' ')
  useEffect(() => {
    if (!current) { seen.current = null; return }
    // What was already waiting when this computer was picked is shown by the mark on Back, not announced.
    if (seen.current?.computer !== current.computer.id) {
      seen.current = { computer: current.computer.id, ids: new Set(elsewhere.map((e) => e.request.id)) }
      return
    }
    const ids = seen.current.ids
    const fresh = elsewhere.filter((e) => !ids.has(e.request.id))
    for (const e of fresh) ids.add(e.request.id)
    const first = fresh[0]
    if (!first?.workspace) return
    const workspaceId = first.workspace.id
    const computerId = first.link.computer.id
    showNotice({
      text: `${first.link.serverName} · ${first.workspace.name} needs you`,
      action: { label: 'Open', onPress: () => { void setComputer(computerId); router.push({ pathname: '/workspace/[computerId]/[workspaceId]', params: { computerId, workspaceId } }) } }
    })
  }, [current?.computer.id, elsewhereIds]) // the ids stand for the list

  const pick = (link: ComputerLink) => {
    // A space or repository chosen on another computer doesn't apply to this one.
    if (scope.space && !scope.space.startsWith(`${link.computer.id}|`)) void setScope(EVERYTHING)
    closeSearch()
    void setComputer(link.computer.id)
  }
  const backToComputers = useCallback(() => { setSearching(false); setQuery(''); void setComputer(null) }, [])
  // Android's back button, on a computer's conversations, goes back to the computers.
  useFocusEffect(useCallback(() => {
    if (!current) return undefined
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { backToComputers(); return true })
    return () => sub.remove()
  }, [current, backToComputers]))

  const elsewhereNames = [...new Set(elsewhere.map((e) => e.link.serverName))].join(' and ')
  const backLabel = elsewhere.length > 0 ? `Computers. ${elsewhere.length} ${elsewhere.length === 1 ? 'needs' : 'need'} you on ${elsewhereNames}` : 'Computers'

  const menuButton = <IconButton icon={Menu} label="Spaces and repositories" onPress={() => setScopeOpen(true)} />
  const left = current ? (
    <View style={{ flexDirection: 'row' }}>
      <View>
        <IconButton icon={ArrowLeft} label={backLabel} onPress={backToComputers} />
        {elsewhere.length > 0 ? <View pointerEvents="none" style={{ position: 'absolute', top: 10, right: 8, width: 9, height: 9, borderRadius: 1.5, backgroundColor: theme.markWarn, transform: [{ rotate: '45deg' }] }} /> : null}
      </View>
      {menuButton}
    </View>
  ) : links.length > 0 ? menuButton : undefined

  const quietNames = quiet.slice(0, 2).map((e) => e.workspace.name).join(' · ') + (quiet.length > 2 ? ` · +${quiet.length - 2}` : '')

  const header = (
    <>
      <AppBar
        left={left}
        title={heading || choosing ? undefined : 'Foreman'}
        right={
          <View style={{ flexDirection: 'row' }}>
            {links.length > 0 ? <IconButton icon={searching ? X : Search} label={searching ? 'Close search' : 'Search conversations'} onPress={() => (searching ? closeSearch() : setSearching(true))} /> : null}
            <IconButton icon={EllipsisVertical} label="Menu" onPress={() => setMenu(true)} />
          </View>
        }
      >
        {heading ? (
          <View accessible accessibilityRole="header" accessibilityLabel={`${heading.title}, ${heading.subtitle}`}>
            <Text variant="heading" numberOfLines={1}>{heading.title}</Text>
            <Text variant="small" numberOfLines={1}>{heading.subtitle}</Text>
          </View>
        ) : null}
      </AppBar>
      {searching ? (
        <View style={{ paddingHorizontal: 12, paddingBottom: 8 }}>
          <TextField shape="pill" hideLabel autoFocus label="Search conversations" placeholder="Search by workspace, repository or computer" value={query} onChangeText={setQuery} />
        </View>
      ) : null}
      {links.length > 0 && !current ? (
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
      {choosing ? (
        <ComputerPicker links={all} onPick={pick} onPair={() => router.push('/pair')} />
      ) : noComputers ? (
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
                  {query.trim() !== '' ? `No conversation matches “${query.trim()}”.` : chosen.repo ? `No conversations in ${chosen.repo.repo.name} yet.${canStart ? ' Start one with New chat.' : ''}` : chosen.space ? `No conversations in ${chosen.space.name} yet.` : canStart ? 'No conversations yet. Start one with New chat.' : 'No conversations yet.'}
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

      {actingEntry ? (
        <WorkspaceActions
          link={actingEntry.link}
          workspace={actingEntry.workspace}
          open={acting?.sheet ?? null}
          onOpen={(sheet) => setActing(sheet && acting ? { ...acting, sheet } : null)}
        />
      ) : null}

      <ScopeDrawer visible={scopeOpen} onClose={() => setScopeOpen(false)} spaces={spaces} chosen={chosen} showComputer={links.length > 1} onPick={(next) => { void setScope(next) }} />

      <Sheet visible={menu} onClose={() => setMenu(false)} title="Foreman">
        <SheetRow icon={Laptop} title="Computers" subtitle={all.length === 0 ? 'None paired yet' : all.map((l) => l.serverName).join(' · ')} onPress={() => { setMenu(false); router.push('/computers') }} />
        <SheetRow icon={QrCode} title="Pair a computer" subtitle="Scan the code Foreman shows on it" onPress={() => { setMenu(false); router.push('/pair') }} />
        <SheetRow icon={Globe} title="Your computers" subtitle="Sign in with GitHub and pick one" onPress={() => { setMenu(false); router.push('/hub') }} />
      </Sheet>
    </Screen>
  )
}
