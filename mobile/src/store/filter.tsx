// Which computer the tabs show: every computer (null) or one. Kept in memory: a relaunch starts on all computers.
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import type { ComputerLink } from '../api/connection'
import { useLinks } from './AppProvider'

export interface ComputerFilterValue {
  computerId: string | null
  setComputerId(id: string | null): void
}

const ComputerFilterContext = createContext<ComputerFilterValue | null>(null)

export function ComputerFilterProvider({ children }: { children: ReactNode }) {
  const [computerId, setComputerId] = useState<string | null>(null)
  const value = useMemo<ComputerFilterValue>(() => ({ computerId, setComputerId }), [computerId])
  return <ComputerFilterContext.Provider value={value}>{children}</ComputerFilterContext.Provider>
}

export function useComputerFilter(): ComputerFilterValue {
  const value = useContext(ComputerFilterContext)
  if (!value) throw new Error('useComputerFilter needs <ComputerFilterProvider>')
  return value
}

/** The links the tabs show: all of them, or only the chosen computer's. A chosen computer that is no longer paired shows all. */
export function useFilteredLinks(): ComputerLink[] {
  const { computerId } = useComputerFilter()
  const links = useLinks()
  if (computerId === null) return links
  const chosen = links.filter((link) => link.computer.id === computerId)
  return chosen.length > 0 ? chosen : links
}
