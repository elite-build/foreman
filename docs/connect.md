# Connect: using Foreman from anywhere

A phone or a browser anywhere signs in to the hub (a page at `app.foremanapp.dev`, or one you host yourself) with GitHub, sees the computers where it signed in with the same account, and opens one. The hub only vouches for who is asking; the computer decides. This document is the design and the reference for `src/main/connect.ts`, `src/main/connectHub.ts`, the `/api/connect/redeem` route in `src/main/mobile.ts`, `resources/mobile/app.js`, the Remote access section of Settings, the phone app's hub screen, and the hub itself, which lives in its own repository. What is not built yet is in §8.

It reverses two earlier exclusions, "a hosted relay, for now" (`docs/decisions.md`, 2026-11-25) and "hosted relays … or any Foreman account" (`docs/server.md` §9). The entry that says why is in `docs/decisions.md`.

## Assumptions

Written down because they were defaulted, not chosen. Change them here first.

- **GitHub is the only account.** A GitHub user id is the identity. No Foreman account, no password, no other provider (those are issue #304). The hub's session lasts a day: sign in once a day.
- **Not sold.** No plans, no billing. The hub is open to the GitHub ids in `ALLOWED_GITHUB_IDS`, or to anyone when `OPEN_TO_ANYONE` is `true`, and to nobody when neither is set.
- **Client anywhere, computer at home.** Running Foreman on a rented server with no screen is a separate piece of work (`docs/server.md` §8).
- **The owner's Cloudflare account** hosts the hub (a Worker and D1). A computer either gets its public address from the hub (a tunnel the hub makes, §6) or brings one of its own (a Cloudflare Tunnel, or Tailscale Funnel).

## 1. What stays the same

- **A computer serves its own interface.** `/app`, `/api/ws`, scopes, revoke and `bye revoked` are as `docs/server.md` describes. The hub serves no Foreman code.
- **The hub is not in the data path.** After sign-in, the browser talks to the computer's own public address.
- **The hub holds no credential for a computer.** It can sign a ticket; it cannot read a chat, and a ticket is worth one sign-in on one computer, for the account that computer belongs to, for about a minute.
- **One hub, many accounts, nothing shared.** Every machine, code and device list belongs to one GitHub account, and no route reads or changes another's.
- **Signing in ends in the same record.** A ticket becomes a `MobileDevice` and its vault secret through `MobileService.enroll`, the function pairing approval uses, so scopes, the device list and revoking work unchanged.

## 2. The public address

The private listener on `127.0.0.1:47632` already accepts any HTTPS origin in `mobileUrl` (it checks the `Origin` header against it, not the `Host`). A tunnel whose public hostname forwards to `http://127.0.0.1:47632` is therefore all a computer needs:

```bash
cloudflared tunnel run --token <token>   # a remotely-managed tunnel, ingress → http://127.0.0.1:47632
```

Then set **Settings → Connections → Devices → Private address** to the tunnel's `https://` hostname. Tailscale Serve and Funnel work the same way. Or leave the address empty and sign in: a hub that makes tunnels gives the computer one (§6, "Tunnels the hub makes").

## 3. The ticket

`<payload>.<signature>`, both base64url. The payload is JSON; the signature is Ed25519 over the payload's base64url text.

```ts
interface ConnectTicket {
  v: 1
  aud: string  // the computer's origin, exactly its mobileUrl ("https://desk.example.com")
  jti: string  // random, used once
  iat: number  // seconds since the epoch
  exp: number  // iat + 60
  sub: string  // who the hub says is asking: "github:octocat"
  uid?: string // that account's GitHub numeric id ("583231"); the computer pins its owner by it
  dev?: string // the asking browser's or phone's device tag, a random 16-64 character string from a hub cookie
}
```

The computer holds the hub's public key (`connectHubKey`, 32 raw bytes, base64url), which registering saves (§6); setting it by hand is no longer enough, because the computer also needs its owner on record. A computer with no key refuses every ticket, and the route does not exist on the same-Wi-Fi listener. It accepts a ticket when all of these hold:

1. The signature verifies with the pinned key.
2. `aud` equals its own `mobileUrl`, so a ticket for one computer is no use on another.
2b. **`uid` is its owner.** One key signs for every account and an address is public, so the audience alone doesn't say whose computer it is: without this, another account could register a computer's address on the hub, ask for a ticket and walk in. A computer records its owner's GitHub id when it registers (`state.connectHub.userId`) and takes only that account's tickets. One with no owner on record (its key was set by hand, or it joined a hub that doesn't say, which registering now refuses) takes no ticket at all until it signs in again.
3. `exp` is in the future, `exp - iat` is at most 120 s, and `iat` is not after now plus 30 s of clock skew.
4. `jti` has not been seen (remembered until `exp`), and `iat` is not before the service started (give or take the same 30 s), so a restart does not reopen a replay window.

## 4. Redeeming

The hub sends the browser to `https://<computer>/?then=/app#ticket=<ticket>`. As with `#pair=`, the fragment is never sent to a server and is stripped from history. The page posts the ticket to the computer:

`POST /api/connect/redeem { ticket, name?, kind? }` on the private listener, with the page's own `Origin` (the same guard every POST has).

- **A device it has seen** (a record whose `connect.tag` is the ticket's `dev`) still asks while approval is on: the tag is the hub's word, and a hub that was taken over could say any tag it had stored, which would otherwise be a session with no one at the computer. Approving renews that record (a new credential that ends the old one, the access chosen now) instead of adding another. With approval off it is renewed silently, since the ticket is the approval. The tag is also how the hub's list can say "This browser is approved": the computer has approved it before, which is not a promise that it won't ask again if the browser lost its cookie. A browser that still holds its cookie never asks: the page checks `/api/session` first. A device paired the ordinary way, with a QR code, has no tag and is never matched.
- **Require approval for new devices** (`connectRequireApproval`, on by default): the route makes a pending pairing exactly as `/api/pair/start` does, named "Chrome on Windows (github:octocat)", and answers `{ id, code, expiresAt }`. The person at the computer sees the same dialog, approves it with the access they choose, and the page finishes through `/api/pair/status`. With nobody at the computer a new device waits; one already signed in keeps its cookie for a year. The device record keeps `connect: { user, tag }` either way.
- **Off:** the ticket is the approval. The route enrolls a device with `operate` scope and answers `{ state: 'approved' }` with the `foreman_mobile` cookie, the same cookie pairing sets. A stolen hub login is then enough to control the computer, which is the trade for not needing to be at it.

A ticket never gets the `window` scope, and `admin` only by the person's approval. Every refusal answers `403` "That sign-in link is not valid." so the route doesn't say which check failed.

## 5. The hub

A Cloudflare Worker with a D1 database, kept in its own repository with its own tests and deploy steps; nothing in Foreman depends on its code, only on the API below.

| Route | |
| --- | --- |
| `GET /` | The signed-in account's computers, the ones that are on first: a dot, the name, its address and platform, Online or "Offline · seen 3 h ago", "This browser is approved" or "Needs approval there", and Open (a link to `/go/<id>`, disabled while a checking-in computer is offline). Add machine, Add by address, Remove, and "signed in until …". Signed out: one "Sign in with GitHub" button. |
| `GET /api/config` | `{ githubClientId }`: what a computer needs to start GitHub's device flow. Not a secret. |
| `GET /auth/github`, `GET /auth/callback` | GitHub OAuth with `state`. Refuses an account the allow-list doesn't name; sets a signed, `HttpOnly`, `Secure`, `SameSite=Lax` session cookie for **one day** and, if the browser has none, `__Host-hub-device`, its device tag (a year). Remembers the account in `users`. |
| `POST /api/enroll` | Makes the one-time code Add machine shows, for this account. One at a time per account: a new one replaces that account's last, and nobody else's. |
| `POST /api/computers`, `DELETE /api/computers/<id>` | Add by address or remove one of this account's computers. An address another account has is refused (`409`). |
| `GET /api/machines` | This account's list as JSON (`id`, `name`, `origin`, `platform`, `online`, `checksIn`, `lastSeen`, `approvedHere`), for a client that is not this page. |
| `GET /go/<id>` | Signs a ticket for this account's computer (`uid` = the account, `dev` = this browser's tag) and redirects to it. Another account's id answers like one that doesn't exist. |
| `POST /api/machines/register-github` | A computer registering with a token from GitHub's device flow. The hub asks GitHub whether the token was issued to **its own OAuth app** (`POST /applications/{client_id}/token`, which answers 404 for any other app's token or a personal access token), takes the account it names, and discards the token. |
| `POST /api/machines/register`, `/heartbeat`, `/leave` | A computer's own calls (§6); no cookie. |

The account's calls need the session cookie, and every change also needs the hub's own `Origin`. Storage is D1: `users(id, login, …)`, `computers(…, user_id, devices_json)` and `enrollments(code_hash, user_id, expires_at)`; every query that reads or changes a computer names its `user_id`. Secrets are Worker secrets: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_SECRET`, `TICKET_PRIVATE_KEY` (PKCS#8, base64), and `ALLOWED_GITHUB_IDS` (comma-separated numeric ids; `ALLOWED_GITHUB_ID`, one id, is the older name and is still read) or `OPEN_TO_ANYONE=true`. With neither, nobody can sign in, so a hub left half set up stays shut. The hub works out the public half of the ticket key itself and gives it to a computer at registration.

## 6. Computers join themselves

A computer adds itself once and then checks in, so the hub lists it and knows whether it is on (`src/main/connectHub.ts`). There are two ways in, and they end the same.

**With GitHub** (Settings → Connections → Devices → Remote access, or `foreman connect`):

1. The computer asks the hub for `GET /api/config`, then GitHub for a device code (`POST github.com/login/device/code`, the app's `client_id`, no scope), and shows the code with `github.com/login/device`. The hub's GitHub OAuth app needs **Enable Device Flow** ticked; no client secret is used by the computer.
2. It polls `POST github.com/login/oauth/access_token` (`grant_type=urn:ietf:params:oauth:grant-type:device_code`) at GitHub's interval, five seconds longer after each `slow_down`, until it has a token or the code is `expired_token`, `access_denied` or the fifteen minutes are gone. Three failed polls in a row end it.
3. It posts the token, with `{ name, platform, origin }`, to `/api/machines/register-github` and forgets the token.

**With a code:** **Add machine** on the hub makes `FM-XXXXX-XXXXX` (ten characters from a 30-letter alphabet, about 49 bits; only its SHA-256 is kept; it works once and lasts ten minutes) and the computer runs `foreman connect join <hub> <code>`, posting `{ code, name, origin, platform }` to `/api/machines/register`. Everything is checked **before** the code is spent, so a typo doesn't cost one, and it is spent with a `DELETE` that must change exactly one row.

Either way the hub answers `{ id, secret, key, uid, login }`; the same address registering again under the same account takes over its row, and under another account is refused. Then:

4. The computer keeps `secret` in the vault (`connect:machine`) and `{ url, machineId, name, userId, login }` in `state.json` (`connectHub`), and sets `connectHubKey` to `key`: the public ticket key, over the hub's own TLS and from a sign-in only its owner could have made, so nothing is copied by hand. `userId` is its owner (§3). The hub keeps only the secret's hash.
5. Every minute while Foreman runs (and private access is on) it posts `{ origin, name, platform, devices }` to `/api/machines/heartbeat` with `Authorization: Bearer <id>.<secret>`. `devices` is the tag, name, kind and last seen of each device that came in through the hub (the `connect.tag` records), and is how the hub's list says "This browser is approved"; a revoked device drops out at the next check-in. The hub updates `last_seen` and follows the computer if its address or name changed (an address that isn't an https origin, or is another row's, is ignored). A computer is **online** when its last check-in is under 150 seconds old; two misses and it reads as off.
6. A `401` means the account removed the computer on the hub: it ends its registration and says so (Settings and `foreman connect` show it). A hub that can't be reached changes nothing; the next minute tries again.
7. **Disconnect** (or `foreman connect leave`) tells the hub, which deletes the row, forgets the secret and clears `connectHubKey`, so tickets from that hub stop being accepted at once. Devices already signed in stay signed in until revoked.

The GitHub code decides which account the computer registers under, so only a session that may administer Foreman is told it: `connectHubInfo` is a `read` method but the dispatcher drops `signIn` for any session without `admin`, the `connect-hub` event reaches the window only and carries no code, and `foreman connect status` never prints it.

What the hub learns about a computer: its name, its address, its platform, which devices came in through it and when it last checked in. It never gets anything that opens the computer.

### Tunnels the hub makes

A computer with no `devices.mobile-url` asks for one: `managedTunnel: true` in place of `origin`, in either registration call, which works only when the hub says `"tunnels": true` in `GET /api/config`. The hub then:

1. makes a remotely-managed tunnel (`config_src: cloudflare`) named `foreman-<machine id>`, or reuses one left by an earlier try;
2. writes its ingress: `<12 characters of the id>.<TUNNEL_ZONE>` to `http://127.0.0.1:47632`, and a catch-all `404`;
3. points that name at it with a proxied CNAME `<tunnel id>.cfargotunnel.com`;
4. fetches the tunnel's token (its own call) and answers `{ …, tunnel: { hostname, token } }`.

If any step fails, what the call made is taken down again and nothing is registered. The computer (`ConnectHub.save`) checks the hostname's shape, turns private access on at `https://<hostname>` first (if it cannot, it tells the hub to forget it and keeps nothing), keeps the token in the vault (`connect:tunnel-token`) and only the hostname in `state.json`, and `TunnelRunner` (`src/main/tunnel/cloudflared.ts`) runs `cloudflared tunnel --no-autoupdate run` with the token in `TUNNEL_TOKEN`, never on the command line. `CloudflaredBinary` fetches the version pinned in `src/main/tunnel/release.json` from its GitHub release, refuses it unless its sha256 matches the pinned one, and trusts a file already there only with the marker a verified download leaves. If cloudflared stops, it is started again after 2, 5, 10, 20, 40, then 60 seconds, starting over after it has stayed up a minute. **What this trusts.** A remotely-managed tunnel takes its ingress from Cloudflare, so whoever holds the hub's `CF_API_TOKEN` can point any computer's tunnel address at any port on that computer or its network, and Cloudflare terminates TLS for the address, so that party could read what passes. With a hub you run yourself that is you. Against a hub run by someone else, a computer that wants the hub out of its data path should bring an address of its own (§2): the hub then holds no credential for it. An account may have 3 tunnels, and the hub `MAX_TUNNELS` in all.

Leaving, being removed on the hub (a `401` on check-in) or closing Foreman stops it; leaving or being removed also turns private access off if its address is still the tunnel's. The hub removes the tunnel's connections, DNS record and tunnel, each step tried whatever the others did, when the row goes.

### The phone app

The app (`mobile/`) signs in the same way a computer does, with GitHub's device flow, and posts the token once to `/api/app/session`. What comes back is the hub's own bearer token for the app, sealed with the hub's session key and marked `kind: app` so it is no browser cookie, and the other way round; it lasts a day, like the browser's. With it the app calls `GET /api/app/machines` and `POST /api/app/tickets` (`{ machineId, tag }`, the tag being a random name the phone keeps in its keychain so a computer renews it instead of listing it twice), then posts the ticket to the computer's `/api/connect/redeem` with `client: 'app'`, as a browser does. The ticket carries `via: 'app'`, and the computer **always** asks its person to approve it, even with `devices.connect-require-approval` off: GitHub's device flow can be started by anyone with the hub's public client id, and a person talked into entering the code would otherwise hand a stranger a silent way in. Once approved, the app stores the credential like a pairing. Screen: `mobile/app/hub.tsx`; client: `src/shared/hubClient.ts` (pure and import-free, so the app runs it and the desktop's tests cover it); storage: `mobile/src/store/hubSession.ts`.

