import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, symlinkSync } from 'node:fs'
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createAppGit } from '../src/main/factoryStations/appGit'
import { commitTrailer } from '../src/main/factoryStations/trailer'
import { findTreeProblem, isDotGitName } from '../src/main/factoryStations/workTree'
import { tempDir } from './helpers'

function plain(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

/** Plain git on an app's git directory with its folder as the work tree. */
function ap(gd: string, dir: string, args: string[]): string {
  return plain(dir, [`--git-dir=${gd}`, `--work-tree=${dir}`, '-c', 'core.bare=false', ...args])
}

/** A command that notes it ran, as a filter: what a nested repository's own config could name. */
async function marking(): Promise<{ marker: string; run: (note: string) => string; ran: () => string }> {
  const mark = await tempDir('factory-marks-')
  const marker = path.join(mark, 'marker.txt')
  const script = path.join(mark, 'ran.js').replace(/\\/g, '/')
  await writeFile(script, `require('fs').appendFileSync(${JSON.stringify(marker)}, process.argv.slice(2).join(' ') + '\\n')\nprocess.stdin.pipe(process.stdout)\n`)
  const node = process.execPath.replace(/\\/g, '/')
  return { marker, run: (note) => `'${node}' '${script}' ${note}`, ran: () => (existsSync(marker) ? readFileSync(marker, 'utf8') : '') }
}

/**
 * What an agent can do in the box: a repository of its own one folder down, with a commit, whose config names a filter for its
 * files. The file then looks changed (an older mtime), so a git inside it re-reads it through the filter.
 */
async function nested(sub: string, filter: string): Promise<void> {
  await mkdir(sub, { recursive: true })
  plain(sub, ['init', '-q', '-b', 'main'])
  await writeFile(path.join(sub, 'f.txt'), 'one\n')
  await writeFile(path.join(sub, '.gitattributes'), '* filter=x\n')
  plain(sub, ['add', '.'])
  plain(sub, ['commit', '-q', '-m', 'sub'])
  plain(sub, ['config', 'filter.x.clean', filter])
  await utimes(path.join(sub, 'f.txt'), new Date('2001-01-01'), new Date('2001-01-01'))
}

async function app(files: Record<string, string> = { 'README.md': 'hello\n' }) {
  const dir = await tempDir('factory-appgit-nested-')
  const gd = path.join(await tempDir('factory-gitdir-'), 'app.git')
  const g = createAppGit(dir, gd)
  await g.init()
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await writeFile(path.join(dir, name), text)
  }
  const first = await g.commitAll('Starter', 'Foreman-Factory-Setup: app-1')
  return { dir, gd, g, first }
}

/** A link in the folder: a junction to a local folder on Windows (no privilege needed), a dangling symlink to a network path elsewhere. */
function plantLink(at: string, local: string): void {
  if (process.platform === 'win32') symlinkSync(local, at, 'junction')
  else symlinkSync('//nohost.invalid/share/x', at)
}

