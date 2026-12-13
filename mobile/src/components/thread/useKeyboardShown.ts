// Whether the on-screen keyboard is up. A composer drops its bottom inset (the home indicator, Android's gesture bar)
// while it is, since the keyboard covers that strip and the inset would only leave a gap above the keys.
import { useEffect, useState } from 'react'
import { Keyboard } from 'react-native'

export function useKeyboardShown(): boolean {
  const [shown, setShown] = useState(() => Keyboard.isVisible())
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setShown(true))
    const hide = Keyboard.addListener('keyboardDidHide', () => setShown(false))
    return () => {
      show.remove()
      hide.remove()
    }
  }, [])
  return shown
}
