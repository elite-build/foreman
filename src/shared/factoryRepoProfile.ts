// The profile of an adopted repository, `.foreman/factory.toml` (docs/research/software-factory-adopt.md §3): its schema,
// the text its fingerprint is made from, and the detector that proposes one for a repository that has none. It is read from
// the base commit's git objects and confirmed by the owner (D44). Pure, so the dialog and main validate it the same way.
import { parse, stringify } from 'smol-toml'
import { z } from 'zod'
import { stable } from './flows'
import { matchGlob } from './factoryPaths'
import { tokenRule } from './factorySecrets'

export const REPO_PROFILE_PATH = '.foreman/factory.toml'
export const MAX_REPO_PROFILE_BYTES = 64 * 1024
/** The app-line artifact the Profile station keeps beside its proposal. */
export const REPO_GUARDS_ARTIFACT = '.factory/guards.json'

/** The protections detected from a base commit's tree, and the files they cover. */
export interface DetectedGuards {
  protected: RepoProfile['protected']
  files: string[]
}

export const detectedGuards = (profile: Pick<RepoProfile, 'protected'>, paths: readonly string[]): DetectedGuards => ({
  protected: profile.protected as RepoProfile['protected'],
  files: paths.filter((p) => protectionOf(profile, p) > 0)
})

/**
 * Never changed by any order, whatever the profile lists (§3.3). Package-manager and git settings in any folder: npm reads an
 * `.npmrc` where it runs, and `.gitattributes` can hide a file's diff from Review or change how it is checked out. Snapshots
 * anywhere, since a snapshot written ahead would answer a test.
 */
export const REPO_ALWAYS_PROTECTED: readonly string[] = [
  REPO_PROFILE_PATH,
  '.github/**',
  '.githooks/**',
  '.factory/**',
  '.gitleaks.toml',
  '.gitleaksignore',
  '**/.npmrc',
  '**/.yarnrc*',
  '**/.nvmrc',
  '**/.gitattributes',
  '.gitmodules',
  '**/__snapshots__/**',
  '**/*.snap'
]

/**
 * Files that hold a repository's own rules: its design system and guard tests, the contracts other programs depend on, its
 * policy scripts and the factory itself. A profile proposes each for every repository that tracks a file it matches, so a
 * detected profile is never weaker than the repository's guards. `never` is changed by no order; `with_approval` only by an
 * order whose packet names the file; `sensitive` is read with the strong model.
 */
const GUARDS: { never: readonly string[]; with_approval: readonly string[]; sensitive: readonly string[] } = {
  never: [
    'tests/designSystem*', 'tests/contrast*', 'tests/ui/coralBrandOnly*', 'tests/ui/componentKit*', 'tests/newComponents*',
    'tests/i18nCatalogue*', 'tests/i18n.test.ts', 'tests/contentA11y*', 'tests/repositoryPolicy*', 'tests/dependencyLicenses*',
    'tests/thirdPartyNotices*', 'scripts/test-changed.mjs', 'scripts/publication-paths.mjs', 'scripts/postinstall.mjs',
    'scripts/release.mjs', 'electron.vite.config.ts', 'src/renderer/src/ui/**', 'src/shared/phoneContract.ts',
    'src/shared/protocol.ts', 'src/shared/cliCommandsFactory*.ts', 'src/main/cli/factory*.ts'
  ],
  with_approval: [
    'src/main/db.ts', 'docs/decisions.md', 'src/main/factory*', 'src/main/factoryStations/**', 'src/main/factoryProxy/**',
    'src/shared/factory*', 'resources/factory/**', 'src/main/cli/policy.ts', 'src/main/cli/token.ts', 'src/main/secrets.ts',
    'src/main/mobile.ts'
  ],
  sensitive: [
    'src/main/factory*', 'src/main/factoryStations/**', 'src/main/factoryProxy/**', 'src/main/cli/policy.ts',
    'src/main/cli/token.ts', 'src/main/secrets.ts', 'src/main/mobile.ts', 'src/main/connect*.ts',
    'src/shared/cliCommandsFactory*.ts', 'src/main/cli/factory*.ts', 'src/preload/**', 'src/main/index.ts'
  ]
}

const covers = (globs: readonly string[], file: string): boolean => globs.some((g) => matchGlob(g, file, { ignoreCase: true }))

