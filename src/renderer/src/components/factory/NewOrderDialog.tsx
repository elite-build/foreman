// A new work order (docs/research/software-factory-impl-2.md §5.2, mock 03): a requirement and an app. Read only (D38): the
// dialog composes `foreman factory order add …` and its primary button copies it; it files nothing itself.
import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { orderAddCommand, type FactoryAppView } from '../../../../shared/factoryView'
import { useT } from '../../i18n'
import { formatChord } from '../../shortcuts'
import { useStore } from '../../store'
import { Button, Dialog, Field, Kbd, Select, TextArea } from '../../ui'
import '../../styles/factory.css'

export function NewOrderDialog({ apps, appId, onClose }: { apps: readonly FactoryAppView[]; appId: string; onClose: () => void }) {
  const t = useT()
  const platform = useStore((s) => s.snapshot?.platform ?? 'win32')
  const [app, setApp] = useState(appId)
  const [requirement, setRequirement] = useState('')
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const name = apps.find((a) => a.app.id === app)?.app.name ?? ''
  const ready = requirement.trim().length > 0 && name !== ''
  const command = ready ? orderAddCommand(name, requirement) : ''
  const copy = () => {
    if (!ready) return
    void navigator.clipboard.writeText(command).then(() => {
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <Dialog
      title={t('factory.new.title')}
      description={t('factory.new.description')}
      onClose={onClose}
      closeLabel={t('common.close')}
      size="lg"
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" icon={copied ? <Check size={13} /> : <Copy size={13} />} disabled={!ready} onClick={copy}>
            {copied ? t('factory.copied') : t('factory.copy')} {!copied && <Kbd>{formatChord('mod+Enter', platform)}</Kbd>}
          </Button>
        </>
      }
    >
      <div
        className="factory-new"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (platform === 'darwin' ? e.metaKey : e.ctrlKey)) {
            e.preventDefault()
            copy()
          }
        }}
      >
        <Field label={t('factory.new.requirement')} description={t('factory.new.requirementHelp')}>
          {(c) => <TextArea {...c} rows={6} autoFocus value={requirement} onChange={(e) => setRequirement(e.target.value)} />}
        </Field>
        <Field label={t('factory.board.app')}>
          {(c) => <Select {...c} value={app} options={apps.map((a) => ({ value: a.app.id, label: a.app.name }))} onChange={setApp} />}
        </Field>
        <div className="factory-new-command">
          <span className="faint small">{t('factory.command.label')}</span>
          <code className="mono small factory-command">{command || t('factory.new.commandEmpty')}</code>
        </div>
        <p className="faint small">{t('factory.new.next')}</p>
      </div>
    </Dialog>
  )
}
