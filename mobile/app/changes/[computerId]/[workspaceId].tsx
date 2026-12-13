// A workspace's changes, read on a phone: one file per page, swipe or tap for the next, lines wrapped under a gutter, and
// what lies between two changes named, not shown (the diff carries no lines outside its hunks). A request still waiting
// follows you here, so you can read and then answer. Nothing here writes except that answer.
import { router, useLocalSearchParams } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Pressable, ScrollView, useWindowDimensions, View } from 'react-native'
import { ArrowRight, ChevronLeft, ChevronRight, FileCode, RefreshCw, X, type LucideIcon } from 'lucide-react-native'
import type { DiffFile, DiffHunk, DiffLine, WorkspaceDiff } from '@shared/types'
import type { ComputerLink } from '../../../src/api/connection'
import { AnswerBar, OtherAnswers } from '../../../src/components/thread/AnswerBar'
import { useAnswer } from '../../../src/components/thread/useAnswer'
import { useLink } from '../../../src/store/AppProvider'
import { requestLine } from '../../../src/store/requestText'
import { requestsOf } from '../../../src/store/select'
import { mono, size, useTheme } from '../../../src/theme'
import { AppBar, Button, EmptyState, IconButton, Screen, StatusLine, Text } from '../../../src/ui'

type Load = { state: 'loading' } | { state: 'ready'; diff: WorkspaceDiff } | { state: 'failed'; message: string }

const STATUS_WORD: Partial<Record<DiffFile['status'], string>> = { added: 'New', deleted: 'Deleted', renamed: 'Renamed' }
const GUTTER = 40
const CODE = { fontSize: 12.5, lineHeight: 20 } as const

function goBack() {
  if (router.canGoBack()) router.back()
  else router.replace('/')
}

function messageOf(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Could not load the changes. Try again.'
}

export default function ChangesScreen() {
  const { computerId, workspaceId } = useLocalSearchParams<{ computerId: string; workspaceId: string }>()
  const link = useLink(computerId)
  if (!link) {
    return (
      <Screen>
        <AppBar left={<IconButton icon={X} label="Close" onPress={goBack} />} title="Changes" />
        <EmptyState title="This computer isn't paired any more" action={<Button label="Back" onPress={goBack} />} />
      </Screen>
    )
  }
  return <Changes link={link} workspaceId={workspaceId} />
}

