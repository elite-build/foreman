// Settings → Connections → Devices → Remote access (docs/connect.md): sign this computer in with GitHub so it is on
// your list at the hub, and see and revoke the devices that came in through it. Signing in is GitHub's device flow: the
// window shows the code, the main process polls, and `connect-hub` events say when it has moved on.
import { useCallback, useEffect, useState } from 'react'
import { DEFAULT_HUB_URL, type ConnectHubInfo } from '../../../../shared/connectHub'
import { deviceAccess, type MobileDevice } from '../../../../shared/mobile'
import { timeAgo } from '../../../../shared/i18n/time'
import { useT } from '../../i18n'
import { api, attempt, onConnectHub } from '../../store'
import { ActionRow, Button, Callout, LinkButton, Status, TextInput } from '../../ui'
import { CopyText } from './AgentAccessSection'
import { Row, saveSettings, Section, ToggleRow, useSettings } from './controls'
import './remoteAccess.css'

/** What main says about the link to the hub: read once, then again whenever a `connect-hub` event says it moved. */
function useConnectHub(): [ConnectHubInfo | null, MobileDevice[], () => void] {
  const [info, setInfo] = useState<ConnectHubInfo | null>(null)
  const [devices, setDevices] = useState<MobileDevice[]>([])
  const refresh = useCallback(() => {
    void api.connectHubInfo().then(setInfo, () => undefined)
    void api.mobileInfo().then((m) => setDevices(m.devices.filter((d) => d.connect)), () => undefined)
  }, [])
  useEffect(() => {
    refresh()
    return onConnectHub(refresh)
  }, [refresh])
  return [info, devices, refresh]
}

const hostOf = (url: string): string => {
  try { return new URL(url).host } catch { return url }
}

function DeviceRow({ device, onChange }: { device: MobileDevice; onChange: () => void }) {
  const t = useT()
  const revoke = async () => {
    if (!window.confirm(t('settings.remote.revokeConfirm', { name: device.name }))) return
    await attempt(() => api.mobileRevokeDevice(device.id))
    onChange()
  }
  const access = t(`phone.access.${deviceAccess(device)}`)
  const when = device.lastSeen ? timeAgo(device.lastSeen, t.locale) : timeAgo(device.pairedAt, t.locale)
  return (
    <li>
      <ActionRow
        divided
        actions={
          <Button size="sm" aria-label={t('settings.remote.revokeNamed', { name: device.name })} onClick={() => void revoke()}>
            {t('settings.remote.revoke')}
          </Button>
        }
      >
        <span className="ra-device">
          <span className="ra-device-name">{device.name}</span>
          <span className="faint small">{t('settings.remote.deviceLine', { who: device.connect?.user ?? '', access, when })}</span>
        </span>
      </ActionRow>
    </li>
  )
}

/** How the tunnel the hub made is doing; a failure says why and that it retries. */
function TunnelStatus({ tunnel }: { tunnel: NonNullable<ConnectHubInfo['tunnel']> }) {
  const t = useT()
  switch (tunnel.state) {
    case 'running': return <Status tone="ok" label={t('settings.remote.tunnelRunning')} />
    case 'failed': return <Status tone="error" label={t('settings.remote.tunnelFailed', { error: tunnel.error ?? '' })} />
    case 'downloading': return <Status tone="info" busy label={t('settings.remote.tunnelDownloading')} />
    case 'starting': return <Status tone="info" busy label={t('settings.remote.tunnelStarting')} />
    default: return <Status tone="off" label={t('settings.remote.tunnelOff')} />
  }
}

