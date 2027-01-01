import { symlinkSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { DockerChild, DockerCli } from '../src/main/cloud/dockerProvider'
import type { FactoryEgress, ProxyHandle } from '../src/main/factoryEgress'
import { PROXY_KEY_PLACEHOLDER, PROXY_TOKEN_PLACEHOLDER, WORK_PROXY_ENV, sealProblems, workProxyEnv } from '../src/main/factorySandbox'
import { createBox } from '../src/main/factoryStations/box'
import type { BoxRun, StationDeps } from '../src/main/factoryStations/kit'
import type { FactoryApp, FactoryOrder } from '../src/shared/factory'
import { tempDir } from './helpers'

const APP_ID = 'a1b2c3d4-0000-0000-0000-000000000000'
const IMAGE_ID = 'sha256:' + 'ab'.repeat(32)

interface Rig {
  deps: StationDeps
  calls: string[][]
  runs: string[][]
  events: string[]
  stdin(): string
  /** Ends the running container's output and exits it. */
  finish(code: number, out?: string, err?: string): void
  egress: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }
}

function rig(over: { mode?: 'subscription' | 'api'; pass?: boolean; stopFails?: boolean; startFails?: boolean } = {}): Rig {
  const calls: string[][] = []
  const runs: string[][] = []
  const events: string[] = []
  let text = ''
  let exit: (n: number) => void = () => undefined
  let stdout = new PassThrough()
  let stderr = new PassThrough()
  const cli: DockerCli = {
    async run(args) {
      calls.push(args)
      events.push(`run ${args[0]}`)
      const out = (s: string, code = 0) => ({ code, stdout: Buffer.from(s), stderr: '' })
      if (args[0] === 'network' && args[1] === 'inspect') return out('true\n')
      if (args[0] === 'logs') return out('the app says hi\n')
      return out('')
    },
    start(args): DockerChild {
      calls.push(args)
      runs.push(args)
      events.push('start')
      stdout = new PassThrough()
      stderr = new PassThrough()
      text = ''
      const exited = new Promise<number>((r) => (exit = r))
      const stdin = new Writable({
        write(chunk, _e, cb) {
          text += chunk.toString('utf8')
          cb()
        }
      })
      return {
        stdin,
        stdout,
        stderr,
        exited,
        kill: () => {
          events.push('child.kill')
          stdout.end()
          stderr.end()
          exit(137)
        }
      }
    },
    pty: async () => {
      throw new Error('not used')
    }
  }
  const handle: ProxyHandle = { name: 'foreman-factory-proxy-a1b2c3d4-abc', runId: 'r-0123456789ab', env: { ...WORK_PROXY_ENV } }
  const egress = {
    start: vi.fn(async () => {
      events.push('egress.start')
      if (over.startFails) throw new Error('no proxy today')
      return handle
    }),
    stop: vi.fn(async () => {
      events.push('egress.stop')
      if (over.stopFails) throw new Error('settle failed')
    })
  }
  const secrets = { appSecret: () => JSON.stringify({ key: 'k', monthlyCapCents: 0, setAt: '2026-01-01T00:00:00.000Z', mode: over.mode ?? 'subscription' }) }
  const deps = {
    cli,
    egress: egress as unknown as FactoryEgress,
    sandbox: { pass: () => (over.pass === false ? null : { daemonId: 'd', imageId: IMAGE_ID, at: 'now' }) },
    secrets,
    dataDir: '/data',
    demo: () => false,
    db: () => {
      throw new Error('not used')
    }
  } as unknown as StationDeps
  return {
    deps,
    calls,
    runs,
    events,
    stdin: () => text,
    finish(code, out = '', err = '') {
      if (out) stdout.write(out)
      if (err) stderr.write(err)
      stdout.end()
      stderr.end()
      exit(code)
    },
    egress
  }
}

