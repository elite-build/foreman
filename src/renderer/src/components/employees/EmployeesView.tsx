// An organization's employees views, covering the main area like the Memory view (docs/ai-employees.md §10): the Team
// page, the New employee page, one employee's page, the organization's channel, a project's channel and the Channels page
// (§15). It reads the employees in full through the service (the snapshot carries only their summaries) whenever the
// memory repository's head or an employee's lifecycle moves. An archived project isn't in the snapshot: its channel is
// read through the service.
import { ArrowLeft, ChevronRight, Hash, Users, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { EmployeeView } from '../../../../shared/employees'
import type { Project } from '../../../../shared/projects'
import { useT } from '../../i18n'
import { api, backEmployees, closeEmployees, openEmployees, openSettingsPage, useStore, type EmployeesRoute } from '../../store'
import { Callout, IconButton, LinkButton, Spinner } from '../../ui'
import { ChannelsPage } from './ChannelsPage'
import { channelName, orgChannelSlug, projectChannel, projectsPulse } from './projectWords'
import { EmployeePage } from './EmployeePage'
import { NewEmployeePage } from './NewEmployeePage'
import { OrgChannel } from './OrgChannel'
import { ProjectPage } from './ProjectPage'
import { TeamPage } from './TeamPage'
import './employees.css'

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

const TEXT_FIELDS = 'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="url"], input[type="email"]'

/**
 * Whether a text field on the page holds words the person typed and hasn't sent: an answer in their own words, a held
 * action's text being edited, an Ask draft. Escape leaves those alone, wherever focus is.
 */
export function holdsTypedText(root: ParentNode | null): boolean {
  return Boolean(root && [...root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(TEXT_FIELDS)].some((f) => f.value.trim() !== ''))
}

/** The employees in full and how to read them again; null until the first answer. */
export interface EmployeesData {
  employees: EmployeeView[] | null
  error: string
  reload: () => void
}

export function EmployeesView({ route }: { route: EmployeesRoute }) {
  const t = useT()
  const organization = useStore((s) => s.snapshot!.organizations?.find((o) => o.id === route.orgId))
  const memory = useStore((s) => s.snapshot!.repos.find((r) => r.id === organization?.memoryRepoId))
  const roster = useStore((s) => s.snapshot!.employees?.[route.orgId])
  const [employees, setEmployees] = useState<EmployeeView[] | null>(null)
  const [error, setError] = useState('')
  const [round, setRound] = useState(0)
  const reload = useCallback(() => setRound((n) => n + 1), [])
  // What the snapshot says moved: the head, or any employee's lifecycle here.
  const pulse = roster ? `${roster.head}|${roster.employees.map((e) => `${e.id}:${e.state}:${e.changed}:${e.approvedAt ?? ''}`).join(',')}` : ''
  const name = organization?.name ?? ''

  useEffect(() => {
    if (!memory) return
    let live = true
    api.listEmployees(route.orgId).then(
      (list) => {
        if (!live) return
        setEmployees(list.employees)
        setError('')
      },
      (err: unknown) => live && setError(message(err))
    )
    return () => {
      live = false
    }
  }, [route.orgId, memory, pulse, round])

  // Escape closes the Team page and an employee's overview; the New employee page and Edit hold unsaved words, so not
  // those, and not while a field here holds words not yet sent (focus may be on Skip, Cancel, Run now or Send).
  const unsaved = route.page === 'new' || (route.page === 'employee' && Boolean(route.edit))
  const view = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (unsaved) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if ((e.target as Element | null)?.closest?.('.modal, .ui-dialog, input, textarea, select, [role="menu"], [role="listbox"], [role="dialog"]')) return
      if (holdsTypedText(view.current)) return
      e.preventDefault()
      closeEmployees()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [unsaved])

  const employee = route.page === 'employee' ? employees?.find((e) => e.id === route.id) : undefined
  const listed = useStore((s) => (route.page === 'project' ? s.snapshot!.projects?.[route.orgId]?.find((p) => p.id === route.id) : undefined))
  const projectPulse = useStore((s) => projectsPulse(s.snapshot!.projects?.[route.orgId]))
  const [looks, setLooks] = useState(0)
  // An archived channel, read through the service: null when it isn't there at all.
  const [fetched, setFetched] = useState<{ id: string; project: Project | null } | undefined>(undefined)
  const projectId = route.page === 'project' ? route.id : ''
  useEffect(() => {
    if (!projectId || listed) return
    let live = true
    api.listChannels(route.orgId).then(
      (all) => live && setFetched({ id: projectId, project: all.find((p) => p.id === projectId) ?? null }),
      () => live && setFetched({ id: projectId, project: null })
    )
    return () => {
      live = false
    }
  }, [route.orgId, projectId, listed, projectPulse, looks])
  const looked = fetched?.id === projectId ? fetched : undefined
  const project = listed ?? looked?.project ?? undefined
  // A channel opens at its newest post and the message box, as a chat does: the end of its messages column (not the
  // side panel, which folds under it when narrow) at the bottom of the page, once drawn (an archived project once read).
  const body = useRef<HTMLDivElement>(null)
  const opened = route.page === 'channel' ? `channel:${route.orgId}` : route.page === 'project' && project ? `project:${project.id}` : ''
  useLayoutEffect(() => {
    const el = body.current
    const main = el?.querySelector('.channel-main')
    if (!opened || !el || !main) return
    el.scrollTop += main.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom + parseFloat(getComputedStyle(el).paddingBottom || '0')
  }, [opened])
  // Where this page is, as Automations says it: the organization, the section (Team or Channels, a link unless it is
  // this page) and the page, under the section's own icon. Back goes to the page opened before this one, by its name.
  const projects = useStore((s) => s.snapshot!.projects?.[route.orgId])
  const placeName = (place: EmployeesRoute): string => {
    switch (place.page) {
      case 'team':
        return t('employees.team.heading')
      case 'channels':
        return t('projects.heading')
      case 'new':
        return t('employees.page.new')
      case 'channel':
        return channelName(orgChannelSlug(name))
      case 'project': {
        const p = route.page === 'project' && place.id === route.id && project ? project : projects?.find((x) => x.id === place.id)
        return p ? projectChannel(p) : place.id
      }
      case 'employee':
        return employees?.find((e) => e.id === place.id)?.name || roster?.employees.find((e) => e.id === place.id)?.name || place.id
    }
  }
  const inChannels = route.page === 'channels' || route.page === 'channel' || route.page === 'project'
  const section: EmployeesRoute = inChannels ? { orgId: route.orgId, page: 'channels' } : { orgId: route.orgId, page: 'team' }
  const here = route.page === 'project' && !project ? '' : placeName(route)
  const back = useStore((s) => s.employeesBack?.at(-1))
  const data: EmployeesData = { employees, error, reload }

  return (
    <div className="employees-view" ref={view}>
      <header className="titlebar drag employees-head">
        {back && (
          <IconButton label={t('employees.view.backTo', { place: placeName(back) })} onClick={backEmployees}>
            <ArrowLeft size={15} />
          </IconButton>
        )}
        <nav className="employees-crumbs" aria-label={t('employees.view.where')}>
          {inChannels ? <Hash size={15} aria-hidden /> : <Users size={15} aria-hidden />}
          <span>{name}</span>
          <ChevronRight size={12} aria-hidden />
          {route.page !== section.page && (
            <>
              <LinkButton onClick={() => openEmployees(section)}>{placeName(section)}</LinkButton>
              <ChevronRight size={12} aria-hidden />
            </>
          )}
          <span className="employees-crumb-here" role="heading" aria-level={1} aria-current="page">
            {here}
          </span>
        </nav>
        <span className="employees-head-end">
          <IconButton label={t('common.close')} onClick={closeEmployees}>
            <X size={15} />
          </IconButton>
        </span>
      </header>
      <div className="employees-body" ref={body}>
        {!memory ? (
          <Callout tone="info" title={t('employees.view.noMemory', { organization: name })}>
            <LinkButton underline onClick={() => openSettingsPage({ section: 'spaces' })}>
              {t('memory.noMemoryLink')}
            </LinkButton>
          </Callout>
        ) : (
          <>
            {error && (
              <Callout tone="error" role="alert">
                {error}
              </Callout>
            )}
            {route.page === 'team' && <TeamPage orgId={route.orgId} data={data} />}
            {route.page === 'new' && <NewEmployeePage orgId={route.orgId} data={data} />}
            {route.page === 'channel' && <OrgChannel orgId={route.orgId} mention={route.mention} />}
            {route.page === 'channels' && <ChannelsPage orgId={route.orgId} />}
            {route.page === 'project' &&
              (project ? (
                <ProjectPage key={project.id} orgId={route.orgId} project={project} onChanged={() => setLooks((n) => n + 1)} />
              ) : !looked ? (
                <div className="employees-loading" role="status">
                  <Spinner size={13} /> <span>{t('common.loading')}</span>
                </div>
              ) : (
                <Callout tone="warn">{t('projects.view.notFound', { organization: name })}</Callout>
              ))}
            {route.page === 'employee' &&
              (employee ? (
                <EmployeePage key={employee.id} orgId={route.orgId} employee={employee} edit={Boolean(route.edit)} data={data} />
              ) : employees === null && !error ? (
                <div className="employees-loading" role="status">
                  <Spinner size={13} /> <span>{t('common.loading')}</span>
                </div>
              ) : (
                !error && <Callout tone="warn">{t('employees.view.notFound', { organization: name })}</Callout>
              ))}
          </>
        )}
      </div>
    </div>
  )
}
