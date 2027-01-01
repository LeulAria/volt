# Volt over P2P through getvolt.dev

The Volt app on a computer signs in to the user's getvolt.dev account and shows a QR code. Another device
scans it, signs in to getvolt.dev with the same Google account, and opens the computer's **real Volt
workbench** (the VS Code-based browser workbench the agent server serves at `/code/`) in a getvolt.dev tab.
The traffic runs over a direct, encrypted WebRTC data channel (apps/volt-web's handshake and mux);
getvolt.dev only introduces the two devices.

Three parts, one contract (this file):

| Part | Where | Owner |
| --- | --- | --- |
| Control plane + signaling + desktop sign-in + account page | `apps/docs` (getvolt.dev, TanStack Start on Vercel, Better Auth + Turso) | site |
| Peer bridge (computer), browser client, workbench host | `apps/volt-web` (built into `apps/docs/public/connect` and `apps/docs/public/machine`) | volt-web |
| Avatar, sign-in popup, QR, devices | the Volt app (`src/vs/...`), driving the `volt-peer` CLI | app |

`S` below is the site origin: `https://getvolt.dev` in production, `http://localhost:<port>` in dev.

## 1. URLs

| URL | What |
| --- | --- |
| `S/p2p` | the **control-plane base** (what `volt-peer login --url` takes). Every API path below is `S/p2p/api/...`, the same paths `apps/volt-web/src/server/app.mjs` serves at `/api/...`, so the bridge and client only change their base. |
| `S/connect` | the browser client (static SPA from `apps/volt-web`, built to `apps/docs/public/connect/`). Pairing links point here: `S/connect#v=1&d=…&k=…&p=…&s=…&n=…` |
| `S/machine/sw.js` | the workbench service worker (static, `apps/docs/public/machine/sw.js`), scope `/machine/` |
| `S/machine/ws-shim.js` | the WebSocket shim injected into the workbench page (static) |
| `S/machine/w<6 hex>/code/` | the computer's workbench, inside an iframe of `S/connect`; every request under it is answered by the service worker through the P2P link, never by the site. `<6 hex>` = first 6 hex chars of sha256(desktop device id). The agent server already accepts this prefix (`machineIdOfProxyPath`, `/^\/machine\/(w[0-9a-f]{6})/`). |
| `S/desktop` | the "Sign in Volt on this computer?" page (React route) |

The site must serve `S/connect` (and `S/connect/`) as `public/connect/index.html`, and answer any other
`S/machine/...` path that reaches it (no service worker yet) with a small HTML page that says to open the
computer from `S/connect` / the account page.

## 2. Accounts and auth on the site

- Users are Better Auth users (Google only). `user.id`, `user.email`, `user.name`, `user.image`.
- **Browser** requests: the Better Auth cookie session. Requests that change something must carry
  `Origin: S` (403 `bad_origin` otherwise).
- **Desktop** requests: `Authorization: Bearer <desktop token>`. Tokens are 32 random bytes (base64url),
  stored as sha256 hex, 30 days, in table `p2p_session(hash PK, user_id, device_id NULL, created_at,
  expires_at, last_seen_at)`. A bearer session is always a desktop; a cookie session never is.
- Errors are JSON `{ error: <code>, message: <sentence> }` with the status codes used by
  `apps/volt-web/src/server/app.mjs` (401 `unauthorized`, 403 `bad_origin` / `device_revoked` /
  `not_a_desktop`, 404, 409, 410, 429 with `Retry-After`).

### Desktop sign-in (RFC 8252 loopback + PKCE), same as Volt Web's

1. The computer listens on `127.0.0.1:<port>` and opens
   `S/p2p/api/auth/google/start?client=desktop&port=<port>&state=<16-128 b64u>&challenge=<43 b64u S256>`.
   Validation as in app.mjs `startGoogleSignIn`. The route redirects to `S/desktop?port=…&state=…&challenge=…`.
2. `S/desktop`: signed out → "Continue with Google" (Better Auth social sign-in with `callbackURL` = this
   same URL). Signed in → card "Sign in Volt on this computer?" with the account's picture, name and email,
   **Sign in** and **Cancel**. Sign in → `POST S/p2p/api/auth/desktop/approve {port, state, challenge}` (cookie
   + Origin) → `{ redirect: "http://127.0.0.1:<port>/callback?code=<32 b64u>&state=<state>" }` →
   `location.assign(redirect)`. The code is single use, 2 minutes, bound to the challenge.
3. The computer: `POST S/p2p/api/auth/desktop/token {code, verifier}` (refused with 403 when an `Origin`
   header is present; rate limited 10 failures / 10 min / address) →
   `{ user: {id, email, name, image}, token, expiresAt }`.

Browser sign-in for the connect page: `GET S/p2p/api/auth/google/start?return=/connect` (no `client`)
starts Better Auth's Google sign-in server-side and comes back to `S/connect` (or `S/login?next=/connect`
if that is simpler). The connect page keeps the pairing fragment in `sessionStorage` before it leaves.

