// The approval's decision, fixed under the page (mock 17 A): what you approve with its short hash, Send back and Approve.
// Approve asks once more with the full hash. The hash and the words are taken when the question opens, so a packet that
// changes underneath is refused by main, never approved unread.
import { useState } from 'react'
import { approveCommand } from '../../../../shared/factoryView'
import { useT } from '../../i18n'
import { Button, Status, Tag } from '../../ui'
import { act, Confirm, ElsewhereNote, FootBar, Refused, useCanAct } from './act'
import { CopyCommand } from './CopyCommand'
import { SendBackDialog } from './SendBackDialog'
import '../../styles/factory.css'

export function DecisionBar({
  appId,
  orderId,
  name,
  hash,
  summary,
  details,
  sendBackTo,
  blocked
}: {
  appId: string
  orderId?: string
  // `<app>` or `<app>/<n>`.
  name: string
  hash: string
  // What the packet holds, in a line under the title.
  summary: string
  // What the confirmation says is approved, and what happens next.
  details: string[]
  sendBackTo: string
  // Set when the packet can't be approved as it is; the page says why.
  blocked?: boolean
}) {
  const t = useT()
  const canAct = useCanAct()
  const [asking, setAsking] = useState<{ hash: string; details: string[] } | null>(null)
  const [changed, setChanged] = useState<{ was: string; now: string } | null>(null)
  const [sendingBack, setSendingBack] = useState(false)
  const approve = async () => {
    if (!asking) return
    const result = await act({ kind: 'approve', appId, ...(orderId ? { orderId } : {}), hash: asking.hash }, { quiet: true })
    setAsking(null)
    if (!result || result.ok) return
    if (result.refusal === 'packet-changed' && result.hash) setChanged({ was: asking.hash, now: result.hash })
    else showRefusal(result.message)
  }
  const [refused, showRefusal] = useState<string | null>(null)
  const short = (h: string) => h.slice(0, 12)
  return (
    <>
      <FootBar label={t('factory.decision.label', { ref: name })}>
        <span className="factory-bar-what">
          <span className="factory-setup-row">
            <Status tone="warn" label={t('factory.status.waiting')} />
            <strong>{t(orderId ? 'factory.decision.order' : 'factory.decision.app', { ref: name })}</strong>
          </span>
          <span className="faint small">{t('factory.decision.summary', { hash: short(hash), summary })}</span>
        </span>
        <CopyCommand command={approveCommand(name, hash)} forRef={t('factory.appPacket.copy.approve', { app: name })} />
        {canAct ? (
          <>
            <Button onClick={() => setSendingBack(true)}>{t('factory.decision.sendBack')}</Button>
            <Button variant="primary" disabled={blocked} onClick={() => setAsking({ hash, details })}>
              {t('factory.decision.approve')}
            </Button>
          </>
        ) : (
          <ElsewhereNote />
        )}
      </FootBar>
      {asking && (
        <Confirm
          title={t(orderId ? 'factory.decision.confirmOrder' : 'factory.decision.confirmApp', { ref: name })}
          confirmLabel={t('factory.decision.confirm', { hash: short(asking.hash) })}
          command={approveCommand(name, asking.hash)}
          onClose={() => setAsking(null)}
          onConfirm={approve}
        >
          <p>{t('factory.decision.exactly')}</p>
          <Tag mono className="factory-hash">
            {asking.hash}
          </Tag>
          {asking.details.map((d) => (
            <p key={d}>{d}</p>
          ))}
          <p className="faint small">{t('factory.decision.ifChanged')}</p>
        </Confirm>
      )}
      {changed && (
        <Refused
          title={t(orderId ? 'factory.decision.confirmOrder' : 'factory.decision.confirmApp', { ref: name })}
          heading={t('factory.decision.changed')}
          action={t('factory.decision.showNew')}
          onAction={() => setChanged(null)}
          onClose={() => setChanged(null)}
        >
          {t('factory.decision.changedBody', { was: short(changed.was), now: short(changed.now) })}
        </Refused>
      )}
      {refused && (
        <Refused title={t(orderId ? 'factory.decision.confirmOrder' : 'factory.decision.confirmApp', { ref: name })} heading={t('factory.decision.nothing')} onClose={() => showRefusal(null)}>
          {refused}
        </Refused>
      )}
      {sendingBack && <SendBackDialog appId={appId} orderId={orderId} name={name} to={sendBackTo} onClose={() => setSendingBack(false)} />}
    </>
  )
}
