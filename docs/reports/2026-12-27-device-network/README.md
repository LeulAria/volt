# Device network, Phase 0: spikes on EC2 and Tailscale

Date: 2026-12-27. Branch `feat/device-network`. Rig scripts live in `.git/volt-net-rig/` of the main
checkout and are not committed. Raw check log: [results.tsv](results.tsv).

One `t4g.large` (Ubuntu 24.04 arm64, us-east-1, no inbound rules) ran for 47 min 47 s
(06:15:09 to 07:02:56 UTC) and cost about $0.06. `down.sh` ended with nothing left in AWS or on the
tailnet.

## Result per check

| Check | Result | Evidence |
|---|---|---|
| Volt server as a non-root systemd user service | pass | unit active as uid 1001 `volt`, lingering on, release 0.0.7 SHA-256 verified, all shared libraries found |
| `/code/` from the Mac over the tailnet | pass | pairing link signed in and loaded the workbench at `http://100.x:47800/code/` |
| Phone app paired over the tailnet | not tested | no phone with Tailscale and the Volt app was available |
| Real Claude turn on EC2 | pass | `claude -p` replied `VOLT-WORKER-OK` + `Linux aarch64` through a Bash tool call, 6.4 s |
| Real Codex turn on EC2 | not tested | owner skipped; two device codes were shown and neither approval reached the worker |
| `machine_run` path reaching a runner on EC2 | pass | relay task ran Claude on the runner, returned a git bundle, `WORKER.txt=Linux aarch64` fetched on the Mac, unpushed commit included |
| TailRemote on headless Sway, no GPU | pass | 1920x1080 H.264 at 39.5 fps, direct path |
| Volt desktop tools (ydotool) in that Sway session | fail, fix found | `ydotool`: "failed to open uinput device"; `wtype` + `swaymsg seat cursor` work unprivileged |
| iroh in Node, Mac to EC2 | pass | connect by key in about 400 ms, direct after about 1 s |
| TailRemote over Volt Discovery (Path B) | not run | design input only, see below |
| Join key without user-data | pass | SSM SecureString read once by the instance role, deleted, user-data scan clean |
| Agent user cannot reach instance metadata | pass | `PUT /latest/api/token` from user `volt` gets no response |
| Credential scan | pass | full-length token: 0 hits in home, `/tmp`, `/var/tmp`, argv |
| `down.sh` leaves nothing | pass | every resource type checked by name or tag; tailnet node gone |
| Outside-the-VM reaper | fail | blocked by the AWS user's permissions boundary |
| Every resource tagged | fail | same boundary; two resources are untagged |

`results.tsv` also holds two superseded rows (`tailscale-serve` and `down` each failed once before
passing).

## Measurements

### Cold start (no prebuilt image)

| Step | Time |
|---|---|
| `RunInstances` to first boot script line | 20 s |
| apt packages, Node 22, Tailscale, AWS CLI snap, bwrap profile, user | 82 s |
| Volt 0.0.7 linux-arm64 download (159 MB), verify, unpack | 7 s |
| Server start to `/health` 200 | about 4 s |

The 82 s of package installs is what a prebuilt image removes. Whether first reads from an AMI
snapshot then dominate is still unmeasured.

### iroh (`@number0/iroh` 2.0.0, n0 public relays)

| | Mac to Mac (same host) | Mac to EC2 |
|---|---|---|
| Bind | 4 ms | 3 ms |
| Home relay online | 3.8 s | 3.0 s |
| Connect by endpoint id only | 670 ms | 388 to 402 ms |
| First path, then settled path | relay, direct at 1.2 s | relay, direct within 3 s (3 of 3 runs) |
| Round trip on the direct path | 0.2 ms | 190 to 198 ms |
| Throughput | 554 Mbit/s | inconclusive: 6, 1 and 1 Mbit/s |
| Added memory per endpoint | 13 to 16 MB | 60 MB process, 91 MB after transfers |

- Tailscale's direct path to the same VM measured 189 ms, so iroh's direct path adds nothing.
- Throughput to EC2 is bound by this Mac's uplink: the same link moved 3.4 Mbit/s over Tailscale SSH.
  It needs a retest on a faster link before the transport ADR quotes a number.
