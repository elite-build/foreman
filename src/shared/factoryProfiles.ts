import { z } from 'zod'
import { stable } from './flows'

/** What a kind of product needs to be built and tested: where it runs, its checks and what it may reach. */
export interface TargetProfile {
  name: string
  version: number
  summary: string
  runsOn: 'linux-container' | 'mac-runner'
  // Words only in month 1; the starter files come in month 2.
  starter: { stack: string[] }
  // Cheapest first, at least one.
  checks: { name: string; command: string }[]
  realInterface: { kind: 'playwright' | 'http' | 'binary' | 'xcuitest'; command: string } | null
  tryIt: 'preview-url' | 'recording' | 'binary' | 'url'
  // Host names, optionally *.suffix; no scheme, port or path.
  network: { allow: string[] }
  container: { image: string; memoryMb: number; pids: number; cpus: number; tmpMb: number }
  outOfScope: string[]
}

const HOST = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i

const text = z.string().trim().min(1, 'must not be empty')

const profileSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'must be lower-case letters, digits and dashes, starting with a letter, up to 32 characters'),
    version: z.number().int('must be a whole number').min(1, 'must be 1 or more'),
    summary: text,
    runsOn: z.enum(['linux-container', 'mac-runner']),
    starter: z.object({ stack: z.array(text) }).strict(),
    checks: z.array(z.object({ name: text, command: text }).strict()).min(1, 'needs at least one check'),
    realInterface: z.object({ kind: z.enum(['playwright', 'http', 'binary', 'xcuitest']), command: text }).strict().nullable(),
    tryIt: z.enum(['preview-url', 'recording', 'binary', 'url']),
    network: z
      .object({ allow: z.array(z.string().regex(HOST, 'must be a host name, optionally *.suffix, with no scheme, port or path')) })
      .strict(),
    container: z
      .object({
        image: z.string(),
        memoryMb: z.number().int().min(256).max(65536),
        pids: z.number().int().min(64).max(65536),
        cpus: z.number().int().min(1).max(64),
        tmpMb: z.number().int().min(64).max(16384)
      })
      .strict(),
    outOfScope: z.array(text)
  })
  .strict()

/** The web app profile (plan section 4): types, lint, unit and build in a Linux container, reaching only the model API and npm. */
export const WEB_PROFILE: TargetProfile = {
  name: 'web',
  version: 1,
  summary: 'A web app: TypeScript, Next.js, Postgres, Drizzle, Tailwind, Vitest and Playwright, built and tested in a Linux container.',
  runsOn: 'linux-container',
  starter: { stack: ['TypeScript', 'Next.js', 'Postgres', 'Drizzle', 'Tailwind', 'Vitest', 'Playwright'] },
  checks: [
    { name: 'types', command: 'npm run typecheck' },
    { name: 'lint', command: 'npm run lint' },
    { name: 'unit', command: 'npm test' },
    { name: 'build', command: 'npm run build' }
  ],
  realInterface: { kind: 'playwright', command: 'npx playwright test' },
  tryIt: 'preview-url',
  network: { allow: ['api.anthropic.com', 'registry.npmjs.org'] },
  // The image is filled in by the sandbox runner (F3).
  container: { image: '', memoryMb: 4096, pids: 512, cpus: 2, tmpMb: 1024 },
  outOfScope: ['Production deploy']
}

export const BUILT_IN_PROFILES: readonly TargetProfile[] = [WEB_PROFILE]

/** What `factory new --target` takes in month 1. */
export const TARGET_CHOICES = ['web', 'auto'] as const

/** Checks a profile read from a file. Problems are plain lines of the form `<path>: <message>`. */
export function validateTargetProfile(raw: unknown): { profile: TargetProfile; problems: [] } | { problems: string[] } {
  const parsed = profileSchema.safeParse(raw)
  if (parsed.success) return { profile: parsed.data, problems: [] }
  return {
    problems: parsed.error.issues.map((issue) => `${issue.path.length ? issue.path.join('.') : 'profile'}: ${issue.message}`)
  }
}

/** The text a profile's fingerprint is made from; main hashes it. */
export function profileFingerprintText(p: TargetProfile): string {
  return stable(p)
}
