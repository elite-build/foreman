// Send back, with the note it needs (mock 17): for an approval, or for a work order at its pull request. No confirmation
// beyond this: nothing is lost by it that can't be approved again.
import { useState } from 'react'
import { sendBackCommand } from '../../../../shared/factoryView'
import { useT } from '../../i18n'
import { Field, TextArea } from '../../ui'
import { act, Confirm } from './act'

export function SendBackDialog({ appId, orderId, name, to, onClose }: { appId: string; orderId?: string; name: string; to: string; onClose: () => void }) {
  const t = useT()
  const [note, setNote] = useState('')
  return (
    <Confirm
      title={t('factory.sendBack.title', { ref: name })}
      confirmLabel={t('factory.sendBack.confirm', { station: to })}
      disabled={!note.trim()}
      command={sendBackCommand(name)}
      onClose={onClose}
      onConfirm={async () => {
        const result = await act({ kind: 'send-back', appId, ...(orderId ? { orderId } : {}), note: note.trim() })
        if (result?.ok) onClose()
      }}
    >
      <Field label={t('factory.sendBack.note')} description={t('factory.sendBack.noteHelp')}>
        {(c) => <TextArea {...c} rows={5} autoFocus value={note} onChange={(e) => setNote(e.target.value)} />}
      </Field>
    </Confirm>
  )
}
