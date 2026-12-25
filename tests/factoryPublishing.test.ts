// Publishing to the app's own repository (P2, docs/research/software-factory-impl-2.md §4.7): a local bare repository is the
// "remote", a recording fake stands in for gh, and real git does the mirror and the push. Nothing real is pushed and GitHub is
// never called.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FactoryApp, FactoryOrder } from '../src/shared/factory'
import { publishPlan, publishPlanText, type PublishInputs, type PublishPlan } from '../src/shared/factoryPublish'
import { ForemanDb } from '../src/main/db'
import { sha256Hex } from '../src/main/factory'
import { hardenedGitEnv } from '../src/main/factoryPublish'
import { allowedFirstPush, FactoryPublishing, allowedGh, allowedPush, publishedKey, publishingKey, type Exec, type ExecResult } from '../src/main/factoryPublishing'
import { credentialHelperEnv } from '../src/main/github'
import { appGitDir, createAppGit } from '../src/main/factoryStations/appGit'
import { git } from '../src/main/git'
import { tempDir } from './helpers'

const dbs: ForemanDb[] = []
afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
})

const TOKEN = 'ghp_SECRETTOKEN1234567890'
const APP_ID = 'a1b2c3d4-0000-0000-0000-000000000000'
const PR_URL = 'https://github.com/acme/widgets/pull/7'
const identity = ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false']

interface Call {
  command: 'git' | 'gh'
  args: string[]
  env: Record<string, string>
  stdin?: string
  cwd: string
}

const runGit = (args: string[], cwd: string, env: Record<string, string> = hardenedGitEnv()): Promise<ExecResult> =>
  new Promise((resolve, reject) =>
    execFile('git', args, { cwd, env, windowsHide: true, encoding: 'utf8', maxBuffer: 1 << 24 }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout, stderr })
      const code = (err as { code?: unknown }).code
      if (typeof code === 'number') return resolve({ code, stdout, stderr })
      reject(err)
    })
  )

async function rig(over: { active?: string | undefined; prFails?: boolean } = {}) {
  const base = await tempDir('foreman-factory-publishing-')
  const dataDir = path.join(base, 'data')
  const folder = path.join(base, 'acme')
  const remote = path.join(base, 'remote.git')
  const decoy = path.join(base, 'decoy.git')
  await mkdir(dataDir, { recursive: true })
  await mkdir(folder, { recursive: true })
  await git(base, ['init', '-q', '--bare', remote])
  await git(base, ['init', '-q', '--bare', decoy])
  // The app's history is Foreman's: a bare repository under the data folder, with the app folder as its work tree.
  const gd = appGitDir(dataDir, APP_ID)
  await git(folder, ['init', '-q', '--bare', '-b', 'main', gd])
  const ag = (args: string[], opts?: { allowFail?: boolean }) => git(folder, [`--git-dir=${gd}`, `--work-tree=${folder}`, '-c', 'core.bare=false', ...args], opts)
  await writeFile(path.join(folder, 'README.md'), 'hello\n')
  await ag(['add', '-A'])
  await ag([...identity, 'commit', '-q', '-m', 'First'])
  const sha = (await ag(['rev-parse', 'HEAD'])).stdout.trim()

  const db = new ForemanDb(path.join(base, 'foreman.db'))
  dbs.push(db)
  const app = { id: APP_ID, name: 'acme', folder, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } as unknown as FactoryApp
  db.putFactoryApp(app, folder, 'building', '# Acme\n')

  const calls: Call[] = []
  let active: string | undefined = 'active' in over ? over.active : 'owner'
  let prFails = over.prFails === true
  const exec: Exec = async (command, args, o) => {
    calls.push({ command, args, env: o.env, cwd: o.cwd, ...(o.stdin !== undefined ? { stdin: o.stdin } : {}) })
    if (command === 'git') return runGit(args, o.cwd, o.env)
    if (prFails) return { code: 1, stdout: '', stderr: `HTTP 502 for token ${TOKEN}` }
    return { code: 0, stdout: `${PR_URL}\n`, stderr: '' }
  }
  const publishing = new FactoryPublishing({
    db: () => db,
    dataDir,
    exec,
    githubEnv: async () => ({ GH_TOKEN: TOKEN, ...credentialHelperEnv() }),
    activeAccount: async () => active,
    remoteUrl: () => remote,
    now: () => Date.parse('2026-12-23T12:00:00.000Z')
  })

  const inputsFor = (commit: string): PublishInputs => ({
    app: { name: 'acme', id: APP_ID },
    order: {
      seq: 1,
      title: 'Add a counter',
      scenarios: [{ id: 'S1', kind: 'new', text: 'The counter goes up.' }],
      tries: {},
      spentCents: 12,
      approvedPacket: 'f'.repeat(64),
      verifiedCommit: commit,
      reviewedCommit: commit,
      status: 'running',
      station: 'pull-request'
    },
    commit: { sha: commit, tree: 'c'.repeat(40), parents: 0, subject: 'First' },
    results: [{ id: 'S1', outcome: 'passed', commit }],
    unresolvedFindings: [],
    notVerified: [],
    changedFiles: ['README.md'],
    howToTry: 'npm start',
    repo: 'acme/widgets',
    account: 'owner',
    optIn: { repo: 'acme/widgets', account: 'owner' },
    base: 'main',
    line: { name: 'order', version: 1 },
    profile: null
  })
  const planFor = (commit: string): { plan: PublishPlan; hash: string } => {
    const plan = publishPlan(inputsFor(commit))
    return { plan, hash: sha256Hex(publishPlanText(plan)) }
  }
  const commitMore = async (name: string): Promise<string> => {
    await writeFile(path.join(folder, name), `${name}\n`)
    await ag(['add', '-A'])
    await ag([...identity, 'commit', '-q', '-m', name])
    return (await ag(['rev-parse', 'HEAD'])).stdout.trim()
  }
  const remoteRef = async (repo = remote): Promise<string> => (await git(repo, ['rev-parse', '--verify', '-q', 'refs/heads/factory/acme-1'], { allowFail: true })).stdout.trim()
  return {
    base, dataDir, folder, gd, ag, remote, decoy, db, app, sha, calls, publishing, planFor, commitMore, remoteRef,
    setActive: (v: string | undefined) => void (active = v),
    setPrFails: (v: boolean) => void (prFails = v),
    on: () => publishing.optIn(app, 'acme/widgets', 'owner')
  }
}

