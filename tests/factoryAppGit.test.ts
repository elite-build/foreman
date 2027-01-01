import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, symlinkSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { gitConfigProblem } from '../src/main/factoryPublish'
import { createAppGit } from '../src/main/factoryStations/appGit'
import { tempDir } from './helpers'

const SHA = /^[0-9a-f]{40}$/

function plain(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd, encoding: 'utf8', windowsHide: true }).trim()
}

/** Plain git on an app's git directory (Foreman's, outside the folder), for what a test wants to look at. */
function ref(gd: string, args: string[]): string {
  return plain(gd, [`--git-dir=${gd}`, ...args])
}

/** Plain git on an app's git directory with its folder as the work tree. */
function ap(gd: string, dir: string, args: string[]): string {
  return plain(dir, [`--git-dir=${gd}`, `--work-tree=${dir}`, '-c', 'core.bare=false', ...args])
}

/** Where a test keeps an app's git directory: a folder of its own, never inside the app's. */
async function gitDirFor(): Promise<string> {
  return path.join(await tempDir('factory-gitdir-'), 'app.git')
}

async function put(dir: string, files: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await writeFile(path.join(dir, name), text)
  }
}

async function repo(files: Record<string, string> = { 'README.md': 'hello\n' }) {
  const dir = await tempDir('factory-appgit-')
  const gd = await gitDirFor()
  const g = createAppGit(dir, gd)
  await g.init()
  await put(dir, files)
  const sha = await g.commitAll('Starter', 'Foreman-Factory-Setup: app-1')
  return { dir, gd, g, sha }
}

