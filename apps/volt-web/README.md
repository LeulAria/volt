# Volt Web

Use Volt on your computer from any browser, on any network, over a direct encrypted connection. Three parts live here:

| Part | Runs | Code |
| --- | --- | --- |
| Control plane (`volt-web`) | On a server every device can reach | `src/server`, `bin/volt-web.mjs` |
| Peer bridge (`volt-peer`) | On your computer, next to Volt | `src/peer`, `bin/volt-peer.mjs` |
| Browser client | In the other device's browser | `src/web`, `src/client` |

`src/shared` is what both ends agree on: the device identity, the handshake and the stream multiplexer. User docs:
`apps/docs/content/docs/remote/volt-web.mdx`. Design background: `docs/volt/web-connection.md`.

## How a connection is made

1. Both devices sign in to the control plane with Google and register a public key. A browser signs in with a redirect to
   Google and back; `volt-peer login` opens the browser and collects the session on a loopback port (RFC 8252), with a
   PKCE verifier only it holds. The key pair is made on the
   device; in a browser the private key is non-extractable.
2. The computer makes a pairing ticket. The QR code holds a link whose fragment carries the computer's public key and a
   one-time secret. The control plane only learns the ticket's id.
3. The browser claims the ticket (signed in, same account, once), then sends a WebRTC offer through signaling.
4. On the new data channel, both ends sign a transcript that holds both DTLS certificate fingerprints, both keys and a
   nonce from each. A new device also sends an HMAC of the transcript under the ticket's secret. Nothing else is read
   from a device until this passes.
5. The computer gives the device its own Volt device token, made through Volt's normal pairing, so it shows in Volt's
   Devices list and has Volt's own limits.
6. Requests and sockets then run as streams over the data channel (`src/shared/mux.mjs`). The bridge forwards them to
   one place only: the agent server's tunnel listener on `127.0.0.1`. Each end sends its sockets first (the
   workbench's, a terminal, the agent's), then requests, then static files and long bodies, and while a socket is
   active it queues at most 64 KiB of the rest in the channel, so typing does not wait behind a download. This is
   each sender's own decision: nothing of it is on the wire.

The control plane decides who may send an offer. It cannot let a device in: that takes a key in the computer's own trust
list or the secret of a QR code the computer made.

## Run it

```bash
npm install
npm run build                      # the browser client, into dist/web
node --env-file=.env.local bin/volt-web.mjs serve --public-url https://volt.example.com --tls-cert cert.pem --tls-key key.pem
node bin/volt-peer.mjs login --url https://volt.example.com --user-data-dir <Volt profile>
node bin/volt-peer.mjs serve --user-data-dir <Volt profile>
node bin/volt-peer.mjs pair  --user-data-dir <Volt profile>
```

`.env.local` (git-ignored) holds the Google OAuth client: `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. The client is of
type Web application, with the redirect URI `<public url>/api/auth/google/callback` and the origin `<public url>`; for
local runs add `http://localhost:8787/api/auth/google/callback` and `http://localhost:8787`. Sign-in code:
`src/server/google.mjs` (the OpenID Connect code flow with PKCE; ID tokens are checked against Google's keys).

Options are listed at the top of each file in `bin/`. `Dockerfile` builds the control plane as an image.

## On getvolt.dev

getvolt.dev runs the control plane itself under `/p2p` (contract: `docs/volt/p2p-getvolt.md`). Signaling there is HTTP
long polling (`/p2p/api/signal/{challenge,open,poll,send}`), since its functions cannot hold a WebSocket; `/api/config`
says so (`signal: "http"`) and the bridge and the browser client follow. `src/server/app.mjs` serves the same routes in
memory (start it with `signal: 'http'` to advertise them), so both transports are tested here.

```bash
npm run build:site       # apps/docs/public/connect (the page at /connect) and apps/docs/public/machine/{sw.js,ws-shim.js}
```

The site's page shows the computer's real workbench (the agent server's `/code/`) in a frame at
`/machine/w<6 hex>/code/`: the service worker (`src/web/machine/sw.mjs`) hands each request to the page
(`src/web/workbench.ts`), which sends it through the peer connection with the headers Volt's machine proxy sends; the
shim (`src/web/machine/ws-shim.mjs`) carries the frame's sockets the same way. Shared rules: `src/client/machine.mjs`.
The files under `apps/docs/public/connect` and `apps/docs/public/machine` are generated: rebuild, do not edit.

Both workers keep files in the browser, so a launch after the first takes Volt from there and starts before the
connection is up: the workbench's page and static files per computer and build (`src/web/machine/sw.mjs`), and the page
itself (`src/web/connect-sw.mjs`, whose update copies files that did not change and checks the rest against their hash).
The design, what each browser supports and the measurements are in `docs/volt/volt-web-instant.md`. What the browser
keeps it may also clear: nothing here depends on a kept file being there.

## Tests

```bash
npm test                 # the control plane and Google sign-in, HTTP signaling, the workbench's headers, volt-peer's CLI, real peer connections on loopback,
                         # and the two service workers run in a small browser (test/workerSupport.mjs): launches, updates, a dropped connection, a full browser
node e2e/run.mjs         # the end-to-end rig (needs Docker and a compiled Volt checkout)
node e2e/public.mjs      # the same with the control plane behind a public Cloudflare quick tunnel
```

`npm test` opens sockets, so it does not run inside a sandbox that forbids listening.

The end-to-end rig (`e2e/`) starts the control plane and a TURN server in containers, a real Chromium on a private
network behind a NAT gateway container, and Volt's agent server and the bridge on this machine. It writes
`e2e/.rig/out/results.json`, screenshots and logs. `e2e/.rig` is not committed: it holds the rig's generated secrets and
certificates. Sign-in goes to a stand-in Google (`test/fakeGoogle.mjs`, the `google` container): the same OpenID
endpoints with an RSA key of its own, so every check the server makes on an ID token runs. `--prebuilt` reuses the images
of an earlier run with this checkout mounted in, for when Docker cannot reach its registry.

## Not done yet

- The kept-files launch has run in Chromium only (Volt's in-app browser). Safari, Firefox, iOS, Android and an
  installed app are not tested: see "What is not verified" in `docs/volt/volt-web-instant.md`.

- On a Volt Web server the remote page covers chats, managed terminals, files and projects, not the full workbench (the
  getvolt.dev build shows the workbench).
- TURN over TCP or TLS (networks that block UDP) is configured but not tested.
- Sign-in is Google only. The account's second factor is whatever the Google account has.
