// Searching a folder of committed files for secrets (docs/research/software-factory-adopt.md §4.5): with the repository's own
// gitleaks rules when gitleaks is installed, else with Foreman's patterns. Adopting and Verify both use it. Each finding has a
// fingerprint, a hash of its file, rule and what matched: the owner exempts one finding by it (a fixture's placeholder), never a
// whole file, so a second token in the same file is still found. The text that matched is never shown.
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isSecretFileName, secretMatches } from '../../shared/factorySecrets'
import type { RepoTreeEntry } from './appGit'

// A file bigger than this isn't read by the built-in scan (its name is still checked).
const MAX_SCANNED_BYTES = 2 * 1024 * 1024

export interface SecretFinding {
  file: string
  line: number
  rule: string
  fingerprint: string
}

/** What gitleaks found; undefined when gitleaks isn't installed. */
export type GitleaksScan = (input: { dir: string; config: string; work: string }) => Promise<SecretFinding[] | undefined>

/** A finding's fingerprint: 16 hex characters of the hash of its file, rule and the text that matched. */
export const findingFingerprint = (file: string, rule: string, text: string): string => createHash('sha256').update(`${file}\0${rule}\0${text}`).digest('hex').slice(0, 16)
export const FINGERPRINT = /^[0-9a-f]{16}$/
/** One finding as the owner reads it: where it is, its rule and its fingerprint, never what matched. */
export const findingLine = (f: SecretFinding): string => `${f.file}${f.line ? `:${f.line}` : ''} ${f.rule} ${f.fingerprint}`
/** The findings the owner hasn't exempted by fingerprint. */
export const unexempted = (findings: readonly SecretFinding[], allowed: Iterable<string>): SecretFinding[] => {
  const ok = new Set(allowed)
  const seen = new Set<string>()
  return findings.filter((f) => !ok.has(f.fingerprint) && !seen.has(f.fingerprint) && seen.add(f.fingerprint)).sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1))
}

const binary = (bytes: Buffer): boolean => bytes.subarray(0, 8000).includes(0)
const textOf = (bytes: Buffer): string => (binary(bytes) ? bytes.toString('latin1') : bytes.toString('utf8'))
const fileIn = (dir: string, file: string): string => path.join(dir, ...file.split('/'))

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
  return gitleaksFindings(await readFile(report, 'utf8'), dir)
}

/**
 * gitleaks' JSON report as findings. --redact keeps the secret out of the report, so the lines it is on are read from the
 * scanned copy and hashed. A finding whose lines can't be read there (one inside an archive, or a path that isn't a file of
 * the copy) gets a fingerprint no exemption can name: an empty text would let one exemption cover every later secret there.
 */
export async function gitleaksFindings(report: string, dir: string): Promise<SecretFinding[]> {
  const found = JSON.parse(report) as { File?: string; RuleID?: string; StartLine?: number; EndLine?: number }[]
  const out: SecretFinding[] = []
  for (const f of found) {
    const file = path.relative(dir, path.resolve(dir, f.File ?? '')).replaceAll('\\', '/')
    const rule = f.RuleID ?? 'gitleaks'
    const start = Math.max(1, f.StartLine ?? 1)
    const bytes = file && !file.startsWith('..') ? await readFile(fileIn(dir, file)).catch(() => undefined) : undefined
    const lines = bytes ? textOf(bytes).split('\n').slice(start - 1, Math.max(start, f.EndLine ?? start)).join('\n').trim() : ''
    out.push({ file, line: start, rule, fingerprint: findingFingerprint(file, rule, lines || `unreadable ${randomUUID()}`) })
  }
  return out
}

/** The finding for a file whose name says it holds credentials, which gitleaks' content rules don't cover: its whole text. */
export async function nameFindings(dir: string, files: readonly string[]): Promise<SecretFinding[]> {
  const out: SecretFinding[] = []
  for (const file of files.filter(isSecretFileName)) {
    const text = textOf(await readFile(fileIn(dir, file)))
    out.push({ file, line: 1, rule: 'secret-file-name', fingerprint: findingFingerprint(file, 'secret-file-name', text) })
  }
  return out
}

/**
 * The built-in scan of a folder's files, by name and content: every match, a binary read byte for byte. A file too big to read
 * is a finding of its own when `unread` says so (Verify: a change can't hide a token in a big file); else only its name is checked.
 */
export async function builtinScan(dir: string, entries: readonly Pick<RepoTreeEntry, 'path' | 'size'>[], opts: { unread?: boolean } = {}): Promise<SecretFinding[]> {
  const out: SecretFinding[] = []
  for (const e of entries) {
    if (e.size > MAX_SCANNED_BYTES) {
      if (opts.unread) out.push({ file: e.path, line: 0, rule: 'too-big-to-scan', fingerprint: findingFingerprint(e.path, 'too-big-to-scan', createHash('sha256').update(await readFile(fileIn(dir, e.path))).digest('hex')) })
      if (isSecretFileName(e.path)) out.push(...(await nameFindings(dir, [e.path])))
      continue
    }
    const bytes = await readFile(fileIn(dir, e.path))
    // A file with NULs is read byte for byte, and again without them: a token in UTF-16 is its letters with a NUL between.
    const texts = binary(bytes) ? [bytes.toString('latin1'), bytes.toString('latin1').replaceAll('\0', '')] : [bytes.toString('utf8')]
    const seen = new Set<string>()
    for (const [i, text] of texts.entries()) {
      for (const m of secretMatches(e.path, text)) {
        if (i > 0 && m.rule === 'secret-file-name') continue
        const fingerprint = findingFingerprint(e.path, m.rule, m.text)
        if (seen.has(fingerprint)) continue
        seen.add(fingerprint)
        out.push({ file: e.path, line: m.line, rule: m.rule, fingerprint })
      }
    }
  }
  return out
}
