// What a person can do to a workspace from the phone: rename it, pin it, mark it with labels, archive it (with Undo). One
// sheet for all of them, opened by a long press on its conversation or from the workspace's own menu, and the two
// steps that need more than a tap (the new name, what archiving does) in their own sheets.
import { useEffect, useState } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { Archive, Check, FolderGit2, Pencil, Pin, Save, Square, Terminal, Upload } from 'lucide-react-native'
import type { ArchivePreview, Workspace, WorkspacePatch } from '@shared/types'
import type { ComputerLink } from '../api/connection'
import { asleep, canOperate, errorText } from '../store/format'
import { showNotice } from '../store/notice'
import { size, useTheme } from '../theme'
import { Button, Chip, Sheet, SheetRow, SheetSwitch, StatusLine, Text, TextField } from '../ui'
import { labelIcon, labelList, toggledLabels } from './labels'

export type WorkspaceSheet = 'menu' | 'rename' | 'archive'

export interface WorkspaceActionsProps {
  link: ComputerLink
  workspace: Workspace
  /** Which sheet is open; null for none. */
  open: WorkspaceSheet | null
  onOpen(sheet: WorkspaceSheet | null): void
  /** After it is archived: the workspace screen goes back to the list. */
  onArchived?(): void
}

export function WorkspaceActions({ link, workspace, open, onOpen, onArchived }: WorkspaceActionsProps) {
  const theme = useTheme()
  const [failure, setFailure] = useState<string | null>(null)
  const operable = canOperate(link)
  const labels = labelList(link.snapshot)
  const close = () => { setFailure(null); onOpen(null) }

  const update = async (patch: WorkspacePatch) => {
    setFailure(null)
    try {
      await link.call('updateWorkspace', workspace.id, patch)
    } catch (err) {
      setFailure(errorText(err))
    }
  }

  return (
    <>
      <Sheet visible={open === 'menu'} onClose={close} title={workspace.name} kicker={`${link.serverName} · ${link.snapshot?.repos.find((r) => r.id === workspace.repoId)?.name ?? ''}`}>
        {failure ? <StatusLine tone="error" text={failure} /> : null}
        {!operable ? <Text variant="muted" style={{ paddingHorizontal: 24, paddingBottom: 12 }}>This phone can watch {link.serverName} but not change it.</Text> : null}
        <SheetRow icon={Pencil} title="Rename" disabled={!operable} onPress={() => onOpen('rename')} />
        <SheetSwitch icon={Pin} title="Pin to the top" subtitle="Stays above the rest of its group" value={Boolean(workspace.pinned)} disabled={!operable} onChange={(pinned) => void update({ pinned })} />
        {labels.length > 0 ? (
          <View accessibilityRole="none" style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 16, paddingHorizontal: 24, paddingVertical: 12, borderTopWidth: 1, borderTopColor: theme.line }}>
            <View style={{ flex: 1, gap: 8 }}>
              <Text variant="body" style={{ fontWeight: '600' }}>Labels</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: size.gap }}>
                {labels.map((label) => {
                  const Icon = labelIcon(label)
                  const on = (workspace.labels ?? []).includes(label.id)
                  return (
                    <Chip
                      key={label.id}
                      label={label.name}
                      selected={on}
                      disabled={!operable}
                      leading={<Icon size={15} color={on ? theme.text : theme.textSoft} strokeWidth={2} />}
                      accessibilityLabel={`Label ${label.name}`}
                      onPress={() => void update({ labels: toggledLabels(workspace, link.snapshot, label.id) })}
                    />
                  )
                })}
              </View>
            </View>
          </View>
        ) : null}
        <SheetRow
          icon={Archive}
          title="Archive…"
          subtitle={workspace.prInfo?.state === 'MERGED' ? 'Merged: nothing left to do here' : 'Put it away; it can come back'}
          disabled={!operable}
          onPress={() => onOpen('archive')}
        />
      </Sheet>
      <RenameSheet link={link} workspace={workspace} visible={open === 'rename'} onClose={close} />
      <ArchiveSheet link={link} workspace={workspace} visible={open === 'archive'} onClose={close} onArchived={onArchived} />
    </>
  )
}

