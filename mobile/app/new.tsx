// New chat is a new task: pick who to talk to the way you'd pick a contact (agent · repository · computer), say what to
// do, and send. The computer creates the workspace on its own branch and the phone opens it. Work runs on the computer.
import { useState } from 'react'
import { FlatList, KeyboardAvoidingView, Pressable, View } from 'react-native'
import { useRouter } from 'expo-router'
import { ArrowLeft, ArrowUp, Check, FolderGit2, GitBranch, Laptop, Paperclip, QrCode } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { ComputerLink } from '../src/api/connection'
import { AttachedImages, AttachSheet } from '../src/components/thread/AttachedImages'
import { MAX_IMAGES, usePickedImages } from '../src/components/thread/pickImages'
import { useKeyboardShown } from '../src/components/thread/useKeyboardShown'
import { useLinks } from '../src/store/AppProvider'
import { useComputer } from '../src/store/computerPreference'
import { agentLabel, canOperate, linkState } from '../src/store/format'
import { resolve, spacesOf } from '../src/store/scope'
import { useScope } from '../src/store/scopePreference'
import { mainSession, workspaces } from '../src/store/select'
import { size, useTheme } from '../src/theme'
import { AppBar, Avatar, Button, Chip, EmptyState, IconButton, Screen, Sheet, SheetRow, StatusLine, Text, TextField } from '../src/ui'

type Picker = 'agent' | 'repo' | 'computer' | null

interface Contact {
  link: ComputerLink
  repoId: string
  repoName: string
  agent: string
  model: string
  last: string
}

function messageOf(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Could not start the chat. Try again.'
}

