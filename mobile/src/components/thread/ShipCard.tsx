// The next step for finished work, as the last thing in the conversation: commit and push, open the pull request, see its
// CI, merge. The computer decides the step and names it (GitStatus.primary, the desktop's top bar reads the same); this
// card only offers it. Steps that need judgement (the commit message, the pull request's text, fixing CI) are messages
// to the agent, so they show up in the chat as a short turn. Merge asks first.
import { useState } from 'react'
import { Linking, Pressable, View } from 'react-native'
import { ExternalLink, GitBranch, GitCommitHorizontal, GitMerge, GitPullRequest, MoreHorizontal, RefreshCw, RotateCcw, Upload, Wrench, type LucideIcon } from 'lucide-react-native'
import type { GitActionKind, GitStatus, PrCheck, Session, Workspace } from '@shared/types'
import type { ComputerLink } from '../../api/connection'
import { agentName, errorText } from '../../store/format'
import { mono, size, useTheme } from '../../theme'
import { Avatar, Button, Sheet, SheetRow, StatusLine, StatusMark, Text, type MarkState } from '../../ui'

export interface ShipCardProps {
  link: ComputerLink
  workspace: Workspace
  session: Session
  status: GitStatus
  onRefresh(): Promise<void>
  /** The pull request is merged: put the workspace away (the archive sheet). */
  onArchive(): void
}

/** The steps the phone takes itself. Opening a browser on the computer (create-pr-web, open-pr) is the computer's. */
const PHONE_ACTIONS: readonly GitActionKind[] = ['commit-and-push', 'create-pr', 'create-draft-pr', 'push', 'pull', 'merge', 'automerge', 'ready-for-review', 'rerun-checks', 'fix-errors', 'resolve-conflicts', 'archive']

const PASSING: PrCheck['state'][] = ['success', 'skipped', 'neutral']

function tone(primary: GitStatus['primary']): MarkState {
  switch (primary.tone) {
    case 'green': return 'ready'
    case 'red': return 'failed'
    case 'amber': return 'working'
    case 'purple': return 'done'
    default: return primary.action ? 'needs-you' : 'idle'
  }
}

/** Whether the status is worth a card: there is something on the branch, or a pull request. */
export function shipWorthy(status: GitStatus): boolean {
  return Boolean(status.pr) || status.uncommitted > 0 || status.aheadBase > 0
}

