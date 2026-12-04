import { View } from 'react-native'
import { size, useTheme } from '../theme'
import { Text } from './Text'

export type MarkState = 'needs-you' | 'working' | 'done' | 'failed' | 'idle' | 'asleep' | 'offline'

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
          <View style={{ width: 8, height: 8, borderRadius: 1.5, backgroundColor: theme.amber, transform: [{ rotate: '45deg' }] }} />
        </View>
      )
    case 'working':
      return <View style={{ width: SHAPE, height: SHAPE, borderRadius: SHAPE / 2, borderWidth: 2, borderColor: theme.blue, borderRightColor: 'transparent' }} />
    case 'done':
      return <View style={{ width: SHAPE, height: SHAPE, borderRadius: SHAPE / 2, backgroundColor: theme.green }} />
    case 'failed':
      return <View style={{ width: SHAPE, height: SHAPE, borderRadius: 2, backgroundColor: theme.red }} />
    case 'offline':
      return <View style={{ width: SHAPE, height: SHAPE, borderRadius: SHAPE / 2, borderWidth: 1.5, borderColor: theme.red }} />
    case 'idle':
    case 'asleep':
      return <View style={{ width: SHAPE, height: SHAPE, borderRadius: SHAPE / 2, borderWidth: 1.5, borderColor: theme.textMuted }} />
  }
}

export function StatusMark({ state, label, hideWord = false }: StatusMarkProps) {
  const theme = useTheme()
  const word = label ?? WORDS[state]
  const emphasis = state === 'needs-you' || state === 'failed' || state === 'offline'
  return (
    <View accessible accessibilityLabel={word} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Shape state={state} />
      {hideWord ? null : (
        <Text variant="muted" numberOfLines={1} style={{ color: theme.text, fontWeight: emphasis ? '600' : '400', fontSize: size.textSm }}>{word}</Text>
      )}
    </View>
  )
}
