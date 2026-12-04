// Computers and settings: each paired computer's connection and this phone's access, with retry, pairing again and removal.
// Removing asks first. The demo computer is turned off here, not removed.
import { Alert, Platform, View } from 'react-native'
import { useRouter } from 'expo-router'
import { ChevronLeft } from 'lucide-react-native'
import { APP_VERSION, type ComputerLink } from '../src/api/connection'
import { useApp, useLinks } from '../src/store/AppProvider'
import { accessName, clock, linkState } from '../src/store/format'
import { size, useTheme } from '../src/theme'
import { AppBar, Button, Card, IconButton, Screen, StatusMark, Text } from '../src/ui'

export default function ComputersScreen() {
  const router = useRouter()
  const theme = useTheme()
  const links = useLinks()
  const { demo, setDemo, removeComputer } = useApp()

  const confirmRemove = (link: ComputerLink) => {
    const name = link.serverName
    const detail = 'This phone forgets it. Remove the phone on the computer too, under Phone.'
    const remove = () => { void removeComputer(link.computer.id) }
    if (Platform.OS === 'web') {
      if (globalThis.confirm(`Remove ${name}?\n\n${detail}`)) remove()
      return
    }
    Alert.alert(`Remove ${name}?`, detail, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: remove }
    ])
  }

  return (
    <Screen scroll>
      <AppBar
        title="Computers"
        large
        left={<IconButton icon={ChevronLeft} label="Back" onPress={() => router.back()} />}
      />

      {links.map((link) => {
        const state = linkState(link)
        const isDemo = link.computer.demo === true
        return (
          <Card key={link.computer.id}>
            <View style={{ gap: size.gap }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap }}>
                <Text variant="heading" numberOfLines={1} accessibilityRole="header" style={{ flex: 1 }}>{link.serverName}</Text>
                <StatusMark state={state.mark} label={state.word} />
              </View>
              {!isDemo ? <Text variant="muted">Address: {link.computer.baseUrl}</Text> : null}
              <Text variant="muted">This phone may: {accessName(link.scopes)}</Text>
              {link.updatedAt ? <Text variant="muted">Last update: {clock(link.updatedAt)}</Text> : null}
              {link.serverVersion && !link.computer.demo ? <Text variant="muted">Foreman {link.serverVersion}</Text> : null}
              {state.line ? (
                <Text
                  variant="muted"
                  style={{ color: state.line.tone === 'error' ? theme.red : state.line.tone === 'warn' ? theme.amber : theme.textMuted, fontWeight: state.line.tone === 'info' ? '400' : '600' }}
                >
                  {state.line.text}
                </Text>
              ) : null}

              <View style={{ gap: size.gap, marginTop: size.gap }}>
                {state.action === 'retry' ? (
                  <Button label="Retry" full onPress={() => link.retry()} />
                ) : null}
                {state.action === 'pair-again' ? (
                  <Button label="Pair again" variant="primary" full onPress={() => router.push('/pair')} />
                ) : null}
                {isDemo ? (
                  <Button label="Turn off demo data" full onPress={() => setDemo(false)} />
                ) : (
                  <Button label="Remove from this phone" variant="danger" full onPress={() => confirmRemove(link)} />
                )}
              </View>
            </View>
          </Card>
        )
      })}

      <View style={{ paddingHorizontal: size.pad, paddingVertical: size.pad, gap: size.gap }}>
        <Button label="Pair a computer" variant="primary" full onPress={() => router.push('/pair')} />
        {demo ? null : <Button label="Try with demo data" full onPress={() => setDemo(true)} />}
        <Text variant="small" style={{ textAlign: 'center', marginTop: size.gap }}>Foreman for iOS and Android · version {APP_VERSION}</Text>
      </View>
    </Screen>
  )
}
