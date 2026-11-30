// Settings → Connections → Browser (Foreman for Chrome, shared/browserLink.ts): whether agents in a workspace may use one of the user's
// browsers, how to load the extension, which browsers have connected (allow, make default, rename, forget) and the sites
// no agent may open or act on. The browser list is the store's `browserLinks`, kept current by the browser-links event.
import { FolderOpen } from 'lucide-react'
import { useState } from 'react'
import { BROWSER_KIND_LABEL, DEFAULT_BLOCKED_SITES, type BrowserLinkInfo } from '../../../../shared/browserLink'
import { useT } from '../../i18n'
import { api, attempt, showToast, useStore } from '../../store'
import { Button, Callout, Field, LinkButton, Status, Tag, TextInput } from '../../ui'
import { Page, Row, saveSettings, Section, TextAreaRow, ToggleRow, useSettings } from './controls'
import './browser.css'

export function BrowserPage() {
  const t = useT()
  const settings = useSettings()
  return (
    <Page title={t('settings.page.browser')} description={t('settings.browser.desc')}>
      <Section>
        <ToggleRow
          id="browser-control"
          label={t('settings.browser.control.label')}
          help={t('settings.browser.control.help')}
          checked={Boolean(settings.browserControl)}
          onChange={(browserControl) => void saveSettings({ browserControl })}
        />
      </Section>
      {settings.browserControl && (
        <>
          <Section title={t('settings.browser.install.title')} setting="browser-install" description={t('settings.browser.install.help')}>
            <InstallSteps />
          </Section>
          <Section title={t('settings.browser.list.title')} setting="browser-list" description={t('settings.browser.list.help')}>
            <BrowserList />
          </Section>
          {/* One row with its own title, help and ⋯ › Reset, so the section needs no heading. */}
          <Section>
            <BlockedSites />
          </Section>
          <Callout tone="neutral">{t('settings.browser.callout')}</Callout>
        </>
      )}
    </Page>
  )
}

/** The three steps to load the unpacked extension, and a button that shows its folder in the file manager (and registers the host). */
function InstallSteps() {
  const t = useT()
  return (
    <div className="browser-install set-pad">
      <ol className="browser-steps">
        <li>{t('settings.browser.install.step1')}</li>
        <li>{t('settings.browser.install.step2')}</li>
        <li>{t('settings.browser.install.step3')}</li>
      </ol>
      <Button icon={<FolderOpen size={13} />} onClick={() => void attempt(() => api.revealBrowserExtension())}>
        {t('settings.browser.install.reveal')}
      </Button>
    </div>
  )
}

/** Every browser that has connected or is allowed. Empty until the extension has said hello from one. */
function BrowserList() {
  const t = useT()
  const links = useStore((s) => s.browserLinks)
  const defaultId = useSettings().browserDefault
  if (!links.length) return <div className="set-pad muted">{t('settings.browser.list.empty')}</div>
  return (
    <ul className="browser-list" aria-label={t('settings.browser.list.title')}>
      {links.map((link) => (
        <li key={link.id}>
          <BrowserRow link={link} isDefault={link.id === defaultId} />
        </li>
      ))}
    </ul>
  )
}

/**
 * One browser as a settings row: its name, Default tag and state on the label line. Waiting: a name and Allow under it.
 * Allowed: Make default, Rename and a quiet Forget… that asks first, as Devices › Unpair does.
 */
function BrowserRow({ link, isDefault }: { link: BrowserLinkInfo; isDefault: boolean }) {
  const t = useT()
  // The name typed for a waiting browser, or the new name while renaming an allowed one.
  const [name, setName] = useState(BROWSER_KIND_LABEL[link.kind])
  const [renaming, setRenaming] = useState(false)
  const state = link.connected ? (
    <Status tone="ok" label={t('settings.browser.status.connected')} />
  ) : link.allowed ? (
    <Status tone="off" label={t('settings.browser.status.notOpen')} />
  ) : (
    <Status tone="warn" label={t('settings.browser.status.waiting')} />
  )
  const label = (
    <span className="browser-head">
      <span>{link.name}</span>
      {link.allowed && isDefault && <Tag>{t('settings.browser.default')}</Tag>}
      {state}
    </span>
  )
  const allow = async () => {
    // attempt() gives undefined both on success (allowBrowser returns nothing) and on failure, so report success explicitly.
    const saved = await attempt(async () => (await api.allowBrowser(link.id, name.trim() || BROWSER_KIND_LABEL[link.kind]), true))
    if (saved) setRenaming(false)
  }
  const nameField = (fieldLabel: string, help?: string) => (
    <Field label={fieldLabel} description={help}>
      {(control) => <TextInput {...control} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void allow()} />}
    </Field>
  )

  if (!link.allowed) {
    return (
      <Row
        label={label}
        below={
          <div className="browser-name">
            {nameField(t('settings.browser.allow.name'), t('settings.browser.allow.help'))}
            <Button variant="primary" size="sm" onClick={() => void allow()}>
              {t('settings.browser.allow')}
            </Button>
          </div>
        }
      />
    )
  }

  return (
    <Row
      label={label}
      below={
        renaming && (
          <div className="browser-name">
            {nameField(t('settings.browser.rename.name'))}
            <Button variant="primary" size="sm" onClick={() => void allow()}>
              {t('common.save')}
            </Button>
            <Button size="sm" onClick={() => setRenaming(false)}>
              {t('common.cancel')}
            </Button>
          </div>
        )
      }
    >
      {!isDefault && (
        <Button size="sm" onClick={() => void saveSettings({ browserDefault: link.id })}>
          {t('settings.browser.makeDefault')}
        </Button>
      )}
      {!renaming && (
        <Button
          size="sm"
          onClick={() => {
            setName(link.name)
            setRenaming(true)
          }}
        >
          {t('common.rename')}
        </Button>
      )}
      <LinkButton onClick={() => window.confirm(t('settings.browser.forgetConfirm', { name: link.name })) && void attempt(() => api.forgetBrowser(link.id))}>
        {t('settings.browser.forget')}
      </LinkButton>
    </Row>
  )
}

const sameSites = (a: readonly string[], b: readonly string[]) => a.join('\n') === b.join('\n')

/**
 * The sites no agent may open or act on, one per line. A text row like every other: it saves when you leave it (blank lines
 * and stray spaces dropped), and its ⋯ › Reset puts the defaults back with an Undo in the toast.
 */
function BlockedSites() {
  const t = useT()
  const saved = useSettings().browserBlocked ?? DEFAULT_BLOCKED_SITES
  const commit = (text: string) => {
    const sites = text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    // Only blank lines or spaces changed: show the saved list again.
    if (sameSites(sites, saved)) return false
    void saveSettings({ browserBlocked: sites })
  }
  const reset = async () => {
    const before = [...saved]
    if (!(await saveSettings({ browserBlocked: [...DEFAULT_BLOCKED_SITES] }))) return
    showToast(t('settings.browser.blocked.resetDone'), 'info', { action: { label: t('home.board.undo'), run: () => void saveSettings({ browserBlocked: before }) } })
  }
  return (
    <TextAreaRow
      id="browser-blocked"
      label={t('settings.browser.blocked.title')}
      help={t('settings.browser.blocked.help')}
      rows={6}
      value={saved.join('\n')}
      onCommit={commit}
      onReset={sameSites(saved, DEFAULT_BLOCKED_SITES) ? undefined : () => void reset()}
    />
  )
}
