// The question before an app's work, or the default, leaves the sealed box (mocks 14 A and 19). This computer also needs
// a ticked box that lists what agents can reach: main refuses it without that acceptance.
import { useState } from 'react'
import type { FactoryRunner } from '../../../../shared/factoryRunner'
import type { PlainKey } from '../../../../shared/i18n'
import { useT } from '../../i18n'
import { Callout, Checkbox } from '../../ui'
import { Confirm } from './act'

const HOST_REACH: PlainKey[] = ['factory.host.files', 'factory.host.logins', 'factory.host.network', 'factory.host.data', 'factory.host.command']
const WSL_REACH: PlainKey[] = ['factory.wsl.network', 'factory.wsl.token', 'factory.wsl.check']

export function RunnerConfirm({
  runner,
  app,
  command,
  confirmLabel,
  onConfirm,
  onClose,
  children
}: {
  runner: FactoryRunner
  // The app being moved; without one, the default for new apps.
  app?: string
  command?: string
  confirmLabel?: string
  onConfirm: (acceptNoSandbox: boolean) => Promise<unknown> | void
  onClose: () => void
  children?: React.ReactNode
}) {
  const t = useT()
  const [accepted, setAccepted] = useState(false)
  const name = t(`factory.runner.${runner}`)
  const title = app ? t(`factory.runnerConfirm.app.${runner}`, { app }) : t(`factory.runnerConfirm.default.${runner}`)
  return (
    <Confirm
      title={title}
      confirmLabel={confirmLabel ?? t('factory.runnerConfirm.confirm', { runner: name })}
      danger={runner === 'host'}
      disabled={runner === 'host' && !accepted}
      command={command}
      onConfirm={() => onConfirm(runner === 'host' && accepted)}
      onClose={onClose}
    >
      {app && <p>{t('factory.runnerConfirm.next')}</p>}
      {runner !== 'docker' && (
        <ul className="factory-list">
          {(runner === 'host' ? HOST_REACH : WSL_REACH).map((k) => (
            <li key={k}>{t(k)}</li>
          ))}
        </ul>
      )}
      {runner === 'host' && (
        <>
          <Callout tone="warn">{t('factory.host.note')}</Callout>
          <Checkbox checked={accepted} onChange={(e) => setAccepted(e.target.checked)}>
            {t('factory.host.accept')}
          </Checkbox>
        </>
      )}
      {children}
    </Confirm>
  )
}
