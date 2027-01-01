// Ways to get a repository into Foreman besides opening a folder: clone
// one (from a URL or the user's GitHub repos) or start an empty one.
import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { GITHUB_REPOS_LISTED, type GithubRepo, type GitIdentity } from '../shared/types'
import { git } from './git'
import { gh, githubEnvAsync } from './github'
import { isWindows } from './platform'

/** "https://github.com/acme/web.git" or "git@github.com:acme/web.git" → "web". */
export function repoNameFromUrl(url: string): string | null {
  const trimmed = url.trim().replace(/[/\\]+$/, '')
  const last = trimmed.split(/[/:\\]/).pop() ?? ''
  const name = last.replace(/\.git$/i, '')
  return /^[\w.-]+$/.test(name) && name !== '.' && name !== '..' ? name : null
}

/** Clone URLs git understands: https://, ssh://, git@host:path, or a local path. */
export function looksLikeCloneUrl(url: string): boolean {
  const u = url.trim()
  return /^(https?|ssh|git):\/\/\S+$/i.test(u) || /^[\w.-]+@[\w.-]+:\S+$/.test(u) || path.isAbsolute(u)
}

function isEmptyDir(dir: string): boolean {
  try {
    return readdirSync(dir).length === 0
  } catch {
    return true
  }
}

/** The message a clone stopped by the person rejects with: the dialog says it plainly, not as a failure. */
export const CLONE_STOPPED = 'The clone was stopped. Nothing was added, and the partly downloaded folder was removed.'

/**
 * git clone into parentDir/<name>, reporting progress lines as they come. Returns the new folder. `signal` stops it: git is
 * ended and the folder it was filling is removed (it didn't exist, or was empty, before), so a retry starts clean.
 */
export function cloneRepo(url: string, parentDir: string, onLine: (line: string) => void, account?: string, signal?: AbortSignal): Promise<string> {
  const name = repoNameFromUrl(url)
  if (!looksLikeCloneUrl(url) || !name) return Promise.reject(new Error("That doesn't look like a git URL"))
  const dest = path.join(parentDir, name)
  if (existsSync(dest) && !isEmptyDir(dest)) return Promise.reject(new Error(`${dest} already exists. Open it with Open project, or choose another location.`))
  let github: Record<string, string> = {}
  return githubEnvAsync(account).then((env) => {
    github = env
    return mkdir(parentDir, { recursive: true })
  }).then(
    () =>
      new Promise<string>((resolve, reject) => {
        // Deep trees pass Windows' 260-character limit ("Filename too long") and the
        // checkout fails. --config sets it in the new repository before checkout, and
        // it stays there for every later git command.
        const longPaths = isWindows ? ['--config', 'core.longpaths=true'] : []
        const child = spawn('git', ['clone', '--progress', ...longPaths, url.trim(), dest], {
          cwd: parentDir,
          env: { ...process.env, ...github, GIT_TERMINAL_PROMPT: '0' },
          windowsHide: true
        })
        let tail = ''
        let stopped = false
        const stop = () => {
          stopped = true
          child.kill()
        }
        if (signal?.aborted) stop()
        else signal?.addEventListener('abort', stop, { once: true })
        const read = (chunk: Buffer) => {
          // Progress lines end in \r; show each update.
          for (const line of chunk.toString('utf8').split(/[\r\n]+/)) {
            if (!line.trim()) continue
            tail = (tail + line + '\n').slice(-4000)
            onLine(line)
          }
        }
        child.stdout.on('data', read)
        child.stderr.on('data', read)
        child.on('error', (err) => reject(new Error(`Couldn't run git: ${err.message}`)))
        child.on('close', (code) => {
          signal?.removeEventListener('abort', stop)
          if (stopped) {
            // Windows can hold the files for a moment after git ends, so this tries a few times; what it can't remove it names.
            rm(dest, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).then(
              () => reject(new Error(CLONE_STOPPED)),
              () => reject(new Error(`The clone was stopped. Nothing was added, but ${dest} couldn’t be removed; delete it before trying again.`))
            )
            return
          }
          if (code === 0) return resolve(dest)
          const auth = /terminal prompts disabled|Authentication failed|could not read Username|Permission denied \(publickey\)/i.test(tail)
          reject(
            new Error(
              auth
                ? `Git couldn't authenticate. Sign in with gh auth login (Settings → Git) or set up SSH keys, then try again.\n\n${tail.trim()}`
                : tail.trim() || `git clone exited with code ${code}`
            )
          )
        })
      })
  )
}

