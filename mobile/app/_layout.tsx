import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { AppProvider } from '../src/store/AppProvider'
import { useTheme } from '../src/theme'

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
