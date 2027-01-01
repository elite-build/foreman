import { AGENTS } from '../../../../shared/agents'
import type { Settings } from '../../../../shared/types'
import { useT } from '../../i18n'
import { clientKind, openFactory, openSettingsPage, useStore } from '../../store'
import { Button, LinkButton } from '../../ui'
import { Page, resetSettings, saveSettings, Section, ToggleRow, useSettings } from './controls'

const DEFAULTS = {
  autoPermissionMode: false,
  autoRunAfterSetup: false,
  forkToNewTab: true,
  showResourceUsage: true,
  flows: false,
  pastChatSearch: false,
  replayTraffic: false,
  diagnostics: true
} satisfies Partial<Settings>

export function ExperimentalPage() {
  const t = useT()
  const settings = useSettings()
  const mac = useStore((s) => s.snapshot!.platform) === 'darwin'
  const reset = (key: keyof typeof DEFAULTS) => (settings[key] === DEFAULTS[key] ? undefined : () => void resetSettings([key]))

  return (
    <Page title={t('settings.page.experimental')} description={t('settings.experimental.desc')}>
      <Section>
        <ToggleRow
          id="auto-permission-mode"
          label={t('settings.experimental.autoPermission.label')}
          help={t('settings.experimental.autoPermission.help')}
          detail={
            settings.requireToolApprovals
              ? undefined
              : t.rich('settings.experimental.autoPermission.detailAgent', {
                  agent: (
                    <LinkButton key="agent" underline onClick={() => openSettingsPage({ section: 'agents', agent: 'claude', scrollTo: 'claude-tool-approvals' })}>
                      {AGENTS.claude.label}
                    </LinkButton>
                  )
                })
          }
          checked={settings.autoPermissionMode}
          disabled={!settings.requireToolApprovals}
          onChange={(autoPermissionMode) => void saveSettings({ autoPermissionMode })}
          onReset={reset('autoPermissionMode')}
        />
        <ToggleRow
          id="auto-run-after-setup"
          label={t('settings.experimental.autoRun.label')}
          help={t('settings.experimental.autoRun.help')}
          detail={t('settings.experimental.autoRun.detail')}
          checked={settings.autoRunAfterSetup}
          onChange={(autoRunAfterSetup) => void saveSettings({ autoRunAfterSetup })}
          onReset={reset('autoRunAfterSetup')}
        />
        <ToggleRow
          id="fork-to-new-tab"
          label={t('settings.experimental.fork.label')}
          help={t('settings.experimental.fork.help', { keys: mac ? '⌘⌥↵' : 'Ctrl+Alt+Enter' })}
          checked={settings.forkToNewTab}
          onChange={(forkToNewTab) => void saveSettings({ forkToNewTab })}
          onReset={reset('forkToNewTab')}
        />
        <ToggleRow
          id="show-resource-usage"
          label={t('settings.experimental.resourceUsage.label')}
          help={t('settings.experimental.resourceUsage.help')}
          checked={settings.showResourceUsage}
          onChange={(showResourceUsage) => void saveSettings({ showResourceUsage })}
          onReset={reset('showResourceUsage')}
        />
        <ToggleRow
          id="flows"
          label={t('settings.experimental.flows.label')}
          help={t('settings.experimental.flows.help')}
          checked={settings.flows}
          onChange={(flows) => void saveSettings({ flows })}
          onReset={reset('flows')}
          below={
            clientKind === 'window' ? (
              <Button
                size="sm"
                onClick={() => {
                  void saveSettings({ flows: true }).then(() => openFactory({ appId: null, setup: true }))
                }}
              >
                {t('factory.setupPage.open')}
              </Button>
            ) : undefined
          }
        />
        <ToggleRow
          id="past-chat-search"
          label={t('settings.experimental.pastChats.label')}
          help={t('settings.experimental.pastChats.help')}
          detail={t('settings.experimental.pastChats.detail')}
          checked={settings.pastChatSearch}
          onChange={(pastChatSearch) => void saveSettings({ pastChatSearch })}
          onReset={reset('pastChatSearch')}
        />
        {/* Development builds only (the app also ignores the setting when packaged): agents answer from recorded traffic. */}
        {import.meta.env.DEV && (
          <ToggleRow
            id="replay-traffic"
            label={t('settings.experimental.replay.label')}
            help={t('settings.experimental.replay.help')}
            checked={settings.replayTraffic}
            onChange={(replayTraffic) => void saveSettings({ replayTraffic })}
            onReset={reset('replayTraffic')}
          />
        )}
        <ToggleRow
          id="diagnostics"
          label={t('settings.experimental.diagnostics.label')}
          help={t('settings.experimental.diagnostics.help')}
          checked={settings.diagnostics}
          onChange={(diagnostics) => void saveSettings({ diagnostics })}
          onReset={reset('diagnostics')}
        />
      </Section>
    </Page>
  )
}
