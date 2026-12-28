# volt-run

Volt in your browser, with one command:

```sh
npx volt-run
```

It starts Volt on your computer and opens it in a browser tab: your agents, chats, files, terminals
and git, in the same workbench as the Volt app. The tab it opens signs in by itself.

## How it starts fast

`volt-run` is one small file with no dependencies. What it runs is Volt's agent server, the process that
runs agents and keeps the chat history, serving the full Volt workbench to the browser. It takes the
quickest way there:

1. **Volt is already running** (the Volt app starts the same server): it opens that one. Under 100 ms.
2. **Volt is installed** (`/Applications/Volt.app`, `~/.local/share/volt`, `%LOCALAPPDATA%\Programs\Volt`):
   it runs the server from there. Nothing to download, and the Volt app keeps using the same server.
3. Otherwise it **downloads Volt once** for your platform from its
   [GitHub release](https://github.com/LeulAria/VOLT/releases) (the disk image on macOS, the tarball on
   Linux, unpacked as it downloads, the zip on Windows), checks its SHA-256 against the checksums this
   package was published with, and keeps it in `~/.volt/runtime`. Later starts skip the download.

A warm start of the server takes about a third of a second: it keeps Node's compile cache in the profile.

Your chats and settings are the Volt app's own (the same profile), so whatever you start in the browser
is in the app too, and the other way round.

## Commands

```text
npx volt-run                      start Volt and open it (the default)
npx volt-run stop                 stop Volt's agent server
npx volt-run status               whether Volt is running, where, from which build, its tunnels and devices
npx volt-run pair                 a QR code, link and pairing code for a phone or another computer
npx volt-run tunnel [kind]        open a tunnel (cloudflare or ssh); with no kind, show the tunnels
npx volt-run tunnel stop [kind]   close the tunnels, or one of them
npx volt-run devices              list paired devices
npx volt-run devices remove <id>  remove a paired device
npx volt-run clean                delete the builds volt-run downloaded
```

| Option | |
| --- | --- |
| `-p, --port <n>` | listen on this port (default: the profile's own, 47100-47899) |
| `--host <addr>` | listen on this address; `0.0.0.0` lets phones and computers on your Wi-Fi or tailnet pair |
| `--tunnel <kind>` | with `start` or `pair`: open a tunnel first, `cloudflare` or `ssh` |
| `--ssh <target>` | the server for an SSH tunnel: `you@server`, `host:2222` or a `Host` from `~/.ssh/config` |
| `--ssh-port <n>` | the port devices open on that server (default: 8799) |
| `--ssh-url <url>` | what devices open when it is not `http://<server>:<port>` |
| `--no-open` | don't open the browser |
| `-d, --detach` | start in the background and return; it stops by itself after 15 minutes with no browser or window |
| `--profile <dir>` | use another Volt profile |
| `--app <path>` | run this Volt build: `Volt.app`, an install folder or a Volt checkout |
| `--download` | use a downloaded build even when Volt is installed |
| `--release <v>` | download this Volt version, or `latest` |
| `--channel <c>` | `stable`, `beta` or `nightly` |
| `--log <level>` | the agent server's log level: `trace`, `debug`, `info`, `warn`, `error`, `critical`, `off` |
| `--verbose` | print the agent server's log as it runs |

In the foreground, Ctrl+C stops Volt (it saves your chats first). `BROWSER=none` never opens a browser;
`VOLT_RUN_CACHE` moves the downloaded builds.

With `--no-open`, or where no browser can open (an SSH session), the address asks for a pairing code:
`npx volt-run pair` shows one.

## Phones and other computers

These are the ways Volt's own Add a Device offers, with the same links, QR code and code.

On the same Wi-Fi, or over Tailscale:

```sh
npx volt-run --host 0.0.0.0
```

From any network, through a Cloudflare tunnel (a private https link, no account needed; it needs
[`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)
installed):

```sh
npx volt-run --tunnel cloudflare
```

Through a server you can SSH into (Volt runs `ssh -R` with your keys, never a password):

```sh
npx volt-run --ssh you@server.example.com --ssh-port 8799
```

Each prints a link and a QR code. Scan it with your phone's camera or the Volt phone app, or open the
link and type the code, and that device is paired: it can follow and steer your agents until you remove
it with `npx volt-run devices remove <id>` or in Volt's Settings > Devices. Without the code nobody else
gets in. `npx volt-run pair` makes a new code (each one is valid for 10 minutes); `npx volt-run tunnel stop`
closes the tunnels. A tunnel needs no `--host`: Volt keeps listening on this computer only, and the
tunnel's visitors are never treated as this computer's own browser.

On a computer you reach over SSH, you can also forward the port and pair your own browser:

```sh
npx volt-run --port 47100 --no-open      # on the server
npx volt-run pair                        # on the server: the code
ssh -L 47100:127.0.0.1:47100 you@server  # on your computer
# then open http://127.0.0.1:47100/ on your computer and type the code
```

On Linux, Volt's Electron needs the desktop libraries even without a window. On a bare server:
`sudo apt install libgtk-3-0 libnss3 libgbm1 libasound2` (Debian, Ubuntu; `libasound2t64` on Ubuntu 24.04)
or `sudo dnf install gtk3 nss mesa-libgbm alsa-lib` (Fedora).

## Requirements

Node.js 20 or newer, on macOS, Windows or Linux (x64 or arm64; Linux also armhf). Volt 0.0.6 or newer:
older Volt apps can't sign a browser in, so `volt-run` downloads a newer build instead.

## Developing

From the root of the [Volt repository](https://github.com/LeulAria/VOLT):

```sh
npm run volt-run -- --app .                  # run this checkout's agent server (compile out/ first)
npm --prefix apps/volt-run ci                # esbuild, for the build
npm run volt-run:test
npm run volt-run:build                       # apps/volt-run/dist/volt-run.mjs
npm run volt-run:release -- --version 0.0.8  # build, test and pack for a release; add --publish to publish
```

The source is in `src/`, one module per job: `args` (command line), `paths` (the profile and the
server's files, as the desktop names them), `server` (find, start, stop), `runtime` (which build),
`release` (manifests), `download` (download, check, unpack), `socket` (the server's socket, for
tunnels and devices), `browser` and `ui`. `scripts/build.mjs`
combines them, with what they share with Volt (release naming, channel names, the QR encoder), into
one file. Releases publish it through `.github/workflows/volt-npm.yml`; see `docs/releasing.md`.
