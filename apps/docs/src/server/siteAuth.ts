import { type BetterAuthOptions, betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { getDb } from "./siteDb";

/**
 * Sign-in for the website: Better Auth with Google as the only way in. Everything comes from the
 * environment (see AUTH-DEPLOY.md): GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, BETTER_AUTH_SECRET,
 * BETTER_AUTH_URL, and the database in siteDb.ts.
 */

const SITE_ORIGINS = ["https://getvolt.dev", "https://www.getvolt.dev"];

export function googleConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID?.trim() &&
      process.env.GOOGLE_CLIENT_SECRET?.trim(),
  );
}

async function createAuth() {
  const db = await getDb();
  const baseURL = process.env.BETTER_AUTH_URL?.trim() || undefined;
  const options = {
    appName: "Volt",
    baseURL,
    basePath: "/api/auth",
    secret: process.env.BETTER_AUTH_SECRET?.trim() || undefined,
    database: { db, type: "sqlite" },
    trustedOrigins: [...SITE_ORIGINS, ...(baseURL ? [baseURL] : [])],
    socialProviders: googleConfigured()
      ? {
          google: {
            clientId: process.env.GOOGLE_CLIENT_ID?.trim() as string,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() as string,
            prompt: "select_account",
          },
        }
      : {},
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      // The header asks for the session on every page: a signed cookie answers for five minutes
      // before the database is asked again.
      cookieCache: { enabled: true, maxAge: 5 * 60 },
    },
    advanced: { cookiePrefix: "volt-site" },
  } satisfies BetterAuthOptions;

  // Creates Better Auth's tables, and adds columns a newer version needs. Runs once per server
  // instance, before the first request is answered; a no-op when the schema is current.
  const { toBeCreated, toBeAdded, runMigrations } =
    await getMigrations(options);
  if (toBeCreated.length || toBeAdded.length) await runMigrations();

  return betterAuth(options);
}

type Auth = Awaited<ReturnType<typeof createAuth>>;
let authPromise: Promise<Auth> | undefined;

/** The Better Auth instance, created (and the database migrated) on first use. */
export function getAuth(): Promise<Auth> {
  authPromise ??= createAuth();
  authPromise.catch(() => {
    authPromise = undefined;
  });
  return authPromise;
}

/** The signed-in user of a request, or undefined. */
export async function sessionUser(request: Request) {
  const auth = await getAuth();
  const session = await auth.api.getSession({ headers: request.headers });
  return session?.user;
}
