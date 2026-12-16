// The computers to pick from, when more than one is paired: one card each, with what waits there and the first thing
// that needs the person. Picking one shows its conversations (app/index.tsx); the phone remembers it.
import { Pressable, ScrollView, View } from 'react-native'
import { ChevronRight, Laptop } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ComputerLink } from '../api/connection'
import { linkState } from '../store/format'
import { plainLine, requestLine } from '../store/requestText'
import { group, inbox, workspaces } from '../store/select'
import { size, useTheme } from '../theme'
import { Button, StatusMark, Text } from '../ui'

export interface ComputerPickerProps {
  links: readonly ComputerLink[]
  onPick(link: ComputerLink): void
  onPair(): void
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

function ComputerCard({ link, onPress }: { link: ComputerLink; onPress(): void }) {
  const theme = useTheme()
  const state = linkState(link)
  const reachable = link.status === 'live' || link.status === 'connecting'
  const now = Date.now()
  const entries = workspaces([link])
  const needs = entries.filter((e) => group(e, now) === 'needs-you').length
  const working = entries.filter((e) => group(e, now) === 'working').length
  const ready = entries.filter((e) => group(e, now) === 'ready').length
  const first = inbox([link]).find((e) => e.workspace !== null)
  const peek = first?.workspace ? { name: first.workspace.name, text: plainLine(requestLine(first.request)) } : null
  const chats = plural(entries.length, 'chat', 'chats')

  const label = [link.serverName, state.word, chats, needs > 0 ? `${needs} need${needs === 1 ? 's' : ''} you` : undefined, working > 0 ? `${working} working` : undefined, ready > 0 ? `${ready} ready` : undefined, peek ? `${peek.name}: ${peek.text}` : undefined].filter(Boolean).join(', ')

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Shows this computer's conversations"
      onPress={onPress}
      style={({ pressed }) => [
        { backgroundColor: theme.panel, borderWidth: 1, borderColor: theme.lineStrong, borderRadius: 16, paddingVertical: 14, paddingHorizontal: 14, gap: 10, opacity: reachable ? 1 : 0.75 },
        pressed && { backgroundColor: theme.selected }
      ]}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ width: 46, height: 46, borderRadius: 12, backgroundColor: theme.raised, borderWidth: 1, borderColor: theme.lineStrong, alignItems: 'center', justifyContent: 'center' }}>
          <Laptop size={22} color={theme.textSoft} strokeWidth={1.9} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text variant="heading" numberOfLines={1}>{link.serverName}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <StatusMark state={state.mark} label={state.word} />
            <Text variant="small">· {chats}</Text>
          </View>
        </View>
        <ChevronRight size={20} color={theme.textMuted} strokeWidth={2} />
      </View>
      {needs + working + ready > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 4, paddingTop: 10, borderTopWidth: 1, borderTopColor: theme.line }}>
          {needs > 0 ? <StatusMark state="needs-you" label={`${needs} need${needs === 1 ? 's' : ''} you`} /> : null}
          {working > 0 ? <StatusMark state="working" label={`${working} working`} /> : null}
          {ready > 0 ? <StatusMark state="ready" label={`${ready} ready`} /> : null}
        </View>
      ) : null}
      {peek ? (
        <Text variant="body" numberOfLines={1} style={{ fontSize: size.textSm + 0.5 }}>
          <Text variant="body" style={{ fontWeight: '600', fontSize: size.textSm + 0.5 }}>{peek.name}</Text>
          {`  ${peek.text}`}
        </Text>
      ) : null}
    </Pressable>
  )
}

export function ComputerPicker({ links, onPick, onPair }: ComputerPickerProps) {
  const insets = useSafeAreaInsets()
  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: size.pad, paddingBottom: 24 + insets.bottom, gap: 12 }}>
      <View style={{ gap: 4, paddingBottom: 4 }}>
        <Text variant="title" accessibilityRole="header">Your computers</Text>
        <Text variant="muted">Pick one to work on. You still hear here when another one needs you.</Text>
      </View>
      {links.map((link) => <ComputerCard key={link.computer.id} link={link} onPress={() => onPick(link)} />)}
      <Button label="Pair a computer" full onPress={onPair} />
    </ScrollView>
  )
}
