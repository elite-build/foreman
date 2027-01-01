// The Factory screen's actions (decision 2026-12-25: the screen acts, the CLI is the alternative). Each one is carried out
// by the same method `foreman factory …` calls (main/factoryWindow.ts), with the same checks. They are the desktop window's
// alone: the Api methods that take them are window scope (shared/api.ts), which no phone, browser, paired computer or agent holds.
import type { FactoryRunner } from './factoryRunner'

export type FactoryAction =
  | { kind: 'create'; folder: string; plan: string; target: string; turns?: number; runner?: FactoryRunner; acceptNoSandbox?: boolean }
  // Every open question gets `answers`' text, or else Shape's recommendation.
  | { kind: 'answer'; appId: string; answers: Record<string, string> }
  // `hash` is the full hash of the packet the screen showed: nothing is approved unless it is still the packet's.
  | { kind: 'approve'; appId: string; orderId?: string; hash: string }
  | { kind: 'send-back'; appId: string; orderId?: string; note: string }
  | { kind: 'pause'; appId: string; orderId?: string }
  | { kind: 'resume'; appId: string; orderId?: string }
  | { kind: 'discard'; appId: string; orderId: string; reopenWhen: string }
  | { kind: 'order-add'; appId: string; requirement: string }
  // Raises a budget: a work order's or an app's model calls, or an app's dollars.
  | { kind: 'budget'; appId: string; orderId?: string; turns?: number; usd?: number }
  | { kind: 'halt'; reason: string }
  | { kind: 'unhalt' }
  // Without `appId`: the factory's default runner.
  | { kind: 'runner'; appId?: string; runner: FactoryRunner; acceptNoSandbox?: boolean }
  | { kind: 'wsl-setup' }
  // The doctor, for the runners in use.
  | { kind: 'check' }
  // The token goes to the key store and never comes back. With `capUsd` it is an API key with that monthly cap.
  | { kind: 'key-set'; key: string; capUsd?: number }
  | { kind: 'key-clear' }
  // With `create`: a new private repository, the app's first commit pushed to it as `main`, then publishing on.
  | { kind: 'publishing-on'; appId: string; repo: string; account: string; create?: boolean }
  | { kind: 'publishing-off'; appId: string }
  | { kind: 'publish'; appId: string; orderId: string; planHash: string }
  | { kind: 'ci-receipt'; appId: string; orderId: string }
  | { kind: 'gh-switch'; account: string }
  // Copy an existing repository into Foreman's data folder: `repo` (a GitHub owner/name) or `from` (a folder here), not both.
  | { kind: 'adopt'; name: string; repo?: string; from?: string; account?: string; base?: string; notSecret?: string; turns?: number; runner?: FactoryRunner; acceptNoSandbox?: boolean }
  // `toml` is the whole profile as shown and `hash` its full hash: nothing is confirmed unless they still match.
  | { kind: 'profile-confirm'; appId: string; toml: string; hash: string }
  | { kind: 'baseline'; appId: string }
  | { kind: 'quarantine'; appId: string; tests: string[]; reopenWhen: string }
  | { kind: 'request'; appId: string; request: string }

/** Why an action did nothing, where the screen has its own words for it. */
// `pushed`: the branch went out, but the draft pull request wasn't opened (publishing again opens it).
export type FactoryRefusal = 'packet-changed' | 'plan-changed' | 'station-running' | 'pushed' | 'gh-account' | 'refused'

export type FactoryActionResult =
  // `text` is the CLI's own sentence, in English like the CLI's output.
  | { ok: true; text: string; appId?: string; url?: string }
  // `hash` is what the packet or plan is now, when that is why it was refused.
  | { ok: false; refusal: FactoryRefusal; message: string; hash?: string }

export interface FactoryCheckItem {
  name: string
  status: 'ok' | 'problem' | 'note'
  detail: string
  fix?: string
}

export interface FactorySetupStatus {
  flows: boolean
  // The dev demo: nothing here reaches Docker, gh or WSL.
  demo: boolean
  // Setup has been passed once, or there are apps: the setup page no longer shows by itself.
  done: boolean
  defaultRunner: FactoryRunner
  // Why WSL can't be chosen on this computer, when it can't.
  wslUnavailable?: string
  // What credential is saved. Never any part of it.
  key?: { mode: 'subscription' | 'api'; setAt: string; capUsd?: number }
  check: {
    running: boolean
    // The runners the check covers: the ones the apps use, else the default.
    runners: FactoryRunner[]
    // The last run's checks in this Foreman, or the running one's so far.
    items: FactoryCheckItem[]
    passed: boolean
    at?: string
    // The newest line of a running check's or the WSL setup's output.
    line?: string
    error?: string
  }
  wsl: { running: boolean; steps: FactoryCheckItem[] }
}

/** What `factoryInspect` says about a folder and a plan before an app is started from them. */
export interface FactoryInspection {
  folder?: { state: 'missing' | 'empty' } | { state: 'refused'; message: string; entries?: string[] }
  plan?: { ok: true; bytes: number; lines: number; head: string } | { ok: false; message: string }
}

/** What `factoryProfileCheck` says about a profile's text before it is confirmed. Nothing is saved. */
export interface FactoryProfileCheck {
  // The text's hash, absent while it has problems.
  hash?: string
  // `<key>: <message>`, as `foreman factory profile` words them.
  problems: string[]
  // The repository's own guards this text leaves changeable (protected paths the detector proposes and it doesn't).
  unprotected: string[]
}

/** The Pull request page's publishing part: the opt-in, and the dry run of exactly what Push would do. */
export interface FactoryPublishView {
  publishing: { on: boolean; repo?: string; account?: string; why?: string }
  accounts: { login: string; active: boolean }[]
  // Setup's first commit, which a new repository gets as `main`; absent before Setup has passed.
  firstCommit?: string
  plan?: { hash: string; repo: string; account: string; branch: string; commit: string; base: string; title: string; body: string; files: string[]; isNew: boolean }
  blockers: string[]
  stationRunning: boolean
  published?: { url?: string; head: string; at: string }
}
