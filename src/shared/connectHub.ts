// What this computer says about its link to the hub (docs/connect.md): the answer of `connectHubInfo`, what
// `foreman connect status` prints and what Settings → Connections → Remote access draws. The check-in secret is only in the
// vault. The GitHub code (`signIn.code`) decides which account the computer registers under, so only a session that may
// administer Foreman is told it (src/main/api/dispatch.ts).

/** The hub a fresh Foreman signs in to. `devices.connect-hub-url` changes it, for a hub of your own. */
export const DEFAULT_HUB_URL = 'https://app.foremanapp.dev'

/** idle: not linked. waiting: the code is on screen and GitHub hasn't been answered. registering: GitHub said yes. */
export type ConnectPhase = 'idle' | 'waiting' | 'registering' | 'registered' | 'failed'

/** The tunnel the hub made for this computer: off (not run), downloading its program, starting, running, or failed (it retries). */
export type TunnelState = 'off' | 'downloading' | 'starting' | 'running' | 'failed'

export interface ConnectHubInfo {
  registered: boolean
  phase: ConnectPhase
  /** The hub this computer is linked to, or the one a sign-in would use. */
  hubUrl: string
  machineId: string
  /** The name the hub lists this computer by. */
  name: string
  /** The public address it gave the hub (its private address). Empty before a sign-in with no address: the hub makes one. */
  address: string
  /** Whether the hub says it makes tunnels, asked when this computer has no address to give it; absent when unknown. */
  hubMakesTunnels?: boolean
  /** Set when the address is a tunnel the hub made and this computer runs. */
  tunnel?: { hostname: string; state: TunnelState; error?: string }
  /** The GitHub account it is registered under. */
  login?: string
  /** While waiting for the person at GitHub: what to type and where. Never sent to a phone or a browser. */
  signIn?: { code: string; url: string; expiresAt: number }
  /** When the hub last answered a check-in, in ms since the epoch. */
  lastCheckIn?: number
  /** Why the last sign-in or check-in failed, if it did. */
  lastError?: string
}

/** A device that came in through the hub, as a computer tells the hub about it. */
export interface ConnectDeviceReport {
  tag: string
  name: string
  kind: 'phone' | 'browser'
  lastSeen: string
}