describe('a nested repository the box made in the app folder', () => {
  it('is refused, so no git starts inside it to run the filter its own config names', async () => {
    const m = await marking()
    // Control: plain git, once `sub` is a gitlink, runs the nested repository's filter on the next add.
    const control = await tempDir('factory-appgit-control-')
    plain(control, ['init', '-q', '-b', 'main'])
    plain(control, ['commit', '-q', '--allow-empty', '-m', 'c'])
    await nested(path.join(control, 'sub'), m.run('control'))
    plain(control, ['add', '--all'])
    plain(control, ['add', '--all'])
    expect(m.ran()).toContain('control')
    await writeFile(m.marker, '')

    const { dir, gd, g, first } = await app()
    await nested(path.join(dir, 'deep', 'sub'), m.run('clean'))
    for (const act of [() => g.status(), () => g.commitAll('Build', 'Foreman-Factory-Build: o1/1'), () => g.cleanPaths(), () => g.checkTree()]) {
      await expect(act()).rejects.toThrow(/holds a \.git \(deep\/sub\/\.git\)/)
    }
    expect(ap(gd, dir, ['ls-files', '--stage'])).not.toMatch(/^160000/m)
    expect(await g.head()).toBe(first)
    expect(m.ran()).toBe('')
    // Once it is gone, the folder commits again.
    await rm(path.join(dir, 'deep', 'sub', '.git'), { recursive: true, force: true })
    expect(await g.commitAll('Build', 'Foreman-Factory-Build: o1/1')).not.toBe(first)
  })

  it('refuses a gitdir file one folder down, which git would follow to the path it names, and one in another case', async () => {
    const { dir, g } = await app()
    const other = await tempDir('factory-appgit-other-')
    plain(other, ['init', '-q'])
    await mkdir(path.join(dir, 'sub'))
    await writeFile(path.join(dir, 'sub', 'f.txt'), 'x\n')
    await writeFile(path.join(dir, 'sub', '.git'), `gitdir: ${path.join(other, '.git').replace(/\\/g, '/')}\n`)
    await expect(g.status()).rejects.toThrow(/holds a \.git \(sub\/\.git\)/)
    await rm(path.join(dir, 'sub', '.git'))
    await mkdir(path.join(dir, 'sub', '.GIT'))
    await expect(g.status()).rejects.toThrow(/holds a \.git \(sub\/\.GIT\)/)
  })

  it('drops a gitlink an earlier commit left, once its repository is gone, without looking inside', async () => {
    const m = await marking()
    const { dir, gd, g } = await app()
    const sub = path.join(dir, 'sub')
    await nested(sub, m.run('clean'))
    // Committed by plain git (an app from before this check).
    ap(gd, dir, ['add', '--all'])
    ap(gd, dir, ['commit', '-q', '-m', 'with a gitlink'])
    await expect(g.status()).rejects.toThrow(/holds a \.git \(sub\/\.git\)/)
    await rm(path.join(sub, '.git'), { recursive: true, force: true })
    const next = await g.commitAll('Build', 'Foreman-Factory-Build: o1/1')
    expect(plain(gd, [`--git-dir=${gd}`, 'ls-tree', '-r', next])).not.toMatch(/^160000/m)
    expect(m.ran()).toBe('')
  })
})

