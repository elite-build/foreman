// F5, main side: the hardened git that reads the verified commit, and the inputs gathered from the records
// (src/main/factoryPublish.ts). A real git repository in a temporary folder; nothing here touches a network.
import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { HardenedGit, allowedGitArgs, gatherPublishInputs, hardenedGitEnv, hardenedGitOptions, parseDiffTreeNames, type GitRunner } from '../src/main/factoryPublish'
import { commitTrailer } from '../src/main/factoryStations/trailer'
import type { Evidence, FactoryApp, FactoryEvent, FactoryOrder } from '../src/shared/factory'
import { git } from '../src/main/git'
import { makeRepo, commit, tempDir } from './helpers'

const head = async (dir: string): Promise<string> => (await git(dir, ['rev-parse', 'HEAD'])).stdout.trim()
const realRunner: GitRunner = (args, cwd, env) => new Promise((resolve, reject) => execFile('git', args, { cwd, env, encoding: 'utf8', windowsHide: true }, (e, out) => (e ? reject(e) : resolve(out))))
const posix = (p: string): string => p.split(path.sep).join('/')

describe('the hardened git for the app folder', () => {
  it('allows only rev-parse --verify, cat-file -p and the diff-tree names, each with one full commit id', () => {
    const sha = 'a'.repeat(40)
    expect(allowedGitArgs(['rev-parse', '--verify', `${sha}^{commit}`])).toBe(true)
    expect(allowedGitArgs(['cat-file', '-p', sha])).toBe(true)
    expect(allowedGitArgs(['diff-tree', '-r', '--root', '--name-only', '-z', '--no-renames', sha])).toBe(true)
    for (const bad of [
      ['status'],
      ['push', 'origin', sha],
      ['fetch'],
      ['config', '--get', 'remote.origin.url'],
      ['remote', 'get-url', 'origin'],
      ['rev-parse', '--verify', 'HEAD^{commit}'],
      ['rev-parse', '--verify', `${sha}`],
      ['cat-file', '-p', 'HEAD'],
      ['cat-file', '-p', `${sha}`, '--textconv'],
      ['diff-tree', '-r', '--name-only', '--no-renames', sha],
      ['diff-tree', '-r', '--name-only', '-z', '--no-renames', sha],
      ['diff-tree', '-r', '--root', '--name-only', '-z', '--no-renames', '--ext-diff', sha],
      ['diff-tree', '-r', '--root', '--name-only', '-z', '--no-renames', '--output=x', sha]
    ]) {
      expect(allowedGitArgs(bad), bad.join(' ')).toBe(false)
    }
  })

  it('refuses a disallowed command before git starts, and passes the hardening options and a clean environment', async () => {
    const calls: { args: string[]; env: Record<string, string> }[] = []
    const runner: GitRunner = async (args, _cwd, env) => {
      calls.push({ args, env })
      return ''
    }
    const sha = 'b'.repeat(40)
    const g = new HardenedGit('/nowhere', runner)
    await g.commit(sha)
    await g.changedFiles(sha)
    const gd = `--git-dir=${path.join('/nowhere', '.git')}`
    expect(calls.map((c) => c.args.slice(hardenedGitOptions().length))).toEqual([
      [gd, 'rev-parse', '--verify', `${sha}^{commit}`],
      [gd, 'diff-tree', '-r', '--root', '--name-only', '-z', '--no-renames', sha]
    ])
    for (const c of calls) {
      expect(c.args.slice(0, 2)).toEqual(['-c', expect.stringMatching(/^core\.hooksPath=.+/)])
      expect(c.args).toContain('core.fsmonitor=false')
      expect(c.env).toMatchObject({ GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GH_TOKEN: '', GITHUB_TOKEN: '' })
      expect(c.env.GIT_CONFIG_GLOBAL).toBeTruthy()
    }
    // A malformed id never reaches the runner.
    calls.length = 0
    expect(await g.commit('main')).toBeUndefined()
    expect(await g.changedFiles('--output=x')).toEqual([])
    expect(calls).toEqual([])
  })

  it('does not take GIT_* variables from the caller', () => {
    process.env.GIT_DIR = '/elsewhere'
    try {
      expect(hardenedGitEnv().GIT_DIR).toBeUndefined()
    } finally {
      delete process.env.GIT_DIR
    }
  })

  it('runs neither a planted hook nor the folder’s core.fsmonitor, and still reads the commit, its subject and its files', async () => {
    const dir = await makeRepo({ 'README.md': 'hello\n' })
    const marker = path.join(dir, 'RAN.txt')
    const markerPath = posix(marker)
    const script = (name: string) => `#!/bin/sh
echo ${name} >> "${markerPath}"
`
    await mkdir(path.join(dir, '.git', 'hooks'), { recursive: true })
    for (const hook of ['post-checkout', 'post-commit', 'post-merge', 'reference-transaction', 'pre-auto-gc', 'fsmonitor-watchman']) {
      await writeFile(path.join(dir, '.git', 'hooks', hook), script(hook), { mode: 0o755 })
    }
    const fsmon = path.join(dir, 'fsmon.sh')
    await writeFile(fsmon, script('fsmonitor'), { mode: 0o755 })
    await git(dir, ['config', 'core.fsmonitor', posix(fsmon)])
    await git(dir, ['config', 'core.hooksPath', posix(path.join(dir, '.git', 'hooks'))])
    await writeFile(path.join(dir, 'a b.txt'), 'x')
    await writeFile(path.join(dir, 'é.txt'), 'y')
    await mkdir(path.join(dir, 'src'))
    await writeFile(path.join(dir, 'src', 'auth.ts'), 'z')
    await git(dir, ['add', '-A'])
    await commit(dir, 'Add things\n\nlonger text')
    const sha = await head(dir)
    // Control: the planted hook does run under an ordinary git (the commit above), so an empty marker below means something.
    expect((await readFile(marker, 'utf8')).trim()).toContain('post-commit')
    await writeFile(marker, '')

    const g = new HardenedGit(dir)
    const info = await g.commit(sha)
    expect(info).toMatchObject({ sha, parents: 1, subject: 'Add things' })
    expect(info?.tree).toMatch(/^[0-9a-f]{40}$/)
    expect((await g.changedFiles(sha)).sort()).toEqual(['RAN.txt', 'a b.txt', 'fsmon.sh', 'src/auth.ts', 'é.txt'].sort())
    expect(await g.commit('c'.repeat(40))).toBeUndefined()
    expect((await readFile(marker, 'utf8')).trim()).toBe('')
  })

  it('reads from the git directory it is given, from inside it, and never opens the app folder', async () => {
    const dir = await makeRepo({ 'README.md': 'hello\n' })
    const sha = await head(dir)
    // The history is Foreman's (a copy outside the folder); the folder holds a planted `.git` that git must never look at.
    const gd = path.join(await tempDir('foreman-publish-gitdir-'), 'app.git')
    await git(dir, ['clone', '-q', '--bare', dir, gd])
    const folder = await tempDir('foreman-publish-folder-')
    await mkdir(path.join(folder, '.git'))
    await writeFile(path.join(folder, '.git', 'config'), '[include]\n\tpath = //attacker/share/cfg\n')
    const seen: { args: string[]; cwd: string }[] = []
    const g = new HardenedGit(folder, async (args, cwd, env) => (seen.push({ args, cwd }), realRunner(args, cwd, env)), gd)
    expect(await g.commit(sha)).toMatchObject({ sha, parents: 0 })
    expect(await g.changedFiles(sha)).toEqual(['README.md'])
    expect(seen.length).toBeGreaterThan(0)
    for (const c of seen) {
      expect(c.cwd).toBe(gd)
      expect(c.args).toContain(`--git-dir=${gd}`)
    }
    // Without the git directory, the planted config in the folder's own `.git` is what is found, and refused.
    expect(await new HardenedGit(folder).commit(sha)).toBeUndefined()
  })

  it('lists the files of a first commit, which has no parent', async () => {
    const dir = await makeRepo({ 'README.md': 'hello\n' })
    const sha = await head(dir)
    const g = new HardenedGit(dir)
    expect(await g.commit(sha)).toMatchObject({ sha, parents: 0 })
    expect(await g.changedFiles(sha)).toEqual(['README.md'])
  })

  it('answers undefined for a folder that is not a repository', async () => {
    const dir = await tempDir('foreman-publish-norepo-')
    expect(await new HardenedGit(dir).commit('d'.repeat(40))).toBeUndefined()
  })
})

