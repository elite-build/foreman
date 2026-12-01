// @vitest-environment jsdom
// Other computers in the window (shared/remote.ts): the device chip and its menu (computers and the phone), the banner
// while another computer is shown, the chip the person at a controlled computer sees, and the Allow / Deny request.
import './domShims'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeviceChip } from '../src/renderer/src/components/computers/DeviceChip'
import { ControlledChip } from '../src/renderer/src/components/computers/ControlledChip'
import { ControlRequestDialog } from '../src/renderer/src/components/computers/ControlRequestDialog'
import { RemoteBanner } from '../src/renderer/src/components/computers/RemoteBanner'
import { BrowserBanner } from '../src/renderer/src/components/computers/BrowserBanner'
import type { ComputersView } from '../src/shared/remote'
import { fakeApi, fakeState, resetFake, storeModule } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)

const spy = (name: string) => storeModule[name] as ReturnType<typeof vi.fn>

function view(patch: Partial<ComputersView> = {}): ComputersView {
  return {
    self: { id: 'pc', name: 'Desk', platform: 'win32', summary: { running: 1, needsYou: 0 } },
    computers: [
      { id: 'mac', name: 'MacBook Pro', platform: 'darwin', status: 'online', summary: { running: 3, needsYou: 1 } },
      { id: 'mini', name: 'Studio Mac mini', platform: 'darwin', status: 'offline' }
    ],
    viewing: null,
    joining: null,
    controllers: [],
    requests: [],
    ...patch
  }
}

const phone = (patch: Record<string, unknown> = {}) => ({ enabled: false, url: '', lan: { enabled: false, address: '', candidates: [] }, devices: [], ...patch })

beforeEach(() => {
  resetFake()
  for (const name of ['viewComputer', 'openPairDialog', 'openSettingsPage', 'openPhoneSetup']) spy(name).mockClear()
  fakeState.computers = view()
  fakeApi.mobileInfo = vi.fn(async () => phone())
})
afterEach(cleanup)

describe('the device chip', () => {
  it('is a quiet phone icon named Connect phone while the phone is off and no computer is paired, opening the same menu', async () => {
    const user = userEvent.setup()
    fakeState.computers = view({ computers: [] })
    render(<DeviceChip />)
    const icon = screen.getByRole('button', { name: 'Connect phone' })
    // An icon, not the pill: no words or status ring on it.
    expect(icon.className).toContain('ui-icon-btn')
    expect(icon.className).not.toContain('ui-chip-btn')
    expect(icon.textContent).toBe('')
    expect(icon.getAttribute('aria-haspopup')).toBe('menu')
    await user.click(icon)
    const menu = screen.getByRole('menu', { name: 'Connect phone' })
    expect(within(menu).queryByRole('menuitemradio')).toBeNull()
    expect(within(menu).getByRole('menuitem', { name: /Pair a computer/ })).toBeTruthy()
    await user.click(within(menu).getByRole('menuitem', { name: /Connect phone/ }))
    expect(spy('openPhoneSetup')).toHaveBeenCalledWith(true)
  })

  it('stays an icon while phone access is on but nothing is paired yet', async () => {
    fakeState.computers = view({ computers: [] })
    fakeApi.mobileInfo = vi.fn(async () => phone({ lan: { enabled: true, address: '192.168.1.5', candidates: [] } }))
    render(<DeviceChip />)
    await waitFor(() => expect(fakeApi.mobileInfo).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: 'Connect phone' }).className).toContain('ui-icon-btn')
  })

  it('becomes the pill, with the phone’s name, once a phone is paired', async () => {
    fakeState.computers = view({ computers: [] })
    fakeApi.mobileInfo = vi.fn(async () => phone({ enabled: true, devices: [{ id: 'd1', name: 'iPhone', pairedAt: '2026-01-01T00:00:00Z' }] }))
    render(<DeviceChip />)
    const chip = await screen.findByRole('button', { name: /iPhone/ })
    expect(chip.className).toContain('ui-chip-btn--pill')
    expect(chip.getAttribute('title')).toBe('Phone connected')
  })

  it('puts a phone pairing waiting for this screen first, in words', async () => {
    fakeApi.mobileInfo = vi.fn(async () => phone({ pending: { id: 'p', code: '123456' } }))
    render(<DeviceChip />)
    expect(await screen.findByRole('button', { name: /Confirm pairing/ })).toBeTruthy()
  })

  it('is the pill with a pairing to confirm even when no computer is paired', async () => {
    fakeState.computers = view({ computers: [] })
    fakeApi.mobileInfo = vi.fn(async () => phone({ pending: { id: 'p', code: '123456' } }))
    render(<DeviceChip />)
    const chip = await screen.findByRole('button', { name: /Confirm pairing/ })
    expect(chip.className).toContain('ui-chip-btn--warn')
    expect(screen.queryByRole('button', { name: 'Connect phone' })).toBeNull()
  })

  it('says which computer the window shows and that another one needs you, in words', () => {
    render(<DeviceChip />)
    const chip = screen.getByRole('button', { name: /This computer/ })
    expect(chip.getAttribute('aria-haspopup')).toBe('menu')
    expect(within(chip).getByLabelText('1 on another computer needs you')).toBeTruthy()
  })

  it('lists the paired computers, switches to an online one, and can’t pick one that is out of reach', async () => {
    const user = userEvent.setup()
    render(<DeviceChip />)
    await user.click(screen.getByRole('button', { name: /This computer/ }))
    const menu = screen.getByRole('menu', { name: 'Devices' })
    const here = within(menu).getByRole('menuitemradio', { name: /Desk/ })
    expect(here.getAttribute('aria-checked')).toBe('true')
    expect(within(menu).getByRole('menuitemradio', { name: /MacBook Pro/ }).textContent).toContain('Online · 3 running · 1 needs you')
    expect((within(menu).getByRole('menuitemradio', { name: /Studio Mac mini/ }) as HTMLButtonElement).disabled).toBe(true)
    await user.click(within(menu).getByRole('menuitemradio', { name: /MacBook Pro/ }))
    expect(spy('viewComputer')).toHaveBeenCalledWith('mac')
  })

  it('offers pairing and settings only for this computer, and the way back while another is shown', async () => {
    const user = userEvent.setup()
    fakeState.computers = view({ viewing: { id: 'mac', name: 'MacBook Pro', state: 'connected' }, self: { id: 'pc', name: 'Desk', platform: 'win32', summary: { running: 0, needsYou: 2 } } })
    render(<DeviceChip />)
    const chip = screen.getByRole('button', { name: /MacBook Pro/ })
    // This computer's own count shows while another is on screen.
    expect(within(chip).getByLabelText('2 on other computers need you')).toBeTruthy()
    await user.click(chip)
    expect(screen.queryByRole('menuitem', { name: /Pair a computer/ })).toBeNull()
    await user.click(screen.getByRole('menuitemradio', { name: /Desk/ }))
    expect(spy('viewComputer')).toHaveBeenCalledWith(null)
  })

  it('says it is waiting while the other computer asks its person', () => {
    fakeState.computers = view({ joining: { id: 'mac', name: 'MacBook Pro', waiting: true } })
    render(<DeviceChip />)
    expect(screen.getByRole('button', { name: /MacBook Pro/ }).getAttribute('title')).toBe('Waiting for someone at MacBook Pro to click Allow…')
  })
})

