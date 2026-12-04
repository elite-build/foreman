import type { ReactNode } from 'react'
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export interface ChipProps {
  label: string
  icon?: LucideIcon
  selected?: boolean
  onPress?: () => void
  trailing?: ReactNode
  accessibilityLabel?: string
}

const ICON = 14
// The pill is 36 high; with the hit slop its target is 44.
const SLOP = 4

export function Chip({ label, icon: Icon, selected = false, onPress, trailing, accessibilityLabel }: ChipProps) {
  const theme = useTheme()
  const pill: StyleProp<ViewStyle> = {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: size.radiusFull,
    borderWidth: 1,
    backgroundColor: selected ? theme.bgSelected : theme.bgRaised,
    borderColor: selected ? theme.selectedBorder : theme.borderStrong
  }
  const body = (
    <>
      {Icon ? <Icon size={ICON} color={theme.textSoft} strokeWidth={2} /> : null}
      <Text variant="soft" numberOfLines={1} style={selected ? { fontWeight: '700', color: theme.text } : undefined}>{label}</Text>
      {trailing}
    </>
  )
  if (!onPress) {
    return (
      <View accessible accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ selected }} style={pill}>
        {body}
      </View>
    )
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected }}
      hitSlop={{ top: SLOP, bottom: SLOP, left: 0, right: 0 }}
      onPress={onPress}
      style={({ pressed }) => [pill, pressed && { opacity: 0.7 }]}
    >
      {body}
    </Pressable>
  )
}
