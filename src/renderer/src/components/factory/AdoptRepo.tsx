// Adopt an existing repository (mock 20 A): the other choice in the Start dialog. Foreman fetches the base branch into its
// data folder; main makes every check, and its refusal (links, secrets, size) is shown as it words it. An adopted
// repository runs on this computer only, so starting it always asks for that.
import { FolderOpen } from 'lucide-react'
import { useEffect, useState } from 'react'
import { adoptCommand } from '../../../../shared/factoryView'
import type { GithubAccount } from '../../../../shared/types'
import { useT } from '../../i18n'
import { api, attempt, openFactory } from '../../store'
import { Button, Callout, Field, RadioList, Select, Spinner, TextInput } from '../../ui'
import { act } from './act'
import '../../styles/factory.css'

type Source = 'github' | 'folder'

const lastName = (path: string): string => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop()?.replace(/\.git$/, '') ?? ''

export function useAdopt(shown: boolean, onClose: () => void) {
  const t = useT()
  const [source, setSource] = useState<Source>('github')
  const [repo, setRepo] = useState('')
  const [folder, setFolder] = useState('')
  const [account, setAccount] = useState('')
  const [base, setBase] = useState('main')
  const [name, setName] = useState('')
  const [notSecret, setNotSecret] = useState('')
  const [accounts, setAccounts] = useState<GithubAccount[]>([])
  const [refused, setRefused] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Once a refusal has listed fingerprints, the field for them stays.
  const [exempting, setExempting] = useState(false)

  useEffect(() => {
    if (!shown) return
    let live = true
    api
      .githubAccounts()
      .then((a) => {
        if (live) setAccounts(a ?? [])
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [shown])

  const where = (source === 'github' ? repo : folder).trim()
  const called = name.trim() || lastName(where)
  const input = {
    name: called,
    ...(source === 'github' ? { repo: where, ...(account ? { account } : {}) } : { from: where }),
    ...(base.trim() ? { base: base.trim() } : {})
  }
  const ready = where !== '' && called !== '' && !busy

  const start = async (acceptNoSandbox: boolean) => {
    setBusy(true)
    setRefused(null)
    const result = await act({ kind: 'adopt', ...input, ...(notSecret.trim() ? { notSecret: notSecret.trim() } : {}), runner: 'host', acceptNoSandbox }, { quiet: true })
    setBusy(false)
    if (result?.ok) {
      openFactory({ appId: result.appId ?? null })
      onClose()
    } else if (result) {
      setRefused(result.message)
      if (result.message.includes('--not-secret')) setExempting(true)
    }
  }

  const choose = async () => {
    const chosen = await attempt(() => api.pickPath({ kind: 'directory', title: t('factory.adopt.folder') }))
    if (chosen) setFolder(chosen)
  }

  const body = (
    <>
      <RadioList<Source>
        legend={t('factory.adopt.source')}
        value={source}
        inline
        onChange={setSource}
        options={[
          { value: 'github', label: t('factory.adopt.source.github') },
          { value: 'folder', label: t('factory.adopt.source.folder') }
        ]}
      />
      {source === 'github' ? (
        <>
          <Field label={t('factory.adopt.repo')}>{(c) => <TextInput {...c} mono placeholder="owner/name" value={repo} onChange={(e) => setRepo(e.target.value)} />}</Field>
          <Field label={t('factory.adopt.account')}>
            {(c) => (
              <Select
                {...c}
                value={account}
                options={[{ value: '', label: t('factory.adopt.accountActive') }, ...accounts.map((a) => ({ value: a.login, label: a.login }))]}
                onChange={setAccount}
              />
            )}
          </Field>
        </>
      ) : (
        <Field label={t('factory.adopt.folder')}>
          {(c) => (
            <div className="factory-path">
              <TextInput {...c} mono value={folder} onChange={(e) => setFolder(e.target.value)} />
              <Button size="sm" icon={<FolderOpen size={13} />} onClick={() => void choose()}>
                {t('factory.startApp.chooseFolder')}
              </Button>
            </div>
          )}
        </Field>
      )}
      <Field label={t('factory.adopt.base')}>{(c) => <TextInput {...c} mono width={220} value={base} onChange={(e) => setBase(e.target.value)} />}</Field>
      <Field label={t('factory.adopt.name')}>{(c) => <TextInput {...c} width={220} placeholder={lastName(where)} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <ul className="factory-list small faint">
        <li>{t('factory.adopt.copied')}</li>
        <li>{t('factory.adopt.neverCopied')}</li>
        <li>{t('factory.adopt.scan')}</li>
      </ul>
      <Callout tone="info">{t('factory.adopt.hostNote')}</Callout>
      {busy && <Spinner label={t('factory.adopt.busy')} />}
      {refused && (
        <Callout tone="warn" role="alert">
          {/* Main's own words, in English like the CLI's: a secret refusal lists one finding a line. */}
          <span className="factory-lines">{refused}</span>
        </Callout>
      )}
      {exempting && (
        <Field label={t('factory.adopt.notSecret')} description={t('factory.adopt.notSecretHelp')}>
          {(c) => <TextInput {...c} mono value={notSecret} onChange={(e) => setNotSecret(e.target.value)} />}
        </Field>
      )}
    </>
  )

  return { body, ready, start, command: where && called ? adoptCommand(input) : '' }
}