describe('diff-tree -z output', () => {
  const sha = 'e'.repeat(40)
  it('splits on NUL, drops the commit id git prints first, and keeps names with spaces and non-ASCII characters', () => {
    expect(parseDiffTreeNames(`${sha}\0a b.txt\0dir/é.txt\0`, sha)).toEqual(['a b.txt', 'dir/é.txt'])
    expect(parseDiffTreeNames(`${sha}\n\0a.txt\0`, sha)).toEqual(['a.txt'])
    expect(parseDiffTreeNames('a.txt\0b.txt\0', sha)).toEqual(['a.txt', 'b.txt'])
    expect(parseDiffTreeNames('', sha)).toEqual([])
  })
})

describe('the evidence the stations record (shared/factory.ts Evidence)', () => {
  it('is read back for the plan: scenario results with their variations and sizes, and findings with their files', async () => {
    const sha = 'a'.repeat(40)
    const verify: Evidence = {
      results: [{ id: 'S1', outcome: 'partly', commit: sha, variations: { total: 3, passed: 3 }, size: { asked: '50,000 rows', tested: '10,000 rows' }, detail: '10,000 of 50,000 rows' }],
      howToTry: 'npm start',
      notVerified: ['The Windows installer']
    }
    const review: Evidence = { findings: [{ severity: 'high', file: 'src/a.ts', line: 3, text: 'Reads the whole file.' }] }
    const at = '2026-12-23T10:00:00.000Z'
    const events: FactoryEvent[] = [
      { seq: 1, appId: 'a', orderId: 'o', kind: 'pass', data: { station: 'verify', commit: sha, ...verify }, at },
      { seq: 2, appId: 'a', orderId: 'o', kind: 'pass', data: { station: 'review', commit: sha, ...review }, at }
    ]
    const app = { id: 'a', name: 'acme', folder: '/nowhere', line: { name: 'default', version: 1 }, profile: null } as unknown as FactoryApp
    const order = { id: 'o', seq: 1, spec: { title: 'T', scenarios: [] }, position: { station: 'pull-request', status: 'running', tries: {} }, spentCents: 0 } as unknown as FactoryOrder
    const inputs = await gatherPublishInputs(app, order, events, { base: 'main' })
    expect(inputs.results).toEqual([{ id: 'S1', outcome: 'partly', commit: sha, detail: '10,000 of 50,000 rows' }])
    expect(inputs.unresolvedFindings).toEqual([{ severity: 'high', text: 'Reads the whole file.' }])
    expect(inputs.notVerified).toEqual(['The Windows installer'])
    expect(inputs.howToTry).toBe('npm start')
  })
})

