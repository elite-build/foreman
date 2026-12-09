// The desktop's tokens (src/renderer/src/ui/tokens.css), for React Native. Screens never use a raw colour: they read
// these through useTheme(). Coral (`accent`) is the brand's only: a Foreman mark, never a state, link or selection.
import { Platform, useColorScheme } from 'react-native'
import { useThemePreference } from './store/themePreference'

export interface Theme {
  dark: boolean
  /** The screen. */
  bg: string
  /** Sheets, menus and the composer's surface. */
  sheet: string
  /** An agent's message, a request, an attachment. */
  panel: string
  /** Code, chips, the folded steps. */
  raised: string
  /** A selected row, a tonal button. */
  selected: string
  /** Dividers and the edge of a message. */
  line: string
  /** The edge of something you can tap or must notice (a request). */
  lineStrong: string
  /** The outline of a control: 3:1 against the screen. */
  control: string
  text: string
  textSoft: string
  textMuted: string
  accent: string
  /** Your own message. */
  userBg: string
  /** Text colours for states. */
  green: string
  red: string
  amber: string
  blue: string
  /** Shape fills for states (StatusMark). */
  markOk: string
  markWarn: string
  markInfo: string
  /** A filled button: the text colour on the screen colour, never coral. */
  primary: string
  onPrimary: string
  danger: string
  addBg: string
  delBg: string
  amberBg: string
  backdrop: string
  /** The shadow under a floating thing. */
  shadow: string
}

export const light: Theme = {
  dark: false,
  bg: '#fbfaf9',
  sheet: '#ffffff',
  panel: '#ffffff',
  raised: '#f2efec',
  selected: '#e8e3de',
  line: '#ebe6e2',
  lineStrong: '#dcd5cf',
  control: '#86817e',
  text: '#1d1916',
  textSoft: '#39322e',
  textMuted: '#6d6460',
  accent: '#a0402b',
  userBg: '#f4ece8',
  green: '#146d3c',
  red: '#ac332b',
  amber: '#83550e',
  blue: '#2a5dac',
  markOk: '#1a8f4d',
  markWarn: '#b07208',
  markInfo: '#3576dc',
  primary: '#1d1916',
  onPrimary: '#fbfaf9',
  danger: '#ac332b',
  addBg: 'rgba(20, 109, 60, 0.09)',
  delBg: 'rgba(172, 51, 43, 0.09)',
  amberBg: 'rgba(131, 85, 14, 0.08)',
  backdrop: 'rgba(40, 30, 25, 0.38)',
  shadow: 'rgba(40, 30, 25, 0.18)'
}

export const dark: Theme = {
  dark: true,
  bg: '#131110',
  sheet: '#1d1917',
  panel: '#1a1715',
  raised: '#1d1917',
  selected: '#2a2421',
  line: '#272220',
  lineStrong: '#37302c',
  control: '#756e6a',
  text: '#ede8e4',
  textSoft: '#cfc7c2',
  textMuted: '#948a85',
  accent: '#f08b74',
  userBg: '#2b211d',
  green: '#6bcf93',
  red: '#ee7a72',
  amber: '#e5b55d',
  blue: '#7fa9e8',
  markOk: '#6bcf93',
  markWarn: '#e5b55d',
  markInfo: '#7fa9e8',
  primary: '#ede8e4',
  onPrimary: '#171311',
  danger: '#ee7a72',
  addBg: 'rgba(107, 207, 147, 0.1)',
  delBg: 'rgba(238, 122, 114, 0.1)',
  amberBg: 'rgba(229, 181, 93, 0.09)',
  backdrop: 'rgba(0, 0, 0, 0.6)',
  shadow: 'rgba(0, 0, 0, 0.5)'
}

/** Spacing, radii and type sizes. Targets are at least `touch` points: Android's 48. */
export const size = {
  touch: 48,
  control: 44,
  gap: 8,
  pad: 16,
  radius: 10,
  radiusLg: 16,
  radiusFull: 999,
  textXs: 12,
  textSm: 13,
  text: 14.5,
  textLg: 16,
  title: 19,
  display: 28
} as const

export const mono = Platform.select({ ios: 'Menlo', default: 'monospace' })

/** The theme the phone chose in Computers → Theme: its own light or dark by default, or Light or Dark always. */
export function useTheme(): Theme {
  const system = useColorScheme()
  const preference = useThemePreference()
  return (preference === 'system' ? system : preference) === 'dark' ? dark : light
}