describe('the remote banner', () => {
  it('isn’t there while the window shows this computer', () => {
    const { container } = render(<RemoteBanner />)
    expect(container.innerHTML).toBe('')
  })

  it('says where the work runs and goes back', async () => {
    const user = userEvent.setup()
    fakeState.computers = view({ viewing: { id: 'mac', name: 'MacBook Pro', state: 'connected' } })
    render(<RemoteBanner />)
    expect(screen.getByRole('status').textContent).toContain('You’re controlling MacBook Pro.')
    expect(screen.queryByRole('button', { name: 'Retry now' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Back to this computer' }))
    expect(spy('viewComputer')).toHaveBeenCalledWith(null)
  })

  it('warns when the link drops, and retries', async () => {
    const user = userEvent.setup()
    fakeState.computers = view({ viewing: { id: 'mac', name: 'MacBook Pro', state: 'lost' } })
    render(<RemoteBanner />)
    expect(screen.getByRole('alert').textContent).toContain('Lost the connection to MacBook Pro.')
    await user.click(screen.getByRole('button', { name: 'Retry now' }))
    expect(spy('viewComputer')).toHaveBeenCalledWith('mac')
  })
})

describe('the browser banner', () => {
  it('isn’t there in the window, or in a browser while it is live', () => {
    fakeState.client = null
    expect(render(<BrowserBanner />).container.innerHTML).toBe('')
    cleanup()
    fakeState.client = { kind: 'browser', status: 'live', name: 'Desk' }
    expect(render(<BrowserBanner />).container.innerHTML).toBe('')
  })

  it('says why a browser isn’t live, and offers a reload when the computer runs a newer Foreman', async () => {
    fakeState.client = { kind: 'browser', status: 'reconnecting', name: 'Desk' }
    render(<BrowserBanner />)
    expect(screen.getByRole('status').textContent).toContain('Reconnecting to Desk…')
    cleanup()
    fakeState.client = { kind: 'browser', status: 'off', name: 'Desk' }
    render(<BrowserBanner />)
    expect(screen.getByRole('status').textContent).toContain('Browser access is off on the computer')
    cleanup()
    fakeState.client = { kind: 'browser', status: 'signedOut', name: 'Desk' }
    render(<BrowserBanner />)
    expect(screen.getByRole('alert').textContent).toContain('This browser was signed out')
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
    fakeState.client = { kind: 'browser', status: 'outdated', name: 'Desk' }
    render(<BrowserBanner />)
    expect(screen.getByRole('alert').textContent).toContain('Foreman was updated. Reload this page.')
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy()
    fakeState.client = null
  })
})

describe('being controlled', () => {
  it('shows who controls this computer and disconnects them', async () => {
    const user = userEvent.setup()
    fakeState.computers = view({ controllers: [{ id: 'pc', name: 'Desk', platform: 'win32', since: '2026-11-02T10:42:00Z' }] })
    render(<ControlledChip />)
    const chip = screen.getByRole('button', { name: /Desk/ })
    expect(chip.getAttribute('title')).toBe('Controlled from Desk')
    await user.click(chip)
    expect(screen.getByText('Desk is controlling this computer')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Disconnect' }))
    await waitFor(() => expect(fakeApi.disconnectController).toHaveBeenCalledWith('pc'))
  })

  it('asks before a computer takes control, and Escape is a no', async () => {
    const user = userEvent.setup()
    fakeState.computers = view({ requests: [{ id: 'r1', deviceId: 'pc', name: 'Desk', platform: 'win32' }] })
    render(<ControlRequestDialog />)
    const dialog = await screen.findByRole('dialog', { name: 'Desk wants to control this computer' })
    await user.click(within(dialog).getByRole('button', { name: 'Allow' }))
    await waitFor(() => expect(fakeApi.answerControlRequest).toHaveBeenCalledWith('r1', true))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(fakeApi.answerControlRequest).toHaveBeenCalledWith('r1', false))
  })
})
