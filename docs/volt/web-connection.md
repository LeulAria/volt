# Volt in any browser: the web connection

Status: **awaiting owner approval**. Nothing here is built. Covers section 5.5 of the workspace spec; the links of sections 5.1 to 5.4 ship without it.

Goal: open `app.getvolt.dev` in a browser, sign in, pick a computer, and use Volt on it. No tunnel, no port forwarding, no address to type. The computer keeps doing the work; the site only helps the two find each other.

Today a browser reaches a computer by its address: loopback, LAN, tailnet or a tunnel (`npx volt-run --tunnel cloudflare`). It then pairs with a one-time code and holds a bearer token. That stays, and remains the way without an account.

## Recommendation in short

| Question | Recommendation |
| --- | --- |
| Signaling | A separate small service with WebSockets, not `apps/relay` |
| Path for the data | WebRTC data channel, direct when possible, TURN when not |
| Trust | A key pair per device, checked at both ends; the servers in between can't read or forge |
| Client code | One transport interface in `apps/client-core`, two implementations |
| Interface | The mobile interface, unchanged |
| Origin | `app.getvolt.dev`, on its own, with a strict CSP |
| Stored on the server | Account, device names, public keys, last seen. No content |

## 1. Signaling: a separate service

Signaling passes a few small messages (offer, answer, ICE candidates) between two devices that are both online. It needs a connection held open in both directions.

`apps/relay` is the wrong shape for it. It is an HTTP function (Vercel and Turso, or self-hosted files) whose clients long-poll for at most 25 seconds, it holds webhook deliveries, machine tasks and logs, and its job is to **store** things until a computer returns. Signaling should store nothing. Polling would also add up to a round trip per ICE candidate, and keep one function running per waiting computer.

Recommendation: `apps/signal`, one room per account on Cloudflare Durable Objects (WebSocket hibernation, so an idle computer costs almost nothing). It shares the relay's rules, not its code: rate limits on wrong codes, tokens stored as hashes. It must stay self-hostable, as the relay is: the room logic is plain TypeScript with a Node adapter.

Cost of this choice: one more service to run and watch, and a second host next to Vercel.

## 2. TURN: cost and limits

Most pairs connect directly after STUN. Strict NATs and company networks don't; those need a TURN server that forwards the encrypted packets. Plan for 10 to 20% of connections, and measure it.

- Chat traffic is small: text and tool rows, in the order of 1 to 5 MB an hour. File previews, screenshots and voice are what cost.
- Managed TURN is billed per GB sent. At $0.05 per GB (**to confirm with the provider before approval**), a user relayed for 40 hours a month at 5 MB an hour costs about one cent; one who streams a screen at 1 Mbit/s for the same time costs about $0.90.
- Limits: credentials issued by the signal service only to a signed-in device, valid for 1 hour and bound to one session; a monthly allowance per account (proposal: 5 GB); no screen or video streams over TURN in the first version. At the limit Volt says so and offers a tunnel or a tailnet; it never fails silently.
- Networks that block UDP get TURN over TLS on port 443.

## 3. Trust: device keys, end to end

The signal service introduces two devices, so it could also introduce a false one. WebRTC encrypts with DTLS, but the certificate fingerprints travel through signaling: whoever controls signaling could replace them. The devices must therefore check each other themselves.

**What exists.** `src/vs/server/node/voltAgent/serverPairing.ts` gives each device a bearer token after a one-time code (10 minutes): stored as a hash, 30-day expiry with refresh, scopes `agent` and `usage`, and a revoke that closes the device's sockets within 5 seconds. The phone also pins the server's certificate. **There are no device key pairs**: these are tokens, and a token must never be shown to someone in the middle.

**What has to be added.**

1. Each device makes a key pair at pairing. In a browser: WebCrypto, non-extractable, kept in IndexedDB. On the computer: next to the device list, readable only by the user.
2. Pairing records both public keys: the device's in `devices.json`, the computer's in the client. The first exchange is bound to the pairing code, which the person carries from one screen to the other. The code goes in the URL fragment or is typed; it never goes through signaling in the clear. Use a PAKE (CPace) or, simpler, scan a QR code holding the computer's public key.
3. For every connection each side signs both DTLS fingerprints, both device ids and a fresh nonce. The other side checks the signature against the stored key **before** anything else is sent on the channel.
4. Only then does the normal sign-in run inside the channel, with the same tokens, scopes and revoke as today.

