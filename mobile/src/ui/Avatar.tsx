import { View } from 'react-native'
import { Bot, Laptop, Sparkles } from 'lucide-react-native'
import { useTheme } from '../theme'

export interface AvatarProps {
  /** The agent: Claude is round, every other agent a rounded square. */
  agent: string
  size?: 'xs' | 'sm' | 'md'
  /** A small computer on its corner: which computer this conversation is on. */
  computer?: boolean
}

const DIAMETER = { xs: 24, sm: 36, md: 44 } as const
const ICON = { xs: 13, sm: 18, md: 22 } as const

export function Avatar({ agent, size = 'md', computer = false }: AvatarProps) {
  const theme = useTheme()
  const d = DIAMETER[size]
  const round = agent === 'claude'
  const Icon = round ? Sparkles : Bot
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{ width: d, height: d, borderRadius: round ? d / 2 : d * 0.32, backgroundColor: theme.raised, borderWidth: 1, borderColor: theme.lineStrong, alignItems: 'center', justifyContent: 'center' }}
    >
      <Icon size={ICON[size]} color={theme.textSoft} strokeWidth={1.9} />
      {computer && size !== 'xs' ? (
        <View style={{ position: 'absolute', right: -4, bottom: -4, width: 20, height: 20, borderRadius: 10, backgroundColor: theme.bg, borderWidth: 1, borderColor: theme.lineStrong, alignItems: 'center', justifyContent: 'center' }}>
          <Laptop size={11} color={theme.textMuted} strokeWidth={2} />
        </View>
      ) : null}
    </View>
  )
}