/** 2: no order may change it; 1: only one that names it; 0: any order may. Matched as the scope check matches. */
export function protectionOf(profile: Pick<RepoProfile, 'protected'>, file: string): 0 | 1 | 2 {
  if (covers(REPO_ALWAYS_PROTECTED, file) || covers(profile.protected.never, file)) return 2
  return covers(profile.protected.with_approval, file) ? 1 : 0
}

/**
 * The guards `profile` leaves weaker than the one detected from the same tree: each of the detected protected patterns that
 * matches a file `profile` protects less.
 */
export function unprotectedGuards(profile: Pick<RepoProfile, 'protected'>, detected: Pick<RepoProfile, 'protected'>, paths: readonly string[]): string[] {
  const weaker = paths.filter((f) => protectionOf(profile, f) < protectionOf(detected, f))
  const out = [...REPO_ALWAYS_PROTECTED, ...detected.protected.never, ...detected.protected.with_approval].filter((g) => {
    const tier = REPO_ALWAYS_PROTECTED.includes(g) || detected.protected.never.includes(g) ? 2 : 1
    return weaker.some((f) => protectionOf(detected, f) === tier && covers([g], f))
  })
  return [...new Set(out)]
}

const text = z.string().trim().min(1, 'must not be empty')
const RELATIVE = /^(?![/\\])(?![A-Za-z]:)(?!(.*[/\\])?\.\.([/\\]|$)).+$/
const glob = z.string().regex(RELATIVE, 'must be a relative path or glob, with no .. or leading /')
const minutes = z.number().int('must be a whole number').min(1, 'must be 1 or more').max(240, 'must be 240 or less')
const withFiles = text.refine((s) => s.includes('{files}'), 'must hold {files}')
const unique = (names: string[]): boolean => new Set(names).size === names.length

// The first install step must be a clean install from the lockfile with lifecycle scripts off.
const CLEAN_INSTALL = /^(npm ci|pnpm install|yarn install)\b.*(--ignore-scripts|--mode[= ]skip-build)/

const schema = z
  .object({
    version: z.literal(1),
    repo: z.object({ base: z.string().regex(/^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]+$/, 'must be a branch name') }).strict(),
    runner: z.object({ default: z.enum(['host', 'wsl', 'docker']) }).strict().optional(),
    env: z
      .record(
        z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be an environment variable name'),
        z.string().refine((v) => tokenRule(v) === undefined, 'looks like a token; the profile holds names, not secrets')
      )
      .optional(),
    install: z
      .object({
        commands: z
          .array(text)
          .min(1, 'needs at least the clean install')
          .refine((c) => !c[0] || CLEAN_INSTALL.test(c[0]), 'the first must be a clean install with scripts off, such as npm ci --ignore-scripts'),
        cache: z.array(glob).min(1, 'needs the lockfile'),
        timeout_minutes: minutes
      })
      .strict(),
    checks: z
      .array(z.object({ name: text, command: text, timeout_minutes: minutes, needs_git: z.boolean().optional(), when: z.array(glob).optional() }).strict())
      .min(1, 'needs at least one check')
      .refine((c) => unique(c.map((x) => x.name)), 'two checks share a name'),
    tests: z
      .object({
        runner: z.enum(['vitest', 'playwright', 'node-test']),
        all: text,
        all_timeout_minutes: minutes,
        affected: withFiles,
        affected_ignore: z.array(glob).optional(),
        timeout_minutes: minutes,
        files: withFiles,
        assertion_errors: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be an error name')).optional(),
        also_when: z.array(z.object({ changed: z.array(glob).min(1), run: text }).strict()).optional()
      })
      .strict(),
    acceptance: z
      .object({ mode: z.literal('in-repo'), dir: glob, withheld_dir: glob, command: withFiles, timeout_minutes: minutes, style: z.array(text), examples: z.array(glob) })
      .strict()
      .refine((a) => a.dir !== a.withheld_dir, { message: 'must differ from dir', path: ['withheld_dir'] }),
    protected: z.object({ never: z.array(glob), with_approval: z.array(glob), package_json: z.array(text) }).strict(),
    generated: z.array(z.object({ paths: z.array(glob).min(1), command: text, inputs: z.array(glob).min(1) }).strict()).optional(),
    together: z.array(z.object({ when: glob, paths: z.array(glob).min(1), why: text }).strict()).optional(),
    review: z.object({ checklist: z.array(text), sensitive: z.array(glob) }).strict().optional(),
    guides: z.object({ files: z.array(glob) }).strict().optional(),
    // `allow` holds findings' fingerprints (16 hex characters, as a refusal lists them), one finding each and never a file.
    secrets: z.object({ gitleaks: glob.optional(), allow: z.array(z.string().regex(/^[0-9a-f]{16}$/, 'must be a finding’s fingerprint, as the scan listed it, never a path')) }).strict().optional(),
    pr: z
      .object({ template: glob.optional(), title_rule: text, release_note: z.enum(['required', 'optional']), sections: z.record(z.string(), z.string()) })
      .strict()
      .optional(),
    ci: z.object({ runs_on_draft: z.boolean(), required: z.array(text) }).strict().optional(),
    docker: z.object({ image: text, network: z.array(text) }).strict().optional()
  })
  .strict()