## 7. Files

| | |
| --- | --- |
| `src/main/connect.ts` | `TicketGuard`: the ticket checks, the owner pin and the replay guard; pure and tested without a server. |
| `src/main/mobile.ts` | `enroll`, `/api/connect/redeem`, the device record's `connect` field, a known device coming back. |
| `src/main/connectHub.ts`, `src/shared/connectHub.ts` | GitHub sign-in, registering, the check-in, leaving (§6); `ConnectHubInfo`. |
| `src/shared/types.ts` (`Api`, `MainEvent`), `src/shared/api.ts`, `src/main/api/dispatch.ts`, `src/main/core.ts` | `connectHubInfo` (read; the code dropped without admin), `connectHubSignIn`, `connectHubCancelSignIn`, `connectHubRegister`, `connectHubLeave` (admin); the `connect-hub` event (window only). |
| `src/cli/commands/connect.ts`, `src/main/cli/connect.ts`, `src/shared/cli/connect.ts`, `src/shared/cliCommandsSettings.ts` | `foreman connect` (sign in), `status`, `join <hub> <code>`, `cancel`, `leave`. |
| `src/shared/types.ts`, `src/main/store.ts`, `src/shared/settingsSchema.ts` | `connectHubKey`, `connectHubUrl`, `connectRequireApproval` (`devices.connect-hub-key`, `devices.connect-hub-url`, `devices.connect-require-approval`; `docs/cli.md` is generated from them). |
| `src/renderer/src/components/settings/RemoteAccessSection.tsx` | Settings → Connections → Devices → Remote access. |
| `resources/mobile/app.js` | `#ticket=` beside `#pair=`. |
| `src/main/tunnel/cloudflared.ts`, `src/main/tunnel/release.json` | The pinned, checksummed `cloudflared` and the runner that keeps it going. |
| `src/main/rateLimit.ts` | The sliding-window limiter for `/api/connect/redeem` and `/api/pair/start`. |
| `mobile/app/hub.tsx`, `src/shared/hubClient.ts`, `mobile/src/store/hubSession.ts` | The phone app's hub sign-in, list and add. |
| `tests/connect.test.ts`, `tests/connectHub.test.ts`, `tests/tunnel.test.ts`, `tests/rateLimit.test.ts`, `tests/cliConnect.test.ts`, `tests/remoteAccessSettings.test.tsx`, `tests/apiScopes.test.ts` | Tickets, the redeem route, device expiry and limits; this computer's side and the phone app's client against a fake hub (codes, the device flow, check-ins, leaving); the checksummed download, the runner and tunnel registration; the command; the settings section; who is told the code. |

