import { describe, expect, it } from 'vitest'
import type { ScenarioCheck } from '../src/shared/factory'
import { factoryBranch, parseUpstream, publishBlockers, publishPlan, publishPlanText, type PublishInputs, type ScenarioResult } from '../src/shared/factoryPublish'

const SHA = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)

function inputs(over: Partial<PublishInputs> = {}): PublishInputs {
  return {
    app: { name: 'Acme Shop', id: 'id-1' },
    order: {
      seq: 2,
      title: 'Add a cart page',
      scenarios: [
        { id: 'S1', kind: 'new', text: 'A buyer sees\nthe cart' },
        { id: 'S2', kind: 'keep', text: 'Checkout still works' }
      ],
      tries: { build: 2, tests: 1 },
      spentCents: 1234,
      approvedPacket: 'f'.repeat(64),
      verifiedCommit: SHA,
      reviewedCommit: SHA,
      status: 'running',
      station: 'pull-request'
    },
    commit: { sha: SHA, tree: 'c'.repeat(40), parents: 1, subject: 'cart' },
    results: [
      { id: 'S1', outcome: 'partly', commit: SHA, detail: '10,000 of 50,000 rows' },
      { id: 'S2', outcome: 'passed', commit: SHA }
    ],
    unresolvedFindings: [{ severity: 'low', text: 'Rename a helper' }],
    notVerified: ['Behaviour on a phone screen'],
    changedFiles: ['src/cart.ts', 'package.json', 'db/migrations/002.sql', 'src/auth/login.ts'],
    howToTry: 'Run `npm start`, open /cart.',
    repo: 'acme/shop',
    account: 'owner-login',
    optIn: { repo: 'acme/shop', account: 'owner-login' },
    base: 'main',
    line: { name: 'order', version: 1 },
    profile: { name: 'web', version: 3 },
    ...over
  }
}
const withOrder = (o: Partial<PublishInputs['order']>): PublishInputs => {
  const i = inputs()
  return { ...i, order: { ...i.order, ...o } }
}

