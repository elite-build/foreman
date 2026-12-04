import { TextInput, View } from 'react-native'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export interface TextFieldProps {
  label: string
  value: string
  onChangeText(value: string): void
  placeholder?: string
  multiline?: boolean
  /** Hides the label above the field; it stays the accessibility label. */
  hideLabel?: boolean
  autoFocus?: boolean
  onSubmitEditing?(): void
}

export function TextField({ label, value, onChangeText, placeholder, multiline = false, hideLabel = false, autoFocus = false, onSubmitEditing }: TextFieldProps) {
  const theme = useTheme()
  return (
    <View style={{ gap: 6 }}>
      {hideLabel ? null : <Text variant="muted" style={{ color: theme.textSoft, fontWeight: '600' }}>{label}</Text>}
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={theme.textMuted}
        multiline={multiline}
        autoFocus={autoFocus}
        onSubmitEditing={onSubmitEditing}
        textAlignVertical={multiline ? 'top' : 'center'}
        style={{
          minHeight: size.touch,
          paddingHorizontal: 12,
          paddingVertical: 10,
          borderWidth: 1,
          borderColor: theme.borderControl,
          borderRadius: size.radius,
          backgroundColor: theme.bgInput,
          color: theme.text,
          // iOS zooms the page when a field's text is below 16 points.
          fontSize: size.text + 1
        }}
      />
    </View>
  )
}