## 8. Not built yet

- **The machine chip** that switches computers from inside Foreman, and **activity on the hub's cards**.
- **Sweeping tunnels the hub lost track of.** A tunnel whose row was never written (the hub died between steps) is reused by name if the same computer tries again, but nothing finds one that never does.
- **A signed hub for tunnel binaries.** `release.json` is updated by hand when `cloudflared` moves; the digests come from GitHub's release page.
- **Other sign-in providers and a Foreman account** (issue #304). **Selling it.** **Push through the hub.** **Running Foreman on a screenless server.**

Accepted, from the security review: a hub session or app token can't be revoked before its day ends (rotate `SESSION_SECRET`, or take the account off `ALLOWED_GITHUB_IDS`); the checksum of `cloudflared` is checked at download and recorded, not re-checked at each start, so a process running as the same user could replace it (it could equally read the vault); an account can register any https address as its own before the real owner does (it gets no access, since a computer takes only its owner's tickets, but the owner's registration is then refused until it is removed); the hub has no proof that a computer controls the address it registers.

Hardening that is built: a device that came in through the hub is signed out after 30 days unused or a year in all (a phone paired with a QR code is exempt); `/api/connect/redeem` takes 10 tries a minute and `/api/pair/start` 20, per client; the hub's unauthenticated routes are limited per address per minute (`register-github` 10, `register` 20, `leave` 30, check-ins 300, the app's sign-in 10) with only a hash of the address kept; and Foreman tells you when a device gets in with approval turned off.

