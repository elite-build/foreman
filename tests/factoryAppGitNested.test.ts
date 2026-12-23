import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, utimes, writeFile } from 'node:fs/promises'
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

    const dir = await tempDir('factory-appgit-nested-')
    const g = createAppGit(dir)
    await g.init()
    await writeFile(path.join(dir, 'README.md'), 'hello\n')
    const first = await g.commitAll('Starter', 'Foreman-Factory-Setup: app-1')
    const sub = path.join(dir, 'sub')
    await nested(sub, m.run('clean'))
    // The factory won't commit it, and leaves it out of the index, so no later add or status looks inside.
    await expect(g.commitAll('Build', 'Foreman-Factory-Build: o1/1')).rejects.toThrow(/another git repository \(sub\)/)
    expect(plain(dir, ['ls-files', '--stage'])).not.toMatch(/^160000/m)
    expect(await g.head()).toBe(first)
    await g.status()
    await utimes(path.join(sub, 'f.txt'), new Date('2002-01-01'), new Date('2002-01-01'))
    await g.status()
    await expect(g.commitAll('Again', 'Foreman-Factory-Build: o1/2')).rejects.toThrow(/another git repository/)
    await g.restore(first, ['README.md'])
    await g.cleanPaths()
    expect(m.ran()).toBe('')
  })

  it('one already committed is not looked inside by status, and is refused before add', async () => {
    const m = await marking()
    const dir = await tempDir('factory-appgit-nested-')
    const g = createAppGit(dir)
    await g.init()
    const sub = path.join(dir, 'sub')
    await nested(sub, m.run('clean'))
    // Committed by plain git (an app from before this check), then the filter is armed.
    plain(dir, ['add', '--all'])
    plain(dir, ['commit', '-q', '-m', 'with a gitlink'])
    await utimes(path.join(sub, 'f.txt'), new Date('2002-01-01'), new Date('2002-01-01'))
    await g.status()
    await expect(g.commitAll('Build', 'Foreman-Factory-Build: o1/1')).rejects.toThrow(/another git repository \(sub\)/)
    expect(m.ran()).toBe('')
  })
})
