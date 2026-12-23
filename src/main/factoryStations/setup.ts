// The Setup station (docs/research/software-factory-impl-2.md §3.6): an empty folder to a committed starter whose checks pass.
// The approved blobs and the starter are written to the folder, installed and checked in the sealed box on a scratch copy (so
// the app's folder never holds node_modules or build output), and committed once, with a trailer that lets a re-run find its own
// finished commit.
import { execFile } from 'node:child_process'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { type StationContext, type StationResult, type StationRunner } from '../factory'
import type { CheckRun } from '../../shared/factory'
import { normalizePath } from '../../shared/factoryPaths'
import { SHAPE_FILES } from '../../shared/factoryShape'
import { hardenedGitEnv, hardenedGitOptions } from '../factoryPublish'
import type { BoxResult, StationKit } from './kit'

const JUNK_FILES = ['.DS_Store', 'Thumbs.db', 'desktop.ini']
const INSTALL_TIMEOUT_MS = 10 * 60_000
const CHECK_TIMEOUT_MS = 10 * 60_000
const LOG_TAIL = 8000
const TRAILER_KEY = 'Foreman-Factory-Setup'
const WIN = process.platform === 'win32'
const caseKey = (p: string): string => (WIN ? p.toLowerCase() : p)

const tail = (text: string): string => (text.length > LOG_TAIL ? `[earlier output dropped]\n${text.slice(-LOG_TAIL)}` : text)

/** The value of the Foreman-Factory-Setup trailer of a commit, read through hardened git, or undefined. */
function commitTrailer(folder: string, sha: string): Promise<string | undefined> {
  const env = { ...hardenedGitEnv(), GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(folder)) }
  return new Promise((resolve) => {
    execFile('git', [...hardenedGitOptions(), '--no-pager', 'cat-file', 'commit', sha], { cwd: folder, env, windowsHide: true, shell: false, encoding: 'utf8', timeout: 20_000 }, (err, stdout) => {
      if (err) return resolve(undefined)
      const body = stdout.slice(stdout.indexOf('\n\n') + 2).trimEnd().split('\n')
      const last = body[body.length - 1] ?? ''
      resolve(last.startsWith(`${TRAILER_KEY}: `) ? last.slice(TRAILER_KEY.length + 2) : undefined)
    })
  })
}

async function writeAll(dir: string, files: { path: string; text: string }[]): Promise<void> {
  for (const f of files) {
    const p = path.join(dir, ...f.path.split('/'))
    await mkdir(path.dirname(p), { recursive: true })
    await writeFile(p, f.text)
  }
}

