// Pair a computer (docs/server.md §3): scan or paste the link from Foreman's QR code, the computer shows the same six-digit
// code, its person approves, and this phone is handed its credential once. Then the phone is saved and connects.
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Platform, View } from 'react-native'
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera'
import { useRouter } from 'expo-router'
import { Check, ChevronRight, X } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { parsePairingLink, pairingState, startPairing, type PairingLink, type PairingRequest } from '../src/api/pairing'
import { deviceName, useApp } from '../src/store/AppProvider'
import { mono, size, useTheme } from '../src/theme'
import { Button, IconButton, Screen, Sheet, StatusLine, Text, TextField } from '../src/ui'

const POLL_MS = 1500
// The camera's surround is black whatever the theme: it is the viewfinder, not Foreman.
const VIEWFINDER = '#0d0c0b'
const ON_VIEWFINDER = '#f2eeea'
const FRAME = 220
const CORNER = 40

interface Pending {
  link: PairingLink
  request: PairingRequest
}

interface Failure {
  text: string
  /** Puts a button on the line that starts again. */
  label?: string
}

function messageOf(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.'
}

// 123456 reads as 123 456.
function spaced(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code
}

const CAN = ['Answer agents', 'Watch, steer, stop', 'Read changes', 'Start new chats']

function Corners() {
  const edge = { position: 'absolute', width: CORNER, height: CORNER, borderColor: ON_VIEWFINDER, borderWidth: 0 } as const
  return (
    <View style={{ width: FRAME, height: FRAME, alignSelf: 'center' }} importantForAccessibility="no-hide-descendants">
      <View style={{ ...edge, top: 0, left: 0, borderTopWidth: 3, borderLeftWidth: 3, borderTopLeftRadius: 10 }} />
      <View style={{ ...edge, top: 0, right: 0, borderTopWidth: 3, borderRightWidth: 3, borderTopRightRadius: 10 }} />
      <View style={{ ...edge, bottom: 0, left: 0, borderBottomWidth: 3, borderLeftWidth: 3, borderBottomLeftRadius: 10 }} />
      <View style={{ ...edge, bottom: 0, right: 0, borderBottomWidth: 3, borderRightWidth: 3, borderBottomRightRadius: 10 }} />
    </View>
  )
}

function Step({ n, label, on }: { n: number; label: string; on: boolean }) {
  const theme = useTheme()
  return (
    <View style={{ flex: 1, gap: 6 }}>
      <View style={{ height: 4, borderRadius: 2, backgroundColor: on ? theme.text : theme.lineStrong }} />
      <Text variant="small" style={{ fontWeight: '600', color: on ? theme.text : theme.textMuted }}>{n} · {label}</Text>
    </View>
  )
}

