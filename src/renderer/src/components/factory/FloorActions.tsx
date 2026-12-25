// The Floor's actions (mock 19): Halt and Unhalt in the title bar, Pause, Resume and Take it off the line on each card's
// menu, and where an app runs beside the app. Pause and Resume act at once, with Undo; the rest ask first.
import { ChevronDown, MoreHorizontal, OctagonX } from 'lucide-react'
import { useState } from 'react'
import { FACTORY_RUNNERS, type FactoryRunner } from '../../../../shared/factoryRunner'
import { shellWord, type FactoryAppView, type FactoryOrderView, type FactoryOverview } from '../../../../shared/factoryView'
import { formatClock } from '../../../../shared/i18n/time'
import { useLocale, useT } from '../../i18n'
import { openFactory, showToast } from '../../store'
import { Button, Callout, Field, Glyph, MenuButton, MenuItem, MenuRadioItem, MenuSeparator, TextInput } from '../../ui'
import { act, Confirm, useCanAct } from './act'
import { DiscardDialog } from './DiscardDialog'
import { RunnerConfirm } from './RunnerConfirm'
import '../../styles/factory.css'

const copy = (command: string): void => void navigator.clipboard.writeText(command)

/** Halt, or Unhalt while halted. Nothing to press away from this computer. */
export function HaltButton({ halted }: { halted: boolean }) {
  const t = useT()
  const canAct = useCanAct()
  const [asking, setAsking] = useState<'halt' | 'unhalt' | null>(null)
  const [reason, setReason] = useState('')
  if (!canAct) return null
  const close = () => {
    setAsking(null)
    setReason('')
  }
  return (
    <>
      <Button size="sm" icon={halted ? undefined : <OctagonX size={13} />} onClick={() => setAsking(halted ? 'unhalt' : 'halt')}>
        {t(halted ? 'factory.halt.unhalt' : 'factory.halt.button')}
      </Button>
      {asking === 'halt' && (
        <Confirm
          title={t('factory.halt.title')}
          confirmLabel={t('factory.halt.confirm')}
          danger
          disabled={!reason.trim()}
          command={`foreman factory halt --reason ${shellWord(reason.trim() || '…')}`}
          onClose={close}
          onConfirm={async () => {
            const result = await act({ kind: 'halt', reason: reason.trim() })
            if (result?.ok) close()
          }}
        >
          <ul className="factory-list">
            <li>{t('factory.halt.stops')}</li>
            <li>{t('factory.halt.nothingStarts')}</li>
            <li>{t('factory.halt.publishing')}</li>
            <li>{t('factory.halt.kept')}</li>
          </ul>
          <Field label={t('factory.halt.reason')} description={t('factory.halt.reasonHelp')}>
            {(c) => <TextInput {...c} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
          <p className="faint small">{t('factory.halt.after')}</p>
        </Confirm>
      )}
      {asking === 'unhalt' && (
        <Confirm
          title={t('factory.halt.unhaltTitle')}
          confirmLabel={t('factory.halt.unhaltConfirm')}
          command="foreman factory unhalt"
          onClose={close}
          onConfirm={async () => {
            const result = await act({ kind: 'unhalt' })
            if (result?.ok) close()
          }}
        >
          <ul className="factory-list">
            <li>{t('factory.halt.rerun')}</li>
            <li>{t('factory.halt.recheck')}</li>
            <li>{t('factory.halt.publishingStaysOff')}</li>
          </ul>
        </Confirm>
      )}
    </>
  )
}

export function HaltedBanner({ halted }: { halted: NonNullable<FactoryOverview['halted']> }) {
  const t = useT()
  const locale = useLocale()
  return (
    <Callout tone="warn" title={t('factory.halt.banner')} actions={<HaltButton halted />}>
      {halted.at && <>{t('factory.halt.since', { time: formatClock(halted.at, locale) })} </>}
      {halted.reason && <>“{halted.reason}” · </>}
      {t('factory.halt.bannerBody')}
    </Callout>
  )
}

/** Pause or resume at once, and offer the way back. */
async function toggle(kind: 'pause' | 'resume', appId: string, orderId: string | undefined, said: string, undo: string): Promise<void> {
  const target = { appId, ...(orderId ? { orderId } : {}) }
  const result = await act({ kind, ...target })
  if (result?.ok) showToast(said, 'info', { action: { label: undo, run: () => void act({ kind: kind === 'pause' ? 'resume' : 'pause', ...target }) } })
}

const RESUMABLE = ['paused', 'blocked', 'stopped']

/** Raise a budget, in model calls. Only the owner can; it does not resume what stopped at the old one. */
function BudgetDialog({ appId, orderId, name, limit, onClose }: { appId: string; orderId?: string; name: string; limit: number; onClose: () => void }) {
  const t = useT()
  const [value, setValue] = useState(String(limit * 2))
  const turns = Number(value)
  const ok = Number.isInteger(turns) && turns > limit
  return (
    <Confirm
      title={t('factory.budget.title', { ref: name })}
      confirmLabel={t('factory.budget.confirm')}
      disabled={!ok}
      command={`foreman factory budget ${shellWord(name)} --turns ${ok ? turns : limit}`}
      onClose={onClose}
      onConfirm={async () => {
        const result = await act({ kind: 'budget', appId, ...(orderId ? { orderId } : {}), turns })
        if (result?.ok) onClose()
      }}
    >
      <p>{t('factory.budget.body', { limit })}</p>
      <Field label={t('factory.budget.field')} error={ok || !value.trim() ? undefined : t('factory.budget.invalid', { limit })}>
        {(c) => <TextInput {...c} inputMode="numeric" width={140} autoFocus value={value} onChange={(e) => setValue(e.target.value)} />}
      </Field>
    </Confirm>
  )
}

/** A work order's menu (on its card), or an app's (beside the Floor's app). */
export function LineMenu({ view, order }: { view: FactoryAppView; order?: FactoryOrderView }) {
  const t = useT()
  const canAct = useCanAct()
  const [asking, setAsking] = useState<'discard' | 'budget' | null>(null)
  const appId = view.app.id
  const row = order ?? view.app
  const name = order ? order.ref : view.app.name
  const isGoing = (status: string) => status === 'running' || status === 'queued' || status === 'waiting'
  // The app's own menu acts as main does (factory.ts pause and resume): on its line while that is going, else on its current
  // work order, the lowest that is neither done nor taken off the line; and Resume takes back a line whose work orders all stopped.
  const live = order ? [] : view.orders.filter((o) => !o.discarded && o.status !== 'done')
  const current = live.reduce<FactoryOrderView | undefined>((low, o) => (low === undefined || o.seq < low.seq ? o : low), undefined)
  const resumable = RESUMABLE.includes(row.status) || (current !== undefined && (RESUMABLE.includes(current.status) || live.every((o) => o.status === 'stopped')))
  const going = isGoing(row.status) || (current !== undefined && isGoing(current.status))
  const paused = row.status === 'paused' || (!going && current?.status === 'paused')
  const command = `foreman factory ${paused ? 'resume' : 'pause'} ${shellWord(name)}`
  return (
    <>
      <MenuButton label={t('factory.card.menu', { ref: name })} trigger={<MoreHorizontal size={14} aria-hidden />} iconOnly look="icon" portal>
        {order && <MenuItem onSelect={() => openFactory({ appId, orderId: order.id })}>{t('common.open')}</MenuItem>}
        {canAct && (
          <>
            <MenuItem disabled={!going} reason={t('factory.card.notGoing')} onSelect={() => void toggle('pause', appId, order?.id, t('factory.card.paused', { ref: name }), t('factory.card.undo'))}>
              {t('factory.card.pause')}
            </MenuItem>
            <MenuItem disabled={!resumable} reason={t('factory.card.notPaused')} onSelect={() => void toggle('resume', appId, order?.id, t('factory.card.resumed', { ref: name }), t('factory.card.undo'))}>
              {t('factory.card.resume')}
            </MenuItem>
            {row.turnLimit !== undefined && row.turnLimit > 0 && <MenuItem onSelect={() => setAsking('budget')}>{t('factory.budget.button')}</MenuItem>}
            {order && (
              <MenuItem variant="danger" disabled={order.status === 'done'} reason={t('factory.card.ended')} onSelect={() => setAsking('discard')}>
                {t('factory.discard.button')}
              </MenuItem>
            )}
          </>
        )}
        <MenuSeparator />
        <MenuItem onSelect={() => copy(command)}>{t('factory.copy')}</MenuItem>
      </MenuButton>
      {asking === 'discard' && order && <DiscardDialog appId={appId} orderId={order.id} name={order.ref} onClose={() => setAsking(null)} />}
      {asking === 'budget' && <BudgetDialog appId={appId} orderId={order?.id} name={name} limit={row.turnLimit as number} onClose={() => setAsking(null)} />}
    </>
  )
}

/** Where the app runs, and the way to change it. Every change asks first. */
export function RunnerChip({ view, defaultRunner, wslUnavailable }: { view: FactoryAppView; defaultRunner?: FactoryRunner; wslUnavailable?: string }) {
  const t = useT()
  const canAct = useCanAct()
  const [asking, setAsking] = useState<FactoryRunner | null>(null)
  const runner: FactoryRunner = view.app.runner ?? 'docker'
  const name = view.app.name
  // The shape and the words say it, never colour alone.
  const mark = <Glyph name={runner === 'docker' ? 'ok' : 'warn'} />
  if (!canAct)
    return (
      <span className="factory-setup-row small">
        {mark} {t(`factory.runner.${runner}`)}
      </span>
    )
  return (
    <>
      <MenuButton
        label={t('factory.runner.where', { app: name })}
        // The name starts with what is written on it, then says what it chooses.
        aria-label={`${t(`factory.runner.${runner}`)}. ${t('factory.runner.where', { app: name })}`}
        look="chip"
        small
        portal
        tone={runner === 'docker' ? 'neutral' : 'warn'}
        trigger={
          <>
            {mark} {t(`factory.runner.${runner}`)} <ChevronDown size={12} aria-hidden />
          </>
        }
      >
        {FACTORY_RUNNERS.map((r) => (
          <MenuRadioItem
            key={r}
            checked={r === runner}
            {...(r === 'wsl' && wslUnavailable ? { disabled: true, reason: wslUnavailable } : {})}
            {...(r === defaultRunner ? { description: t('factory.runner.default') } : {})}
            onSelect={() => r !== runner && setAsking(r)}
          >
            {t(`factory.runner.${r}`)}
          </MenuRadioItem>
        ))}
        <MenuSeparator />
        <MenuItem onSelect={() => openFactory({ appId: view.app.id, setup: true })}>{t('factory.runner.factoryDefault')}</MenuItem>
      </MenuButton>
      {asking && (
        <RunnerConfirm
          runner={asking}
          app={name}
          command={`foreman factory runner ${shellWord(name)} ${asking}${asking === 'host' ? ' --i-accept-no-sandbox' : ''}`}
          onClose={() => setAsking(null)}
          onConfirm={async (acceptNoSandbox) => {
            const result = await act({ kind: 'runner', appId: view.app.id, runner: asking, ...(acceptNoSandbox ? { acceptNoSandbox } : {}) })
            if (result?.ok) setAsking(null)
          }}
        />
      )}
    </>
  )
}
