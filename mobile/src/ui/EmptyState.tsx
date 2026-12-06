import type { ReactNode } from 'react'
import { View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export interface EmptyStateProps {
  icon?: LucideIcon
  title: string
  body?: string
  action?: ReactNode
}

const ICON = 32

export function EmptyState({ icon: Icon, title, body, action }: EmptyStateProps) {
  const theme = useTheme()
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: size.gap }}>
      {Icon ? <Icon size={ICON} color={theme.textMuted} strokeWidth={1.75} /> : null}
      <Text variant="heading" style={{ textAlign: 'center' }}>{title}</Text>
      {body ? <Text variant="muted" style={{ textAlign: 'center', maxWidth: 320 }}>{body}</Text> : null}
      {action ? <View style={{ alignSelf: 'stretch', gap: size.gap, marginTop: size.gap }}>{action}</View> : null}
    </View>
  )
}
