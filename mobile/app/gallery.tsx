import { useMemo, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { Archive, Bell, Gauge, NotebookPen, Plus, Settings } from 'lucide-react-native'
import type { ApprovalRequest } from '@shared/types'
import { AnswerBar } from '../src/components/thread/AnswerBar'
import { RequestMessage } from '../src/components/thread/RequestMessage'
import { useAnswer } from '../src/components/thread/useAnswer'
import { DemoLink } from '../src/demo/demoLink'
import { size, useTheme } from '../src/theme'
import { Avatar, Button, Chip, IconButton, Screen, Segmented, SheetSwitch, Snackbar, StatusLine, StatusMark, Text, type MarkState } from '../src/ui'

// A development screen: the kit in its states, and one request per kind as the conversation shows it with its answer bar.
// Not linked from the app.

const REQUESTS: { title: string; request: ApprovalRequest }[] = [
  {
    title: 'A command',
    request: { id: 'g-tool', sessionId: 's-gallery', kind: 'tool', toolName: 'Bash', input: { command: 'npm run db:migrate' }, reason: 'The return path needs its own column on sessions.', alternate: 'always-allow', alwaysScope: 'npm run db:migrate' }
  },
  {
    title: 'A file edit',
    request: { id: 'g-edit', sessionId: 's-gallery', kind: 'tool', toolName: 'Edit', input: { file_path: 'src/auth/session.ts' }, alternate: 'edits-for-session' }
  },
  {
    title: 'A question with several answers',
    request: { id: 'g-question', sessionId: 's-gallery', kind: 'question', questions: [{ question: 'Which checks should run?', header: 'Checks', multiSelect: true, options: [{ label: 'Types', description: 'tsc, about a minute' }, { label: 'Tests', description: '340 tests' }, { label: 'Lint' }] }] }
  },
  {
    title: 'A plan',
    request: { id: 'g-plan', sessionId: 's-gallery', kind: 'plan', plan: '1. Add a SearchIndex interface in src/search/index.ts\n2. Move the old search behind it (no behaviour change)\n3. Write the new trigram index, built on startup\n4. Fall back to the old search until the index is built' }
  },
  {
    title: 'A flow gate',
    request: {
      id: 'g-gate', sessionId: 's-gallery', kind: 'gate', flowRunId: 'run-gallery', flowName: 'Ship a fix', step: 'review',
      ask: 'Tests failed in one file. Continue to the pull request, or send it back to the agent?',
      show: [{ kind: 'checks.results', summary: 'Tests failed, Types passed' }, { kind: 'diff', summary: '3 files changed, 64 added, 12 removed' }]
    } as ApprovalRequest
  },
  {
    title: 'A flow pick',
    request: {
      id: 'g-pick', sessionId: 's-gallery', kind: 'pick', flowRunId: 'run-gallery', flowName: 'Ship a fix', step: 'choose',
      ask: 'Two attempts finished. Which one should the run go on in?',
      choices: [{ step: 'attempt-a', workspaceId: 'w-a', summary: 'Smaller diff, tests pass' }, { step: 'attempt-b', workspaceId: 'w-b', summary: 'Larger diff, one test skipped' }]
    } as ApprovalRequest
  }
]

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ gap: size.gap, paddingBottom: size.pad }}>
      <Text variant="label">{title}</Text>
      {children}
    </View>
  )
}

function Requested({ request }: { request: ApprovalRequest }) {
  const link = useMemo(() => new DemoLink(), [])
  const answer = useAnswer(link, request)
  return (
    <View style={{ gap: size.gap }}>
      <RequestMessage request={request} answer={answer} when="2 min" />
      {answer ? <AnswerBar answer={answer} count={1} onMore={() => {}} /> : null}
    </View>
  )
}

const MARKS: MarkState[] = ['needs-you', 'working', 'ready', 'done', 'failed', 'idle', 'offline']

