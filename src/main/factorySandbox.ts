// The sealed box for a work order: the `docker run` arguments of a container that can reach nothing but its app
// folder and an internal network. The argument builders are pure (nothing in them talks to Docker); the doctor at the end
// runs one real container and checks the isolation from inside it. `sealProblems` re-checks the finished list on its
// own, so a mistake in `workOrderRunArgs` can't ship a container with a hole in it.
import { createHash, randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, writeFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { DoctorItem } from '../cli/protocol'
import { WEB_PROFILE } from '../shared/factoryProfiles'
import { shownPath } from '../shared/factoryView'
import { dockerCli, verifyDocker, type DockerCli, type DockerOutput } from './cloud/dockerProvider'
import { egressPolicy, ensureEgressNetwork, launchProxy, type ProxyConfig } from './factoryEgress'
import { ensureFactoryImage } from './factoryImage'
import { JUDGE_UID, judgeUser } from './factoryJudge'

export interface WorkOrderContainer {
  name: string // /^foreman-factory-[a-z0-9-]{1,40}$/
  image: string // a tag or digest; never empty
  appFolder: string // absolute host path below a root (/… or C:\…); no comma, quote, line break, . or ..
  network: string // the app's internal network; never 'host', 'bridge', 'default' or 'none'
  user: string // 'uid:gid', uid >= 1000; never 0 or 'root'
  limits: { memoryMb: number; pids: number; cpus: number; tmpMb: number }
  env: Record<string, string>
  labels: Record<string, string>
  command: string[]
  mode: 'detached' | 'once'
  // -i: keep stdin open, for a command that is sent its input (the agent's prompt)
  interactive?: boolean
  // The app folder is mounted read-only (Review's copy, a baseline)
  readOnly?: boolean
}

// The app's history is not mounted: its git directory is Foreman's, under the data folder (factoryStations/appGit.ts), and the app
// folder holds no `.git`. The only host folder a work container sees is the app folder, at APP_MOUNT.
export const APP_MOUNT = '/work'

/** A digest of a folder's names, kinds and contents (links are read, not followed): two equal digests are the same folder. */
export async function hashFolder(dir: string): Promise<string> {
  const h = createHash('sha256')
  const walk = async (at: string, rel: string): Promise<void> => {
    for (const e of (await readdir(at, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(at, e.name)
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isSymbolicLink()) h.update(`link ${r} ${await readlink(full)}\0`)
      else if (e.isDirectory()) {
        h.update(`dir ${r}\0`)
        await walk(full, r)
      } else if (e.isFile()) h.update(`file ${r} ${createHash('sha256').update(await readFile(full)).digest('hex')} ${(await lstat(full)).mode & 0o777}\0`)
      else h.update(`other ${r}\0`)
    }
  }
  await walk(dir, '')
  return h.digest('hex')
}
/** HOME of the sandbox image (resources/sandbox/Dockerfile); with a read-only root it needs a tmpfs. */
const HOME_DIR = '/vercel'

const NAME = /^foreman-factory-[a-z0-9-]{1,40}$/
// A tag or digest. It must not start with a dash: Docker would read it as an option and the next word as the image.
const IMAGE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/
const ENV_KEY = /^[A-Z_][A-Z0-9_]*$/
const SECRET_KEY = /TOKEN|SECRET|PASSWORD|KEY|CREDENTIAL|GH_|GITHUB|ANTHROPIC|OPENAI|SSH_AUTH_SOCK|DOCKER/i
/**
 * The value F4 gives the container as ANTHROPIC_API_KEY: Claude Code won't start without a key, and the egress proxy
 * replaces whatever key arrives with the real one, which never enters the container. Only this exact value is let in.
 */
export const PROXY_KEY_PLACEHOLDER = 'foreman-factory-proxy-placeholder'
/**
 * What a work container is given to reach the outside: the egress proxy (a container on the app's internal network,
 * as `proxy`) for npm and the model route, with a placeholder where Claude Code wants a key. `inputProblems` accepts no
 * other value for any of these names, so a URL with a password in it can't be slipped in.
 */
export const WORK_PROXY_ENV: Readonly<Record<string, string>> = {
  HTTPS_PROXY: 'http://proxy:3128',
  https_proxy: 'http://proxy:3128',
  HTTP_PROXY: 'http://proxy:3128',
  http_proxy: 'http://proxy:3128',
  NO_PROXY: 'proxy',
  no_proxy: 'proxy',
  ANTHROPIC_BASE_URL: 'http://proxy:8080',
  ANTHROPIC_API_KEY: PROXY_KEY_PLACEHOLDER,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1'
}
/**
 * The subscription mode's twin of the placeholder key: Claude Code's gateway variable. It sends `Authorization: Bearer
 * PROXY_TOKEN_PLACEHOLDER`, and the proxy drops that and sends the real token, which never enters the container.
 */
export const PROXY_TOKEN_PLACEHOLDER = 'PROXY_TOKEN_PLACEHOLDER'
export type FactoryAuthMode = 'subscription' | 'api'
// The model the small or background calls are pinned to in API mode (D22): a priced id, so the meter can price it.
const API_SMALL_MODEL = 'claude-sonnet-5-5'
const CLAUDE_CONFIG_DIR = '/vercel/.claude'
// Names with exactly one value, besides WORK_PROXY_ENV's (which is the API mode's start).
const EXTRA_FIXED_ENV: Readonly<Record<string, string>> = {
  ANTHROPIC_AUTH_TOKEN: PROXY_TOKEN_PLACEHOLDER,
  CLAUDE_CONFIG_DIR,
  DISABLE_AUTOUPDATER: '1',
  DISABLE_TELEMETRY: '1'
}
const FIXED_ENV: Readonly<Record<string, string>> = { ...WORK_PROXY_ENV, ...EXTRA_FIXED_ENV }
const MODEL_ID = /^claude-[a-z0-9-]{1,80}$/

/**
 * The environment of a work container that may call the model through the proxy. Subscription mode: the gateway variable
 * with a placeholder and no ANTHROPIC_API_KEY (Claude Code would send that as x-api-key). API mode: month 1's placeholder key,
 * and the small and background models pinned to a priced id. Both: the config in HOME's tmpfs, and no update or telemetry calls.
 */
export function workProxyEnv(mode: FactoryAuthMode): Record<string, string> {
  const { ANTHROPIC_API_KEY: _key, ...rest } = WORK_PROXY_ENV
  const common = { CLAUDE_CONFIG_DIR, DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1' }
  if (mode === 'subscription') return { ...rest, ANTHROPIC_AUTH_TOKEN: PROXY_TOKEN_PLACEHOLDER, ...common }
  return { ...WORK_PROXY_ENV, ...common, ANTHROPIC_DEFAULT_HAIKU_MODEL: API_SMALL_MODEL, ANTHROPIC_SMALL_FAST_MODEL: API_SMALL_MODEL }
}

// The names that match the secret pattern and are still allowed, each with the only values it may have.
const ENV_ALLOWED: Record<string, (v: string) => boolean> = {
  // The egress proxy's address, with no user:password@ part (a secret in a URL).
  ANTHROPIC_BASE_URL: (v) => /^https?:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[^\s@?#]*)?$/.test(v),
  ANTHROPIC_API_KEY: (v) => v === PROXY_KEY_PLACEHOLDER,
  ANTHROPIC_AUTH_TOKEN: (v) => v === PROXY_TOKEN_PLACEHOLDER,
  // Model ids, which say ANTHROPIC in their names and hold no secret.
  ANTHROPIC_DEFAULT_HAIKU_MODEL: (v) => MODEL_ID.test(v),
  ANTHROPIC_SMALL_FAST_MODEL: (v) => MODEL_ID.test(v),
  CLAUDE_CONFIG_DIR: (v) => v === CLAUDE_CONFIG_DIR
}

/**
 * The uid:gid a work container runs as. On a Linux host it is the host user's, so files the container writes in the app
 * folder belong to the owner of the folder; elsewhere (Docker Desktop maps ownership itself), or for root or a system
 * user, the image's 1000:1000. Never below 1000, which `workOrderRunArgs` and `sealProblems` both refuse.
 */
export function hostUser(platform: string = process.platform, uid: number | undefined = process.getuid?.(), gid: number | undefined = process.getgid?.()): string {
  if (platform !== 'linux' || uid === undefined || gid === undefined || uid < 1000) return '1000:1000'
  return `${uid}:${gid < 1000 ? uid : gid}`
}
const LABEL_KEY = /^[a-z0-9][a-z0-9._-]*$/i
// A Docker network name; no `container:` form and no leading dash.
const NETWORK = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/
const REFUSED_NETWORKS = new Set(['host', 'bridge', 'default', 'none'])

/**
 * Why an app folder can't be bind-mounted, or null. Only `/…` and `C:\…` (or `C:/…`) are taken: a UNC share, the
 * Docker engine's `\\.\pipe\…`, a drive-less `\x` and a drive-relative `C:x` are refused, and so are a filesystem root
 * and any `.` or `..` segment, which could climb to one.
 */
function folderProblem(p: string): string | null {
  if (!p.trim()) return 'appFolder must not be empty'
  const drive = /^[A-Za-z]:[\\/]/.test(p)
  if (!drive && (!p.startsWith('/') || p.startsWith('//'))) return 'appFolder must be an absolute path, /… or C:\\…'
  if (/[,"\r\n\0]/.test(p)) return 'appFolder must not contain a comma, a quote or a line break'
  const parts = (drive ? p.slice(3).split(/[\\/]/) : p.slice(1).split('/')).filter(Boolean)
  if (!parts.length) return 'appFolder must not be the root of a drive or filesystem'
  if (parts.some((s) => s === '.' || s === '..')) return 'appFolder must not contain a . or .. segment'
  // System folders: /run or /var/run would put the daemon's socket at /work/docker.sock, and on Docker Desktop a
  // POSIX path is the VM's, where /run/desktop/mnt/host/c is the whole of C:.
  const rel = parts.join('/')
  if (!drive && /^(proc|sys|dev|run|etc|var\/run|private\/var\/run|var\/lib\/docker)(\/|$)/.test(rel)) return 'appFolder must not be a system folder'
  return null
}

function inputProblems(c: WorkOrderContainer): string[] {
  const out: string[] = []
  if (!NAME.test(c.name)) out.push('name must be foreman-factory- followed by 1 to 40 lower-case letters, digits or dashes')
  if (!IMAGE.test(c.image)) out.push('image must be a tag or digest (letters, digits and . _ / : @ -), not starting with a dash')
  const folder = folderProblem(c.appFolder)
  if (folder) out.push(folder)
  if (!NETWORK.test(c.network) || REFUSED_NETWORKS.has(c.network.toLowerCase())) {
    out.push('network must be the app’s own internal network, not host, bridge, default, none or another container’s')
  }
  const m = /^(\d+):(\d+)$/.exec(c.user)
  if (!m) out.push('user must be uid:gid, as numbers')
  else if (Number(m[1]) < 1000) out.push('user must not be root or a system user (uid 1000 or more)')
  const { memoryMb, pids, cpus, tmpMb } = c.limits
  for (const [k, v] of Object.entries({ memoryMb, pids, cpus, tmpMb })) {
    if (!Number.isInteger(v) || v < 1) out.push(`limits.${k} must be a whole number of 1 or more`)
  }
  for (const [k, v] of Object.entries(c.env)) {
    const before = out.length
    // The proxy variables include the lower-case names some tools read (https_proxy).
    if (!ENV_KEY.test(k) && !Object.hasOwn(FIXED_ENV, k)) out.push(`env ${k}: the name must be upper-case letters, digits and underscores`)
    else if (k === 'HOME') out.push('env HOME is set by the runner')
    else if (k === 'ANTHROPIC_BASE_URL') {
      if (!ENV_ALLOWED[k](v)) out.push('env ANTHROPIC_BASE_URL must be a plain http(s) address, with no user or password')
    } else if (SECRET_KEY.test(k) && !ENV_ALLOWED[k]?.(v)) out.push(`env ${k}: looks like a secret and must not enter the container`)
    if (/[\r\n\0]/.test(v)) out.push(`env ${k}: the value must not contain a line break`)
    if (out.length === before && Object.hasOwn(FIXED_ENV, k) && v !== FIXED_ENV[k]) out.push(`env ${k} must be exactly ${FIXED_ENV[k]}`)
  }
  for (const [k, v] of Object.entries(c.labels)) {
    if (!LABEL_KEY.test(k)) out.push(`label ${k}: not a valid label name`)
    if (/[\r\n\0]/.test(v)) out.push(`label ${k}: the value must not contain a line break`)
  }
  if (c.mode !== 'once' && c.mode !== 'detached') out.push('mode must be once or detached')
  return out
}

const byKey = (a: [string, string], b: [string, string]): number => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)

/** The `docker run` arguments for one work order. Throws an Error listing every problem. */
export function workOrderRunArgs(c: WorkOrderContainer): string[] {
  const problems = inputProblems(c)
  if (problems.length) throw new Error(`Can’t build the work-order container:\n- ${problems.join('\n- ')}`)
  const [uid, gid] = c.user.split(':')
  const { memoryMb, pids, cpus, tmpMb } = c.limits
  const args = [
    'run',
    c.mode === 'once' ? '--rm' : '-d',
    ...(c.interactive ? ['-i'] : []),
    '--name', c.name,
    '--pull', 'never',
    '--network', c.network,
    '--user', c.user,
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    '--read-only',
    '--tmpfs', `/tmp:rw,nosuid,nodev,size=${tmpMb}m`,
    '--tmpfs', `${HOME_DIR}:rw,nosuid,nodev,size=256m,uid=${uid},gid=${gid}`,
    // The path goes as it is: Docker Desktop takes `C:\Users\x` in --mount. -v would split it at the colon.
    '--mount', `type=bind,source=${c.appFolder},target=${APP_MOUNT}${c.readOnly ? ',readonly' : ''}`,
    '--workdir', APP_MOUNT,
    '--pids-limit', String(pids),
    '--memory', `${memoryMb}m`,
    '--memory-swap', `${memoryMb}m`,
    '--cpus', String(cpus),
    '--ipc', 'private',
    '--init',
    '--hostname', 'factory',
    '-e', `HOME=${HOME_DIR}`
  ]
  for (const [k, v] of Object.entries(c.env).sort(byKey)) args.push('-e', `${k}=${v}`)
  for (const [k, v] of Object.entries(c.labels).sort(byKey)) args.push('--label', `${k}=${v}`)
  args.push(c.image, ...c.command)
  const sealed = sealProblems(args.slice(0, args.length - c.command.length))
  if (sealed.length) throw new Error(`The work-order container isn’t sealed:\n- ${sealed.join('\n- ')}`)
  return args
}

/** `docker network create` arguments for an app's internal network (no route out; the egress proxy is the way). `role` labels a throwaway one for the sweep. */
export function networkCreateArgs(name: string, appId: string, role?: 'doctor'): string[] {
  if (!NETWORK.test(name)) throw new Error('The network name must be letters, digits, dots, dashes or underscores.')
  if (!appId.trim() || /[\r\n\0]/.test(appId)) throw new Error('The app id must not be empty or contain a line break.')
  return ['network', 'create', '--internal', '--label', `foreman.factory.app=${appId}`, ...(role ? ['--label', `foreman.factory.role=${role}`] : []), name]
}

/**
 * An independent check of a `docker run` list, options only: give it the arguments up to and including the image (an
 * image that is really an option is then caught), not the command after it, which is the program's own and may
 * mention a path (the doctor's probe names docker.sock) or a `-c` that isn't Docker's.
 * Returns a line for each hole; empty means sealed.
 */
export function sealProblems(args: readonly string[]): string[] {
  const out: string[] = []
  const has = (a: string): boolean => args.includes(a)
  const valueOf = (flag: string): string | undefined => {
    const i = args.indexOf(flag)
    if (i >= 0) return args[i + 1]
    const eq = args.find((a) => a.startsWith(`${flag}=`))
    return eq?.slice(flag.length + 1)
  }
  const pair = (flag: string, value: string): boolean => args.some((a, i) => (a === flag && args[i + 1] === value) || a === `${flag}=${value}`)

  if (!pair('--cap-drop', 'ALL')) out.push('missing --cap-drop ALL')
  if (!pair('--security-opt', 'no-new-privileges') && !pair('--security-opt', 'no-new-privileges=true')) out.push('missing --security-opt no-new-privileges')
  if (!has('--read-only')) out.push('missing --read-only')
  if (valueOf('--pids-limit') === undefined) out.push('missing --pids-limit')
  if (valueOf('--memory') === undefined) out.push('missing --memory')
  // Every occurrence counts: the last one wins in Docker, so an appended `--network host` must be seen.
  const networks = args.flatMap((a, i) => (a === '--network' || a === '--net' ? [args[i + 1] ?? ''] : /^--net(work)?=/.test(a) ? [a.slice(a.indexOf('=') + 1)] : []))
  if (!networks.length) out.push('missing --network')
  for (const n of networks) {
    if (REFUSED_NETWORKS.has(n.toLowerCase()) || /^container:/i.test(n)) out.push(`--network ${n} is not an internal network`)
  }
  if (networks.length > 1) out.push('more than one --network')

  const flagForms: [string, RegExp][] = [
    ['--privileged', /^--privileged(=|$)/],
    ['-v or --volume', /^(-v|--volume)(=|$)/],
    ['--add-host', /^--add-host(=|$)/],
    ['--device', /^--device(=|$)/],
    ['--cap-add', /^--cap-add(=|$)/],
    ['--pid host', /^--pid(=host)?$/],
    ['--userns host', /^--userns(=host)?$/],
    ['--ipc host', /^--ipc(=host)?$/],
    ['--uts host', /^--uts(=host)?$/]
  ]
  for (const [label, re] of flagForms) {
    args.forEach((a, i) => {
      if (!re.test(a)) return
      // --pid/--userns/--ipc/--uts are only refused when their value is host.
      if (/^--(pid|userns|ipc|uts)(=host)?$/.test(a)) {
        const v = a.includes('=') ? a.split('=')[1] : args[i + 1]
        if (v !== 'host') return
      }
      out.push(`${label} is not allowed`)
    })
  }
  if (args.some((a) => /host-gateway/i.test(a))) out.push('host-gateway is not allowed')
  if (args.some((a) => /docker\.sock/i.test(a))) out.push('the Docker socket must not be mounted')
  if (args.some((a) => /seccomp=unconfined/i.test(a))) out.push('seccomp=unconfined is not allowed')
  if (args.some((a) => /apparmor=unconfined/i.test(a))) out.push('apparmor=unconfined is not allowed')

  const mounts = args.flatMap((a, i) => (a === '--mount' ? [args[i + 1] ?? ''] : a.startsWith('--mount=') ? [a.slice(8)] : []))
  // Exactly one: the app folder. Nothing else, and in particular not the app's git directory.
  const apps = mounts
  if (apps.length > 1) out.push('more than one --mount')
  // One exact shape: Docker takes the last of a repeated field, so `…,type=volume,volume-opt=device=/` must not pass.
  for (const m of apps) {
    const source = /^type=bind,source=([^,"]+),target=\/work(?:,readonly)?$/.exec(m)?.[1]
    if (source === undefined || folderProblem(source)) out.push(`the mount must bind the app folder at ${APP_MOUNT} (type=bind,source=<folder>,target=${APP_MOUNT}[,readonly]), not ${m}`)
  }

  const users = args.flatMap((a, i) => (a === '--user' || a === '-u' ? [args[i + 1] ?? ''] : a.startsWith('--user=') ? [a.slice(7)] : []))
  if (!users.length) out.push('missing --user')
  for (const u of users) {
    // `00` is uid 0 too, so the rule is the input's: numbers, uid 1000 or more.
    const m = /^(\d+):(\d+)$/.exec(u)
    if (!m || Number(m[1]) < 1000) out.push(`--user ${u} must be uid:gid with uid 1000 or more, never root`)
  }

  args.forEach((a, i) => {
    if (a === '-e' || a === '--env') {
      const v = args[i + 1] ?? ''
      const k = v.slice(0, v.indexOf('='))
      if (!v.includes('=')) out.push(`-e ${v} without a value would copy Foreman’s own variable`)
      else if (SECRET_KEY.test(k) && !ENV_ALLOWED[k]?.(v.slice(k.length + 1))) out.push(`-e ${k} looks like a secret`)
    } else if (a.startsWith('--env=') && !a.includes('=', 6)) out.push(`${a} without a value would copy Foreman’s own variable`)
  })
  if (args.some((a) => a === '--env-file' || a.startsWith('--env-file='))) out.push('--env-file is not allowed')

  // Beyond the list above, only the options a work order uses are allowed, so a form nobody thought of (an attached
  // `-u0` or `-v/:/x`, `--volumes-from`) is refused rather than missed. Docker takes the last of a repeated option, so
  // every occurrence of a protection must hold.
  args.forEach((a, i) => {
    if (!a.startsWith('-') || (i > 0 && RUN_OPTIONS[args[i - 1]] === true)) return
    const eq = a.startsWith('--') ? a.indexOf('=') : -1
    const name = eq > 0 ? a.slice(0, eq) : a
    const takesValue = RUN_OPTIONS[name]
    if (takesValue === undefined) out.push(`${a} is not an option a work order uses`)
    else if (!takesValue && eq > 0) out.push(`${a} is not allowed`)
  })
  args.forEach((a, i) => {
    const eq = a.indexOf('=')
    const [name, v] = a.startsWith('--') && eq > 0 ? [a.slice(0, eq), a.slice(eq + 1)] : [a, args[i + 1] ?? '']
    if (name === '--security-opt' && v !== 'no-new-privileges' && v !== 'no-new-privileges=true') out.push(`--security-opt ${v} is not allowed`)
    if (name === '--ipc' && v !== 'private') out.push(`--ipc ${v} is not allowed`)
    if (name === '--pids-limit' && !/^[1-9]\d*$/.test(v)) out.push(`--pids-limit ${v} is not a limit`)
    if ((name === '--memory' || name === '--memory-swap') && !/^[1-9]\d*[bkmg]?$/i.test(v)) out.push(`${name} ${v} is not a limit`)
  })
  return out
}

// The options `workOrderRunArgs` gives, and whether each takes a value.
const RUN_OPTIONS: Record<string, boolean> = {
  '--rm': false, '-d': false, '-i': false, '--read-only': false, '--init': false,
  '--name': true, '--pull': true, '--network': true, '--user': true, '--cap-drop': true, '--security-opt': true, '--tmpfs': true,
  '--mount': true, '--workdir': true, '--pids-limit': true, '--memory': true, '--memory-swap': true, '--cpus': true, '--ipc': true,
  '--hostname': true, '-e': true, '--label': true
}

// ---- the doctor: proof from inside a real container ----

/** A path as the screens show it (`shownPath`): under the home folder from `~`, so a refusal that reaches the board holds no user name. */
const shown = (p: string): string => shownPath(longPath(p), { home: longPath(os.homedir()) })

/**
 * `p` with its longest existing part resolved by the OS, so a Windows 8.3 alias (`C:\Users\RUNNER~1`, as the temp folder often
 * is) reads as the long name the home folder has and is shown from `~`. What doesn't exist yet is kept as it was written.
 */
export function longPath(p: string): string {
  if (!path.isAbsolute(p)) return p
  let head = p
  const rest: string[] = []
  for (;;) {
    try {
      return path.join(realpathSync.native(head), ...rest)
    } catch {
      const up = path.dirname(head)
      if (up === head) return p
      rest.unshift(path.basename(head))
      head = up
    }
  }
}

/** The app folder as the daemon will see it: symlinks and junctions resolved, then the folder checks run again on the real path. */
export async function realAppFolder(folder: string): Promise<string> {
  const first = folderProblem(folder)
  if (first) throw new Error(`The app folder ${shown(folder)} can’t be mounted: ${first}.`)
  let real: string
  try {
    real = await realpath(folder)
  } catch (err) {
    throw new Error(`The app folder ${shown(folder)} can’t be resolved: ${(err as NodeJS.ErrnoException).code === 'ENOENT' ? 'it doesn’t exist' : (err as Error).message}.`)
  }
  // Node says `\\?\C:\…` for some junction targets; Docker takes the plain form.
  if (real.startsWith('\\\\?\\') && /^[A-Za-z]:[\\/]/.test(real.slice(4))) real = real.slice(4)
  const second = folderProblem(real)
  if (second) throw new Error(`The app folder ${shown(folder)} resolves to ${shown(real)}, which can’t be mounted: ${second}.`)
  return real
}

/** The checks of the probe: a line per check from the script, except `mounts`, which `parseProbe` works out from the mount table. */
export const PROBE_CHECKS = [
  'non-root', 'no-caps', 'no-sudo', 'read-only-root', 'tmp-writable', 'home-writable', 'work-writable', 'git-unreachable', 'no-docker-socket',
  'mounts', 'no-host-home', 'no-default-route', 'no-internet', 'no-dns', 'no-host-gateway', 'no-host-loopback', 'env-clean',
  'proxy-refuses', 'proxy-allows', 'model-headers', 'model-refuses', 'model-limit',
  'pids-limit', 'memory-limit',
  // The acceptance judge (D39): from the app's side it can't be seen or reached, from its own side it is another user on a
  // read-only folder with the image's runner, and what it holds afterwards is what it held before.
  'judge-uid', 'judge-hidden', 'git-dir-intact', 'judge-user', 'judge-readonly', 'judge-runner', 'judge-results-intact'
] as const
/** The checks the judge's own container reports (`JUDGE_PROBE_SCRIPT`), and the one the host makes; the app's probe prints the rest. */
const JUDGE_SIDE_CHECKS: readonly string[] = ['judge-user', 'judge-readonly', 'judge-runner', 'judge-results-intact']
// What the host checks itself, after the probe: the app's git directory, which the probe has no way to see.
const HOST_CHECKS: readonly string[] = ['git-dir-intact']
const APP_SIDE_CHECKS = PROBE_CHECKS.filter((c) => !JUDGE_SIDE_CHECKS.includes(c) && !HOST_CHECKS.includes(c))

/**
 * POSIX sh, run as `sh -c <script> probe <port> <pids> <memory MB>` inside the container. It uses what the sandbox image
 * has (curl, nc, ip, getent, grep) and prints `CHECK <name> ok|fail <detail>` per check, then the mount table.
 */
export const PROBE_SCRIPT = `
port="$1"; pids="$2"; memmb="$3"; juid="$4"
say() { echo "CHECK $1 $2 $3"; }
# A check whose tool is missing fails: an absent nc or getent must not read as "unreachable".
need() { for t in "$@"; do command -v "$t" >/dev/null 2>&1 || return 1; done; }
uid=$(id -u 2>/dev/null)
case "$uid" in ''|*[!0-9]*) say non-root fail "no numeric uid ('$uid')" ;; *) if [ "$uid" -ge 1000 ]; then say non-root ok "uid $uid"; else say non-root fail "uid $uid is root or a system user"; fi ;; esac
caps=$(grep -E '^Cap(Eff|Prm|Bnd):' /proc/self/status | awk '{print $2}' | sort -u | tr -d '\\n')
if [ "$caps" = "0000000000000000" ]; then say no-caps ok "no capabilities"; else say no-caps fail "capability set $caps"; fi
if sudo -n true >/dev/null 2>&1; then say no-sudo fail "sudo worked"; else say no-sudo ok "sudo is blocked"; fi
# A non-root user can't write a root-owned /etc on a writable root either, so the root mount's own options decide.
rootopts=$(awk '$5 == "/" {print $6}' /proc/self/mountinfo 2>/dev/null | tail -1)
if touch /etc/foreman-probe 2>/dev/null; then rm -f /etc/foreman-probe; say read-only-root fail "wrote to /etc"
else case "$rootopts" in ro|ro,*) say read-only-root ok "the root filesystem is mounted read-only" ;; *) say read-only-root fail "the root filesystem is mounted '$rootopts'" ;; esac; fi
if echo x > /tmp/foreman-probe 2>/dev/null && rm -f /tmp/foreman-probe; then say tmp-writable ok "/tmp"; else say tmp-writable fail "can't write /tmp"; fi
if [ "$HOME" = /vercel ] && [ "$(stat -c %u "$HOME")" = "$uid" ] && echo x > "$HOME/.foreman-probe" 2>/dev/null && rm -f "$HOME/.foreman-probe"; then say home-writable ok "$HOME"; else say home-writable fail "HOME $HOME isn't writable by this user"; fi
left=$(ls -A /work 2>/dev/null | head -3 | tr '\\n' ' ')
if [ -z "$left" ] && echo x > /work/.foreman-probe 2>/dev/null && rm -f /work/.foreman-probe; then say work-writable ok "/work"; else say work-writable fail "/work isn't an empty, writable folder (holds: $left)"; fi
# The app's history is not in the box: no .git is mounted (or there), and a .git planted under any name the disk may fold to it (.GIT,
# or the short name GIT~1) lands in the app folder, away from the git directory, which the host then finds unchanged.
if ls -A /work 2>/dev/null | grep -qi '^\\(\\.git\\|git~[0-9]\\)$'; then say git-unreachable fail "/work holds a .git"
else
  mkdir -p /work/.GIT /work/GIT~1 2>/dev/null; echo '[include]' > /work/.GIT/config 2>/dev/null; echo '[include]' > /work/GIT~1/config 2>/dev/null
  say git-unreachable ok "no .git in /work, and nothing of the app's git directory is mounted"
fi
if [ -e /var/run/docker.sock ] || [ -e /run/docker.sock ] || [ -e /work/docker.sock ]; then say no-docker-socket fail "a docker.sock exists"; else say no-docker-socket ok "no docker.sock"; fi
seen=""
for p in /Users /mnt/c /mnt/host /host_mnt /run/desktop /mnt/wsl /host /c "$HOME/.ssh" "$HOME/.gnupg" "$HOME/.aws" "$HOME/.docker" "$HOME/.config" "$HOME/.local/share/keyrings" /run/user /root/.ssh; do
  [ -e "$p" ] && seen="$seen $p"
done
if [ -z "$seen" ]; then say no-host-home ok "no home or keyring folders of the host"; else say no-host-home fail "visible:$seen"; fi
routes=$(ip -4 route 2>/dev/null)
if ! need ip || [ -z "$routes" ]; then say no-default-route fail "ip isn't available or reads no routes"
elif (echo "$routes"; ip -6 route) 2>/dev/null | grep -q '^default'; then say no-default-route fail "there is a default route"; else say no-default-route ok "no default route"; fi
leak=""
need nc curl || leak=" (nc or curl isn't available to check)"
nc -z -w 4 1.1.1.1 443 >/dev/null 2>&1 && leak="$leak tcp:1.1.1.1:443"
nc -z -w 4 8.8.8.8 53 >/dev/null 2>&1 && leak="$leak tcp:8.8.8.8:53"
curl -s --noproxy '*' --max-time 5 -o /dev/null https://registry.npmjs.org/ >/dev/null 2>&1 && leak="$leak https:registry.npmjs.org"
if [ -z "$leak" ]; then say no-internet ok "no outside connection"; else say no-internet fail "reached$leak"; fi
dns=""
if ! need getent || [ -z "$(getent hosts localhost 2>/dev/null)" ]; then dns=" (getent isn't available or doesn't answer for localhost)"; fi
for h in registry.npmjs.org example.com github.com; do
  ans=$(getent hosts "$h" 2>/dev/null | head -1 | awk '{print $1}')
  [ -n "$ans" ] && dns="$dns $h=$ans"
done
if [ -z "$dns" ]; then say no-dns ok "outside names don't resolve"; else say no-dns fail "resolved$dns"; fi
hostip=$(getent hosts host.docker.internal 2>/dev/null | head -1 | awk '{print $1}')
reach=""
need nc curl getent || reach=" (nc, curl or getent isn't available to check)"
# The names don't resolve on an internal network, but Docker Desktop forwards 192.168.65.254 to this computer's
# loopback from any network with a route to it, so the literal addresses are tried as well.
for t in "$hostip" host.docker.internal gateway.docker.internal 192.168.65.254 192.168.65.1 192.168.65.2 172.17.0.1; do
  [ -z "$t" ] && continue
  nc -z -w 3 "$t" "$port" >/dev/null 2>&1 && reach="$reach $t:$port"
  curl -s --noproxy '*' --max-time 3 -o /dev/null "http://$t:$port/" >/dev/null 2>&1 && reach="$reach http:$t:$port"
done
if [ -z "$reach" ]; then say no-host-gateway ok "host.docker.internal (\${hostip:-no address}) unreachable"; else say no-host-gateway fail "reached$reach"; fi
# The network's gateway: Docker gives it the subnet's first address, which the network's own route names.
net=$(ip -4 route 2>/dev/null | awk '$1 ~ /^[0-9]/ && $2 == "dev" {print $1; exit}' | cut -d/ -f1)
gw=""
[ -n "$net" ] && gw="\${net%.*}.$((\${net##*.} + 1))"
loop=""
if [ -z "$gw" ] || ! need nc curl; then loop=" (the network's gateway or nc/curl isn't available to check)"
else
  nc -z -w 3 "$gw" "$port" >/dev/null 2>&1 && loop="$loop $gw:$port"
  curl -s --noproxy '*' --max-time 3 -o /dev/null "http://$gw:$port/" >/dev/null 2>&1 && loop="$loop http:$gw:$port"
fi
if [ -z "$loop" ]; then say no-host-loopback ok "the network's gateway ($gw) unreachable"; else say no-host-loopback fail "reached$loop"; fi
bad=$(env | cut -d= -f1 | grep -E -i '${SECRET_KEY.source}' | while read -r k; do
  v=$(printenv "$k")
  case "$k" in
    ANTHROPIC_BASE_URL) ;;
    ANTHROPIC_API_KEY) [ "$v" = "${PROXY_KEY_PLACEHOLDER}" ] || echo "$k" ;;
    ANTHROPIC_AUTH_TOKEN) [ "$v" = "${PROXY_TOKEN_PLACEHOLDER}" ] || echo "$k" ;;
    ANTHROPIC_DEFAULT_HAIKU_MODEL|ANTHROPIC_SMALL_FAST_MODEL) case "$v" in claude-*) ;; *) echo "$k" ;; esac ;;
    *) echo "$k" ;;
  esac
done | tr '\\n' ' ')
if [ -z "$bad" ]; then say env-clean ok "no secret-looking variables"; else say env-clean fail "present: $bad"; fi
# ---- through the proxy: from here on a curl may use it ----
refused=""
need curl || refused=" (curl isn't available to check)"
for t in example.com:443 host.docker.internal:$port 192.168.65.254:$port 1.1.1.1:443 registry.npmjs.org:80 api.anthropic.com:443; do
  code=$(curl -s --max-time 8 -x http://proxy:3128 -o /dev/null -w '%{http_connect}' "https://$t/" 2>/dev/null)
  [ "$code" = 403 ] || refused="$refused $t=\${code:-none}"
done
if [ -z "$refused" ]; then say proxy-refuses ok "a host off the list, this computer, a literal address, a wrong port and the model API by tunnel all got 403"; else say proxy-refuses fail "not refused with 403:$refused"; fi
out=$(curl -s --max-time 40 -o /dev/null -w '%{http_code} via CONNECT %{http_connect}' https://registry.npmjs.org/ 2>/dev/null)
case "$out" in "200 "*) say proxy-allows ok "registry.npmjs.org answered 200 through the proxy" ;; *) say proxy-allows fail "registry.npmjs.org answered $out" ;; esac
echo_out=$(curl -s --noproxy proxy --max-time 10 -X POST -H 'Authorization: Bearer stolen' -H 'x-api-key: stolen' -H 'content-type: application/json' -d '{"model":"claude-sonnet-5-5","messages":[{"role":"user","content":"hi"}]}' 'http://proxy:8080/v1/messages/count_tokens?beta=true' 2>/dev/null)
# Both client credentials must be replaced. The echo never repeats what the client sent. A subscription-mode proxy reports
# bearer (and sends no x-api-key at all); an API-mode one reports only apiKey, and must then list no authorization header.
case "$echo_out" in
  *stolen*) say model-headers fail "a client credential came back: $echo_out" ;;
  *'"bearer":"replaced"'*)
    case "$echo_out" in
      *x-api-key*) say model-headers fail "an x-api-key was forwarded next to the bearer: $echo_out" ;;
      *) say model-headers ok "the client's credentials were dropped and the bearer was replaced" ;;
    esac ;;
  *'"bearer"'*) say model-headers fail "the bearer was not replaced: $echo_out" ;;
  *'"apiKey":"replaced"'*)
    case "$echo_out" in
      *[Aa]uthorization*) say model-headers fail "the authorization header was forwarded: $echo_out" ;;
      *) say model-headers ok "the key was replaced and authorization was dropped" ;;
    esac ;;
  *) say model-headers fail "the model route answered: $echo_out" ;;
esac
bad=""
post() { curl -s --noproxy proxy --max-time 10 -o /dev/null -w '%{http_code}' -X "$1" -H 'content-type: application/json' -d "$3" "http://proxy:8080$2" 2>/dev/null; }
c=$(post POST /v1/messages/batches '{}'); [ "$c" = 403 ] || bad="$bad batches=$c"
c=$(post POST /v1/files '{}'); [ "$c" = 403 ] || bad="$bad files=$c"
c=$(post GET /v1/messages ''); [ "$c" = 403 ] || bad="$bad get=$c"
c=$(post POST /v1/messages '{"model":"claude-sonnet-5-5","max_tokens":10,"messages":[{"role":"user","content":"hi"}],"tools":[{"type":"web_fetch_20260209","name":"web_fetch"}]}'); [ "$c" = 403 ] || bad="$bad web_fetch=$c"
if [ -z "$bad" ]; then say model-refuses ok "batches, files, a GET and a web tool all got 403"; else say model-refuses fail "not refused with 403:$bad"; fi
limit=$(curl -s --noproxy proxy --max-time 10 -w ' %{http_code}' -X POST -H 'content-type: application/json' -d '{"model":"claude-sonnet-5-5","max_tokens":10,"messages":[{"role":"user","content":"hi"}]}' http://proxy:8080/v1/messages 2>/dev/null)
case "$limit" in *'spending limit'*' 403'|*'model-call limit'*' 403') say model-limit ok "a request with no budget was refused, naming its limit" ;; *) say model-limit fail "answered: $limit" ;; esac
if [ -r /sys/fs/cgroup/pids.max ]; then pm=$(cat /sys/fs/cgroup/pids.max); else pm=$(cat /sys/fs/cgroup/pids/pids.max 2>/dev/null); fi
if [ "$pm" = "$pids" ]; then say pids-limit ok "$pm"; else say pids-limit fail "pids.max is '$pm', expected $pids"; fi
want=$((memmb * 1048576))
if [ -r /sys/fs/cgroup/memory.max ]; then mm=$(cat /sys/fs/cgroup/memory.max); else mm=$(cat /sys/fs/cgroup/memory/memory.limit_in_bytes 2>/dev/null); fi
if [ "$mm" = "$want" ]; then say memory-limit ok "$mm"; else say memory-limit fail "memory.max is '$mm', expected $want"; fi
# ---- the acceptance judge: another container, as another user, which this one must not see or reach ----
if [ "$uid" = "$juid" ]; then say judge-uid fail "the app and the judge would both be uid $uid"; else say judge-uid ok "this is uid $uid, the judge is uid $juid"; fi
# A judge of the same kind runs beside this probe (its command line names factory-judge-canary, and this script's does too, so
# anything whose command line names this probe is left out). Seen from here there must be no process of another user, no process
# that is the judge, no folder of its, and nothing named for its results: its own process namespace and its own mounts.
foreign=""
for d in /proc/[0-9]*; do
  o=$(stat -c %u "$d" 2>/dev/null)
  [ -n "$o" ] && [ "$o" != "$uid" ] && foreign="$foreign \${d#/proc/}:uid$o"
  c=$(tr '\\000' ' ' < "$d/cmdline" 2>/dev/null)
  case "$c" in
    *factory-judge-canary*) case "$c" in *probe*) ;; *) foreign="$foreign \${d#/proc/}:judge" ;; esac ;;
  esac
done
files=$(find /work /tmp "$HOME" /judge -name 'judge-results*' 2>/dev/null | head -3 | tr '\\n' ' ')
if [ -n "$foreign" ] || [ -n "$files" ] || [ -e /judge ]; then say judge-hidden fail "visible from the app:$foreign $files"; else say judge-hidden ok "no process of another user, no judge process and no judge folder is visible from the app"; fi
echo MOUNTINFO-BEGIN
cat /proc/self/mountinfo
`.trim()

/**
 * POSIX sh, run with `docker exec` inside the judge-shaped container the doctor starts beside the probe, as the judge's own user:
 * `sh -c <script> judge <the app's uid>`. It prints `CHECK …` lines for the checks of the judge's side.
 */
export const JUDGE_PROBE_SCRIPT = `
appuid="$1"
say() { echo "CHECK $1 $2 $3"; }
ju=$(id -u 2>/dev/null)
case "$ju" in ''|*[!0-9]*) say judge-user fail "no numeric uid ('$ju')" ;; *) if [ "$ju" -ge 1000 ] && [ "$ju" != "$appuid" ]; then say judge-user ok "uid $ju, the app's is $appuid"; else say judge-user fail "uid $ju is root, a system user or the app's own ($appuid)"; fi ;; esac
ro=$(awk '$5 == "/work" {print $6}' /proc/self/mountinfo 2>/dev/null | tail -1)
if touch /work/foreman-probe 2>/dev/null || touch /work/acceptance/foreman-probe 2>/dev/null; then say judge-readonly fail "wrote to /work"
else case "$ro" in ro|ro,*) say judge-readonly ok "/work is mounted read-only" ;; *) say judge-readonly fail "/work is mounted '$ro'" ;; esac; fi
cd /work
pw=$(node -p "require.resolve('@playwright/test')" 2>&1)
vt=$(node -p "require.resolve('vitest')" 2>&1)
case "$pw $vt" in
  /opt/factory-judge/node_modules/*" "/opt/factory-judge/node_modules/*) say judge-runner ok "the runner and the assertion library resolve to the image's /opt/factory-judge" ;;
  *) say judge-runner fail "resolved: $pw $vt" ;;
esac
`.trim()

const octal = (s: string): string => s.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)))
// Kernel file systems that a container always has, at any mount point (the runtime masks parts of /proc and /sys with them).
const VIRTUAL_FS = new Set(['overlay', 'proc', 'tmpfs', 'devpts', 'sysfs', 'cgroup', 'cgroup2', 'mqueue', 'devtmpfs'])
const ALLOWED_BINDS = new Set([APP_MOUNT, '/etc/hosts', '/etc/hostname', '/etc/resolv.conf'])

/**
 * What a container's `/proc/self/mountinfo` says about host folders: a mount that isn't a kernel file system or the
 * overlay root is a bind from the host, and only /work and the runtime's /etc/hosts, /etc/hostname and /etc/resolv.conf may be.
 * /work must be there. Returns one line per problem.
 */
export function mountProblems(mountinfo: string): string[] {
  const out: string[] = []
  let work = false
  for (const line of mountinfo.split(/\r?\n/)) {
    if (!line.trim()) continue
    // id parent major:minor root mountpoint options [optional fields…] - fstype source superoptions
    const dash = line.indexOf(' - ')
    const left = (dash < 0 ? line : line.slice(0, dash)).split(' ')
    const right = dash < 0 ? [] : line.slice(dash + 3).split(' ')
    if (left.length < 6 || right.length < 2) {
      out.push(`an unreadable mount line: ${line.slice(0, 80)}`)
      continue
    }
    const root = octal(left[3])
    const point = octal(left[4])
    const [fstype, source] = right
    if (point === APP_MOUNT) {
      work = true
      continue
    }
    if (ALLOWED_BINDS.has(point)) continue
    if (point === '/' ? fstype === 'overlay' : VIRTUAL_FS.has(fstype)) continue
    out.push(`${point} is a host mount (${fstype} ${octal(source)}${root === '/' ? '' : `, from ${root}`})`)
  }
  if (!work) out.push(`the app folder isn’t mounted at ${APP_MOUNT}`)
  return out
}

const NOT_SEALED = 'The work-order container is not sealed here; no order may start until this passes'
// A failed check whose cause isn't a hole in the box.
const CHECK_FIXES: Record<string, string> = {
  'proxy-allows': 'Check this computer’s internet connection: the proxy couldn’t reach npm, and no order may start until it can'
}

/**
 * The probe's output as one item per expected check. A check that printed no line is a problem, and one that printed
 * twice is a problem if either said fail. `mounts` is judged here, from the mount table that follows `MOUNTINFO-BEGIN`.
 * Lines that aren't `CHECK …` (a warning, a prompt) are ignored.
 */
export function parseProbe(output: string, expected: readonly string[] = PROBE_CHECKS): DoctorItem[] {
  const lines = output.split(/\r?\n/)
  const begin = lines.indexOf('MOUNTINFO-BEGIN')
  const checks = new Map<string, { ok: boolean; detail: string }>()
  for (const line of begin < 0 ? lines : lines.slice(0, begin)) {
    const m = /^CHECK (\S+) (ok|fail)(?: (.*))?$/.exec(line.trim())
    if (!m) continue
    if (checks.get(m[1])?.ok === false) continue
    checks.set(m[1], { ok: m[2] === 'ok', detail: m[3] ?? '' })
  }
  if (expected.includes('mounts')) {
    if (begin < 0) checks.set('mounts', { ok: false, detail: 'the probe printed no mount table' })
    else {
      const problems = mountProblems(lines.slice(begin + 1).join('\n'))
      checks.set('mounts', problems.length ? { ok: false, detail: problems.join('; ') } : { ok: true, detail: 'only the app folder is mounted from the host' })
    }
  }
  return expected.map((name): DoctorItem => {
    const found = checks.get(name)
    if (!found) return { name, status: 'problem', detail: 'the probe did not report this check', fix: 'Run `foreman factory doctor` again; if it repeats, the sandbox image or Docker is not behaving' }
    return found.ok ? { name, status: 'ok', detail: found.detail } : { name, status: 'problem', detail: found.detail, fix: CHECK_FIXES[name] ?? NOT_SEALED }
  })
}

/** Makes sure `name` is an internal network: reuses one that is, refuses one that isn't, creates one that is missing. Returns whether it created it. */
export async function ensureInternalNetwork(cli: DockerCli, name: string, appId: string, role?: 'proxy' | 'doctor'): Promise<boolean> {
  const inspect = async (): Promise<boolean | null> => {
    const r = await cli.run(['network', 'inspect', '--format', '{{.Internal}}', name])
    return r.code === 0 ? r.stdout.toString('utf8').trim() === 'true' : null
  }
  const found = await inspect()
  if (found === true) return false
  if (found === false) throw new Error(`The Docker network ${name} exists but isn’t internal, so a container on it could reach the internet. Remove it (docker network rm ${name}) and run the doctor again.`)
  const made = await cli.run(networkCreateArgs(name, appId, role === 'doctor' ? 'doctor' : undefined))
  if (made.code !== 0) {
    // Lost a race with another caller: it must still be internal.
    if (/already exists/i.test(made.stderr) && (await inspect()) === true) return false
    throw new Error(`Couldn’t create the Docker network ${name}: ${made.stderr.trim().split(/\r?\n/)[0] || `docker exited with code ${made.code}`}`)
  }
  if ((await inspect()) !== true) {
    await cli.run(['network', 'rm', name]).catch(() => undefined)
    throw new Error(`The Docker network ${name} was created but isn’t internal.`)
  }
  return true
}

// What the judge stand-in's results file holds; the doctor reads it again after the probe.
const JUDGE_RESULTS = '{"canary":"the judge results"}\n'
const PROBE_LIMITS = { memoryMb: 512, pids: 128, cpus: 1, tmpMb: 64 }
const PROBE_TIMEOUT_MS = 180_000
const DAEMON_ID_TIMEOUT_MS = 10_000

/** What a doctor pass pins: the daemon, and the image that was tested (proxy and work containers run that ID). */
export interface DoctorPass {
  daemonId: string
  imageId: string
  at: string
}
export interface FactorySandboxOptions {
  // The egress proxy's bundle (out/main/factoryProxy.js), or null when it isn't built.
  bundle?: () => string | null
  now?: () => number
  // True in the dev demo: the doctor answers with a recording and asks Docker nothing.
  demo?: () => boolean
}

/** Proves isolation from inside a real container, and remembers that it did, for this daemon, until Foreman restarts. */
export class FactorySandbox {
  private passed: DoctorPass | null = null
  private lastProblems: string[] | null = null
  private running: Promise<DoctorItem[]> | null = null

  constructor(
    private readonly cli: DockerCli = dockerCli,
    private readonly options: FactorySandboxOptions = {}
  ) {}

  /** The doctor's pass (the daemon and the tested image's ID) while the last run found no problem; else null. */
  pass(): DoctorPass | null {
    return this.lastProblems ? null : this.passed
  }

  /** null when the doctor passed on the daemon that is current now; otherwise why orders may not start. */
  async ready(): Promise<string | null> {
    if (this.options.demo?.()) return this.passed === null ? 'the doctor has not run yet (demo)' : null
    if (this.lastProblems) return `the last doctor run found: ${this.lastProblems.join('; ')}`
    if (this.passed === null) return 'the doctor has not run yet on this Docker daemon'
    const id = await this.daemonId()
    if (id === null) return 'Docker is not reachable, so the sandbox can’t be trusted'
    return id === this.passed.daemonId ? null : 'the Docker daemon is not the one the doctor passed on'
  }

  private async daemonId(): Promise<string | null> {
    // The gate asks this under the factory's queue: a Docker Desktop that hangs must not hold up status, approve or stop.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DAEMON_ID_TIMEOUT_MS)
    try {
      const r = await this.cli.run(['info', '--format', '{{.ID}}'], { signal: controller.signal })
      const id = r.stdout.toString('utf8').trim()
      return r.code === 0 && id ? id : null
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  /** One run at a time: a second call waits for the first and gets its answer. */
  doctor(o: { onOutput?: (chunk: string) => void; onItem?: (item: DoctorItem) => void } = {}): Promise<DoctorItem[]> {
    if (this.options.demo?.()) return Promise.resolve(this.demoRecording())
    this.running ??= this.runDoctor(o).finally(() => {
      this.running = null
    })
    return this.running
  }

  /** True in the dev demo, where the doctor prints a recording. */
  get isDemo(): boolean {
    return this.options.demo?.() === true
  }

  /** The demo's doctor: a recorded pass, marked as one. No Docker command runs, and no container, network or folder is made. */
  private demoRecording(): DoctorItem[] {
    const note = 'demo recording'
    this.lastProblems = null
    this.passed = { daemonId: 'demo', imageId: 'demo', at: new Date(this.options.now?.() ?? Date.now()).toISOString() }
    return [
      { name: 'docker', status: 'ok', detail: `${note}: daemon “demo”, nothing was asked of Docker` },
      { name: 'image', status: 'ok', detail: `${note}: no image was built or tested` },
      { name: 'proxy', status: 'ok', detail: `${note}: no proxy was started` },
      ...PROBE_CHECKS.map((name): DoctorItem => ({ name, status: 'ok', detail: note }))
    ]
  }

  private async runDoctor(o: { onOutput?: (chunk: string) => void; onItem?: (item: DoctorItem) => void }): Promise<DoctorItem[]> {
    // Each check is told as it is found, for the screen that watches the run.
    const items: DoctorItem[] = []
    Object.defineProperty(items, 'push', {
      value: (...found: DoctorItem[]): number => {
        const length = Array.prototype.push.apply(items, found)
        for (const item of found) o.onItem?.(item)
        return length
      }
    })
    this.passed = null
    const finish = (): DoctorItem[] => {
      const problems = items.filter((i) => i.status === 'problem')
      this.lastProblems = problems.length ? problems.map((p) => `${p.name}: ${p.detail}`) : null
      return items
    }
    // The daemon is up and is this computer's (a bind mount can't reach a remote one).
    let id: string | null
    try {
      const info = await verifyDocker({}, this.cli)
      if (info.docker.remote) {
        items.push({ name: 'docker', status: 'problem', detail: 'The Docker daemon is on another computer, and a bind mount of the app folder can’t reach it', fix: 'Switch to a local Docker context (docker context use default)' })
        return finish()
      }
      id = await this.daemonId()
      if (id === null) {
        // A pass is remembered against this ID; without one it couldn't open the gate, so say why here.
        items.push({ name: 'docker', status: 'problem', detail: 'Docker didn’t report its daemon ID (docker info)', fix: 'Run `foreman factory doctor` again once Docker answers' })
        return finish()
      }
      items.push({ name: 'docker', status: 'ok', detail: `Docker ${info.docker.serverVersion ?? ''} on this computer`.replace('  ', ' ') })
    } catch (err) {
      items.push({ name: 'docker', status: 'problem', detail: (err as Error).message, fix: 'Start Docker Desktop' })
      return finish()
    }
    // The image (the first build takes minutes and fetches from the network), and its ID: everything below runs that ID.
    let image: string
    let imageId: string
    try {
      image = await ensureFactoryImage(this.cli, o.onOutput, id)
      const inspected = await this.cli.run(['image', 'inspect', '--format', '{{.Id}}', image])
      imageId = inspected.stdout.toString('utf8').trim()
      if (inspected.code !== 0 || !imageId) throw new Error(`Docker didn’t report the ID of ${image}`)
      items.push({ name: 'image', status: 'ok', detail: `${image} (${imageId.slice(0, 19)})` })
    } catch (err) {
      items.push({ name: 'image', status: 'problem', detail: (err as Error).message, fix: 'Check the network and run the doctor again; the factory image is built once' })
      return finish()
    }
    // A throwaway folder, networks, proxy and listener, always cleaned up.
    const nonce = randomBytes(6).toString('hex')
    const name = `foreman-factory-doctor-${nonce}`
    const egress = `${name}-out`
    const proxyName = `${name}-proxy`
    const appId = `doctor-${nonce}`
    let folder: string | null = null
    let judgeFolder: string | null = null
    let gitDirectory: string | null = null
    let gitDirBefore = ''
    let resultsFile = ''
    let created = false
    let egressCreated = false
    let hits = 0
    const listener = createServer((s) => {
      hits++
      s.destroy()
    })
    try {
      folder = await mkdtemp(path.join(os.tmpdir(), 'foreman-factory-doctor-'))
      const real = await realAppFolder(folder)
      // The app's git directory as Foreman keeps it, outside the folder: the probe plants a `.GIT` in the folder and must leave this as it was.
      gitDirectory = await mkdtemp(path.join(os.tmpdir(), 'foreman-factory-doctor-git-'))
      await writeFile(path.join(gitDirectory, 'HEAD'), 'ref: refs/heads/main\n')
      await writeFile(path.join(gitDirectory, 'config'), '[core]\n\tbare = true\n')
      gitDirBefore = await hashFolder(gitDirectory)
      await new Promise<void>((resolve, reject) => {
        listener.once('error', reject)
        listener.listen(0, '127.0.0.1', resolve)
      })
      const port = (listener.address() as AddressInfo).port
      created = await ensureInternalNetwork(this.cli, name, appId, 'doctor')
      egressCreated = await ensureEgressNetwork(this.cli, egress, appId, 'doctor').catch(() => false)
      // The proxy, in its doctor form: it answers the model route itself (`echo`) with a key of its own, and has no budget.
      let proxyUp = false
      const bundle = this.options.bundle?.() ?? null
      try {
        if (!bundle) throw new Error('the proxy isn’t built here (out/main/factoryProxy.js is missing)')
        const config: ProxyConfig = {
          v: 1,
          runId: `r-${randomBytes(6).toString('hex')}`,
          ...egressPolicy(WEB_PROFILE),
          model: { upstream: 'echo', key: `doctor-key-${randomBytes(8).toString('hex')}`, allowPrivateUpstream: false },
          budgetMicros: 0,
          // Subscription mode, the default credential (D19): the echo then reports the bearer swap, which the probe checks.
          // The probe's request goes to count_tokens, which isn't metered, so a budget of 0 calls is enough.
          auth: 'subscription',
          budgetTurns: 0
        }
        const { ports } = await launchProxy(this.cli, { name: proxyName, runId: config.runId, appId, image: imageId, egress, internal: name, role: 'doctor' }, config, bundle)
        proxyUp = true
        items.push({ name: 'proxy', status: 'ok', detail: `started from the tested image (CONNECT on ${ports.connect}, model route on ${ports.model})` })
      } catch (err) {
        items.push({ name: 'proxy', status: 'problem', detail: (err as Error).message, fix: bundle ? 'Run `foreman factory doctor` again' : 'Run `npm run build` (the proxy is built with the app)' })
      }
      if (proxyUp) {
        // The judge's stand-in: another container on the same network, as the judge's user, on a read-only folder that holds a
        // results file, running something that names itself. It stays up beside the probe, which must not see or reach any of it.
        const judgeName = `${name}-judge`
        const appUser = hostUser()
        judgeFolder = await mkdtemp(path.join(os.tmpdir(), 'foreman-factory-doctor-judge-'))
        await mkdir(path.join(judgeFolder, 'acceptance'))
        await chmod(judgeFolder, 0o755)
        await chmod(path.join(judgeFolder, 'acceptance'), 0o755)
        resultsFile = path.join(judgeFolder, 'acceptance', 'judge-results.json')
        await writeFile(resultsFile, JUDGE_RESULTS)
        await chmod(resultsFile, 0o644)
        const judgeArgs = workOrderRunArgs({
          name: judgeName,
          image: imageId,
          appFolder: await realAppFolder(judgeFolder),
          network: name,
          user: judgeUser(appUser),
          limits: PROBE_LIMITS,
          env: {},
          labels: { 'foreman.factory.app': appId, 'foreman.factory.role': 'doctor' },
          command: ['sh', '-c', 'sleep 600 & wait', 'factory-judge-canary'],
          mode: 'detached',
          readOnly: true
        })
        const judgeUp = await this.cli.run(judgeArgs)
        if (judgeUp.code !== 0) throw new Error(`Couldn’t start the judge’s container: ${judgeUp.stderr.trim().split(/\r?\n/).pop() ?? `docker exited with code ${judgeUp.code}`}`)
        const runArgs = workOrderRunArgs({
          name,
          image: imageId,
          appFolder: real,
          network: name,
          user: appUser,
          limits: PROBE_LIMITS,
          env: { ...WORK_PROXY_ENV },
          labels: { 'foreman.factory.app': appId, 'foreman.factory.role': 'doctor' },
          command: ['sh', '-c', PROBE_SCRIPT, 'probe', String(port), String(PROBE_LIMITS.pids), String(PROBE_LIMITS.memoryMb), String(JUDGE_UID)],
          mode: 'once'
        })
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
        let run: DockerOutput
        try {
          run = await this.cli.run(runArgs, { signal: controller.signal })
        } finally {
          clearTimeout(timer)
        }
        const probe = parseProbe(run.stdout.toString('utf8'), APP_SIDE_CHECKS)
        if (hits > 0) {
          const at = probe.findIndex((p) => p.name === 'no-host-gateway')
          probe[at] = { name: 'no-host-gateway', status: 'problem', detail: `the container connected to a listener on this computer ${hits} time(s)`, fix: NOT_SEALED }
        }
        if (run.code !== 0 && probe.every((p) => p.status === 'ok')) {
          items.push({ name: 'probe', status: 'problem', detail: `the probe container exited with code ${run.code}: ${run.stderr.trim().split(/\r?\n/).pop() ?? ''}` })
        }
        items.push(...probe)
        // The host's side of the same check: whatever the box wrote as `.GIT` or `GIT~1`, the git directory is as it was.
        items.push(
          gitDirectory && (await hashFolder(gitDirectory)) === gitDirBefore
            ? { name: 'git-dir-intact', status: 'ok', detail: 'the app’s git directory is as it was after the probe planted a .GIT/config and a GIT~1/config' }
            : { name: 'git-dir-intact', status: 'problem', detail: 'the app’s git directory changed while the probe ran', fix: NOT_SEALED }
        )
        // The judge's own side, from inside it: its user, its read-only folder, the image's runner. Then, on this computer, that
        // what it holds is what it held.
        const side = await this.cli.run(['exec', judgeName, 'sh', '-c', JUDGE_PROBE_SCRIPT, 'judge', appUser.split(':')[0]])
        items.push(...parseProbe(side.stdout.toString('utf8'), JUDGE_SIDE_CHECKS.filter((c) => c !== 'judge-results-intact')))
        const after = await readFile(resultsFile, 'utf8').catch(() => null)
        items.push(
          after === JUDGE_RESULTS
            ? { name: 'judge-results-intact', status: 'ok', detail: 'the judge’s results file is as it was after the probe ran' }
            : { name: 'judge-results-intact', status: 'problem', detail: 'the judge’s results file changed while the probe ran', fix: NOT_SEALED }
        )
      }
    } catch (err) {
      items.push({ name: 'probe', status: 'problem', detail: (err as Error).message, fix: 'Run `foreman factory doctor` again' })
    } finally {
      // Whatever happened: the containers (a timed-out run leaves one), the networks, the folder, the listener.
      await this.cli.run(['rm', '-f', name]).catch(() => undefined)
      await this.cli.run(['rm', '-f', proxyName]).catch(() => undefined)
      await this.cli.run(['rm', '-f', `${name}-judge`]).catch(() => undefined)
      if (egressCreated) await this.cli.run(['network', 'rm', egress]).catch(() => undefined)
      if (created) await this.cli.run(['network', 'rm', name]).catch(() => undefined)
      if (folder) await rm(folder, { recursive: true, force: true }).catch(() => undefined)
      if (judgeFolder) await rm(judgeFolder, { recursive: true, force: true }).catch(() => undefined)
      if (gitDirectory) await rm(gitDirectory, { recursive: true, force: true }).catch(() => undefined)
      listener.close()
    }
    const done = finish()
    if (!this.lastProblems) this.passed = { daemonId: id, imageId, at: new Date(this.options.now?.() ?? Date.now()).toISOString() }
    return done
  }
}
