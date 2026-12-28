# Volt Relay on Vercel

The relay runs on Vercel as one Node function (`api/index.mjs`) with its state in a Turso (libSQL) database. The self-hosted mode (`node bin/volt-relay.mjs serve`, Docker) is unchanged and still keeps its state in files.

Run every command below from `apps/relay`.

## 1. Create the database (Turso)

```sh
brew install tursodatabase/tap/turso      # or: curl -sSfL https://get.tur.so/install.sh | bash
turso auth login
turso db create volt-relay
turso db show volt-relay --url            # libsql://volt-relay-<org>.turso.io  -> TURSO_DATABASE_URL
turso db tokens create volt-relay         # eyJ...                              -> TURSO_AUTH_TOKEN
```

The relay creates its tables on the first request. Pick a region near the Vercel function's region (`turso db create volt-relay --location <code>`, list with `turso db locations`): every request makes one or two round trips to the database.

## 2. Create the Vercel project

```sh
npm i -g vercel
vercel login
vercel link                               # create a new project; root directory is this folder (apps/relay)
```

If the project is linked from the repository root instead, set **Root Directory** to `apps/relay` in the project's settings.

## 3. Set the environment

```sh
vercel env add TURSO_DATABASE_URL production      # paste the libsql:// URL
vercel env add TURSO_AUTH_TOKEN production        # paste the token
openssl rand -base64 32 | tr '+/' '-_' | tr -d '=' | sed 's/^/vra_/'    # make an admin token, keep it
vercel env add VOLT_RELAY_ADMIN_TOKEN production  # paste it
openssl rand -base64 32 | tr '+/' '-_' | tr -d '='                      # make an enrollment key
vercel env add VOLT_RELAY_ENROLL_KEY production   # optional: lets runners join without a pairing code
```

| Variable | Required | Meaning |
| --- | --- | --- |
| `TURSO_DATABASE_URL` | yes | `libsql://…` URL of the database. |
| `TURSO_AUTH_TOKEN` | yes | Database token. |
| `VOLT_RELAY_ADMIN_TOKEN` | yes | Admin token (there is no data folder to generate one into). Makes pairing codes, lists and revokes devices. |
| `VOLT_RELAY_PUBLIC_URL` | no | Origin used in hook URLs and pairing links. Default: the host of the request. Set it when you use a custom domain, so links never carry a `*.vercel.app` preview host. |
| `VOLT_RELAY_ENROLL_KEY` | no | Shared secret that lets runners join without a pairing code. |
| `VOLT_RELAY_NAME` | no | Name shown in Volt. |
| `VOLT_RELAY_HOLD_DAYS` | no | Days a held webhook waits for Volt. Default 7. |
| `VOLT_RELAY_MAX_BLOB_MB` | no | Largest blob accepted. Default 4 (Vercel refuses bodies over about 4.5 MB). |
| `VOLT_RELAY_MAX_WAIT_SEC` | no | Cap on long polls and runner claims. Default 25. |
| `VOLT_RELAY_STREAM_SEC` | no | How long one event stream stays open before Volt reconnects. Default 240; keep it under `maxDuration` in `vercel.json` (300). |
| `VOLT_RELAY_POLL_MS` | no | How often a waiting request looks at the database. Default 1000. |

Turn off **Deployment Protection** (Vercel Authentication) for the production deployment, or Volt, runners and webhook senders get Vercel's login page instead of the relay.

## 4. Deploy

```sh
vercel deploy --prod
curl https://<your-project>.vercel.app/healthz          # {"ok":true,"relayId":"relay_…",…}
curl https://<your-project>.vercel.app/runner.json | head -c 200
```

## 5. Pair Volt

```sh
VOLT_RELAY_URL=https://<your-project>.vercel.app VOLT_RELAY_ADMIN_TOKEN=<admin token> node bin/volt-relay.mjs pair
```

It prints a link `https://…/#pair=XXXX-XXXX` (valid 15 minutes). In Volt run **Connect to Relay…** and paste it. For a runner add `--runner`, or start the runner with `VOLT_RELAY_ENROLL_KEY`.

The same thing with curl:

```sh
curl -X POST https://<your-project>.vercel.app/api/pairings \
  -H "authorization: Bearer <admin token>" -H "content-type: application/json" -d '{"kind":"client"}'
```

## How it differs from the self-hosted relay

- **State.** One row holds the relay's state with a version. Each request reads it, changes it and writes it back only if the version did not move; if another instance wrote first, the request is replayed on the new state (up to 10 times, then `503` with `retry-after`). Events, delivery bodies, logs and blobs go into the same atomic write.
- **Events.** Events are rows numbered from the state row, so an `?after=` cursor works on every instance. The stream (`GET /api/events`) and the long poll (`GET /api/events/poll`) look at the database every second instead of being woken in memory, so an event arrives up to a second later. The 2000 newest events are kept; an older cursor gets `resync`.
- **Event stream.** It ends after `VOLT_RELAY_STREAM_SEC` and Volt resumes from its last event. A Volt build without the "resume at once" change shows the relay offline for about a second at each reconnect.
- **Long polls.** `GET /api/events/poll?timeout=` and `POST /api/runner/claim?wait=` are capped at 25 seconds (the self-hosted relay allows 55).
- **Blobs.** At most 4 MB each, stored in 1 MB rows; a larger upload is refused with `413 Blobs are limited to 4194304 bytes on this relay.` A cloud task whose code is sent as a bundle larger than that cannot use this relay: give the task a `repoUrl` the runner can clone, or self-host the relay.
- **Rate limits.** The webhook rate limit and the per-address pairing limit are counted per instance, so they are looser when several instances run. The per-code lock (10 wrong tries) is in the database and holds everywhere.
- **Upkeep.** There is no timer: expired leases, lost runners and old held webhooks are handled by the next request (Volt and runners heartbeat every few seconds).

## Cost to know about

A connected Volt holds one function invocation open at all times (the event stream), and each runner holds one for its claim poll. On the Hobby plan this uses the included function time quickly when Volt stays connected all day; watch **Usage** in the Vercel dashboard. Each open stream or poll also makes one small database read per second (`VOLT_RELAY_POLL_MS`).

## Try it locally

The same code path runs against a local database file:

```sh
npm install
VOLT_RELAY_DB=file:./relay-data/relay.db VOLT_RELAY_ADMIN_TOKEN=dev node bin/volt-relay.mjs serve
npm test                                   # includes test/libsql.test.mjs (two instances on one file: database)
```