export default function NewChatScreen() {
  const router = useRouter()
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const keyboard = useKeyboardShown()
  const links = useLinks()
  const operable = links.filter(canOperate)

  // New chat starts in the repository the list is narrowed to, if it is.
  const scope = useScope()
  const inRepo = resolve(scope, spacesOf(links, workspaces(links))).repo
  // Or on the computer the list shows, with more than one paired.
  const shown = useComputer()
  const [pickedComputer, setPickedComputer] = useState<string | null>(inRepo?.link.computer.id ?? shown)
  const [pickedRepo, setPickedRepo] = useState<string | null>(inRepo?.repo.id ?? null)
  // An index into the computer's default models; null is its first, which a new workspace starts from anyway.
  const [pickedLoadout, setPickedLoadout] = useState<number | null>(null)
  const [prompt, setPrompt] = useState('')
  const [picker, setPicker] = useState<Picker>(null)
  const [attach, setAttach] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { images, picking, full, add: addImages, remove: removeImage } = usePickedImages(setError)

  // The first operable computer is the default; a computer that drops off the phone falls back to it.
  const link = operable.find((l) => l.computer.id === pickedComputer) ?? operable[0] ?? null
  const repos = link?.snapshot?.repos ?? []
  const repo = repos.find((r) => r.id === pickedRepo) ?? repos[0] ?? null
  const loadouts = link?.snapshot?.settings?.loadouts ?? []
  const loadoutIndex = pickedLoadout !== null && pickedLoadout < loadouts.length ? pickedLoadout : 0
  const loadout = loadouts[loadoutIndex] ?? null

  const back = <IconButton icon={ArrowLeft} label="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />

  // Recent: the agent · repository · computer combinations already in use, newest first.
  const seen = new Set<string>()
  const contacts: Contact[] = []
  for (const entry of workspaces(operable)) {
    const session = mainSession(entry)
    if (!entry.repo || !session) continue
    const key = `${entry.link.computer.id}|${entry.repo.id}|${session.agent}`
    if (seen.has(key)) continue
    seen.add(key)
    contacts.push({ link: entry.link, repoId: entry.repo.id, repoName: entry.repo.name, agent: session.agent, model: session.model, last: entry.workspace.name })
    if (contacts.length === 6) break
  }

  const chooseComputer = (id: string) => {
    setPickedComputer(id)
    setPickedRepo(null)
    setPickedLoadout(null)
  }
  const chooseContact = (c: Contact) => {
    setPickedComputer(c.link.computer.id)
    setPickedRepo(c.repoId)
    const at = (c.link.snapshot?.settings?.loadouts ?? []).findIndex((l) => l.agent === c.agent)
    setPickedLoadout(at >= 0 ? at : null)
  }

  const start = async () => {
    if (!link || !repo || !prompt.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      // The workspace doesn't exist yet: attachments wait in the computer's staging folder and are copied in with the prompt.
      const attachments: string[] = []
      for (const image of images) attachments.push(await link.call('stageAttachment', image.name, image.base64))
      const options = { prompt: prompt.trim(), ...(loadoutIndex > 0 && loadout ? { loadout } : {}), ...(attachments.length > 0 ? { attachments } : {}) }
      const ws = await link.call('createWorkspace', repo.id, options)
      router.replace({ pathname: '/workspace/[computerId]/[workspaceId]', params: { computerId: link.computer.id, workspaceId: ws.id } })
    } catch (err) {
      setError(messageOf(err))
      setBusy(false)
    }
  }

  if (operable.length === 0) {
    return (
      <Screen edges={['top']}>
        <AppBar left={back} title="New chat" />
        <EmptyState
          icon={Laptop}
          title="No computer can start work from this phone"
          body="A computer must be reachable and let this phone operate it."
          action={<Button label="Computers" variant="primary" onPress={() => router.push('/computers')} />}
        />
      </Screen>
    )
  }

  const agentName = loadout ? agentLabel(loadout.agent, loadout.model) : 'Default agent'
  const sendable = prompt.trim() !== '' && repo !== null && !busy

  return (
    <Screen edges={['top']}>
      {/* Padding on Android too: it draws edge to edge, so the window no longer shrinks for the keyboard. */}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <AppBar left={back} title="New chat" />
        {error ? <StatusLine text={error} tone="error" /> : null}

        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: size.gap, paddingHorizontal: size.pad, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: theme.line }}>
          <Text variant="muted" style={{ width: 26 }}>To</Text>
          <Chip label={agentName} menu leading={<Avatar agent={loadout?.agent ?? 'claude'} size="xs" />} accessibilityLabel={`Agent: ${agentName}. Change`} onPress={() => setPicker('agent')} />
          <Chip label={repo?.name ?? 'No repository'} menu leading={<FolderGit2 size={16} color={theme.textSoft} strokeWidth={2} />} accessibilityLabel={`Repository: ${repo?.name ?? 'none'}. Change`} onPress={() => setPicker('repo')} />
          <Chip label={link?.serverName ?? 'Computer'} menu leading={<Laptop size={16} color={theme.textSoft} strokeWidth={2} />} accessibilityLabel={`Computer: ${link?.serverName ?? 'none'}. Change`} onPress={() => setPicker('computer')} />
        </View>

        <FlatList
          data={contacts}
          keyExtractor={(c) => `${c.link.computer.id}|${c.repoId}|${c.agent}`}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={contacts.length > 0 ? <Text variant="label" style={{ paddingHorizontal: size.pad, paddingTop: 14, paddingBottom: 2 }}>RECENT</Text> : undefined}
          renderItem={({ item }) => {
            const selected = link?.computer.id === item.link.computer.id && repo?.id === item.repoId && loadout?.agent === item.agent
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${agentLabel(item.agent, item.model)}, ${item.repoName}, ${item.link.serverName}, last ${item.last}${selected ? ', selected' : ''}`}
                onPress={() => chooseContact(item)}
                style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64, paddingVertical: 10, paddingHorizontal: size.pad, backgroundColor: selected ? theme.selected : 'transparent' }, pressed && { opacity: 0.7 }]}
              >
                <Avatar agent={item.agent} computer={links.length > 1} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text variant="body" numberOfLines={1} style={{ fontWeight: '600', fontSize: 15 }}>{agentLabel(item.agent, item.model)} · {item.repoName}</Text>
                  <Text variant="small" numberOfLines={1}>{item.link.serverName} · last: {item.last}</Text>
                </View>
                {selected ? <Check size={20} color={theme.text} strokeWidth={2.2} /> : null}
              </Pressable>
            )
          }}
          ListFooterComponent={
            <Pressable accessibilityRole="button" accessibilityLabel="Pair a computer. Scan the code Foreman shows on it" onPress={() => router.push('/pair')} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64, paddingVertical: 10, paddingHorizontal: size.pad }, pressed && { opacity: 0.7 }]}>
              <View style={{ width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderStyle: 'dashed', borderColor: theme.control, alignItems: 'center', justifyContent: 'center' }}>
                <QrCode size={18} color={theme.textSoft} strokeWidth={2} />
              </View>
              <View style={{ flex: 1 }}>
                <Text variant="body" style={{ fontWeight: '600', fontSize: 15 }}>Pair a computer</Text>
                <Text variant="small">Scan the code Foreman shows on it</Text>
              </View>
            </Pressable>
          }
          style={{ flex: 1 }}
        />

        <View style={{ borderTopWidth: 1, borderTopColor: theme.line, backgroundColor: theme.bg, paddingTop: 8, paddingHorizontal: 12, paddingBottom: keyboard ? 10 : Math.max(insets.bottom, 10) }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 6, paddingBottom: 8 }}>
            <GitBranch size={12} color={theme.textMuted} strokeWidth={2} />
            <Text variant="small">Starts a new workspace on its own branch, on {link?.serverName ?? 'the computer'}</Text>
          </View>
          <AttachedImages images={images} onRemove={removeImage} disabled={busy} />
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: size.gap }}>
            <IconButton icon={Paperclip} label={full ? `Up to ${MAX_IMAGES} attachments` : 'Attach a screenshot, photo or file'} disabled={picking || busy || full} onPress={() => setAttach(true)} />
            <View style={{ flex: 1 }}>
              <TextField shape="pill" hideLabel autoFocus label="What should the agent do?" placeholder="What should the agent do?" value={prompt} onChangeText={setPrompt} multiline />
            </View>
            <IconButton icon={ArrowUp} label={busy ? 'Starting…' : `Start on ${link?.serverName ?? 'the computer'}`} variant={sendable ? 'filled' : 'tonal'} disabled={!sendable} onPress={() => void start()} />
          </View>
        </View>
      </KeyboardAvoidingView>

      <AttachSheet visible={attach} onClose={() => setAttach(false)} room={MAX_IMAGES - images.length} onPick={(source) => void addImages(source)} />
      <Sheet visible={picker === 'agent'} onClose={() => setPicker(null)} title="Agent" kicker={link?.serverName}>
        {loadouts.length === 0 ? (
          <SheetRow title="Default agent" subtitle="The computer's first model" selected onPress={() => setPicker(null)} />
        ) : (
          loadouts.map((l, i) => (
            <SheetRow
              key={`${l.agent}-${l.model}-${i}`}
              title={agentLabel(l.agent, l.model)}
              subtitle={i === 0 ? 'The computer\'s default' : l.fast ? 'Fast mode' : undefined}
              selected={i === loadoutIndex}
              onPress={() => { setPickedLoadout(i); setPicker(null) }}
            />
          ))
        )}
      </Sheet>
      <Sheet visible={picker === 'repo'} onClose={() => setPicker(null)} title="Repository" kicker={link?.serverName}>
        {repos.length === 0 ? <Text variant="muted" style={{ paddingHorizontal: 24, paddingVertical: 12 }}>{link?.serverName} has no repositories yet. Add one on it first.</Text> : null}
        {repos.map((r) => <SheetRow key={r.id} icon={FolderGit2} title={r.name} selected={r.id === repo?.id} onPress={() => { setPickedRepo(r.id); setPicker(null) }} />)}
      </Sheet>
      <Sheet visible={picker === 'computer'} onClose={() => setPicker(null)} title="Computer">
        {operable.map((l) => (
          <SheetRow
            key={l.computer.id}
            icon={Laptop}
            title={l.serverName}
            subtitle={linkState(l).word}
            selected={l.computer.id === link?.computer.id}
            onPress={() => { chooseComputer(l.computer.id); setPicker(null) }}
          />
        ))}
      </Sheet>
    </Screen>
  )
}
