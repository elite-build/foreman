// The workspace's changes, as the desktop's Changes panel shows them: a summary, each file's hunks inline, read through
// the same `getDiff` call the window uses. Nothing here writes: reading only, under the scopes this phone has.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, ScrollView, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import type { ComputerLink } from '../api/connection'
import type { DiffFile, DiffHunk, DiffLine, WorkspaceDiff } from '@shared/types'
import { mono, size, useTheme } from '../theme'
import { Button, EmptyState, Row, StatusLine, Text } from '../ui'

export interface ChangesViewProps {
  link: ComputerLink
  workspaceId: string
}

type Load =
  | { state: 'loading' }
  | { state: 'ready'; diff: WorkspaceDiff }
  | { state: 'failed'; message: string }

const STATUS_WORD: Partial<Record<DiffFile['status'], string>> = {
  added: 'Added',
  deleted: 'Deleted',
  renamed: 'Renamed'
}

const CHEVRON = 18
const GUTTER = 40
const CODE = { fontSize: size.textXs, lineHeight: 18 } as const

function messageOf(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Could not load the changes. Try again.'
}

export function ChangesView({ link, workspaceId }: ChangesViewProps) {
  const theme = useTheme()
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  // Only the newest request may write: a slow answer for an earlier workspace must not replace a later one.
  const latest = useRef(0)
  const live = link.status === 'live'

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
    setOpen(new Set())
    setLoad({ state: 'loading' })
  }, [workspaceId])

  useEffect(() => {
    if (live) void fetchDiff(false)
  }, [live, fetchDiff])

  const refresh = async () => {
    setBusy(true)
    await fetchDiff(true)
    setBusy(false)
  }

  const toggle = (path: string) => {
    setOpen((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const diff = load.state === 'ready' ? load.diff : null

  return (
    <View style={{ gap: size.gap }}>
      {!live ? (
        <Text variant="muted" style={{ paddingHorizontal: size.pad }}>Reconnect to {link.serverName} to see its changes.</Text>
      ) : null}
      {live && load.state === 'loading' ? <ActivityIndicator color={theme.textMuted} style={{ margin: size.pad }} /> : null}
      {load.state === 'failed' ? (
        <StatusLine text={load.message} tone="error" action={{ label: 'Retry', onPress: () => void fetchDiff(false) }} />
      ) : null}
      {diff && diff.files.length === 0 ? <EmptyState title="No changes yet" /> : null}
      {diff && diff.files.length > 0 ? (
        <Summary diff={diff} busy={busy} onRefresh={() => void refresh()} />
      ) : null}
      {diff && diff.truncated ? (
        <Text variant="muted" style={{ paddingHorizontal: size.pad }}>Only part of the changes is shown.</Text>
      ) : null}
      {diff?.files.map((file, index) => (
        <FileRow
          key={file.path}
          file={file}
          first={index === 0}
          open={open.has(file.path)}
          onToggle={() => toggle(file.path)}
        />
      ))}
    </View>
  )
}

function Summary({ diff, busy, onRefresh }: { diff: WorkspaceDiff; busy: boolean; onRefresh(): void }) {
  const theme = useTheme()
  const adds = diff.files.reduce((sum, file) => sum + file.additions, 0)
  const dels = diff.files.reduce((sum, file) => sum + file.deletions, 0)
  const count = diff.files.length
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap, paddingHorizontal: size.pad }}>
      <Text variant="muted" style={{ flex: 1 }}>
        {count} {count === 1 ? 'file' : 'files'} · <Text variant="muted" style={{ color: theme.green, fontWeight: '600' }}>+{adds}</Text>{' '}
        <Text variant="muted" style={{ color: theme.red, fontWeight: '600' }}>−{dels}</Text>
      </Text>
      <Button label="Refresh" variant="quiet" small busy={busy} onPress={onRefresh} />
    </View>
  )
}

function FileRow({ file, first, open, onToggle }: { file: DiffFile; first: boolean; open: boolean; onToggle(): void }) {
  const theme = useTheme()
  const word = STATUS_WORD[file.status]
  const meta = file.binary ? 'Binary' : `+${file.additions} −${file.deletions}`
  const label = [file.path, word, meta, open ? 'Expanded' : 'Collapsed'].filter(Boolean).join('. ')
  return (
    <View>
      <Row
        first={first}
        title={file.path}
        subtitle={word}
        meta={meta}
        accessibilityLabel={label}
        onPress={onToggle}
        trailing={
          <View style={{ transform: [{ rotate: open ? '90deg' : '0deg' }] }}>
            <ChevronRight size={CHEVRON} color={theme.textMuted} strokeWidth={2} />
          </View>
        }
      />
      {open ? (
        <View style={{ paddingHorizontal: size.pad, paddingBottom: size.pad, gap: size.gap }}>
          {file.binary ? <Text variant="muted">Binary file, not shown</Text> : null}
          {file.hunks.map((hunk, index) => <HunkView key={`${index}-${hunk.header}`} hunk={hunk} />)}
        </View>
      ) : null}
    </View>
  )
}

function HunkView({ hunk }: { hunk: DiffHunk }) {
  const theme = useTheme()
  return (
    <View style={{ borderRadius: size.radius, borderWidth: 1, borderColor: theme.border, overflow: 'hidden' }}>
      <ScrollView horizontal showsHorizontalScrollIndicator>
        <View>
          <Text variant="mono" style={{ ...CODE, color: theme.textMuted, backgroundColor: theme.codeBg, paddingHorizontal: size.gap, paddingVertical: 6 }}>{hunk.header}</Text>
          {hunk.lines.map((line, index) => <LineView key={index} line={line} />)}
        </View>
      </ScrollView>
    </View>
  )
}

function LineView({ line }: { line: DiffLine }) {
  const theme = useTheme()
  const background = line.type === 'add' ? theme.addBg : line.type === 'del' ? theme.delBg : 'transparent'
  const sign = line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '
  const signColour = line.type === 'add' ? theme.green : line.type === 'del' ? theme.red : theme.textMuted
  const no = line.newNo ?? line.oldNo
  return (
    <View style={{ flexDirection: 'row', backgroundColor: background }}>
      <Text variant="mono" style={{ ...CODE, width: GUTTER, textAlign: 'right', paddingRight: size.gap, color: theme.textMuted }}>{no ?? ''}</Text>
      <Text variant="mono" style={{ ...CODE, color: signColour, fontFamily: mono }}>{sign} </Text>
      <Text variant="mono" style={{ ...CODE, paddingRight: size.pad }}>{line.text}</Text>
    </View>
  )
}
