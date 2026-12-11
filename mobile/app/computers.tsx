// Computers and settings: each paired computer's connection and this phone's access, with retry, pairing again and removal,
// and the theme (System, Light or Dark). Removing asks first. The demo computer is turned off here, not removed.
import { useState } from 'react'
import { Alert, Platform, ScrollView, View } from 'react-native'
import { useRouter } from 'expo-router'
import { ArrowLeft, Moon, Smartphone, Sun, type LucideIcon } from 'lucide-react-native'
import { APP_VERSION, type ComputerLink } from '../src/api/connection'
import { useApp, useLinks } from '../src/store/AppProvider'
import { accessName, clock, linkState } from '../src/store/format'
import { setThemePreference, useThemePreference, type ThemePreference } from '../src/store/themePreference'
import { size, useTheme } from '../src/theme'
import { AppBar, Button, Chip, IconButton, Screen, Sheet, SheetRow, StatusLine, StatusMark, Text } from '../src/ui'

const THEMES: { value: ThemePreference; title: string; subtitle: string; icon: LucideIcon }[] = [
  { value: 'system', title: 'System', subtitle: "Follow the phone's light or dark setting", icon: Smartphone },
  { value: 'light', title: 'Light', subtitle: 'Always light', icon: Sun },
  { value: 'dark', title: 'Dark', subtitle: 'Always dark', icon: Moon }
]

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
  const preference = useThemePreference()
  const [picking, setPicking] = useState(false)
  const chosen = THEMES.find((t) => t.value === preference) ?? THEMES[0]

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

        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: size.gap, minHeight: size.touch, marginTop: size.gap }}>
          <Text variant="heading" accessibilityRole="header">Theme</Text>
          <Chip label={chosen.title} menu leading={<chosen.icon size={16} color={theme.textSoft} strokeWidth={2} />} accessibilityLabel={`Theme: ${chosen.title}. Change`} onPress={() => setPicking(true)} />
        </View>

        <View style={{ gap: size.gap, marginTop: size.gap }}>
          <Button label="Pair a computer" variant="primary" full onPress={() => router.push('/pair')} />
          <Button label="Add from your GitHub account" full onPress={() => router.push('/hub')} />
          {demo ? null : <Button label="Try with demo data" full onPress={() => setDemo(true)} />}
          <Text variant="small" style={{ textAlign: 'center', marginTop: size.gap }}>Foreman for iOS and Android · version {APP_VERSION}</Text>
        </View>
      </ScrollView>
      <Sheet visible={picking} onClose={() => setPicking(false)} title="Theme">
        {THEMES.map((t) => (
          <SheetRow key={t.value} icon={t.icon} title={t.title} subtitle={t.subtitle} selected={t.value === preference} onPress={() => { void setThemePreference(t.value); setPicking(false) }} />
        ))}
      </Sheet>
    </Screen>
  )
}
