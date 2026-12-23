// The Setup station (docs/research/software-factory-impl-2.md §3.6) against a fake box, real git and a real scratch folder.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { StationContext } from '../src/main/factory'
import { createAppGit } from '../src/main/factoryStations/appGit'
import type { BoxResult, BoxRun, StationKit } from '../src/main/factoryStations/kit'
import { setupStation } from '../src/main/factoryStations/setup'
import type { FactoryApp } from '../src/shared/factory'
import { WEB_PROFILE } from '../src/shared/factoryProfiles'
import { tempDir, gitDirNextTo } from './helpers'

const APP_ID = 'a1b2c3d4-0000-0000-0000-000000000000'
const STARTER = [
  { path: 'package.json', text: '{"name":"starter"}\n' },
  { path: 'src/page.tsx', text: 'export default 1\n' },
  { path: 'PLAN.md', text: 'the starter must not overwrite the plan\n' }
]
const SHAPE = { spec: '# Spec\n', features: '# Features\n', target: '# Target\n', changes: '# Changes\n' }
const ok = (over: Partial<BoxResult> = {}): BoxResult => ({ code: 0, stdout: '', stderr: '', timedOut: false, aborted: false, ...over })
const git = (cwd: string, args: string[]): string => execFileSync('git', [`--git-dir=${gitDirNextTo(cwd)}`, ...args], { cwd, encoding: 'utf8', windowsHide: true }).trim()

async function rig(opts: { box?: (r: BoxRun) => BoxResult | Promise<BoxResult>; commitThrowsOnce?: boolean } = {}) {
  const root = await tempDir('factory-setup-')
  const folder = path.join(root, 'acme')
  await mkdir(folder)
  await writeFile(path.join(folder, 'PLAN.md'), 'the plan\n')
  const blobs = new Map<string, string>()
  const put = (text: string): string => {
    const sha = createHash('sha256').update(text).digest('hex')
    blobs.set(sha, text)
    return sha
  }
  const files = Object.fromEntries(Object.entries(SHAPE).map(([k, v]) => [k, put(v)])) as Record<keyof typeof SHAPE, string>
  const app = {
    id: APP_ID,
    name: 'acme',
    folder,
    plan: { path: path.join(folder, 'PLAN.md'), sha256: 'x', bytes: 9 },
    target: 'web',
    profile: null,
    shape: { files, questions: [], planCoverage: [] }
  } as unknown as FactoryApp
  const runs: BoxRun[] = []
  const scratchDirs: string[] = []
  let killNext = opts.commitThrowsOnce === true
  const kit = {
    box: {
      async run(r: BoxRun) {
        runs.push(r)
        // The box sees the scratch copy, never the app's folder.
        expect(r.folder).not.toBe(folder)
        expect(r.proxy).toBe('packages')
        return opts.box ? opts.box(r) : ok()
      }
    },
    agent: { run: async () => { throw new Error('no agent') } },
    git: (app: { folder: string }) => {
      const real = createAppGit(app.folder, gitDirNextTo(app.folder))
      return Object.assign(Object.create(real), {
        init: () => real.init(),
        head: () => real.head(),
        exportTo: (sha: string, dir: string) => real.exportTo(sha, dir),
        async commitAll(m: string, t: string) {
          const sha = await real.commitAll(m, t)
          if (killNext) {
            killNext = false
            throw new Error('killed after the commit')
          }
          return sha
        }
      })
    },
    blobs: { put, get: (sha: string) => blobs.get(sha) },
    profile: () => WEB_PROFILE,
    starter: () => STARTER,
    async scratch(_id: string, label: string) {
      const dir = path.join(root, `scratch-${label}-${scratchDirs.length}`)
      await mkdir(dir, { recursive: true })
      scratchDirs.push(dir)
      return { dir, dispose: () => rm(dir, { recursive: true, force: true }) }
    },
    now: () => 1000
  } as unknown as StationKit
  const ctx = (): StationContext => ({ app, signal: new AbortController().signal, attempt: 1, recovered: false })
  return { root, folder, app, kit, runs, scratchDirs, blobs, ctx, station: setupStation(kit) }
}

