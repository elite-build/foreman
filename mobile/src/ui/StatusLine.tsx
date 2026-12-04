import { View } from 'react-native'
import { size, useTheme } from '../theme'
import { Button } from './Button'
import { Text } from './Text'

export interface StatusLineProps {
  text: string
  tone?: 'info' | 'warn' | 'error'
  action?: { label: string; onPress(): void }
}

export function StatusLine({ text, tone = 'info', action }: StatusLineProps) {
  const theme = useTheme()
  const colour = tone === 'warn' ? theme.amber : tone === 'error' ? theme.red : theme.textMuted
  return (
    <View
      accessibilityRole="text"
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: size.gap,
        paddingVertical: 6,
        paddingHorizontal: size.pad,
        backgroundColor: theme.bgPanel,
        borderBottomWidth: 1,
        borderBottomColor: theme.border
      }}
    >
      <Text variant="muted" style={{ flex: 1, color: colour, fontWeight: '700' }}>{text}</Text>
      {action ? <Button label={action.label} onPress={action.onPress} variant="quiet" small /> : null}
    </View>
  )
}
