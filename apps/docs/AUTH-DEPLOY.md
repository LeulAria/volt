# Website sign-in: deploy notes

The website (`apps/docs`, Vercel project `volt`, production `https://getvolt.dev`) signs people in with Google through
Better Auth and keeps their saved Volt addresses in a SQLite database on Turso.

| Piece | Where |
| --- | --- |
| Better Auth setup, migration | `src/server/siteAuth.ts` |
| Database (Turso over HTTP, or a local file) | `src/server/siteDb.ts` |
| `/api/auth/*` | `src/routes/api/auth/$.ts` |
| `/api/volts` (list, add, remove) | `src/routes/api/volts.ts` |
| Pages | `src/routes/login.tsx`, `src/routes/account.tsx` |

## 1. Create the database

```bash
turso db create volt-site
turso db show volt-site --url          # TURSO_DATABASE_URL (libsql://...)
turso db tokens create volt-site       # TURSO_AUTH_TOKEN
```

There is no separate migrate command. The first request to `/api/auth/*` or `/api/volts` on each server instance creates
Better Auth's tables (`user`, `session`, `account`, `verification`) and `site_volt`, and adds any column a newer Better
Auth needs. To run it on purpose after a deploy, open `https://getvolt.dev/api/auth/ok`: it answers `{"ok":true}` once
the schema is in place.

## 2. Vercel environment variables

Set these on the `volt` project (team `leuls-projects-a54c9502`) for **Production**. Add them to **Preview** too only if
you want sign-in on preview URLs, with a `BETTER_AUTH_URL` that matches the preview address.

| Variable | Value |
| --- | --- |
| `GOOGLE_CLIENT_ID` | The OAuth client's ID |
| `GOOGLE_CLIENT_SECRET` | The OAuth client's secret |
| `BETTER_AUTH_SECRET` | A random secret: `openssl rand -base64 32` |
| `BETTER_AUTH_URL` | `https://getvolt.dev` |
| `TURSO_DATABASE_URL` | `libsql://volt-site-<org>.turso.io` |
| `TURSO_AUTH_TOKEN` | The token from step 1 |

```bash
cd apps/docs
vercel env add GOOGLE_CLIENT_ID production
vercel env add GOOGLE_CLIENT_SECRET production
vercel env add BETTER_AUTH_SECRET production
vercel env add BETTER_AUTH_URL production
vercel env add TURSO_DATABASE_URL production
vercel env add TURSO_AUTH_TOKEN production
```

Redeploy after changing them. Without `TURSO_DATABASE_URL` on Vercel the auth routes answer 503 rather than write to a
disk that is thrown away. Without the Google variables, **Continue with Google** reports that sign-in is not available.

Changing `BETTER_AUTH_SECRET` signs everyone out.

## 3. Google Cloud

In Google Cloud Console > APIs & Services > Credentials, open the OAuth 2.0 client (type: Web application).

**Authorized redirect URIs**

```text
https://getvolt.dev/api/auth/callback/google
http://localhost:3000/api/auth/callback/google
```

**Authorized JavaScript origins**

```text
https://getvolt.dev
http://localhost:3000
```

If `www.getvolt.dev` serves the site instead of redirecting to the apex, add its callback too. The redirect URI must
match `BETTER_AUTH_URL` exactly: scheme, host and port. Use another port locally and you must add that port here.

On the OAuth consent screen, the scopes are `openid`, `email` and `profile`. While the app is in **Testing**, only the
test users listed there can sign in; publish it for everyone else.

## 4. Run it locally

The local database is a file, `.data/site.db` (ignored by Git). Keep the secrets in your shell, not in a file here:

```bash
cd apps/docs
set -a; source /path/to/site-google.env; set +a      # GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET
export BETTER_AUTH_SECRET="$(openssl rand -base64 32)"
export BETTER_AUTH_URL="http://localhost:3000"
npm run dev
```

Then open `http://localhost:3000/login`. A `file:` path elsewhere works too: `TURSO_DATABASE_URL=file:/tmp/site.db`.

## 5. Check a deploy

1. `https://getvolt.dev/api/auth/ok` answers `{"ok":true}`.
2. `https://getvolt.dev/login` > **Continue with Google** returns to `/account`.
3. The header shows your picture and name in place of **Log in**.
4. On `/account`, add an address, reload, open it, remove it, sign out.
