// Parameters and results of the `foreman connect` methods (src/main/cli/connect.ts). Each result has a `text` the command
// prints unless --json is given. The facts are `ConnectHubInfo`; nothing here is secret, and the GitHub code is only in the
// answer to `connect-sign-in`, which needs the admin tier (a sign-in that is waiting is not described to a reader).
import type { ConnectHubInfo } from '../connectHub'

export type ConnectStatusResult = Omit<ConnectHubInfo, 'signIn'> & { text: string }

export interface ConnectJoinParams {
  // The hub's address, like https://app.example.com.
  hub: string
  // The one-time code the hub's Add machine shows.
  code: string
}

export type ConnectJoinResult = ConnectHubInfo & { text: string }
export type ConnectLeaveResult = ConnectHubInfo & { text: string }
// The answer carries `signIn` (the code and where to enter it) while it waits.
export type ConnectSignInResult = ConnectHubInfo & { text: string }
export type ConnectCancelResult = Omit<ConnectHubInfo, 'signIn'> & { text: string }
