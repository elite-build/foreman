// A workspace's checks: the repository's own (typecheck, tests, build), run on the computer. Each with how it went and
// how long it took; run them again, stop them, or ask the agent to fix what failed (the computer sends it the logs, which
// stay on the computer: the phone can't open them). A command the computer hasn't run before asks first.
import { router, useLocalSearchParams } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, ScrollView, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Play, RefreshCw, ShieldCheck, Square, Wrench, X } from 'lucide-react-native'
import type { CheckConsentItem, CheckRow, ChecksStatus, Workspace } from '@shared/types'
import type { ComputerLink } from '../../../src/api/connection'
import { useLink } from '../../../src/store/AppProvider'
import { agentName, asleep, canOperate, clock, errorText } from '../../../src/store/format'
import { mono, size, useTheme } from '../../../src/theme'
import { AppBar, Button, EmptyState, IconButton, Screen, Sheet, StatusLine, StatusMark, Text, type MarkState } from '../../../src/ui'

type Load = { state: 'loading' } | { state: 'ready'; checks: ChecksStatus } | { state: 'failed'; message: string }

function goBack() {
  if (router.canGoBack()) router.back()
  else router.replace('/')
}

export default function ChecksScreen() {
  const { computerId, workspaceId } = useLocalSearchParams<{ computerId: string; workspaceId: string }>()
  const link = useLink(computerId)
  const workspace = link?.snapshot?.workspaces.find((w) => w.id === workspaceId)
  if (!link || !workspace) {
    return (
      <Screen>
        <AppBar left={<IconButton icon={X} label="Close" onPress={goBack} />} title="Checks" />
        <EmptyState title={link ? `This workspace isn't on ${link.serverName} any more` : "This computer isn't paired any more"} action={<Button label="Back" onPress={goBack} />} />
      </Screen>
    )
  }
  return <Checks link={link} workspace={workspace} />
}

const WORD: Record<string, [MarkState, string]> = {
  passed: ['ready', 'Passed'],
  failed: ['failed', 'Failed'],
  timeout: ['failed', 'Timed out'],
  error: ['failed', "Couldn't run"],
  cancelled: ['idle', 'Stopped'],
  interrupted: ['idle', 'Interrupted'],
  running: ['working', 'Running']
}