async function boxRun(over: Partial<BoxRun> = {}): Promise<BoxRun> {
  const folder = await tempDir('factory-box-')
  const app = { id: APP_ID, name: 'acme', folder, target: 'web', profile: null } as unknown as FactoryApp
  return { app, station: 'build', command: ['npm', 'test'], proxy: 'model', timeoutMs: 60_000, signal: new AbortController().signal, ...over }
}

const flag = (a: string[], f: string): string[] => a.flatMap((x, i) => (x === f ? [a[i + 1]] : []))
const envOf = (a: string[]): Record<string, string> => Object.fromEntries(flag(a, '-e').map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]))
const started = async (r: Rig): Promise<void> => {
  await vi.waitFor(() => expect(r.runs.length).toBeGreaterThan(0))
}

describe('the box runner', () => {
  it('runs `docker run --rm -i` in order: network, proxy, run, stdin, output, proxy stopped', async () => {
    const r = rig()
    const run = await boxRun({ stdin: 'the prompt', order: { id: 'o-1' } as FactoryOrder })
    const p = createBox(r.deps).run(run)
    await started(r)
    r.finish(0, 'out text', 'err text')
    expect(await p).toEqual({ code: 0, stdout: 'out text', stderr: 'err text', timedOut: false, aborted: false })

    expect(r.events).toEqual(['run network', 'egress.start', 'start', 'run rm', 'egress.stop'])
    expect(r.calls[0]).toEqual(['network', 'inspect', '--format', '{{.Internal}}', 'foreman-factory-a1b2c3d4'])
    expect(r.egress.start).toHaveBeenCalledWith({ appId: APP_ID, orderId: 'o-1' }, { credential: true })
    expect(r.stdin()).toBe('the prompt')

    const a = r.runs[0]
    expect(a.slice(0, 3)).toEqual(['run', '--rm', '-i'])
    // the image by the ID the doctor tested, then the command
    expect(a.slice(a.indexOf(IMAGE_ID))).toEqual([IMAGE_ID, 'npm', 'test'])
    expect(flag(a, '--network')).toEqual(['foreman-factory-a1b2c3d4'])
    expect(flag(a, '--label')).toEqual(expect.arrayContaining(['foreman.factory.app=' + APP_ID, 'foreman.factory.order=o-1', 'foreman.factory.role=work', 'foreman.factory.station=build']))
    expect(sealProblems(a.slice(0, a.indexOf(IMAGE_ID) + 1))).toEqual([])
  })

  it('mounts only the app folder, never a git directory: the app’s history is outside the folder and out of the box', async () => {
    const r = rig()
    const p = createBox(r.deps).run(await boxRun())
    await started(r)
    r.finish(0, 'ok')
    expect((await p).stdout).toBe('ok')
    expect(flag(r.runs[0], '--mount')).toHaveLength(1)
    expect(r.runs[0].join('\n')).not.toMatch(/\.git|\/factory\/git/)
  })

  it('refuses, before any container or proxy, an app folder that holds a .git in any case, under its short name, or a link', async () => {
    const things: [string, (at: string) => Promise<void>][] = [
      ['.git', (at) => mkdir(at)],
      ['.GIT', (at) => mkdir(at)],
      ['.Git', (at) => writeFile(at, 'gitdir: //attacker/share/x\n')],
      ['GIT~1', (at) => mkdir(at)],
      ['sub/.git', async (at) => (await mkdir(path.dirname(at)), await writeFile(at, 'gitdir: x\n'))]
    ]
    for (const [name, make] of things) {
      const r = rig()
      const run = await boxRun()
      await make(path.join(run.app.folder, name))
      await expect(createBox(r.deps).run(run)).rejects.toThrow(/holds a \.git/)
      expect(r.calls).toEqual([])
      expect(r.egress.start).not.toHaveBeenCalled()
    }
    const r = rig()
    const run = await boxRun()
    symlinkSync(await tempDir('factory-box-target-'), path.join(run.app.folder, 'share'), process.platform === 'win32' ? 'junction' : undefined)
    await expect(createBox(r.deps).run(run)).rejects.toThrow(/holds a link \(share\)/)
    expect(r.calls).toEqual([])
  })

  it('does not check a folder Foreman made (a scratch copy or an export), which may hold what an install makes', async () => {
    const r = rig()
    const scratch = await tempDir('factory-box-scratch-')
    await mkdir(path.join(scratch, 'node_modules', '.bin'), { recursive: true })
    symlinkSync(path.join(scratch, 'node_modules'), path.join(scratch, 'node_modules', '.bin', 'self'), process.platform === 'win32' ? 'junction' : undefined)
    const p = createBox(r.deps).run(await boxRun({ folder: scratch }))
    await started(r)
    r.finish(0, 'ok')
    expect((await p).stdout).toBe('ok')
  })

  it('puts xvfb-run -a in front of the command when the station wants a display', async () => {
    const r = rig()
    const p = createBox(r.deps).run(await boxRun({ display: true, command: ['npx', 'playwright', 'test'] }))
    await started(r)
    r.finish(0)
    await p
    const a = r.runs[0]
    expect(a.slice(a.indexOf(IMAGE_ID))).toEqual([IMAGE_ID, 'xvfb-run', '-a', 'npx', 'playwright', 'test'])
  })

  it('mounts the folder read-only when asked, and another folder when given one', async () => {
    const r = rig()
    const other = await tempDir('factory-box-other-')
    const p = createBox(r.deps).run(await boxRun({ readOnly: true, folder: other }))
    await started(r)
    r.finish(0)
    await p
    const mount = flag(r.runs[0], '--mount')[0]
    expect(mount).toMatch(/,target=\/work,readonly$/)
    expect(mount).toContain(other.replace(/\\/g, '/').split('/').pop() as string)
  })

  it('gives subscription mode the gateway placeholder and no API key, and API mode the placeholder key', async () => {
    for (const [mode, present, absent] of [
      ['subscription', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'],
      ['api', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']
    ] as const) {
      const r = rig({ mode })
      const p = createBox(r.deps).run(await boxRun({ env: { CI: '1' } }))
      await started(r)
      r.finish(0)
      await p
      const env = envOf(r.runs[0])
      expect(env).toMatchObject({ ...workProxyEnv(mode), CI: '1', HOME: '/vercel' })
      expect(env[present]).toBe(mode === 'api' ? PROXY_KEY_PLACEHOLDER : PROXY_TOKEN_PLACEHOLDER)
      expect(env[absent]).toBeUndefined()
    }
  })

  it('a package-registry run holds no model credential: no proxy credential, only the proxy’s address', async () => {
    const r = rig()
    const p = createBox(r.deps).run(await boxRun({ proxy: 'packages' }))
    await started(r)
    r.finish(0)
    await p
    expect(r.egress.start).toHaveBeenCalledWith(expect.anything(), { credential: false })
    const env = envOf(r.runs[0])
    expect(env.HTTPS_PROXY).toBe('http://proxy:3128')
    expect(Object.keys(env).filter((k) => /ANTHROPIC/.test(k))).toEqual([])
  })

  it('with no proxy it starts none, and the container gets no proxy variables', async () => {
    const r = rig()
    const p = createBox(r.deps).run(await boxRun({ proxy: 'none' }))
    await started(r)
    r.finish(0)
    await p
    expect(r.egress.start).not.toHaveBeenCalled()
    expect(r.egress.stop).not.toHaveBeenCalled()
    expect(Object.keys(envOf(r.runs[0])).filter((k) => /proxy|anthropic/i.test(k))).toEqual([])
    expect(envOf(r.runs[0])).toHaveProperty('HOME')
  })

  it('a station’s env can’t replace the proxy’s variables', async () => {
    const r = rig()
    const p = createBox(r.deps).run(await boxRun({ env: { HTTPS_PROXY: 'http://evil:1' } }))
    await started(r)
    r.finish(0)
    await p
    expect(envOf(r.runs[0]).HTTPS_PROXY).toBe('http://proxy:3128')
  })

  it('kills the container on timeout, reports it, removes it and stops the proxy', async () => {
    vi.useFakeTimers()
    try {
      const r = rig()
      const p = createBox(r.deps).run(await boxRun({ timeoutMs: 5_000 }))
      await vi.waitFor(() => expect(r.runs.length).toBe(1))
      await vi.advanceTimersByTimeAsync(5_000)
      const res = await p
      expect(res).toMatchObject({ code: null, timedOut: true, aborted: false })
      const name = flag(r.runs[0], '--name')[0]
      expect(r.calls).toContainEqual(['kill', name])
      expect(r.calls).toContainEqual(['rm', '-f', name])
      expect(r.egress.stop).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails the run when the container could not be removed and Docker still has it, after stopping the proxy', async () => {
    for (const stillThere of [true, false]) {
      const r = rig()
      const cli: DockerCli = {
        ...r.deps.cli,
        run: async (args, o) => {
          if (args[0] === 'rm') return (await r.deps.cli.run(args, o), { code: 1, stdout: Buffer.from(''), stderr: 'removal already in progress' })
          if (args[0] === 'container' && args[1] === 'inspect') return (await r.deps.cli.run(args, o), { code: stillThere ? 0 : 1, stdout: Buffer.from(''), stderr: '' })
          return r.deps.cli.run(args, o)
        }
      }
      const p = createBox({ ...r.deps, cli }).run(await boxRun())
      await started(r)
      r.finish(0, 'ok')
      const name = flag(r.runs[0], '--name')[0]
      // Still there: it may still be writing the folder, so the station gets an error and reads nothing more. Gone: an ordinary result.
      if (stillThere) await expect(p).rejects.toThrow(new RegExp(`work container ${name} could not be removed`))
      else await expect(p).resolves.toMatchObject({ code: 0 })
      expect(r.calls.filter((c) => c[0] === 'rm' && c[2] === name)).toHaveLength(2)
      expect(r.egress.stop).toHaveBeenCalledTimes(1)
    }
  })

  it('kills the container on abort, and starts nothing when it was aborted already', async () => {
    const r = rig()
    const ac = new AbortController()
    const p = createBox(r.deps).run(await boxRun({ signal: ac.signal }))
    await started(r)
    ac.abort()
    expect(await p).toMatchObject({ code: null, aborted: true, timedOut: false })
    expect(r.calls).toContainEqual(['kill', flag(r.runs[0], '--name')[0]])
    expect(r.egress.stop).toHaveBeenCalledTimes(1)

    const again = rig()
    expect(await createBox(again.deps).run(await boxRun({ signal: ac.signal }))).toMatchObject({ aborted: true })
    expect(again.calls).toEqual([])
    expect(again.egress.start).not.toHaveBeenCalled()
  })

  it('stops the proxy in finally when the run itself can’t start, and still reports the first error', async () => {
    const r = rig()
    const bad = await boxRun({ env: { GH_TOKEN: 'secret' } })
    await expect(createBox(r.deps).run(bad)).rejects.toThrow(/secret/)
    expect(r.egress.stop).toHaveBeenCalledTimes(1)
    expect(r.runs).toEqual([])

    const both = rig({ stopFails: true })
    await expect(createBox(both.deps).run(await boxRun({ env: { GH_TOKEN: 'secret' } }))).rejects.toThrow(/secret/)
  })

  it('throws the settle error of a run that otherwise succeeded, so the meter isn’t silently skipped', async () => {
    const r = rig({ stopFails: true })
    const p = createBox(r.deps).run(await boxRun())
    p.catch(() => undefined)
    await started(r)
    r.finish(0)
    await expect(p).rejects.toThrow('settle failed')
  })

  it('does not start a container when the proxy won’t start', async () => {
    const r = rig({ startFails: true })
    await expect(createBox(r.deps).run(await boxRun())).rejects.toThrow('no proxy today')
    expect(r.runs).toEqual([])
    expect(r.egress.stop).not.toHaveBeenCalled()
  })

  it('refuses to run before the doctor has passed', async () => {
    const r = rig({ pass: false })
    await expect(createBox(r.deps).run(await boxRun())).rejects.toThrow(/foreman factory doctor/)
    expect(r.calls).toEqual([])
  })

  it('returns the exit code, and keeps only the tail of a long output', async () => {
    const r = rig()
    const p = createBox(r.deps).run(await boxRun({ maxOutputBytes: 100 }))
    await started(r)
    r.finish(3, 'a'.repeat(500) + 'THE END', 'oops')
    const res = await p
    expect(res.code).toBe(3)
    expect(res.stdout).toMatch(/^\[earlier output dropped\]\n/)
    expect(res.stdout.endsWith('THE END')).toBe(true)
    expect(res.stdout.length).toBeLessThan(150)
    expect(res.stderr).toBe('oops')
  })
})

describe('the box runner: an acceptance run, judged apart from the app (D39)', () => {
  const judged = async (over: Partial<BoxRun> = {}): Promise<BoxRun> => {
    const judgeFolder = await tempDir('factory-box-judge-')
    return boxRun({
      station: 'verify',
      command: ['sh', '-c', '/opt/factory-judge/node_modules/.bin/vitest run'],
      proxy: 'none',
      judge: { folder: judgeFolder, app: { command: 'node server.js', port: 3200, display: false, env: { FACTORY_FORWARD: 'js' } }, env: { BASE_URL: 'http://{host}:3200' } },
      ...over
    })
  }
  const appRun = (r: Rig): string[] => r.calls.find((c) => c[0] === 'run' && c.includes('-d')) as string[]
  const mountSource = (a: string[]): string => /source=(.*),target=\/work/.exec(flag(a, '--mount')[0])?.[1] as string

  it('starts the app detached as the app user and runs the judge once as another user, on a read-only folder of its own', async () => {
    const r = rig()
    const run = await judged()
    const p = createBox(r.deps).run(run)
    await started(r)
    r.finish(0, '{"success":true}')
    const res = await p
    expect(res).toMatchObject({ code: 0, stdout: '{"success":true}', appLog: 'the app says hi\n', timedOut: false, aborted: false })

    const app = appRun(r)
    const judge = r.runs[0]
    // Two containers, one network, no proxy.
    expect(r.egress.start).not.toHaveBeenCalled()
    expect(flag(app, '--network')).toEqual(flag(judge, '--network'))
    expect(app).toContain('-d')
    expect(judge.slice(0, 3)).toEqual(['run', '--rm', '-i'])
    // Different users, both from 1000 up.
    const uids = [flag(app, '--user')[0], flag(judge, '--user')[0]].map((u) => Number(u.split(':')[0]))
    expect(uids[0]).not.toBe(uids[1])
    expect(Math.min(...uids)).toBeGreaterThanOrEqual(1000)
    // The app's folder is writable and the app's; the judge's is another folder, read-only, and the app never mounts it.
    expect(mountSource(app)).not.toBe(mountSource(judge))
    expect(flag(app, '--mount')[0]).not.toMatch(/readonly/)
    expect(flag(judge, '--mount')[0]).toMatch(/,target=\/work,readonly$/)
    // Every seal holds for both; neither shares a namespace or a volume with the other.
    for (const a of [app, judge]) {
      expect(sealProblems(a.slice(0, a.indexOf(IMAGE_ID) + 1))).toEqual([])
      for (const f of ['--pid', '--volumes-from', '-v', '--ipc=host']) expect(a).not.toContain(f)
      expect(flag(a, '--ipc')).toEqual(['private'])
    }
    // The app container is named for the judge to reach it, and told how to start; the judge gets the address, not the app's start.
    const appName = flag(app, '--name')[0]
    expect(appName).toMatch(/-app$/)
    expect(flag(judge, '--name')[0]).toBe(appName.replace(/-app$/, ''))
    expect(app.slice(app.indexOf(IMAGE_ID))).toEqual([IMAGE_ID, 'sh', '-c', 'node server.js'])
    expect(envOf(app).FACTORY_FORWARD).toBe('js')
    expect(envOf(judge).BASE_URL).toBe(`http://${appName}:3200`)
    expect(envOf(judge).FACTORY_FORWARD).toBeUndefined()
    expect(judge.slice(judge.indexOf(IMAGE_ID))).toEqual([IMAGE_ID, 'sh', '-c', '/opt/factory-judge/node_modules/.bin/vitest run'])
    // Both containers are removed afterwards.
    expect(r.calls).toContainEqual(['rm', '-f', appName])
    expect(r.calls).toContainEqual(['rm', '-f', flag(judge, '--name')[0]])
  })

  it('runs the app under a display when its profile has one, and the judge never under one', async () => {
    const r = rig()
    const run = await judged()
    run.judge!.app.display = true
    const p = createBox(r.deps).run(run)
    await started(r)
    r.finish(0)
    await p
    expect(appRun(r).slice(appRun(r).indexOf(IMAGE_ID))).toEqual([IMAGE_ID, 'xvfb-run', '-a', 'sh', '-c', 'node server.js'])
    expect(r.runs[0]).not.toContain('xvfb-run')
  })

  it('takes the verdict from the judge’s output alone: the app’s own output is only its log', async () => {
    const r = rig()
    const p = createBox(r.deps).run(await judged())
    await started(r)
    // A forged document printed by the app lands in `docker logs` of the app’s container, never in the judge’s stdout.
    r.finish(1, 'judge says red')
    const res = await p
    expect(res.stdout).toBe('judge says red')
    expect(res.appLog).toBe('the app says hi\n')
    expect(res.code).toBe(1)
  })

  it('kills both containers on a timeout or an abort, and removes both', async () => {
    for (const how of ['timeout', 'abort'] as const) {
      const r = rig()
      const controller = new AbortController()
      const run = await judged({ timeoutMs: how === 'timeout' ? 20 : 60_000, signal: controller.signal })
      const p = createBox(r.deps).run(run)
      await started(r)
      if (how === 'abort') controller.abort()
      const res = await p
      expect(res).toMatchObject(how === 'timeout' ? { code: null, timedOut: true } : { code: null, aborted: true })
      const killed = r.calls.filter((c) => c[0] === 'kill').map((c) => c[1])
      expect(killed).toHaveLength(2)
      expect(killed.some((n) => n.endsWith('-app'))).toBe(true)
      expect(r.calls.filter((c) => c[0] === 'rm' && c[1] === '-f')).toHaveLength(2)
    }
  })

  it('refuses a judged run that reaches outside, and a judge folder that is the app’s own', async () => {
    const r = rig()
    await expect(createBox(r.deps).run(await judged({ proxy: 'packages' }))).rejects.toThrow(/proxy must be none/)
    expect(r.runs).toEqual([])
    const same = await judged()
    same.folder = same.judge!.folder
    await expect(createBox(r.deps).run(same)).rejects.toThrow(/different folders/)
    expect(r.runs).toEqual([])
  })

  it('a container that won’t start is an error, with both removed', async () => {
    const r = rig()
    const failing: DockerCli = { ...r.deps.cli, run: async (args, o) => (args[0] === 'run' ? { code: 125, stdout: Buffer.from(''), stderr: 'no such image' } : r.deps.cli.run(args, o)) }
    await expect(createBox({ ...r.deps, cli: failing }).run(await judged())).rejects.toThrow(/start the app’s container: no such image/)
    expect(r.runs).toEqual([])
  })
})
