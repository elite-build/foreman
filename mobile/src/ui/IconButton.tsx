import { Pressable, type StyleProp, type ViewStyle } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { size, useTheme } from '../theme'

export interface IconButtonProps {
  icon: LucideIcon
  /** Becomes the accessibility label, so it is required. */
  label: string
  onPress: () => void
  variant?: 'plain' | 'boxed' | 'filled'
  disabled?: boolean
  /** The icon's colour when it isn't the text colour: only the Foreman mark uses this (theme.accent). */
  color?: string
}

const ICON = 22

export function IconButton({ icon: Icon, label, onPress, variant = 'plain', disabled = false, color }: IconButtonProps) {
  const theme = useTheme()
  const filled = variant === 'filled'
  const boxed = variant === 'boxed'
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }): StyleProp<ViewStyle> => [
        {
          width: size.touch,
          height: size.touch,
          borderRadius: size.radiusFull,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: filled ? theme.primary : boxed ? theme.bgRaised : 'transparent',
          borderWidth: boxed ? 1 : 0,
          borderColor: theme.borderStrong
        },
        disabled && { opacity: 0.5 },
        pressed && !disabled && { opacity: 0.7 }
      ]}
    >
      <Icon size={ICON} color={filled ? theme.onPrimary : color ?? theme.text} strokeWidth={2} />
    </Pressable>
  )
}
