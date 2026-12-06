import { ActivityIndicator, Pressable, type StyleProp, type ViewStyle } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { size, useTheme, type Theme } from '../theme'
import { Text } from './Text'

// primary: the one filled action on a screen. secondary: outlined. quiet: text only. tonal: a soft fill. danger: outlined, red.
export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'tonal' | 'danger'

export interface ButtonProps {
  label: string
  onPress: () => void
  /** What a screen reader says when it should say more than the label (Approve, and the command it approves). */
  accessibilityLabel?: string
  variant?: ButtonVariant
  icon?: LucideIcon
  disabled?: boolean
  busy?: boolean
  full?: boolean
  /** Takes the room left in a row. */
  grow?: boolean
  small?: boolean
}

const ICON = 18
const SMALL_HEIGHT = 36

function palette(variant: ButtonVariant, theme: Theme): { background: string; border: string; text: string } {
  switch (variant) {
    case 'primary': return { background: theme.primary, border: theme.primary, text: theme.onPrimary }
    case 'secondary': return { background: 'transparent', border: theme.control, text: theme.text }
    case 'quiet': return { background: 'transparent', border: 'transparent', text: theme.text }
    case 'tonal': return { background: theme.selected, border: theme.selected, text: theme.text }
    case 'danger': return { background: 'transparent', border: theme.control, text: theme.red }
  }
}

export function Button({ label, onPress, accessibilityLabel, variant = 'secondary', icon: Icon, disabled = false, busy = false, full = false, grow = false, small = false }: ButtonProps) {
  const theme = useTheme()
  const colours = palette(variant, theme)
  const inert = disabled || busy
  const height = small ? SMALL_HEIGHT : size.control
  // The button is 44 (36 when small); the hit slop makes the target Android's 48.
  const slop = (size.touch - height) / 2
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, busy }}
      disabled={inert}
      hitSlop={{ top: slop, bottom: slop, left: 2, right: 2 }}
      onPress={onPress}
      style={({ pressed }): StyleProp<ViewStyle> => [
        {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 7,
          height,
          paddingHorizontal: variant === 'quiet' ? 12 : 18,
          borderRadius: height / 2,
          borderWidth: 1,
          borderColor: colours.border,
          backgroundColor: colours.background
        },
        full && { alignSelf: 'stretch' },
        grow && { flex: 1 },
        disabled && { opacity: 0.45 },
        pressed && !inert && { opacity: 0.7 }
      ]}
    >
      {busy ? <ActivityIndicator color={colours.text} /> : Icon ? <Icon size={ICON} color={colours.text} strokeWidth={2} /> : null}
      <Text variant="body" numberOfLines={1} style={{ color: colours.text, fontWeight: '600', fontSize: small ? size.textSm : size.text, flexShrink: 1 }}>{label}</Text>
    </Pressable>
  )
}