describe('the opt-in', () => {
  it('stores the repository and account, derives armed, and turns off without forgetting them', async () => {
    const r = await rig()
    expect(r.publishing.armedNow(APP_ID)).toMatchObject({ armed: false })
    expect(r.publishing.record(APP_ID)).toBeUndefined()
    r.on()
    expect(r.publishing.record(APP_ID)).toEqual({ repo: 'acme/widgets', account: 'owner', armed: true, armedAt: '2026-12-23T12:00:00.000Z' })
    expect(r.publishing.armedNow(APP_ID)).toEqual({ armed: true })
    r.publishing.optOut(r.app)
    expect(r.publishing.record(APP_ID)).toEqual({ repo: 'acme/widgets', account: 'owner', armed: false })
    expect(r.publishing.armedNow(APP_ID)).toMatchObject({ armed: false, why: expect.stringContaining('turned off') })
  })

  it('refuses a repository or login that is not one', async () => {
    const r = await rig()
    expect(() => r.publishing.optIn(r.app, 'widgets', 'owner')).toThrow(/owner\/name/)
    expect(() => r.publishing.optIn(r.app, 'acme/widgets', 'bad login')).toThrow(/not a GitHub login/)
    expect(() => r.publishing.optIn(r.app, 'acme/widgets', 'env:SECRET')).toThrow(/not a GitHub login/)
  })

  it('is disarmed by a halt, and stays so after unhalt, until the owner opts in again', async () => {
    const r = await rig()
    r.on()
    r.db.putFactorySetting('halted', { reason: 'stop', at: '2026-12-23T12:00:01.000Z' })
    expect(r.publishing.armedNow(APP_ID)).toMatchObject({ armed: false, why: expect.stringContaining('halted: stop') })
    // Every live app records the halt (main/factory.ts), and `unhalt` clears the switch but not that record.
    r.db.appendFactoryEvent({ appId: APP_ID, orderId: null, kind: 'halted', data: { reason: 'stop' }, at: '2026-12-23T12:00:01.000Z' })
    r.db.putFactorySetting('halted', null)
    expect(r.publishing.armedNow(APP_ID)).toMatchObject({ armed: false, why: expect.stringContaining('kill switch was used') })
    r.db.putFactorySetting(publishingKey(APP_ID), { repo: 'acme/widgets', account: 'owner', armed: true, armedAt: '2026-12-23T12:00:02.000Z' })
    expect(r.publishing.armedNow(APP_ID)).toEqual({ armed: true })
  })
})

