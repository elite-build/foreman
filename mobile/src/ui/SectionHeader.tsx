import type { ReactNode } from 'react'
import { View } from 'react-native'
import { size } from '../theme'
import { Text } from './Text'

export interface SectionHeaderProps {
  title: string
  count?: number | string
  mark?: ReactNode
}

export function SectionHeader({ title, count, mark }: SectionHeaderProps) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap, paddingTop: 14, paddingBottom: 6, paddingHorizontal: size.pad }}>
      {mark}
      <Text variant="small" accessibilityRole="header" style={{ flex: 1, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5 }}>{title}</Text>
      {count !== undefined ? <Text variant="small">{count}</Text> : null}
    </View>
  )
}
