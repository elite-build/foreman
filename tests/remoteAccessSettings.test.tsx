// @vitest-environment jsdom
// Settings → Connections → Devices → Remote access (docs/connect.md): signing in with GitHub from the window
// (the code, its link, Cancel), what shows once linked (who, the address, the check-in, the approval switch, the devices that
// came in through the hub and Revoke, Disconnect), and the page following `connect-hub` events.
import './domShims'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RemoteAccessSection } from '../src/renderer/src/components/settings/RemoteAccessSection'
import type { ConnectHubInfo } from '../src/shared/connectHub'
import type { MobileDevice } from '../src/shared/mobile'
import { fakeApi, fakeState, resetFake, storeModule } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)

const base: ConnectHubInfo = { registered: false, phase: 'idle', hubUrl: 'https://app.foremanapp.dev', machineId: '', name: '', address: 'https://desk.example.com' }
const waiting: ConnectHubInfo = { ...base, phase: 'waiting', signIn: { code: 'WDJB-MJHT', url: 'https://github.com/login/device', expiresAt: Date.now() + 14 * 60_000 } }
const linked: ConnectHubInfo = { ...base, registered: true, phase: 'registered', machineId: 'm-1', name: 'Desktop', login: 'octocat', lastCheckIn: Date.now() - 20_000 }
const device = (patch: Partial<MobileDevice> = {}): MobileDevice => ({ id: 'd-1', name: 'Chrome on Windows', kind: 'browser', pairedAt: '2026-12-10T09:00:00.000Z', scopes: ['read', 'operate'], transport: 'private', lastSeen: new Date(Date.now() - 2 * 60_000).toISOString(), connect: { user: 'github:octocat', tag: 'AbCdEfGhIjKlMnOpQrStUv' }, ...patch })

let moved: (() => void) | null = null
let current: ConnectHubInfo
let devices: MobileDevice[]

