import { View } from 'react-native'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export interface CodeBlockProps {
  text: string
  maxLines?: number
}

export function CodeBlock({ text, maxLines }: CodeBlockProps) {
  const theme = useTheme()
  return (
    <View style={{ paddingVertical: size.gap, paddingHorizontal: 10, borderWidth: 1, borderColor: theme.border, borderRadius: size.radius, backgroundColor: theme.codeBg }}>
      <Text variant="mono" selectable numberOfLines={maxLines}>{text}</Text>
    </View>
  )
}
