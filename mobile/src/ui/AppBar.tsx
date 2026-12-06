import type { ReactNode } from 'react'
import { View } from 'react-native'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export interface AppBarProps {
  /** A plain title. Pass `children` instead when the bar's middle is more than a title (a conversation's name and state). */
  title?: string
  left?: ReactNode
  right?: ReactNode
  children?: ReactNode
  /** The bottom edge, for a bar that sits on a list. */
  divider?: boolean
}

const HEIGHT = 60

// A top app bar: 60 high, a back or close button on the left (48 wide), actions on the right. No large titles, no centred titles.
export function AppBar({ title, left, right, children, divider = false }: AppBarProps) {
  const theme = useTheme()
  return (
    <View
      style={{
        height: HEIGHT,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingLeft: left ? 4 : size.pad,
        paddingRight: 4,
        borderBottomWidth: divider ? 1 : 0,
        borderBottomColor: theme.line
      }}
    >
      {left}
      <View style={{ flex: 1, minWidth: 0, paddingLeft: left ? 4 : 0 }}>
        {children ?? <Text variant="title" numberOfLines={1} accessibilityRole="header">{title}</Text>}
      </View>
      {right}
    </View>
  )
}
