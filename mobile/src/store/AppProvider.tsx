// Every computer this phone is paired with, each a live link, plus the built-in demo computer when it's on. Screens read
// them with useLinks() / useLink(id) and re-render on any change to any of them.
import * as Device from 'expo-device'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AppState, Platform } from 'react-native'
import { LiveLink, type Computer, type ComputerLink } from '../api/connection'
import type { PairingLink } from '../api/pairing'
import { DemoLink } from '../demo/demoLink'
import { setComputer } from './computerPreference'
import { loadComputers, removeComputer as forget, saveComputer } from './computers'

interface AppValue {
  ready: boolean
  links: ComputerLink[]
  demo: boolean
  setDemo(on: boolean): void
  /** Saves a computer just paired, connects to it and shows it (with more than one paired). Returns its id. */
  addComputer(link: PairingLink, credential: string): Promise<string>
  /** Forgets a computer on this phone (the computer still lists this phone until it's removed there too). */
  removeComputer(id: string): Promise<void>
}

const AppContext = createContext<AppValue | null>(null)

export const deviceName = (Device.deviceName ?? Device.modelName ?? 'Phone').slice(0, 50)

function hostName(baseUrl: string): string {
  const host = new URL(baseUrl).hostname
  return host.split('.')[0] || host
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false)
  const [links, setLinks] = useState<ComputerLink[]>([])
  // The web build exists only for screenshots, so it starts on the demo computer.
  const [demo, setDemoState] = useState(Platform.OS === 'web')
  const demoLink = useRef<DemoLink | null>(Platform.OS === 'web' ? new DemoLink() : null)

  const connect = useCallback((computer: Computer): ComputerLink => {
    const link = new LiveLink(computer, deviceName, (name) => { void saveComputer({ ...computer, name }) })
    link.start()
    return link
  }, [])

  useEffect(() => {
    let live = true
    void loadComputers().then((saved) => {
      if (!live) return
      setLinks(saved.map(connect))
      setReady(true)
    })
    return () => { live = false }
  }, [connect])

  // Back in the foreground (the phone was unlocked): reconnect at once instead of waiting out the backoff, and check that
  // a link still saying live really is, since its connection may have gone while the phone was locked.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') for (const link of links) link.retry()
    })
    return () => sub.remove()
  }, [links])

  const current = useRef(links)
  current.current = links
  useEffect(() => () => { for (const link of current.current) link.close() }, [])

  const setDemo = useCallback((on: boolean) => {
    setDemoState(on)
    if (on && !demoLink.current) demoLink.current = new DemoLink()
  }, [])

  const addComputer = useCallback(async (pairing: PairingLink, credential: string) => {
    const id = credential.split('.')[0]
    const computer: Computer = { id, name: hostName(pairing.baseUrl), baseUrl: pairing.baseUrl, credential, pairedAt: new Date().toISOString() }
    await saveComputer(computer)
    setLinks((current) => [...current.filter((l) => l.computer.id !== id), connect(computer)])
    void setComputer(id)
    return id
  }, [connect])

  const removeComputer = useCallback(async (id: string) => {
    if (id === DemoLink.ID) { setDemo(false); return }
    await forget(id)
    setLinks((current) => {
      current.find((l) => l.computer.id === id)?.close()
      return current.filter((l) => l.computer.id !== id)
    })
  }, [setDemo])

  const all = useMemo(() => (demo && demoLink.current ? [demoLink.current, ...links] : links), [demo, links])
  const value = useMemo<AppValue>(() => ({ ready, links: all, demo, setDemo, addComputer, removeComputer }), [ready, all, demo, setDemo, addComputer, removeComputer])
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp(): AppValue {
  const value = useContext(AppContext)
  if (!value) throw new Error('useApp needs <AppProvider>')
  return value
}

/** Every computer's link; the component re-renders whenever any of them changes. */
export function useLinks(): ComputerLink[] {
  const { links } = useApp()
  const version = useRef(0)
  const subscribe = useCallback((notify: () => void) => {
    const offs = links.map((link) => link.subscribe(() => { version.current++; notify() }))
    return () => { for (const off of offs) off() }
  }, [links])
  useSyncExternalStore(subscribe, () => version.current, () => version.current)
  return links
}

/** One computer's link, or null when it isn't paired (any more). */
export function useLink(computerId: string | undefined): ComputerLink | null {
  return useLinks().find((l) => l.computer.id === computerId) ?? null
}