| Route | |
| --- | --- |
| `GET S/p2p/api/config` | `{ publicUrl: S + "/p2p", pairUrl: S + "/connect", signIn: ["google"], signup: "open", protocol: 1, pairingTtlMs, signal: "http" }` |
| `GET S/p2p/api/auth/session` | `{ user: {id, email, name, image}, expiresAt }` (cookie or bearer) |
| `POST S/p2p/api/auth/logout` | bearer: deletes that desktop session. cookie: Better Auth sign-out. `{ ok: true }` |

## 3. Devices, pairing tickets, ICE (same shapes as apps/volt-web)

Tables (created by the site's migrations, Turso in production / local sqlite in dev):

- `p2p_device(id PK, user_id, public_key, name, kind, platform, created_at, last_seen_at, signal_seen_at, revoked_at)`
- `p2p_pairing(id PK, user_id, desktop_id, created_at, expires_at, claimed_by, claimed_at)`
- `p2p_challenge(nonce PK, session_key, purpose, device_id NULL, expires_at)` (register and signal nonces, 2 min, single use)
- `p2p_grant(code PK, user_id, challenge, expires_at)` (desktop sign-in codes, 2 min, single use)
- `p2p_signal_token(hash PK, user_id, device_id, expires_at)`
- `p2p_message(id INTEGER PK AUTOINCREMENT, user_id, to_device, from_device NULL, body TEXT, created_at)`
- `p2p_audit(id, at, user_id, device_id, source, event, detail)`

| Route | |
| --- | --- |
| `GET /p2p/api/devices/challenge` | `{ nonce }` bound to the caller's session |
| `POST /p2p/api/devices` | `{ id, publicKey, name, kind, platform, nonce, sig }`, verified exactly like app.mjs (`deviceIdMatches`, `verify(..., controlPlaneProof('register', id, nonce))`). Bearer → kind `desktop` and the session is bound to the device. → `{ id, name, kind }` (201 new / 200 known) |
| `GET /p2p/api/devices` | `{ devices: [{ id, name, kind, publicKey, platform?, createdAt, lastSeenAt?, online, revokedAt?, current? }] }`; `online` = `signal_seen_at` within 35 s |
| `PATCH /p2p/api/devices/:id` | `{ name }` |
| `DELETE /p2p/api/devices/:id` | revokes, deletes its sessions and signal tokens, queues `{t:'revoked', deviceId}` to the account's other devices |
| `POST /p2p/api/pairings` | bearer desktop only, max 5 open → `{ pairId (18 random bytes b64u), expiresAt, publicUrl, pairUrl }` |
| `POST /p2p/api/pairings/:id/claim` | `{ deviceId }` → `{ desktop: {id, name, publicKey}, online }`; errors/limits exactly as app.mjs; queues `{t:'pairing-claimed', pairId, deviceId, name}` to the desktop |
| `GET /p2p/api/ice` | `{ iceServers, ttl }`: STUN from `P2P_STUN` (default `stun:stun.cloudflare.com:3478`), plus TURN when `CLOUDFLARE_TURN_KEY_ID` + `CLOUDFLARE_TURN_API_TOKEN` are set: `POST https://rtc.live.cloudflare.com/v1/turn/keys/<id>/credentials/generate-ice-servers` with `{ ttl }`; drop `:53` URLs. Without them: STUN only. |

Crypto helpers come from `apps/volt-web/src/shared/identity.mjs` (WebCrypto only, works in Node 22 and
browsers); the site imports or copies them. Do not reimplement the formats.

## 4. HTTP signaling (replaces the WebSocket at `/api/signal`)

Vercel cannot hold WebSockets, so signaling is HTTP with long polling. The message frames are the same as
the WebSocket ones.

1. `POST /p2p/api/signal/challenge { deviceId }` (account auth) → `{ nonce }`
2. `POST /p2p/api/signal/open { deviceId, nonce, sig }` with `sig = sign(controlPlaneProof('signal', deviceId, nonce))`
   (account auth; the device must be the caller's, not revoked) → `{ token, expiresAt (12 h), online: [deviceId…] }`.
   Opening again replaces that device's older tokens.
3. `GET /p2p/api/signal/poll?after=<cursor>&wait=<0-20>` with header `X-Volt-Signal: <token>` →
   `{ messages: [frame…], cursor, online: [deviceId…] }`. Waits up to `wait` seconds (checks every ~400 ms)
   until there is a message with `id > after` for this device. Deletes this device's messages with
   `id <= after` (acknowledged). Updates `signal_seen_at`. `cursor` = highest id returned (or `after`).
   A message queued by the same server instance wakes the device's waiting poll at once (an in-memory list
   of waiters, by device), so an offer and its answer do not each wait out a look; a poll held by another
   instance finds it on its next look. The table is still the only place a message lives.
4. `POST /p2p/api/signal/send { messages: [{ to, sid, data }] }` (1-64 messages, each ≤ 16 KiB as JSON,
   `sid` matches `/^[A-Za-z0-9_-]{8,40}$/`) with `X-Volt-Signal` → `{ results: [{ ok: true } | { ok: false, code: "unavailable" }] }`.
   A message goes only to an online, non-revoked device of the same account; otherwise `unavailable` (the
   same for "not yours" and "offline"). Rate limit: 240 messages / 10 s / device (429).

Frames in `messages`:

```
{ t: 'signal', from, sid, data }                  // offer / answer / candidate / refused / bye / unavailable
{ t: 'pairing-claimed', pairId, deviceId, name }  // to the desktop
{ t: 'revoked', deviceId }                         // a device of the account was removed
```

Presence is the `online` list of each poll (clients diff it into presence events). 401 on poll/send =
signal token gone (open again; if `/auth/session` also 401s, the device is signed out); 403
`device_revoked` = this device was removed. Messages older than 2 minutes are pruned.

To keep connection setup fast, senders batch candidates (collect ~100 ms, or send the offer after ICE
gathering completes with the candidates in the SDP).

The browser's client (`apps/volt-web/src/client/signal.mjs`) keeps signaling up across drops:

- It keeps its signal token. A run after a drop polls with the token it has (`wait=0` first, to know it is
  still taken, then long polls) and continues from its cursor: back in one request, without proving the key
  again. A 401 drops the kept token and opens a new one (steps 1-2), from cursor 0.
- A poll not answered within `wait + 8 s` is given up. When the network changes, the page is looked at
  again or comes back from the back/forward cache, and before each reconnect attempt of a link, the poll
  in progress is dropped and asked again at once with the same token and cursor (it may wait on a path that
  is gone). Nothing is lost by that: a message is acknowledged only by the cursor of a later poll.
- A send that fails (network, timeout after 8 s, 429) tells the session's handler `{ type: 'undelivered' }`,
  which fails that connection attempt at once (`signal_offline`) instead of leaving it to time out. A send
  refused with 401 is kept and goes out with the next token, which the poll is sent for immediately.
- Retries wait 0 ms, ~250 ms, 1 s, 2 s, 4 s, 8 s, then 15 s (±20 %), starting over only after signaling
  stayed up for 5 s.

`apps/volt-web/src/server/app.mjs` serves the same four routes at `/api/signal/*` (in memory), so the
bridge and browser client are tested end to end without the site.

## 5. The workbench over the P2P link (in the browser)

1. `S/connect` signs in, registers this browser as a device, claims the ticket (QR) or picks a known
   computer (`S/connect#d=<desktopId>` from the account page's **Launch**), opens the data channel, runs the
   handshake and gets its Volt device token (`grant`).
2. It registers `S/machine/sw.js` (scope `/machine/`), tells it `{ machine: 'w<6 hex>' }` over
   `postMessage`, and shows a full-window iframe at `S/machine/w<6 hex>/code/`.
3. The service worker answers every fetch under `/machine/w<6 hex>/` by asking the host page (over a
   `MessageChannel`). The host sends it as an HTTP request over the mux to the agent server's tunnel
   listener, with the `/machine/w<6 hex>` prefix removed and these headers (what
   `src/vs/platform/voltCloud/node/cloudMachineProxy.ts` sends):
   `X-Forwarded-Prefix: /machine/w<6 hex>/code`, `X-Forwarded-Host: <S host>`, `X-Forwarded-Proto: https`,
   `Cookie: volt-session=<device token>`, and `Origin`/`Host` consistent with each other. `Set-Cookie`
   answers are dropped; `Location` answers get the prefix back. Bodies stream both ways.
4. HTML answers get `<script src="/machine/ws-shim.js"></script>` as the first child of `<head>`. The shim
   replaces `window.WebSocket` for URLs under `/machine/w<6 hex>/` with a WebSocket-like object backed by
   the host page's tunnel socket (same origin: `parent`), carrying the same headers. Other URLs use the
   real WebSocket.
5. When the link drops, the host reconnects and the iframe stays, with its state (see below); only a link
   that gave up for good (this browser was removed, is not paired, the computer could not be verified) is
   said over the iframe.

### When the link drops (`apps/volt-web/src/client/link.mjs`, `reconnect.mjs`)

**Noticing.** The link is dropped when the data channel closes or errors, when the browser reports the
connection or its ICE transport `failed`/`closed`, or when the computer does not answer a mux ping: the
heartbeat (every 4 s, 3 s to answer) and a probe (1.5 s to answer) sent the moment the browser reports
`disconnected`, the network changes (`online`, `navigator.connection` `change`), or the page wakes
(`visibilitychange` to visible, `resume`, `pageshow` from the back/forward cache). A ping is no proof while
the page is hidden or its timer ran late (a busy or frozen page): it is asked again once the page runs.

**Reconnecting.** Always a new peer connection and the full handshake (`apps/volt-web/src/shared/handshake.mjs`)
with the device's stored key: libdatachannel on the computer does not restart ICE on a connection it has ("ICE restart is not
supported"), so there is no shorter way back and none that proves less. Attempts wait 0 ms, ~250 ms, 1 s,
2 s, 4 s, 8 s, then 15 s (±20 %); the sequence starts over after a connection that held for 5 s. An attempt
is given 20 s. The same events that probe a ready link make a waiting one try at once (bursts within 1 s
count once) and restart an attempt older than 3 s; the computer appearing in `online` does too. A computer
that answered `rate_limited` is not asked again for 30 s, whatever wakes the page. The old connection's
`sid` gets a `bye` over signaling, so the computer frees its session at once.

**Requests.** A request that arrives while the link is down waits for the next connection (30 s; 90 s
before the first connection of a workbench started from kept files; the worker's own questions 180 s) and is
sent once. A request that was on its way when the link went is asked again on the next connection only if it
is a `GET` or `HEAD` (twice at most); anything else is answered 502 and never sent a second time, since the
computer may already have done it. The workbench's sockets close with 1006 and its own client reconnects
them, through the same wait. `machine/sw.js` holds requests for up to 10 s while no host page answers.

**What the page says.** One thing at a time (`linkStatus`): nothing for the first 300 ms; then a 2 px bar
along the top of the workbench; from 1 s a small pill with it ("Reconnecting to <computer>…", or what is
waited for: the network, the site, the computer); from 4 s **Try now** on the pill, unless the browser is
offline. The workbench stays usable under it. A card covers the workbench only when the link gave up, and
then there is no pill. Other computers are reached from the account menu (**Switch computer**).

The page also tells the workbench in its frame: `parent.__voltHost.link` is `'online'`, `'reconnecting'` or
`'offline'`, and `__voltHost.events` fires `link` when it changes, so the workbench can leave the saying to
the page instead of showing a reconnect notice of its own.

### What the workers keep (design and evidence: [volt-web-instant.md](volt-web-instant.md))

`S/machine/sw.js` keeps the workbench's page and static files in Cache Storage, one generation per computer
and Volt build (`volt-wb-<machine>-<build>`; the computer's current one is named in `volt-wb-meta`):

- The build is read from the workbench page's configuration (`<meta id="vscode-workbench-web-configuration">`:
  `productConfiguration.version`, `commit`, `quality`) and from no other page. `build = <version>-<commit 12>`
  for a release (its files never change), `dev-<version>` without a commit.
- Kept: `GET /code/` as a page load, and `GET /code/<segment>/static/…` (no `Range`, no `no-store`), keyed
  without its query. A file is kept only once all of it arrived and its length is the one the computer said.
- A kept page is answered at once, before the link is up. Behind it the worker asks the computer for the
  page as it is now (`document: true, patient: true`), and for a dev build which files changed:

  `POST /code/static-check` `{ "segment": "oss-dev", "files": [["out/vs/a.js", "W/\"1a-xyz\""], …] }`
  → `200 { "changed": ["out/vs/a.js"], "gone": [] }`. The signed-in page only (session cookie, its own
  `Origin`), at most 8,000 files and 2 MB. `404`/`405` from an older Volt: each file is asked after with
  `If-None-Match`.
- Messages, each answered on a `MessagePort` sent with it:
  `{ type: 'volt-machine-kept', machine }` → `{ page: boolean, build? }`;
  `{ type: 'volt-machine-stats', machine }` → `{ kept, keptMs, link, stored, pageKept, refreshed }`;
  `{ type: 'volt-forget', what: 'pages' | 'all' }` → `{ ok }`.
- To its windows: `{ type: 'volt-machine-update', machine, reason: 'build' | 'page' | 'files' | 'gone' }` and
  `{ type: 'volt-storage-full' }`. `volt-machine-build` and the `build` field of `volt-machine-host` are no
  longer read.
- The host page asks for bodies with `Accept-Encoding: gzip` where it has `DecompressionStream`, and undoes
  it before the worker sees them (`volt-peer` lets the header through).

`S/connect-sw.js` keeps the page and the files it loads, each with the SHA-256 of its content
(`volt-connect-<version>`): an update copies files whose hash it already keeps, checks what it downloads, and
waits for the page's `{ type: 'skip-waiting' }`.

## 6. The Volt app

The app drives the `volt-peer` CLI (`apps/volt-web/bin/volt-peer.mjs`), run with the app's own Node
(`process.execPath`, `ELECTRON_RUN_AS_NODE=1`), state in `<userData>/agentServer/peer`:

- `login --url S/p2p --state <dir> --json` → opens the browser (section 2), prints `{ user, expiresAt }`
- `serve --user-data-dir <userData> --state <dir> --json` → long-running bridge, JSON events on stdout
- `pair --state <dir> --json` → `{ pairId, expiresAt, link }` (link = `S/connect#…`)
- `status --state <dir> --json` → `{ account: {url, email, name, image}, deviceId, name, signaling, sessions, devices }`
- `revoke <id>`, `logout`

UI: avatar below Settings in the agent rail → sign-in popup (signed out) / popover (signed in) with
**Connect a device** (QR of `pair`'s link with a countdown), the devices connected now and paired before
(Remove), **Open getvolt.dev**, **Sign out**. The site URL is the setting `volt.account.siteUrl`
(default `https://getvolt.dev`).
