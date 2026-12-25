import { stable } from './flows'
import { repoPrBody, type AdoptedPublish } from './factoryRepoPr'
import { ORDER_STATIONS, usdText, type Evidence, type FactoryScenario, type LineStatus, type OrderStation, type ScenarioCheck } from './factory'

// What publishing would do, to the app's own repository (D36). Pure: no git, no network, no clock. Main gathers the inputs
// from the records, the app's publishing opt-in and the app folder's one commit object; the repository and the gh account
// only ever come from the opt-in (`factory publishing on`), never from the app folder.

export type ScenarioOutcome = ScenarioCheck['outcome']
// What Verify recorded for a scenario (the evidence type, shared/factory.ts): the plan reads these four fields of it.
// `commit` is the commit the result was recorded against; for 'partly', `detail` says what was actually run, e.g.
// "10,000 of 50,000 rows".
export type ScenarioResult = Pick<ScenarioCheck, 'id' | 'outcome' | 'commit' | 'detail'>
// What Review recorded (Evidence.findings): the plan reads the severity and the text. A month-1 record may hold any
// severity word, so it is text here.
export interface PublishFinding {
  severity: string
  text: NonNullable<Evidence['findings']>[number]['text']
}

export interface PublishInputs {
  app: { name: string; id: string }
  order: {
    seq: number
    title: string
    scenarios: FactoryScenario[]
    tries: Record<string, number>
    // null when no cost was metered: the body says "unknown" rather than $0.
    spentCents: number | null
    approvedPacket?: string
    verifiedCommit?: string
    reviewedCommit?: string
    status: LineStatus
    station: OrderStation
  }
  // Read from the app folder, if the verified commit was found there.
  commit?: { sha: string; tree: string; parents: number; subject: string }
  results: ScenarioResult[]
  // Findings still open after Review.
  unresolvedFindings: PublishFinding[]
  // What Verify did not or could not check.
  notVerified: string[]
  // Paths the commit changes (against its parent), to point the reader at what matters most.
  changedFiles: string[]
  // How to run it, written by Foreman from the records (for example the setup and start commands it verified).
  howToTry?: string
  // The repository and gh account this plan is for, and the app's opt-in they must equal.
  repo?: string
  account?: string
  optIn?: { repo: string; account: string }
  base: string
  line: { name: string; version: number }
  profile: { name: string; version: number } | null
  // Set for an adopted repository: its pull request follows the repository's template and its base branch may have moved.
  adopted?: AdoptedPublish
}

export interface PublishPlan {
  order: string
  appId: string
  commit: string
  // An adopted repository: the base commit the change was verified on, and the base branch when this plan was made.
  verifiedBase?: string
  mainAt?: string
  // The opted-in repository (owner/name) and the gh account that pushes and opens the pull request.
  repo: string
  account: string
  remoteUrl: string
  branch: string
  refspec: string
  // git arguments
  // The lease is empty here (the branch must not exist yet); the publisher swaps in the sha it last pushed, if any.
  push: string[]
  // gh arguments, exactly as they would run. `body` is not among them: it goes to gh on standard input (`--body-file -`),
  // because a long body can exceed Windows' 32K command line. It is still part of the plan, so the hash covers it.
  pr: { repo: string; base: string; head: string; title: string; body: string; draft: true; args: string[] }
}

const SHA = /^[0-9a-f]{40}$/
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO = /^[A-Za-z0-9._-]{1,100}$/
const BASE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/

/** Whether the text is a GitHub login. */
export const isGithubLogin = (text: string): boolean => LOGIN.test(text)

/** 'acme/widgets' gives its two parts, or undefined when it isn't a GitHub owner and repository name. */
export function parseUpstream(text: string): { owner: string; repo: string } | undefined {
  const parts = text.split('/')
  if (parts.length !== 2) return undefined
  const [owner, repo] = parts
  if (!LOGIN.test(owner) || !REPO.test(repo) || repo === '.' || repo === '..' || repo.endsWith('.git')) return undefined
  return { owner, repo }
}

/** A branch name that is safe as a git ref and as a command argument. */
function refSafe(name: string): boolean {
  return (
    BASE.test(name) &&
    !name.includes('..') &&
    !name.includes('//') &&
    !name.endsWith('/') &&
    !name.endsWith('.') &&
    !/^refs\//i.test(name) &&
    name !== 'HEAD' &&
    !name.split('/').some((p) => p.startsWith('.') || p.endsWith('.lock'))
  )
}