function Changes({ link, workspaceId }: { link: ComputerLink; workspaceId: string }) {
  const theme = useTheme()
  const { width } = useWindowDimensions()
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [busy, setBusy] = useState(false)
  const [index, setIndex] = useState(0)
  const [other, setOther] = useState(false)
  const list = useRef<FlatList<DiffFile>>(null)
  // Only the newest request may write: a slow answer for an earlier load must not replace a later one.
  const latest = useRef(0)
  const live = link.status === 'live'

  const requests = requestsOf(link, workspaceId)
  const answer = useAnswer(link, requests[0] ?? null)
  const workspace = link.snapshot?.workspaces.find((w) => w.id === workspaceId)

  const fetchDiff = useCallback(async (quiet: boolean) => {
    const token = ++latest.current
    if (!quiet) setLoad({ state: 'loading' })
    try {
      const diff = await link.call('getDiff', workspaceId, 'all')
      if (token === latest.current) setLoad({ state: 'ready', diff })
    } catch (err) {
      if (token === latest.current) setLoad({ state: 'failed', message: messageOf(err) })
    }
  }, [link, workspaceId])

  useEffect(() => {
    if (live) void fetchDiff(false)
  }, [live, fetchDiff])

  const diff = load.state === 'ready' ? load.diff : null
  const files = diff?.files ?? []
  const at = Math.min(index, Math.max(0, files.length - 1))
  const file = files[at]
  const adds = files.reduce((sum, f) => sum + f.additions, 0)
  const dels = files.reduce((sum, f) => sum + f.deletions, 0)

  const go = (next: number) => {
    const clamped = Math.max(0, Math.min(files.length - 1, next))
    setIndex(clamped)
    list.current?.scrollToIndex({ index: clamped, animated: true })
  }
  const refresh = async () => {
    setBusy(true)
    await fetchDiff(true)
    setBusy(false)
  }

  const slash = file ? file.path.lastIndexOf('/') : -1
  const dir = file && slash >= 0 ? file.path.slice(0, slash + 1) : ''
  const name = file ? file.path.slice(slash + 1) : ''
  const status = file ? STATUS_WORD[file.status] : undefined
  const line = answer ? requestLine(answer.request) : null

  return (
    <Screen edges={['top']}>
      {/* The answer bar's note field stays above the keyboard; padding on Android too, as it draws edge to edge. */}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      <AppBar
        left={<IconButton icon={X} label="Close the changes" onPress={goBack} />}
        right={files.length > 0 ? <IconButton icon={RefreshCw} label="Refresh the changes" onPress={() => void refresh()} disabled={busy} /> : null}
      >
        <Text variant="heading" accessibilityRole="header">Changes</Text>
        <Text variant="small" numberOfLines={1}>
          {workspace?.name ?? 'Workspace'}
          {files.length > 0 ? ` · ${files.length} ${files.length === 1 ? 'file' : 'files'} · ` : ''}
          {files.length > 0 ? <Text variant="small" style={{ color: theme.green, fontFamily: mono }}>+{adds}</Text> : null}
          {files.length > 0 ? ' ' : ''}
          {files.length > 0 ? <Text variant="small" style={{ color: theme.red, fontFamily: mono }}>−{dels}</Text> : null}
        </Text>
      </AppBar>

      {!live && link.status !== 'connecting' ? <StatusLine tone="warn" offline title={`${link.serverName} isn't reachable`} text="Reconnect to see its changes." action={{ label: 'Retry', onPress: () => link.retry() }} /> : null}
      {(live && load.state === 'loading') || link.status === 'connecting' ?<ActivityIndicator accessibilityLabel="Loading the changes" color={theme.textMuted} style={{ margin: size.pad }} /> : null}
      {load.state === 'failed' ? <StatusLine text={load.message} tone="error" action={{ label: 'Retry', onPress: () => void fetchDiff(false) }} /> : null}
      {diff && files.length === 0 ? <EmptyState title="No changes yet" body="Nothing in this workspace differs from where it started." /> : null}
      {diff?.truncated ? <Text variant="muted" style={{ paddingHorizontal: size.pad }}>Only part of the changes is shown.</Text> : null}

      {file ? (
        <>
          <View style={{ flexDirection: 'row', gap: 4, paddingHorizontal: size.pad, paddingTop: 2 }}>
            {files.map((f, i) => (
              <Pressable key={f.path} accessibilityRole="button" accessibilityLabel={`File ${i + 1} of ${files.length}: ${f.path}`} hitSlop={{ top: 16, bottom: 16 }} onPress={() => go(i)} style={{ flex: 1 }}>
                <View style={{ height: 4, borderRadius: 2, backgroundColor: i === at ? theme.text : theme.lineStrong }} />
              </Pressable>
            ))}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: size.pad, paddingRight: 4, paddingVertical: 4 }}>
            <FileCode size={16} color={theme.textMuted} strokeWidth={2} />
            <View style={{ flex: 1, minWidth: 0, paddingLeft: 6 }}>
              {dir ? <Text variant="small" numberOfLines={1} style={{ fontFamily: mono }}>{dir}</Text> : null}
              <Text variant="body" numberOfLines={1} style={{ fontFamily: mono, fontWeight: '600', fontSize: 14 }}>
                {name}
                {status ? <Text variant="small" style={{ color: theme.green, fontWeight: '600', fontFamily: undefined }}>{`  ${status}`}</Text> : null}
              </Text>
            </View>
            <Text variant="small" style={{ fontFamily: mono }}>
              {file.binary ? 'Binary' : <><Text variant="small" style={{ color: theme.green, fontFamily: mono }}>+{file.additions}</Text>{' '}<Text variant="small" style={{ color: theme.red, fontFamily: mono }}>−{file.deletions}</Text></>}
            </Text>
            <IconButton icon={ChevronLeft} label={`Previous file, ${at} of ${files.length}`} disabled={at === 0} onPress={() => go(at - 1)} />
            <IconButton icon={ChevronRight} label={`Next file, ${at + 2} of ${files.length}`} disabled={at >= files.length - 1} onPress={() => go(at + 1)} />
          </View>
          <FlatList
            ref={list}
            horizontal
            pagingEnabled
            data={files}
            keyExtractor={(f) => f.path}
            showsHorizontalScrollIndicator={false}
            getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
            onMomentumScrollEnd={(event) => setIndex(Math.round(event.nativeEvent.contentOffset.x / width))}
            renderItem={({ item, index: i }) => <FilePage file={item} width={width} next={files[i + 1]} onNext={() => go(i + 1)} />}
            style={{ flex: 1, borderTopWidth: 1, borderTopColor: theme.line }}
          />
        </>
      ) : (
        <View style={{ flex: 1 }} />
      )}

      {answer ? (
        <>
          <AnswerBar answer={answer} count={requests.length} heading={line ? `Still waiting: ${line.code ?? line.lead}` : undefined} onMore={() => setOther(true)} onOpenConversation={goBack} />
          <OtherAnswers visible={other} onClose={() => setOther(false)} answer={answer} onNote={() => {}} />
        </>
      ) : null}
      </KeyboardAvoidingView>
    </Screen>
  )
}