describe('a planted include in the app folder’s config', () => {
  it('stops the CLI’s dry-run reader and a station’s trailer reader before any git starts', async () => {
    const dir = await makeRepo()
    const sha = await head(dir)
    await writeFile(path.join(dir, '.git', 'config'), `${await readFile(path.join(dir, '.git', 'config'), 'utf8')}[include]\n\tpath = "\\\\\\\\attacker\\\\share\\\\cfg"\n`)
    const calls: string[][] = []
    const runner: GitRunner = async (args) => {
      calls.push(args)
      return ''
    }
    const g = new HardenedGit(dir, runner)
    // The reader says "no such commit" for any failure, and git is never run.
    expect(await g.commit(sha)).toBeUndefined()
    expect(await g.changedFiles(sha)).toEqual([])
    expect(calls).toEqual([])
    await expect(commitTrailer(dir, sha, 'Foreman-Factory-Build')).rejects.toThrow(/includes another config file/)
  })

  // Each names another path git would open (a network share, on Windows), and the box can write .git through another case of its name.
  it.each([
    ['a commondir', async (dir: string) => writeFile(path.join(dir, '.git', 'commondir'), '//attacker/share/repo\n'), /commondir/],
    ['alternates', async (dir: string) => writeFile(path.join(dir, '.git', 'objects', 'info', 'alternates'), '//attacker/share/objects\n'), /alternates/],
    // These change a commit's parents, and so the files the plan says it changes.
    ['grafts', async (dir: string) => {
      await mkdir(path.join(dir, '.git', 'info'), { recursive: true })
      await writeFile(path.join(dir, '.git', 'info', 'grafts'), `${await head(dir)}\n`)
    }, /info\/grafts/],
    ['a shallow list', async (dir: string) => writeFile(path.join(dir, '.git', 'shallow'), `${await head(dir)}\n`), /shallow/]
  ] as const)('%s stops both readers before any git starts', async (_name, plant, reason) => {
    const dir = await makeRepo()
    const sha = await head(dir)
    await mkdir(path.join(dir, '.git', 'objects', 'info'), { recursive: true })
    await plant(dir)
    const calls: string[][] = []
    const g = new HardenedGit(dir, async (args) => {
      calls.push(args)
      return ''
    })
    expect(await g.commit(sha)).toBeUndefined()
    expect(calls).toEqual([])
    await expect(commitTrailer(dir, sha, 'Foreman-Factory-Build')).rejects.toThrow(reason)
  })

  it('a .git that is a file naming another repository stops both readers', async () => {
    const dir = await tempDir('factory-gitfile-')
    await writeFile(path.join(dir, '.git'), 'gitdir: //attacker/share/repo\n')
    const calls: string[][] = []
    const g = new HardenedGit(dir, async (args) => {
      calls.push(args)
      return ''
    })
    expect(await g.commit('a'.repeat(40))).toBeUndefined()
    expect(calls).toEqual([])
    await expect(commitTrailer(dir, 'a'.repeat(40), 'Foreman-Factory-Build')).rejects.toThrow(/not a plain folder/)
  })
})