function RenameSheet({ link, workspace, visible, onClose }: { link: ComputerLink; workspace: Workspace; visible: boolean; onClose(): void }) {
  const theme = useTheme()
  const [name, setName] = useState(workspace.name)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  useEffect(() => {
    if (visible) { setName(workspace.name); setFailure(null) }
  }, [visible, workspace.name])
  const save = async () => {
    const next = name.trim()
    if (!next || busy) return
    if (next === workspace.name) { onClose(); return }
    setBusy(true)
    try {
      await link.call('updateWorkspace', workspace.id, { name: next })
      onClose()
    } catch (err) {
      setFailure(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet visible={visible} onClose={onClose} title="Rename workspace" kicker={workspace.name}>
      <View style={{ paddingHorizontal: 24, gap: 12, paddingBottom: 4 }}>
        <Text variant="soft">The name in Foreman. The branch keeps its name.</Text>
        <TextField label="Name" value={name} onChangeText={setName} autoFocus onSubmitEditing={() => void save()} />
        {failure ? <Text variant="small" style={{ color: theme.red }}>{failure}</Text> : null}
        <View style={{ flexDirection: 'row', gap: size.gap, justifyContent: 'flex-end' }}>
          <Button label="Cancel" variant="quiet" onPress={onClose} />
          <Button label="Rename" variant="primary" busy={busy} disabled={!name.trim()} onPress={() => void save()} />
        </View>
      </View>
    </Sheet>
  )
}

type PreviewLoad = { state: 'idle' } | { state: 'loading' } | { state: 'ready'; preview: ArchivePreview } | { state: 'failed'; message: string }

function ArchiveSheet({ link, workspace, visible, onClose, onArchived }: { link: ComputerLink; workspace: Workspace; visible: boolean; onClose(): void; onArchived?(): void }) {
  const theme = useTheme()
  const [load, setLoad] = useState<PreviewLoad>({ state: 'idle' })
  const [deleteBranch, setDeleteBranch] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ text: string; anyway: boolean } | null>(null)
  const sleeping = asleep(workspace)

  useEffect(() => {
    if (!visible) return
    setDeleteBranch(false)
    setFailure(null)
    // A sleeping sandbox isn't woken just to say what archiving it would do.
    if (sleeping) { setLoad({ state: 'idle' }); return }
    let current = true
    setLoad({ state: 'loading' })
    link.call('archivePreview', workspace.id).then(
      (preview) => { if (current) setLoad({ state: 'ready', preview }) },
      (err: unknown) => { if (current) setLoad({ state: 'failed', message: errorText(err, 'Could not read what archiving would do.') }) }
    )
    return () => { current = false }
  }, [visible, sleeping, link, workspace.id])

  const archive = async (anyway: boolean) => {
    if (busy) return
    setBusy(true)
    setFailure(null)
    try {
      const outcome = await link.call('archiveWorkspace', workspace.id, deleteBranch, { stopTabs: true, ...(anyway ? { anyway: true } : {}) })
      if (!outcome.ok) {
        setFailure({ text: `${outcome.step === 'checkpoint' ? 'Saving the uncommitted work' : 'The archive script'} failed: ${outcome.detail}`, anyway: true })
        return
      }
      onClose()
      onArchived?.()
      const id = workspace.id
      showNotice({
        text: `Archived ${workspace.name}`,
        icon: Archive,
        action: {
          label: 'Undo',
          onPress: () => {
            link.call('unarchiveWorkspace', id).catch((err: unknown) => showNotice({ text: errorText(err, `Could not bring ${workspace.name} back.`) }))
          }
        }
      })
    } catch (err) {
      setFailure({ text: errorText(err), anyway: false })
    } finally {
      setBusy(false)
    }
  }

  const preview = load.state === 'ready' ? load.preview : null
  const lines: { icon: typeof Archive; text: string }[] = []
  if (preview) {
    if (preview.running.length > 0) lines.push({ icon: Square, text: preview.running.length === 1 ? 'Stops the chat that is working' : `Stops the ${preview.running.length} chats that are working` })
    if (preview.terminals > 0) lines.push({ icon: Terminal, text: preview.terminals === 1 ? 'Stops its terminal' : `Stops its ${preview.terminals} terminals` })
    if (preview.uncommitted !== null && preview.uncommitted > 0) lines.push({ icon: Save, text: `Saves ${preview.uncommitted} uncommitted ${preview.uncommitted === 1 ? 'file' : 'files'} as a checkpoint` })
    if (preview.unpushed && preview.unpushed.count > 0) lines.push({ icon: Upload, text: `${preview.unpushed.count} ${preview.unpushed.count === 1 ? 'commit is' : 'commits are'} not on ${preview.unpushed.against}` })
    if (preview.hasArchiveScript) lines.push({ icon: Terminal, text: 'Runs the repository’s archive script' })
    lines.push({ icon: FolderGit2, text: preview.kind === 'worktree' ? 'Removes the folder; its chats stay in Archived' : 'Leaves the folder as it is; its chats stay in Archived' })
  }
  const merged = workspace.prInfo?.state === 'MERGED'

  return (
    <Sheet visible={visible} onClose={onClose} title={`Archive ${workspace.name}?`} kicker={link.serverName}>
      <View style={{ paddingHorizontal: 24, gap: 6, paddingBottom: 8 }}>
        {load.state === 'loading' ? <ActivityIndicator accessibilityLabel="Reading what archiving would do" color={theme.textMuted} style={{ alignSelf: 'flex-start' }} /> : null}
        {load.state === 'failed' ? <Text variant="small" style={{ color: theme.red }}>{load.message}</Text> : null}
        {sleeping ? <Text variant="soft">Its sandbox stops and its chats stay in Archived.</Text> : null}
        {lines.map((line) => (
          <View key={line.text} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 26 }}>
            <line.icon size={16} color={theme.textMuted} strokeWidth={2} />
            <Text variant="soft" style={{ flex: 1, fontSize: size.textSm + 0.5 }}>{line.text}</Text>
          </View>
        ))}
      </View>
      {workspace.cloud ? null : (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel={`Also delete the branch ${workspace.branch}`}
          accessibilityState={{ checked: deleteBranch }}
          onPress={() => setDeleteBranch((v) => !v)}
          style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, minHeight: size.touch, paddingHorizontal: 24, paddingVertical: 8 }, pressed && { opacity: 0.7 }]}
        >
          <View style={{ width: 22, height: 22, marginTop: 1, borderRadius: 4, borderWidth: 2, borderColor: deleteBranch ? theme.primary : theme.control, backgroundColor: deleteBranch ? theme.primary : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
            {deleteBranch ? <Check size={15} color={theme.onPrimary} strokeWidth={3} /> : null}
          </View>
          <View style={{ flex: 1 }}>
            <Text variant="body">Also delete the branch <Text variant="mono">{workspace.branch}</Text></Text>
            <Text variant="small">{merged ? 'It is merged, so nothing is lost.' : 'Undo can still bring the work back, from the archive’s last commit.'}</Text>
          </View>
        </Pressable>
      )}
      {failure ? <View style={{ paddingTop: 4 }}><StatusLine tone="error" text={failure.text} /></View> : null}
      <View style={{ flexDirection: 'row', gap: size.gap, paddingHorizontal: 24, paddingTop: 8 }}>
        <Button label="Cancel" variant="secondary" onPress={onClose} />
        {failure?.anyway ? (
          <Button label="Archive anyway" variant="danger" grow busy={busy} onPress={() => void archive(true)} />
        ) : (
          <Button label="Archive" variant="primary" icon={Archive} grow busy={busy} disabled={load.state === 'loading'} onPress={() => void archive(false)} />
        )}
      </View>
    </Sheet>
  )
}