Signing in at getvolt.dev lists the computers. It never grants access to one: a new browser still has to pair. A stolen account shows names, not chats.

`apps/volt-link` (iroh: QUIC, ed25519 device keys, an encrypted relay fallback) already does this between native devices. It can't replace WebRTC here, because a browser can't open QUIC connections to a peer. Its `trust.json` model (one key per device, single-use invites) is the one to copy, so a device has one identity in both.

## 4. One transport interface

`VoltClient` in `apps/client-core` opens a WebSocket through `createRouteSocket`, over routes of kind `loopback`, `lan`, `tailnet` or `public`. Add a kind `peer`, and put this under both:

```ts
interface IVoltTransport {
	readonly kind: 'socket' | 'peer';
	readonly onMessage: Event<string | Uint8Array>;
	readonly onClose: Event<{ readonly code: number; readonly reason: string }>;
	send(data: string | Uint8Array): void;
	/** Bytes queued and not yet sent: callers slow down on it. */
	readonly buffered: number;
	close(): void;
}
```

The protocol above it does not change: same messages, same resume after a drop. Two differences stay inside the data channel implementation: it splits messages over 16 KB and joins them again, and it carries the few HTTP requests the client makes today (pairing, files, uploads) as messages, since a peer has no URL to fetch from.

On the computer, the agent server accepts the channel and hands it to the handler that serves `/ws`. A peer is a **remote** client: it never gets the loopback's automatic sign-in.

Route order: loopback, LAN, tailnet, peer direct, peer over TURN, then a public tunnel.

## 5. The same interface as the phone

The browser gets the `apps/mobile` interface through its web export: the same screens, the same `client-core` state and links. The full workbench is a different thing. It loads from the computer itself, and stays available at the computer's own address.

This means no third interface to keep up, and that `/open` in a browser can use `voltLinkHref`, which exists. Needed: a two-column layout on wide windows, keyboard shortcuts, and web versions of the native modules (keychain, camera, notifications).

## 6. `app.getvolt.dev`: isolation and CSP

The page holds keys that control computers, so it gets an origin of its own. The marketing site, its analytics, its docs search and its embeds stay on `getvolt.dev` and can't read its storage.

