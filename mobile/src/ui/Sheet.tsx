import type { ReactNode } from 'react'
import { Modal, Pressable, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export interface SheetProps {
  visible: boolean
  onClose(): void
  title: string
  children: ReactNode
}

const GRAB_WIDTH = 36
const GRAB_HEIGHT = 5

export function Sheet({ visible, onClose, title, children }: SheetProps) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <Modal transparent visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={[StyleSheet.absoluteFill, { backgroundColor: theme.backdrop }]} />
        <View
          accessibilityViewIsModal
          style={{
            backgroundColor: theme.bg,
            borderTopLeftRadius: 22,
            borderTopRightRadius: 22,
            paddingTop: size.gap,
            paddingHorizontal: size.pad,
            paddingBottom: insets.bottom + size.pad
          }}
        >
          <View style={{ alignSelf: 'center', width: GRAB_WIDTH, height: GRAB_HEIGHT, borderRadius: GRAB_HEIGHT, backgroundColor: theme.borderControl, marginBottom: 12 }} />
          <Text variant="heading" accessibilityRole="header">{title}</Text>
          <View style={{ marginTop: 12, gap: size.gap }}>{children}</View>
        </View>
      </View>
    </Modal>
  )
}
