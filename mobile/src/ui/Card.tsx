import type { ReactNode } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'
import { size, useTheme } from '../theme'

export interface CardProps {
  children: ReactNode
  tone?: 'plain' | 'raised' | 'attention'
  style?: StyleProp<ViewStyle>
}

export function Card({ children, tone = 'plain', style }: CardProps) {
  const theme = useTheme()
  return (
    <View
      style={[
        {
          marginVertical: 6,
          marginHorizontal: 12,
          paddingVertical: 12,
          paddingHorizontal: 14,
          borderRadius: size.radiusLg,
          borderWidth: 1,
          borderColor: tone === 'attention' ? theme.amber : theme.borderStrong,
          backgroundColor: tone === 'raised' ? theme.bgRaised : theme.bg
        },
        style
      ]}
    >
      {children}
    </View>
  )
}
