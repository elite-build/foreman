// `foreman connect [status|join|leave|cancel]`: this computer's link to the hub (docs/connect.md). With no
// word it signs in with GitHub: the answer carries the code to enter at github.com/login/device, and the command then
// watches `connect-status` until GitHub has been answered. `join` takes the one-time code the hub's Add machine shows.
import type { ConnectHubInfo } from '../../shared/connectHub'
import type { ConnectCancelResult, ConnectJoinResult, ConnectLeaveResult, ConnectSignInResult, ConnectStatusResult } from '../../shared/cli/connect'
import { paramsObject, textParam, type MethodDef } from './kit'
import { durationText, refused } from './refs'

/** What is true now, in words. A sign-in that is waiting is described without its code: only `connect-sign-in` gives that. */
function statusText(info: Omit<ConnectHubInfo, 'signIn'>): string {
  switch (info.phase) {
    case 'waiting':
      return 'Waiting for you to enter the code at GitHub. Run `foreman connect` to see it again, or `foreman connect cancel` to stop.'
    case 'registering':
      return 'GitHub said yes. Adding this computer to your list…'
    case 'registered': {
      const lines = [
        `Linked to ${info.hubUrl}${info.login ? ` as ${info.login}` : ''}, listed as “${info.name}” (${info.address || 'no private address set'}).`,
        info.lastCheckIn ? `Last check-in: ${durationText(Date.now() - info.lastCheckIn)} ago.` : 'No check-in yet.'
      ]
      if (info.lastError) lines.push(`The last check-in failed: ${info.lastError}`)
      return lines.join('\n')
    }
    case 'failed':
      return [`That did not work: ${info.lastError ?? 'unknown reason'}`, 'Run `foreman connect` to try again.'].join('\n')
    default:
      return ['This computer is not linked to a hub.', 'Run `foreman connect` to sign in with GitHub and add it to your list.'].join('\n')
  }
}

const withoutCode = (info: ConnectHubInfo): Omit<ConnectHubInfo, 'signIn'> => {
  const { signIn: _code, ...rest } = info
  return rest
}

const status: MethodDef = {
  tier: 'read',
  async handle(host): Promise<ConnectStatusResult> {
    const info = withoutCode(await host.api.connectHubInfo())
    return { ...info, text: statusText(info) }
  }
}

const signIn: MethodDef = {
  tier: 'admin',
  async handle(host): Promise<ConnectSignInResult> {
    const info = await host.api.connectHubSignIn().catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err)
      throw refused(message, /private access/i.test(message) ? 'Set the public address first: `foreman settings set devices.mobile-url https://<this computer’s public address>`, then `foreman settings set devices.mobile on`.' : undefined)
    })
    if (!info.signIn) return { ...info, text: statusText(info) }
    return { ...info, text: ['Sign in with GitHub to add this computer to your list.', `Open ${info.signIn.url} on any device and enter: ${info.signIn.code}`, 'Waiting…'].join('\n') }
  }
}

const cancel: MethodDef = {
  tier: 'admin',
  async handle(host): Promise<ConnectCancelResult> {
    const info = withoutCode(await host.api.connectHubCancelSignIn())
    return { ...info, text: 'Stopped waiting for GitHub.' }
  }
}

const join: MethodDef = {
  tier: 'admin',
  async handle(host, params): Promise<ConnectJoinResult> {
    const p = paramsObject(params)
    const info = await host.api.connectHubRegister(textParam(p, 'hub'), textParam(p, 'code')).catch((err: unknown) => {
      throw refused(err instanceof Error ? err.message : String(err), 'Check the hub’s address and make a fresh code: a code works once and lasts ten minutes.')
    })
    return { ...info, text: `Linked to ${info.hubUrl} as “${info.name}”.\nIt appears on your hub now and checks in every minute while Foreman is running.\nSigning in from the hub needs private access on: ${info.address}.` }
  }
}

const leave: MethodDef = {
  tier: 'admin',
  async handle(host): Promise<ConnectLeaveResult> {
    const before = await host.api.connectHubInfo()
    const info = await host.api.connectHubLeave()
    return { ...info, text: before.registered ? `Left ${before.hubUrl}. This computer no longer checks in, and tickets from that hub are refused. Remove it from the hub's list too.` : 'This computer was not linked to a hub.' }
  }
}

export const CONNECT_METHODS: Record<string, MethodDef> = {
  'connect-status': status,
  'connect-sign-in': signIn,
  'connect-cancel': cancel,
  'connect-join': join,
  'connect-leave': leave
}
