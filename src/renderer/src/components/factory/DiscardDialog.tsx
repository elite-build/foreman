// Take a work order off the line (mock 19): it needs "when to look again", which Records keeps beside it.
import { useState } from 'react'
import { useT } from '../../i18n'
import { Field, TextInput } from '../../ui'
import { act, Confirm } from './act'

export function DiscardDialog({ appId, orderId, name, onClose }: { appId: string; orderId: string; name: string; onClose: () => void }) {
  const t = useT()
  const [when, setWhen] = useState('')
  return (
    <Confirm
      title={t('factory.discard.title', { ref: name })}
      confirmLabel={t('factory.discard.confirm')}
      danger
      disabled={!when.trim()}
      command={`foreman factory discard ${name} --reopen-when "…"`}
      onClose={onClose}
      onConfirm={async () => {
        const result = await act({ kind: 'discard', appId, orderId, reopenWhen: when.trim() })
        if (result?.ok) onClose()
      }}
    >
      <p>{t('factory.discard.body')}</p>
      <Field label={t('factory.discard.when')} description={t('factory.discard.whenHelp')}>
        {(c) => <TextInput {...c} autoFocus value={when} onChange={(e) => setWhen(e.target.value)} />}
      </Field>
    </Confirm>
  )
}
