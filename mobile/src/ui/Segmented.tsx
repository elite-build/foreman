import { Pressable, View } from 'react-native'
import { Check } from 'lucide-react-native'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export interface SegmentedProps<T extends string> {
  /** What the choice is, for a screen reader (Effort). */
  label: string
  options: { value: T; label: string }[]
  value: T | null
  onChange(value: T): void
  disabled?: boolean
}

const HEIGHT = 40

// One of a few, side by side (effort: Low · Medium · High). The chosen one is filled and ticked, so it isn't colour alone.
export function Segmented<T extends string>({ label, options, value, onChange, disabled = false }: SegmentedProps<T>) {
  const theme = useTheme()
  const slop = (size.touch - HEIGHT) / 2
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', borderWidth: 1, borderColor: theme.control, borderRadius: HEIGHT / 2, overflow: 'hidden', opacity: disabled ? 0.45 : 1 }}>
      {options.map((option, i) => {
        const on = option.value === value
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked: on, disabled }}
            disabled={disabled}
            hitSlop={{ top: slop, bottom: slop }}
            onPress={() => onChange(option.value)}
            style={({ pressed }) => [
              { flex: 1, height: HEIGHT, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, paddingHorizontal: 4, backgroundColor: on ? theme.selected : 'transparent', borderLeftWidth: i === 0 ? 0 : 1, borderLeftColor: theme.control },
              pressed && !disabled && { opacity: 0.7 }
            ]}
          >
            {on ? <Check size={14} color={theme.text} strokeWidth={2.4} /> : null}
            <Text variant="body" numberOfLines={1} style={{ fontSize: size.textSm, fontWeight: '600', color: on ? theme.text : theme.textSoft, flexShrink: 1 }}>{option.label}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}
