// What an agent wrote, set as it means it: headings, lists, code, quotes, tables, bold, italic and links, instead of
// the raw marks. Reads with src/shared/phoneMarkdown.ts; colours and sizes come from the theme.
import { Fragment, memo, useMemo, type ReactNode } from 'react'
import { Linking, Text as RNText, ScrollView, View, type TextStyle } from 'react-native'
import { parseMarkdown, plainText, type Block, type Inline } from '@shared/phoneMarkdown'
import { mono, size, useTheme, type Theme } from '../theme'
import { Text } from './Text'

export interface MarkdownProps {
  text: string
  /** The colour of ordinary text: body for a message, soft for a plan inside a request. */
  tone?: 'body' | 'soft'
}

const GAP = 8

/** Only web and mail addresses open; anything else (a file path, a relative link) stays as words. */
function openable(url: string): boolean {
  return /^(https?:|mailto:)/i.test(url)
}

function open(url: string) {
  void Linking.openURL(url).catch(() => undefined)
}

// Inline marks are bare RN text, so they keep the size and colour of the paragraph, cell or heading around them.
function inlines(content: Inline[], theme: Theme, key = ''): ReactNode[] {
  return content.map((node, i) => {
    const k = `${key}${i}`
    switch (node.type) {
      case 'text': return <Fragment key={k}>{node.text}</Fragment>
      case 'break': return <Fragment key={k}>{'\n'}</Fragment>
      case 'strong': return <RNText key={k} style={{ fontWeight: '700' }}>{inlines(node.children, theme, `${k}.`)}</RNText>
      case 'em': return <RNText key={k} style={{ fontStyle: 'italic' }}>{inlines(node.children, theme, `${k}.`)}</RNText>
      case 'strike': return <RNText key={k} style={{ textDecorationLine: 'line-through' }}>{inlines(node.children, theme, `${k}.`)}</RNText>
      case 'code': return <RNText key={k} style={{ fontFamily: mono, fontSize: size.textSm, backgroundColor: theme.raised }}>{/* Non-breaking padding, so the shading never breaks off onto a line of its own. */}{`\u00a0${node.text}\u00a0`}</RNText>
      case 'link': {
        const children = inlines(node.children, theme, `${k}.`)
        if (!openable(node.url)) return <Fragment key={k}>{children}</Fragment>
        return (
          <RNText key={k} accessibilityRole="link" onPress={() => open(node.url)} style={{ color: theme.blue, textDecorationLine: 'underline' }}>
            {children}
          </RNText>
        )
      }
    }
  })
}

function headingStyle(level: number): TextStyle {
  if (level === 1) return { fontSize: size.title - 1, lineHeight: 24, fontWeight: '700' }
  if (level === 2) return { fontSize: size.textLg + 1, lineHeight: 23, fontWeight: '700' }
  return { fontSize: size.textLg, lineHeight: 22, fontWeight: '600' }
}

function Blocks({ blocks, theme, tone }: { blocks: Block[]; theme: Theme; tone: 'body' | 'soft' }) {
  return (
    <View style={{ gap: GAP, alignSelf: 'stretch' }}>
      {blocks.map((block, i) => <BlockView key={i} block={block} theme={theme} tone={tone} />)}
    </View>
  )
}

function BlockView({ block, theme, tone }: { block: Block; theme: Theme; tone: 'body' | 'soft' }) {
  switch (block.type) {
    case 'paragraph':
      return <Text variant={tone} selectable>{inlines(block.content, theme)}</Text>
    case 'heading':
      return (
        <Text variant="body" accessibilityRole="header" selectable style={[headingStyle(block.level), { marginTop: 2 }]}>
          {inlines(block.content, theme)}
        </Text>
      )
    case 'rule':
      return <View style={{ height: 1, backgroundColor: theme.lineStrong, marginVertical: 4 }} />
    case 'code':
      return (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ alignSelf: 'stretch', backgroundColor: theme.raised, borderRadius: size.radius }} contentContainerStyle={{ paddingVertical: 9, paddingHorizontal: 11 }}>
          <Text variant="mono" selectable style={{ lineHeight: 19 }}>{block.text}</Text>
        </ScrollView>
      )
    case 'quote':
      return (
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ width: 3, borderRadius: 2, backgroundColor: theme.lineStrong }} />
          <View style={{ flex: 1 }}><Blocks blocks={block.blocks} theme={theme} tone="soft" /></View>
        </View>
      )
    case 'list': {
      const width = block.ordered ? Math.max(18, String(block.start + block.items.length - 1).length * 9 + 10) : 14
      return (
        <View style={{ gap: 4 }}>
          {block.items.map((item, n) => {
            const marker = item.checked !== null ? (item.checked ? '☑' : '☐') : block.ordered ? `${block.start + n}.` : '•'
            return (
              <View key={n} style={{ flexDirection: 'row', gap: 4 }}>
                <Text
                  variant={tone}
                  accessibilityLabel={item.checked === null ? undefined : item.checked ? 'Done' : 'Not done'}
                  style={{ width, textAlign: block.ordered ? 'right' : 'left', paddingRight: block.ordered ? 4 : 0, color: theme.textMuted }}
                >
                  {marker}
                </Text>
                <View style={{ flex: 1, minWidth: 0 }}><Blocks blocks={item.blocks} theme={theme} tone={tone} /></View>
              </View>
            )
          })}
        </View>
      )
    }
    case 'table': {
      // Columns as wide as their longest cell reads, within reason; a wide table scrolls sideways.
      const widths = block.header.map((cell, c) => {
        const longest = Math.max(plainText(cell).length, ...block.rows.map((row) => plainText(row[c]).length))
        return Math.min(240, Math.max(64, longest * 7.5 + 20))
      })
      const row = (cells: Inline[][], head: boolean, key: string) => (
        <View key={key} style={{ flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: theme.line, backgroundColor: head ? theme.raised : undefined }}>
          {cells.map((cell, c) => (
            <Text key={c} variant="body" selectable style={{ width: widths[c], paddingVertical: 6, paddingHorizontal: 8, textAlign: block.align[c], fontSize: size.textSm, lineHeight: 18, fontWeight: head ? '600' : undefined }}>
              {inlines(cell, theme)}
            </Text>
          ))}
        </View>
      )
      return (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ alignSelf: 'stretch' }}>
          <View style={{ borderWidth: 1, borderColor: theme.line, borderRadius: size.radius, overflow: 'hidden' }}>
            {row(block.header, true, 'head')}
            {block.rows.map((cells, r) => row(cells, false, `r${r}`))}
          </View>
        </ScrollView>
      )
    }
  }
}

export const Markdown = memo(function Markdown({ text, tone = 'body' }: MarkdownProps) {
  const theme = useTheme()
  const blocks = useMemo(() => parseMarkdown(text), [text])
  return <Blocks blocks={blocks} theme={theme} tone={tone} />
})
