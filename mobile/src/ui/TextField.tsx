import { forwardRef, type ComponentRef } from 'react'
import { TextInput, View } from 'react-native'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export interface TextFieldProps {
  /** Always the accessibility label; shown above a box field unless `hideLabel`. */
  label: string
  value: string
  onChangeText(value: string): void
  placeholder?: string
  multiline?: boolean
  hideLabel?: boolean
  autoFocus?: boolean
  onSubmitEditing?(): void
  /** box: a labelled field in a form. pill: the rounded field of a composer or an answer bar. */
  shape?: 'box' | 'pill'
}

// 16 points inside a field: iOS zooms the page when the text is smaller.
const FIELD_TEXT = 16

export const TextField = forwardRef<ComponentRef<typeof TextInput>, TextFieldProps>(function TextField(
  { label, value, onChangeText, placeholder, multiline = false, hideLabel = false, autoFocus = false, onSubmitEditing, shape = 'box' },
  ref
) {
  const theme = useTheme()
  const pill = shape === 'pill'
  return (
    <View style={{ gap: 6 }}>
      {hideLabel || pill ? null : <Text variant="label" style={{ color: theme.textSoft }}>{label}</Text>}
      <TextInput
        ref={ref}
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={theme.textMuted}
        multiline={multiline}
        autoFocus={autoFocus}
        onSubmitEditing={onSubmitEditing}
        textAlignVertical={multiline && !pill ? 'top' : 'center'}
        style={{
          minHeight: pill ? size.touch - 2 : size.touch,
          maxHeight: pill ? 132 : undefined,
          paddingHorizontal: pill ? 16 : 14,
          paddingVertical: pill ? 11 : 12,
          borderWidth: 1,
          borderColor: theme.control,
          borderRadius: pill ? 24 : size.radius,
          backgroundColor: theme.sheet,
          color: theme.text,
          fontSize: FIELD_TEXT
        }}
      />
    </View>
  )
})
