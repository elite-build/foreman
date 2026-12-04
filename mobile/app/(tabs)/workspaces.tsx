import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import { useRouter } from 'expo-router'
import { Layers } from 'lucide-react-native'
import { TopBar } from '../../src/components/TopBar'
import { useFilteredLinks } from '../../src/store/filter'
import { ago } from '../../src/store/format'
import { mainSession, mood, workspaces, type WorkspaceEntry, type WorkspaceMood } from '../../src/store/select'
import { Chip, EmptyState, Row, Screen, SectionHeader, StatusMark, Text } from '../../src/ui'
import { size } from '../../src/theme'

type Filter = 'all' | 'needs-you' | 'working'

export default function WorkspacesScreen() {
  const router = useRouter()
  const links = useFilteredLinks()
  const [filter, setFilter] = useState<Filter>('all')
  const all = workspaces(links)
  const needsYou = all.filter((entry) => mood(entry) === 'needs-you').length
  const working = all.filter((entry) => mood(entry) === 'working').length
  const shown = filter === 'all' ? all : all.filter((entry) => mood(entry) === (filter === 'needs-you' ? 'needs-you' : 'working'))

  // One group per repository on one computer: the same repository name on two computers stays apart.
  const groups: { key: string; repo: string; link: WorkspaceEntry['link']; entries: WorkspaceEntry[] }[] = []
  for (const entry of shown) {
    const repo = entry.repo?.name ?? 'Unknown repository'
    const key = `${entry.link.computer.id}\u0000${repo}`
    let group = groups.find((g) => g.key === key)
    if (!group) {
      group = { key, repo, link: entry.link, entries: [] }
      groups.push(group)
    }
    group.entries.push(entry)
  }

  const open = (entry: WorkspaceEntry) =>
    router.push({ pathname: '/workspace/[computerId]/[workspaceId]', params: { computerId: entry.link.computer.id, workspaceId: entry.workspace.id } })

  const chips: { id: Filter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'needs-you', label: `Needs you ${needsYou}` },
    { id: 'working', label: `Working ${working}` }
  ]

  return (
    <Screen edges={['top']}>
      <TopBar title="Workspaces" />
      <ScrollView contentContainerStyle={{ flexGrow: 1, paddingBottom: size.pad * 2 }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: size.gap, paddingHorizontal: size.pad, paddingVertical: size.gap }}>
          {chips.map((chip) => (
            <Chip key={chip.id} label={chip.label} selected={filter === chip.id} onPress={() => setFilter(chip.id)} />
          ))}
        </ScrollView>

        {all.length === 0 ? (
          <EmptyState icon={Layers} title="No workspaces yet" />
        ) : shown.length === 0 ? (
          <View style={{ padding: size.pad }}>
            <Text variant="muted">Nothing matches this filter.</Text>
          </View>
        ) : null}

        {groups.map((group) => (
          <View key={group.key}>
            <SectionHeader title={group.repo} count={links.length > 1 ? group.link.serverName : undefined} />
            {group.entries.map((entry, index) => {
              const m: WorkspaceMood = mood(entry)
              const agent = mainSession(entry)?.agent
              const files = entry.workspace.diffStat?.files
              const details = [agent, files !== undefined ? `${files} ${files === 1 ? 'file' : 'files'}` : undefined].filter(
                (part): part is string => part !== undefined
              )
              return (
                <Row
                  key={`${entry.link.computer.id}-${entry.workspace.id}`}
                  first={index === 0}
                  title={entry.workspace.name}
                  meta={ago(entry.workspace.statusAt) || undefined}
                  chevron
                  onPress={() => open(entry)}
                  footer={
                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                      <StatusMark state={m} />
                      {details.length > 0 ? <Text variant="small">{details.map((part) => ` · ${part}`).join('')}</Text> : null}
                    </View>
                  }
                />
              )
            })}
          </View>
        ))}
      </ScrollView>
    </Screen>
  )
}
