import { View } from 'react-native'
import { CircleAlert, Info, WifiOff } from 'lucide-react-native'
import { size, useTheme } from '../theme'
import { Button } from './Button'
import { Text } from './Text'

export interface StatusLineProps {
  text: string
  /** A bold first line. */
  title?: string
  tone?: 'info' | 'warn' | 'error'
  /** warn about a computer that can't be reached uses the wifi-off icon. */
  offline?: boolean
  action?: { label: string; onPress(): void }
}

// A notice above the content: something the person should know, and what they can do about it.
export function StatusLine({ text, title, tone = 'info', offline = false, action }: StatusLineProps) {
  const theme = useTheme()
  const colour = tone === 'warn' ? theme.amber : tone === 'error' ? theme.red : theme.textMuted
  const Icon = offline ? WifiOff : tone === 'info' ? Info : CircleAlert
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 12,
        marginHorizontal: 12,
        marginBottom: 6,
        paddingVertical: 10,
        paddingLeft: 12,
        paddingRight: 6,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.lineStrong,
        backgroundColor: tone === 'warn' ? theme.amberBg : theme.panel
      }}
    >
      <View style={{ paddingTop: 2 }}><Icon size={18} color={colour} strokeWidth={2} /></View>
      <View style={{ flex: 1, gap: 1 }}>
        {title ? <Text variant="body" style={{ fontWeight: '600' }}>{title}</Text> : null}
        <Text variant="muted" style={{ color: theme.textSoft }}>{text}</Text>
      </View>
      {action ? <View style={{ alignSelf: 'center', minHeight: size.touch, justifyContent: 'center' }}><Button label={action.label} onPress={action.onPress} variant="quiet" small /></View> : null}
    </View>
  )
}