/** Whether a branch name is safe as a git ref and as a command argument. */
export const isRefSafe = (name: string): boolean => refSafe(name)

/** 'factory/<slug>-<seq>', safe as a git ref. */
export function factoryBranch(appName: string, seq: number): string {
  const slug =
    appName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'app'
  return `factory/${slug}-${seq}`
}

// Control, zero-width and bidirectional characters: they can hide or reorder what a reader sees.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').replace(HIDDEN, '').trim()
const longestTicks = (s: string): number => Math.max(0, ...(s.match(/`+/g) ?? []).map((r) => r.length))
// Text an agent may have written (the spec, Review's findings, file names) goes into the body as a code span: GitHub
// renders no mention, issue reference, link, image or HTML inside one, so it can't notify anyone, close an issue or hide
// the rest of the body.
function inert(s: string): string {
  const t = oneLine(s)
  if (!t) return '(empty)'
  const fence = '`'.repeat(longestTicks(t) + 1)
  return t.startsWith('`') || t.endsWith('`') ? `${fence} ${t} ${fence}` : `${fence}${t}${fence}`
}
// The same for several lines, as a fenced block no line inside can close.
function inertBlock(s: string): string[] {
  const lines = s.trim().split(/\r\n|\r|\n/).map((l) => l.replace(HIDDEN, ''))
  const fence = '`'.repeat(Math.max(3, longestTicks(s) + 1))
  return [fence, ...lines, fence]
}
const stationIndex = (s: OrderStation): number => ORDER_STATIONS.indexOf(s)

/** Each reason a publish can't be planned, as a sentence. Empty when it can. */
export function publishBlockers(i: PublishInputs): string[] {
  const out: string[] = []
  const o = i.order
  const sha = o.verifiedCommit
  if (!Number.isSafeInteger(o.seq) || o.seq < 1) out.push(`"${o.seq}" is not a work order number.`)
  if (o.status === 'stopped') out.push(`Work order ${o.seq} was stopped, so nothing from it can be published.`)
  if (!sha) out.push('The work order has no verified commit: it hasn’t passed Verify.')
  else if (!SHA.test(sha)) out.push('The verified commit recorded for the work order is not a full 40-character commit id.')
  if (sha && stationIndex(o.station) < stationIndex('pull-request')) {
    out.push(`The work order is at ${o.station}, before Pull request: it hasn't passed Verify and Review yet.`)
  }
  if (!o.reviewedCommit) out.push('Review has not recorded a commit it passed for this work order, so nothing reviewed can be published.')
  else if (sha && o.reviewedCommit !== sha) {
    out.push(
      `The evidence doesn't match: Review looked at ${o.reviewedCommit.slice(0, 12)} but Verify recorded ${sha.slice(0, 12)}. Any difference cancels the evidence.`
    )
  }
  if (sha && SHA.test(sha)) {
    if (!i.commit) out.push(`The verified commit ${sha.slice(0, 12)} isn't in the app folder.`)
    else if (i.commit.sha !== sha) {
      out.push(`The app folder answered with ${i.commit.sha.slice(0, 12)} when asked for the verified commit ${sha.slice(0, 12)}.`)
    }
  }
  if (!o.approvedPacket) out.push('The work order has no approved packet.')

  if (!o.title.trim()) out.push('The work order has no title, so the pull request would have none.')
  else if (oneLine(o.title).startsWith('-')) out.push('The work order’s title starts with a dash, which gh would read as an option, so it can’t be the pull request’s title.')
  if (i.adopted) {
    const title = oneLine(o.title)
    if (title.length > 80) out.push('The work order’s title is over 80 characters, which the repository’s rule for pull request titles doesn’t allow.')
    if (title.endsWith('.')) out.push('The work order’s title ends with a period, which the repository’s rule for pull request titles doesn’t allow.')
    out.push(...i.adopted.blockers)
  }
  if (o.scenarios.length === 0) out.push('The work order has no scenarios to report on.')
  for (const s of o.scenarios) {
    const r = i.results.find((x) => x.id === s.id)
    if (i.results.filter((x) => x.id === s.id).length > 1) out.push(`Scenario ${s.id} has more than one recorded result.`)
    else if (!r) out.push(`Scenario ${s.id} has no recorded result.`)
    else if (r.outcome === 'failed') out.push(`Scenario ${s.id} failed.`)
    else if (r.outcome !== 'passed' && r.outcome !== 'partly') out.push(`Scenario ${s.id} has an unknown result.`)
    else if (sha && r.commit !== sha) {
      out.push(`The result for scenario ${s.id} was recorded against ${r.commit.slice(0, 12) || 'no commit'}, not the verified commit ${sha.slice(0, 12)}.`)
    }
  }
  for (const r of i.results) {
    if (!o.scenarios.some((s) => s.id === r.id)) out.push(`There is a result for scenario ${r.id}, which isn't in the work order.`)
  }
  if (!i.howToTry?.trim()) out.push('There is no record of how to try the change, so the pull request could not say.')

  if (!i.optIn) out.push('Publishing is not turned on for this app: run `foreman factory publishing on <app> --repo <owner/name> --account <login>`.')
  if (!i.repo) out.push('The repository is missing: it comes from the publishing opt-in of the app.')
  else if (!parseUpstream(i.repo)) out.push(`"${i.repo}" is not a repository in the form owner/name.`)
  if (!i.account) out.push('The gh account is missing: it comes from the publishing opt-in of the app.')
  else if (!LOGIN.test(i.account)) out.push(`"${i.account}" is not a GitHub login.`)
  if (i.optIn && i.repo && i.optIn.repo.toLowerCase() !== i.repo.toLowerCase()) out.push(`The repository ${i.repo} isn't the one this app opted in to (${i.optIn.repo}).`)
  if (i.optIn && i.account && i.optIn.account.toLowerCase() !== i.account.toLowerCase()) out.push(`The account ${i.account} isn't the one this app opted in with (${i.optIn.account}).`)
  if (Number.isSafeInteger(o.seq) && o.seq >= 1) {
    const branch = factoryBranch(i.app.name, o.seq)
    if (!branch.startsWith('factory/') || branch === i.base || !refSafe(branch)) out.push(`The branch ${branch} must be under factory/ and isn't the base.`)
  }
  if (!i.base || !refSafe(i.base)) out.push(`"${i.base}" is not a usable base branch name.`)
  return out
}

// Names only, and deliberately loose: a file that merely looks like one of these is listed (over-including is the safe side).
// It is a pointer for the reader, never a statement that the rest is safe.
const AREAS: { why: string; test: RegExp }[] = [
  { why: 'authentication', test: /auth|login|logout|signin|signup|session|oauth|saml|jwt|passw|credential|token|secret|crypt|cookie/i },
  { why: 'permissions', test: /permission|polic|acl|rbac|role|guard|access|admin|security|middleware/i },
  { why: 'data separation', test: /tenant|isolation|rls|scope|org(anization)?s?([/._-]|$)/i },
  { why: 'migration', test: /migrat|schema|(^|\/)db\/|\.sql$/i },
  {
    why: 'dependencies',
    test: /(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|requirements[^/]*\.txt|poetry\.lock|pyproject\.toml|go\.(mod|sum)|Cargo\.(toml|lock)|Gemfile(\.lock)?|\.npmrc|\.yarnrc[^/]*|\.gitmodules)$/i
  },
  {
    why: 'checks or build',
    test: /(^|\/)(\.github\/|\.foreman\/|\.githooks\/|\.husky\/|vitest\.config|jest\.config|playwright\.config|\.eslintrc|eslint\.config|tsconfig[^/]*\.json|Dockerfile|docker-compose|Makefile|\.env)/i
  }
]
function riskyFiles(paths: readonly string[]): { path: string; why: string }[] {
  const out: { path: string; why: string }[] = []
  for (const p of [...paths].sort()) {
    const why = AREAS.filter((a) => a.test.test(p)).map((a) => a.why)
    if (why.length) out.push({ path: p, why: why.join(', ') })
  }
  return out
}

function body(i: PublishInputs, sha: string): string {
  const o = i.order
  const L: string[] = []
  const partly = i.results.filter((r) => r.outcome === 'partly').length
  const passed = i.results.filter((r) => r.outcome === 'passed').length

  L.push('## How to try it', '', ...inertBlock(i.howToTry ?? ''), '')
  L.push('## Results', '')
  for (const s of o.scenarios) {
    const r = i.results.find((x) => x.id === s.id)
    const mark =
      r?.outcome === 'passed' ? 'Passed' : r?.outcome === 'partly' ? `Partly verified${r.detail ? `: ${inert(r.detail)}` : ''}` : 'Not verified'
    L.push(`- ${inert(s.id)} [${inert(s.kind)}] ${inert(s.text)}: ${mark}`)
  }
  L.push('', `${passed} passed, ${partly} partly verified. A partly verified scenario is not counted as passed.`, '')
  L.push('## Unresolved findings', '')
  if (i.unresolvedFindings.length === 0) L.push('None recorded.')
  for (const f of i.unresolvedFindings) L.push(`- [${inert(f.severity)}] ${inert(f.text)}`)
  L.push('', '## Cost', '', o.spentCents === null ? 'Unknown: no spend was metered for this work order.' : usdText(o.spentCents), '')
  L.push('## Not verified', '')
  if (i.notVerified.length === 0) L.push('Nothing was recorded as skipped.')
  for (const n of i.notVerified) L.push(`- ${inert(n)}`)
  L.push('', '## Read these yourself', '')
  const risky = riskyFiles(i.changedFiles)
  if (i.changedFiles.length === 0) {
    L.push('No changed files were recorded, so none could be pointed out: read the whole change.')
  } else if (risky.length === 0) {
    L.push(
      'No changed file is named like authentication, permissions, data separation, migrations, checks or dependencies. This goes by names only.'
    )
  } else {
    L.push(
      'These changed files are named like areas the scenarios may not cover. The list goes by names only, so read them yourself:',
      '',
      ...risky.map((f) => `- ${inert(f.path)} (${f.why})`)
    )
  }
  L.push('', '## Record', '')
  L.push(`- Verified commit: ${sha}`)
  L.push(`- Approved packet: ${inert(o.approvedPacket ?? '')}`)
  const tries = Object.keys(o.tries)
    .sort()
    .map((k) => `${inert(k)} ${o.tries[k]}`)
  L.push(`- Tries per station: ${tries.length ? tries.join(', ') : 'none recorded'}`)
  L.push(`- Line: ${inert(i.line.name)} v${i.line.version}`)
  L.push(`- Profile: ${i.profile ? `${inert(i.profile.name)} v${i.profile.version}` : 'none'}`)
  L.push(
    '',
    "Opened as a draft from the app's own repository by Foreman, with your gh account. Foreman never merges: that is yours to do.",
    "Whether CI runs on a draft depends on the repository's workflows: many skip drafts, and a `push` to this `factory/*` branch may start others. There is no CI receipt until the required checks have run on this head."
  )
  return L.join('\n')
}

/** The plan, or a throw naming every blocker. Pushes the verified commit's sha, never a branch tip. */
export function publishPlan(i: PublishInputs): PublishPlan {
  const blockers = publishBlockers(i)
  if (blockers.length) throw new Error(blockers.join(' '))
  const sha = i.order.verifiedCommit as string
  const repo = i.repo as string
  const account = i.account as string
  const branch = factoryBranch(i.app.name, i.order.seq)
  const remoteUrl = `https://github.com/${repo}.git`
  const refspec = `${sha}:refs/heads/${branch}`
  const push = ['push', '--no-verify', '--porcelain', `--force-with-lease=refs/heads/${branch}:`, remoteUrl, refspec]
  const title = oneLine(i.order.title)
  // The same repository: the head is the branch itself.
  const head = branch
  const text = i.adopted ? repoPrBody(i, i.adopted, sha) : body(i, sha)
  return {
    order: `${i.app.name}/${i.order.seq}`,
    appId: i.app.id,
    commit: sha,
    ...(i.adopted ? { verifiedBase: i.adopted.verifiedBase, mainAt: i.adopted.mainAt } : {}),
    repo,
    account,
    remoteUrl,
    branch,
    refspec,
    push,
    pr: {
      repo,
      base: i.base,
      head,
      title,
      body: text,
      draft: true,
      args: ['pr', 'create', '--repo', repo, '--base', i.base, '--head', head, '--title', title, '--body-file', '-', '--draft']
    }
  }
}

/** The plan in one canonical text; main hashes it. */
export const publishPlanText = (p: PublishPlan): string => stable(p)
