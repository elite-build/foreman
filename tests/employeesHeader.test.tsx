// @vitest-environment jsdom
// The employees views' header (docs/ai-employees.md §10): breadcrumbs as Automations has them (the organization, the
// section, the page) under the section's own icon, and a Back named after the page opened before this one, going there.
// Opened from outside the view, there is no Back. The store keeps that history (tests/employeesBack.test.ts).
import './domShims'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EmployeeSummary } from '../src/shared/employees'
import type { Project } from '../src/shared/projects'
import { EmployeesView } from '../src/renderer/src/components/employees/EmployeesView'
import type { EmployeesRoute } from '../src/renderer/src/store'
import { fakeState, resetFake, storeModule } from './rendererStore'

vi.mock('../src/renderer/src/store', async () => (await import('./rendererStore')).storeModule)

const spy = (name: string) => storeModule[name] as ReturnType<typeof vi.fn>
const original = fakeState.snapshot
const NOW = new Date().toISOString()
const max: EmployeeSummary = { id: 'e-max1', path: 'bots/e-max1.toml', name: 'Max', role: 'Marketing', colour: 'orange', responsibilities: [], problems: [], state: 'active', changed: false }
const sso = { id: 'p1', orgId: 'o1', slug: 'team-accounts-sso', title: 'Team accounts SSO', phase: 'planning', waits: [], steps: [], createdAt: NOW, updatedAt: NOW } as unknown as Project

beforeEach(() => {
  resetFake()
  for (const name of ['openEmployees', 'backEmployees', 'closeEmployees']) spy(name).mockReset()
  // No memory repository: the page body is a callout, so only the header is under test.
  fakeState.snapshot = { ...original, repos: [], workspaces: [], organizations: [{ id: 'o1', name: 'Acme', createdAt: NOW }], employees: { o1: { head: 'h1', employees: [max] } }, projects: { o1: [sso] } }
})
afterEach(() => {
  cleanup()
  fakeState.snapshot = original
  delete fakeState.employeesBack
})

const view = (route: EmployeesRoute, back: EmployeesRoute[] = []) => {
  fakeState.employeesBack = back
  return render(<EmployeesView route={route} />)
}

describe('the employees header', () => {
  it('a project opened from Channels: Acme › Channels › #channel under the channels icon, and Back to Channels goes there', async () => {
    const user = userEvent.setup()
    view({ orgId: 'o1', page: 'project', id: 'p1' }, [{ orgId: 'o1', page: 'channels' }])
    const nav = screen.getByRole('navigation', { name: 'Where you are' })
    expect(nav.textContent).toBe('AcmeChannels#team-accounts-sso')
    expect(screen.getByRole('heading', { level: 1, name: '#team-accounts-sso' }).getAttribute('aria-current')).toBe('page')
    // The section's own icon, not Team's people.
    expect(nav.querySelector('svg.lucide-hash')).not.toBeNull()
    expect(nav.querySelector('svg.lucide-users')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Back to Channels' }))
    expect(spy('backEmployees')).toHaveBeenCalledTimes(1)
    expect(spy('openEmployees')).not.toHaveBeenCalled()
    // The section crumb is a link of its own.
    await user.click(within(nav).getByRole('button', { name: 'Channels' }))
    expect(spy('openEmployees')).toHaveBeenCalledWith({ orgId: 'o1', page: 'channels' })
  })

  it('names Back after whichever page came before, an employee or a channel, not always the team', () => {
    view({ orgId: 'o1', page: 'project', id: 'p1' }, [{ orgId: 'o1', page: 'team' }, { orgId: 'o1', page: 'employee', id: 'e-max1' }])
    expect(screen.getByRole('button', { name: 'Back to Max' })).toBeTruthy()
    cleanup()
    view({ orgId: 'o1', page: 'employee', id: 'e-max1' }, [{ orgId: 'o1', page: 'project', id: 'p1' }])
    expect(screen.getByRole('button', { name: 'Back to #team-accounts-sso' })).toBeTruthy()
    expect(screen.getByRole('navigation', { name: 'Where you are' }).textContent).toBe('AcmeTeamMax')
    expect(screen.getByRole('navigation', { name: 'Where you are' }).querySelector('svg.lucide-users')).not.toBeNull()
  })

  it('opened from outside the view (the rail, a workspace) has no Back; the section is the current page; Close is Close', () => {
    view({ orgId: 'o1', page: 'channels' })
    expect(screen.queryByRole('button', { name: /^Back/ })).toBeNull()
    const nav = screen.getByRole('navigation', { name: 'Where you are' })
    expect(nav.textContent).toBe('AcmeChannels')
    expect(within(nav).queryByRole('button')).toBeNull()
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Close the team' })).toBeNull()
  })
})
