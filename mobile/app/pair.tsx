// Pair a computer (docs/server.md §3): scan or paste the link from Foreman's QR code, the computer shows the same six-digit
// code, its person approves, and this phone is handed its credential once. Then the phone is saved and connects.
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Platform, View } from 'react-native'
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera'
import { useRouter } from 'expo-router'
import { ChevronLeft } from 'lucide-react-native'
import { parsePairingLink, pairingState, startPairing, type PairingLink, type PairingRequest } from '../src/api/pairing'
import { deviceName, useApp } from '../src/store/AppProvider'
import { mono, size, useTheme } from '../src/theme'
import { AppBar, Button, IconButton, Screen, StatusLine, Text, TextField } from '../src/ui'

const POLL_MS = 1500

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

export default function PairScreen() {
  const router = useRouter()
  const theme = useTheme()
  const { addComputer } = useApp()
  const [permission, requestPermission] = useCameraPermissions()
  const [input, setInput] = useState('')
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

  return (
    <Screen scroll>
      <AppBar
        title="Pair a computer"
        left={<IconButton icon={ChevronLeft} label="Back" onPress={() => router.back()} />}
      />
      {failure ? (
        <StatusLine
          text={failure.text}
          tone="error"
          action={failure.label ? { label: failure.label, onPress: reset } : undefined}
        />
      ) : null}

      <View style={{ paddingHorizontal: size.pad, paddingBottom: size.pad, gap: size.pad }}>
        {pending ? (
          denied ? (
            <View style={{ gap: size.gap }}>
              <Text variant="heading">The computer said no.</Text>
              <Text variant="muted">Nothing was paired. Start again to show a new code.</Text>
              <Button label="Start again" variant="primary" full onPress={reset} />
            </View>
          ) : (
            <View style={{ gap: size.gap, alignItems: 'center' }}>
              <Text variant="heading" style={{ alignSelf: 'stretch' }}>Check the code</Text>
              <Text
                accessibilityLabel={`Pairing code ${pending.request.code}`}
                variant="display"
                style={{ fontFamily: mono, letterSpacing: 4, textAlign: 'center', marginVertical: size.pad }}
              >
                {spaced(pending.request.code)}
              </Text>
              <Text variant="muted" style={{ textAlign: 'center' }}>
                Check that your computer shows the same code, then approve this phone there.
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap, marginTop: size.gap }}>
                <ActivityIndicator color={theme.textMuted} />
                <Text variant="muted">Waiting for approval…</Text>
              </View>
            </View>
          )
        ) : (
          <>
            <View style={{ gap: size.gap }}>
              <Text variant="heading">Scan</Text>
              <Text variant="muted">
                On your computer, open Foreman, choose the device chip at the top of the sidebar, then Phone, and show the QR code. Same Wi-Fi works at home; Tailscale works anywhere.
              </Text>
            </View>

            {busy ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap }}>
                <ActivityIndicator color={theme.textMuted} />
                <Text variant="muted">Asking the computer…</Text>
              </View>
            ) : null}

            {!busy && cameraOn && permission?.granted ? (
              <CameraView
                style={{ height: 320, borderRadius: size.radiusLg, overflow: 'hidden' }}
                facing="back"
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onBarcodeScanned={onScanned}
              />
            ) : null}
            {!busy && cameraOn && permission && !permission.granted && permission.status === 'undetermined' ? (
              <View style={{ gap: size.gap }}>
                <Button label="Allow the camera" variant="primary" full onPress={() => void requestPermission()} />
                <Text variant="muted">Foreman uses the camera only to scan the pairing code.</Text>
              </View>
            ) : null}
            {!busy && cameraOn && permission && !permission.granted && permission.status !== 'undetermined' ? (
              <Text variant="muted">Camera access is off. Paste the link instead, or allow the camera in Settings.</Text>
            ) : null}

            <View style={{ gap: size.gap }}>
              <Text variant="muted" style={{ fontWeight: '600', color: theme.textSoft }}>Paste the link instead</Text>
              <TextField
                label="Pairing link"
                value={input}
                onChangeText={setInput}
                placeholder="https://…?pair=…"
                onSubmitEditing={() => void begin(input)}
              />
              <Button
                label="Continue"
                full
                disabled={!input.trim() || busy}
                busy={busy}
                onPress={() => void begin(input)}
              />
            </View>
          </>
        )}
      </View>
    </Screen>
  )
}