describe('publish', () => {
  it('pushes exactly the verified sha to a factory branch, as the named account, and opens a draft PR with the body on stdin', async () => {
    const r = await rig()
    r.on()
    const { plan, hash } = r.planFor(r.sha)
    // A later commit in the app folder is not what was verified, and must not be pushed.
    const later = await r.commitMore('later.txt')
    const out = await r.publishing.publish(plan, hash)
    expect(out).toEqual({ url: PR_URL, head: r.sha })
    expect(await r.remoteRef()).toBe(r.sha)
    expect(await r.remoteRef()).not.toBe(later)
    // The mirror is Foreman's, in its data folder; the app folder was never the push's cwd.
    const [push, pr] = r.calls
    expect(push.cwd.startsWith(r.dataDir)).toBe(true)
    expect(push.cwd).toContain(path.join('factory', 'mirrors'))
    expect(push.args).toEqual(expect.arrayContaining(['push', '--no-verify', '--porcelain', `--force-with-lease=refs/heads/factory/acme-1:`, `${r.sha}:refs/heads/factory/acme-1`]))
    expect(push.args.join(' ')).toMatch(/core\.hooksPath=/)
    expect(push.env.GH_TOKEN).toBe(TOKEN)
    expect(push.env.GIT_TERMINAL_PROMPT).toBe('0')
    expect(pr.command).toBe('gh')
    expect(pr.args).toEqual(plan.pr.args)
    expect(pr.args).toEqual(expect.arrayContaining(['--draft', '--body-file', '-', '--head', 'factory/acme-1', '--repo', 'acme/widgets']))
    expect(pr.stdin).toBe(plan.pr.body)
    expect(pr.args).not.toContain(plan.pr.body)
    // The token is in no argv, no stored record and no stdin.
    for (const c of r.calls) expect(JSON.stringify([c.args, c.stdin])).not.toContain(TOKEN)
    expect(JSON.stringify(r.db.factorySetting(publishedKey(APP_ID, 'factory/acme-1')))).not.toContain(TOKEN)
    expect(r.publishing.published(APP_ID, 'factory/acme-1')).toMatchObject({ head: r.sha, url: PR_URL, planHash: hash })
  })

  it('answers a second publish of the same head with the same pull request, running nothing', async () => {
    const r = await rig()
    r.on()
    const { plan, hash } = r.planFor(r.sha)
    await r.publishing.publish(plan, hash)
    const n = r.calls.length
    expect(await r.publishing.publish(plan, hash)).toEqual({ url: PR_URL, head: r.sha })
    expect(r.calls.length).toBe(n)
  })

  it('refuses a verified commit that holds a link before anything is mirrored or pushed', async () => {
    const r = await rig()
    r.on()
    // A tracked link (git mode 120000), put in the index directly so the test needs no symlink permission.
    await writeFile(path.join(r.base, 'target.txt'), '../../etc/passwd')
    const blob = (await r.ag(['hash-object', '-w', path.join(r.base, 'target.txt')])).stdout.trim()
    await r.ag(['update-index', '--add', '--cacheinfo', `120000,${blob},sneaky`])
    await r.ag([...identity, 'commit', '-q', '-m', 'Add a link'])
    const linked = (await r.ag(['rev-parse', 'HEAD'])).stdout.trim()
    const { plan, hash } = r.planFor(linked)
    await expect(r.publishing.publish(plan, hash)).rejects.toThrow(/link or submodule \(sneaky\)/)
    expect(r.calls).toEqual([])
    expect(await r.remoteRef()).toBe('')
    expect(existsSync(path.join(r.dataDir, 'factory', 'mirrors'))).toBe(false)
  })

  it('refuses when gh’s active account is another one, or none, and never falls back', async () => {
    const r = await rig({ active: 'someone-else' })
    r.on()
    const { plan, hash } = r.planFor(r.sha)
    await expect(r.publishing.publish(plan, hash)).rejects.toThrow(/active account is someone-else, but this app publishes as owner/)
    r.setActive(undefined)
    await expect(r.publishing.publish(plan, hash)).rejects.toThrow(/not signed in/)
    expect(r.calls).toEqual([])
    expect(await r.remoteRef()).toBe('')
  })

  it('refuses a plan whose hash does not match, or that is for another repository or account', async () => {
    const r = await rig()
    r.on()
    const { plan, hash } = r.planFor(r.sha)
    await expect(r.publishing.publish(plan, 'f'.repeat(64))).rejects.toThrow(/does not match its hash/)
    const other = { ...plan, repo: 'acme/other' }
    await expect(r.publishing.publish(other, sha256Hex(publishPlanText(other)))).rejects.toThrow(/isn't what this app opted in to/)
    const branch = { ...plan, branch: 'main', refspec: `${r.sha}:refs/heads/main` }
    await expect(r.publishing.publish(branch, sha256Hex(publishPlanText(branch)))).rejects.toThrow(/must be under factory\//)
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(r.calls).toEqual([])
  })

  it('refuses a plan rehashed to push elsewhere or to run another gh command, before anything runs', async () => {
    const r = await rig()
    r.on()
    const { plan } = r.planFor(r.sha)
    const rehash = (p: PublishPlan): [PublishPlan, string] => [p, sha256Hex(publishPlanText(p))]
    const at = (i: number, v: string): PublishPlan => ({ ...plan, pr: { ...plan.pr, args: plan.pr.args.map((a, n) => (n === i ? v : a)) } })
    const bad: [PublishPlan, RegExp][] = [
      [{ ...plan, remoteUrl: 'https://evil.example/acme/widgets.git' }, /pushes to https:\/\/evil\.example/],
      [{ ...plan, remoteUrl: 'ext::sh -c touch% /tmp/x' }, /not to acme\/widgets on GitHub/],
      [at(3, 'acme/other'), /not one publishing opens/],
      [at(7, 'main'), /not one publishing opens/],
      [{ ...plan, pr: { ...plan.pr, args: [...plan.pr.args, '--web'] } }, /not one publishing opens/],
      [{ ...plan, pr: { ...plan.pr, args: plan.pr.args.filter((a) => a !== '--draft') } }, /not one publishing opens/],
      [{ ...plan, pr: { ...plan.pr, title: '--body=x', args: at(9, '--body=x').pr.args } }, /not one publishing opens/]
    ]
    for (const [p, why] of bad) await expect(r.publishing.publish(...rehash(p))).rejects.toThrow(why)
    expect(r.calls).toEqual([])
    expect(await r.remoteRef()).toBe('')
  })

  it('never pushes the branch of a work order that was taken over, even one taken over while publishing ran', async () => {
    const r = await rig()
    r.on()
    const { plan, hash } = r.planFor(r.sha)
    const at = '2026-01-01T00:00:00.000Z'
    const order = { id: 'o1', appId: APP_ID, seq: 1, spec: { title: 'Add a counter', scenarios: [] }, position: { station: 'pull-request', status: 'done', tries: {} }, spentCents: 0, createdAt: at, updatedAt: at } as unknown as FactoryOrder
    r.db.putFactoryOrder({ ...order, discarded: true, reopenWhen: 'Taken over by hand.' })
    await expect(r.publishing.publish(plan, hash)).rejects.toThrow(/taken over or discarded/)
    expect(await r.remoteRef()).toBe('')
    // Taken over after publishing started: the check right before the push stops it.
    r.db.putFactoryOrder(order)
    const mirror = vi.spyOn(Object.getPrototypeOf(createAppGit(r.folder, r.gd)), 'mirrorCommit')
    mirror.mockImplementation(async () => void r.db.putFactoryOrder({ ...order, discarded: true }))
    await expect(r.publishing.publish(plan, hash)).rejects.toThrow(/taken over or discarded/)
    expect(r.calls.filter((c) => c.args.includes('push'))).toEqual([])
    expect(await r.remoteRef()).toBe('')
    mirror.mockRestore()
  })

  it('refuses a pull request whose title or body holds what looks like a secret, before anything runs', async () => {
    const r = await rig()
    r.on()
    const { plan } = r.planFor(r.sha)
    const token = `ghp_${'k7M'.repeat(12)}`
    const leaky: PublishPlan = { ...plan, pr: { ...plan.pr, body: `${plan.pr.body}\nSee ${token}` } }
    await expect(r.publishing.publish(leaky, sha256Hex(publishPlanText(leaky)))).rejects.toThrow(/looks like a secret/)
    await expect(r.publishing.publish(leaky, sha256Hex(publishPlanText(leaky)))).rejects.not.toThrow(token)
    expect(r.calls).toEqual([])
    expect(await r.remoteRef()).toBe('')
  })

  it('redacts the token from what gh says when the CI receipt can’t be read', async () => {
    const r = await rig()
    r.on()
    const { plan, hash } = r.planFor(r.sha)
    await r.publishing.publish(plan, hash)
    const reader = new FactoryPublishing({
      db: () => r.db,
      dataDir: r.dataDir,
      exec: async () => ({ code: 1, stdout: '', stderr: `HTTP 401 for ${TOKEN}` }),
      githubEnv: async () => ({ GH_TOKEN: TOKEN }),
      activeAccount: async () => 'owner'
    })
    const err = await reader.ciReceipt(APP_ID, 'factory/acme-1').then(
      () => new Error('it read the receipt'),
      (e: unknown) => e as Error
    )
    expect(err.message).toMatch(/HTTP 401 for \*\*\*/)
    expect(err.message).not.toContain(TOKEN)
  })

  it('refuses without an opt-in, after opting out, and while halted', async () => {
    const r = await rig()
    const { plan, hash } = r.planFor(r.sha)
    await expect(r.publishing.publish(plan, hash)).rejects.toThrow(/not turned on/)
    r.on()
    r.publishing.optOut(r.app)
    await expect(r.publishing.publish(plan, hash)).rejects.toThrow(/turned off/)
    r.on()
    r.db.putFactorySetting('halted', { reason: 'enough', at: '2026-12-23T11:00:00.000Z' })
    await expect(r.publishing.publish(plan, hash)).rejects.toThrow(/halted: enough/)
    expect(r.calls).toEqual([])
    expect(await r.remoteRef()).toBe('')
  })

  it('checks the kill switch again right before the push', async () => {
    const r = await rig()
    r.on()
    const { plan, hash } = r.planFor(r.sha)
    // The halt lands while the publish is already under way (after its first check, before the push).
    const halting = new FactoryPublishing({
      db: () => r.db,
      dataDir: r.dataDir,
      exec: async (c, a, o) => {
        r.calls.push({ command: c, args: a, env: o.env, cwd: o.cwd })
        return { code: 0, stdout: '', stderr: '' }
      },
      githubEnv: async () => {
        r.db.putFactorySetting('halted', { reason: 'late', at: '2026-12-23T12:30:00.000Z' })
        return { GH_TOKEN: TOKEN }
      },
      activeAccount: async () => 'owner',
      remoteUrl: () => r.remote
    })
    await expect(halting.publish(plan, hash)).rejects.toThrow(/halted: late/)
    expect(r.calls).toEqual([])
    expect(await r.remoteRef()).toBe('')
  })

  it('checks the kill switch again before the pull request: a halt during the push opens none', async () => {
    const r = await rig()
    r.on()
    const { plan, hash } = r.planFor(r.sha)
    const gh: string[][] = []
    const halting = new FactoryPublishing({
      db: () => r.db,
      dataDir: r.dataDir,
      exec: async (c, a, o) => {
        if (c === 'gh') {
          gh.push(a)
          return { code: 0, stdout: PR_URL, stderr: '' }
        }
        const out = await runGit(a, o.cwd, o.env)
        r.db.putFactorySetting('halted', { reason: 'mid-push', at: '2026-12-23T12:30:00.000Z' })
        return out
      },
      githubEnv: async () => ({ GH_TOKEN: TOKEN }),
      activeAccount: async () => 'owner',
      remoteUrl: () => r.remote,
      now: () => Date.parse('2026-12-23T12:00:00.000Z')
    })
    await expect(halting.publish(plan, hash)).rejects.toThrow(/halted: mid-push/)
    expect(await r.remoteRef()).toBe(r.sha)
    expect(gh).toEqual([])
  })

  it('ignores a planted url.insteadOf, hook and fsmonitor in the git directory, and never reads a .git planted in the app folder', async () => {
    const r = await rig()
    r.on()
    // The app folder's own config would send the push to the decoy, and its hooks would run.
    await r.ag(['config', `url.${r.decoy}.insteadOf`, r.remote])
    await r.ag(['config', 'core.fsmonitor', `node -e "require('fs').writeFileSync('${path.join(r.base, 'fsmonitor-ran').replace(/\\/g, '/')}','x')"`])
    const marker = path.join(r.base, 'hook-ran')
    await mkdir(path.join(r.gd, 'hooks'), { recursive: true })
    for (const hook of ['pre-push', 'reference-transaction', 'post-checkout']) {
      await writeFile(path.join(r.gd, 'hooks', hook), `#!/bin/sh\necho ran > "${marker.replace(/\\/g, '/')}"\n`, { mode: 0o755 })
    }
    // And a `.git` the box planted in the folder: its config would send git to a network path, and nothing here opens the folder.
    await mkdir(path.join(r.folder, '.GIT'))
    await writeFile(path.join(r.folder, '.GIT', 'config'), '[include]\n\tpath = //attacker/share/cfg\n')
    const { plan, hash } = r.planFor(r.sha)
    await r.publishing.publish(plan, hash)
    expect(await r.remoteRef()).toBe(r.sha)
    expect(await r.remoteRef(r.decoy)).toBe('')
    expect(existsSync(marker)).toBe(false)
    expect(existsSync(path.join(r.base, 'fsmonitor-ran'))).toBe(false)
  })

  it('edits an adopted repository’s pull request body again when the edit failed', async () => {
    const r = await rig()
    r.on()
    // A plan of an adopted repository names the base it was verified on.
    const adopted = (commit: string) => {
      const plan = { ...r.planFor(commit).plan, verifiedBase: r.sha }
      return { plan, hash: sha256Hex(publishPlanText(plan)) }
    }
    const first = adopted(r.sha)
    await r.publishing.publish(first.plan, first.hash)
    const next = adopted(await r.commitMore('two.txt'))
    r.setPrFails(true)
    await expect(r.publishing.publish(next.plan, next.hash)).rejects.toThrow('could not be updated')
    r.setPrFails(false)
    await r.publishing.publish(next.plan, next.hash)
    expect(r.calls.filter((c) => c.command === 'gh' && c.args[1] === 'edit')).toHaveLength(2)
    // Once it is edited, the same plan runs nothing more.
    await r.publishing.publish(next.plan, next.hash)
    expect(r.calls.filter((c) => c.command === 'gh' && c.args[1] === 'edit')).toHaveLength(2)
  })

  it('refuses an adopted repository’s plan whose commit is no longer the order’s verified one, as after a refresh', async () => {
    const r = await rig()
    r.on()
    const plan = { ...r.planFor(r.sha).plan, verifiedBase: r.sha }
    const at = '2026-01-01T00:00:00.000Z'
    const order = { id: 'o1', appId: APP_ID, seq: 1, spec: { title: 'Add a counter', scenarios: [] }, position: { station: 'verify', status: 'running', tries: {} }, spentCents: 0, createdAt: at, updatedAt: at } as unknown as FactoryOrder
    // Refreshed: the rebase cleared the verified commit.
    r.db.putFactoryOrder(order)
    await expect(r.publishing.publish(plan, sha256Hex(publishPlanText(plan)))).rejects.toThrow(/no longer what was verified/)
    expect(await r.remoteRef()).toBe('')
    r.db.putFactoryOrder({ ...order, verifiedCommit: r.sha })
    await r.publishing.publish(plan, sha256Hex(publishPlanText(plan)))
    expect(await r.remoteRef()).toBe(r.sha)
  })

  it('leases the push to the last sha it pushed: a branch that moved on the remote is not overwritten', async () => {
    const r = await rig()
    r.on()
    const first = r.planFor(r.sha)
    await r.publishing.publish(first.plan, first.hash)
    const second = await r.commitMore('two.txt')
    const next = r.planFor(second)
    await r.publishing.publish(next.plan, next.hash)
    expect(await r.remoteRef()).toBe(second)
    const push = r.calls.filter((c) => c.command === 'git').pop() as Call
    expect(push.args).toContain(`--force-with-lease=refs/heads/factory/acme-1:${r.sha}`)
    // The same pull request, not a second one.
    expect(r.calls.filter((c) => c.command === 'gh')).toHaveLength(1)

    // Someone else moves the branch: the lease no longer holds, and nothing is overwritten.
    const clone = path.join(r.base, 'clone')
    await git(r.base, ['clone', '-q', r.remote, clone])
    await git(clone, ['checkout', '-q', '-b', 'tmp', 'origin/factory/acme-1'])
    await writeFile(path.join(clone, 'theirs.txt'), 'x')
    await git(clone, ['add', '-A'])
    await git(clone, [...identity, 'commit', '-q', '-m', 'theirs'])
    const theirs = (await git(clone, ['rev-parse', 'HEAD'])).stdout.trim()
    await git(clone, ['push', '-q', 'origin', 'tmp:factory/acme-1'])
    const third = await r.commitMore('three.txt')
    const last = r.planFor(third)
    await expect(r.publishing.publish(last.plan, last.hash)).rejects.toThrow(/push to acme\/widgets failed/)
    expect(await r.remoteRef()).toBe(theirs)
  })

  it('says the branch was pushed when the pull request could not be opened, redacts the token, and retries cleanly', async () => {
    const r = await rig({ prFails: true })
    r.on()
    const { plan, hash } = r.planFor(r.sha)
    const err = await r.publishing.publish(plan, hash).then(
      () => undefined,
      (e: Error) => e
    )
    expect(err?.message).toMatch(/was pushed, but the draft pull request could not be opened/)
    expect(err?.message).not.toContain(TOKEN)
    expect(err?.message).toContain('***')
    expect(await r.remoteRef()).toBe(r.sha)
    r.setPrFails(false)
    expect(await r.publishing.publish(plan, hash)).toEqual({ url: PR_URL, head: r.sha })
  })

  it('under the exact env of the push, git has only gh’s credential helper for github.com', async () => {
    const r = await rig()
    r.on()
    const { plan, hash } = r.planFor(r.sha)
    await r.publishing.publish(plan, hash)
    const push = r.calls[0]
    const own = await runGit(['config', '--get-all', 'credential.https://github.com.helper'], push.cwd, push.env)
    expect(own.stdout.split('\n').filter(Boolean)).toEqual(['!gh auth git-credential'])
  })
})

describe('the CI receipt', () => {
  it('reads head, merge commit and checks with gh pr view, and writes nothing', async () => {
    const r = await rig()
    r.on()
    const { plan, hash } = r.planFor(r.sha)
    await r.publishing.publish(plan, hash)
    const view: Exec = async (command, args, o) => {
      r.calls.push({ command, args, env: o.env, cwd: o.cwd })
      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({ headRefOid: r.sha, mergeCommit: null, state: 'OPEN', url: PR_URL, statusCheckRollup: [{ name: 'Tests', conclusion: 'SUCCESS', databaseId: 9 }, { context: 'lint', state: 'PENDING' }] })
      }
    }
    const reader = new FactoryPublishing({ db: () => r.db, dataDir: r.dataDir, exec: view, githubEnv: async () => ({ GH_TOKEN: TOKEN }), activeAccount: async () => 'owner' })
    const receipt = await reader.ciReceipt(APP_ID, 'factory/acme-1')
    expect(receipt).toEqual({ head: r.sha, state: 'OPEN', url: PR_URL, runs: [{ id: 9, job: 'Tests', conclusion: 'success' }, { id: 2, job: 'lint', conclusion: 'pending' }] })
    const call = r.calls[r.calls.length - 1]
    expect(call.args.slice(0, 2)).toEqual(['pr', 'view'])
    await expect(reader.ciReceipt(APP_ID, 'factory/acme-9')).rejects.toThrow(/Nothing was published/)
  })
})

describe('no code path can merge', () => {
  it('allows only git push of one sha to a factory branch, gh pr create --draft with the body on stdin, and gh pr view', () => {
    const sha = 'a'.repeat(40)
    const push = ['-c', 'core.hooksPath=/x', '--git-dir=/m.git', 'push', '--no-verify', '--porcelain', `--force-with-lease=refs/heads/factory/a-1:${sha}`, 'https://github.com/o/r.git', `${sha}:refs/heads/factory/a-1`]
    expect(allowedPush(push)).toBe(true)
    expect(allowedPush(push.map((a) => a.replace(/factory\/a-1/g, 'main')))).toBe(false)
    expect(allowedPush(push.filter((a) => a !== '--no-verify'))).toBe(false)
    expect(allowedPush(push.map((a) => (a.startsWith('--force-with-lease') ? '--force' : a)))).toBe(false)
    expect(allowedPush([...push, '--delete'])).toBe(false)
    expect(allowedPush(['push', '--no-verify', '--porcelain', '--force', 'u', `${sha}:refs/heads/factory/a-1`])).toBe(false)
    expect(allowedPush(['fetch', 'origin'])).toBe(false)
    expect(allowedPush(['-c', 'alias.x=!rm', 'push', ...push.slice(push.indexOf('push') + 1)])).toBe(false)

    const create = ['pr', 'create', '--repo', 'o/r', '--base', 'main', '--head', 'factory/a-1', '--title', 't', '--body-file', '-', '--draft']
    expect(allowedGh(create)).toBe(true)
    expect(allowedGh(create.filter((a) => a !== '--draft'))).toBe(false)
    expect(allowedGh([...create, '--body', 'x'])).toBe(false)
    // Every value is checked: no other repository form, no base or head that is an option, no title gh could read as one.
    const swap = (i: number, v: string): string[] => create.map((a, n) => (n === i ? v : a))
    for (const bad of [swap(3, '--web'), swap(3, 'o/r/x'), swap(5, '--fill'), swap(7, 'main'), swap(7, 'factory/../main'), swap(9, '--body=x'), swap(9, '-w'), swap(9, ' '), swap(10, '--body'), swap(11, 'body.md')]) {
      expect(allowedGh(bad), bad.join(' ')).toBe(false)
    }
    const view = ['pr', 'view', 'https://github.com/o/r/pull/7', '--repo', 'o/r', '--json', 'headRefOid,mergeCommit,statusCheckRollup,state,url']
    expect(allowedGh(view)).toBe(true)
    expect(allowedGh(['pr', 'view', 'u', '--json', 'state'])).toBe(false)
    expect(allowedGh([...view, '--web'])).toBe(false)
    expect(allowedGh(view.map((a, i) => (i === 2 ? '--web' : a)))).toBe(false)
    for (const bad of [['pr', 'merge', '7', '--squash'], ['pr', 'ready', '7'], ['pr', 'close', '7'], ['pr', 'edit', '7'], ['pr', 'review', '7'], ['api', '-X', 'PUT', 'repos/o/r/pulls/7/merge'], ['repo', 'delete', 'o/r'], ['pr', 'create', '--web']]) {
      expect(allowedGh(bad), bad.join(' ')).toBe(false)
    }
  })

  it('has no merge command or API call in the publishing service’s or the Pull request station’s source', () => {
    for (const file of ['src/main/factoryPublishing.ts', 'src/main/factoryStations/pullRequest.ts']) {
      const text = readFileSync(path.join(__dirname, '..', file), 'utf8')
      // Words in comments and in the names of fields read from gh (mergeCommit) are not commands.
      const code = text.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
      expect(code, file).not.toMatch(/(['"`])merge\1/)
      expect(code, file).not.toMatch(/pr\s+merge|merge-pr|auto-?merge|enablePullRequestAutoMerge|\/merge\b|\bpulls\b|\bgraphql\b/i)
      expect(code, file).not.toMatch(/['"`]api['"`]/)
    }
  })

  it('refuses a merge even if a caller asked for one: the runner only starts what the allowlist names', async () => {
    const r = await rig()
    r.on()
    const { plan, hash } = r.planFor(r.sha)
    // A plan whose gh arguments were swapped for a merge is refused, and its own hash would not match anyway. Rehashed, it
    // is refused before anything is mirrored or pushed: its gh command is not the one publishing builds.
    const evil = { ...plan, pr: { ...plan.pr, args: ['pr', 'merge', '7', '--squash'] } }
    await expect(r.publishing.publish(evil, hash)).rejects.toThrow()
    await expect(r.publishing.publish(evil, sha256Hex(publishPlanText(evil)))).rejects.toThrow(/not one publishing opens/)
    expect(r.calls).toEqual([])
    expect(await r.remoteRef()).toBe('')
    expect(existsSync(path.join(r.dataDir, 'factory', 'mirrors'))).toBe(false)
  })
})

describe('creating the repository from the Factory screen', () => {
  async function creating(gh: (args: string[]) => ExecResult) {
    const r = await rig()
    const calls: string[][] = []
    const publishing = new FactoryPublishing({
      db: () => r.db,
      dataDir: r.dataDir,
      exec: async (c, a, o) => {
        calls.push([c, ...a])
        return c === 'git' ? runGit(a, o.cwd, o.env) : gh(a)
      },
      githubEnv: async () => ({ GH_TOKEN: TOKEN, ...credentialHelperEnv() }),
      activeAccount: async () => 'owner',
      newRepoUrl: () => r.remote
    })
    const app = { ...r.app, setup: { commit: r.sha, checks: [] } }
    return { r, app, calls, publishing }
  }
  const missing: ExecResult = { code: 1, stdout: '', stderr: 'GraphQL: Could not resolve to a Repository with the name' }
  const ok: ExecResult = { code: 0, stdout: '', stderr: '' }

  it('creates a private repository, pushes the first commit as main, and only then turns publishing on', async () => {
    const t = await creating((a) => (a[1] === 'view' ? missing : ok))
    await t.publishing.createRepo(t.app, 'owner/acme', 'owner')
    expect(t.calls.map((c) => c.filter((a) => !a.startsWith('core.') && a !== '-c' && !a.startsWith('--git-dir=')))).toEqual([
      ['gh', 'repo', 'view', 'owner/acme', '--json', 'isEmpty,visibility'],
      ['gh', 'repo', 'create', 'owner/acme', '--private'],
      ['git', '--no-replace-objects', 'push', '--no-verify', '--porcelain', '--force-with-lease=refs/heads/main:', t.r.remote, `${t.r.sha}:refs/heads/main`]
    ])
    expect((await git(t.r.remote, ['rev-parse', 'main'])).stdout.trim()).toBe(t.r.sha)
    expect(t.publishing.record(t.app.id)).toMatchObject({ repo: 'owner/acme', account: 'owner', armed: true })
  })

  it('leaves a repository that has something in it alone, and another account, and a halt', async () => {
    const t = await creating(() => ({ code: 0, stdout: '{"isEmpty":false}', stderr: '' }))
    await expect(t.publishing.createRepo(t.app, 'owner/acme', 'owner')).rejects.toThrow(/already exists and isn't empty/)
    await expect(t.publishing.createRepo(t.app, 'owner/acme', 'someone-else')).rejects.toThrow(/active account is owner/)
    t.r.db.putFactorySetting('halted', { reason: 'no', at: '2026-12-23T11:00:00.000Z' })
    await expect(t.publishing.createRepo(t.app, 'owner/acme', 'owner')).rejects.toThrow(/halted: no/)
    expect(t.calls.filter((c) => c[0] === 'git' || c[2] === 'create')).toEqual([])
    expect(t.publishing.record(t.app.id)).toBeUndefined()
  })

  it('tries again on the empty repository an earlier try left, without creating another', async () => {
    const t = await creating(() => ({ code: 0, stdout: '{"isEmpty":true,"visibility":"PRIVATE"}', stderr: '' }))
    await t.publishing.createRepo(t.app, 'owner/acme', 'owner')
    expect(t.calls.some((c) => c[2] === 'create')).toBe(false)
    expect((await git(t.r.remote, ['rev-parse', 'main'])).stdout.trim()).toBe(t.r.sha)
  })

  it('pushes main to an empty repository that is there only when it is private', async () => {
    for (const stdout of ['{"isEmpty":true,"visibility":"PUBLIC"}', '{"isEmpty":true,"visibility":"INTERNAL"}', '{"isEmpty":true}']) {
      const t = await creating(() => ({ code: 0, stdout, stderr: '' }))
      await expect(t.publishing.createRepo(t.app, 'owner/acme', 'owner'), stdout).rejects.toThrow(/isn't private/)
      expect(t.calls.filter((c) => c[0] === 'git' || c[2] === 'create'), stdout).toEqual([])
      expect((await git(t.r.remote, ['rev-parse', '--verify', '-q', 'main'], { allowFail: true })).stdout.trim(), stdout).toBe('')
      expect(t.publishing.record(t.app.id), stdout).toBeUndefined()
    }
  })

  it('allows the one push to main only in the shape that creates it', () => {
    const sha = 'a'.repeat(40)
    const first = ['push', '--no-verify', '--porcelain', '--force-with-lease=refs/heads/main:', 'https://github.com/o/r.git', `${sha}:refs/heads/main`]
    expect(allowedFirstPush(first)).toBe(true)
    expect(allowedFirstPush(first.map((a) => (a.startsWith('--force') ? `--force-with-lease=refs/heads/main:${sha}` : a)))).toBe(false)
    expect(allowedFirstPush(first.map((a) => (a.startsWith('--force') ? '--force' : a)))).toBe(false)
    expect(allowedFirstPush([...first, `${sha}:refs/heads/other`])).toBe(false)
    expect(allowedPush(first)).toBe(false)
    expect(allowedGh(['repo', 'create', 'o/r', '--public'])).toBe(false)
    expect(allowedGh(['repo', 'delete', 'o/r', '--yes'])).toBe(false)
  })
})
