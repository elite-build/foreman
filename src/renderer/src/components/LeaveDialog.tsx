// The one question before unsaved words are left (unsaved.ts): Keep editing (Esc), Discard changes, or Save (Enter).
import { useT } from '../i18n'
import { answerLeave, useLeaveAsk } from '../unsaved'
import { Button, Dialog } from '../ui'

export function LeaveDialog() {
  const t = useT()
  const ask = useLeaveAsk()
  if (!ask) return null
  return (
    <Dialog
      title={t('unsaved.leave.title')}
      closeLabel={t('unsaved.leave.keep')}
      onClose={() => void answerLeave('keep')}
      closeOnBackdrop={false}
      footer={
        <>
          <Button onClick={() => void answerLeave('keep')}>{t('unsaved.leave.keep')}</Button>
          <Button variant="danger" disabled={ask.saving} onClick={() => void answerLeave('discard')}>
            {t('unsaved.leave.discard')}
          </Button>
          <Button variant="primary" autoFocus disabled={ask.saving} onClick={() => void answerLeave('save')}>
            {ask.saving ? t('unsaved.leave.saving') : t('unsaved.leave.save')}
          </Button>
        </>
      }
    >
      <p>{t('unsaved.leave.body', { count: ask.labels.length })}</p>
      <ul>
        {ask.labels.map((label) => (
          <li key={label}>{label}</li>
        ))}
      </ul>
    </Dialog>
  )
}
