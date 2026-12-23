// A station's own finished commit is found by its trailer (docs/research/software-factory-impl-2.md §3.6, "Crash-safe
// re-runs"): never by what the tree at HEAD holds, which an earlier run, a reopen or an agent can have left there.
import { execFile } from 'node:child_process'
import path from 'node:path'
import { assertGitRepoSafe, hardenedGitEnv, hardenedGitOptions } from '../factoryPublish'

/**
 * The value of the `key` trailer on the last line of a commit's message, read through hardened git, or undefined. Read from the app's
 * git directory (`gitDir`, Foreman's, outside `folder`) by name and from inside it, so the app's work tree is never opened and no
 * repository is looked for around it.
 */
export function commitTrailer(folder: string, sha: string, key: string, gitDir: string = path.join(folder, '.git')): Promise<string | undefined> {
  if (!/^[0-9a-f]{40}$/.test(sha)) return Promise.resolve(undefined)
  // Before any git reads the folder's config (a planted include is refused, not read as "no trailer").
  try {
    assertGitRepoSafe(folder, gitDir)
  } catch (e) {
    return Promise.reject(e)
  }
  const env = { ...hardenedGitEnv(), GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(gitDir)) }
  return new Promise((resolve) => {
    execFile('git', [...hardenedGitOptions(), `--git-dir=${gitDir}`, '--no-pager', 'cat-file', 'commit', sha], { cwd: gitDir, env, windowsHide: true, shell: false, encoding: 'utf8', timeout: 20_000 }, (err, stdout) => {
      if (err) return resolve(undefined)
      const body = stdout.slice(stdout.indexOf('\n\n') + 2).trimEnd().split('\n')
      const last = body[body.length - 1] ?? ''
      resolve(last.startsWith(`${key}: `) ? last.slice(key.length + 2) : undefined)
    })
  })
}
