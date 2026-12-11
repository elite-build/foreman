// Computers from the hub (docs/connect.md): sign in once with GitHub and the computers on that account are listed here, each a
// tap from this phone's list, with no QR code. Opening one is a ticket the hub signs; the computer asks its person to approve
// this phone (unless they turned that off) and hands over this phone's credential, as pairing does.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Linking, Platform, ScrollView, View } from 'react-native'
import { useRouter } from 'expo-router'
import { ArrowLeft } from 'lucide-react-native'
import { beginSignIn, DEFAULT_HUB_URL, HubSignedOut, listComputers, redeem, ticketFor, type DeviceCode, type HubComputer, type HubSession } from '../src/api/hub'
import { originOf } from '../src/api/connection'
import { pairingState, type PairingLink } from '../src/api/pairing'
import { deviceName, useApp, useLinks } from '../src/store/AppProvider'
import { deviceTag, forgetHubSession, loadHubSession, saveHubSession } from '../src/store/hubSession'
import { mono, size, useTheme } from '../src/theme'
import { AppBar, Button, IconButton, Screen, StatusLine, StatusMark, Text } from '../src/ui'

const POLL_MS = 1500

const messageOf = (err: unknown): string => (err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.')
const hostOf = (url: string): string => { try { return new URL(url).host } catch { return url } }
const open = (url: string) => { void Linking.openURL(url).catch(() => undefined) }

/** The pairing shape the app's store takes: the computer's address, nothing else is used after approval. */
const linkTo = (origin: string): PairingLink => ({ baseUrl: origin, token: '', transport: 'private' })

/** The code the computer shows beside its approval request, as pairing shows it: 123456 reads as 123 456. */
const spaced = (code: string) => (code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code)

interface Adding { computer: HubComputer; id?: string; code?: string }

export default function HubScreen() {
  const router = useRouter()
  const theme = useTheme()
  const { addComputer } = useApp()
  const links = useLinks()
  const [session, setSession] = useState<HubSession | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [computers, setComputers] = useState<HubComputer[] | null>(null)
  const [device, setDevice] = useState<DeviceCode | null>(null)
  const [starting, setStarting] = useState(false)
  const [adding, setAdding] = useState<Adding | null>(null)
  const [error, setError] = useState<string | null>(null)
  // A sign-in or an add that the person walked away from stops quietly instead of changing the screen.
  const alive = useRef(true)
  const signInRun = useRef(0)
  useEffect(() => () => { alive.current = false }, [])

  const signedOut = useCallback(async (message: string | null) => {
    await forgetHubSession()
    if (!alive.current) return
    setSession(null)
    setComputers(null)
    setAdding(null)
    setError(message)
  }, [])

  const refresh = useCallback(async (current: HubSession) => {
    try {
      const list = await listComputers(current)
      if (alive.current) { setComputers(list); setError(null) }
    } catch (err) {
      if (err instanceof HubSignedOut) await signedOut(err.message)
      else if (alive.current) setError(messageOf(err))
    }
  }, [signedOut])

  useEffect(() => {
    void loadHubSession().then((saved) => {
      if (!alive.current) return
      setSession(saved)
      setLoaded(true)
      if (saved) void refresh(saved)
    })
  }, [refresh])

  const signIn = async () => {
    const run = ++signInRun.current
    setError(null)
    setStarting(true)
    try {
      const flow = await beginSignIn(DEFAULT_HUB_URL)
      if (!alive.current || run !== signInRun.current) return
      setDevice(flow.device)
      setStarting(false)
      const finished = await flow.finish(() => !alive.current || run !== signInRun.current)
      if (!finished || !alive.current || run !== signInRun.current) return
      await saveHubSession(finished)
      setDevice(null)
      setSession(finished)
      void refresh(finished)
    } catch (err) {
      if (alive.current && run === signInRun.current) { setDevice(null); setError(messageOf(err)) }
    } finally {
      if (alive.current) setStarting(false)
    }
  }

  const cancelSignIn = () => {
    signInRun.current++
    setDevice(null)
    setStarting(false)
  }

  const add = async (computer: HubComputer) => {
    if (!session) return
    setError(null)
    setAdding({ computer })
    try {
      const { origin, ticket } = await ticketFor(session, computer.id, await deviceTag())
      const result = await redeem(origin, ticket, deviceName)
      if (result.state === 'approved') {
        await addComputer(linkTo(origin), result.credential)
        router.replace('/')
        return
      }
      if (!alive.current) return
      setAdding({ computer, id: result.id, code: result.code })
      // The computer's person says yes or no; this waits for it, as pairing does.
      const link = linkTo(origin)
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
        if (!alive.current) return
        const state = await pairingState(link, result.id)
        if (state.state === 'waiting') continue
        if (state.state === 'denied') throw new Error('The computer said no. Nothing was added.')
        await addComputer(link, state.credential)
        router.replace('/')
        return
      }
    } catch (err) {
      if (err instanceof HubSignedOut) await signedOut(err.message)
      else if (alive.current) setError(messageOf(err))
      if (alive.current) setAdding(null)
    }
  }

  const onPhone = (computer: HubComputer) => links.some((l) => !l.computer.demo && originOf(l.computer.baseUrl) === computer.origin)

  return (
    <Screen edges={['top']}>
      <AppBar left={<IconButton icon={ArrowLeft} label="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />} title="Your computers" />
      <ScrollView contentContainerStyle={{ padding: size.pad, paddingTop: 4, gap: 12 }}>
        {error ? (
          <View style={{ marginHorizontal: -8 }}>
            <StatusLine text={error} tone="error" />
          </View>
        ) : null}

        {!loaded ? (
          <ActivityIndicator color={theme.textMuted} />
        ) : session ? (
          <>
            <Text variant="soft">Signed in as {session.login} at {hostOf(session.hubUrl)}. It lasts a day.</Text>
            {computers === null ? <ActivityIndicator color={theme.textMuted} /> : null}
            {computers?.length === 0 ? (
              <Text variant="muted">No computers yet. On a computer, open Foreman → Settings → Connections → Devices → Remote access, and sign in with the same GitHub account.</Text>
            ) : null}
            {computers?.map((computer) => {
              const here = onPhone(computer)
              const working = adding?.computer.id === computer.id
              return (
                <View key={computer.id} style={{ backgroundColor: theme.panel, borderWidth: 1, borderColor: theme.lineStrong, borderRadius: 16, paddingVertical: 14, paddingHorizontal: 14, gap: 10 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap }}>
                    <Text variant="heading" numberOfLines={1} accessibilityRole="header" style={{ flex: 1 }}>{computer.name}</Text>
                    {computer.checksIn ? <StatusMark state={computer.online ? 'ready' : 'offline'} label={computer.online ? 'Online' : 'Offline'} /> : <StatusMark state="idle" label="Not checking in" />}
                  </View>
                  <Text variant="muted">{[computer.platform, hostOf(computer.origin)].filter(Boolean).join(' · ')}</Text>
                  {working && adding?.code ? (
                    <View style={{ gap: size.gap, alignItems: 'center' }}>
                      <Text variant="soft" style={{ textAlign: 'center' }}>Check that {computer.name} shows this code, then approve this phone there.</Text>
                      <Text accessibilityLabel={`Code ${adding.code}`} variant="display" style={{ fontFamily: mono, letterSpacing: 4, textAlign: 'center' }}>{spaced(adding.code)}</Text>
                    </View>
                  ) : null}
                  {here ? (
                    <Text variant="muted">Already on this phone.</Text>
                  ) : (
                    <Button label={working ? (adding?.code ? 'Waiting for approval…' : 'Asking the computer…') : 'Add to this phone'} variant="primary" full busy={working} disabled={adding !== null || !computer.online} onPress={() => void add(computer)} />
                  )}
                  {!here && !computer.online ? <Text variant="small">Turn it on, with Foreman open, to add it.</Text> : null}
                </View>
              )
            })}
            <View style={{ gap: size.gap, marginTop: size.gap }}>
              <Button label="Refresh" full disabled={adding !== null} onPress={() => void refresh(session)} />
              <Button label="Sign out of the hub" variant="quiet" full disabled={adding !== null} onPress={() => void signedOut(null)} />
            </View>
          </>
        ) : device ? (
          <View style={{ gap: size.gap, alignItems: 'center' }}>
            <Text variant="title" style={{ alignSelf: 'stretch' }}>Enter this code on GitHub</Text>
            <Text accessibilityLabel={`Code ${device.code}`} selectable variant="display" style={{ fontFamily: mono, letterSpacing: 3, textAlign: 'center', marginVertical: size.pad }}>{device.code}</Text>
            <Button label="Open github.com/login/device" variant="primary" full onPress={() => open(device.url)} />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap, marginTop: size.gap }}>
              <ActivityIndicator color={theme.textMuted} />
              <Text variant="muted">Waiting for GitHub…</Text>
            </View>
            <Button label="Cancel" variant="quiet" onPress={cancelSignIn} />
          </View>
        ) : (
          <View style={{ gap: size.gap }}>
            <Text variant="title">See every computer in one place</Text>
            <Text variant="soft">Sign in with GitHub once and the computers you have signed in to {hostOf(DEFAULT_HUB_URL)} appear here, with no code to scan. The hub learns each computer’s name, address and when it last checked in. Never your chats, files or keys.</Text>
            <Button label="Sign in with GitHub" variant="primary" full busy={starting} disabled={starting} onPress={() => void signIn()} />
            <Text variant="small">{Platform.OS === 'web' ? '' : 'Scanning a code on the computer still works, and is how to pair over the same Wi-Fi.'}</Text>
          </View>
        )}
      </ScrollView>
    </Screen>
  )
}
