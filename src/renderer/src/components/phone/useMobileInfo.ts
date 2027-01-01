import { useEffect, useState } from 'react'
import type { MobileInfo } from '../../../../shared/mobile'
import { api, useWindowVisible } from '../../store'

/**
 * Mobile access as the main process sees it, polled: pairing finishes on the phone. Only while the window can be
 * seen (each poll lists the network interfaces in main); the last answer stays until the next. The third value is why the
 * last poll failed (H27), or null; `retry` asks again now.
 */
export function useMobileInfo(intervalMs: number): [MobileInfo | null, (next: MobileInfo) => void, string | null, () => void] {
  const [info, setInfo] = useState<MobileInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [asked, setAsked] = useState(0)
  const visible = useWindowVisible()
  useEffect(() => {
    if (!visible) return
    let live = true
    const poll = () =>
      void api.mobileInfo().then(
        (next) => {
          if (!live) return
          setInfo(next)
          setError(null)
        },
        (err) => live && setError(err instanceof Error ? err.message : String(err))
      )
    poll()
    const timer = setInterval(poll, intervalMs)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [intervalMs, visible, asked])
  return [info, setInfo, error, () => setAsked((n) => n + 1)]
}
