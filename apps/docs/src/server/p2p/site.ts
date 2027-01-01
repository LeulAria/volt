import { createHmac } from "node:crypto";
import { getAuth, googleConfigured } from "../siteAuth";
import { getP2pDb } from "../siteDb";
import { type AuthBridge, createP2pHandler } from "./controlPlane.ts";

/** The control plane over the site's own Better Auth and database (see controlPlane.ts). */

const DEV_EMAIL = "dev@localhost";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * "Continue with dev": a local dev server only. Google cannot sign in on localhost, so a dev
 * server signs in one local user instead. Off on Vercel, in a production build, and for any
 * address but this computer's own, whatever the page asks.
 */
function devSignInAvailable(request: Request): boolean {
  if (process.env.VERCEL || process.env.NODE_ENV === "production") {
    return false;
  }
  try {
    return LOOPBACK.has(new URL(request.url).hostname);
  } catch {
    return false;
  }
}

const bridge: AuthBridge = {
  googleConfigured,
  async session(request) {
    const auth = await getAuth();
    const found = await auth.api.getSession({ headers: request.headers });
    if (!found) return undefined;
    return {
      user: {
        id: found.user.id,
        email: found.user.email,
        name: found.user.name,
        image: found.user.image ?? null,
      },
      sessionId: found.session.id,
      expiresAt: new Date(found.session.expiresAt).getTime(),
    };
  },
  async signInSocial(request, callbackURL, errorCallbackURL) {
    const auth = await getAuth();
    return auth.api.signInSocial({
      body: { provider: "google", callbackURL, errorCallbackURL },
      headers: request.headers,
      asResponse: true,
    });
  },
  async signOut(request) {
    const auth = await getAuth();
    return auth.api.signOut({ headers: request.headers, asResponse: true });
  },
  devSignInAvailable,
  async devSignIn(request) {
    if (!devSignInAvailable(request)) {
      return Response.json(
        { error: "not_found", message: "Not found." },
        { status: 404 },
      );
    }
    const auth = await getAuth();
    const ctx = await auth.$context;
    const found = await ctx.internalAdapter.findUserByEmail(DEV_EMAIL);
    const user =
      found?.user ??
      (await ctx.internalAdapter.createUser(
        { email: DEV_EMAIL, name: "Dev User", emailVerified: true },
        { method: "dev" },
      ));
    const session = await ctx.internalAdapter.createSession(user.id, false);
    // Signed the way Better Auth signs it (better-call's signCookieValue): token.base64(HMAC-SHA256).
    const signature = createHmac("sha256", ctx.secret)
      .update(session.token)
      .digest("base64");
    const cookie = ctx.authCookies.sessionToken;
    const value = encodeURIComponent(`${session.token}.${signature}`);
    const maxAge = Math.floor(ctx.sessionConfig.expiresIn);
    return Response.json(
      { ok: true, user: { id: user.id, email: user.email, name: user.name } },
      {
        headers: {
          "Set-Cookie": `${cookie.name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`,
          "Cache-Control": "no-store",
        },
      },
    );
  },
};

let handler: Promise<(request: Request) => Promise<Response>> | undefined;

export function handleP2p(request: Request): Promise<Response> {
  handler ??= getP2pDb().then((db) =>
    createP2pHandler({ db, auth: bridge, env: process.env }),
  );
  handler.catch(() => {
    handler = undefined;
  });
  return handler.then((handle) => handle(request));
}
