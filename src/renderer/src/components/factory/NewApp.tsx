// Start an app (docs/research/software-factory-impl-2.md §5.2, mock 09 A): one form with a folder, a plan, the target as
// three cards and a budget in model calls. Read only (D38): it only builds `foreman factory new … --target …`, and Copy
// writes it to the clipboard; nothing here creates a folder or an app. A target's card says what it builds, what the box
// checks and what nobody checks (for Electron the Windows installer and the rest), from the target's own profile.
import { useState } from 'react'
import { DEFAULT_APP_TURNS } from '../../../../shared/factory'
import { newAppCommand, type FactoryTargetView } from '../../../../shared/factoryView'
import type { PlainKey } from '../../../../shared/i18n'
import { useT } from '../../i18n'
import { Callout, Field, RadioCards, TextInput } from '../../ui'
import { CopyCommand } from './CopyCommand'
import '../../styles/factory.css'

type Choice = 'web' | 'electron' | 'api' | 'auto'

const NAME: Record<string, PlainKey> = { web: 'factory.target.web', electron: 'factory.target.electron', api: 'factory.target.api' }
const INTERFACE: Record<string, PlainKey> = {
  playwright: 'factory.target.interface.playwright',
  electron: 'factory.target.interface.electron',
  http: 'factory.target.interface.http',
  binary: 'factory.target.interface.binary'
}
const TRY: Record<FactoryTargetView['tryIt'], PlainKey> = {
  'preview-url': 'factory.target.try.previewUrl',
  recording: 'factory.target.try.recording',
  binary: 'factory.target.try.binary',
  url: 'factory.target.try.url'
}

export function NewApp({ targets }: { targets: readonly FactoryTargetView[] }) {
  const t = useT()
  const [folder, setFolder] = useState('')
  const [plan, setPlan] = useState('')
  const [target, setTarget] = useState<Choice>('web')
  const [turns, setTurns] = useState('')
  const typed = turns.trim()
  const count = typed === '' ? undefined : Number(typed)
  const badTurns = typed !== '' && !(Number.isInteger(count) && (count as number) > 0)
  const ready = folder.trim() !== '' && plan.trim() !== '' && !badTurns
  const command = ready ? newAppCommand({ folder: folder.trim(), plan: plan.trim(), target, ...(count !== undefined ? { turns: count } : {}) }) : ''
  return (
    <section className="factory-section factory-newapp" aria-labelledby="factory-newapp">
      <h2 id="factory-newapp" className="factory-heading">
        {t('factory.newApp.heading')}
      </h2>
      <p className="faint small">{t('factory.newApp.intro')}</p>
      <Field label={t('factory.newApp.folder')} description={t('factory.newApp.folderHelp')}>
        {(c) => <TextInput {...c} mono value={folder} onChange={(e) => setFolder(e.target.value)} />}
      </Field>
      <Field label={t('factory.newApp.plan')} description={t('factory.newApp.planHelp')}>
        {(c) => <TextInput {...c} mono value={plan} onChange={(e) => setPlan(e.target.value)} />}
      </Field>
      <RadioCards<Choice>
        legend={t('factory.newApp.target')}
        value={target}
        columns={2}
        onChange={setTarget}
        options={[
          ...targets.map((p) => ({
            value: p.name as Choice,
            label: t(NAME[p.name] ?? 'factory.target.web'),
            description: (
              <span className="factory-target">
                <span>{t('factory.target.builds', { stack: p.stack.join(', ') })}</span>
                <span>{t('factory.target.checked', { checks: p.checks.join(', '), interface: p.realInterface ? t(INTERFACE[p.realInterface]) : t('factory.none') })}</span>
                <span>{t('factory.target.try', { how: t(TRY[p.tryIt]) })}</span>
                {/* The profile's own words, in English like the CLI's output. */}
                <span>{t('factory.target.notChecked', { list: p.notVerified.join('; ') })}</span>
              </span>
            )
          })),
          { value: 'auto' as Choice, label: t('factory.target.auto'), description: t('factory.target.autoHelp') }
        ]}
      />
      <Field label={t('factory.newApp.turns')} description={t('factory.newApp.turnsHelp', { turns: DEFAULT_APP_TURNS })} error={badTurns ? t('factory.newApp.turnsInvalid') : undefined}>
        {(c) => <TextInput {...c} inputMode="numeric" width={140} value={turns} onChange={(e) => setTurns(e.target.value)} />}
      </Field>
      <Callout tone="info">{t('factory.newApp.subscription')}</Callout>
      <div className="factory-new-command">
        <span className="faint small">{t('factory.command.label')}</span>
        <code className="mono small factory-command">{command || t('factory.newApp.commandEmpty')}</code>
        {ready && <CopyCommand command={command} forRef={t('factory.newApp.copyFor')} />}
      </div>
      <p className="faint small">{t('factory.newApp.next')}</p>
    </section>
  )
}