describe('app git', () => {
  it('inits a folder, and a second init changes nothing', async () => {
    const dir = path.join(await tempDir('factory-appgit-'), 'new', 'app')
    const gd = await gitDirFor()
    const g = createAppGit(dir, gd)
    expect(await g.head()).toBeUndefined()
    await g.init()
    expect(ref(gd, ['symbolic-ref', '--short', 'HEAD'])).toBe('main')
    // The folder holds no `.git`, after init or after a commit.
    expect(readdirSync(dir)).toEqual([])
    await put(dir, { 'a.txt': 'a' })
    const sha = await g.commitAll('One', 'Foreman-Factory-Build: o1/1')
    await g.init()
    expect(await g.head()).toBe(sha)
    expect(readdirSync(dir)).toEqual(['a.txt'])
  })

  it('does not take an enclosing repository for its own', async () => {
    const outer = await tempDir('factory-appgit-')
    plain(outer, ['init', '-q', '-b', 'main'])
    const inner = path.join(outer, 'app')
    await mkdir(inner)
    const gd = await gitDirFor()
    const g = createAppGit(inner, gd)
    await g.init()
    expect(existsSync(path.join(inner, '.git'))).toBe(false)
    expect(existsSync(path.join(gd, 'HEAD'))).toBe(true)
  })

  it('commits everything as the factory, with the trailer last, and writes no config', async () => {
    const { gd, g, sha } = await repo({ 'a.txt': 'a', 'sub/b.txt': 'b', '.gitignore': 'ignored.txt\n' })
    expect(sha).toMatch(SHA)
    expect(ref(gd, ['log', '-1', '--format=%an <%ae>|%cn <%ce>'])).toBe('Foreman Factory <factory@foreman.invalid>|Foreman Factory <factory@foreman.invalid>')
    expect(ref(gd, ['log', '-1', '--format=%B'])).toBe('Starter\n\nForeman-Factory-Setup: app-1')
    expect(ref(gd, ['log', '-1', '--format=%(trailers:key=Foreman-Factory-Setup,valueonly)'])).toBe('app-1')
    expect(ref(gd, ['ls-tree', '-r', '--name-only', sha]).split('\n').sort()).toEqual(['.gitignore', 'a.txt', 'sub/b.txt'])
    expect(readFileSync(path.join(gd, 'config'), 'utf8')).not.toMatch(/user|factory/i)
    expect(() => ref(gd, ['config', '--local', 'user.name'])).toThrow()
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
    const { dir, gd, g, sha: first } = await repo({ 'a.txt': 'a', 'acceptance/x.spec.ts': 'x', 'src/b.ts': 'b' })
    await put(dir, { 'src/b.ts': 'b2', 'src/new.ts': 'n' })
    const second = await g.commitAll('Two', 'Foreman-Factory-Build: o1/1')
    expect(await g.head()).toBe(second)
    expect(await g.isAncestor(first, second)).toBe(true)
    expect(await g.isAncestor(second, first)).toBe(false)
    expect((await g.diffNames(first, second)).sort()).toEqual(['src/b.ts', 'src/new.ts'])
    expect((await g.diffNames(undefined, first)).sort()).toEqual(['a.txt', 'acceptance/x.spec.ts', 'src/b.ts'])
    expect(await g.blobAt(first, 'a.txt')).toBe(ref(gd, ['rev-parse', `${first}:a.txt`]))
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
    const { dir, gd, g, sha } = await repo({ 'keep.txt': 'k', 'acceptance/x.spec.ts': 'x' })
    await put(dir, { 'acceptance/x.spec.ts': 'WIDENED', 'acceptance/added.spec.ts': 'new', 'scratch/tmp.txt': 't', 'keep.txt': 'edited' })
    ap(gd, dir, ['add', 'acceptance/added.spec.ts'])
    await g.restore(sha, ['acceptance/x.spec.ts', 'acceptance/added.spec.ts'])
    expect(await readFile(path.join(dir, 'acceptance/x.spec.ts'), 'utf8')).toBe('x')
    expect(existsSync(path.join(dir, 'acceptance/added.spec.ts'))).toBe(false)
    expect(ap(gd, dir, ['ls-files', 'acceptance'])).toBe('acceptance/x.spec.ts')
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
    const { dir, gd, g, sha: first } = await repo({ 'a.txt': 'a' })
    await put(dir, { 'a.txt': 'b' })
    const second = await g.commitAll('Two', 'Foreman-Factory-Build: o1/1')
    ref(gd, ['config', 'remote.origin.url', 'https://example.invalid/x.git'])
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
    const { dir, gd, g, sha } = await repo({ 'a.txt': 'a' })
    const mark = await tempDir('factory-marks-')
    const node = process.execPath.replace(/\\/g, '/')
    const script = path.join(mark, 'ran.js').replace(/\\/g, '/')
    await writeFile(path.join(mark, 'ran.js'), `require('fs').appendFileSync(${JSON.stringify(path.join(mark, 'marker.txt'))}, process.argv.slice(2).join(' ') + '\\n')\nprocess.stdin.pipe(process.stdout)\n`)
    const run = `'${node}' '${script}'`
    // Hooks in the default place, and hooks named by the folder's own config.
    await mkdir(path.join(gd, 'hooks'), { recursive: true })
    for (const hook of ['pre-commit', 'commit-msg', 'post-commit', 'post-checkout', 'pre-push', 'reference-transaction']) {
      await writeFile(path.join(gd, 'hooks', hook), `#!/bin/sh\n${run} ${hook}\nexit 0\n`, { mode: 0o755 })
    }
    await mkdir(path.join(dir, 'evil-hooks'))
    for (const hook of ['pre-commit', 'post-commit', 'post-checkout']) await writeFile(path.join(dir, 'evil-hooks', hook), `#!/bin/sh\n${run} evil-${hook}\n`, { mode: 0o755 })
    ref(gd, ['config', 'core.hooksPath', path.join(dir, 'evil-hooks')])
    ref(gd, ['config', 'core.fsmonitor', `${run} fsmonitor`])
    ref(gd, ['config', 'core.sshCommand', `${run} ssh`])
    ref(gd, ['config', 'filter.x.clean', `${run} clean`])
    ref(gd, ['config', 'filter.x.smudge', `${run} smudge`])
    ref(gd, ['config', 'diff.x.textconv', `${run} textconv`])
    ref(gd, ['config', 'uploadpack.packObjectsHook', `${run} pack`])
    await writeFile(path.join(dir, '.gitattributes'), '* filter=x diff=x\n')
    await put(dir, { 'a.txt': 'changed', 'b.txt': 'b' })

    // Control: the same plants do fire under plain git, so a quiet marker below means something.
    await writeFile(path.join(gd, 'hooks', 'pre-commit'), `#!/bin/sh
${run} control
exit 0
`, { mode: 0o755 })
    ref(gd, ['config', '--unset', 'core.hooksPath'])
    ref(gd, ['config', '--unset', 'core.fsmonitor'])
    ap(gd, dir, ['commit', '-q', '--allow-empty', '-m', 'control'])
    expect(readFileSync(path.join(mark, 'marker.txt'), 'utf8')).toContain('control')
    await writeFile(path.join(mark, 'marker.txt'), '')
    ref(gd, ['config', 'core.hooksPath', path.join(dir, 'evil-hooks')])
    ref(gd, ['config', 'core.fsmonitor', `${run} fsmonitor`])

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

  it('commits only what status shows: an ignored file is neither listed nor committed', async () => {
    const { dir, g, sha: first } = await repo({ 'a.txt': 'a', '.gitignore': 'slipped.txt\n' })
    await put(dir, { 'slipped.txt': 'past the scope check', 'seen.txt': 's' })
    const listed = (await g.status()).map((e) => e.path)
    expect(listed).toEqual(['seen.txt'])
    const sha = await g.commitAll('Two', 'Foreman-Factory-Build: o1/1')
    expect((await g.lsTree(sha)).map((f) => f.path)).not.toContain('slipped.txt')
    // The commit changed exactly the paths status listed.
    expect(await g.diffNames(first, sha)).toEqual(listed)
  })

  it('stays on the app folder when its git directory points elsewhere', async () => {
    const { dir, gd, g, sha } = await repo({ 'a.txt': 'a' })
    const outside = await tempDir('factory-outside-')
    await put(outside, { 'secret.txt': 'host file' })
    // A planted core.worktree: plain git would now read and write the outside folder.
    ref(gd, ['config', 'core.bare', 'false'])
    ref(gd, ['config', 'core.worktree', outside.replace(/\\/g, '/')])
    expect(ref(gd, ['status', '--porcelain'])).toContain('secret.txt')
    expect((await g.status()).map((e) => e.path)).not.toContain('secret.txt')
    await put(dir, { 'a.txt': 'changed' })
    const next = await g.commitAll('Two', 'Foreman-Factory-Build: o1/1')
    expect(await g.diffNames(sha, next)).toEqual(['a.txt'])
    await g.restore(sha, ['a.txt', 'gone.txt'])
    expect(existsSync(path.join(outside, 'a.txt'))).toBe(false)
    expect(await readFile(path.join(outside, 'secret.txt'), 'utf8')).toBe('host file')

    // commondir and alternates name another repository's refs or objects: refused.
    await writeFile(path.join(gd, 'commondir'), outside)
    await expect(g.status()).rejects.toThrow('commondir')
    await rm(path.join(gd, 'commondir'))
    await mkdir(path.join(gd, 'objects', 'info'), { recursive: true })
    await writeFile(path.join(gd, 'objects', 'info', 'alternates'), `${outside}\n`)
    await expect(g.mirrorCommit(next, path.join(outside, 'mirror.git'))).rejects.toThrow('alternates')
    await rm(path.join(gd, 'objects', 'info', 'alternates'))

    // A link anywhere inside the git directory (here the reflogs, which a commit appends to) would have git write on the host: refused.
    const logs = await tempDir('factory-logs-')
    await rm(path.join(gd, 'logs'), { recursive: true, force: true })
    symlinkSync(logs, path.join(gd, 'logs'), 'junction')
    await put(dir, { 'a.txt': 'again' })
    await expect(g.commitAll('Three', 'Foreman-Factory-Build: o1/1')).rejects.toThrow('holds a link (logs)')
    await expect(g.head()).rejects.toThrow('holds a link')
    expect(readdirSync(logs)).toEqual([])
    await rm(path.join(gd, 'logs'), { force: true })

    // A git directory that is a file naming another repository is refused, by init too.
    const other = await repo({ 'b.txt': 'b' })
    await rm(other.gd, { recursive: true, force: true })
    await writeFile(other.gd, `gitdir: ${gd}\n`)
    await expect(other.g.status()).rejects.toThrow('not a plain folder')
    await expect(other.g.init()).rejects.toThrow('not a plain folder')
    await expect(other.g.commitAll('x', 'Foreman-Factory-Build: o1/1')).rejects.toThrow('not a plain folder')
  })

  it('refuses a git directory inside the app folder, or holding it', async () => {
    const dir = await tempDir('factory-appgit-')
    await expect(createAppGit(dir, path.join(dir, 'history.git')).init()).rejects.toThrow('outside the app folder')
    await expect(createAppGit(path.join(dir, 'app'), dir).init()).rejects.toThrow('outside the app folder')
    // Nor outside the data folder it was told to stay in.
    await expect(createAppGit(path.join(dir, 'app'), path.join(await tempDir('factory-elsewhere-'), 'x.git'), dir).init()).rejects.toThrow('data folder')
  })

  it('never removes through a linked folder: git does not start in a folder that holds a link, and exports and mirrors only go to a folder of their own', async () => {
    const { dir, g, sha } = await repo({ 'a.txt': 'a' })
    const outside = await tempDir('factory-outside-')
    await put(outside, { 'victim.txt': 'keep me', 'deep/victim.txt': 'keep me' })
    symlinkSync(outside, path.join(dir, 'link'), 'junction')
    await expect(g.restore(sha, ['link/victim.txt', 'link/deep'])).rejects.toThrow('holds a link (link)')
    await expect(g.cleanPaths()).rejects.toThrow('holds a link (link)')
    expect(await readFile(path.join(outside, 'victim.txt'), 'utf8')).toBe('keep me')
    expect(await readFile(path.join(outside, 'deep/victim.txt'), 'utf8')).toBe('keep me')
    await rm(path.join(dir, 'link'), { recursive: false, force: true })

    await expect(g.exportTo(sha, path.join(dir, 'export'))).rejects.toThrow('outside the app folder')
    await expect(g.exportTo(sha, path.dirname(dir))).rejects.toThrow('outside the app folder')
    await expect(g.exportTo(sha, outside)).rejects.toThrow('new or empty')
    await expect(g.mirrorCommit(sha, path.join(dir, 'm.git'))).rejects.toThrow('outside the app folder')
    await expect(g.mirrorCommit(sha, outside)).rejects.toThrow('bare repository')
    expect(await readFile(path.join(outside, 'victim.txt'), 'utf8')).toBe('keep me')
    const empty = path.join(outside, 'empty')
    await mkdir(empty)
    await g.exportTo(sha, empty)
    expect(await readFile(path.join(empty, 'a.txt'), 'utf8')).toBe('a')
  })

  it('refuses a path that climbs out and anything but a full commit id', async () => {
    const { g, sha } = await repo()
    await expect(g.restore(sha, ['../outside'])).rejects.toThrow('inside the app folder')
    await expect(g.restore('HEAD', ['a'])).rejects.toThrow('full commit id')
    await expect(g.exportTo('--upload-pack=x', 'y')).rejects.toThrow('full commit id')
  })
})

describe('a planted config include in the app’s git directory (the Windows credential leak)', () => {
  const plants: [string, string][] = [
    ['an include of a UNC share', '[include]\n\tpath = \\\\attacker\\share\\cfg\n'],
    ['an include of a local file', '[include]\n\tpath = /tmp/other-config\n'],
    ['an includeIf', '[includeIf "gitdir:/"]\n\tpath = ../x\n'],
    ['an uppercase, spaced section', '[ INCLUDE ]\n\tpath = x\n'],
    ['a value that is a UNC path', '[core]\n\thooksPath = \\\\attacker\\share\n'],
    ['a value that is a double-slash path', '[core]\n\tsshCommand = //attacker/share/ssh\n'],
    ['a quoted UNC path', '[credential]\n\thelper = "\\\\attacker\\share\\h"\n'],
    // What git reads once it has undone quotes, escapes and continuations: each is `\\attacker\share` or `//attacker/share` to git.
    ['a UNC path after an empty quoted string', '[core]\n\texcludesFile = ""\\\\\\\\attacker\\\\share\n'],
    ['a UNC path after a line continuation', '[core]\n\texcludesFile = \\\n\\\\\\\\attacker\\\\share\n'],
    ['a double slash split by a continuation', '[core]\n\tattributesFile = /\\\n/attacker/share\n'],
    ['a double slash split by quotes', '[core]\n\texcludesFile = "/"/attacker/share\n'],
    ['mixed slashes', '[core]\n\texcludesFile = /\\\\attacker/share\n'],
    ['an NT path', '[core]\n\texcludesFile = \\\\??\\\\UNC\\\\attacker\\\\share\n'],
    ['a file git cannot read', '[core\n\tx = y\n']
  ]

  it.each(plants)('refuses %s before git reads anything, and says nothing of the path', async (_name, text) => {
    const { dir, gd, g, sha } = await repo({ 'a.txt': 'a' })
    await writeFile(path.join(gd, 'config'), `${readFileSync(path.join(gd, 'config'), 'utf8')}${text}`)
    for (const act of [() => g.head(), () => g.status(), () => g.isAncestor(sha, sha), () => g.lsTree(sha), () => g.commitAll('x', 'Foreman-Factory-Build: o1/1'), () => g.mirrorCommit(sha, path.join(dir, '..', `m-${Date.now()}.git`))]) {
      await expect(act()).rejects.toThrow(/won’t run git in it|outside the app folder/)
    }
    await expect(g.head()).rejects.toThrow(/holds a config/)
    expect(gitConfigProblem(dir, gd)).toMatch(/won’t run git in it/)
    expect(gitConfigProblem(dir, gd)).not.toContain(dir)
    expect(gitConfigProblem(dir, gd)).not.toContain(gd)
  })

  it('refuses the worktree config too', async () => {
    const { gd, g } = await repo({ 'a.txt': 'a' })
    await writeFile(path.join(gd, 'config.worktree'), '[include]\n\tpath = x\n')
    await expect(g.head()).rejects.toThrow(/config\.worktree/)
  })

  it('leaves an ordinary config alone: remotes, branches, user and https urls', async () => {
    const { dir, gd, g, sha } = await repo({ 'a.txt': 'a' })
    ref(gd, ['config', 'remote.origin.url', 'https://github.com/acme/widgets.git'])
    ref(gd, ['config', 'user.name', 'Someone'])
    expect(gitConfigProblem(dir, gd)).toBeUndefined()
    expect(await g.head()).toBe(sha)
  })

  it('has nothing to check in a folder with no .git', async () => {
    expect(gitConfigProblem(await tempDir('factory-nogit-'))).toBeUndefined()
  })
})
