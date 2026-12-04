import { useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { Bell, Check, Cloud, Plus, Settings, Trash2, X } from 'lucide-react-native'
import { RequestCard } from '../src/components/RequestCard'
import { DemoLink } from '../src/demo/demoLink'
import { size, useTheme } from '../src/theme'
import type { ApprovalRequest } from '@shared/types'
import {
  AppBar,
  Button,
  Card,
  Chip,
  CodeBlock,
  EmptyState,
  IconButton,
  Row,
  Screen,
  SectionHeader,
  Segmented,
  Sheet,
  StatusLine,
  StatusMark,
  Tabs,
  Text,
  TextField
} from '../src/ui'

// A development screen: every component in its states, and one request card per kind. Not linked from the app.

const GATE: ApprovalRequest = {
  id: 'gallery-gate',
  sessionId: 's-gallery',
  kind: 'gate',
  flowRunId: 'run-gallery',
  flowName: 'Ship a fix',
  step: 'review',
  ask: 'Tests failed in one file. Continue to the pull request, or send it back to the agent?',
  show: [
    { kind: 'checks.results', summary: 'Tests failed, Types passed' },
    { kind: 'diff', summary: '3 files changed, 64 added, 12 removed' }
  ]
}

const PICK: ApprovalRequest = {
  id: 'gallery-pick',
  sessionId: 's-gallery',
  kind: 'pick',
  flowRunId: 'run-gallery',
  flowName: 'Ship a fix',
  step: 'choose',
  ask: 'Two attempts finished. Which one should the run go on in?',
  choices: [
    { step: 'attempt-a', workspaceId: 'w-a', summary: 'Smaller diff, tests pass' },
    { step: 'attempt-b', workspaceId: 'w-b', summary: 'Larger diff, one test skipped' }
  ]
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ gap: size.gap, paddingBottom: size.pad }}>
      <SectionHeader title={title} />
      <View style={{ gap: size.gap, paddingHorizontal: size.pad }}>{children}</View>
    </View>
  )
}

export default function Gallery() {
  const theme = useTheme()
  const [link] = useState(() => new DemoLink())
  const [segment, setSegment] = useState('all')
  const [tab, setTab] = useState('running')
  const [chipOn, setChipOn] = useState(true)
  const [text, setText] = useState('')
  const [sheet, setSheet] = useState(false)

  return (
    <Screen scroll>
      <AppBar title="Components" large subtitle="Development gallery" />

      <Block title="Text">
        <Text variant="display">Display 30</Text>
        <Text variant="title">Title 20</Text>
        <Text variant="heading">Heading 17</Text>
        <Text variant="body">Body 15</Text>
        <Text variant="soft">Soft body 15</Text>
        <Text variant="muted">Muted 13</Text>
        <Text variant="small">Small 12</Text>
        <Text variant="mono">mono 13: npm run typecheck</Text>
      </Block>

      <Block title="Buttons">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: size.gap }}>
          <Button label="Primary" variant="primary" icon={Check} onPress={() => undefined} />
          <Button label="Secondary" onPress={() => undefined} />
          <Button label="Quiet" variant="quiet" onPress={() => undefined} />
          <Button label="Danger" variant="danger" icon={Trash2} onPress={() => undefined} />
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: size.gap }}>
          <Button label="Busy" busy onPress={() => undefined} />
          <Button label="Disabled" disabled onPress={() => undefined} />
          <Button label="Small" small variant="quiet" onPress={() => undefined} />
          <Button label="Full width" full onPress={() => undefined} />
        </View>
        <View style={{ flexDirection: 'row', gap: size.gap }}>
          <IconButton icon={Plus} label="Add" onPress={() => undefined} />
          <IconButton icon={Settings} label="Settings" variant="boxed" onPress={() => undefined} />
          <IconButton icon={Bell} label="Notifications" variant="filled" onPress={() => undefined} />
          <IconButton icon={X} label="Disabled close" disabled onPress={() => undefined} />
        </View>
      </Block>

      <Block title="Chips and segments">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: size.gap }}>
          <Chip label="Static" icon={Cloud} />
          <Chip label="Selected" selected />
          <Chip label="Pressable" onPress={() => setChipOn((v) => !v)} selected={chipOn} />
        </View>
        <Segmented
          label="Show"
          value={segment}
          onChange={setSegment}
          options={[
            { value: 'all', label: 'All' },
            { value: 'needs', label: 'Needs you' },
            { value: 'done', label: 'Done' }
          ]}
        />
        <Tabs
          value={tab}
          onChange={setTab}
          tabs={[
            { value: 'running', label: 'Running', count: 3 },
            { value: 'review', label: 'Review' }
          ]}
        />
      </Block>

      <Block title="Status">
        <StatusMark state="needs-you" />
        <StatusMark state="working" />
        <StatusMark state="done" />
        <StatusMark state="failed" />
        <StatusMark state="idle" />
        <StatusMark state="asleep" />
        <StatusMark state="offline" />
        <StatusMark state="working" label="Running tests" />
        <StatusMark state="done" hideWord />
        <StatusLine text="Showing saved data from 18:05" />
        <StatusLine text="Reconnecting to your computer" tone="warn" action={{ label: 'Retry', onPress: () => undefined }} />
        <StatusLine text="The computer refused this phone" tone="error" />
      </Block>

      <Block title="Rows and cards">
        <Card>
          <Row title="First row" subtitle="No divider above the first row" meta="2m" first chevron onPress={() => undefined} />
          <Row title="Second row" subtitle="A subtitle can run to two lines, then it is cut off so the list stays even." trailing={<StatusMark state="needs-you" hideWord />} footer={<Text variant="small">acme-web · main</Text>} />
          <Row title="Plain row" leading={<Cloud size={18} color={theme.text} />} meta="now" />
        </Card>
        <Card tone="raised"><Text variant="body">Raised card</Text></Card>
        <Card tone="attention"><Text variant="body">Attention card</Text></Card>
      </Block>

      <Block title="Fields and code">
        <TextField label="Message" value={text} onChangeText={setText} placeholder="Say something" />
        <TextField label="Notes" value={text} onChangeText={setText} multiline hideLabel />
        <CodeBlock text={'npm run db:migrate\n-- adds return_to to sessions'} maxLines={3} />
      </Block>

      <Block title="Empty state">
        <Card>
          <EmptyState icon={Cloud} title="Nothing waiting" body="Requests from your computers show up here." action={<Button label="Refresh" variant="secondary" onPress={() => undefined} />} />
        </Card>
      </Block>

      <Block title="Sheet">
        <Button label="Open sheet" variant="secondary" onPress={() => setSheet(true)} />
        <Sheet visible={sheet} onClose={() => setSheet(false)} title="Sheet title">
          <Text variant="body">Sheet content goes here.</Text>
          <Button label="Done" onPress={() => setSheet(false)} />
        </Sheet>
      </Block>

      <Block title="Requests, one per kind">
        {link.approvals.map((request) => (
          <RequestCard key={request.id} link={link} request={request} />
        ))}
        <RequestCard link={link} request={GATE} />
        <RequestCard link={link} request={PICK} />
      </Block>

      <Block title="Requests, compact (inbox)">
        {link.approvals.map((request) => (
          <RequestCard key={`compact-${request.id}`} link={link} request={request} compact />
        ))}
      </Block>
    </Screen>
  )
}