- A peer missing from the server's allow-list was closed with code 403 before any stream, locally and
  on EC2. This is the hook where the owner-signed device list goes.
- `endpoint.networkChange()` kept the connection alive. A real Wi-Fi change was not exercised.
- Prebuilt binaries installed with no build step on darwin-arm64 and linux-arm64-gnu.

### TailRemote 2.5.1 on headless Sway (software x264, 2 vCPU)

| | Value |
|---|---|
| Stream | 1920x1080 H.264, 39.5 fps measured (42 reported), 20.7 Mbit/s on a scrolling terminal |
| Encoder CPU, busy screen | 106 % of one core; whole VM 23 % idle |
| Encoder CPU, static screen with a viewer | 7.5 % |
| Memory | 81 MB |
| Path | direct: WebRTC pair on the tailnet addresses; `tailscale ping` via a public endpoint, not DERP |
| Round trip | 198 ms |
| Viewer jitter buffer / decode | 154 ms / 1.7 ms per frame |
| Estimated one-way delay | about 275 ms (half the round trip + jitter buffer + encode); not measured glass to glass |

- ICE offers host candidates only and the page uses `iceServers: []`. Viewer and host need direct UDP.
- The first connection stalled at "waiting for video" and worked after Reconnect. Cause not found.
- Responses carry `x-frame-options: DENY` and `content-security-policy: frame-ancestors 'none'`.
- No view-only mode appears in the CLI or the web UI.

## Findings that change the plan

1. **A server bound to the tailnet address cannot make a pairing code.** `--host 100.x` leaves no
   loopback listener, and `/api/auth/code` only answers loopback. The rig used `--host 0.0.0.0`
   behind the no-inbound security group. Phase 1 needs a loopback listener in every bind mode.
2. **A fresh headless server has no model.** `/code/` on the worker shows "Connect a model" with an
   empty picker even with Claude Code installed and `CLAUDE_CODE_OAUTH_TOKEN` in the server's
   environment. A Volt chat on a worker needs provider onboarding without a window (Phase 3 and 4).
   The Claude turn above ran through the CLI and through the relay runner, not as a Volt chat.
3. **Ubuntu 24.04's bubblewrap 0.9.0 is refused by Volt** (CVE fixed in 0.12.0). The image must
   carry bubblewrap 0.12 or newer; `build/volt-sandbox/Dockerfile.linux-test` already builds 0.13.1.
4. **Volt's Linux desktop helper cannot drive headless Sway.** `ydotool` needs `/dev/uinput`, which
   is root-only, and a headless wlroots session has no libinput seat to receive it. Smallest fix: a
   wlroots backend in `volt_desktop_linux.py` that types with `wtype` (virtual-keyboard protocol)
   and clicks with `swaymsg seat <seat> cursor set|press|release`. Both worked as the agent user.
5. **Tailscale Serve was off for the tailnet** and enabling it publishes machine names in
   certificate transparency logs. The enable page pre-ticks Funnel; it was unticked. Fresh worker
   names each request a Let's Encrypt certificate, so worker hostnames should come from a small pool.
6. **The in-app browser can be the TailRemote viewer.** It offers one mDNS host candidate and still
   connects, because the host answers on its tailnet address.
7. **Tailscale workload identity federation with AWS is generally available** (since 2026-02-19).
   It replaces the join key altogether and should be the Phase 6 default.
8. **The remote workbench mislabels the worker**: the target reads "This Mac" and the environment
   label is `ip 172 31 82 180`.
9. **The relay runner ran without Volt's sandbox** ("no Volt build with its sandbox at /home/out").
   `VOLT_RUNNER_SANDBOX_OUT` must point at the installed release's `out` folder.
10. **Reading a credential out of a terminal UI is fragile.** `claude setup-token` draws the token in
    a TUI; my extraction glued the next words onto it and the first Claude call returned 401. The
    credential adapter must validate a token's shape before delivery.

## AWS account limits hit

The CLI user has a permissions boundary. It denied:

