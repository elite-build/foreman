// The settings menu: a search box over two trees, the categories (each one page; pages.ts) and the repositories
// (repository → its pages). One tab stop per tree: ↑ ↓ move, Enter opens a page; in the repositories → opens a
// repository (and its page), ← closes it. While searching, the results fill the page (SearchResults.tsx) and each
// category here says how many it has. Docked beside the page, or, in a narrow window, in the header's Menu popover.
import { ArrowLeft, ChevronRight, Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { workspaceRepos } from '../../../../shared/organizations'
import type { Repo } from '../../../../shared/types'
import { useT } from '../../i18n'
import { openSettingsPage, useStore, type RepoSection, type SettingsPage } from '../../store'
import { Button, IconButton, Kbd, TextInput, Tree, TreeItem, type TreeNodeRow } from '../../ui'
import { useLucideIcon } from '../../lucideIcons'
import { linkTo, pageNode, pageOf, settingsTree, type SettingsNode } from './pages'
import { categoryOf, REPO_TAB_LABELS, SETTINGS } from './registry'
import { categoryIcon, type SearchItem } from './searchIndex'

const REPO_TABS = Object.keys(REPO_TAB_LABELS) as RepoSection[]

/** The menu's tree for the open page (an agent that isn't turned on is listed while its page is open). */
export function useSettingsTree(page: SettingsPage | null): SettingsNode[] {
  const t = useT()
  const platform = useStore((s) => s.snapshot!.platform)
  const agentPrefs = useStore((s) => s.snapshot!.settings.agentPrefs)
  const openAgent = page?.section === 'agents' ? page.agent : undefined
  return useMemo(() => settingsTree({ t, platform, agentPrefs, openAgent }), [t, platform, agentPrefs, openAgent])
}

interface Props {
  page: SettingsPage
  repoTab: (repoId: string) => RepoSection
  onClose: () => void
  query: string
  onQuery: (query: string) => void
  // The search's results while there is a query: each category counts its own.
  results: SearchItem[]
  inputRef: RefObject<HTMLInputElement | null>
  // ↓ in the search box: into the results.
  onResults: () => void
  // Beside the page (the default), or in the header's Menu popover, where focus starts on the open page.
  docked?: boolean
  // A page was opened from here (the popover closes).
  onNavigate?: () => void
}

export function SettingsNav({ page, repoTab, onClose, query, onQuery, results, inputRef, onResults, docked = true, onNavigate }: Props) {
  const t = useT()
  // Code repositories only: an organization's memory repository is never listed (Settings → Spaces links it).
  const allRepos = useStore((s) => s.snapshot!.repos)
  const organizations = useStore((s) => s.snapshot!.organizations)
  const repos = useMemo(() => workspaceRepos(allRepos, organizations), [allRepos, organizations])
  const mac = useStore((s) => s.snapshot!.platform === 'darwin')
  const windows = useStore((s) => s.snapshot!.platform === 'win32')
  // A repository's Cloud tab shows once cloud workspaces are on (Settings → Remote workspaces).
  const cloudOn = useStore((s) => Boolean(s.snapshot!.settings.cloud?.enabled))
  const repoTabs = cloudOn ? REPO_TABS : REPO_TABS.filter((tab) => tab !== 'cloud')
  const tree = useSettingsTree(page)
  const searching = query.trim() !== ''

  // The open page's category (an agent's page is on Agents & models), and the open repository, open unless closed by hand.
  const landing = page.section === 'repo' ? undefined : pageNode(tree, page)
  const current = landing && pageOf(tree, landing).category
  const repoId = page.section === 'repo' ? page.repoId : undefined
  const currentTab = page.section === 'repo' ? (page.tab ?? repoTab(page.repoId)) : undefined
  const pageKey = landing ? pageOf(tree, landing).id : `repo:${repoId}/${currentTab}`
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => setClosed(new Set()), [pageKey])
  const isOpen = (id: string) => id === `repo:${repoId}` && !closed.has(id)

  // In the Menu popover, focus starts on the open page.
  const root = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!docked) root.current?.querySelector<HTMLElement>('[role="treeitem"][aria-selected="true"]')?.focus()
  }, [docked])

  // ⌘F (Ctrl+F) focuses the search box.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (!mod || e.shiftKey || e.altKey || e.code !== 'KeyF') return
      // Ctrl+F belongs to the sign-in terminal when it has focus.
      if (!mac && (e.target as Element | null)?.closest?.('.terminal')) return
      e.preventDefault()
      inputRef.current?.focus()
      inputRef.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mac, inputRef])

  const open = (target: SettingsPage) => {
    onQuery('')
    openSettingsPage(target)
    onNavigate?.()
  }

  // Opening a closed repository: back open when its page is open, else its page.
  const toggle = (id: string, first: () => SettingsPage) => {
    if (isOpen(id)) return setClosed(new Set([...closed, id]))
    if (id === `repo:${repoId}`) return setClosed(new Set([...closed].filter((c) => c !== id)))
    open(first())
  }

  // ---- the categories: one page each ----
  const byId = useMemo(() => new Map(tree.map((n) => [n.id, n])), [tree])
  const rows: TreeNodeRow[] = tree.map((node) => ({ path: node.id, dir: false, depth: 0, label: node.label }))

  const counts = useMemo(() => {
    const out = new Map<string, number>()
    if (searching) for (const r of results) out.set(r.groupKey, (out.get(r.groupKey) ?? 0) + 1)
    else for (const row of SETTINGS) if (row.page.section !== 'repo' && (!row.mac || mac) && (!row.windows || windows)) out.set(categoryOf(row.page.section), (out.get(categoryOf(row.page.section)) ?? 0) + 1)
    return out
  }, [searching, results, mac, windows])
  const countOf = (key: string): ReactNode => {
    const n = counts.get(key)
    if (searching) return n ? <span className="set-nav-count">{t('settings.search.found', { count: n })}</span> : null
    return n ? <span className="set-nav-count">{n}</span> : null
  }

  // ---- the repositories tree ----
  const repoRows: TreeNodeRow[] = repos.flatMap((r) => {
    const id = `repo:${r.id}`
    const expanded = isOpen(id)
    return [{ path: id, dir: true, depth: 0, expanded, label: r.name }, ...(expanded ? repoTabs.map((tab) => ({ path: `${id}/${tab}`, dir: false, depth: 1, label: t(REPO_TAB_LABELS[tab]) })) : [])]
  })
  const repoSelected = repoId ? (isOpen(`repo:${repoId}`) ? `repo:${repoId}/${currentTab}` : `repo:${repoId}`) : undefined

  return (
    <nav ref={root} className={docked ? 'set-nav set-nav-docked' : 'set-nav'} aria-label={t('settings.nav.label')}>
      <div className={docked ? 'titlebar drag set-nav-top' : 'set-nav-top'}>
        <Button size="sm" variant="ghost" icon={<ArrowLeft size={13} />} title="Esc" onClick={onClose}>
          {t('common.back')}
        </Button>
      </div>
      <div className="set-nav-search">
        <Search size={14} className="set-nav-search-icon faint" aria-hidden />
        <TextInput
          ref={inputRef}
          className="set-nav-search-input"
          aria-label={t('settings.search.label')}
          placeholder={t('settings.search.placeholder')}
          value={query}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape' && query) {
              // Clear first; the next Escape closes settings.
              e.preventDefault()
              e.stopPropagation()
              onQuery('')
            } else if (e.key === 'ArrowDown' && searching && results.length) {
              e.preventDefault()
              onResults()
            } else if (e.key === 'Enter' && searching && results.length) {
              // The best match, as the list shows it first in its group.
              e.preventDefault()
              open(results[0].target)
            }
          }}
        />
        <span className="set-nav-search-end">
          {query ? (
            <IconButton
              label={t('settings.search.clear')}
              onClick={() => {
                onQuery('')
                inputRef.current?.focus()
              }}
            >
              <X size={12} />
            </IconButton>
          ) : (
            <Kbd aria-hidden>{mac ? '⌘F' : 'Ctrl+F'}</Kbd>
          )}
        </span>
      </div>
      <div className="set-nav-scroll">
        <Tree label={t('settings.nav.label')} className="set-nav-tree" rows={rows} onToggle={() => undefined} onOpen={(id) => open(linkTo(byId.get(id)!))}>
          {tree.map((node) => {
            const Icon = categoryIcon(node.category)
            const here = node.id === current
            return (
              <TreeItem key={node.id} path={node.id} selected={here} aria-current={here ? 'page' : undefined} className="set-nav-item">
                <Icon size={14} aria-hidden className="set-nav-icon" />
                <span className="set-nav-text">{node.label}</span>
                {countOf(node.category)}
              </TreeItem>
            )
          })}
        </Tree>
        <div className="set-nav-section" aria-hidden>
          {t('settings.nav.repositories')}
        </div>
        {repos.length > 0 ? (
          <Tree
            label={t('settings.nav.repositories')}
            className="set-nav-tree"
            rows={repoRows}
            onToggle={(id) => toggle(id, () => ({ section: 'repo', repoId: id.slice('repo:'.length), tab: repoTab(id.slice('repo:'.length)) }))}
            onOpen={(path) => {
              const [id, tab] = path.slice('repo:'.length).split('/')
              open({ section: 'repo', repoId: id, tab: tab as RepoSection })
            }}
          >
            {repoRows.map((row) => {
              const repo = row.depth === 0 ? repos.find((r) => `repo:${r.id}` === row.path) : undefined
              const here = repo ? repoId === repo.id && !row.expanded : row.path === `repo:${repoId}/${currentTab}`
              return (
                <TreeItem key={row.path} path={row.path} selected={row.path === repoSelected} aria-current={here ? 'page' : undefined} title={repo?.rootPath} className="set-nav-item">
                  <NavChevron dir={row.dir} open={Boolean(row.expanded)} />
                  {repo && <RepoAvatar repo={repo} />}
                  <span className="set-nav-text">{row.label}</span>
                  {repo && countOf(`repo:${repo.id}`)}
                </TreeItem>
              )
            })}
          </Tree>
        ) : (
          <p className="set-nav-empty">{t('common.none')}</p>
        )}
      </div>
    </nav>
  )
}

/** A group's open/closed mark (the tree says it in words: aria-expanded); a page gets the same room, empty. */
function NavChevron({ dir, open }: { dir: boolean; open: boolean }) {
  return <span className="set-nav-chevron">{dir && <ChevronRight size={12} className={open ? 'open' : undefined} aria-hidden />}</span>
}

function RepoAvatar({ repo }: { repo: Repo }) {
  const icon = repo.icon
  const Lucide = useLucideIcon(icon?.kind === 'lucide' ? icon.name : undefined)
  if (icon?.kind === 'image') return <img className="set-repo-avatar image" src={icon.dataUrl} alt="" />
  if (icon?.kind === 'emoji') return <span className="set-repo-avatar emoji" aria-hidden>{icon.value}</span>
  if (Lucide) return <Lucide size={14} />
  return (
    <span className="set-repo-avatar letter" aria-hidden>
      {(repo.name.trim()[0] ?? '?').toUpperCase()}
    </span>
  )
}
