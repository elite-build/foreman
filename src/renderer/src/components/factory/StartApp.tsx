// Start an app from a plan (mock 15 A): a dialog from the Floor's New app button. Main checks the folder (missing or empty)
// and the plan (a readable text file) as `factory new` would, and the plan's first lines show it is the right file.
import { FolderOpen } from 'lucide-react'
import { useEffect, useState } from 'react'
import { DEFAULT_APP_TURNS, DEFAULT_ORDER_TURNS } from '../../../../shared/factory'
import type { FactoryInspection, FactorySetupStatus } from '../../../../shared/factoryActions'
import { FACTORY_RUNNERS, type FactoryRunner } from '../../../../shared/factoryRunner'
import { newAppCommand } from '../../../../shared/factoryView'
import { formatBytes } from '../../../../shared/handOff'
import { useT } from '../../i18n'
import { api, attempt, openFactory } from '../../store'
import { Button, Callout, CodeEditor, Dialog, Field, LinkButton, RadioCards, Select, Status, TextInput } from '../../ui'
import { act } from './act'
import { CopyCommand } from './CopyCommand'
import { RunnerConfirm } from './RunnerConfirm'
import '../../styles/factory.css'

type Choice = 'web' | 'electron' | 'api' | 'auto'
const TARGETS: Choice[] = ['web', 'electron', 'api', 'auto']