export default function PairScreen() {
  const router = useRouter()
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const { addComputer } = useApp()
  const [permission, requestPermission] = useCameraPermissions()
  const [input, setInput] = useState('')
  const [pasting, setPasting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Pending | null>(null)
  const [denied, setDenied] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  // Set synchronously so a camera that keeps reading the same code starts only one pairing.
  const locked = useRef(false)

  const reset = () => {
    locked.current = false
    setPending(null)
    setDenied(false)
    setBusy(false)
    setFailure(null)
    setInput('')
  }

  const begin = async (text: string) => {
    if (locked.current) return
    const link = parsePairingLink(text)
    if (!link) {
      setFailure({ text: "That isn't a Foreman pairing code." })
      return
    }
    locked.current = true
    setFailure(null)
    setPasting(false)
    setBusy(true)
    try {
      const request = await startPairing(link, deviceName)
      setPending({ link, request })
    } catch (err) {
      locked.current = false
      setFailure({ text: messageOf(err), label: 'Try again' })
    } finally {
      setBusy(false)
    }
  }

  const onScanned = (result: BarcodeScanningResult) => {
    void begin(result.data)
  }

  // Waiting for the computer's answer. Stops on approval, denial, an expired request, or leaving the screen.
  useEffect(() => {
    if (!pending || denied) return
    let active = true
    let inFlight = false
    const timer = setInterval(async () => {
      if (inFlight) return
      inFlight = true
      try {
        const state = await pairingState(pending.link, pending.request.id)
        if (!active || state.state === 'waiting') return
        clearInterval(timer)
        if (state.state === 'denied') {
          setDenied(true)
          return
        }
        await addComputer(pending.link, state.credential)
        router.replace('/')
      } catch (err) {
        if (!active) return
        clearInterval(timer)
        locked.current = false
        setPending(null)
        setFailure({ text: messageOf(err), label: 'Start again' })
      } finally {
        inFlight = false
      }
    }, POLL_MS)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [pending, denied, addComputer, router])

  const cameraOn = Platform.OS !== 'web'
  const scanning = !pending && !busy
  const step = pending ? 2 : 1

  return (
    <Screen edges={[]}>
      <View style={{ height: 356 + insets.top, backgroundColor: VIEWFINDER }}>
        {scanning && cameraOn && permission?.granted ? (
          <CameraView style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={onScanned} />
        ) : null}
        <View style={{ paddingTop: insets.top, flexDirection: 'row', alignItems: 'center', height: 60 + insets.top, paddingLeft: 4 }}>
          <IconButton icon={X} label="Close" color={ON_VIEWFINDER} onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
          <Text variant="heading" accessibilityRole="header" style={{ color: ON_VIEWFINDER, marginLeft: 4 }}>Pair a computer</Text>
        </View>
        <View style={{ flex: 1, justifyContent: 'center' }}>
          <Corners />
        </View>
        <Text variant="muted" style={{ color: ON_VIEWFINDER, textAlign: 'center', paddingBottom: 38 }}>
          {pending ? 'Waiting for the computer…' : busy ? 'Asking the computer…' : 'Point at the code on your computer’s screen'}
        </Text>
      </View>

      <View style={{ flex: 1, marginTop: -24, backgroundColor: theme.sheet, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingTop: 18, paddingHorizontal: 20, paddingBottom: Math.max(insets.bottom, 16) }}>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          <Step n={1} label="Scan" on={step === 1} />
          <Step n={2} label="Allow on the computer" on={step === 2} />
          <Step n={3} label="Done" on={false} />
        </View>

        {failure ? (
          <View style={{ marginHorizontal: -8, marginTop: 12 }}>
            <StatusLine text={failure.text} tone="error" action={failure.label ? { label: failure.label, onPress: reset } : undefined} />
          </View>
        ) : null}

        {pending ? (
          denied ? (
            <View style={{ gap: size.gap, marginTop: 16 }}>
              <Text variant="title">The computer said no.</Text>
              <Text variant="soft">Nothing was paired. Start again to show a new code.</Text>
              <Button label="Start again" variant="primary" full onPress={reset} />
            </View>
          ) : (
            <View style={{ gap: size.gap, marginTop: 16, alignItems: 'center' }}>
              <Text variant="title" style={{ alignSelf: 'stretch' }}>Check the code</Text>
              <Text accessibilityLabel={`Pairing code ${pending.request.code}`} variant="display" style={{ fontFamily: mono, letterSpacing: 4, textAlign: 'center', marginVertical: size.pad }}>
                {spaced(pending.request.code)}
              </Text>
              <Text variant="soft" style={{ textAlign: 'center' }}>Check that your computer shows the same code, then approve this phone there.</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap, marginTop: size.gap }}>
                <ActivityIndicator color={theme.textMuted} />
                <Text variant="muted">Waiting for approval…</Text>
              </View>
            </View>
          )
        ) : (
          <>
            <Text variant="title" style={{ marginTop: 16 }}>Open Foreman on the computer</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 10, marginBottom: 14 }}>
              {['Foreman', 'device chip', 'Phone'].map((part, i) => (
                <View key={part} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  {i > 0 ? <ChevronRight size={12} color={theme.textMuted} strokeWidth={2.2} /> : null}
                  <View style={{ paddingVertical: 4, paddingHorizontal: 10, borderWidth: 1, borderColor: theme.lineStrong, borderRadius: 8, backgroundColor: theme.panel }}>
                    <Text variant="muted" style={{ color: theme.text, fontWeight: '600' }}>{part}</Text>
                  </View>
                </View>
              ))}
            </View>
            <Text variant="soft" style={{ marginBottom: 10 }}>Then you'll be able to, on that computer:</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 8 }}>
              {CAN.map((item) => (
                <View key={item} style={{ width: '50%', flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Check size={15} color={theme.green} strokeWidth={2.4} />
                  <Text variant="muted" style={{ color: theme.textSoft }}>{item}</Text>
                </View>
              ))}
            </View>

            {cameraOn && permission && !permission.granted && permission.status === 'undetermined' ? (
              <View style={{ gap: size.gap, marginTop: 16 }}>
                <Button label="Allow the camera" variant="primary" full onPress={() => void requestPermission()} />
                <Text variant="muted">Foreman uses the camera only to scan the pairing code.</Text>
              </View>
            ) : null}
            {cameraOn && permission && !permission.granted && permission.status !== 'undetermined' ? (
              <Text variant="muted" style={{ marginTop: 16 }}>Camera access is off. Paste the link instead, or allow the camera in Settings.</Text>
            ) : null}

            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 'auto' }}>
              <Text variant="small" style={{ flex: 1 }}>Same Wi-Fi, or anywhere over Tailscale</Text>
              <Button label="Paste a link" variant="quiet" small onPress={() => setPasting(true)} />
            </View>
          </>
        )}
      </View>

      <Sheet visible={pasting} onClose={() => setPasting(false)} title="Paste the pairing link">
        <View style={{ paddingHorizontal: 24, paddingBottom: 8, gap: size.gap }}>
          <TextField label="Pairing link" value={input} onChangeText={setInput} placeholder="https://…#pair=…" onSubmitEditing={() => void begin(input)} autoFocus />
          <Button label="Continue" variant="primary" full disabled={!input.trim() || busy} busy={busy} onPress={() => void begin(input)} />
        </View>
      </Sheet>
    </Screen>
  )
}
