// The message field and Send. Sending while the agent works goes into its turn now (Steer); holding Send offers the other
// way, to send when the turn ends (Queue), as scheduled send does in a messaging app. A screen reader gets both as actions.
// The image button beside the field adds screenshots from the phone's library; they are saved into the workspace on the
// computer (attachData) and go with the message, as an image pasted into the desktop's composer does.
import { useState } from 'react'
import { View } from 'react-native'
import { ArrowUp, Clock, ImagePlus, Zap } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Attachment, SendOptions, Session } from '@shared/types'
import type { ComputerLink } from '../../api/connection'
import { agentName, canOperate } from '../../store/format'
import { size, useTheme } from '../../theme'
import { IconButton, Popover, SheetRow, StatusLine, Text, TextField } from '../../ui'
import { AttachedImages } from './AttachedImages'
import { MAX_IMAGES, usePickedImages } from './pickImages'
import { useKeyboardShown } from './useKeyboardShown'

/** What a plain tap on Send does while the agent is working. The other way is on a long press. */
const TAP_SENDS: 'steer' | 'queue' = 'steer'

export interface ComposerProps {
  link: ComputerLink
  session: Session
}

function messageOf(err: unknown): string {
  return err instanceof Error && err.message !== '' ? err.message : 'The computer did not take that.'
}

export function Composer({ link, session }: ComposerProps) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const { images, picking, full, add: addImages, remove: removeImage, clear: clearImages } = usePickedImages(setFailure)
  const keyboard = useKeyboardShown()

  const operable = canOperate(link)
  const running = session.status === 'running'
  const message = text.trim()
  const empty = message === '' && images.length === 0
  const pad = keyboard ? 10 : Math.max(insets.bottom, 10)

  const send = async (mode: 'steer' | 'queue') => {
    if (empty || sending) return
    setSending(true)
    setFailure(null)
    try {
      // One at a time: each is a frame of up to about 1 MB on the socket.
      const attachments: Attachment[] = []
      for (const image of images) attachments.push(await link.call('attachData', session.workspaceId, image.name, image.base64))
      const options: SendOptions = { ...(running ? { mode } : {}), ...(attachments.length > 0 ? { attachments } : {}) }
      // Leave the options out when there are none: an undefined argument reaches the computer as null.
      if (Object.keys(options).length > 0) await link.call('sendMessage', session.id, message, options)
      else await link.call('sendMessage', session.id, message)
      setText('')
      clearImages()
    } catch (err) {
      setFailure(messageOf(err))
    } finally {
      setSending(false)
    }
  }

  if (!operable) {
    return (
      <View style={{ borderTopWidth: 1, borderTopColor: theme.line, paddingTop: 12, paddingHorizontal: 16, paddingBottom: pad }}>
        <Text variant="muted">
          {link.status !== 'live' ? `Reconnect to ${link.serverName} to send` : 'This phone can watch but not send. Approve it again on the computer with more access.'}
        </Text>
      </View>
    )
  }

  const other = TAP_SENDS === 'steer' ? 'queue' : 'steer'
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: theme.line, backgroundColor: theme.bg, paddingTop: 10, paddingHorizontal: 12, paddingBottom: pad }}>
      {failure ? <View style={{ marginHorizontal: -12 }}><StatusLine text={failure} tone="error" /></View> : null}
      <AttachedImages images={images} onRemove={removeImage} disabled={sending} />
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: size.gap }}>
        <IconButton
          icon={ImagePlus}
          label={full ? `Up to ${MAX_IMAGES} screenshots` : 'Add a screenshot'}
          disabled={picking || sending || full}
          onPress={() => void addImages()}
        />
        <View style={{ flex: 1 }}>
          <TextField shape="pill" hideLabel label="Message" placeholder={`Message ${agentName(session.agent)}…`} value={text} onChangeText={setText} multiline />
        </View>
        <IconButton
          icon={ArrowUp}
          label={running ? (TAP_SENDS === 'steer' ? 'Send now' : 'Send when this turn ends') : 'Send'}
          variant={empty ? 'tonal' : 'filled'}
          disabled={empty || sending}
          onPress={() => void send(TAP_SENDS)}
          onLongPress={running && !empty ? () => setMenu(true) : undefined}
          accessibilityActions={running ? [{ name: other, label: other === 'queue' ? 'Send when this turn ends' : 'Send now' }] : undefined}
          onAccessibilityAction={(event) => { if (event.nativeEvent.actionName === other) void send(other) }}
        />
      </View>
      {sending && images.length > 0 ? (
        <Text variant="small" style={{ paddingTop: 6, paddingHorizontal: 6 }}>Sending {images.length === 1 ? 'the screenshot' : `${images.length} screenshots`} to {link.serverName}…</Text>
      ) : null}
      {running ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 6, paddingHorizontal: 6 }}>
          <Zap size={12} color={theme.textMuted} strokeWidth={2} />
          <Text variant="small" style={{ flex: 1 }}>
            {TAP_SENDS === 'steer' ? <><Text variant="small" style={{ color: theme.textSoft, fontWeight: '600' }}>Send</Text> steers: {agentName(session.agent)} reads it now. <Text variant="small" style={{ color: theme.textSoft, fontWeight: '600' }}>Hold</Text> to send when this turn ends.</> : <><Text variant="small" style={{ color: theme.textSoft, fontWeight: '600' }}>Send</Text> waits for this turn to end. <Text variant="small" style={{ color: theme.textSoft, fontWeight: '600' }}>Hold</Text> to steer now.</>}
          </Text>
        </View>
      ) : null}
      <Popover visible={menu} onClose={() => setMenu(false)} bottom={pad + 64}>
        <SheetRow icon={Zap} title="Send now" subtitle={`Steer: ${agentName(session.agent)} reads it mid-turn`} selected={TAP_SENDS === 'steer'} onPress={() => { setMenu(false); void send('steer') }} />
        <SheetRow icon={Clock} title="Send when this turn ends" subtitle={`Queue: ${agentName(session.agent)} reads it after this turn`} selected={TAP_SENDS === 'queue'} onPress={() => { setMenu(false); void send('queue') }} />
      </Popover>
    </View>
  )
}
