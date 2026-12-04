import { Pressable, View } from 'react-native'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export interface SegmentedProps {
  label: string
  options: { value: string; label: string }[]
  value: string
  onChange(value: string): void
}

export function Segmented({ label, options, value, onChange }: SegmentedProps) {
  const theme = useTheme()
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{ flexDirection: 'row', gap: 4, padding: 3, borderRadius: size.radius, backgroundColor: theme.bgRaised }}
    >
      {options.map((option) => {
        const selected = option.value === value
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked: selected }}
            onPress={() => onChange(option.value)}
            style={({ pressed }) => [
              {
                flex: 1,
                minHeight: size.touch,
                alignItems: 'center',
                justifyContent: 'center',
                paddingHorizontal: size.gap,
                borderRadius: size.radius - 2,
                borderWidth: 1,
                borderColor: selected ? theme.selectedBorder : 'transparent',
                backgroundColor: selected ? theme.bg : 'transparent'
              },
              pressed && { opacity: 0.7 }
            ]}
          >
            <Text variant="body" numberOfLines={1} style={{ color: theme.text, fontWeight: selected ? '600' : '400' }}>{option.label}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}
