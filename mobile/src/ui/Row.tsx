import type { ReactNode } from 'react'
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export interface RowProps {
  title: string
  subtitle?: string
  meta?: string
  leading?: ReactNode
  trailing?: ReactNode
  footer?: ReactNode
  onPress?: () => void
  chevron?: boolean
  accessibilityLabel?: string
  /** The first row in a list has no divider above it. */
  first?: boolean
}

const GAP = 12
const CHEVRON = 18

export function Row({ title, subtitle, meta, leading, trailing, footer, onPress, chevron = false, accessibilityLabel, first = false }: RowProps) {
  const theme = useTheme()
  const base: StyleProp<ViewStyle> = {
    flexDirection: 'row',
    alignItems: 'center',
    gap: GAP,
    minHeight: size.touch,
    paddingVertical: 12,
    paddingHorizontal: size.pad,
    borderTopWidth: first ? 0 : 1,
    borderTopColor: theme.border
  }
  const content = (
    <>
      {leading}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap }}>
          <Text variant="body" numberOfLines={1} style={{ flex: 1, fontWeight: '600' }}>{title}</Text>
          {meta ? <Text variant="small">{meta}</Text> : null}
        </View>
        {subtitle ? <Text variant="muted" numberOfLines={2}>{subtitle}</Text> : null}
        {footer}
      </View>
      {trailing}
      {chevron ? <ChevronRight size={CHEVRON} color={theme.textMuted} strokeWidth={2} /> : null}
    </>
  )
  if (!onPress) return <View style={base}>{content}</View>
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? [title, meta, subtitle].filter(Boolean).join('. ')}
      onPress={onPress}
      style={({ pressed }) => [base, pressed && { backgroundColor: theme.bgHover }]}
    >
      {content}
    </Pressable>
  )
}
