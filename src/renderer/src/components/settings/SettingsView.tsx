import { ArrowLeft, ChevronRight, FileCode, Menu } from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { EnvScope } from '../../../../shared/types'
import { useT } from '../../i18n'
import { api, attempt, openAssistant, openSettingsPage, useStore, type RepoSection, type SettingsPage } from '../../store'
import { rememberSettingsPage } from '../../settingsMemory'
import { Button, Callout, ChipButton, flash, Popover } from '../../ui'
import { AccountPage } from './AccountPage'
import { AdvancedPage } from './AdvancedPage'
import { DataPage } from './DataPage'
import { DevicesPage } from './DevicesPage'
import { UsagePage } from './UsagePage'
import { AgentsPage } from './AgentsPage'
import { AccessibilityPage } from './AccessibilityPage'
import { AppearancePage } from './AppearancePage'
import { Embedded, rowDomId, SavedHint } from './controls'
import { EnvironmentPage } from './EnvironmentPage'
import { settingFlashParts } from './flashParts'
import { BrowserPage } from './BrowserSection'
import { ExperimentalPage } from './ExperimentalPage'
import { CloudPage } from './CloudPage'
import { GeneralPage } from './GeneralPage'
import { GitPage } from './GitPage'
import { IntegrationsPage } from './integrations/IntegrationsPage'
import { ModelsPage } from './ModelsPage'
import { linkTo, memberKey, pageNode, pageOf, pathTo, type Member, type PageRef, type SettingsNode } from './pages'
import { REPO_TAB_LABELS } from './registry'
import { QuickPage } from './QuickTiles'
import { RepoPage } from './RepoPage'
import { SearchResults } from './SearchResults'
import { buildIndex, search } from './searchIndex'
import { SpacesPage } from './SpacesPage'
import { SettingsNav, useSettingsTree } from './SettingsNav'
import './settings.css'

const DEFAULT_REPO_TAB: RepoSection = 'environment'
const USER_ENV: EnvScope = { kind: 'user' }
// Narrower than this (a small window, 200% zoom), the menu folds into the header's Menu button.
const FOLD_BELOW = 640

// The section last viewed per repository, so clicking a repo goes back to it.
const lastRepoTab = new Map<string, RepoSection>()

const close = () => openSettingsPage(null)
const repoTab = (repoId: string, tab?: RepoSection) => tab ?? lastRepoTab.get(repoId) ?? DEFAULT_REPO_TAB

/**
 * Full-height settings: the menu on the left (in a narrow window, behind the header's Menu button), and on the right a
 * category's page (or an agent's, or a repository's), or, while searching, the results. Covers the workspace area of
 * `.main`, and names the page in the window's title while it is open.
 */
