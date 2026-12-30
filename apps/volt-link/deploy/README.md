# Volt Link relay host

One Ubuntu 24.04 arm64 machine that runs the two public services of Volt Link:

- **iroh-relay**: where devices meet. It helps them find a direct path (QUIC address discovery,
  hole punching) and forwards their encrypted packets when no direct path exists.
- **Volt Link gateway** (`volt-link gateway`): gives a computer a public `https://<slug>.<domain>`
  address, so a browser can reach it without installing anything.

Files here:

| File | What it is |
| --- | --- |
| `relay-host-user-data.sh` | The whole setup, as an EC2 user-data (cloud-init) script. Safe to run again. Log: `/var/log/volt-relay-host.log`. |
| `launch-test-host.sh` | Launches a test host in us-east-1 (t4g.small, powers off and terminates after 6 h) and installs `volt-link` on it. |
| `teardown-test-host.sh` | Terminates the test host and deletes its security group and key pair. |

## Layout on the host

```
internet ── tcp 80, 443 ──► Caddy ─┬─ relay-…      ──► iroh-relay      127.0.0.1:3340 (plain HTTP, --dev)
                                   ├─ gw-…         ──► volt-link gateway 127.0.0.1:8787
                                   └─ <slug>.gw-…  ──► volt-link gateway 127.0.0.1:8787 ══ iroh ══► the computer
internet ── udp 7842 ──────► iroh-relay (QUIC address discovery, certificate copied from Caddy)
```

Why this layout: the relay and the gateway both need port 443 on one IP address. iroh-relay's own
Let's Encrypt mode uses the TLS-ALPN-01 challenge, which only works when iroh-relay itself answers
on port 443, so it cannot sit on another port next to Caddy. So Caddy owns 80/443 and all
certificates, and iroh-relay runs behind it in plain HTTP. iroh-relay's README documents this mode
(`--dev` with `cert_mode = "Manual"`): HTTP for the relay, while QUIC address discovery still runs
with a real certificate. A small timer (`volt-relay-cert-sync`, every 15 min) copies the certificate
Caddy holds for the relay name to iroh-relay and restarts it when the certificate changed (first
issue, then each renewal, about every 60 days; devices reconnect by themselves).

Behind a TLS-terminating proxy the relay cannot use its one-round-trip TLS-exporter login; it falls
back to the signed challenge (built into iroh, one extra round trip when a device connects to the
relay). `relay_urls` is set to the public `https://` URL so relay protocol v3 stays on.

Pinned software (checksums are verified by the script):

| What | Version | Source |
| --- | --- | --- |
| iroh-relay | v1.7.0, `aarch64-unknown-linux-musl`, sha256 `20ce9b66f2f288e6c7ae7debd3db798c9ae0d3a6d2ed3d16d7ef825377062171` | GitHub release of n0-computer/iroh. `@number0/iroh` 2.0.0 is built on iroh 1.7.0. |
| Node.js | v22.24.0 `linux-arm64`, sha256 `2c80687029b236cb3db838be270e061391b6cee0bf32ac9aa303a3f15c405152` | nodejs.org |
| Caddy | current stable from Caddy's apt repository (signed) | caddyserver.com/docs/install |

## Ports to open (inbound)

