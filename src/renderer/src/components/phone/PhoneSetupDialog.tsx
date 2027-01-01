// Device chip → Connect phone: pairing, and how the phone reaches this computer. The cards choose the mode (same Wi-Fi
// address, or private HTTPS through Tailscale); only that mode's settings appear, under them, so it is asked once.
import { useState } from 'react'
import type { MobileInfo } from '../../../../shared/mobile'
import { useT } from '../../i18n'
import { api, attempt, openPhoneSetup, showToast } from '../../store'
import { Button, Callout, Dialog, Disclosure, Select, Status, TextInput } from '../../ui'
import { Row } from '../settings/controls'
import { PairPanel, type Mode } from './PairPanel'
import { useMobileInfo } from './useMobileInfo'
import '../settings/settings.css'
import './phone.css'

const SERVE_COMMAND = 'tailscale serve --bg 47632'

export function PhoneSetupDialog() {
  const t = useT()
  const [info, setInfo, error, retry] = useMobileInfo(2000)
  return (
    <Dialog title={t('phone.title')} closeLabel={t('common.close')} size="lg" className="phone-setup-modal" onClose={() => openPhoneSetup(false)}>
      <p className="muted phone-setup-intro">
        {t('phone.setup.intro')}
      </p>
      {error && !info && (
        <Callout
          tone="error"
          role="alert"
          actions={
            <Button size="sm" onClick={retry}>
              {t('common.retry')}
            </Button>
          }
        >
          {t('phone.setup.infoFailed', { error })}
        </Callout>
      )}
      <PairPanel info={info} onInfo={setInfo} connection={(mode) => info && <Connection key={`${mode} ${info.url} ${info.lan.address}`} mode={mode} info={info} onInfo={setInfo} />} />
    </Dialog>
  )
}

/** The chosen mode's one row: its address, its state in words, and one Turn on / Turn off. */
function Connection({ mode, info, onInfo }: { mode: Mode; info: MobileInfo; onInfo: (next: MobileInfo) => void }) {
  const t = useT()
  const [url, setUrl] = useState(info.url)
  const [lanAddress, setLanAddress] = useState(
    info.lan.candidates.find((c) => c.address === info.lan.address)?.address || info.lan.candidates[0]?.address || ''
  )
  const [busy, setBusy] = useState(false)
  const configure = async (enabled: boolean) => {
    setBusy(true)
    const next = await attempt(() => (mode === 'private' ? api.mobileConfigure(enabled, url) : api.mobileConfigureLan(enabled, lanAddress)))
    setBusy(false)
    if (next) onInfo(next)
  }
  const on = mode === 'private' ? info.enabled : info.lan.enabled
  const state = <Status tone={on ? 'ok' : 'off'} label={on ? t('common.on') : t('common.off')} />
  // In a frame of its own, as the settings pages draw their rows.
  if (mode === 'lan') {
    return (
      <div className="set-card">
        <Row label={t('phone.setup.lan')} help={t('phone.setup.lanHelp')}>
          {(control) => (
            <>
              <Select
                {...control}
                width={220}
                value={lanAddress}
                onChange={setLanAddress}
                disabled={busy || !info.lan.candidates.length}
                options={
                  info.lan.candidates.length
                    ? info.lan.candidates.map((c) => ({ value: c.address, label: `${c.name} · ${c.address}` }))
                    : [{ value: '', label: t('phone.setup.noIpv4') }]
                }
              />
              {state}
              {on && lanAddress !== info.lan.address && (
                <Button size="sm" disabled={busy} onClick={() => void configure(true)}>
                  {t('phone.setup.updateAddress')}
                </Button>
              )}
              <Button size="sm" disabled={busy || (!on && !lanAddress)} onClick={() => void configure(!on)}>
                {on ? t('phone.setup.turnOff') : t('phone.setup.turnOn')}
              </Button>
            </>
          )}
        </Row>
      </div>
    )
  }
  return (
    <div className="set-card">
      <Row
        label={t('phone.setup.private')}
        help={t('phone.setup.privateHelp')}
        below={
          <Disclosure label={t('phone.setup.publish')}>
            <p className="muted small phone-publish-help">{t('phone.setup.publishHelp')}</p>
            <div className="phone-publish">
              <code>{SERVE_COMMAND}</code>
              <Button size="sm" onClick={() => void navigator.clipboard.writeText(SERVE_COMMAND).then(() => showToast(t('phone.setup.copied')))}>
                {t('common.copy')}
              </Button>
            </div>
          </Disclosure>
        }
      >
        {(control) => (
          <>
            <TextInput {...control} width={260} value={url} placeholder="https://computer.tailnet.ts.net" onChange={(e) => setUrl(e.target.value)} />
            {state}
            {on && url.trim().replace(/\/$/, '') !== info.url && (
              <Button size="sm" disabled={busy} onClick={() => void configure(true)}>
                {t('phone.setup.updateAddress')}
              </Button>
            )}
            <Button size="sm" disabled={busy || (!on && !url.trim())} onClick={() => void configure(!on)}>
              {on ? t('phone.setup.turnOff') : t('phone.setup.turnOn')}
            </Button>
          </>
        )}
      </Row>
    </div>
  )
}