| Action | Effect |
|---|---|
| `iam:TagInstanceProfile` | instance profile created untagged (owner approved), named `volt-fabric-<env>-<worker>` |
| `ssm:AddTagsToResource` | join-key parameter stored untagged under `/volt-fabric/<env>/<worker>/` |
| `iam:PassRole` to `scheduler.amazonaws.com` | no EventBridge reaper; the in-VM 4 h poweroff and a Volt timer covered expiry |
| `iam:ListInstanceProfiles*`, `ssm:DescribeParameters`, `tag:GetResources` | `down.sh` first reported "none" for checks whose calls were denied; it now checks by exact name and reports UNKNOWN on a denied call |

The Phase 6 role policy must include these, and the "Check setup" button should test each one.

## Decisions for the ADRs

- **Transport and daemon:** run iroh through the Node bindings inside the agent server. They cover
  connect by key, bi-directional streams, datagrams, path and round-trip reporting, custom relay
  maps and relay tokens. Missing from the binding: address-lookup configuration (no mDNS or custom
  Pkarr switch, only presets). A Rust sidecar is needed only if LAN discovery without the internet
  becomes a requirement.
- **Desktop:** TailRemote behind Tailscale Serve first, opened as a top-level page. Label it full
  control. Start it on demand: it costs a full core while the screen changes.
- **Path B (TailRemote without Tailscale):** not run. It needs a proxy that carries the HTTP
  signaling and the WebRTC UDP inside iroh datagrams and rewrites the candidates. TailRemote's
  `--allow-local` flag (offers from 127.0.0.1) makes the host side plausible. Treat desktop as
  Tailscale-only until a spike passes.
- **Claude credential:** a `setup-token` in the Claude process's environment works, with
  `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` unset. Anthropic's docs do not show a way to list
  or revoke one setup-token, so "one token per device, revoke one device" is unconfirmed.
- **Provider terms:** Anthropic's legal page says developers may not "collect, store, or
  intermediate Claude.ai credentials". The rig moved the owner's own token to the owner's own VM by
  hand. A Volt feature that stores and forwards that token is closer to that line and needs a
  decision before Phase 4.

## Facts re-verified today

| Claim in the brief | Status |
|---|---|
| iroh 1.7, MIT/Apache | confirmed (1.7.0, 2026-12-10) |
| `@number0/iroh` 2.0.0 for Node | confirmed (2026-12-21), 14 prebuilt targets |
| TailRemote 2.5.1, AGPL-3.0, C | confirmed (released 2026-12-26; 10 releases in 16 days) |
| TailRemote CLI has `rotate-token`, `up --headless` | corrected: `direct rotate-token`; `--headless` creates a Hyprland output only; no switch to disable `update` found |
| TailRemote refuses Funnel requests | not found in docs or the source file read |
| `codex login --device-auth` | confirmed (codex-cli 0.180.0); needs device-code login enabled in ChatGPT security settings |
| Ubuntu 24.04 not on the EC2 hibernation list | confirmed |
| t4g.large $0.0672/h in us-east-1 | confirmed from the Price List API; gp3 $0.08/GB-month, public IPv4 $0.005/h |
| Lambda MicroVMs, 8 h limit | confirmed (`--maximum-duration-in-seconds` up to 28,800) |
| `volt-run` on npm | not published yet; the rig installed the release tarball from the update feed |

## What was changed in your accounts and still stands

- Tailnet policy: `tagOwners` for `tag:volt-worker`, and one SSH rule (members to `tag:volt-worker`
  as `volt` or `ubuntu`).
- Tailnet: HTTPS certificates enabled (Funnel left off). `volt-rig-wdf5d70.taild57f0b.ts.net` is in
  public certificate logs.
- One Claude setup-token (valid one year) was created. Its only copy was a tmpfs file on the VM,
  which is terminated. Eight characters from the middle of it appeared in the working chat while I
  trimmed it; that fragment is not usable alone.
- The one-off Tailscale key was used once and is spent.

## Not done in Phase 0

- Phone pairing, the Codex turn, TailRemote Path B, and a real network change for iroh.
- The claim "reconnect after a network change" and iroh throughput over a WAN.
- `machine_run` was exercised through the relay's task API, which is what the tool calls; the tool
  itself was not invoked from a Volt chat.
