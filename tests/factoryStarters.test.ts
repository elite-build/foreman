import { describe, expect, it } from 'vitest'
import { dockerfileArgs } from '../src/main/factoryImage'
import { FORWARDER, JUDGE_UID, hasJudge, judgeCommand, judgeHarness, judgeResidual, judgeRun, judgeUser } from '../src/main/factoryJudge'
import { starterFiles, starterIds } from '../src/main/factoryStarters'
import { matchGlob } from '../src/shared/factoryPaths'
import { API_PROFILE, BUILT_IN_PROFILES, ELECTRON_PROFILE, WEB_PROFILE } from '../src/shared/factoryProfiles'

const byPath = (id: string) => new Map(starterFiles(id).map((f) => [f.path, f.text]))
const json = (id: string, path: string) => JSON.parse(byPath(id).get(path) ?? 'null') as Record<string, any>

describe('starters', () => {
  it('has a starter for every built-in profile that names one', () => {
    const named = BUILT_IN_PROFILES.map((p) => p.starter.id).filter((id): id is string => !!id)
    expect(named).toEqual(['web', 'electron', 'api'])
    for (const id of named) expect(starterIds()).toContain(id)
    expect(starterIds()).toEqual(['api', 'electron', 'web'])
  })

  it('throws for a starter that does not exist', () => {
    expect(() => starterFiles('nope')).toThrow(/no starter called nope/)
    expect(() => starterFiles('')).toThrow()
    expect(() => starterFiles('we')).toThrow()
  })

  it('renames the stylesheet of the web starter', () => {
    const paths = starterFiles('web').map((f) => f.path)
    expect(paths).toContain('src/app/globals.css')
    expect(byPath('web').get('src/app/globals.css')).toContain('tailwindcss')
  })
})