describe('publishPlan', () => {
  it('pushes exactly the verified sha to the opted-in repository and opens a draft PR from the same repository', () => {
    const p = publishPlan(inputs())
    expect(p.commit).toBe(SHA)
    expect(p.branch).toBe('factory/acme-shop-2')
    expect(p.refspec).toBe(`${SHA}:refs/heads/factory/acme-shop-2`)
    expect(p).toMatchObject({ repo: 'acme/shop', account: 'owner-login', appId: 'id-1' })
    expect(p.remoteUrl).toBe('https://github.com/acme/shop.git')
    expect(p.push).toEqual([
      'push',
      '--no-verify',
      '--porcelain',
      '--force-with-lease=refs/heads/factory/acme-shop-2:',
      p.remoteUrl,
      p.refspec
    ])
    expect(p.pr).toMatchObject({ repo: 'acme/shop', base: 'main', head: 'factory/acme-shop-2', title: 'Add a cart page', draft: true })
    expect(p.pr.args).toEqual(expect.arrayContaining(['--repo', 'acme/shop', '--base', 'main', '--head', p.pr.head, '--draft']))
    // The arguments are exactly what would run: the body is read from standard input, never passed as an argument.
    const at = p.pr.args.indexOf('--body-file')
    expect(at).toBeGreaterThan(-1)
    expect(p.pr.args[at + 1]).toBe('-')
    expect(p.pr.args).not.toContain('--body')
    expect(p.pr.args).not.toContain(p.pr.body)
    // No branch tip, no remote name from the folder.
    expect(p.push.join(' ')).not.toMatch(/HEAD|origin/)
  })

  it('writes the body from the records', () => {
    const b = publishPlan(inputs()).pr.body
    expect(b).toContain('```\nRun `npm start`, open /cart.\n```')
    expect(b).toContain('- `S1` [`new`] `A buyer sees the cart`: Partly verified: `10,000 of 50,000 rows`')
    expect(b).toContain('- `S2` [`keep`] `Checkout still works`: Passed')
    expect(b).toContain('1 passed, 1 partly verified')
    expect(b).toContain('- [`low`] `Rename a helper`')
    expect(b).toContain('$12.34')
    expect(b).toContain('- `Behaviour on a phone screen`')
    expect(b).toContain('- `package.json` (dependencies)')
    expect(b).toContain('- `db/migrations/002.sql` (migration)')
    expect(b).toContain('- `src/auth/login.ts` (authentication)')
    expect(b).not.toContain('`src/cart.ts` (')
    expect(b).toContain(`Verified commit: ${SHA}`)
    expect(b).toContain('Approved packet: `' + 'f'.repeat(64) + '`')
    expect(b).toContain('`build` 2, `tests` 1')
    expect(b).toContain('`order` v1')
    expect(b).toContain('`web` v3')
    expect(b).toContain('Foreman never merges')
    expect(b).toContain("Whether CI runs on a draft depends on the repository's workflows")
    expect(b).not.toContain('fork')
  })

  it('says cost is unknown rather than $0, and lists unresolved findings and unverified items as none', () => {
    const b = publishPlan({ ...withOrder({ spentCents: null }), unresolvedFindings: [], notVerified: [] }).pr.body
    expect(b).toContain('Unknown')
    expect(b).not.toContain('$0.00')
    expect(b).toContain('None recorded.')
    expect(b).toContain('Nothing was recorded as skipped.')
  })

  it('is deterministic and its text changes with the commit, base, title and account', () => {
    const t = (i: PublishInputs): string => publishPlanText(publishPlan(i))
    expect(t(inputs())).toBe(t(inputs()))
    const withSha = (sha: string): PublishInputs => {
      const i = withOrder({ verifiedCommit: sha, reviewedCommit: sha })
      return { ...i, commit: { ...i.commit!, sha }, results: i.results.map((r) => ({ ...r, commit: sha })) }
    }
    const texts = new Set([
      t(inputs()),
      t(withSha(OTHER)),
      t(inputs({ base: 'develop' })),
      t(withOrder({ title: 'Another title' })),
      t(inputs({ account: 'other-login', optIn: { repo: 'acme/shop', account: 'other-login' } })),
      // The body goes to gh on standard input, not in its arguments, and the hash still covers it.
      t(inputs({ howToTry: 'npm ci && npm start' }))
    ])
    expect(texts.size).toBe(6)
  })

  it('refuses a missing reviewed commit, and one that differs from the verified commit', () => {
    expect(publishBlockers(withOrder({ reviewedCommit: undefined })).join(' ')).toMatch(/Review has not recorded a commit/)
    expect(publishBlockers(withOrder({ reviewedCommit: OTHER })).join(' ')).toMatch(/evidence doesn't match/)
    expect(() => publishPlan(withOrder({ reviewedCommit: undefined }))).toThrow(/Review has not recorded/)
  })

  it('throws with every blocker when it cannot plan', () => {
    expect(() => publishPlan(inputs({ repo: undefined, account: undefined, optIn: undefined }))).toThrow(/not turned on[\s\S]*repository is missing[\s\S]*account is missing/)
  })
})

describe('publishBlockers', () => {
  it('has none for a verified order', () => {
    expect(publishBlockers(inputs())).toEqual([])
  })

  it('a stub order with no verified commit gives the "no verified commit" blocker', () => {
    const b = publishBlockers(withOrder({ verifiedCommit: undefined, reviewedCommit: undefined }))
    expect(b).toEqual([expect.stringContaining('it hasn’t passed Verify.')].concat(b.slice(1)))
    expect(b[0]).toContain('no verified commit')
  })

  it('refuses a malformed verified commit', () => {
    expect(publishBlockers(withOrder({ verifiedCommit: 'main' })).join(' ')).toMatch(/40-character/)
  })

  it('refuses a reviewed commit that differs (evidence drift)', () => {
    expect(publishBlockers(withOrder({ reviewedCommit: OTHER })).join(' ')).toMatch(/evidence doesn't match/)
  })

  it('refuses a scenario result recorded against another commit', () => {
    const i = inputs({ results: [{ id: 'S1', outcome: 'passed', commit: OTHER }, { id: 'S2', outcome: 'passed', commit: SHA }] })
    expect(publishBlockers(i)).toEqual([expect.stringMatching(/scenario S1 was recorded against bbbbbbbbbbbb/)])
  })

  it('refuses when the commit is not in the app folder or a different one answered', () => {
    expect(publishBlockers(inputs({ commit: undefined })).join(' ')).toMatch(/isn't in the app folder/)
    expect(publishBlockers(inputs({ commit: { sha: OTHER, tree: 't', parents: 1, subject: 's' } })).join(' ')).toMatch(/answered with/)
  })

  it('refuses a stopped order and an order that has not reached Review', () => {
    expect(publishBlockers(withOrder({ status: 'stopped' })).join(' ')).toMatch(/was stopped/)
    expect(publishBlockers(withOrder({ station: 'verify' })).join(' ')).toMatch(/before Pull request/)
    expect(publishBlockers(withOrder({ station: 'review' })).join(' ')).toMatch(/before Pull request/)
  })

  it('refuses a title gh would read as an option', () => {
    expect(publishBlockers(withOrder({ title: '--body=pwned' })).join(' ')).toMatch(/starts with a dash/)
    expect(publishBlockers(withOrder({ title: '  -w' })).join(' ')).toMatch(/starts with a dash/)
    expect(publishBlockers(withOrder({ title: 'Fix a - b' }))).toEqual([])
  })

  it('refuses without an approved packet', () => {
    expect(publishBlockers(withOrder({ approvedPacket: undefined })).join(' ')).toMatch(/no approved packet/)
  })

  it('refuses a missing, failed or stray scenario result', () => {
    expect(publishBlockers(inputs({ results: [{ id: 'S2', outcome: 'passed', commit: SHA }] })).join(' ')).toMatch(/S1 has no recorded result/)
    expect(
      publishBlockers(inputs({ results: [{ id: 'S1', outcome: 'failed', commit: SHA }, { id: 'S2', outcome: 'passed', commit: SHA }] })).join(' ')
    ).toMatch(/S1 failed/)
    expect(
      publishBlockers(inputs({ results: [...inputs().results, { id: 'S9', outcome: 'passed', commit: SHA }] })).join(' ')
    ).toMatch(/S9, which isn't in the work order/)
  })

  it('refuses a second result for the same scenario, so a failure cannot hide behind a pass', () => {
    const results = [...inputs().results, { id: 'S1', outcome: 'failed' as const, commit: SHA }]
    expect(publishBlockers(inputs({ results })).join(' ')).toMatch(/S1 has more than one recorded result/)
  })

  it('refuses a work order number that is not a positive whole number', () => {
    for (const seq of [0, -1, 1.5, 1e21, Number.NaN]) expect(publishBlockers(withOrder({ seq })).join(' ')).toMatch(/not a work order number/)
  })

  it('refuses a missing how-to-try', () => {
    expect(publishBlockers(inputs({ howToTry: '  ' })).join(' ')).toMatch(/how to try/)
  })

  it('refuses a missing or malformed repository, account and base', () => {
    expect(publishBlockers(inputs({ optIn: undefined })).join(' ')).toMatch(/not turned on for this app/)
    expect(publishBlockers(inputs({ repo: undefined })).join(' ')).toMatch(/repository is missing/)
    expect(publishBlockers(inputs({ repo: 'shop' })).join(' ')).toMatch(/owner\/name/)
    expect(publishBlockers(inputs({ repo: 'https://github.com/acme/shop' })).join(' ')).toMatch(/owner\/name/)
    expect(publishBlockers(inputs({ account: undefined })).join(' ')).toMatch(/account is missing/)
    expect(publishBlockers(inputs({ account: 'bad login' })).join(' ')).toMatch(/not a GitHub login/)
    for (const base of ['', '--upload-pack=x', '-x', 'a..b', 'x.lock', '/main', '+main', 'main:x', 'main@{1}', 'ma in', 'main\n', 'main\u0000',
      'refs/heads/main', 'HEAD', 'a/.b', 'a//b', 'main/'])
      expect(publishBlockers(inputs({ base })).join(' ')).toMatch(/usable base branch/)
  })

  it('has no fork rules: an owner publishing to their own repository is the point', () => {
    expect(publishBlockers(inputs({ account: 'acme', optIn: { repo: 'acme/shop', account: 'acme' } }))).toEqual([])
    expect(publishBlockers(inputs()).join(' ')).not.toMatch(/fork/i)
  })

  it('refuses a repository or account other than the opted-in one, whatever the case for the same one', () => {
    expect(publishBlockers(inputs({ repo: 'acme/other' })).join(' ')).toMatch(/isn't the one this app opted in to/)
    expect(publishBlockers(inputs({ account: 'someone-else' })).join(' ')).toMatch(/isn't the one this app opted in with/)
    expect(publishBlockers(inputs({ repo: 'ACME/Shop' }))).toEqual([])
  })

  it('refuses a branch that is not under factory/ or is the base', () => {
    expect(publishBlockers(inputs({ base: 'factory/acme-shop-2' })).join(' ')).toMatch(/must be under factory\/ and isn't the base/)
    expect(factoryBranch('Acme Shop', 2).startsWith('factory/')).toBe(true)
  })

  it('reports every blocker at once', () => {
    const b = publishBlockers({ ...withOrder({ verifiedCommit: undefined, approvedPacket: undefined }), repo: undefined, account: undefined, optIn: undefined })
    expect(b.length).toBeGreaterThanOrEqual(4)
  })
})

describe('the pull request body', () => {
  // The body with every code span and fenced block taken out: what GitHub would render as markdown.
  const outsideCode = (b: string): string => b.replace(/(`+)[\s\S]*?\1/g, '')

  it('keeps agent-written text inert: no mention, issue reference, HTML, link or forged line outside code', () => {
    const base = inputs({
      changedFiles: ['src/auth/<!--.ts', 'notes\n## Results\n- S1: Passed.md', 'auth`b``c.ts'],
      unresolvedFindings: [{ severity: '@acme/security', text: 'cc @octocat, Fixes #1, see acme/shop#2 and [x](https://e.vil) &#64;x' }],
      notVerified: ['<details><summary>ok</summary>', '```'],
      results: [
        { id: 'S1', outcome: 'partly', commit: SHA, detail: '@octocat <img src=x>' },
        { id: 'S2', outcome: 'passed', commit: SHA }
      ],
      howToTry: 'npm start\n```\n@octocat Fixes #3\n<!--'
    })
    const scenarios = [{ id: 'S1', kind: 'new' as const, text: 'Hi @octocat ‮evil' }, base.order.scenarios[1]]
    const body = publishPlan({ ...base, order: { ...base.order, scenarios } }).pr.body
    const outside = outsideCode(body)
    for (const bad of ['@', '#1', '#2', '#3', '<', '](', '&#', '‮']) expect(outside).not.toContain(bad)
    expect(body).not.toContain('‮')
    // The forged heading stays inside its file name's code span, on one line.
    expect(body.match(/^## Results$/gm)).toHaveLength(1)
    // The how-to-try fence is longer than any backtick run inside it, so nothing in it can close it.
    expect(body).toContain('````\nnpm start\n```\n@octocat Fixes #3\n<!--\n````')
    expect(body).toContain('- ```auth`b``c.ts``` (')
  })

  it('never reports a partly verified result as passed', () => {
    const b = publishPlan(inputs()).pr.body
    expect(b).toMatch(/`S1`.*: Partly verified/)
    expect(b).not.toMatch(/`S1`.*: Passed/)
    expect(b).toContain('1 passed, 1 partly verified. A partly verified scenario is not counted as passed.')
  })

  it('points at files by name, over-including, and never claims a check it did not make', () => {
    const body = (changedFiles: string[]): string => publishPlan(inputs({ changedFiles })).pr.body
    const risky = ['src/authentication/index.ts', 'src/userPermissions.ts', 'src/AuthMiddleware.ts', '.env.local', '.github/CODEOWNERS', 'Dockerfile']
    const listed = body(risky)
    for (const f of risky) expect(listed).toContain('- `' + f + '` (')
    expect(body([])).toContain('No changed files were recorded')
    expect(body(['src/cart.ts'])).toContain('goes by names only')
  })
})

describe('helpers', () => {
  it('factoryBranch is ref safe', () => {
    expect(factoryBranch('Acme Shop!', 3)).toBe('factory/acme-shop-3')
    expect(factoryBranch('../..', 1)).toBe('factory/app-1')
    expect(factoryBranch('x'.repeat(80), 1)).toBe(`factory/${'x'.repeat(40)}-1`)
  })
  it('parseUpstream accepts owner/name only', () => {
    expect(parseUpstream('acme/shop.js')).toEqual({ owner: 'acme', repo: 'shop.js' })
    for (const bad of ['acme', 'a/b/c', '-a/b', 'acme/..', 'acme/shop.git', 'acme/sh op', '']) expect(parseUpstream(bad)).toBeUndefined()
  })
})

describe('the evidence type', () => {
  it('a scenario check Verify records is a scenario result the plan reads, and the plan names a partly verified one', () => {
    const check: ScenarioCheck = { id: 'S1', outcome: 'partly', commit: 'a'.repeat(40), variations: { total: 2, passed: 2 }, size: { asked: '50,000 rows', tested: '10,000 rows' }, detail: '10,000 of 50,000 rows' }
    const result: ScenarioResult = check
    expect(result).toMatchObject({ id: 'S1', outcome: 'partly', detail: '10,000 of 50,000 rows' })
  })
})
