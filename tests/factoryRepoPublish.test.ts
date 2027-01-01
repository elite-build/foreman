// Publishing an adopted repository's work order (docs/research/software-factory-adopt.md §4.1 and §4.7): the repository's own
// pull request template, the look at main before publishing on real git, and the required checks of the CI receipt.
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { mainBlockers, mainSince } from '../src/main/factoryRepoPublish'
import { appGitDir, createAppGit } from '../src/main/factoryStations/appGit'
import { allowedGh } from '../src/main/factoryPublishing'
import { publishBlockers, publishPlan, type PublishInputs } from '../src/shared/factoryPublish'
import { parseRepoProfile } from '../src/shared/factoryRepoProfile'
import { prose, requiredChecks, type AdoptedPublish } from '../src/shared/factoryRepoPr'
import { makeRepo, tempDir } from './helpers'

const PROFILE = parseRepoProfile(readFileSync(path.join(__dirname, 'fixtures', 'factory-adopt', 'foreman.factory.toml'), 'utf8')).profile!
const TEMPLATE = '<!-- lead -->\n\n## Why\n\n<!-- x -->\n\n## What changed\n\n## UI\n\n## Verification\n\n## Compatibility\n\n## Release note\n'
const SHA = 'a'.repeat(40)
const P = 'b'.repeat(40)

const adopted = (over: Partial<AdoptedPublish> = {}): AdoptedPublish => ({
  verifiedBase: P,
  mainAt: P,
  ahead: 0,
  profile: 'f'.repeat(64),
  template: TEMPLATE,
  summary: 'Prompts have tags, asked by @someone in #12.',
  why: 'See [the issue](https://example.com/1). <img src=x> fixes owner/repo#3',
  releaseNote: ['Added: Tags on saved prompts.'],
  changed: ['src/shared/types.ts', 'src/renderer/src/components/Picker.tsx'],
  checks: [{ name: 'typecheck', outcome: 'passed', ms: 61_000 }],
  hidden: { visible: 2, variations: 4 },
  quarantined: ['tests/slow.test.ts'],
  blockers: [],
  ...over
})
const inputs = (over: Partial<AdoptedPublish> = {}, title = 'Save prompts with tags'): PublishInputs => ({
  app: { name: 'foreman', id: 'a1' },
  order: { seq: 1, title, scenarios: [{ id: 'S1', kind: 'new', text: 'shows a tag' }], tries: { build: 1 }, spentCents: null, approvedPacket: 'h', verifiedCommit: SHA, reviewedCommit: SHA, status: 'done', station: 'pull-request' },
  commit: { sha: SHA, tree: 't', parents: 1, subject: 's' },
  results: [{ id: 'S1', outcome: 'passed', commit: SHA }],
  unresolvedFindings: [{ severity: 'low', text: 'a nit' }],
  notVerified: ['The app was not run.', 'Not sealed: agent code ran as you.'],
  changedFiles: [],
  howToTry: 'check out',
  repo: 'o/r',
  account: 'me',
  optIn: { repo: 'o/r', account: 'me' },
  base: 'main',
  line: { name: 'repo-order', version: 1 },
  profile: null,
  adopted: adopted(over)
})

