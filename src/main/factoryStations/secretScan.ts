// Searching a folder of committed files for secrets (docs/research/software-factory-adopt.md §4.5): with the repository's own
// gitleaks rules when gitleaks is installed, else with Foreman's patterns. Adopting and Verify both use it.
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { secretRule } from '../../shared/factorySecrets'
import type { RepoTreeEntry } from './appGit'

// A file bigger than this isn't read by the built-in scan (its name is still checked).
const MAX_SCANNED_BYTES = 2 * 1024 * 1024

/** What gitleaks found, as file paths; undefined when gitleaks isn't installed. */
export type GitleaksScan = (input: { dir: string; config: string; work: string }) => Promise<string[] | undefined>

/** gitleaks with the flags `scripts/check-security.mjs` uses, so a repository that passes its own check passes this one. */
export const runGitleaks: GitleaksScan = async ({ dir, config, work }) => {
  const report = path.join(work, 'gitleaks.json')
  const ignore = path.join(work, 'gitleaksignore')
  await writeFile(ignore, '')
  const args = ['dir', dir, '--config', config, '--gitleaks-ignore-path', ignore, '--ignore-gitleaks-allow', '--redact=100', '--no-banner', '--no-color', '--max-decode-depth=5', '--max-archive-depth=2', '--timeout=300', '--report-format=json', '--report-path', report]
  const code = await new Promise<number | 'missing'>((resolve, reject) => {
    execFile('gitleaks', args, { cwd: work, windowsHide: true, timeout: 330_000, maxBuffer: 8 * 1024 * 1024 }, (err) => {
      if (!err) return resolve(0)
      const c = (err as { code?: unknown }).code
      if (c === 'ENOENT') return resolve('missing')
      if (typeof c === 'number') return resolve(c)
      reject(err)
    })
  })
  if (code === 'missing') return undefined
  if (code !== 0 && code !== 1) throw new Error(`gitleaks failed (status ${code}), so the secret scan is incomplete.`)
  const found = JSON.parse(await readFile(report, 'utf8')) as { File?: string }[]
  return [...new Set(found.map((f) => path.relative(dir, path.resolve(dir, f.File ?? '')).replaceAll('\\', '/')))]
}

/** The paths of a folder the built-in scan flags, by name or content. */
export async function builtinScan(dir: string, entries: readonly Pick<RepoTreeEntry, 'path' | 'size'>[]): Promise<string[]> {
  const flagged: string[] = []
  for (const e of entries) {
    let text = ''
    if (e.size <= MAX_SCANNED_BYTES) {
      const bytes = await readFile(path.join(dir, ...e.path.split('/')))
      // Binary files aren't searched for tokens.
      if (!bytes.subarray(0, 8000).includes(0)) text = bytes.toString('utf8')
    }
    if (secretRule(e.path, text)) flagged.push(e.path)
  }
  return flagged
}
