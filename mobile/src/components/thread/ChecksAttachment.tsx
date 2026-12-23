// The repository's own checks (typecheck, tests, build, set in .foreman/settings.toml and run on the computer) as an
// attachment under the changes: how the last run went, worded and marked, opening the Checks screen.
import { Pressable, View } from 'react-native'
import { ChevronRight, ListChecks } from 'lucide-react-native'
import type { Workspace } from '@shared/types'
import { size, useTheme } from '../../theme'
import { StatusMark, Text, type MarkState } from '../../ui'

export interface ChecksSummary {
  mark: MarkState
  text: string
}

/** What the workspace's checks say now, or null when none ran and none are running. */
export function checksSummary(workspace: Workspace): ChecksSummary | null {
  const checks = workspace.checks
  const auto = workspace.autoChecks?.state
  if (checks?.running || auto === 'running') return { mark: 'working', text: 'Checks running' }
  if (auto === 'needs-approval') return { mark: 'needs-you', text: 'Checks wait for your OK' }
  if (!checks || checks.results.length === 0) return null
  const failed = checks.results.filter((r) => r.status !== 'passed' && r.status !== 'running').length
  const passed = checks.results.filter((r) => r.status === 'passed').length
  const stale = checks.stale ? ' · from before the last changes' : ''
  if (failed > 0) return { mark: 'failed', text: `${failed} failed · ${passed} passed${stale}` }
  return { mark: 'ready', text: `${passed} of ${checks.results.length} passed${stale}` }
}

export function ChecksAttachment({ summary, onOpen }: { summary: ChecksSummary; onOpen(): void }) {
  const theme = useTheme()
  return (
    <View style={{ paddingLeft: 32, paddingVertical: 2, width: '92%' }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Checks: ${summary.text}. Open the checks`}
        onPress={onOpen}
        style={({ pressed }) => [{ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: theme.panel, borderWidth: 1, borderColor: theme.line, borderRadius: 14, paddingVertical: 8, paddingLeft: 12, paddingRight: 8 }, pressed && { opacity: 0.7 }]}
      >
        <View style={{ width: 34, height: 34, borderRadius: 8, backgroundColor: theme.raised, alignItems: 'center', justifyContent: 'center' }}>
          <ListChecks size={16} color={theme.textSoft} strokeWidth={2} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text variant="body" style={{ fontWeight: '600' }}>Checks</Text>
          <StatusMark state={summary.mark} label={summary.text} />
        </View>
        <Text variant="muted" style={{ color: theme.blue, fontWeight: '600', fontSize: size.textSm }}>Open</Text>
        <ChevronRight size={16} color={theme.blue} strokeWidth={2.2} />
      </Pressable>
    </View>
  )
}
