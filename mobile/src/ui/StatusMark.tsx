import { View } from 'react-native'
import { X } from 'lucide-react-native'
import { size, useTheme } from '../theme'
import { Text } from './Text'

// Shape + colour + a word: state is never colour alone.
export type MarkState = 'needs-you' | 'working' | 'ready' | 'done' | 'failed' | 'idle' | 'asleep' | 'offline'

export interface StatusMarkProps {
  state: MarkState
  /** Replaces the default word. */
  label?: string
  /** Shows the shape and colour only; the word stays in the accessibility label. */
  hideWord?: boolean
}

const WORDS: Record<MarkState, string> = {
  'needs-you': 'Needs you',
  working: 'Working',
  ready: 'Ready to review',
  done: 'Done',
  failed: 'Failed',
  idle: 'Idle',
  asleep: 'Asleep',
  offline: 'Offline'
}

const SHAPE = 12

function Shape({ state }: { state: MarkState }) {
  const theme = useTheme()
  const box = { width: SHAPE, height: SHAPE, alignItems: 'center', justifyContent: 'center' } as const
  switch (state) {
    case 'needs-you':
      return (
        <View style={box}>
          <View style={{ width: 9, height: 9, borderRadius: 1.5, backgroundColor: theme.markWarn, transform: [{ rotate: '45deg' }] }} />
        </View>
      )
    case 'working':
      return <View style={{ width: SHAPE, height: SHAPE, borderRadius: SHAPE / 2, borderWidth: 2, borderColor: theme.markInfo, borderRightColor: 'transparent' }} />
    case 'ready':
      return (
        <View style={box}>
          <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: theme.markOk }} />
        </View>
      )
    case 'done':
      return (
        <View style={box}>
          <View style={{ width: 9, height: 9, borderRadius: 2, backgroundColor: theme.control }} />
        </View>
      )
    case 'failed':
      return <View style={box}><X size={SHAPE} color={theme.red} strokeWidth={3} /></View>
    case 'offline':
      return <View style={{ width: SHAPE - 2, height: SHAPE - 2, margin: 1, borderRadius: SHAPE / 2, borderWidth: 1.5, borderColor: theme.red }} />
    case 'idle':
    case 'asleep':
      return <View style={{ width: SHAPE - 2, height: SHAPE - 2, margin: 1, borderRadius: SHAPE / 2, borderWidth: 1.5, borderColor: theme.control }} />
  }
}

export function StatusMark({ state, label, hideWord = false }: StatusMarkProps) {
  const theme = useTheme()
  const word = label ?? WORDS[state]
  const colour = state === 'needs-you' ? theme.amber : state === 'working' ? theme.blue : state === 'ready' ? theme.green : state === 'failed' || state === 'offline' ? theme.red : theme.textMuted
  const strong = state !== 'done' && state !== 'idle' && state !== 'asleep'
  return (
    <View accessible accessibilityLabel={word} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Shape state={state} />
      {hideWord ? null : (
        <Text variant="muted" numberOfLines={1} style={{ color: colour, fontWeight: strong ? '600' : '400', fontSize: size.textSm }}>{word}</Text>
      )}
    </View>
  )
}
