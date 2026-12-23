// The web starter's checks in the real factory image (docs/research/software-factory-impl-2.md §3.5 and §3.6): the starter is
// written to a folder and the profile's install and checks run in a container of foreman-factory-node, as the Setup station
// runs them. Opt-in, so `npm test` never starts containers or downloads packages: set FOREMAN_DOCKER_TESTS=1
// (PowerShell: $env:FOREMAN_DOCKER_TESTS='1'; npx vitest run tests/factoryStarter.integration.test.ts). Skipped when `docker
// version` doesn't answer. The first run builds the image (minutes). The container here sits on Docker's default network, not the
// factory's proxy: this checks the starter and the image, not the sealing, which the doctor's own test covers.
// It removes its containers; the image is kept, as the doctor keeps it.
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { dockerBinary, dockerCli } from '../src/main/cloud/dockerProvider'
import { ensureFactoryImage } from '../src/main/factoryImage'
import { starterFiles } from '../src/main/factoryStarters'
import { WEB_PROFILE } from '../src/shared/factoryProfiles'
import { tempDir } from './helpers'

function daemonUp(): boolean {
  const bin = dockerBinary()
  if (!bin) return false
  try {
    execFileSync(bin, ['version', '--format', '{{.Server.Version}}'], { stdio: 'pipe', timeout: 30_000, windowsHide: true })
    return true
  } catch {
    return false
  }
}

const skip = process.env.FOREMAN_DOCKER_TESTS !== '1' ? 'set FOREMAN_DOCKER_TESTS=1' : daemonUp() ? false : 'docker version didn’t answer: start Docker Desktop'
const NAME_PREFIX = 'foreman-factory-starter-it'
const docker = (args: string[]): string => execFileSync(dockerBinary() as string, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 }).trim()

describe.skipIf(skip)('the web starter in the factory image', () => {
  afterAll(() => {
    for (const name of docker(['ps', '-a', '--filter', `name=${NAME_PREFIX}`, '--format', '{{.Names}}']).split(/\r?\n/).filter(Boolean)) docker(['rm', '-f', name])
  })

  it('installs and passes every check', async () => {
    const image = await ensureFactoryImage(dockerCli, (chunk) => process.stderr.write(chunk))
    const folder = await tempDir('factory-starter-')
    try {
      for (const f of starterFiles('web')) {
        const p = path.join(folder, ...f.path.split('/'))
        await mkdir(path.dirname(p), { recursive: true })
        await writeFile(p, f.text)
      }
      const uid = process.platform === 'win32' ? '1000:1000' : `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`
      const steps = [{ name: 'install', command: WEB_PROFILE.install as string }, ...WEB_PROFILE.checks]
      let n = 0
      for (const step of steps) {
        const name = `${NAME_PREFIX}-${Date.now().toString(36)}-${n++}`
        const env = Object.entries(WEB_PROFILE.env).flatMap(([k, v]) => ['-e', `${k}=${v}`])
        const args = ['run', '--rm', '--name', name, '--pull', 'never', '--user', uid, '--cap-drop=ALL', '--security-opt', 'no-new-privileges', '-e', 'HOME=/tmp', ...env, '-v', `${folder}:/work`, '-w', '/work', image, 'sh', '-c', step.command]
        const out = await new Promise<{ code: number | null; log: string }>((resolve) => {
          const child = spawn(dockerBinary() as string, args, { windowsHide: true })
          let log = ''
          child.stdout.on('data', (c: Buffer) => (log += c.toString()))
          child.stderr.on('data', (c: Buffer) => (log += c.toString()))
          child.on('close', (code) => resolve({ code, log }))
        })
        expect(out.code, `${step.name}:\n${out.log.slice(-4000)}`).toBe(0)
      }
    } finally {
      await rm(folder, { recursive: true, force: true }).catch(() => undefined)
    }
  }, 30 * 60_000)
})