describe('a .git anywhere in the app folder', () => {
  it.each(['.git', '.GIT', '.Git', '.git.', '.git ', 'GIT~1', 'git~2', '.git::$INDEX_ALLOCATION', '.g\u200cit'])('is %j, whatever it is called on the disk', (name) => {
    expect(isDotGitName(name)).toBe(true)
  })

  it.each(['.gitignore', '.github', '.gitattributes', 'git', 'gitt~1', 'GIT~', 'a.git', '.git-keep', 'git~1x'])('is not %j', (name) => {
    expect(isDotGitName(name)).toBe(false)
  })

  it('is refused at the top, as a folder, as a file naming another repository, and in another case, by every command that walks the tree', async () => {
    const { dir, gd, g, first } = await app()
    for (const name of ['.git', '.GIT', '.Git', 'GIT~1']) {
      for (const kind of ['folder', 'file'] as const) {
        const at = path.join(dir, name)
        if (kind === 'folder') await mkdir(at)
        else await writeFile(at, `gitdir: ${gd.replace(/\\/g, '/')}\n`)
        const before = readdirSync(gd).sort()
        for (const act of [() => g.status(), () => g.commitAll('x', 'Foreman-Factory-Build: o1/1'), () => g.cleanPaths(), () => g.restore(first, ['README.md']), () => g.init(), () => g.checkTree()]) {
          await expect(act()).rejects.toThrow(new RegExp(`holds a \\.git \\(${name.replace(/[.~$]/g, '\\$&')}\\)`, 'i'))
        }
        // Nothing was written to Foreman's git directory, and reads that don't open the folder still work.
        expect(readdirSync(gd).sort()).toEqual(before)
        expect(await g.head()).toBe(first)
        await rm(at, { recursive: true, force: true })
      }
    }
    expect(await g.status()).toEqual([])
  })

  it('is not refused as .gitignore or .github, which are not it', async () => {
    const { dir, g } = await app({ '.gitignore': 'x\n', '.github/workflows/ci.yml': 'on: push\n', '.gitattributes': '\n' })
    await expect(g.checkTree()).resolves.toBeUndefined()
    await writeFile(path.join(dir, 'new.txt'), 'n')
    expect((await g.status()).map((e) => e.path)).toEqual(['new.txt'])
  })

  it('is found inside node_modules unless git itself leaves node_modules alone', async () => {
    // Ignored, and nothing tracked in it: git never goes in, so a `.git` there is never read, and the walk doesn't go in either.
    const a = await app({ '.gitignore': 'node_modules/\n' })
    await mkdir(path.join(a.dir, 'node_modules', 'pkg', '.git'), { recursive: true })
    await mkdir(path.join(a.dir, 'node_modules', '.bin'), { recursive: true })
    plantLink(path.join(a.dir, 'node_modules', '.bin', 'tool'), a.dir)
    await expect(a.g.checkTree()).resolves.toBeUndefined()
    expect(await a.g.status()).toEqual([])

    // Not ignored: git does go in, so the walk does and finds it.
    const b = await app({ '.gitignore': '# nothing\n' })
    await mkdir(path.join(b.dir, 'node_modules', 'pkg', '.git'), { recursive: true })
    await expect(b.g.checkTree()).rejects.toThrow(/holds a \.git \(node_modules\/pkg\/\.git\)/)

    // The ignore file is the agent's: a later `!node_modules/` makes git walk it again, and so does the walk.
    const c = await app({ '.gitignore': 'node_modules/\n' })
    await mkdir(path.join(c.dir, 'node_modules', 'pkg', '.git'), { recursive: true })
    await writeFile(path.join(c.dir, '.gitignore'), 'node_modules/\n!node_modules/\n')
    await expect(c.g.checkTree()).rejects.toThrow(/holds a \.git \(node_modules\/pkg\/\.git\)/)

    // Ignored, but the index holds a file under it: git looks there for changes, so the walk does too.
    const d = await app({ '.gitignore': 'node_modules/\n' })
    await mkdir(path.join(d.dir, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(path.join(d.dir, 'node_modules', 'pkg', 'a.js'), 'x')
    ap(d.gd, d.dir, ['add', '--force', 'node_modules/pkg/a.js'])
    await mkdir(path.join(d.dir, 'node_modules', 'pkg', '.git'))
    await expect(d.g.checkTree()).rejects.toThrow(/holds a \.git \(node_modules\/pkg\/\.git\)/)
  })
})

describe('a link in the app folder', () => {
  it('is refused before any host git starts: a symlink or junction, which can point at a network share', async () => {
    const { dir, g, first } = await app()
    const local = await tempDir('factory-link-target-')
    plantLink(path.join(dir, 'share'), local)
    for (const act of [() => g.status(), () => g.commitAll('x', 'Foreman-Factory-Build: o1/1'), () => g.cleanPaths(), () => g.restore(first, ['README.md']), () => g.checkTree()]) {
      await expect(act()).rejects.toThrow(/holds a link \(share\)/)
    }
    expect(await g.head()).toBe(first)
    await rm(path.join(dir, 'share'), { recursive: false, force: true })
    expect(await g.status()).toEqual([])
  })

  it('is found by lstat, not followed: the walk reports the link and never lists what it points at', async () => {
    const dir = await tempDir('factory-tree-')
    const target = await tempDir('factory-link-target-')
    await mkdir(path.join(target, '.git'))
    await mkdir(path.join(dir, 'a'))
    plantLink(path.join(dir, 'a', 'out'), target)
    // On Windows the junction points at a folder that holds a `.git`: following it would have reported that instead.
    expect(await findTreeProblem(dir)).toEqual({ path: 'a/out', kind: 'link' })
  })

  it('is found before the walk asks git anything about a heavy folder', async () => {
    const dir = await tempDir('factory-tree-')
    await mkdir(path.join(dir, 'node_modules', 'x'), { recursive: true })
    plantLink(path.join(dir, 'link'), await tempDir('factory-link-target-'))
    const skippable = vi.fn(async () => true)
    expect(await findTreeProblem(dir, { skippable })).toEqual({ path: 'link', kind: 'link' })
    expect(skippable).not.toHaveBeenCalled()
  })

  it('is refused when it is the folder’s `.gitignore`, which git would read', async () => {
    const { dir, g } = await app()
    plantLink(path.join(dir, '.gitignore'), await tempDir('factory-link-target-'))
    await expect(g.status()).rejects.toThrow(/holds a link \(\.gitignore\)/)
  })
})

describe('an app made before its git directory left the folder', () => {
  /** A folder with its own `.git`, as the factory made them: two commits by the factory, then an uncommitted edit. */
  async function legacy() {
    const dir = await tempDir('factory-legacy-')
    const gd = path.join(await tempDir('factory-gitdir-'), 'app.git')
    plain(dir, ['init', '-q', '-b', 'main'])
    await writeFile(path.join(dir, 'a.txt'), 'a\n')
    plain(dir, ['add', '--all'])
    plain(dir, ['commit', '-q', '-m', 'Starter\n\nForeman-Factory-Setup: app-1'])
    await writeFile(path.join(dir, 'b.txt'), 'b\n')
    plain(dir, ['add', '--all'])
    plain(dir, ['commit', '-q', '-m', 'Second\n\nForeman-Factory-Build: o1/1'])
    const head = plain(dir, ['rev-parse', 'HEAD'])
    await writeFile(path.join(dir, 'a.txt'), 'edited\n')
    return { dir, gd, g: createAppGit(dir, gd), head }
  }

  it('is moved out once: the history, the trailers and the uncommitted edit are all still there, and the folder holds no .git', async () => {
    const { dir, gd, g, head } = await legacy()
    expect(await g.adoptLegacy()).toBe('moved')
    expect(existsSync(path.join(dir, '.git'))).toBe(false)
    expect(readdirSync(dir).sort()).toEqual(['a.txt', 'b.txt'])
    expect(await g.head()).toBe(head)
    expect(await commitTrailer(dir, head, 'Foreman-Factory-Build', gd)).toBe('o1/1')
    // Only the edit shows as a change: the index was made from HEAD.
    expect(await g.status()).toEqual([{ code: ' M', path: 'a.txt' }])
    expect(plain(gd, [`--git-dir=${gd}`, 'rev-parse', '--is-bare-repository'])).toBe('true')
    expect(existsSync(path.join(gd, 'foreman-moving-legacy-git'))).toBe(false)
    // Nothing is left to move, and a second call changes nothing.
    expect(await g.adoptLegacy()).toBe('none')
    expect(await g.head()).toBe(head)
    const next = await g.commitAll('Third', 'Foreman-Factory-Build: o1/2')
    expect(await g.diffNames(head, next)).toEqual(['a.txt'])
  })

  it('is not moved when its config would send git to another file: it stays, and is refused in words', async () => {
    const { dir, gd, g } = await legacy()
    await writeFile(path.join(dir, '.git', 'config'), `${readFileSync(path.join(dir, '.git', 'config'), 'utf8')}[include]\n\tpath = \\\\\\\\attacker\\\\share\\\\cfg\n`)
    await expect(g.adoptLegacy()).rejects.toThrow(/won’t run git in it/)
    expect(existsSync(path.join(dir, '.git'))).toBe(true)
    expect(existsSync(gd)).toBe(false)
    expect(existsSync(`${gd}.moving`)).toBe(false)
    // The first station then refuses the folder's .git too.
    await expect(g.checkTree()).rejects.toThrow(/holds a \.git/)
  })

  it('does not take a .git the agent made after the move, when Foreman already keeps the history', async () => {
    const { dir, gd, g, head } = await legacy()
    await g.adoptLegacy()
    plain(dir, ['init', '-q', '-b', 'main'])
    await expect(g.adoptLegacy()).rejects.toThrow(/already keeps this app’s history/)
    expect(existsSync(path.join(dir, '.git'))).toBe(true)
    expect(plain(gd, [`--git-dir=${gd}`, 'rev-parse', 'refs/heads/main'])).toBe(head)
  })

  it('finishes a move that was cut short after the history was copied', async () => {
    const { dir, gd, g, head } = await legacy()
    await g.adoptLegacy()
    // Put back what a crash before the last steps leaves: the folder's .git, and the marker.
    plain(dir, ['init', '-q', '-b', 'main'])
    await writeFile(path.join(gd, 'foreman-moving-legacy-git'), 'moving\n')
    await rm(path.join(gd, 'index'), { force: true })
    expect(await g.adoptLegacy()).toBe('moved')
    expect(existsSync(path.join(dir, '.git'))).toBe(false)
    expect(await g.head()).toBe(head)
    expect(await g.status()).toEqual([{ code: ' M', path: 'a.txt' }])
  })

  it('moves nothing for a folder with no .git', async () => {
    const dir = await tempDir('factory-legacy-')
    const g = createAppGit(dir, path.join(await tempDir('factory-gitdir-'), 'app.git'))
    expect(await g.adoptLegacy()).toBe('none')
  })
})