describe('the Setup station', () => {
  it('commits the starter once, with every step of the profile passing', async () => {
    const r = await rig()
    const result = await r.station(r.ctx())
    expect(result).toMatchObject({ outcome: 'pass', app: { setup: { checks: [{ name: 'install' }, { name: 'types' }, { name: 'lint' }, { name: 'unit' }, { name: 'build' }] } } })
    if (result.outcome !== 'pass') return
    expect(r.runs.map((x) => x.command[2])).toEqual([WEB_PROFILE.install, ...WEB_PROFILE.checks.map((c) => c.command)])
    expect(git(r.folder, ['rev-parse', 'HEAD'])).toBe(result.commit)
    expect(git(r.folder, ['rev-list', '--count', 'HEAD'])).toBe('1')
    expect(git(r.folder, ['log', '-1', '--format=%B'])).toContain(`Foreman-Factory-Setup: ${APP_ID}`)
    expect(await createAppGit(r.folder, gitDirNextTo(r.folder)).readAt(result.commit as string, 'factory/spec.md')).toBe(SHAPE.spec)
    // The plan is the person's: the starter's file of that name is never written.
    expect(await readFile(path.join(r.folder, 'PLAN.md'), 'utf8')).toBe('the plan\n')
    // Nothing the box made is left in the app's folder or the scratch space.
    expect((await readdir(r.folder)).sort()).toEqual(['PLAN.md', 'factory', 'package.json', 'src'])
    await expect(readdir(r.scratchDirs[0])).rejects.toThrow()
  })

  it('writes the approved blobs over any edit, so what was approved is what is committed', async () => {
    const r = await rig()
    await mkdir(path.join(r.folder, 'factory'))
    await writeFile(path.join(r.folder, 'factory', 'spec.md'), 'edited by someone\n')
    await writeFile(path.join(r.folder, 'factory', 'features.md'), 'edited too\n')
    const result = await r.station(r.ctx())
    expect(result.outcome).toBe('pass')
    expect(await readFile(path.join(r.folder, 'factory', 'spec.md'), 'utf8')).toBe(SHAPE.spec)
    expect(await readFile(path.join(r.folder, 'factory', 'features.md'), 'utf8')).toBe(SHAPE.features)
    expect(git(r.folder, ['show', 'HEAD:factory/spec.md'])).toBe(SHAPE.spec.trim())
    // The box ran on the same approved text.
    expect(r.runs.length).toBeGreaterThan(0)
  })

  it('refuses a folder that holds something else, naming it, and writes nothing', async () => {
    const r = await rig()
    await writeFile(path.join(r.folder, 'notes.txt'), 'mine')
    await writeFile(path.join(r.folder, '.DS_Store'), 'junk')
    const result = await r.station(r.ctx())
    expect(result).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('notes.txt') })
    expect(result.outcome === 'fail' && result.reason).not.toContain('.DS_Store')
    expect(r.runs).toEqual([])
    expect((await readdir(r.folder)).sort()).toEqual(['.DS_Store', 'PLAN.md', 'notes.txt'])
  })

  it('makes one commit and one pass across a kill after the commit', async () => {
    const r = await rig({ commitThrowsOnce: true })
    // The first run is killed after its commit, before it can pass: the station throws, the runner fails it.
    await expect(r.station(r.ctx())).rejects.toThrow('killed')
    expect(git(r.folder, ['rev-list', '--count', 'HEAD'])).toBe('1')
    const first = git(r.folder, ['rev-parse', 'HEAD'])
    // The recovery re-run finds its own commit by the trailer and passes with it; the folder is the starter's again, so is still ours.
    const again = await r.station({ ...r.ctx(), recovered: true })
    expect(again).toMatchObject({ outcome: 'pass', commit: first, app: { setup: { commit: first } } })
    expect(git(r.folder, ['rev-list', '--count', 'HEAD'])).toBe('1')
    // And a third time, for good measure, still one commit.
    expect(await r.station(r.ctx())).toMatchObject({ outcome: 'pass', commit: first })
    expect(git(r.folder, ['rev-list', '--count', 'HEAD'])).toBe('1')
  })

  it('fails on a failing check, leaves its log as evidence and a blob, and makes no commit', async () => {
    const r = await rig({ box: (run) => (run.command[2] === 'npm run lint' ? ok({ code: 2, stdout: 'checking\n', stderr: 'src/page.tsx: no-unused-vars\n' }) : ok()) })
    const result = await r.station(r.ctx())
    expect(result.outcome).toBe('fail')
    if (result.outcome !== 'fail') return
    expect(result.evidence?.checks?.map((c) => [c.name, c.outcome])).toEqual([['install', 'passed'], ['types', 'passed'], ['lint', 'failed']])
    expect(result.evidence?.checks?.[2].log).toContain('no-unused-vars')
    expect(result.reason).toContain('lint')
    // The whole log is stored, and the reason says where.
    const sha = /stored as ([0-9a-f]{64})/.exec(result.reason)?.[1] as string
    expect(r.blobs.get(sha)).toContain('no-unused-vars')
    // It stopped at the failure, and nothing was committed.
    expect(r.runs.map((x) => x.command[2])).not.toContain('npm test')
    expect(git(r.folder, ['rev-list', '--all', '--count'])).toBe('0')
  })

  it('fails a timed-out install with a note, and a stopped run quietly', async () => {
    const t = await rig({ box: () => ok({ code: null, timedOut: true }) })
    expect(await t.station(t.ctx())).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('timed out'), evidence: { checks: [{ name: 'install', outcome: 'failed', log: 'Timed out.' }] } })
    const a = await rig({ box: () => ok({ code: null, aborted: true }) })
    expect(await a.station(a.ctx())).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('stopped') })
    expect(git(a.folder, ['rev-list', '--all', '--count'])).toBe('0')
  })

  it('refuses a stray inside a starter or factory folder, and a link, at any depth (a killed Shape can leave one)', async () => {
    const inSrc = await rig()
    await mkdir(path.join(inSrc.folder, 'src'))
    await writeFile(path.join(inSrc.folder, 'src', 'left-behind.ts'), 'export const x = 1\n')
    await mkdir(path.join(inSrc.folder, 'factory'))
    await writeFile(path.join(inSrc.folder, 'factory', 'notes.md'), 'not one of the four\n')
    const res = await inSrc.station(inSrc.ctx())
    expect(res).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('src/left-behind.ts') })
    expect(res.outcome === 'fail' && res.reason).toContain('factory/notes.md')
    expect(inSrc.runs).toEqual([])
    expect(await readdir(path.join(inSrc.folder, 'src'))).toEqual(['left-behind.ts'])

    const linked = await rig()
    const elsewhere = path.join(linked.root, 'elsewhere')
    await mkdir(elsewhere)
    await symlink(elsewhere, path.join(linked.folder, 'src'), 'junction')
    expect(await linked.station(linked.ctx())).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('src') })
    expect(await readdir(elsewhere)).toEqual([])
  })

  it('fails when an approved file is not in the blob store', async () => {
    const r = await rig()
    r.blobs.clear()
    expect(await r.station(r.ctx())).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('not stored') })
  })

  it('holds, and writes nothing, for an app with no Shape output', async () => {
    const r = await rig()
    const noShape = { ...r.app, shape: undefined } as FactoryApp
    expect(await r.station({ ...r.ctx(), app: noShape })).toMatchObject({ outcome: 'hold', reopenWhen: expect.stringContaining('Shape') })
  })
})