## 9. Checked by hand

The code is tested (§7); these need a real hub, GitHub and a second computer, and have not been run.

| Check | Status |
| --- | --- |
| Tunnel hostname → `127.0.0.1:47632`; `/app` loads over it and the socket stays up. | not yet run |
| Settings → Remote access → Sign in with GitHub: the code appears, github.com/login/device accepts it, the computer is listed under your login within a minute. | not yet run |
| `foreman connect` on a computer with no browser: the same, from its terminal. | not yet run |
| Hub sign-in with an allowed account; an account not on the list is refused; the session ends after a day. | not yet run |
| A second GitHub account sees an empty list and cannot open or remove your computers. | not yet run |
| `/go/<id>` lands on the computer, the approval dialog shows the GitHub name, approving signs the browser in; the hub then says "This browser is approved". | not yet run |
| The next day: sign in to the hub again, Open goes straight to `/app` with no code. | not yet run |
| A private window says "Needs approval there" for every computer. | not yet run |
| Revoking the device in Remote access signs the browser out, and the hub stops saying approved. | not yet run |
| Quit Foreman: the computer reads Offline after about two and a half minutes, and Open is disabled; it comes back on restart. | not yet run |
| Remove the computer on the hub: its next check-in ends the registration and Settings says why. | not yet run |
| Disconnect: the row is gone and a ticket from the hub is refused. | not yet run |
| A computer with no `devices.mobile-url` signs in: the hub makes a tunnel, `cloudflared` downloads and connects, and the address answers. | passed 2026-12-11 (Windows, app.foremanapp.dev): registered with `<12>.foremanapp.dev`, checking in, `/` 200 and `/api/state` 401 over the tunnel |
| Disconnect that computer: the tunnel and its DNS record are gone in the Cloudflare dashboard and private access is off. | not yet run |
| `cloudflared` for macOS (tar.gz) downloads, unpacks and runs; Windows (.exe) and Linux were checksummed only against GitHub's digests. | not yet run |
| The phone app: Your computers → Sign in with GitHub → the code is accepted → the list shows → Add → the computer asks → approving puts the computer on the phone. | not yet run (the app compiles and bundles for iOS and Android; it has not been run on a phone) |
| The hub's app sign-in ends after a day and the app says so. | not yet run |
