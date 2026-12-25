// Adopting an existing repository (docs/research/software-factory-adopt.md §2.1 and §4.5), against real git on temporary
// repositories: what is refused, what never comes across, and the Copy station's checkout.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ForemanDb } from '../src/main/db'
import { FactoryService, STUB_STATIONS, type StationRunners } from '../src/main/factory'
import type { FactoryApp } from '../src/shared/factory'
import { FactoryAdopt, builtinScan, treeRefusal, type GitleaksScan } from '../src/main/factoryAdopt'
import { appGitDir, createAppGit } from '../src/main/factoryStations/appGit'
import { copyStation } from '../src/main/factoryStations/copy'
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

async function rig(gitleaks: GitleaksScan = async () => undefined) {
  const dataDir = await tempDir('foreman-adopt-data-')
  const db = new ForemanDb(path.join(dataDir, 'foreman.db'))
  opened.push(db)
  const kit = { git: (app: { id: string; folder: string }) => createAppGit(app.folder, appGitDir(dataDir, app.id), dataDir) } as unknown as StationKit
  Object.assign(kit, { blobs: { put: (t: string) => db.putFactoryBlob(t), get: (s: string) => db.factoryBlob(s) } })
  const stations: StationRunners = { app: { ...STUB_STATIONS.app, copy: copyStation(kit), profile: repoProfileStation(kit) }, order: STUB_STATIONS.order }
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

  it('takes a file the owner marks as not a secret, and records the mark', async () => {
    const source = await repoWith({ 'tests/fixture.ts': `const t = '${TOKEN}'\n` })
    const r = await rig()
    const app = await r.adopt.adopt({ name: 'shop', from: source, notSecrets: ['tests/fixture.ts'] })
    expect(app.source?.notSecrets).toEqual(['tests/fixture.ts'])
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

  it('scans names and contents without gitleaks, leaving binaries unread', async () => {
    const dir = await tempDir()
    await writeFile(path.join(dir, 'bin'), Buffer.concat([Buffer.from([0]), Buffer.from(TOKEN)]))
    await writeFile(path.join(dir, 'key.pem'), 'x')
    const entries = ['bin', 'key.pem'].map((p) => ({ path: p, mode: '100644', blob: 'x', size: 10 }))
    expect(await builtinScan(dir, entries)).toEqual(['key.pem'])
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
    const app = await r.adopt.adopt({ name: 'shop', from: source, notSecrets: ['tests/fixture.ts'] })
    await waitFor(() => expect(r.factory.app(app.id)?.position.station).toBe('confirm'))
    const draft = parseRepoProfile(r.factory.profileDraft(app.id) as string).profile!
    expect(draft.secrets?.allow).toEqual(['tests/fixture.ts'])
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
    await writeFile(path.join(r.source, '.foreman', 'factory.toml'), OWN.replace('affected_limit = 200', 'affected_limit = 100'))
    await git(r.source, 'commit', '-qam', 'change')
    const next = await app.fetchRef(r.source, 'main')
    expect(await changedProfile(app, next, confirmed)).toContain('affected_limit = 100')
    await git(r.source, 'rm', '-q', '.foreman/factory.toml')
    await git(r.source, 'commit', '-qm', 'gone')
    expect(await changedProfile(app, await app.fetchRef(r.source, 'main'), confirmed)).toBeUndefined()
  })
})
