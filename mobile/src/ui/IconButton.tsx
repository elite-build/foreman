import { Pressable, type AccessibilityActionEvent, type AccessibilityActionInfo, type StyleProp, type ViewStyle } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { size, useTheme } from '../theme'

export interface IconButtonProps {
  icon: LucideIcon
  /** Becomes the accessibility label, so it is required. */
  label: string
  onPress: () => void
  /** plain: the icon alone. tonal: a soft round fill. outline: a round outline. filled: the one filled action (Send). */
  variant?: 'plain' | 'tonal' | 'outline' | 'filled'
  disabled?: boolean
  /** The icon's colour when it sits on something that is not the screen (the camera). */
  color?: string
  onLongPress?: () => void
  /** What a screen reader offers besides a tap, for what a long press does. */
  accessibilityActions?: AccessibilityActionInfo[]
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void
}

const ICON = 22

export function IconButton({ icon: Icon, label, onPress, variant = 'plain', disabled = false, color, onLongPress, accessibilityActions, onAccessibilityAction }: IconButtonProps) {
  const theme = useTheme()
  const filled = variant === 'filled'
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={onAccessibilityAction}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }): StyleProp<ViewStyle> => [
        {
          width: size.touch,
          height: size.touch,
          borderRadius: size.radiusFull,
          alignItems: 'center',
          justifyContent: 'center',
          borderWidth: variant === 'outline' ? 1 : 0,
          borderColor: theme.control,
          backgroundColor: filled ? theme.primary : variant === 'tonal' ? theme.selected : 'transparent'
        },
        disabled && { opacity: 0.45 },
        pressed && !disabled && { opacity: 0.7 }
      ]}
    >
      <Icon size={ICON} color={filled ? theme.onPrimary : color ?? theme.textSoft} strokeWidth={2} />
    </Pressable>
  )
}
