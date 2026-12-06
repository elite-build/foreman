import type { ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export interface ChipProps {
  label: string
  /** An avatar or an icon before the label. */
  leading?: ReactNode
  /** A chevron after the label: tapping it opens a choice. */
  menu?: boolean
  onPress(): void
  accessibilityLabel?: string
}

const HEIGHT = 34

// A token in a row of choices (agent · repository · computer): a soft pill, 48 to tap.
export function Chip({ label, leading, menu = false, onPress, accessibilityLabel }: ChipProps) {
  const theme = useTheme()
  const slop = (size.touch - HEIGHT) / 2
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      hitSlop={{ top: slop, bottom: slop }}
      onPress={onPress}
      style={({ pressed }) => [
        { height: HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 7, paddingLeft: leading ? 6 : 12, paddingRight: menu ? 8 : 12, borderRadius: HEIGHT / 2, backgroundColor: theme.selected },
        pressed && { opacity: 0.7 }
      ]}
    >
      {leading ? <View>{leading}</View> : null}
      <Text variant="body" numberOfLines={1} style={{ fontSize: size.textSm + 0.5, fontWeight: '600', flexShrink: 1 }}>{label}</Text>
      {menu ? <ChevronDown size={14} color={theme.textMuted} strokeWidth={2.2} /> : null}
    </Pressable>
  )
}
