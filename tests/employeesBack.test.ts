// The employees views' history (docs/ai-employees.md §10): the pages opened inside the view, for the header's Back,
// which is named after the last of them and goes there (tests/employeesHeader.test.tsx). Opened from outside, it is empty.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EmployeesRoute } from '../src/renderer/src/store'

describe('the employees view’s history (store)', () => {
  async function loadStore() {
    vi.resetModules()
    vi.stubGlobal('window', { foreman: { invoke: {}, send: {}, onEvent() {} }, addEventListener() {}, dispatchEvent() {} })
    vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} })
    vi.stubGlobal('document', { hasFocus: () => true })
    return import('../src/renderer/src/store')
  }
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('remembers the pages opened inside the view for Back, drops a page Back would reach, and starts over from outside', async () => {
    const store = await loadStore()
    const channels: EmployeesRoute = { orgId: 'o1', page: 'channels' }
    const project: EmployeesRoute = { orgId: 'o1', page: 'project', id: 'p1' }
    const team: EmployeesRoute = { orgId: 'o1', page: 'team' }
    store.openEmployees(channels)
    expect(store.getState().employeesBack).toEqual([])
    store.openEmployees(project)
    expect(store.getState().employeesBack).toEqual([channels])
    // Going to the page Back would go to is going back, not another step.
    store.openEmployees(channels)
    expect(store.getState().employeesBack).toEqual([])
    store.openEmployees(project)
    store.backEmployees()
    expect(store.getState().employeesView).toEqual(channels)
    expect(store.getState().employeesBack).toEqual([])
    // Editing an employee is the same page; Back from the next page returns to the employee, not its form.
    store.openEmployees(team)
    store.openEmployees({ orgId: 'o1', page: 'employee', id: 'e-max1' })
    store.openEmployees({ orgId: 'o1', page: 'employee', id: 'e-max1', edit: true })
    store.openEmployees(project)
    expect(store.getState().employeesBack).toEqual([channels, team, { orgId: 'o1', page: 'employee', id: 'e-max1' }])
    // Another organization, or closing the view, starts over.
    store.openEmployees({ orgId: 'o2', page: 'team' })
    expect(store.getState().employeesBack).toEqual([])
    store.openEmployees(team)
    expect(store.getState().employeesBack).toEqual([])
    store.closeEmployees()
    store.openEmployees(project)
    expect(store.getState().employeesBack).toEqual([])
  })
})
