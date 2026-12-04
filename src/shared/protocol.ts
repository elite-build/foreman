// The socket protocol's version range (docs/server.md, "The wire"). Pure and import-free, so the native phone app
// (mobile/) can bundle it as well as type-check against it.
//
// A client and this server each speak a range of protocols; they talk in the highest one both speak. The app and the
// desktop release on their own schedules, so a bump must not cut off phones that haven't updated yet:
// - Adding a method, an optional field or an event is not a bump: an older client never asks for it.
// - Renaming or removing something a client uses, changing an argument's shape or a value's meaning is a bump of
//   API_PROTOCOL, and API_PROTOCOL_MIN stays where it was until phones have had time to update.
// What the phone app relies on is pinned in src/shared/phoneContract.ts, so a change to it fails `npm run typecheck`.

/** The newest protocol this desktop speaks. */
export const API_PROTOCOL = 1

/** The oldest protocol this desktop still serves. */
export const API_PROTOCOL_MIN = 1

export interface ProtocolRange {
  min: number
  max: number
}

/** The protocol two ranges share at best, or null when they don't overlap. */
export function agreeProtocol(server: ProtocolRange, client: ProtocolRange): number | null {
  const best = Math.min(server.max, client.max)
  return best >= Math.max(server.min, client.min) ? best : null
}

/** Which side has to update when two ranges don't overlap: the one whose newest protocol is older than the other's oldest. */
export function outdatedSide(server: ProtocolRange, client: ProtocolRange): 'server' | 'client' {
  return server.max < client.min ? 'server' : 'client'
}
