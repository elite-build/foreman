import { ScrollView, View } from 'react-native'
import { useRouter } from 'expo-router'
import { Monitor } from 'lucide-react-native'
import { RequestCard } from '../../src/components/RequestCard'
import { TopBar } from '../../src/components/TopBar'
import type { ComputerLink } from '../../src/api/connection'
import { useApp } from '../../src/store/AppProvider'
import { useFilteredLinks } from '../../src/store/filter'
import { ago, linkState } from '../../src/store/format'
import { inbox, mainSession, mood, workspaces } from '../../src/store/select'
import { Button, Card, EmptyState, Row, Screen, SectionHeader, StatusLine, StatusMark, Text } from '../../src/ui'
import { size } from '../../src/theme'

const DAY_MS = 24 * 60 * 60 * 1000
const FINISHED_LIMIT = 5

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

export default function InboxScreen() {
  const router = useRouter()
  const { ready, links: everyLink, setDemo } = useApp()
  const links = useFilteredLinks()
  const requests = inbox(links)
  const work = workspaces(links)
  const now = Date.now()

  const working = work.filter((entry) => mood(entry) === 'working')
  const finished = work
    .filter((entry) => {
      const m = mood(entry)
      if (m === 'done') return true
      // A chat that ended within a day counts too, unless it is waiting on the person or still running.
      if (m === 'needs-you' || m === 'working') return false
      const turn = mainSession(entry)?.lastTurn
      return turn !== undefined && now - Date.parse(turn.endedAt) <= DAY_MS
    })
    .slice(0, FINISHED_LIMIT)

  const runningSessions = work.flatMap((entry) => entry.sessions.filter((s) => s.status === 'running')).length
  const computersWorking = new Set(work.filter((entry) => entry.running).map((entry) => entry.link.computer.id)).size

  const openWorkspace = (link: ComputerLink, workspaceId: string) =>
    router.push({ pathname: '/workspace/[computerId]/[workspaceId]', params: { computerId: link.computer.id, workspaceId } })

  return (
    <Screen edges={['top']}>
      <TopBar title="Inbox" />
      <ScrollView contentContainerStyle={{ flexGrow: 1, paddingBottom: size.pad * 2 }}>
        {ready && everyLink.length === 0 ? (
          <EmptyState
            icon={Monitor}
            title="Pair a computer"
            body="Foreman runs on your Mac or PC. Pair it to see what needs you, follow your agents and answer them from here."
            action={
              <View style={{ alignSelf: 'stretch', gap: size.gap }}>
                <Button label="Pair a computer" variant="primary" full onPress={() => router.push('/pair')} />
                <Button label="Try with demo data" variant="secondary" full onPress={() => setDemo(true)} />
              </View>
            }
          />
        ) : null}

        {links.map((link) => {
          const state = linkState(link)
          if (!state.line) return null
          const action =
            state.action === 'retry'
              ? { label: 'Retry', onPress: () => link.retry() }
              : state.action === 'pair-again'
                ? { label: 'Pair again', onPress: () => router.push('/pair') }
                : undefined
          return <StatusLine key={link.computer.id} text={state.line.text} tone={state.line.tone} action={action} />
        })}

        {requests.length > 0 ? (
          <>
            <SectionHeader title="Needs you" mark={<StatusMark state="needs-you" hideWord />} count={requests.length} />
            {requests.map((entry, index) => {
              const { link, request, workspace, repo } = entry
              const subtitle = [link.serverName, repo?.name].filter(Boolean).join(' · ')
              return (
                <View key={`${link.computer.id}-${request.id}`}>
                  <Row
                    first={index === 0}
                    title={workspace?.name ?? 'A chat'}
                    meta={workspace ? ago(workspace.statusAt) || undefined : undefined}
                    subtitle={subtitle}
                    chevron={workspace !== null}
                    onPress={workspace ? () => openWorkspace(link, workspace.id) : undefined}
                  />
                  <View style={{ paddingHorizontal: size.pad, paddingBottom: size.gap }}>
                    <RequestCard link={link} request={request} compact />
                  </View>
                </View>
              )
            })}
          </>
        ) : links.some((link) => link.status === 'live') ? (
          <Card tone="raised">
            <StatusMark state="done" label="Nothing needs you" />
            <Text variant="muted">
              {runningSessions > 0
                ? `${plural(runningSessions, 'agent', 'agents')} working on ${plural(computersWorking, 'computer', 'computers')}`
                : 'No agents are running.'}
            </Text>
          </Card>
        ) : null}

        {working.length > 0 ? (
          <>
            <SectionHeader title="Working now" count={working.length} />
            {working.map((entry, index) => (
              <Row
                key={`${entry.link.computer.id}-${entry.workspace.id}`}
                first={index === 0}
                leading={<StatusMark state="working" hideWord />}
                title={entry.workspace.name}
                subtitle={mainSession(entry)?.title}
                meta={ago(entry.workspace.statusAt) || undefined}
                chevron
                onPress={() => openWorkspace(entry.link, entry.workspace.id)}
              />
            ))}
          </>
        ) : null}

        {finished.length > 0 ? (
          <>
            <SectionHeader title="Finished" count={finished.length} />
            {finished.map((entry, index) => (
              <Row
                key={`${entry.link.computer.id}-${entry.workspace.id}`}
                first={index === 0}
                leading={<StatusMark state={mood(entry) === 'failed' ? 'failed' : 'done'} hideWord />}
                title={entry.workspace.name}
                subtitle={mainSession(entry)?.title}
                meta={ago(entry.workspace.statusAt) || undefined}
                chevron
                onPress={() => openWorkspace(entry.link, entry.workspace.id)}
              />
            ))}
          </>
        ) : null}
      </ScrollView>
    </Screen>
  )
}
