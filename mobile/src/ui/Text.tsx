import { Text as RNText, type TextProps as RNTextProps, type TextStyle } from 'react-native'
import { mono, size, useTheme, type Theme } from '../theme'

export type TextVariant = 'display' | 'title' | 'heading' | 'body' | 'soft' | 'muted' | 'small' | 'label' | 'mono'

export interface TextProps extends RNTextProps {
  variant?: TextVariant
}

function variantStyle(variant: TextVariant, theme: Theme): TextStyle {
  switch (variant) {
    case 'display': return { fontSize: size.display, fontWeight: '700', letterSpacing: -0.4, color: theme.text }
    case 'title': return { fontSize: size.title, fontWeight: '600', letterSpacing: -0.2, color: theme.text }
    case 'heading': return { fontSize: size.textLg, fontWeight: '600', color: theme.text }
    case 'body': return { fontSize: size.text, lineHeight: 21, color: theme.text }
    case 'soft': return { fontSize: size.text, lineHeight: 21, color: theme.textSoft }
    case 'muted': return { fontSize: size.textSm, lineHeight: 18, color: theme.textMuted }
    case 'small': return { fontSize: size.textXs, lineHeight: 16, color: theme.textMuted }
    case 'label': return { fontSize: size.textSm, fontWeight: '600', color: theme.textMuted }
    case 'mono': return { fontSize: size.textSm, fontFamily: mono, color: theme.text }
  }
}

export function Text({ variant = 'body', style, ...rest }: TextProps) {
  const theme = useTheme()
  return <RNText {...rest} style={[variantStyle(variant, theme), style]} />
}
