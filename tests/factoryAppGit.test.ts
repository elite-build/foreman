import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createAppGit } from '../src/main/factoryStations/appGit'
import { tempDir } from './helpers'

const SHA = /^[0-9a-f]{40}$/

function plain(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd, encoding: 'utf8', windowsHide: true }).trim()
}

async function put(dir: string, files: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await writeFile(path.join(dir, name), text)
  }
}

async function repo(files: Record<string, string> = { 'README.md': 'hello\n' }) {
  const dir = await tempDir('factory-appgit-')
  const g = createAppGit(dir)
  await g.init()
  await put(dir, files)
  const sha = await g.commitAll('Starter', 'Foreman-Factory-Setup: app-1')
  return { dir, g, sha }
}

describe('app git', () => {
  it('inits a folder, and a second init changes nothing', async () => {
    const dir = path.join(await tempDir('factory-appgit-'), 'new', 'app')
    const g = createAppGit(dir)
    expect(await g.head()).toBeUndefined()
    await g.init()
    expect(plain(dir, ['symbolic-ref', '--short', 'HEAD'])).toBe('main')
    await put(dir, { 'a.txt': 'a' })
    const sha = await g.commitAll('One', 'Foreman-Factory-Build: o1/1')
    await g.init()
    expect(await g.head()).toBe(sha)
  })

  it('does not take an enclosing repository for its own', async () => {
    const outer = await tempDir('factory-appgit-')
    plain(outer, ['init', '-q', '-b', 'main'])
    const inner = path.join(outer, 'app')
    await mkdir(inner)
    const g = createAppGit(inner)
    await g.init()
    expect(existsSync(path.join(inner, '.git'))).toBe(true)
  })

  it('commits everything as the factory, with the trailer last, and writes no config', async () => {
    const { dir, g, sha } = await repo({ 'a.txt': 'a', 'sub/b.txt': 'b', '.gitignore': 'ignored.txt\n' })
    expect(sha).toMatch(SHA)
    expect(plain(dir, ['log', '-1', '--format=%an <%ae>|%cn <%ce>'])).toBe('Foreman Factory <factory@foreman.invalid>|Foreman Factory <factory@foreman.invalid>')
    expect(plain(dir, ['log', '-1', '--format=%B'])).toBe('Starter\n\nForeman-Factory-Setup: app-1')
    expect(plain(dir, ['log', '-1', '--format=%(trailers:key=Foreman-Factory-Setup,valueonly)'])).toBe('app-1')
    expect(plain(dir, ['ls-tree', '-r', '--name-only', sha]).split('\n').sort()).toEqual(['.gitignore', 'a.txt', 'sub/b.txt'])
    expect(readFileSync(path.join(dir, '.git', 'config'), 'utf8')).not.toMatch(/user|factory/i)
    expect(() => plain(dir, ['config', '--local', 'user.name'])).toThrow()
    await expect(g.commitAll('x', 'not a trailer')).rejects.toThrow('trailer')
    await expect(g.commitAll('x', 'A: b\nC: d')).rejects.toThrow('trailer')
  })

  it('reports status with untracked files, and ignores what is ignored', async () => {
    const { dir, g } = await repo({ 'a.txt': 'a', '.gitignore': 'ignored.txt\n' })
    expect(await g.status()).toEqual([])
    await put(dir, { 'a.txt': 'changed', 'new/c.txt': 'c', 'ignored.txt': 'i' })
    const s = await g.status()
    expect(s).toContainEqual({ code: ' M', path: 'a.txt' })
    expect(s).toContainEqual({ code: '??', path: 'new/c.txt' })
    expect(s.some((e) => e.path === 'ignored.txt')).toBe(false)
  })

  it('answers head, isAncestor, diffNames, blobAt, readAt and lsTree', async () => {
    const { dir, g, sha: first } = await repo({ 'a.txt': 'a', 'acceptance/x.spec.ts': 'x', 'src/b.ts': 'b' })
    await put(dir, { 'src/b.ts': 'b2', 'src/new.ts': 'n' })
    const second = await g.commitAll('Two', 'Foreman-Factory-Build: o1/1')
    expect(await g.head()).toBe(second)
    expect(await g.isAncestor(first, second)).toBe(true)
    expect(await g.isAncestor(second, first)).toBe(false)
    expect((await g.diffNames(first, second)).sort()).toEqual(['src/b.ts', 'src/new.ts'])
    expect((await g.diffNames(undefined, first)).sort()).toEqual(['a.txt', 'acceptance/x.spec.ts', 'src/b.ts'])
    expect(await g.blobAt(first, 'a.txt')).toBe(plain(dir, ['rev-parse', `${first}:a.txt`]))
    expect(await g.blobAt(first, 'src/new.ts')).toBeUndefined()
    expect(await g.readAt(second, 'src/b.ts')).toBe('b2')
    expect(await g.readAt(first, 'nope')).toBeUndefined()
    const tree = await g.lsTree(first, ['acceptance/**', 'a.txt'])
    expect(tree.map((t) => t.path).sort()).toEqual(['a.txt', 'acceptance/x.spec.ts'])
    expect(tree[0].blob).toMatch(SHA)
    expect((await g.lsTree(first)).length).toBe(3)
    await expect(g.blobAt('main', 'a.txt')).rejects.toThrow('full commit id')
    await expect(g.blobAt(first, '../x')).rejects.toThrow('inside the app folder')
  })

  it('restores paths to a commit, deletes ones the commit lacks, and cleans untracked files only', async () => {
    const { dir, g, sha } = await repo({ 'keep.txt': 'k', 'acceptance/x.spec.ts': 'x' })
    await put(dir, { 'acceptance/x.spec.ts': 'WIDENED', 'acceptance/added.spec.ts': 'new', 'scratch/tmp.txt': 't', 'keep.txt': 'edited' })
    plain(dir, ['add', 'acceptance/added.spec.ts'])
    await g.restore(sha, ['acceptance/x.spec.ts', 'acceptance/added.spec.ts'])
    expect(await readFile(path.join(dir, 'acceptance/x.spec.ts'), 'utf8')).toBe('x')
    expect(existsSync(path.join(dir, 'acceptance/added.spec.ts'))).toBe(false)
    expect(plain(dir, ['ls-files', 'acceptance'])).toBe('acceptance/x.spec.ts')
    expect(await readFile(path.join(dir, 'keep.txt'), 'utf8')).toBe('edited')
    const removed = await g.cleanPaths(['scratch/**'])
    expect(removed).toEqual(['scratch/tmp.txt'])
    expect(existsSync(path.join(dir, 'scratch/tmp.txt'))).toBe(false)
    await put(dir, { 'more.txt': 'm' })
    expect(await g.cleanPaths()).toEqual(['more.txt'])
    expect(await readFile(path.join(dir, 'keep.txt'), 'utf8')).toBe('edited')
  })

  it('exports a commit into a folder with no .git, and not the working tree', async () => {
    const { dir, g, sha } = await repo({ 'a.txt': 'a', 'sub/b.txt': 'b' })
    await put(dir, { 'a.txt': 'uncommitted', 'junk.txt': 'j' })
    const out = path.join(await tempDir('factory-export-'), 'scratch')
    await g.exportTo(sha, out)
    expect(await readFile(path.join(out, 'a.txt'), 'utf8')).toBe('a')
    expect(await readFile(path.join(out, 'sub/b.txt'), 'utf8')).toBe('b')
    expect(existsSync(path.join(out, 'junk.txt'))).toBe(false)
    expect(existsSync(path.join(out, '.git'))).toBe(false)
    // The app folder is untouched.
    expect(await readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('uncommitted')
    await expect(g.exportTo('0'.repeat(40), out)).rejects.toThrow()
  })

  it('mirrors a commit with its history into a bare repository that carries no config or hooks from the app', async () => {
    const { dir, g, sha: first } = await repo({ 'a.txt': 'a' })
    await put(dir, { 'a.txt': 'b' })
    const second = await g.commitAll('Two', 'Foreman-Factory-Build: o1/1')
    plain(dir, ['config', 'remote.origin.url', 'https://example.invalid/x.git'])
    const bare = path.join(await tempDir('factory-mirror-'), 'app.git')
    await g.mirrorCommit(second, bare)
    expect(plain(bare, ['rev-parse', '--is-bare-repository'])).toBe('true')
    expect(plain(bare, ['cat-file', '-t', second])).toBe('commit')
    expect(plain(bare, ['cat-file', '-t', first])).toBe('commit')
    expect(readFileSync(path.join(bare, 'config'), 'utf8')).not.toMatch(/example\.invalid/)
    expect(existsSync(path.join(bare, 'hooks'))).toBe(false)
    // A second mirror of the same or a later commit adds to it.
    await g.mirrorCommit(first, bare)
    await expect(g.mirrorCommit('f'.repeat(40), bare)).rejects.toThrow()
  })

  it('never runs a planted hook, fsmonitor, filter or textconv', async () => {
    const { dir, g, sha } = await repo({ 'a.txt': 'a' })
    const mark = await tempDir('factory-marks-')
    const node = process.execPath.replace(/\\/g, '/')
    const script = path.join(mark, 'ran.js').replace(/\\/g, '/')
    await writeFile(path.join(mark, 'ran.js'), `require('fs').appendFileSync(${JSON.stringify(path.join(mark, 'marker.txt'))}, process.argv.slice(2).join(' ') + '\\n')\nprocess.stdin.pipe(process.stdout)\n`)
    const run = `'${node}' '${script}'`
    // Hooks in the default place, and hooks named by the folder's own config.
    await mkdir(path.join(dir, '.git', 'hooks'), { recursive: true })
    for (const hook of ['pre-commit', 'commit-msg', 'post-commit', 'post-checkout', 'pre-push', 'reference-transaction']) {
      await writeFile(path.join(dir, '.git', 'hooks', hook), `#!/bin/sh\n${run} ${hook}\nexit 0\n`, { mode: 0o755 })
    }
    await mkdir(path.join(dir, 'evil-hooks'))
    for (const hook of ['pre-commit', 'post-commit', 'post-checkout']) await writeFile(path.join(dir, 'evil-hooks', hook), `#!/bin/sh\n${run} evil-${hook}\n`, { mode: 0o755 })
    plain(dir, ['config', 'core.hooksPath', path.join(dir, 'evil-hooks')])
    plain(dir, ['config', 'core.fsmonitor', `${run} fsmonitor`])
    plain(dir, ['config', 'core.sshCommand', `${run} ssh`])
    plain(dir, ['config', 'filter.x.clean', `${run} clean`])
    plain(dir, ['config', 'filter.x.smudge', `${run} smudge`])
    plain(dir, ['config', 'diff.x.textconv', `${run} textconv`])
    plain(dir, ['config', 'uploadpack.packObjectsHook', `${run} pack`])
    await writeFile(path.join(dir, '.gitattributes'), '* filter=x diff=x\n')
    await put(dir, { 'a.txt': 'changed', 'b.txt': 'b' })

    // Control: the same plants do fire under plain git, so a quiet marker below means something.
    await writeFile(path.join(dir, '.git', 'hooks', 'pre-commit'), `#!/bin/sh
${run} control
exit 0
`, { mode: 0o755 })
    plain(dir, ['config', '--unset', 'core.hooksPath'])
    plain(dir, ['config', '--unset', 'core.fsmonitor'])
    plain(dir, ['commit', '-q', '--allow-empty', '-m', 'control'])
    expect(readFileSync(path.join(mark, 'marker.txt'), 'utf8')).toContain('control')
    await writeFile(path.join(mark, 'marker.txt'), '')
    plain(dir, ['config', 'core.hooksPath', path.join(dir, 'evil-hooks')])
    plain(dir, ['config', 'core.fsmonitor', `${run} fsmonitor`])

    await g.status()
    const next = await g.commitAll('Two', 'Foreman-Factory-Build: o1/1')
    await g.diffNames(sha, next)
    await g.restore(sha, ['a.txt'])
    await g.exportTo(next, path.join(mark, 'out'))
    await g.mirrorCommit(next, path.join(mark, 'mirror.git'))
    await g.cleanPaths()
    await g.readAt(next, 'a.txt')
    expect(readFileSync(path.join(mark, 'marker.txt'), 'utf8')).toBe('')
    expect(await g.head()).toBe(next)
  })

  it('refuses a path that climbs out and anything but a full commit id', async () => {
    const { g, sha } = await repo()
    await expect(g.restore(sha, ['../outside'])).rejects.toThrow('inside the app folder')
    await expect(g.restore('HEAD', ['a'])).rejects.toThrow('full commit id')
    await expect(g.exportTo('--upload-pack=x', 'y')).rejects.toThrow('full commit id')
  })
})
