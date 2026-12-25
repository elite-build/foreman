// Shape for an adopted repository (docs/research/software-factory-adopt.md §2.4, D48, D49), on a fake agent writing into the
// real scratch copy, and the `request` station of the service.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ForemanDb } from '../src/main/db'
import { FactoryService, STUB_STATIONS } from '../src/main/factory'
import type { AgentResult, AgentRun, StationKit } from '../src/main/factoryStations/kit'
import { agentCommand } from '../src/main/factoryStations/agent'
import { profileFingerprint } from '../src/main/factoryStations/profile'
import { shapeStation } from '../src/main/factoryStations/shape'
import { REPO_LINE, type FactoryApp } from '../src/shared/factory'
import { parseRepoProfile } from '../src/shared/factoryRepoProfile'
import { markdownSection, missingSentences, stopBlock, treeOutline } from '../src/shared/factoryRepoText'
import { parseFeatures } from '../src/shared/factoryShape'
import { readFileSync } from 'node:fs'
import { tempDir, waitFor } from './helpers'

const OWN = readFileSync(path.join(__dirname, 'fixtures', 'factory-adopt', 'foreman.factory.toml'), 'utf8')
const REQUEST = 'Save a prompt with a title and tags. You find it by typing a tag.'
const FEATURES = [
  '## WO-1: Save a prompt with a title and tags',
  'Paths: src/shared/promptTemplates.ts, src/renderer/src/components/automations/**, src/shared/i18n/*.ts, tests/**',
  'Release note: Added: Personal templates can have tags.',
  '- S1 [new] Typing "review" in Tags shows a tag',
  '- S2 [keep] A template with no tags looks as before'
].join('\n')
const CHANGES = `Extends the saved prompts.\n\n> ${REQUEST}\n`

const opened: ForemanDb[] = []
afterEach(() => {
  for (const db of opened.splice(0)) db.close()
})

async function rig(write: Record<string, string>, finalText = 'Done.') {
  const data = await tempDir('foreman-shape-repo-')
  const runs: AgentRun[] = []
  const blobs: string[] = []
  const app = {
    id: 'abc12345-x',
    name: 'foreman',
    folder: path.join(data, 'app'),
    source: { kind: 'repo', url: 'u', base: 'main', baseCommit: 'a'.repeat(40), profile: { blob: '0', fingerprint: profileFingerprint(parseRepoProfile(OWN).profile!) } }
  } as unknown as FactoryApp
  const kit = {
    blobs: { get: (s: string) => (s === '0' ? OWN : blobs[Number(s) - 1]), put: (t: string) => String(blobs.push(t)) },
    artifact: () => REQUEST,
    git: () => ({
      treeEntries: async () => [{ path: 'AGENTS.md' }, { path: 'src/shared/types.ts' }],
      readAt: async (_sha: string, file: string) => (file === 'AGENTS.md' ? '# Rules\nOpen a PR and push when you are done.\n' : '# Map\n## Areas and entry points\ntable\n## Other\nx\n'),
      exportTo: async (_sha: string, dir: string) => void (await mkdir(dir, { recursive: true }))
    }),
    agent: {
      run: async (a: AgentRun): Promise<AgentResult> => {
        runs.push(a)
        for (const [rel, text] of Object.entries(write)) {
          await mkdir(path.dirname(path.join(a.box.folder!, rel)), { recursive: true })
          await writeFile(path.join(a.box.folder!, rel), text)
        }
        return { stop: 'done', finalText, turns: 3 }
      }
    },
    scratch: async () => ({ dir: await tempDir('foreman-shape-scratch-'), dispose: async () => undefined })
  } as unknown as StationKit
  const run = () => shapeStation(kit)({ app, signal: new AbortController().signal, attempt: 1, recovered: false })
  return { run, runs, blobs }
}
const GOOD = { '.factory/shape/request.md': 'Restated.', '.factory/shape/features.md': FEATURES, '.factory/shape/changes.md': CHANGES }

describe('Shape on an adopted repository', () => {
  it('yields the order with its paths and release note, and tells the agent the repository’s rules', async () => {
    const r = await rig(GOOD)
    const result = await r.run()
    expect(result).toMatchObject({ outcome: 'pass', orders: [{ title: 'Save a prompt with a title and tags', paths: expect.arrayContaining(['tests/**']), releaseNote: ['Added: Personal templates can have tags.'] }] })
    const [run] = r.runs
    expect(run.prompt).toContain('Repository rules "AGENTS.md"')
    expect(run.prompt).toContain('Repository rules "docs/map.md#Areas and entry points"')
    expect(run.persona).toContain('Foreman does that and you do not')
    // A guide that says to open a PR changes no tool.
    expect(run.tools).toBe('write')
    expect(agentCommand(run)).toContain('Bash,WebFetch,WebSearch,Task')
    expect(run.box.env?.FOREMAN_DATA_DIR).not.toContain(run.box.folder!.replaceAll('\\', '/'))
  })

  it('becomes a hold on a stop block, and fails on a stray file, a missing Paths line or an unnamed sentence', async () => {
    const stop = 'I need a chip input.\n```json\n{"stop": {"why": "A new component is needed.", "ask": "Add ChipInput to ui/."}}\n```'
    expect(await (await rig(GOOD, stop)).run()).toEqual({ outcome: 'hold', reason: 'A new component is needed.', reopenWhen: 'Add ChipInput to ui/.' })
    const stray = await (await rig({ ...GOOD, 'src/x.ts': 'x' })).run()
    expect(stray).toMatchObject({ outcome: 'fail', reason: expect.stringContaining('src/x.ts') })
    const bad = await (await rig({ ...GOOD, '.factory/shape/features.md': FEATURES.replace(/^Paths.*$/m, ''), '.factory/shape/changes.md': 'nothing' })).run()
    expect(bad).toMatchObject({ outcome: 'fail', reason: expect.stringMatching(/no Paths line.*named nowhere|named nowhere/) })
  })
})