| Port | For |
| --- | --- |
| tcp 80 | certificate challenges, redirect to https, iroh's captive-portal probe (`/generate_204`) |
| tcp 443 | the relay (WebSocket) and the gateway, TLS ends at Caddy |
| udp 7842 | iroh QUIC address discovery (how a device learns its public address) |
| udp 443 | optional: HTTP/3 to Caddy |
| tcp 22 | optional: ssh for the operator only (the test launcher allows this machine's IP only) |

Loopback only, never opened: 3340 (iroh-relay HTTP), 8787 (gateway), 2019 (Caddy admin).

## Host names

You need two names that point at the host's public IP, plus a wildcard under the second:

- `RELAY_HOSTNAME`, for example `relay.example.com`
- `GATEWAY_DOMAIN`, for example `gw.example.com`, and `*.gw.example.com`. Each computer gets
  `https://<slug>.gw.example.com`, where the slug is the first 20 characters of the lowercase
  base32 of the SHA-256 of its endpoint id.

For a test without your own DNS, [sslip.io](https://sslip.io) answers any name that contains an IP
address with that address, and names under such a name too. With the values left on `auto`, the
script reads the public IP and uses, for `203.0.113.7`:

- `RELAY_HOSTNAME=relay-203-0-113-7.sslip.io`
- `GATEWAY_DOMAIN=gw-203-0-113-7.sslip.io`, so computers get `<slug>.gw-203-0-113-7.sslip.io`

Certificates: one for the relay name and one for the gateway name are obtained at start. A
certificate for a computer's name is obtained the first time someone opens it (on-demand TLS, a
few seconds once), and only when the gateway's `/ask` says that slug is registered now or was in
the last 24 hours. Nobody can make the host request certificates for made-up names.

Limit to know: Let's Encrypt issues at most 50 certificates per registered domain per week.
`sslip.io` is not on the public suffix list, so every sslip.io user shares that limit and a
request can be refused. Caddy then tries ZeroSSL by itself (set `ACME_EMAIL` for that). With your
own domain you get the limit to yourself; a wildcard certificate (DNS challenge) removes it.

## Use

Test host (us-east-1, removes itself after 6 h):

```sh
ACME_EMAIL=you@example.com ./launch-test-host.sh   # prints the IP, the relay URL and the gateway URL
curl -fsS https://gw-<dashed-ip>.sslip.io/ticket   # the gateway ticket for `volt-link serve --gateway`
./teardown-test-host.sh
```

Then on a computer:

```sh
volt-link serve --dir ~/.volt-link --forward 127.0.0.1:<volt port> \
  --relay https://relay-<dashed-ip>.sslip.io/ --relay-quic-port 7842 \
  --gateway "$(curl -fsS https://gw-<dashed-ip>.sslip.io/ticket)"
```

Your own host: set the values at the top of `relay-host-user-data.sh` and pass it as user-data
(under 16 KB as is), or run it as root on the machine. `volt-link` is not on npm, so the script
installs it from `VOLT_LINK_TGZ_URL` (an https URL of the `npm pack` tarball) when that is set;
otherwise copy the tarball over and run `sudo volt-link-install /path/to/volt-link-<version>.tgz`
(this is what `launch-test-host.sh` does). The gateway then also serves that tarball at
`https://<GATEWAY_DOMAIN>/volt-link.tgz` and its checksum at `/volt-link.tgz.sha256`, which is how a
cloud machine downloads the sidecar.

Checks on the host:

```sh
tail /var/log/volt-relay-host.log
systemctl status caddy iroh-relay volt-link-gateway volt-relay-cert-sync.timer
journalctl -u volt-link-gateway -n 20      # the "ready" line holds the gateway id and ticket
curl -fsS https://<GATEWAY_DOMAIN>/healthz  # ok
curl -s -o /dev/null -w '%{http_code}\n' http://<RELAY_HOSTNAME>/generate_204   # 204
```

## Trust model

- **Device to device** traffic is end-to-end encrypted (QUIC, TLS 1.3, post-quantum key exchange
  preferred) between the two devices' ed25519 keys. The relay sees who talks to whom (endpoint
  ids, IP addresses, sizes, times) and can drop traffic. It cannot read or change it, and it
  cannot pose as a device: each side checks the other's key. A device accepts only the peers in
  its own `trust.json`; the relay has no say in that.
- **The relay is open** (`access = "everyone"`): any iroh endpoint can use it, with a per-client
  rate limit. That costs bandwidth, not confidentiality. iroh-relay can restrict use to listed
  endpoint ids, to a shared token, or ask an HTTP service per connection; a shared token would be
  a secret every Volt install has to carry, so it is not used here.
- **The gateway is different: it can read the traffic that goes through it.** A browser's TLS ends
  at Caddy on this host; from there the bytes travel inside the encrypted iroh connection to the
  computer. This is the same trust as a Cloudflare tunnel. Whoever runs this host can see and
  change browser traffic. Volt's own device pairing still decides who may use the Volt server.
- A computer proves its key when it registers, and its slug is derived from that key, so nobody
  else can take a computer's address. A newer connection of the same key replaces the older one.
- The gateway only ever opens `{"t":"tcp","target":"volt"}` streams to a computer. The computer
  treats the gateway as allowed to reach the Volt server and nothing else (no ssh, no other port).
- One browser connection reaches one computer. Caddy does not reuse upstream connections
  (`keepalive off`), and the gateway sets `Connection: close` on every request that is not an
  upgrade, so a connection cannot be reused for another computer's name. Do not expose the
  gateway listener to anything but this Caddy.
- No secret is in the user-data, in instance tags or on a command line. Keys are created on the
  host: the gateway key in `/var/lib/volt-link/link.key` (0600, user `voltlink`), certificates in
  Caddy's store, and a copy of the relay certificate for user `iroh-relay`. Both services run as
  their own unprivileged users with a read-only system. The instance metadata service requires
  IMDSv2, and the test instance has no IAM role.

## Sources

- iroh-relay v1.7.0 README (access control, `--dev` with QUIC address discovery) and
  `iroh-relay/src/main.rs` (config keys), `defaults.rs` (ports 80, 443, 7842, 9090), `server.rs`
  (Let's Encrypt through `tokio-rustls-acme`): https://github.com/n0-computer/iroh/tree/v1.7.0/iroh-relay
- iroh releases: https://github.com/n0-computer/iroh/releases/tag/v1.7.0
- iroh-ffi 2.0.0 `Cargo.toml` (iroh 1.7.0): https://github.com/n0-computer/iroh-ffi
- Caddy install on Ubuntu: https://caddyserver.com/docs/install#debian-ubuntu-raspbian
- Caddy on-demand TLS and `ask`: https://caddyserver.com/docs/caddyfile/options#on-demand-tls and
  https://caddyserver.com/docs/automatic-https#on-demand-tls
- Caddy `reverse_proxy` transport (`keepalive off`): https://caddyserver.com/docs/caddyfile/directives/reverse_proxy