export const setupStation = (kit: StationKit): StationRunner => async (ctx: StationContext): Promise<StationResult> => {
  const { app } = ctx
  // Nothing approved, nothing to set up: an app without Shape's output waits for Shape; it never passes empty-handed.
  if (!app.shape) return { outcome: 'hold', reason: 'Setup needs the four files Shape wrote and a person approved, and this app has none.', reopenWhen: 'Shape has passed and its files are approved.' }
  const profile = kit.profile(app)
  const stopped = (): StationResult => ({ outcome: 'fail', reason: 'Setup was stopped before it finished.' })

  // What was approved: Shape's four files, by blob.
  const approved: { path: string; text: string }[] = []
  for (const key of SHAPE_FILES) {
    const sha = app.shape.files[key]
    const text = sha ? kit.blobs.get(sha) : undefined
    if (text === undefined) return { outcome: 'fail', reason: `The approved ${key} file (${sha ?? 'missing'}) is not stored, so Setup can’t write it. Run Shape again.` }
    approved.push({ path: `factory/${key}.md`, text })
  }
  if (!profile.starter.id) return { outcome: 'fail', reason: `The ${profile.name} target has no starter to set up.` }
  let starter: { path: string; text: string }[]
  try {
    starter = kit.starter(profile.starter.id)
  } catch (e) {
    return { outcome: 'fail', reason: `The ${profile.name} starter can’t be read: ${e instanceof Error ? e.message : String(e)}` }
  }

  // The plan's own path is never written, and a starter path that leaves the folder is dropped.
  const planRel = caseKey(path.dirname(path.resolve(app.plan.path))) === caseKey(path.resolve(app.folder)) ? path.basename(app.plan.path) : undefined
  const factoryPaths = new Set(approved.map((f) => f.path))
  const written = [
    ...starter.filter((f) => normalizePath(f.path) !== undefined && !factoryPaths.has(f.path) && !(planRel && caseKey(f.path) === caseKey(planRel))),
    ...approved
  ]

  // 1. Is the folder still ours?
  const ours = new Set([...JUNK_FILES, '.git', 'factory', ...(planRel ? [planRel] : []), ...written.map((f) => f.path.split('/')[0] as string)].map(caseKey))
  let entries: string[] = []
  try {
    entries = await readdir(app.folder)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  const extra = entries.filter((n) => !ours.has(caseKey(n))).sort()
  if (extra.length) {
    const more = extra.length > 5 ? ` and ${extra.length - 5} more` : ''
    return { outcome: 'fail', reason: `${app.folder} holds files that aren’t the plan or the starter (${extra.slice(0, 5).join(', ')}${more}). Setup wrote nothing; move them out and run it again.` }
  }
  if (ctx.signal.aborted) return stopped()

  // 2. Write what was approved (it wins over any edit), then the starter. 3. Git; a finished commit of ours is found by its trailer.
  await writeAll(app.folder, written)
  const git = kit.git(app.folder)
  await git.init()
  const head = await git.head()
  const done = head !== undefined && (await commitTrailer(app.folder, head)) === app.id

  // 4. Install and check, in the box on a scratch copy of what is (or was) committed.
  const scratch = await kit.scratch(app.id, 'setup')
  const checks: CheckRun[] = []
  try {
    if (done) await git.exportTo(head as string, scratch.dir)
    else await writeAll(scratch.dir, written)
    const steps: { name: string; command: string; timeoutMs: number }[] = []
    if (profile.install) steps.push({ name: 'install', command: profile.install, timeoutMs: INSTALL_TIMEOUT_MS })
    // Electron's binary comes from the image's cache, offline.
    if (profile.name === 'electron') steps.push({ name: 'electron', command: 'node node_modules/electron/install.js', timeoutMs: INSTALL_TIMEOUT_MS })
    for (const c of profile.checks) steps.push({ name: c.name, command: c.command, timeoutMs: CHECK_TIMEOUT_MS })
    for (const s of steps) {
      const started = kit.now()
      const r: BoxResult = await kit.box.run({
        app,
        station: 'setup',
        folder: scratch.dir,
        command: ['sh', '-c', s.command],
        proxy: 'packages',
        timeoutMs: s.timeoutMs,
        signal: ctx.signal,
        ...(profile.display ? { display: true } : {})
      })
      const ok = r.code === 0 && !r.timedOut && !r.aborted
      const full = `${r.stdout}${r.stderr ? `\n${r.stderr}` : ''}`.trim()
      checks.push({ name: s.name, outcome: ok ? 'passed' : 'failed', ms: Math.max(0, kit.now() - started), ...(ok ? {} : { log: tail(full) || (r.timedOut ? 'Timed out.' : r.aborted ? 'Stopped.' : `Exited with ${r.code}.`) }) })
      if (ok) continue
      if (r.aborted) return stopped()
      // The whole log is kept as a blob, so a failure leaves something to read.
      const sha = kit.blobs.put(`${s.name}: ${s.command}\n\n${full}\n`)
      return {
        outcome: 'fail',
        reason: `The starter’s ${s.name} step ${r.timedOut ? 'timed out' : `failed (exit ${r.code})`}. Its log is stored as ${sha}.`,
        evidence: { checks: [...checks] }
      }
    }
  } finally {
    await scratch.dispose().catch(() => undefined)
  }
  if (ctx.signal.aborted) return stopped()

  // 5. Commit once (a finished commit is never repeated), and pass.
  const commit = done ? (head as string) : await git.commitAll(`Starter for ${app.name}`, `${TRAILER_KEY}: ${app.id}`)
  return { outcome: 'pass', commit, app: { setup: { commit, checks } }, evidence: { checks } }
}