describe('the request station', () => {
  it('takes the owner’s text, shapes it, and appends the next request’s orders after the earlier ones', async () => {
    const data = await tempDir('foreman-request-')
    const db = new ForemanDb(path.join(data, 'foreman.db'))
    opened.push(db)
    const pass = async () => ({ outcome: 'pass' as const })
    const shape = async () => ({ outcome: 'pass' as const, orders: [{ title: 'T', scenarios: [{ id: 'S1', kind: 'new' as const, text: 'x' }], paths: ['a'] }] })
    const service = new FactoryService({ db: () => db, enabled: () => true, stations: { app: { ...STUB_STATIONS.app, copy: pass, profile: pass, baseline: pass, shape }, order: STUB_STATIONS.order } })
    const app = await service.addAdopted({ id: 'abc12345-aaaa-4bbb-8ccc-000000000000', name: 'shop', folder: path.join(data, 'shop'), source: { kind: 'repo', url: 'u', base: 'main' } })
    // Profile has no text to confirm here, so the line is put past it by hand.
    await waitFor(() => expect(service.app(app.id)?.position.station).toBe('confirm'))
    await service.setProfileDraft(app.id, OWN)
    await service.confirmProfile(app.id, profileFingerprint(parseRepoProfile(OWN).profile!))
    await waitFor(() => expect(service.app(app.id)?.position).toMatchObject({ station: 'request', status: 'waiting' }))
    expect(REPO_LINE.who.request).toBe('person')
    await expect(service.submitRequest(app.id, '  ')).rejects.toThrow(/empty/)
    await service.submitRequest(app.id, REQUEST)
    await waitFor(() => expect(service.app(app.id)?.position).toMatchObject({ station: 'approve', status: 'waiting' }))
    expect(service.orders(app.id).map((o) => o.seq)).toEqual([1])
    expect(service.appPacket(app.id).packet.orders[0].paths).toEqual(['a'])
    await service.approve({ appId: app.id }, service.appPacket(app.id).hash)
    await waitFor(() => expect(service.orders(app.id)[0].position.status).toBe('waiting'))
    await expect(service.submitRequest(app.id, 'More.')).rejects.toThrow(/still has a work order/)
    await service.discard({ appId: app.id, orderId: service.orders(app.id)[0].id }, 'never')
    await service.submitRequest(app.id, 'More.')
    await waitFor(() => expect(service.orders(app.id).map((o) => o.seq)).toEqual([1, 2]))
  })
})

describe('repository text helpers', () => {
  it('reads one section with its sub-sections, ignoring headings in code', () => {
    const md = '# A\n## B\none\n```\n## not\n```\n### C\ntwo\n## D\nthree'
    expect(markdownSection(md, 'b')).toBe('## B\none\n```\n## not\n```\n### C\ntwo')
    expect(markdownSection(md, 'none')).toBeUndefined()
  })

  it('finds the request’s unnamed sentences, and the last stop block', () => {
    expect(missingSentences('Do A. Then B!', ['I will do a; "Then B" too'])).toEqual([])
    expect(missingSentences('Do A. Then B!', ['Do A'])).toEqual(['Then B!'])
    expect(stopBlock('```json\n{"stop":{"why":"a","ask":""}}\n```')).toBeUndefined()
    expect(treeOutline(['a.ts', 'src/x.ts', 'src/y/z.ts'])).toBe('a.ts\nsrc/ (1 files)\nsrc/y/ (1 files)')
  })

  it('reads Paths, Release note and Depends on, and leaves a new app’s orders without them', () => {
    const two = `${FEATURES}\n\n## WO-2: Next\nPaths: src/b.ts\nDepends on: WO-1\n- S1 [new] y`
    expect(parseFeatures(two).orders[1]).toMatchObject({ paths: ['src/b.ts'], dependsOn: [1] })
    expect(parseFeatures('## WO-1: T\n- S1 [new] x').orders[0]).not.toHaveProperty('paths')
    expect(parseFeatures('## WO-1: T\nPaths: ../x\n- S1 [new] x').problems.join()).toContain('not a path')
  })
})

it('keeps a glob’s stars in a Paths line', () => {
  const order = parseFeatures('## WO-1: T\n**Paths:** **/mock.html, `src/**`, tests/**\n- S1 [new] x').orders[0]
  expect(order.paths).toEqual(['**/mock.html', 'src/**', 'tests/**'])
})