function Toggles() {
  const theme = useTheme()
  const [plan, setPlan] = useState(true)
  const [fast, setFast] = useState(false)
  const [effort, setEffort] = useState<'low' | 'medium' | 'high'>('high')
  const [undo, setUndo] = useState<string | null>(null)
  return (
    <>
      <View style={{ flexDirection: 'row', gap: size.gap }}>
        <Chip label="Plan" selected={plan} leading={<NotebookPen size={15} color={theme.textSoft} strokeWidth={2} />} onPress={() => setPlan((v) => !v)} />
        <Chip label="Someday" selected={false} onPress={() => {}} />
      </View>
      <Segmented<'low' | 'medium' | 'high'> label="Effort" options={[{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]} value={effort} onChange={setEffort} />
      <View style={{ marginHorizontal: -24 }}>
        <SheetSwitch icon={Gauge} title="Fast mode" subtitle="Quicker replies; uses more of your plan" value={fast} onChange={setFast} />
      </View>
      <Button label="Show the Undo bar" variant="secondary" onPress={() => setUndo('Archived search-rewrite')} />
      <Snackbar text={undo} icon={Archive} action={{ label: 'Undo', onPress: () => {} }} onDone={() => setUndo(null)} />
    </>
  )
}

export default function Gallery() {
  const theme = useTheme()
  return (
    <Screen scroll edges={['top']}>
      <View style={{ padding: size.pad }}>
        <Text variant="title" style={{ marginBottom: size.pad }}>Gallery</Text>

        <Block title="Buttons">
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: size.gap }}>
            <Button label="Approve" variant="primary" onPress={() => {}} />
            <Button label="Deny" variant="secondary" onPress={() => {}} />
            <Button label="Skip" variant="quiet" onPress={() => {}} />
            <Button label="Tonal" variant="tonal" onPress={() => {}} />
            <Button label="Stop" variant="danger" onPress={() => {}} />
            <Button label="Busy" variant="primary" busy onPress={() => {}} />
            <Button label="Disabled" variant="primary" disabled onPress={() => {}} />
          </View>
          <View style={{ flexDirection: 'row', gap: size.gap }}>
            <IconButton icon={Bell} label="Bell" onPress={() => {}} />
            <IconButton icon={Settings} label="Settings" variant="outline" onPress={() => {}} />
            <IconButton icon={Plus} label="Add" variant="tonal" onPress={() => {}} />
            <IconButton icon={Plus} label="Add" variant="filled" onPress={() => {}} />
          </View>
        </Block>

        <Block title="State: shape, colour and a word">
          <View style={{ gap: 6 }}>{MARKS.map((state) => <StatusMark key={state} state={state} />)}</View>
        </Block>

        <Block title="Agents">
          <View style={{ flexDirection: 'row', gap: 16, alignItems: 'center' }}>
            <Avatar agent="claude" computer />
            <Avatar agent="codex" computer />
            <Avatar agent="claude" size="sm" />
            <Avatar agent="codex" size="xs" />
          </View>
        </Block>

        <Block title="Chips">
          <View style={{ flexDirection: 'row', gap: size.gap }}>
            <Chip label="Claude (Opus)" menu leading={<Avatar agent="claude" size="xs" />} onPress={() => {}} />
            <Chip label="acme-web" menu onPress={() => {}} />
          </View>
        </Block>

        <Block title="Toggles: a chip, one of a few, a switch, Undo">
          <Toggles />
        </Block>

        <Block title="Notices">
          <View style={{ marginHorizontal: -12 }}>
            <StatusLine tone="info" text="Showing what it said at 9:12." title="Connecting to Studio Mac…" />
            <StatusLine tone="warn" offline title="Work PC isn't reachable" text="Last seen 9:12. It may be asleep or off this network." action={{ label: 'Retry', onPress: () => {} }} />
            <StatusLine tone="error" text="The computer did not take that." />
          </View>
        </Block>

        {REQUESTS.map(({ title, request }) => (
          <Block key={request.id} title={title}>
            <Requested request={request} />
          </Block>
        ))}
        <View style={{ height: 1, backgroundColor: theme.line }} />
      </View>
    </Screen>
  )
}