/** The lines of a hunk, and what lies between hunks. */
function HunkBlock({ hunk }: { hunk: DiffHunk }) {
  const theme = useTheme()
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: theme.line }}>
      <Text variant="mono" numberOfLines={1} style={{ ...CODE, fontSize: 11.5, color: theme.textMuted, backgroundColor: theme.raised, paddingHorizontal: 14, paddingVertical: 6 }}>{hunk.header}</Text>
      {hunk.lines.map((line, i) => <LineRow key={i} line={line} />)}
    </View>
  )
}

function LineRow({ line }: { line: DiffLine }) {
  const theme = useTheme()
  const background = line.type === 'add' ? theme.addBg : line.type === 'del' ? theme.delBg : 'transparent'
  const sign = line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '
  const colour = line.type === 'add' ? theme.green : line.type === 'del' ? theme.red : theme.textMuted
  return (
    <View style={{ flexDirection: 'row', backgroundColor: background, paddingRight: 12 }}>
      <Text variant="mono" style={{ ...CODE, width: GUTTER, textAlign: 'right', paddingRight: 6, color: theme.textMuted, fontSize: 11 }}>{line.newNo ?? line.oldNo ?? ''}</Text>
      <Text variant="mono" style={{ ...CODE, width: 16, color: colour }}>{sign}</Text>
      <Text variant="mono" style={{ ...CODE, flex: 1 }}>{line.text}</Text>
    </View>
  )
}

/** "Lines 1–13 unchanged": the gap before a hunk, from the line numbers either side. Null when there is none to name. */
function gapBefore(previousEnd: number, nextStart: number | undefined): string | null {
  if (nextStart === undefined) return null
  const from = previousEnd + 1
  const to = nextStart - 1
  if (to < from) return null
  return from === to ? `Line ${from} unchanged` : `Lines ${from}–${to} unchanged`
}

function Gap({ text, Icon }: { text: string; Icon?: LucideIcon }) {
  const theme = useTheme()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingHorizontal: size.pad, borderTopWidth: 1, borderTopColor: theme.line, backgroundColor: theme.raised }}>
      {Icon ? <Icon size={14} color={theme.textMuted} strokeWidth={2} /> : null}
      <Text variant="small">{text}</Text>
    </View>
  )
}

function FilePage({ file, width, next, onNext }: { file: DiffFile; width: number; next: DiffFile | undefined; onNext(): void }) {
  const theme = useTheme()
  const starts = file.hunks.map((h) => h.lines.find((l) => l.newNo !== undefined)?.newNo)
  const ends = file.hunks.map((h) => [...h.lines].reverse().find((l) => l.newNo !== undefined)?.newNo)
  return (
    <ScrollView style={{ width }} contentContainerStyle={{ paddingBottom: size.pad }}>
      {file.binary ? <Text variant="muted" style={{ padding: size.pad }}>Binary file, not shown.</Text> : null}
      {!file.binary && file.hunks.length === 0 ? <Text variant="muted" style={{ padding: size.pad }}>Its lines aren't shown here.</Text> : null}
      {file.hunks.map((hunk, i) => {
        const gap = gapBefore(i === 0 ? 0 : ends[i - 1] ?? 0, starts[i])
        return (
          <View key={`${i}-${hunk.header}`}>
            {gap && (i > 0 || (starts[0] ?? 1) > 1) ? <Gap text={gap} /> : null}
            <HunkBlock hunk={hunk} />
          </View>
        )
      })}
      {next ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`Next file: ${next.path}`} onPress={onNext} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: size.touch + 8, paddingHorizontal: size.pad, borderTopWidth: 1, borderTopColor: theme.line }, pressed && { opacity: 0.7 }]}>
          <Text variant="muted">Swipe or tap for</Text>
          <Text variant="mono" numberOfLines={1} style={{ flex: 1, fontSize: 12.5 }}>{next.path.split('/').pop()}</Text>
          <ArrowRight size={16} color={theme.textSoft} strokeWidth={2} />
        </Pressable>
      ) : null}
    </ScrollView>
  )
}