describe('the pull request of an adopted repository', () => {
  it('fills the repository’s template, with agent text made harmless and empty sections left out', () => {
    const plan = publishPlan(inputs())
    const body = plan.pr.body
    expect(plan).toMatchObject({ verifiedBase: P, mainAt: P, pr: { base: 'main', draft: true } })
    expect(body.startsWith('Prompts have tags, asked by `@someone` in `#12`.\n')).toBe(true)
    expect(body).toContain('See the issue. &lt;img src=x> fixes `owner/repo#3`')
    expect(body).not.toContain('<!--')
    expect(body).not.toContain('example.com')
    const headings = [...body.matchAll(/^## (.+)$/gm)].map((m) => m[1])
    expect(headings).toEqual(['Why', 'What changed', 'UI', 'Verification', 'Compatibility', 'Release note', 'Factory record'])
    // Not sealed leads the verification; the tests set aside are always listed.
    expect(body.split('## Verification\n\n')[1].startsWith('- Not sealed')).toBe(true)
    expect(body).toContain('`tests/slow.test.ts`')
    expect(body).toContain('## Release note\n\nAdded: Tags on saved prompts.')
    const bare = publishPlan(inputs({ why: undefined, releaseNote: [], changed: ['docs/a.md'] })).pr.body
    expect([...bare.matchAll(/^## (.+)$/gm)].map((m) => m[1])).toEqual(['What changed', 'Verification', 'Factory record'])
  })

  it('holds a title that breaks the rule and a main that moved', () => {
    expect(publishBlockers(inputs({}, 'x'.repeat(81))).join(' ')).toContain('over 80')
    expect(publishBlockers(inputs({}, 'Tags.')).join(' ')).toContain('period')
    expect(publishBlockers(inputs({ blockers: ['main moved'] }))).toContain('main moved')
    expect(publishBlockers(inputs())).toEqual([])
  })

  it('makes prose one line that can’t mention, link or close anything', () => {
    expect(prose('## Head\n![a](http://x/y.png) @a/b `@kept` https://x.io ` <!-- hid')).toBe('Head a `@a/b` `@kept` `https://x.io`')
  })

  it('lets publishing edit a pull request’s body and nothing else about it', () => {
    const edit = ['pr', 'edit', 'https://github.com/o/r/pull/7', '--repo', 'o/r', '--body-file', '-']
    expect(allowedGh(edit)).toBe(true)
    expect(allowedGh([...edit, '--base', 'main'])).toBe(false)
    expect(allowedGh(edit.map((a) => (a === '--body-file' ? '--add-reviewer' : a)))).toBe(false)
  })

  it('reads a skipped, neutral or absent required check as not run', () => {
    const runs = [{ job: 'Tests', conclusion: 'SUCCESS' }, { job: 'Types', conclusion: 'skipped' }, { job: 'Lint', conclusion: 'failure' }]
    expect(requiredChecks(runs, ['Tests', 'Types', 'Lint', 'Gone']).map((r) => r.result)).toEqual(['passed', 'not run', 'failed', 'not run'])
  })
})

describe('main moving since the change was verified', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  async function repo(files: Record<string, string>) {
    const source = await makeRepo()
    const commit = async (changes: Record<string, string>) => {
      for (const [file, text] of Object.entries(changes)) {
        await mkdir(path.dirname(path.join(source, file)), { recursive: true })
        await writeFile(path.join(source, file), text)
      }
      git(source, 'add', '-A')
      git(source, 'commit', '-qm', 'c')
      return git(source, 'rev-parse', 'HEAD').trim()
    }
    const p = await commit(files)
    const data = await tempDir('foreman-main-moved-')
    const app = createAppGit(path.join(data, 'app'), appGitDir(data, 'a1'), data)
    await app.init()
    const fetch = () => app.fetchRef(source, 'main')
    // The change: a commit on a side branch from P.
    const change = async (changes: Record<string, string>) => {
      git(source, 'checkout', '-qb', 'side', p)
      const c = await commit(changes)
      await app.fetchRef(source, 'side')
      git(source, 'checkout', '-q', 'main')
      return c
    }
    return { p, app, commit, change, fetch }
  }
  const FILES = { 'src/a.ts': "import { b } from './b'\n", 'src/b.ts': 'export const b = 1\n', 'src/user.ts': "import './a'\n", 'src/far.ts': 'far\n' }
  const CHANGE = { 'src/a.ts': "import { b } from './b'\nexport const a = b\n" }
  const since = async (main: Record<string, string>) => {
    const r = await repo(FILES)
    const c = await r.change(CHANGE)
    await r.commit(main)
    return mainSince(r.app, PROFILE, r.p, c, await r.fetch())
  }

  it('lets an unrelated change through', async () => {
    const state = await since({ 'src/far.ts': 'moved\n' })
    expect(state).toMatchObject({ ahead: 1, conflicts: [], overlap: [] })
    expect(mainBlockers(state, 'main', 'foreman/1')).toEqual([])
  })

  it.each([
    ['a module the change imports', 'src/b.ts', 'export const b = 2\n'],
    ['a file that imports the change', 'src/user.ts', "import './a'\n// more\n"],
    ['the lockfile', 'package-lock.json', '{}\n']
  ])('holds %s', async (_name, file, text) => {
    const state = await since({ [file]: text })
    expect(state.overlap).toEqual([file])
    expect(mainBlockers(state, 'main', 'foreman/1')[0]).toContain('refresh foreman/1')
  })

  it('names the files a merge would conflict in', async () => {
    const state = await since({ 'src/a.ts': 'export const a = 9\n' })
    expect(state.conflicts).toEqual(['src/a.ts'])
    expect(mainBlockers(state, 'main', 'foreman/1')[0]).toContain('conflicts')
  })
})
