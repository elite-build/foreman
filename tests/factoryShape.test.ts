// The Shape station (src/main/factoryStations/shape.ts; docs/research/software-factory-impl-2.md Â§3.3), on a fake agent and a
// fake box: no Docker and no model. The fake agent writes files into a real temporary app folder, as Claude Code would.
import { mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { StationContext } from '../src/main/factory'
import { FACTORY_MODELS, type AgentResult, type AgentRun, type StationKit } from '../src/main/factoryStations/kit'
import { PERSONAS, STATION_LIMITS } from '../src/main/factoryStations/prompts'
import { shapeStation } from '../src/main/factoryStations/shape'
import type { FactoryApp } from '../src/shared/factory'
import { tempDir } from './helpers'

const PLAN = `# Acme Notes

## Users
Freelancers who keep notes on the go.

## Features
- **Quick capture** - add a note in one keystroke
- **Export to CSV** - download all notes
- **Tags** - label notes

## Out of scope
Team sharing.
`

const SPEC = '# Acme Notes\n\nQuick capture adds a note at once. Tags label notes. Export to CSV is kept for the owner.\n'
const FEATURES = [
  '## WO-1: Capture notes',
  '- S1 [new] A note typed and saved appears in the list',
  '',
  '## WO-2: Tags',
  '- S1 [new] A tag can be added to a note',
  '',
  '## WO-3: Export',
  '- S1 [new] Notes download as a CSV file',
  '- S2 [new] The export holds one row per note (size: 10000 rows)'
].join('\n')
const TARGET = 'Target: web\n\nA browser app is enough for notes.\n'
const CHANGES = [
  '## Changes',
  'Nothing dropped.',
  '',
  '## Questions',
  '### Q1: Should notes sync between devices?',
  'Recommended: No, keep them local',
  'Why: the plan has no accounts',
  '',
  '### Q2: Markdown in notes?',
  'Recommended: Plain text',
  '',
  'Estimate: 400 turns'
].join('\n')
const GOOD: Record<string, string> = { 'spec.md': SPEC, 'features.md': FEATURES, 'target.md': TARGET, 'changes.md': CHANGES }

async function rig(opts: { plan?: string; write?: (folder: string, run: AgentRun) => Promise<void> | void; result?: Partial<AgentResult> } = {}) {
  const folder = await tempDir('foreman-factory-shape-')
  const runs: AgentRun[] = []
  const planReads: string[] = []
  const blobs = new Map<string, string>()
  const kit = {
    agent: {
      async run(a: AgentRun): Promise<AgentResult> {
        runs.push(a)
        if (opts.write) await opts.write(folder, a)
        else await writeFiles(folder, GOOD)
        return { stop: 'done', finalText: 'Shaped.', turns: 5, ...opts.result }
      }
    },
    blobs: {
      put(text: string) {
        const sha = createHash('sha256').update(text).digest('hex')
        blobs.set(sha, text)
        return sha
      },
      get: (sha: string) => blobs.get(sha)
    },
    planText(id: string) {
      planReads.push(id)
      return opts.plan ?? PLAN
    }
  } as unknown as StationKit
  const app = { id: 'a1b2c3d4', name: 'acme', folder, target: 'auto', profile: null, limitCents: 2500, spentCents: 0 } as FactoryApp
  const ctx: StationContext = { app, signal: new AbortController().signal, attempt: 1, recovered: false }
  return { folder, runs, planReads, blobs, run: () => shapeStation(kit)(ctx) }
}

async function writeFiles(folder: string, files: Record<string, string>): Promise<void> {
  await mkdir(path.join(folder, 'factory'), { recursive: true })
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(folder, 'factory', name), text)
}

const listing = async (folder: string): Promise<string[]> => (await readdir(folder, { recursive: true })).map((p) => p.replace(/\\/g, '/')).sort()
const exists = (p: string): Promise<boolean> => stat(p).then(() => true, () => false)