export function StartApp({ setup, onClose }: { setup: FactorySetupStatus | null; onClose: () => void }) {
  const t = useT()
  const [folder, setFolder] = useState('')
  const [plan, setPlan] = useState('')
  const [target, setTarget] = useState<Choice>('web')
  const [turns, setTurns] = useState(String(DEFAULT_APP_TURNS))
  const [runner, setRunner] = useState<FactoryRunner | ''>('')
  const [found, setFound] = useState<{ folder: string; plan: string; result: FactoryInspection } | null>(null)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const dir = folder.trim()
  const file = plan.trim()

  useEffect(() => {
    if (!dir && !file) return
    let live = true
    api
      .factoryInspect({ ...(dir ? { folder: dir } : {}), ...(file ? { plan: file } : {}) })
      .then((result) => {
        if (live && result) setFound({ folder: dir, plan: file, result })
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [dir, file])

  // Only what was said about exactly these two paths.
  const seen = found && found.folder === dir && found.plan === file ? found.result : null
  const folderState = seen?.folder
  const planState = seen?.plan
  const count = Number(turns.trim())
  const badTurns = turns.trim() !== '' && !(Number.isInteger(count) && count > 0)
  const ready = (folderState?.state === 'missing' || folderState?.state === 'empty') && planState?.ok === true && !badTurns && !busy

  const pick = async (kind: 'directory' | 'file') => {
    const chosen = await attempt(() => api.pickPath({ kind, title: t(kind === 'directory' ? 'factory.newApp.folder' : 'factory.newApp.plan') }))
    if (chosen) (kind === 'directory' ? setFolder : setPlan)(chosen)
  }
  const start = async (acceptNoSandbox: boolean) => {
    setBusy(true)
    setRefused(null)
    const result = await act(
      { kind: 'create', folder: dir, plan: file, target, ...(turns.trim() ? { turns: count } : {}), ...(runner ? { runner } : {}), ...(acceptNoSandbox ? { acceptNoSandbox: true } : {}) },
      { quiet: true }
    )
    setBusy(false)
    setAsking(false)
    if (result?.ok) {
      openFactory({ appId: result.appId ?? null })
      onClose()
    } else if (result) setRefused(result.message)
  }
  const press = () => (runner === 'host' ? setAsking(true) : void start(false))
  const command = dir && file && !badTurns ? newAppCommand({ folder: dir, plan: file, target, ...(turns.trim() ? { turns: count } : {}) }) : ''

  if (asking)
    return (
      <RunnerConfirm runner="host" confirmLabel={t('factory.startApp.start')} onClose={() => setAsking(false)} onConfirm={(accept) => start(accept)}>
        <p>{t('factory.startApp.hostNote')}</p>
      </RunnerConfirm>
    )
  return (
    <Dialog
      title={t('factory.newApp.heading')}
      onClose={onClose}
      closeLabel={t('common.close')}
      closeOnBackdrop={false}
      size="xl"
      footer={
        <>
          {command && <CopyCommand command={command} forRef={t('factory.newApp.copyFor')} />}
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!ready} onClick={press}>
            {t('factory.startApp.start')}
          </Button>
        </>
      }
    >
      <div className="factory-new">
        <Field
          label={t('factory.newApp.folder')}
          description={t('factory.startApp.folderHelp')}
          error={
            folderState?.state === 'refused'
              ? folderState.entries?.length
                ? t('factory.startApp.folderFull', { list: folderState.entries.slice(0, 3).join(', '), count: folderState.entries.length })
                : folderState.message
              : undefined
          }
        >
          {(c) => (
            <div className="factory-path">
              <TextInput {...c} mono value={folder} onChange={(e) => setFolder(e.target.value)} />
              <Button size="sm" icon={<FolderOpen size={13} />} onClick={() => void pick('directory')}>
                {t('factory.startApp.chooseFolder')}
              </Button>
            </div>
          )}
        </Field>
        {(folderState?.state === 'missing' || folderState?.state === 'empty') && <Status tone="ok" label={t(folderState.state === 'missing' ? 'factory.startApp.folderMissing' : 'factory.startApp.folderEmpty')} />}

        <Field label={t('factory.newApp.plan')} description={t('factory.startApp.planHelp')} error={planState && !planState.ok ? planState.message : undefined}>
          {(c) => (
            <div className="factory-path">
              <TextInput {...c} mono value={plan} onChange={(e) => setPlan(e.target.value)} />
              <Button size="sm" icon={<FolderOpen size={13} />} onClick={() => void pick('file')}>
                {t('factory.startApp.chooseFile')}
              </Button>
            </div>
          )}
        </Field>
        {planState?.ok && (
          <div className="factory-section">
            <div className="factory-setup-row">
              <span className="faint small">{t('factory.startApp.firstLines', { shown: Math.min(6, planState.lines), lines: planState.lines, size: formatBytes(planState.bytes) })}</span>
              <LinkButton size="sm" onClick={() => void attempt(() => api.openPath(file))}>
                {t('factory.startApp.openPlan')}
              </LinkButton>
            </div>
            <CodeEditor readOnly aria-label={t('factory.startApp.planPreview')} value={planState.head} rows={6} />
          </div>
        )}

        <RadioCards<Choice>
          legend={t('factory.newApp.target')}
          value={target}
          columns={2}
          onChange={setTarget}
          options={TARGETS.map((value) => ({ value, label: t(`factory.target.${value}`), description: t(`factory.startApp.target.${value}`) }))}
        />
        <Field label={t('factory.newApp.turns')} description={t('factory.startApp.turnsHelp', { turns: DEFAULT_ORDER_TURNS })} error={badTurns ? t('factory.newApp.turnsInvalid') : undefined}>
          {(c) => <TextInput {...c} inputMode="numeric" width={140} value={turns} onChange={(e) => setTurns(e.target.value)} />}
        </Field>
        <Field label={t('factory.setupPage.step.runner')} description={t(runner === 'host' ? 'factory.startApp.hostNote' : 'factory.startApp.runnerHelp')}>
          {(c) => (
            <Select
              {...c}
              value={runner}
              options={[
                { value: '', label: t('factory.startApp.defaultRunner', { runner: t(`factory.runner.${setup?.defaultRunner ?? 'docker'}`) }) },
                ...FACTORY_RUNNERS.filter((r) => !(r === 'wsl' && setup?.wslUnavailable)).map((r) => ({ value: r, label: t(`factory.runner.${r}`) }))
              ]}
              onChange={(v) => setRunner(v as FactoryRunner | '')}
            />
          )}
        </Field>
        {refused && (
          <Callout tone="warn" role="alert">
            {refused}
          </Callout>
        )}
        <p className="faint small">{t('factory.newApp.next')}</p>
      </div>
    </Dialog>
  )
}