export type RepoProfile = z.infer<typeof schema>

export type RepoProfileResult = { profile: RepoProfile; problems: [] } | { profile?: undefined; problems: string[] }

export function validateRepoProfile(raw: unknown): RepoProfileResult {
  const parsed = schema.safeParse(raw)
  if (parsed.success) return { profile: parsed.data, problems: [] }
  return { problems: parsed.error.issues.map((i) => `${i.path.length ? i.path.join('.') : 'profile'}: ${i.message}`) }
}

/** Reads the TOML text; a syntax error is a problem like any other. */
export function parseRepoProfile(source: string): RepoProfileResult {
  if (source.length > MAX_REPO_PROFILE_BYTES) return { problems: [`toml: the file is over ${MAX_REPO_PROFILE_BYTES / 1024} KB`] }
  let raw: unknown
  try {
    // smol-toml's tables have no prototype; JSON's have Object's.
    raw = JSON.parse(JSON.stringify(parse(source)))
  } catch (e) {
    return { problems: [`toml: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`] }
  }
  return validateRepoProfile(raw)
}

/** The text a profile's fingerprint is made from (main hashes it): comments, key order and line endings don't change it. */
export const repoProfileFingerprintText = (profile: RepoProfile): string => stable(profile)

export const REPO_PROFILE_HEADER = [
  '# How the Foreman software factory works on this repository.',
  "# Read from the base branch's git objects, never from a working folder. The owner confirms each change in Foreman.",
  ''
].join('\n')

export function repoProfileToml(profile: RepoProfile): string {
  return `${REPO_PROFILE_HEADER}${stringify(profile)}\n`
}

// ---- detection ----

const LOCKFILES: readonly { file: string; install: string; rebuild: string }[] = [
  { file: 'package-lock.json', install: 'npm ci --ignore-scripts --no-audit --no-fund', rebuild: 'npm rebuild' },
  { file: 'pnpm-lock.yaml', install: 'pnpm install --frozen-lockfile --ignore-scripts', rebuild: 'pnpm rebuild' },
  { file: 'yarn.lock', install: 'yarn install --frozen-lockfile --ignore-scripts', rebuild: 'npm rebuild' }
]
const GUIDES = ['AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md', 'docs/map.md']
const CATALOGUE = /^(.*\/i18n\/)[a-z]{2}(-[A-Z]{2})?\.ts$/

/** Whether the detector reads this tracked file's text; main reads just these from the base commit. */
export function detectorReads(path: string): boolean {
  return (
    path === 'package.json' ||
    path === '.github/pull_request_template.md' ||
    /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path) ||
    /^vitest\.config\.[cm]?[jt]s$/.test(path) ||
    GUIDES.includes(path)
  )
}

interface CiJob {
  name: string
  draftSkipped: boolean
  steps: { name: string; run: string[]; env: Record<string, string> }[]
}

