# volt-link

Volt Link connects two of your devices directly, with end-to-end encryption.
It needs no account and no other install. When a direct path is not possible, traffic goes through a relay, still encrypted end to end.

This package is the sidecar. Volt's agent server and the desktop app start it as a child process and talk to it over stdin and stdout.

- Transport: [iroh](https://iroh.computer) (`@number0/iroh` 2.0.0, prebuilt native binding). QUIC with TLS 1.3 between ed25519 device keys. The key exchange offers post-quantum X25519MLKEM768 first.
- No build step. Plain ESM, Node 20 or newer.

```
npm install
npm test
```

## Commands

Every command prints JSON lines on stdout and logs on stderr. Secrets are never printed.

### id

```
volt-link id --dir D
{"id":"<endpoint id>"}
```

Creates the device key if it is missing.

### serve

Run this on the computer you want to reach.

```
volt-link serve --dir D --forward 127.0.0.1:PORT [--relay URL]... [--relay-quic-port N]
                [--trust ID[:grant,grant]]... [--gateway TICKET] [--name LABEL]
```

`--forward` is the local Volt server. It must be on `127.0.0.1`.

Events: `ready`, `gateway`, `paired`, `peer`, `peers`, `error`.

Commands on stdin, one JSON object per line:

| Command | Effect |
|---|---|
| `{"cmd":"invite","secret","expiresAt","label"?,"grants"?}` | Opens a single-use invite. |
| `{"cmd":"revoke","id"}` | Closes that device's connections now and removes it from `trust.json`. |
| `{"cmd":"peers"}` | Prints a `peers` event. |
| `{"cmd":"stop"}` | Stops. |

Extra options: `--bind HOST:PORT` fixes the UDP port. `--relay none` turns relays and discovery off (tests). `--exit-on-stdin-close` stops when the parent closes stdin.

### connect

Run this on the device you are connecting from.

```
volt-link connect TICKET_OR_ID --dir D [--listen 127.0.0.1:PORT] [--target volt|ssh|port:N]...
                [--relay URL]... [--label NAME]
```

It opens one local TCP listener per target. Each TCP connection becomes one QUIC stream to the other computer.

Pass `-` as the ticket to read it from the first line of stdin. Do this for tickets that carry an invite secret, so the secret never appears in the process list.

Events: `ready`, `paired`, `listening`, `path`, `closed`, `error`, `stats`.

Commands on stdin: `{"cmd":"forward","target","listen"?}`, `{"cmd":"stats"}`, `{"cmd":"stop"}`.

If the connection drops, `connect` keeps its listeners open and reconnects by itself, waiting 1 s, then 2 s, up to 30 s. TCP connections that were open when the link dropped are reset. New ones wait up to 10 s for the link.

### bench

```
volt-link bench TICKET_OR_ID --dir D [--mb 64] [--seconds 10]
```

Prints one JSON result: connect time, first and settled path, time until direct, echo round trips (p50, p95, p99), upload and download in Mbit/s, lost packets.

`node test/loopback-bench.mjs` measures the real `serve` and `connect` processes on one machine.

### gateway

```
volt-link gateway --dir D --listen 127.0.0.1:PORT --domain DOMAIN [--relay URL]...
```

Lets a browser reach a computer over HTTPS. See `src/gateway.mjs`.

## Tickets

```
voltlink://<endpoint id>?relay=<url>&secret=<invite>&code=<pairing code>&name=<label>&addr=<ip:port>
```

Every query part is optional. A bare endpoint id works wherever a ticket does. `addr` may repeat and gives direct addresses, so two devices can connect without a relay.

## Security model

**Keys.** Each device has one ed25519 key in `link.key` (32 bytes, mode 0600, in a 0700 folder). The endpoint id is its public key. The TLS handshake proves the other side holds the key for its id, so a relay or a network attacker cannot pose as a device or read the traffic.

**Trust.** `serve` only serves devices listed in `trust.json` (mode 0600) or named with `--trust`. Being reachable is not being trusted. A device that is not trusted may open one stream, and it must be a valid pairing. Anything else closes the connection with code 403.

**Pairing.** An invite is a random secret of at least 22 base64url characters with an expiry time. It works once. Only its SHA-256 is kept in memory, and the compare is constant-time. Five failed attempts from one source within 10 minutes lock that source out for 10 minutes. The source is the IP address for a direct connection.

**Grants.** Each trusted device has grants. `volt` reaches the `--forward` address. `ssh` reaches port 22. `ports` reaches any local port. A device without the grant gets `{"ok":false}`. The default is `volt` only.

**Loopback only.** `serve` opens TCP connections to `127.0.0.1` and nowhere else. The code that dials takes a port and no host. A connected computer can never be used to reach other machines on its network. `connect` listens on `127.0.0.1` only.

**Revocation.** `revoke` closes the device's live connections at once and deletes it from `trust.json`. Its next attempt is refused.

**Limits.** A stream's first line is at most 1024 bytes and must arrive within 5 seconds. A connection may hold 1024 streams at once.

## Library

`src/endpoint.mjs` exports what other programs in this package share: `openEndpoint`, `readJsonLine`, `writeJsonLine`, `pipeStreamToSocket`, `parseTicket`, `formatTicket`, `pathOf`.

## One connection, several streams

A QUIC stream may have about 1.25 MB in flight. On a 200 ms path that caps one stream near
50 Mbit/s. `connect` therefore carries each TCP connection over 4 streams ("lanes") by default
(`--lanes N`, 1 to 8, or `VOLT_LINK_LANES`). The first stream's header names a random flow id and
the lane count; the others follow as `{"t":"lane","flow","n"}` in the same flight, so no round trip
is added. Bytes are cut into frames `[u32 seq][u32 len][payload]` of up to 128 KiB and put back in
order on arrival. A peer that answers without `lanes` gets the plain single stream.
