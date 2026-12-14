import { useEffect } from 'react'
import { AccessibilityInfo, Pressable, View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export interface SnackbarProps {
  /** What just happened ("Archived search-rewrite"). Null hides the bar. */
  text: string | null
  icon?: LucideIcon
  /** The one thing to do about it, usually Undo. */
  action?: { label: string; onPress(): void }
  /** Called when it should go: after `ms`, or once its action ran. */
  onDone(): void
  ms?: number
}

// A short line at the bottom about what just happened, with Undo. It is announced, and stays long enough to reach.
export function Snackbar({ text, icon: Icon, action, onDone, ms = 8000 }: SnackbarProps) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  useEffect(() => {
    if (!text) return
    AccessibilityInfo.announceForAccessibility(action ? `${text}. ${action.label} is at the bottom of the screen.` : text)
    const timer = setTimeout(onDone, ms)
    return () => clearTimeout(timer)
  }, [text, ms, onDone, action])
  if (!text) return null
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{ position: 'absolute', left: 12, right: 12, bottom: insets.bottom + 16, minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14, paddingRight: 4, borderRadius: 10, backgroundColor: theme.primary, shadowColor: theme.shadow, shadowOpacity: 1, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 6 }}
    >
      {Icon ? <Icon size={18} color={theme.onPrimary} strokeWidth={2} /> : null}
      <Text variant="body" numberOfLines={2} style={{ flex: 1, color: theme.onPrimary, fontSize: size.textSm + 0.5 }}>{text}</Text>
      {action ? (
        <Pressable accessibilityRole="button" accessibilityLabel={action.label} onPress={() => { action.onPress(); onDone() }} style={({ pressed }) => [{ minHeight: size.touch, paddingHorizontal: 12, justifyContent: 'center' }, pressed && { opacity: 0.7 }]}>
          <Text variant="body" style={{ color: theme.onPrimary, fontWeight: '700', textDecorationLine: 'underline' }}>{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  )
}
