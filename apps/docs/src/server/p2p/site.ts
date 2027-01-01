import { getAuth, googleConfigured } from "../siteAuth";
import { getP2pDb } from "../siteDb";
import { type AuthBridge, createP2pHandler } from "./controlPlane.ts";

/** The control plane over the site's own Better Auth and database (see controlPlane.ts). */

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
