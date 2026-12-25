// Adopting an existing repository (docs/research/software-factory-adopt.md §2.1 and §4.5), against real git on temporary
// repositories: what is refused, what never comes across, and the Copy station's checkout.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ForemanDb } from '../src/main/db'
import { FactoryError, FactoryService, STUB_STATIONS, type StationRunners } from '../src/main/factory'
import { baselineSetting, type FactoryApp } from '../src/shared/factory'
import { FactoryAdopt, builtinScan, treeRefusal, type GitleaksScan } from '../src/main/factoryAdopt'
import { factoryDetail } from '../src/main/factoryView'
import { FactoryWindow, type FactoryHostParts } from '../src/main/factoryWindow'
import { appGitDir, createAppGit } from '../src/main/factoryStations/appGit'
import { copyStation } from '../src/main/factoryStations/copy'
import { findingFingerprint, gitleaksFindings } from '../src/main/factoryStations/secretScan'
import { changedProfile, profileFingerprint, repoProfileOf, repoProfileStation } from '../src/main/factoryStations/profile'
import { parseRepoProfile, repoProfileToml } from '../src/shared/factoryRepoProfile'
import type { StationKit } from '../src/main/factoryStations/kit'
import { makeRepo, tempDir, waitFor } from './helpers'

const git = async (cwd: string, ...args: string[]): Promise<string> => execFileSync('git', args, { cwd, encoding: 'utf8' })

/** A repository on `main` with these files, in folders too (`makeRepo` writes top-level files only). */
async function repoWith(files: Record<string, string>): Promise<string> {
  const dir = await makeRepo()
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await writeFile(path.join(dir, name), content)
  }
  await git(dir, 'add', '-A', '-f')
  await git(dir, 'commit', '-qm', 'files')
  return dir
}

const opened: ForemanDb[] = []
afterEach(() => {
  for (const db of opened.splice(0)) db.close()
})

// Built at run time, so no scanner takes this file for a leak.
const TOKEN = `ghp_${'Zz9'.repeat(12)}`
const OTHER = `ghp_${'Qq8'.repeat(12)}`

async function rig(gitleaks: GitleaksScan = async () => undefined, app: Partial<StationRunners['app']> = {}) {
  const dataDir = await tempDir('foreman-adopt-data-')
  const db = new ForemanDb(path.join(dataDir, 'foreman.db'))
  opened.push(db)
  const kit = { git: (app: { id: string; folder: string }) => createAppGit(app.folder, appGitDir(dataDir, app.id), dataDir) } as unknown as StationKit
  Object.assign(kit, { blobs: { put: (t: string) => db.putFactoryBlob(t), get: (s: string) => db.factoryBlob(s) } })
  const stations: StationRunners = { app: { ...STUB_STATIONS.app, copy: copyStation(kit), profile: repoProfileStation(kit), ...app }, order: STUB_STATIONS.order }
  const factory = new FactoryService({ db: () => db, enabled: () => true, stations })
  const adopt = new FactoryAdopt({ factory: () => factory, dataDir, gitleaks })
  return { dataDir, db, factory, adopt, kit }
}

const nothingKept = async (dataDir: string, factory: FactoryService): Promise<void> => {
  expect(factory.apps()).toEqual([])
  for (const dir of ['factory/git', 'factory/repos', 'factory-scratch']) {
    expect(await readdir(path.join(dataDir, dir)).catch(() => [])).toEqual([])
  }
}

