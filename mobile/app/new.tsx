// New workspace from the phone: pick an operable computer and one of its repositories, say what the agent should do, and
// the computer creates the workspace. The phone then opens it. Work runs on the computer, never here.
import { useState } from 'react'
import { View } from 'react-native'
import { useRouter } from 'expo-router'
import { ChevronLeft, Laptop } from 'lucide-react-native'
import { useLinks } from '../src/store/AppProvider'
import { canOperate } from '../src/store/format'
import { size, useTheme } from '../src/theme'
import { AppBar, Button, Chip, EmptyState, IconButton, Screen, StatusLine, Text, TextField } from '../src/ui'

function messageOf(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Could not start the workspace. Try again.'
}

export default function NewWorkspaceScreen() {
  const router = useRouter()
  const theme = useTheme()
  const links = useLinks()
  const operable = links.filter(canOperate)

  const [pickedComputer, setPickedComputer] = useState<string | null>(null)
  const [pickedRepo, setPickedRepo] = useState<string | null>(null)
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // The first operable computer is the default; a computer that drops off the phone falls back to it.
  const link = operable.find((l) => l.computer.id === pickedComputer) ?? operable[0] ?? null
  const repos = link?.snapshot?.repos ?? []
  const repo = repos.find((r) => r.id === pickedRepo) ?? repos[0] ?? null

  const chooseComputer = (id: string) => {
    setPickedComputer(id)
    setPickedRepo(null)
  }

  const start = async () => {
    if (!link || !repo || !prompt.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const ws = await link.call('createWorkspace', repo.id, { prompt: prompt.trim() })
      router.replace({ pathname: '/workspace/[computerId]/[workspaceId]', params: { computerId: link.computer.id, workspaceId: ws.id } })
    } catch (err) {
      setError(messageOf(err))
      setBusy(false)
    }
  }

  const back = <IconButton icon={ChevronLeft} label="Back" onPress={() => router.back()} />

  if (operable.length === 0) {
    return (
      <Screen>
        <AppBar title="New workspace" left={back} />
        <EmptyState
          icon={Laptop}
          title="No computer can start work from this phone"
          body="A computer must be live and let this phone operate it."
          action={<Button label="Computers" variant="primary" onPress={() => router.push('/computers')} />}
        />
      </Screen>
    )
  }

  return (
    <Screen scroll>
      <AppBar title="New workspace" left={back} />
      {error ? <StatusLine text={error} tone="error" /> : null}

      <View style={{ paddingHorizontal: size.pad, paddingBottom: size.pad, gap: size.pad }}>
        <View style={{ gap: size.gap }}>
          <Text variant="muted" style={{ color: theme.textSoft, fontWeight: '600' }}>Computer</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: size.gap }}>
            {operable.map((l) => (
              <Chip
                key={l.computer.id}
                label={l.serverName}
                icon={Laptop}
                selected={l.computer.id === link?.computer.id}
                onPress={() => chooseComputer(l.computer.id)}
              />
            ))}
          </View>
        </View>

        <View style={{ gap: size.gap }}>
          <Text variant="muted" style={{ color: theme.textSoft, fontWeight: '600' }}>Repository</Text>
          {repos.length === 0 ? (
            <Text variant="muted">{link?.serverName} has no repositories yet. Add one on it first.</Text>
          ) : (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: size.gap }}>
              {repos.map((r) => (
                <Chip
                  key={r.id}
                  label={r.name}
                  selected={r.id === repo?.id}
                  onPress={() => setPickedRepo(r.id)}
                />
              ))}
            </View>
          )}
        </View>

        <TextField
          label="What should the agent do?"
          value={prompt}
          onChangeText={setPrompt}
          multiline
          autoFocus
          placeholder="Describe the change"
        />

        <Button
          label={`Start on ${link?.serverName ?? 'computer'}`}
          variant="primary"
          full
          busy={busy}
          disabled={!link || !repo || !prompt.trim()}
          onPress={() => void start()}
        />
      </View>
    </Screen>
  )
}