export function ShipCard({ link, workspace, session, status, onRefresh, onArchive }: ShipCardProps) {
  const theme = useTheme()
  const [busy, setBusy] = useState<GitActionKind | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [more, setMore] = useState(false)
  const [confirm, setConfirm] = useState(false)

  const gitlab = status.scm?.kind === 'gitlab'
  const pr = status.pr
  const prWord = gitlab ? 'merge request' : 'pull request'
  const prMark = gitlab ? '!' : '#'
  const agent = agentName(session.agent)
  const primary = status.primary
  const action = primary.action && PHONE_ACTIONS.includes(primary.action) ? primary.action : null

  const run = async (kind: GitActionKind) => {
    if (kind === 'archive') { onArchive(); return }
    if (kind === 'merge') { setConfirm(true); return }
    setBusy(kind)
    setFailure(null)
    try {
      await link.call('gitAction', workspace.id, kind, session.id)
      await onRefresh()
    } catch (err) {
      setFailure(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const merge = async () => {
    setBusy('merge')
    setFailure(null)
    try {
      await link.call('gitAction', workspace.id, 'merge', session.id)
      setConfirm(false)
      await onRefresh()
    } catch (err) {
      setFailure(errorText(err))
      setConfirm(false)
    } finally {
      setBusy(null)
    }
  }

  const words: Partial<Record<GitActionKind, [string, LucideIcon]>> = {
    'commit-and-push': [primary.label, GitCommitHorizontal],
    'create-pr': [`Create ${prWord}`, GitPullRequest],
    push: ['Push', Upload],
    pull: ['Pull', RefreshCw],
    'ready-for-review': ['Mark ready for review', GitPullRequest],
    'fix-errors': [`Ask ${agent} to fix`, Wrench],
    'resolve-conflicts': [`Ask ${agent} to resolve`, Wrench],
    automerge: ['Merge when it passes', GitMerge],
    merge: [pr ? `Merge ${prMark}${pr.number}` : 'Merge', GitMerge],
    archive: ['Archive…', GitMerge]
  }
  const [label, Icon] = action ? words[action] ?? [primary.label, GitBranch] : [primary.label, GitBranch]

  // What else fits now, behind ⋯.
  const extras: { kind: GitActionKind | 'open'; title: string; subtitle?: string; icon: LucideIcon }[] = []
  if (action === 'create-pr') extras.push({ kind: 'create-draft-pr', title: `Create a draft ${prWord}`, subtitle: `${agent} writes it; it isn't ready for review yet`, icon: GitPullRequest })
  if (pr && pr.checks.some((c) => c.state === 'failure')) extras.push({ kind: 'rerun-checks', title: 'Rerun the failed checks', subtitle: gitlab ? 'Retries the failed jobs' : 'Reruns the failed GitHub Actions runs', icon: RotateCcw })
  if (pr && pr.state === 'OPEN' && !pr.autoMerge && action !== 'automerge' && pr.checks.some((c) => c.state === 'pending')) extras.push({ kind: 'automerge', title: 'Merge when it passes', subtitle: 'Turns on auto-merge', icon: GitMerge })
  if (status.behind > 0 && action !== 'pull') extras.push({ kind: 'pull', title: 'Pull', subtitle: `${status.behind} new on the remote branch`, icon: RefreshCw })
  if (pr?.url) extras.push({ kind: 'open', title: gitlab ? 'Open on GitLab' : 'Open on GitHub', subtitle: 'In this phone’s browser', icon: ExternalLink })

  const checks = pr?.checks ?? []
  const failed = checks.filter((c) => c.state === 'failure')
  const pending = checks.filter((c) => c.state === 'pending')
  const passed = checks.filter((c) => PASSING.includes(c.state))
  const where = `${status.branch} → ${pr?.baseRefName ?? status.baseRef.replace(/^origin\//, '')}`
  const title = pr ? `${prMark}${pr.number} ${pr.title}` : status.uncommitted > 0 || status.aheadBase > 0 ? 'Ready to ship' : primary.label
  const detail = pr
    ? `${pr.state === 'MERGED' ? 'Merged' : pr.state === 'CLOSED' ? 'Closed' : pr.isDraft ? 'Draft' : 'Open'} · ${where}`
    : [status.uncommitted > 0 ? `${status.uncommitted} ${status.uncommitted === 1 ? 'file' : 'files'} not committed` : status.aheadBase > 0 ? `${status.aheadBase} ${status.aheadBase === 1 ? 'commit' : 'commits'}` : '', where].filter(Boolean).join(' · ')
  const HeadIcon = pr?.state === 'MERGED' ? GitMerge : pr ? GitPullRequest : GitBranch
  const archiveOnMerge = link.snapshot?.repoSettings?.[workspace.repoId]?.values?.archiveOnMerge === true
  const review = pr?.reviewDecision === 'APPROVED' ? 'Approved' : pr?.reviewDecision === 'CHANGES_REQUESTED' ? 'Changes requested' : pr?.reviewDecision === 'REVIEW_REQUIRED' ? 'Review required' : null

  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, width: '100%', paddingVertical: 2 }}>
      <View style={{ width: 24 }}><Avatar agent={session.agent} size="xs" /></View>
      <View accessibilityLabel={`${title}. ${detail}. ${primary.label}`} style={{ flex: 1, minWidth: 0, backgroundColor: theme.panel, borderWidth: 1, borderColor: theme.lineStrong, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderBottomRightRadius: 18, borderBottomLeftRadius: 4, overflow: 'hidden' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 11, paddingHorizontal: 13, paddingBottom: 6 }}>
          <HeadIcon size={20} color={theme.textSoft} strokeWidth={2} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text variant="body" numberOfLines={2} style={{ fontWeight: '600', fontSize: 15 }}>{title}</Text>
            <Text variant="small" numberOfLines={2} style={{ fontFamily: undefined }}>{detail}</Text>
          </View>
          {pr?.url ? (
            <Pressable accessibilityRole="link" accessibilityLabel={gitlab ? 'Open on GitLab' : 'Open on GitHub'} hitSlop={8} onPress={() => void Linking.openURL(pr.url)} style={({ pressed }) => [{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }, pressed && { opacity: 0.6 }]}>
              <ExternalLink size={18} color={theme.textSoft} strokeWidth={2} />
            </Pressable>
          ) : null}
        </View>
        <View style={{ paddingHorizontal: 13, paddingBottom: 10, gap: 6 }}>
          {primary.tone || !action ? <StatusMark state={tone(primary)} label={primary.label} /> : null}
          {checks.length > 0 ? (
            <Text variant="small">
              {[failed.length ? `${failed.length} failed` : '', pending.length ? `${pending.length} running` : '', `${passed.length} of ${checks.length} passed`].filter(Boolean).join(' · ')}
            </Text>
          ) : null}
          {failed.slice(0, 3).map((c) => (
            <View key={c.name} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <StatusMark state="failed" hideWord label="Failed" />
              <Text variant="soft" numberOfLines={1} style={{ flex: 1, fontSize: size.textSm, fontFamily: mono }}>{c.name}</Text>
            </View>
          ))}
          {failed.length > 3 ? <Text variant="small">and {failed.length - 3} more</Text> : null}
          {status.prProblem ? <Text variant="small" style={{ color: theme.amber }}>{status.prProblem.message}</Text> : null}
        </View>
        {failure ? <StatusLine tone="error" text={failure} /> : null}
        {action || extras.length > 0 ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: size.gap, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 12, borderTopWidth: 1, borderTopColor: theme.line }}>
            {action ? <Button label={label} icon={Icon} variant="primary" grow busy={busy === action} disabled={busy !== null} onPress={() => void run(action)} /> : <View style={{ flex: 1 }} />}
            {extras.length > 0 ? (
              <Pressable accessibilityRole="button" accessibilityLabel="More git actions" onPress={() => setMore(true)} style={({ pressed }) => [{ width: size.control, height: size.control, borderRadius: size.control / 2, borderWidth: 1, borderColor: theme.control, alignItems: 'center', justifyContent: 'center' }, pressed && { opacity: 0.7 }]}>
                <MoreHorizontal size={20} color={theme.text} strokeWidth={2} />
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>

      <Sheet visible={more} onClose={() => setMore(false)} title="Git" kicker={`${workspace.name} · ${link.serverName}`}>
        {extras.map((extra) => (
          <SheetRow
            key={extra.kind}
            icon={extra.icon}
            title={extra.title}
            subtitle={extra.subtitle}
            onPress={() => {
              setMore(false)
              if (extra.kind === 'open') { if (pr?.url) void Linking.openURL(pr.url) } else void run(extra.kind)
            }}
          />
        ))}
        <SheetRow icon={RefreshCw} title="Check again" subtitle="Reads the branch and the pull request now" onPress={() => { setMore(false); void onRefresh() }} />
      </Sheet>

      <Sheet visible={confirm} onClose={() => setConfirm(false)} title={pr ? `Merge ${prMark}${pr.number} into ${pr.baseRefName}?` : 'Merge?'} kicker={`${link.serverName} · ${workspace.name}`}>
        <View style={{ paddingHorizontal: 24, gap: 8, paddingBottom: 12 }}>
          {checks.length > 0 ? <Text variant="soft">{failed.length ? `${failed.length} of ${checks.length} checks failed` : pending.length ? `${pending.length} of ${checks.length} checks still running` : `${passed.length} of ${checks.length} checks passed`}</Text> : <Text variant="soft">No checks ran on it</Text>}
          {review ? <Text variant="soft">Review: {review}</Text> : null}
          <Text variant="soft">Merged the way the repository on {gitlab ? 'GitLab' : 'GitHub'} is set to.</Text>
          {archiveOnMerge ? <Text variant="soft">Then archives this workspace, as the repository is set to.</Text> : null}
        </View>
        <View style={{ flexDirection: 'row', gap: size.gap, paddingHorizontal: 24 }}>
          <Button label="Cancel" variant="secondary" onPress={() => setConfirm(false)} />
          <Button label={pr ? `Merge ${prMark}${pr.number}` : 'Merge'} icon={GitMerge} variant="primary" grow busy={busy === 'merge'} onPress={() => void merge()} />
        </View>
      </Sheet>
    </View>
  )
}