describe('FactoryAdopt', () => {
  it('copies only the base branch’s commits, never the working tree, and checks them out with no .git', async () => {
    const source = await repoWith({ 'README.md': 'one\n', 'src/a.ts': 'export const a = 1\n' })
    await writeFile(path.join(source, '.env'), 'SECRET=1\n')
    await writeFile(path.join(source, 'untracked.txt'), 'x\n')
    await writeFile(path.join(source, 'README.md'), 'stashed\n')
    await git(source, 'stash')
    await mkdir(path.join(source, '.git', 'hooks'), { recursive: true })
    await writeFile(path.join(source, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n')
    await git(source, 'branch', 'other')
    const head = (await git(source, 'rev-parse', 'HEAD')).trim()

    const r = await rig()
    const app = await r.adopt.adopt({ name: 'shop', from: source })
    expect(app.source).toMatchObject({ base: 'main', baseCommit: head, files: 2 })
    expect(app.folder.startsWith(path.join(r.dataDir, 'factory', 'repos'))).toBe(true)
    expect(app.line.name).toBe('repo-order')
    await waitFor(() => expect(r.factory.app(app.id)?.position).toMatchObject({ station: 'confirm', status: 'waiting' }))

    expect(await readFile(path.join(app.folder, 'README.md'), 'utf8')).toBe('one\n')
    expect((await readdir(app.folder)).sort()).toEqual(['README.md', 'src'])
    const gitDir = appGitDir(r.dataDir, app.id)
    expect(existsSync(path.join(gitDir, 'hooks', 'pre-commit'))).toBe(false)
    const refs = await git(gitDir, 'for-each-ref', '--format=%(refname)')
    expect(refs.trim().split('\n').sort()).toEqual(['refs/heads/main', 'refs/remotes/origin/main'])
    // The source is only read.
    expect((await git(source, 'rev-parse', 'HEAD')).trim()).toBe(head)
    expect(await readFile(path.join(source, '.env'), 'utf8')).toBe('SECRET=1\n')
  })

  it.each([
    ['a tracked .env', { '.env': 'A=1\n' }, '.env'],
    ['a token in a file', { 'src/config.ts': `export const t = '${TOKEN}'\n` }, 'src/config.ts']
  ])('refuses %s by name, never by what matched, and keeps nothing', async (_what, files, named) => {
    const source = await repoWith(files)
    const r = await rig()
    const error = await r.adopt.adopt({ name: 'shop', from: source }).catch((e: Error & { code: string }) => e)
    expect(error).toMatchObject({ code: 'refused' })
    expect((error as Error).message).toContain(named)
    expect((error as Error).message).not.toContain(TOKEN)
    await nothingKept(r.dataDir, r.factory)
  })

  it('exempts one finding by the fingerprint its refusal listed, never a whole file', async () => {
    const source = await repoWith({ 'tests/fixture.ts': `const t = '${TOKEN}'\n` })
    const r = await rig()
    const refusal = (await r.adopt.adopt({ name: 'shop', from: source }).catch((e: unknown) => e)) as FactoryError
    expect(refusal.message).toMatch(/tests\/fixture\.ts:1 github-token [0-9a-f]{16}/)
    expect(refusal.message).not.toContain(TOKEN)
    const fingerprint = /github-token ([0-9a-f]{16})/.exec(refusal.message)![1]
    await expect(r.adopt.adopt({ name: 'shop', from: source, notSecrets: ['tests/fixture.ts'] })).rejects.toThrow(/fingerprints/)
    const app = await r.adopt.adopt({ name: 'shop', from: source, notSecrets: [fingerprint] })
    expect(app.source?.notSecrets).toEqual([fingerprint])
    // Another token in the same file is a finding of its own.
    const two = await repoWith({ 'tests/fixture.ts': `const t = '${TOKEN}'\nconst u = '${OTHER}'\n` })
    await expect(r.adopt.adopt({ name: 'shop2', from: two, notSecrets: [fingerprint] })).rejects.toThrow(/tests\/fixture\.ts:2 github-token/)
    await expect(r.adopt.adopt({ name: 'shop2', from: two, notSecrets: [fingerprint] })).rejects.not.toThrow(/fixture\.ts:1 /)
  })

  it('tells the owner to install gitleaks when the repository has its own rules and it isn’t installed', async () => {
    const source = await repoWith({ '.gitleaks.toml': 'minVersion = "v8.30.1"\n[extend]\nuseDefault = true\n', 'src/a.ts': `const t = '${TOKEN}'\n` })
    const r = await rig()
    const refusal = (await r.adopt.adopt({ name: 'shop', from: source }).catch((e: unknown) => e)) as FactoryError
    expect(refusal.message).toContain('by Foreman’s own patterns')
    expect(refusal.hint).toContain('Install gitleaks 8.30.1 or later')
    await nothingKept(r.dataDir, r.factory)
  })

  it('uses the repository’s own gitleaks rules when gitleaks is there, reading the config from the base commit', async () => {
    const source = await repoWith({ '.gitleaks.toml': '[extend]\nuseDefault = true\n', 'src/a.ts': `const t = '${TOKEN}'\n` })
    // The source's working copy of the config is not the one used.
    await writeFile(path.join(source, '.gitleaks.toml'), 'broken')
    let seen = ''
    const r = await rig(async ({ config }) => {
      seen = await readFile(config, 'utf8')
      return []
    })
    await r.adopt.adopt({ name: 'shop', from: source })
    expect(seen).toContain('useDefault')
  })

  it('refuses links and submodules', () => {
    const entry = (mode: string, p: string) => ({ mode, path: p, blob: 'x', size: 1 })
    expect(treeRefusal([entry('120000', 'a/link')])).toContain('a/link')
    expect(treeRefusal([entry('160000', 'vendor/lib')])).toContain('submodules')
    expect(treeRefusal([entry('100644', 'a/.GIT/x')])).toContain('can’t copy')
    expect(treeRefusal([entry('100644', 'a.ts')])).toBeUndefined()
  })

  it('refuses a committed link on real git', async () => {
    const source = await makeRepo({ 'README.md': 'x\n' })
    // A link entry made through the index, so it works without the right to make links on this computer.
    await writeFile(path.join(source, 'target.txt'), 'README.md')
    const blob = (await git(source, 'hash-object', '-w', 'target.txt')).trim()
    await git(source, 'update-index', '--add', '--cacheinfo', `120000,${blob},link`)
    await git(source, 'commit', '-qm', 'link')
    const r = await rig()
    await expect(r.adopt.adopt({ name: 'shop', from: source })).rejects.toThrow(/links.*link/)
    await nothingKept(r.dataDir, r.factory)
  })

  it('wants exactly one source, a usable name and a real folder', async () => {
    const r = await rig()
    await expect(r.adopt.adopt({ name: 'x' })).rejects.toThrow(/--repo/)
    await expect(r.adopt.adopt({ name: '../x', repo: 'a/b' })).rejects.toThrow(/name/)
    await expect(r.adopt.adopt({ name: 'x', from: 'relative' })).rejects.toThrow(/absolute/)
    await expect(r.adopt.adopt({ name: 'x', repo: 'https://example.com/a/b' })).rejects.toThrow(/owner\/name/)
    await expect(r.adopt.adopt({ name: 'x', from: await tempDir() })).rejects.toThrow(/not a git repository/)
  })

  it('scans names and contents without gitleaks: every match, a binary byte for byte, a private key by its whole block', async () => {
    const dir = await tempDir()
    const key = (body: string) => `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`
    await writeFile(path.join(dir, 'bin'), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(TOKEN)]))
    await writeFile(path.join(dir, 'key.pem'), 'x')
    await writeFile(path.join(dir, 'two.ts'), `a = '${TOKEN}'\nb = '${OTHER}'\n`)
    await writeFile(path.join(dir, 'k1.yml'), key('placeholder'))
    await writeFile(path.join(dir, 'k2.yml'), key('real'))
    const entries = ['bin', 'key.pem', 'two.ts', 'k1.yml', 'k2.yml'].map((p) => ({ path: p, mode: '100644', blob: 'x', size: 10 }))
    const found = await builtinScan(dir, entries)
    expect(found.map((f) => `${f.file}:${f.line} ${f.rule}`)).toEqual(['bin:1 github-token', 'key.pem:1 secret-file-name', 'two.ts:1 github-token', 'two.ts:2 github-token', 'k1.yml:1 private-key', 'k2.yml:1 private-key'])
    // The same header with another key under it is another finding.
    const k = found.filter((f) => f.rule === 'private-key')
    expect(k[0].fingerprint).toBe(findingFingerprint('k1.yml', 'private-key', key('placeholder').trimEnd()))
    expect(k[1].fingerprint).not.toBe(findingFingerprint('k2.yml', 'private-key', key('placeholder').trimEnd()))
  })

  it('finds a token in a UTF-16 file, whose letters have a NUL between them', async () => {
    const dir = await tempDir()
    await writeFile(path.join(dir, 'wide.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`a = '${TOKEN}'\nb = 1\n`, 'utf16le')]))
    const found = await builtinScan(dir, [{ path: 'wide.txt', size: 200 }])
    expect(found.map((f) => `${f.file}:${f.line} ${f.rule}`)).toEqual(['wide.txt:1 github-token'])
    expect(found[0].fingerprint).toBe(findingFingerprint('wide.txt', 'github-token', TOKEN))
  })

  it('reads gitleaks’ redacted report: the lines from the scanned copy, and no fingerprint an exemption could name for one it can’t read', async () => {
    const dir = await tempDir()
    await mkdir(path.join(dir, 'src'), { recursive: true })
    await writeFile(path.join(dir, 'src', 'a.ts'), `one\nconst t = '${TOKEN}'\nthree\n`)
    // Written by hand in the shape of gitleaks' JSON report with --redact=100 (the secret and match REDACTED), with an archive's entry named with '!'.
    const report = JSON.stringify([
      { RuleID: 'github-pat', File: path.join(dir, 'src', 'a.ts'), StartLine: 2, EndLine: 2, Secret: 'REDACTED', Match: 'REDACTED', Fingerprint: 'src/a.ts:github-pat:2' },
      { RuleID: 'github-pat', File: path.join(dir, 'fixtures.zip!inner/key.txt'), StartLine: 1, EndLine: 1, Secret: 'REDACTED', Match: 'REDACTED' }
    ])
    const [first, inArchive] = await gitleaksFindings(report, dir)
    expect(first).toEqual({ file: 'src/a.ts', line: 2, rule: 'github-pat', fingerprint: findingFingerprint('src/a.ts', 'github-pat', `const t = '${TOKEN}'`) })
    expect(inArchive.file).toBe('fixtures.zip!inner/key.txt')
    const again = (await gitleaksFindings(report, dir))[1]
    expect(again.fingerprint).not.toBe(inArchive.fingerprint)
    expect(inArchive.fingerprint).not.toBe(findingFingerprint('fixtures.zip!inner/key.txt', 'github-pat', ''))
  })

  it('counts a file too big to read as a finding in Verify, and only its name when adopting', async () => {
    const dir = await tempDir()
    await writeFile(path.join(dir, 'big.bin'), 'x')
    const entries = [{ path: 'big.bin', mode: '100644', blob: 'x', size: 3 * 1024 * 1024 }]
    expect(await builtinScan(dir, entries)).toEqual([])
    expect((await builtinScan(dir, entries, { unread: true })).map((f) => f.rule)).toEqual(['too-big-to-scan'])
  })
})

const OWN = readFileSync(path.join(__dirname, 'fixtures', 'factory-adopt', 'foreman.factory.toml'), 'utf8')

async function confirmable(files: Record<string, string>) {
  const source = await repoWith(files)
  const r = await rig()
  const app = await r.adopt.adopt({ name: 'shop', from: source })
  await waitFor(() => expect(r.factory.app(app.id)?.position).toMatchObject({ station: 'confirm', status: 'waiting' }))
  return { ...r, source, app: r.factory.app(app.id) as FactoryApp }
}

describe('the profile of an adopted repository', () => {
  it('proposes the base commit’s file, and pins what the owner confirms by its hash', async () => {
    const r = await confirmable({ '.foreman/factory.toml': OWN })
    const hash = r.factory.appPacket(r.app.id).hash
    expect(hash).toBe(profileFingerprint(parseRepoProfile(OWN).profile!))
    expect(r.app.position.packetHash).toBe(hash)
    await expect(r.factory.confirmProfile(r.app.id, 'abcdefabcdef')).rejects.toThrow(/changed/)

    // A file planted in the checkout changes nothing: it is read from the commit, and then from the pin.
    await writeFile(path.join(r.app.folder, '.foreman', 'factory.toml'), OWN.replace('npm run typecheck', 'echo pwned'))
    await r.factory.confirmProfile(r.app.id, hash.slice(0, 12))
    const app = r.factory.app(r.app.id) as FactoryApp
    expect(app.source?.profile?.fingerprint).toBe(hash)
    expect(repoProfileOf(app, (s) => r.db.factoryBlob(s)).checks[0].command).toBe('npm run typecheck')
    expect(app.position.station).not.toBe('confirm')
  })

  it('proposes one from the files when there is none, carrying the owner’s marks', async () => {
    const source = await repoWith({ 'package.json': '{"scripts":{"typecheck":"tsc"}}', 'package-lock.json': '{}', 'tests/fixture.ts': `const t = '${TOKEN}'\n` })
    const r = await rig()
    const fingerprint = findingFingerprint('tests/fixture.ts', 'github-token', TOKEN)
    const app = await r.adopt.adopt({ name: 'shop', from: source, notSecrets: [fingerprint] })
    await waitFor(() => expect(r.factory.app(app.id)?.position.station).toBe('confirm'))
    const draft = parseRepoProfile(r.factory.profileDraft(app.id) as string).profile!
    expect(draft.secrets?.allow).toEqual([fingerprint])
    expect(draft.checks.map((c) => c.command)).toContain('npm run typecheck')
  })

  it('takes the owner’s edit, validated, under its own hash', async () => {
    const r = await confirmable({ '.foreman/factory.toml': OWN })
    await expect(r.factory.setProfileDraft(r.app.id, 'version = 9')).rejects.toThrow(/version/)
    const edited = repoProfileToml({ ...parseRepoProfile(OWN).profile!, env: { CI: '2' } })
    const { hash } = await r.factory.setProfileDraft(r.app.id, edited)
    expect(r.factory.app(r.app.id)?.position.packetHash).toBe(hash)
    await r.factory.confirmProfile(r.app.id, hash)
    expect(r.factory.app(r.app.id)?.source?.profile?.fingerprint).toBe(hash)
  })

  it('holds on a profile main’s file no longer matches, and not while main lacks one', async () => {
    const r = await confirmable({ '.foreman/factory.toml': OWN })
    const app = createAppGit(r.app.folder, appGitDir(r.dataDir, r.app.id), r.dataDir)
    const confirmed = profileFingerprint(parseRepoProfile(OWN).profile!)
    const base = r.app.source!.baseCommit!
    expect(await changedProfile(app, base, confirmed)).toBeUndefined()
    await writeFile(path.join(r.source, '.foreman', 'factory.toml'), OWN.replace('all_timeout_minutes = 45', 'all_timeout_minutes = 50'))
    await git(r.source, 'commit', '-qam', 'change')
    const next = await app.fetchRef(r.source, 'main')
    expect(await changedProfile(app, next, confirmed)).toContain('all_timeout_minutes = 50')
    await git(r.source, 'rm', '-q', '.foreman/factory.toml')
    await git(r.source, 'commit', '-qm', 'gone')
    expect(await changedProfile(app, await app.fetchRef(r.source, 'main'), confirmed)).toBeUndefined()
  })
})

describe('the Factory screen on an adopted repository', () => {
  const windowOf = (r: Awaited<ReturnType<typeof rig>>) => {
    const parts = {
      factory: r.factory,
      factoryAdopt: r.adopt,
      factoryRunners: { unavailable: () => null },
      factoryGitDir: (id: string) => appGitDir(r.dataDir, id)
    } as unknown as FactoryHostParts
    return new FactoryWindow({
      parts: () => parts,
      state: () => ({ repos: [], workspaces: [], sessions: [], settings: { flows: true } }) as never,
      db: () => r.db,
      records: { record: () => undefined, armedNow: () => ({ armed: false as const, why: '' }), published: () => undefined } as never,
      demo: () => false,
      changed: () => undefined,
      githubAccounts: async () => [],
      switchAccount: async () => undefined
    })
  }

  it('adopts on this computer only once that is accepted, and confirms only the text whose hash was shown', async () => {
    const source = await repoWith({ '.foreman/factory.toml': OWN, 'src/renderer/src/ui/index.ts': 'export {}\n', 'src/shared/phoneContract.ts': 'export {}\n' })
    const r = await rig(undefined, { baseline: async () => ({ outcome: 'pass', evidence: { checks: [{ name: 'typecheck', outcome: 'passed', ms: 1 }], flaky: [], quarantined: [] } }) })
    const win = windowOf(r)
    expect(await win.act({ kind: 'adopt', name: 'shop', from: source, runner: 'host' })).toMatchObject({ ok: false, message: expect.stringContaining('no-sandbox') })
    await nothingKept(r.dataDir, r.factory)

    const made = await win.act({ kind: 'adopt', name: 'shop', from: source, runner: 'host', acceptNoSandbox: true })
    expect(made).toMatchObject({ ok: true })
    const id = (made as { appId: string }).appId
    expect(r.factory.runnerOf(id)).toBe('host')
    await waitFor(() => expect(r.factory.app(id)?.position).toMatchObject({ station: 'confirm', status: 'waiting' }))

    const own = await win.profileCheck({ appId: id, toml: OWN })
    expect(own).toEqual({ hash: r.factory.appPacket(id).hash, problems: [], unprotected: [] })
    const open = OWN.replace('"src/shared/phoneContract.ts", ', '').replace('"src/renderer/src/ui/**", ', '')
    const weak = await win.profileCheck({ appId: id, toml: open })
    expect(weak.unprotected).toEqual(['src/renderer/src/ui/**', 'src/shared/phoneContract.ts'])
    expect((await win.profileCheck({ appId: id, toml: 'version = 9' })).problems.join()).toContain('version')
    // Checking saves nothing.
    expect(r.factory.appPacket(id).hash).toBe(own.hash)

    expect(await win.act({ kind: 'profile-confirm', appId: id, toml: open, hash: own.hash! })).toMatchObject({ ok: false, message: expect.stringContaining('changed') })
    expect(r.factory.app(id)?.position.station).toBe('confirm')
    expect(await win.act({ kind: 'profile-confirm', appId: id, toml: OWN, hash: own.hash! })).toMatchObject({ ok: true })
    expect(r.factory.app(id)?.source?.profile?.fingerprint).toBe(own.hash)
    expect(r.factory.events(id).find((e) => e.kind === 'approve')?.data.via).toBe('window')

    await waitFor(() => expect(r.factory.app(id)?.position).toMatchObject({ station: 'request', status: 'waiting' }))
    r.db.putFactorySetting(baselineSetting(id), { commit: 'a'.repeat(40), lock: '', profile: '', at: '2026-12-25T10:00:00.000Z', checks: [], flaky: [], red: [{ file: 'tests/a.test.ts', name: 'adds' }], installMs: 1, suiteMs: 1, environment: 'Windows' })
    const repoView = () => factoryDetail(r.factory, true, { appId: id }).page?.repo
    expect(repoView()).toMatchObject({ confirmed: own.hash })
    expect(repoView()?.pending).toBeUndefined()
    await r.factory.setProfileDraft(id, open)
    expect(repoView()).toMatchObject({ confirmed: own.hash, pending: true })

    expect(await win.act({ kind: 'quarantine', appId: id, tests: ['tests/a.test.ts > adds'], reopenWhen: 'the clock is fixed' })).toMatchObject({ ok: true })
    expect(r.factory.baselineOf(id).quarantine.map((q) => q.test)).toEqual(['tests/a.test.ts > adds'])
    expect(await win.act({ kind: 'request', appId: id, request: 'Add tags to saved prompts' })).toMatchObject({ ok: true })
    expect(await win.act({ kind: 'baseline', appId: id })).toMatchObject({ ok: false })
  })
})
