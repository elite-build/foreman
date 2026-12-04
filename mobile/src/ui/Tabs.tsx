import { Pressable, View } from 'react-native'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export interface TabsProps {
  tabs: { value: string; label: string; count?: number }[]
  value: string
  onChange(value: string): void
}

export function Tabs({ tabs, value, onChange }: TabsProps) {
  const theme = useTheme()
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: 'row', paddingHorizontal: size.gap }}>
      {tabs.map((tab) => {
        const selected = tab.value === value
        const colour = selected ? theme.text : theme.textMuted
        return (
          <Pressable
            key={tab.value}
            accessibilityRole="tab"
            accessibilityLabel={tab.count !== undefined ? `${tab.label}, ${tab.count}` : tab.label}
            accessibilityState={{ selected }}
            onPress={() => onChange(tab.value)}
            style={({ pressed }) => [
              {
                minHeight: size.touch,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                paddingHorizontal: 12,
                borderBottomWidth: 2,
                borderBottomColor: selected ? theme.text : 'transparent'
              },
              pressed && { opacity: 0.7 }
            ]}
          >
            <Text variant="body" numberOfLines={1} style={{ color: colour, fontWeight: selected ? '600' : '400' }}>{tab.label}</Text>
            {tab.count !== undefined ? <Text variant="small" style={{ color: colour }}>{tab.count}</Text> : null}
          </Pressable>
        )
      })}
    </View>
  )
}
