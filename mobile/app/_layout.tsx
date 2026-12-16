import { useCallback } from 'react'
import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { AppProvider } from '../src/store/AppProvider'
import { loadComputer } from '../src/store/computerPreference'
import { clearNotice, useNotice } from '../src/store/notice'
import { loadScope } from '../src/store/scopePreference'
import { loadThemePreference } from '../src/store/themePreference'
import { useTheme } from '../src/theme'
import { Snackbar } from '../src/ui'

// Started as the bundle loads, so the saved theme, list choice and computer are in place by the first screen.
void loadThemePreference()
void loadScope()
void loadComputer()

function Notices() {
  const notice = useNotice()
  const id = notice?.id
  const done = useCallback(() => clearNotice(id), [id])
  return <Snackbar key={id} text={notice?.text ?? null} icon={notice?.icon} action={notice?.action} onDone={done} />
}

export default function RootLayout() {
  const theme = useTheme()
  return (
    <SafeAreaProvider>
      <AppProvider>
        <StatusBar style={theme.dark ? 'light' : 'dark'} />
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.bg } }} />
        <Notices />
      </AppProvider>
    </SafeAreaProvider>
  )
}
