// Inside a conversation, when another one starts needing you: a banner with Answer. Only for what arrived after this
// screen opened, and only while the app is open: there are no system notifications.
import { useRef, useState } from 'react'
import { View } from 'react-native'
import { useRouter } from 'expo-router'
import { X } from 'lucide-react-native'
import { useLinks } from '../../store/AppProvider'
import { setComputer } from '../../store/computerPreference'
import { plainLine, requestLine } from '../../store/requestText'
import { inbox } from '../../store/select'
import { useTheme } from '../../theme'
import { Button, IconButton, StatusMark, Text } from '../../ui'

export interface WaitingBannerProps {
  /** The conversation on screen: its own requests are not news. */
  workspaceId: string
}

export function WaitingBanner({ workspaceId }: WaitingBannerProps) {
  const theme = useTheme()
  const router = useRouter()
  const links = useLinks()
  const waiting = inbox(links)
  // What was already waiting when the screen opened is not announced.
  const seen = useRef<Set<string> | null>(null)
  if (seen.current === null) seen.current = new Set(waiting.map((entry) => entry.request.id))
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set())

  const entry = waiting.find((e) => e.workspace?.id !== workspaceId && e.workspace !== null && !seen.current?.has(e.request.id) && !dismissed.has(e.request.id))
  if (!entry || !entry.workspace) return null
  const line = requestLine(entry.request)
  const text = plainLine(line)
  const workspace = entry.workspace
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 10, marginTop: 6, paddingVertical: 4, paddingLeft: 14, paddingRight: 2, backgroundColor: theme.sheet, borderWidth: 1, borderColor: theme.lineStrong, borderRadius: 16, shadowColor: theme.shadow, shadowOpacity: 1, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 4 }}
    >
      <StatusMark state="needs-you" hideWord />
      <View style={{ flex: 1, paddingVertical: 4 }}>
        <Text variant="body" numberOfLines={1} style={{ fontWeight: '600', fontSize: 13.5 }}>{workspace.name} needs you</Text>
        <Text variant="small" numberOfLines={1}>{text}</Text>
      </View>
      <Button label="Answer" variant="quiet" small onPress={() => { void setComputer(entry.link.computer.id); router.replace({ pathname: '/workspace/[computerId]/[workspaceId]', params: { computerId: entry.link.computer.id, workspaceId: workspace.id } }) }} />
      <IconButton icon={X} label="Dismiss" onPress={() => setDismissed((d) => new Set(d).add(entry.request.id))} />
    </View>
  )
}