function seconds(ms: number | undefined): string {
  if (ms === undefined) return ''
  const s = Math.round(ms / 1000)
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`
}

function Checks({ link, workspace }: { link: ComputerLink; workspace: Workspace }) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [busy, setBusy] = useState<'run' | 'stop' | 'fix' | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [consent, setConsent] = useState<CheckConsentItem[] | null>(null)
  const latest = useRef(0)
  const live = link.status === 'live'
  const sleeping = asleep(workspace)
  const operable = canOperate(link)
  // The results move in the snapshot as checks run; read the rows again when they do.
  const stamp = `${workspace.checks?.running ?? ''}|${workspace.checks?.results.map((r) => `${r.name}:${r.status}`).join(',') ?? ''}|${workspace.autoChecks?.state ?? ''}`

  const read = useCallback(async () => {
    const token = ++latest.current
    try {
      const checks = await link.call('checksStatus', workspace.id)
      if (token === latest.current) setLoad({ state: 'ready', checks })
    } catch (err) {
      if (token === latest.current) setLoad({ state: 'failed', message: errorText(err, 'Could not read the checks.') })
    }
  }, [link, workspace.id])

  useEffect(() => {
    if (live && !sleeping) void read()
  }, [live, sleeping, stamp, read])

  const sessions = link.snapshot?.sessions.filter((s) => s.workspaceId === workspace.id) ?? []
  const session = sessions.find((s) => s.status === 'running') ?? sessions[sessions.length - 1]
  const agent = session ? agentName(session.agent) : 'the agent'

  const act = async (kind: 'run' | 'stop' | 'fix', approve?: boolean) => {
    setBusy(kind)
    setFailure(null)
    try {
      if (kind === 'stop') await link.call('cancelChecks', workspace.id)
      else if (kind === 'fix') {
        await link.call('fixChecks', workspace.id, session?.id)
        goBack()
      } else {
        const outcome = approve ? await link.call('runChecks', workspace.id, true) : await link.call('runChecks', workspace.id)
        if (!outcome.started) { setConsent(outcome.consent); return }
        setConsent(null)
      }
      await read()
    } catch (err) {
      setFailure(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const checks = load.state === 'ready' ? load.checks : null
  const rows = checks?.rows ?? []
  const running = Boolean(checks?.running)
  const failedRows = rows.filter((r) => r.result && r.result.status !== 'passed' && r.result.status !== 'running' && r.result.status !== 'cancelled')
  const ordered = [...failedRows, ...rows.filter((r) => !failedRows.includes(r))]
  const ran = rows.map((r) => r.result?.startedAt).filter((at): at is string => Boolean(at)).sort().pop()

  return (
    <Screen edges={['top']}>
      <AppBar left={<IconButton icon={X} label="Close the checks" onPress={goBack} />} right={<IconButton icon={RefreshCw} label="Read the checks again" onPress={() => void read()} disabled={!live || sleeping} />}>
        <Text variant="heading" accessibilityRole="header">Checks</Text>
        <Text variant="small" numberOfLines={1}>{workspace.name}{ran && !Number.isNaN(Date.parse(ran)) ? ` · ran ${clock(Date.parse(ran))}` : ''} · {link.serverName}</Text>
      </AppBar>
      {!live && link.status !== 'connecting' ? <StatusLine tone="warn" offline title={`${link.serverName} isn't reachable`} text="Reconnect to see its checks." action={{ label: 'Retry', onPress: () => link.retry() }} /> : null}
      {sleeping ? <StatusLine tone="info" title="Its sandbox is asleep" text="Open it on the computer to run its checks." /> : null}
      {load.state === 'failed' ? <StatusLine tone="error" text={load.message} action={{ label: 'Retry', onPress: () => void read() }} /> : null}
      {failure ? <StatusLine tone="error" text={failure} /> : null}
      {load.state === 'loading' && live && !sleeping ? <ActivityIndicator accessibilityLabel="Loading the checks" color={theme.textMuted} style={{ margin: size.pad }} /> : null}
      {checks && !checks.configured ? (
        <EmptyState title="No checks set up" body="This repository has no checks yet. Add them on the computer, in the repository's settings." />
      ) : (
        <ScrollView style={{ flex: 1, borderTopWidth: 1, borderTopColor: theme.line }}>
          {ordered.map((row) => <Row key={row.name} row={row} running={running} />)}
          {rows.length > 0 ? <Text variant="small" style={{ padding: size.pad }}>The full output of each check stays on {link.serverName}. Asking {agent} to fix sends it the logs.</Text> : null}
        </ScrollView>
      )}
      {checks?.configured && operable ? (
        <View style={{ flexDirection: 'row', gap: size.gap, borderTopWidth: 1, borderTopColor: theme.line, paddingHorizontal: 12, paddingTop: 10, paddingBottom: Math.max(insets.bottom, 10) }}>
          {running ? (
            <Button label="Stop the checks" icon={Square} variant="secondary" grow busy={busy === 'stop'} onPress={() => void act('stop')} />
          ) : (
            <>
              <Button label={rows.some((r) => r.result) ? 'Run again' : 'Run checks'} icon={Play} variant={failedRows.length ? 'secondary' : 'primary'} grow={failedRows.length === 0} busy={busy === 'run'} disabled={busy !== null} onPress={() => void act('run')} />
              {failedRows.length > 0 && session ? <Button label={`Ask ${agent} to fix`} icon={Wrench} variant="primary" grow busy={busy === 'fix'} disabled={busy !== null} onPress={() => void act('fix')} /> : null}
            </>
          )}
        </View>
      ) : null}

      <Sheet visible={consent !== null} onClose={() => setConsent(null)} title={`Run these commands on ${link.serverName}?`} kicker={workspace.name}>
        <View style={{ paddingHorizontal: 24, gap: 10, paddingBottom: 12 }}>
          <Text variant="soft">They're new or changed since checks last ran here, so {link.serverName} asks first.</Text>
          {(consent ?? []).map((item) => (
            <View key={item.name} style={{ borderLeftWidth: 3, borderLeftColor: theme.lineStrong, backgroundColor: theme.raised, borderTopRightRadius: 8, borderBottomRightRadius: 8, paddingVertical: 6, paddingHorizontal: 10, gap: 2 }}>
              <Text variant="small">{item.name} · {item.previous ? 'changed' : 'new'}{item.source === 'shared' ? ' · from the repository' : ''}</Text>
              <Text variant="mono" selectable style={{ fontSize: 12.5 }}>{item.command}</Text>
              {item.previous ? <Text variant="small" style={{ fontFamily: mono }}>was: {item.previous}</Text> : null}
            </View>
          ))}
        </View>
        <View style={{ flexDirection: 'row', gap: size.gap, paddingHorizontal: 24 }}>
          <Button label="Not now" variant="secondary" onPress={() => setConsent(null)} />
          <Button label="Allow and run" icon={ShieldCheck} variant="primary" grow busy={busy === 'run'} onPress={() => void act('run', true)} />
        </View>
      </Sheet>
    </Screen>
  )
}

function Row({ row, running }: { row: CheckRow; running: boolean }) {
  const theme = useTheme()
  const result = row.result
  const [mark, word]: [MarkState, string] = result ? WORD[result.status] ?? ['idle', result.status] : running ? ['idle', 'Waiting'] : ['idle', 'Not run']
  const detail = [word, result?.exitCode !== undefined && result.status === 'failed' ? `exit ${result.exitCode}` : '', seconds(result?.durationMs), row.stale && result ? 'before the last changes' : ''].filter(Boolean).join(' · ')
  return (
    <View accessible accessibilityLabel={`${row.name}: ${detail}`} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, minHeight: 56, paddingVertical: 10, paddingHorizontal: size.pad, borderBottomWidth: 1, borderBottomColor: theme.line }}>
      <View style={{ paddingTop: 3 }}><StatusMark state={mark} hideWord label={word} /></View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="body" style={{ fontWeight: '600' }}>{row.name}</Text>
        <Text variant="small" style={{ color: mark === 'failed' ? theme.red : theme.textMuted, fontWeight: mark === 'failed' ? '600' : '400' }}>{detail}</Text>
        <Text variant="mono" numberOfLines={2} style={{ fontSize: 11.5, color: theme.textMuted }}>{row.command}</Text>
      </View>
    </View>
  )
}
