// Settings → Integrations: GitHub, Linear and Slack connections (several accounts per service, one
// default each), hosted MCP servers, Slack rules, and People. Secrets are write-only from here: a connection
// shows who it is and the last four characters of its key, never the key. A hosted MCP server's page (Tools…)
// is drawn in place of the tabs, with a way back.
import { useCallback, useContext, useEffect, useState } from 'react'
import { useT } from '../../../i18n'
import { useStore } from '../../../store'
import { Tab, TabList, Tabs } from '../../../ui'
import { Page, PartView, rowDomId } from '../controls'
import { ConnectionsTab } from './ConnectionsTab'
import { McpServerPage } from './McpServerPage'
import { PeopleTab } from './PeopleTab'
import { SlackRulesTab } from './SlackRulesTab'
import './integrations.css'

type TabKey = 'connections' | 'rules' | 'people'

const TABS: TabKey[] = ['connections', 'rules', 'people']

export function IntegrationsPage() {
  const t = useT()
  // In Settings each of the three is a page of its own (pages.ts); drawn on its own, the page keeps its tabs.
  const view = useContext(PartView)
  const shown = TABS.find((key) => key === view?.part)
  const [tab, setTab] = useState<TabKey>('connections')
  const page = useStore((s) => s.settingsPage)
  // The hosted MCP server whose page is open, if one is.
  const [server, setServer] = useState<string | null>(null)
  // Back from a server's page puts focus on that server's Tools… again.
  const [returnTo, setReturnTo] = useState<string | null>(null)
  const open = useCallback((id: string) => {
    setReturnTo(id)
    setServer(id)
  }, [])
  useEffect(() => {
    setTab(page?.scrollTo === 'slack-rules' ? 'rules' : page?.scrollTo === 'slack-people' ? 'people' : 'connections')
    setServer(null)
  }, [page])
  const back = useCallback(() => setServer(null), [])
  const current = shown ?? tab
  if (server && current === 'connections')
    return (
      <Page title={t('settings.page.integrations')}>
        <McpServerPage serverId={server} onBack={back} />
      </Page>
    )
  return (
    <Page title={t('settings.page.integrations')} description={t('integrations.page.desc')}>
      {!shown && (
        <Tabs className="set-tabs" value={tab} onChange={(next) => setTab(next as TabKey)}>
          <TabList label={t('settings.page.integrations')}>
            <Tab value="connections">{t('integrations.connections.title')}</Tab>
            <Tab value="rules">{t('integrations.rules.title')}</Tab>
            <Tab value="people">{t('integrations.people.title')}</Tab>
          </TabList>
        </Tabs>
      )}
      <div className="int-tab">
        {current === 'connections' && (
          <div id={rowDomId('integrations-connections')}>
            <ConnectionsTab onOpenServer={open} returnTo={returnTo} onReturned={() => setReturnTo(null)} />
          </div>
        )}
        {current === 'rules' && (
          <div id={rowDomId('slack-rules')}>
            <SlackRulesTab />
          </div>
        )}
        {current === 'people' && (
          <div id={rowDomId('slack-people')}>
            <PeopleTab />
          </div>
        )}
      </div>
    </Page>
  )
}