beforeEach(() => {
  resetFake()
  moved = null
  devices = []
  current = base
  Object.assign(fakeState.snapshot.settings, { mobileEnabled: true, mobileUrl: 'https://desk.example.com', connectHubUrl: 'https://app.foremanapp.dev', connectRequireApproval: true })
  storeModule.onConnectHub = (listener: () => void) => {
    moved = listener
    return () => void (moved = null)
  }
  fakeApi.connectHubInfo = vi.fn(async () => current)
  fakeApi.mobileInfo = vi.fn(async () => ({ enabled: true, url: '', port: 0, devices, lan: { enabled: false, address: '', port: 0, candidates: [] } }))
  fakeApi.connectHubSignIn = vi.fn(async () => (current = waiting))
  fakeApi.connectHubCancelSignIn = vi.fn(async () => (current = base))
  fakeApi.connectHubLeave = vi.fn(async () => (current = base))
  fakeApi.mobileRevokeDevice = vi.fn(async () => ({}))
  fakeApi.updateSettings = vi.fn(async () => ({}))
  fakeApi.openExternal = vi.fn(async () => undefined)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const show = async (info: ConnectHubInfo = base, list: MobileDevice[] = []) => {
  current = info
  devices = list
  const view = render(<RemoteAccessSection />)
  await waitFor(() => expect(fakeApi.connectHubInfo).toHaveBeenCalled())
  return view
}

describe('Remote access, signed out', () => {
  it('says what it is for and what the hub learns, and offers one button', async () => {
    await show()
    expect(await screen.findByRole('button', { name: 'Sign in with GitHub' })).toBeTruthy()
    expect(document.body.textContent).toContain('this computer joins your list at app.foremanapp.dev')
    expect(document.body.textContent).toContain('What app.foremanapp.dev learns')
    expect(document.body.textContent).toContain('Never your chats, files or keys.')
    expect(document.body.textContent).toContain('Tailscale and same-Wi-Fi access work without signing in.')
  })

  it('starts the sign-in, and shows the code GitHub gave', async () => {
    const user = userEvent.setup()
    await show()
    await user.click(await screen.findByRole('button', { name: 'Sign in with GitHub' }))
    expect(fakeApi.connectHubSignIn).toHaveBeenCalledTimes(1)
    const code = (await screen.findByRole('textbox', { name: 'Code from GitHub' })) as HTMLInputElement
    expect(code.value).toBe('WDJB-MJHT')
    expect(code.readOnly).toBe(true)
  })

  it('with an address that is set but off: the button is off, and the page says what to turn on or clear', async () => {
    Object.assign(fakeState.snapshot.settings, { mobileEnabled: false, mobileUrl: 'https://desk.example.com' })
    await show()
    const button = (await screen.findByRole('button', { name: 'Sign in with GitHub' })) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(document.body.textContent).toContain('private access is off')
    expect(document.body.textContent).toContain('https://desk.example.com')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Turn on private access' }))
    expect(fakeApi.mobileConfigure).toHaveBeenLastCalledWith(true, 'https://desk.example.com')
    await user.click(screen.getByRole('button', { name: 'Let the hub make one' }))
    expect(fakeApi.mobileConfigure).toHaveBeenLastCalledWith(false, '')
  })

  it('with no address and a hub that makes tunnels: the button works, and the page says the hub will make one', async () => {
    Object.assign(fakeState.snapshot.settings, { mobileEnabled: false, mobileUrl: '' })
    await show({ ...base, address: '', hubMakesTunnels: true })
    const button = (await screen.findByRole('button', { name: 'Sign in with GitHub' })) as HTMLButtonElement
    expect(button.disabled).toBe(false)
    expect(document.body.textContent).toContain('the hub will make one for it')
    expect(document.body.textContent).toContain('cloudflared')
  })

  it('with no address and a hub that makes none: the button is off, and the page says an address is needed', async () => {
    Object.assign(fakeState.snapshot.settings, { mobileEnabled: false, mobileUrl: '' })
    await show({ ...base, address: '', hubMakesTunnels: false })
    const button = (await screen.findByRole('button', { name: 'Sign in with GitHub' })) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(document.body.textContent).toContain('app.foremanapp.dev doesn’t make addresses')
    const user = userEvent.setup()
    await user.type(screen.getByRole('textbox', { name: 'This computer’s address' }), 'https://desk.example.com')
    await user.click(screen.getByRole('button', { name: 'Use this address' }))
    expect(fakeApi.mobileConfigure).toHaveBeenLastCalledWith(true, 'https://desk.example.com')
    expect(document.body.textContent).not.toContain('cloudflared')
  })

  it('with no address and no word from the hub yet: it promises nothing, and lets the person try', async () => {
    Object.assign(fakeState.snapshot.settings, { mobileEnabled: false, mobileUrl: '' })
    await show({ ...base, address: '' })
    const button = (await screen.findByRole('button', { name: 'Sign in with GitHub' })) as HTMLButtonElement
    expect(button.disabled).toBe(false)
    expect(document.body.textContent).not.toContain('cloudflared')
    expect(document.body.textContent).not.toContain('doesn’t make them')
  })

  it('says why a sign-in failed, loudly, and lets the person try again', async () => {
    await show({ ...base, phase: 'failed', lastError: 'The sign-in was declined on GitHub.' })
    expect((await screen.findByRole('alert')).textContent).toContain('That did not work: The sign-in was declined on GitHub.')
    expect(((await screen.findByRole('button', { name: 'Sign in with GitHub' })) as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('Remote access, while GitHub is being answered', () => {
  it('shows the code with a link to GitHub, how long it lasts, and Cancel', async () => {
    const user = userEvent.setup()
    await show(waiting)
    const code = (await screen.findByRole('textbox', { name: 'Code from GitHub' })) as HTMLInputElement
    expect(code.value).toBe('WDJB-MJHT')
    expect(document.body.textContent).toMatch(/works for 1[45] minutes/)
    expect(screen.getByText('Waiting for GitHub…')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy the code' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Open github.com/login/device' }))
    expect(fakeApi.openExternal).toHaveBeenCalledWith('https://github.com/login/device')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(fakeApi.connectHubCancelSignIn).toHaveBeenCalledTimes(1)
  })

  it('says so once GitHub has said yes, and goes on to the linked page when main says it moved', async () => {
    await show(waiting)
    await screen.findByRole('textbox', { name: 'Code from GitHub' })
    current = { ...base, phase: 'registering' }
    await act(async () => moved!())
    expect(await screen.findByText('GitHub said yes. Adding this computer to your list…')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Code from GitHub' })).toBeNull()
    current = linked
    await act(async () => moved!())
    expect(await screen.findByText('Signed in as octocat')).toBeTruthy()
  })
})

describe('Remote access, with a tunnel the hub made', () => {
  const tunneled = (tunnel: NonNullable<ConnectHubInfo['tunnel']>): ConnectHubInfo => ({ ...linked, address: 'https://abcdef012345.t.example.com', tunnel })

  it('says how the tunnel is doing in each state, and why it is down', async () => {
    const states: Array<[NonNullable<ConnectHubInfo['tunnel']>, string]> = [
      [{ hostname: 'abcdef012345.t.example.com', state: 'running' }, 'Tunnel connected'],
      [{ hostname: 'abcdef012345.t.example.com', state: 'downloading' }, 'Downloading cloudflared…'],
      [{ hostname: 'abcdef012345.t.example.com', state: 'starting' }, 'Starting the tunnel…'],
      [{ hostname: 'abcdef012345.t.example.com', state: 'failed', error: 'cloudflared stopped (code 1)' }, 'Tunnel down, trying again: cloudflared stopped (code 1)'],
      [{ hostname: 'abcdef012345.t.example.com', state: 'off' }, 'Tunnel stopped']
    ]
    for (const [tunnel, words] of states) {
      const view = await show(tunneled(tunnel))
      expect(await screen.findByText(words)).toBeTruthy()
      expect(screen.getByText('https://abcdef012345.t.example.com')).toBeTruthy()
      view.unmount()
    }
  })

  it('shows no tunnel row for a computer that brought its own address', async () => {
    await show(linked)
    await screen.findByText('Signed in as octocat')
    expect(screen.queryByText('Tunnel')).toBeNull()
  })
})

describe('Remote access, linked', () => {
  it('shows who, the name and address, and a check-in that is recent', async () => {
    const user = userEvent.setup()
    await show(linked)
    expect(await screen.findByText('Signed in as octocat')).toBeTruthy()
    expect(screen.getByText('Desktop')).toBeTruthy()
    expect(screen.getByText('https://desk.example.com')).toBeTruthy()
    expect(screen.getByText(/Checked in/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Open app.foremanapp.dev' }))
    expect(fakeApi.openExternal).toHaveBeenCalledWith('https://app.foremanapp.dev')
  })

  it('says when the hub can’t be reached, and when it has not been yet', async () => {
    await show({ ...linked, lastError: 'Could not reach app.foremanapp.dev: offline' })
    expect(await screen.findByText(/Not reaching the hub: Could not reach app\.foremanapp\.dev: offline/)).toBeTruthy()
    cleanup()
    const { lastCheckIn: _gone, ...never } = linked
    await show(never)
    expect(await screen.findByText('Not checked in yet')).toBeTruthy()
  })

  it('ties the approval switch to its setting, on by default, and saves a change', async () => {
    const user = userEvent.setup()
    const { container } = await show(linked)
    const toggle = await screen.findByRole('switch', { name: 'Approve each new device here' })
    expect(container.querySelector('#setting-connect-require-approval')?.contains(toggle)).toBe(true)
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    await user.click(toggle)
    await waitFor(() => expect(fakeApi.updateSettings).toHaveBeenCalledWith({ connectRequireApproval: false }))
  })

  it('lists only the devices that came in through the hub, with who they were, and revokes one after asking', async () => {
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await show(linked, [device(), { id: 'qr-1', name: 'iPhone (QR)', kind: 'phone', pairedAt: '2026-12-01T00:00:00Z', scopes: ['read', 'operate'], transport: 'private' }])
    const list = await screen.findByRole('list', { name: 'Devices signed in through the hub' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(1)
    expect(items[0].textContent).toContain('Chrome on Windows')
    expect(items[0].textContent).toContain('github:octocat · Operate')
    await user.click(within(list).getByRole('button', { name: 'Revoke Chrome on Windows' }))
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Chrome on Windows'))
    expect(fakeApi.mobileRevokeDevice).toHaveBeenCalledWith('d-1')
  })

  it('does not revoke when the person says no', async () => {
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    await show(linked, [device()])
    await user.click(await screen.findByRole('button', { name: 'Revoke Chrome on Windows' }))
    expect(fakeApi.mobileRevokeDevice).not.toHaveBeenCalled()
  })

  it('says none yet when no device has come in', async () => {
    await show(linked)
    expect(await screen.findByText(/None yet\. A phone or browser that opens this computer from the hub appears here\./)).toBeTruthy()
  })

  it('disconnects after asking, and leaves everything alone on a no', async () => {
    const user = userEvent.setup()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await show(linked)
    await user.click(await screen.findByRole('button', { name: 'Disconnect' }))
    expect(fakeApi.connectHubLeave).not.toHaveBeenCalled()
    confirm.mockReturnValue(true)
    await user.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('app.foremanapp.dev'))
    await waitFor(() => expect(fakeApi.connectHubLeave).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('button', { name: 'Sign in with GitHub' })).toBeTruthy()
  })
})
