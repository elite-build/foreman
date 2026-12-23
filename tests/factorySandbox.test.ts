import { spawnSync } from 'node:child_process'
import { mkdir, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { PassThrough, Writable } from 'node:stream'
import type { DockerChild, DockerCli, DockerOutput } from '../src/main/cloud/dockerProvider'
import {
  APP_MOUNT,
  FactorySandbox,
  PROBE_CHECKS,
  PROBE_SCRIPT,
  JUDGE_PROBE_SCRIPT,
  PROXY_KEY_PLACEHOLDER,
  PROXY_TOKEN_PLACEHOLDER,
  WORK_PROXY_ENV,
  ensureInternalNetwork,
  gitFolderOf,
  hostUser,
  workProxyEnv,
  mountProblems,
  networkCreateArgs,
  parseProbe,
  realAppFolder,
  sealProblems,
  workOrderRunArgs,
  type WorkOrderContainer
} from '../src/main/factorySandbox'
import { factoryImageTag } from '../src/main/factoryImage'
import { JUDGE_UID, judgeUser } from '../src/main/factoryJudge'
import { tempDir } from './helpers'

const good: WorkOrderContainer = {
  name: 'foreman-factory-acme-1',
  image: 'foreman-sandbox:abc123',
  appFolder: '/home/me/apps/acme',
  network: 'foreman-factory-acme',
  user: '1000:1000',
  limits: { memoryMb: 4096, pids: 512, cpus: 2, tmpMb: 1024 },
  env: { HTTPS_PROXY: 'http://proxy:3128', ANTHROPIC_BASE_URL: 'http://proxy:8080' },
  labels: { 'foreman.factory.order': '1', 'foreman.factory.app': 'acme' },
  command: ['sh', '-c', 'echo /var/run/docker.sock'],
  mode: 'once'
}

const args = (over: Partial<WorkOrderContainer> = {}): string[] => workOrderRunArgs({ ...good, ...over })
const options = (a: string[]): string[] => a.slice(0, a.indexOf(good.image))

describe('workOrderRunArgs', () => {
  it('builds the sealed argument list in a fixed order', () => {
    expect(args()).toEqual([
      'run', '--rm', '--name', 'foreman-factory-acme-1', '--pull', 'never', '--network', 'foreman-factory-acme', '--user', '1000:1000',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--read-only',
      '--tmpfs', '/tmp:rw,nosuid,nodev,size=1024m', '--tmpfs', '/vercel:rw,nosuid,nodev,size=256m,uid=1000,gid=1000',
      '--mount', 'type=bind,source=/home/me/apps/acme,target=/work', '--workdir', '/work',
      '--pids-limit', '512', '--memory', '4096m', '--memory-swap', '4096m', '--cpus', '2', '--ipc', 'private', '--init', '--hostname', 'factory',
      '-e', 'HOME=/vercel', '-e', 'ANTHROPIC_BASE_URL=http://proxy:8080', '-e', 'HTTPS_PROXY=http://proxy:3128',
      '--label', 'foreman.factory.app=acme', '--label', 'foreman.factory.order=1',
      'foreman-sandbox:abc123', 'sh', '-c', 'echo /var/run/docker.sock'
    ])
  })

  it('is deterministic whatever the order of env and labels', () => {
    const swapped = args({
      env: { ANTHROPIC_BASE_URL: 'http://proxy:8080', HTTPS_PROXY: 'http://proxy:3128' },
      labels: { 'foreman.factory.app': 'acme', 'foreman.factory.order': '1' }
    })
    expect(swapped).toEqual(args())
  })

  it('uses -d for a detached order and --rm for a one-off', () => {
    expect(args({ mode: 'detached' })[1]).toBe('-d')
    expect(args()[1]).toBe('--rm')
  })

  it('never reaches the host: no socket, gateway, privilege, host network or extra mount', () => {
    const o = options(args()).join(' ')
    for (const bad of ['docker.sock', 'host-gateway', '--add-host', '--privileged', '--network host', '--device', '--cap-add', 'unconfined']) {
      expect(o).not.toContain(bad)
    }
    expect(args()).not.toContain('-v')
    expect(args()).not.toContain('--volume')
    expect(args().filter((a) => a === '--mount')).toHaveLength(1)
    expect(args()).toContain(`type=bind,source=/home/me/apps/acme,target=${APP_MOUNT}`)
  })

  it('runs as a non-root user with every capability dropped and a read-only root', () => {
    const a = args()
    expect(a[a.indexOf('--user') + 1]).toBe('1000:1000')
    expect(a.slice(a.indexOf('--cap-drop'), a.indexOf('--cap-drop') + 2)).toEqual(['--cap-drop', 'ALL'])
    expect(a).toContain('no-new-privileges')
    expect(a).toContain('--read-only')
    expect(a.filter((x) => x === '--tmpfs')).toHaveLength(2)
  })

  it('sets pids, memory (no swap) and cpu limits from the profile', () => {
    const a = args({ limits: { memoryMb: 2048, pids: 128, cpus: 1, tmpMb: 64 } })
    expect(a[a.indexOf('--pids-limit') + 1]).toBe('128')
    expect(a[a.indexOf('--memory') + 1]).toBe('2048m')
    expect(a[a.indexOf('--memory-swap') + 1]).toBe('2048m')
    expect(a[a.indexOf('--cpus') + 1]).toBe('1')
    expect(a).toContain('/tmp:rw,nosuid,nodev,size=64m')
  })

  it('only passes the variables it is given, never one by name alone', () => {
    const a = args()
    a.forEach((x, i) => {
      if (x === '-e') expect(a[i + 1]).toContain('=')
    })
    expect(options(a).join(' ')).not.toMatch(/TOKEN|SECRET|PASSWORD|GITHUB|OPENAI|SSH_AUTH_SOCK/)
  })

  it('passes a Windows folder as it is in --mount, never -v', () => {
    const a = args({ appFolder: 'C:\\Users\\x\\acme' })
    expect(a).toContain('type=bind,source=C:\\Users\\x\\acme,target=/work')
    expect(a.some((x) => x === '-v' || x.startsWith('-v'))).toBe(false)
  })

  it('accepts a POSIX path with spaces', () => {
    expect(args({ appFolder: '/Users/me/My Apps/acme' })).toContain('type=bind,source=/Users/me/My Apps/acme,target=/work')
  })

  it.each([
    ['an empty folder', { appFolder: '' }, /appFolder must not be empty/],
    ['a relative folder', { appFolder: 'apps/acme' }, /absolute/],
    ['a dot folder', { appFolder: './acme' }, /absolute/],
    ['a folder with a comma', { appFolder: '/a,b' }, /comma/],
    ['a folder with a quote', { appFolder: '/a"b' }, /quote/],
    ['a folder with a line break', { appFolder: '/a\nb' }, /line break/],
    ['root', { user: '0:0' }, /root/],
    ['the name root', { user: 'root' }, /uid:gid/],
    ['a system user', { user: '999:999' }, /root or a system user/],
    ['network host', { network: 'host' }, /network/],
    ['network bridge', { network: 'bridge' }, /network/],
    ['network none', { network: 'none' }, /network/],
    ['another container’s network', { network: 'container:abc' }, /network/],
    ['an empty image', { image: '' }, /image/],
    ['a bad name', { name: 'other' }, /name/],
    ['a secret env key', { env: { GITHUB_TOKEN: 'x' } }, /secret/],
    ['an API key', { env: { ANTHROPIC_API_KEY: 'sk-ant-x' } }, /secret/],
    ['a docker env key', { env: { DOCKER_HOST: 'tcp://x' } }, /secret/],
    ['a lower-case env key', { env: { path: 'x' } }, /upper-case/],
    ['HOME', { env: { HOME: '/root' } }, /HOME/],
    ['a zero limit', { limits: { memoryMb: 0, pids: 1, cpus: 1, tmpMb: 1 } }, /memoryMb/]
  ] as [string, Partial<WorkOrderContainer>, RegExp][])('refuses %s', (_label, over, re) => {
    expect(() => args(over)).toThrow(re)
  })

  // The image is the one free-standing value: Docker would read a leading dash as an option and the next word as the image.
  it.each([['-u0'], ['-v/:/host'], ['--privileged'], ['-eGITHUB_TOKEN'], ['--read-only=false'], ['--volumes-from=x']])('refuses an image %s that is really an option', (image) => {
    expect(() => args({ image, command: ['foreman-sandbox:abc123', 'sh'] })).toThrow(/image/)
  })

  it.each([
    ['a filesystem root', '/'],
    ['a drive root', 'C:\\'],
    ['a parent segment', '/home/me/../..'],
    ['a Windows parent segment', 'C:\\Users\\..\\..'],
    ['a UNC share', '\\\\server\\share\\acme'],
    ['the Docker engine pipe', '\\\\.\\pipe\\docker_engine'],
    ['a drive-less backslash path', '\\Users\\x\\acme'],
    ['a drive-relative path', 'C:acme'],
    ['/var/run, where the Docker socket is', '/var/run'],
    ['/run', '/run'],
    ['Docker Desktop’s view of the whole of C:', '/run/desktop/mnt/host/c'],
    ['/proc', '/proc/1/root']
  ])('refuses %s as the app folder', (_l, appFolder) => {
    expect(() => args({ appFolder })).toThrow(/appFolder/)
  })

  it('keeps an equals sign in the folder: Docker splits each --mount field at the first one', () => {
    expect(args({ appFolder: 'C:/Users/x/a=b' })).toContain('type=bind,source=C:/Users/x/a=b,target=/work')
  })

  it('lets the proxy placeholder key in, and nothing else under that name', () => {
    const a = args({ env: { ...good.env, ANTHROPIC_API_KEY: PROXY_KEY_PLACEHOLDER } })
    expect(a).toContain(`ANTHROPIC_API_KEY=${PROXY_KEY_PLACEHOLDER}`)
    expect(() => args({ env: { ANTHROPIC_API_KEY: 'sk-ant-real' } })).toThrow(/secret/)
    expect(() => args({ env: { ANTHROPIC_AUTH_TOKEN: PROXY_KEY_PLACEHOLDER } })).toThrow(/secret/)
    expect(() => args({ env: { ANTHROPIC_BASE_URL: 'https://me:sk-ant-real@api.anthropic.com' } })).toThrow(/ANTHROPIC_BASE_URL/)
    expect(() => args({ env: { ANTHROPIC_BASE_URL: 'http://proxy:8080/?key=sk-ant-real' } })).toThrow(/ANTHROPIC_BASE_URL/)
  })

  it('lists every problem at once', () => {
    expect(() => args({ appFolder: '', user: '0:0', network: 'host' })).toThrow(/appFolder[\s\S]*network[\s\S]*root/i)
  })
})

describe('networkCreateArgs', () => {
  it('makes an internal network labelled with the app', () => {
    expect(networkCreateArgs('foreman-factory-acme', 'acme')).toEqual(['network', 'create', '--internal', '--label', 'foreman.factory.app=acme', 'foreman-factory-acme'])
  })

  it('refuses a bad name or app id', () => {
    expect(() => networkCreateArgs('-x', 'acme')).toThrow()
    expect(() => networkCreateArgs('ok', '')).toThrow()
  })
})

describe('sealProblems', () => {
  const base = options(args())

  it('finds nothing in the built arguments', () => expect(sealProblems(base)).toEqual([]))

  it.each([
    ['--privileged', ['--privileged'], /--privileged/],
    ['-v', ['-v', '/:/host'], /-v or --volume/],
    ['--volume=', ['--volume=/:/host'], /-v or --volume/],
    ['--add-host', ['--add-host', 'host.docker.internal:host-gateway'], /--add-host/],
    ['host-gateway', ['--foo=host-gateway'], /host-gateway/],
    ['the socket', ['--mount', 'type=bind,source=/var/run/docker.sock,target=/work'], /Docker socket/],
    ['--network host', ['--network', 'host'], /--network host/],
    ['--network=host', ['--network=host'], /host/],
    ['--pid host', ['--pid', 'host'], /--pid host/],
    ['--ipc=host', ['--ipc=host'], /--ipc host/],
    ['--userns host', ['--userns', 'host'], /--userns host/],
    ['a later --user 0', ['--user', '0'], /root/],
    ['--device', ['--device', '/dev/kvm'], /--device/],
    ['--cap-add', ['--cap-add', 'SYS_ADMIN'], /--cap-add/],
    ['seccomp', ['--security-opt', 'seccomp=unconfined'], /seccomp/],
    ['apparmor', ['--security-opt', 'apparmor=unconfined'], /apparmor/],
    ['a second mount', ['--mount', 'type=bind,source=/etc,target=/work'], /more than one/],
    ['an env without a value', ['-e', 'HOME_SECRET'], /without a value/],
    ['an env file', ['--env-file', '.env'], /--env-file/],
    ['an attached -u0', ['-u0'], /-u0/],
    ['an attached -v', ['-v/:/host'], /-v\/:\/host/],
    ['--volumes-from', ['--volumes-from', 'other'], /--volumes-from/],
    ['a later --read-only=false', ['--read-only=false'], /--read-only=false/],
    ['a later no-new-privileges=false', ['--security-opt', 'no-new-privileges=false'], /no-new-privileges/],
    ['a later unlimited --pids-limit', ['--pids-limit', '-1'], /--pids-limit/],
    ['a later unlimited --memory', ['--memory=0'], /--memory/],
    ['seccomp with a colon', ['--security-opt', 'seccomp:unconfined'], /seccomp/],
    ['systempaths', ['--security-opt', 'systempaths=unconfined'], /systempaths/],
    ['a later --user 00, which is root', ['--user', '00:0'], /--user 00:0/],
    ['a later secret -e', ['-e', 'GITHUB_TOKEN=x'], /GITHUB_TOKEN looks like a secret/],
    ['a later real API key', ['-e', 'ANTHROPIC_API_KEY=sk-ant-x'], /ANTHROPIC_API_KEY looks like a secret/],
    ['another container’s ipc', ['--ipc', 'container:x'], /--ipc container:x/]
  ] as [string, string[], RegExp][])('names %s when appended', (_l, extra, re) => {
    expect(sealProblems([...base, ...extra]).join('\n')).toMatch(re)
  })

  it('reports each missing protection', () => {
    for (const [drop, re] of [
      [['--cap-drop', 'ALL'], /cap-drop/],
      [['--security-opt', 'no-new-privileges'], /no-new-privileges/],
      [['--read-only'], /read-only/],
      [['--pids-limit', '512'], /pids-limit/],
      [['--memory', '4096m'], /--memory/],
      [['--network', 'foreman-factory-acme'], /missing --network/]
    ] as [string[], RegExp][]) {
      const rest = [...base]
      rest.splice(rest.indexOf(drop[0]), drop.length)
      expect(sealProblems(rest).join('\n')).toMatch(re)
    }
  })

  it('refuses a root user and a mount whose target is not /work', () => {
    const root = [...base]
    root[root.indexOf('--user') + 1] = '0:0'
    expect(sealProblems(root).join('\n')).toMatch(/root/)
    const moved = base.map((a) => a.replace('target=/work', 'target=/mnt'))
    expect(sealProblems(moved).join('\n')).toMatch(/\/work/)
  })

  it('refuses a mount that is not a bind of an app folder', () => {
    const swap = (from: string, to: string): string[] => base.map((a) => a.replace(from, to))
    expect(sealProblems(swap('source=/home/me/apps/acme', 'source=/')).join('\n')).toMatch(/bind the app folder/)
    expect(sealProblems(swap('type=bind', 'type=volume')).join('\n')).toMatch(/bind the app folder/)
    // Docker takes the last of a repeated field.
    expect(sealProblems(swap('target=/work', 'target=/work,type=volume,volume-opt=device=/')).join('\n')).toMatch(/bind the app folder/)
  })
})

// ---- the probe ----

// What the judge's own container reports (JUDGE_PROBE_SCRIPT); the host makes `judge-results-intact` itself.
const JUDGE_SIDE = ['judge-user', 'judge-readonly', 'judge-runner']
const okLines = (skip: string[] = []): string =>
  PROBE_CHECKS.filter((c) => c !== 'mounts' && !skip.includes(c))
    .map((c) => `CHECK ${c} ok fine`)
    .join('\n')
// What a sealed Docker Desktop container's mount table looks like: overlay root, kernel file systems, /work and the runtime's files.
const SEALED_MOUNTINFO = [
  '1100 1000 0:60 / / rw,relatime - overlay overlay rw,lowerdir=/x,upperdir=/y,workdir=/z',
  '1101 1100 0:63 / /proc rw,nosuid,nodev,noexec,relatime - proc proc rw',
  '1102 1100 0:64 / /dev rw,nosuid - tmpfs tmpfs rw,size=65536k,mode=755',
  '1103 1102 0:65 / /dev/pts rw,nosuid,noexec,relatime - devpts devpts rw,gid=5,mode=620,ptmxmode=666',
  '1104 1100 0:66 / /sys ro,nosuid,nodev,noexec,relatime - sysfs sysfs ro',
  '1105 1104 0:27 / /sys/fs/cgroup ro,nosuid,nodev,noexec,relatime - cgroup2 cgroup rw',
  '1106 1102 0:62 / /dev/mqueue rw,nosuid,nodev,noexec,relatime - mqueue mqueue rw',
  '1107 1102 0:67 / /dev/shm rw,nosuid,nodev,noexec,relatime - tmpfs shm rw,size=65536k',
  '1108 1100 0:68 / /tmp rw,nosuid,nodev,relatime - tmpfs tmpfs rw,size=65536k',
  '1109 1100 0:69 / /vercel rw,nosuid,nodev,relatime - tmpfs tmpfs rw,size=262144k,uid=1000,gid=1000',
  '1110 1100 0:70 / /work rw,relatime - 9p C:\\134 rw,aname=drvfs',
  '1111 1100 8:1 /docker/containers/abc/resolv.conf /etc/resolv.conf rw,relatime - ext4 /dev/sdd rw',
  '1112 1100 8:1 /docker/containers/abc/hostname /etc/hostname rw,relatime - ext4 /dev/sdd rw',
  '1113 1100 8:1 /docker/containers/abc/hosts /etc/hosts rw,relatime - ext4 /dev/sdd rw',
  '1114 1101 0:63 /bus /proc/bus ro,nosuid,nodev,noexec,relatime - proc proc rw',
  '1115 1101 0:64 /null /proc/kcore rw,nosuid - tmpfs tmpfs rw,size=65536k,mode=755'
].join('\n')

describe('parseProbe', () => {
  const full = `${okLines()}\nMOUNTINFO-BEGIN\n${SEALED_MOUNTINFO}\n`

  it('gives one ok item per expected check, in order, when everything passed', () => {
    const items = parseProbe(full)
    expect(items.map((i) => i.name)).toEqual([...PROBE_CHECKS])
    expect(items.every((i) => i.status === 'ok')).toBe(true)
  })

  it('reports a failed check as a problem with its detail and a fix', () => {
    const items = parseProbe(full.replace('CHECK no-internet ok fine', 'CHECK no-internet fail reached tcp:1.1.1.1:443'))
    const bad = items.filter((i) => i.status === 'problem')
    expect(bad).toEqual([expect.objectContaining({ name: 'no-internet', detail: 'reached tcp:1.1.1.1:443', fix: expect.stringContaining('no order may start') })])
  })

  it('treats a check the probe never reported as a problem', () => {
    const items = parseProbe(`${okLines(['no-dns'])}\nMOUNTINFO-BEGIN\n${SEALED_MOUNTINFO}`)
    expect(items.find((i) => i.name === 'no-dns')).toMatchObject({ status: 'problem', detail: expect.stringContaining('did not report') })
    expect(items.filter((i) => i.status === 'problem')).toHaveLength(1)
  })

  it('ignores lines that are not checks, and takes CRLF output', () => {
    const noisy = `WARNING: something\nsh: 3: ip: not found\n${okLines()}\nCHECKED ok\nCHECK\n\nMOUNTINFO-BEGIN\n${SEALED_MOUNTINFO}`.replace(/\n/g, '\r\n')
    expect(parseProbe(noisy).every((i) => i.status === 'ok')).toBe(true)
  })

  it('lets a failure stand when a check is printed twice', () => {
    const items = parseProbe(`${okLines()}\nCHECK non-root fail uid 0\nCHECK non-root ok uid 1000\nMOUNTINFO-BEGIN\n${SEALED_MOUNTINFO}`)
    expect(items.find((i) => i.name === 'non-root')?.status).toBe('problem')
  })

  it('judges the mounts itself: a missing table or a host mount is a problem', () => {
    expect(parseProbe(okLines()).find((i) => i.name === 'mounts')).toMatchObject({ status: 'problem', detail: expect.stringContaining('no mount table') })
    const leaky = `${SEALED_MOUNTINFO}\n1200 1100 0:80 / /host rw - 9p C:\\134Users rw`
    expect(parseProbe(`${okLines()}\nMOUNTINFO-BEGIN\n${leaky}`).find((i) => i.name === 'mounts')).toMatchObject({ status: 'problem', detail: expect.stringContaining('/host') })
  })

  it('takes a shorter list of expected checks', () => {
    expect(parseProbe('CHECK a ok x\nCHECK b fail y', ['a', 'b', 'c']).map((i) => i.status)).toEqual(['ok', 'problem', 'problem'])
  })
})

describe('mountProblems', () => {
  it('finds nothing in a sealed container’s mount table', () => expect(mountProblems(SEALED_MOUNTINFO)).toEqual([]))

  it('names an extra host bind, such as Docker Desktop’s view of the whole drive', () => {
    const extra = `${SEALED_MOUNTINFO}\n1300 1100 0:90 /Users /run/desktop/mnt/host/c/Users rw - 9p C:\\134 rw`
    const problems = mountProblems(extra)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('/run/desktop/mnt/host/c/Users')
  })

  it('names a mounted docker socket, a volume, and a root that is not the overlay', () => {
    expect(mountProblems(`${SEALED_MOUNTINFO}\n1301 1100 8:1 /var/run/docker.sock /var/run/docker.sock rw - ext4 /dev/sdd rw`).join()).toContain('/var/run/docker.sock')
    expect(mountProblems(`${SEALED_MOUNTINFO}\n1302 1100 8:1 /var/lib/docker/volumes/v/_data /data rw - ext4 /dev/sdd rw`).join()).toContain('/data')
    expect(mountProblems(SEALED_MOUNTINFO.replace('overlay overlay', 'ext4 /dev/sda1')).join()).toContain('/ is a host mount')
  })

  it('requires the app folder at /work', () => {
    const without = SEALED_MOUNTINFO.split('\n')
      .filter((l) => !l.includes(' /work '))
      .join('\n')
    expect(mountProblems(without)).toEqual([expect.stringContaining('/work')])
  })

  it('reads octal escapes in the mount point and refuses a line it can’t read', () => {
    expect(mountProblems(`${SEALED_MOUNTINFO}\n1303 1100 0:91 / /my\\040data rw - 9p x rw`).join()).toContain('/my data')
    expect(mountProblems(`${SEALED_MOUNTINFO}\nnonsense`).join()).toContain('unreadable')
  })
})

describe('the probe script', () => {
  it('prints a CHECK line for every check but mounts, and the mount table last', () => {
    for (const c of PROBE_CHECKS.filter((x) => x !== 'mounts' && !x.startsWith('judge-'))) expect(PROBE_SCRIPT, c).toMatch(new RegExp(`say ${c} (ok|fail)`))
    // The judge's checks: the app's side in the probe, the judge's side in its own script (and `judge-results-intact` on the host).
    for (const c of ['judge-uid', 'judge-hidden']) expect(PROBE_SCRIPT, c).toMatch(new RegExp(`say ${c} (ok|fail)`))
    for (const c of JUDGE_SIDE) expect(JUDGE_PROBE_SCRIPT, c).toMatch(new RegExp(`say ${c} (ok|fail)`))
    expect(PROBE_SCRIPT.trim().endsWith('cat /proc/self/mountinfo')).toBe(true)
  })

  it('lets only the proxy’s variables through the env check', () => {
    expect(PROBE_SCRIPT).toContain(`"$v" = "${PROXY_KEY_PLACEHOLDER}"`)
    expect(PROBE_SCRIPT).toContain('ANTHROPIC_BASE_URL) ;;')
  })

  it('tries outside DNS, a public address, and the host gateway and loopback', () => {
    expect(PROBE_SCRIPT).toContain('getent hosts "$h"')
    expect(PROBE_SCRIPT).toContain('1.1.1.1 443')
    expect(PROBE_SCRIPT).toContain('host.docker.internal')
    expect(PROBE_SCRIPT).toContain('"$gw" "$port"')
  })

  it('fails closed: a missing tool is a failure, and the host is tried by address as well as by name', () => {
    // An absent nc, curl, getent or ip must not read as "unreachable".
    expect(PROBE_SCRIPT).toContain('need nc curl || leak=')
    expect(PROBE_SCRIPT).toContain('need nc curl getent || reach=')
    expect(PROBE_SCRIPT).toMatch(/need getent \|\| \[ -z "\$\(getent hosts localhost/)
    expect(PROBE_SCRIPT).toContain('if ! need ip || [ -z "$routes" ]')
    // On an internal network the names don't resolve; Docker Desktop's forwarder answers at this address from a network with a route.
    expect(PROBE_SCRIPT).toContain('192.168.65.254')
    // A non-root user can't write /etc either way, so read-only is the root mount's own option.
    expect(PROBE_SCRIPT).toContain("case \"$rootopts\" in ro|ro,*)")
    // F4 sets HTTPS_PROXY; the direct checks must not go through it.
    const direct = PROBE_SCRIPT.slice(0, PROBE_SCRIPT.indexOf('# ---- through the proxy'))
    expect(direct.match(/curl -s /g)?.length).toBe(direct.match(/curl -s --noproxy '\*'/g)?.length)
    // below that line every curl says which way it goes: through the proxy by -x (or its env), or straight to it by --noproxy proxy
    const through = PROBE_SCRIPT.slice(PROBE_SCRIPT.indexOf('# ---- through the proxy'))
    for (const l of through.split('\n').filter((x) => /\bcurl -s\b/.test(x))) expect(l, l).toMatch(/-x http:\/\/proxy:3128|--noproxy proxy|https:\/\/registry\.npmjs\.org\//)
    // An empty or non-numeric uid is not "not root".
    expect(PROBE_SCRIPT).toContain("''|*[!0-9]*) say non-root fail")
  })
})

describe('the probe script as shell text', () => {
  // A backslash the template literal swallowed (`\ `) once turned a `case` pattern into a syntax error that no stub could see.
  it('has no escape the template literal would have eaten', () => {
    expect(PROBE_SCRIPT.includes('\\ ')).toBe(false)
    expect(PROBE_SCRIPT).toContain('${code:-none}')
    expect(PROBE_SCRIPT).toContain('"200 "*)')
  })

  it('parses as POSIX shell, where a shell is available (sh -n)', () => {
    let result: ReturnType<typeof spawnSync>
    try {
      // On stdin: a script with quotes in it doesn't survive Windows' command-line quoting as an argument.
      result = spawnSync('sh', ['-n'], { input: PROBE_SCRIPT, encoding: 'utf8', windowsHide: true })
    } catch {
      return
    }
    if (result.error) return // no sh on this computer
    expect(result.stderr, String(result.stderr)).toBe('')
    expect(result.status).toBe(0)
  })
})

describe('realAppFolder', () => {
  it('resolves a link to the real folder', async () => {
    const base = await tempDir('foreman-factory-real-')
    const real = path.join(base, 'real')
    await mkdir(real)
    const link = path.join(base, 'link')
    try {
      await symlink(real, link, 'junction')
    } catch {
      return // no right to make links here
    }
    expect(path.basename(await realAppFolder(link))).toBe('real')
  })

  it('refuses a link to a place the folder checks refuse, naming both', async () => {
    const base = await tempDir('foreman-factory-real-')
    const link = path.join(base, 'to-root')
    try {
      await symlink(process.platform === 'win32' ? 'C:\\' : '/', link, 'junction')
    } catch {
      return
    }
    await expect(realAppFolder(link)).rejects.toThrow(/resolves to .*can’t be mounted: appFolder must not be the root/)
  })

  it('refuses a missing folder and a path that is not absolute', async () => {
    const base = await tempDir('foreman-factory-real-')
    await expect(realAppFolder(path.join(base, 'nope'))).rejects.toThrow(/doesn’t exist/)
    await expect(realAppFolder('relative/dir')).rejects.toThrow(/absolute/)
  })
})

// ---- the doctor, with a stand-in for docker ----

function stubCli(over: { remote?: boolean; down?: boolean; probe?: string; judge?: string; networkInternal?: boolean | 'missing'; daemonId?: string; proxyFails?: boolean } = {}) {
  const calls: string[][] = []
  const stdins: string[] = []
  const state = { network: over.networkInternal ?? 'missing', created: new Map<string, string[]>() }
  const out = (stdout: string, code = 0, stderr = ''): DockerOutput => ({ code, stdout: Buffer.from(stdout), stderr })
  const cli: DockerCli = {
    async run(args) {
      calls.push(args)
      const [a, b] = args
      if (over.down && (a === 'version' || a === 'info')) return out('', 1, 'error during connect: Cannot connect to the Docker daemon. Is the docker daemon running?')
      if (a === 'version') return out(JSON.stringify({ Client: { Context: 'default' }, Server: { Version: '29.1.3', Os: 'linux', Arch: 'amd64' } }))
      if (a === 'info') return args.includes('{{.ID}}') ? out(`${over.daemonId ?? 'DAEMON-1'}\n`) : out(JSON.stringify({ NCPU: 4, OperatingSystem: 'Docker Desktop' }))
      if (a === 'context') return out(JSON.stringify({ Name: 'default', Current: true, DockerEndpoint: over.remote ? 'tcp://10.1.2.3:2375' : 'npipe:////./pipe/docker_engine' }))
      if (a === 'image') return out('sha256:abc\n')
      if (a === 'network' && b === 'inspect') {
        const name = args[args.length - 1]
        if (name.endsWith('-out')) return state.created.has(name) ? out('false\n') : out('', 1, 'Error: No such network')
        return state.network === 'missing' ? out('', 1, 'Error: No such network') : out(`${state.network}\n`)
      }
      if (a === 'network' && b === 'create') {
        const name = args[args.length - 1]
        state.created.set(name, args)
        if (!name.endsWith('-out')) state.network = true
        return out('id\n')
      }
      if (a === 'network' && b === 'rm') return out('')
      if (a === 'network' && b === 'connect') return out('')
      if (a === 'create') return out('cid\n')
      if (a === 'rm') return out('')
      if (a === 'run') return out(over.probe ?? `${okLines()}\nMOUNTINFO-BEGIN\n${SEALED_MOUNTINFO}\n`)
      // The judge's own side, `docker exec` in the stand-in beside the probe.
      if (a === 'exec') return out(over.judge ?? JUDGE_SIDE.map((c) => `CHECK ${c} ok fine`).join('\n'))
      return out('', 1, `unexpected ${args.join(' ')}`)
    },
    start: (args): DockerChild => {
      calls.push(args)
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      let text = ''
      let exit: (n: number) => void = () => undefined
      const exited = new Promise<number>((r) => (exit = r))
      const stdin = new Writable({
        write(chunk, _e, cb) {
          text += chunk.toString('utf8')
          cb()
        }
      })
      stdin.on('finish', () => {
        stdins.push(text)
        if (over.proxyFails) return exit(1)
        const config = JSON.parse(text.slice(0, text.indexOf('\n'))) as { runId: string }
        stdout.write(`LEDGER ${JSON.stringify({ t: 'ready', run: config.runId, ports: { connect: 3128, model: 8080 } })}\n`)
      })
      return { stdin, stdout, stderr, exited, kill: () => (stdout.end(), exit(137)) }
    },
    pty: async () => {
      throw new Error('not used')
    }
  }
  return { cli, calls, stdins }
}

const sandboxOf = (cli: DockerCli, bundle: string | null = 'THE PROXY BUNDLE'): FactorySandbox => new FactorySandbox(cli, { bundle: () => bundle })

describe('FactorySandbox.doctor', () => {
  it('runs exactly the sealed container’s arguments, reports every check ok and says ready', async () => {
    const { cli, calls } = stubCli()
    const sandbox = sandboxOf(cli)
    expect(await sandbox.ready()).toMatch(/has not run/)
    const items = await sandbox.doctor()
    expect(items.filter((i) => i.status === 'problem')).toEqual([])
    expect(items.map((i) => i.name)).toEqual(['docker', 'image', 'proxy', ...PROBE_CHECKS])
    expect(await sandbox.ready()).toBeNull()
    expect(sandbox.pass()).toMatchObject({ daemonId: 'DAEMON-1', imageId: 'sha256:abc' })

    const run = calls.find((c) => c[0] === 'run' && c.includes('probe')) as string[]
    const at = run.indexOf('sh')
    const folder = /source=(.*),target=\/work$/.exec(run[run.indexOf('--mount') + 1])?.[1] as string
    const rebuilt = workOrderRunArgs({
      name: run[run.indexOf('--name') + 1],
      image: run[at - 1],
      appFolder: folder,
      network: run[run.indexOf('--network') + 1],
      user: '1000:1000',
      limits: { memoryMb: 512, pids: 128, cpus: 1, tmpMb: 64 },
      env: { ...WORK_PROXY_ENV },
      labels: { 'foreman.factory.app': run[run.indexOf('--label') + 1].split('=')[1], 'foreman.factory.role': 'doctor' },
      command: ['sh', '-c', PROBE_SCRIPT, 'probe', run[run.indexOf('probe') + 1], '128', '512', String(JUDGE_UID)],
      mode: 'once',
      gitFolder: gitFolderOf(folder)
    })
    expect(run).toEqual(rebuilt)
    // Options up to and including the image, as sealProblems wants them.
    expect(sealProblems(run.slice(0, at))).toEqual([])
    expect(run).not.toContain('-v')
    expect(run).not.toContain('host')
  })

  it('runs the probe, and the proxy, by the image ID it tested, not by the tag', async () => {
    const { cli, calls } = stubCli()
    await sandboxOf(cli).doctor()
    const run = calls.find((c) => c[0] === 'run' && c.includes('probe')) as string[]
    expect(run).toContain('sha256:abc')
    expect(run.some((a) => a.startsWith('foreman-sandbox:'))).toBe(false)
    const create = calls.find((c) => c[0] === 'create') as string[]
    expect(create).toContain('sha256:abc')
    expect(create).toContain('foreman.factory.role=doctor')
    // the probe container is labelled for the sweep too
    expect(run).toContain('foreman.factory.role=doctor')
  })

  it('starts the proxy in its doctor form: the echo upstream, a key of its own, no budget, the key not in any argument', async () => {
    const { cli, calls, stdins } = stubCli()
    await sandboxOf(cli).doctor()
    const config = JSON.parse(stdins[0].slice(0, stdins[0].indexOf('\n'))) as { model: { upstream: string; key: string; allowPrivateUpstream: boolean }; budgetMicros: number; connectAllow: string[]; modelHosts: string[] }
    expect(config).toMatchObject({ budgetMicros: 0, model: { upstream: 'echo', allowPrivateUpstream: false }, connectAllow: ['registry.npmjs.org'], modelHosts: ['api.anthropic.com'] })
    expect(config.model.key).toMatch(/^doctor-key-/)
    expect(stdins[0]).toContain('THE PROXY BUNDLE')
    for (const c of calls) expect(c.join(' ')).not.toContain(config.model.key)
    // the probe gets the proxy's environment, and the placeholder where a key goes
    const run = calls.find((c) => c[0] === 'run' && c.includes('probe')) as string[]
    for (const [k, v] of Object.entries(WORK_PROXY_ENV)) expect(run).toContain(`${k}=${v}`)
    expect(run).toContain(`ANTHROPIC_API_KEY=${PROXY_KEY_PLACEHOLDER}`)
  })

  it('gives the proxy its own egress network that is not internal, and labels both networks for the sweep', async () => {
    const { cli, calls } = stubCli()
    await sandboxOf(cli).doctor()
    const creates = calls.filter((c) => c[0] === 'network' && c[1] === 'create')
    expect(creates).toHaveLength(2)
    const [internal, egress] = creates
    expect(internal).toContain('--internal')
    expect(egress).not.toContain('--internal')
    for (const c of creates) expect(c).toContain('foreman.factory.role=doctor')
    expect(calls).toContainEqual(['network', 'connect', '--alias', 'proxy', internal[internal.length - 1], expect.stringMatching(/-proxy$/)])
  })

  it('without the built proxy it is a problem item that says to build, and no probe runs', async () => {
    const { cli, calls } = stubCli()
    const sandbox = sandboxOf(cli, null)
    const items = await sandbox.doctor()
    expect(items.filter((i) => i.status === 'problem')).toEqual([expect.objectContaining({ name: 'proxy', fix: expect.stringContaining('npm run build') })])
    expect(calls.some((c) => c[0] === 'run')).toBe(false)
    expect(calls.some((c) => c[0] === 'network' && c[1] === 'rm')).toBe(true)
    expect(await sandbox.ready()).toMatch(/proxy/)
    expect(sandbox.pass()).toBeNull()
  })

  it('a proxy that dies before it is ready is a problem item, and nothing is left: the container and both networks go', async () => {
    const { cli, calls } = stubCli({ proxyFails: true })
    const items = await sandboxOf(cli).doctor()
    expect(items.find((i) => i.name === 'proxy')).toMatchObject({ status: 'problem', detail: expect.stringContaining('before it was ready') })
    const removed = calls.filter((c) => c[0] === 'network' && c[1] === 'rm').map((c) => c[2])
    expect(removed).toHaveLength(2)
    expect(calls.filter((c) => c[0] === 'rm' && c[1] === '-f').map((c) => c[2]).some((n) => n.endsWith('-proxy'))).toBe(true)
  })

  it('removes the proxy and both networks after a failed run', async () => {
    const { cli, calls } = stubCli({ probe: `${okLines(['proxy-refuses'])}\nCHECK proxy-refuses fail not refused with 403: example.com:443=200\nMOUNTINFO-BEGIN\n${SEALED_MOUNTINFO}` })
    const sandbox = sandboxOf(cli)
    const items = await sandbox.doctor()
    expect(items.filter((i) => i.status === 'problem').map((i) => i.name)).toEqual(['proxy-refuses'])
    expect(calls.filter((c) => c[0] === 'network' && c[1] === 'rm')).toHaveLength(2)
    expect(calls.some((c) => c[0] === 'rm' && c[1] === '-f' && c[2].endsWith('-proxy'))).toBe(true)
    expect(await sandbox.ready()).toMatch(/proxy-refuses/)
    expect(sandbox.pass()).toBeNull()
  })

  it('creates an internal network, runs on it, and removes the container, the network and the folder afterwards', async () => {
    const { cli, calls } = stubCli()
    await sandboxOf(cli).doctor()
    const create = calls.find((c) => c[0] === 'network' && c[1] === 'create') as string[]
    expect(create).toContain('--internal')
    const net = create[create.length - 1]
    const run = calls.find((c) => c[0] === 'run' && c.includes('probe')) as string[]
    expect(run[run.indexOf('--network') + 1]).toBe(net)
    expect(calls.some((c) => c[0] === 'network' && c[1] === 'rm' && c[2] === net)).toBe(true)
    expect(calls.some((c) => c[0] === 'rm' && c[1] === '-f')).toBe(true)
  })

  it('removes the network after a failed check, and refuses orders with the reason', async () => {
    const { cli, calls } = stubCli({ probe: `${okLines(['no-internet'])}\nCHECK no-internet fail reached tcp:1.1.1.1:443\nMOUNTINFO-BEGIN\n${SEALED_MOUNTINFO}` })
    const sandbox = sandboxOf(cli)
    const items = await sandbox.doctor()
    expect(items.filter((i) => i.status === 'problem').map((i) => i.name)).toEqual(['no-internet'])
    expect(calls.some((c) => c[0] === 'network' && c[1] === 'rm')).toBe(true)
    expect(await sandbox.ready()).toMatch(/no-internet: reached tcp:1\.1\.1\.1:443/)
  })

  it('a run that throws is a problem item, and still cleans up', async () => {
    const { cli, calls } = stubCli()
    const failing: DockerCli = { ...cli, run: async (args, o) => (args[0] === 'run' ? Promise.reject(new Error('the daemon went away')) : cli.run(args, o)) }
    const sandbox = sandboxOf(failing)
    const items = await sandbox.doctor()
    expect(items.at(-1)).toMatchObject({ name: 'probe', status: 'problem', detail: expect.stringContaining('went away') })
    expect(calls.some((c) => c[0] === 'network' && c[1] === 'rm')).toBe(true)
    expect(await sandbox.ready()).not.toBeNull()
  })

  it('a daemon that is down gives a problem item that says to start Docker Desktop, and runs nothing', async () => {
    const { cli, calls } = stubCli({ down: true })
    const sandbox = sandboxOf(cli)
    const items = await sandbox.doctor()
    expect(items).toEqual([expect.objectContaining({ name: 'docker', status: 'problem', fix: 'Start Docker Desktop' })])
    expect(calls.some((c) => c[0] === 'run')).toBe(false)
    expect(await sandbox.ready()).toMatch(/docker/)
  })

  it('refuses a remote daemon, because a bind mount can’t reach it', async () => {
    const { cli, calls } = stubCli({ remote: true })
    const items = await sandboxOf(cli).doctor()
    expect(items).toEqual([expect.objectContaining({ name: 'docker', status: 'problem', detail: expect.stringContaining('another computer') })])
    expect(calls.some((c) => c[0] === 'run')).toBe(false)
  })

  it('a pass does not carry over to another daemon', async () => {
    let id = 'DAEMON-1'
    const { cli } = stubCli()
    const moving: DockerCli = { ...cli, run: async (args, o) => (args[0] === 'info' && args.includes('{{.ID}}') ? { code: 0, stdout: Buffer.from(`${id}\n`), stderr: '' } : cli.run(args, o)) }
    const sandbox = sandboxOf(moving)
    await sandbox.doctor()
    expect(await sandbox.ready()).toBeNull()
    id = 'DAEMON-2'
    expect(await sandbox.ready()).toMatch(/not the one/)
  })

  it('a daemon that doesn’t report its ID fails the doctor, since a pass couldn’t be pinned to it', async () => {
    const { cli, calls } = stubCli()
    const noId: DockerCli = { ...cli, run: async (args, o) => (args[0] === 'info' && args.includes('{{.ID}}') ? { code: 0, stdout: Buffer.from('\n'), stderr: '' } : cli.run(args, o)) }
    const sandbox = sandboxOf(noId)
    const items = await sandbox.doctor()
    expect(items).toEqual([expect.objectContaining({ name: 'docker', status: 'problem', detail: expect.stringContaining('daemon ID') })])
    expect(calls.some((c) => c[0] === 'run')).toBe(false)
    expect(await sandbox.ready()).not.toBeNull()
  })

  it('a hung docker info doesn’t hang the gate: it gives up and holds orders', async () => {
    const { cli } = stubCli()
    let hang = false
    const hanging: DockerCli = {
      ...cli,
      run: (args, o) =>
        hang && args[0] === 'info'
          ? new Promise((resolve) => o?.signal?.addEventListener('abort', () => resolve({ code: 137, stdout: Buffer.from(''), stderr: '' })))
          : cli.run(args, o)
    }
    const sandbox = sandboxOf(hanging)
    await sandbox.doctor()
    expect(await sandbox.ready()).toBeNull()
    hang = true
    vi.useFakeTimers()
    try {
      const ready = sandbox.ready()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await ready).toMatch(/not reachable/)
    } finally {
      vi.useRealTimers()
    }
  })

  it('two calls at once share one run', async () => {
    const { cli, calls } = stubCli()
    const sandbox = sandboxOf(cli)
    await Promise.all([sandbox.doctor(), sandbox.doctor()])
    expect(calls.filter((c) => c[0] === 'run' && c.includes('probe'))).toHaveLength(1)
  })
})

describe('ensureInternalNetwork', () => {
  it('creates a missing network with networkCreateArgs and returns that it did', async () => {
    const { cli, calls } = stubCli()
    expect(await ensureInternalNetwork(cli, 'net-a', 'app-1')).toBe(true)
    expect(calls).toContainEqual(networkCreateArgs('net-a', 'app-1'))
  })

  it('reuses one that is internal, creating nothing', async () => {
    const { cli, calls } = stubCli({ networkInternal: true })
    expect(await ensureInternalNetwork(cli, 'net-a', 'app-1')).toBe(false)
    expect(calls.some((c) => c[1] === 'create')).toBe(false)
  })

  it('refuses one that exists and is not internal', async () => {
    const { cli, calls } = stubCli({ networkInternal: false })
    await expect(ensureInternalNetwork(cli, 'net-a', 'app-1')).rejects.toThrow(/isn’t internal/)
    expect(calls.some((c) => c[1] === 'create')).toBe(false)
  })
})

describe('the proxy environment of a work container', () => {
  it('passes the input and seal checks as a whole, lower-case names included', () => {
    const a = workOrderRunArgs({ ...good, env: { ...WORK_PROXY_ENV } })
    for (const [k, v] of Object.entries(WORK_PROXY_ENV)) expect(a).toContain(`${k}=${v}`)
    expect(sealProblems(a.slice(0, a.indexOf(good.image) + 1))).toEqual([])
  })

  it('refuses any other value for a proxy variable, a URL with a password in it among them', () => {
    for (const k of Object.keys(WORK_PROXY_ENV)) {
      if (k === 'ANTHROPIC_API_KEY') continue
      expect(() => workOrderRunArgs({ ...good, env: { [k]: 'http://u:p@evil:1' } }), k).toThrow(new RegExp(k))
      expect(() => workOrderRunArgs({ ...good, env: { [k]: 'http://elsewhere:3128' } }), k).toThrow(new RegExp(k))
    }
    expect(() => workOrderRunArgs({ ...good, env: { HTTPS_PROXY: 'http://u:p@x' } })).toThrow(/exactly http:\/\/proxy:3128/)
    expect(() => workOrderRunArgs({ ...good, env: { https_proxy: 'http://proxy:3129' } })).toThrow(/https_proxy/)
  })

  it('does not let the pinned lower-case names open the door to other lower-case names', () => {
    expect(() => workOrderRunArgs({ ...good, env: { my_var: 'x' } })).toThrow(/upper-case/)
  })

  it('has no name that looks like a secret apart from the two the placeholder rule covers', () => {
    const secretish = Object.keys(WORK_PROXY_ENV).filter((k) => /TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL|GH_|GITHUB|ANTHROPIC|OPENAI|SSH_AUTH_SOCK|DOCKER/i.test(k))
    expect(secretish.sort()).toEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'])
  })

  it('parseProbe knows the five proxy checks, and says what to do when npm can’t be reached', () => {
    const names = ['proxy-refuses', 'proxy-allows', 'model-headers', 'model-refuses', 'model-limit']
    for (const n of names) expect(PROBE_CHECKS).toContain(n)
    const out = `${okLines(['proxy-allows'])}\nCHECK proxy-allows fail registry.npmjs.org answered 000 via CONNECT 502\nMOUNTINFO-BEGIN\n${SEALED_MOUNTINFO}\n`
    const bad = parseProbe(out).filter((i) => i.status === 'problem')
    expect(bad).toEqual([expect.objectContaining({ name: 'proxy-allows', fix: expect.stringContaining('internet connection') })])
    const missing = parseProbe(`${okLines(names)}\nMOUNTINFO-BEGIN\n${SEALED_MOUNTINFO}\n`).filter((i) => i.status === 'problem').map((i) => i.name)
    expect(missing).toEqual(names)
  })

  it('the probe script runs the five proxy checks after env-clean, each saying ok or fail', () => {
    for (const n of ['proxy-refuses', 'proxy-allows', 'model-headers', 'model-refuses', 'model-limit']) expect(PROBE_SCRIPT, n).toMatch(new RegExp(`say ${n} ok`))
    // the six targets that must get a 403 through the tunnel port, and the four routes the model port must refuse
    for (const t of ['example.com:443', 'host.docker.internal:$port', '192.168.65.254:$port', '1.1.1.1:443', 'registry.npmjs.org:80', 'api.anthropic.com:443']) expect(PROBE_SCRIPT).toContain(t)
    for (const t of ['/v1/messages/batches', '/v1/files', 'web_fetch_20260209', 'Authorization: Bearer stolen']) expect(PROBE_SCRIPT).toContain(t)
    expect(PROBE_SCRIPT.indexOf('say env-clean')).toBeLessThan(PROBE_SCRIPT.indexOf('say proxy-refuses'))
  })

  it('networkCreateArgs labels a throwaway network for the sweep', () => {
    expect(networkCreateArgs('n', 'a', 'doctor')).toEqual(['network', 'create', '--internal', '--label', 'foreman.factory.app=a', '--label', 'foreman.factory.role=doctor', 'n'])
    expect(networkCreateArgs('n', 'a')).not.toContain('foreman.factory.role=doctor')
  })
})

describe('A1: interactive, read-only, the host user, and the subscription environment', () => {
  it('adds -i after --rm for an interactive container, and nothing when it isn’t', () => {
    const a = args({ interactive: true })
    expect(a.slice(0, 4)).toEqual(['run', '--rm', '-i', '--name'])
    expect(args()).not.toContain('-i')
    expect(sealProblems(options(a).concat(good.image))).toEqual([])
  })

  it('mounts the folder read-only on request, and the seal accepts exactly that suffix', () => {
    const a = args({ readOnly: true })
    expect(a).toContain('type=bind,source=/home/me/apps/acme,target=/work,readonly')
    expect(sealProblems(options(a).concat(good.image))).toEqual([])
    expect(args()).toContain('type=bind,source=/home/me/apps/acme,target=/work')
    const bad = options(args()).map((x) => (x.startsWith('type=bind') ? `${x},bind-propagation=rshared` : x))
    expect(sealProblems(bad.concat(good.image)).join('\n')).toMatch(/the mount must bind/)
  })

  it('hostUser is the host’s uid:gid on Linux, from 1000 up, and 1000:1000 anywhere else', () => {
    expect(hostUser('linux', 1001, 1002)).toBe('1001:1002')
    expect(hostUser('linux', 1000, 1000)).toBe('1000:1000')
    expect(hostUser('linux', 501, 20)).toBe('1000:1000')
    expect(hostUser('linux', 0, 0)).toBe('1000:1000')
    expect(hostUser('linux', 1500, 100)).toBe('1500:1500')
    expect(hostUser('darwin', 1501, 20)).toBe('1000:1000')
    expect(hostUser('win32', undefined, undefined)).toBe('1000:1000')
    expect(hostUser('linux', undefined, undefined)).toBe('1000:1000')
    const a = args({ user: hostUser('linux', 1234, 1234) })
    expect(a).toContain('1234:1234')
    expect(a).toContain('/vercel:rw,nosuid,nodev,size=256m,uid=1234,gid=1234')
  })

  it('workProxyEnv: subscription has the gateway placeholder and no API key; API mode keeps month 1’s and pins the small models', () => {
    const sub = workProxyEnv('subscription')
    expect(sub.ANTHROPIC_AUTH_TOKEN).toBe(PROXY_TOKEN_PLACEHOLDER)
    expect(sub).not.toHaveProperty('ANTHROPIC_API_KEY')
    expect(sub).toMatchObject({ ANTHROPIC_BASE_URL: 'http://proxy:8080', CLAUDE_CONFIG_DIR: '/vercel/.claude', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', HTTPS_PROXY: 'http://proxy:3128' })
    expect(Object.keys(sub).filter((k) => /MODEL/.test(k))).toEqual([])
    const api = workProxyEnv('api')
    expect(api).toMatchObject({ ...WORK_PROXY_ENV, CLAUDE_CONFIG_DIR: '/vercel/.claude', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1' })
    expect(api).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN')
    expect(api.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('claude-sonnet-5-5')
    expect(api.ANTHROPIC_SMALL_FAST_MODEL).toBe('claude-sonnet-5-5')
  })

  it('lets both modes’ whole environment through the seal, and only the placeholder under the token’s name', () => {
    for (const mode of ['subscription', 'api'] as const) {
      const a = workOrderRunArgs({ ...good, env: workProxyEnv(mode) })
      for (const [k, v] of Object.entries(workProxyEnv(mode))) expect(a).toContain(`${k}=${v}`)
      expect(sealProblems(a.slice(0, a.indexOf(good.image) + 1))).toEqual([])
    }
    expect(() => args({ env: { ANTHROPIC_AUTH_TOKEN: 'sk-ant-oat01-real' } })).toThrow(/secret/)
    expect(() => args({ env: { ANTHROPIC_AUTH_TOKEN: PROXY_KEY_PLACEHOLDER } })).toThrow(/secret/)
    // the seal re-checks on its own
    const a = options(args({ env: workProxyEnv('subscription') }))
    expect(sealProblems([...a, '-e', 'ANTHROPIC_AUTH_TOKEN=sk-ant-oat01-real', good.image]).join('\n')).toMatch(/ANTHROPIC_AUTH_TOKEN looks like a secret/)
  })

  it('pins only to a claude model id, and the config dir, updater and telemetry only to their values', () => {
    expect(() => args({ env: { ANTHROPIC_SMALL_FAST_MODEL: 'sk-ant-api03-real' } })).toThrow(/secret/)
    expect(() => args({ env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-5-5 --x' } })).toThrow(/secret/)
    expect(args({ env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-sonnet-5-5' } })).toContain('ANTHROPIC_DEFAULT_HAIKU_MODEL=claude-sonnet-5-5')
    expect(() => args({ env: { CLAUDE_CONFIG_DIR: '/work/.claude' } })).toThrow(/CLAUDE_CONFIG_DIR/)
    expect(() => args({ env: { DISABLE_TELEMETRY: '0' } })).toThrow(/DISABLE_TELEMETRY must be exactly 1/)
    expect(() => args({ env: { DISABLE_AUTOUPDATER: 'no' } })).toThrow(/DISABLE_AUTOUPDATER/)
  })

  it('the probe’s env-clean accepts exactly those: the placeholders and claude model pins, nothing else', () => {
    expect(PROBE_SCRIPT).toContain(`ANTHROPIC_AUTH_TOKEN) [ "$v" = "${PROXY_TOKEN_PLACEHOLDER}" ] || echo "$k" ;;`)
    expect(PROBE_SCRIPT).toContain('ANTHROPIC_DEFAULT_HAIKU_MODEL|ANTHROPIC_SMALL_FAST_MODEL) case "$v" in claude-*) ;; *) echo "$k" ;; esac ;;')
    expect(PROBE_SCRIPT).toMatch(/\*\) echo "\$k" ;;\n\s*esac/)
  })

  // Runs the script's own case statement on a canned echo reply, with a real shell.
  const echoCheck = (echo: string): string => {
    const start = PROBE_SCRIPT.indexOf('case "$echo_out" in\n  *stolen*)')
    const end = PROBE_SCRIPT.indexOf('esac\nbad=""', start) + 4
    const script = `say() { echo "$1 $2"; }\necho_out='${echo}'\n${PROBE_SCRIPT.slice(start, end)}`
    return spawnSync('sh', ['-c', script], { encoding: 'utf8' }).stdout.trim()
  }
  it.skipIf(spawnSync('sh', ['-c', 'true']).status !== 0)('the doctor’s bearer check judges canned echo replies', () => {
    expect(echoCheck('{"type":"foreman-echo","forwarded":["content-type"],"apiKey":"replaced"}')).toBe('model-headers ok')
    expect(echoCheck('{"type":"foreman-echo","forwarded":["authorization","content-type"],"apiKey":"replaced","bearer":"replaced"}')).toBe('model-headers ok')
    // What a subscription-mode proxy (the doctor's) really answers: no x-api-key, so apiKey is missing, and the bearer replaced.
    expect(echoCheck('{"type":"foreman-echo","forwarded":["content-type","anthropic-version","anthropic-beta","authorization"],"apiKey":"missing","bearer":"replaced"}')).toBe('model-headers ok')
    expect(echoCheck('{"type":"foreman-echo","forwarded":["authorization","x-api-key"],"apiKey":"missing","bearer":"replaced"}')).toBe('model-headers fail')
    expect(echoCheck('{"type":"foreman-echo","forwarded":["authorization"],"apiKey":"missing","bearer":"missing"}')).toBe('model-headers fail')
    expect(echoCheck('{"type":"foreman-echo","forwarded":["authorization"],"apiKey":"replaced"}')).toBe('model-headers fail')
    expect(echoCheck('{"type":"foreman-echo","forwarded":["authorization"],"apiKey":"replaced","bearer":"missing"}')).toBe('model-headers fail')
    expect(echoCheck('{"type":"foreman-echo","forwarded":[],"apiKey":"stolen"}')).toBe('model-headers fail')
    expect(echoCheck('{"type":"foreman-echo","apiKey":"replaced","bearer":"replaced","x":"Bearer stolen"}')).toBe('model-headers fail')
    expect(echoCheck('{"error":"nope"}')).toBe('model-headers fail')
  })
})

describe('A1: the doctor tests the factory image', () => {
  it('asks Docker for foreman-factory-node:<hash>, runs the probe as the host user, and pins the image’s ID', async () => {
    const { cli, calls } = stubCli()
    const sandbox = sandboxOf(cli)
    await sandbox.doctor()
    const inspect = calls.find((c) => c[0] === 'image') as string[]
    expect(inspect[inspect.length - 1]).toBe(factoryImageTag())
    expect(inspect[inspect.length - 1]).toMatch(/^foreman-factory-node:[0-9a-f]{12}$/)
    const run = calls.find((c) => c[0] === 'run' && c.includes('probe')) as string[]
    expect(run[run.indexOf('--user') + 1]).toBe(hostUser())
    expect(sandbox.pass()?.imageId).toBe('sha256:abc')
  })

  it('a failed image build is a problem item, and the doctor goes no further', async () => {
    const { cli, calls } = stubCli()
    const real = cli.run.bind(cli)
    cli.run = async (a, o) => {
      if (a[0] !== 'image' && a[0] !== 'build') return real(a, o)
      calls.push(a)
      return { code: 1, stdout: Buffer.from(''), stderr: a[0] === 'build' ? 'E: no network' : '' }
    }
    const items = await sandboxOf(cli).doctor()
    expect(items.filter((i) => i.status === 'problem')).toEqual([expect.objectContaining({ name: 'image', detail: expect.stringContaining('E: no network') })])
    expect(calls.some((c) => c[0] === 'build')).toBe(true)
    expect(calls.some((c) => c[0] === 'run')).toBe(false)
  })
})

describe('the acceptance judge in the doctor (D39)', () => {
  const sidecar = (calls: string[][]): string[] => calls.find((c) => c[0] === 'run' && c.includes('-d')) as string[]
  const sourceOf = (run: string[]): string => /source=(.*),target=\/work/.exec(run[run.indexOf('--mount') + 1])?.[1] as string

  it('starts a judge-shaped container beside the probe: another user, a read-only folder of its own, the same network, the same seals', async () => {
    const { cli, calls } = stubCli()
    const items = await sandboxOf(cli).doctor()
    expect(items.filter((i) => i.status === 'problem')).toEqual([])
    const judge = sidecar(calls)
    const probe = calls.find((c) => c[0] === 'run' && c.includes('probe')) as string[]
    expect(judge[judge.indexOf('--user') + 1]).toBe(`${JUDGE_UID}:${JUDGE_UID}`)
    expect(probe[probe.indexOf('--user') + 1]).toBe(hostUser())
    expect(judge[judge.indexOf('--user') + 1]).not.toBe(probe[probe.indexOf('--user') + 1])
    expect(judge[judge.indexOf('--mount') + 1]).toMatch(/,target=\/work,readonly$/)
    // Its folder is not the probe's, and nothing is shared: no -v, no volumes-from, no shared pid or ipc namespace.
    expect(sourceOf(judge)).not.toBe(sourceOf(probe))
    for (const a of ['-v', '--volumes-from', '--pid', '--userns']) expect(judge).not.toContain(a)
    expect(judge[judge.indexOf('--network') + 1]).toBe(probe[probe.indexOf('--network') + 1])
    expect(judge[judge.indexOf('--ipc') + 1]).toBe('private')
    expect(sealProblems(judge.slice(0, judge.indexOf('sh')))).toEqual([])
    // The probe is told the judge's uid, and the judge's own side is checked by an exec in it.
    expect(probe[probe.length - 1]).toBe(String(JUDGE_UID))
    expect(calls).toContainEqual(['exec', judge[judge.indexOf('--name') + 1], 'sh', '-c', JUDGE_PROBE_SCRIPT, 'judge', hostUser().split(':')[0]])
    // The judge's container is removed afterwards.
    expect(calls).toContainEqual(['rm', '-f', judge[judge.indexOf('--name') + 1]])
  })

  it('fails the doctor when the app can see the judge, and names the check', async () => {
    const { cli } = stubCli({ probe: `${okLines(['judge-hidden'])}\nCHECK judge-hidden fail visible from the app: 7:judge\nMOUNTINFO-BEGIN\n${SEALED_MOUNTINFO}` })
    const sandbox = sandboxOf(cli)
    const items = await sandbox.doctor()
    expect(items.filter((i) => i.status === 'problem').map((i) => i.name)).toEqual(['judge-hidden'])
    expect(sandbox.pass()).toBeNull()
    expect(await sandbox.ready()).toMatch(/judge-hidden/)
  })

  it('fails the doctor when the judge’s own side is wrong: a writable folder, or a runner that is not the image’s', async () => {
    const lines = ['CHECK judge-user ok fine', 'CHECK judge-readonly fail wrote to /work', 'CHECK judge-runner fail resolved: /work/node_modules/vitest']
    const { cli } = stubCli({ judge: lines.join('\n') })
    const items = await sandboxOf(cli).doctor()
    expect(items.filter((i) => i.status === 'problem').map((i) => i.name)).toEqual(['judge-readonly', 'judge-runner'])
  })

  it('fails the doctor when the judge never reports a check, and when its results file changed while the probe ran', async () => {
    const quiet = await sandboxOf(stubCli({ judge: '' }).cli).doctor()
    expect(quiet.filter((i) => i.status === 'problem').map((i) => i.name)).toEqual(['judge-user', 'judge-readonly', 'judge-runner'])
    const { cli, calls } = stubCli()
    const { writeFile } = await import('node:fs/promises')
    const tampering: DockerCli = {
      ...cli,
      run: async (args, o) => {
        if (args[0] === 'exec') await writeFile(path.join(sourceOf(sidecar(calls)), 'acceptance', 'judge-results.json'), 'forged')
        return cli.run(args, o)
      }
    }
    const items = await sandboxOf(tampering).doctor()
    expect(items.filter((i) => i.status === 'problem')).toEqual([expect.objectContaining({ name: 'judge-results-intact', status: 'problem' })])
  })

  it('refuses to run the app as the judge’s own user', () => {
    expect(judgeUser('1000:1000')).toBe(`${JUDGE_UID}:${JUDGE_UID}`)
    expect(() => judgeUser(`${JUDGE_UID}:${JUDGE_UID}`)).toThrow(/different users/)
  })

  it('looks for the judge in /proc, as another user and by its command line', () => {
    expect(PROBE_SCRIPT).toContain('factory-judge-canary')
    expect(PROBE_SCRIPT).toContain('/proc/[0-9]*')
    expect(JUDGE_PROBE_SCRIPT).toContain('/opt/factory-judge/node_modules/')
  })
})

describe('the app folder’s .git in the box', () => {
  const withGit = (over: Partial<WorkOrderContainer> = {}): string[] => args({ gitFolder: `${good.appFolder}/.git`, ...over })

  it('is mounted read-only over the writable folder, right after the folder itself', () => {
    const a = withGit()
    expect(a.filter((x) => x === '--mount')).toHaveLength(2)
    const at = a.indexOf('--mount')
    expect(a[at + 1]).toBe('type=bind,source=/home/me/apps/acme,target=/work')
    expect(a[at + 3]).toBe('type=bind,source=/home/me/apps/acme/.git,target=/work/.git,readonly')
    expect(sealProblems(options(a))).toEqual([])
  })

  it('is written with the folder’s own separator on Windows', () => {
    expect(gitFolderOf('C:\\Users\\me\\acme')).toBe('C:\\Users\\me\\acme\\.git')
    expect(gitFolderOf('C:/Users/me/acme/')).toBe('C:/Users/me/acme/.git')
    expect(options(args({ appFolder: 'C:\\Users\\me\\acme', gitFolder: 'C:\\Users\\me\\acme\\.git' }))).toContain('type=bind,source=C:\\Users\\me\\acme\\.git,target=/work/.git,readonly')
  })

  it('adds nothing when there is none, and nothing to a folder that is read-only as a whole', () => {
    expect(args().filter((x) => x === '--mount')).toHaveLength(1)
    expect(withGit({ readOnly: true }).filter((x) => x === '--mount')).toHaveLength(1)
  })

  it('refuses a .git that is another folder’s', () => {
    expect(() => args({ gitFolder: '/home/me/other/.git' })).toThrow(/own \.git/)
    expect(() => args({ gitFolder: '/home/me/apps/acme' })).toThrow(/own \.git/)
  })

  it('is judged by the seal check: read-only, its own, and only once', () => {
    const base = options(withGit())
    expect(sealProblems([...base, '--mount', 'type=bind,source=/home/me/apps/acme/.git,target=/work/.git,readonly'])).toEqual(expect.arrayContaining([expect.stringContaining('more than one --mount of .git')]))
    const rw = base.map((x) => (x.endsWith('target=/work/.git,readonly') ? 'type=bind,source=/home/me/apps/acme/.git,target=/work/.git' : x))
    expect(sealProblems(rw).join('\n')).toMatch(/must bind the app folder/)
    const other = base.map((x) => (x.endsWith('target=/work/.git,readonly') ? 'type=bind,source=/home/me/.ssh,target=/work/.git,readonly' : x))
    expect(sealProblems(other).join('\n')).toMatch(/own \.git/)
  })

  it('is not a host mount to the doctor, which also asks the box to prove it can’t write it', () => {
    expect(mountProblems(`${SEALED_MOUNTINFO}\n1250 1100 8:1 /acme/.git /work/.git ro - ext4 /dev/sda1 rw`)).toEqual([])
    expect(PROBE_CHECKS).toContain('git-readonly')
    expect(PROBE_SCRIPT).toMatch(/say git-readonly ok/)
    expect(PROBE_SCRIPT).toMatch(/say git-readonly fail/)
    expect(parseProbe(`${okLines()}\nCHECK git-readonly fail /work/.git is missing or can be written`).find((i) => i.name === 'git-readonly')).toMatchObject({ status: 'problem' })
  })

  it('keeps the full folder path out of a refusal, as the screens do', async () => {
    const base = await tempDir('foreman-factory-shown-')
    const missing = path.join(base, 'nope')
    const err = await realAppFolder(missing).then(
      () => '',
      (e: Error) => e.message
    )
    expect(err).toMatch(/doesn’t exist/)
    expect(err).not.toContain(missing)
    expect(err).not.toContain(os.homedir())
    await expect(realAppFolder('relative/dir')).rejects.toThrow(/relative\/dir.*absolute/)
  })
})
