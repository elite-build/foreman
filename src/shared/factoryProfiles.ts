import { z } from 'zod'
import { stable } from './flows'

/** What a kind of product needs to be built and tested: where it runs, its checks and what it may reach. */
export interface TargetProfile {
  name: string
  version: number
  summary: string
  runsOn: 'linux-container'
  // `id` names the starter's folder under resources/factory/starters (src/main/factoryStarters.ts); null for words only.
  starter: { stack: string[]; id: string | null }
  // Cheapest first, at least one.
  checks: { name: string; command: string }[]
  realInterface: { kind: 'playwright' | 'electron' | 'http' | 'binary'; command: string } | null
  tryIt: 'preview-url' | 'recording' | 'binary' | 'url'
  // Host names, optionally *.suffix; no scheme, port or path.
  network: { allow: string[] }
  // `image` is symbolic: 'node' is resolved to the pinned foreman-factory-node image, '' means none chosen.
  container: { image: 'node' | ''; memoryMb: number; pids: number; cpus: number; tmpMb: number }
  // The install command, run once before the checks; null when there is none.
  install: string | null
  // Run the checks and the real interface under xvfb-run (a desktop app).
  display: boolean
  // Set in every container run for this profile.
  env: Record<string, string>
  // Scenario tests: where they live, how to run them and the format their results are printed in.
  acceptance: { dir: 'acceptance'; command: string; results: 'vitest-json' | 'playwright-json' } | null
  // Paths the agent may not change, besides the factory's own frozen set.
  frozen: string[]
  // Copied into every Verify's evidence.
  notVerified: string[]
  outOfScope: string[]
}

const HOST = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i

const ID = /^[a-z][a-z0-9-]{0,31}$/
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const RELATIVE_PATH = /^(?![/\\])(?!(.*\/)?\.\.(\/|$))\S+$/

const text = z.string().trim().min(1, 'must not be empty')

const profileSchema = z
  .object({
    name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'must be lower-case letters, digits and dashes, starting with a letter, up to 32 characters'),
    version: z.number().int('must be a whole number').min(1, 'must be 1 or more'),
    summary: text,
    runsOn: z.literal('linux-container'),
    starter: z.object({ stack: z.array(text), id: z.string().regex(ID, 'must be lower-case letters, digits and dashes').nullable() }).strict(),
    checks: z.array(z.object({ name: text, command: text }).strict()).min(1, 'needs at least one check'),
    realInterface: z.object({ kind: z.enum(['playwright', 'electron', 'http', 'binary']), command: text }).strict().nullable(),
    tryIt: z.enum(['preview-url', 'recording', 'binary', 'url']),
    network: z
      .object({ allow: z.array(z.string().regex(HOST, 'must be a host name, optionally *.suffix, with no scheme, port or path')) })
      .strict(),
    container: z
      .object({
        image: z.enum(['node', '']),
        memoryMb: z.number().int().min(256).max(65536),
        pids: z.number().int().min(64).max(65536),
        cpus: z.number().int().min(1).max(64),
        tmpMb: z.number().int().min(64).max(16384)
      })
      .strict(),
    install: text.nullable(),
    display: z.boolean(),
    env: z.record(z.string().regex(ENV_NAME, 'must be an environment variable name'), z.string()),
    acceptance: z
      .object({ dir: z.literal('acceptance'), command: text, results: z.enum(['vitest-json', 'playwright-json']) })
      .strict()
      .nullable(),
    frozen: z.array(z.string().regex(RELATIVE_PATH, 'must be a relative path or glob, with no .. or leading /')),
    notVerified: z.array(text),
    outOfScope: z.array(text)
  })
  .strict()

/**
 * The web app profile (plan section 3.5): types, lint, unit and build in a Linux container, reaching only the model API and npm.
 * Version 2 adds the starter, install, env, acceptance and frozen fields; month 1's packets pinned version 1 and stay valid.
 */
export const WEB_PROFILE: TargetProfile = {
  name: 'web',
  version: 2,
  summary: 'A web app: TypeScript, Next.js, Postgres (PGlite in development), Drizzle, Tailwind, Vitest and Playwright, built and tested in a Linux container.',
  runsOn: 'linux-container',
  starter: { stack: ['TypeScript', 'Next.js', 'Tailwind', 'Drizzle', 'PGlite', 'Vitest', 'Playwright', 'ESLint'], id: 'web' },
  checks: [
    { name: 'types', command: 'npm run typecheck' },
    { name: 'lint', command: 'npm run lint' },
    { name: 'unit', command: 'npm test' },
    { name: 'build', command: 'npm run build' }
  ],
  realInterface: { kind: 'playwright', command: 'npx playwright test' },
  tryIt: 'preview-url',
  network: { allow: ['api.anthropic.com', 'registry.npmjs.org'] },
  container: { image: 'node', memoryMb: 4096, pids: 512, cpus: 2, tmpMb: 1024 },
  install: 'npm ci --ignore-scripts --no-audit --no-fund',
  display: false,
  env: { NEXT_TELEMETRY_DISABLED: '1', CI: '1' },
  acceptance: {
    dir: 'acceptance',
    command: 'npx playwright test --config acceptance/harness/playwright.config.ts --reporter=json',
    results: 'playwright-json'
  },
  // The configs that decide what the checks accept: loosening one is a way to pass without fixing anything.
  frozen: ['next.config.*', 'electron.vite.config.*', 'vite.config.*', 'vitest.config.*', 'playwright.config.*', 'eslint.config.*', 'tsconfig*.json', 'e2e/**', 'acceptance/**'],
  notVerified: ['Production deploy'],
  outOfScope: ['Production deploy']
}

