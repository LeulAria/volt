import { useEffect, useSyncExternalStore } from "react";

/**
 * Who is signed in to the website, read from Better Auth's /api/auth/get-session. The pages are
 * prerendered, so this is asked in the browser only: one request per page load, shared by the
 * header and the page.
 */

export interface SiteUser {
  id: string;
  name: string;
  email: string;
  image?: string | null;
}

/** `undefined` while the first answer is on its way, `null` when signed out. */
export type SiteSession = SiteUser | null | undefined;

let current: SiteSession;
let request: Promise<void> | undefined;
const listeners = new Set<() => void>();

function set(user: SiteSession) {
  current = user;
  for (const listener of listeners) listener();
}

function load(): Promise<void> {
  request ??= fetch("/api/auth/get-session", {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  })
    .then(async (response) => {
      const body = response.ok
        ? ((await response.json()) as { user?: SiteUser } | null)
        : null;
      set(body?.user ?? null);
    })
    .catch(() => set(null));
  return request;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSiteSession(): SiteSession {
  const user = useSyncExternalStore(
    subscribe,
    () => current,
    () => undefined,
  );
  useEffect(() => {
    void load();
  }, []);
  return user;
}

/** Sends the browser to Google; it comes back to `callbackURL` signed in. */
export async function signInWithGoogle(callbackURL = "/account") {
  const response = await fetch("/api/auth/sign-in/social", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      provider: "google",
      callbackURL,
      errorCallbackURL: "/login?error=google",
    }),
  });
  const body = (await response.json().catch(() => null)) as {
    url?: string;
    message?: string;
  } | null;
  if (!response.ok || !body?.url)
    throw new Error(body?.message || "Google sign-in is not available.");
  window.location.assign(body.url);
}

export async function signOut() {
  await fetch("/api/auth/sign-out", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  }).catch(() => undefined);
  request = undefined;
  set(null);
}