const unquote = (s: string): string => s.trim().replace(/^(['"])(.*)\1$/, '$2')

// The parts of a workflow the detector needs, read by indentation: job names, their `if`, and each step's `run` and `env`.
function ciJobs(yaml: string): CiJob[] {
  const jobs: CiJob[] = []
  let inJobs = false
  let job: CiJob | undefined
  let step: CiJob['steps'][number] | undefined
  let block: { key: 'run' | 'env'; indent: number } | undefined
  for (const raw of yaml.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue
    const indent = raw.length - raw.trimStart().length
    let line = raw.trim()
    if (block && indent > block.indent) {
      if (block.key === 'run') step?.run.push(line)
      else {
        const kv = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line)
        if (kv && step) step.env[kv[1]] = unquote(kv[2])
      }
      continue
    }
    block = undefined
    if (indent === 0) {
      inJobs = line === 'jobs:'
      continue
    }
    if (!inJobs) continue
    if (indent === 2) {
      job = { name: line.replace(/:$/, ''), draftSkipped: false, steps: [] }
      jobs.push(job)
      step = undefined
      continue
    }
    if (!job) continue
    let keyIndent = indent
    if (line.startsWith('- ') && indent >= 4) {
      step = { name: '', run: [], env: {} }
      job.steps.push(step)
      line = line.slice(2)
      keyIndent += 2
    }
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line)
    if (!kv) continue
    const [, key, value] = kv
    if (indent === 4 && key === 'name') job.name = unquote(value)
    if (indent === 4 && key === 'if' && value.includes('pull_request.draft')) job.draftSkipped = true
    if (!step || indent < 6) continue
    if (key === 'name') step.name = unquote(value)
    if (key === 'run') {
      if (/^[|>]/.test(value)) block = { key: 'run', indent: keyIndent }
      else step.run.push(value)
    }
    if (key === 'env' && !value) block = { key: 'env', indent: keyIndent }
  }
  return jobs
}

export interface DetectedProfile {
  profile: RepoProfile
  // What each part was found in, for the owner to check: `{ key: 'checks', from: '.github/workflows/ci.yml' }`.
  found: { key: string; from: string }[]
}

/**
 * A profile proposed from the base commit: `paths` is every tracked file, `files` the text of those `detectorReads` picks.
 * It is a proposal for the owner to edit and confirm, never used as it stands.
 */
export function detectRepoProfile(paths: readonly string[], files: Readonly<Record<string, string>>, base = 'main'): DetectedProfile {
  const has = new Set(paths)
  const found: DetectedProfile['found'] = []
  const note = (key: string, from: string): void => {
    if (!found.some((f) => f.key === key && f.from === from)) found.push({ key, from })
  }
  let pkg: { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } = {}
  try {
    pkg = JSON.parse(files['package.json'] ?? '{}') as typeof pkg
  } catch {
    // A broken package.json proposes nothing from it.
  }
  const scripts = pkg.scripts ?? {}
  const deps = { ...pkg.dependencies, ...pkg.devDependencies }
  const lock = LOCKFILES.find((l) => has.has(l.file)) ?? LOCKFILES[0]
  note('install', lock.file)

  const workflows = Object.keys(files).filter((p) => p.startsWith('.github/workflows/')).sort()
  // The workflow that runs on pull requests is the repository's judge of a change.
  const ciFile = workflows.find((p) => /^\s*pull_request:?/m.test(files[p])) ?? workflows[0]
  const jobs = ciFile ? ciJobs(files[ciFile]) : []
  const steps = jobs.flatMap((j) => j.steps)
  const runs = steps.flatMap((s) => s.run.map((command) => ({ command, step: s })))

  const installs = [lock.install]
  for (const { command } of runs) if (command.startsWith(`${lock.rebuild} `) && !installs.includes(command)) installs.push(command)

  type Check = RepoProfile['checks'][number]
  const checks: Check[] = []
  const add = (check: Check): void => {
    if (!checks.some((c) => c.command === check.command)) checks.push(check)
  }
  for (const { command, step } of runs) {
    const script = /^(?:npm run|pnpm run|pnpm|yarn) ([\w:.-]+)$/.exec(command)?.[1]
    if (script && scripts[script] && script !== 'test') add({ name: script, command, timeout_minutes: 10 })
    // A policy script CI gives the base commit: it compares two commits, so it needs a repository of its own.
    const based = /^node (scripts\/\S+) "?\$(?:\{)?BASE_SHA\}?"?$/.exec(command)
    if (based) add({ name: (step.name || based[1]).toLowerCase(), command: `node ${based[1]} {base}`, needs_git: true, timeout_minutes: 2 })
  }
  if (checks.length) note('checks', ciFile as string)
  else {
    for (const script of ['typecheck', 'lint', 'build']) {
      if (scripts[script]) add({ name: script, command: `npm run ${script}`, timeout_minutes: 10 })
    }
    note('checks', 'package.json')
  }
  // Cheapest first: types, lint and the other checks, the build, then what needs git.
  const rank = (c: Check): number => (c.needs_git ? 4 : c.name === 'typecheck' ? 0 : c.name === 'build' ? 3 : 1)
  checks.sort((a, b) => rank(a) - rank(b))
  if (!checks.length) add({ name: 'test', command: 'npm test', timeout_minutes: 30 })

  const vitestConfig = Object.keys(files).find((p) => p.startsWith('vitest.config.'))
  const config = vitestConfig ? files[vitestConfig] : ''
  const testRoot = /include:\s*\[\s*['"]([\w.-]+)\//.exec(config)?.[1] ?? (paths.some((p) => p.startsWith('test/')) ? 'test' : 'tests')
  if (vitestConfig) note('tests', vitestConfig)
  const vitest = !!deps.vitest || !!vitestConfig
  const runner = vitest ? 'vitest' : deps['@playwright/test'] ? 'playwright' : 'node-test'
  const bin = runner === 'vitest' ? 'npx vitest' : runner === 'playwright' ? 'npx playwright test' : 'node --test'
  const testing = !!deps['@testing-library/react'] || !!deps['@testing-library/dom']
  const tests: RepoProfile['tests'] = {
    runner,
    all: runner === 'vitest' ? 'npx vitest run --reporter=json --maxWorkers=4' : (scripts.test ? 'npm test' : bin),
    all_timeout_minutes: 45,
    affected: runner === 'vitest' ? 'npx vitest related --run --passWithNoTests --reporter=json --maxWorkers=4 {files}' : `${bin} {files}`,
    timeout_minutes: 15,
    files: runner === 'vitest' ? 'npx vitest run --reporter=json --maxWorkers=1 {files}' : `${bin} {files}`,
    ...(testing ? { assertion_errors: ['TestingLibraryElementError'] } : {})
  }

  const catalogues = paths.filter((p) => CATALOGUE.test(p)).sort()
  const en = catalogues.find((p) => p.endsWith('/en.ts'))
  if (catalogues.length >= 3) tests.affected_ignore = catalogues
  const checkUi = scripts['check:ui']
  if (checkUi) {
    const changed = [...(paths.some((p) => p.startsWith('src/renderer/')) ? ['src/renderer/**'] : []), ...(en ? [`${CATALOGUE.exec(en)?.[1]}**`] : [])]
    if (changed.length) tests.also_when = [{ changed, run: 'npm run check:ui' }]
  }

  const env: Record<string, string> = { CI: '1' }
  for (const s of steps) {
    for (const name of Object.keys(s.env)) {
      if (name.endsWith('_DATA_DIR')) {
        env[name] = `{scratch}/${name.replace(/_DATA_DIR$/, '').toLowerCase()}-data`
        note('env', ciFile as string)
      }
    }
  }
  const native = installs.length > 1

  const tracked = (p: string): string[] => (has.has(p) ? [p] : [])
  const prefixed = (prefix: string, pattern: string): string[] => (paths.some((p) => p.startsWith(prefix)) ? [pattern] : [])
  const setupFiles = [...config.matchAll(/(?:setupFiles|globalSetup):\s*\[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1].replace(/^\.\//, '')))
  const guarded = (globs: readonly string[]): string[] => globs.filter((g) => paths.some((p) => covers([g], p)))
  // The test files and scripts a proposed check runs by name are what judges a change, so no order edits them.
  const judges = checks.flatMap((c) => {
    const script = /^(?:npm run|pnpm run|pnpm|yarn) ([\w:.-]+)$/.exec(c.command)?.[1]
    return (scripts[script ?? '']?.split(/\s+/) ?? []).map((w) => w.replace(/^\.\//, '')).filter((w) => has.has(w) && /^(tests?|scripts)\//.test(w))
  })
  const never = [
    ...new Set([
      ...REPO_ALWAYS_PROTECTED.filter((p) => p !== '.factory/**'),
      ...prefixed('.claude/', '.claude/**'),
      ...tracked('AGENTS.md'),
      ...tracked('CLAUDE.md'),
      ...tracked(lock.file),
      ...(paths.some((p) => /^tsconfig[^/]*\.json$/.test(p)) ? ['tsconfig*.json'] : []),
      ...(vitestConfig ? [vitestConfig] : []),
      ...setupFiles,
      ...prefixed('scripts/check-', 'scripts/check-*'),
      ...tracked('CHANGELOG.md'),
      ...tracked('LICENSE'),
      ...prefixed('build/', 'build/**'),
      'mocks/**',
      'mockups/**',
      '**/mock*.html',
      ...guarded(GUARDS.never)
    ])
  ]
  never.push(...judges.filter((f) => !covers(never, f)))

  const guides = GUIDES.filter((g) => has.has(g) && !(g === 'CLAUDE.md' && /^\s*@AGENTS\.md\s*$/.test(files[g] ?? '')))
  for (const g of guides) note('guides', g)

  const generated: NonNullable<RepoProfile['generated']> = []
  for (const [name, command] of Object.entries(scripts)) {
    const doc = /^docs:(\w+)$/.exec(name)?.[1]
    if (doc && has.has(`docs/${doc}.md`)) {
      generated.push({ paths: [`docs/${doc}.md`], command: `npm run ${name}`, inputs: [/scripts\/\S+/.exec(command)?.[0] ?? 'package.json', 'src/**'] })
      note('generated', 'package.json')
    }
  }

  const template = '.github/pull_request_template.md'
  let pr: RepoProfile['pr']
  if (has.has(template)) {
    const headings = [...(files[template] ?? '').matchAll(/^## (.+?)\s*$/gm)].map((m) => m[1])
    const fills: Record<string, string> = { Why: 'spec.why', 'What changed': 'diff.files', UI: 'ui', Verification: 'verify', Compatibility: 'compat', 'Release note': 'spec.releaseNote' }
    pr = {
      template,
      title_rule: 'The outcome, in plain words, sentence case, no prefix and no trailing period, under about 80 characters.',
      release_note: headings.includes('Release note') ? 'required' : 'optional',
      sections: { summary: 'spec.summary', ...Object.fromEntries(headings.filter((h) => fills[h]).map((h) => [h, fills[h]])) }
    }
    note('pr', template)
  }

  // A matrix job's name has a placeholder, so it can't be a required check's name.
  const required = jobs.map((j) => j.name).filter((n) => !n.includes('${{'))
  if (jobs.length) note('ci', ciFile as string)
  if (has.has('.gitleaks.toml')) note('secrets', '.gitleaks.toml')

  return {
    profile: {
      version: 1,
      repo: { base },
      runner: { default: native ? 'host' : 'docker' },
      env,
      install: { commands: installs, cache: [lock.file], timeout_minutes: 15 },
      checks,
      tests,
      acceptance: {
        mode: 'in-repo',
        dir: `${testRoot}/factory`,
        withheld_dir: `${testRoot}/factory-withheld`,
        command: runner === 'vitest' ? 'npx vitest run --reporter=json --maxWorkers=2 {files}' : `${bin} {files}`,
        timeout_minutes: 10,
        style: [
          ...(testing ? ['A renderer test uses Testing Library and asserts by role and accessible name, with expect, so a missing control fails as an assertion.'] : []),
          'Import only modules that exist on the base branch.'
        ],
        examples: []
      },
      protected: {
        never,
        with_approval: [...guarded(GUARDS.with_approval), `${testRoot}/**`],
        package_json: ['scripts', 'engines', 'overrides', 'build', 'version', 'type', 'main']
      },
      ...(generated.length ? { generated } : {}),
      ...(en ? { together: [{ when: en, paths: catalogues, why: 'A key added to en.ts goes into every locale with its parameters and plural forms.' }] } : {}),
      review: { checklist: [], sensitive: guarded(GUARDS.sensitive) },
      guides: { files: guides },
      secrets: { ...(has.has('.gitleaks.toml') ? { gitleaks: '.gitleaks.toml' } : {}), allow: [] },
      ...(pr ? { pr } : {}),
      ...(jobs.length ? { ci: { runs_on_draft: !jobs.some((j) => j.draftSkipped), required } } : {})
    },
    found
  }
}