export function SettingsView({ page }: { page: SettingsPage }) {
  const t = useT()
  const repos = useStore((s) => s.snapshot!.repos)
  const repoSettings = useStore((s) => s.snapshot!.repoSettings)
  const platform = useStore((s) => s.snapshot!.platform)
  const agentPrefs = useStore((s) => s.snapshot!.settings.agentPrefs)
  // Opened from the assistant's "Show in Settings": one click back to the conversation.
  const fromAssistant = useStore((s) => s.assistantReturn)
  const view = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const searchBox = useRef<HTMLInputElement>(null)
  const resultList = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const folded = useNarrow(view, FOLD_BELOW)
  const tree = useSettingsTree(page)
  const repo = page.section === 'repo' ? repos.find((r) => r.id === page.repoId) : undefined
  const tab = page.section === 'repo' ? repoTab(page.repoId, page.tab) : undefined
  // Where the link lands (a heading, or a page), and the page that is on.
  const landing = page.section === 'repo' ? undefined : pageNode(tree, page)
  const shown = landing && pageOf(tree, landing)
  const pageKey = page.section === 'repo' ? `repo:${page.repoId}:${tab}` : shown?.id

  // Search: every menu entry, setting and repository page; the results replace the page while there is a query.
  const searching = query.trim() !== ''
  const items = useMemo(() => buildIndex(repos, platform === 'darwin', t, platform, agentPrefs), [repos, platform, t, agentPrefs])
  const results = useMemo(() => search(items, query), [items, query])
  const groupOrder = useMemo(() => [...tree.map((n) => n.category), ...repos.map((r) => `repo:${r.id}`)], [tree, repos])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      // The sign-in terminal may need Escape itself.
      if ((e.target as Element | null)?.closest?.('.terminal')) return
      e.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Folded, ⌘F (Ctrl+F) opens the menu, whose search box then takes focus.
  const wantsSearch = useRef(false)
  useEffect(() => {
    if (!folded) return
    const mac = platform === 'darwin'
    const onKey = (e: KeyboardEvent) => {
      const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (!mod || e.shiftKey || e.altKey || e.code !== 'KeyF' || searchBox.current) return
      if (!mac && (e.target as Element | null)?.closest?.('.terminal')) return
      e.preventDefault()
      wantsSearch.current = true
      setMenuOpen(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [folded, platform])
  useEffect(() => {
    if (!menuOpen || !wantsSearch.current) return
    wantsSearch.current = false
    searchBox.current?.focus()
  }, [menuOpen])
  useEffect(() => {
    if (!folded) setMenuOpen(false)
  }, [folded])

  useEffect(() => {
    if (page.section === 'repo' && tab) lastRepoTab.set(page.repoId, tab)
  }, [page, tab])

  // A removed repository's pages go away with it.
  useEffect(() => {
    if (page.section === 'repo' && !repo) openSettingsPage({ section: 'quick' })
  }, [page, repo])

  // The page Settings opens on next time.
  useEffect(() => {
    if (page.section === 'repo') {
      if (repo && tab) rememberSettingsPage({ section: 'repo', repoId: repo.id, tab })
    } else if (shown) rememberSettingsPage(linkTo(shown))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageKey])

  // The window's title names the page while Settings is open ("Settings – General – Foreman"), and is put back after.
  const pageName = repo ? repo.name : shown?.title
  useEffect(() => {
    const before = document.title
    return () => {
      document.title = before
    }
  }, [])
  useEffect(() => {
    if (pageName) document.title = t('settings.windowTitle', { page: pageName })
  }, [pageName, t])

  useEffect(() => {
    scroller.current?.scrollTo?.({ top: 0 })
  }, [pageKey, searching])

  // Scroll to where the link landed: the row it names (lit with a flash, its control focused), or a heading on the
  // page. Rows can appear a moment after the page (when they wait for data), so look for it a few times. Focus that
  // would be lost (a search result that went away, a control behind Settings) moves to where it landed.
  useEffect(() => {
    const row = page.scrollTo
    const heading = !row && landing && shown && landing.id !== shown.id ? landing.ref : undefined
    let tries = 0
    let retry: ReturnType<typeof setTimeout> | undefined
    let unflash: (() => void) | undefined
    const find = () => {
      const target = row ? document.getElementById(rowDomId(row)) : heading ? anchorOf(heading) : scroller.current?.querySelector<HTMLElement>('h1')
      if (!target) {
        if ((row || heading) && ++tries < 20) retry = setTimeout(find, 50)
        return
      }
      if (row) {
        target.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
        // ui/flash: a neutral wash around the row; on a tall block, around its title and description only.
        unflash = flash(target, { parts: settingFlashParts })
        // The row's control takes focus, unless it is being typed into the search box.
        if (!document.activeElement?.closest('.set-nav-search')) focusQuietly(rowControl(target))
        return
      }
      if (heading) target.scrollIntoView?.({ block: 'start' })
      if (focusLost(view.current)) focusQuietly(heading ? (target.querySelector<HTMLElement>('h2, h1') ?? target) : target)
    }
    const frame = requestAnimationFrame(find)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(retry)
      unflash?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page])

  const sharedError = repo ? repoSettings[repo.id]?.sharedError : undefined
  const sharedFile = repo ? repoSettings[repo.id]?.sharedFile : undefined
  // Where you are: the category, and the agent on an agent's page.
  const crumbs = searching ? [t('settings.search.crumb', { query: query.trim() })] : repo && tab ? [repo.name, t(REPO_TAB_LABELS[tab])] : shown ? pathTo(tree, shown.id).map((n) => n.label) : []
  const openResult = (target: SettingsPage) => {
    setQuery('')
    openSettingsPage(target)
  }

  const nav = (docked: boolean) => (
    <SettingsNav
      page={page}
      repoTab={(id) => repoTab(id)}
      onClose={close}
      query={query}
      onQuery={setQuery}
      results={results}
      inputRef={searchBox}
      onResults={() => resultList.current?.querySelector<HTMLElement>('button.set-result-main')?.focus()}
      docked={docked}
      onNavigate={docked ? undefined : () => setMenuOpen(false)}
    />
  )

  return (
    <div className="settings-view" ref={view}>
      {!folded && nav(true)}
      <div className="set-main">
        <header className="titlebar drag set-header">
          <div className="set-header-start">
            {folded && (
              <Popover
                open={menuOpen}
                onOpenChange={setMenuOpen}
                label={t('settings.nav.label')}
                side="bottom"
                align="start"
                portal
                panelClassName="set-nav-popover"
                trigger={(popover) => (
                  <ChipButton {...popover}>
                    <Menu size={13} aria-hidden /> {t('settings.nav.menu')}
                  </ChipButton>
                )}
              >
                {nav(false)}
              </Popover>
            )}
            <nav className="set-crumbs" aria-label={t('settings.crumbs.label')}>
              <span className="muted">{t('settings.nav.label')}</span>
              {crumbs.map((crumb, i) => (
                <Fragment key={i}>
                  <ChevronRight size={13} className="faint" aria-hidden />
                  <span className={i === crumbs.length - 1 ? 'set-crumb-current' : 'muted set-crumb-repo'} aria-current={i === crumbs.length - 1 ? 'page' : undefined}>
                    {crumb}
                  </span>
                </Fragment>
              ))}
            </nav>
          </div>
          <div className="set-header-actions">
            {fromAssistant && (
              <Button size="sm" icon={<ArrowLeft size={13} />} onClick={openAssistant}>
                {t('assistant.back')}
              </Button>
            )}
            <SavedHint />
            {repo && !searching && (
              <Button
                size="sm"
                icon={<FileCode size={13} />}
                title={sharedFile ?? t('settings.header.openSettingsFileHint')}
                onClick={() => void attempt(() => api.openRepoSettingsFile(repo.id))}
              >
                {t('settings.header.openSettingsFile')}
              </Button>
            )}
          </div>
        </header>

        <div className="set-scroll" ref={scroller}>
          <div className="set-content">
            {searching ? (
              <SearchResults
                query={query}
                results={results}
                order={groupOrder}
                onOpen={openResult}
                onExit={(clear) => {
                  if (clear) setQuery('')
                  searchBox.current?.focus()
                }}
                listRef={resultList}
              />
            ) : (
              <>
                {sharedError && (
                  <Callout tone="warn" role="alert" className="set-shared-error">
                    <div>{sharedError}</div>
                    <div className="set-banner-sub">{t('settings.header.sharedErrorNote')}</div>
                  </Callout>
                )}
                {repo && tab ? <RepoPage key={repo.id} repoId={repo.id} tab={tab} /> : shown && <PageView key={shown.id} node={shown} />}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * A page: a category's (the settings pages it holds, top to bottom, under its heading) or an agent's. A page of one
 * settings page is that page, with its own heading.
 */
function PageView({ node }: { node: SettingsNode }) {
  const members = node.members ?? []
  if (members.length === 1)
    return (
      <div data-member={memberKey(members[0])}>
        <SectionPage member={members[0]} />
      </div>
    )
  return (
    <div className="set-page">
      <h1>{node.title}</h1>
      {members.map((member, i) => (
        <div key={memberKey(member)} data-member={memberKey(member)}>
          <Embedded value={{ titled: Boolean(member.titled), first: i === 0 }}>
            <SectionPage member={member} />
          </Embedded>
        </div>
      ))}
    </div>
  )
}

function SectionPage({ member }: { member: Member }) {
  switch (member.section) {
    case 'quick':
      return <QuickPage />
    case 'general':
      return <GeneralPage />
    case 'account':
      return <AccountPage />
    case 'integrations':
      return <IntegrationsPage />
    case 'appearance':
      return <AppearancePage />
    case 'accessibility':
      return <AccessibilityPage />
    case 'models':
      return <ModelsPage />
    case 'git':
      return <GitPage />
    case 'agents':
      // #22: the catalog is the Agents page's front page.
      return <AgentsPage agent={member.agent || 'catalog'} />
    case 'environment':
      return <EnvironmentPage scope={USER_ENV} />
    case 'experimental':
      return <ExperimentalPage />
    case 'advanced':
      return <AdvancedPage />
    case 'usage':
      return <UsagePage />
    case 'data':
      return <DataPage />
    case 'devices':
      return <DevicesPage />
    case 'cloud':
      return <CloudPage />
    case 'spaces':
      return <SpacesPage />
    case 'browser':
      return <BrowserPage />
  }
}

/** A heading on the page: its settings page's block, and in it the part (a Section's or Part's `data-part`). */
function anchorOf(ref: PageRef): HTMLElement | null {
  const member = document.querySelector<HTMLElement>(`.settings-view [data-member="${memberKey(ref)}"]`)
  if (!member || !ref.part) return member
  return member.querySelector<HTMLElement>(`[data-part="${ref.part}"]`) ?? member
}

/** A row's control: what its label names (the row's field). A row with no single control, or a block, is focused itself. */
function rowControl(row: HTMLElement): HTMLElement {
  const label = row.matches('.set-row') ? row.querySelector<HTMLLabelElement>(':scope > .set-row-text label[for]') : null
  const control = label?.htmlFor ? document.getElementById(label.htmlFor) : null
  return control && row.contains(control) && !control.matches(':disabled') ? control : row
}

/** Focus without scrolling (the jump already scrolled); an element that takes no focus of its own takes it programmatically. */
function focusQuietly(el: HTMLElement) {
  if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1')
  el.focus({ preventScroll: true })
}

/** Whether focus is nowhere in Settings: on <body> after what had it went away, or on a control behind it. */
function focusLost(view: HTMLElement | null): boolean {
  const active = document.activeElement
  return !active || active === document.body || !view?.contains(active)
}

/** Whether the element is narrower than `below` CSS pixels (a small window, or zoomed in). */
function useNarrow(ref: RefObject<HTMLElement | null>, below: number): boolean {
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width
      if (width > 0) setNarrow(width < below)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref, below])
  return narrow
}
