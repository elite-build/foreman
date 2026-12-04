import { Tabs } from 'expo-router'
import { Inbox, Layers } from 'lucide-react-native'
import { ComputerFilterProvider, useFilteredLinks } from '../../src/store/filter'
import { inbox } from '../../src/store/select'
import { useTheme } from '../../src/theme'

export default function TabsLayout() {
  return (
    <ComputerFilterProvider>
      <TabsNavigator />
    </ComputerFilterProvider>
  )
}

// Inside the provider, so the badge counts the computer the tabs are showing.
function TabsNavigator() {
  const theme = useTheme()
  const links = useFilteredLinks()
  const waiting = inbox(links).length
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.text,
        tabBarInactiveTintColor: theme.textMuted,
        tabBarStyle: { backgroundColor: theme.bgPanel, borderTopColor: theme.border }
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Inbox',
          tabBarAccessibilityLabel: waiting > 0 ? `Inbox, ${waiting} waiting` : 'Inbox',
          tabBarIcon: ({ color, size }) => <Inbox size={size} color={color} strokeWidth={2} />,
          tabBarBadge: waiting > 0 ? waiting : undefined,
          // Amber, like every "needs you" mark in the app, not the platform's red.
          tabBarBadgeStyle: { backgroundColor: theme.amber, color: theme.onPrimary }
        }}
      />
      <Tabs.Screen
        name="workspaces"
        options={{
          title: 'Workspaces',
          tabBarAccessibilityLabel: 'Workspaces',
          tabBarIcon: ({ color, size }) => <Layers size={size} color={color} strokeWidth={2} />
        }}
      />
    </Tabs>
  )
}
