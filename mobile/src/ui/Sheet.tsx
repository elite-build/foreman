import type { ReactNode } from 'react'
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native'
import { Check, type LucideIcon } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export interface SheetProps {
  visible: boolean
  onClose(): void
  title: string
  /** A line above the title: what the sheet is about (the command, the workspace). */
  kicker?: string
  children: ReactNode
}

const GRAB_WIDTH = 32
const GRAB_HEIGHT = 4

// A modal bottom sheet: rounded top, a grab handle, a scrim that closes it. A field in it stays above the keyboard, and a
// sheet taller than the screen scrolls.
export function Sheet({ visible, onClose, title, kicker, children }: SheetProps) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  return (
    <Modal transparent visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView style={{ flex: 1, justifyContent: 'flex-end' }} behavior="padding">
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={[StyleSheet.absoluteFill, { backgroundColor: theme.backdrop }]} />
        <View
          accessibilityViewIsModal
          style={{
            maxHeight: '88%',
            backgroundColor: theme.sheet,
            borderTopLeftRadius: 28,
            borderTopRightRadius: 28,
            paddingTop: 10,
            paddingBottom: insets.bottom + 12
          }}
        >
          <View style={{ alignSelf: 'center', width: GRAB_WIDTH, height: GRAB_HEIGHT, borderRadius: GRAB_HEIGHT, backgroundColor: theme.control, opacity: 0.6, marginBottom: 12 }} />
          {kicker ? <Text variant="muted" numberOfLines={1} style={{ paddingHorizontal: 24 }}>{kicker}</Text> : null}
          <Text variant="title" accessibilityRole="header" style={{ paddingHorizontal: 24, marginTop: 2, marginBottom: 6 }}>{title}</Text>
          <ScrollView bounces={false} keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }}>{children}</ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

export interface SheetRowProps {
  icon?: LucideIcon
  title: string
  /** Why you'd choose it, one line or two. */
  subtitle?: string
  selected?: boolean
  onPress(): void
  accessibilityLabel?: string
  disabled?: boolean
}

// A row in a sheet: an icon, what it does, and why. 56 high at least, divided from the next.
export function SheetRow({ icon: Icon, title, subtitle, selected = false, onPress, accessibilityLabel, disabled = false }: SheetRowProps) {
  const theme = useTheme()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? [title, subtitle, selected ? 'selected' : undefined].filter(Boolean).join('. ')}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        {
          minHeight: size.touch + 12,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 16,
          paddingHorizontal: 24,
          paddingVertical: 8,
          borderTopWidth: 1,
          borderTopColor: theme.line,
          backgroundColor: selected ? theme.selected : 'transparent'
        },
        disabled && { opacity: 0.45 },
        pressed && !disabled && { opacity: 0.7 }
      ]}
    >
      {Icon ? <Icon size={22} color={theme.textSoft} strokeWidth={1.9} /> : null}
      <View style={{ flex: 1, gap: 1 }}>
        <Text variant="body" style={{ fontWeight: '600' }}>{title}</Text>
        {subtitle ? <Text variant="small" style={{ lineHeight: 17 }}>{subtitle}</Text> : null}
      </View>
      {selected ? <Check size={20} color={theme.text} strokeWidth={2.2} /> : null}
    </Pressable>
  )
}

export interface SheetSwitchProps {
  icon?: LucideIcon
  title: string
  subtitle?: string
  value: boolean
  onChange(value: boolean): void
  disabled?: boolean
}

// A row that turns something on or off: the whole row toggles, and a screen reader hears a switch with its state.
export function SheetSwitch({ icon: Icon, title, subtitle, value, onChange, disabled = false }: SheetSwitchProps) {
  const theme = useTheme()
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={[title, subtitle].filter(Boolean).join('. ')}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => onChange(!value)}
      style={({ pressed }) => [
        { minHeight: size.touch + 12, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 24, paddingVertical: 8, borderTopWidth: 1, borderTopColor: theme.line },
        disabled && { opacity: 0.45 },
        pressed && !disabled && { opacity: 0.7 }
      ]}
    >
      {Icon ? <Icon size={22} color={theme.textSoft} strokeWidth={1.9} /> : null}
      <View style={{ flex: 1, gap: 1 }}>
        <Text variant="body" style={{ fontWeight: '600' }}>{title}</Text>
        {subtitle ? <Text variant="small" style={{ lineHeight: 17 }}>{subtitle}</Text> : null}
      </View>
      {/* The row is the control; the switch only shows its state. */}
      <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Switch value={value} disabled={disabled} trackColor={{ false: theme.lineStrong, true: theme.primary }} thumbColor={value ? theme.onPrimary : theme.control} ios_backgroundColor={theme.lineStrong} />
      </View>
    </Pressable>
  )
}