export function RemoteAccessSection() {
  const t = useT()
  const settings = useSettings()
  const [info, devices, refresh] = useConnectHub()
  // "Checked in 20 s ago" ages on its own.
  const [, tick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 30_000)
    return () => clearInterval(id)
  }, [])

  const hubUrl = info?.hubUrl || settings.connectHubUrl || DEFAULT_HUB_URL
  const hub = hostOf(hubUrl)
  // An address that is set but not on is the person's to sort out. With none at all the hub makes a tunnel for the computer,
  // if it says it makes them (main asks it); if it says it doesn't, the computer needs an address of its own first.
  const needsAddress = Boolean(settings.mobileUrl) && !settings.mobileEnabled
  const willTunnel = !settings.mobileUrl && info?.hubMakesTunnels === true
  const noTunnels = !settings.mobileUrl && info?.hubMakesTunnels === false
  const signIn = async () => {
    await attempt(() => api.connectHubSignIn())
    refresh()
  }
  const cancel = async () => {
    await attempt(() => api.connectHubCancelSignIn())
    refresh()
  }
  const disconnect = async () => {
    if (!window.confirm(t('settings.remote.disconnectConfirm', { hub }))) return
    await attempt(() => api.connectHubLeave())
    refresh()
  }

  let body
  if (!info) body = null
  else if (info.registered) {
    const status = info.lastError
      ? { tone: 'error' as const, label: t('settings.remote.checkFailed', { error: info.lastError }) }
      : info.lastCheckIn
        ? { tone: 'ok' as const, label: t('settings.remote.checkedIn', { when: timeAgo(info.lastCheckIn, t.locale) }) }
        : { tone: 'off' as const, label: t('settings.remote.noCheckIn') }
    body = (
      <>
        <Row label={t('settings.remote.signedInAs', { login: info.login ?? '' })}>
          <LinkButton size="sm" onClick={() => void attempt(() => api.openExternal(info.hubUrl))}>
            {t('settings.remote.openHub', { hub })}
          </LinkButton>
        </Row>
        <Row label={t('settings.remote.computer')}>
          <span>{info.name}</span>
        </Row>
        <Row label={t('settings.remote.address')}>
          <span className="mono">{info.address}</span>
        </Row>
        {info.tunnel && (
          <Row label={t('settings.remote.tunnel')}>
            <TunnelStatus tunnel={info.tunnel} />
          </Row>
        )}
        <Row label={t('settings.remote.hub')}>
          <Status tone={status.tone} label={status.label} />
        </Row>
        <ToggleRow
          id="connect-require-approval"
          label={t('settings.remote.approve')}
          help={t('settings.remote.approveHelp')}
          checked={settings.connectRequireApproval !== false}
          onChange={(connectRequireApproval) => void saveSettings({ connectRequireApproval })}
        />
        <Row
          label={t('settings.remote.devices')}
          below={
            devices.length ? (
              <ul className="ra-devices" aria-label={t('settings.remote.devices')}>
                {devices.map((d) => (
                  <DeviceRow key={d.id} device={d} onChange={refresh} />
                ))}
              </ul>
            ) : (
              <Callout tone="neutral">{t('settings.remote.devicesNone')}</Callout>
            )
          }
        />
        <Row label={t('settings.remote.disconnect')} help={t('settings.remote.disconnectHelp')}>
          <Button size="sm" variant="danger" onClick={() => void disconnect()}>
            {t('settings.remote.disconnectButton')}
          </Button>
        </Row>
      </>
    )
  } else if (info.phase === 'waiting') {
    const minutes = info.signIn ? Math.max(1, Math.round((info.signIn.expiresAt - Date.now()) / 60_000)) : 15
    body = (
      <>
        {info.signIn && (
          <Row label={t('settings.remote.codeLabel')} help={t('settings.remote.codeHelp', { minutes })} stacked>
            {(control) => <CopyText control={control} value={info.signIn!.code} copyLabel={t('settings.remote.codeCopy')} />}
          </Row>
        )}
        <div className="ra-actions">
          {info.signIn && (
            <LinkButton size="sm" onClick={() => void attempt(() => api.openExternal(info.signIn!.url))}>
              {t('settings.remote.codeOpen')}
            </LinkButton>
          )}
          <Button size="sm" onClick={() => void cancel()}>
            {t('settings.remote.cancel')}
          </Button>
          <Status tone="info" busy label={t('settings.remote.waiting')} />
        </div>
      </>
    )
  } else if (info.phase === 'registering') {
    body = (
      <div className="ra-actions">
        <Status tone="info" busy label={t('settings.remote.registering')} />
      </div>
    )
  } else {
    body = (
      <>
        {info.phase === 'failed' && info.lastError && (
          <div className="ra-callout">
            <Callout tone="error" role="alert">
              {t('settings.remote.failed', { error: info.lastError })}
            </Callout>
          </div>
        )}
        {/* M19: the blocked states in plain words, with the way out here rather than in CLI setting names. */}
        {needsAddress && (
          <div className="ra-callout">
            <Callout
              tone="neutral"
              actions={
                <>
                  <Button size="sm" onClick={() => void attempt(() => api.mobileConfigure(true, settings.mobileUrl))}>
                    {t('settings.remote.turnOnPrivate')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void attempt(() => api.mobileConfigure(false, ''))}>
                    {t('settings.remote.forgetAddress')}
                  </Button>
                </>
              }
            >
              {t('settings.remote.needsAddressPlain', { url: settings.mobileUrl })}
            </Callout>
          </div>
        )}
        {noTunnels && (
          <div className="ra-callout">
            <Callout tone="neutral">{t('settings.remote.noTunnelsPlain', { hub })}</Callout>
          </div>
        )}
        {noTunnels && <OwnAddressRow />}
        {willTunnel && (
          <div className="ra-callout">
            <Callout tone="neutral">{t('settings.remote.tunnelNote')}</Callout>
          </div>
        )}
        <div className="ra-actions">
          <Button variant="primary" disabled={needsAddress || noTunnels} onClick={() => void signIn()}>
            {t('settings.remote.signIn')}
          </Button>
        </div>
        <Row label={t('settings.remote.learns', { hub })} help={t('settings.remote.learnsHelp')} />
        <Row label={t('settings.remote.ownNetwork')} help={t('settings.remote.ownNetworkHelp')} />
      </>
    )
  }
  return (
    <Section part="remote" title={t('settings.remote.title')} description={t('settings.remote.desc', { hub })}>
      {body}
    </Section>
  )
}

/** M19: this computer's own https address (e.g. from Tailscale Serve), for a hub that doesn't make one. */
function OwnAddressRow() {
  const t = useT()
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    await attempt(() => api.mobileConfigure(true, url))
    setBusy(false)
  }
  return (
    <Row id="remote-own-address" label={t('settings.remote.ownAddress')} help={t('settings.remote.ownAddressHelp')}>
      {(control) => (
        <>
          <TextInput {...control} mono value={url} placeholder="https://my-computer.tailnet.ts.net" spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
          <Button size="sm" disabled={busy || !url.trim()} onClick={() => void save()}>
            {t('settings.remote.useAddress')}
          </Button>
        </>
      )}
    </Row>
  )
}
