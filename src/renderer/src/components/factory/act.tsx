// What the Factory screens share for their actions (decision 2026-12-25). Only the desktop window may act: a browser, or a
// window showing another computer, sees the state and is told where to press (main refuses it anyway: the methods are
// window scope). The CLI's command stays beside each action.
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { FactoryAction, FactoryActionResult, FactorySetupStatus } from '../../../../shared/factoryActions'
import { useT } from '../../i18n'
import { api, attempt, clientKind, refreshFactory, showToast, useStore } from '../../store'
import { Button, Callout, Dialog } from '../../ui'
import { CopyCommand } from './CopyCommand'
import '../../styles/factory.css'

/** True in the desktop window showing this computer's factory. */
export function useCanAct(): boolean {
  const viewing = useStore((s) => Boolean(s.computers?.viewing))
  return clientKind === 'window' && !viewing
}

/** Carries out an action. A refusal is shown as a toast unless the caller says it in place (`quiet`). */
export async function act(action: FactoryAction, options: { quiet?: boolean } = {}): Promise<FactoryActionResult | undefined> {
  const result = await attempt(() => api.factoryAct(action))
  if (result && !result.ok && !options.quiet) showToast(result.message, 'error')
  void refreshFactory()
  return result
}

/** What setup, the title bar and the start dialog know of the factory: asked again when the factory changes. */
export function useSetup(): [FactorySetupStatus | null, () => void] {
  const canAct = useCanAct()
  const factory = useStore((s) => s.factory)
  const flows = useStore((s) => Boolean(s.snapshot?.settings.flows))
  const [status, setStatus] = useState<FactorySetupStatus | null>(null)
  const [again, setAgain] = useState(0)
  useEffect(() => {
    if (!canAct) return
    let live = true
    api
      .factorySetup()
      .then((s) => {
        if (live) setStatus(s ?? null)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [canAct, factory, flows, again])
  return [canAct ? status : null, useCallback(() => setAgain((n) => n + 1), [])]
}

/** Where a page's decision bar goes: under the scroller, so its buttons never scroll away. */
export const FactoryFoot = createContext<HTMLElement | null>(null)

export function FootBar({ label, children }: { label: string; children: ReactNode }) {
  const foot = useContext(FactoryFoot)
  if (!foot) return null
  return createPortal(
    <section className="factory-bar" aria-label={label}>
      {children}
    </section>,
    foot
  )
}

/** What stands where the buttons would be, away from the computer whose factory it is. */
export function ElsewhereNote() {
  const t = useT()
  return <p className="faint small">{t('factory.elsewhere')}</p>
}

/**
 * A confirmation: what will happen, Cancel and the action. `refused` replaces the question with why nothing was done.
 * `command` is the same thing for a terminal.
 */
export function Confirm({
  title,
  confirmLabel,
  danger,
  disabled,
  command,
  forRef,
  onConfirm,
  onClose,
  children
}: {
  title: string
  confirmLabel: string
  danger?: boolean
  disabled?: boolean
  command?: string
  forRef?: string
  onConfirm: () => Promise<unknown> | void
  onClose: () => void
  children: ReactNode
}) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  return (
    <Dialog
      title={title}
      onClose={onClose}
      closeLabel={t('common.close')}
      size="lg"
      footer={
        <>
          {command && <CopyCommand command={command} forRef={forRef ?? title} />}
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            disabled={disabled || busy}
            onClick={() => {
              setBusy(true)
              void Promise.resolve(onConfirm()).finally(() => setBusy(false))
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="factory-new">{children}</div>
    </Dialog>
  )
}

/** A refusal drawn in the dialog's place: what changed, and that nothing was done. */
export function Refused({ title, heading, children, action, onAction, onClose }: { title: string; heading: string; children: ReactNode; action?: string; onAction?: () => void; onClose: () => void }) {
  const t = useT()
  return (
    <Dialog
      title={title}
      onClose={onClose}
      closeLabel={t('common.close')}
      size="lg"
      footer={
        <>
          <Button onClick={onClose}>{t('common.close')}</Button>
          {action && (
            <Button variant="primary" onClick={onAction}>
              {action}
            </Button>
          )}
        </>
      }
    >
      <Callout tone="warn" role="alert" title={heading}>
        {children}
      </Callout>
    </Dialog>
  )
}
