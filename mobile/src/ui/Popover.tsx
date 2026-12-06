import type { ReactNode } from 'react'
import { Modal, Pressable, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useTheme } from '../theme'

export interface PopoverProps {
  visible: boolean
  onClose(): void
  /** Points above the bottom of the screen, to sit above a composer. */
  bottom: number
  children: ReactNode
}

// A small menu at the bottom right, over a transparent scrim: what a long press on Send opens.
export function Popover({ visible, onClose, bottom, children }: PopoverProps) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={StyleSheet.absoluteFill} />
      <View pointerEvents="box-none" style={{ flex: 1, justifyContent: 'flex-end', alignItems: 'flex-end', padding: 12, paddingBottom: bottom + insets.bottom }}>
        <View
          accessibilityViewIsModal
          style={{
            width: 300,
            maxWidth: '100%',
            backgroundColor: theme.sheet,
            borderWidth: 1,
            borderColor: theme.lineStrong,
            borderRadius: 16,
            paddingVertical: 6,
            shadowColor: theme.shadow,
            shadowOpacity: 1,
            shadowRadius: 14,
            shadowOffset: { width: 0, height: 6 },
            elevation: 8
          }}
        >
          {children}
        </View>
      </View>
    </Modal>
  )
}
