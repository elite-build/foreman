// What the factory counts as a secret in an adopted repository (docs/research/software-factory-adopt.md §4.5): file names
// that hold credentials and tokens of real shape and length. It backs up the repository's own gitleaks rules, and is used
// where gitleaks isn't installed. A match is named by its rule and file, never by its text. Pure.

const SECRET_NAMES = [
  /^\.env(\..+)?$/,
  /\.(pem|key|p12|pfx)$/,
  /^id_(rsa|ed25519)(?!.*\.pub$).*$/,
  /^credentials\.json$/,
  /^service-account.*\.json$/,
  /^\.netrc$/
]
const EXAMPLE_ENV = /^\.env\.(example|sample)$/

const boundary = '(?<![A-Za-z0-9_-])'
const TOKENS: readonly { rule: string; re: RegExp }[] = [
  { rule: 'github-token', re: new RegExp(`${boundary}gh[po]_[A-Za-z0-9]{36}`) },
  { rule: 'github-fine-grained-token', re: new RegExp(`${boundary}github_pat_[A-Za-z0-9_]{36,}`) },
  { rule: 'anthropic-key', re: new RegExp(`${boundary}sk-ant-[A-Za-z0-9_-]{20,}`) },
  { rule: 'openai-key', re: new RegExp(`${boundary}sk-(proj-)?[A-Za-z0-9_]{32,}`) },
  { rule: 'aws-access-key', re: new RegExp(`${boundary}AKIA[0-9A-Z]{16}(?![0-9A-Z])`) },
  { rule: 'slack-token', re: new RegExp(`${boundary}xox[abpr]-[0-9]{6,}-[A-Za-z0-9-]{10,}`) },
  { rule: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { rule: 'gitlab-token', re: new RegExp(`${boundary}glpat-[A-Za-z0-9_-]{20,}`) }
]

const baseName = (file: string): string => file.slice(file.lastIndexOf('/') + 1)

/** True for a tracked file whose name says it holds credentials. */
export function isSecretFileName(file: string): boolean {
  const name = baseName(file.replaceAll('\\', '/')).toLowerCase()
  return !EXAMPLE_ENV.test(name) && SECRET_NAMES.some((re) => re.test(name))
}

/** The rule a token in `text` matches, or undefined. */
export function tokenRule(text: string): string | undefined {
  return TOKENS.find((t) => t.re.test(text))?.rule
}

export interface SecretMatch {
  rule: string
  // 1-based, where the match starts.
  line: number
  // What matched, to be hashed into the finding's fingerprint and never shown.
  text: string
}

// A private key's whole block, so a fingerprint of a placeholder's header can't stand for a real key under it.
const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g
const REGISTRY_LINE = /^.*(?:_authToken|npmAuthToken).*$/gm

const lineAt = (text: string, index: number): number => text.slice(0, index).split('\n').length

/** Every match in a file, each one apart (two tokens in a file are two matches): its name, a registry token, each token. */
export function secretMatches(file: string, text: string): SecretMatch[] {
  const out: SecretMatch[] = []
  const name = baseName(file.replaceAll('\\', '/')).toLowerCase()
  if (isSecretFileName(file)) out.push({ rule: 'secret-file-name', line: 1, text })
  const all = (rule: string, re: RegExp): void => {
    for (const m of text.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))) out.push({ rule, line: lineAt(text, m.index), text: m[0] })
  }
  if (name === '.npmrc' || name === '.yarnrc.yml' || name === '.yarnrc') all('registry-token', REGISTRY_LINE)
  for (const t of TOKENS) all(t.rule, t.rule === 'private-key' ? PRIVATE_KEY_BLOCK : t.re)
  return out
}

/** The rule a file trips by its name or content, or undefined. */
export function secretRule(file: string, text: string): string | undefined {
  if (isSecretFileName(file)) return 'secret-file-name'
  const name = baseName(file.replaceAll('\\', '/')).toLowerCase()
  if ((name === '.npmrc' || name === '.yarnrc.yml' || name === '.yarnrc') && /_authToken|npmAuthToken/.test(text)) return 'registry-token'
  return tokenRule(text)
}
