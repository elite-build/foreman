import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createAppGit } from '../src/main/factoryStations/appGit'
import { tempDir } from './helpers'

function plain(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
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
 * What an agent can do in the box with /work/.git read-only: a repository of its own one folder down, with a commit, whose
 * config names a filter for its files. The file then looks changed (an older mtime), so a git inside it re-reads it through the filter.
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

async function app() {
  const dir = await tempDir('factory-appgit-nested-')
  const g = createAppGit(dir)
  await g.init()
  await writeFile(path.join(dir, 'README.md'), 'hello\n')
  const first = await g.commitAll('Starter', 'Foreman-Factory-Setup: app-1')
  return { dir, g, first }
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

    const { dir, g, first } = await app()
    await nested(path.join(dir, 'deep', 'sub'), m.run('clean'))
    for (const act of [() => g.status(), () => g.commitAll('Build', 'Foreman-Factory-Build: o1/1'), () => g.cleanPaths()]) {
      await expect(act()).rejects.toThrow(/another git repository \(deep\/sub\)/)
    }
    expect(plain(dir, ['ls-files', '--stage'])).not.toMatch(/^160000/m)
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
    // Control: plain git follows it (the folder shows as another repository, not as its file).
    await writeFile(path.join(dir, 'sub', '.git'), `gitdir: ${path.join(other, '.git').replace(/\\/g, '/')}\n`)
    expect(plain(dir, ['status', '--porcelain', '-uall'])).toContain('?? sub/\n'.trim())
    expect(plain(dir, ['status', '--porcelain', '-uall'])).not.toContain('sub/f.txt')
    await expect(g.status()).rejects.toThrow(/another git repository \(sub\)/)
    await rm(path.join(dir, 'sub', '.git'))
    await mkdir(path.join(dir, 'sub', '.GIT'))
    await expect(g.status()).rejects.toThrow(/another git repository \(sub\)/)
  })

  it('drops a gitlink an earlier commit left, once its repository is gone, without looking inside', async () => {
    const m = await marking()
    const { dir, g } = await app()
    const sub = path.join(dir, 'sub')
    await nested(sub, m.run('clean'))
    // Committed by plain git (an app from before this check).
    plain(dir, ['add', '--all'])
    plain(dir, ['commit', '-q', '-m', 'with a gitlink'])
    await expect(g.status()).rejects.toThrow(/another git repository \(sub\)/)
    await rm(path.join(sub, '.git'), { recursive: true, force: true })
    const next = await g.commitAll('Build', 'Foreman-Factory-Build: o1/1')
    expect(plain(dir, ['ls-tree', '-r', next])).not.toMatch(/^160000/m)
    expect(m.ran()).toBe('')
  })
})
