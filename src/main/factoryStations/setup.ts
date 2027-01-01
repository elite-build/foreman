// The Setup station (docs/research/software-factory-impl-2.md §3.6): an empty folder to a committed starter whose checks pass.
// The approved blobs and the starter are written to the folder, installed and checked in the sealed box on a scratch copy (so
// the app's folder never holds node_modules or build output), and committed once, with a trailer that lets a re-run find its own
// finished commit.
import type { Dirent } from 'node:fs'
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { type StationContext, type StationResult, type StationRunner } from '../factory'
import type { CheckRun } from '../../shared/factory'
import { normalizePath } from '../../shared/factoryPaths'
import { SHAPE_FILES } from '../../shared/factoryShape'
import { UnsafePath, writeInside } from './fsSafe'
import type { BoxResult, StationKit } from './kit'
import { installSteps } from './profile'
import { commitTrailer } from './trailer'

const JUNK_FILES = ['.DS_Store', 'Thumbs.db', 'desktop.ini']
const INSTALL_TIMEOUT_MS = 10 * 60_000
const CHECK_TIMEOUT_MS = 10 * 60_000
const LOG_TAIL = 8000
const TRAILER_KEY = 'Foreman-Factory-Setup'
const WIN = process.platform === 'win32'
const caseKey = (p: string): string => (WIN ? p.toLowerCase() : p)

const tail = (text: string): string => (text.length > LOG_TAIL ? `[earlier output dropped]\n${text.slice(-LOG_TAIL)}` : text)

/**
 * Every path in the folder Setup may not find there: anything but the plan, the junk files, the approved files and, on a
 * re-run, the starter's own paths, at any depth, a link included. A stray inside `src/` or `factory/` (left by a killed Shape,
 * say) would otherwise be committed with the starter, unchecked: the box checks the starter as written, not the folder.
 */
async function notOurs(root: string, allowed: ReadonlySet<string>): Promise<string[]> {
  const dirs = new Set<string>()
  for (const p of allowed) {
    const parts = p.split('/')
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'))
  }
  const junk = new Set(JUNK_FILES.map(caseKey))
  const out: string[] = []
  async function walk(rel: string): Promise<void> {
    let entries: Dirent[]
    try {
      entries = await readdir(rel ? path.join(root, ...rel.split('/')) : root, { withFileTypes: true })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
      throw e
    }
    for (const d of entries) {
      const p = rel ? `${rel}/${d.name}` : d.name
      const k = caseKey(p)
      if (d.isFile() && (allowed.has(k) || junk.has(caseKey(d.name)))) continue
      if (d.isDirectory() && dirs.has(k)) await walk(p)
      else out.push(p)
    }
  }
  await walk('')
  return out.sort()
}

/** Writes each file below `dir`, never through a link: a write lands in the folder or not at all. */
async function writeAll(dir: string, files: { path: string; text: string }[]): Promise<void> {
  for (const f of files) await writeInside(dir, f.path, f.text)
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

  // 1. Is the folder still ours? The plan, the junk files, and the approved and starter paths themselves, at any depth. A `.git` is not
  // ours: the app's history is in Foreman's data folder.
  const extra = await notOurs(app.folder, new Set([...(planRel ? [planRel] : []), ...written.map((f) => f.path)].map(caseKey)))
  if (extra.length) {
    const more = extra.length > 5 ? ` and ${extra.length - 5} more` : ''
    return { outcome: 'fail', reason: `${app.folder} holds files that aren’t the plan or the starter (${extra.slice(0, 5).join(', ')}${more}). Setup wrote nothing; move them out and run it again.` }
  }
  if (ctx.signal.aborted) return stopped()

  // 2. Write what was approved (it wins over any edit), then the starter. 3. Git; a finished commit of ours is found by its trailer.
  try {
    await writeAll(app.folder, written)
  } catch (e) {
    if (e instanceof UnsafePath) return { outcome: 'fail', reason: `Setup could not write the starter: ${e.message}. Nothing was written through it.` }
    throw e
  }
  const git = kit.git(app)
  await git.init()
  const head = await git.head()
  const done = head !== undefined && (await commitTrailer(app.folder, head, TRAILER_KEY, git.gitDir)) === app.id

  // 4. Install and check, in the box on a scratch copy of what is (or was) committed.
  const scratch = await kit.scratch(app.id, 'setup')
  const checks: CheckRun[] = []
  try {
    if (done) await git.exportTo(head as string, scratch.dir)
    else await writeAll(scratch.dir, written)
    const steps: { name: string; command: string; timeoutMs: number }[] = []
    // The install, then (Electron) its binary from the image's cache, offline: the steps Tests and Verify run too.
    for (const s of installSteps(profile)) steps.push({ ...s, timeoutMs: INSTALL_TIMEOUT_MS })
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