describe.each([
  ['web', WEB_PROFILE],
  ['electron', ELECTRON_PROFILE],
  ['api', API_PROFILE]
] as const)('the %s starter', (id, profile) => {
  it('lists plain relative paths, sorted, with the dotfile renamed', () => {
    const files = starterFiles(id)
    const paths = files.map((f) => f.path)
    expect(paths).toEqual([...paths].sort())
    expect(new Set(paths).size).toBe(paths.length)
    for (const f of files) {
      expect(f.path, f.path).not.toMatch(/^\/|\\|(^|\/)\.\.(\/|$)|node_modules|(^|\/)\.next(\/|$)/)
      expect(f.text.length, f.path).toBeGreaterThan(0)
    }
    expect(paths).toContain('.gitignore')
    expect(paths).not.toContain('_gitignore')
    expect(paths.filter((p) => p.endsWith('.txt'))).toEqual([])
    expect(byPath(id).get('.gitignore')).toContain('node_modules/')
  })

  it("has every script its profile's checks run", () => {
    const scripts = json(id, 'package.json').scripts as Record<string, string>
    for (const c of profile.checks) {
      const m = /^npm (?:run )?(\w+)$/.exec(c.command)
      expect(m, c.command).not.toBeNull()
      expect(scripts[m![1]!], c.command).toBeTruthy()
    }
    const real = /^npm run (\w+)$/.exec(profile.realInterface?.command ?? '')
    if (real) expect(scripts[real[1]!], profile.realInterface?.command).toBeTruthy()
  })

  it('pins every dependency to an exact version and ships a lockfile that agrees', () => {
    const pkg = json(id, 'package.json')
    const lock = json(id, 'package-lock.json')
    const all: Record<string, string> = { ...pkg.dependencies, ...pkg.devDependencies }
    expect(Object.keys(all).length).toBeGreaterThan(0)
    for (const [name, version] of Object.entries(all)) {
      expect(version, name).toMatch(/^\d+\.\d+\.\d+$/)
      expect(lock.packages[`node_modules/${name}`]?.version, name).toBe(version)
    }
    expect(lock.lockfileVersion).toBeGreaterThanOrEqual(3)
    expect(lock.packages[''].devDependencies).toEqual(pkg.devDependencies)
    expect(lock.packages[''].dependencies).toEqual(pkg.dependencies)
    for (const entry of Object.values(lock.packages) as { resolved?: string }[]) {
      if (entry.resolved) expect(entry.resolved).toMatch(/^https:\/\/registry\.npmjs\.org\//)
    }
  })

  it('installs without scripts and has no install-time hooks of its own', () => {
    expect(profile.install).toBe('npm ci --ignore-scripts --no-audit --no-fund')
    const scripts = json(id, 'package.json').scripts as Record<string, string>
    for (const name of ['preinstall', 'install', 'postinstall', 'prepare']) expect(scripts[name]).toBeUndefined()
  })

  it('has the acceptance harness, a sample and a unit test the profile points at', () => {
    const paths = new Set(starterFiles(id).map((f) => f.path))
    expect(paths.has('acceptance/sample.test.ts')).toBe(true)
    expect([...paths].some((p) => /^tests\/unit\/.+\.test\.ts$/.test(p))).toBe(true)
    expect([...paths].some((p) => /^e2e\/.+\.(spec|test)\.ts$/.test(p))).toBe(true)
    const config = /--config (\S+)/.exec(profile.acceptance?.command ?? '')?.[1]
    expect(config, profile.acceptance?.command).toBeTruthy()
    expect(paths.has(config!), config).toBe(true)
    expect(profile.acceptance?.dir).toBe('acceptance')
  })

  it('freezes every config file and acceptance file it ships', () => {
    const files = starterFiles(id).map((f) => f.path)
    const config = files.filter((f) => /(^|\/)(next|electron\.vite|vite|vitest|playwright|eslint)\.config\.[cm]?[jt]s$|(^|\/)tsconfig[^/]*\.json$|^(e2e|acceptance)\//.test(f))
    expect(config.length).toBeGreaterThan(0)
    for (const f of config) expect(profile.frozen.some((p) => matchGlob(p, f)), f).toBe(true)
  })

  it('is strict TypeScript and carries no secret', () => {
    expect(json(id, 'tsconfig.json').compilerOptions.strict).toBe(true)
    for (const f of starterFiles(id)) expect(f.text, f.path).not.toMatch(/sk-ant-|BEGIN [A-Z ]*PRIVATE KEY|ghp_/)
  })

  it('mentions no iOS', () => {
    for (const f of starterFiles(id)) expect(f.text, f.path).not.toMatch(/\bios\b|xcuitest|xcode/i)
  })
})

describe('the electron starter', () => {
  it('is an electron-vite app with a sandboxed, isolated window and a preload bridge', () => {
    const paths = new Set(starterFiles('electron').map((f) => f.path))
    for (const p of ['electron.vite.config.ts', 'src/main/index.ts', 'src/preload/index.ts', 'src/renderer/index.html', 'src/renderer/src/App.tsx', 'acceptance/harness/launch.ts']) {
      expect(paths.has(p), p).toBe(true)
    }
    const main = byPath('electron').get('src/main/index.ts') ?? ''
    expect(main).toMatch(/sandbox: true/)
    expect(main).toMatch(/contextIsolation: true/)
    expect(main).toMatch(/nodeIntegration: false/)
    expect(json('electron', 'package.json').main).toBe('out/main/index.js')
  })

  it('pins Electron and Playwright to the versions of the factory image', () => {
    const dev = json('electron', 'package.json').devDependencies
    expect(dev.electron).toBe(dockerfileArgs().ELECTRON_VERSION)
    expect(dev['@playwright/test']).toBe(dockerfileArgs().PLAYWRIGHT_VERSION)
  })

  it('puts the container flags in the harness only, never in the app', () => {
    const files = byPath('electron')
    const launch = files.get('acceptance/harness/launch.ts') ?? ''
    for (const flag of ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']) {
      expect(launch, flag).toContain(flag)
      for (const [path, text] of files) if (path.startsWith('src/')) expect(text, path).not.toContain(flag)
    }
    expect(launch).toContain('_electron')
    expect(launch).toContain('recordVideo')
  })

  it('has no packager or installer step', () => {
    expect(JSON.stringify(json('electron', 'package.json'))).not.toMatch(/electron-builder|electron-packager|electron-forge/)
    expect(Object.keys(json('electron', 'package-lock.json').packages).some((k) => /electron-(builder|packager|forge)/.test(k))).toBe(false)
  })
})

describe('the api starter', () => {
  it('serves on 127.0.0.1 and has the harness its profile runs', () => {
    const files = byPath('api')
    expect(files.get('src/server.ts')).toContain("hostname: '127.0.0.1'")
    for (const p of ['acceptance/harness/server.ts', 'acceptance/harness/vitest.config.ts', 'e2e/smoke.test.ts', 'e2e/vitest.config.ts', 'tsconfig.build.json']) expect(files.has(p), p).toBe(true)
    expect(json('api', 'package.json').scripts.e2e).toContain('e2e/vitest.config.ts')
    expect(json('api', 'package.json').scripts.build).toContain('tsconfig.build.json')
  })
})

// The acceptance judge (D37): the harness Foreman runs the scenario tests with is its own, apart from the starter's.
describe.each([
  ['web', WEB_PROFILE],
  ['electron', ELECTRON_PROFILE],
  ['api', API_PROFILE]
] as const)('the %s acceptance judge', (id, profile) => {
  const files = new Map(judgeHarness(id).map((f) => [f.path, f.text]))
  const config = /--config (\S+)/.exec(profile.acceptance?.command ?? '')?.[1] as string

  it('has the config the profile’s acceptance command names, below acceptance/harness/', () => {
    expect(hasJudge(id)).toBe(true)
    expect(config).toMatch(/^acceptance\/harness\//)
    expect(files.has(config)).toBe(true)
    for (const p of files.keys()) expect(p.startsWith('acceptance/harness/'), p).toBe(true)
  })

  it('runs the image’s runner by absolute path, and the profile’s command still names it', () => {
    const cmd = judgeCommand(profile.acceptance?.command ?? '')
    expect(cmd.startsWith('/opt/factory-judge/node_modules/.bin/')).toBe(true)
    expect(cmd.slice(cmd.indexOf(' '))).toBe((profile.acceptance?.command ?? '').slice((profile.acceptance?.command ?? '').indexOf('npx ') + 'npx '.length + (cmd.includes('playwright') ? 'playwright'.length : 'vitest'.length)))
    expect(cmd).not.toMatch(/\bnpx\b/)
  })

  it('starts nothing and launches no app: the app is another container, reached by address', () => {
    for (const [name, text] of files) {
      expect(text, name).not.toMatch(/webServer|_electron|electron\.launch|child_process|spawn\(|execFile/)
      expect(text, name).not.toMatch(/process\.stdout\.write|console\.log/)
      // Nothing is written below /work, which is read-only: output goes to /tmp.
      for (const m of text.matchAll(/(?:outputDir|cacheDir):\s*'([^']*)'/g)) expect(m[1], name).toMatch(/^\/tmp\//)
    }
    // Every file the judge writes lists nothing of the candidate's: no import from the app's own tree or its packages beyond the runner.
    for (const [name, text] of files) for (const m of text.matchAll(/from '([^']+)'/g)) expect(m[1], name).toMatch(/^(@playwright\/test|vitest\/config|node:[a-z/]+|\.\/[a-z]+)$/)
  })

  it('says how the judge reaches the app: BASE_URL, or the address and DevTools port for Electron', () => {
    const run = judgeRun(id, '/judge', profile.display)
    if (id === 'electron') {
      expect(Object.keys(run.env).sort()).toEqual(['FACTORY_APP_CDP_PORT', 'FACTORY_APP_HOST'])
      expect(run.app.command).toContain('--remote-debugging-port=9222')
      expect(run.app.display).toBe(true)
    } else {
      expect(run.env.BASE_URL).toMatch(/^http:\/\/\{host\}:\d+$/)
      expect(run.app.display).toBe(false)
    }
    // The app listens on loopback and the forwarder puts it on the address the judge reaches.
    expect(run.app.command).toContain('"$FACTORY_FORWARD"')
    expect(run.app.env.FACTORY_FORWARD).toBe(FORWARDER)
    expect(FORWARDER).not.toMatch(/[\r\n]/)
  })
})

describe('the acceptance judge', () => {
  it('has one for every built-in profile, and says what it does not cover', () => {
    for (const p of BUILT_IN_PROFILES) expect(hasJudge(p.name), p.name).toBe(true)
    expect(judgeResidual('web').join(' ')).toMatch(/Chromium/)
    expect(judgeResidual('electron').join(' ')).toMatch(/Chromium/)
    expect(judgeResidual('electron').join(' ')).toMatch(/main-process/)
    // The DevTools endpoint the judge attaches to is served by the app's own container, so a verdict there can be forged: said, not hidden.
    expect(judgeResidual('electron').join(' ')).toMatch(/DevTools connection the app itself serves/)
    expect(judgeResidual('web').join(' ')).not.toMatch(/DevTools connection/)
    expect(judgeResidual('api')).toEqual([])
  })

  it('refuses a profile it has no harness for, and runs any other acceptance command as it is', () => {
    expect(() => judgeHarness('nope')).toThrow(/no acceptance judge/)
    expect(() => judgeRun('nope', '/judge', false)).toThrow(/no acceptance judge/)
    expect(judgeCommand('ACCEPT')).toBe('ACCEPT')
  })

  it('keeps the judge uid the image names, and never the app’s', () => {
    expect(JUDGE_UID).toBe(Number(dockerfileArgs().JUDGE_UID))
    expect(judgeUser('1000:1000')).toBe(`${JUDGE_UID}:${JUDGE_UID}`)
    expect(() => judgeUser(`${JUDGE_UID}:100`)).toThrow()
  })

  it('leaves the starters’ own harness for the app’s e2e checks, untouched by the judge', () => {
    for (const [id, p] of [['web', WEB_PROFILE], ['electron', ELECTRON_PROFILE], ['api', API_PROFILE]] as const) {
      const config = /--config (\S+)/.exec(p.acceptance?.command ?? '')?.[1] as string
      expect(byPath(id).has(config), `${id}: ${config}`).toBe(true)
    }
  })
})
