import { FolderOpen } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { BackupEntry, DataInfo } from '../../../../shared/types'
import { mirrorSummary } from '../../../../shared/claudeMirror'
import { formatDate, formatDateTime, formatNumber } from '../../../../shared/i18n/time'
import { useT, type RendererT } from '../../i18n'
import { api, attempt, showToast } from '../../store'
import { Button, Callout, Dialog, Spinner, Tag } from '../../ui'
import { Page, Part, resetSettings, Row, saveSettings, Section, TextRow, ToggleRow, useSettings } from './controls'
import { WorkspacesFolderRow } from './AdvancedPage'
import { GitBackupSection } from './GitBackupSection'
import { LangfuseExportSection } from './LangfuseExportSection'

const mb = (bytes: number, t: RendererT) =>
  bytes >= 1024 * 1024
    ? t('transfer.size.mb', { size: (bytes / 1024 / 1024).toLocaleString(t.locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })
    : t('transfer.size.kb', { size: formatNumber(Math.max(1, Math.round(bytes / 1024)), t.locale) })

export function DataPage() {
  const t = useT()
  const settings = useSettings()
  const [info, setInfo] = useState<DataInfo | null>(null)
  const [backing, setBacking] = useState(false)
  // H5: the backups in the folder, read with the page and after each change.
  const [backups, setBackups] = useState<BackupEntry[] | null>(null)
  const [restoring, setRestoring] = useState<BackupEntry | null>(null)
  const [deleting, setDeleting] = useState<BackupEntry | null>(null)
  // A1: turning Keep cleared history off removes what it kept, so it asks first.
  const [confirmClearOff, setConfirmClearOff] = useState(false)
  const refresh = () => {
    void api.dataInfo().then(setInfo, () => undefined)
    void api.listBackups().then(setBackups, () => setBackups([]))
  }
  useEffect(refresh, [])

  const backUp = async () => {
    setBacking(true)
    const result = await attempt(() => api.backupNow())
    setBacking(false)
    if (!result) return
    showToast(result.missingAttachments ? t('settings.data.backedUpMissing', { path: result.path, count: result.missingAttachments }) : t('settings.data.backedUp', { path: result.path }))
    refresh()
  }
  const deleteLegacy = async () => {
    if (!window.confirm(t('settings.data.legacy.confirm'))) return
    await attempt(() => api.deleteLegacyFiles())
    refresh()
  }
  const chooseFolder = async () => {
    const dir = await attempt(() => api.pickPath({ kind: 'directory', title: t('settings.data.chooseFolder'), defaultPath: info?.backupFolder }))
    if (dir) void saveSettings({ backupFolder: dir }).then(refresh)
  }

  const m = info?.migration
  return (
    <Page title={t('settings.page.data')} description={t('settings.data.desc')}>
      <Section part="storage" title={t('settings.advanced.section.storage')}>
        <WorkspacesFolderRow />
        <Row
          id="database"
          label="foreman.db"
          help={info ? t('settings.data.db.help', { count: info.messages, size: mb(info.sizeBytes, t), messages: formatNumber(info.messages, t.locale) }) : t('settings.usage.reading')}
          detail={info && <code>{info.path}</code>}
        >
          <span className="set-granted">{m ? (m.status === 'migrated' ? t('settings.data.db.migrated') : t('settings.data.db.new')) : ''}</span>
          {info && (
            <Button size="sm" icon={<FolderOpen size={13} />} onClick={() => void attempt(() => api.openPath(info.dataFolder))}>
              {t('settings.data.showInFolder')}
            </Button>
          )}
        </Row>
        {info && (
          <Row
            id="claude-transcripts"
            label={t('settings.data.transcripts')}
            help={mirrorSummary(info.claudeTranscripts, t)}
            detail={t('settings.data.transcripts.detail')}
          />
        )}
        {m?.status === 'migrated' && (
          <Row
            label={t('settings.data.migration')}
            help={t('settings.data.migration.imported', {
              workspaces: t('settings.data.migration.workspaces', { count: m.counts.workspaces }),
              chats: t('settings.data.migration.chats', { count: m.counts.sessions }),
              items: t('settings.data.migration.items', { count: m.counts.items, items: formatNumber(m.counts.items, t.locale) }),
              date: formatDate(m.at, t.locale)
            })}
            detail={
              m.malformed || m.warnings.length ? (
                <>
                  {m.malformed > 0 && <div>{t('settings.data.migration.malformed', { count: m.malformed, list: m.malformedSample.map((r) => `${r.file}${r.line ? `:${r.line}` : ''} (${r.reason})`).join(', ') + (m.malformed > m.malformedSample.length ? ', …' : '') })}</div>}
                  {m.warnings.map((w) => (
                    <div key={w}>{w}</div>
                  ))}
                </>
              ) : undefined
            }
          />
        )}
        {info && info.legacy.files > 0 && (
          <Row label={t('settings.data.legacy')} help={`${t('settings.data.legacy.help', { count: info.legacy.files - 1, size: mb(info.legacy.bytes, t) })} ${t('settings.data.legacy.unused')}`}>
            <Button size="sm" onClick={() => void deleteLegacy()}>
              {t('settings.data.legacy.delete')}
            </Button>
          </Row>
        )}
        <ToggleRow
          id="keep-cleared-history"
          label={t('settings.data.keepCleared')}
          help={t('settings.data.keepCleared.help')}
          detail={settings.keepClearedHistory ? undefined : t('settings.data.keepCleared.detail')}
          checked={settings.keepClearedHistory}
          onChange={(keepClearedHistory) => (keepClearedHistory ? void saveSettings({ keepClearedHistory }) : setConfirmClearOff(true))}
          onReset={settings.keepClearedHistory ? () => void resetSettings(['keepClearedHistory']) : undefined}
        />
      </Section>
      {/* About foreman.db above it: a synced live database can corrupt it. */}
      <Part id="storage">
        <Callout tone="warn" className="set-after-card">
          {t('settings.data.syncWarning')}
        </Callout>
      </Part>

      <Section part="backups" title={t('settings.data.backups')}>
        <ToggleRow
          id="daily-backup"
          label={t('settings.data.dailyBackup')}
          help={t('settings.data.dailyBackup.help')}
          detail={t('settings.data.dailyBackup.detail')}
          checked={settings.dailyBackup}
          onChange={(dailyBackup) => void saveSettings({ dailyBackup })}
          onReset={settings.dailyBackup ? () => void resetSettings(['dailyBackup']) : undefined}
        />
        <TextRow
          id="backup-folder"
          label={t('settings.data.backupFolder')}
          help={info?.lastBackup ? t('settings.data.lastBackup', { date: formatDateTime(info.lastBackup.at, t.locale) }) : t('settings.data.noBackup')}
          mono
          wide
          placeholder={info?.backupFolder}
          value={settings.backupFolder}
          onCommit={(value) => void saveSettings({ backupFolder: value.trim() }).then(refresh)}
          after={
            <>
              <Button size="sm" icon={<FolderOpen size={13} />} onClick={() => void chooseFolder()}>
                {t('settings.openIn.choose')}
              </Button>
              <Button size="sm" disabled={backing} icon={backing ? <Spinner size={13} /> : undefined} onClick={() => void backUp()}>
                {t('settings.data.backUpNow')}
              </Button>
            </>
          }
        />
        {backups && backups.length > 0 && (
          <Row id="backup-list" label={t('settings.data.backups.list')} help={t('settings.data.backups.listHelp')} stacked>
            <ul className="set-backup-list">
              {backups.map((b) => (
                <li key={b.path} className="set-row">
                  <div className="set-row-text">
                    <span className="set-label">{formatDateTime(b.at, t.locale)}</span>
                    <span className="set-help">
                      {[mb(b.bytes, t), b.messages !== undefined ? t('settings.data.backups.messages', { count: b.messages, messages: formatNumber(b.messages, t.locale) }) : null].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                  <Tag>{b.automatic ? t('settings.data.backups.daily') : t('settings.data.backups.byHand')}</Tag>
                  <Button size="sm" variant="ghost" icon={<FolderOpen size={13} />} onClick={() => void attempt(() => api.showBackup(b.path))}>
                    {t('settings.data.showInFolder')}
                  </Button>
                  <Button size="sm" onClick={() => setRestoring(b)}>
                    {t('settings.data.backups.restore')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setDeleting(b)}>
                    {t('common.delete')}
                  </Button>
                </li>
              ))}
            </ul>
          </Row>
        )}
      </Section>
      {restoring && <RestoreDialog backup={restoring} onClose={() => setRestoring(null)} />}
      {deleting && (
        <Dialog
          title={t('settings.data.backups.deleteTitle')}
          closeLabel={t('common.cancel')}
          onClose={() => setDeleting(null)}
          footer={
            <>
              <Button autoFocus onClick={() => setDeleting(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="danger"
                onClick={() =>
                  void attempt(() => api.deleteBackup(deleting.path)).then(() => {
                    setDeleting(null)
                    refresh()
                  })
                }
              >
                {t('common.delete')}
              </Button>
            </>
          }
        >
          <p>{t('settings.data.backups.deleteBody', { date: formatDateTime(deleting.at, t.locale) })}</p>
        </Dialog>
      )}
      {confirmClearOff && (
        <Dialog
          title={t('settings.data.keepCleared.offTitle')}
          closeLabel={t('common.cancel')}
          onClose={() => setConfirmClearOff(false)}
          footer={
            <>
              <Button autoFocus onClick={() => setConfirmClearOff(false)}>
                {t('settings.data.keepCleared.keepOn')}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirmClearOff(false)
                  void saveSettings({ keepClearedHistory: false })
                }}
              >
                {t('settings.data.keepCleared.turnOff')}
              </Button>
            </>
          }
        >
          <p>{t('settings.data.keepCleared.offBody')}</p>
        </Dialog>
      )}

      <Part id="git-backup">
        <GitBackupSection />
      </Part>

      <Part id="langfuse">
        <LangfuseExportSection />
      </Part>
    </Page>
  )
}

/**
 * H5: Restore from a backup. What is here now is backed up first, so the restore can be undone the same way; then Foreman
 * restarts and opens the backup. Running turns stop with the restart.
 */
function RestoreDialog({ backup, onClose }: { backup: BackupEntry; onClose: () => void }) {
  const t = useT()
  const [working, setWorking] = useState(false)
  const restore = async () => {
    setWorking(true)
    const result = await attempt(() => api.restoreBackup(backup.path))
    setWorking(false)
    if (!result) return
    showToast(result.restarting ? t('settings.data.backups.restarting') : t('settings.data.backups.atNextStart'))
    onClose()
  }
  return (
    <Dialog
      title={t('settings.data.backups.restoreTitle', { date: formatDateTime(backup.at, t.locale) })}
      closeLabel={t('common.cancel')}
      onClose={() => !working && onClose()}
      footer={
        <>
          <Button autoFocus disabled={working} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" disabled={working} onClick={() => void restore()}>
            {working ? <Spinner size={13} /> : null} {t('settings.data.backups.restoreConfirm')}
          </Button>
        </>
      }
    >
      <p>{t('settings.data.backups.restoreBody')}</p>
    </Dialog>
  )
}
