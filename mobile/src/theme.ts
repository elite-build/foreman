// The desktop's tokens (src/renderer/src/ui/tokens.css), for React Native. Screens never use a raw colour: they read
// these through useTheme(). Coral (`accent`) is the brand's only: the logo mark, never a state, link or selection.
import { Platform, useColorScheme } from 'react-native'

export interface Theme {
  dark: boolean
  bg: string
  bgPanel: string
  bgRaised: string
  bgHover: string
  bgSelected: string
  bgInput: string
  border: string
  borderStrong: string
  borderControl: string
  text: string
  textSoft: string
  textMuted: string
  accent: string
  userBg: string
  green: string
  red: string
  amber: string
  blue: string
  primary: string
  onPrimary: string
  selectedBorder: string
  danger: string
  onDanger: string
  codeBg: string
  addBg: string
  delBg: string
  backdrop: string
}

export const light: Theme = {
  dark: false,
  bg: '#ffffff',
  bgPanel: '#fbfaf9',
  bgRaised: '#f2efec',
  bgHover: '#eeeae6',
  bgSelected: '#e8e3de',
  bgInput: '#ffffff',
  border: '#ebe6e2',
  borderStrong: '#dcd5cf',
  borderControl: '#86817e',
  text: '#1d1916',
  textSoft: '#39322e',
  textMuted: '#6d6460',
  accent: '#a0402b',
  userBg: '#f4ece8',
  green: '#146d3c',
  red: '#ac332b',
  amber: '#83550e',
  blue: '#2a5dac',
  primary: '#1d1916',
  onPrimary: '#ffffff',
  selectedBorder: '#39322e',
  danger: '#c0392b',
  onDanger: '#ffffff',
  codeBg: '#fbfaf9',
  addBg: 'rgba(20, 109, 60, 0.09)',
  delBg: 'rgba(172, 51, 43, 0.09)',
  backdrop: 'rgba(40, 30, 25, 0.32)'
}

export const dark: Theme = {
  dark: true,
  bg: '#0f0d0c',
  bgPanel: '#131110',
  bgRaised: '#1d1917',
  bgHover: '#241f1c',
  bgSelected: '#2a2421',
  bgInput: '#161311',
  border: '#272220',
  borderStrong: '#37302c',
  borderControl: '#756e6a',
  text: '#ede8e4',
  textSoft: '#cfc7c2',
  textMuted: '#948a85',
  accent: '#f08b74',
  userBg: '#2b211d',
  green: '#6bcf93',
  red: '#ee7a72',
  amber: '#e5b55d',
  blue: '#7fa9e8',
  primary: '#ede8e4',
  onPrimary: '#171311',
  selectedBorder: '#cfc7c2',
  danger: '#a3332b',
  onDanger: '#ffffff',
  codeBg: '#161311',
  addBg: 'rgba(107, 207, 147, 0.09)',
  delBg: 'rgba(238, 122, 114, 0.09)',
  backdrop: 'rgba(0, 0, 0, 0.55)'
}

/** Spacing, radii and type sizes. Touch targets are at least `touch` points tall. */
export const size = {
  touch: 44,
  gap: 8,
  pad: 16,
  radius: 10,
  radiusLg: 14,
  radiusFull: 999,
  textXs: 12,
  textSm: 13,
  text: 15,
  textLg: 17,
  title: 20,
  display: 30
} as const

export const mono = Platform.select({ ios: 'Menlo', default: 'monospace' })

export function useTheme(): Theme {
  return useColorScheme() === 'dark' ? dark : light
}