- Cookies are host-only (`__Host-`), never set for `.getvolt.dev`.
- No third-party script, no analytics, no tag manager.
- `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self' wss://signal.getvolt.dev; frame-src blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`, with Trusted Types. `'unsafe-inline'` for styles is there for React Native Web; remove it if its styles can be extracted.
- Artifact pages and agent visuals run in a sandboxed frame without `allow-same-origin`, as on the desktop.
- `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, HSTS.
- A static build with hashed files. **The remaining risk:** whoever can deploy this site can ship code that uses the keys. Non-extractable keys can't be copied out, but can be used while the page is open. Deploys need a protected branch and a second approval, and the build's hashes are published with each release.

## 7. What the server stores

| Stored | Why | Kept |
| --- | --- | --- |
| Account id, name, email, picture | Sign in; exists today | Until the account is deleted |
| Computer and device names, public keys | The list, and routing offers | Until removed |
| Last seen, online or not | The list | Latest value only |
| Bytes relayed per account per month | The TURN allowance | 13 months |

Never stored: chats, prompts, code, file names, project names, link targets, pairing codes, tokens, offers and answers. ICE candidates hold IP addresses: they pass through memory and are not logged. The privacy page has to say that TURN and signaling see both IP addresses, before this ships.

## 8. Order of work and what stays out

1. Device key pairs in `serverPairing.ts` and `client-core`, also for today's routes. Useful alone: a stolen token stops being enough.
2. The transport interface, with the WebSocket as its only implementation. No change for users.
3. `apps/signal` and the peer transport, behind a setting that is off, direct connections only.
4. TURN with its limits.
5. `app.getvolt.dev`; then **Open in Browser** on `getvolt.dev/open` goes there with the target still in the fragment.

An outside security review comes before step 5 is on for everyone.

Out of scope: running agents in the cloud, sharing a computer with other people, waking a sleeping computer.

## 9. As built: Volt over P2P through getvolt.dev

What shipped differs from the plan above in three places. The shared contract is `docs/volt/p2p-getvolt.md`; the code is `apps/volt-web`.

**Signaling is HTTP long polling, on getvolt.dev itself.** Vercel functions cannot hold a WebSocket, so the control plane lives under `getvolt.dev/p2p` and devices signal with four routes: `POST /p2p/api/signal/challenge`, `POST /p2p/api/signal/open` (the device signs the nonce with its key and gets a 12-hour signal token), `GET /p2p/api/signal/poll?after=<cursor>&wait=<0-20>` and `POST /p2p/api/signal/send` (1 to 64 messages). The frames are the WebSocket's. Presence is the `online` list each poll returns. Candidates that trickle within about 100 ms go in one request, so a connection costs a handful of requests.

- `/api/config` says which transport to use (`signal: "http"`); the bridge and the browser client pick it from there, with the same states and events either way. A Volt Web server (`apps/volt-web/src/server/app.mjs`) serves both transports and reports `ws` by default; its HTTP copy keeps everything in memory and reaches WebSocket devices too.
- The control plane's base may have a path: `volt-peer login --url https://getvolt.dev/p2p`. Pairing links open the page the control plane names (`pairUrl`: `getvolt.dev/connect` on the site, `<origin>/pair` on a Volt Web server).
- Refusals: a poll answered 401 opens signaling again once (the account's session decides); a 403 `device_revoked` means the device was removed.

**The browser shows the computer's real workbench, not the phone interface.** `npm run build:site` builds the page into `apps/docs/public/connect` (`getvolt.dev/connect`) and two static scripts into `apps/docs/public/machine`:

| Part | What it does |
| --- | --- |
| `/connect` (host page) | Signs in, registers the browser, claims the ticket (or opens a known computer from `#d=<desktop id>`), makes the connection and gets the device token. Then it registers the service worker, hands it a `MessagePort` for the machine and shows `/machine/w<6 hex>/code/` in a full-window frame. `w<6 hex>` is the first 6 hex of sha256(desktop id). |
| `/machine/sw.js` (scope `/machine/`) | Answers every request under `/machine/w<6 hex>/` (navigations too) by sending it to the host page over a `MessageChannel`; the answer streams back chunk by chunk, pulled as the frame reads it. After a restart it asks the open windows for the host again; with none it answers a short "open this computer from getvolt.dev/connect" page. It holds no secret. |
| host page, per request | Sends the request through the connection's mux with the prefix removed and what Volt's machine proxy sends (`cloudMachineProxy.ts`): `X-Forwarded-Prefix: /machine/w<6 hex>/code`, `X-Forwarded-Host`, `X-Forwarded-Proto: https` and `Cookie: volt-session=<device token>`. Redirects get the prefix back; `Set-Cookie` never reaches the browser. HTML answers get `<script src="/machine/ws-shim.js">` first in `<head>`. |
| `/machine/ws-shim.js` | Replaces `WebSocket` in the frame for URLs under `/machine/w<6 hex>/` (the workbench's remote connection and the agent socket at `/machine/<id>/ws`) with an object backed by a stream of the host page's connection, with the same headers. Other URLs get the real `WebSocket`. |
| the bridge (`forward.mjs`) | Lets these headers through only for a request or socket that names a workbench prefix, only in their shapes (one `volt-session` cookie, a plain host, `http`/`https`), and sets `Origin` to the `Host` it sends (`http://127.0.0.1:<tunnel port>`), since the only page these streams can come from is the device's own. Everything else is stripped as before. When the workbench renews its session cookie, the bridge passes the new token as `X-Volt-Session` and the host page keeps it. |

The device token never reaches the frame or the worker: the host page adds it to each request. When the connection drops, the frame stays and the host reconnects; after a few seconds a notice covers the frame, and if the computer refuses the browser for good the notice says so.

**The computer side is the Volt app.** It drives `volt-peer` (`login --json`, `whoami --json`, `serve --json`, `pair --json`, `status --json`), see section 6 of the contract.

Known gaps: the workbench's "connection home" (the cloud machines list of a proxying Volt, at `getvolt.dev/ws`) has no counterpart here and stays unconnected; webviews that register their own service worker inside the frame are untested.

## Decisions for the owner

1. A new service on Cloudflare next to Vercel, or signaling on a host we already use?
2. Is the TURN allowance free for everyone, and how large?
3. Must a new browser always pair with a code (recommended), or may an already paired phone approve it?
4. Is the phone interface enough in a desktop browser for the first version?
5. Who approves deploys of `app.getvolt.dev`?
