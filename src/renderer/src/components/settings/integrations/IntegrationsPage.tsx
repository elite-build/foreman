// Settings → Connections → Integrations: GitHub, Linear and Slack connections (several accounts per service, one
// default each), hosted MCP servers, Slack rules, and People. Secrets are write-only from here: a connection shows who
// it is and the last four characters of its key, never the key. A hosted MCP server's page (Tools…) is drawn in place
// of the tabs, with a way back.
import { useCallback, useEffect, useState } from 'react'
import { useT } from '../../../i18n'
import { useStore } from '../../../store'
import { Tab, TabList, Tabs } from '../../../ui'
import { Page, rowDomId } from '../controls'
import { ConnectionsTab } from './ConnectionsTab'
import { McpServerPage } from './McpServerPage'
import { PeopleTab } from './PeopleTab'
import { SlackRulesTab } from './SlackRulesTab'
import './integrations.css'

type TabKey = 'connections' | 'rules' | 'people'

const TABS: TabKey[] = ['connections', 'rules', 'people']

export function IntegrationsPage() {
  const t = useT()
  const [tab, setTab] = useState<TabKey>('connections')
  // A link to one of the three (its part, or its row) opens its tab.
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
    const part = TABS.find((key) => key === page?.part)
    setTab(part ?? (page?.scrollTo === 'slack-rules' ? 'rules' : page?.scrollTo === 'slack-people' ? 'people' : 'connections'))
    setServer(null)
  }, [page])
  const back = useCallback(() => setServer(null), [])
  if (server && tab === 'connections')
    return (
      <Page title={t('settings.page.integrations')}>
        <McpServerPage serverId={server} onBack={back} />
      </Page>
    )
  return (
    <Page title={t('settings.page.integrations')} description={t('integrations.page.desc')}>
      <Tabs className="set-tabs" value={tab} onChange={(next) => setTab(next as TabKey)}>
        <TabList label={t('settings.page.integrations')}>
          <Tab value="connections">{t('integrations.connections.title')}</Tab>
          <Tab value="rules">{t('integrations.rules.title')}</Tab>
          <Tab value="people">{t('integrations.people.title')}</Tab>
        </TabList>
      </Tabs>
      <div className="int-tab">
        {tab === 'connections' && (
          <div id={rowDomId('integrations-connections')}>
            <ConnectionsTab onOpenServer={open} returnTo={returnTo} onReturned={() => setReturnTo(null)} />
          </div>
        )}
        {tab === 'rules' && (
          <div id={rowDomId('slack-rules')}>
            <SlackRulesTab />
          </div>
        )}
        {tab === 'people' && (
          <div id={rowDomId('slack-people')}>
            <PeopleTab />
          </div>
        )}
      </div>
    </Page>
  )
}
