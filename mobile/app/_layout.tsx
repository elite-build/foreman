import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { AppProvider } from '../src/store/AppProvider'
import { loadThemePreference } from '../src/store/themePreference'
import { useTheme } from '../src/theme'

// Started as the bundle loads, so the saved theme is in place by the first screen.
void loadThemePreference()

export default function RootLayout() {
  const theme = useTheme()
  return (
    <SafeAreaProvider>
      <AppProvider>
        <StatusBar style={theme.dark ? 'light' : 'dark'} />
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.bg } }} />
      </AppProvider>
    </SafeAreaProvider>
  )
}