/**
 * The Electron desktop app profile (plan sections 3.5 and 5.1, D24). Everything runs in the Linux container: the checks, the build
 * and the scenarios, which launch the built app under xvfb-run with Playwright's `_electron`. The factory never packages for
 * Windows (electron-builder hooks would run agent code on the host); what the container can't check is listed in notVerified.
 */
export const ELECTRON_PROFILE: TargetProfile = {
  name: 'electron',
  version: 1,
  summary: 'An Electron desktop app: electron-vite (main, preload, renderer), React, TypeScript, Vitest and Playwright `_electron`, built and tested on Linux in a container under xvfb.',
  runsOn: 'linux-container',
  starter: { stack: ['Electron', 'electron-vite', 'React', 'TypeScript', 'Vitest', 'Playwright _electron', 'ESLint'], id: 'electron' },
  checks: [
    { name: 'types', command: 'npm run typecheck' },
    { name: 'lint', command: 'npm run lint' },
    { name: 'unit', command: 'npm test' },
    { name: 'build', command: 'npm run build' }
  ],
  realInterface: { kind: 'electron', command: 'npx playwright test' },
  tryIt: 'recording',
  network: { allow: ['api.anthropic.com', 'registry.npmjs.org'] },
  container: { image: 'node', memoryMb: 4096, pids: 1024, cpus: 2, tmpMb: 2048 },
  install: 'npm ci --ignore-scripts --no-audit --no-fund',
  display: true,
  env: { CI: '1', ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
  acceptance: {
    dir: 'acceptance',
    command: 'npx playwright test --config acceptance/harness/playwright.config.ts --reporter=json',
    results: 'playwright-json'
  },
  frozen: ['next.config.*', 'electron.vite.config.*', 'vite.config.*', 'vitest.config.*', 'playwright.config.*', 'eslint.config.*', 'tsconfig*.json', 'e2e/**', 'acceptance/**'],
  notVerified: [
    'The Windows installer (NSIS or Squirrel)',
    'Code signing',
    'Auto-update',
    'Windows-only native modules',
    'Windows paths and shell integration',
    'GPU rendering and tray behaviour'
  ],
  outOfScope: ['Packaging or releasing an installer', 'Production deploy']
}

/** The API service profile (plan section 3.5): a Hono service on Node, checked and exercised over HTTP on 127.0.0.1 in the container. */
export const API_PROFILE: TargetProfile = {
  name: 'api',
  version: 1,
  summary: 'An HTTP API service: TypeScript, Hono on Node, Postgres (PGlite in development), Drizzle and Vitest, built and tested in a Linux container.',
  runsOn: 'linux-container',
  starter: { stack: ['TypeScript', 'Hono', 'Drizzle', 'PGlite', 'Vitest', 'ESLint'], id: 'api' },
  checks: [
    { name: 'types', command: 'npm run typecheck' },
    { name: 'lint', command: 'npm run lint' },
    { name: 'unit', command: 'npm test' },
    { name: 'build', command: 'npm run build' }
  ],
  realInterface: { kind: 'http', command: 'npm run e2e' },
  tryIt: 'url',
  network: { allow: ['api.anthropic.com', 'registry.npmjs.org'] },
  container: { image: 'node', memoryMb: 4096, pids: 512, cpus: 2, tmpMb: 1024 },
  install: 'npm ci --ignore-scripts --no-audit --no-fund',
  display: false,
  env: { CI: '1' },
  acceptance: {
    dir: 'acceptance',
    command: 'npx vitest run --config acceptance/harness/vitest.config.ts --reporter=json',
    results: 'vitest-json'
  },
  frozen: ['next.config.*', 'electron.vite.config.*', 'vite.config.*', 'vitest.config.*', 'playwright.config.*', 'eslint.config.*', 'tsconfig*.json', 'e2e/**', 'acceptance/**'],
  notVerified: ['Production deploy'],
  outOfScope: ['Production deploy']
}

export const BUILT_IN_PROFILES: readonly TargetProfile[] = [WEB_PROFILE, ELECTRON_PROFILE, API_PROFILE]

/** What `factory new --target` takes. `auto` lets Shape choose. */
export const TARGET_CHOICES = ['web', 'electron', 'api', 'auto'] as const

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
