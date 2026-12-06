// Computers and settings: each paired computer's connection and this phone's access, with retry, pairing again and removal.
// Removing asks first. The demo computer is turned off here, not removed.
import { Alert, Platform, ScrollView, View } from 'react-native'
import { useRouter } from 'expo-router'
import { ArrowLeft } from 'lucide-react-native'
import { APP_VERSION, type ComputerLink } from '../src/api/connection'
import { useApp, useLinks } from '../src/store/AppProvider'
import { accessName, clock, linkState } from '../src/store/format'
import { size, useTheme } from '../src/theme'
import { AppBar, Button, IconButton, Screen, StatusLine, StatusMark, Text } from '../src/ui'

function Detail({ label, value }: { label: string; value: string }) {
  const theme = useTheme()
  return (
    <View style={{ flexDirection: 'row', gap: size.gap }}>
      <Text variant="muted" style={{ width: 96 }}>{label}</Text>
      <Text variant="muted" selectable style={{ flex: 1, color: theme.textSoft }}>{value}</Text>
    </View>
  )
}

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
    <Screen edges={['top']}>
      <AppBar left={<IconButton icon={ArrowLeft} label="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />} title="Computers" />
      <ScrollView contentContainerStyle={{ padding: size.pad, paddingTop: 4, gap: 12 }}>
        {links.map((link) => {
          const state = linkState(link)
          const isDemo = link.computer.demo === true
          return (
            <View key={link.computer.id} style={{ backgroundColor: theme.panel, borderWidth: 1, borderColor: theme.lineStrong, borderRadius: 16, paddingVertical: 14, paddingHorizontal: 14, gap: 10 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap }}>
                <Text variant="heading" numberOfLines={1} accessibilityRole="header" style={{ flex: 1 }}>{link.serverName}</Text>
                <StatusMark state={state.mark} label={state.word} />
              </View>
              <View style={{ gap: 4 }}>
                {!isDemo ? <Detail label="Address" value={link.computer.baseUrl} /> : null}
                <Detail label="This phone may" value={accessName(link.scopes)} />
                {link.updatedAt ? <Detail label="Last update" value={clock(link.updatedAt)} /> : null}
                {link.serverVersion && !isDemo ? <Detail label="Foreman" value={link.serverVersion} /> : null}
              </View>
              {state.line ? (
                <View style={{ marginHorizontal: -2 }}>
                  <StatusLine title={state.line.title} text={state.line.text} tone={state.line.tone} offline={link.status === 'reconnecting'} />
                </View>
              ) : null}
              <View style={{ gap: size.gap }}>
                {state.action === 'retry' ? <Button label="Retry" full onPress={() => link.retry()} /> : null}
                {state.action === 'pair-again' ? <Button label="Pair again" variant="primary" full onPress={() => router.push('/pair')} /> : null}
                {isDemo ? <Button label="Turn off demo data" full onPress={() => setDemo(false)} /> : <Button label="Remove from this phone" variant="danger" full onPress={() => confirmRemove(link)} />}
              </View>
            </View>
          )
        })}

        <View style={{ gap: size.gap, marginTop: size.gap }}>
          <Button label="Pair a computer" variant="primary" full onPress={() => router.push('/pair')} />
          {demo ? null : <Button label="Try with demo data" full onPress={() => setDemo(true)} />}
          <Text variant="small" style={{ textAlign: 'center', marginTop: size.gap }}>Foreman for iOS and Android · version {APP_VERSION}</Text>
        </View>
      </ScrollView>
    </Screen>
  )
}
