import { readFileSync, readdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { DockerCli } from '../src/main/cloud/dockerProvider'
import { FACTORY_CLAUDE_CODE_VERSION, FACTORY_DOCKERFILE, dockerfileArgs, ensureFactoryImage, factoryImageTag } from '../src/main/factoryImage'

const root = path.join(__dirname, '..')

// The Dockerfile's instructions without comments, joined across line continuations.
const instructions = (text: string = FACTORY_DOCKERFILE): string[] =>
  text
    .replace(/\\\n/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))

describe('the factory image’s Dockerfile (D23)', () => {
  it('installs no sudo and no gh, and says so', () => {
    const lines = instructions()
    for (const l of lines.filter((x) => /^RUN\b.*(apt-get|npm install)/.test(x))) {
      expect(l, l).not.toMatch(/\bsudo\b/)
      expect(l, l).not.toMatch(/\bgh\b|github-cli|cli\.github\.com/)
    }
    expect(FACTORY_DOCKERFILE).not.toMatch(/sudoers|NOPASSWD/)
    // The build itself fails if either turns up.
    expect(lines.find((l) => /command -v sudo/.test(l))).toMatch(/! command -v sudo && ! command -v gh/)
  })

  it('has what the probe, Playwright and Electron under xvfb need', () => {
    const apt = instructions().find((l) => /apt-get install/.test(l)) as string
    for (const pkg of ['git', 'curl', 'iproute2', 'netcat-openbsd', 'xvfb', 'xauth', 'libgtk-3-0t64', 'libnss3', 'libgbm1', 'libasound2t64']) expect(apt, pkg).toMatch(new RegExp(`\\b${pkg}\\b`))
    const node = instructions().find((l) => /nodejs\.org/.test(l)) as string
    expect(node).toMatch(/sha256sum -c/)
    // One exact Node 24 release, not the latest of the major: the tag is the file's hash, so one tag must be one build.
    expect(dockerfileArgs().NODE_VERSION).toMatch(/^24\.\d+\.\d+$/)
    expect(FACTORY_DOCKERFILE).not.toMatch(/latest-v/)
    expect(FACTORY_DOCKERFILE).toMatch(/playwright install chromium/)
    expect(FACTORY_DOCKERFILE).toMatch(/electron_config_cache=\/opt\/electron-cache/)
  })

  it('runs as uid 1000 with HOME /vercel and starts from a user that exists', () => {
    const lines = instructions()
    expect(lines).toContain('ENV HOME=/vercel')
    expect(lines).toContain('USER ubuntu')
    expect(FACTORY_DOCKERFILE).toMatch(/useradd --uid 1000/)
    expect(lines.filter((l) => /^USER\b/.test(l))).toEqual(['USER ubuntu'])
  })

  it('installs the Claude Code version Foreman bundles (the pinned Agent SDK’s)', () => {
    const sdk = JSON.parse(readFileSync(path.join(root, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'package.json'), 'utf8')) as { claudeCodeVersion: string }
    expect(sdk.claudeCodeVersion).toMatch(/^\d+\.\d+\.\d+$/)
    expect(FACTORY_CLAUDE_CODE_VERSION).toBe(sdk.claudeCodeVersion)
    expect(FACTORY_DOCKERFILE).toContain('@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}')
  })

  it('takes the Playwright and Electron versions as build arguments, exact', () => {
    const a = dockerfileArgs()
    expect(a.PLAYWRIGHT_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
    expect(a.ELECTRON_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
    expect(FACTORY_DOCKERFILE).toContain('playwright@${PLAYWRIGHT_VERSION}')
    expect(FACTORY_DOCKERFILE).toContain('electron@${ELECTRON_VERSION}')
  })

  it('installs the acceptance judge’s runner and assertion library in the image, at exact versions, apart from any candidate', () => {
    const a = dockerfileArgs()
    expect(a.VITEST_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
    // A user the app can't be: its uid is 1000 or more (the seal's floor) and not the app's own default.
    expect(Number(a.JUDGE_UID)).toBeGreaterThanOrEqual(1000)
    expect(Number(a.JUDGE_UID)).not.toBe(1000)
    const install = instructions().find((l) => /\/opt\/factory-judge/.test(l) && /npm install/.test(l)) as string
    expect(install).toBeDefined()
    expect(install).toContain('@playwright/test@${PLAYWRIGHT_VERSION}')
    expect(install).toContain('vitest@${VITEST_VERSION}')
    expect(install).toMatch(/useradd --uid \${JUDGE_UID}[^&]*factory-judge/)
    // Owned by root, and `/node_modules` leads a test file under /work to it.
    expect(install).toMatch(/chown -R root:root \/opt\/factory-judge/)
    expect(install).toContain('ln -s /opt/factory-judge/node_modules /node_modules')
    // The build proves the versions it installed, and the final check runs both binaries.
    expect(install).toMatch(/= "\${VITEST_VERSION}"/)
    expect(instructions().find((l) => /^RUN node --version/.test(l))).toMatch(/\/opt\/factory-judge\/node_modules\/\.bin\/playwright --version.*\/opt\/factory-judge\/node_modules\/\.bin\/vitest --version/)
  })

  it('matches the starters’ lockfiles, once there are starters', () => {
    const dir = path.join(root, 'resources', 'factory', 'starters')
    const starters = existsSync(dir) ? readdirSync(dir).filter((n) => existsSync(path.join(dir, n, 'package-lock.json'))) : []
    const a = dockerfileArgs()
    for (const id of starters) {
      const lock = JSON.parse(readFileSync(path.join(dir, id, 'package-lock.json'), 'utf8')) as { packages?: Record<string, { version?: string }> }
      const version = (pkg: string): string | undefined => lock.packages?.[`node_modules/${pkg}`]?.version
      for (const [pkg, arg] of [['@playwright/test', 'PLAYWRIGHT_VERSION'], ['playwright', 'PLAYWRIGHT_VERSION'], ['electron', 'ELECTRON_VERSION'], ['vitest', 'VITEST_VERSION']] as const) {
        if (version(pkg) !== undefined) expect(version(pkg), `${id}: ${pkg}`).toBe(a[arg])
      }
    }
  })
})

describe('the tag', () => {
  it('is foreman-factory-node:<12 hex of the file’s hash>, the same for CRLF, different when the file changes', () => {
    expect(factoryImageTag()).toMatch(/^foreman-factory-node:[0-9a-f]{12}$/)
    expect(factoryImageTag('FROM x\r\nRUN a\r\n'.replace(/\r\n/g, '\n'))).toBe(factoryImageTag('FROM x\nRUN a\n'))
    expect(factoryImageTag('FROM x\nRUN a\n')).not.toBe(factoryImageTag('FROM x\nRUN b\n'))
  })
})

function cliOf(have: boolean, buildCode = 0): { cli: DockerCli; calls: { args: string[]; input?: string }[] } {
  const calls: { args: string[]; input?: string }[] = []
  const cli: DockerCli = {
    async run(args, o) {
      calls.push({ args, input: typeof o?.input === 'string' ? o.input : undefined })
      if (args[0] === 'image') return { code: have ? 0 : 1, stdout: Buffer.from(have ? 'sha256:abc\n' : ''), stderr: '' }
      if (args[0] === 'build') {
        o?.onOutput?.('step 1\n')
        return { code: buildCode, stdout: Buffer.from(''), stderr: buildCode ? 'one\ntwo\nE: it failed' : '' }
      }
      return { code: 1, stdout: Buffer.from(''), stderr: 'unexpected' }
    },
    start: () => {
      throw new Error('not used')
    },
    pty: async () => {
      throw new Error('not used')
    }
  }
  return { cli, calls }
}

describe('ensureFactoryImage', () => {
  it('builds from stdin with no context when the daemon lacks the tag, and says so', async () => {
    const { cli, calls } = cliOf(false)
    const out: string[] = []
    const tag = await ensureFactoryImage(cli, (c) => out.push(c), 'daemon-a', 'FROM scratch\n')
    expect(tag).toBe(factoryImageTag('FROM scratch\n'))
    expect(calls.map((c) => c.args[0])).toEqual(['image', 'build'])
    expect(calls[1]).toEqual({ args: ['build', '--progress=plain', '-t', tag, '-'], input: 'FROM scratch\n' })
    expect(out.join('')).toMatch(/Building the factory/)
  })

  it('builds nothing when the tag is there', async () => {
    const { cli, calls } = cliOf(true)
    await ensureFactoryImage(cli, undefined, 'daemon-b', 'FROM scratch\n# b\n')
    expect(calls.map((c) => c.args[0])).toEqual(['image'])
  })

  it('shares one build between callers on the same daemon', async () => {
    const { cli, calls } = cliOf(false)
    const [a, b] = await Promise.all([ensureFactoryImage(cli, undefined, 'daemon-c', 'FROM scratch\n# c\n'), ensureFactoryImage(cli, undefined, 'daemon-c', 'FROM scratch\n# c\n')])
    expect(a).toBe(b)
    expect(calls.filter((c) => c.args[0] === 'build')).toHaveLength(1)
  })

  it('names the tag and the last lines of a failed build, and tries again next time', async () => {
    const bad = cliOf(false, 1)
    await expect(ensureFactoryImage(bad.cli, undefined, 'daemon-d', 'FROM scratch\n# d\n')).rejects.toThrow(/Couldn’t build the factory image foreman-factory-node:[0-9a-f]{12}:\none\ntwo\nE: it failed/)
    const good = cliOf(false)
    const spy = vi.spyOn(good.cli, 'run')
    await ensureFactoryImage(good.cli, undefined, 'daemon-d', 'FROM scratch\n# d\n')
    expect(spy).toHaveBeenCalledTimes(2)
  })
})
