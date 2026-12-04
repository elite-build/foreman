import { ActivityIndicator, Pressable, type StyleProp, type ViewStyle } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { size, useTheme, type Theme } from '../theme'
import { Text } from './Text'

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger'

export interface ButtonProps {
  label: string
  onPress: () => void
  variant?: ButtonVariant
  icon?: LucideIcon
  disabled?: boolean
  busy?: boolean
  full?: boolean
  small?: boolean
  accessibilityHint?: string
}

const ICON = 18
const SMALL_HEIGHT = 36
// A small button is 36 high; the hit slop makes its target 44 high.
const SMALL_SLOP = (size.touch - SMALL_HEIGHT) / 2

function palette(variant: ButtonVariant, theme: Theme): { background: string; border: string; text: string; borderWidth: number } {
  switch (variant) {
    case 'primary': return { background: theme.primary, border: theme.primary, text: theme.onPrimary, borderWidth: 1 }
    case 'secondary': return { background: theme.bg, border: theme.borderControl, text: theme.text, borderWidth: 1 }
    case 'quiet': return { background: theme.bgRaised, border: theme.bgRaised, text: theme.text, borderWidth: 0 }
    case 'danger': return { background: theme.bg, border: theme.borderControl, text: theme.red, borderWidth: 1 }
  }
}

export function Button({ label, onPress, variant = 'secondary', icon: Icon, disabled = false, busy = false, full = false, small = false, accessibilityHint }: ButtonProps) {
  const theme = useTheme()
  const colours = palette(variant, theme)
  const inert = disabled || busy
  const height = small ? SMALL_HEIGHT : size.touch
  const hitSlop = small ? { top: SMALL_SLOP, bottom: SMALL_SLOP, left: 0, right: 0 } : undefined
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled, busy }}
      disabled={inert}
      hitSlop={hitSlop}
      onPress={onPress}
      style={({ pressed }): StyleProp<ViewStyle> => [
        {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: size.gap,
          height,
          minHeight: height,
          paddingHorizontal: size.pad,
          borderRadius: size.radius,
          borderWidth: colours.borderWidth,
          borderColor: colours.border,
          backgroundColor: colours.background
        },
        full && { alignSelf: 'stretch' },
        disabled && { opacity: 0.5 },
        pressed && !inert && { opacity: 0.7 }
      ]}
    >
      {busy ? <ActivityIndicator color={colours.text} /> : Icon ? <Icon size={ICON} color={colours.text} strokeWidth={2} /> : null}
      <Text variant="body" numberOfLines={1} style={{ color: colours.text, fontWeight: '600', fontSize: small ? size.textSm : size.text }}>{label}</Text>
    </Pressable>
  )
}
