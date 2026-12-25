// Running an adopted repository's own commands (docs/research/software-factory-adopt.md §2.3 and D57): a scratch copy of a
// commit, the profile's environment, and the installed `node_modules` kept per lockfile and copied into later copies.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import type { FactoryApp, FactoryOrder } from '../../shared/factory'
import type { RepoProfile } from '../../shared/factoryRepoProfile'
import type { AppGit } from './appGit'
import type { BoxResult, StationKit } from './kit'

export const RESULT_BYTES = 64 * 1024 * 1024

/** The profile's environment for one run, with `{scratch}` as that run's own folder, outside the checkout. */
export function profileEnv(profile: RepoProfile, scratch: string): Record<string, string> {
  const dir = scratch.replaceAll('\\', '/')
  return Object.fromEntries(Object.entries(profile.env ?? {}).map(([k, v]) => [k, v.replaceAll('{scratch}', dir)]))
}

/** The hash of the files `[install] cache` names, at a commit: the key of the installed `node_modules`. */
export async function lockKey(git: Pick<AppGit, 'blobAt'>, profile: RepoProfile, commit: string): Promise<string> {
  const blobs: string[] = []
  for (const file of profile.install.cache) blobs.push(`${file}:${(await git.blobAt(commit, file)) ?? ''}`)
  return createHash('sha256').update([...profile.install.commands, ...blobs].join('\n')).digest('hex').slice(0, 24)
}

export interface RepoCommand {
  kit: StationKit
  app: FactoryApp
  order?: FactoryOrder
  station: string
  dir: string
  env: Record<string, string>
  signal: AbortSignal
}

export const runIn = (c: RepoCommand, command: string, timeoutMinutes: number, proxy: 'packages' | 'none' = 'none'): Promise<BoxResult> =>
  c.kit.box.run({
    app: c.app,
    ...(c.order ? { order: c.order } : {}),
    station: c.station,
    folder: c.dir,
    command: ['sh', '-c', command],
    env: c.env,
    proxy,
    timeoutMs: timeoutMinutes * 60_000,
    signal: c.signal,
    maxOutputBytes: RESULT_BYTES
  })

export const passed = (r: BoxResult): boolean => r.code === 0 && !r.timedOut && !r.aborted

/**
 * Gives a copy its `node_modules`: copied from the cache of this lockfile, else installed and then cached. Never linked, so a
 * run can't change what a later one gets. `failed` is the install step that didn't pass.
 */
export async function installInto(c: RepoCommand, profile: RepoProfile, key: string): Promise<{ cached: boolean; failed?: { command: string; result: BoxResult } }> {
  const cache = c.kit.cacheDir?.(c.app.id, key)
  const modules = path.join(c.dir, 'node_modules')
  if (cache && existsSync(path.join(cache, 'node_modules'))) {
    await cp(path.join(cache, 'node_modules'), modules, { recursive: true, verbatimSymlinks: true })
    return { cached: true }
  }
  for (const command of profile.install.commands) {
    const result = await runIn(c, command, profile.install.timeout_minutes, 'packages')
    if (!passed(result)) return { cached: false, failed: { command, result } }
  }
  if (cache && existsSync(modules)) {
    // Built beside its place and renamed into it, so the cache is whole or absent.
    const staged = `${cache}.new`
    await rm(staged, { recursive: true, force: true })
    await mkdir(staged, { recursive: true })
    await cp(modules, path.join(staged, 'node_modules'), { recursive: true, verbatimSymlinks: true })
    await rm(cache, { recursive: true, force: true })
    await rename(staged, cache)
  }
  return { cached: false }
}