describe('the Shape station', () => {
  it('writes the four files, then returns the orders, the target and the questions', async () => {
    const r = await rig()
    const res = await r.run()
    expect(res).toMatchObject({ outcome: 'pass', target: 'web' })
    if (res.outcome !== 'pass') return
    expect(res.orders?.map((o) => o.title)).toEqual(['Capture notes', 'Tags', 'Export'])
    expect(res.orders?.[2].scenarios).toEqual([
      { id: 'S1', kind: 'new', text: 'Notes download as a CSV file' },
      { id: 'S2', kind: 'new', text: 'The export holds one row per note (size: 10000 rows)' }
    ])
    const shape = res.app?.shape
    expect(shape?.questions).toEqual([
      { id: 'Q1', text: 'Should notes sync between devices?', recommended: 'No, keep them local', why: 'the plan has no accounts' },
      { id: 'Q2', text: 'Markdown in notes?', recommended: 'Plain text' }
    ])
    expect(shape?.estimate).toEqual({ turns: 400 })
    expect(shape?.planCoverage.every((c) => c.where !== 'missing')).toBe(true)
    // The files are in blobs, by their own text.
    expect(r.blobs.get(shape!.files.spec)).toBe(SPEC)
    expect(r.blobs.get(shape!.files.features)).toBe(FEATURES)
    expect(r.blobs.get(shape!.files.target)).toBe(TARGET)
    expect(r.blobs.get(shape!.files.changes)).toBe(CHANGES)
    expect(await listing(r.folder)).toEqual(['factory', 'factory/changes.md', 'factory/features.md', 'factory/spec.md', 'factory/target.md'])
  })

  it('runs the write-scope agent on the pinned model and limits, with the plan only in a data block', async () => {
    const r = await rig()
    await r.run()
    expect(r.runs).toHaveLength(1)
    const run = r.runs[0]
    expect(run).toMatchObject({ station: 'shape', persona: PERSONAS.shape, tools: 'write', model: FACTORY_MODELS.shape, maxTurns: STATION_LIMITS.shape.turns })
    expect(run.box).toMatchObject({ station: 'shape', timeoutMs: STATION_LIMITS.shape.minutes * 60_000 })
    expect(run.box.folder).toBeUndefined()
    expect(run.prompt).toContain('Data block "plan.md"')
    expect(run.prompt).toContain('Export to CSV')
    expect(run.prompt).toContain('## WO-1: <title>')
    expect(run.prompt).toContain('Target: web')
    expect(run.prompt).toMatch(/budget of 25\.00 dollars/)
  })

  it('removes a stray write and fails the run', async () => {
    const r = await rig({
      write: async (folder) => {
        await writeFiles(folder, GOOD)
        await writeFile(path.join(folder, 'notes.txt'), 'oops')
        await mkdir(path.join(folder, 'src', 'deep'), { recursive: true })
        await writeFile(path.join(folder, 'src', 'deep', 'a.ts'), 'x')
        await writeFile(path.join(folder, 'factory', 'extra.md'), 'x')
      }
    })
    const res = await r.run()
    expect(res.outcome).toBe('fail')
    if (res.outcome !== 'fail') return
    expect(res.reason).toContain('notes.txt')
    expect(res.reason).toContain('src/deep/a.ts')
    expect(res.reason).toContain('factory/extra.md')
    expect(await listing(r.folder)).toEqual(['factory', 'factory/changes.md', 'factory/features.md', 'factory/spec.md', 'factory/target.md'])
  })

  it('fails a file it cannot follow: a link in place of a file', async () => {
    let linked = true
    const r = await rig({
      write: async (folder) => {
        await writeFiles(folder, { 'features.md': FEATURES, 'target.md': TARGET, 'changes.md': CHANGES })
        await writeFile(path.join(folder, 'elsewhere.txt'), SPEC)
        // Windows without developer mode cannot make a link; there is nothing to check then.
        await symlink(path.join(folder, 'elsewhere.txt'), path.join(folder, 'factory', 'spec.md')).catch(() => {
          linked = false
        })
      }
    })
    const res = await r.run()
    if (!linked) return
    expect(res.outcome).toBe('fail')
    expect(res.outcome === 'fail' && res.reason).toContain('elsewhere.txt')
  })

  it('never reads through a link the agent put in place of factory/ itself, on a re-run where the folder was there before', async () => {
    const outside = await tempDir('foreman-factory-shape-outside-')
    await writeFiles(outside, GOOD)
    let linked = true
    const r = await rig({
      write: async (folder) => {
        await rm(path.join(folder, 'factory'), { recursive: true, force: true })
        // A junction needs no privilege on Windows; elsewhere a symlink.
        await symlink(path.join(outside, 'factory'), path.join(folder, 'factory'), process.platform === 'win32' ? 'junction' : 'dir').catch(() => {
          linked = false
        })
      }
    })
    await mkdir(path.join(r.folder, 'factory'))
    const res = await r.run()
    if (!linked) return
    expect(res).toMatchObject({ outcome: 'fail' })
    expect(res.outcome === 'fail' && res.reason).toContain('factory is not a folder')
    // Nothing that was behind the link was read.
    expect([...r.blobs.values()]).not.toContain(SPEC)
  })

  it('fails on a missing file, a parse problem and a coverage miss, each saying what', async () => {
    const missing = await rig({ write: (f) => writeFiles(f, { 'spec.md': SPEC, 'features.md': FEATURES, 'target.md': TARGET }) })
    const a = await missing.run()
    expect(a).toMatchObject({ outcome: 'fail' })
    expect(a.outcome === 'fail' && a.reason).toContain('factory/changes.md was not written')

    const bad = await rig({ write: (f) => writeFiles(f, { ...GOOD, 'target.md': 'Target: web|electron|api\n' }) })
    const b = await bad.run()
    expect(b.outcome === 'fail' && b.reason).toContain('target.md')

    const dropped = await rig({ write: (f) => writeFiles(f, { ...GOOD, 'spec.md': '# Acme Notes\n\nQuick capture adds a note.\n', 'changes.md': CHANGES }) })
    const c = await dropped.run()
    expect(c.outcome).toBe('fail')
    expect(c.outcome === 'fail' && c.reason).toContain("Shape dropped plan feature 'Export to CSV' without saying why")
    expect(c.outcome === 'fail' && c.reason).toContain("'Tags'")
  })

  it('accepts a dropped feature that changes.md names', async () => {
    const r = await rig({ write: (f) => writeFiles(f, { ...GOOD, 'spec.md': '# Acme Notes\n\nQuick capture adds a note.\n', 'changes.md': `${CHANGES}\n\n## Gaps\nTags and Export to CSV are dropped: no storage yet.\n` }) })
    const res = await r.run()
    expect(res.outcome).toBe('pass')
    expect(res.outcome === 'pass' && res.app?.shape?.planCoverage).toEqual([
      { heading: 'Quick capture', where: 'spec' },
      { heading: 'Export to CSV', where: 'changes' },
      { heading: 'Tags', where: 'changes' }
    ])
  })

  it('on a re-run deletes only its own four outputs', async () => {
    const r = await rig({
      write: async (folder) => {
        // Before the agent writes anything, the old outputs are gone and everything else is where it was.
        expect(await listing(folder)).toEqual(['README.md', 'factory', 'factory/notes.md', 'src', 'src/app.ts'])
        await writeFiles(folder, GOOD)
      }
    })
    await writeFiles(r.folder, { ...GOOD, 'notes.md': 'mine' })
    await writeFile(path.join(r.folder, 'README.md'), 'readme')
    await mkdir(path.join(r.folder, 'src'))
    await writeFile(path.join(r.folder, 'src', 'app.ts'), 'code')
    const res = await r.run()
    expect(res.outcome).toBe('pass')
    expect(await readFile(path.join(r.folder, 'factory', 'notes.md'), 'utf8')).toBe('mine')
    expect(await readFile(path.join(r.folder, 'src', 'app.ts'), 'utf8')).toBe('code')
  })

  it('fails the run that changes an existing file, and does not delete it', async () => {
    const r = await rig({
      write: async (folder) => {
        await writeFiles(folder, GOOD)
        await writeFile(path.join(folder, 'README.md'), 'rewritten, longer')
      }
    })
    await writeFile(path.join(r.folder, 'README.md'), 'readme')
    const res = await r.run()
    expect(res.outcome === 'fail' && res.reason).toContain('README.md')
    expect(await exists(path.join(r.folder, 'README.md'))).toBe(true)
  })

  it('leaves the plan untouched: it is read from the kit, never written, and not in the folder', async () => {
    const planFile = path.join(await tempDir('foreman-factory-plan-'), 'plan.md')
    await writeFile(planFile, PLAN)
    const r = await rig()
    await r.run()
    expect(r.planReads).toEqual(['a1b2c3d4'])
    expect(await readFile(planFile, 'utf8')).toBe(PLAN)
    for (const f of await listing(r.folder)) {
      if (f.endsWith('.md') && f !== 'factory') expect(await readFile(path.join(r.folder, f), 'utf8')).not.toContain('Freelancers who keep notes')
    }
  })

  it('fails without running the agent when the app has no plan', async () => {
    const r = await rig({ plan: '  \n' })
    const res = await r.run()
    expect(res).toMatchObject({ outcome: 'fail' })
    expect(r.runs).toHaveLength(0)
  })

  it('pauses at a usage limit, with no failure and nothing counted, and carries the reset time', async () => {
    const r = await rig({ write: async () => undefined, result: { stop: 'usage-limit', resetsAt: '2026-12-23T15:00:00.000Z' } })
    expect(await r.run()).toEqual({ outcome: 'usage-limit', resetsAt: '2026-12-23T15:00:00.000Z' })
    const unknown = await rig({ write: async () => undefined, result: { stop: 'usage-limit' } })
    expect(await unknown.run()).toEqual({ outcome: 'usage-limit' })
  })

  it('fails with a reason for every other way the agent can stop', async () => {
    const cases: [Partial<AgentResult>, RegExp][] = [
      [{ stop: 'timeout' }, /ran out of time/],
      [{ stop: 'max-turns' }, /used all 40 turns/],
      [{ stop: 'aborted' }, /stopped/],
      [{ stop: 'error', error: 'boom' }, /boom/]
    ]
    for (const [result, reason] of cases) {
      const res = await (await rig({ result })).run()
      expect(res.outcome === 'fail' && res.reason).toMatch(reason)
    }
  })
})
