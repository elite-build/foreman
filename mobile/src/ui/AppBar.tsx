import type { ReactNode } from 'react'
import { View } from 'react-native'
import { size } from '../theme'
import { Text } from './Text'

export interface AppBarProps {
  title: string
  large?: boolean
  subtitle?: string
  left?: ReactNode
  right?: ReactNode
}

export function AppBar({ title, large = false, subtitle, left, right }: AppBarProps) {
  return (
    <View style={{ paddingHorizontal: size.pad, paddingBottom: size.gap }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: size.touch, gap: size.gap }}>
        {left}
        <View style={{ flex: 1, alignItems: large ? 'flex-start' : 'center' }}>
          {large ? null : <Text variant="heading" accessibilityRole="header" numberOfLines={1}>{title}</Text>}
          {!large && subtitle ? <Text variant="small" numberOfLines={1}>{subtitle}</Text> : null}
        </View>
        {right}
      </View>
      {large ? (
        <>
          <Text variant="display" accessibilityRole="header">{title}</Text>
          {subtitle ? <Text variant="muted">{subtitle}</Text> : null}
        </>
      ) : null}
    </View>
  )
}
