import type { ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { Check, ChevronDown } from 'lucide-react-native'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export interface ChipProps {
  label: string
  /** An avatar or an icon before the label. */
  leading?: ReactNode
  /** A chevron after the label: tapping it opens a choice. */
  menu?: boolean
  /**
   * A chip that turns something on or off (Plan, a label): outlined when off, filled and ticked when on, and a screen
   * reader hears a checkbox with its state. Leave it out for a chip that only opens a choice.
   */
  selected?: boolean
  disabled?: boolean
  onPress(): void
  accessibilityLabel?: string
}

const HEIGHT = 34

// A token in a row of choices (agent · repository · computer): a soft pill, 48 to tap.
export function Chip({ label, leading, menu = false, selected, disabled = false, onPress, accessibilityLabel }: ChipProps) {
  const theme = useTheme()
  const slop = (size.touch - HEIGHT) / 2
  const toggle = selected !== undefined
  const filled = !toggle || selected
  return (
    <Pressable
      accessibilityRole={toggle ? 'checkbox' : 'button'}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={toggle ? { checked: selected, disabled } : { disabled }}
      disabled={disabled}
      hitSlop={{ top: slop, bottom: slop }}
      onPress={onPress}
      style={({ pressed }) => [
        {
          height: HEIGHT,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 7,
          paddingLeft: leading ? 6 : 12,
          paddingRight: menu || (toggle && selected) ? 8 : 12,
          borderRadius: HEIGHT / 2,
          borderWidth: 1,
          borderColor: filled ? theme.selected : theme.lineStrong,
          backgroundColor: filled ? theme.selected : 'transparent'
        },
        disabled && { opacity: 0.45 },
        pressed && !disabled && { opacity: 0.7 }
      ]}
    >
      {leading ? <View>{leading}</View> : null}
      <Text variant="body" numberOfLines={1} style={{ fontSize: size.textSm + 0.5, fontWeight: '600', flexShrink: 1, color: filled ? theme.text : theme.textSoft }}>{label}</Text>
      {toggle && selected ? <Check size={14} color={theme.text} strokeWidth={2.4} /> : null}
      {menu ? <ChevronDown size={14} color={theme.textMuted} strokeWidth={2.2} /> : null}
    </Pressable>
  )
}