interface ApiRepo {
  full_name: string
  clone_url: string
  ssh_url: string
  description: string | null
  pushed_at: string | null
  private: boolean
}

/** The user's GitHub repositories, most recently pushed first (via the gh CLI). */
export async function githubRepos(account?: string): Promise<GithubRepo[]> {
  const out = await gh(process.cwd(), ['api', `user/repos?sort=pushed&per_page=${GITHUB_REPOS_LISTED}&affiliation=owner,collaborator,organization_member`], 20_000, account)
  return (JSON.parse(out) as ApiRepo[]).map((r) => ({
    fullName: r.full_name,
    httpsUrl: r.clone_url,
    sshUrl: r.ssh_url,
    description: r.description ?? undefined,
    pushedAt: r.pushed_at ?? undefined,
    private: r.private
  }))
}

/** gh's preferred protocol for cloning. */
export async function gitProtocol(): Promise<'https' | 'ssh'> {
  const out = await gh(process.cwd(), ['config', 'get', 'git_protocol'], 5000).catch(() => '')
  return out.trim() === 'ssh' ? 'ssh' : 'https'
}

/** What a new repository starts with in place of the README: its files (relative paths, `/` between folders) and the first commit's message. */
export interface QuickStartSeed {
  files: Record<string, string>
  message: string
}

/** Quick start's commit needs a Git name and email, and none is set: ask for one and try again. */
export class NeedsIdentityError extends Error {
  constructor() {
    super('Git needs your name and email first: run git config --global user.name "Your Name" and git config --global user.email you@example.com')
  }
}

/**
 * A new repository in parentDir/<name>: git initialised, a README (or the seed's files) and a first commit. With `identity`, it commits as that person (and sets it globally
 * when asked). Whatever fails, a folder it made is removed again, so trying again (with a name and email) starts clean.
 */
export async function quickStart(parentDir: string, name: string, seed?: QuickStartSeed, identity?: GitIdentity): Promise<string> {
  const clean = name.trim()
  if (!/^[\w.-]+$/.test(clean) || clean === '.' || clean === '..') throw new Error('Use letters, numbers, dots, dashes or underscores for the name')
  const dir = path.join(parentDir, clean)
  if (existsSync(dir) && !isEmptyDir(dir)) throw new Error(`${dir} already exists`)
  const fresh = !existsSync(dir)
  try {
    return await startIn(dir, clean, seed, identity)
  } catch (err) {
    if (fresh) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    else await emptyDir(dir)
    throw err
  }
}

async function emptyDir(dir: string): Promise<void> {
  for (const entry of readdirSync(dir)) await rm(path.join(dir, entry), { recursive: true, force: true }).catch(() => undefined)
}

async function startIn(dir: string, clean: string, seed: QuickStartSeed | undefined, identity: GitIdentity | undefined): Promise<string> {
  await mkdir(dir, { recursive: true })
  await git(dir, ['init', '-q', '-b', 'main'])
  if (identity) {
    const who = identity.name.trim()
    const email = identity.email.trim()
    if (!who || !/^\S+@\S+$/.test(email)) throw new Error('Enter your name and an email address like you@example.com')
    await git(dir, ['config', 'user.name', who])
    await git(dir, ['config', 'user.email', email])
    if (identity.global) {
      await git(dir, ['config', '--global', 'user.name', who])
      await git(dir, ['config', '--global', 'user.email', email])
    }
  }
  for (const [file, content] of Object.entries(seed?.files ?? { 'README.md': `# ${clean}\n` })) {
    const target = path.join(dir, ...file.split('/'))
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
  await git(dir, ['add', '-A'])
  const commit = await git(dir, ['commit', '-q', '-m', seed?.message ?? 'Initial commit'], { allowFail: true })
  if (commit.code !== 0) {
    if (/user\.(name|email)|identity|Please tell me who you are/i.test(commit.stderr)) throw new NeedsIdentityError()
    throw new Error(commit.stderr.trim() || 'git commit failed')
  }
  return dir
}
