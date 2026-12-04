import type { ReactNode } from 'react'
import { ScrollView } from 'react-native'
import { SafeAreaView, type Edge } from 'react-native-safe-area-context'
import { useTheme } from '../theme'

export interface ScreenProps {
  children: ReactNode
  scroll?: boolean
  edges?: Edge[]
}

export function Screen({ children, scroll = false, edges }: ScreenProps) {
  const theme = useTheme()
  return (
    <SafeAreaView edges={edges} style={{ flex: 1, backgroundColor: theme.bg }}>
      {scroll ? <ScrollView keyboardShouldPersistTaps="handled">{children}</ScrollView> : children}
    </SafeAreaView>
  )
}
